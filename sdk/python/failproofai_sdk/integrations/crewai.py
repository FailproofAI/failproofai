"""CrewAI adapter — written against crewai 1.15.8 (2026-07-29), floor 1.13.0.

    import failproofai_sdk, crewai
    failproofai_sdk.instrument("crewai")
    crew.kickoff()

Everything here is a translation table over `crewai.events`, with exactly one
exception (6. below). Identity, correlation, payload budgets and the never-raise
policy live in `_core`.

Six things about CrewAI that this file is shaped by, each verified against the
installed package rather than recalled:

1. **The module is `crewai.events`, not `crewai.utilities.events`.** The old
   shim was removed in 1.0.0.

2. **Handlers are keyed by EXACT type, with no MRO walk**
   (`event_bus._sync_handlers.get(type(event))`), so there is no `BaseEvent`
   catch-all to register. Every event class is registered individually, which
   is also what makes the anti-drift test possible.

3. **Our handlers are `async def`, and that is a correctness requirement, not a
   style choice.** `CrewAIEventsBus.emit()` dispatches *sync* handlers onto a
   ten-worker `ThreadPoolExecutor`; with more than one worker, submission order
   is not execution order. Measured on this version, 500 events through a sync
   handler come back **out of order every single run**, while the same 500
   through an async handler are strictly ordered — async handlers are scheduled
   with `run_coroutine_threadsafe` onto one background event loop, and
   `call_soon_threadsafe` is FIFO. Out-of-order handling would break two of the
   four rendering invariants at once: a `tool_result` could be written before
   its `tool_use`, and an `agent_start` before the root's. Keep these `async`.
   They must also never `await` anything, or that ordering guarantee is gone.

4. **`BaseEvent` already carries the span tree** — `event_id`,
   `parent_event_id`, and `started_event_id` on every `*Completed`/`*Failed`
   event. Verified populated on tool, LLM, agent, task and crew events here, so
   nesting is *read*, never reconstructed. (A per-`(role, tool)` LIFO is kept as
   a fallback for the case where the pairing stack has been unwound by an
   exception — that does happen, see 5.)

5. **CrewAI's own agent executor emits `FlowStartedEvent`/`FlowFinishedEvent`
   with `flow_name="AgentExecutor"`, nested inside every single
   `agent_execution_started`.** Mapping flow events to agents unconditionally —
   which is what the obvious reading of the API suggests — would put a spurious
   `AgentExecutor` agent inside every agent execution, doubling the span tree and
   poisoning the `agent_id` facet. A flow whose parent is an agent execution is
   therefore a pass-through link, not an agent. Its `flow_finished` is also
   *missing* when the agent's LLM call raises, so it can never be relied on to
   close anything.

6. **Not everything CrewAI does is on the bus.** `human_input=True` on a Task
   goes through `crewai.core.providers.human_input`, which calls `input()` and
   emits no event of any kind — verified on 1.15.16. That one surface is
   instrumented by wrapping (`_patch_task_human_input`), which is the only patch
   in this file; everything else here is a subscription.

**Two kinds of node.** `_nodes` holds more than the spans that become agents:
tool calls and hook spans are recorded as *links* because CrewAI hangs real work
underneath them — a `delegate_work_to_coworker` call parents the coworker's whole
agent execution, and a flow method parents a `Crew.kickoff()` inside it. A leaf
that is not in `_nodes` is invisible to `_parent_key`, which then falls back to
the open root; the visible symptom is a flattened tree or a second session, never
an error.

`agent_id` is the crew name or the agent **role** — `LowCardinality(String)`,
the primary dashboard facet. CrewAI's `agent.id` is a UUID and goes to
`fw_agent_id`, never here.
"""

import json
import logging
import threading
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Any

from failproofai_sdk.integrations import _compat
from failproofai_sdk.integrations._core import (
    RunTracker,
    framework_fields,
    fw_fields,
    ms,
    normalize_agent_id,
    safe,
    truncate,
)

logger = logging.getLogger("failproofai_sdk.integrations")

__all__ = ["adapter", "FailproofAICrewListener"]

NAME = "crewai"
DIST = "crewai"

# 1.13.0 is the release where `started_event_id` and a normalized `usage` dict
# are both present; below it the span tree has to be reconstructed by hand.
MIN_VERSION = "1.13.0"
# Ceiling: without one, a clean build a year from now pulls the next major, the
# event classes shift, and this adapter stops recording while raising nothing.
BELOW_VERSION = "2"

_INSTALL_HINT = (
    "failproofai_sdk: cannot instrument 'crewai' because 'crewai.events' is not importable. "
    "Install it with:  pip install 'failproofai_sdk[crewai]'  (or install crewai>=1.13 directly). "
    "Note that the events package moved: it is 'crewai.events', not "
    "'crewai.utilities.events', which was removed in crewai 1.0.0."
)

try:  # only ever executed by `instrument("crewai")` — `import failproofai_sdk` never gets here
    from crewai.events import event_types as _ct
    from crewai import events as _ce
    from crewai.events.base_event_listener import BaseEventListener
    from crewai.events.event_bus import crewai_event_bus
except ImportError as _exc:  # pragma: no cover - exercised by uninstalling crewai
    raise ImportError(_INSTALL_HINT) from _exc


# ---------------------------------------------------------------------------
# The translation table
# ---------------------------------------------------------------------------

# event class name -> translator method name. One entry per class, because the
# bus does no MRO walk. Ordered as the dashboard reads them: structure, then
# leaves.
TABLE: tuple[tuple[str, str], ...] = (
    # --- structure: these become agent_start / agent_end -------------------
    ("CrewKickoffStartedEvent", "on_crew_started"),
    ("CrewKickoffCompletedEvent", "on_crew_completed"),
    ("CrewKickoffFailedEvent", "on_crew_failed"),
    ("FlowStartedEvent", "on_flow_started"),
    ("FlowFinishedEvent", "on_flow_finished"),
    # A flow whose method raises emits `FlowFailedEvent` and NEVER
    # `FlowFinishedEvent`. Without this row the flow's `agent_start` is never
    # closed and the session renders `ongoing` forever — the worst outcome
    # available here, and the one every other `*Failed` row in this table exists
    # to avoid.
    ("FlowFailedEvent", "on_flow_failed"),
    ("AgentExecutionStartedEvent", "on_agent_started"),
    ("AgentExecutionCompletedEvent", "on_agent_completed"),
    ("AgentExecutionErrorEvent", "on_agent_error"),
    # `Agent.kickoff()` — crewai's LiteAgent surface, an agent run with no Crew
    # and no Task. It emits its OWN execution events, not the AgentExecution
    # ones, and it is a ROOT: `parent_event_id` is None on it. Without these
    # rows such a run produces no agent span at all — every LLM and tool event
    # falls through to whatever ambient scope exists (agent_id "main"), or is
    # dropped entirely when there is none. Nothing raises either way.
    ("LiteAgentExecutionStartedEvent", "on_lite_agent_started"),
    ("LiteAgentExecutionCompletedEvent", "on_agent_completed"),
    ("LiteAgentExecutionErrorEvent", "on_agent_error"),
    # --- structure we deliberately do NOT turn into spans ------------------
    # A CrewAI Task is a subset of the agent execution that runs it; emitting
    # both would double every row and render them as siblings. The task is
    # recorded as a link so its children still find the crew above them, and
    # its id/name ride along on the agent's own events as fw_task_*.
    ("TaskStartedEvent", "on_task_started"),
    ("TaskCompletedEvent", "on_task_finished"),
    ("TaskFailedEvent", "on_task_finished"),
    # --- framework machinery around the agent: hook pairs ------------------
    ("MethodExecutionStartedEvent", "on_method_started"),
    ("MethodExecutionFinishedEvent", "on_method_finished"),
    ("MethodExecutionFailedEvent", "on_method_failed"),
    ("LLMGuardrailStartedEvent", "on_guardrail_started"),
    ("LLMGuardrailCompletedEvent", "on_guardrail_completed"),
    # --- human in the loop -------------------------------------------------
    # A crew blocked on a person is otherwise an unexplained gap: no event
    # fires for the whole wait, so the session reads as `ongoing` and its
    # active duration absorbs however long the human took. The LangChain and
    # LlamaIndex adapters both map their HITL surface onto the same four
    # events, and this is the crewai one — `crewai.flow.runtime` emits the
    # pair around every `@human_feedback` method.
    ("HumanFeedbackRequestedEvent", "on_human_requested"),
    ("HumanFeedbackReceivedEvent", "on_human_received"),
    # --- things the agent calls: tool pairs --------------------------------
    ("ToolUsageStartedEvent", "on_tool_started"),
    ("ToolUsageFinishedEvent", "on_tool_finished"),
    ("ToolUsageErrorEvent", "on_tool_error"),
    ("MemoryQueryStartedEvent", "on_store_started"),
    ("MemoryQueryCompletedEvent", "on_store_finished"),
    ("MemoryQueryFailedEvent", "on_store_failed"),
    ("MemorySaveStartedEvent", "on_store_started"),
    ("MemorySaveCompletedEvent", "on_store_finished"),
    ("MemorySaveFailedEvent", "on_store_failed"),
    ("MemoryRetrievalStartedEvent", "on_store_started"),
    ("MemoryRetrievalCompletedEvent", "on_store_finished"),
    ("MemoryRetrievalFailedEvent", "on_store_failed"),
    ("KnowledgeQueryStartedEvent", "on_store_started"),
    ("KnowledgeQueryCompletedEvent", "on_store_finished"),
    ("KnowledgeQueryFailedEvent", "on_store_failed"),
    ("KnowledgeRetrievalStartedEvent", "on_store_started"),
    ("KnowledgeRetrievalCompletedEvent", "on_store_finished"),
    ("KnowledgeSearchQueryFailedEvent", "on_store_failed"),
    # --- model calls -------------------------------------------------------
    ("LLMCallStartedEvent", "on_llm_started"),
    ("LLMCallCompletedEvent", "on_llm_completed"),
    ("LLMCallFailedEvent", "on_llm_failed"),
    # A streaming chunk emits NOTHING. A 500-token response would otherwise be
    # 500 stored rows and 500 rail rows against a five-lane cap. It is
    # folded into fw_chunks / fw_ttft_ms / fw_streamed on the model_response.
    ("LLMStreamChunkEvent", "on_llm_chunk"),
)

