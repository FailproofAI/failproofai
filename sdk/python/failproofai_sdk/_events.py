import logging
from datetime import datetime, timezone
from typing import Any

from failproofai_sdk import _context, _customer_field

from failproofai_sdk._schema import (
    AgentEndEvent,
    AgentPauseEvent,
    AgentResumeEvent,
    AgentStartEvent,
    ErrorEvent,
    HookCompletedEvent,
    HookTriggeredEvent,
    HumanInputEvent,
    HumanInterruptEvent,
    HumanPauseEvent,
    HumanWaitEvent,
    ModelRequestEvent,
    ModelResponseEvent,
    SelfReportEvent,
    ToolResultEvent,
    ToolUseEvent,
)

logger = logging.getLogger(__name__)

# session_id and agent_id are explicit signature params on every method, so Python raises
# TypeError before our validator runs if a caller tries to pass them as extra **fields.
# timestamp and type are not in the signature, so they land in **fields and are caught here.
_RESERVED = frozenset({"timestamp", "session_id", "agent_id", "type", "environment"})

# Payload keys ingest lifts out of the JSON blob into unsigned 32-bit columns via
# `pu32()`. Everything else is stored as-is and can be any shape, but these three
# are read with a typed accessor that returns None on a mismatch — and a None
# there is written as NULL under a 200 OK. Nothing is logged, nothing is
# rejected, and the row still arrives, so the only symptom is a column that is
# empty for some events and not others.
#
# `duration_ms` is refused outright on the four events that MEASURE it. These
# checks cover the other way in: any of the three passed as a custom field on an
# event that does not name it, plus `model_response`'s own two parameters, which
# are the ones a caller is most likely to fill straight from a provider response.
_PROMOTED_NUMERIC = frozenset({"duration_ms", "input_tokens", "output_tokens"})

#: Payload keys ingest lifts into an INDEXED STRING column via `ps()`, which
#: reads JSON strings and stores NULL for anything else — the same silent-at-200
#: failure `_PROMOTED_NUMERIC` guards, on the eight keys that had no guard at
#: all. `None` is the realistic way in: `tool_name=getattr(tool, "name", None)`
#: is ordinary code, and it produced a row that is invisible to every tool-name
#: filter and whose `tool_result` never pairs.
_PROMOTED_STRING = frozenset(
    {
        "tool_name",
        "tool_call_id",
        "hook_name",
        "hook_id",
        "input_id",
        "pause_id",
        "error_type",
        "model",
    }
)

_U32_MAX = 2**32 - 1

#: Longest `detail` a `self_report` carries. The same limit every recorder of
#: the event applies (hook, MCP server, both SDKs), so a report reads the same
#: whichever path wrote it.
SELF_REPORT_DETAIL_LIMIT = 2000


def clip_report_text(text: str, limit: "int | None" = SELF_REPORT_DETAIL_LIMIT) -> str:
    """`text` with no lone surrogate, cut to `limit` code points (`None`: not cut).

    Code points are what the daemon (`truncate_chars`) and the CLI count, so
    every recorder keeps the same prefix of a long detail. A surrogate pair
    spelled as two code points is joined; a lone one becomes U+FFFD. Either
    would otherwise reach the event file as an unpaired `\\ud8xx` escape, which
    the Rust collector rejects, losing the report. The shared cases are in
    test-fixtures/self-report/truncation.golden.json.
    """
    if any("\ud800" <= ch <= "\udfff" for ch in text):
        text = text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return text if limit is None else text[:limit]


#: What a detail cut down to nothing reads as (truncation.golden.json `detail_cut`).
DETAIL_CUT_MARKER = "[detail cut]"

#: The whitespace the detail cut splits on: ASCII only, so every implementation
#: agrees (`str.isspace` is wider).
_CUT_WHITESPACE = frozenset(" \t\n\r\f\v")


