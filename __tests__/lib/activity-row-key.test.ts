import { describe, expect, it } from "vitest";
import { activityRowKeys } from "@/lib/activity-row-key";

const entry = (overrides = {}) => ({
  timestamp: 1000,
  sessionId: "s1",
  eventType: "PreToolUse",
  toolName: "Read",
  policyName: null,
  decision: "allow" as const,
  durationMs: 5,
  ...overrides,
});

describe("activityRowKeys", () => {
  it("gives every row its own key, including identical events", () => {
    const keys = activityRowKeys([entry(), entry(), entry({ timestamp: 2000 })]);
    expect(new Set(keys).size).toBe(3);
  });

  it("keeps existing keys when a new event arrives at the top", () => {
    const old = [entry({ timestamp: 2000 }), entry()];
    expect(activityRowKeys([entry({ timestamp: 3000 }), ...old]).slice(1)).toEqual(activityRowKeys(old));
  });

  it("keeps existing keys when the new event is identical to one on screen", () => {
    const old = [entry(), entry()];
    expect(activityRowKeys([entry(), ...old]).slice(1)).toEqual(activityRowKeys(old));
  });
});
