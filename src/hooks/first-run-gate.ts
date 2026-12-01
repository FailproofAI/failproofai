/**
 * Whether a given `failproofai` invocation may be interrupted by the
 * first-run wizard.
 *
 * Deliberately has NO imports. It is consulted from `bin/failproofai.mjs`,
 * which keeps its module graph small so the `--hook` fast path (one process
 * per tool call) does not pay for loading the world; and it lives outside that
 * file so it can be unit-tested without executing the CLI's top-level body.
 *
 * This decides only the SHAPE of the command. Whether the machine is actually
 * unconfigured, whether there is a TTY, and whether we are running under sudo
 * are decided later, in `maybeFirstRunConfigure`.
 */

/**
 * Subcommands that must never be interrupted by onboarding.
 *
 * The first three are configuration actions in their own right: `config` IS the
 * wizard, and `policies` / `policy` are the non-interactive way to do setup.
 * Putting a wizard in front of them would override an intent the user just
 * stated, and would hang any script that calls them.
 *
 * `uninstall` is here for the sharper version of the same reason: it states the
 * exact OPPOSITE intent. Offering to set this machine up, on the way to tearing
 * it down, would install hooks and a root-owned systemd unit seconds before the
 * command removes them — and on a machine that had drifted to unconfigured
 * (a cleared flag, a reset home), that is the difference between a clean
 * uninstall and one that leaves behind more than it found.
 */
export const FIRST_RUN_EXEMPT_SUBCOMMANDS: readonly string[] = [
  "config",
  "policies",
  "policy",
  "uninstall",
  // Same reason: a backfill is an explicit instruction about an already-set-up
  // machine, and interrupting it to offer setup answers a question nobody asked.
  "backfill",
  // `jev setup` is configuration in its own right, and `jev status` / `test` /
  // `remove` inspect or undo it. It is also the command most likely to be
  // scripted with a key on stdin — a wizard in front of it would read that key
  // as the answer to its first question.
  "jev",
];

export function shouldOfferFirstRun(args: readonly string[]): boolean {
  // "What is this / how do I use it" must never require setup first.
  if (args.includes("--help") || args.includes("-h")) return false;
  if (args.includes("--version") || args.includes("-v")) return false;
  // `--hook` never reaches this check (the entry point handles and exits
  // above), but a stray one here would mean an agent's tool call sitting at an
  // interactive prompt it cannot answer. Cheap to be explicit.
  if (args.includes("--hook")) return false;
  if (args.length > 0 && FIRST_RUN_EXEMPT_SUBCOMMANDS.includes(args[0])) return false;
  // failproofaid runs `self-report sync` itself, unattended, at startup and after
  // each settings change; there is no person to offer setup to. On a machine run
  // only as a collector (a container uploading an SDK's spool, never set up),
  // the hint went to the service log as "failproofai is not set up yet", which
  // reads like a fault in someone else's logs. A person typing `self-report
  // status` still gets it.
  if (args[0] === "self-report" && args[1] === "sync") return false;
  return true;
}