def cut_report_detail(text: str, limit: int = SELF_REPORT_DETAIL_LIMIT) -> str:
    """A report's detail cut to `limit` code points without leaving part of a token.

    A credential running past the cut (a long JWT or key) would otherwise be
    kept as a fragment that no secret scrubber recognises, and be uploaded as
    such. When the code point right after the cut is not whitespace, the
    trailing run of non-whitespace is dropped; then trailing whitespace; an
    empty result is `DETAIL_CUT_MARKER`. Text that fits is kept whole (with
    lone surrogates replaced, as `clip_report_text` does). The CLI, the daemon
    and the TypeScript SDK do the same; truncation.golden.json `detail_cut`
    holds the cases.
    """
    text = clip_report_text(text, None)
    if len(text) <= limit:
        return text
    head = text[:limit]
    if text[limit] not in _CUT_WHITESPACE:
        end = len(head)
        while end > 0 and head[end - 1] not in _CUT_WHITESPACE:
            end -= 1
        head = head[:end]
    end = len(head)
    while end > 0 and head[end - 1] in _CUT_WHITESPACE:
        end -= 1
    head = head[:end]
    return head if head else DETAIL_CUT_MARKER


#: The session a `self_report` is filed under when nothing else identifies one —
#: the same value the MCP server fallback uses.
UNATTRIBUTED_SESSION = "unattributed"
_warned_unattributed = False


def _validate_promoted_numeric(name: str, value) -> None:
    """Reject anything `pu32()` would silently turn into NULL.

    Rejecting rather than coercing, and at the boundary rather than in the
    writer, for the same reason `_validated_interval` does: this is the last
    point where the caller still has a stack trace pointing at their own call.
    A float is a mistake worth hearing about — the server drops it whole rather
    than rounding it — and rounding it here would hide that from the one person
    who could fix the source of it.

    `bool` is checked before `int` because it IS an int in Python, and `True`
    would otherwise sail through and store as 1.
    """
    if value is None:
        return
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(
            f"{name} must be an int (the server reads it as an unsigned 32-bit "
            f"integer and stores NULL for anything else), got {type(value).__name__}: {value!r}"
        )
    if not 0 <= value <= _U32_MAX:
        raise ValueError(
            f"{name} must be between 0 and {_U32_MAX} (an unsigned 32-bit "
            f"integer), got {value!r}"
        )


def _validate_promoted_string(name: str, value) -> None:
    """Reject anything `ps()` would silently turn into NULL.

    Same reasoning as `_validate_promoted_numeric`, and the same boundary: this
    is the last point where the caller still has a stack trace pointing at their
    own call. `_build` copies the base dict verbatim, so a `None` here reached
    the wire as an explicit JSON `null`, the row was accepted at 200 OK, and the
    column was empty for some events and not others with nothing logged anywhere.

    `**fields` no longer reaches this holding a `None`: `_validate_fields` drops
    the key and warns, so an optional column the caller simply does not have
    costs a log line rather than the whole event. The raise below stays as the
    backstop for any direct caller.
    """
    if value is None:
        raise ValueError(
            f"{name} must be a string (the server lifts it into an indexed column "
            f"and stores NULL for anything else, so the event would be accepted at "
            f"200 OK and be invisible to every filter on {name}), got None"
        )
    if not isinstance(value, str):
        raise TypeError(
            f"{name} must be a string (the server lifts it into an indexed column "
            f"and stores NULL for anything else), got {type(value).__name__}: {value!r}"
        )


