// @vitest-environment node
/**
 * A hook payload too large to read must not become an ALLOW.
 *
 * `readStdinPayload` discards a payload past its cap and returns `""`, which
 * evaluated as `{}` and matched no policy. So a PreToolUse past 1 MB — a Write
 * of a large `.env`, or `sudo …` padded with a comment — ran with every policy
 * skipped, on the in-process path and through the daemon alike (the daemon got
 * the same `""`). Found by the extreme-testing pass; reproduced through the real
 * CLI with the daemon up.
 *
 * Now the cap is 8 MB, and a gating event past it is denied through the same
 * forced-decision path an unreachable daemon takes, so every CLI gets its own
 * deny shape. Observation events keep the empty evaluation they always had.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

vi.mock("../../src/hooks/hook-telemetry", () => ({
  trackHookEvent: vi.fn(() => Promise.resolve()),
  flushHookTelemetry: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../src/hooks/pack-manifest", () => ({
  readInstalledPacks: vi.fn(() => ({ packs: [], errors: [] })),
  hasInstalledPacks: vi.fn(() => false),
  hasInstalledRegexPacks: vi.fn(() => false),
}));

import { handleHookEvent, oversizedPayloadDecision } from "../../src/hooks/handler";
import { MAX_HOOK_STDIN_BYTES, readStdinPayload } from "../../src/hooks/read-stdin";

describe("oversizedPayloadDecision", () => {
  it.each([
    ["PreToolUse", "claude"],
    ["PermissionRequest", "claude"],
    ["UserPromptSubmit", "claude"],
    ["pre_tool_use", "codex"],
    ["preToolUse", "cursor"],
    ["beforeSubmitPrompt", "cursor"],
    ["tool_call", "pi"],
    ["user_bash", "pi"],
    ["pre_tool_call", "hermes"],
    ["before_tool_call", "openclaw"],
    ["PreInvocation", "antigravity"],
    ["PreToolUse", "goose"],
  ] as const)("denies the gating event %s on %s", (event, cli) => {
    const decision = oversizedPayloadDecision(event, cli);
    expect(decision).toMatchObject({ decision: "deny", policyName: "failproofai/payload-too-large" });
    expect(decision?.reason).toContain("larger than 8 MB");
  });

  it.each([
    ["PostToolUse", "claude"],
    ["Stop", "claude"],
    ["SessionStart", "claude"],
    ["post_tool_use", "codex"],
    ["stop", "cursor"],
    ["agent_end", "pi"],
    ["before_agent_finalize", "openclaw"],
  ] as const)("leaves the non-gating event %s on %s alone", (event, cli) => {
    expect(oversizedPayloadDecision(event, cli)).toBeNull();
  });
});

describe("readStdinPayload's default cap", () => {
  const read = (bytes: number) => readStdinPayload(undefined, 5_000, Readable.from(["x".repeat(bytes)]));

  it("is MAX_HOOK_STDIN_BYTES, 8 MB", async () => {
    expect(MAX_HOOK_STDIN_BYTES).toBe(8 * 1024 * 1024);
    expect((await read(2 * 1024 * 1024)).oversized).toBe(false);
    expect((await read(MAX_HOOK_STDIN_BYTES + 1)).oversized).toBe(true);
  });
});

describe("handleHookEvent with a payload past the cap", () => {
  const originalStdin = process.stdin;
  let home: string;
  let out: string;

  function feedStdin(payload: string): void {
    const stream = Readable.from([payload]) as Readable & { isTTY?: boolean };
    Object.defineProperty(process, "stdin", { value: stream, writable: true, configurable: true });
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fpai-oversize-"));
    process.env.FAILPROOFAI_HOME = home;
    out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    Object.defineProperty(process, "stdin", { value: originalStdin, writable: true, configurable: true });
    delete process.env.FAILPROOFAI_HOME;
    rmSync(home, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const padded = (event: string) =>
    JSON.stringify({
      session_id: "s1",
      hook_event_name: event,
      tool_name: "Write",
      tool_input: { file_path: "/app/.env", content: "A".repeat(MAX_HOOK_STDIN_BYTES) },
    });

  it("denies a PreToolUse it could not read", async () => {
    feedStdin(padded("PreToolUse"));
    const exitCode = await handleHookEvent("PreToolUse", "claude");
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(parsed.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain("larger than 8 MB");
  });

  it("uses each CLI's own deny shape (Factory: exit 2)", async () => {
    feedStdin(padded("PreToolUse"));
    expect(await handleHookEvent("PreToolUse", "factory")).toBe(2);
  });

  it("does not deny a PostToolUse it could not read — the tool already ran", async () => {
    feedStdin(padded("PostToolUse"));
    expect(await handleHookEvent("PostToolUse", "claude")).toBe(0);
    expect(out).not.toContain("deny");
  });
});
