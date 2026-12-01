/**
 * The FailproofAI/policies pack, frozen as a test fixture.
 *
 * Policies no longer ship in this package, but the engine around them (the
 * evaluator, the two-tier Jev path, authority resolution, the audit) is still
 * this repo's, and its tests need real policies to drive it. They get the real
 * thing: `__tests__/fixtures/policy-pack/` is the pack's release bundle, built
 * from `main`'s policy source the day the source moved to the policies repo.
 * Nothing in `src/` reads it.
 *
 * Loaded through the same loader a pack install uses, then registered under the
 * bare-name keys the compiled builtins used (`failproofai/<name>`), so outputs
 * recorded before the move — the two-tier goldens — stay byte-identical.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { POLICY_CATALOG } from "../../src/hooks/policy-catalog";
import { normalizePolicyName, registerPolicy } from "../../src/hooks/policy-registry";
import type { BuiltinPolicyDefinition, PolicyCatalogEntry, PolicyFunction } from "../../src/hooks/policy-types";

export const POLICY_PACK_FIXTURE_DIR = resolve(__dirname, "../fixtures/policy-pack");
export const POLICY_PACK_FIXTURE_ENTRY = resolve(POLICY_PACK_FIXTURE_DIR, "failproofai-pack.mjs");

let loaded: BuiltinPolicyDefinition[] | null = null;

/** Every policy in the fixture pack, manifest metadata plus its function. Memoized. */
export async function loadPolicyPackFixture(): Promise<BuiltinPolicyDefinition[]> {
  if (loaded) return loaded;
  const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
  const manifest = JSON.parse(readFileSync(resolve(POLICY_PACK_FIXTURE_DIR, "failproofai-pack.json"), "utf8")) as {
    policies: PolicyCatalogEntry[];
  };
  const hooks = new Map((await loadCustomHooks(POLICY_PACK_FIXTURE_ENTRY, { strict: true })).map((h) => [h.name, h]));
  loaded = manifest.policies.map((entry) => {
    const hook = hooks.get(entry.name);
    if (!hook) throw new Error(`fixture pack declares ${entry.name} but does not register it`);
    return { ...entry, fn: hook.fn as PolicyFunction };
  });
  return loaded;
}

/** The loaded fixture; throws if `loadPolicyPackFixture()` has not been awaited. */
export function policyPackFixture(): BuiltinPolicyDefinition[] {
  if (!loaded) throw new Error("await loadPolicyPackFixture() first (e.g. in beforeAll)");
  return loaded;
}

/** One fixture policy by name. */
export function fixturePolicy(name: string): BuiltinPolicyDefinition {
  const policy = policyPackFixture().find((p) => p.name === name);
  if (!policy) throw new Error(`no fixture policy ${name}`);
  return policy;
}

/**
 * Register the named fixture policies the way the removed migration shim did:
 * flat or `failproofai/`-qualified names, under `failproofai/<name>`. Sync, so it
 * can stand in for a sync registration call inside a module mock.
 */
export async function registerFixturePolicies(names: readonly string[]): Promise<void> {
  await loadPolicyPackFixture();
  registerLoadedFixturePolicies(names);
}

export function registerLoadedFixturePolicies(names: readonly string[]): void {
  const wanted = new Set(names.map((n) => normalizePolicyName(n)));
  for (const policy of policyPackFixture()) {
    if (!wanted.has(normalizePolicyName(policy.name))) continue;
    registerPolicy(policy.name, policy.description, policy.fn, policy.match, 0, policy.params, {
      authority: policy.authority,
      reviewedBy: policy.reviewedBy,
    });
  }
}

/**
 * The removed migration shim, rebuilt for tests out of three module mocks.
 *
 * The handler used to call `registerBuiltinPolicies(paused ? [] : config.enabledPolicies)`.
 * It now registers only the guard. A test that drives the handler with policies
 * enabled through `policies-config.json` wires these in:
 *
 *   vi.mock("…/hooks-config", async (o) => (await import("…/policy-pack-fixture")).wrapHooksConfig(await o()));
 *   vi.mock("…/session-pause", async (o) => (await import("…/policy-pack-fixture")).wrapSessionPause(await o()));
 *   vi.mock("…/self-protection-guard", async (o) => (await import("…/policy-pack-fixture")).wrapGuard(await o()));
 *
 * and awaits `loadPolicyPackFixture()` in `beforeAll`. The first two record what
 * the handler read for the event; the third replays the old registration from
 * the fixture when the guard registers, which is the same point in the handler.
 */
export const fixtureShimState = { enabled: [] as string[], paused: false };

type HooksConfigModule = typeof import("../../src/hooks/hooks-config");
type SessionPauseModule = typeof import("../../src/hooks/session-pause");
type GuardModule = typeof import("../../src/hooks/self-protection-guard");

export function wrapHooksConfig(actual: HooksConfigModule): HooksConfigModule {
  return {
    ...actual,
    readMergedHooksConfig: ((...args: Parameters<HooksConfigModule["readMergedHooksConfig"]>) => {
      const config = actual.readMergedHooksConfig(...args);
      fixtureShimState.enabled = [...(config.enabledPolicies ?? [])];
      return config;
    }) as HooksConfigModule["readMergedHooksConfig"],
  };
}

export function wrapSessionPause(actual: SessionPauseModule): SessionPauseModule {
  return {
    ...actual,
    readActivePause: ((...args: Parameters<SessionPauseModule["readActivePause"]>) => {
      const pause = actual.readActivePause(...args);
      fixtureShimState.paused = Boolean(pause);
      return pause;
    }) as SessionPauseModule["readActivePause"],
  };
}

export function wrapGuard(actual: GuardModule, after?: () => void): GuardModule {
  return {
    ...actual,
    registerSelfProtectionGuard: () => {
      // In catalog order, guard included, exactly as the shim iterated: the
      // order is observable (`matchedPolicies`, which verdict a short-circuit
      // keeps), and the goldens recorded it.
      const enabled = fixtureShimState.paused ? [] : fixtureShimState.enabled;
      for (const entry of POLICY_CATALOG) {
        if (entry.alwaysOn) actual.registerSelfProtectionGuard();
        else registerLoadedFixturePolicies(enabled.filter((n) => normalizePolicyName(n) === normalizePolicyName(entry.name)));
      }
      after?.();
    },
  };
}