def _validate_identity(name: str, value) -> None:
    """Reject an id the server will skip, at the point the caller can see it.

    `session_id` and `agent_id` are on every one of the 15 event types and are
    what everything downstream groups by. Ingest requires each to be a JSON
    string: hand it anything else and the row is SKIPPED — and the response is
    `200 OK` with `{"accepted": 0, "skipped": 1}`, so nothing upstream learns.
    The SDK reports success, the collector deletes the batch, and the event is
    gone. Verified against the live server for int, null and object.

    `None` is the realistic way in — an uninitialised variable, a dict lookup
    that missed, an id threaded through a code path that forgot to set it. The
    caller does not get a wrong number here, they get no data at all, and the
    only symptom is a dashboard that is emptier than it should be.

    Empty and whitespace-only are refused as well, and those the server DOES
    accept. That is the worse outcome of the two: every event lands, grouped
    under one blank id, so the data looks present and is silently merged.
    """
    if not isinstance(value, str):
        # TypeError, not ValueError: the wrong TYPE was supplied, and this is
        # also what a caller got before identity became optional — omitting a
        # required keyword argument has always been a TypeError, so code that
        # catches one keeps working.
        raise TypeError(
            f"{name} must be a str — the server skips any event whose {name} is "
            f"not a JSON string, and answers 200 as though it stored it. "
            f"Got {type(value).__name__}: {value!r}"
        )
    if not value.strip():
        raise ValueError(
            f"{name} must not be empty — the server accepts it, so every event "
            f"sent this way is silently grouped under one blank id."
        )

def _resolve_identity(session_id, agent_id) -> "tuple[str, str]":
    """Fill an omitted `session_id`/`agent_id` from the ambient scope, then validate.

    Both arguments were required on all 15 methods, which meant threading them
    through every function that might emit — the diff nobody wants to review, and
    the reason the reference integration shipped a contextvars wrapper as markdown
    for customers to paste in. `session()` / `agent()` bind them instead.

    ORDER MATTERS. The validation runs on the RESOLVED value, not the argument.
    Validating first would reject every ambient call; resolving without validating
    would put the silent-skip back: ingest drops an event whose `session_id` is not
    a JSON string and answers `200 OK` with `{"accepted":0,"skipped":1}`, so a run
    with nothing bound would vanish rather than fail.

    Called AFTER `_validate_fields`, deliberately. A reserved `**field` is a
    fault in the call itself and reads identically from anywhere, so reporting it
    first gives a stable, reproducible message; the identity error depends on
    where the call was made from, and is the less useful of the two to hear when
    both are true.

    `agent_id` falls back to `DEFAULT_AGENT_ID` rather than raising — an event
    emitted inside `session()` with no `agent()` around it lands somewhere sensible,
    which is the convention the skill already teaches. `session_id` has no such
    default: inventing one would scatter a run across as many sessions as it has
    emit sites.
    """
    if session_id is None:
        session_id = _context.session_id()
    if agent_id is None:
        agent_id = _context.agent_id()  # DEFAULT_AGENT_ID when no agent scope

    if session_id is None:
        # TypeError for the same reason: this is a missing required argument,
        # which is what it literally was until the scopes made it optional.
        raise TypeError(
            "session_id is required and nothing is bound. Pass session_id=..., or "
            "wrap the call in `with failproofai_sdk.session():` / "
            "`with failproofai_sdk.agent(\"name\"):`. A new thread does not inherit "
            "the ambient scope — hand work to it with "
            "`failproofai_sdk.propagate(fn)`."
        )
    _validate_identity("session_id", session_id)
    _validate_identity("agent_id", agent_id)
    return session_id, agent_id


def _measured_duration_ms(start_ts, end_ts) -> "int | None":
    """Whole milliseconds between a paired start and end, or None.

    The four paired events each computed this inline, and none of them applied
    the range the SERVER enforces — the same range `_validate_promoted_numeric`
    refuses a caller for. `pu32()` reads `duration_ms` as an unsigned 32-bit
    integer and stores NULL for anything outside it, at `200 OK`, so an
    out-of-range duration is not an error anywhere: the row lands with an empty
    column and nothing says why.

    Two ways to leave the range, both reachable without anything being wrong
    with the caller:

    * **over.** 2**32 ms is ~49.7 days. A `human_wait` answered after a long
      weekend, or an `agent_pause` resumed a month later, is an ordinary
      lifetime for these pairs, not an abuse of them.
    * **under.** These are wall-clock readings from `datetime.now()`, so an NTP
      step backwards between start and end yields a NEGATIVE interval. `round()`
      keeps the sign, and a negative into an unsigned column is the same silent
      NULL.

    Omitted rather than clamped. A clamped 49.7 days is indistinguishable from a
    measurement, and the whole reason `duration_ms` is computed here instead of
    accepted from the caller is that a reported duration is unfalsifiable. An
    absent field is at least honest, and the timestamps are still on both events
    for anyone who wants to do the subtraction themselves.
    """
    if start_ts is None:
        return None
    ms = round((end_ts - start_ts).total_seconds() * 1000)
    if not 0 <= ms <= _U32_MAX:
        logger.warning(
            "Failproof AI omitted duration_ms=%d: outside the unsigned 32-bit range "
            "the server stores it in (0..%d). The event is unaffected.",
            ms,
            _U32_MAX,
        )
        return None
    return ms


