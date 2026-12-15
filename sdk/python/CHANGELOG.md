# Changelog — `failproofai-sdk`

The telemetry SDK, imported as `failproofai_sdk`. Released independently of the
`failproofai` npm package and of its sibling `fp-cloud-cli`, so the versions here line
up with neither.

Headings are `## <version> — <YYYY-MM-DD>`, and the section matching the version
in `failproofai_sdk/_version.py` becomes that release's GitHub Release body. A
release whose section is missing or empty is refused before anything is built —
see `scripts/changelog-section.py`.

## 0.0.1b11 — 2026-12-15

Open for the next release. `0.0.1b10` published on 2026-12-15 and the `bump` job
moved the version here automatically; nothing has landed against `0.0.1b11` yet.
Add entries as changes merge — this section becomes the GitHub Release body when
it ships.

## 0.0.1b10 — 2026-12-15

### Breaking

- The customer is written as `customer` (was `customer_id`), and what you configure
  wins. `session(customer=...)` names it (`customer_id=` is still accepted as an older
  name); `configure(customer_field=...)` copies a field of your own into it. Both now
  apply to every event, even one that carries its own `customer_id`, `tenant_id` or
  `account_id`: those are left as they are, and FailproofAI Cloud reads `customer`
  before them. Only a `customer=` a call passes itself is kept as it is. Needs the
  Cloud release that reads `customer`.

## 0.0.1b9 — 2026-12-15

### Features

