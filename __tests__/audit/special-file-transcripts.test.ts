// @vitest-environment node
//
// The dashboard runs the audit in its own process (POST /api/audit/run), so a
// transcript read that waits on a FIFO holds a libuv threadpool thread, or with
// a sync open the event loop. Each reader runs in a bounded bun child: before
// the fix the child is killed at the timeout, after it the FIFO is skipped.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInChild, REPO_ROOT } from "../helpers/fifo-child";

const mod = (...parts: string[]): string => JSON.stringify(join(REPO_ROOT, ...parts));

describe.skipIf(process.platform === "win32")("audit readers skip a FIFO transcript (bounded child process)", () => {
  let dir: string;
  let meta: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fp-audit-fifo-"));
    const transcriptPath = join(dir, "11111111-1111-4111-8111-111111111111.jsonl");
    execFileSync("mkfifo", [transcriptPath]);
    meta = JSON.stringify({
      cli: "claude",
      projectName: "-w",
      sessionId: "11111111-1111-4111-8111-111111111111",
      transcriptPath,
      mtimeMs: Date.now(),
      sizeBytes: 100,
    });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (body: string): unknown =>
    runInChild(body, { env: { HOME: dir, FAILPROOFAI_HOME: join(dir, ".failproofai") }, timeout: 10_000 });

  it("Claude: a full scan and a resumed scan", () => {
    const out = run(
      `const { streamClaudeEvents, streamClaudeEventsFrom } = await import(${mod("src", "audit", "cli-adapters", "claude.ts")});
       return [await streamClaudeEvents(${meta}), await streamClaudeEventsFrom(${meta}, 10)];`,
    );
    expect(out).toEqual([[], null]);
  }, 20_000);

  it("Factory", () => {
    const out = run(
      `const { streamFactoryEvents } = await import(${mod("src", "audit", "cli-adapters", "factory.ts")});
       return await streamFactoryEvents(${meta});`,
    );
    expect(out).toEqual([]);
  }, 20_000);

  it("Antigravity", () => {
    const out = run(
      `const { streamAntigravityEvents } = await import(${mod("src", "audit", "cli-adapters", "antigravity.ts")});
       return await streamAntigravityEvents(${meta});`,
    );
    expect(out).toEqual([]);
  }, 20_000);

  it("the resume fingerprint, a synchronous open", () => {
    const out = run(
      `const { anchorHashFor } = await import(${mod("src", "audit", "cache.ts")});
       return anchorHashFor(${meta}.transcriptPath, 10);`,
    );
    expect(out).toBeNull();
  }, 20_000);
});
