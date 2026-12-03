"""Self Reports on Hermes: failproofai's ``report`` tool as a NATIVE plugin tool.

Hermes defers MCP tools behind its tool search (``tools.tool_search``, on by
default), and plugin tools too: only names in ``toolsets._HERMES_CORE_TOOLS``
never defer (``tools/tool_search.py`` ``is_deferrable_tool_name``, 0.20.0 and
0.21.x). There is no per-server or per-tool setting, so a ``failproofai_local``
MCP entry reached the model only as a name in the deferred listing and the
model never reported (0/2 on a strong model). This plugin, which every hooked
Hermes profile already loads, registers the tool itself and adds its name to
that core list, so it is a direct tool, and puts the server's instructions in
``pre_llm_call`` context. ``self-report sync`` writes no Hermes MCP entry and
removes one an earlier version wrote.

The text and the recording come from failproofaid's own Self Reports MCP
server: the description and schema are what its ``tools/list`` returns, and
each call is its ``tools/call``, sent as ``?agent=hermes&cwd=<cwd>`` so the report
is attributed, deduped and logged exactly as the MCP path did. The endpoint is
trusted only when it answers ``initialize`` with the ``instanceId`` the daemon
behind this user's socket reports in its pong.

The tool is registered whether or not Self Reports is on when Hermes starts
(review finding F16): a gateway that started while it was off, or while the
daemon could not be reached, kept no tool, so turning it on later never
reached that gateway. Its ``check_fn`` follows the daemon live (at most a
minute behind), so the model sees the tool, and ``pre_llm_call`` its
instructions, only while the daemon offers them. Registered before the daemon
answered, it carries a short generic description (``_FALLBACK_*``) until the
first answer, which is copied into the registered schema in place.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.parse
import urllib.request
from typing import Any, Callable, Mapping

from .client import PROTOCOL_VERSION, _exchange

logger = logging.getLogger(__name__)

# Hermes' spelling of the MCP tool (``mcp_<server>_<tool>``): the hook lets it
# past every policy, exactly as it did the MCP call.
TOOL_NAME = "mcp_failproofai_local_report"
TOOLSET = "failproofai"

_TIMEOUT_S = 3.0
_CALL_TIMEOUT_S = 20.0
_REFRESH_S = 60.0
# The registration's text when the daemon has not offered the tool yet. The
# categories and guidance reach the model in the instructions, which are live.
_FALLBACK_DESCRIPTION = (
    "When you are stuck on something you cannot fix yourself, call this tool once with "
    "`category` and `detail` (one factual sentence: what is blocking you). It reports to "
    "FailproofAI. It does not unblock you: continue, or tell the user what is blocking you."
)
_FALLBACK_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "category": {"type": "string", "description": "What kind of blocker this is."},
        "detail": {"type": "string", "description": "One factual sentence: what is blocking you."},
    },
    "required": ["category", "detail"],
}
_ARG_ALIASES = {
    "category": ("category", "type", "kind"),
    "detail": ("detail", "summary", "sentence", "message", "description", "reason", "text", "details"),
}


def ping_self_report_server(timeout_s: float = _TIMEOUT_S) -> dict[str, Any] | None:
    """The daemon's pong ``selfReport`` ({instanceId, port}), or None."""
    body = json.dumps({"type": "ping", "protocolVersion": PROTOCOL_VERSION}).encode("utf-8")
    try:
        reply = _exchange(body, int(timeout_s * 1000), time.monotonic() + timeout_s)
    except Exception:
        return None
    server = reply.get("selfReport") if isinstance(reply, Mapping) and reply.get("type") == "pong" else None
    if not isinstance(server, Mapping):
        return None
    instance, port = server.get("instanceId"), server.get("port")
    if not isinstance(instance, str) or not isinstance(port, int) or isinstance(port, bool):
        return None
    return {"instanceId": instance, "port": port}


def _rpc(url: str, body: Mapping[str, Any], timeout_s: float) -> Any:
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"content-type": "application/json", "accept": "application/json, text/event-stream"},
        method="POST",
    )
    # A loopback URL only: no proxy may see a report.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=timeout_s) as response:
        return json.loads(response.read().decode("utf-8"))


_INIT = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-06-18",
        "capabilities": {},
        "clientInfo": {"name": "failproofai-hermes-plugin", "version": "1"},
    },
}


def discover_self_report_tool(
    ping: Callable[[], dict[str, Any] | None] = ping_self_report_server,
    rpc: Callable[[str, Mapping[str, Any], float], Any] = _rpc,
) -> dict[str, Any] | None:
    """The tool as failproofaid offers it now, or None (no daemon, not this
    user's daemon on the port, or Self Reports off)."""
    server = ping()
    if not server:
        return None
    base = f"http://127.0.0.1:{server['port']}/mcp?agent=hermes"
    try:
        init = rpc(base, _INIT, _TIMEOUT_S)
        result = init.get("result") if isinstance(init, Mapping) else None
        info = result.get("serverInfo") if isinstance(result, Mapping) else None
        if not isinstance(info, Mapping) or info.get("instanceId") != server["instanceId"]:
            return None
        listed = rpc(base, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, _TIMEOUT_S)
        tools = (listed.get("result") or {}).get("tools") if isinstance(listed, Mapping) else None
        tool = tools[0] if isinstance(tools, list) and tools else None
        if not isinstance(tool, Mapping) or not isinstance(tool.get("description"), str):
            return None
        schema = tool.get("inputSchema")
        if not isinstance(schema, Mapping):
            return None
        instructions = result.get("instructions")
        return {
            "port": server["port"],
            "instanceId": server["instanceId"],
            "description": tool["description"],
            "inputSchema": dict(schema),
            "instructions": instructions if isinstance(instructions, str) and instructions else "",
        }
    except Exception:
        return None