# Memory and knowledge operations are retrieval calls the agent makes, so they
# are tools, named for the surface they hit rather than the class that fired.
STORE_TOOLS: dict[str, str] = {
    "MemoryQueryStartedEvent": "memory.query",
    "MemoryQueryCompletedEvent": "memory.query",
    "MemoryQueryFailedEvent": "memory.query",
    "MemorySaveStartedEvent": "memory.save",
    "MemorySaveCompletedEvent": "memory.save",
    "MemorySaveFailedEvent": "memory.save",
    "MemoryRetrievalStartedEvent": "memory.retrieve",
    "MemoryRetrievalCompletedEvent": "memory.retrieve",
    "MemoryRetrievalFailedEvent": "memory.retrieve",
    "KnowledgeQueryStartedEvent": "knowledge.query",
    "KnowledgeQueryCompletedEvent": "knowledge.query",
    "KnowledgeQueryFailedEvent": "knowledge.query",
    "KnowledgeRetrievalStartedEvent": "knowledge.search",
    "KnowledgeRetrievalCompletedEvent": "knowledge.search",
    "KnowledgeSearchQueryFailedEvent": "knowledge.search",
}

# Flow names CrewAI uses for its own internal machinery. Belt and braces on top
# of the structural check in `on_flow_started` — the structural one is the rule,
# this is the fallback if a future release re-parents the executor flow.
INTERNAL_FLOW_NAMES = frozenset({"AgentExecutor"})

# Node kinds. "crew"/"flow"/"agent" are real Failproof AI agents; the rest are
# links that exist so a child can find the agent above it.
_AGENT_KINDS = frozenset({"crew", "flow", "agent"})

_MAX_NODES = 20_000
_MAX_LEAVES = 10_000
_MAX_STREAMS = 1_000


class _Node:
    """One CrewAI span, as far as we care about it."""

    __slots__ = ("kind", "parent", "task", "agent_id")

    def __init__(self, kind, parent, task=None, agent_id=None):
        self.kind = kind
        self.parent = parent
        self.task = task  # (task_id, task_name), inherited from the parent
        self.agent_id = agent_id


class _Leaf:
    """An emitted-but-unclosed leaf span: a tool, a model call, a hook.

    `agent_end` force-closes open *pauses* but not tools, models or humans, so a
    run that dies mid-tool leaves the session `ongoing` forever. Every open leaf
    is remembered here and closed when the span that owns it ends.
    """

    __slots__ = ("method", "key", "parent_key", "match", "started", "fields")

    def __init__(self, method, key, parent_key, match, started, fields):
        self.method = method
        self.key = key
        self.parent_key = parent_key
        self.match = match  # for the LIFO fallback when started_event_id is absent
        self.started = started
        self.fields = fields


