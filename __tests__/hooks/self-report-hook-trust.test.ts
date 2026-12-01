// @vitest-environment node
//
// Self Reports for Claude Code and Codex, whose hook is the recorder: when that
// hook will not run (an untrusted Codex, Claude Code with hooks off) the stdio
// server records the report instead, and never a second time when it did.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getIntegration } from "../../src/hooks/integrations";
import { failproofaiCodexHookIdentities } from "../../src/hooks/codex-system-hooks";
import {
  claudeHooksBlockedReason,
  codexReportHookRuns,
  selfReportHookRecordedRecently,
  selfReportHookState,
} from "../../src/hooks/self-report-hook-trust";
import {
  handleSelfReportRpc,
  selfReportClaudeTranscriptSession,
  selfReportCodexRolloutSession,
} from "../../src/hooks/self-report-mcp";
import { selfReportCliDirs, resolveSelfReportCliPath, syncSelfReportMcp } from "../../src/hooks/self-report-install";
import { writeEffectiveSelfReport } from "../../src/hooks/self-report";
import { SELF_REPORT_AGENT_PIDS_KEY_V1, selfReportMarkAgentPid, selfReportServerAgentPid } from "../../src/hooks/self-report-ancestry";
import { selfReportFindSessionMatch, writeSelfReportEvent } from "../../src/hooks/self-report-mcp";
import { runSelfReportCommand } from "../../src/hooks/self-report-cli";

const BIN = "/usr/local/bin/failproofai";
const CURRENT = () => "0.172.0";
let home: string;

beforeEach(() => {
  home = mkdtempSync(resolve(tmpdir(), "fp-sr-trust-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
  vi.stubEnv("FAILPROOFAI_HOME", join(home, ".failproofai"));
  vi.stubEnv("FAILPROOFAI_CLAUDE_MANAGED_SETTINGS", join(home, "managed-settings.json"));
  mkdirSync(join(home, ".codex"), { recursive: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function writeCodexHooks(file = join(home, ".codex", "hooks.json")): void {
  const settings: Record<string, unknown> = {};
  getIntegration("codex").writeHookEntries(settings, BIN, "user");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2));
}

function trust(file: string, only?: (key: string) => boolean): void {
  const lines = failproofaiCodexHookIdentities(file)
    .filter((h) => !only || only(h.key))
    .flatMap((h) => [`[hooks.state.${JSON.stringify(h.key)}]`, `trusted_hash = ${JSON.stringify(h.hash)}`, ""]);
  writeFileSync(join(home, ".codex", "config.toml"), `model = "o3"\n${lines.join("\n")}\n`);
}

const noSystem = { codexSystemPresent: () => false, codexVersion: CURRENT };

describe("will Codex run failproofai's PreToolUse hook?", () => {
  it("no hooks.json of ours: no", () => {
    expect(codexReportHookRuns(undefined, noSystem)).toBe(false);
  });

  it("hooks.json, untrusted (the laptop run): no; trusted at its current hash: yes", () => {
    writeCodexHooks();
    writeFileSync(join(home, ".codex", "config.toml"), 'model = "o3"\n');
    expect(codexReportHookRuns(undefined, noSystem)).toBe(false);
    trust(join(home, ".codex", "hooks.json"));
    expect(codexReportHookRuns(undefined, noSystem)).toBe(true);
  });

  it("only the PreToolUse hook matters, since it is the one that records", () => {
    writeCodexHooks();
    trust(join(home, ".codex", "hooks.json"), (k) => !k.includes(":pre_tool_use:"));
    expect(codexReportHookRuns(undefined, noSystem)).toBe(false);
    trust(join(home, ".codex", "hooks.json"), (k) => k.includes(":pre_tool_use:"));
    expect(codexReportHookRuns(undefined, noSystem)).toBe(true);
  });

  it("a project's .codex/hooks.json above the working directory counts, trusted like the user's", () => {
    const project = join(home, "proj");
    writeCodexHooks(join(project, ".codex", "hooks.json"));
    trust(join(project, ".codex", "hooks.json"));
    expect(codexReportHookRuns(undefined, noSystem)).toBe(false);
    mkdirSync(join(project, "src"), { recursive: true });
    expect(codexReportHookRuns(join(project, "src"), noSystem)).toBe(true);
  });

  it("system hooks (run without trust) and a Codex older than the trust gate: yes", () => {
    expect(codexReportHookRuns(undefined, { codexSystemPresent: () => true })).toBe(true);
    writeCodexHooks();
    expect(codexReportHookRuns(undefined, { codexSystemPresent: () => false, codexVersion: () => "0.120.0" })).toBe(true);
  });
});

describe("will Claude Code run failproofai's hooks?", () => {
  it("disableAllHooks, with Claude Code's precedence, and a managed allowManagedHooksOnly", () => {
    const project = join(home, "proj");
    mkdirSync(join(project, ".claude"), { recursive: true });
    mkdirSync(join(home, ".claude"), { recursive: true });
    expect(claudeHooksBlockedReason(project)).toBeNull();
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ disableAllHooks: true }));
    expect(claudeHooksBlockedReason(project)).toMatch(/disableAllHooks/);
    // A closer layer that sets it false wins.
    writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ disableAllHooks: false }));
    expect(claudeHooksBlockedReason(project)).toBeNull();
    writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ disableAllHooks: true }));
    expect(claudeHooksBlockedReason(project)).toMatch(/settings\.local\.json/);
    rmSync(join(project, ".claude", "settings.local.json"));
    writeFileSync(join(home, "managed-settings.json"), JSON.stringify({ allowManagedHooksOnly: true }));
    expect(claudeHooksBlockedReason(project)).toMatch(/allowManagedHooksOnly/);
  });
});

