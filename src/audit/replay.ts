/**
 * Replay engine — turns a NormalizedToolEvent into one (or two) synthetic hook
 * payloads, runs them through the existing `evaluatePolicies` function, and
 * returns the policy decisions.
 *
 * Why two events: builtin sanitize-* policies match on PostToolUse and inspect
 * the tool result text. PreToolUse alone misses them. Per event we synthesize:
 *   1. PreToolUse  — { tool_name, tool_input }
 *   2. PostToolUse — { tool_name, tool_input, tool_response } (only when the
 *                     transcript captured a tool_result)
 *
 * Workflow policies (`require-*-before-stop`) match only on `Stop` and
 * execSync against live git, so they never fire on PreToolUse/PostToolUse
 * replay — no explicit skip needed.
 */
import type { EvaluationResult } from "../hooks/policy-evaluator";
import { evaluatePolicies } from "../hooks/policy-evaluator";
import { loadCustomHooks } from "../hooks/custom-hooks-loader";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import {
  CORE_SOURCE,
  PACK_CHECKSUMS_ASSET,
  PACK_ENTRY_ASSET,
  PACK_MANIFEST_ASSET,
  digestFor,
  fetchPinnedPackArtifact,
  type PinnedPackArtifact,
} from "../hooks/pack-store";
import { registerSelfProtectionGuard } from "../hooks/self-protection-guard";
import {
  clearPolicies,
  getAllPolicies,
  normalizePolicyName,
  registerPolicy,
  setAllPolicies,
} from "../hooks/policy-registry";
import type { RegisteredPolicy } from "../hooks/policy-types";
import { isTier1Id } from "../hooks/harness-pack/manifest";
import type { SessionMetadata } from "../hooks/types";
import type { NormalizedToolEvent } from "./types";

/** Policies the audit skips on purpose. `warn-repeated-tool-calls` mutates a
 *  per-session sidecar file on every evaluation, which would pollute the
 *  user's real transcript directory during a replay (and inflate counts
 *  because the replay always re-traverses the full session). */
const SKIP_POLICIES = new Set(
  ["warn-repeated-tool-calls"].map((n) => normalizePolicyName(n)),
);

let initialized = false;
/** Snapshot of the registry taken at `initReplay()`. Restored by
 *  `restoreReplay()` so embedding `runAudit()` in a long-running process
 *  (e.g. the Next.js dashboard) doesn't wipe any prior policy registrations. */
let savedSnapshot: RegisteredPolicy[] | null = null;

/**
 * The one release of the `FailproofAI/policies` pack every audit replays.
 *
 * Pinned, not "latest" and not whatever this machine installed: an audit is a
 * fixed yardstick, and one that changed shape with whatever pack a machine
 * happened to have — or with every new release — could not be compared against
 * its own history. Move it deliberately, in its own change, and the engine key
 * in `cache.ts` moves with it (it folds in the artifact digest).
 *
 * The default baseline, not a universal one: `FAILPROOFAI_AUDIT_POLICY_PACK_DIR`
 * replays whatever release that directory holds (a mirror, or the test
 * fixture). The engine key still follows the artifact actually loaded, and the
 * result reports its version (`policyPack`), so such a run never shares cache
 * entries or a version label with the pinned one.
 */
export const AUDIT_POLICY_PACK = { source: CORE_SOURCE, tag: "2.1.0" } as const;

/** What `initReplay` loaded: the pinned pack, or why it could not. */
export type ReplayPack =
  | { kind: "loaded"; version: string; digest: string }
  | { kind: "unavailable"; reason: string };

let replayPack: ReplayPack | null = null;

/** The pack the last `initReplay` replays, for the engine key and the report. */
export function currentReplayPack(): ReplayPack | null {
  return replayPack;
}

/**
 * A pack directory holding the three release assets, read instead of fetching
 * when `FAILPROOFAI_AUDIT_POLICY_PACK_DIR` names one — for air-gapped machines
 * with a mirrored release, and for the test suites (which must never reach
 * github.com). Verified against its own `SHA256SUMS` exactly as a download is.
 */
function readLocalPinnedPack(dir: string): PinnedPackArtifact {
  const root = resolvePath(dir);
  const sums = readFileSync(resolvePath(root, PACK_CHECKSUMS_ASSET), "utf8");
  const manifestBytes = readFileSync(resolvePath(root, PACK_MANIFEST_ASSET));
  const path = resolvePath(root, PACK_ENTRY_ASSET);
  const artifact = readFileSync(path);
  const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
  if (digestFor(sums, PACK_MANIFEST_ASSET) !== sha(manifestBytes)) {
    throw new Error(`${PACK_MANIFEST_ASSET} in ${root} failed integrity verification`);
  }
  const digest = sha(artifact);
  if (digestFor(sums, PACK_ENTRY_ASSET) !== digest) {
    throw new Error(`${PACK_ENTRY_ASSET} in ${root} failed integrity verification`);
  }
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as { version?: unknown; policies?: unknown };
  if (typeof manifest.version !== "string" || !Array.isArray(manifest.policies)) {
    throw new Error(`${PACK_MANIFEST_ASSET} in ${root} is not a pack manifest`);
  }
  return { path, digest, version: manifest.version, policies: manifest.policies as PinnedPackArtifact["policies"] };
}

function defaultFetchPinned(source: string, tag: string): Promise<PinnedPackArtifact> {
  const local = process.env.FAILPROOFAI_AUDIT_POLICY_PACK_DIR;
  if (local) return Promise.resolve().then(() => readLocalPinnedPack(local));
  return fetchPinnedPackArtifact(source, tag);
}