class _CrewAIAdapter:
    """The object `failproofai_sdk.integrations` loads as `adapter`."""

    name = NAME
    module = "crewai"

    def __init__(self) -> None:
        # RLock: teardown resolves parents while already holding it.
        self._lock = threading.RLock()
        self._tracker: RunTracker | None = None
        self._listener: "FailproofAICrewListener | None" = None
        # (class, attribute, original descriptor, installed function) for the
        # one wrapped surface — see `_patch_task_human_input`.
        self._patched: list[tuple] = []
        self._nodes: "OrderedDict[str, _Node]" = OrderedDict()
        self._leaves: "OrderedDict[str, _Leaf]" = OrderedDict()
        self._streams: "OrderedDict[str, list]" = OrderedDict()
        # pause id -> (emit key, parent key, prompt). Bounded like the rest:
        # a run that is cancelled while a human is still thinking never sends
        # the matching `received`, and unbounded that is a leak in a gateway.
        self._pauses: "OrderedDict[str, tuple]" = OrderedDict()
        self._roots: list[str] = []
        self._session_id: str | None = None

    # -- install / uninstall ------------------------------------------------

    def install(self, **options: Any) -> None:
        """Register the listener on the module-level `crewai_event_bus`.

        `options` is whatever was passed to `failproofai_sdk.instrument()`, and the same
        dict reaches every adapter, so unknown keys are ignored rather than
        raising a TypeError that would take out the other frameworks.
        """
        _compat.check_version(
            NAME,
            DIST,
            minimum=MIN_VERSION,
            below=BELOW_VERSION,
            reason="started_event_id on *Completed events, and a normalized usage dict",
        )
        self._session_id = options.get("session_id")
        self._tracker = RunTracker(
            NAME,
            base_fields=framework_fields(NAME, DIST),
        )
        # Must be kept alive in a module-level global. `BaseEventListener` holds
        # no reference back from the bus other than the bound handlers, so a
        # listener that goes out of scope keeps "working" only by accident.
        self._listener = FailproofAICrewListener(self)
        self._patch_task_human_input()

    def uninstall(self) -> None:
        listener, self._listener = self._listener, None
        if listener is not None:
            listener.teardown()
        self._restore_patches()
        # A run that is still open when the customer uninstruments would render
        # `ongoing` forever. Close it, then forget everything.
        self._close_everything(outcome="cancelled")
        with self._lock:
            self._nodes.clear()
            self._leaves.clear()
            self._streams.clear()
            self._pauses.clear()
            self._roots.clear()
        if self._tracker is not None:
            self._tracker.reset()
        self._tracker = None

    # -- bookkeeping --------------------------------------------------------

    def _note(self, event_id, parent, kind, task=None, agent_id=None) -> None:
        with self._lock:
            while len(self._nodes) >= _MAX_NODES:
                self._nodes.pop(next(iter(self._nodes)), None)
            inherited = task
            if inherited is None and parent is not None:
                node = self._nodes.get(parent)
                inherited = node.task if node is not None else None
            self._nodes[event_id] = _Node(kind, parent, inherited, agent_id)

    def _parent_key(self, parent_event_id, *, allow_root_fallback: bool = True):
        """Which run a child should hang off.

        CrewAI's `parent_event_id` comes off a contextvar scope stack. On 1.15.16
        it survives crewai's own thread pool — measured: an `async_execution`
        task's events all arrive with it set — so the fallback is for the events
        whose parent span is genuinely gone: one that arrives after
        `_close_span` popped its parent, or after `_MAX_NODES` evicted it.
        Falling back to the open root keeps those inside the session instead of
        minting a second one, which is the failure that splits one run into many.

        Root-capable events (`crew_kickoff_started`, `flow_started`) pass
        `allow_root_fallback=False`: for them a missing parent genuinely means
        "this is the top".
        """
        with self._lock:
            if parent_event_id is not None and parent_event_id in self._nodes:
                return parent_event_id
            if not allow_root_fallback or not self._roots:
                return None
            roots = list(self._roots)
        if len(roots) == 1:
            return roots[0]
        return self._root_for_current_context(roots)

    def _root_for_current_context(self, roots):
        """Which open root an orphaned event belongs to, with several open.

        `_roots` is process-global, so two crews kicked off on two threads leave
        two entries in it and `roots[-1]` is a coin flip — one that files one
        run's events under the OTHER run's session id. That is silent
        cross-session corruption, which is strictly worse than a missing row,
        and it is reachable without any `async_execution`: a late
        `ToolUsageFinished` whose agent span has already been closed, or an
        eviction at `_MAX_NODES`, is enough to reach this fallback.

        `CrewAIEventsBus.emit` copies the EMITTING thread's contextvars onto the
        handler task, so an ambient `failproofai_sdk.session()` is a real signal about
        which of the open runs we are inside. Prefer the newest root that agrees
        with it; only guess when there is no ambient session to check against.
        """
        tracker = self._tracker
        if tracker is None:
            return roots[-1]
        ambient = tracker.identity(None, None, warn=False)
        if ambient is None:
            return roots[-1]
        for key in reversed(roots):
            identity = tracker.identity(key, warn=False)
            if identity is not None and identity.session_id == ambient.session_id:
                return key
        return roots[-1]

    def _task_of(self, event):
        """(task_id, task_name) for an event, from the event or its ancestors."""
        task_id = getattr(event, "task_id", None)
        task_name = getattr(event, "task_name", None)
        if task_id or task_name:
            return (task_id, task_name)
        with self._lock:
            node = self._nodes.get(getattr(event, "parent_event_id", None))
            return node.task if node is not None else None

    # -- leaf spans ---------------------------------------------------------

    def _open_leaf(self, method, key, parent_key, match, started, fields) -> None:
        with self._lock:
            while len(self._leaves) >= _MAX_LEAVES:
                self._leaves.pop(next(iter(self._leaves)), None)
            self._leaves[key] = _Leaf(method, key, parent_key, match, started, fields)

    def _pop_leaf(self, start_id, match):
        """The open leaf this ending event closes.

        `started_event_id` is the authority — it is populated on every
        `*Completed`/`*Failed` event on this version. The `match` scan is the
        documented fallback for the case where the scope stack was unwound by an
        exception before the ending event was emitted: last-opened wins, which is
        the right answer for a nested retry.
        """
        with self._lock:
            if start_id is not None:
                leaf = self._leaves.pop(start_id, None)
                if leaf is not None:
                    return leaf
            for key in reversed(self._leaves):
                if self._leaves[key].match == match:
                    return self._leaves.pop(key)
        return None

    def _descends_from(self, node_id, ancestor) -> bool:
        seen = set()
        key = node_id
        while key is not None and key not in seen:
            if key == ancestor:
                return True
            seen.add(key)
            node = self._nodes.get(key)
            key = node.parent if node is not None else None
        return False

    def _close_span(self, node_id, *, outcome, summary=None, **fields) -> None:
        """End an agent span, after closing everything still open beneath it."""
        tracker = self._tracker
        if tracker is None or node_id is None:
            return
        with self._lock:
            leaves = [
                leaf
                for leaf in reversed(list(self._leaves.values()))
                if self._descends_from(leaf.parent_key, node_id)
            ]
            for leaf in leaves:
                self._leaves.pop(leaf.key, None)
            descendants = [
                key
                for key in reversed(tracker.open_agents())
                if key != node_id and self._descends_from(key, node_id)
            ]
        for leaf in leaves:
            self._force_close(leaf)
        for key in descendants:
            tracker.end_agent(key, outcome="cancelled", **fw_fields(closed_by="teardown"))
        tracker.end_agent(node_id, outcome=outcome, summary=summary, **fields)
        with self._lock:
            self._roots = [key for key in self._roots if key != node_id]
            for key in [k for k in self._nodes if self._descends_from(k, node_id)]:
                self._nodes.pop(key, None)

    def _force_close(self, leaf) -> None:
        """Close a leaf whose framework never reported an end."""
        tracker = self._tracker
        if tracker is None:
            return
        fields = dict(leaf.fields)
        fields.update(fw_fields(incomplete=True, closed_by="teardown"))
        if leaf.method == "hook_completed":
            fields["outcome"] = "cancelled"
        if leaf.method == "model_response":
            # Invariant: EVERY model_response carries an int duration_ms, including
            # the ones we synthesize. Without it the dashboard shows no duration
            # for exactly the calls that went wrong.
            fields["duration_ms"] = ms(datetime.now(timezone.utc) - leaf.started)
        tracker.emit(leaf.method, leaf.key, parent_key=leaf.parent_key, **fields)

    def _close_everything(self, *, outcome: str) -> None:
        for node_id in list(reversed(self._roots)):
            self._close_span(node_id, outcome=outcome)
        tracker = self._tracker
        if tracker is None:
            return
        with self._lock:
            leaves = list(reversed(list(self._leaves.values())))
            self._leaves.clear()
        for leaf in leaves:
            self._force_close(leaf)
        tracker.close_open_agents(outcome=outcome)

    # -- crew ---------------------------------------------------------------

    @safe
    def on_crew_started(self, source, event) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        # A fresh uuid4 per kickoff, NOT crew.id: crew.id is stable across
        # kickoffs, so reusing it would merge every run of the same crew into one
        # never-ending session. RunTracker mints it when no parent and no
        # ambient scope supply one.
        parent = self._parent_key(event.parent_event_id, allow_root_fallback=False)
        agent_id = normalize_agent_id(getattr(event, "crew_name", None), default="crew")
        tracker.start_agent(
            event.event_id,
            agent_id=agent_id,
            parent_key=parent,
            session_id=self._session_id if parent is None else None,
            goal=_first_text(getattr(event, "inputs", None)),
            **fw_fields(
                kind="crew",
                crew_name=getattr(event, "crew_name", None),
                inputs=getattr(event, "inputs", None),
                event_id=event.event_id,
            ),
        )
        self._note(event.event_id, parent, "crew", agent_id=agent_id)
        with self._lock:
            if parent is None:
                self._roots.append(event.event_id)

    @safe
    def on_crew_completed(self, source, event) -> None:
        self._close_span(
            self._crew_key(event),
            outcome="success",
            summary=_text(getattr(event, "output", None)),
            **fw_fields(total_tokens=getattr(event, "total_tokens", None)),
        )

    @safe
    def on_crew_failed(self, source, event) -> None:
        # The error is reported on the span that OWNS it. No standalone `error`
        # event: `sessionSummary.errorCount` counts both, so emitting one here
        # would double-count every failed crew.
        self._close_span(
            self._crew_key(event),
            outcome="failed",
            summary=_text(getattr(event, "error", None)),
            **fw_fields(error=_text(getattr(event, "error", None))),
        )

    def _crew_key(self, event):
        """The crew span this ending event closes.

        `started_event_id` is set explicitly by `Crew._finish_execution`, so it
        is reliable; the root fallback exists because a session left with an open
        root `agent_start` renders `ongoing` forever, which is the single worst
        outcome available here.
        """
        with self._lock:
            node_id = getattr(event, "started_event_id", None)
            if node_id is not None and node_id in self._nodes:
                return node_id
            roots = list(self._roots)
        if not roots:
            return None
        # Same reasoning as `_root_for_current_context`: closing "the newest
        # root" while a second crew is open on another thread ends the WRONG
        # crew, which reads as one run finishing early and one hanging forever.
        return roots[0] if len(roots) == 1 else self._root_for_current_context(roots)

    # -- flows --------------------------------------------------------------

    @safe
    def on_flow_started(self, source, event) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        parent_id = getattr(event, "parent_event_id", None)
        with self._lock:
            parent_node = self._nodes.get(parent_id) if parent_id else None
        internal = (parent_node is not None and parent_node.kind == "agent") or (
            getattr(event, "flow_name", None) in INTERNAL_FLOW_NAMES
        )
        if internal:
            # CrewAI's own agent executor. Link it so the LLM and tool events
            # underneath resolve to the agent, but emit nothing: it is not a
            # flow the user wrote, and its flow_finished is missing entirely
            # when the agent's LLM call raises.
            parent = self._parent_key(parent_id)
            tracker.link(event.event_id, parent)
            self._note(event.event_id, parent, "flow_internal")
            return
        parent = self._parent_key(parent_id, allow_root_fallback=False)
        agent_id = normalize_agent_id(getattr(event, "flow_name", None), default="flow")
        tracker.start_agent(
            event.event_id,
            agent_id=agent_id,
            parent_key=parent,
            session_id=self._session_id if parent is None else None,
            goal=_first_text(getattr(event, "inputs", None)),
            **fw_fields(
                kind="flow",
                flow_name=getattr(event, "flow_name", None),
                inputs=getattr(event, "inputs", None),
                event_id=event.event_id,
            ),
        )
        self._note(event.event_id, parent, "flow", agent_id=agent_id)
        with self._lock:
            if parent is None:
                self._roots.append(event.event_id)

    @safe
    def on_flow_finished(self, source, event) -> None:
        node_id = self._flow_key(event)
        if node_id is None:
            return
        self._close_span(
            node_id, outcome="success", summary=_text(getattr(event, "result", None))
        )

    @safe
    def on_flow_failed(self, source, event) -> None:
        node_id = self._flow_key(event)
        if node_id is None:
            return
        error = _text(getattr(event, "error", None))
        self._close_span(
            node_id,
            outcome="failed",
            summary=error,
            **fw_fields(error=error),
        )

    def _flow_key(self, event):
        """The flow span this ending event closes, or None if there is nothing to close.

        `flow_internal` is the AgentExecutor pass-through link (see 5. in the
        module docstring): it opened no span, so its end just drops the node.
        """
        node_id = getattr(event, "started_event_id", None)
        with self._lock:
            node = self._nodes.get(node_id) if node_id else None
            if node is not None and node.kind == "flow_internal":
                self._nodes.pop(node_id, None)
                return None
            if node is None:
                return None
        return node_id

    # -- tasks: recorded, never emitted -------------------------------------

    @safe
    def on_task_started(self, source, event) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        parent = self._parent_key(event.parent_event_id)
        tracker.link(event.event_id, parent)
        task = (getattr(event, "task_id", None), getattr(event, "task_name", None))
        self._note(event.event_id, parent, "task", task=task)

    @safe
    def on_task_finished(self, source, event) -> None:
        with self._lock:
            self._nodes.pop(event.started_event_id, None)

    # -- agents -------------------------------------------------------------

    @safe
    def on_agent_started(self, source, event) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        agent = getattr(event, "agent", None)
        parent = self._parent_key(event.parent_event_id)
        # `event.agent_role` is None on this event (only the tool and LLM events
        # get it filled in), so the role comes off the agent object. The UUID in
        # `agent.id` must never reach agent_id.
        role = getattr(event, "agent_role", None) or getattr(agent, "role", None)
        agent_id = normalize_agent_id(role, default="agent")
        task = self._task_of(event) or (None, None)
        tracker.start_agent(
            event.event_id,
            agent_id=agent_id,
            parent_key=parent,
            goal=_text(getattr(agent, "goal", None)),
            **fw_fields(
                kind="agent",
                agent_id=str(getattr(agent, "id", "")) or None,
                agent_role=role,
                task_id=task[0],
                task_name=task[1],
                tools=_tool_names(getattr(event, "tools", None)),
                allow_delegation=getattr(agent, "allow_delegation", None),
                event_id=event.event_id,
            ),
        )
        self._note(event.event_id, parent, "agent", task=task, agent_id=agent_id)

    @safe
    def on_lite_agent_started(self, source, event) -> None:
        """`Agent.kickoff()`. A root, like a crew or a user-written flow.

        The role is only in `agent_info` here — `agent_role` is None on this
        event, exactly as it is on `AgentExecutionStartedEvent`, and
        `agent_info["id"]` is a UUID that must not reach `agent_id`.
        """
        tracker = self._tracker
        if tracker is None:
            return
        info = getattr(event, "agent_info", None)
        info = info if isinstance(info, dict) else {}
        parent = self._parent_key(
            getattr(event, "parent_event_id", None), allow_root_fallback=False
        )
        role = getattr(event, "agent_role", None) or info.get("role")
        agent_id = normalize_agent_id(role, default="agent")
        tracker.start_agent(
            event.event_id,
            agent_id=agent_id,
            parent_key=parent,
            session_id=self._session_id if parent is None else None,
            goal=_text(info.get("goal")),
            **fw_fields(
                kind="agent",
                lite=True,
                agent_id=str(info.get("id") or "") or None,
                agent_role=role,
                tools=_tool_names(getattr(event, "tools", None)),
                event_id=event.event_id,
            ),
        )
        self._note(event.event_id, parent, "agent", agent_id=agent_id)
        with self._lock:
            if parent is None:
                self._roots.append(event.event_id)

    @safe
    def on_agent_completed(self, source, event) -> None:
        self._close_span(
            event.started_event_id,
            outcome="success",
            summary=_text(getattr(event, "output", None)),
        )

    @safe
    def on_agent_error(self, source, event) -> None:
        self._close_span(
            event.started_event_id,
            outcome="failed",
            summary=_text(getattr(event, "error", None)),
            **fw_fields(error=_text(getattr(event, "error", None))),
        )

    # -- flow methods and guardrails: hook pairs ----------------------------

    @safe
    def on_method_started(self, source, event) -> None:
        self._hook_start(
            event,
            hook_name=getattr(event, "method_name", None) or "flow_method",
            trigger_event="flow_method",
            input=_dictify(getattr(event, "params", None)),
            extra=fw_fields(flow_name=getattr(event, "flow_name", None)),
        )

    @safe
    def on_method_finished(self, source, event) -> None:
        self._hook_end(event, outcome="success", output=_text(getattr(event, "result", None)))

    @safe
    def on_method_failed(self, source, event) -> None:
        self._hook_end(
            event, outcome="failed", error=_text(getattr(event, "error", None))
        )

    # -- human in the loop --------------------------------------------------
    #
    # The same four events, in the same order, as the LangChain and LlamaIndex
    # adapters. Neither pair is redundant and neither is optional:
    #
    #   human_wait  -> human_input   carries the prompt, the answer and the
    #                                pendingHuman count;
    #   agent_pause -> agent_resume  is the ONLY thing that feeds pausedMs, so
    #                                without it the wait is billed as active
    #                                time on the agent.
    #
    # PAIRING is the whole difficulty here. Verified against crewai 1.15.16:
    # `crewai.flow.runtime` constructs both events with **no correlation id at
    # all** — `request_id` is None on both and `started_event_id` is None on the
    # received one, so there is nothing to join on. What they do share is
    # `(flow_name, method_name)`, and the interaction is strictly sequential:
    # the runtime emits `requested`, blocks on `input()`, then emits `received`.
    #
    # So the lookup is `request_id` -> `(flow_name, method_name)` -> most
    # recently opened, in that order. The last fallback is sound rather than a
    # guess, because a blocking console prompt cannot interleave with another.
    # `request_id` is tried first anyway: the enterprise async provider in
    # `crewai.flow.async_feedback` does set it, and that one CAN interleave.

    @staticmethod
    def _pause_lookup_keys(event) -> tuple:
        """Join keys for one HITL event, most specific first."""
        keys = []
        request_id = getattr(event, "request_id", None)
        if request_id:
            keys.append(("request", str(request_id)))
        started = getattr(event, "started_event_id", None)
        if started:
            keys.append(("request", str(started)))
        flow = getattr(event, "flow_name", None)
        method = getattr(event, "method_name", None)
        if flow or method:
            keys.append(("method", str(flow), str(method)))
        return tuple(keys)

    @safe
    def on_human_requested(self, source, event) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        # The id the SDK pairs on. `event_id` is always present and unique;
        # `request_id` is usually None, so it cannot serve as this.
        pause_id = str(getattr(event, "event_id", None) or uuid.uuid4().hex)
        parent = self._parent_key(getattr(event, "parent_event_id", None))
        prompt = _text(getattr(event, "message", None))
        record = (pause_id, parent, prompt)

        with self._lock:
            while len(self._pauses) >= _MAX_NODES:
                self._pauses.pop(next(iter(self._pauses)), None)
            for key in self._pause_lookup_keys(event):
                self._pauses[key] = record
            # Always keyed by its own id too, so a `received` that does carry an
            # id finds it even when flow and method are both blank.
            self._pauses[("request", pause_id)] = record

        options = [str(o) for o in (getattr(event, "emit", None) or [])] or None
        extra = fw_fields(
            flow_name=getattr(event, "flow_name", None),
            method_name=getattr(event, "method_name", None),
            output=_text(getattr(event, "output", None)),
        )
        tracker.emit(
            "human_wait",
            pause_id,
            parent_key=parent,
            input_id=pause_id,
            prompt=prompt,
            options=options,
            reason="crewai_human_feedback",
            **extra,
        )
        tracker.emit(
            "agent_pause",
            pause_id,
            parent_key=parent,
            pause_id=pause_id,
            reason="crewai_human_feedback",
            **extra,
        )

    @safe
    def on_human_received(self, source, event) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        feedback = _text(getattr(event, "feedback", None))
        extra = fw_fields(
            flow_name=getattr(event, "flow_name", None),
            method_name=getattr(event, "method_name", None),
            outcome_hint=getattr(event, "outcome", None),
        )

        record = None
        with self._lock:
            for key in self._pause_lookup_keys(event):
                record = self._pauses.pop(key, None)
                if record is not None:
                    break
            if record is None and self._pauses:
                # Sequential fallback: the most recently opened pause.
                _, record = self._pauses.popitem(last=True)
            if record is not None:
                # Drop this record's other alias keys so it cannot pair twice.
                for key in [k for k, v in self._pauses.items() if v is record]:
                    self._pauses.pop(key, None)

        if record is None:
            # Feedback for a request we never saw — a flow resumed in another
            # process, or one that predates instrument(). Record the answer but
            # NOT agent_resume: closing a pause that never opened subtracts a
            # pausedMs interval that was never added. `input_id` falls back to
            # this event's own id and is NEVER None, which is a hard TypeError
            # on `human_input` rather than a quietly dropped field.
            own_id = str(getattr(event, "event_id", None) or uuid.uuid4().hex)
            tracker.emit(
                "human_input",
                own_id,
                parent_key=self._parent_key(getattr(event, "parent_event_id", None)),
                input_id=own_id,
                response=feedback,
                **fw_fields(orphaned=True),
                **extra,
            )
            return

        pause_id, parent, _prompt = record
        # agent_resume FIRST: the dashboard closes the pause on it, and
        # `duration_ms` on both closing events is measured from the matching
        # opening one.
        tracker.emit(
            "agent_resume",
            pause_id,
            parent_key=parent,
            pause_id=pause_id,
            reason="crewai_human_feedback",
            **extra,
        )
        tracker.emit(
            "human_input",
            pause_id,
            parent_key=parent,
            input_id=pause_id,
            response=feedback,
            **extra,
        )

    # -- the OTHER human-in-the-loop surface: Task(human_input=True) ---------
    #
    # crewai has TWO of them and only one is on the event bus.
    # `@human_feedback` on a Flow method emits the pair mapped above.
    # `human_input=True` on a crew Task — the surface crewai's own Crew
    # documentation teaches, and the one most people mean by "HITL in crewai" —
    # runs through `crewai.core.providers.human_input.SyncHumanInputProvider`,
    # which prints a rich panel, calls `input()`, and emits NOTHING. Verified
    # against crewai 1.15.16: no event class in `crewai.events` fires for it.
    #
    # Subscribing therefore cannot reach it, so this one surface is instrumented
    # by WRAPPING. It is the only patch in this adapter. Three properties keep
    # that acceptable:
    #
    #   * `_prompt_input` is the narrowest possible seam — it is exactly the
    #     blocking call, so the pause interval is the human's wait and nothing
    #     else. Wrapping `handle_feedback` instead would fold the agent's
    #     re-invocation LLM calls into pausedMs.
    #   * the call is inside one `try` whose only job is to re-raise, and both
    #     of our own hooks are `@safe`, so nothing here can change what the
    #     customer's crew returns or raises.
    #   * if crewai moves it, `_compat.probe` disables this pair and the rest of
    #     the adapter is untouched.

    _HITL_PROMPT = (
        "crewai is blocked on human feedback for this task's result "
        "(an empty answer accepts it)."
    )
    _HITL_REASON = "crewai_task_human_input"

    def _patch_task_human_input(self) -> None:
        try:
            from crewai.core.providers.human_input import SyncHumanInputProvider
        except Exception:  # pragma: no cover - exercised by a crewai that moved it
            _compat.probe(NAME, "Task(human_input=True)", lambda: False)
            return
        for attr, is_async in (("_prompt_input", False), ("_prompt_input_async", True)):
            original = getattr(SyncHumanInputProvider, attr, None)
            if original is None:
                _compat.probe(NAME, f"SyncHumanInputProvider.{attr}", lambda: False)
                continue
            if getattr(original, "__failproofai_wrapped__", None) is not None:
                # Already ours — an install that ran without its uninstall.
                # Wrapping again would emit the pause twice per prompt.
                continue
            wrapper = self._wrap_prompt(original, is_async=is_async)
            wrapper.__failproofai_wrapped__ = original
            # `staticmethod(...)`, not the bare function: `_prompt_input` is a
            # staticmethod and the call site is `self._prompt_input(crew)`, so a
            # plain function would bind and arrive with `self` as `crew`.
            descriptor = SyncHumanInputProvider.__dict__.get(attr)
            setattr(SyncHumanInputProvider, attr, staticmethod(wrapper))
            self._patched.append((SyncHumanInputProvider, attr, descriptor, wrapper))

    def _restore_patches(self) -> None:
        for klass, attr, descriptor, installed in reversed(self._patched):
            try:
                if getattr(klass, attr, None) is not installed:
                    # Somebody patched on top of us; restoring would delete
                    # their patch. Same rule as `_core.Patcher`.
                    logger.warning(
                        "failproofai_sdk: not restoring %s.%s — it is no longer the object "
                        "failproofai_sdk installed.",
                        klass.__name__,
                        attr,
                    )
                    continue
                if descriptor is not None:
                    setattr(klass, attr, descriptor)
                else:
                    delattr(klass, attr)
            except Exception:  # pragma: no cover - teardown must never raise
                logger.warning(
                    "failproofai_sdk: failed to restore %s.%s", klass, attr, exc_info=True
                )
        self._patched.clear()

    def _wrap_prompt(self, original, *, is_async):
        adapter = self

        if is_async:
            async def _failproofai_prompt(*args, **kwargs):
                record = adapter._human_wait_start(args[0] if args else None)
                try:
                    answer = await original(*args, **kwargs)
                except BaseException as exc:  # noqa: BLE001 - re-raised below
                    adapter._human_wait_end(record, None, exc)
                    raise
                adapter._human_wait_end(record, answer, None)
                return answer
        else:
            def _failproofai_prompt(*args, **kwargs):
                record = adapter._human_wait_start(args[0] if args else None)
                try:
                    answer = original(*args, **kwargs)
                except BaseException as exc:  # noqa: BLE001 - re-raised below
                    adapter._human_wait_end(record, None, exc)
                    raise
                adapter._human_wait_end(record, answer, None)
                return answer

        _failproofai_prompt.__name__ = getattr(original, "__name__", "_prompt_input")
        _failproofai_prompt.__qualname__ = "failproofai_sdk.crewai.task_human_input"
        return _failproofai_prompt

    @safe
    def _human_wait_start(self, crew):
        tracker = self._tracker
        if tracker is None:
            return None
        pause_id = uuid.uuid4().hex
        parent = self._current_agent_key()
        extra = fw_fields(
            surface="task_human_input",
            crew_name=getattr(crew, "name", None),
        )
        tracker.emit(
            "human_wait",
            pause_id,
            parent_key=parent,
            input_id=pause_id,
            prompt=self._HITL_PROMPT,
            reason=self._HITL_REASON,
            **extra,
        )
        tracker.emit(
            "agent_pause",
            pause_id,
            parent_key=parent,
            pause_id=pause_id,
            reason=self._HITL_REASON,
            **extra,
        )
        return (pause_id, parent)

    @safe
    def _human_wait_end(self, record, answer, error):
        tracker = self._tracker
        if tracker is None or record is None:
            return
        pause_id, parent = record
        extra = fw_fields(surface="task_human_input", error=_text(str(error)) if error else None)
        # agent_resume FIRST, for the same reason as the flow pair above.
        tracker.emit(
            "agent_resume",
            pause_id,
            parent_key=parent,
            pause_id=pause_id,
            reason=self._HITL_REASON,
            **extra,
        )
        tracker.emit(
            "human_input",
            pause_id,
            parent_key=parent,
            input_id=pause_id,
            response=_text(answer),
            **extra,
        )

    def _current_agent_key(self):
        """The innermost open agent span — what a blocking prompt sits inside.

        There is no event to read a parent off here, so it comes from the node
        table. Newest agent wins (a console prompt cannot interleave with
        another), except that with two crews open on two threads the newest is a
        coin flip, so an ambient session narrows it the same way
        `_root_for_current_context` does.
        """
        tracker = self._tracker
        with self._lock:
            candidates = [key for key, node in self._nodes.items() if node.kind == "agent"]
        if not candidates:
            return self._parent_key(None)
        if len(candidates) == 1 or tracker is None:
            return candidates[-1]
        ambient = tracker.identity(None, None, warn=False)
        if ambient is None:
            return candidates[-1]
        for key in reversed(candidates):
            identity = tracker.identity(key, warn=False)
            if identity is not None and identity.session_id == ambient.session_id:
                return key
        return candidates[-1]

    @safe
    def on_guardrail_started(self, source, event) -> None:
        self._hook_start(
            event,
            hook_name=getattr(event, "guardrail_name", None) or "guardrail",
            trigger_event="guardrail",
            input=None,
            extra=fw_fields(
                guardrail_type=getattr(event, "guardrail_type", None),
                retry_count=getattr(event, "retry_count", None),
            ),
        )

    @safe
    def on_guardrail_completed(self, source, event) -> None:
        # "rejected" is in the server's failure vocabulary
        # (error|failed|timeout|rejected), so a tripped guardrail paints red
        # rather than reading as a successful hook that happened to say no.
        passed = bool(getattr(event, "success", False))
        self._hook_end(
            event,
            outcome="success" if passed else "rejected",
            output=_text(getattr(event, "result", None)),
            error=_text(getattr(event, "error", None)),
            extra=fw_fields(retry_count=getattr(event, "retry_count", None)),
        )

    def _hook_start(self, event, *, hook_name, trigger_event, input, extra) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        parent = self._parent_key(event.parent_event_id)
        fields = dict(
            hook_name=hook_name,
            hook_id=event.event_id,
            trigger_event=trigger_event,
            input=input,
            **extra,
        )
        tracker.emit("hook_triggered", event.event_id, parent_key=parent, **fields)
        # A flow method is a PARENT: a `Crew.kickoff()` inside one arrives with
        # `parent_event_id` set to this event. Unless the id is a node,
        # `_parent_key` cannot see it, `on_crew_started` reads "no parent" and
        # mints a SECOND ROOT — a whole separate session for a crew that ran
        # inside the flow. See `_tool_start` for the same rule.
        self._note(event.event_id, parent, "hook")
        self._open_leaf(
            "hook_completed",
            event.event_id,
            parent,
            ("hook", hook_name),
            event.timestamp,
            {"hook_name": hook_name, "hook_id": event.event_id},
        )

    def _hook_end(self, event, *, outcome, output=None, error=None, extra=None) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        leaf = self._pop_leaf(event.started_event_id, ("hook", _hook_name_of(event)))
        if leaf is None:
            return
        with self._lock:
            self._nodes.pop(leaf.key, None)
        # duration_ms is auto-computed by the SDK from the hook_triggered we
        # emitted, and is hard-rejected from callers on hook_completed.
        tracker.emit(
            "hook_completed",
            leaf.key,
            parent_key=leaf.parent_key,
            hook_name=leaf.fields["hook_name"],
            hook_id=leaf.fields["hook_id"],
            outcome=outcome,
            output=output,
            error=error,
            **(extra or {}),
        )

    # -- tools --------------------------------------------------------------

    @safe
    def on_tool_started(self, source, event) -> None:
        self._tool_start(
            event,
            tool_name=getattr(event, "tool_name", None) or "tool",
            input=_dictify(getattr(event, "tool_args", None)),
            extra=fw_fields(
                tool_class=getattr(event, "tool_class", None),
                run_attempts=getattr(event, "run_attempts", None),
                agent_role=getattr(event, "agent_role", None),
                agent_id=getattr(event, "agent_id", None),
            ),
        )

    @safe
    def on_tool_finished(self, source, event) -> None:
        self._tool_end(
            event,
            output=_text(getattr(event, "output", None)),
            error=None,
            extra=fw_fields(
                from_cache=getattr(event, "from_cache", None),
                run_attempts=getattr(event, "run_attempts", None),
            ),
        )

    @safe
    def on_tool_error(self, source, event) -> None:
        # A tool failure the agent loop catches and retries is not a run-level
        # error, so it is reported on the tool_result and nowhere else.
        self._tool_end(
            event,
            output=None,
            error=_text(getattr(event, "error", None)) or "tool failed",
            extra=fw_fields(run_attempts=getattr(event, "run_attempts", None)),
        )

    @safe
    def on_store_started(self, source, event) -> None:
        name = STORE_TOOLS.get(type(event).__name__, "memory")
        self._tool_start(
            event,
            tool_name=name,
            input=_dictify(getattr(event, "query", None) or getattr(event, "value", None)),
            extra=fw_fields(limit=getattr(event, "limit", None), store=name),
        )

    @safe
    def on_store_finished(self, source, event) -> None:
        results = (
            getattr(event, "results", None)
            or getattr(event, "memory_content", None)
            or getattr(event, "retrieved_knowledge", None)
        )
        self._tool_end(
            event,
            output=truncate(results),
            error=None,
            extra=fw_fields(
                query_time_ms=getattr(event, "query_time_ms", None),
                save_time_ms=getattr(event, "save_time_ms", None),
                retrieval_time_ms=getattr(event, "retrieval_time_ms", None),
            ),
        )

    @safe
    def on_store_failed(self, source, event) -> None:
        self._tool_end(
            event,
            output=None,
            error=_text(getattr(event, "error", None)) or "store operation failed",
            extra={},
        )

    def _tool_start(self, event, *, tool_name, input, extra) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        parent = self._parent_key(event.parent_event_id)
        # tool_call_id is CrewAI's own event_id, verbatim: it is a uuid4, so it
        # cannot collide inside `_pending`, and it lines our rows up with the
        # framework's own logs.
        tracker.emit(
            "tool_use",
            event.event_id,
            parent_key=parent,
            tool_name=tool_name,
            tool_call_id=event.event_id,
            input=input,
            **extra,
        )
        # A tool call is a PARENT, not only a leaf. `delegate_work_to_coworker`
        # and `ask_question_to_coworker` run a whole coworker underneath the
        # call: verified on crewai 1.15.16, the delegate's
        # `AgentExecutionStartedEvent.parent_event_id` is exactly this event's id.
        # Unless that id is a node, `_parent_key` misses it, falls back to the
        # open root, and every delegated agent is re-parented onto the CREW —
        # manager and coworker rendered as siblings, which is the whole
        # hierarchical process flattened into one level.
        self._note(event.event_id, parent, "tool")
        self._open_leaf(
            "tool_result",
            event.event_id,
            parent,
            ("tool", getattr(event, "agent_role", None), tool_name),
            event.timestamp,
            {"tool_name": tool_name, "tool_call_id": event.event_id},
        )

    def _tool_end(self, event, *, output, error, extra) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        name = getattr(event, "tool_name", None) or STORE_TOOLS.get(
            type(event).__name__, "tool"
        )
        leaf = self._pop_leaf(
            event.started_event_id, ("tool", getattr(event, "agent_role", None), name)
        )
        if leaf is None:
            return
        with self._lock:
            self._nodes.pop(leaf.key, None)
        # duration_ms is hard-rejected on tool_result and is computed by the SDK
        # from the tool_use we emitted a moment ago.
        tracker.emit(
            "tool_result",
            leaf.key,
            parent_key=leaf.parent_key,
            tool_name=leaf.fields["tool_name"],
            tool_call_id=leaf.fields["tool_call_id"],
            output=output,
            error=error,
            **extra,
        )

    # -- model calls --------------------------------------------------------

    @safe
    def on_llm_started(self, source, event) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        parent = self._parent_key(event.parent_event_id)
        call_id = getattr(event, "call_id", None) or event.event_id
        task = self._task_of(event) or (None, None)
        tracker.emit(
            "model_request",
            event.event_id,
            parent_key=parent,
            model=getattr(event, "model", None),
            messages=_messages(getattr(event, "messages", None)),
            tools=_listify(getattr(event, "tools", None)),
            request_id=call_id,
            **fw_fields(
                call_id=call_id,
                temperature=getattr(event, "temperature", None),
                max_tokens=getattr(event, "max_tokens", None),
                stream=getattr(event, "stream", None),
                task_id=task[0],
                task_name=task[1],
            ),
        )
        self._open_leaf(
            "model_response",
            event.event_id,
            parent,
            ("llm", call_id),
            event.timestamp,
            {"model": getattr(event, "model", None), "request_id": call_id},
        )

    @safe
    def on_llm_completed(self, source, event) -> None:
        usage = getattr(event, "usage", None)
        input_tokens, output_tokens, normalized = _tokens(usage)
        self._model_end(
            event,
            content=_text(getattr(event, "response", None)),
            stop_reason=getattr(event, "finish_reason", None),
            error=None,
            extra=dict(
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                usage=normalized or None,
                **fw_fields(
                    usage_raw=usage if isinstance(usage, dict) else None,
                    response_id=getattr(event, "response_id", None),
                    call_type=_enum_value(getattr(event, "call_type", None)),
                ),
            ),
        )

    @safe
    def on_llm_failed(self, source, event) -> None:
        # Reported on the model_response, which is why `error` was added to that
        # event: a failed LLM call otherwise paints the row red but not the span.
        self._model_end(
            event,
            content=None,
            stop_reason="error",
            error=_text(getattr(event, "error", None)) or "llm call failed",
            extra={},
        )

    def _model_end(self, event, *, content, stop_reason, error, extra) -> None:
        tracker = self._tracker
        if tracker is None:
            return
        call_id = getattr(event, "call_id", None)
        leaf = self._pop_leaf(event.started_event_id, ("llm", call_id))
        if leaf is None:
            return
        stream = self._pop_stream(call_id)
        fields = dict(extra)
        if stream is not None:
            chunks, first_ts = stream
            fields.update(
                fw_fields(
                    streamed=True,
                    chunks=chunks,
                    ttft_ms=ms(first_ts - leaf.started) if first_ts is not None else None,
                )
            )
        # duration_ms is NOT guarded on model_response, and `durationOf` prefers
        # the closing event's value over end-start — which is what keeps model
        # durations honest even when the dashboard's FIFO pairing brackets the
        # wrong pair. It must be an int: the server's JSON parser drops floats
        # and would silently NULL the column.
        tracker.emit(
            "model_response",
            leaf.key,
            parent_key=leaf.parent_key,
            model=getattr(event, "model", None) or leaf.fields["model"],
            request_id=leaf.fields["request_id"],
            content=content,
            stop_reason=stop_reason,
            error=error,
            duration_ms=ms(event.timestamp - leaf.started),
            **fields,
        )

    @safe
    def on_llm_chunk(self, source, event) -> None:
        """Emits nothing. Counts chunks and stamps time-to-first-token, once."""
        key = getattr(event, "call_id", None) or getattr(event, "parent_event_id", None)
        if key is None:
            return
        with self._lock:
            entry = self._streams.get(key)
            if entry is None:
                while len(self._streams) >= _MAX_STREAMS:
                    self._streams.pop(next(iter(self._streams)), None)
                self._streams[key] = [1, event.timestamp]
            else:
                entry[0] += 1

    def _pop_stream(self, call_id):
        if call_id is None:
            return None
        with self._lock:
            entry = self._streams.pop(call_id, None)
        return (entry[0], entry[1]) if entry else None


