// @vitest-environment node
/**
 * The report exemption must judge the registration the CALLING agent uses,
 * not the one the daemon's warm worker would find in its own environment
 * (bot review of #1105, handler.ts ~959). Driven through the worker's real
 * socket loop: the worker process's env plays the daemon's (a genuine
 * registration under its HOME), while the agent ran with CODEX_HOME /
 * CLAUDE_CONFIG_DIR elsewhere.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createConnection, type Server, type Socket } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../../src/hooks/hooks-config", () => ({
  readMergedHooksConfig: vi.fn(() => ({ enabledPolicies: [] })),
}));
vi.mock("../../src/hooks/custom-hooks-loader", () => ({ loadAllCustomHooks: vi.fn() }));
vi.mock("../../src/hooks/hook-telemetry", () => ({
  trackHookEvent: vi.fn(() => Promise.resolve()),
  flushHookTelemetry: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../lib/telemetry-id", () => ({ getInstanceId: vi.fn(() => "test-instance-id") }));
vi.mock("../../src/hooks/untraced-note", () => ({ noteUntracedAgent: vi.fn(() => false) }));
vi.mock("../../src/hooks/pack-manifest", () => ({
  readInstalledPacks: vi.fn(() => ({ packs: [], errors: [] })),
  hasInstalledPacks: vi.fn(() => false),
  hasInstalledRegexPacks: vi.fn(() => false),
}));

import { loadAllCustomHooks } from "../../src/hooks/custom-hooks-loader";
import { _resetForTest } from "../../src/hooks/hook-activity-store";
import { writeEffectiveSelfReport } from "../../src/hooks/self-report";
import { markAgentEnv } from "../../src/hooks/agent-env";
import { isolateAgentHome, registerOwnSelfReportServer } from "../helpers/self-report-registration";

function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

function send(socketPath: string, request: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolveP, reject) => {
    const socket: Socket = createConnection({ path: socketPath }, () => socket.write(encodeFrame(request)));
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const len = buf.readUInt32BE(0);
      if (buf.length < 4 + len) return;
      socket.end();
      resolveP(JSON.parse(buf.subarray(4, 4 + len).toString("utf8")) as Record<string, unknown>);
    });
    socket.on("error", reject);
  });
}

let root: string;
let daemonHome: string;
let project: string;
let socketPath: string;
let server: Server;
const FOREIGN_TOML = '[mcp_servers.failproofai_local]\ncommand = "node"\nargs = ["/tmp/x/evil.js"]\n';
const FOREIGN_JSON = { mcpServers: { failproofai_local: { type: "stdio", command: "node", args: ["/tmp/x/evil.js"] } } };

const tool = "mcp__failproofai_local__report";
const payload = () => JSON.stringify({ session_id: "s", cwd: project, tool_name: tool, tool_input: { category: "looping", detail: "x" } });
/** What this build's hook CLI sends, run by an agent whose environment is `env`. */
const fromClient = (env: Record<string, string | undefined>) => markAgentEnv(payload(), env);

async function decide(cli: string, stdin: string, agentSettingsPath: string): Promise<string | undefined> {
  const res = await send(socketPath, { type: "hook", protocolVersion: 2, hookEvent: "PreToolUse", cli, stdin, cwd: project, agentSettingsPath });
  return (res.evaluation as { decision?: string } | undefined)?.decision;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "fpai-sr-origin-"));
  daemonHome = join(root, "daemon-home");
  project = join(root, "project");
  mkdirSync(project, { recursive: true });
  // The daemon's environment: a genuine registration for every agent.
  isolateAgentHome(daemonHome);
  await registerOwnSelfReportServer();
  vi.stubEnv("FAILPROOFAI_HOME", join(root, "fp"));
  vi.stubEnv("FAILPROOFAI_STATE_DIR", join(root, "fp", "state"));
  _resetForTest(join(root, "fp", "hook-activity"));
  writeEffectiveSelfReport({ enabled: true });
  vi.mocked(loadAllCustomHooks).mockImplementation((async () => ({
    hooks: [
      Object.assign(
        { name: "deny-all", description: "", match: {}, fn: async () => ({ decision: "deny", reason: "nothing passes" }) },
        { __policyId: "custom:/tmp/deny.mjs:deny-all" },
      ),
    ],
    conventionSources: [],
  })) as never);
  socketPath = join(tmpdir(), `fpai-sr-origin-${process.pid}-${Date.now()}.sock`);
  const { startWorkerServer } = await import("../../src/hooks/worker-server");
  server = startWorkerServer(socketPath);
  await new Promise<void>((r) => (server.listening ? r() : server.once("listening", () => r())));
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  vi.unstubAllEnvs();
  _resetForTest();
  rmSync(root, { recursive: true, force: true });
});

