import type { HookActivityEntry } from "@/src/hooks/hook-activity-store";

type KeyFields = Pick<
  HookActivityEntry,
  "timestamp" | "sessionId" | "eventType" | "toolName" | "toolCallId" | "policyName" | "decision" | "durationMs"
>;

/**
 * One React key per activity row, taken from the event and never from its
 * position: a key with the index in it changes for every row each time a new
 * event arrives, so React rebuilds them all and the focused control is lost.
 *
 * Identical events are numbered from the oldest (last) row up, so a new one at
 * the top does not renumber those already on screen.
 */
export function activityRowKeys(items: readonly KeyFields[]): string[] {
  const seen = new Map<string, number>();
  const keys: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const { timestamp, sessionId, eventType, toolName, toolCallId, policyName, decision, durationMs } = items[i];
    const base = JSON.stringify([timestamp, sessionId, eventType, toolName, toolCallId, policyName, decision, durationMs]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    keys[i] = `${base}#${n}`;
  }
  return keys;
}