describe("selfReportHookState (status, sync)", () => {
  it("names the recorder and, for an untrusted Codex, how to trust the hooks", () => {
    writeCodexHooks();
    writeFileSync(join(home, ".codex", "config.toml"), "");
    const untrusted = selfReportHookState("codex", { ...noSystem, userHooksInstalled: () => true });
    expect(untrusted).toMatchObject({ recorder: "server", reason: expect.stringMatching(/not trusted/) });
    expect(untrusted.recorder === "server" && untrusted.fix).toMatch(/failproofai config.*sudo.*codex.*approve/);
    trust(join(home, ".codex", "hooks.json"));
    expect(selfReportHookState("codex", { ...noSystem, userHooksInstalled: () => true })).toEqual({ recorder: "hook" });
    expect(selfReportHookState("claude", { userHooksInstalled: () => true })).toEqual({ recorder: "hook" });
    expect(selfReportHookState("claude", { userHooksInstalled: () => false })).toMatchObject({ recorder: "server" });
    expect(selfReportHookState("pi")).toEqual({ recorder: "hook" });
  });

  it("sync puts an agent whose hook will not record on stdio even with a live daemon", async () => {
    const r = await syncSelfReportMcp({
      quiet: true, binaryPath: BIN, agents: ["claude", "codex"],
      deps: {
        daemonLive: async () => true, hooksInstalled: () => true, settings: { enabled: true, port: 4319 },
        hookRecords: (a) => a === "claude",
        // The HTTP path is off by default (next test); this exercises it.
        httpAgents: ["claude", "codex"],
      },
    });
    expect(r.map((x) => [x.agent, x.transport])).toEqual([["claude", "http"], ["codex", "stdio"]]);
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toContain('args = ["mcp", "--agent", "codex"]');
  });

  // Review 4722003649: the entry is user-wide, but a Claude Code project can
  // switch the hooks off (`.claude/settings.local.json`, `disableAllHooks`),
  // and the daemon's endpoint records nothing for Claude Code. So by default
  // no agent is put on HTTP, however healthy the daemon and the user hooks.
  it("by default registers Claude Code and Codex over stdio even with a live daemon and hooks that record", async () => {
    const project = join(home, "proj");
    mkdirSync(join(project, ".claude"), { recursive: true });
    writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ disableAllHooks: true }));
    const daemonLive = vi.fn(async () => true);
    const r = await syncSelfReportMcp({
      quiet: true, binaryPath: BIN, agents: ["claude", "codex"],
      deps: { daemonLive, hooksInstalled: () => true, settings: { enabled: true, port: 4319 }, hookRecords: () => true },
    });
    expect(r.map((x) => [x.agent, x.transport])).toEqual([["claude", "stdio"], ["codex", "stdio"]]);
    expect(daemonLive).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers.failproofai_local).toEqual({
      type: "stdio", command: BIN, args: ["mcp", "--agent", "claude"], alwaysLoad: true,
    });
  });

  it("status shows who records, repairs an untrusted Codex left on HTTP, and says how to trust the hooks", async () => {
    writeEffectiveSelfReport({ enabled: true });
    let synced = 0;
    const row = (transport: "http" | "stdio", endpoint: string) => ({
      agent: "codex" as const, path: "/x/config.toml", hooked: true, registered: true, transport, endpoint, conflict: false,
    });
    let rows = [row("http", "http://127.0.0.1:4319/mcp?agent=codex")];
    const r = await runSelfReportCommand(["status"], {
      probeEndpoint: async () => true,
      daemonLive: async () => true,
      registrations: () => rows,
      hookState: () => ({ recorder: "server", reason: "Codex has not trusted failproofai's hooks, so it does not run them", fix: "Trust them." }),
      sync: async () => {
        synced++;
        rows = [row("stdio", BIN)];
        return [{ agent: "codex", path: "/x/config.toml", action: "updated", transport: "stdio", status: "ok" }];
      },
    });
    expect(synced).toBe(1);
    const text = r.lines.join("\n");
    expect(text).toContain("Repaired:");
    expect(text).toMatch(/codex +stdio/);
    expect(text).toContain("reports recorded by the MCP server: Codex has not trusted failproofai's hooks");
    expect(text).toContain("Trust them.");

    // An HTTP entry is repaired even while the hook records: no agent belongs
    // on HTTP any more (a project can switch the hooks off).
    const ok = await runSelfReportCommand(["status"], {
      probeEndpoint: async () => true, daemonLive: async () => true,
      registrations: () => [row("http", "http://127.0.0.1:4319/mcp?agent=codex")],
      hookState: () => ({ recorder: "hook" }),
      sync: async () => (synced++, []),
    });
    expect(synced).toBe(2);
    const stdioOk = await runSelfReportCommand(["status"], {
      probeEndpoint: async () => true, daemonLive: async () => true,
      registrations: () => [row("stdio", BIN)],
      hookState: () => ({ recorder: "hook" }),
      sync: async () => (synced++, []),
    });
    expect(synced).toBe(2);
    expect(ok.lines.join("\n") + stdioOk.lines.join("\n")).toContain("reports recorded by its hook");
  });
});

