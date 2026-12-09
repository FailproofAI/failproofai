/**
 * The hook path's safety net for harness packs.
 *
 * Two guards, both registered outside the user's enabled set because the
 * policies they protect are exactly the ones that cannot see the problem:
 *
 *  - UNAVAILABLE: the pack has a record under `records/` and cannot be
 *    loaded, or its adapter threw on this call. Its tool calls are denied and
 *    its prompts get an instruct (a deny there locks the user out of their own
 *    agent, the one thing that stops them fixing it). Scoped to that harness:
 *    no other agent on the machine is touched (decision D7).
 *  - PATH: a file tool call reached failproofai with no path to check. See
 *    `callLacksPath`.
 *
 * Priority 1, above builtins and custom policies, so a deny is credited to the
 * guard and not to whichever surviving policy happened to fire first.
 */
import { registerPolicy } from "../policy-registry";
import type { PolicyResult } from "../policy-types";
import { HOOK_EVENT_TYPES, type HookEventType } from "../types";
import type { HarnessAdapter, HarnessManifest } from "./manifest";
import { PATH_TOOLS } from "./normalize";
import type { ResolvedHarness } from "./runtime";
import { hookLogWarn } from "../hook-logger";

export const HARNESS_UNAVAILABLE_GUARD_NAME = "failproofai/harness-unavailable";
export const HARNESS_PATH_GUARD_NAME = "failproofai/harness-file-path-required";

const CANONICAL = new Set<string>(HOOK_EVENT_TYPES);

/**
 * The canonical event for a call whose pack is broken: from the manifest's own
 * map when the record still has one, the raw name when it is already canonical,
 * else a tool call — so the deny has a shape rather than nothing being checked.
 */
export function brokenHarnessEvent(harness: ResolvedHarness, nativeEvent: string, release?: string): HookEventType {
  // A pack whose adapter failed still has a validated event map: a prompt it
  // maps stays a prompt, so it is instructed rather than denied.
  // While an update is pending, the releases it replaces map events too: a
  // prompt only an older release names is still a prompt.
  // A broken one carries the event maps that survived: its manifests', or,
  // when the record itself is unreadable, the sidecar's.
  // A hook naming a release is classified by THAT release's map first: its
  // adapter failing must not turn its tool call into the current release's prompt.
  const hinted = !release
    ? undefined
    : harness.kind === "broken"
      ? harness.releases?.[release]?.events
      : release === harness.record.version
        ? harness.manifest.events
        : (harness.previous.find((p) => p.version === release)?.manifest.events ??
          (harness.record.releaseHistory?.[release]?.events as HarnessManifest["events"] | undefined));
  // A hook naming a release nothing remembers is NOT classified by the
  // current release: it may call a tool event what the current one calls a
  // prompt. Its native name decides if canonical, else it is a tool call.
  const unknownRelease = Boolean(release) && !hinted;
  const maps = unknownRelease
    ? []
    : harness.kind === "ok"
      ? [hinted, harness.manifest.events, ...harness.previous.map((p) => p.manifest.events)]
      : [hinted, harness.events];
  for (const events of maps) {
    if (events && Object.prototype.hasOwnProperty.call(events, nativeEvent)) return events[nativeEvent];
  }
  if (CANONICAL.has(nativeEvent)) return nativeEvent as HookEventType;
  return "PreToolUse";
}

export function harnessUnavailableReason(id: string, problem: string): string {
  return `support for ${id} could not load (${problem}); run failproofai update`;
}

export function registerHarnessUnavailableGuard(id: string, problem: string, event: HookEventType): void {
  const reason = harnessUnavailableReason(id, problem);
  registerPolicy(
    HARNESS_UNAVAILABLE_GUARD_NAME,
    "A harness pack this machine has installed could not be loaded",
    async (): Promise<PolicyResult> =>
      event === "UserPromptSubmit" ? { decision: "instruct", reason } : { decision: "deny", reason },
    { events: ["PreToolUse", "PermissionRequest", "UserPromptSubmit"] },
    1,
  );
}

export function registerHarnessPathGuard(id: string): void {
  registerPolicy(
    HARNESS_PATH_GUARD_NAME,
    "Refuse a harness pack's file tool call with no file path failproofai can check",
    async (ctx): Promise<PolicyResult> => ({
      decision: "deny",
      reason:
        `failproofai could not find a file path in this ${ctx.toolName ?? "file"} call, so it cannot check it against your policies. ` +
        `The ${id} harness may have changed its tool arguments; run failproofai update`,
    }),
    { events: ["PreToolUse", "PermissionRequest"], toolNames: [...PATH_TOOLS] },
    1,
  );
}

/**
 * Let a pack's adapter reshape the answer. A throw or a malformed result keeps
 * the original answer and reports why in `failed`: the caller turns a failed
 * encode of anything but a deny into the unavailable guard's verdict, since an
 * adapter that cannot answer must not let the call through.
 */
export function encodeWithAdapter(
  adapter: HarnessAdapter,
  answer: { exitCode: number; stdout: string; stderr: string },
  call: {
    event: HookEventType;
    nativeEvent: string;
    decision: "allow" | "deny" | "instruct";
    reason: string | null;
    policyNames: string[];
  },
  id: string,
): { answer: { exitCode: number; stdout: string; stderr: string }; failed: string | null } {
  try {
    const out = adapter.encode?.({ ...call, answer: { ...answer } });
    if (out === undefined) return { answer, failed: null };
    if (
      !out || typeof out !== "object" ||
      typeof out.exitCode !== "number" || !Number.isInteger(out.exitCode) ||
      typeof out.stdout !== "string" || typeof out.stderr !== "string"
    ) {
      hookLogWarn(`harness ${id}: adapter encode() returned no answer`);
      return { answer, failed: "adapter encode() returned no answer" };
    }
    return { answer: { exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr }, failed: null };
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)) || "adapter encode() failed";
    hookLogWarn(`harness ${id}: adapter encode() threw (${msg})`);
    return { answer, failed: `adapter encode() threw: ${msg}` };
  }
}

/** What the unavailable guard decides for an event, or null when it lets the event through. */
export function unavailableDecision(event: HookEventType): "deny" | "instruct" | null {
  if (event === "UserPromptSubmit") return "instruct";
  if (event === "PreToolUse" || event === "PermissionRequest") return "deny";
  return null;
}
