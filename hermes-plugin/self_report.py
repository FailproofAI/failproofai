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
server, so this file holds no copy of either: the description and schema are
what its ``tools/list`` returns (no tool while Self Reports is off), and each
call is its ``tools/call``, sent as ``?agent=hermes&cwd=<cwd>`` so the report
is attributed, deduped and logged exactly as the MCP path did. The endpoint is
trusted only when it answers ``initialize`` with the ``instanceId`` the daemon
behind this user's socket reports in its pong.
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
    """Register the native tool on ``ctx`` when failproofaid offers one right
    now. Never raises. The schema is fixed at registration (Hermes' registry
    keeps it), so new categories reach Hermes on the gateway's next start; the
    switch itself is followed live through ``check_fn``."""
    state = state or SelfReportTool()
    tool = state.refresh(force=True)
    if not tool or not hasattr(ctx, "register_tool"):
        return None
    schema = {"name": TOOL_NAME, "description": tool["description"], "parameters": tool["inputSchema"]}
    try:
        ctx.register_tool(
            name=TOOL_NAME,
            toolset=TOOLSET,
            schema=schema,
            handler=state.handler,
            check_fn=state.available,
            description=tool["description"],
        )
    except Exception as exc:
        logger.warning("FailproofAI could not register the Self Reports tool: %s", exc)
        return None
    if not _keep_direct(TOOL_NAME):
        logger.warning("FailproofAI could not keep the Self Reports tool out of Hermes' tool search")
    return state
