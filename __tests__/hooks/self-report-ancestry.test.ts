// @vitest-environment node
/**
 * Which agent process a report call came from (F14): the hook CLI stamps a
 * Claude Code / Codex report call with the pids above it, the handler keeps
 * them on the activity row, and the stdio server matches only a row from its
 * own agent (self-report-hook-trust.test.ts covers the matching).
 */
import { describe, expect, it } from "vitest";
import {
  SELF_REPORT_AGENT_PIDS_KEY,
  selfReportAgentPids,
  selfReportAncestorPids,
  selfReportMarkAgentPids,
} from "../../src/hooks/self-report-ancestry";

const report = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ session_id: "s", tool_name: "mcp__failproofai_local__report", tool_input: { category: "looping", detail: "x" }, ...extra });

describe("selfReportAncestorPids", () => {
  it.runIf(process.platform === "linux" || process.platform === "darwin")("starts at this process's parent", () => {
    const pids = selfReportAncestorPids();
    expect(pids[0]).toBe(process.ppid);
    expect(pids.length).toBeLessThanOrEqual(8);
    expect(pids.every((p) => Number.isSafeInteger(p) && p > 1)).toBe(true);
  });
});

describe("selfReportMarkAgentPids", () => {
  const pids = () => [4001, 4000];

  it("stamps a Claude Code or Codex report call with the pids above the hook", () => {
    for (const cli of ["claude", "codex"]) {
      const out = JSON.parse(selfReportMarkAgentPids(cli, report(), pids));
      expect(out[SELF_REPORT_AGENT_PIDS_KEY]).toEqual([4001, 4000]);
    }
    const codex = JSON.stringify({ tool_name: "mcp__failproofai_local__report", tool_input: {} });
    expect(JSON.parse(selfReportMarkAgentPids("codex", codex, pids))[SELF_REPORT_AGENT_PIDS_KEY]).toEqual([4001, 4000]);
  });

  it("leaves every other call, and every other agent, as it was", () => {
    const bash = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls failproofai_local" } });
    expect(selfReportMarkAgentPids("claude", bash, pids)).toBe(bash);
    expect(selfReportMarkAgentPids("cursor", report(), pids)).toBe(report());
    expect(selfReportMarkAgentPids("claude", "{not json failproofai_local", pids)).toBe("{not json failproofai_local");
  });

  it("replaces pids a payload already carried, and drops them when none can be read", () => {
    const spoofed = report({ [SELF_REPORT_AGENT_PIDS_KEY]: [12345] });
    expect(JSON.parse(selfReportMarkAgentPids("claude", spoofed, pids))[SELF_REPORT_AGENT_PIDS_KEY]).toEqual([4001, 4000]);
    expect(JSON.parse(selfReportMarkAgentPids("claude", spoofed, () => []))).not.toHaveProperty(SELF_REPORT_AGENT_PIDS_KEY);
  });
});

describe("selfReportAgentPids", () => {
  it("keeps only real pids, at most eight", () => {
    expect(selfReportAgentPids([5, "6", 1, 0, -3, 7.5, 9])).toEqual([5, 9]);
    expect(selfReportAgentPids(Array.from({ length: 20 }, (_, i) => i + 2))).toHaveLength(8);
    expect(selfReportAgentPids([1])).toBeUndefined();
    expect(selfReportAgentPids("5")).toBeUndefined();
  });
});
