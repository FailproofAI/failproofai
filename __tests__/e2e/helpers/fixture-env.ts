/**
 * Per-test fixture environment: isolated cwd and HOME directories.
 *
 * Each call to createFixtureEnv() creates two temp directories:
 *   - cwd:  pass as payload.cwd → policies-config.json loaded from here
 *   - home: pass as runHook opts.homeDir → blocks real ~/.failproofai from leaking in
 *
 * Cleanup is registered via afterEach() automatically.
 */
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach } from "vitest";
import { customPoliciesDir, globalPolicyConfigFile, packsDir } from "../../../src/hooks/fp-home";

const PACK_FIXTURE = join(__dirname, "../../fixtures/policy-pack");
const GUARD = "block-failproofai-commands";

/**
 * Install the frozen FailproofAI/policies release into `home`, taking `enabled`.
 * What `failproofai policies add FailproofAI/policies --only …` leaves on disk:
 * the artifact in the content-addressed store and its record in installed.json.
 */
export function installPolicyPackFixture(home: string, enabled: string[]): void {
  const manifest = JSON.parse(readFileSync(join(PACK_FIXTURE, "failproofai-pack.json"), "utf8")) as {
    id: string;
    version: string;
    policies: Array<{ name: string }>;
  };
  const artifact = readFileSync(join(PACK_FIXTURE, "failproofai-pack.mjs"));
  const sha = createHash("sha256").update(artifact).digest("hex");
  const root = packsDir(home);
  mkdirSync(join(root, "artifacts"), { recursive: true });
  copyFileSync(join(PACK_FIXTURE, "failproofai-pack.mjs"), join(root, "artifacts", `${sha}.mjs`));
  writeFileSync(
    join(root, "installed.json"),
    JSON.stringify({
      schemaVersion: 1,
      packs: [{
        id: manifest.id,
        version: manifest.version,
        source: `github:${manifest.id}@${manifest.version}`,
        entry: `artifacts/${sha}.mjs`,
        sha256: sha,
        effect: "enforce",
        enabled,
        policies: manifest.policies,
      }],
    }),
  );
}

export interface FixtureEnv {
  /** Pass as payload.cwd — policies-config.json is resolved relative to this. */
  cwd: string;
  /** Pass as runHook({ homeDir }) — isolates ~/.failproofai from the real system. */
  home: string;
  /**
   * Write a policies-config.json for this fixture.
   *
   * @param config - The config object to write
   * @param scope  - "project" → {cwd}/.failproofai/policies-config.json (default)
   *                 "local"   → {cwd}/.failproofai/policies-config.local.json
   *                 "global"  → {home}/.failproofai/policies-config.json
   */
  writeConfig(config: object, scope?: "project" | "local" | "global"): void;
  /**
   * Write a custom hook file inside the fixture cwd.
   * Returns the absolute path (suitable for use as customPoliciesPath in config).
   */
  writeHook(filename: string, content: string): string;
  /**
   * Write a convention policy file into .failproofai/policies/.
   * Returns the absolute path.
   *
   * @param filename - e.g. "deny-policies.mjs"
   * @param content  - JS/TS source code
   * @param scope    - "project" → {cwd}/.failproofai/policies/ (default)
   *                   "global"  → {home}/.failproofai/policies/
   */
  writePolicyFile(filename: string, content: string, scope?: "project" | "global"): string;
}

export function createFixtureEnv(): FixtureEnv {
  const cwd = mkdtempSync(join(tmpdir(), "failproofai-e2e-cwd-"));
  const home = mkdtempSync(join(tmpdir(), "failproofai-e2e-home-"));

  afterEach(() => {
    try { rmSync(cwd, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  /** Every policy any writeConfig call enabled; the pack takes their union. */
  const enabledSoFar = new Set<string>();

  const env: FixtureEnv = {
    cwd,
    home,

    writeConfig(config: object, scope: "project" | "local" | "global" = "project") {
      // Policies ship as a pack now; `enabledPolicies` alone enforces nothing.
      const names = (config as { enabledPolicies?: unknown }).enabledPolicies;
      if (Array.isArray(names)) {
        for (const n of names) {
          const bare = String(n).replace(/^failproofai\//, "");
          if (bare !== GUARD) enabledSoFar.add(bare);
        }
        if (enabledSoFar.size > 0) installPolicyPackFixture(home, [...enabledSoFar]);
      }
      let configPath: string;

      if (scope === "global") {
        // Layout 2 nests the GLOBAL config under policies/local-policies/.
        // Project scope is deliberately unchanged — those files are committed
        // to users' repos — which is why only this branch moves.
        configPath = globalPolicyConfigFile(home);
        mkdirSync(dirname(configPath), { recursive: true });
      } else {
        const dir = join(cwd, ".failproofai");
        mkdirSync(dir, { recursive: true });
        const filename = scope === "local" ? "policies-config.local.json" : "policies-config.json";
        configPath = join(dir, filename);
      }

      writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
    },

    writeHook(filename: string, content: string): string {
      const hooksDir = join(cwd, ".hooks");
      mkdirSync(hooksDir, { recursive: true });
      const filePath = join(hooksDir, filename);
      writeFileSync(filePath, content, "utf8");
      return filePath;
    },

    writePolicyFile(filename: string, content: string, scope: "project" | "global" = "project"): string {
      // Global convention policies moved to policies/custom-policies/ so they
      // no longer share a directory with cloud artifacts and the builtin set.
      // Project scope keeps .failproofai/policies/ exactly as before.
      const dir =
        scope === "global" ? customPoliciesDir(home) : join(cwd, ".failproofai", "policies");
      mkdirSync(dir, { recursive: true });
      const filePath = join(dir, filename);
      writeFileSync(filePath, content, "utf8");
      return filePath;
    },
  };
  return env;
}
