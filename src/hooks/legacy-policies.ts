/**
 * Machines that enabled policies before policies left the npm package.
 *
 * Until 1.0.18 the CLI compiled every builtin policy in and enforced whatever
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
import { POLICY_CATALOG } from "./policy-catalog";
import { ALWAYS_ON_POLICY_NAMES } from "./self-protection-guard";

/** Bare policy name: `enabledPolicies` accepts `failproofai/<name>` too. */
export function bareLegacyName(name: string): string {
  return name.startsWith("failproofai/") ? name.slice("failproofai/".length) : name;
}

/** Names the pack carries: every catalog entry but the always-on guard. */
const PACK_POLICY_NAMES: ReadonlySet<string> = new Set(
  POLICY_CATALOG.filter((entry) => !ALWAYS_ON_POLICY_NAMES.has(entry.name)).map((entry) => entry.name),
);

/**
 * Bare names from `enabledPolicies` that the pack would enforce and that no
 * installed pack does. Empty once any pack with regex policies is installed:
 * from then on the selection lives in that pack's record (`installed.json`), and
 * `enabledPolicies` is a leftover. A Jev-only pack does not count, for the same
 * reason it never retired the shim: it replaces none of these.
 *
 * Only names the pack knows. A typo or a stale name was enforced by nothing
 * before policies moved either, and counting it would leave a warning that
 * `failproofai update` (which installs only real names) can never clear.
 */
export function unenforcedLegacyPolicies(enabledPolicies: readonly string[]): string[] {
  if (enabledPolicies.length === 0) return [];
  const known = [...new Set(enabledPolicies.map(bareLegacyName))].filter((name) => PACK_POLICY_NAMES.has(name));
  if (known.length === 0) return [];
  if (hasInstalledRegexPacks()) return [];
  return known;
}

/**
 * One line, for the hook log. `update` carries the selection a USER enabled into
 * the pack it installs; a pack is per user, so names enabled only in a project's
 * config are not carried — that would enforce one project's choice everywhere —
 * and the line says how to turn those on instead.
 */
export function legacyUnenforcedMessage(count: number): string {
  const noun = count === 1 ? "policy is" : "policies are";
  return (
    `${count} enabled ${noun} not enforced: policies now ship as a pack and none is installed. ` +
    "`failproofai update` installs it with the ones enabled for your user; " +
    "for any enabled only in a project, run `failproofai policies add FailproofAI/policies` and choose them."
  );
}
