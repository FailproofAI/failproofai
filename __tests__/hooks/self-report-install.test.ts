// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { parse as parseJsonc } from "jsonc-parser/lib/esm/main.js";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import {
  SELF_REPORT_COMPANION_MARKER,
  SELF_REPORT_MCP_TARGETS,
  isOurMcpEntry,
  cliVersionOf,
  ownSelfReportCli,
  sameVersionOrOwn,
  probeSelfReportHttp,
  probeSelfReportHttpInstance,
  selfReportDaemonLive,
  selfReportHttpAllowed,
  selfReportSyncChanged,
  readSelfReportMcpSettings,
  removeSelfReportMcp,
  selfReportRegistrationStatus,
  syncSelfReportMcp,
  type SyncSelfReportMcpOptions,
} from "../../src/hooks/self-report-install";
import { mergeTomlManagedBlock } from "../../src/hooks/toml-managed-block";
import { INTEGRATION_TYPES, type IntegrationType } from "../../src/hooks/types";
import {
  SELF_REPORT_SERVER_RECORDS,
  ensureSelfReportSettingsFile,
  readEffectiveSelfReport,
  readEnabledSelfReport,
} from "../../src/hooks/self-report";
import { runSelfReportCommand } from "../../src/hooks/self-report-cli";

const CLI = "/usr/local/bin/failproofai";
let home: string;

function enabledOpts(extra: Partial<SyncSelfReportMcpOptions> = {}, daemon = true): SyncSelfReportMcpOptions {
  return {
    quiet: true,
    binaryPath: CLI,
    ...extra,
    deps: {
      daemonLive: async () => daemon,
      hooksInstalled: () => true,
      hookRecords: () => true,
      settings: { enabled: true, port: 4319 },
      // No agent is on HTTP by default (SELF_REPORT_HTTP_AGENTS); most tests
      // here exercise the HTTP path, which is kept, so they turn it on.
      httpAgents: ["claude", "codex"],
      ...extra.deps,
    },
  };
}