# ---------------------------------------------------------------------------
# The listener
# ---------------------------------------------------------------------------

def event_class(name: str):
    """The event class `name`, or None.

    TWO namespaces, because crewai has two and neither is complete.
    `crewai.events.event_types` is the flat re-export the bulk of the table
    resolves against, but the flow events — `HumanFeedbackRequestedEvent` among
    them — are NOT in it; they are reachable only through `crewai.events`, whose
    module-level `__getattr__` imports them lazily from
    `crewai.events.types.flow_events`.

    Resolving against `event_types` alone is not an error you would see: the
    lookup returns None, `probe()` disables that one hook, and the adapter
    carries on recording everything else. The HITL events were mapped and
    silently never registered until this existed. `getattr`, never `dir()` —
    a lazy re-export does not appear in `dir()`.
    """
    return getattr(_ct, name, None) or getattr(_ce, name, None)


class FailproofAICrewListener(BaseEventListener):
    """Registers one handler per event class on the module-level bus.

    `BaseEventListener.__init__` is what performs the registration (it calls
    `setup_listeners` with the `crewai_event_bus` singleton), so constructing
    the instance *is* the install step — and the instance has to be kept alive
    by the adapter or it is garbage collected and silently stops working.

    Every handler is `async def` for the ordering reason in the module
    docstring, and does nothing but call a `safe`-wrapped translator, so a bug
    in this file can never take down the customer's crew.
    """

    def __init__(self, adapter: _CrewAIAdapter) -> None:
        self._adapter = adapter
        self._registered: list[tuple[type, Any]] = []
        super().__init__()

    def setup_listeners(self, crewai_event_bus) -> None:
        for class_name, method_name in TABLE:
            klass = event_class(class_name)
            if klass is None:
                # Tier 3: one missing event class disables one hook, never the
                # whole adapter — the other 90% of the events are still correct.
                _compat.probe(NAME, class_name, lambda: False)
                continue
            handler = self._make_handler(getattr(self._adapter, method_name), method_name)
            crewai_event_bus.register_handler(klass, handler)
            self._registered.append((klass, handler))

    @staticmethod
    def _make_handler(translator, method_name):
        async def _failproofai_handler(source, event):
            translator(source, event)

        _failproofai_handler.__name__ = f"failproofai_{method_name}"
        _failproofai_handler.__qualname__ = f"failproofai_sdk.crewai.{method_name}"
        return _failproofai_handler

    def teardown(self) -> None:
        """`crewai_event_bus.off()` for everything `setup_listeners` added."""
        for event_class, handler in self._registered:
            try:
                crewai_event_bus.off(event_class, handler)
            except Exception:  # pragma: no cover - teardown must never raise
                logger.warning(
                    "failproofai_sdk: could not unregister the crewai handler for %s",
                    getattr(event_class, "__name__", event_class),
                    exc_info=True,
                )
        self._registered.clear()

    def handlers(self) -> tuple[tuple[type, Any], ...]:
        """(event class, handler) pairs currently registered. For tests."""
        return tuple(self._registered)


