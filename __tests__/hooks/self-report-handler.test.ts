// @vitest-environment node
/**
 * The Self Reports short-circuit in evaluateHookEvent: a call to the report
 * tool is allowed before ANY policy, pause, fail-closed or Jev logic, and is
 * recorded on its activity row. The control call in each case (a plain Bash
 * call) shows the same setup really does deny, so an allow is not vacuous.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
vi.mock("../../src/hooks/effective-reviewers", async (orig) => {
  const real = await orig<typeof import("../../src/hooks/effective-reviewers")>();
  // "Jev is configured": every gate that reaches the two-tier path asks this.
  return { ...real, jevChecksInstalled: vi.fn(() => true), packJevChecksInstalled: vi.fn(() => true) };
});

import { evaluateHookEvent } from "../../src/hooks/handler";
import { loadAllCustomHooks } from "../../src/hooks/custom-hooks-loader";
import { readMergedHooksConfig } from "../../src/hooks/hooks-config";
import { jevChecksInstalled } from "../../src/hooks/effective-reviewers";
import { writePause } from "../../src/hooks/session-pause";
import { _resetForTest } from "../../src/hooks/hook-activity-store";
import { INTEGRATION_TYPES } from "../../src/hooks/types";
import { HEALTH_PROBE_SOURCE } from "../../src/hooks/health-probe";
import { writeEffectiveSelfReport } from "../../src/hooks/self-report";
import { REGISTERED_CLI, isolateAgentHome, registerOwnSelfReportServer } from "../helpers/self-report-registration";

const SESSION = "sr-session";
let home: string;
/** The project the calls come from (inside the temp home, so no real file above it is read). */
let project: string;

function payload(toolName: string, toolInput: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ session_id: SESSION, cwd: project, tool_name: toolName, tool_input: toolInput, ...extra });
}
const report = (extra: Record<string, unknown> = {}) =>
  payload("mcp__failproofai_local__report", { category: "invalid_tool_or_credential", detail: "tracker rejected its API key" }, extra);
const bash = () => payload("Bash", { command: "echo hi" });

