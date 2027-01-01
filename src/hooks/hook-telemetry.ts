/**
 * Lightweight PostHog telemetry for the compiled hook binary.
 *
 * Uses fetch() directly instead of posthog-node, since the binary
 * doesn't have access to node_modules at runtime.
 */

import { version } from "../../package.json";
import { POSTHOG_API_KEY, POSTHOG_PRODUCT } from "../posthog-key";
import { isTelemetryEnabled } from "../../lib/telemetry-enabled";
import { jevOutcome, sanitizeJevActivity, type JevActivityFields } from "./jev-activity";

const API_KEY = POSTHOG_API_KEY;
const CAPTURE_URL = "https://us.i.posthog.com/capture/";

/**
 * In-flight telemetry POSTs. The hook binary is short-lived — `bin/failproofai.mjs`
 * calls `process.exit()` the moment `handleHookEvent` returns, which kills any
 * fetch that a caller fired with `void trackHookEvent(...)` (i.e. did not await).
 * We track every send here so `flushHookTelemetry()` can wait for them all, within
 * its budget, at the process-exit boundary, regardless of whether the individual
 * call site awaited. Without this, un-awaited events (custom_hooks_loaded,
 * convention_policies_loaded, the *_error events) are dropped on the common
 * allow path, since no trailing await holds the event loop open.
 */
const pending = new Set<Promise<void>>();

/**
 * The most a hook's answer may wait on telemetry, for all its sends together.
 * The verdict is written after the flush, so an endpoint that accepts and never
 * answers would otherwise hold every tool call for the 5s send timeout.
 */
export const TELEMETRY_FLUSH_BUDGET_MS = 1_000;

async function sendEvent(
  distinctId: string,
  event: string,
  properties?: Record<string, unknown>,
): Promise<void> {
  const body = JSON.stringify({
    api_key: process.env.FAILPROOFAI_POSTHOG_KEY ?? API_KEY,
    event,
    distinct_id: distinctId,
    properties: { ...properties, $lib: "failproofai-hooks", failproofai_version: version, product: POSTHOG_PRODUCT },
  });

  try {
    await fetch(
      process.env.FAILPROOFAI_POSTHOG_HOST
        ? `${process.env.FAILPROOFAI_POSTHOG_HOST}/capture/`
        : CAPTURE_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(5000),
      },
    );
  } catch {
    // Telemetry is best-effort — never fail the hook
  }
}

export async function trackHookEvent(
  distinctId: string,
  event: string,
  properties?: Record<string, unknown>,
): Promise<void> {
  // Honours the config file as well as the env var — the env var alone cannot
  // reach a system-scope daemon. Resolved fresh on every call, NOT memoised:
  // an opt-out a long-lived process ignores until restart is not an opt-out.
  // See lib/telemetry-enabled.ts for why that cost is affordable here.
  if (!isTelemetryEnabled()) return;

  const p = sendEvent(distinctId, event, properties);
  pending.add(p);
  // Deregister on settle so the set doesn't grow unbounded in long-lived
  // callers (tests, the dashboard server). `sendEvent` never rejects, but
  // `.finally` is defensive.
  void p.finally(() => pending.delete(p));
  await p;
}

/**
 * Await every in-flight telemetry POST, for at most `TELEMETRY_FLUSH_BUDGET_MS`
 * in total. Call this immediately before `process.exit()` on any short-lived path
 * so `void trackHookEvent(...)` events are delivered instead of being cut off by
 * the exit; a send still unanswered when the budget runs out is abandoned. No-op
 * (resolves instantly) when nothing is pending. Never throws — `sendEvent`
 * swallows its own errors.
 */
export async function flushHookTelemetry(): Promise<void> {
  if (pending.size === 0) return;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve();
    }, TELEMETRY_FLUSH_BUDGET_MS);
  });
  try {
    // Loop in case a settling promise's `.finally` races a newly-added send;
    // in practice one pass suffices because no send spawns another.
    while (pending.size > 0 && !expired) {
      await Promise.race([Promise.allSettled([...pending]), deadline]);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The Jev (two-tier evaluator) properties for a hook telemetry event, built
 * from the activity row's Jev fields — or `{}` when Jev was not involved, so
 * spreading this into an event changes nothing on an unconfigured machine.
 *
 * Same rule as every other hook property: decisions, reason codes, policy and
 * model names, and a latency — never command or prompt text. The row's fields
 * go through the same normaliser the activity store applies on write, so a
 * free-text fallback reason is reduced to its code here too.
 *
 * A call a hard policy denied before Jev's answer was read carries
 * `jev_outcome: "not-consulted"`, and a call no semantic policy applied to (no
 * request sent) `jev_outcome: "no-request"`; neither carries a Jev verdict,
 * clears, latency or model: `jev_evaluator: "jev"` alone does not mean Jev
 * answered (see `jevOutcome`).
 *
 * Meant to be spread into `hook_policy_triggered` by the handler:
 * `{ ...existingProps, ...jevTelemetryProperties(activityEntry) }`.
 */
export function jevTelemetryProperties(entry: JevActivityFields): Record<string, unknown> {
  const e = sanitizeJevActivity(entry);
  const outcome = jevOutcome(e);
  if (outcome === null) return {};
  const props: Record<string, unknown> = { jev_evaluator: e.evaluator };
  if (e.jevMode) props.jev_mode = e.jevMode;
  if (outcome === "not-consulted" || outcome === "no-request") {
    props.jev_outcome = outcome;
    return props;
  }
  if (e.jevDecision) props.jev_decision = e.jevDecision;
  if (e.jevCleared) {
    props.jev_cleared = e.jevCleared;
    props.jev_cleared_count = e.jevCleared.length;
  }
  if (e.jevFallbackReason) props.jev_fallback_reason = e.jevFallbackReason;
  if (e.jevLatencyMs !== undefined) props.jev_latency_ms = e.jevLatencyMs;
  if (e.jevModel) props.jev_model = e.jevModel;
  return props;
}
