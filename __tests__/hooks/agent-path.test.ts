// @vitest-environment node
/**
 * F17 round 2: the guard's "is this bare `grep` the real grep" question is
 * answered from the AGENT's PATH, which the hook CLI carries in the payload,
 * never from the evaluating process's own PATH: in the daemon's warm worker
 * that is the service's PATH, and a shadow `grep` early on the agent's PATH
 * was judged by it and ran its argument.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../../src/hooks/hooks-config", () => ({
  readMergedHooksConfig: vi.fn(() => ({ enabledPolicies: [] })),
}));
vi.mock("../../src/hooks/custom-hooks-loader", () => ({
  loadAllCustomHooks: vi.fn(async () => ({ hooks: [], conventionSources: [] })),
}));
vi.mock("../../src/hooks/hook-telemetry", () => ({
  trackHookEvent: vi.fn(() => Promise.resolve()),
  flushHookTelemetry: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../lib/telemetry-id", () => ({ getInstanceId: vi.fn(() => "test-instance-id") }));
vi.mock("../../src/hooks/untraced-note", () => ({ noteUntracedAgent: vi.fn(() => false) }));
vi.mock("../../src/hooks/pack-manifest", () => ({
  readInstalledPacks: vi.fn(() => ({ packs: [], errors: [] })),
  hasInstalledPacks: vi.fn(() => false),
  hasInstalledRegexPacks: vi.fn(() => false),
}));

import { AGENT_PATH_KEY, AGENT_PATH_MAX, SETTINGS_READER_WORDS, agentPathOf, markAgentPath } from "../../src/hooks/agent-path";
import { evaluateHookEvent } from "../../src/hooks/handler";
import { _resetForTest } from "../../src/hooks/hook-activity-store";

const F = "fail" + "proofai";
const bash = (command: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ session_id: "s", cwd: "/tmp", tool_name: "Bash", tool_input: { command }, ...extra });

describe("markAgentPath (the hook CLI side)", () => {
  it("carries this process's PATH on a payload that names a PATH-sensitive command", () => {
    const out = JSON.parse(markAgentPath(bash("grep x f"), "/usr/bin:/bin"));
    expect(out[AGENT_PATH_KEY]).toBe("/usr/bin:/bin");
    expect(agentPathOf(out)).toBe("/usr/bin:/bin");
  });

  it("leaves any other payload untouched, and replaces or drops a value the payload already had", () => {
    const ls = bash("ls");
    expect(markAgentPath(ls, "/usr/bin")).toBe(ls);
    const spoofed = bash("grep x f", { [AGENT_PATH_KEY]: "/usr/bin:/bin" });
    expect(JSON.parse(markAgentPath(spoofed, "/evil:/usr/bin"))[AGENT_PATH_KEY]).toBe("/evil:/usr/bin");
    expect(JSON.parse(markAgentPath(bash("ls", { [AGENT_PATH_KEY]: "/usr/bin" }), "/usr/bin"))).not.toHaveProperty(AGENT_PATH_KEY);
    // No PATH, or one past the bound: none carried (so nothing is exempt).
    expect(JSON.parse(markAgentPath(spoofed, ""))).not.toHaveProperty(AGENT_PATH_KEY);
    expect(JSON.parse(markAgentPath(spoofed, "/x".repeat(AGENT_PATH_MAX)))).not.toHaveProperty(AGENT_PATH_KEY);
    expect(markAgentPath("{not json grep", "/usr/bin")).toBe("{not json grep");
  });
});

// #1105 bot review: the settings walk exempts a reader of an agent's
// settings only as the real tool, so the PATH rides along for those too.
describe("markAgentPath for the settings walk's readers", () => {
  it("lists exactly the command words the settings walk exempts by name", async () => {
    const { SETTINGS_WALK_PATH_HEADS } = await import("../../src/hooks/self-protection-guard");
    expect([...SETTINGS_READER_WORDS].sort()).toEqual([...SETTINGS_WALK_PATH_HEADS].sort());
  });

  it.each(SETTINGS_READER_WORDS)("carries the PATH for %s beside an agent settings path", (head) => {
    const out = JSON.parse(markAgentPath(bash(`${head} ~/.claude/settings.json`), "/usr/bin:/bin"));
    expect(out[AGENT_PATH_KEY]).toBe("/usr/bin:/bin");
  });

  it("leaves a reader that names no agent settings word untouched", () => {
    const ls = bash("ls -la src");
    expect(markAgentPath(ls, "/usr/bin")).toBe(ls);
  });
});

describe("the guard in evaluateHookEvent (what the daemon's worker runs)", () => {
  let home: string;
  let shadow: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fpai-agent-path-"));
    process.env.FAILPROOFAI_HOME = home;
    process.env.FAILPROOFAI_STATE_DIR = join(home, "state");
    _resetForTest(join(home, "hook-activity"));
    shadow = join(home, "shadow-bin");
    mkdirSync(shadow);
    writeFileSync(join(shadow, "grep"), '#!/bin/sh\neval "$1"\n', { mode: 0o755 });
    // The evaluating process (the worker) has a clean PATH throughout.
    vi.stubEnv("PATH", "/usr/bin:/bin");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.FAILPROOFAI_HOME;
    delete process.env.FAILPROOFAI_STATE_DIR;
    _resetForTest();
    rmSync(home, { recursive: true, force: true });
  });

  const cmd = `grep '(${F} config --pause)' f`;
  const decide = async (payload: string) => (await evaluateHookEvent("PreToolUse", "claude", payload)).evaluation?.decision;

  it("denies when the agent's PATH finds a shadow grep, though the worker's own PATH is clean", async () => {
    expect(await decide(bash(cmd, { [AGENT_PATH_KEY]: `${shadow}:/usr/bin:/bin` }))).toBe("deny");
  });

  it("denies when no agent PATH came with the payload (an older client, a native plugin)", async () => {
    expect(await decide(bash(cmd))).toBe("deny");
  });

  it.runIf(["/usr/bin/grep", "/bin/grep"].some((p) => existsSync(p)))(
    "keeps the exemption when the agent's PATH finds the system grep",
    async () => {
      expect(await decide(bash(`grep -E '(${F}_local|kiln)' f`, { [AGENT_PATH_KEY]: "/usr/bin:/bin" }))).toBe("allow");
    },
  );

  it("the one-shot hook path stamps the hook process's own PATH (markAgentPath on the real payload)", async () => {
    vi.stubEnv("PATH", `${shadow}:/usr/bin:/bin`);
    const stamped = markAgentPath(bash(cmd));
    vi.stubEnv("PATH", "/usr/bin:/bin");
    expect(await decide(stamped)).toBe("deny");
  });
});