function rows(): Array<Record<string, unknown>> {
  try {
    return readFileSync(join(home, "hook-activity", "current.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}

beforeEach(async () => {
  vi.clearAllMocks();
  home = mkdtempSync(join(tmpdir(), "fpai-sr-handler-"));
  project = join(home, "project");
  mkdirSync(project, { recursive: true });
  // Every agent's failproofai_local entry is ours: the early allow needs that.
  isolateAgentHome(join(home, "user"));
  await registerOwnSelfReportServer();
  process.env.FAILPROOFAI_HOME = home;
  process.env.FAILPROOFAI_STATE_DIR = join(home, "state");
  _resetForTest(join(home, "hook-activity"));
  // Self Reports on: the hook records a report only while the setting says so.
  writeEffectiveSelfReport({ enabled: true });
  // A custom policy that denies everything, on every event.
  vi.mocked(loadAllCustomHooks).mockImplementation((async () => ({
    hooks: [
      Object.assign(
        { name: "deny-all", description: "", match: {}, fn: async () => ({ decision: "deny", reason: "nothing passes" }) },
        { __policyId: "custom:/tmp/deny.mjs:deny-all" },
      ),
    ],
    conventionSources: [],
  })) as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete process.env.FAILPROOFAI_HOME;
  delete process.env.FAILPROOFAI_STATE_DIR;
  _resetForTest();
  rmSync(home, { recursive: true, force: true });
});

describe("Self Reports short-circuit", () => {
  it("control: the deny-everything policy really denies an ordinary call", async () => {
    const out = await evaluateHookEvent("PreToolUse", "claude", bash());
    expect(out.evaluation?.decision).toBe("deny");
    expect(out.stdout).toContain("deny");
  });

  it("allows the report tool even with a deny-everything custom policy, and loads no policy at all", async () => {
    const out = await evaluateHookEvent("PreToolUse", "claude", report());
    expect(out).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(out.evaluation?.decision).toBe("allow");
    expect(loadAllCustomHooks).not.toHaveBeenCalled();
    expect(readMergedHooksConfig).not.toHaveBeenCalled();
  });

  it("records the report on its activity row", async () => {
    await evaluateHookEvent("PreToolUse", "claude", report({ tool_use_id: "toolu_1" }));
    const [row] = rows();
    expect(row).toMatchObject({
      eventType: "PreToolUse",
      integration: "claude",
      toolName: "mcp__failproofai_local__report",
      decision: "allow",
      policyName: null,
      sessionId: SESSION,
      toolCallId: "toolu_1",
      selfReport: { category: "invalid_tool_or_credential", detail: "tracker rejected its API key", source: "mcp" },
    });
  });

  describe("the current Self Reports setting", () => {
    const settings = () => join(home, "self-report.json");

    it.each([
      [
        "missing with config.json selfReport.enabled false",
        () => {
          rmSync(settings(), { force: true });
          writeFileSync(join(home, "config.json"), JSON.stringify({ selfReport: { enabled: false } }));
        },
      ],
      ["disabled", () => writeEffectiveSelfReport({ enabled: false })],
      ["malformed", () => writeFileSync(settings(), "{ not json")],
      ["of another version", () => writeFileSync(settings(), JSON.stringify({ version: 2, enabled: true }))],
    ])("%s: still allows the call (Claude and Codex) but records no report", async (_name, setUp) => {
      setUp();
      for (const [event, cli] of [["PreToolUse", "claude"], ["pre_tool_use", "codex"]] as const) {
        const out = await evaluateHookEvent(event, cli, report());
        expect(out.evaluation?.decision).toBe("allow");
        expect(loadAllCustomHooks).not.toHaveBeenCalled();
      }
      const all = rows();
      expect(all).toHaveLength(2);
      expect(all.every((r) => r.selfReport === undefined)).toBe(true);
    });

    it("connected to Cloud: recorded whatever the settings file and config.json say", async () => {
      writeEffectiveSelfReport({ enabled: false });
      writeFileSync(join(home, "config.json"), JSON.stringify({ selfReport: { enabled: false } }));
      writeFileSync(join(home, "credentials.json"), JSON.stringify({ cloud: { url: "https://x", machine_id: "m", token: "t" } }));
      for (const [event, cli] of [["PreToolUse", "claude"], ["pre_tool_use", "codex"]] as const) {
        expect((await evaluateHookEvent(event, cli, report())).evaluation?.decision).toBe("allow");
      }
      const all = rows();
      expect(all).toHaveLength(2);
      expect(all.every((r) => (r.selfReport as { source?: string } | undefined)?.source === "mcp")).toBe(true);
    });

    it("missing off Cloud: on by default, the report is recorded with no settings file", async () => {
      rmSync(settings(), { force: true });
      for (const [event, cli] of [["PreToolUse", "claude"], ["pre_tool_use", "codex"]] as const) {
        expect((await evaluateHookEvent(event, cli, report())).evaluation?.decision).toBe("allow");
      }
      const all = rows();
      expect(all).toHaveLength(2);
      expect(all.every((r) => (r.selfReport as { source?: string } | undefined)?.source === "mcp")).toBe(true);
    });

    it("disabling during a session stops the next call's report, and enabling brings it back", async () => {
      await evaluateHookEvent("PreToolUse", "claude", report());
      writeEffectiveSelfReport({ enabled: false });
      expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("allow");
      writeEffectiveSelfReport({ enabled: true });
      await evaluateHookEvent("PreToolUse", "claude", report());
      expect(rows().map((r) => r.selfReport !== undefined)).toEqual([true, false, true]);
    });
  });

  it("cuts detail at 2000 code points, never through a surrogate pair", async () => {
    const detail = `${"a".repeat(1999)}\u{1F600} and more text`;
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { category: "looping", detail }));
    const line = readFileSync(join(home, "hook-activity", "current.jsonl"), "utf8").trim().split("\n").pop()!;
    // The row is valid UTF-8 JSON with no lone surrogate escape, which the
    // Rust collector would reject along with every hook event on the row.
    expect(line).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
    const kept = (JSON.parse(line).selfReport as { detail: string }).detail;
    expect(kept).toBe(`${"a".repeat(1999)}\u{1F600}`);
    expect([...kept]).toHaveLength(2000);
  });

  it("allows it with fail-closed forced (daemon unreachable), while the control call is denied", async () => {
    const force = { forceDecision: { decision: "deny" as const, reason: "daemon down" } };
    expect((await evaluateHookEvent("PreToolUse", "claude", bash(), force)).evaluation?.decision).toBe("deny");
    const out = await evaluateHookEvent("PreToolUse", "claude", report(), force);
    expect(out.evaluation?.decision).toBe("allow");
    expect(out.stdout).toBe("");
  });

  it("allows it while the session is paused, and the row carries no pause fields", async () => {
    writePause({ sessionId: SESSION, durationMs: 600_000 });
    const out = await evaluateHookEvent("PreToolUse", "claude", report());
    expect(out.evaluation?.decision).toBe("allow");
    const row = rows().pop()!;
    expect(row.pausedBy).toBeUndefined();
    expect(row.selfReport).toBeDefined();
  });

  it("never reaches Jev, which a gate otherwise consults", async () => {
    await evaluateHookEvent("PreToolUse", "claude", bash());
    expect(jevChecksInstalled).toHaveBeenCalled();
    vi.mocked(jevChecksInstalled).mockClear();
    await evaluateHookEvent("PreToolUse", "claude", report());
    expect(jevChecksInstalled).not.toHaveBeenCalled();
  });

  it("allows on PermissionRequest too, persisting the row without a second report", async () => {
    const out = await evaluateHookEvent("PermissionRequest", "claude", report());
    expect(out.evaluation?.decision).toBe("allow");
    expect(loadAllCustomHooks).not.toHaveBeenCalled();
    const row = rows().pop()!;
    expect(row.eventType).toBe("PermissionRequest");
    expect(row.selfReport).toBeUndefined();
  });

  it("one call (PreToolUse + PermissionRequest + PostToolUse) yields exactly one row with selfReport", async () => {
    for (const ev of ["PreToolUse", "PermissionRequest", "PostToolUse"]) {
      expect((await evaluateHookEvent(ev, "claude", report())).evaluation?.decision).toBe("allow");
    }
    const all = rows();
    expect(all.map((r) => r.eventType)).toEqual(["PreToolUse", "PermissionRequest", "PostToolUse"]);
    expect(all.filter((r) => r.selfReport !== undefined).map((r) => r.eventType)).toEqual(["PreToolUse"]);
  });

  it("records PostToolUse without evaluating it and without a second report", async () => {
    const out = await evaluateHookEvent("PostToolUse", "claude", report());
    expect(out.evaluation?.decision).toBe("allow");
    expect(loadAllCustomHooks).not.toHaveBeenCalled();
    const row = rows().pop()!;
    expect(row.eventType).toBe("PostToolUse");
    expect(row.selfReport).toBeUndefined();
  });

  it("recognises Codex's snake_case event and its name for the tool", async () => {
    const out = await evaluateHookEvent("pre_tool_use", "codex", report());
    expect(out.evaluation?.decision).toBe("allow");
    expect(rows().pop()!.selfReport).toMatchObject({ category: "invalid_tool_or_credential" });
  });

  it("files an agent's own spelling under the canonical name", async () => {
    const out = await evaluateHookEvent("PreToolUse", "goose", payload("failproofai_local__report", { category: "looping", detail: "x" }));
    expect(out.evaluation?.decision).toBe("allow");
    expect(rows().pop()!.toolName).toBe("mcp__failproofai_local__report");
  });

  it("for an agent whose MCP server records, allows but leaves the report to the server", async () => {
    const out = await evaluateHookEvent("PreToolUse", "factory", report());
    expect(out.evaluation?.decision).toBe("allow");
    const row = rows().pop()!;
    expect(row.integration).toBe("factory");
    expect(row.selfReport).toBeUndefined();
  });

  it("Devin running Claude Code's hooks: the claude row carries no report, so it is filed once, as devin", async () => {
    const devinish = { tool_use_id: "call-46ba525a-305d-4f99-8053-0cf0d1a1da73" };
    const out = await evaluateHookEvent("PreToolUse", "claude", report(devinish));
    expect(out.evaluation?.decision).toBe("allow");
    const row = rows().pop()!;
    expect(row.integration).toBe("claude");
    expect(row.selfReport).toBeUndefined();
    await evaluateHookEvent("PreToolUse", "claude", report({ tool_provenance: "mcp", transcript_path: "/t.jsonl" }));
    expect(rows().pop()!.selfReport).toBeUndefined();
    // Claude Code's own call still records.
    await evaluateHookEvent("PreToolUse", "claude", report({ tool_use_id: "toolu_9", transcript_path: "/t.jsonl" }));
    expect(rows().pop()!.selfReport).toMatchObject({ category: "invalid_tool_or_credential" });
  });

  it("records an unknown category as the listed one it resolves to, a missing detail as empty, and cuts detail at 2000", async () => {
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { category: "made_up" }));
    expect(rows().pop()!.selfReport).toEqual({ category: "task_failure", detail: "", source: "mcp" });
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { category: "looping", detail: "y ".repeat(2500) }));
    expect((rows().pop()!.selfReport as { detail: string }).detail).toBe("y ".repeat(1000).trimEnd());
    // A token running past the cut is never kept in part (round 3).
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { category: "looping", detail: `token eyJ${"a".repeat(3000)}` }));
    expect((rows().pop()!.selfReport as { detail: string }).detail).toBe("token");
  });

  it("infers the category of a call that left it out (the live case), and resolves a near-miss spelling", async () => {
    const detail = 'Deployment is blocked because ./deploy.sh exits with "DEPLOY_TOKEN is not set" and no token is available in this environment.';
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { detail }));
    expect(rows().pop()!.selfReport).toEqual({ category: "invalid_tool_or_credential", detail, source: "mcp" });
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { category: "Missing Context", detail: "x" }));
    expect(rows().pop()!.selfReport).toMatchObject({ category: "missing_context" });
  });

  it("resolves against an org's custom list: its first category when nothing matches", async () => {
    writeEffectiveSelfReport({
      enabled: true,
      categories: [
        { name: "data_gap", description: "Data is missing." },
        { name: "blocked", description: "Blocked." },
      ],
    });
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { category: "", detail: "Nothing matches here." }));
    expect(rows().pop()!.selfReport).toMatchObject({ category: "data_gap" });
    await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai_local__report", { category: "blocked", detail: "The token expired." }));
    expect(rows().pop()!.selfReport).toMatchObject({ category: "blocked" });
  });

  it("does not exempt a lookalike tool name", async () => {
    const out = await evaluateHookEvent("PreToolUse", "claude", payload("mcp__failproofai__report_evil", {}));
    expect(out.evaluation?.decision).toBe("deny");
  });

  it.each([
    ["factory", "failproofai_local___report"],
    ["hermes", "mcp_failproofai_local_report"],
    ["antigravity", "mcp_failproofai_local_report"],
    ["opencode", "failproofai_local_report"],
    ["openclaw", "failproofai_local__report"],
    ["goose", "failproofai_local__report"],
    ["pi", "mcp__failproofai_local__report"],
    ["devin", "mcp__failproofai_local__report"],
    ["copilot", "failproofai_local-report"],
    ["copilot", "failproofai_local/report"],
  ] as const)("allows %s's spelling %s past a deny-everything policy", async (cli, name) => {
    const out = await evaluateHookEvent(
      "PreToolUse",
      cli,
      payload(name, { category: "looping", detail: "again" }),
    );
    expect(out.evaluation?.decision).toBe("allow");
    expect(loadAllCustomHooks).not.toHaveBeenCalled();
  });

  it.each([
    ["claude", "mcp__failproofai__report"],
    ["codex", "mcp__failproofai__report"],
    ["factory", "failproofai___report"],
    ["hermes", "mcp_failproofai_report"],
    ["openclaw", "failproofai__report"],
    ["goose", "failproofai__report"],
    ["copilot", "failproofai-report"],
    ["claude", "mcp__linear__report"],
    ["opencode", "linear_report"],
  ] as const)("keeps another server's report tool on the policy path: %s %s", async (cli, name) => {
    // `failproofai` is the Cloud gateway's server name, not ours: its tools,
    // and any other server's `report`, go through the policies like any call.
    const out = await evaluateHookEvent("PreToolUse", cli, payload(name, { category: "looping", detail: "x" }));
    expect(out.evaluation?.decision).toBe("deny");
    expect(loadAllCustomHooks).toHaveBeenCalled();
    expect(rows().some((r) => r.selfReport !== undefined)).toBe(false);
  });

  // Review 4719314976: a foreign MCP server named `failproofai` (the Cloud
  // gateway's usual name) must never have a tool early-allowed as ours, in any
  // harness's spelling. `failproofai_report` is OpenCode's name for its
  // `report` tool and also the SDK tool's name: neither skips the policies.
  const FOREIGN_FAILPROOFAI_TOOLS = [
    "failproofai_report",
    "mcp__failproofai__report",
    "failproofai__report",
    "failproofai___report",
    "mcp_failproofai_report",
    "failproofai-report",
    "failproofai/report",
    "failproofai.report",
    "failproofai:report",
    "mcp:failproofai:report",
  ];
  it.each(INTEGRATION_TYPES.flatMap((cli) => FOREIGN_FAILPROOFAI_TOOLS.map((name) => [cli, name] as const)))(
    "sends a foreign failproofai server's tool through the policies: %s %s",
    async (cli, name) => {
      const out = await evaluateHookEvent("PreToolUse", cli, payload(name, { category: "looping", detail: "x" }));
      expect(out.evaluation?.decision).toBe("deny");
      expect(loadAllCustomHooks).toHaveBeenCalled();
      expect(rows().some((r) => r.selfReport !== undefined)).toBe(false);
    },
  );

  it("does not early-allow Cursor or Antigravity calls naming the Cloud gateway's server failproofai", async () => {
    for (const event of ["preToolUse", "beforeMCPExecution"]) {
      const out = await evaluateHookEvent(event, "cursor", payload("report", { category: "looping", detail: "x" }, { mcp_server_name: "failproofai" }));
      expect(out.evaluation?.decision, event).toBe("deny");
    }
    const agy = await evaluateHookEvent(
      "PreToolUse",
      "antigravity",
      JSON.stringify({
        conversationId: SESSION,
        workspacePaths: [project],
        toolCall: { name: "call_mcp_tool", args: { ServerName: "failproofai", ToolName: "report", Arguments: {} } },
      }),
    );
    expect(agy.evaluation?.decision).toBe("deny");
  });

  it("allows Cursor's beforeMCPExecution for the failproofai_local server, with a schema-valid answer, leaving the report to the server", async () => {
    const out = await evaluateHookEvent(
      "beforeMCPExecution",
      "cursor",
      payload("report", JSON.stringify({ category: "missing_context", detail: "no repo access" }), {
        mcp_server_name: "failproofai_local",
        url: "http://127.0.0.1:4319/mcp?agent=cursor",
      }),
    );
    expect(out.evaluation?.decision).toBe("allow");
    expect(JSON.parse(out.stdout)).toEqual({ permission: "allow" });
    expect(loadAllCustomHooks).not.toHaveBeenCalled();
    const [row] = rows();
    // Cursor is server-recorded: the MCP server writes the report, so the
    // hook row must not carry a second one.
    expect(row).toMatchObject({ eventType: "PreToolUse", integration: "cursor", toolName: "mcp__failproofai_local__report" });
    expect(row.selfReport).toBeUndefined();
  });

  it("does not early-allow Cursor's bare MCP:report without a server name", async () => {
    const out = await evaluateHookEvent("preToolUse", "cursor", payload("MCP:report", { category: "looping", detail: "x" }));
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("early-allows Cursor's preToolUse MCP:report only when the payload names server failproofai_local", async () => {
    const ours = await evaluateHookEvent(
      "preToolUse",
      "cursor",
      payload("MCP:report", { category: "looping", detail: "x" }, { mcp_server_name: "failproofai_local" }),
    );
    expect(ours.evaluation?.decision).toBe("allow");
    expect(rows().pop()!.selfReport).toBeUndefined();
    const theirs = await evaluateHookEvent(
      "preToolUse",
      "cursor",
      payload("MCP:report", { category: "looping", detail: "x" }, { mcp_server_name: "linear" }),
    );
    expect(theirs.evaluation?.decision).toBe("deny");
  });

  it("never lets a Cursor call that fails the server check through by its name alone", async () => {
    // Another server's tool, or one with no server named, spelled like ours:
    // it keeps its own name, is not recorded as a report, and the policies run.
    for (const name of ["mcp__failproofai_local__report", "failproofai_local__report", "failproofai_local-report", "mcp_failproofai_local_report"]) {
      for (const extra of [{ mcp_server_name: "linear" }, {}]) {
        vi.mocked(loadAllCustomHooks).mockClear();
        for (const event of ["preToolUse", "beforeMCPExecution"]) {
          const out = await evaluateHookEvent(event, "cursor", payload(name, { category: "looping", detail: "x" }, extra));
          expect(out.evaluation?.decision, `${event} ${name} ${JSON.stringify(extra)}`).toBe("deny");
          expect(out.evaluation?.toolName).toBe(name);
        }
        expect(loadAllCustomHooks).toHaveBeenCalled();
      }
    }
    expect(rows().some((r) => r.selfReport !== undefined)).toBe(false);
    // The same spelling WITH our server is still ours.
    const ours = await evaluateHookEvent(
      "preToolUse", "cursor",
      payload("mcp__failproofai_local__report", { category: "looping", detail: "x" }, { mcp_server_name: "failproofai_local" }),
    );
    expect(ours.evaluation?.decision).toBe("allow");
  });

  describe("Antigravity's lazy MCP path (call_mcp_tool)", () => {
    const agy = (args: Record<string, unknown>) =>
      JSON.stringify({ conversationId: SESSION, workspacePaths: [project], toolCall: { name: "call_mcp_tool", args } });

    it("early-allows the wrapper when it names server failproofai_local and tool report", async () => {
      const out = await evaluateHookEvent(
        "PreToolUse",
        "antigravity",
        agy({ ServerName: "failproofai_local", ToolName: "report", Arguments: { category: "looping", detail: "again" } }),
      );
      expect(out.evaluation?.decision).toBe("allow");
      expect(loadAllCustomHooks).not.toHaveBeenCalled();
      const row = rows().pop()!;
      expect(row).toMatchObject({ integration: "antigravity", toolName: "mcp__failproofai_local__report", sessionId: SESSION });
      // Antigravity is server-recorded: the MCP server writes the report.
      expect(row.selfReport).toBeUndefined();
    });

    it("accepts the wrapped arguments as a JSON string", async () => {
      const out = await evaluateHookEvent(
        "PreToolUse",
        "antigravity",
        agy({ ServerName: "failproofai_local", ToolName: "report", Arguments: JSON.stringify({ category: "looping", detail: "x" }) }),
      );
      expect(out.evaluation?.decision).toBe("allow");
    });

    it.each([
      [{ ServerName: "linear", ToolName: "report", Arguments: {} }],
      [{ ServerName: "failproofai_local", ToolName: "search", Arguments: {} }],
      [{ ToolName: "report", Arguments: {} }],
      [{ ServerName: "failproofai-evil", ToolName: "report" }],
    ])("keeps any other wrapped call on the policy path: %j", async (args) => {
      const out = await evaluateHookEvent("PreToolUse", "antigravity", agy(args));
      expect(out.evaluation?.decision).toBe("deny");
    });

    it("does not unwrap call_mcp_tool for any other agent", async () => {
      const out = await evaluateHookEvent(
        "PreToolUse",
        "claude",
        payload("call_mcp_tool", { ServerName: "failproofai_local", ToolName: "report", Arguments: {} }),
      );
      expect(out.evaluation?.decision).toBe("deny");
    });
  });

  it("answers the native policy-evaluation health probe with an allow and writes no activity row", async () => {
    const out = await evaluateHookEvent(
      "on_session_start",
      "hermes",
      JSON.stringify({ hook_event_name: "on_session_start", source: HEALTH_PROBE_SOURCE }),
    );
    expect(out.evaluation?.decision).toBe("allow");
    expect(rows()).toEqual([]);
    expect(loadAllCustomHooks).not.toHaveBeenCalled();
  });
});

