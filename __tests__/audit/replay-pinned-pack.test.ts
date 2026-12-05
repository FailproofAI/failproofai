// @vitest-environment node
/**
 * The audit replays one pinned release of the FailproofAI/policies pack plus the
 * compiled-in guard. Policies left the npm package, so when the pack cannot be
 * had the audit must say so rather than score against nothing.
 *
 * The suite reads the frozen fixture through FAILPROOFAI_AUDIT_POLICY_PACK_DIR
 * (set in vitest.config.mts), so nothing here reaches github.com.
 */
import { describe, it, expect, afterEach } from "vitest";
import {
  AUDIT_POLICY_PACK,
  currentReplayPack,
  initReplay,
  resetReplay,
  restoreReplay,
  setPinnedPackFetcherForTest,
} from "../../src/audit/replay";
import { clearPolicies, getAllPolicies } from "../../src/hooks/policy-registry";
import { CORE_SOURCE } from "../../src/hooks/pack-store";
import { loadPolicyPackFixture } from "../helpers/policy-pack-fixture";

afterEach(() => {
  restoreReplay();
  resetReplay();
  setPinnedPackFetcherForTest(null);
  clearPolicies();
});

describe("initReplay", () => {
  it("pins one exact release of the core pack, never 'latest'", () => {
    expect(AUDIT_POLICY_PACK.source).toBe(CORE_SOURCE);
    expect(AUDIT_POLICY_PACK.tag).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("registers the guard plus every pack policy the audit replays, under failproofai/<name>", async () => {
    clearPolicies();
    await initReplay();
    const names = getAllPolicies().map((p) => p.name);
    const pack = (await loadPolicyPackFixture()).map((p) => `failproofai/${p.name}`);
    expect(names).toContain("failproofai/block-failproofai-commands");
    // warn-repeated-tool-calls writes a sidecar file per evaluation, so the audit skips it.
    expect(names.sort()).toEqual(
      ["failproofai/block-failproofai-commands", ...pack.filter((n) => n !== "failproofai/warn-repeated-tool-calls")].sort(),
    );
    const replayed = currentReplayPack();
    expect(replayed?.kind).toBe("loaded");
  });

  it("runs on the guard alone, and says why, when the pack cannot be had", async () => {
    setPinnedPackFetcherForTest(async () => {
      throw new Error("getaddrinfo ENOTFOUND github.com");
    });
    clearPolicies();
    await initReplay();
    expect(getAllPolicies().map((p) => p.name)).toEqual(["failproofai/block-failproofai-commands"]);
    expect(currentReplayPack()).toEqual({ kind: "unavailable", reason: "getaddrinfo ENOTFOUND github.com" });
  });

  it("restores the caller's registry afterwards", async () => {
    clearPolicies();
    await initReplay();
    restoreReplay();
    expect(getAllPolicies()).toEqual([]);
  });
});