# Hard cap on `_pending` correlation map size. Orphaned starts (a `tool_use` with
# no `tool_result`, a `human_wait` the user never answers, etc.) would otherwise
# grow this dict unbounded in a long-running process. At the cap we evict the
# oldest entry FIFO — Python dicts preserve insertion order since 3.7.
_PENDING_CAP = 10_000


# Every pairing in `_pending` is keyed by what it pairs and by the SESSION it
# belongs to — and deliberately NOT by the agent.
#
# The rule: include what makes the id unique, exclude what can legitimately
# change between the start event and the end event.
#
# * KIND belongs in the key. Tool pairs keyed on the bare `tool_call_id` and hook
#   pairs on the bare `hook_id` shared one flat keyspace, so a caller whose tool
#   call and hook happened to share an id — not exotic, both are frequently the
#   harness's own step id — got a `hook_completed` that consumed the `tool_use`
#   timestamp, and then a `tool_result` with no duration at all.
#
# * SESSION belongs in the key. `_pending` lives on one process-wide namespace,
#   so two sessions in one process — a supervisor running agents concurrently,
#   the ordinary multi-agent shape — collided on any shared step id. Starting
#   `step-1` in session A and then in session B overwrote A's timestamp; A's
#   result reported B's interval and B's reported none.
#
# * AGENT DOES NOT. This was the tempting third component and it is wrong. Once a
#   framework runs tools inside sub-agents, a `tool_use` opened under `planner`
#   and closed under `worker` is routine — LangGraph and CrewAI both do it — and
#   an agent-scoped key makes those pairs miss entirely, silently dropping
#   `duration_ms` for exactly the nested runs that most need it. A session cannot
#   change under a pair; an agent can.
#
# These are correlation keys only; they are never emitted and never leave the
# process, so the shape changes no wire format. It only changes `duration_ms` in
# the colliding cases, from a fabricated or missing value to a correct one.
def _tool_key(session_id: str, tool_call_id: str) -> str:
    return f"tool:{session_id}:{tool_call_id}"


def _hook_key(session_id: str, hook_id: str) -> str:
    return f"hook:{session_id}:{hook_id}"