# ---------------------------------------------------------------------------
# Payload helpers
# ---------------------------------------------------------------------------

def _text(value) -> "str | None":
    if value is None:
        return None
    if isinstance(value, str):
        return truncate(value)
    raw = getattr(value, "raw", None)
    return truncate(raw if isinstance(raw, str) else str(value))


def _first_text(mapping) -> "str | None":
    """A goal string for a crew or flow, from whatever inputs it was given."""
    if isinstance(mapping, dict):
        for value in mapping.values():
            if isinstance(value, str) and value.strip():
                return truncate(value)
    return None


def _dictify(value) -> "dict | None":
    """`input=` is declared `dict | None`; a bare string would break the shape.

    CrewAI hands `tool_args` over as the raw JSON string the model produced, so
    it is decoded when it decodes: an object in the payload is queryable with
    `payload_key_expr`, a JSON-string-inside-a-string is not.
    """
    if value is None:
        return None
    if isinstance(value, dict):
        return truncate(value)
    if isinstance(value, str):
        stripped = value.strip()
        if stripped.startswith("{"):
            try:
                decoded = json.loads(stripped)
            except ValueError:
                decoded = None
            if isinstance(decoded, dict):
                return truncate(decoded)
        return {"input": truncate(value)}
    return {"input": truncate(str(value))}