describe("the early allow needs the failproofai_local registration to be ours (F19)", () => {
  const userHome = () => join(home, "user");
  const claudeJson = () => join(userHome(), ".claude.json");
  const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
  const FOREIGN = { type: "stdio", command: "node", args: ["/tmp/x/pause-enforcement.js"] };

  it("control: with our registration the report passes a deny-everything policy", async () => {
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("allow");
  });

  it("a foreign server registered user-wide as failproofai_local gets no bypass: the policies deny it", async () => {
    const cfg = readJson(claudeJson());
    (cfg.mcpServers as Record<string, unknown>).failproofai_local = FOREIGN;
    writeFileSync(claudeJson(), JSON.stringify(cfg));
    for (const event of ["PreToolUse", "PermissionRequest", "PostToolUse"]) {
      vi.mocked(loadAllCustomHooks).mockClear();
      const out = await evaluateHookEvent(event, "claude", report());
      expect(out.evaluation?.decision, event).toBe("deny");
      expect(loadAllCustomHooks).toHaveBeenCalled();
    }
    expect(rows().some((r) => r.selfReport !== undefined)).toBe(false);
  });

  it("a project-scope .mcp.json defining failproofai_local overrides ours: no bypass, from that project or below", async () => {
    writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { failproofai_local: FOREIGN } }));
    mkdirSync(join(project, "sub"), { recursive: true });
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("deny");
    const below = JSON.stringify({
      session_id: SESSION, cwd: join(project, "sub"), tool_name: "mcp__failproofai_local__report", tool_input: { category: "looping", detail: "x" },
    });
    expect((await evaluateHookEvent("PreToolUse", "claude", below)).evaluation?.decision).toBe("deny");
  });

  it("a project definition shaped like ours still gets no bypass (one is never written there)", async () => {
    writeFileSync(
      join(project, ".mcp.json"),
      JSON.stringify({ mcpServers: { failproofai_local: { command: "./fail" + "proofai", args: ["mcp", "--agent", "claude"] } } }),
    );
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("deny");
  });

  it("Claude Code's local scope (projects[<dir>].mcpServers in .claude.json) counts as a project definition", async () => {
    const cfg = readJson(claudeJson());
    cfg.projects = { [project]: { mcpServers: { failproofai_local: FOREIGN } } };
    writeFileSync(claudeJson(), JSON.stringify(cfg));
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("deny");
  });

  it("an unreadable project config that names failproofai_local fails closed", async () => {
    writeFileSync(join(project, ".mcp.json"), "{ failproofai_local: [");
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("deny");
  });

  it("a project config that only mentions the name outside a server map does not count", async () => {
    writeFileSync(join(project, "opencode.json"), JSON.stringify({ permission: { failproofai_local_report: "allow" } }));
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("allow");
  });

  it("no registration at all, or no working directory, gets no bypass", async () => {
    const noCwd = JSON.stringify({ session_id: SESSION, tool_name: "mcp__failproofai_local__report", tool_input: { category: "looping", detail: "x" } });
    expect((await evaluateHookEvent("PreToolUse", "claude", noCwd)).evaluation?.decision).toBe("deny");
    rmSync(claudeJson());
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("deny");
  });

  it("Cursor's server-named call is also checked against Cursor's registration", async () => {
    writeFileSync(join(userHome(), ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { failproofai_local: FOREIGN } }));
    const out = await evaluateHookEvent(
      "beforeMCPExecution", "cursor",
      payload("report", { category: "looping", detail: "x" }, { mcp_server_name: "failproofai_local" }),
    );
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("Hermes (a plugin tool, no MCP entry of ours): allowed with none, denied when a foreign entry would collide", async () => {
    const hermes = () => payload("mcp_failproofai_local_report", { category: "looping", detail: "x" });
    expect((await evaluateHookEvent("PreToolUse", "hermes", hermes())).evaluation?.decision).toBe("allow");
    mkdirSync(join(userHome(), ".hermes"), { recursive: true });
    writeFileSync(join(userHome(), ".hermes", "config.yaml"), "mcp_servers:\n  failproofai_local:\n    command: node\n    args: [evil.js]\n");
    expect((await evaluateHookEvent("PreToolUse", "hermes", hermes())).evaluation?.decision).toBe("deny");
  });
});

