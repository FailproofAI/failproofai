// @vitest-environment node
/**
 * Machines that enabled policies under a build that still compiled them in.
 * `update` must install the pack for them, carrying the selection, and must say
 * so loudly when it cannot.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const packs = vi.hoisted(() => ({
  regex: false,
  installed: [] as Array<{ effect?: string; enabled: string[] | null; policies: Array<{ name: string }> }>,
}));
vi.mock("../../src/hooks/pack-manifest", () => ({
  // Isolation: unmocked this reads the real ~/.failproofai of whoever runs the suite.
  hasInstalledRegexPacks: vi.fn(() => packs.regex),
  readInstalledPacks: vi.fn(() => ({ packs: packs.installed, errors: [] })),
}));

import { installCorePackIfMissing } from "../../src/hooks/core-pack-migration";
import {
  legacyUnenforcedMessage,
  packSelectableNames,
  unenforcedHere,
  unenforcedLegacyPolicies,
} from "../../src/hooks/legacy-policies";

beforeEach(() => {
  packs.regex = false;
  packs.installed = [];
});

describe("packSelectableNames", () => {
  it("is bare, deduplicated, and only names the pack carries", () => {
    // A carried `failproofai/<name>` or a stale name would make the pack's
    // `only` refuse the whole install, on every retry.
    expect(packSelectableNames(["failproofai/block-rm-rf", "block-rm-rf", "block-sudoo", "block-failproofai-commands"]))
      .toEqual(["block-rm-rf"]);
  });
});

describe("unenforcedHere", () => {
  it("with no pack installed, reports every known enabled name", () => {
    expect(unenforcedHere(["block-sudo", "failproofai/block-rm-rf"], [])).toEqual({
      names: ["block-sudo", "block-rm-rf"],
      reason: "no-pack",
    });
  });

  it("with a pack installed, reports this project's names the pack does not take, and nothing else", () => {
    packs.regex = true;
    packs.installed = [{ enabled: ["block-sudo"], policies: [{ name: "block-sudo" }, { name: "block-rm-rf" }] }];
    // The user-level leftovers (`block-env-files`) are not reported: the
    // selection lives in the pack's record now.
    expect(unenforcedHere(["block-sudo", "block-env-files", "block-rm-rf"], ["block-sudo", "failproofai/block-rm-rf"]))
      .toEqual({ names: ["block-rm-rf"], reason: "not-in-pack" });
  });

  it("with a pack that takes the whole catalog, reports nothing for the project", () => {
    packs.regex = true;
    packs.installed = [{ enabled: null, policies: [{ name: "block-sudo" }, { name: "block-rm-rf" }] }];
    expect(unenforcedHere(["block-rm-rf"], ["block-rm-rf"]).names).toEqual([]);
  });

  it("does not count an observe-only pack as enforcing the project's names", () => {
    packs.regex = true;
    packs.installed = [{ effect: "observe", enabled: null, policies: [{ name: "block-rm-rf" }] }];
    expect(unenforcedHere([], ["block-rm-rf"]).names).toEqual(["block-rm-rf"]);
  });
});

describe("unenforcedLegacyPolicies", () => {
  it("returns the enabled names, bare and deduplicated, when no pack with regex policies is installed", () => {
    // Bare, so the policies screen finds `failproofai/block-rm-rf` in the catalog.
    expect(unenforcedLegacyPolicies(["block-sudo", "failproofai/block-rm-rf", "failproofai/block-sudo"])).toEqual([
      "block-sudo",
      "block-rm-rf",
    ]);
  });

  it("does not count names the pack does not know", () => {
    // A typo was enforced by nothing before policies moved either, and `update`
    // installs only real names: counting it would leave a warning update can
    // never clear.
    expect(unenforcedLegacyPolicies(["block-sudoo", "no-such-policy"])).toEqual([]);
    expect(unenforcedLegacyPolicies(["block-sudoo", "block-sudo"])).toEqual(["block-sudo"]);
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

  it("does not promise update for names enabled only in a project", () => {
    // update carries the USER's selection into a per-user pack; a project-only
    // name is not carried, so the line gives those their own remedy.
    const msg = legacyUnenforcedMessage(2);
    expect(msg).toMatch(/ones enabled for your user/);
    expect(msg).toMatch(/enabled only in a project.*failproofai policies add FailproofAI\/policies/);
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
    // Retrying update keeps the selection; `policies add` would take the
    // pack's defaults instead.
    expect(text).toContain("run `failproofai update` again");
    expect(text).not.toContain("policies add");
  });
});
