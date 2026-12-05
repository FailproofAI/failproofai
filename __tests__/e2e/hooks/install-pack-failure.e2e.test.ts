/**
 * A policy install whose pack cannot be fetched must FAIL, at the process level.
 *
 * Policies ship as a pack, so when the fetch fails nothing enforces the names the
 * command was given. Both CLI forms end in `process.exit(0)` on their normal
 * path, which once made a failure exit 0 whatever the function under it set;
 * this runs the real binary and reads the real exit status.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resolve } from "node:path";
import { runCli } from "../helpers/cli-runner";

const ENV = {
  // The pack fetch refuses up front: the deterministic stand-in for "offline".
  FAILPROOFAI_NO_DOWNLOAD: "1",
  // Installing hooks needs a failproofai binary to point them at. CI has none
  // on PATH, so the install would stop there, before the pack step this tests;
  // use this checkout's, as the other install e2e suites do.
  FAILPROOFAI_BINARY_OVERRIDE: resolve(__dirname, "../../../bin/failproofai.mjs"),
};
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});

afterAll(() => {
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("a policy install whose pack cannot be fetched", () => {
  it.each([
    ["policies --install", ["policies", "--install", "block-sudo", "--cli", "claude", "--scope", "user"]],
    ["policies add", ["policies", "add", "block-sudo", "--cli", "claude", "--scope", "user"]],
  ])("%s exits non-zero and says the policy is not enforced", (_label, args) => {
    const result = runCli(...args);
    const out = `${result.stdout}\n${result.stderr}`;
    expect(result.exitCode).not.toBe(0);
    expect(out).toMatch(/not enforced/);
    expect(out).not.toMatch(/Enabled 1 policy/);
  });
});