- **Customers: name the customer a run served.**
  `failproofai_sdk.session(customer_id=str(customer.id))` puts `customer_id` on
  every event in the session, including events from threads you hand off to with
  `propagate()`. `customer_id` must be a non-empty string, so convert a numeric
  id. Failproof AI Cloud shows the customer on the session, filters sessions,
  evaluations and insights by it, and counts how many customers an alert or audit
  finding affected. (#1159)
- **Customers: or point at a field you already send.**
  `failproofai_sdk.configure(customer_field="tenant_id")` (or a dotted path, such
  as `"meta.tenant.id"`) copies that field's value onto every event that holds one,
  as `customer_id`; the field itself is sent unchanged.
  `FAILPROOFAI_CUSTOMER_FIELD=tenant_id` does the same without a code change. When
  more than one names the customer, the first of these wins: `customer_id` or
  `account_id` passed on the event itself, then `customer_field`, then the
  customer of the `session` the event is in. Events that already carry
  `account_id` or `customer_id` need no setup: Cloud reads those by default. (#1159)

### Dependencies

- filelock 4.3.3 in the locked development dependencies, for published
  advisories. (#1134)

## 0.0.1b8 — 2026-12-02

### Fixes

- **Evaluator: a result not named after its eval key says so.** A run whose
  result has nothing under its eval key, or has it as the wrong kind, now fails
  with error code `result_misnamed` and a message naming what was expected and
  what came back, e.g. ``result must be named `my_check` (score); got
  `calls_counted` (metric)``. Before, every such run failed as "evaluation raised
  ValueError". The message is built from result keys and kinds only.
- **Evaluator: a condition the lease cut off is no longer blamed on its author.**
  A condition that runs out of the assignment's lease, or that waits for a
  sandbox slot behind other work, is skipped as `lease_exhausted`, not
  `condition_error`. A condition that raises or runs past its own timeout is
  still `condition_error`.
- **Evaluator: conditions fit the lease.** A condition that only compares
  `session.agent_id` with string literals (`==`, `!=`, `in`, `not in`, and `and`,
  `or`, `not` over those) is settled in the worker, with no sandbox. When less
  than 45 seconds of a lease are left before the plan, the worker asks the server
  to extend it (`POST /v1/evaluator/assignments/{id}/extend`), waiting no longer
  than the time left before the plan must be sent. A server without that route
  answers 404, and the worker stops asking.
- **Evaluator: every skipped condition carries a short reason.** The plan sends
  `error_type` beside the skip code: `timed_out`, `rejected`, `lease_deadline`,
  `no_sandbox_slot`, `worker_busy`, or the exception's type name. A
  `TimeoutError` the condition raises itself is its own error, reported by
  that name, never as running out of lease. It is never the exception's
  text, and is left off when there is none. The "evaluator condition failed" log
  line now names the eval key, its version and the reason.

- Self Reports obeys "off" on a machine not connected to FailproofAI Cloud: after
  `failproofai self-report disable`, or with a `self-report.json` that cannot be
  read, the report tool still answers `Recorded.` and records nothing. No file
  still means on, unless `config.json` sets `selfReport.enabled` to `false`, and a machine connected to FailproofAI Cloud is always on. New
  `failproofai_sdk.self_report_enabled()` tells you which. The Pydantic AI
  capability leaves the tool out while it is off.

## 0.0.1b7 — 2026-10-16

### Features

- **Self Reports.** A tool the agent calls when it is stuck, recorded as a new
  `self_report` event (`category`, `detail`, `source: "sdk"`, optional
  `tool_call_id`) in the current session and agent scope. New API:
  `failproofai_sdk.self_report()` / `event.self_report()`, `self_report_spec()`,
  `openai_tool()`, `openai_responses_tool()`, `anthropic_tool()`,
  `handle_tool_call()` (always answers `Recorded.`, never raises into the agent
  loop) and `is_self_report_tool()`. Ready-made tools:
  `integrations.<langchain|crewai|llama_index|pydantic_ai>.self_report_tool()`,
  and the Pydantic AI capability adds it with `FailproofAI(self_report=True)` /
  `instrument("pydantic_ai", self_report=True)`. Categories and guidance come from
  `$FAILPROOFAI_HOME/self-report.json`, else six defaults. A report with no
  session bound matches an open tool call only within one session (never the
  newest of several), and open calls are tracked per session; a `tool_call_id`
  open in several sessions is never resolved by the tool name instead, and with
  an explicit session the call id is taken only from the one open report call of
  that session and agent. `detail` is cut to 2000 code points with no lone
  surrogate, as the daemon cuts it, and never with part of a token left at the
  end: a credential running past the cut is dropped whole, so upload redaction
  still recognises what is kept (a detail that is one long token reads
  `[detail cut]`). `openai_responses_tool()` sets
  `strict: True`. `uninstrument("pydantic_ai")` leaves runs of a hand-attached
  `FailproofAI()` to finish. The CrewAI tool is never cached and runs in the
  caller's context on CrewAI's async path. Still no runtime dependencies.

### Dependencies

- **The CrewAI extra no longer brings ChromaDB.** crewai 1.15.44 made `chromadb` an
  optional extra of its own, and the dev/test lockfile moved to it, dropping
  chromadb 1.5.9 and the four advisories against it that had no fixed version
  (they were allow-listed until 2026-11-20). `failproofai-sdk[crewai]` still accepts
  `crewai>=1.13,<2`; nothing about the SDK itself changes.

### Requires Python 3.11 or newer

- **Python 3.10 is no longer supported.** It reached end of life in October 2026,
  and the libraries the framework extras pull in have started leaving it: the
  fixes for 47 advisories against Pillow and filelock ship only in releases that
  require Python 3.11. `requires-python` is now `>=3.11`. On 3.10, pip keeps
  installing `0.0.1b6`, the last release that supports it. The SDK still has no
  runtime dependencies, and nothing else about it changes.

## 0.0.1b6 — 2026-10-15

### Features

- **OpenTelemetry spans to FailproofAI Cloud, without a network call in your
  process.** `OtelSpanExporter` (and `instrument("otel")`, which adds it as a span
  processor) writes each finished batch of spans as OTLP/JSON to the local spool
  (`~/.failproofai/state/spool-otlp`); the failproofai daemon delivers it to Cloud
  with the machine's key and retries if Cloud is unreachable. OpenTelemetry stays
  optional: nothing is imported until you ask for it, and the SDK keeps zero
  required dependencies.

### Fixes

- **A blank `FAILPROOFAI_HOME` no longer means the current directory.** An empty or
  whitespace-only value made the exporter spool into `./state/spool-otlp`, where the
  daemon never reads, and the custom-agents and redaction lookups treat it the same
  way. Blank now means unset everywhere.

## 0.0.1b5 — 2026-09-22

Open for the next release. `0.0.1b4` published on 2026-09-22 and the `bump` job
moved the version here automatically; nothing has landed against `0.0.1b5` yet.
Add entries as changes merge — this section becomes the GitHub Release body when
it ships.

## 0.0.1b4 — 2026-09-12

Open for the next release. `0.0.1b3` published on 2026-09-12 and the `bump` job
moved the version here automatically; nothing has landed against `0.0.1b4` yet.
Add entries as changes merge — this section becomes the GitHub Release body when
it ships.

## 0.0.1b3 — 2026-09-08

### Fixes

- Redact common credential shapes before SDK events reach the on-disk spool.
  The daemon already exposes `collector.redact`, but SDK-written batches could
  contain raw API keys, bearer tokens, JWTs, or secret assignments at rest until
  upload. The SDK now applies the same deterministic minimal rules before each
  JSONL write, defaults safely to redaction when configuration is absent or
  malformed, and honors `collector.redact: off` when verbatim capture is
  explicitly required. The daemon repeats the pass before upload as defence in
  depth for batches written by older SDK versions.
- **`None` on a promoted column is now dropped and warned about, not refused.**
  A promoted key left at `None` in `**fields` reached the wire as an explicit
  JSON `null`, so `_validate_promoted_string` refused it outright. But `None` is
  how a caller says *I have no value*, and the refusal landed inside their emit
  helper — which swallows telemetry errors, because telemetry must not break a
  run. The event vanished with nothing logged.

  `agent_end(error_type=None)` is the shape **every successful run** produces:
  `error_type` is populated only on a failing outcome. Found against a real
  multi-agent app, where it silently dropped `agent_end` for every session that
  succeeded — leaving each one with a dangling `agent_start`, no outcome, and no
  evaluation, since the server triggers evaluation on `agent_end`.

- **The same fix closes the mirror bug on promoted numerics.** `_build` omits
  `None` only from a dataclass's named `specifics`; `extra` is merged verbatim.
  So `duration_ms=None` was dropped when passed as a named parameter and written
  as an explicit `null` when passed through `**fields` — the same value, two
  outcomes, decided by which door it came through.

  Both paths now agree: for a promoted column, no value means no key. Nothing
  that worked before changes, and no explicit `null` reaches a promoted column
  from either direction.

## 0.0.1b2 — 2026-08-25

- Retire the old inbound evaluator boundary and add evaluator authoring plus the
  outbound-only v2 worker runtime under the lazy `failproofai_sdk.evaluator`
  namespace.
- Harden the managed-evaluator source sandbox against a class of escapes an
  adversarial review found: `str.format`/`format_map` C-level field traversal,
  generator/frame introspection (`gi_frame.f_globals`) that reached the eval
  globals and could poison a process-shared namespace across evaluations, and
  `type.mro()` type-object reach. Attribute access is now **default-deny** (an
  allowlist of the transcript data surface plus pure string/collection methods,
  so every current and future introspection attribute is rejected), each eval
  runs with **fresh per-call globals**, and a result whose text embeds a runtime
  object repr (`<... at 0x...>`, a heap-pointer/ASLR disclosure that falls out of
  any bound method's repr) is rejected at the output boundary. `enumerate` and
  bare generator expressions are no longer permitted — both were gratuitous
  pointer-repr sources; use `range(len(...))` and list/set/dict comprehensions.
- Report **why** a server-authored definition was rejected. Every failure
  collapsed to `evaluation raised <TypeName>`, so a hosted definition that can
  never run reported only `evaluation raised UnsafeEvaluatorSource` — on every
  session, forever, with nothing telling the author what was wrong. It matters
  because the server accepts any source passing its size and key checks and does
  not validate the sandbox's single-expression grammar, so a structurally
  unrunnable definition is published successfully and then fails silently.
  `UnsafeEvaluatorSource` now carries its detail (`evaluator_source must be one
  expression`), bounded to `MAX_ERROR_MESSAGE_BYTES`. Deliberately narrower than
  the generic handler, which still reports the type name only: this exception is
  raised by our own validator before any customer source executes and describes
  the source's shape, so it embeds no transcript content.
- Scrub the sandbox child's environment. `subprocess.Popen` inherited
  `os.environ`, so the process executing untrusted server-authored source ran
  with `FAILPROOFAI_EVALUATOR_TOKEN` in its environment — on the managed pod,
  the cross-tenant credential. Defence in depth rather than a live escape (the
  AST allowlist and empty `__builtins__` already stop a managed expression
  reaching `os.environ`): a future gap there can no longer be escalated into
  credential theft. Only what the interpreter needs is forwarded, `PYTHONPATH`
  included.
- Contain a poison managed definition to its own run: source is now compiled
  lazily inside the per-run executor, so a definition the sandbox rejects
  dead-letters as one bounded `failed`/`eval_error` run instead of crashing the
  assignment task and forcing it to be reclaimed until its attempt budget runs
  out.
- Run managed (server-authored) evaluations in a **killable fork+exec'd
  subprocess** with hard `RLIMIT_CPU` + `RLIMIT_AS` + a parent wall-clock kill —
  so a compute/memory bomb in a hosted definition (`sum(range(10**20))`) can no
  longer exhaust the worker (SEC-001). Cancelling an in-process thread does not
  stop it; a fresh subprocess the kernel bounds and the parent terminates does. A
  plain `os.fork()` would deadlock — the worker is multi-threaded (asyncio loop,
  executor, writer) and forking one hangs the child on an inherited lock — so the
  sandbox execs a fresh `python -m ..._sandbox_runner` that sets its own limits;
  the transcript crosses in via `to_wire`, only the result crosses back. The
  effective budget is **clamped to a hard ceiling** (`MAX_SANDBOX_TIMEOUT_SECONDS`,
  60s) so a large server-provided `timeout_seconds` cannot remove the bound.
  Managed conditions, which previously ran with no timeout at all, are sandboxed
  the same way. The result crossing back is **bounded on both sides** — the child
  validates it (`result_items`, the 25-result limit) and refuses to serialize
  anything over 1 MiB, and the parent reads at most that before killing the child
  — so an oversized result (`metrics={str(x): 1 for x in range(100000)}`) cannot
  OOM the worker either. The per-sandbox address space is capped (512 MiB) and the number of concurrent sandbox processes is bounded (a semaphore), so the AGGREGATE memory is bounded independent of the worker's `max_concurrency` — a fleet of concurrent runs can't OOM the host. Fails **closed** (`EvaluationSandboxUnavailable`) if the
  sandbox cannot be spawned or the transcript cannot be serialized. Defense in depth at
  compile time: reject `**` with a large/non-constant exponent and cap total AST
  size. A managed condition the sandbox rejects now dead-letters as
  `condition_error` instead of stranding the assignment. Only server-authored
  source is isolated this way; customer evaluators still run in-process.
- Require `execution_mode` on the wire instead of coercing a falsy/missing value
  to `local` — a malformed value silently ran a `python` definition down the
  customer path (or vice-versa); it is now a hard protocol error.
- Count the sandbox-slot wait against the execution timeout (SEC-001). `_run_sandboxed`
  acquired the `MAX_CONCURRENT_SANDBOXES` slot with an UNBOUNDED wait and only started
  its wall-clock deadline afterward — so a run queued behind busy slots could, after the
  runtime's `asyncio.wait_for` already reported it timed out (that cancels only the
  awaiter, not the executor thread), still acquire a slot and launch a sandbox; 28
  threads could pile up behind 4 long sandboxes and starve the worker (conditions have
  no runtime-level wait at all). One wall-clock deadline now covers BOTH the slot wait
  and execution: the slot is acquired with the remaining budget, and on timeout the run
  raises `EvaluationTimeout` **without spawning a child**. Regression test: more
  concurrent compute bombs than slots all resolve within ~one budget, not N serialized
  budgets.
- A managed (`python`) definition's applicability is now governed by the SERVER's
  `condition_source`, never a colliding local condition (COR-001). `process_assignment`
  keyed the local-definition lookup on `(eval_key, eval_version)` alone and selected
  `local.condition` whenever a local definition with that key existed — so a managed
  definition whose server condition was false could be forced to run anyway if the
  worker had also registered a local definition under the same key whose condition was
  true, executing server-managed source against the operator's intent. Condition
  selection now branches on `execution_mode`, mirroring the evaluator branch: `LOCAL`
  uses `local.condition`, `PYTHON` compiles and runs the server's `condition_source`
  regardless of any key collision. Regression test: identical local+managed keys, local
  condition true and managed false, asserts the definition is skipped and no managed run
  is submitted.
- Recognize the server's `incomplete_plan` terminal error (API-001). The server rejects a
  plan that fails to cover every snapshotted definition with `422 incomplete_plan`; that
  code is now in the SDK's `ERROR_SPECS` mirror and the shared `contract.json` fixture
  (byte-identical with the server's), so a worker no longer treats a valid server-defined
  failure as an unrecognized error. The fixture-equality test covers it.
- Close a heap-address disclosure bypass in the managed-source sandbox
  (adversarial-audit SEC). The output-boundary guard that rejects a `<obj at 0xADDR>`
  repr in a result field was anchored on the literal `<`, so an allow-listed
  `str(payload.get).replace("<", "")` — or an f-string / `%`-format of a bare bound
  method — kept the live heap address while stripping the match, leaking an
  ASLR/memory-layout primitive of the sandbox process into a persisted result. The fix
  moves the defense to compile time: a bound method (the only reachable value with a
  pointer repr — the transcript and result types are all frozen, pointer-free
  dataclasses) may now only be **called**, never referenced as a bare value, so no
  reachable value can carry a pointer repr through `str()`, an f-string, or `%`. The
  output-boundary scan is kept and broadened (no longer requires the leading `<`) as
  defense in depth. Legitimate evaluations — which call methods and read data
  attributes — are unaffected; regression tests cover the `.replace("<","")`, f-string,
  and `%` bypasses and confirm called-method/data-attribute stringification still works.
- Switch the worker from long-polling to **normal (short) polling**, matching the
  cadence of our other cloud surfaces. `claim` no longer sends `wait_seconds` and
  the server returns immediately; when a claim comes back empty the worker sleeps
  the server-advertised `poll_interval_seconds` (from the register response,
  default 10 s) before polling again, instead of holding a request open for up to
  25 s. Removes the `claim_wait_seconds` config knob and the
  `request_timeout_seconds > claim_wait_seconds` constraint; the poll cadence is
  now tuned centrally by the server, not per worker.
- Bound the pre-plan condition phase by the assignment lease (hermes advisory).
  Conditions were evaluated serially with no lease awareness before the plan was
  created, and a managed condition could run its full sandbox budget — so a few
  near-budget conditions could burn the whole lease before the plan request and
  the server would fence the plan as `lease_lost`, reclaiming the assignment in a
  loop instead of submitting a result. Each condition is now capped to the lease
  time remaining before a plan-submission margin (using `lease_expires_at` when it
  is in the future, else the negotiated lease duration), and once that budget is
  gone the remaining conditions are skipped as `lease_exhausted` rather than run.
  Local conditions, which previously had no timeout at all, are bounded the same
  way. The complete fix — renewing the lease *during* the condition phase — needs
  a server-side pre-plan heartbeat and is tracked separately.
- Make a timed-out **synchronous** evaluator observable and stop it starving the
  worker (hermes advisory). A synchronous evaluator that overruns its timeout runs
  in the executor thread and cannot be cancelled (CPython cannot interrupt a
  running thread), so its thread was permanently lost; with the pool sized to the
  concurrency limit, one such orphan on a single-slot worker silently stopped all
  further local evaluation. The eval executor now carries headroom over the
  semaphore so an orphaned thread does not immediately starve live capacity — the
  semaphore stays the real concurrency bound — and each orphan increments
  `sync_evaluations_orphaned` and logs a warning naming the evaluator, so a hung
  one is findable. This is a finite cushion, not a cure for a permanently-blocked
  evaluator; prefer `async def` evaluators (cooperatively cancellable) or managed
  `python` evaluators (subprocess-isolated, hard-killed) for long or untrusted work.
- Let a managed source's list/set/dict comprehension read `session` on CPython
  3.10/3.11 (hermes COR-001). The sandbox eval put `session` in the eval *locals*,
  but a comprehension runs in its own scope and resolves a free name like
  `session` from *globals* — so on 3.10 (a supported version) an allowed source
  such as `all([session.event_count > 0 for i in range(1)])` raised `NameError`.
  `session` now goes in a fresh per-call globals mapping and both eval paths use
  empty locals, which keeps isolation and works across 3.10–3.14. Regression test
  runs on the whole version matrix.

## 0.0.1b1 — 2026-08-24

The first release under this name. Everything below describes the package as it
now ships rather than a change against a previous `failproofai-sdk`, because
there is no previous one.

### The distribution name

- **This package was `agenteye` inside the private monorepo, and that name is not
  safe to keep.** `agenteye` on public PyPI resolves to a stranded build of a
  different thing — an old CLI, last published there at `0.1.22` — and PyPI never
  releases a version for reuse. Because pip resolves the highest version under a
  name, `pip install agenteye` on a machine already running the pre-rename SDK
  installed that CLI build *over* it: same distribution name, higher version, so
  pip treated it as an upgrade and the working `import agenteye` stopped working.
  Renaming to `failproofai-sdk` is what makes that unreachable.
- **Versioning restarts at `0.0.1b1`.** The pre-rename package had reached
  `0.0.1b14`, but that history lives entirely under `agenteye`; carrying the
  number across would claim fourteen releases of a name that has had none.
  `b1` is a PEP 440 pre-release, which — PyPI having no dist-tags — is the only
  channel marker there is. See `scripts/python-version.py` for the scheme.
- **Migrating is two mechanical changes:** `pip uninstall agenteye && pip install
  failproofai-sdk`, then `import agenteye` → `import failproofai_sdk`. Every
  method name, argument and emitted field is unchanged, and so is
  `AGENTEYE_ENVIRONMENT`, which is a contract with a daemon that releases
  separately. `skill/references/install.md` covers the whole path.

### What it does

- Fifteen event methods across six families, with `duration_ms` computed
  automatically by pairing start/end events. The wire format is frozen
  byte-for-byte by `tests/test_wire_format.py` — `to_dict()` **is** the format.
- Four framework adapters — LangChain/LangGraph, CrewAI, LlamaIndex, Pydantic AI
  — all shipped in the base wheel and lazy-imported. The `[langchain]`-style
  extras pull in the *framework*, never the adapter, so most users never need one.
- **Zero runtime dependencies, enforced rather than asserted.** This installs into
  other people's agent processes, where any dependency of ours becomes a version
  constraint on their application. `tests/test_zero_dependencies.py` fails if one
  is ever declared or imported, and the release pipeline installs the built wheel
  with `--no-deps` to prove the claim against the artifact rather than the source.

### Spool location

- **The default spool root is `~/.failproofai/custom-agents`**, not `~/.agenteye`.
  It must agree exactly with `customAgentsDir()` in `src/hooks/fp-home.ts` and
  `custom_agents_events_dir()` in `crates/fpai-collect/src/config.rs`, because a
  disagreement means the SDK writes where no daemon reads, with **no error on
  either side**. `tests/test_spool_contract.py` checks the Rust and the TypeScript
  directly and never skips.
- **`AGENTEYE_HOME` no longer moves this SDK's spool.** It used to sit above the
  default, so exporting it for `agenteye-collector` — the component that genuinely
  reads it — relocated the SDK as an unasked-for side effect. Resolution is now
  `configure(base_dir=...)`, else `~/.failproofai/custom-agents`, with
  `$FAILPROOFAI_HOME` moving the umbrella and never the spool out of it.
- A machine that has only ever run this SDK stays indistinguishable, to every
  other component, from one that has run nothing: the spool path is the only
  thing created, and none of the layout landmarks the CLI's `detectLayout()`
  reads are ever written. `tests/test_spool_creation.py` asserts the exact set of
  paths that appear.
