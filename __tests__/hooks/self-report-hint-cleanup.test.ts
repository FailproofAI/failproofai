// @vitest-environment node
/**
 * The hint cache (`<home>/cache/self-report-hints/`) gets one or two files per
 * session; writing one also removes files older than 7 days, scanning the
 * directory at most once an hour (review #1105 item 9).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _resetSelfReportHintPruneForTest, selfReportFailureBlocks } from "../../src/hooks/self-report-hint";

const DAY = 24 * 60 * 60 * 1000;
let home: string;
const dir = () => join(home, "cache", "self-report-hints");
const FAIL = { tool_name: "Bash", tool_input: { command: "make deploy" }, tool_response: { stderr: "boom", exit_code: 1 } };

function aged(name: string, ageMs: number): string {
  mkdirSync(dir(), { recursive: true });
  const p = join(dir(), name);
  writeFileSync(p, "x\n");
  const t = (Date.now() - ageMs) / 1000;
  utimesSync(p, t, t);
  return p;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fpai-sr-hint-gc-"));
  process.env.FAILPROOFAI_HOME = home;
  _resetSelfReportHintPruneForTest();
});
afterEach(() => {
  delete process.env.FAILPROOFAI_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("self-report hint cache cleanup", () => {
  it("writing a session's file removes files older than 7 days and keeps newer ones", () => {
    const old = aged("aaaa.failures", 8 * DAY);
    const oldMarker = aged("bbbb", 30 * DAY);
    const recent = aged("cccc.failures", 6 * DAY);
    selfReportFailureBlocks("claude", "s-new", FAIL);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(oldMarker)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    // The session just written is there.
    expect(readdirSync(dir()).filter((f) => f.endsWith(".failures"))).toHaveLength(2);
  });

  it("scans at most once an hour, across processes (a stamp file), not on every write", () => {
    selfReportFailureBlocks("claude", "s1", FAIL);
    const later = aged("dddd.failures", 8 * DAY);
    _resetSelfReportHintPruneForTest(); // a new hook process
    selfReportFailureBlocks("claude", "s2", FAIL);
    expect(existsSync(later)).toBe(true);
    // An hour on, the next write prunes again.
    const stamp = join(dir(), ".pruned");
    const t = (Date.now() - 61 * 60 * 1000) / 1000;
    utimesSync(stamp, t, t);
    _resetSelfReportHintPruneForTest();
    selfReportFailureBlocks("claude", "s3", FAIL);
    expect(existsSync(later)).toBe(false);
  });

  it("a read-only or auth failure writes nothing, so it scans nothing", () => {
    const old = aged("eeee.failures", 8 * DAY);
    selfReportFailureBlocks("claude", "s4", { tool_name: "Read", tool_input: { file_path: "/x" }, tool_response: { error: "ENOENT" } });
    expect(existsSync(old)).toBe(true);
  });
});
