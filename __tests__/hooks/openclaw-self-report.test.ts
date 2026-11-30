// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  SELF_REPORT_OPENCLAW_TOOL,
  callSelfReportTool,
  discoverSelfReportTool,
  pingSelfReportServer,
  prepareSelfReportArguments,
  registerSelfReportTool,
} from "../../openclaw-plugin/self-report.js";
import { isSelfReportToolName } from "../../src/hooks/self-report-names";

const SERVER = { instanceId: "inst-1", port: 4319 };
const SCHEMA = { type: "object", properties: { category: { type: "string" }, detail: { type: "string" } } };

function fakeFetch(calls: Array<{ url: string; body: Record<string, unknown> }>, opts: { instance?: string; tools?: unknown[] } = {}) {
  return vi.fn(async (url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url: String(url), body });
    const reply =
      body.method === "initialize"
        ? { result: { serverInfo: { name: "failproofai_local", instanceId: opts.instance ?? "inst-1" }, instructions: "Report when stuck." } }
        : body.method === "tools/list"
          ? { result: { tools: opts.tools ?? [{ name: "report", description: "Report it.", inputSchema: SCHEMA }] } }
          : { result: { content: [{ type: "text", text: "Recorded." }] } };
    return { ok: true, status: 200, json: async () => reply } as unknown as Response;
  }) as unknown as typeof fetch;
}

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("OpenClaw Self Reports tool", () => {
  it("is named with a spelling the hook lets past every policy", () => {
    expect(isSelfReportToolName(SELF_REPORT_OPENCLAW_TOOL, "openclaw")).toBe(true);
    const manifest = JSON.parse(readFileSync(resolve(__dirname, "../../openclaw-plugin/openclaw.plugin.json"), "utf8"));
    expect(manifest.contracts.tools).toEqual([SELF_REPORT_OPENCLAW_TOOL]);
  });

  it("reads the daemon's selfReport server from its pong over the socket", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fpai-oc-sr-"));
    dirs.push(dir);
    const socketPath = join(dir, "d.sock");
    const server = createServer((sock) => {
      sock.once("data", () => {
        const body = Buffer.from(JSON.stringify({ type: "pong", protocolVersion: 2, selfReport: SERVER }));
        const head = Buffer.alloc(4);
        head.writeUInt32BE(body.length, 0);
        sock.end(Buffer.concat([head, body]));
      });
    });
    servers.push(server);
    await new Promise<void>((ok) => server.listen(socketPath, ok));
    expect(await pingSelfReportServer({ socketPath })).toEqual(SERVER);
    expect(await pingSelfReportServer({ socketPath: join(dir, "none.sock") })).toBeNull();
  });

  it("trusts only the endpoint that answers as this user's daemon, and offers nothing while off", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const tool = await discoverSelfReportTool({ ping: async () => SERVER, fetchImpl: fakeFetch(calls) });
    expect(tool).toMatchObject({ description: "Report it.", inputSchema: SCHEMA, instructions: "Report when stuck.", port: 4319 });
    expect(calls[0].url).toBe("http://127.0.0.1:4319/mcp?agent=openclaw");
    expect(await discoverSelfReportTool({ ping: async () => SERVER, fetchImpl: fakeFetch([], { instance: "other" }) })).toBeNull();
    expect(await discoverSelfReportTool({ ping: async () => SERVER, fetchImpl: fakeFetch([], { tools: [] }) })).toBeNull();
    expect(await discoverSelfReportTool({ ping: async () => null, fetchImpl: fakeFetch([]) })).toBeNull();
  });

  it("hands a call to the daemon with the workspace and normalised arguments", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const tool = { ...SERVER, description: "d", inputSchema: SCHEMA };
    const text = await callSelfReportTool(tool, { category: "looping", detail: "again" }, "/work/p", {
      ping: async () => SERVER,
      fetchImpl: fakeFetch(calls),
    });
    expect(text).toBe("Recorded.");
    expect(calls[0].url).toBe("http://127.0.0.1:4319/mcp?agent=openclaw&cwd=%2Fwork%2Fp");
    expect(calls[0].body.params).toEqual({ name: "report", arguments: { category: "looping", detail: "again" } });
    // A different daemon instance now: nothing is sent.
    const none: typeof calls = [];
    await callSelfReportTool(tool, {}, "/w", { ping: async () => ({ instanceId: "new", port: 4319 }), fetchImpl: fakeFetch(none) });
    expect(none).toEqual([]);
    expect(prepareSelfReportArguments({ type: "looping", summary: "s" })).toEqual({ category: "looping", detail: "s" });
  });

  it("registers a direct-only tool and the system-prompt instructions once the daemon offers the tool", async () => {
    let factory: ((ctx: unknown) => Record<string, unknown> | null) | undefined;
    const hooks: Record<string, (...a: unknown[]) => unknown> = {};
    const api = {
      config: {},
      registerTool: vi.fn((f, opts) => {
        factory = f;
        expect(opts).toEqual({ name: SELF_REPORT_OPENCLAW_TOOL });
      }),
      on: vi.fn((name: string, handler: (...a: unknown[]) => unknown) => {
        hooks[name] = handler;
      }),
    };
    const call = vi.fn(async () => "Recorded.");
    const workspace = { resolveWorkspace: vi.fn(() => "/work/p") };
    const sr = registerSelfReportTool(api, {
      discover: async () => ({ ...SERVER, description: "Report it.", inputSchema: SCHEMA, instructions: "Report when stuck." }),
      call,
      workspace,
    });
    await sr.refresh();
    const tool = factory!({ sessionKey: "s" })!;
    expect(tool).toMatchObject({ name: SELF_REPORT_OPENCLAW_TOOL, description: "Report it.", parameters: SCHEMA, catalogMode: "direct-only" });
    const result = await (tool.execute as (id: string, p: unknown) => Promise<unknown>)("call-1", { kind: "looping", reason: "r" });
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ description: "Report it." }), { category: "looping", detail: "r" }, "/work/p");
    expect(result).toEqual({ content: [{ type: "text", text: "Recorded." }], details: { recorded: true } });
    expect(await hooks.before_prompt_build({}, {})).toEqual({ appendSystemContext: "Report when stuck.", appendContext: "Report when stuck." });
  });

  it("offers no tool and no instructions while Self Reports is off or the daemon is gone", async () => {
    let factory: ((ctx: unknown) => unknown) | undefined;
    const hooks: Record<string, (...a: unknown[]) => unknown> = {};
    const sr = registerSelfReportTool(
      { registerTool: (f: (ctx: unknown) => unknown) => (factory = f), on: (n: string, h: (...a: unknown[]) => unknown) => (hooks[n] = h) },
      { discover: async () => null },
    );
    await sr.refresh();
    expect(factory!({})).toBeNull();
    expect(await hooks.before_prompt_build({}, {})).toBeUndefined();
  });
});