describe("the server records what the hook did not, once", () => {
  const call = (args: Record<string, unknown>) => ({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "report", arguments: args } });
  const events = () => {
    try {
      return readdirSync(join(home, ".failproofai", "custom-agents", "events")).map((f) =>
        JSON.parse(readFileSync(join(home, ".failproofai", "custom-agents", "events", f), "utf8")),
      );
    } catch {
      return [];
    }
  };
  // A hook row records the agent process above its hook; this server's own
  // agent (what the server reads from its process tree) stands for "ours".
  const AGENT = selfReportServerAgentPid() ?? 0;
  const hookRow = (over: Record<string, unknown>) => {
    mkdirSync(join(home, ".failproofai", "hook-activity"), { recursive: true });
    writeFileSync(
      join(home, ".failproofai", "hook-activity", "current.jsonl"),
      JSON.stringify({
        timestamp: Date.now() - 1000, eventType: "PreToolUse", integration: "codex", sessionId: "s", decision: "allow",
        agentPid: AGENT, ...over,
      }) + "\n",
    );
  };

  const projA = "/work/project-a";
  const projB = "/work/project-b";
  const hookRows = (...rows: Record<string, unknown>[]) => {
    mkdirSync(join(home, ".failproofai", "hook-activity"), { recursive: true });
    writeFileSync(
      join(home, ".failproofai", "hook-activity", "current.jsonl"),
      rows.map((over) => JSON.stringify({
        timestamp: Date.now() - 1000, eventType: "PreToolUse", integration: "codex", sessionId: "s", decision: "allow",
        agentPid: AGENT, ...over,
      })).join("\n") + "\n",
    );
  };

  it("a hook row with the same report in the same directory suppresses it; a different one, an old one or another agent's does not", () => {
    const args = { category: "invalid_tool_or_credential", detail: "token expired" };
    const fresh = () => rmSync(join(home, ".failproofai", "cache"), { recursive: true, force: true });
    hookRow({ cwd: projA, selfReport: { ...args, source: "mcp" } });
    expect(selfReportHookRecordedRecently("codex", { ...args, detail: "other" }, Date.now(), projA)).toBe(false);
    expect(selfReportHookRecordedRecently("claude", args, Date.now(), projA)).toBe(false);
    expect(selfReportHookRecordedRecently("codex", args, Date.now())).toBe(false); // no cwd: never a match
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(true);
    fresh();
    hookRow({ cwd: projA, selfReport: { ...args, source: "mcp" }, timestamp: Date.now() - 10 * 60 * 1000 });
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(false);
    hookRow({ cwd: projA, eventType: "PostToolUse", selfReport: { ...args, source: "mcp" } });
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(false);
    hookRow({ selfReport: { ...args, source: "mcp" } }); // a row with no cwd
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(false);
    // Aliased arguments are compared as the hook recorded them.
    fresh();
    hookRow({ cwd: projA, selfReport: { ...args, source: "mcp" } });
    expect(selfReportHookRecordedRecently("codex", { type: args.category, summary: args.detail }, Date.now(), projA)).toBe(true);
  });

  it("matches a hook row that holds the inferred category to the call that left it out", () => {
    writeEffectiveSelfReport({ enabled: true });
    const detail = "The DEPLOY_TOKEN is not set.";
    hookRow({ cwd: projA, selfReport: { category: "invalid_tool_or_credential", detail, source: "mcp" } });
    expect(selfReportHookRecordedRecently("codex", { detail }, Date.now(), projA)).toBe(true);
  });

  // Review 4722003644: the same text in another project, or a second call,
  // is a distinct report.
  it("never lets one project's hook row suppress another project's report", () => {
    const args = { category: "invalid_tool_or_credential", detail: "token expired" };
    hookRow({ cwd: projA, selfReport: { ...args, source: "mcp" } });
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projB)).toBe(false);
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(true);
  });

  it("lets each hook row vouch for one call only (repeated text in one session)", () => {
    const args = { category: "looping", detail: "same words" };
    hookRows(
      { cwd: projA, sessionId: "s1", toolCallId: "t1", selfReport: { ...args, source: "mcp" } },
      { cwd: projA, sessionId: "s1", toolCallId: "t2", selfReport: { ...args, source: "mcp" } },
    );
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(true);
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(true);
    // A third identical call has no hook row of its own: recorded by the server.
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(false);
  });

  // F14: matching on text and directory let session B (its hooks did not run)
  // take session A's row, so B's report answered "Recorded." with no event,
  // and A's own call then found no row and was recorded under the wrong session.
  it("never lets another session's hook row stand for a call (concurrent sessions in one directory)", () => {
    const args = { category: "invalid_tool_or_credential", detail: "token expired" };
    const A = 31001;
    const B = 31002;
    // Session A's hook recorded its report; session B's hooks did not run.
    hookRows({ cwd: projA, sessionId: "sA", toolCallId: "tA", selfReport: { ...args, source: "mcp" }, agentPid: A });
    // B's identical report arrives first: not A's row, so B's server records it.
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, B)).toBe(false);
    // A's call still finds its own row, which B did not consume.
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, A)).toBe(true);
  });

  // Round 2: B started INSIDE A (A's shell tool runs it, same directory). A is
  // an ancestor of B's hooks, so "any ancestor" matching let A's server claim
  // B's row; the match is now the exact agent pid each side names.
  it("a nested agent's hook row is never claimed by the agent it runs inside", () => {
    const args = { category: "looping", detail: "same words" };
    const A = 61001;
    const B = 61002; // a child of A's shell
    hookRows({ cwd: projA, sessionId: "sB", toolCallId: "tB", selfReport: { ...args, source: "mcp" }, agentPid: B });
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, A)).toBe(false);
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, B)).toBe(true);
  });

  it("a nested agent's report is filed under its own session, never the outer agent's", async () => {
    writeEffectiveSelfReport({ enabled: true });
    const A = 71001;
    const B = 71002;
    // A's session is known (its session-start/prompt rows carry A); B's hooks
    // did not run, so B has no rows at all.
    hookRows(
      { cwd: projA, sessionId: "session-A", eventType: "SessionStart", agentPid: A },
      { cwd: projA, sessionId: "session-A", eventType: "UserPromptSubmit", agentPid: A },
    );
    const excluded = new Set<string>();
    expect(selfReportFindSessionMatch("claude", projA, Date.now(), B, excluded)).toBeNull();
    expect([...excluded]).toEqual([]); // other integration's rows are not looked at
    hookRows(
      { integration: "claude", cwd: projA, sessionId: "session-A", eventType: "SessionStart", agentPid: A },
      { integration: "claude", cwd: projA, sessionId: "session-A", eventType: "UserPromptSubmit", agentPid: A },
    );
    expect(selfReportFindSessionMatch("claude", projA, Date.now(), B, excluded)).toBeNull();
    expect([...excluded]).toEqual(["session-A"]);
    // A's own server still finds A's session.
    expect(selfReportFindSessionMatch("claude", projA, Date.now(), A)?.sessionId).toBe("session-A");
    // Once B's own rows exist they win, exactly.
    hookRows(
      { integration: "claude", cwd: projA, sessionId: "session-A", eventType: "UserPromptSubmit", agentPid: A },
      { integration: "claude", cwd: projA, sessionId: "session-B", eventType: "SessionStart", agentPid: B, timestamp: Date.now() - 5000 },
    );
    expect(selfReportFindSessionMatch("claude", projA, Date.now(), B)?.sessionId).toBe("session-B");
    // Written end to end: B's report with no rows of its own is not A's. The
    // transcript fallback may not hand back A's session either.
    hookRows(
      { integration: "claude", cwd: projA, sessionId: "session-A", eventType: "SessionStart", agentPid: A },
    );
    const transcripts = join(home, ".claude", "projects", projA.replace(/[^A-Za-z0-9]/g, "-"));
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl"), "{}\n");
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, ".claude"));
    try {
      const fromB = await writeSelfReportEvent({ integration: "claude", category: "looping", detail: "x", cwd: projA, agentPid: B });
      expect(fromB.event.session_id).toBe("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
      hookRows(
        { integration: "claude", cwd: projA, sessionId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", eventType: "SessionStart", agentPid: A },
      );
      const again = await writeSelfReportEvent({ integration: "claude", category: "looping", detail: "x", cwd: projA, agentPid: B });
      expect(again.event.session_id).toBe("unattributed");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("each of two sessions in one directory claims only its own row", () => {
    const args = { category: "looping", detail: "same words" };
    hookRows(
      { cwd: projA, sessionId: "s1", toolCallId: "t1", selfReport: { ...args, source: "mcp" }, agentPid: 51001 },
      { cwd: projA, sessionId: "s2", toolCallId: "t2", selfReport: { ...args, source: "mcp" }, agentPid: 51002 },
    );
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 51002)).toBe(true);
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 51002)).toBe(false);
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 51001)).toBe(true);
  });

  // Round 3, item 6: after `npm i -g` the daemon's warm worker keeps running the
  // previous build until the daemon restarts. That worker copies only the
  // earlier list form of the stamp onto the row.
  describe("mixed builds during an upgrade", () => {
    const args = { category: "looping", detail: "same words" };

    it("new hook client + a row written by the previous build's worker: the new server still matches it", () => {
      // The new client stamps both forms (self-report-ancestry.test.ts).
      const payload = JSON.parse(
        selfReportMarkAgentPid("codex", "PreToolUse", JSON.stringify({ tool_name: "mcp__failproofai_local__report", tool_input: args }), () => 81001),
      ) as Record<string, unknown>;
      // What the previous build's handler did with it: copy the list form only.
      const oldWorkerRow = { cwd: projA, selfReport: { ...args, source: "mcp" }, agentPid: undefined, selfReportAgentPids: payload[SELF_REPORT_AGENT_PIDS_KEY_V1] };
      expect(oldWorkerRow.selfReportAgentPids).toEqual([81001]);
      hookRows(oldWorkerRow);
      expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 81002)).toBe(false);
      expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 81001)).toBe(true);
    });

    it("an earlier-format row read by the new server: matched only by its first pid, else recorded", () => {
      // The previous build's own client wrote the whole ancestry, nearest first.
      hookRows({ cwd: projA, selfReport: { ...args, source: "mcp" }, agentPid: undefined, selfReportAgentPids: [82001, 82000] });
      expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 82000)).toBe(false); // an outer process: record
      expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 82001)).toBe(true);
      // A shell first (the usual hook runner): the agent cannot be told, so the report is recorded.
      hookRows({ cwd: projA, selfReport: { ...args, source: "mcp" }, agentPid: undefined, selfReportAgentPids: [83005, 83001] });
      expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 83001)).toBe(false);
    });
  });

  it("a row that does not say which agent process wrote it never vouches for a call: the report is recorded", () => {
    const args = { category: "looping", detail: "same words" };
    hookRows({ cwd: projA, selfReport: { ...args, source: "mcp" }, agentPid: undefined });
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(false);
    hookRows({ cwd: projA, selfReport: { ...args, source: "mcp" }, agentPid: "x" });
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA)).toBe(false);
    // A server whose agent is gone (reparented to init) cannot be matched either.
    hookRows({ cwd: projA, selfReport: { ...args, source: "mcp" }, agentPid: 1 });
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, 1)).toBe(false);
    expect(selfReportHookRecordedRecently("codex", args, Date.now(), projA, undefined)).toBe(false);
  });

  it("an untrusted Codex's report lands once, on the session Codex's own rollout names", async () => {
    writeEffectiveSelfReport({ enabled: true });
    const project = join(home, "proj");
    const day = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const dir = join(home, ".codex", "sessions", String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()));
    mkdirSync(dir, { recursive: true });
    mkdirSync(project, { recursive: true });
    const meta = (id: string, cwd: string) => JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n";
    writeFileSync(join(dir, "rollout-a-elsewhere.jsonl"), meta("other-id", join(home, "elsewhere")));
    writeFileSync(join(dir, "rollout-b.jsonl"), meta("codex-session-1", project));
    expect(selfReportCodexRolloutSession(project)).toEqual({ sessionId: "codex-session-1", cwd: project });
    // Too old: outside the 6 h window.
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
    utimesSync(join(dir, "rollout-b.jsonl"), old, old);
    expect(selfReportCodexRolloutSession(project)).toBeNull();
    utimesSync(join(dir, "rollout-b.jsonl"), new Date(), new Date());

    const args = { category: "invalid_tool_or_credential", detail: "tickets: 401, token expired" };
    const reply = await handleSelfReportRpc(call(args), { agent: "codex", cwd: project });
    expect(reply).toMatchObject({ result: { content: [{ type: "text", text: "Recorded." }] } });
    expect(events()).toEqual([expect.objectContaining({ integration: "codex", session_id: "codex-session-1", agent_id: "codex-proj", ...args })]);

    // The same call after the hook recorded it: nothing more.
    hookRow({ cwd: project, selfReport: { ...args, source: "mcp" } });
    await handleSelfReportRpc(call(args), { agent: "codex", cwd: project });
    expect(events()).toHaveLength(1);
  });

  it("Claude Code with hooks off: attributed to its newest transcript in that directory", () => {
    const project = join(home, "my.proj");
    const dir = join(home, ".claude", "projects", project.replace(/[^A-Za-z0-9]/g, "-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "11111111-1111-4111-8111-111111111111.jsonl"), "{}\n");
    const older = new Date(Date.now() - 60_000);
    utimesSync(join(dir, "11111111-1111-4111-8111-111111111111.jsonl"), older, older);
    writeFileSync(join(dir, "22222222-2222-4222-8222-222222222222.jsonl"), "{}\n");
    expect(selfReportClaudeTranscriptSession(project)).toEqual({ sessionId: "22222222-2222-4222-8222-222222222222", cwd: project });
    expect(selfReportClaudeTranscriptSession(join(home, "other"))).toBeNull();
  });
});

