import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../../src/hooks/fp-config", () => ({
  readConfig: vi.fn(() => ({ collector: { hooks: true, sessions: true } })),
}));
vi.mock("../../src/hooks/collector-config", () => ({
  readIngestCredential: vi.fn(() => ({ url: "http://localhost:3000/v1/events", key: "k" })),
}));
vi.mock("../../src/hooks/daemon-service", () => ({
  daemonServiceStatus: vi.fn(() => "running"),
  isDaemonSupportedPlatform: vi.fn(() => true),
}));

import { runFlushCommand, pendingBatches, spoolBacklog, heldSessions, flushRequestPath } from "../../src/hooks/flush-cli";
import { readConfig } from "../../src/hooks/fp-config";
import { readIngestCredential } from "../../src/hooks/collector-config";
import { daemonServiceStatus } from "../../src/hooks/daemon-service";

let home: string;

const spool = (name: string, files: string[]) => {
  // `home` is the HOME dir; the failproofai home is `<home>/.failproofai`.
  const dir = join(home, ".failproofai", "state", "spool", name);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f), "{}\n");
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fpai-flush-"));
  vi.mocked(readConfig).mockReturnValue({ collector: { hooks: true, sessions: true } } as never);
  vi.mocked(readIngestCredential).mockReturnValue({ url: "u", key: "k" } as never);
  vi.mocked(daemonServiceStatus).mockReturnValue("running" as never);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("pendingBatches", () => {
  it("counts .jsonl across every source dir and ignores half-written .tmp", () => {
    spool("claude", ["a.jsonl", "b.jsonl", "c.tmp"]);
    spool("hooks", ["d.jsonl"]);
    expect(pendingBatches(home)).toBe(3);
  });

  it("skips failed/, which is the parked-batch retry lane, not pending delivery", () => {
    spool("claude", ["a.jsonl"]);
    spool("failed", ["parked.jsonl", "parked2.jsonl"]);
    expect(pendingBatches(home)).toBe(1);
  });

  it("is zero when nothing has ever spooled", () => {
    expect(pendingBatches(home)).toBe(0);
  });
});

// The daemon writes batches FLAT into state/spool (`own_spool_dir` in
// crates/fpai-collect/src/config.rs) and the SDKs into custom-agents/events;
// parked batches go flat into state/failed.
const flat = (rel: string, files: string[]) => {
  const dir = join(home, ".failproofai", rel);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f), "{}\n");
};

describe("pendingBatches, against the layout the daemon writes", () => {
  it("counts batches directly in state/spool and in the SDK spool", () => {
    flat("state/spool", ["hooks-activity-1-0.jsonl", "claude-2-0.jsonl", "x.tmp"]);
    flat("custom-agents/events", ["sdk-3-0.jsonl"]);
    expect(pendingBatches(home)).toBe(3);
  });
});

describe("spoolBacklog", () => {
  it("counts what pendingBatches counts, and says how long the oldest has waited", () => {
    flat("state/spool", ["young.jsonl", "old.jsonl", "half.tmp"]);
    flat("custom-agents/events", ["sdk.jsonl"]);
    const now = Date.now();
    const old = new Date(now - 20 * 60_000);
    utimesSync(join(home, ".failproofai", "state", "spool", "old.jsonl"), old, old);
    const backlog = spoolBacklog(home, now);
    expect(backlog.count).toBe(3);
    expect(backlog.count).toBe(pendingBatches(home));
    expect(backlog.oldestAgeMs).toBeGreaterThanOrEqual(20 * 60_000 - 1_000);
    expect(backlog.oldestAgeMs).toBeLessThan(21 * 60_000);
  });

  it("has no age when nothing is queued", () => {
    expect(spoolBacklog(home)).toEqual({ count: 0 });
  });
});

describe("runFlushCommand with parked batches", () => {
  it("does not call them delivered, and says how they are retried", async () => {
    flat("state/failed", ["hooks-activity-1-0.a1.jsonl", "b.a3.jsonl.poison"]);
    const r = await runFlushCommand({ home });
    expect(r.exitCode).toBe(0);
    const out = r.lines.join("\n");
    expect(out).not.toContain("everything already delivered");
    expect(out).toContain("1 batch parked");
    expect(out).toContain("retries them");
    // Flush does not resend parked batches, so it must not claim a request.
    expect(existsSync(flushRequestPath(home))).toBe(false);
  });

  it("names them beside a real flush", async () => {
    flat("state/spool", ["hooks-activity-2-0.jsonl"]);
    flat("state/failed", ["p.a1.jsonl", "q.a2.jsonl"]);
    const r = await runFlushCommand({ home });
    expect(r.lines[0]).toContain("1 batch spooled");
    expect(r.lines.join("\n")).toContain("2 batches parked");
    expect(existsSync(flushRequestPath(home))).toBe(true);
  });
});

describe("runFlushCommand preconditions", () => {
  it("refuses when collection is off, and does not write a request", async () => {
    vi.mocked(readConfig).mockReturnValue({ collector: { hooks: false, sessions: false } } as never);
    const r = await runFlushCommand({ home });
    expect(r.exitCode).toBe(1);
    expect(r.lines[0]).toContain("Collection is off");
    expect(existsSync(flushRequestPath(home))).toBe(false);
  });

  it("refuses when the machine is not connected", async () => {
    vi.mocked(readIngestCredential).mockReturnValue(null as never);
    const r = await runFlushCommand({ home });
    expect(r.exitCode).toBe(1);
    expect(r.lines[0]).toContain("not connected");
    expect(existsSync(flushRequestPath(home))).toBe(false);
  });

  it("refuses when the daemon is not running — it is what delivers", async () => {
    spool("claude", ["a.jsonl"]);
    vi.mocked(daemonServiceStatus).mockReturnValue("stopped" as never);
    const r = await runFlushCommand({ home });
    expect(r.exitCode).toBe(1);
    expect(r.lines[0]).toContain("stopped");
    // A request the daemon will never read is worse than no request: it sits
    // on disk and fires whenever the daemon next starts, long after the ask.
    expect(existsSync(flushRequestPath(home))).toBe(false);
  });

  it("succeeds without writing a request when nothing is spooled", async () => {
    const r = await runFlushCommand({ home });
    expect(r.exitCode).toBe(0);
    expect(r.lines[0]).toContain("Nothing spooled");
    expect(existsSync(flushRequestPath(home))).toBe(false);
  });
});