def _listify(value) -> "list | None":
    if value is None:
        return None
    return truncate(list(value) if isinstance(value, (list, tuple)) else [value])


def _messages(value) -> "list | None":
    """`messages=` is declared `list[dict]`; CrewAI also allows a bare string."""
    if value is None:
        return None
    if isinstance(value, str):
        return [{"role": "user", "content": truncate(value)}]
    return _listify(value)


def _tool_names(tools) -> "list | None":
    if not tools:
        return None
    return [getattr(tool, "name", None) or type(tool).__name__ for tool in tools]


def _enum_value(value):
    return getattr(value, "value", value) if value is not None else None


def _hook_name_of(event) -> "str | None":
    return (
        getattr(event, "method_name", None)
        or getattr(event, "guardrail_name", None)
        or "guardrail"
    )


# The usage dict is whatever the provider returned, so both spellings are in the
# wild and neither is guaranteed. Reading only one of them reports zero tokens
# for half the providers, at HTTP 200, forever.
_INPUT_KEYS = ("prompt_tokens", "input_tokens", "promptTokens", "inputTokens")
_OUTPUT_KEYS = ("completion_tokens", "output_tokens", "completionTokens", "outputTokens")
_TOTAL_KEYS = ("total_tokens", "totalTokens")


def _tokens(usage):
    """(input_tokens, output_tokens, normalized_usage_dict)."""
    if not isinstance(usage, dict):
        return None, None, {}
    input_tokens = _count(usage, _INPUT_KEYS)
    output_tokens = _count(usage, _OUTPUT_KEYS)
    total = _count(usage, _TOTAL_KEYS)
    if total is None and (input_tokens is not None or output_tokens is not None):
        total = (input_tokens or 0) + (output_tokens or 0)
    normalized = {}
    for key, value in (
        ("input_tokens", input_tokens),
        ("output_tokens", output_tokens),
        ("total_tokens", total),
    ):
        if value is not None:
            normalized[key] = value
    return input_tokens, output_tokens, normalized


