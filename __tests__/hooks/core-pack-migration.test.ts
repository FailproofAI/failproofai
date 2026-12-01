// @vitest-environment node
/**
 * Machines that enabled policies under a build that still compiled them in.
 * `update` must install the pack for them, carrying the selection, and must say
 * so loudly when it cannot.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const packs = vi.hoisted(() => ({ regex: false }));
vi.mock("../../src/hooks/pack-manifest", () => ({
  // Isolation: unmocked this reads the real ~/.failproofai of whoever runs the suite.
  hasInstalledRegexPacks: vi.fn(() => packs.regex),
}));

import { installCorePackIfMissing } from "../../src/hooks/core-pack-migration";
import { legacyUnenforcedMessage, unenforcedLegacyPolicies } from "../../src/hooks/legacy-policies";

beforeEach(() => {
  packs.regex = false;
});

describe("unenforcedLegacyPolicies", () => {
  it("returns the enabled names when no pack with regex policies is installed", () => {
    expect(unenforcedLegacyPolicies(["block-sudo", "failproofai/block-rm-rf"])).toEqual([
      "block-sudo",
      "failproofai/block-rm-rf",
    ]);
  });

  it("never lists the always-on guard, which this build still enforces", () => {
    expect(unenforcedLegacyPolicies(["block-failproofai-commands", "failproofai/block-failproofai-commands"])).toEqual([]);
  });

  it("is empty once a regex pack is installed: the selection lives in the pack then", () => {
    packs.regex = true;
    expect(unenforcedLegacyPolicies(["block-sudo"])).toEqual([]);
  });

  it("says how many, and how to fix it", () => {
    expect(legacyUnenforcedMessage(1)).toContain("1 enabled policy is not enforced");
    expect(legacyUnenforcedMessage(3)).toContain("3 enabled policies are not enforced");
    expect(legacyUnenforcedMessage(3)).toContain("failproofai update");
  });
});

describe("installCorePackIfMissing", () => {
  it("does nothing on a machine with nothing enabled", async () => {
    const addCorePack = vi.fn();
    const r = await installCorePackIfMissing({ enabledPolicies: () => [], addCorePack });
    expect(r).toEqual({ status: "not-needed", lines: [] });
    expect(addCorePack).not.toHaveBeenCalled();
  });

  it("does nothing once a pack is installed", async () => {
    packs.regex = true;
    const addCorePack = vi.fn();
    const r = await installCorePackIfMissing({ enabledPolicies: () => ["block-sudo"], addCorePack });
    expect(r.status).toBe("not-needed");
    expect(addCorePack).not.toHaveBeenCalled();
  });

  it("installs the pack with exactly the enabled selection, as bare names", async () => {
    const addCorePack = vi.fn(async () => ({ version: "3.0.0" }));
    const r = await installCorePackIfMissing({
      enabledPolicies: () => ["block-sudo", "failproofai/block-rm-rf", "block-sudo"],
      addCorePack,
    });
    expect(addCorePack).toHaveBeenCalledWith(["block-sudo", "block-rm-rf"]);
    expect(r.status).toBe("installed");
    expect(r.lines.join("\n")).toContain("FailproofAI/policies@3.0.0");
    expect(r.lines.join("\n")).toContain("2 enabled policies");
  });

  it("drops the guard and names the pack does not know, rather than failing the install", async () => {
    const addCorePack = vi.fn(async () => ({ version: "3.0.0" }));
    await installCorePackIfMissing({
      enabledPolicies: () => ["block-failproofai-commands", "no-such-policy", "block-sudo"],
      addCorePack,
    });
    expect(addCorePack).toHaveBeenCalledWith(["block-sudo"]);
  });

  it("fails loudly, with the command that finishes the job, when the pack cannot be installed", async () => {
    const r = await installCorePackIfMissing({
      enabledPolicies: () => ["block-sudo", "block-rm-rf"],
      addCorePack: async () => {
        throw new Error("getaddrinfo ENOTFOUND github.com");
      },
    });
    expect(r.status).toBe("failed");
    const text = r.lines.join("\n");
    expect(text).toContain("NOT enforced");
    expect(text).toContain("ENOTFOUND");
    expect(text).toContain("failproofai policies add FailproofAI/policies");
  });
});
