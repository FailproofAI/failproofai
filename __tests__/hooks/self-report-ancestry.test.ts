// @vitest-environment node
/**
 * Which agent process a hook event or a stdio report came from (F14): the
 * nearest process above that is not a shell or exec wrapper, matched EXACTLY
 * (self-report-hook-trust.test.ts covers the dedup and the session choice).
 */
import { describe, expect, it } from "vitest";
import {
  SELF_REPORT_AGENT_PID_KEY,
  SELF_REPORT_AGENT_PIDS_KEY_V1,
  selfReportAgentPid,
  selfReportAgentPidOf,
  selfReportAncestry,
  selfReportMarkAgentPid,
} from "../../src/hooks/self-report-ancestry";

const report = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ session_id: "s", tool_name: "mcp__failproofai_local__report", tool_input: { category: "looping", detail: "x" }, ...extra });

describe("selfReportAncestry / selfReportAgentPid", () => {
  it.runIf(process.platform === "linux" || process.platform === "darwin")("starts at this process's parent", () => {
    const up = selfReportAncestry();
    expect(up[0].pid).toBe(process.ppid);
    expect(up.length).toBeLessThanOrEqual(8);
  });

  it("skips shells and exec wrappers to the agent, and only them", () => {
    const tree = (...names: string[]) => () => names.map((name, i) => ({ pid: 100 + i, name }));
    expect(selfReportAgentPid(tree("sh", "claude", "bash"))).toBe(101);
    expect(selfReportAgentPid(tree("bash", "npm exec failpr", "sh", "codex"))).toBe(103);
    expect(selfReportAgentPid(tree("-zsh", "env", "node"))).toBe(102);
    // A nested agent: B (its hook runs under B's shell) is found before A.
    expect(selfReportAgentPid(tree("sh", "claude", "bash", "claude"))).toBe(101);
    expect(selfReportAgentPid(tree("sh", "bash"))).toBeUndefined();
    expect(selfReportAgentPid(() => [])).toBeUndefined();
  });
});

describe("selfReportMarkAgentPid", () => {
  const pid = () => 4001;

  it("stamps a Claude Code or Codex report call, and any agent's session-start and prompt events", () => {
    for (const cli of ["claude", "codex"]) {
      const out = JSON.parse(selfReportMarkAgentPid(cli, "PreToolUse", report(), pid));
      expect(out[SELF_REPORT_AGENT_PID_KEY]).toBe(4001);
      // And the earlier list form, which a worker of the previous build copies.
      expect(out[SELF_REPORT_AGENT_PIDS_KEY_V1]).toEqual([4001]);
    }
    const spoofedV1 = report({ [SELF_REPORT_AGENT_PIDS_KEY_V1]: [9, 8] });
    expect(JSON.parse(selfReportMarkAgentPid("claude", "PreToolUse", spoofedV1, () => undefined))).not.toHaveProperty(SELF_REPORT_AGENT_PIDS_KEY_V1);
    for (const [cli, event] of [["cursor", "SessionStart"], ["claude", "UserPromptSubmit"], ["copilot", "UserPromptSubmit"]]) {
      const payload = JSON.stringify({ session_id: "s", prompt: "hi" });
      expect(JSON.parse(selfReportMarkAgentPid(cli, event, payload, pid))[SELF_REPORT_AGENT_PID_KEY], `${cli} ${event}`).toBe(4001);
    }
  });

  it("leaves every other call as it was, and replaces or drops a value the payload carried", () => {
    const bash = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls failproofai_local" } });
    expect(selfReportMarkAgentPid("claude", "PreToolUse", bash, pid)).toBe(bash);
    expect(selfReportMarkAgentPid("cursor", "PreToolUse", report(), pid)).toBe(report());
    const spoofed = report({ [SELF_REPORT_AGENT_PID_KEY]: 12345 });
    expect(JSON.parse(selfReportMarkAgentPid("claude", "PreToolUse", spoofed, pid))[SELF_REPORT_AGENT_PID_KEY]).toBe(4001);
    expect(JSON.parse(selfReportMarkAgentPid("claude", "PreToolUse", spoofed, () => undefined))).not.toHaveProperty(SELF_REPORT_AGENT_PID_KEY);
    const bashSpoof = JSON.stringify({ tool_name: "Bash", [SELF_REPORT_AGENT_PID_KEY]: 5 });
    expect(JSON.parse(selfReportMarkAgentPid("claude", "PreToolUse", bashSpoof, pid))).not.toHaveProperty(SELF_REPORT_AGENT_PID_KEY);
    expect(selfReportMarkAgentPid("claude", "SessionStart", "{not json", pid)).toBe("{not json");
  });
});

describe("selfReportAgentPidOf", () => {
  it("keeps only a real pid", () => {
    expect(selfReportAgentPidOf(5)).toBe(5);
    for (const v of [1, 0, -3, 7.5, "6", [5], undefined]) expect(selfReportAgentPidOf(v)).toBeUndefined();
  });
});
