// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  selfReportAncestryIsDevin,
  selfReportClaudeHookFromDevin,
  selfReportMarkDevinOrigin,
  SELF_REPORT_DEVIN_MARKER,
  selfReportParentProcessNames,
} from "../../src/hooks/self-report-devin";

const none = () => [] as string[];

describe("selfReportClaudeHookFromDevin", () => {
  it("a Claude Code payload (transcript_path, toolu_ id) is Claude's", () => {
    expect(
      selfReportClaudeHookFromDevin({ transcript_path: "/h/.claude/projects/x/s.jsonl", tool_use_id: "toolu_01A" }, none),
    ).toBe(false);
  });

  it("a payload with no id and no transcript is not taken for Devin's on its own", () => {
    expect(selfReportClaudeHookFromDevin({ session_id: "s" }, none)).toBe(false);
  });

  it("Devin's call-<uuid> id with no transcript_path is Devin's", () => {
    expect(
      selfReportClaudeHookFromDevin({ tool_use_id: "call-46ba525a-305d-4f99-8053-0cf0d1a1da73" }, none),
    ).toBe(true);
  });

  it("a call-<uuid> id alongside a transcript_path is not enough", () => {
    expect(
      selfReportClaudeHookFromDevin(
        { transcript_path: "/t.jsonl", tool_use_id: "call-46ba525a-305d-4f99-8053-0cf0d1a1da73" },
        none,
      ),
    ).toBe(false);
  });

  it("tool_provenance (a Devin-only field) is Devin's", () => {
    expect(selfReportClaudeHookFromDevin({ transcript_path: "/t.jsonl", tool_provenance: "mcp" }, none)).toBe(true);
  });

  it("a devin process above the hook is Devin's", () => {
    expect(selfReportClaudeHookFromDevin({ transcript_path: "/t.jsonl", tool_use_id: "toolu_1" }, () => ["sh", "devin"])).toBe(true);
  });
});

describe("selfReportAncestryIsDevin", () => {
  it("nearest agent wins: Claude Code started from a Devin shell is Claude", () => {
    expect(selfReportAncestryIsDevin(["sh", "claude", "bash", "devin"])).toBe(false);
    expect(selfReportAncestryIsDevin(["sh", "/usr/local/bin/devin", "zsh"])).toBe(true);
    expect(selfReportAncestryIsDevin(["sh", "bash", "tmux"])).toBe(false);
    expect(selfReportAncestryIsDevin([])).toBe(false);
  });
});

describe("selfReportParentProcessNames", () => {
  it("reads this process's real ancestry without throwing", () => {
    const names = selfReportParentProcessNames(3);
    expect(Array.isArray(names)).toBe(true);
    if (process.platform === "linux") expect(names.length).toBeGreaterThan(0);
  });
});

describe("selfReportMarkDevinOrigin (runs in the hook process, before the daemon)", () => {
  const call = JSON.stringify({ tool_name: "mcp__failproofai_local__report", tool_input: {}, transcript_path: "/t.jsonl" });
  const devin = () => ["sh", "devin"];

  it("marks a Claude-path report call made under Devin, and the worker then reads it as Devin's", () => {
    const out = selfReportMarkDevinOrigin("claude", call, devin);
    const parsed = JSON.parse(out) as Record<string, unknown>;
    expect(parsed[SELF_REPORT_DEVIN_MARKER]).toBe(true);
    expect(selfReportClaudeHookFromDevin(parsed, none)).toBe(true);
  });

  it("leaves everything else byte-for-byte alone", () => {
    expect(selfReportMarkDevinOrigin("claude", call, () => ["sh", "claude"])).toBe(call);
    expect(selfReportMarkDevinOrigin("devin", call, devin)).toBe(call);
    const bash = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } });
    expect(selfReportMarkDevinOrigin("claude", bash, devin)).toBe(bash);
    const other = JSON.stringify({ tool_name: "Bash", tool_input: { command: "cat failproofai_local.txt" } });
    expect(selfReportMarkDevinOrigin("claude", other, devin)).toBe(other);
    expect(selfReportMarkDevinOrigin("claude", "not json failproofai_local", devin)).toBe("not json failproofai_local");
  });
});
