/**
 * E2E: a harness pack (tier 2) through the real binary.
 *
 * The fixture HOME has the policy pack installed and an AdaL harness pack
 * recorded the way `harness add` leaves it. The hook is spawned exactly as
 * AdaL would spawn it: `--hook <Event> --cli adal`, AdaL-shaped stdin.
 */
import { installPolicyPackFixture } from "../helpers/fixture-env";
import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runHook, assertAllow, assertPreToolUseDeny } from "../helpers/hook-runner";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ADAL = JSON.parse(readFileSync(resolve(REPO_ROOT, "__tests__/fixtures/harness-pack/adal.harness.json"), "utf8")) as Record<string, unknown>;

function createEnv(harness: Record<string, unknown> | null, enabled: string[]) {
  const home = mkdtempSync(join(tmpdir(), "fp-e2e-harness-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "fp-e2e-harness-cwd-"));
  mkdirSync(resolve(cwd, ".failproofai"), { recursive: true });
  writeFileSync(resolve(cwd, ".failproofai", "policies-config.json"), JSON.stringify({ enabledPolicies: enabled }));
  installPolicyPackFixture(home, enabled);
  if (harness) {
    const dir = resolve(home, ".failproofai", "harnesses", "records");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      resolve(dir, "adal.json"),
      JSON.stringify({
        id: "adal",
        version: "abc123def456",
        source: "FailproofAI/harnesses",
        manifest: harness,
        installedAt: "2026-12-09T00:00:00.000Z",
        hooks: [{ scope: "user" }],
      }),
    );
  }
  return {
    home,
    cwd,
    cleanup() {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

const adalCall = (tool: string, input: Record<string, unknown>, cwd: string) => ({
  session_id: "adal-session",
  cwd,
  hook_event_name: "PreToolUse",
  tool_name: tool,
  tool_input: input,
});

describe("E2E: harness pack (AdaL)", () => {
  it("block-env-files denies AdaL's read_file of .env, in Claude's protocol, with no unknown-cli warning", () => {
    const env = createEnv(ADAL, ["block-env-files"]);
    try {
      const result = runHook("PreToolUse", adalCall("read_file", { file_path: join(env.cwd, ".env") }, env.cwd), {
        homeDir: env.home,
        cwd: env.cwd,
        cli: "adal",
      });
      assertPreToolUseDeny(result);
      expect(result.stderr).not.toMatch(/Unrecognised --cli/);
    } finally {
      env.cleanup();
    }
  });

  it("block-sudo denies AdaL's bash tool", () => {
    const env = createEnv(ADAL, ["block-sudo"]);
    try {
      const result = runHook("PreToolUse", adalCall("bash", { command: "sudo rm -rf /var" }, env.cwd), {
        homeDir: env.home,
        cwd: env.cwd,
        cli: "adal",
      });
      assertPreToolUseDeny(result);
    } finally {
      env.cleanup();
    }
  });

  it("allows an ordinary AdaL call", () => {
    const env = createEnv(ADAL, ["block-sudo", "block-env-files"]);
    try {
      const result = runHook("PreToolUse", adalCall("bash", { command: "ls" }, env.cwd), {
        homeDir: env.home,
        cwd: env.cwd,
        cli: "adal",
      });
      assertAllow(result);
    } finally {
      env.cleanup();
    }
  });

  it("answers in the respondAs protocol (devin's {decision:'block'})", () => {
    const env = createEnv({ ...ADAL, respondAs: "devin" }, ["block-sudo"]);
    try {
      const result = runHook("PreToolUse", adalCall("bash", { command: "sudo ls" }, env.cwd), {
        homeDir: env.home,
        cwd: env.cwd,
        cli: "adal",
      });
      expect(result.exitCode).toBe(0);
      expect(result.parsed).toMatchObject({ decision: "block" });
    } finally {
      env.cleanup();
    }
  });

  it("a harness that is not installed still answers as claude with the warning, as before", () => {
    const env = createEnv(null, ["block-sudo"]);
    try {
      const result = runHook("PreToolUse", adalCall("Bash", { command: "ls" }, env.cwd), {
        homeDir: env.home,
        cwd: env.cwd,
        cli: "adal",
      });
      assertAllow(result);
      expect(result.stderr).toMatch(/Unrecognised --cli value "adal"/);
    } finally {
      env.cleanup();
    }
  });

  it("reads a hook with the release it names, through the real binary", () => {
    // Current release: `bash` with no input renames. The older one, still
    // pending, names the command `cmd`.
    const env = createEnv(ADAL, ["block-sudo"]);
    try {
      const recordPath = resolve(env.home, ".failproofai", "harnesses", "records", "adal.json");
      const record = JSON.parse(readFileSync(recordPath, "utf8"));
      record.pending = true;
      record.previous = [{ ...ADAL, toolInputs: { Bash: { cmd: "command" } } }];
      record.previousAdapters = [null];
      record.previousVersions = ["0ld0ld0ld0ld"];
      writeFileSync(recordPath, JSON.stringify(record));
      const named = runHook("PreToolUse", adalCall("bash", { cmd: "sudo rm -rf /var" }, env.cwd), {
        homeDir: env.home,
        cwd: env.cwd,
        cli: "adal",
        extraArgs: ["--release", "0ld0ld0ld0ld"],
      });
      assertPreToolUseDeny(named);
    } finally {
      env.cleanup();
    }
  });

  it("an installed record that cannot be parsed denies AdaL's tool calls", () => {
    const env = createEnv({ ...ADAL, apiVersion: 99 }, ["block-sudo"]);
    try {
      const result = runHook("PreToolUse", adalCall("bash", { command: "ls" }, env.cwd), {
        homeDir: env.home,
        cwd: env.cwd,
        cli: "adal",
      });
      assertPreToolUseDeny(result);
      expect(JSON.stringify(result.parsed)).toMatch(/failproofai update/);
    } finally {
      env.cleanup();
    }
  });
});
