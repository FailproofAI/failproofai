// @vitest-environment node
/**
 * `--hook <event> --cli <id>` validation in bin/failproofai.mjs (#1083).
 *
 * Omitting `--cli` keeps the default `claude` contract for back-compat.
 * When `--cli` IS supplied, matching is case-insensitive. An unrecognised or
 * missing value still answers exactly as `claude`, so no existing hook starts
 * blocking, but warns on stderr. Ids earlier releases installed hooks with
 * answer as `claude` without a warning, as they always have.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { installPolicyPackFixture } from "../e2e/helpers/fixture-env";

const REPO_ROOT = resolve(__dirname, "../..");
const BIN_PATH = resolve(REPO_ROOT, "bin/failproofai.mjs");
const SUBPROCESS_TIMEOUT_MS = 30_000;

const tempDirs: string[] = [];

function createIsolatedFixture() {
  const home = mkdtempSync(join(tmpdir(), "fpai-hook-cli-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "fpai-hook-cli-cwd-"));
  tempDirs.push(home, cwd);

  const fpDir = join(cwd, ".failproofai");
  mkdirSync(fpDir, { recursive: true });
  writeFileSync(
    join(fpDir, "policies-config.json"),
    JSON.stringify({ enabledPolicies: ["block-sudo"] }),
  );
  // block-sudo ships in the policy pack, so the fixture installs it.
  installPolicyPackFixture(home, ["block-sudo"]);

  return { home, cwd };
}

function runHookCli(
  fixture: { home: string; cwd: string },
  extraArgs: string[],
  payload: Record<string, unknown>,
) {
  const res = spawnSync("bun", [BIN_PATH, "--hook", "PreToolUse", ...extraArgs], {
    input: JSON.stringify(payload),
    cwd: fixture.cwd,
    env: {
      ...process.env,
      HOME: fixture.home,
      USERPROFILE: fixture.home,
      FAILPROOFAI_HOME: join(fixture.home, ".failproofai"),
      FAILPROOFAI_TELEMETRY_DISABLED: "1",
    },
    encoding: "utf8",
    timeout: SUBPROCESS_TIMEOUT_MS,
  });

  const stdout = (res.stdout ?? "").trim();
  const stderr = (res.stderr ?? "").trim();
  let parsed: Record<string, unknown> | null = null;
  if (stdout) {
    try {
      parsed = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  return {
    exitCode: res.status ?? 1,
    stdout,
    stderr,
    parsed,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures on Windows
    }
  }
});

describe("bin/failproofai.mjs --hook --cli handling", () => {
  it(
    "matches known --cli ids case-insensitively (e.g. --cli Cursor)",
    () => {
      const fixture = createIsolatedFixture();
      const res = runHookCli(fixture, ["--cli", "Cursor"], {
        tool_name: "Bash",
        tool_input: { command: "sudo ls" },
        cwd: fixture.cwd,
      });

      expect(res.stderr).not.toMatch(/unrecognised --cli/i);
      expect(res.parsed).not.toBeNull();
      // Cursor's deny contract uses top-level `permission: "deny"`, not Claude's `hookSpecificOutput`.
      expect(res.parsed?.permission).toBe("deny");
      expect(res.parsed?.hookSpecificOutput).toBeUndefined();
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  const sudo = { tool_name: "Bash", tool_input: { command: "sudo ls" } };

  it(
    "answers an unrecognised --cli value exactly as claude, with a warning on stderr",
    () => {
      const fixture = createIsolatedFixture();
      const baseline = runHookCli(fixture, [], { ...sudo, cwd: fixture.cwd });
      const res = runHookCli(fixture, ["--cli", "copliot"], { ...sudo, cwd: fixture.cwd });

      expect(res.stderr).toMatch(/unrecognised --cli value "copliot"/i);
      expect(res.exitCode).toBe(baseline.exitCode);
      expect(res.parsed).toEqual(baseline.parsed);
      expect((res.parsed?.hookSpecificOutput as Record<string, unknown>)?.permissionDecision).toBe("deny");
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    "answers --cli with no value exactly as claude, with a warning on stderr",
    () => {
      const fixture = createIsolatedFixture();
      const baseline = runHookCli(fixture, [], { ...sudo, cwd: fixture.cwd });
      const res = runHookCli(fixture, ["--cli"], { ...sudo, cwd: fixture.cwd });

      expect(res.stderr).toMatch(/unrecognised --cli value \(missing\)/i);
      expect(res.exitCode).toBe(baseline.exitCode);
      expect(res.parsed).toEqual(baseline.parsed);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    "answers ids earlier releases installed (gemini, cline, grok, qwen, ori) as claude, without a warning",
    () => {
      const fixture = createIsolatedFixture();
      const baseline = runHookCli(fixture, [], { ...sudo, cwd: fixture.cwd });
      for (const id of ["gemini", "Gemini", "cline", "grok", "qwen", "ori"]) {
        const res = runHookCli(fixture, ["--cli", id], { ...sudo, cwd: fixture.cwd });
        expect(res.stderr, id).not.toMatch(/unrecognised --cli/i);
        expect(res.exitCode, id).toBe(baseline.exitCode);
        expect(res.parsed, id).toEqual(baseline.parsed);
      }
    },
    SUBPROCESS_TIMEOUT_MS * 6,
  );

  it(
    "defaults to claude when --cli is omitted (back-compat)",
    () => {
      const fixture = createIsolatedFixture();
      const res = runHookCli(fixture, [], {
        tool_name: "Bash",
        tool_input: { command: "sudo ls" },
        cwd: fixture.cwd,
      });

      expect(res.exitCode).toBe(0);
      expect(res.stderr).not.toMatch(/unrecognised --cli/i);
      const hookSpecificOutput = res.parsed?.hookSpecificOutput as
        | Record<string, unknown>
        | undefined;
      expect(hookSpecificOutput?.permissionDecision).toBe("deny");
      expect(res.parsed?.permission).toBeUndefined();
    },
    SUBPROCESS_TIMEOUT_MS,
  );
});
