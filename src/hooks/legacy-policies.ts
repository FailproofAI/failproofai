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
import { hasInstalledRegexPacks, readInstalledPacks } from "./pack-manifest";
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
 * The names in `names` the pack can take: bare (`failproofai/x` → `x`),
 * deduplicated, and only ones the pack carries. Every path that hands names to
 * the pack goes through this, so a prefixed or stale name cannot fail an install
 * (the pack's `only` refuses a name it does not have) and is treated the same way
 * on every retry: dropped.
 */
export function packSelectableNames(names: readonly string[]): string[] {
  return [...new Set(names.map(bareLegacyName))].filter((name) => PACK_POLICY_NAMES.has(name));
}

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
  const known = packSelectableNames(enabledPolicies);
  if (known.length === 0) return [];
  if (hasInstalledRegexPacks()) return [];
  return known;
}

/** What the status and policies screens report, and why those names are unenforced. */
export interface UnenforcedHere {
  names: string[];
  /** `no-pack`: nothing installed at all. `not-in-pack`: a pack is installed, and
   *  this project's config names policies it does not take. */
  reason: "no-pack" | "not-in-pack";
}

/**
 * For the screens that know the project (`config --status`, `policies`).
 *
 * With no pack installed, every known enabled name is unenforced. With one, the
 * user-level `enabledPolicies` is a leftover (the selection lives in the pack's
 * record), but a name enabled in THIS project's config was never carried into
 * the per-user pack — carrying it would enforce one project's choice everywhere —
 * so any such name no installed pack takes is reported, never enabled.
 */
export function unenforcedHere(mergedEnabled: readonly string[], projectEnabled: readonly string[]): UnenforcedHere {
  const noPack = unenforcedLegacyPolicies(mergedEnabled);
  if (noPack.length > 0) return { names: noPack, reason: "no-pack" };
  const projectNames = packSelectableNames(projectEnabled);
  if (projectNames.length === 0 || !hasInstalledRegexPacks()) return { names: [], reason: "no-pack" };
  const taken = new Set<string>();
  try {
    for (const pack of readInstalledPacks().packs) {
      if (pack.effect === "observe") continue;
      for (const name of pack.enabled ?? pack.policies.map((p) => p.name)) taken.add(name);
    }
  } catch {
    // An unreadable manifest enforces nothing; say nothing rather than guess.
    return { names: [], reason: "not-in-pack" };
  }
  return { names: projectNames.filter((name) => !taken.has(name)), reason: "not-in-pack" };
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
