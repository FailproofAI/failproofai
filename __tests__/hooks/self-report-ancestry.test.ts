// @vitest-environment node
/**
 * Which agent process a hook event or a stdio report came from (F14): the
 * nearest process above that is not a shell or exec wrapper, matched EXACTLY
 * (self-report-hook-trust.test.ts covers the dedup and the session choice).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeEffectiveSelfReport } from "../../src/hooks/self-report";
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
  // Stamping now needs Self Reports on: a home of its own where it is, never the developer's.
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fpai-sr-anc-on-"));
    vi.stubEnv("FAILPROOFAI_HOME", home);
    writeEffectiveSelfReport({ enabled: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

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

describe("selfReportMarkAgentPid only while Self Reports is on (review #1105 item 10)", () => {
  const session = JSON.stringify({ session_id: "s", prompt: "hi" });

  it("with Self Reports off, never looks up the ancestry (no `ps` on macOS), and still drops a carried value", () => {
    const lookup = vi.fn(() => 4001);
    for (const [cli, event, payload] of [
      ["claude", "SessionStart", session],
      ["cursor", "UserPromptSubmit", session],
      ["codex", "PreToolUse", report()],
    ] as const) {
      expect(selfReportMarkAgentPid(cli, event, payload, lookup, () => false)).toBe(payload);
    }
    const spoofed = report({ [SELF_REPORT_AGENT_PID_KEY]: 12345 });
    expect(JSON.parse(selfReportMarkAgentPid("claude", "PreToolUse", spoofed, lookup, () => false))).not.toHaveProperty(SELF_REPORT_AGENT_PID_KEY);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("the default check reads the effective settings: off in self-report.json means no lookup", () => {
    const home = mkdtempSync(join(tmpdir(), "fpai-sr-anc-"));
    vi.stubEnv("FAILPROOFAI_HOME", home);
    try {
      const lookup = vi.fn(() => 4001);
      writeEffectiveSelfReport({ enabled: false });
      expect(selfReportMarkAgentPid("claude", "SessionStart", session, lookup)).toBe(session);
      expect(lookup).not.toHaveBeenCalled();
      writeEffectiveSelfReport({ enabled: true });
      expect(JSON.parse(selfReportMarkAgentPid("claude", "SessionStart", session, lookup))[SELF_REPORT_AGENT_PID_KEY]).toBe(4001);
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("an ordinary tool call reads neither the settings nor the ancestry", () => {
    const lookup = vi.fn(() => 4001);
    const enabled = vi.fn(() => true);
    const bash = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } });
    expect(selfReportMarkAgentPid("claude", "PreToolUse", bash, lookup, enabled)).toBe(bash);
    expect(enabled).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("selfReportAncestry stops early", () => {
  it.runIf(process.platform === "linux" || process.platform === "darwin")("at the first process the caller is looking for", () => {
    const up = selfReportAncestry(8, () => true);
    expect(up).toHaveLength(1);
    expect(up[0].pid).toBe(process.ppid);
  });
});

describe("selfReportAgentPidOf", () => {
  it("keeps only a real pid", () => {
    expect(selfReportAgentPidOf(5)).toBe(5);
    for (const v of [1, 0, -3, 7.5, "6", [5], undefined]) expect(selfReportAgentPidOf(v)).toBeUndefined();
  });
});
