// @vitest-environment node
/**
 * `fetchPinnedPackArtifact`: one exact release, verified and kept, never
 * installed — and answered from disk on later calls, without the network.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchPinnedPackArtifact } from "../../src/hooks/pack-store";
import { POLICY_PACK_FIXTURE_DIR } from "../helpers/policy-pack-fixture";

const ARTIFACT = "export const x = 1;\n";
const DIGEST = createHash("sha256").update(ARTIFACT).digest("hex");
const POLICIES = [{ name: "block-sudo", description: "d", match: { events: ["PreToolUse"] } }];

let root: string;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fpai-pinned-"));
  for (const k of ["FAILPROOFAI_PACK_DIR", "FAILPROOFAI_NO_DOWNLOAD"]) saved[k] = process.env[k];
  process.env.FAILPROOFAI_PACK_DIR = root;
  // Every case here must be answerable offline; a fetch would be a test bug.
  process.env.FAILPROOFAI_NO_DOWNLOAD = "1";
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

function seed(artifact = ARTIFACT): void {
  mkdirSync(join(root, "artifacts"), { recursive: true });
  mkdirSync(join(root, "pinned"), { recursive: true });
  writeFileSync(join(root, "artifacts", `${DIGEST}.mjs`), artifact);
  writeFileSync(
    join(root, "pinned", "FailproofAI-policies@2.0.0.json"),
    JSON.stringify({ digest: DIGEST, version: "2.0.0", policies: POLICIES }),
  );
}

describe("fetchPinnedPackArtifact", () => {
  it("answers from the store, with no network, once the tag has been fetched", async () => {
    seed();
    const r = await fetchPinnedPackArtifact("FailproofAI/policies", "2.0.0");
    expect(r).toEqual({
      path: join(root, "artifacts", `${DIGEST}.mjs`),
      digest: DIGEST,
      version: "2.0.0",
      policies: POLICIES,
    });
  });

  it("does not trust a stored artifact whose bytes no longer match the pointer", async () => {
    seed("export const x = 2; // changed on disk\n");
    await expect(fetchPinnedPackArtifact("FailproofAI/policies", "2.0.0")).rejects.toThrow(/not cached/);
  });

  it("refuses, naming the release, when nothing is cached and downloads are off", async () => {
    await expect(fetchPinnedPackArtifact("FailproofAI/policies", "2.0.0")).rejects.toThrow(
      /FAILPROOFAI_NO_DOWNLOAD.*FailproofAI\/policies/,
    );
  });

  it("never writes installed.json", async () => {
    seed();
    await fetchPinnedPackArtifact("FailproofAI/policies", "2.0.0");
    expect(existsSync(join(root, "installed.json"))).toBe(false);
  });

  it("replaces a corrupt stored artifact with the verified bytes it refetches", async () => {
    // The release, served locally: the frozen fixture's three assets.
    const served: Record<string, Buffer> = {};
    for (const name of ["failproofai-pack.json", "failproofai-pack.mjs", "SHA256SUMS"]) {
      served[name] = readFileSync(join(POLICY_PACK_FIXTURE_DIR, name));
    }
    const digest = createHash("sha256").update(served["failproofai-pack.mjs"]).digest("hex");
    // A pointer to that digest, but the stored file under its name is damaged.
    mkdirSync(join(root, "artifacts"), { recursive: true });
    mkdirSync(join(root, "pinned"), { recursive: true });
    writeFileSync(join(root, "artifacts", `${digest}.mjs`), "corrupted on disk\n");
    writeFileSync(
      join(root, "pinned", "FailproofAI-policies@2.0.0.json"),
      JSON.stringify({ digest, version: "2.0.0", policies: POLICIES }),
    );
    delete process.env.FAILPROOFAI_NO_DOWNLOAD;
    vi.stubGlobal("fetch", async (url: string) => {
      const name = String(url).slice(String(url).lastIndexOf("/") + 1);
      return served[name] ? new Response(new Uint8Array(served[name])) : new Response("", { status: 404 });
    });
    try {
      const r = await fetchPinnedPackArtifact("FailproofAI/policies", "2.0.0");
      expect(r.digest).toBe(digest);
      // Not kept because the name existed: the file now holds the verified bytes.
      expect(createHash("sha256").update(readFileSync(r.path)).digest("hex")).toBe(digest);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
