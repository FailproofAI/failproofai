// @vitest-environment node
/**
 * Two local policy files may each declare a policy with the same name. Both
 * have to run: the registry is keyed by name, so without distinct names one of
 * them is silently dropped, and its deny with it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../../src/hooks/hook-logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/hooks/hook-logger")>()),
  hookLogWarn: warn,
}));

let home: string;
let project: string;

/**
 * A policy that denies any command containing `word`. It pushes to the registry
 * directly, so the fixture does not depend on `dist` being built.
 */
function policy(word: string, name = "guard"): string {
  return `
    const KEY = "__failproofai_custom_hooks__";
    if (!Array.isArray(globalThis[KEY])) globalThis[KEY] = [];
    globalThis[KEY].push({ name: ${JSON.stringify(name)}, match: { events: ["PreToolUse"] },
      fn: async (ctx) => String(ctx.toolInput?.command ?? "").includes(${JSON.stringify(word)})
        ? { decision: "deny", reason: "denied " + ${JSON.stringify(word)} + (ctx.params?.note ? " " + ctx.params.note : "") }
        : { decision: "allow" } });
  `;
}

function write(dir: string, file: string, source: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, file);
  writeFileSync(path, source);
  return path;
}

function config(value: Record<string, unknown>): void {
  writeFileSync(join(home, ".failproofai", "policies-config.json"), JSON.stringify({ enabledPolicies: [], ...value }));
}

const projectDir = () => join(project, ".failproofai", "policies");
const userDir = () => join(home, ".failproofai", "policies");

async function evaluate(command: string) {
  const { evaluateHookEvent } = await import("../../src/hooks/handler");
  const result = await evaluateHookEvent(
    "PreToolUse",
    "claude",
    JSON.stringify({ tool_name: "Bash", tool_input: { command }, session_id: "s1", cwd: project }),
  );
  return result.evaluation!;
}

const duplicateWarnings = () => warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("are named"));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fp-dup-home-"));
  project = mkdtempSync(join(tmpdir(), "fp-dup-project-"));
  mkdirSync(join(home, ".failproofai"), { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("FAILPROOFAI_HOME", join(home, ".failproofai"));
  vi.stubEnv("FAILPROOFAI_PACK_DIR", join(home, "packs"));
  vi.resetModules();
  warn.mockClear();
  config({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of [home, project]) rmSync(dir, { recursive: true, force: true });
});

describe("local policies that share a name", { timeout: 30_000 }, () => {
  it("runs both files of one scope, the first keeping its plain name", async () => {
    write(projectDir(), "a-policies.mjs", policy("alpha"));
    write(projectDir(), "b-policies.mjs", policy("beta"));

    const first = await evaluate("alpha");
    const second = await evaluate("beta");

    expect(first).toMatchObject({ decision: "deny", policyName: ".failproofai-project/guard" });
    expect(second).toMatchObject({ decision: "deny", policyName: ".failproofai-project/guard#2" });
  });

  it("warns once per process, naming the policy and its files", async () => {
    const a = write(projectDir(), "a-policies.mjs", policy("alpha"));
    const b = write(projectDir(), "b-policies.mjs", policy("beta"));

    await evaluate("ls");
    await evaluate("ls");

    expect(duplicateWarnings()).toHaveLength(1);
    for (const part of [".failproofai-project/guard", a, b]) expect(duplicateWarnings()[0]).toContain(part);
  });

  it("runs a project and a user policy under their own scopes", async () => {
    write(projectDir(), "a-policies.mjs", policy("alpha"));
    write(userDir(), "b-policies.mjs", policy("beta"));

    const first = await evaluate("alpha");
    const second = await evaluate("beta");

    expect(first).toMatchObject({ decision: "deny", policyName: ".failproofai-project/guard" });
    expect(second).toMatchObject({ decision: "deny", policyName: ".failproofai-user/guard" });
    expect(duplicateWarnings()).toEqual([]);
  });

  it("runs both explicit customPoliciesPaths files", async () => {
    config({
      customPoliciesPaths: [
        write(join(home, "explicit"), "one.mjs", policy("alpha")),
        write(join(home, "explicit"), "two.mjs", policy("beta")),
      ],
    });

    const first = await evaluate("alpha");
    const second = await evaluate("beta");

    expect(first).toMatchObject({ decision: "deny", policyName: "custom/guard" });
    expect(second).toMatchObject({ decision: "deny", policyName: "custom/guard#2" });
  });

  it("gives the later policy the plain name's policyParams unless it has its own", async () => {
    write(projectDir(), "a-policies.mjs", policy("alpha"));
    write(projectDir(), "b-policies.mjs", policy("beta"));

    config({ policyParams: { ".failproofai-project/guard": { note: "shared" } } });
    expect((await evaluate("beta")).reason).toBe("denied beta shared");

    config({
      policyParams: {
        ".failproofai-project/guard": { note: "shared" },
        ".failproofai-project/guard#2": { note: "own" },
      },
    });
    expect((await evaluate("beta")).reason).toBe("denied beta own");
    expect((await evaluate("alpha")).reason).toBe("denied alpha shared");
  });

  it("does not hand out a name another policy already declares", async () => {
    write(projectDir(), "a-policies.mjs", policy("alpha", "guard#2"));
    write(projectDir(), "b-policies.mjs", policy("beta"));
    write(projectDir(), "c-policies.mjs", policy("gamma"));

    expect((await evaluate("alpha")).policyName).toBe(".failproofai-project/guard#2");
    expect((await evaluate("beta")).policyName).toBe(".failproofai-project/guard");
    expect((await evaluate("gamma")).policyName).toBe(".failproofai-project/guard#3");
  });
});