class EventNamespace:
    def __init__(self, writer) -> None:
        self._writer = writer
        self._pending: dict[str, datetime] = {}
        # _tool_key(session_id, tool_call_id) -> (session_id, agent_id,
        # tool_name, tool_call_id) for every tool_use not yet closed by its
        # tool_result. Keyed by session like `_pending`: two sessions may reuse
        # one call id, and a bare key let the second replace (and its result
        # remove) the first's entry. Read only by `self_report`, so a report
        # made from inside a tool the caller already brackets lands on that
        # tool's session and agent. Same cap and eviction as `_pending`.
        self._open_tools: dict[str, tuple[str, str, str, str]] = {}

    def _track_pending(self, key: str, ts: datetime) -> None:
        # Evicting has to tolerate another thread doing the same thing, because
        # this runs on the CALLER'S agent loop and a raise here is a crash in
        # their code, not a lost measurement.
        #
        # `len()` then `next(iter())` then remove is a read-modify-write, and
        # nothing serialises the three. Two threads arriving at the cap together
        # pick the SAME victim, and the second `del` raised KeyError straight
        # out of `event.tool_use()`. Reproduced at 24 crashes per 30_000 calls
        # across 10 threads — and only once `_pending` is full, which is the
        # long-running multi-agent process this cap exists for in the first
        # place. `next(iter())` has two more shapes for the same reason:
        # StopIteration if the dict was emptied, RuntimeError if it was resized
        # between the iterator and the first step.
        #
        # No lock, deliberately. `_pending` operations are nanoseconds and a
        # lock held at the instant of a `fork()` is inherited locked by a thread
        # that does not exist in the child — the exact hazard `_writer` rebuilds
        # its Event and lock to avoid. Tolerant operations have no such edge.
        #
        # The cost is that the cap is approximate under contention: several
        # threads may insert after each evicting once. That is the same trade
        # `EventWriter.submit` already makes — a backstop against unbounded
        # growth, not an exact quota.
        if len(self._pending) >= _PENDING_CAP:
            try:
                oldest = next(iter(self._pending))
            except (StopIteration, RuntimeError):  # emptied or resized under us
                pass
            else:
                self._pending.pop(oldest, None)  # may already be gone
        self._pending[key] = ts

    def _track_open_tool(self, key: str, entry: "tuple[str, str, str, str]") -> None:
        # Tolerant for the reasons spelled out in `_track_pending`.
        if len(self._open_tools) >= _PENDING_CAP:
            try:
                oldest = next(iter(self._open_tools))
            except (StopIteration, RuntimeError):
                pass
            else:
                self._open_tools.pop(oldest, None)
        self._open_tools.pop(key, None)  # re-insert at the end: newest last
        self._open_tools[key] = entry

    def _report_identity(
        self, tool_call_id: "str | None", agent_id: "str | None"
    ) -> "tuple[str, str, str | None]":
        """Where a `self_report` with no explicit `session_id` belongs, and its call id.

        Most specific first, within the ambient session when one is bound:
        the open `tool_use` with this `tool_call_id`; then, only when no open
        call has that id (or none was given), the newest open `tool_use` of
        the report tool itself, since an adapter may have recorded its own id
        rather than the model's; then the enclosing scope; then
        `"unattributed"` with one warning. With no ambient session, an open
        `tool_use` is used only when every candidate is in one session: the
        newest of several sessions would be a guess. An id open in several
        sessions is such a guess too, and never falls back to the tool name.
        Never raises: a report is evidence, and losing it to a missing scope is
        the worse outcome.

        The third item is the `tool_call_id` to record: the caller's, else the
        matched `tool_use`'s own id, so a tool that cannot see the model's call
        id (LlamaIndex, CrewAI) still joins the call the adapter recorded.
        """
        global _warned_unattributed
        from failproofai_sdk._self_report import is_self_report_tool

        ambient = _context.session_id()
        try:
            open_tools = list(self._open_tools.values())
        except RuntimeError:  # resized under us by another thread
            open_tools = []
        candidates = [e for e in open_tools if ambient is None or e[0] == ambient]

        def unambiguous(found: "list[tuple[str, str, str, str]]") -> "tuple[str, str, str, str] | None":
            if not found or (ambient is None and len({e[0] for e in found}) > 1):
                return None
            return found[-1]

        by_id = [e for e in candidates if e[3] == tool_call_id] if tool_call_id is not None else []
        if by_id:
            # The id is known here: its call, or no guess at all.
            match = unambiguous(by_id)
        else:
            match = unambiguous([e for e in candidates if is_self_report_tool(e[2])])
        if match is not None:
            entry = match
            call_id = entry[3]
            return (
                entry[0],
                agent_id if agent_id is not None else entry[1],
                tool_call_id if tool_call_id is not None else call_id,
            )
        if agent_id is None:
            agent_id = _context.agent_id()
        if ambient is not None:
            return ambient, agent_id, tool_call_id
        if not _warned_unattributed:
            _warned_unattributed = True
            logger.warning(
                "Failproof AI recorded a self report with no session bound; it is filed "
                "under session_id=%r. Pass session_id=... or wrap the agent in "
                "`failproofai_sdk.session()`.",
                UNATTRIBUTED_SESSION,
            )
        return UNATTRIBUTED_SESSION, agent_id, tool_call_id

    def _open_report_call_id(self, session_id: str, agent_id: str) -> "str | None":
        """The id of the one open report-tool `tool_use` of this session and agent.

        None when there is none, or several: two report calls open at once
        (parallel tool calls) would make the id a guess between them.
        """
        from failproofai_sdk._self_report import is_self_report_tool

        try:
            open_tools = list(self._open_tools.values())
        except RuntimeError:  # resized under us by another thread
            return None
        found = [
            e[3] for e in open_tools
            if e[0] == session_id and e[1] == agent_id and is_self_report_tool(e[2])
        ]
        return found[0] if len(found) == 1 else None

    def _validate_fields(self, fields: dict) -> None:
        bad = _RESERVED & fields.keys()
        if bad:
            raise ValueError(f"Reserved field names cannot be used as custom fields: {sorted(bad)}")
        # A call that names its own customer (`customer_id` or `account_id`,
        # both read by Cloud) keeps it. Otherwise the caller's own field set
        # with `configure(customer_field=...)` names it, then the customer
        # bound by `session(customer_id=...)`; either rides as `customer_id`.
        if "customer_id" not in fields and "account_id" not in fields:
            named = _customer_field.customer_from(fields)
            if named is None:
                named = _context.account_id()
            if named is not None:
                fields["customer_id"] = named
        # `_build` omits None only from a dataclass's named `specifics`; `extra`
        # is merged verbatim, so a promoted key left at None reaches the wire as
        # an explicit JSON null — accepted at 200 OK, stored as NULL, invisible
        # to every filter on that column. For a promoted column "no value" has to
        # mean "no key", so drop it here, the one place holding the caller's own
        # dict. Warned rather than silent: passing None is still a mistake worth
        # hearing about, it just must not cost the event.
        for name in (_PROMOTED_NUMERIC | _PROMOTED_STRING) & fields.keys():
            if fields[name] is None:
                logger.warning(
                    "%s was passed as None and has been omitted from the event; "
                    "pass a value, or omit the argument entirely to silence this.",
                    name,
                )
                del fields[name]
        for name in _PROMOTED_NUMERIC & fields.keys():
            _validate_promoted_numeric(name, fields[name])
        for name in _PROMOTED_STRING & fields.keys():
            _validate_promoted_string(name, fields[name])

    @staticmethod
    def _now() -> datetime:
        return datetime.now(timezone.utc)

    @staticmethod
    def _fmt_ts(dt: datetime) -> str:
        return dt.strftime("%Y-%m-%dT%H:%M:%S.%f") + "Z"

    def tool_use(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        tool_name: str,
        tool_call_id: str,
        input: dict | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._track_pending(_tool_key(session_id, tool_call_id), ts)
        self._track_open_tool(_tool_key(session_id, tool_call_id), (session_id, agent_id, tool_name, tool_call_id))
        self._writer.submit(
            ToolUseEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                tool_name=tool_name,
                tool_call_id=tool_call_id,
                input=input,
                extra_fields=fields,
            ).to_dict()
        )

    def tool_result(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        tool_name: str,
        tool_call_id: str,
        output: Any | None = None,
        error: str | None = None,
        **fields,
    ) -> None:
        if "duration_ms" in fields:
            raise ValueError("duration_ms is auto-computed by the SDK and cannot be passed by the caller")
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        start_ts = self._pending.pop(_tool_key(session_id, tool_call_id), None)
        self._open_tools.pop(_tool_key(session_id, tool_call_id), None)
        duration_ms = _measured_duration_ms(start_ts, ts)
        self._writer.submit(
            ToolResultEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                tool_name=tool_name,
                tool_call_id=tool_call_id,
                output=output,
                error=error,
                duration_ms=duration_ms,
                extra_fields=fields,
            ).to_dict()
        )

    def model_request(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        model: str | None = None,
        messages: list[dict] | None = None,
        system: Any | None = None,
        tools: list[dict] | None = None,
        request_id: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            ModelRequestEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                model=model,
                messages=messages,
                system=system,
                tools=tools,
                request_id=request_id,
                extra_fields=fields,
            ).to_dict()
        )

    def model_response(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        model: str | None = None,
        stop_reason: str | None = None,
        input_tokens: int | None = None,
        output_tokens: int | None = None,
        content: Any | None = None,
        role: str | None = None,
        request_id: str | None = None,
        **fields,
    ) -> None:
        # Named parameters, so they never reach `_validate_fields`. They are also
        # the likeliest of the three to arrive wrong: a caller reading them off a
        # provider's usage object gets whatever that object holds.
        _validate_promoted_numeric("input_tokens", input_tokens)
        _validate_promoted_numeric("output_tokens", output_tokens)
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            ModelResponseEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                model=model,
                stop_reason=stop_reason,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                content=content,
                role=role,
                request_id=request_id,
                extra_fields=fields,
            ).to_dict()
        )

    def agent_start(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        goal: str | None = None,
        parent_id: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            AgentStartEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                goal=goal,
                parent_id=parent_id,
                extra_fields=fields,
            ).to_dict()
        )

    def agent_end(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        outcome: str | None = None,
        summary: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            AgentEndEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                outcome=outcome,
                summary=summary,
                extra_fields=fields,
            ).to_dict()
        )

    def agent_pause(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        pause_id: str,
        reason: str | None = None,
        user_id: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._track_pending(f"pause:{session_id}:{pause_id}", ts)
        self._writer.submit(
            AgentPauseEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                pause_id=pause_id,
                reason=reason,
                user_id=user_id,
                extra_fields=fields,
            ).to_dict()
        )

    def agent_resume(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        pause_id: str,
        reason: str | None = None,
        user_id: str | None = None,
        **fields,
    ) -> None:
        if "duration_ms" in fields:
            raise ValueError("duration_ms is auto-computed by the SDK and cannot be passed by the caller")
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        start_ts = self._pending.pop(f"pause:{session_id}:{pause_id}", None)
        duration_ms = _measured_duration_ms(start_ts, ts)
        self._writer.submit(
            AgentResumeEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                pause_id=pause_id,
                duration_ms=duration_ms,
                reason=reason,
                user_id=user_id,
                extra_fields=fields,
            ).to_dict()
        )

    def hook_triggered(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        hook_name: str,
        hook_id: str,
        trigger_event: str | None = None,
        input: Any | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._track_pending(_hook_key(session_id, hook_id), ts)
        self._writer.submit(
            HookTriggeredEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                hook_name=hook_name,
                hook_id=hook_id,
                trigger_event=trigger_event,
                input=input,
                extra_fields=fields,
            ).to_dict()
        )

    def hook_completed(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        hook_name: str,
        hook_id: str,
        outcome: str | None = None,
        output: Any | None = None,
        error: str | None = None,
        **fields,
    ) -> None:
        if "duration_ms" in fields:
            raise ValueError("duration_ms is auto-computed by the SDK and cannot be passed by the caller")
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        start_ts = self._pending.pop(_hook_key(session_id, hook_id), None)
        duration_ms = _measured_duration_ms(start_ts, ts)
        self._writer.submit(
            HookCompletedEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                hook_name=hook_name,
                hook_id=hook_id,
                outcome=outcome,
                output=output,
                error=error,
                duration_ms=duration_ms,
                extra_fields=fields,
            ).to_dict()
        )

    def error(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        error_type: str,
        message: str,
        traceback: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            ErrorEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                error_type=error_type,
                message=message,
                traceback=traceback,
                extra_fields=fields,
            ).to_dict()
        )

    def human_wait(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        input_id: str,
        prompt: str | None = None,
        options: list[str] | None = None,
        reason: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._track_pending(f"human:{session_id}:{input_id}", ts)
        self._writer.submit(
            HumanWaitEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                input_id=input_id,
                prompt=prompt,
                options=options,
                reason=reason,
                extra_fields=fields,
            ).to_dict()
        )

    def human_input(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        input_id: str,
        response: str | None = None,
        **fields,
    ) -> None:
        if "duration_ms" in fields:
            raise ValueError("duration_ms is auto-computed by the SDK and cannot be passed by the caller")
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        start_ts = self._pending.pop(f"human:{session_id}:{input_id}", None)
        duration_ms = _measured_duration_ms(start_ts, ts)
        self._writer.submit(
            HumanInputEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                input_id=input_id,
                response=response,
                duration_ms=duration_ms,
                extra_fields=fields,
            ).to_dict()
        )

    def human_pause(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        reason: str | None = None,
        user_id: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            HumanPauseEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                reason=reason,
                user_id=user_id,
                extra_fields=fields,
            ).to_dict()
        )

    def human_interrupt(
        self,
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        reason: str | None = None,
        user_id: str | None = None,
        at_step: str | None = None,
        **fields,
    ) -> None:
        self._validate_fields(fields)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            HumanInterruptEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                reason=reason,
                user_id=user_id,
                at_step=at_step,
                extra_fields=fields,
            ).to_dict()
        )

    def self_report(
        self,
        category: str,
        detail: "str | None" = "",
        *,
        session_id: str | None = None,
        agent_id: str | None = None,
        tool_call_id: str | None = None,
        **fields,
    ) -> None:
        """Record that the agent reported itself stuck (a `self_report` event).

        `category` is recorded as given, even if it is not one of the configured
        categories: a report is evidence, and refusing one because the model
        picked a stale name would lose exactly the signal this exists for.
        `detail` of `None` is recorded as `""`; anything longer than
        `SELF_REPORT_DETAIL_LIMIT` characters is cut to it.

        `source` is always `"sdk"` and cannot be overridden: it is how the
        dashboard tells an SDK report from one the coding-agent hook recorded.

        Session, most specific first: an explicit `session_id`; the open
        `tool_use` for this call (by `tool_call_id`, then the newest open
        report-tool call) within the enclosing session; the enclosing scope;
        otherwise `"unattributed"` with one warning. A missing session never
        raises here, unlike the other event methods — the TypeError/ValueError
        checks on the arguments themselves still apply. With no `tool_call_id`
        given, the report takes the id of the open report-tool `tool_use` it
        was matched to (or, with an explicit `session_id`, of the one such call
        open for that session and agent; none when several are open).
        """
        if "source" in fields:
            raise ValueError("source is set by the SDK (always \"sdk\") and cannot be passed by the caller")
        self._validate_fields(fields)
        if not isinstance(category, str):
            raise TypeError(
                f"category must be a str, got {type(category).__name__}: {category!r}"
            )
        if detail is None:
            detail = ""
        if not isinstance(detail, str):
            raise TypeError(f"detail must be a str, got {type(detail).__name__}: {detail!r}")
        if tool_call_id is not None:
            _validate_promoted_string("tool_call_id", tool_call_id)
        if session_id is None:
            session_id, agent_id, tool_call_id = self._report_identity(tool_call_id, agent_id)
        elif tool_call_id is None:
            # A framework tool that resolved its session from the adapter's run
            # (LlamaIndex, CrewAI) but cannot see the model's call id. The agent
            # is resolved first, so only that agent's open call is a candidate.
            session_id, agent_id = _resolve_identity(session_id, agent_id)
            tool_call_id = self._open_report_call_id(session_id, agent_id)
        session_id, agent_id = _resolve_identity(session_id, agent_id)
        ts = self._now()
        self._writer.submit(
            SelfReportEvent(
                timestamp=self._fmt_ts(ts),
                session_id=session_id,
                agent_id=agent_id,
                category=clip_report_text(category, None),
                detail=cut_report_detail(detail),
                tool_call_id=tool_call_id,
                extra_fields=fields,
            ).to_dict()
        )
