/**
 * The hook path's safety net for harness packs.
 *
 * Two guards, both registered outside the user's enabled set because the
 * policies they protect are exactly the ones that cannot see the problem:
 *
 *  - UNAVAILABLE: the pack is declared in `installed.json` and cannot be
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
import type { HarnessAdapter } from "./manifest";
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
export function brokenHarnessEvent(harness: ResolvedHarness, nativeEvent: string): HookEventType {
  if (harness.kind === "ok") {
    const mapped = harness.manifest.events[nativeEvent];
    if (mapped) return mapped;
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

/** Let a pack's adapter reshape the answer. A throw or a malformed result keeps the original. */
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
): { exitCode: number; stdout: string; stderr: string } {
  try {
    const out = adapter.encode?.({ ...call, answer: { ...answer } });
    if (out === undefined) return answer;
    if (
      !out || typeof out !== "object" ||
      typeof out.exitCode !== "number" || !Number.isInteger(out.exitCode) ||
      typeof out.stdout !== "string" || typeof out.stderr !== "string"
    ) {
      hookLogWarn(`harness ${id}: adapter encode() returned no answer; kept the ${call.decision} as produced`);
      return answer;
    }
    return { exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr };
  } catch (err) {
    hookLogWarn(`harness ${id}: adapter encode() threw (${err instanceof Error ? err.message : String(err)}); kept the ${call.decision} as produced`);
    return answer;
  }
}
