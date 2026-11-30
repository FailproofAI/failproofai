// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// findCodexTranscript walks ~/.codex/sessions and writes its cache under
// FAILPROOFAI_HOME/state - point both at a scratch dir.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => process.env.__TEST_HOME as string };
});

// While `torn.dir` is set, a writeFileSync into that directory writes half its
// data and then fails, the way a full disk or a killed process leaves a file.
const torn = vi.hoisted(() => ({ dir: null as string | null }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const writeFileSync: typeof actual.writeFileSync = (file, data, options) => {
    if (torn.dir && typeof file === "string" && file.startsWith(torn.dir) && typeof data === "string") {
      actual.writeFileSync(file, data.slice(0, Math.floor(data.length / 2)), options);
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    }
    actual.writeFileSync(file, data, options);
  };
  return { ...actual, writeFileSync, default: { ...actual, writeFileSync } };
});

describe("lib/codex-sessions: findCodexTranscript cache writes", () => {
  let home: string;
  let fpHome: string;
  let sessionFile: string;
  let originalFpHome: string | undefined;
  const sessionId = "atomic-cache-test-session";

  beforeEach(() => {
    originalFpHome = process.env.FAILPROOFAI_HOME;
    home = mkdtempSync(join(tmpdir(), "codex-home-"));
    fpHome = mkdtempSync(join(tmpdir(), "codex-fp-"));
    process.env.__TEST_HOME = home;
    process.env.FAILPROOFAI_HOME = fpHome;
    const today = new Date();
    const dir = join(
      home, ".codex", "sessions",
      String(today.getUTCFullYear()),
      String(today.getUTCMonth() + 1).padStart(2, "0"),
      String(today.getUTCDate()).padStart(2, "0"),
    );
    mkdirSync(dir, { recursive: true });
    sessionFile = join(dir, `rollout-${sessionId}.jsonl`);
    writeFileSync(sessionFile, "", "utf-8");
    vi.resetModules();
  });

  afterEach(() => {
    torn.dir = null;
    delete process.env.__TEST_HOME;
    if (originalFpHome === undefined) delete process.env.FAILPROOFAI_HOME;
    else process.env.FAILPROOFAI_HOME = originalFpHome;
    chmodSync(fpHome, 0o700);
    try {
      chmodSync(join(fpHome, "state"), 0o700);
    } catch {
      // state dir never created
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(fpHome, { recursive: true, force: true });
  });

  it("keeps the previous cache whole when a write fails halfway", async () => {
    const stateDir = join(fpHome, "state");
    const cachePath = join(stateDir, "codex-session-paths.json");
    mkdirSync(stateDir, { recursive: true });
    const earlier = { "earlier-session": join(home, "earlier.jsonl") };
    writeFileSync(cachePath, JSON.stringify(earlier), "utf-8");

    const { findCodexTranscript } = await import("@/lib/codex-sessions");
    torn.dir = stateDir;
    // The cache is best-effort: the transcript is still found.
    expect(findCodexTranscript(sessionId)).toBe(sessionFile);
    torn.dir = null;

    // Written in place, the cache would now hold half a JSON document, which
    // readCache() discards as {} - every cached session lost (#689).
    expect(JSON.parse(readFileSync(cachePath, "utf-8"))).toEqual(earlier);
    expect(readdirSync(stateDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("still finds the transcript when the state dir is read-only", async () => {
    // The temp file cannot even be created here, so this checks that the
    // failure is swallowed, not the cleanup (the halfway test above covers
    // that). Root can write a 0500 dir, so as root this passes trivially.
    const stateDir = join(fpHome, "state");
    mkdirSync(stateDir, { recursive: true });
    chmodSync(stateDir, 0o500);
    const { findCodexTranscript } = await import("@/lib/codex-sessions");
    expect(findCodexTranscript(sessionId)).toBe(sessionFile);
    expect(readdirSync(stateDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("removes the temp file when the rename fails", async () => {
    // A non-empty directory where the cache file belongs makes rename(2) fail
    // after the temp write succeeded - the path that used to leak .tmp files.
    const stateDir = join(fpHome, "state");
    mkdirSync(join(stateDir, "codex-session-paths.json", "blocking"), { recursive: true });
    const { findCodexTranscript } = await import("@/lib/codex-sessions");
    expect(() => findCodexTranscript(sessionId)).not.toThrow();
    expect(readdirSync(stateDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});
