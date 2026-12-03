// @vitest-environment node
/**
 * A policy or pack removed from the CLI must not come back.
 *
 * `enabledPolicies` is a leftover from before packs. Removing only touched the
 * pack's record, so the leftover stayed, and the next setup or `update` read it
 * as a selection and turned the policy (or the whole pack) back on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ARTIFACT = "export const hooks = [];\n";
const DIGEST = createHash("sha256").update(ARTIFACT).digest("hex");
const ID = "FailproofAI/policies";
let home: string;
let packs: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fpai-removed-home-"));
  packs = mkdtempSync(join(tmpdir(), "fpai-removed-packs-"));
  saved = { FAILPROOFAI_HOME: process.env.FAILPROOFAI_HOME, FAILPROOFAI_PACK_DIR: process.env.FAILPROOFAI_PACK_DIR };
  process.env.FAILPROOFAI_HOME = home;
  process.env.FAILPROOFAI_PACK_DIR = packs;
  mkdirSync(join(packs, "artifacts"), { recursive: true });
  writeFileSync(join(packs, "artifacts", `${DIGEST}.mjs`), ARTIFACT);
  vi.resetModules();
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  rmSync(home, { recursive: true, force: true });
  rmSync(packs, { recursive: true, force: true });
});

const configFile = () => join(home, "policies-config.json");
const setConfig = (value: unknown) => writeFileSync(configFile(), JSON.stringify(value));
const config = () => JSON.parse(readFileSync(configFile(), "utf8"));
function installPack() {
  const policies = ["block-sudo", "block-rm-rf"].map((name) => ({ name, description: name, category: "Security", defaultEnabled: true, match: {} }));
  writeFileSync(
    join(packs, "installed.json"),
    JSON.stringify({ schemaVersion: 1, packs: [{ id: ID, version: "2.1.0", source: `github:${ID}@2.1.0`, entry: `artifacts/${DIGEST}.mjs`, sha256: DIGEST, policies, enabled: ["block-sudo", "block-rm-rf"] }] }),
  );
}
const modules = async () => ({
  ...(await import("@/src/hooks/pack-store")),
  ...(await import("@/src/hooks/legacy-policies")),
  ...(await import("@/src/hooks/core-pack-migration")),
});

describe("a removed policy or pack stays removed", () => {
  it("removing the pack forgets its names, so update does not fetch it again", async () => {
    installPack();
    setConfig({ enabledPolicies: ["block-sudo", "failproofai/block-rm-rf", "something-else"], policyParams: { x: 1 } });
    const m = await modules();
    expect(m.removePack(ID)).toBe(ID);
    expect(config()).toEqual({ enabledPolicies: ["something-else"], policyParams: { x: 1 } });
    const addCorePack = vi.fn(async () => ({ version: "2.1.0" }));
    const result = await m.installCorePackIfMissing({ enabledPolicies: () => config().enabledPolicies, addCorePack });
    expect(result.status).toBe("not-needed");
    expect(addCorePack).not.toHaveBeenCalled();
  });

  it("turning one policy off forgets that one only", async () => {
    installPack();
    setConfig({ enabledPolicies: ["block-sudo", "block-rm-rf"] });
    const m = await modules();
    expect(m.setPackPolicyEnabled(ID, "block-sudo", false)).toEqual({ ok: true });
    expect(config().enabledPolicies).toEqual(["block-rm-rf"]);
    expect(m.setPackPolicyEnabled(ID, "block-sudo", true)).toEqual({ ok: true });
    expect(config().enabledPolicies).toEqual(["block-rm-rf"]);
  });

  it("a machine from before packs still keeps its selection", async () => {
    setConfig({ enabledPolicies: ["block-sudo"] });
    const m = await modules();
    expect(m.unenforcedLegacyPolicies(config().enabledPolicies)).toEqual(["block-sudo"]);
  });

  it.each([
    ["no config file", null],
    ["a config that does not parse", "{broken"],
  ])("writes nothing with %s", async (_name, text) => {
    installPack();
    if (text !== null) writeFileSync(configFile(), text);
    const m = await modules();
    expect(m.removePack(ID)).toBe(ID);
    if (text === null) expect(() => readFileSync(configFile())).toThrow();
    else expect(readFileSync(configFile(), "utf8")).toBe(text);
  });
});
