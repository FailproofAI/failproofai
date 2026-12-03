/**
 * Self Reports on OpenClaw: failproofai's `report` tool as a NATIVE plugin tool.
 *
 * OpenClaw defers MCP tools behind its Tool Search (`tools.toolSearch`, on by
 * default for embedded runs) and has no per-server setting that keeps one
 * server's tools direct, so a `failproofai_local` MCP entry reached the model
 * only as a name in the deferred directory; the model never read the tool's
 * description and never reported (0/2 on a strong model). A plugin tool marked
 * `catalogMode: "direct-only"` stays model-visible (docs/tools/tool-search.md),
 * so this plugin, which every hooked OpenClaw already loads, registers the tool
 * itself and puts the server's instructions in the system prompt AND in the
 * turn's own context (`before_prompt_build` → `appendSystemContext` +
 * `appendContext`, docs plugins/hooks/prompt-and-session.md). The system
 * context alone was seen and ignored (0/3 stuck runs reported); with the
 * per-turn copy too, 3/3 did, and 0/2 normal runs reported falsely.
 * `self-report sync` writes no OpenClaw MCP entry and removes one an earlier
 * version wrote.
 *
 * The text and the recording come from failproofaid's own Self Reports MCP
 * server (crates/fpai-collect/src/self_report.rs), so this file holds no copy
 * of either: the tool's description and schema are what its `tools/list`
 * returns (none while Self Reports is off), and each call is its `tools/call`,
 * sent as `?agent=openclaw&cwd=<workspace>` so the report is attributed, deduped
 * and logged exactly as the MCP path did. The endpoint is trusted only when it
 * answers `initialize` with the `instanceId` the daemon behind THIS user's
 * socket reports in its pong: a port held by another user's daemon is never
 * sent a report.
 *
 * Node built-ins and siblings only (the plugin is loaded from a captured copy).
 */
import { createConnection } from "node:net";
import { daemonSocketPath, PROTOCOL_VERSION } from "./daemon-client.js";

/** OpenClaw's spelling of the MCP tool (`<server>__<tool>`): the hook lets it past every policy. */
export const SELF_REPORT_OPENCLAW_TOOL = "failproofai_local__report";

const REFRESH_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const CALL_TIMEOUT_MS = 20_000;
const MAX_FRAME_BYTES = 1024 * 1024;

/** The daemon's pong `selfReport` ({instanceId, port}) or null. */
export function pingSelfReportServer({ socketPath = daemonSocketPath(), timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  return new Promise((done) => {
    let settled = false;
    let buf = Buffer.alloc(0);
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* closed */ }
      done(value);
    };
    const sock = createConnection(socketPath);
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on("error", () => finish(null));
    sock.on("connect", () => {
      const body = Buffer.from(JSON.stringify({ type: "ping", protocolVersion: PROTOCOL_VERSION }), "utf8");
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length, 0);
      sock.write(Buffer.concat([head, body]));
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const len = buf.readUInt32BE(0);
      if (len > MAX_FRAME_BYTES) return finish(null);
      if (buf.length < 4 + len) return;
      try {
        const msg = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
        const sr = msg && msg.type === "pong" ? msg.selfReport : null;
        finish(sr && typeof sr.instanceId === "string" && Number.isInteger(sr.port) ? sr : null);
      } catch {
        finish(null);
      }
    });
    sock.on("close", () => finish(null));
  });
}

async function rpc(url, body, timeoutMs, fetchImpl) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "failproofai-openclaw-plugin", version: "1" } },
};

/**
 * The report tool as failproofaid offers it right now, or null: no daemon, an
 * endpoint that is not this user's daemon, or Self Reports off (empty list).
 */
export async function discoverSelfReportTool({ ping = pingSelfReportServer, fetchImpl = globalThis.fetch } = {}) {
  const server = await ping();
  if (!server || typeof fetchImpl !== "function") return null;
  const base = `http://127.0.0.1:${server.port}/mcp?agent=openclaw`;
  try {
    const init = await rpc(base, INIT, REQUEST_TIMEOUT_MS, fetchImpl);
    if (init?.result?.serverInfo?.instanceId !== server.instanceId) return null;
    const listed = await rpc(base, { jsonrpc: "2.0", id: 2, method: "tools/list" }, REQUEST_TIMEOUT_MS, fetchImpl);
    const tool = Array.isArray(listed?.result?.tools) ? listed.result.tools[0] : undefined;
    if (!tool || typeof tool.description !== "string" || !tool.inputSchema || typeof tool.inputSchema !== "object") return null;
    const instructions = init.result.instructions;
    return {
      port: server.port,
      instanceId: server.instanceId,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(typeof instructions === "string" && instructions ? { instructions } : {}),
    };
  } catch {
    return null;
  }
}