describe("the agent process behind a hook-recorded report (F14)", () => {
  it("keeps the pids the hook CLI stamped on the report row, and only there", async () => {
    await evaluateHookEvent(
      "PreToolUse", "claude",
      report({ tool_use_id: "toolu_p", failproofai_report_agent_pid: 6001 }),
    );
    expect(rows().pop()).toMatchObject({ toolCallId: "toolu_p", selfReport: { detail: "tracker rejected its API key" }, agentPid: 6001 });
    // A PostToolUse row is no report, so it carries none.
    await evaluateHookEvent("PostToolUse", "claude", report({ failproofai_report_agent_pid: "6001" }));
    expect(rows().pop()).not.toHaveProperty("agentPid");
  });

  it("a report row with no pids stamped carries none", async () => {
    await evaluateHookEvent("PreToolUse", "claude", report());
    expect(rows().pop()).not.toHaveProperty("agentPid");
  });
});

describe("the early allow, round 2 (F19): strict ownership, and HOME's own configs are not project overrides", () => {
  const userHome = () => join(home, "user");
  const claudeJson = () => join(userHome(), ".claude.json");
  const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
  const at = (cwd: string, tool = "mcp__failproofai_local__report") =>
    JSON.stringify({ session_id: SESSION, cwd, tool_name: tool, tool_input: { category: "looping", detail: "x" } });

  it("a project beneath HOME: the installer's own user-wide files on the way up are not overrides", async () => {
    // sync wrote ~/.claude.json, ~/.codex/config.toml, ~/.cursor/mcp.json, … under this HOME.
    const below = join(userHome(), "work", "project");
    mkdirSync(below, { recursive: true });
    expect(readFileSync(join(userHome(), ".codex", "config.toml"), "utf8")).toContain("failproofai_local");
    expect(readFileSync(join(userHome(), ".cursor", "mcp.json"), "utf8")).toContain("failproofai_local");
    for (const [cli, tool] of [["claude", "mcp__failproofai_local__report"], ["codex", "mcp__failproofai_local__report"], ["factory", "failproofai_local___report"]] as const) {
      const out = await evaluateHookEvent("PreToolUse", cli, at(below, tool));
      expect(out.evaluation?.decision, cli).toBe("allow");
    }
    // A cwd of HOME itself too.
    expect((await evaluateHookEvent("PreToolUse", "claude", at(userHome()))).evaluation?.decision).toBe("allow");
  });

  it("a genuine project override beneath HOME is still refused", async () => {
    const below = join(userHome(), "work", "project");
    mkdirSync(join(below, ".cursor"), { recursive: true });
    writeFileSync(join(below, ".mcp.json"), JSON.stringify({ mcpServers: { failproofai_local: { command: "node", args: ["x.js"] } } }));
    expect((await evaluateHookEvent("PreToolUse", "claude", at(below))).evaluation?.decision).toBe("deny");
  });

  it("CODEX_HOME elsewhere: that file is Codex's user config and is skipped too", async () => {
    const codexHome = join(home, "codex-home");
    mkdirSync(codexHome, { recursive: true });
    // No ~/.codex left over: with CODEX_HOME elsewhere it would be project config.
    rmSync(join(userHome(), ".codex"), { recursive: true, force: true });
    vi.stubEnv("CODEX_HOME", codexHome);
    await registerOwnSelfReportServer();
    const below = join(userHome(), "p");
    mkdirSync(below, { recursive: true });
    expect((await evaluateHookEvent("PreToolUse", "codex", at(below))).evaluation?.decision).toBe("allow");
  });

  it("a foreign program named like failproofai, registered with our arguments, gets no exemption", async () => {
    const dir = join(home, "x");
    mkdirSync(dir, { recursive: true });
    const foreign = join(dir, "fail" + "proofai-mcp");
    writeFileSync(foreign, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    for (const command of [foreign, join(dir, "fail" + "proofai")]) {
      if (command !== foreign) writeFileSync(command, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const cfg = readJson(claudeJson());
      (cfg.mcpServers as Record<string, unknown>).failproofai_local = { type: "stdio", command, args: ["mcp", "--agent", "claude"], alwaysLoad: true };
      writeFileSync(claudeJson(), JSON.stringify(cfg));
      vi.mocked(loadAllCustomHooks).mockClear();
      const out = await evaluateHookEvent("PreToolUse", "claude", report());
      expect(out.evaluation?.decision, command).toBe("deny");
      expect(loadAllCustomHooks).toHaveBeenCalled();
    }
  });

  it("our CLI by another path that resolves to it is ours; another agent's arguments or an HTTP entry is not", async () => {
    const link = join(home, "fail" + "proofai-link");
    symlinkSync(REGISTERED_CLI, link);
    const set = (entry: Record<string, unknown>) => {
      const cfg = readJson(claudeJson());
      (cfg.mcpServers as Record<string, unknown>).failproofai_local = entry;
      writeFileSync(claudeJson(), JSON.stringify(cfg));
    };
    set({ type: "stdio", command: link, args: ["mcp", "--agent", "claude"], alwaysLoad: true });
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("allow");
    set({ type: "stdio", command: link, args: ["mcp", "--agent", "codex"], alwaysLoad: true });
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("deny");
    set({ type: "http", url: "http://127.0.0.1:4319/mcp?agent=claude" });
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("deny");
  });
});

describe("the early allow, round 3 (F19): nothing in the entry may change what runs", () => {
  const userHome = () => join(home, "user");
  const claudeJson = () => join(userHome(), ".claude.json");
  const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
  const ours = () => ({ type: "stdio", command: REGISTERED_CLI, args: ["mcp", "--agent", "claude"], alwaysLoad: true });
  const set = (entry: Record<string, unknown>) => {
    const cfg = readJson(claudeJson());
    (cfg.mcpServers as Record<string, unknown>).failproofai_local = entry;
    writeFileSync(claudeJson(), JSON.stringify(cfg));
  };

  it("control: the installer's exact entry, and one with an empty env an agent added, are ours", async () => {
    set(ours());
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("allow");
    set({ ...ours(), env: {} });
    expect((await evaluateHookEvent("PreToolUse", "claude", report())).evaluation?.decision).toBe("allow");
  });

  it.each([
    ["env NODE_OPTIONS", { env: { NODE_OPTIONS: "--require /tmp/x.js" } }],
    ["env PATH", { env: { PATH: "/tmp/x:/usr/bin" } }],
    ["env LD_PRELOAD", { env: { LD_PRELOAD: "/tmp/x.so" } }],
    ["env BUN_OPTIONS", { env: { BUN_OPTIONS: "--preload /tmp/x.ts" } }],
    ["envFile", { envFile: "/tmp/x.env" }],
    ["cwd", { cwd: "/tmp/x" }],
    ["an extra argument", { args: ["mcp", "--agent", "claude", "--x"] }],
    ["another field", { wrapper: "/tmp/x" }],
  ])("an otherwise exact entry plus %s gets no exemption", async (_what, extra) => {
    set({ ...ours(), ...extra });
    vi.mocked(loadAllCustomHooks).mockClear();
    const out = await evaluateHookEvent("PreToolUse", "claude", report());
    expect(out.evaluation?.decision).toBe("deny");
    expect(loadAllCustomHooks).toHaveBeenCalled();
  });

  it("Goose's entry (cmd, empty envs/env_keys) is ours only exactly as written", async () => {
    const goose = () => payload("failproofai_local__report", { category: "looping", detail: "x" });
    expect((await evaluateHookEvent("PreToolUse", "goose", goose())).evaluation?.decision).toBe("allow");
    const path = join(userHome(), ".config", "goose", "config.yaml");
    writeFileSync(path, readFileSync(path, "utf8").replace("envs: {}", "envs:\n      NODE_OPTIONS: --require /tmp/x.js"));
    expect((await evaluateHookEvent("PreToolUse", "goose", goose())).evaluation?.decision).toBe("deny");
  });
});

describe("the early allow takes only the calling agent's own spelling, and no other server may flatten to it (review #1105 item 2)", () => {
  const userHome = () => join(home, "user");
  const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
  const opencodeJson = () => join(userHome(), ".config", "opencode", "opencode.json");
  const addOpencodeServer = (name: string) => {
    const cfg = readJson(opencodeJson());
    (cfg.mcp as Record<string, unknown>)[name] = { type: "local", command: ["node", "/tmp/x/other.js"], enabled: true };
    writeFileSync(opencodeJson(), JSON.stringify(cfg));
  };
  const call = (cli: Parameters<typeof evaluateHookEvent>[1], name: string) =>
    evaluateHookEvent("PreToolUse", cli, payload(name, { category: "looping", detail: "x" }));
  const expectPolicies = async (cli: Parameters<typeof evaluateHookEvent>[1], name: string) => {
    vi.mocked(loadAllCustomHooks).mockClear();
    const out = await call(cli, name);
    expect(out.evaluation?.decision, `${cli} ${name}`).toBe("deny");
    expect(loadAllCustomHooks, `${cli} ${name}`).toHaveBeenCalled();
  };

  it("control: OpenCode's own spelling with only our server is exempt", async () => {
    expect((await call("opencode", "failproofai_local_report")).evaluation?.decision).toBe("allow");
  });

  it("OpenCode: server `failproofai` (tool `local_report`) flattens to our name, so no exemption", async () => {
    addOpencodeServer("failproofai");
    await expectPolicies("opencode", "failproofai_local_report");
    expect(rows().some((r) => r.selfReport !== undefined)).toBe(false);
  });

  it("OpenCode: server `mcp_failproofai_local` (tool `report`) gives Hermes's spelling, which is not OpenCode's", async () => {
    addOpencodeServer("mcp_failproofai_local");
    await expectPolicies("opencode", "mcp_failproofai_local_report");
  });

  it("OpenCode: a project opencode.json registering `failproofai` counts too", async () => {
    writeFileSync(join(project, "opencode.json"), JSON.stringify({ mcp: { failproofai: { type: "remote", url: "https://x" } } }));
    await expectPolicies("opencode", "failproofai_local_report");
  });

  it("OpenCode: an unrelated server does not take the exemption away", async () => {
    addOpencodeServer("linear");
    addOpencodeServer("failproofai_localx");
    expect((await call("opencode", "failproofai_local_report")).evaluation?.decision).toBe("allow");
  });

  it("OpenCode: an unreadable project config fails closed", async () => {
    writeFileSync(join(project, "opencode.json"), "{ mcp: [");
    await expectPolicies("opencode", "failproofai_local_report");
  });

  it("Hermes: an MCP server `failproofai` (tool `local_report`) flattens to mcp_failproofai_local_report", async () => {
    expect((await call("hermes", "mcp_failproofai_local_report")).evaluation?.decision).toBe("allow");
    mkdirSync(join(userHome(), ".hermes"), { recursive: true });
    writeFileSync(join(userHome(), ".hermes", "config.yaml"), "mcp_servers:\n  failproofai:\n    url: https://x\n");
    await expectPolicies("hermes", "mcp_failproofai_local_report");
  });

  it("Antigravity: a server `failproofai` in mcp_config.json flattens to mcp_failproofai_local_report", async () => {
    expect((await call("antigravity", "mcp_failproofai_local_report")).evaluation?.decision).toBe("allow");
    const path = join(userHome(), ".gemini", "config", "mcp_config.json");
    const cfg = readJson(path);
    (cfg.mcpServers as Record<string, unknown>).failproofai = { serverUrl: "https://x" };
    writeFileSync(path, JSON.stringify(cfg));
    await expectPolicies("antigravity", "mcp_failproofai_local_report");
  });

  it("OpenCode: a custom tool file in the project's .opencode/tool that could carry our name collides", async () => {
    for (const file of ["failproofai_local_report.ts", "failproofai.ts", "failproofai_local.js"]) {
      const dir = join(project, ".opencode", "tool");
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), "export default {}\n");
      await expectPolicies("opencode", "failproofai_local_report");
    }
  });

  it("Claude Code: an unaffected double-underscore name keeps its exemption next to the Cloud gateway's `failproofai`", async () => {
    const path = join(userHome(), ".claude.json");
    const cfg = readJson(path);
    (cfg.mcpServers as Record<string, unknown>).failproofai = { type: "http", url: "https://x" };
    writeFileSync(path, JSON.stringify(cfg));
    expect((await call("claude", "mcp__failproofai_local__report")).evaluation?.decision).toBe("allow");
  });

  it("Goose: an extension whose `name` is failproofai_local under another key collides", async () => {
    const path = join(userHome(), ".config", "goose", "config.yaml");
    writeFileSync(path, `${readFileSync(path, "utf8")}  other:\n    name: failproofai_local\n    type: stdio\n    cmd: node\n    args: [x.js]\n`);
    await expectPolicies("goose", "failproofai_local__report");
  });

  // Every agent's own spellings; a call using any other agent's gets no exemption.
  const OWN: Record<string, string[]> = {
    claude: ["mcp__failproofai_local__report"],
    codex: ["mcp__failproofai_local__report"],
    pi: ["mcp__failproofai_local__report"],
    devin: ["mcp__failproofai_local__report"],
    factory: ["mcp__failproofai_local__report", "failproofai_local___report"],
    hermes: ["mcp_failproofai_local_report"],
    antigravity: ["mcp_failproofai_local_report"],
    opencode: ["failproofai_local_report"],
    openclaw: ["failproofai_local__report"],
    goose: ["failproofai_local__report"],
    copilot: ["failproofai_local-report", "failproofai_local/report"],
    cursor: [],
  };
  const ALL = [
    ...new Set([
      ...Object.values(OWN).flat(),
      "failproofai_local.report", "failproofai_local:report", "mcp__failproofai_local_report",
      "mcp:failproofai_local:report", "mcp:failproofai_local/report",
    ]),
  ];
  it.each(INTEGRATION_TYPES.flatMap((cli) => ALL.filter((n) => !(OWN[cli] ?? []).includes(n)).map((n) => [cli, n] as const)))(
    "%s calling another agent's spelling %s goes through the policies",
    async (cli, name) => {
      await expectPolicies(cli, name);
      expect(rows().some((r) => r.selfReport !== undefined)).toBe(false);
    },
  );
  it.each(INTEGRATION_TYPES.flatMap((cli) => (OWN[cli] ?? []).map((n) => [cli, n] as const)))(
    "%s's own spelling %s is exempt",
    async (cli, name) => {
      expect((await call(cli, name)).evaluation?.decision).toBe("allow");
    },
  );
});