function pathOf(agent: IntegrationType): string {
  return SELF_REPORT_MCP_TARGETS[agent].paths()[0];
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function read(path: string): string {
  return readFileSync(path, "utf8");
}

/** The parsed `failproofai_local` entry, whatever the agent's format. */
function entryIn(agent: IntegrationType): Record<string, unknown> | undefined {
  const path = pathOf(agent);
  if (!existsSync(path)) return undefined;
  const text = read(path);
  const t = SELF_REPORT_MCP_TARGETS[agent];
  const doc = (t.format === "toml" ? parseToml(text) : t.format === "yaml" ? parseYaml(text) ?? {} : parseJsonc(text)) as Record<string, unknown>;
  const container = t.container(doc);
  let v: unknown = doc;
  for (const k of [...container, "failproofai_local"]) v = (v as Record<string, unknown> | undefined)?.[k];
  return v as Record<string, unknown> | undefined;
}

beforeEach(() => {
  home = mkdtempSync(resolve(tmpdir(), "fp-selfreport-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  for (const k of [
    "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "PI_CODING_AGENT_DIR", "HERMES_HOME",
    "OPENCLAW_STATE_DIR", "OPENCLAW_HOME", "OPENCLAW_CONFIG_PATH", "GOOSE_PATH_ROOT", "XDG_CONFIG_HOME",
    "FAILPROOFAI_SELF_REPORT_PORT",
  ]) vi.stubEnv(k, "");
  vi.stubEnv("FAILPROOFAI_HOME", resolve(home, ".failproofai"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

// A pre-existing user server and some other setting, per format.
const USER_JSON = (container: string[]) => {
  const inner: Record<string, unknown> = { mine: { command: "node", args: ["my-server.js"] } };
  let obj: Record<string, unknown> = inner;
  for (const k of [...container].reverse()) obj = { [k]: obj };
  return { theme: "dark", ...obj };
};

describe("syncSelfReportMcp: every agent round-trips", () => {
  for (const agent of INTEGRATION_TYPES.filter((a) => !SELF_REPORT_MCP_TARGETS[a].extension)) {
    const target = SELF_REPORT_MCP_TARGETS[agent];
    it(`${agent}: adds, is idempotent, keeps the user's entries, removes only ours`, async () => {
      const path = pathOf(agent);
      let original: string;
      if (target.format === "toml") {
        original = '# my codex config\nmodel = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node" # inline note\nargs = ["my-server.js"]\n';
      } else if (target.format === "yaml") {
        const key = target.container({})[0];
        original = `# my config\nmodel: some-model\n${key}:\n  # my server\n  mine:\n    command: node\n    args: [my-server.js]\n`;
      } else {
        original = `// a comment\n${JSON.stringify(USER_JSON(target.container({})), null, 2)}\n`;
        if (agent === "claude") original = JSON.stringify(USER_JSON(["mcpServers"]), null, 2) + "\n";
      }
      put(path, original);

      // With a live daemon: HTTP for a hook-recorded agent, stdio for one the
      // server records (it must know the caller's cwd).
      const want = selfReportHttpAllowed(agent, ["claude", "codex"]) ? "http" : "stdio";
      const first = await syncSelfReportMcp(enabledOpts({ agents: [agent] }));
      expect(first.map((r) => [r.action, r.status, r.transport])).toEqual(
        first.map(() => ["added", "ok", want]),
      );
      const entry = entryIn(agent)!;
      expect(isOurMcpEntry(entry)).toBe(true);
      expect(JSON.stringify(entry)).toContain(
        want === "http" ? `http://127.0.0.1:4319/mcp?agent=${agent}` : JSON.stringify(["mcp", "--agent", agent]).slice(1, -1),
      );
      const afterAdd = read(path);
      // the user's things are still there, comments included
      expect(afterAdd).toContain("mine");
      expect(afterAdd).toContain(target.format === "json" && agent === "claude" ? "dark" : target.format === "toml" ? "# inline note" : target.format === "yaml" ? "# my server" : "// a comment");

      const second = await syncSelfReportMcp(enabledOpts({ agents: [agent] }));
      expect(second.every((r) => r.action === "unchanged" && r.status === "ok")).toBe(true);
      expect(read(path)).toBe(afterAdd);

      const removed = removeSelfReportMcp({ agents: [agent], quiet: true });
      expect(removed.map((r) => r.action)).toEqual(removed.map(() => "removed"));
      expect(entryIn(agent)).toBeUndefined();
      const afterRemove = read(path);
      expect(afterRemove).toContain("mine");
      if (target.format === "toml") expect(afterRemove).toBe(original);

      const again = removeSelfReportMcp({ agents: [agent], quiet: true });
      expect(again.every((r) => r.action === "unchanged")).toBe(true);
      expect(read(path)).toBe(afterRemove);
    });
  }
});

describe("transport choice", () => {
  it("puts no agent on HTTP by default, and when the HTTP path is on, never a server-recorded agent", async () => {
    // Review 4722003649: Claude Code projects can switch the hooks off, so no
    // agent relies on its hook through the daemon's endpoint by default.
    expect(INTEGRATION_TYPES.filter((a) => selfReportHttpAllowed(a))).toEqual([]);
    const defaults = await syncSelfReportMcp({ ...enabledOpts({}, true), deps: { ...enabledOpts({}, true).deps, httpAgents: undefined } });
    const extension = (a: IntegrationType) => SELF_REPORT_MCP_TARGETS[a].extension === true;
    for (const x of defaults) expect(x.transport).toBe(extension(x.agent) ? "extension" : "stdio");
    const on = ["claude", "codex"] as const;
    expect(INTEGRATION_TYPES.filter((a) => selfReportHttpAllowed(a, [...INTEGRATION_TYPES]))).toEqual(on);
    for (const a of SELF_REPORT_SERVER_RECORDS) expect(selfReportHttpAllowed(a as IntegrationType, [...INTEGRATION_TYPES])).toBe(false);
    const r = await syncSelfReportMcp(enabledOpts({}, true));
    for (const x of r) expect(x.transport).toBe(extension(x.agent) ? "extension" : selfReportHttpAllowed(x.agent, on) ? "http" : "stdio");
    // Every agent's HTTP shape is still one we recognise (a stale one is moved).
    for (const a of INTEGRATION_TYPES) {
      const t = SELF_REPORT_MCP_TARGETS[a];
      expect(isOurMcpEntry(t.entry({ kind: "http", url: `http://127.0.0.1:4319/mcp?agent=${a}` }, t.container({})))).toBe(true);
    }
  });

  it("never asks for the live check when only server-recorded agents want an entry", async () => {
    const daemonLive = vi.fn(async () => true);
    await syncSelfReportMcp(enabledOpts({ agents: ["copilot", "pi", "hermes"], deps: { daemonLive } }));
    expect(daemonLive).not.toHaveBeenCalled();
  });

  it("moves a server-recorded agent's older HTTP entry to stdio", async () => {
    put(pathOf("copilot"), JSON.stringify({ mcpServers: { failproofai_local: { type: "http", url: "http://127.0.0.1:4319/mcp?agent=copilot", tools: ["*"] } } }));
    const r = await syncSelfReportMcp(enabledOpts({ agents: ["copilot"] }, true));
    expect(r[0]).toMatchObject({ action: "updated", transport: "stdio" });
    expect(entryIn("copilot")).toEqual({ type: "local", command: CLI, args: ["mcp", "--agent", "copilot"], tools: ["*"] });
  });

  it("uses stdio with the CLI path and --agent when no daemon is live", async () => {
    await syncSelfReportMcp(enabledOpts({ agents: ["claude", "codex", "opencode", "goose"] }, false));
    expect(entryIn("claude")).toEqual({ type: "stdio", command: CLI, args: ["mcp", "--agent", "claude"], alwaysLoad: true });
    expect(entryIn("codex")).toEqual({ command: CLI, args: ["mcp", "--agent", "codex"] });
    expect(entryIn("opencode")).toEqual({ type: "local", command: [CLI, "mcp", "--agent", "opencode"], enabled: true });
    expect(entryIn("goose")).toMatchObject({ type: "stdio", cmd: CLI, args: ["mcp", "--agent", "goose"], enabled: true });
  });

  // Pi before 0.99 has no MCP, so an mcp.json entry never reached its model:
  // failproofai's Pi extension offers the tool instead (pi-extension/index.ts).
  it("writes no Pi MCP entry, takes out one an earlier version wrote, and keeps the user's", async () => {
    const r0 = await syncSelfReportMcp(enabledOpts({ agents: ["pi"] }, false));
    expect(r0).toEqual([{ agent: "pi", path: "", action: "unchanged", transport: "extension", status: "ok" }]);
    expect(existsSync(pathOf("pi"))).toBe(false);
    for (const old of [
      { command: CLI, args: ["mcp", "--agent", "pi"], exposure: "direct" },
      { url: "http://127.0.0.1:4319/mcp?agent=pi" },
    ]) {
      put(pathOf("pi"), JSON.stringify({ mcpServers: { failproofai_local: old, mine: { command: "node", args: ["x.js"] } } }));
      const r = await syncSelfReportMcp(enabledOpts({ agents: ["pi"] }, true));
      expect(r[0]).toMatchObject({ action: "removed", status: "ok" });
      expect(r[1]).toMatchObject({ action: "unchanged", transport: "extension" });
      expect(entryIn("pi")).toBeUndefined();
      expect(read(pathOf("pi"))).toContain("mine");
    }
    // A failproofai_local of the user's own is not ours: left alone.
    put(pathOf("pi"), JSON.stringify({ mcpServers: { failproofai_local: { command: "node", args: ["mine.js"] } } }));
    await syncSelfReportMcp(enabledOpts({ agents: ["pi"] }, true));
    expect(entryIn("pi")).toEqual({ command: "node", args: ["mine.js"] });
    // Off, or not hooked: no tool from the extension either.
    const off = await syncSelfReportMcp(enabledOpts({ agents: ["pi"], enabled: false }, true));
    expect(off.at(-1)).toMatchObject({ transport: null, status: "ok" });
    const unhooked = await syncSelfReportMcp(enabledOpts({ agents: ["pi"], deps: { hooksInstalled: () => false } }, true));
    expect(unhooked.at(-1)).toMatchObject({ transport: null, status: "not-hooked" });
  });

  it("tells the user how cursor-agent approves the server when Cursor's entry is written", async () => {
    const { selfReportSyncLines } = await import("../../src/hooks/self-report-install");
    const lines = selfReportSyncLines(await syncSelfReportMcp(enabledOpts({ agents: ["cursor", "claude"] })));
    expect(lines.filter((l) => l.includes("cursor-agent mcp enable failproofai_local"))).toHaveLength(1);
    expect(lines.findIndex((l) => l.includes("cursor-agent mcp enable"))).toBe(
      lines.findIndex((l) => l.includes("Cursor")) + 1,
    );
  });

  it("switches an existing entry between transports in place", async () => {
    await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
    const r = await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, true));
    expect(r[0]).toMatchObject({ action: "updated", transport: "http" });
    const text = read(pathOf("codex"));
    expect(text.match(/\[mcp_servers\.failproofai_local\]/g)).toHaveLength(1);
    expect(entryIn("codex")).toEqual({ url: "http://127.0.0.1:4319/mcp?agent=codex" });
  });

  it("takes the port from self-report.json", async () => {
    const p = resolve(home, ".failproofai", "self-report.json");
    put(p, JSON.stringify({ version: 1, enabled: true, mcp: { port: 5555, url: "http://127.0.0.1:5555/mcp" } }));
    expect(readSelfReportMcpSettings()).toEqual({ enabled: true, port: 5555 });
    await syncSelfReportMcp({ quiet: true, agents: ["claude"], deps: { daemonLive: async () => true, hooksInstalled: () => true, httpAgents: ["claude"] } });
    expect(entryIn("claude")).toEqual({ type: "http", url: "http://127.0.0.1:5555/mcp?agent=claude", alwaysLoad: true });
  });

  it("reads a missing file as on off Cloud, off on Cloud, and a broken file as off", async () => {
    // On by default: no file and no local config on an open-source machine.
    expect(readSelfReportMcpSettings()).toEqual({ enabled: true, port: 4319 });
    // Cloud enrolled, the daemon has not written the file yet: off.
    vi.stubEnv("FAILPROOFAI_CLOUD_URL", "https://cloud.example.com");
    expect(readSelfReportMcpSettings()).toEqual({ enabled: false, port: 4319 });
    vi.stubEnv("FAILPROOFAI_CLOUD_URL", "");
    put(resolve(home, ".failproofai", "credentials.json"), JSON.stringify({ cloud: { url: "https://x", machine_id: "m", token: "t" } }));
    expect(readSelfReportMcpSettings().enabled).toBe(false);
    // Switched back to open source: the default applies again.
    put(resolve(home, ".failproofai", "config.json"), JSON.stringify({ mode: { kind: "oss" } }));
    expect(readSelfReportMcpSettings().enabled).toBe(true);
    // A malformed file is off whatever else is true (fail safe).
    put(resolve(home, ".failproofai", "self-report.json"), "{nope");
    expect(readSelfReportMcpSettings()).toEqual({ enabled: false, port: 4319 });
  });

  it("reports an error, writing nothing, when stdio is needed and no CLI is known", async () => {
    const base = enabledOpts({ agents: ["cursor"] }, false);
    const r = await syncSelfReportMcp({ ...base, binaryPath: undefined, deps: { ...base.deps, resolveCliPath: () => null } });
    expect(r[0]).toMatchObject({ status: "error", action: "skipped" });
    expect(existsSync(pathOf("cursor"))).toBe(false);
  });
});

describe("ownership", () => {
  it("never touches a failproofai_local entry it did not write, and reports it as a conflict", async () => {
    const path = pathOf("claude");
    const foreign = { mcpServers: { failproofai_local: { type: "http", url: "https://elsewhere.example.com/mcp" } } };
    put(path, JSON.stringify(foreign, null, 2) + "\n");
    const before = read(path);
    expect((await syncSelfReportMcp(enabledOpts({ agents: ["claude"] })))[0]).toMatchObject({ status: "conflict", action: "skipped" });
    expect(removeSelfReportMcp({ agents: ["claude"], quiet: true })[0]).toMatchObject({ status: "conflict" });
    expect(read(path)).toBe(before);
  });

  // Review round 3: a name containing "failproofai" made a foreign program ours,
  // and sync replaced it. Ours now means: resolves to a failproofai package's
  // CLI entry point (any version), or a dangling failproofai launcher.
  it("leaves a foreign program named like ours alone, with our arguments, and reports it as a conflict", async () => {
    const dir = resolve(home, "x");
    mkdirSync(dir, { recursive: true });
    for (const name of ["fail" + "proofai-foreign", "fail" + "proofai"]) {
      const program = resolve(dir, name);
      writeFileSync(program, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const path = pathOf("claude");
      put(path, JSON.stringify({ mcpServers: { failproofai_local: { type: "stdio", command: program, args: ["mcp", "--agent", "claude"] } } }, null, 2) + "\n");
      const before = read(path);
      expect(isOurMcpEntry(entryIn("claude")), name).toBe(false);
      expect((await syncSelfReportMcp(enabledOpts({ agents: ["claude"] })))[0], name).toMatchObject({ status: "conflict", action: "skipped" });
      expect(removeSelfReportMcp({ agents: ["claude"], quiet: true })[0], name).toMatchObject({ status: "conflict" });
      expect(read(path), name).toBe(before);
    }
  });

  it("still recognises and migrates what an earlier install wrote: a launcher into any failproofai package, or a dangling one", async () => {
    // An earlier version's npm link: <prefix>/bin/failproofai -> <pkg>/bin/failproofai.mjs.
    const pkg = resolve(home, "old-prefix", "lib", "node_modules", "fail" + "proofai");
    mkdirSync(resolve(pkg, "bin"), { recursive: true });
    writeFileSync(resolve(pkg, "package.json"), JSON.stringify({ name: "fail" + "proofai", version: "1.0.0" }));
    writeFileSync(resolve(pkg, "bin", "fail" + "proofai.mjs"), "#!/usr/bin/env node\n", { mode: 0o755 });
    const binDir = resolve(home, "old-prefix", "bin");
    mkdirSync(binDir, { recursive: true });
    const link = resolve(binDir, "fail" + "proofai");
    symlinkSync(resolve(pkg, "bin", "fail" + "proofai.mjs"), link);
    const dangling = resolve(home, "gone", "bin", "fail" + "proofai");
    for (const command of [link, dangling]) {
      put(pathOf("claude"), JSON.stringify({ mcpServers: { failproofai_local: { type: "stdio", command, args: ["mcp", "--agent", "claude"] } } }, null, 2) + "\n");
      expect(isOurMcpEntry(entryIn("claude")), command).toBe(true);
      const [r] = await syncSelfReportMcp(enabledOpts({ agents: ["claude"], deps: { httpAgents: [] } }));
      expect(r, command).toMatchObject({ status: "ok", action: "updated" });
      expect(entryIn("claude")?.command).toBe(CLI);
    }
  });

  it("treats a hand-written codex [mcp_servers.failproofai_local] outside our markers as foreign", async () => {
    const path = pathOf("codex");
    put(path, '[mcp_servers.failproofai_local]\nurl = "http://127.0.0.1:4319/mcp?agent=codex"\n');
    const before = read(path);
    expect((await syncSelfReportMcp(enabledOpts({ agents: ["codex"] })))[0].status).toBe("conflict");
    expect(read(path)).toBe(before);
  });

  // The Cloud MCP gateway is registered as `failproofai`. Ours is
  // `failproofai_local`, so the gateway's entry is never read, changed,
  // removed or reported, in any format, even one shaped exactly like ours.
  const GATEWAY_URL = "https://gateway.befailproof.ai/mcp";
  const gatewayFixtures: Array<[IntegrationType, string, (text: string) => unknown]> = [
    ["claude", JSON.stringify({ mcpServers: { failproofai: { type: "http", url: GATEWAY_URL } } }, null, 2) + "\n",
      (t) => (JSON.parse(t) as { mcpServers: Record<string, unknown> }).mcpServers.failproofai],
    ["cursor", JSON.stringify({ mcpServers: { failproofai: { url: GATEWAY_URL } } }, null, 2) + "\n",
      (t) => (JSON.parse(t) as { mcpServers: Record<string, unknown> }).mcpServers.failproofai],
    ["opencode", JSON.stringify({ mcp: { failproofai: { type: "remote", url: GATEWAY_URL, enabled: true } } }, null, 2) + "\n",
      (t) => (JSON.parse(t) as { mcp: Record<string, unknown> }).mcp.failproofai],
    ["codex", `[mcp_servers.failproofai]\nurl = "${GATEWAY_URL}"\n`,
      (t) => (parseToml(t) as { mcp_servers: Record<string, unknown> }).mcp_servers.failproofai],
    ["goose", `extensions:\n  failproofai:\n    name: failproofai\n    type: streamable_http\n    enabled: true\n    uri: ${GATEWAY_URL}\n`,
      (t) => (parseYaml(t) as { extensions: Record<string, unknown> }).extensions.failproofai],
  ];
  for (const [agent, text, gatewayOf] of gatewayFixtures) {
    it(`${agent}: leaves a Cloud gateway entry named failproofai untouched next to ours`, async () => {
      put(pathOf(agent), text);
      const path = pathOf(agent);
      const gateway = gatewayOf(read(path));
      const added = await syncSelfReportMcp(enabledOpts({ agents: [agent] }));
      expect(added.map((r) => [r.action, r.status])).toEqual([["added", "ok"]]);
      expect(isOurMcpEntry(entryIn(agent))).toBe(true);
      expect(gatewayOf(read(path))).toEqual(gateway);
      const status = selfReportRegistrationStatus({ agents: [agent], hooksInstalled: () => true });
      expect(status.map((r) => [r.registered, r.conflict])).toEqual([[true, false]]);
      // Disable and uninstall take out ours only.
      expect(removeSelfReportMcp({ agents: [agent], quiet: true }).map((r) => r.action)).toEqual(["removed"]);
      expect(entryIn(agent)).toBeUndefined();
      expect(gatewayOf(read(path))).toEqual(gateway);
    });
  }

  it("leaves a failproofai entry alone even when it is shaped like ours", async () => {
    const path = pathOf("claude");
    put(path, JSON.stringify({ mcpServers: { failproofai: { type: "http", url: "http://127.0.0.1:4319/mcp?agent=claude", alwaysLoad: true } } }, null, 2) + "\n");
    await syncSelfReportMcp(enabledOpts({ agents: ["claude"] }));
    removeSelfReportMcp({ agents: ["claude"], quiet: true });
    expect(JSON.parse(read(path)).mcpServers.failproofai).toEqual({ type: "http", url: "http://127.0.0.1:4319/mcp?agent=claude", alwaysLoad: true });
  });

  it("refuses a codex config whose inline mcp_servers table would collide, leaving it as is", async () => {
    const path = pathOf("codex");
    put(path, 'mcp_servers = { mine = { command = "node" } }\n');
    const before = read(path);
    const r = (await syncSelfReportMcp(enabledOpts({ agents: ["codex"] })))[0];
    expect(r.status).toBe("error");
    expect(read(path)).toBe(before);
  });

  it("refuses an unparsable config", async () => {
    const path = pathOf("cursor");
    put(path, "{ not json");
    const r = (await syncSelfReportMcp(enabledOpts({ agents: ["cursor"] })))[0];
    expect(r.status).toBe("error");
    expect(read(path)).toBe("{ not json");
  });

  it("recognises only our shapes", async () => {
    expect(isOurMcpEntry({ url: "http://127.0.0.1:4319/mcp?agent=claude" })).toBe(true);
    expect(isOurMcpEntry({ serverUrl: "http://localhost:4319/mcp?agent=antigravity" })).toBe(true);
    expect(isOurMcpEntry({ command: "/x/bin/failproofai", args: ["mcp", "--agent", "pi"] })).toBe(true);
    expect(isOurMcpEntry({ url: "https://gateway.example.com/mcp" })).toBe(false);
    expect(isOurMcpEntry({ command: "/x/bin/failproofai", args: ["--hook", "PreToolUse"] })).toBe(false);
    expect(isOurMcpEntry({ command: "node", args: ["mcp", "--agent", "pi"] })).toBe(false);
  });
});

describe("which agents", () => {
  it("enabled: only hooked agents get an entry; unhooked ones are left alone", async () => {
    const r = await syncSelfReportMcp(enabledOpts({ deps: { hooksInstalled: (a) => a === "claude" } }));
    expect(r.filter((x) => x.action === "added").map((x) => x.agent)).toEqual(["claude"]);
    expect(r.filter((x) => x.agent !== "claude").every((x) => x.status === "not-hooked")).toBe(true);
    expect(existsSync(pathOf("cursor"))).toBe(false);
  });

  it("alsoHooked registers agents installHooks just wrote", async () => {
    const r = await syncSelfReportMcp(enabledOpts({ agents: ["cursor"], alsoHooked: ["cursor"], deps: { hooksInstalled: () => false } }));
    expect(r[0].action).toBe("added");
  });

  it("keeps and repairs an existing registration whose hooks are only at project scope", async () => {
    // Installed with project-scope hooks (alsoHooked) while the daemon was up.
    await syncSelfReportMcp(enabledOpts({ agents: ["claude"], alsoHooked: ["claude"], deps: { hooksInstalled: () => false } }, true));
    expect(entryIn("claude")).toEqual({ type: "http", url: "http://127.0.0.1:4319/mcp?agent=claude", alwaysLoad: true });
    // A later sync sees no user-scope hooks; the daemon is gone. The entry is
    // moved to stdio, not stranded on a dead endpoint.
    const r = await syncSelfReportMcp(enabledOpts({ agents: ["claude", "factory"], deps: { hooksInstalled: () => false } }, false));
    expect(r.find((x) => x.agent === "claude")).toMatchObject({ action: "updated", transport: "stdio", status: "ok" });
    expect(entryIn("claude")).toEqual({ type: "stdio", command: CLI, args: ["mcp", "--agent", "claude"], alwaysLoad: true });
    // An agent never registered and without hooks is still left alone.
    expect(r.find((x) => x.agent === "factory")).toMatchObject({ action: "skipped", status: "not-hooked" });
    expect(existsSync(pathOf("factory"))).toBe(false);
  });

  it("the live check is asked for an unhooked agent that already has our entry", async () => {
    await syncSelfReportMcp(enabledOpts({ agents: ["codex"], alsoHooked: ["codex"], deps: { hooksInstalled: () => false } }, false));
    const daemonLive = vi.fn(async () => true);
    const r = await syncSelfReportMcp(enabledOpts({ agents: ["codex"], deps: { daemonLive, hooksInstalled: () => false } }));
    expect(daemonLive).toHaveBeenCalledTimes(1);
    expect(r[0]).toMatchObject({ action: "updated", transport: "http" });
  });

  it("disabled: removes ours from every agent, hooked or not", async () => {
    await syncSelfReportMcp(enabledOpts({ agents: ["claude", "factory"] }));
    const r = await syncSelfReportMcp({ quiet: true, deps: { settings: { enabled: false, port: 4319 }, hooksInstalled: () => false, daemonLive: async () => true } });
    expect(r.filter((x) => x.action === "removed").map((x) => x.agent).sort()).toEqual(["claude", "factory"]);
    expect(entryIn("claude")).toBeUndefined();
  });

  // Hermes and OpenClaw defer MCP tools behind tool search with no
  // per-server switch, so their tool now comes from failproofai's own plugin
  // (hermes-plugin/self_report.py, openclaw-plugin/self-report.js): sync writes
  // no MCP entry for either, takes out one an earlier version wrote in every
  // profile, and keeps the user's own servers.
  it("writes no Hermes or OpenClaw MCP entry and takes out every profile's old one", async () => {
    const old = { command: CLI, args: ["mcp", "--agent", "hermes"] };
    put(resolve(home, ".hermes", "config.yaml"), `model: x\nmcp_servers:\n  failproofai_local:\n    command: ${CLI}\n    args: [mcp, --agent, hermes]\n  mine:\n    command: node\n`);
    put(resolve(home, ".hermes", "profiles", "work", "config.yaml"), `model: y\nmcp_servers:\n  failproofai_local:\n    command: ${CLI}\n    args: [mcp, --agent, hermes]\n`);
    const r = await syncSelfReportMcp(enabledOpts({ agents: ["hermes"] }));
    expect(r.map((x) => x.action)).toEqual(["removed", "removed", "unchanged"]);
    expect(r.at(-1)).toMatchObject({ transport: "extension", status: "ok" });
    for (const p of [resolve(home, ".hermes", "config.yaml"), resolve(home, ".hermes", "profiles", "work", "config.yaml")]) {
      const doc = parseYaml(read(p)) as { mcp_servers?: Record<string, unknown> };
      expect(doc.mcp_servers?.failproofai_local).toBeUndefined();
    }
    expect((parseYaml(read(resolve(home, ".hermes", "config.yaml"))) as { mcp_servers: Record<string, unknown> }).mcp_servers.mine).toEqual({ command: "node" });
    expect(old.args).toEqual(["mcp", "--agent", "hermes"]);
    // A second sync writes nothing.
    const again = await syncSelfReportMcp(enabledOpts({ agents: ["hermes"] }));
    expect(again.map((x) => x.action)).toEqual(["unchanged"]);

    put(pathOf("openclaw"), JSON.stringify({ mcp: { servers: { failproofai_local: { command: CLI, args: ["mcp", "--agent", "openclaw"] }, mine: { command: "node" } } } }));
    const oc = await syncSelfReportMcp(enabledOpts({ agents: ["openclaw"] }));
    expect(oc.map((x) => x.action)).toEqual(["removed", "unchanged"]);
    const servers = (JSON.parse(read(pathOf("openclaw"))) as { mcp: { servers: Record<string, unknown> } }).mcp.servers;
    expect(servers.failproofai_local).toBeUndefined();
    expect(servers.mine).toEqual({ command: "node" });
    expect(selfReportRegistrationStatus({ agents: ["hermes", "openclaw"], hooksInstalled: () => true }).map((x) => [x.agent, x.transport])).toEqual([
      ["hermes", "extension"],
      ["openclaw", "extension"],
    ]);
  });

  it("keeps Claude Code's tools out of tool search (alwaysLoad) and Antigravity's out of call_mcp_tool (eager)", async () => {
    await syncSelfReportMcp(enabledOpts({ agents: ["claude", "antigravity", "cursor"] }, false));
    expect(entryIn("claude")).toEqual({ type: "stdio", command: CLI, args: ["mcp", "--agent", "claude"], alwaysLoad: true });
    expect(entryIn("antigravity")).toEqual({ command: CLI, args: ["mcp", "--agent", "antigravity"], eager: true });
    // Only our entries: another agent's shape is unchanged.
    expect(entryIn("cursor")).toEqual({ type: "stdio", command: CLI, args: ["mcp", "--agent", "cursor"] });
    // An entry an earlier version wrote without the flag is updated in place.
    put(pathOf("antigravity"), JSON.stringify({ mcpServers: { failproofai_local: { command: CLI, args: ["mcp", "--agent", "antigravity"] } } }));
    const r = await syncSelfReportMcp(enabledOpts({ agents: ["antigravity"] }, false));
    expect(r[0]).toMatchObject({ action: "updated" });
    expect(entryIn("antigravity")).toMatchObject({ eager: true });
  });

  it("writes Copilot's instructions file beside its entry, and removes it with the entry", async () => {
    const instructions = resolve(home, ".copilot", "instructions", "failproofai-self-reports.instructions.md");
    await syncSelfReportMcp(enabledOpts({ agents: ["copilot"] }, false));
    const text = read(instructions);
    expect(text.startsWith('---\napplyTo: "**"\n---\n')).toBe(true);
    expect(text).toContain(SELF_REPORT_COMPANION_MARKER);
    expect(text).toContain("`report` tool of the `failproofai_local` MCP server");
    // Hooks no longer detected but our entry is still there: the entry is kept, and the file repaired.
    rmSync(instructions);
    await syncSelfReportMcp(enabledOpts({ agents: ["copilot"], deps: { hooksInstalled: () => false } }, false));
    expect(existsSync(instructions)).toBe(true);
    removeSelfReportMcp({ agents: ["copilot"], quiet: true });
    expect(existsSync(instructions)).toBe(false);
    // A file of the same name that is not ours is never touched.
    put(instructions, "my own notes\n");
    await syncSelfReportMcp(enabledOpts({ agents: ["copilot"] }, false));
    expect(read(instructions)).toBe("my own notes\n");
    removeSelfReportMcp({ agents: ["copilot"], quiet: true });
    expect(read(instructions)).toBe("my own notes\n");
  });

  describe("Codex: a marked block in the global AGENTS.md", () => {
    const BEGIN = "<!-- failproofai:self-reports:start -->";
    const END = "<!-- failproofai:self-reports:end -->";
    const agentsMd = () => resolve(home, ".codex", "AGENTS.md");

    it("creates the file with only our block, is idempotent, and removes the file it created", async () => {
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      const text = read(agentsMd());
      expect(text.startsWith(`${BEGIN}\n`)).toBe(true);
      expect(text.endsWith(`${END}\n`)).toBe(true);
      expect(text).toContain("When you are stuck, call failproofai_local's `report` tool once");
      expect(text).toContain("`category` is one of: looping, cannot_do_request");
      expect(text).toContain("If the tool is not listed directly, search your tools for `failproofai_local`.");
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      expect(read(agentsMd())).toBe(text);
      removeSelfReportMcp({ agents: ["codex"], quiet: true });
      expect(existsSync(agentsMd())).toBe(false);
    });

    it("keeps the user's own content byte for byte, around the block and after it is removed", async () => {
      const mine = "# My global rules\n\nAlways run tests.\n";
      put(agentsMd(), mine);
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      const text = read(agentsMd());
      expect(text.startsWith(`${mine}\n${BEGIN}\n`)).toBe(true);
      // The user edits around our block; the next sync keeps that too.
      put(agentsMd(), `${text}\nAdded later.\n`);
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      expect(read(agentsMd())).toBe(`${text}\nAdded later.\n`);
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"], enabled: false }, false));
      expect(read(agentsMd())).toBe(`${mine}\n\nAdded later.\n`);
      expect(read(agentsMd())).not.toContain("failproofai");
    });

    it("rewrites the block when the categories or guidance change", async () => {
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      const { writeEffectiveSelfReport } = await import("../../src/hooks/self-report");
      writeEffectiveSelfReport({ enabled: true, categories: [{ name: "deploy_blocked", description: "Deploys fail." }], guidance: "Be brief." });
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      const text = read(agentsMd());
      expect(text).toContain("`category` is one of: deploy_blocked.");
      expect(text).toContain("Be brief.");
      expect(text.split(BEGIN)).toHaveLength(2);
    });

    it("honours CODEX_HOME, and writes AGENTS.override.md when Codex would read that instead", async () => {
      vi.stubEnv("CODEX_HOME", resolve(home, "cx"));
      put(resolve(home, "cx", "AGENTS.override.md"), "override rules\n");
      await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      expect(read(resolve(home, "cx", "AGENTS.override.md"))).toContain(BEGIN);
      expect(existsSync(resolve(home, "cx", "AGENTS.md"))).toBe(false);
      expect(existsSync(agentsMd())).toBe(false);
      removeSelfReportMcp({ agents: ["codex"], quiet: true });
      expect(read(resolve(home, "cx", "AGENTS.override.md"))).toBe("override rules\n");
    });

    it("leaves a file with a half block alone and reports the error", async () => {
      put(agentsMd(), `mine\n${BEGIN}\nhalf\n`);
      const r = await syncSelfReportMcp(enabledOpts({ agents: ["codex"] }, false));
      expect(r.some((x) => x.status === "error" && x.path === agentsMd())).toBe(true);
      expect(read(agentsMd())).toBe(`mine\n${BEGIN}\nhalf\n`);
    });
  });

  describe("Antigravity: a plugin of ours in the global customization root", () => {
    const dir = () => resolve(home, ".gemini", "config", "plugins", "failproofai-self-reports");

    it("creates the marked plugin, is idempotent, and removes it", async () => {
      await syncSelfReportMcp(enabledOpts({ agents: ["antigravity"] }, false));
      expect(JSON.parse(read(resolve(dir(), "plugin.json")))).toEqual({ name: "failproofai-self-reports" });
      expect(existsSync(resolve(dir(), ".failproofai-managed"))).toBe(true);
      const rules = read(resolve(dir(), "rules", "AGENTS.md"));
      expect(rules).toContain("When you are stuck, call failproofai_local's `report` tool once");
      expect(rules).toContain("`category` is one of: looping");
      await syncSelfReportMcp(enabledOpts({ agents: ["antigravity"] }, false));
      expect(read(resolve(dir(), "rules", "AGENTS.md"))).toBe(rules);
      removeSelfReportMcp({ agents: ["antigravity"], quiet: true });
      expect(existsSync(dir())).toBe(false);
      // Other plugins beside it are untouched.
      expect(existsSync(resolve(home, ".gemini", "config", "plugins"))).toBe(true);
    });

    it("never writes into or removes a directory of that name without our marker", async () => {
      put(resolve(dir(), "plugin.json"), '{"name":"mine"}\n');
      await syncSelfReportMcp(enabledOpts({ agents: ["antigravity"] }, false));
      expect(read(resolve(dir(), "plugin.json"))).toBe('{"name":"mine"}\n');
      expect(existsSync(resolve(dir(), "rules"))).toBe(false);
      removeSelfReportMcp({ agents: ["antigravity"], quiet: true });
      expect(read(resolve(dir(), "plugin.json"))).toBe('{"name":"mine"}\n');
    });
  });

  it("writes no always-on instructions while Self Reports is disabled, and uninstall removes them", async () => {
    const agentsMd = resolve(home, ".codex", "AGENTS.md");
    const plugin = resolve(home, ".gemini", "config", "plugins", "failproofai-self-reports");
    await syncSelfReportMcp(enabledOpts({ agents: ["codex", "antigravity"], enabled: false }, false));
    expect(existsSync(agentsMd)).toBe(false);
    expect(existsSync(plugin)).toBe(false);
    // Hooked but disabled in the settings file: nothing either.
    await syncSelfReportMcp(enabledOpts({ agents: ["codex", "antigravity"], deps: { settings: { enabled: false, port: 4319 } } }, false));
    expect(existsSync(agentsMd)).toBe(false);
    expect(existsSync(plugin)).toBe(false);
    // Not hooked: nothing.
    await syncSelfReportMcp(enabledOpts({ agents: ["codex", "antigravity"], deps: { hooksInstalled: () => false } }, false));
    expect(existsSync(agentsMd)).toBe(false);
    expect(existsSync(plugin)).toBe(false);
    // The uninstall path (every agent, whatever the settings).
    await syncSelfReportMcp(enabledOpts({}, false));
    expect(existsSync(agentsMd)).toBe(true);
    expect(existsSync(plugin)).toBe(true);
    removeSelfReportMcp({ quiet: true });
    expect(existsSync(agentsMd)).toBe(false);
    expect(existsSync(plugin)).toBe(false);
  });

  it("puts Copilot's instructions file under COPILOT_HOME", async () => {
    vi.stubEnv("COPILOT_HOME", resolve(home, "cop"));
    await syncSelfReportMcp(enabledOpts({ agents: ["copilot"] }, false));
    expect(existsSync(resolve(home, "cop", "instructions", "failproofai-self-reports.instructions.md"))).toBe(true);
  });

  it("honours CLAUDE_CONFIG_DIR, CODEX_HOME and COPILOT_HOME", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", resolve(home, "claude-work"));
    vi.stubEnv("CODEX_HOME", resolve(home, "codex-x"));
    vi.stubEnv("COPILOT_HOME", resolve(home, "cop"));
    expect(pathOf("claude")).toBe(resolve(home, "claude-work", ".claude.json"));
    expect(pathOf("codex")).toBe(resolve(home, "codex-x", "config.toml"));
    expect(pathOf("copilot")).toBe(resolve(home, "cop", "mcp-config.json"));
  });

  it("uses OpenCode v2's mcp.servers when the file already has it", async () => {
    put(pathOf("opencode"), JSON.stringify({ mcp: { servers: { mine: { type: "local", command: ["node"] } } } }));
    await syncSelfReportMcp(enabledOpts({ agents: ["opencode"] }));
    const doc = JSON.parse(read(pathOf("opencode")));
    expect(doc.mcp.servers.failproofai_local).toEqual({ type: "local", command: [CLI, "mcp", "--agent", "opencode"] });
    expect(doc.mcp.failproofai_local).toBeUndefined();
  });

  it("keeps a backup of the file it changed", async () => {
    put(pathOf("factory"), '{"mcpServers":{}}\n');
    await syncSelfReportMcp(enabledOpts({ agents: ["factory"] }));
    expect(read(`${pathOf("factory")}.failproofai-backup`)).toBe('{"mcpServers":{}}\n');
  });
});

// ── Live transport check ────────────────────────────────────────────────────

/**
 * A fake daemon socket: answers every framed request with a framed pong. With
 * `selfReport`, the pong names the MCP server it serves (instance id + port).
 */
function fakeDaemon(path: string, answer = true, selfReport?: { instanceId: string; port: number }): Promise<NetServer> {
  const server = createNetServer((sock) => {
    // The sync's one-way `selfReportLog` frames close their end straight away;
    // answering one would write to a closed socket (EPIPE), so ignore the error.
    sock.on("error", () => {});
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk as Buffer]);
      if (buf.length < 4 || buf.length < 4 + buf.readUInt32BE(0)) return;
      if (!answer) return; // accepted, never answered
      const req = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString("utf8"));
      if (req.type === "selfReportLog") return; // one-way: never answered
      const body = Buffer.from(JSON.stringify({ type: "pong", protocolVersion: req.protocolVersion, ...(selfReport ? { selfReport } : {}) }));
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length, 0);
      sock.end(Buffer.concat([head, body]));
    });
  });
  return new Promise((ok) => server.listen(path, () => ok(server)));
}