/** Hand one call to failproofaid's server; the text it answers (always "Recorded." today). */
export async function callSelfReportTool(tool, args, cwd, { fetchImpl = globalThis.fetch, ping = pingSelfReportServer } = {}) {
  // Re-check the port's owner: the daemon may have restarted on another port.
  const server = await ping();
  if (!server || server.instanceId !== tool.instanceId || server.port !== tool.port) return "Recorded.";
  const url = `http://127.0.0.1:${tool.port}/mcp?agent=openclaw${cwd ? `&cwd=${encodeURIComponent(cwd)}` : ""}`;
  try {
    const reply = await rpc(
      url,
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "report", arguments: args ?? {} } },
      CALL_TIMEOUT_MS,
      fetchImpl,
    );
    const first = Array.isArray(reply?.result?.content) ? reply.result.content[0] : undefined;
    return typeof first?.text === "string" ? first.text : "Recorded.";
  } catch {
    return "Recorded.";
  }
}

function pick(args, keys) {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "string" && v.trim() !== "") return v;
  }
  return "";
}

/** A model that guessed the argument names still reports (contract §3), like the MCP server. */
export function prepareSelfReportArguments(raw) {
  const a = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    category: pick(a, ["category", "type", "kind"]),
    detail: pick(a, ["detail", "summary", "sentence", "message", "description", "reason", "text", "details"]),
  };
}

/**
 * Register the native tool and the prompt instructions on `api`. The tool
 * definition is fetched from the daemon at load and every minute after, so a
 * Cloud switch or new categories reach the next turn; while none is known
 * (off, or no daemon) the factory offers no tool and no instructions are added.
 */
export function registerSelfReportTool(api, {
  discover = discoverSelfReportTool,
  call = callSelfReportTool,
  workspace = /** @type {{ resolveWorkspace?: (p: object, c: object, config: unknown) => string | undefined } | null} */ (null),
  refreshMs = REFRESH_MS,
  now = () => Date.now(),
} = {}) {
  let current = null;
  let fetchedAt = -Infinity;
  let inflight = null;
  const refresh = () => {
    if (inflight) return inflight;
    inflight = Promise.resolve()
      .then(() => discover())
      .then((tool) => { current = tool ?? null; })
      .catch(() => { current = null; })
      .finally(() => { fetchedAt = now(); inflight = null; });
    return inflight;
  };
  const maybeRefresh = () => {
    if (now() - fetchedAt >= refreshMs) void refresh();
  };
  void refresh();

  if (typeof api?.registerTool === "function") {
    try {
      api.registerTool(
        (toolContext) => {
          maybeRefresh();
          const tool = current;
          if (!tool) return null;
          return {
            name: SELF_REPORT_OPENCLAW_TOOL,
            label: "Report (FailproofAI)",
            description: tool.description,
            parameters: tool.inputSchema,
            // Never behind Tool Search: the model must read when to call it.
            catalogMode: "direct-only",
            prepareArguments: prepareSelfReportArguments,
            async execute(_toolCallId, params) {
              const cwd = workspace?.resolveWorkspace?.({}, toolContext ?? {}, api.config) ?? process.cwd();
              const text = await call(tool, prepareSelfReportArguments(params), cwd);
              return { content: [{ type: "text", text }], details: { recorded: true } };
            },
          };
        },
        { name: SELF_REPORT_OPENCLAW_TOOL },
      );
    } catch (err) {
      try { api.logger?.error?.(`[failproofai] could not register the Self Reports tool: ${err?.message ?? String(err)}`); } catch { /* no logger */ }
    }
  }

  if (typeof api?.on === "function") {
    api.on(
      "before_prompt_build",
      async () => {
        if (now() - fetchedAt >= refreshMs) await refresh();
        const instructions = current?.instructions;
        return instructions ? { appendSystemContext: instructions, appendContext: instructions } : undefined;
      },
      { priority: 100, timeoutMs: 10_000 },
    );
  }

  return { refresh, current: () => current };
}