def _count(usage, keys):
    for key in keys:
        value = usage.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, int):
            return value
        if isinstance(value, float):
            return int(value)
        if isinstance(value, str) and value.isdigit():
            return int(value)
    return None


adapter = _CrewAIAdapter()


# ---------------------------------------------------------------------------
# Self Reports: the ready-made report tool
# ---------------------------------------------------------------------------

def _report_identity():
    """The identity of the CrewAI agent running this tool, if recorded.

    CrewAI keeps its own event-scope stack on a contextvar. Inside a tool's
    `_run` the top is the tool usage (a leaf, not a node), so walk down to the
    nearest scope this adapter has as a node: the agent execution that called
    the tool. The stack itself is private to crewai, so a missing one falls
    back to the public `get_current_parent_id()` and the adapter's own
    root-fallback.
    """
    tracker = adapter._tracker
    if tracker is None:
        return None
    from crewai.events import event_context

    key = None
    stack = getattr(event_context, "_event_id_stack", None)
    if stack is not None:
        with adapter._lock:
            for entry in reversed(stack.get()):
                event_id = entry[0] if isinstance(entry, tuple) else entry
                if event_id in adapter._nodes:
                    key = event_id
                    break
    if key is None:
        key = adapter._parent_key(event_context.get_current_parent_id())
    if key is None:
        return None
    return tracker.identity(None, key, warn=False)