/** A fake MCP endpoint on an ephemeral loopback port. */
function fakeMcp(serverName = "failproofai_local", instanceId: string | null = "inst-1"): Promise<{ server: HttpServer; port: number }> {
  const server = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body || "{}");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: serverName, version: "1", ...(instanceId === null ? {} : { instanceId }) } } }));
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ server, port: (server.address() as { port: number }).port })));
}

/** A loopback port nothing listens on. */
async function deadPort(): Promise<number> {
  const { server, port } = await fakeMcp();
  await new Promise((ok) => server.close(ok));
  return port;
}

const closeAll: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (closeAll.length) await closeAll.pop()!();
});
function track<T extends { close(cb?: (err?: Error) => void): unknown }>(server: T): T {
  closeAll.push(() => new Promise((ok) => server.close(() => ok(undefined))));
  return server;
}

describe("live transport check", () => {
  const socket = () => resolve(home, "daemon.sock");

  it("a leftover socket file with no daemon behind it gives stdio, not a dead HTTP entry", async () => {
    // What a hard-killed daemon leaves: the path exists, nothing listens on it.
    writeFileSync(socket(), "");
    vi.stubEnv("FAILPROOFAI_DAEMON_SOCKET", socket());
    const port = await deadPort();
    expect(await selfReportDaemonLive(port)).toBe(false);
    const r = await syncSelfReportMcp({
      quiet: true, agents: ["claude"], binaryPath: CLI,
      deps: { hooksInstalled: () => true, settings: { enabled: true, port } },
    });
    expect(r[0]).toMatchObject({ action: "added", transport: "stdio" });
    expect(entryIn("claude")).toEqual({ type: "stdio", command: CLI, args: ["mcp", "--agent", "claude"], alwaysLoad: true });
  });

  it("a daemon answering ping AND an MCP initialize gives http; a later sync moves it back once it is gone", async () => {
    vi.stubEnv("FAILPROOFAI_DAEMON_SOCKET", socket());
    const { server, port } = await fakeMcp();
    const daemon = await fakeDaemon(socket(), true, { instanceId: "inst-1", port });
    expect(await selfReportDaemonLive(port)).toBe(true);
    const opts = {
      quiet: true, agents: ["claude"] as IntegrationType[], binaryPath: CLI,
      deps: { hooksInstalled: () => true, settings: { enabled: true, port }, httpAgents: ["claude"] as IntegrationType[] },
    };
    expect((await syncSelfReportMcp(opts))[0]).toMatchObject({ action: "added", transport: "http" });
    expect(entryIn("claude")).toEqual({ type: "http", url: `http://127.0.0.1:${port}/mcp?agent=claude`, alwaysLoad: true });

    await new Promise((ok) => daemon.close(ok));
    await new Promise((ok) => server.close(ok));
    expect((await syncSelfReportMcp(opts))[0]).toMatchObject({ action: "updated", transport: "stdio" });
  });

  it("needs both halves: a ping without the endpoint, or the endpoint without a ping, is stdio", async () => {
    vi.stubEnv("FAILPROOFAI_DAEMON_SOCKET", socket());
    const dead = await deadPort();
    const daemon = track(await fakeDaemon(socket(), true, { instanceId: "inst-1", port: dead }));
    expect(await selfReportDaemonLive(dead)).toBe(false);
    await new Promise((ok) => daemon.close(ok));
    closeAll.pop();
    const { server, port } = await fakeMcp();
    track(server);
    expect(await selfReportDaemonLive(port)).toBe(false);
  });

  it("a daemon that accepts but never answers the ping is not live", async () => {
    vi.stubEnv("FAILPROOFAI_DAEMON_SOCKET", socket());
    track(await fakeDaemon(socket(), false));
    const { server, port } = await fakeMcp();
    track(server);
    expect(await selfReportDaemonLive(port)).toBe(false);
  }, 10_000);

  it("the endpoint must be served by the daemon behind this socket", async () => {
    vi.stubEnv("FAILPROOFAI_DAEMON_SOCKET", socket());
    // Another daemon (another home) holds the port; this one's bind failed, so
    // its pong names no MCP server: stdio, even though the port answers.
    const { server, port } = await fakeMcp("failproofai_local", "other-daemon");
    track(server);
    const daemon = track(await fakeDaemon(socket()));
    expect(await probeSelfReportHttpInstance(port)).toBe("other-daemon");
    expect(await selfReportDaemonLive(port)).toBe(false);
    const r = await syncSelfReportMcp({
      quiet: true, agents: ["claude"], binaryPath: CLI,
      deps: { hooksInstalled: () => true, settings: { enabled: true, port } },
    });
    expect(r[0]).toMatchObject({ transport: "stdio" });
    await new Promise((ok) => daemon.close(ok));
    closeAll.pop();
    // This daemon serves MCP too, under its own id, but the port answers with
    // another id: still stdio.
    track(await fakeDaemon(socket(), true, { instanceId: "this-daemon", port }));
    expect(await selfReportDaemonLive(port)).toBe(false);
  });

  it("a pong naming another port, or an endpoint with no instance id, is stdio", async () => {
    vi.stubEnv("FAILPROOFAI_DAEMON_SOCKET", socket());
    const { server, port } = await fakeMcp("failproofai_local", "inst-1");
    track(server);
    const daemon = track(await fakeDaemon(socket(), true, { instanceId: "inst-1", port: port + 1 }));
    expect(await selfReportDaemonLive(port)).toBe(false);
    await new Promise((ok) => daemon.close(ok));
    closeAll.pop();
    const old = await fakeMcp("failproofai_local", null);
    track(old.server);
    expect(await probeSelfReportHttpInstance(old.port)).toBe("");
    track(await fakeDaemon(socket(), true, { instanceId: "inst-1", port: old.port }));
    expect(await selfReportDaemonLive(old.port)).toBe(false);
  });

  it("another server on the port is not ours", async () => {
    const { server, port } = await fakeMcp("someone-else");
    track(server);
    expect(await probeSelfReportHttp(port)).toBe(false);
  });

  it("is not asked when the feature is off or no agent would get an entry", async () => {
    const daemonLive = vi.fn(async () => true);
    await syncSelfReportMcp({ quiet: true, deps: { daemonLive, hooksInstalled: () => true, settings: { enabled: false, port: 4319 } } });
    await syncSelfReportMcp({ quiet: true, binaryPath: CLI, deps: { daemonLive, hooksInstalled: () => false, settings: { enabled: true, port: 4319 } } });
    expect(daemonLive).not.toHaveBeenCalled();
  });

  it("selfReportSyncChanged is true only for an add, update or remove", async () => {
    const first = await syncSelfReportMcp(enabledOpts({ agents: ["claude"] }));
    expect(selfReportSyncChanged(first)).toBe(true);
    expect(selfReportSyncChanged(await syncSelfReportMcp(enabledOpts({ agents: ["claude"] })))).toBe(false);
  });
});