/** Injected by tests; the real one fetches (once, then from disk). */
let fetchPinned: (source: string, tag: string) => Promise<PinnedPackArtifact> = defaultFetchPinned;
export function setPinnedPackFetcherForTest(
  fetcher: ((source: string, tag: string) => Promise<PinnedPackArtifact>) | null,
): void {
  fetchPinned = fetcher ?? defaultFetchPinned;
}

/**
 * Register every policy of the pinned pack (regardless of user config) plus the
 * compiled-in self-protection guard, so the replay shows what *could* be
 * caught, not just what is currently enabled. Called once per `runAudit`
 * invocation. Snapshots the existing registry so `restoreReplay()` can put it
 * back.
 *
 * Policies left the npm package, so the pack is fetched — once, then answered
 * from the content-addressed store with no network. When it cannot be had the
 * audit still runs, on the guard and the audit-only detectors, and says so: a
 * report that silently scored against nothing would read as a clean machine.
 */
export async function initReplay(): Promise<void> {
  if (initialized) return;
  savedSnapshot = getAllPolicies();
  clearPolicies();
  registerSelfProtectionGuard();
  try {
    const pinned = await fetchPinned(AUDIT_POLICY_PACK.source, AUDIT_POLICY_PACK.tag);
    const hooks = new Map((await loadCustomHooks(pinned.path, { strict: true })).map((h) => [h.name, h]));
    for (const entry of pinned.policies) {
      if (SKIP_POLICIES.has(normalizePolicyName(entry.name))) continue;
      const hook = hooks.get(entry.name);
      // The store verified the manifest and artifact agree at install time; a
      // name with no function here is skipped rather than registered as a
      // policy that throws on every event.
      if (!hook) continue;
      // Registered under the bare-name key the compiled builtins used
      // (`failproofai/<name>`), so findings, hints and the cache read the same
      // names they always have.
      registerPolicy(normalizePolicyName(entry.name), entry.description, hook.fn, entry.match, 0, entry.params, {
        authority: entry.authority,
        reviewedBy: entry.reviewedBy,
      });
    }
    replayPack = { kind: "loaded", version: pinned.version, digest: pinned.digest };
  } catch (err) {
    replayPack = { kind: "unavailable", reason: err instanceof Error ? err.message : String(err) };
  }
  initialized = true;
}

/** Restore the registry to whatever was there before `initReplay()`. Safe to
 *  call when not initialized (no-op). Always paired with `initReplay()` in a
 *  try/finally inside `runAudit()`. */
export function restoreReplay(): void {
  if (!initialized) return;
  if (savedSnapshot !== null) {
    setAllPolicies(savedSnapshot);
    savedSnapshot = null;
  }
  initialized = false;
}

/** Reset for tests / repeated audits in the same process. Drops the snapshot
 *  too — tests usually start with an empty registry and want it back. */
export function resetReplay(): void {
  initialized = false;
  savedSnapshot = null;
  replayPack = null;
  clearPolicies();
}

export interface ReplayHit {
  policyName: string;
  decision: "deny" | "instruct" | "allow";
  reason: string | null;
  eventType: "PreToolUse" | "PostToolUse";
}

/** Replay one normalized tool event through every registered policy. Returns
 *  one ReplayHit per non-allow decision (deny + instruct). Allow-with-reason
 *  is reported too, so sanitize policies that emit informational notes still
 *  surface in the audit. */
export async function replayEvent(event: NormalizedToolEvent): Promise<ReplayHit[]> {
  if (!initialized) await initReplay();

  const session: SessionMetadata = {
    sessionId: event.sessionId,
    transcriptPath: event.transcriptPath,
    cwd: event.cwd,
    // A harness pack's id goes in `harness`; `cli` is a tier-1 protocol only.
    ...(isTier1Id(event.cli) ? { cli: event.cli } : { harness: event.cli }),
  };

  const baseToolPayload: Record<string, unknown> = {
    tool_name: event.toolName,
    tool_input: event.toolInput,
    session_id: event.sessionId,
    cwd: event.cwd,
    transcript_path: event.transcriptPath,
  };

  const out: ReplayHit[] = [];

  // PreToolUse
  const pre = await evaluatePolicies("PreToolUse", baseToolPayload, session);
  collectHits(pre, "PreToolUse", out);

  // PostToolUse — only if the transcript captured a tool result.
  if (event.toolResultText !== undefined) {
    const postPayload = { ...baseToolPayload, tool_response: event.toolResultText };
    const post = await evaluatePolicies("PostToolUse", postPayload, session);
    collectHits(post, "PostToolUse", out);
  }

  return out;
}

function collectHits(
  result: EvaluationResult,
  eventType: "PreToolUse" | "PostToolUse",
  out: ReplayHit[],
): void {
  // `policyNames` is set when multiple policies fired (sanitize stack);
  // otherwise fall back to `policyName`.
  const names = result.policyNames && result.policyNames.length > 0
    ? result.policyNames
    : result.policyName
      ? [result.policyName]
      : [];
  for (const name of names) {
    // The aggregate `decision` reflects the most severe firing, but the audit
    // wants per-policy counts. We re-tag each name with the aggregate decision
    // for now — accurate enough for the table; a future audit-detail mode can
    // re-evaluate per-policy if precision becomes important.
    out.push({
      policyName: name,
      decision: result.decision,
      reason: result.reason,
      eventType,
    });
  }
}
