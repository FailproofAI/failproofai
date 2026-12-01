/**
 * A policy install whose pack cannot be fetched must FAIL, at the process level.
 *
 * Policies ship as a pack, so when the fetch fails nothing enforces the names the
 * command was given. Both CLI forms end in `process.exit(0)` on their normal
 * path, which once made a failure exit 0 whatever the function under it set;
 * this runs the real binary and reads the real exit status.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runCli } from "../helpers/cli-runner";

let saved: string | undefined;

beforeAll(() => {
  saved = process.env.FAILPROOFAI_NO_DOWNLOAD;
  // The pack fetch refuses up front: the deterministic stand-in for "offline".
  process.env.FAILPROOFAI_NO_DOWNLOAD = "1";
});

afterAll(() => {
  if (saved === undefined) delete process.env.FAILPROOFAI_NO_DOWNLOAD;
  else process.env.FAILPROOFAI_NO_DOWNLOAD = saved;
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