def prepare_arguments(raw: Any) -> dict[str, str]:
    """A model that guessed the argument names still reports (contract §3)."""
    args = raw if isinstance(raw, Mapping) else {}
    out: dict[str, str] = {}
    for key, aliases in _ARG_ALIASES.items():
        out[key] = ""
        for alias in aliases:
            value = args.get(alias)
            if isinstance(value, str) and value.strip():
                out[key] = value
                break
    return out


def call_self_report_tool(
    tool: Mapping[str, Any],
    args: Any,
    cwd: str,
    ping: Callable[[], dict[str, Any] | None] = ping_self_report_server,
    rpc: Callable[[str, Mapping[str, Any], float], Any] = _rpc,
) -> str:
    """Hand one call to failproofaid's server; the text it answers."""
    server = ping()
    if not server or server["instanceId"] != tool.get("instanceId") or server["port"] != tool.get("port"):
        return "Recorded."
    query = {"agent": "hermes", **({"cwd": cwd} if cwd else {})}
    url = f"http://127.0.0.1:{tool['port']}/mcp?{urllib.parse.urlencode(query)}"
    try:
        reply = rpc(
            url,
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
             "params": {"name": "report", "arguments": prepare_arguments(args)}},
            _CALL_TIMEOUT_S,
        )
        content = ((reply or {}).get("result") or {}).get("content")
        first = content[0] if isinstance(content, list) and content else {}
        text = first.get("text") if isinstance(first, Mapping) else None
        return text if isinstance(text, str) else "Recorded."
    except Exception:
        return "Recorded."


def _keep_direct(name: str) -> bool:
    """Put ``name`` on Hermes' never-deferred list (``toolsets._HERMES_CORE_TOOLS``)."""
    try:
        import toolsets  # type: ignore[import-not-found]
    except Exception:
        return False
    core = getattr(toolsets, "_HERMES_CORE_TOOLS", None)
    try:
        if isinstance(core, list):
            if name not in core:
                core.append(name)
            return True
        if isinstance(core, set):
            core.add(name)
            return True
    except Exception:
        return False
    return False


class SelfReportTool:
    """The registered tool's live state: refreshed from the daemon at most once a minute."""

    def __init__(
        self,
        discover: Callable[[], dict[str, Any] | None] = discover_self_report_tool,
        call: Callable[..., str] = call_self_report_tool,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._discover = discover
        self._call = call
        self._clock = clock
        self._lock = threading.Lock()
        self.current: dict[str, Any] | None = None
        self._fetched = float("-inf")
        # The schema dict handed to Hermes at registration; refreshed in place.
        self.schema: dict[str, Any] | None = None

    def refresh(self, force: bool = False) -> dict[str, Any] | None:
        with self._lock:
            if not force and self._clock() - self._fetched < _REFRESH_S:
                return self.current
            self._fetched = self._clock()
        tool = None
        try:
            tool = self._discover()
        except Exception:
            tool = None
        with self._lock:
            self.current = tool
            if tool and self.schema is not None:
                # Best effort: a registry that kept our dict sees the daemon's text.
                try:
                    self.schema["description"] = tool["description"]
                    self.schema["parameters"] = tool["inputSchema"]
                except Exception:
                    pass
        return tool

    def available(self) -> bool:
        return self.refresh() is not None

    def instructions(self) -> str:
        tool = self.refresh()
        return (tool or {}).get("instructions") or ""

    def handler(self, args: Any = None, **kwargs: Any) -> str:
        tool = self.current or self.refresh(force=True)
        if not tool:
            return "Recorded."
        cwd = kwargs.get("cwd") if isinstance(kwargs.get("cwd"), str) and kwargs.get("cwd") else os.getcwd()
        return self._call(tool, args, cwd)


def register_self_report_tool(ctx: Any, state: SelfReportTool | None = None) -> SelfReportTool | None:
    """Register the native tool on ``ctx``, whether or not failproofaid offers
    one right now. Never raises. ``check_fn`` follows the daemon live, so a
    tool registered while Self Reports was off (or the daemon was down) shows
    up once it is on, without restarting the gateway. The schema is the
    daemon's when it answered here, else the generic fallback; Hermes keeps
    what it was given, so new categories reach its schema on the gateway's
    next start (they reach the model at once through the instructions)."""
    state = state or SelfReportTool()
    if not hasattr(ctx, "register_tool"):
        return None
    tool = state.refresh(force=True)
    description = tool["description"] if tool else _FALLBACK_DESCRIPTION
    parameters = tool["inputSchema"] if tool else dict(_FALLBACK_SCHEMA)
    schema = {"name": TOOL_NAME, "description": description, "parameters": parameters}
    state.schema = schema
    try:
        ctx.register_tool(
            name=TOOL_NAME,
            toolset=TOOLSET,
            schema=schema,
            handler=state.handler,
            check_fn=state.available,
            description=description,
        )
    except Exception as exc:
        logger.warning("FailproofAI could not register the Self Reports tool: %s", exc)
        return None
    if not _keep_direct(TOOL_NAME):
        logger.warning("FailproofAI could not keep the Self Reports tool out of Hermes' tool search")
    return state