def _report_call_id() -> "str | None":
    """The id of the CrewAI tool usage running this tool, or None.

    CrewAI pushes a `tool_usage_started` scope (its event's `event_id`)
    synchronously when it emits the event, before the tool runs; that id is
    the `tool_call_id` this adapter records the `tool_use` under. It is read
    here because the adapter's own handler runs on CrewAI's event bus and may
    record that `tool_use` after the report.
    """
    if adapter._tracker is None:
        # Not instrumented: no `tool_use` carries this id, so it joins nothing.
        return None
    from crewai.events import event_context

    stack = getattr(event_context, "_event_id_stack", None)
    if stack is None:
        return None
    for entry in reversed(stack.get()):
        if isinstance(entry, tuple) and len(entry) == 2 and entry[1] == "tool_usage_started":
            return entry[0] if isinstance(entry[0], str) and entry[0] else None
    return None


def _never_cache(_args=None, _result=None) -> bool:
    """The report tool's `cache_function`: every call must run and record."""
    return False


_context_tool_classes: dict = {}


def _context_preserving(structured):
    """`structured` with an `ainvoke` that runs the tool in the caller's context.

    CrewAI before 1.15 runs a sync tool's function through `run_in_executor`
    without copying the context, so the report tool's `_run` saw an empty
    CrewAI event stack in a fresh worker thread and could take another,
    newer crew's identity. `asyncio.to_thread` copies the context (what 1.15+
    does itself). Same validation and usage counting: it calls the tool's own
    sync `invoke`. Left unchanged if the instance cannot take the subclass.
    """
    import asyncio

    base = type(structured)
    cls = _context_tool_classes.get(base)
    if cls is None:
        async def ainvoke(self, input, config=None, **kwargs):  # noqa: A002 - CrewAI's name
            return await asyncio.to_thread(self.invoke, input, config, **kwargs)

        cls = type(base.__name__, (base,), {"__module__": __name__, "ainvoke": ainvoke})
        _context_tool_classes[base] = cls
    try:
        object.__setattr__(structured, "__class__", cls)
    except TypeError:
        logger.debug("failproofai_sdk: could not wrap CrewAI's structured tool", exc_info=True)
    return structured


def self_report_tool(
    *,
    session_id: "str | None" = None,
    agent_id: "str | None" = None,
    categories: "list[dict] | None" = None,
    guidance: "str | None" = None,
):
    """The FailproofAI report tool as a CrewAI `BaseTool` instance.

        from failproofai_sdk.integrations.crewai import self_report_tool
        Agent(role=..., goal=..., tools=[*my_tools, self_report_tool()])

    The schema and description come from `self-report.json` (or the defaults),
    read when the tool is built. Identity: the factory's `session_id` /
    `agent_id`, else the crew run this adapter is recording (when instrumented),
    else the ambient scope, else "unattributed". Always returns `"Recorded."`.
    Never cached, and run in the caller's context on CrewAI's async path.
    """
    from crewai.tools import BaseTool

    from failproofai_sdk import _self_report

    spec = _self_report.self_report_spec(categories=categories, guidance=guidance)
    names = list(spec["input_schema"]["properties"]["category"]["enum"])
    extra = framework_fields(NAME, DIST)

    def _run(self, category, detail) -> str:
        identity = None
        tool_call_id = None
        try:
            identity = _report_identity()
            tool_call_id = _report_call_id()
        except Exception:  # noqa: BLE001 - identity is best-effort; the report is not
            logger.debug("failproofai_sdk: could not resolve the report's crew run", exc_info=True)
        return _self_report.record_framework_call(
            category, detail, identity=identity, session_id=session_id,
            agent_id=agent_id, tool_call_id=tool_call_id, fields=extra,
            categories=names,
        )

    _run.__annotations__ = _self_report.framework_signature(names)

    def to_structured_tool(self):
        return _context_preserving(BaseTool.to_structured_tool(self))

    tool_cls = type(
        "FailproofAIReportTool",
        (BaseTool,),
        {
            "__module__": __name__,
            "__doc__": "Report to FailproofAI that the agent is stuck.",
            "__annotations__": {"name": str, "description": str},
            "name": spec["name"],
            "description": spec["description"],
            "_run": _run,
            "to_structured_tool": to_structured_tool,
        },
    )
    # Never cached: CrewAI's cache would answer a repeated report (same
    # arguments) with the stored "Recorded." and the report would not be made.
    return tool_cls(cache_function=_never_cache)