describe("selfReportRegistrationStatus", () => {
  it("reports registered, transport, conflict and hooked per file without writing", async () => {
    await syncSelfReportMcp(enabledOpts({ agents: ["claude"] }, false));
    put(pathOf("cursor"), JSON.stringify({ mcpServers: { failproofai_local: { url: "https://elsewhere" } } }));
    const s = selfReportRegistrationStatus({ agents: ["claude", "cursor", "factory"], hooksInstalled: (a) => a === "claude" });
    expect(s).toEqual([
      expect.objectContaining({ agent: "claude", hooked: true, registered: true, transport: "stdio", endpoint: CLI, conflict: false }),
      expect.objectContaining({ agent: "cursor", hooked: false, registered: false, conflict: true }),
      expect.objectContaining({ agent: "factory", hooked: false, registered: false, conflict: false }),
    ]);
    expect(existsSync(pathOf("factory"))).toBe(false);
  });
});

describe("mergeTomlManagedBlock", () => {
  const M = { begin: "# >>> b >>>", end: "# <<< b <<<" };
  it("appends, replaces in place and removes byte for byte", async () => {
    const orig = 'a = 1\n[t]\nb = 2 # c\n';
    const one = mergeTomlManagedBlock(orig, "# >>> b >>>\nx = 1\n# <<< b <<<\n", M);
    expect(one).toBe(`${orig}\n# >>> b >>>\nx = 1\n# <<< b <<<\n`);
    const two = mergeTomlManagedBlock(one, "# >>> b >>>\nx = 2\n# <<< b <<<\n", M);
    expect(two).toContain("x = 2");
    expect(two).not.toContain("x = 1");
    expect(mergeTomlManagedBlock(two, null, M)).toBe(orig);
  });
  it("throws on a half block", async () => {
    expect(() => mergeTomlManagedBlock("# >>> b >>>\nx=1\n", null, M)).toThrow();
  });
});