describe("the CLI a daemon's sync registers for stdio", () => {
  it("looks beside the node that runs it, then npm's and bun's global bins", () => {
    const dirs = selfReportCliDirs({ NPM_CONFIG_PREFIX: "/opt/npm" }, "/home/u/.nvm/versions/node/v26/bin/node", "/home/u");
    expect(dirs).toEqual([
      "/home/u/.nvm/versions/node/v26/bin",
      "/opt/npm/bin",
      "/home/u/.npm-global/bin",
      "/usr/local/bin",
      "/home/u/.bun/bin",
    ]);
  });

  it("finds the npm link next to node when PATH has no failproofai (a systemd unit's PATH)", () => {
    const bin = join(home, "nodebin");
    mkdirSync(bin);
    writeFileSync(join(bin, "failproofai"), "#!/bin/sh\n");
    chmodSync(join(bin, "failproofai"), 0o755);
    vi.stubEnv("PATH", "/nonexistent");
    vi.stubEnv("FAILPROOFAI_BINARY_OVERRIDE", "");
    const execPath = process.execPath;
    Object.defineProperty(process, "execPath", { value: join(bin, "node"), configurable: true });
    const argv1 = process.argv[1];
    process.argv[1] = "/x/lib/node_modules/failproofai/dist/cli.mjs";
    try {
      expect(resolveSelfReportCliPath()).toBe(join(bin, "failproofai"));
    } finally {
      Object.defineProperty(process, "execPath", { value: execPath, configurable: true });
      process.argv[1] = argv1;
    }
  });
});
