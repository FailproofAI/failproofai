"""Telemetry for AI agents: emit events, spool them, let the daemon ship them.

Three surfaces, in the order most people meet them:

* **Scopes** — `session()`, `agent()`, `tool_call()`. Context managers that bind
  run identity and, for the latter two, bracket a run with its own events. Work
  under `with` and `async with`.
* **Adapters** — `instrument()`. Auto-detects LangChain/LangGraph, CrewAI,
  LlamaIndex and Pydantic AI in the process and wires them to the scopes above.
* **`event.*`** — the 16 event methods, for anything the adapters do not cover.
* **Self Reports** — `self_report()` and the report tool for the model
  (`openai_tool()`, `anthropic_tool()`, `handle_tool_call()`, `is_self_report_tool()`);
  ready-made framework tools are `integrations.<framework>.self_report_tool()`.

`session_id` and `agent_id` are optional on every event method: omitted, they
resolve from the enclosing scope. Nothing bound and nothing passed is an error,
never a silent drop — ingest skips an event with no session and answers 200.
"""

from typing import Any

from failproofai_sdk._version import __version__
from failproofai_sdk._environment import set_environment
from failproofai_sdk._resolver import set_base_dir
from failproofai_sdk._context import Identity, current, propagate
from failproofai_sdk._runtime import event
from failproofai_sdk._scopes import agent, session, tool_call
from failproofai_sdk._environment import _reject_comma
from failproofai_sdk._writer import _validated_interval
from failproofai_sdk import _runtime
from failproofai_sdk import _customer_field
from failproofai_sdk._self_report import (
    anthropic_tool,
    handle_tool_call,
    is_self_report_tool,
    openai_responses_tool,
    openai_tool,
    self_report,
    self_report_enabled,
    self_report_spec,
)

__all__ = [
    "__version__",
    "configure",
    "event",
    "session",
    "agent",
    "tool_call",
    "current",
    "Identity",
    "propagate",
    "instrument",
    "uninstrument",
    "OtelSpanExporter",
    "self_report",
    "self_report_enabled",
    "self_report_spec",
    "openai_tool",
    "openai_responses_tool",
    "anthropic_tool",
    "handle_tool_call",
    "is_self_report_tool",
    "_writer",
]


def configure(
    *,
    base_dir=None,
    flush_interval: float = 0.5,
    environment: str | None = None,
    customer_field: str | None = None,
) -> None:
    """Configure the SDK. Call once at startup before any event.* calls.

    Args:
        base_dir: Override the spool root. Pass None to resolve it to
                  ~/.failproofai/custom-agents (honouring $FAILPROOFAI_HOME,
                  which moves the umbrella but cannot take the spool outside
                  it — the `custom-agents` segment is always appended).

                  This is the ONLY way to spool anywhere else. No environment
                  variable redirects it; $AGENTEYE_HOME used to and no longer
                  does, because exporting it for the one component that still
                  reads it (the older `agenteye-collector`) moved this SDK's
                  spool as an unasked-for side effect.

                  The default moved here from ~/.agenteye. `failproofaid`
                  watches both roots, so on a host running it this only
                  changes which directory the files appear in, and batches
                  already spooled under the old root are still collected.
                  On a host running only `agenteye-collector`, give that
                  collector AGENTEYE_HOME=~/.failproofai/custom-agents so it
                  watches where this SDK writes — or pass base_dir here.
        flush_interval: Seconds between flush cycles. Default 0.5 (500ms).
        environment: Deployment environment label (e.g. "production", "staging").
                     Can also be set via the AGENTEYE_ENVIRONMENT env var.
                     Defaults to "dev" when neither is set.
        customer_field: The field of your own events that names which of YOUR
                     customers an event is for, e.g. "tenant_id" or the dotted
                     "meta.tenant.id". Every event whose fields hold a value
                     there also carries it as `customer`, which Cloud reads
                     before the event's own `customer_id`, `tenant_id` and
                     `account_id`. An event that passes `customer=` keeps it;
                     this comes before `session(customer=...)`. Can also
                     be set with FAILPROOFAI_CUSTOMER_FIELD. None maps nothing.

    Raises:
        ValueError: if `flush_interval` is not a finite number greater than zero,
            or `customer_field` is not a field name (or dotted names).
            Checked here, before anything is applied, so a rejected call leaves
            the SDK exactly as it was rather than with a new base_dir and the old
            interval.
    """
    # BOTH validations before ANY application. `set_environment` raises on a
    # comma, and it used to run last — so `configure(base_dir=..., environment=
    # "prod,eu")` raised having already moved the spool and the flush interval,
    # which is precisely the half-applied state the docstring above promises is
    # impossible. A caller who wraps startup in `except ValueError` (a reasonable
    # thing to do for a telemetry library that must not crash the agent) was left
    # shipping from a directory they did not choose.
    flush_interval = _validated_interval(flush_interval)
    if environment:
        _reject_comma(environment, "configure(environment=...)")
    _customer_field.validate(customer_field)
    set_base_dir(base_dir)
    _runtime.writer.set_flush_interval(flush_interval)
    set_environment(environment)
    _customer_field.set_customer_field(customer_field)


def instrument(framework: str | None = None, **options: Any):
    """Install the framework adapters.

    With no argument, auto-detects the frameworks already imported in this
    process. Pass a name (`"langchain"`, `"crewai"`, `"llama_index"`,
    `"pydantic_ai"`) to install exactly one.

    The import is inside the function on purpose: `failproofai_sdk.integrations`
    reaches for framework packages, and `import failproofai_sdk` is
    contractually zero-dependency — a promise `tests/test_zero_dependencies.py`
    enforces both by scanning the core modules and by launching a fresh
    interpreter to prove no framework lands in `sys.modules`.
    """
    from failproofai_sdk.integrations import instrument as _impl

    return _impl(framework, **options)


def uninstrument(framework: str | None = None):
    """Reverse `instrument()`, restoring the original attributes.

    Lazy-imported for the same reason as `instrument()`.
    """
    from failproofai_sdk.integrations import uninstrument as _impl

    return _impl(framework)


def __getattr__(name):
    if name == "OtelSpanExporter":
        from failproofai_sdk.integrations.otel import OtelSpanExporter
        return OtelSpanExporter
    raise AttributeError(name)


# MUST be last: any `import failproofai_sdk.<sub>` binds the *module* onto this
# package as `failproofai_sdk._writer`. Rebinding it here to the instance is what
# keeps the published `failproofai_sdk._writer.flush_now()` recipe working — and
# is why a test reaching for the MODULE has to go through
# `sys.modules["failproofai_sdk._writer"]`.
_writer = _runtime.writer
