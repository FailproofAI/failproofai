// @vitest-environment node
/**
 * The audit cache key, and the property that decides whether anybody eats a cold
 * rescan.
 *
 * `engineVersion` keys on-disk audit cache entries, and it hashes the builtin
 * policy bodies and NOTHING else. It used to fold in installed pack identities
 * too, on the reasoning that packs change what a machine would have caught —
 * true of enforcement, and never true of this replay: `initReplay` registers
 * `BUILTIN_POLICIES` and never reads the installed packs, so a pack cannot move
 * an audit result. Keying on one meant every install or removal cold-rescanned
 * the whole history (~104s, per the note on CACHE_TTL_MS) to reproduce answers
 * it already had — survivable while packs were rare, and not once policies ARE
 * packs.
 *
 * The pre-pack formula is still the reference, and still has to match exactly:
 * that is what makes this change free for a machine with no packs, and one
 * rescan for a machine with one.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

/**
 * What `initReplay` loaded. The audit replays one pinned release of the policy
 * pack (see `replay.ts`); the engine key folds in that release's artifact digest
 * — and nothing about what this machine has INSTALLED.
 */
const replay = vi.hoisted(() => ({
  pack: { kind: "loaded", version: "2.0.0", digest: "a".repeat(64) } as
    | { kind: "loaded"; version: string; digest: string }
    | { kind: "unavailable"; reason: string }
    | null,
}));
vi.mock("@/src/audit/replay", () => ({ currentReplayPack: () => replay.pack }));

const ARTIFACT = "export const hooks = [];\n";
const DIGEST = createHash("sha256").update(ARTIFACT).digest("hex");

let root: string;
let prevEnv: string | undefined;

/** Fresh module each time — engineVersion memoizes per process. */
async function engineVersion(): Promise<string> {
  const { getEngineVersionForTest } = await import("@/src/audit/cache");
  return getEngineVersionForTest();
}

beforeEach(() => {
  replay.pack = { kind: "loaded", version: "2.0.0", digest: "a".repeat(64) };
  root = mkdtempSync(join(tmpdir(), "fpai-ev-packs-"));
  mkdirSync(join(root, "artifacts"), { recursive: true });
  writeFileSync(join(root, "artifacts", `${DIGEST}.mjs`), ARTIFACT);
  prevEnv = process.env.FAILPROOFAI_PACK_DIR;
  process.env.FAILPROOFAI_PACK_DIR = root;
  vi.resetModules();
});

afterEach(() => {
  if (prevEnv === undefined) delete process.env.FAILPROOFAI_PACK_DIR;
  else process.env.FAILPROOFAI_PACK_DIR = prevEnv;
  rmSync(root, { recursive: true, force: true });
});

function installPack(id: string, version: string, artifact = ARTIFACT): void {
  const digest = createHash("sha256").update(artifact).digest("hex");
  writeFileSync(join(root, "artifacts", `${digest}.mjs`), artifact);
  writeFileSync(
    join(root, "installed.json"),
    JSON.stringify({
      schemaVersion: 1,
      packs: [{
        id, version,
        source: `github:${id}@${version}`,
        entry: `artifacts/${digest}.mjs`,
        sha256: digest,
        policies: [],
      }],
    }),
  );
}

describe("engineVersion with packs", () => {
  it("changes when the pinned replay pack changes", async () => {
    // Moving AUDIT_POLICY_PACK must invalidate results computed against the old
    // release — otherwise an audit would report the old policies' verdicts.
    const before = await engineVersion();
    replay.pack = { kind: "loaded", version: "3.0.0", digest: "b".repeat(64) };
    // Same module instance: the memoized key must recompute, not be reused.
    expect(await engineVersion()).not.toBe(before);
  });

  it("differs between a run that loaded the pack and one that could not", async () => {
    // An offline audit scores against the guard and the detectors only; it must
    // never reuse (or poison) results computed with the pack.
    replay.pack = { kind: "loaded", version: "2.0.0", digest: "a".repeat(64) };
    const loaded = await engineVersion();
    replay.pack = { kind: "unavailable", reason: "offline" };
    expect(await engineVersion()).not.toBe(loaded);
  });

  it("does NOT change when a pack is installed", async () => {
    // The reported symptom: install core, audit, remove it, and every transcript
    // is re-scanned to produce identical results.
    const before = await engineVersion();
    installPack("acme/finance", "1.2.0");
    expect(await engineVersion()).toBe(before);
  });

  it("does NOT change when the same pack moves to a new version", async () => {
    installPack("acme/finance", "1.2.0");
    const before = await engineVersion();
    installPack("acme/finance", "2.0.0");
    expect(await engineVersion()).toBe(before);
  });

  it("does NOT change when the installed artifact digest changes", async () => {
    installPack("acme/finance", "1.2.0");
    const before = await engineVersion();
    // A different artifact means a different digest, which is what the old key
    // folded in most eagerly.
    installPack("acme/finance", "1.2.0", "export const hooks = [1];\n");
    expect(await engineVersion()).toBe(before);
  });

  it("does not change when the installed manifest is unreadable", async () => {
    // Replay never reads installed packs, so a corrupt manifest is not an input.
    const before = await engineVersion();
    writeFileSync(join(root, "installed.json"), "not json");
    vi.resetModules();
    expect(await engineVersion()).toBe(before);
  });
});
