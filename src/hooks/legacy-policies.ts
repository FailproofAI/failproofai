/**
 * Machines that enabled policies before policies left the npm package.
 *
 * Until 1.0.15 the CLI compiled every builtin policy in and enforced whatever
 * `enabledPolicies` named, even with no pack installed (the "migration shim").
 * The policies now ship only in the `FailproofAI/policies` pack. A machine that
 * upgraded from such a build still has those names in `enabledPolicies`, and
 * until a pack is installed nothing enforces them.
 *
 * This module answers one question on the hook path: which of those names are
 * enabled but enforced by nothing? It reads local files only — never the
 * network — so it is safe to call on every hook. `core-pack-migration.ts` is the
 * half that fixes it, from `failproofai update`.
 */
import { hasInstalledRegexPacks } from "./pack-manifest";
import { ALWAYS_ON_POLICY_NAMES } from "./self-protection-guard";

/** Bare policy name: `enabledPolicies` accepts `failproofai/<name>` too. */
function bareName(name: string): string {
  return name.startsWith("failproofai/") ? name.slice("failproofai/".length) : name;
}

/** The always-on guard is enforced by this build whatever is installed. */
function isAlwaysOn(name: string): boolean {
  return ALWAYS_ON_POLICY_NAMES.has(bareName(name));
}

/**
 * Names from `enabledPolicies` that no installed pack enforces. Empty once any
 * pack with regex policies is installed: from then on the selection lives in
 * that pack's record (`installed.json`), and `enabledPolicies` is a leftover.
 * A Jev-only pack does not count, for the same reason it never retired the shim:
 * it replaces none of these.
 */
export function unenforcedLegacyPolicies(enabledPolicies: readonly string[]): string[] {
  if (enabledPolicies.length === 0) return [];
  if (hasInstalledRegexPacks()) return [];
  return enabledPolicies.filter((name) => !isAlwaysOn(name));
}

/** One line, for the hook log and `config --status`. */
export function legacyUnenforcedMessage(count: number): string {
  const noun = count === 1 ? "policy is" : "policies are";
  return (
    `${count} enabled ${noun} not enforced: policies now ship as a pack and none is installed. ` +
    "Run `failproofai update` (or `failproofai policies add FailproofAI/policies`)."
  );
}