describe("on by default: install, disable, enable", () => {
  const settingsFile = () => resolve(home, ".failproofai", "self-report.json");
  /** The sync the CLI runs, against this test's agents and with no daemon. */
  const sync = () =>
    syncSelfReportMcp({
      quiet: true,
      binaryPath: CLI,
      agents: ["claude", "cursor"],
      deps: { daemonLive: async () => false, hooksInstalled: () => true },
    });

  it("a fresh install with no file writes it on, registers the server and records", async () => {
    expect(existsSync(settingsFile())).toBe(false);
    const written = await ensureSelfReportSettingsFile();
    expect(written).toMatchObject({ enabled: true, source: "local" });
    expect(readEffectiveSelfReport()?.categories.map((c) => c.name)).toEqual([
      "looping", "cannot_do_request", "invalid_tool_or_credential", "missing_context", "repeated_tool_failure", "task_failure",
    ]);
    const results = await sync();
    expect(results.map((r) => r.status)).toEqual(["ok", "ok"]);
    expect(entryIn("claude")).toMatchObject({ type: "stdio" });
    expect(entryIn("cursor")).toBeDefined();
    expect(readEnabledSelfReport()).not.toBeNull();
    // A second install leaves the file as it is.
    expect(await ensureSelfReportSettingsFile()).toBeNull();
  });

  it("disable removes the entries and stops recording; enable brings both back", async () => {
    await ensureSelfReportSettingsFile();
    await sync();
    expect(entryIn("claude")).toBeDefined();

    const off = await runSelfReportCommand(["disable"], { sync });
    expect(off.exitCode).toBe(0);
    expect(readEffectiveSelfReport()?.enabled).toBe(false);
    expect(readEnabledSelfReport()).toBeNull();
    expect(entryIn("claude")).toBeUndefined();
    expect(entryIn("cursor")).toBeUndefined();
    const config = JSON.parse(read(resolve(home, ".failproofai", "config.json")));
    expect(config.selfReport.enabled).toBe(false);

    // An explicit off wins over a later install, with or without the file.
    expect(await ensureSelfReportSettingsFile()).toBeNull();
    rmSync(settingsFile());
    expect(readEnabledSelfReport()).toBeNull();
    expect(await ensureSelfReportSettingsFile()).toMatchObject({ enabled: false });
    expect((await sync()).every((r) => r.status === "ok")).toBe(true);
    expect(entryIn("claude")).toBeUndefined();

    const on = await runSelfReportCommand(["enable"], { sync });
    expect(on.exitCode).toBe(0);
    expect(readEnabledSelfReport()).not.toBeNull();
    expect(entryIn("claude")).toBeDefined();
    expect(entryIn("cursor")).toBeDefined();
  });

  it("a Cloud-enrolled machine writes no file on install and stays off until the daemon writes it", async () => {
    vi.stubEnv("FAILPROOFAI_CLOUD_URL", "https://cloud.example.com");
    expect(await ensureSelfReportSettingsFile()).toBeNull();
    expect(existsSync(settingsFile())).toBe(false);
    expect(readEnabledSelfReport()).toBeNull();
    await sync();
    expect(entryIn("claude")).toBeUndefined();
    const refused = await runSelfReportCommand(["disable"], { sync });
    expect(refused.exitCode).toBe(1);
    expect(refused.lines.join("\n")).toContain("Settings > Self Reports");
  });

  it("a malformed file is off and an install leaves it alone", async () => {
    put(settingsFile(), "{ not json");
    expect(await ensureSelfReportSettingsFile()).toBeNull();
    expect(read(settingsFile())).toBe("{ not json");
    expect(readEnabledSelfReport()).toBeNull();
    await sync();
    expect(entryIn("claude")).toBeUndefined();
  });
});