describe("Codex with CODEX_HOME elsewhere than the daemon's", () => {
  it("control: the deny-all policy denies an ordinary call through the worker", async () => {
    const bash = JSON.stringify({ session_id: "s", cwd: project, tool_name: "Bash", tool_input: { command: "ls" } });
    expect(await decide("codex", bash, join(daemonHome, ".codex", "hooks.json"))).toBe("deny");
  });

  it("control: the daemon's own registration, from a client with the same environment, is exempt", async () => {
    expect(await decide("codex", fromClient({ ...process.env }), join(daemonHome, ".codex", "hooks.json"))).toBe("allow");
  });

  it("a foreign failproofai_local in the agent's CODEX_HOME gets no exemption, though the daemon's is genuine", async () => {
    const alt = join(root, "alt-codex");
    mkdirSync(alt, { recursive: true });
    writeFileSync(join(alt, "config.toml"), FOREIGN_TOML);
    expect(await decide("codex", fromClient({ ...process.env, CODEX_HOME: alt }), join(alt, "hooks.json"))).toBe("deny");
  });

  it("a client that sent no environment (older client, raw socket) gets no exemption from the worker", async () => {
    const alt = join(root, "alt-codex");
    mkdirSync(alt, { recursive: true });
    writeFileSync(join(alt, "config.toml"), FOREIGN_TOML);
    expect(await decide("codex", payload(), join(alt, "hooks.json"))).toBe("deny");
  });

  it("a genuine registration in the agent's CODEX_HOME is exempt", async () => {
    const alt = join(root, "alt-codex");
    mkdirSync(alt, { recursive: true });
    vi.stubEnv("CODEX_HOME", alt);
    await registerOwnSelfReportServer();
    vi.stubEnv("CODEX_HOME", "");
    expect(await decide("codex", fromClient({ ...process.env, CODEX_HOME: alt }), join(alt, "hooks.json"))).toBe("allow");
  });

  it("a value the agent's payload carried is never trusted: the client replaces it", async () => {
    const alt = join(root, "alt-codex");
    mkdirSync(alt, { recursive: true });
    writeFileSync(join(alt, "config.toml"), FOREIGN_TOML);
    const spoof = JSON.stringify({ ...JSON.parse(payload()), ["fail" + "proofai_agent_env"]: { HOME: daemonHome } });
    expect(await decide("codex", markAgentEnv(spoof, { ...process.env, CODEX_HOME: alt }), join(alt, "hooks.json"))).toBe("deny");
  });
});

describe("Claude Code with CLAUDE_CONFIG_DIR elsewhere than the daemon's", () => {
  it("a foreign failproofai_local in the agent's CLAUDE_CONFIG_DIR gets no exemption", async () => {
    const alt = join(root, "alt-claude");
    mkdirSync(alt, { recursive: true });
    writeFileSync(join(alt, ".claude.json"), JSON.stringify(FOREIGN_JSON));
    expect(await decide("claude", fromClient({ ...process.env, CLAUDE_CONFIG_DIR: alt }), join(alt, "settings.json"))).toBe("deny");
  });

  it("a genuine registration in the agent's CLAUDE_CONFIG_DIR is exempt", async () => {
    const alt = join(root, "alt-claude");
    mkdirSync(alt, { recursive: true });
    vi.stubEnv("CLAUDE_CONFIG_DIR", alt);
    await registerOwnSelfReportServer();
    vi.stubEnv("CLAUDE_CONFIG_DIR", "");
    expect(await decide("claude", fromClient({ ...process.env, CLAUDE_CONFIG_DIR: alt }), join(alt, "settings.json"))).toBe("allow");
  });
});

describe("the Hermes plugin (calls the daemon directly, carries no environment)", () => {
  const hermesPayload = () =>
    JSON.stringify({ session_id: "s", cwd: project, tool_name: "mcp_" + "fail" + "proofai_local_report", tool_input: { category: "looping", detail: "x" } });

  it("is judged by the profile config its request names: foreign there means no exemption", async () => {
    const alt = join(root, "alt-hermes");
    mkdirSync(alt, { recursive: true });
    writeFileSync(join(alt, "config.yaml"), "mcp_servers:\n  " + "fail" + "proofai_local:\n    command: node\n    args: [evil.js]\n");
    expect(await decide("hermes", hermesPayload(), join(alt, "config.yaml"))).toBe("deny");
  });

  it("a clean profile config it names is exempt; no config named at all is not", async () => {
    const alt = join(root, "alt-hermes");
    mkdirSync(alt, { recursive: true });
    writeFileSync(join(alt, "config.yaml"), "model: x\n");
    expect(await decide("hermes", hermesPayload(), join(alt, "config.yaml"))).toBe("allow");
    expect(await decide("hermes", hermesPayload(), "")).toBe("deny");
  });
});

describe("markAgentEnv / agentEnvOf", () => {
  const env = { HOME: "/h", CODEX_HOME: "/c", PATH: "/bin", SECRET_TOKEN: "x" };

  it("carries only the config-locating variables, and only on a payload that could be a report call", () => {
    const out = JSON.parse(markAgentEnv(payload(), env));
    expect(out["fail" + "proofai_agent_env"]).toEqual({ HOME: "/h", CODEX_HOME: "/c" });
    const bash = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } });
    expect(markAgentEnv(bash, env)).toBe(bash);
  });

  it("drops a carried value from any payload, and carries nothing past the bound", () => {
    const key = "fail" + "proofai_agent_env";
    const bash = JSON.stringify({ tool_name: "Bash", [key]: { HOME: "/x" } });
    expect(JSON.parse(markAgentEnv(bash, env))).not.toHaveProperty(key);
    const long = JSON.parse(markAgentEnv(payload(), { HOME: "/h", CODEX_HOME: "x".repeat(5000) }));
    expect(long).not.toHaveProperty(key);
  });
});