describe("runFlushCommand request", () => {
  it("writes the request when batches are pending", async () => {
    spool("claude", ["a.jsonl", "b.jsonl"]);
    const r = await runFlushCommand({ home });
    expect(r.exitCode).toBe(0);
    expect(r.pending).toBe(2);
    expect(r.lines[0]).toContain("2 batches spooled");
    expect(existsSync(flushRequestPath(home))).toBe(true);
  });

  it("says 'batch' not 'batches' for one", async () => {
    spool("claude", ["a.jsonl"]);
    const r = await runFlushCommand({ home });
    expect(r.lines[0]).toContain("1 batch spooled");
    expect(r.lines[0]).not.toContain("batches");
  });

  it("--wait returns 0 once the spool drains", async () => {
    spool("claude", ["a.jsonl"]);
    let ticks = 0;
    const sleep = async () => {
      // Simulate the daemon delivering on the second poll.
      if (++ticks === 2)
        rmSync(join(home, ".failproofai", "state", "spool", "claude"), { recursive: true });
    };
    const r = await runFlushCommand({ home, wait: true, timeoutSecs: 10, sleep });
    expect(r.exitCode).toBe(0);
    expect(r.pending).toBe(0);
    expect(r.lines.at(-1)).toBe("Spool drained.");
  });

  it("--wait times out non-zero, and says delivery continues rather than calling it broken", async () => {
    spool("claude", ["a.jsonl"]);
    // Never drains. Advance the clock so the deadline passes without real waiting.
    const realNow = Date.now;
    let t = realNow();
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const sleep = async () => {
      t += 1000;
    };
    const r = await runFlushCommand({ home, wait: true, timeoutSecs: 3, sleep });
    vi.mocked(Date.now).mockRestore();
    expect(r.exitCode).toBe(1);
    expect(r.pending).toBe(1);
    expect(r.lines.join(" ")).toContain("Delivery continues in the background");
  });

  it("marks the timeout line itself, so the report's failure glyph is not guessed onto the first line", async () => {
    spool("claude", ["a.jsonl"]);
    const realNow = Date.now;
    let t = realNow();
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const sleep = async () => {
      t += 1000;
    };
    const r = await runFlushCommand({ home, wait: true, timeoutSecs: 2, sleep });
    vi.mocked(Date.now).mockRestore();
    expect(r.lines[0]).toMatch(/^1 batch spooled\. Requested delivery\.$/);
    expect(r.lines.find((l) => l.includes("Still 1 batch"))).toBe("▲ Still 1 batch spooled after 2s.");
  });
});

// `<expires, unix seconds>-<hash>`, as `HeldPool` in crates/fpai-collect/src/held.rs names them.
describe("sessions waiting over the plan's session limit", () => {
  const hold = (...names: string[]) => {
    for (const n of names) mkdirSync(join(home, ".failproofai", "state", "held", n), { recursive: true });
  };

  it("counts them and finds the first to expire, ignoring what else lives there", () => {
    expect(heldSessions(home)).toEqual({ count: 0 });
    hold("otlp");
    writeFileSync(join(home, ".failproofai", "state", "held", "expired"), "x\n");
    expect(heldSessions(home)).toEqual({ count: 0 });
    hold(`1800000200-${"a".repeat(32)}`, `1800000100-${"b".repeat(32)}`);
    expect(heldSessions(home)).toEqual({ count: 2, firstExpiresAt: 1800000100_000 });
  });

  it("asks the daemon to try them even when nothing is spooled", async () => {
    hold(`1800000100-${"b".repeat(32)}`);
    const r = await runFlushCommand({ home, wait: true, sleep: async () => {} });
    expect(r).toMatchObject({ exitCode: 0, pending: 0 });
    expect(r.lines).toEqual(["Nothing spooled.", expect.stringContaining("1 session is waiting here")]);
    expect(existsSync(flushRequestPath(home))).toBe(true);
  });

  it("--wait says so when what left the spool now waits here", async () => {
    spool("claude", ["a.jsonl"]);
    const sleep = async () => {
      rmSync(join(home, ".failproofai", "state", "spool", "claude"), { recursive: true, force: true });
      hold(`1800000100-${"a".repeat(32)}`);
    };
    const r = await runFlushCommand({ home, wait: true, timeoutSecs: 10, sleep });
    expect(r.exitCode).toBe(0);
    expect(r.lines.slice(-2)).toEqual(["Spool drained.", expect.stringContaining("1 session is waiting here")]);
  });

  it("never calls held OpenTelemetry requests delivered", async () => {
    hold("otlp");
    writeFileSync(join(home, ".failproofai", "state", "held", "otlp", "otlp-1.jsonl"), "{}\n");
    expect(heldSessions(home)).toEqual({ count: 0, otlpRequests: 1 });
    const r = await runFlushCommand({ home, wait: true, sleep: async () => {} });
    expect(r.lines).toEqual(["Nothing spooled.", expect.stringContaining("1 OpenTelemetry request is waiting here")]);
  });
});
