/**
 * `failproofai update`'s step for machines that enabled policies before policies
 * left the npm package: install the `FailproofAI/policies` pack, carrying the
 * selection over from `enabledPolicies`.
 *
 * Why here and not in the layout migration: `resetHome` is synchronous and must
 * finish without the network (see `fp-reset.ts`). This step is async, runs after
 * it, and is allowed to fail — loudly, with the command that finishes the job,
 * and with a non-zero exit. A machine that cannot reach GitHub is told it is
 * unprotected rather than left to find out.
 */
import { readHooksConfig } from "./hooks-config";
import { unenforcedLegacyPolicies } from "./legacy-policies";

export interface CorePackMigrationDeps {
  /** The user-scope `enabledPolicies`. */
  enabledPolicies: () => readonly string[];
  /** Install the core pack with exactly these policies switched on. */
  addCorePack: (only: string[]) => Promise<{ version: string }>;
}

export interface CorePackMigrationResult {
  status: "not-needed" | "installed" | "failed";
  /** Report lines, empty when nothing needed doing. */
  lines: string[];
}

const defaultDeps: CorePackMigrationDeps = {
  enabledPolicies: () => readHooksConfig().enabledPolicies ?? [],
  addCorePack: async (only) => {
    const { addPack, CORE_SOURCE } = await import("./pack-store");
    const result = await addPack(CORE_SOURCE, { only });
    return { version: result.version };
  },
};

export async function installCorePackIfMissing(
  deps: CorePackMigrationDeps = defaultDeps,
): Promise<CorePackMigrationResult> {
  // Bare names the pack knows, deduplicated. `unenforcedLegacyPolicies` drops
  // typos and stale names: one must not fail the whole install and leave the
  // machine with nothing.
  const names = unenforcedLegacyPolicies(deps.enabledPolicies());
  if (names.length === 0) return { status: "not-needed", lines: [] };
  try {
    const { version } = await deps.addCorePack(names);
    return {
      status: "installed",
      lines: [`Installed FailproofAI/policies@${version} with your ${names.length} enabled policies.`],
    };
  } catch (err) {
    return {
      status: "failed",
      lines: [
        `✕ Your ${names.length} enabled policies are NOT enforced: the policy pack could not be installed ` +
          `(${err instanceof Error ? err.message : String(err)}).`,
        // Not `policies add`: that takes the pack's defaults, while running
        // update again carries this exact selection.
        "  Once you are online, run `failproofai update` again: it installs the pack with this selection.",
      ],
    };
  }
}