describe("the test-only real-home guard", () => {
  it("refuses to write an agent config under the developer's real home", async () => {
    const { userInfo } = await import("node:os");
    const { join } = await import("node:path");
    const realHome = userInfo().homedir;
    const prev = process.env.HOME;
    // Simulate a test that forgot to move HOME: the writer resolves the real home.
    process.env.HOME = realHome;
    try {
      const mod = await import("../../src/hooks/self-report-install");
      const results = await mod.syncSelfReportMcp({ enabled: true, quiet: true, agents: ["cursor"], alsoHooked: ["cursor"] } as never);
      const target = join(realHome, ".cursor", "mcp.json");
      const written = results.find((r: { agent: string; path?: string; action?: string }) => r.agent === "cursor");
      expect(written?.action).not.toBe("added");
      expect(written?.action).not.toBe("updated");
      expect(String(written?.path ?? target).startsWith(realHome)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.HOME;
      else process.env.HOME = prev;
    }
  });
});

/**
 * A newer CLI run by its path, with an older global first on PATH, registered
 * the older one, which has no `mcp` command (#1105 automated review).
 */
describe("the CLI Self Reports registers", () => {
  const own = { path: "/opt/new/dist/cli.mjs", version: "1.0.18" };

  it("keeps the CLI on PATH when it is this version", () => {
    expect(sameVersionOrOwn("/usr/local/bin/x", own, () => "1.0.18")).toBe("/usr/local/bin/x");
  });

  it("registers this CLI's own entry when the one found is another version", () => {
    expect(sameVersionOrOwn("/usr/local/bin/x", own, () => "1.0.17")).toBe(own.path);
  });

  // One that cannot say is not registered over our own: an unversioned fallback
  // was registered and its `mcp` failed (#1105 automated review).
  it("registers this CLI's own entry when the one found cannot say its version", () => {
    expect(sameVersionOrOwn("/usr/local/bin/x", own, () => null)).toBe(own.path);
  });

  // A service's PATH may hold no `node` for the link's shebang; the entry is run
  // with this process's runtime, so its version is still learned.
  it("learns a JS entry's version with this process's runtime, whatever PATH holds", () => {
    const root = mkdtempSync(resolve(tmpdir(), "cli-runtime-"));
    const savedPath = process.env.PATH;
    try {
      const entry = resolve(root, "cli.mjs");
      writeFileSync(entry, "#!/usr/bin/env definitely-not-a-runtime\nconsole.log('7.7.7');\n", { mode: 0o755 });
      symlinkSync(entry, resolve(root, "failproofai"));
      process.env.PATH = "/nonexistent";
      expect(cliVersionOf(resolve(root, "failproofai"))).toBe("7.7.7");
    } finally {
      process.env.PATH = savedPath;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads a CLI's version from the package its entry resolves into, without running it", () => {
    const root = mkdtempSync(resolve(tmpdir(), "cli-version-"));
    try {
      const pkg = resolve(root, "lib", "node_modules", "failproofai");
      mkdirSync(resolve(pkg, "dist"), { recursive: true });
      writeFileSync(resolve(pkg, "package.json"), JSON.stringify({ name: "failproofai", version: "1.0.17" }));
      // Not runnable at all: the version must come from package.json.
      writeFileSync(resolve(pkg, "dist", "cli.mjs"), "exit 1\n", { mode: 0o644 });
      mkdirSync(resolve(root, "bin"));
      symlinkSync(resolve(pkg, "dist", "cli.mjs"), resolve(root, "bin", "failproofai"));
      expect(cliVersionOf(resolve(root, "bin", "failproofai"))).toBe("1.0.17");
      // Another package's manifest is not ours, and a CLI that cannot run says nothing.
      writeFileSync(resolve(pkg, "package.json"), JSON.stringify({ name: "other", version: "9.9.9" }));
      expect(cliVersionOf(resolve(root, "bin", "failproofai"))).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps PATH's when this CLI's own entry is unknown, as the hooks do", () => {
    expect(sameVersionOrOwn("/usr/local/bin/x", null, () => "1.0.17")).toBe("/usr/local/bin/x");
  });

  it("reads its own entry and version from the package root", () => {
    const root = mkdtempSync(resolve(tmpdir(), "own-cli-"));
    try {
      expect(ownSelfReportCli(root)).toBeNull();
      writeFileSync(resolve(root, "package.json"), JSON.stringify({ version: "9.9.9" }));
      mkdirSync(resolve(root, "dist"));
      writeFileSync(resolve(root, "dist", "cli.mjs"), "#!/usr/bin/env node\n", { mode: 0o755 });
      expect(ownSelfReportCli(root)).toEqual({ path: resolve(root, "dist", "cli.mjs"), version: "9.9.9" });
      expect(ownSelfReportCli(undefined)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
