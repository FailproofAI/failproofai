import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const id = "11111111-2222-3333-4444-555555555555";
let home: string;

function rollout(profile: string, cwd: string) {
  const day = join(profile, "sessions", "2026", "05", "01");
  mkdirSync(day, { recursive: true });
  const path = join(day, `rollout-2026-05-01T00-00-00-${id}.jsonl`);
  writeFileSync(path, JSON.stringify({
    type: "session_meta",
    timestamp: "2026-05-01T00:00:00Z",
    payload: { id, cwd },
  }));
  return path;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codex-profile-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("FAILPROOFAI_HOME", join(home, "fp"));
  vi.stubEnv("CODEX_HOME", undefined);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("Codex transcript profiles", () => {
  it("discovers, audits and downloads the rollout under CODEX_HOME", async () => {
    const profile = join(home, "work profile");
    const path = rollout(profile, "/work");
    vi.stubEnv("CODEX_HOME", profile);
    const { listCodexTranscriptMetadata } = await import("@/src/audit/cli-adapters/codex");
    const { resolveDownloadSource } = await import("@/lib/download-session");

    expect(await listCodexTranscriptMetadata()).toMatchObject([{ sessionId: id, transcriptPath: path }]);
    expect(await resolveDownloadSource("codex", "-work", id)).toEqual({ kind: "file", path });
  });

  it("does not reuse the last profile's project, log or on-disk path cache", async () => {
    const personal = rollout(join(home, ".codex"), "/personal");
    const profile = join(home, ".codex-work");
    const work = rollout(profile, "/work");
    const { getCachedCodexProjects, getCachedCodexSessionsByEncodedName } = await import("@/lib/codex-projects");
    const { findCodexTranscript, getCachedCodexSessionLog } = await import("@/lib/codex-sessions");

    expect(await getCachedCodexProjects()).toMatchObject([{ path: "/personal" }]);
    expect((await getCachedCodexSessionsByEncodedName("-personal")).sessions).toHaveLength(1);
    expect((await getCachedCodexSessionLog(id))?.filePath).toBe(personal);

    vi.stubEnv("CODEX_HOME", profile);
    expect(findCodexTranscript(id)).toBe(work);
    expect((await getCachedCodexSessionLog(id))?.cwd).toBe("/work");
    expect(await getCachedCodexProjects()).toMatchObject([{ path: "/work" }]);
    expect((await getCachedCodexSessionsByEncodedName("-personal")).sessions).toEqual([]);

    vi.stubEnv("CODEX_HOME", join(home, "empty"));
    expect(findCodexTranscript(id)).toBeNull();
    expect(await getCachedCodexSessionLog(id)).toBeNull();
    expect(await getCachedCodexProjects()).toEqual([]);

    vi.stubEnv("CODEX_HOME", "  ");
    expect(findCodexTranscript(id)).toBe(personal);
  });
});
