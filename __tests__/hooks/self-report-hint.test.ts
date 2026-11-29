// @vitest-environment node
/**
 * Self Reports' just-in-time hint: one line of model-visible context after a
 * tool call that clearly failed, at most once per session, only while Self
 * Reports is on, never on success, on the report call itself, or on a failure
 * a failproofai deny caused. Not a policy: it never replaces a policy's answer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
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

import { evaluateHookEvent } from "../../src/hooks/handler";
import { loadAllCustomHooks } from "../../src/hooks/custom-hooks-loader";
import { _resetForTest } from "../../src/hooks/hook-activity-store";
import { writeEffectiveSelfReport } from "../../src/hooks/self-report";
import { SELF_REPORT_FAILURE_HINT, SELF_REPORT_HINT_CHANNELS, selfReportFailureHint, selfReportSessionStartContext, selfReportToolFailed } from "../../src/hooks/self-report-hint";

let home: string;
let policyDecision: "allow" | "deny" | "instruct" = "allow";
let session = 0;
const sid = () => `hint-session-${session}`;

function post(response: unknown, extra: Record<string, unknown> = {}, tool = "Bash"): string {
  return JSON.stringify({ session_id: sid(), cwd: "/tmp/project", tool_name: tool, tool_input: { command: "x" }, tool_response: response, ...extra });
}
const FAILED = { stdout: "", stderr: "curl: (22) The requested URL returned error: 401 Unauthorized", interrupted: false };
const OK = { stdout: "done", stderr: "", interrupted: false };

beforeEach(() => {
  vi.clearAllMocks();
  session++;
  policyDecision = "allow";
  home = mkdtempSync(join(tmpdir(), "fpai-sr-hint-"));
  process.env.FAILPROOFAI_HOME = home;
  process.env.FAILPROOFAI_STATE_DIR = join(home, "state");
  _resetForTest(join(home, "hook-activity"));
  writeEffectiveSelfReport({ enabled: true });
  vi.mocked(loadAllCustomHooks).mockImplementation((async () => ({
    hooks: [
      Object.assign(
        {
          name: "switch",
          description: "",
          match: {},
          fn: async () =>
            policyDecision === "allow" ? { decision: "allow" } : { decision: policyDecision, reason: "policy says so" },
        },
        { __policyId: "custom:/tmp/switch.mjs:switch" },
      ),
    ],
    conventionSources: [],
  })) as never);
});

afterEach(() => {
  delete process.env.FAILPROOFAI_HOME;
  delete process.env.FAILPROOFAI_STATE_DIR;
  _resetForTest();
  rmSync(home, { recursive: true, force: true });
});

describe("selfReportToolFailed", () => {
  it.each([
    ["PostToolUseFailure", {}],
    ["PostToolUse", { error: "boom" }],
    ["PostToolUse", { tool_response: { isError: true, content: [{ type: "text", text: "x" }] } }],
    ["PostToolUse", { tool_response: { exit_code: 1, output: "" } }],
    ["PostToolUse", { tool_response: { success: false } }],
    ["PostToolUse", { tool_response: { stderr: "bash: foo: command not found" } }],
    ["PostToolUse", { tool_response: { stderr: "open /etc/x: permission denied" } }],
    ["PostToolUse", { tool_response: "HTTP/1.1 403 Forbidden" }],
    ["PostToolUse", { tool_response: { output: "Error: 401 Unauthorized" } }],
    ["PostToolUse", { tool_response: "Process exited with code 2" }],
  ])("%s %j is a failure", (event, payload) => {
    expect(selfReportToolFailed(event, payload as Record<string, unknown>)).toBe(true);
  });
  it.each([
    ["PostToolUse", { tool_response: { stdout: "ok", stderr: "", exit_code: 0 } }],
    ["PostToolUse", { tool_response: { output: `${"line of a file that says not found and 401 Unauthorized\n".repeat(40)}` } }],
    ["PostToolUse", { tool_response: "all good" }],
    ["PostToolUse", {}],
    ["PreToolUse", { error: "x" }],
  ])("%s %j is not a failure", (event, payload) => {
    expect(selfReportToolFailed(event, payload as Record<string, unknown>)).toBe(false);
  });
});

describe("the failure hint through the hook", () => {
  it("adds one line of context after a failed call on Claude Code, once per session", async () => {
    const first = await evaluateHookEvent("PostToolUse", "claude", post(FAILED));
    expect(first.exitCode).toBe(0);
    expect(JSON.parse(first.stdout)).toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: SELF_REPORT_FAILURE_HINT } });
    expect(first.evaluation?.decision).toBe("allow");
    const second = await evaluateHookEvent("PostToolUse", "claude", post(FAILED));
    expect(second.stdout).toBe("");
    // PostToolUseFailure is a failure by definition, but the session's hint is spent.
    expect((await evaluateHookEvent("PostToolUseFailure", "claude", post({}))).stdout).toBe("");
  });

  it("works with no policy installed at all", async () => {
    vi.mocked(loadAllCustomHooks).mockImplementation((async () => ({ hooks: [], conventionSources: [] })) as never);
    expect((await evaluateHookEvent("PostToolUse", "claude", post(FAILED))).stdout).toContain(SELF_REPORT_FAILURE_HINT);
  });

  it("says nothing after a successful call, and keeps the session's hint for a real failure", async () => {
    expect((await evaluateHookEvent("PostToolUse", "claude", post(OK))).stdout).toBe("");
    expect((await evaluateHookEvent("PostToolUse", "claude", post(FAILED))).stdout).toContain(SELF_REPORT_FAILURE_HINT);
  });

  it("never follows the report call itself", async () => {
    const out = await evaluateHookEvent("PostToolUse", "claude", post({ isError: true }, {}, "mcp__failproofai_local__report"));
    expect(out.stdout).toBe("");
  });

  it("is off while Self Reports is off", async () => {
    writeEffectiveSelfReport({ enabled: false });
    expect((await evaluateHookEvent("PostToolUse", "claude", post(FAILED))).stdout).toBe("");
  });

  it("never follows a failure a failproofai deny caused", async () => {
    // The PreToolUse deny for this very call, then its failure.
    policyDecision = "deny";
    const pre = await evaluateHookEvent("PreToolUse", "claude", post(undefined, { tool_use_id: "toolu_denied" }));
    expect(pre.evaluation?.decision).toBe("deny");
    policyDecision = "allow";
    expect((await evaluateHookEvent("PostToolUseFailure", "claude", post({}, { tool_use_id: "toolu_denied" }))).stdout).toBe("");
    // A result that carries failproofai's own block message.
    expect((await evaluateHookEvent("PostToolUse", "claude", post("Blocked by failproofai: no sudo"))).stdout).toBe("");
    // The hint was not spent: a genuine failure still gets it.
    expect((await evaluateHookEvent("PostToolUse", "claude", post(FAILED))).stdout).toContain(SELF_REPORT_FAILURE_HINT);
  });

  it("never replaces a policy's own answer", async () => {
    policyDecision = "instruct";
    const out = await evaluateHookEvent("PostToolUse", "claude", post(FAILED));
    expect(out.stdout).toContain("policy says so");
    expect(out.stdout).not.toContain(SELF_REPORT_FAILURE_HINT);
  });

  it("uses each agent's own channel", async () => {
    const cursor = await evaluateHookEvent("postToolUse", "cursor", post(FAILED));
    expect(JSON.parse(cursor.stdout)).toEqual({ additional_context: SELF_REPORT_FAILURE_HINT });
    session++;
    const factory = await evaluateHookEvent("PostToolUse", "factory", post(FAILED));
    expect(factory).toMatchObject({ exitCode: 2, stdout: "" });
    expect(factory.stderr).toContain(SELF_REPORT_FAILURE_HINT);
    session++;
    const codex = await evaluateHookEvent("PostToolUse", "codex", post(FAILED));
    expect(JSON.parse(codex.stdout).hookSpecificOutput.additionalContext).toBe(SELF_REPORT_FAILURE_HINT);
  });

  it("stays silent on agents with no after-a-tool channel", async () => {
    for (const cli of ["opencode", "goose", "antigravity", "devin", "pi"] as const) {
      session++;
      const out = await evaluateHookEvent("PostToolUse", cli, post(FAILED));
      expect(out.stdout, cli).not.toContain(SELF_REPORT_FAILURE_HINT);
      expect(out.stderr, cli).not.toContain(SELF_REPORT_FAILURE_HINT);
    }
  });
});

describe("selfReportFailureHint", () => {
  it("needs a session id to keep its once-per-session promise", () => {
    expect(selfReportFailureHint({ cli: "claude", eventType: "PostToolUseFailure", payload: {}, sessionId: undefined, enabled: () => true })).toBeNull();
    expect(selfReportFailureHint({ cli: "claude", eventType: "PostToolUseFailure", payload: {}, sessionId: "s-direct", enabled: () => true })).not.toBeNull();
  });
  it("answers Copilot only on its failure event, in its flat shape", () => {
    expect(SELF_REPORT_HINT_CHANNELS.copilot).toEqual({ PostToolUseFailure: "flat" });
    const out = selfReportFailureHint({ cli: "copilot", eventType: "PostToolUseFailure", payload: {}, sessionId: "s-cop", enabled: () => true });
    expect(JSON.parse(out!.stdout)).toEqual({ additionalContext: SELF_REPORT_FAILURE_HINT });
  });
});

describe("SessionStart instructions where MCP tools are deferred with no switch", () => {
  it("gives Factory droid the server's instructions at session start, only while on", async () => {
    const out = await evaluateHookEvent("SessionStart", "factory", JSON.stringify({ session_id: sid(), cwd: "/tmp/project" }));
    const ctx = JSON.parse(out.stdout).hookSpecificOutput;
    expect(ctx.hookEventName).toBe("SessionStart");
    expect(ctx.additionalContext).toContain("When you are stuck, call failproofai_local's `report` tool once");
    expect(ctx.additionalContext).not.toContain("this server's");
    writeEffectiveSelfReport({ enabled: false });
    expect((await evaluateHookEvent("SessionStart", "factory", JSON.stringify({ session_id: sid(), cwd: "/tmp/project" }))).stdout).toBe("");
  });
  it("adds nothing for other agents or events", () => {
    const on = { categories: [{ name: "looping", description: "d" }], guidance: null } as never;
    expect(selfReportSessionStartContext("claude", "SessionStart", on)).toBeNull();
    expect(selfReportSessionStartContext("factory", "PreToolUse", on)).toBeNull();
    expect(selfReportSessionStartContext("factory", "SessionStart", null)).toBeNull();
  });
});
