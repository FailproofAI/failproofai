// @vitest-environment node
/**
 * The one required status check on `main`, and the publish refusal that the
 * stable-tag ruleset needs (FailproofAI/agenteye#1677, #1671).
 *
 * `CI gate` is what the `main` ruleset requires, by name. Its failure modes are
 * silent: a job left out of its `needs` is a job a pull request can fail and
 * still merge, a condition on it is a skipped required check (which GitHub
 * counts as passed), and a path filter on the workflow is a check that never
 * reports, so the pull request waits forever.
 *
 * Stable tags are admin-only, so publish.yml's token cannot create one: a
 * stable dispatch must find its release already cut, and fail in preflight if
 * it is not, before the cross-compile rather than after it.
 */
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const ROOT = process.cwd();

function workflow(name: string): Record<string, any> {
  return parse(readFileSync(resolve(ROOT, ".github/workflows", name), "utf8"));
}

/** `on:` under YAML 1.2, or `true` under a 1.1 parser: read both. */
function triggers(wf: Record<string, any>): Record<string, any> {
  return wf.on ?? wf[true as unknown as string] ?? {};
}

function bash(script: string, env: Record<string, string>) {
  return spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    // Next.js's types make NODE_ENV a required key of ProcessEnv, so a minimal
    // env literal has to carry it.
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV, ...env },
  });
}

describe("CI gate", () => {
  const ci = workflow("ci.yml");
  // `?? {}`: with no gate, each test below fails on its own instead of the file.
  const gate = ci.jobs["ci-gate"] ?? {};

  it("exists under the name the ruleset requires", () => {
    expect(gate.name).toBe("CI gate");
  });

  it("always runs, with no other condition", () => {
    expect(gate.if).toBe("always()");
  });

  it("holds a token with no permissions", () => {
    expect(gate.permissions).toEqual({});
  });

  it("waits for every other job in ci.yml", () => {
    const others = Object.keys(ci.jobs).filter((id) => id !== "ci-gate").sort();
    expect([...(gate.needs ?? [])].sort()).toEqual(others);
  });

  it("reports on every pull request into main: no path filter", () => {
    const pr = triggers(ci).pull_request;
    expect(pr.branches).toContain("main");
    expect(pr.paths).toBeUndefined();
    expect(pr["paths-ignore"]).toBeUndefined();
  });

  const script = (gate.steps ?? []).map((s: Record<string, any>) => s.run ?? "").join("\n");

  it.each([
    ["success success", 0],
    ["success skipped", 0],
    ["success failure", 1],
    ["success cancelled", 1],
    // A result GitHub has no name for today must not read as a pass.
    ["success abandoned", 1],
  ])("results %s exit %i", (results, code) => {
    expect(bash(script, { RESULTS: results }).status).toBe(code);
  });
});

describe("publish.yml: a stable dispatch needs its release", () => {
  const publish = workflow("publish.yml");
  const preflight = publish.jobs.preflight;
  const names = preflight.steps.map((s: Record<string, any>) => s.name);
  const step =
    preflight.steps.find(
      (s: Record<string, any>) => s.name === "Require the stable release to exist",
    ) ?? {};

  it("runs in preflight, after the version is known and before anything is built", () => {
    expect(step.name).toBe("Require the stable release to exist");
    expect(names.indexOf("Require the stable release to exist")).toBeGreaterThan(
      names.indexOf("Resolve version and dist-tag"),
    );
    // release-assets, which would create the tag, waits for preflight.
    expect(publish.jobs["release-assets"].needs).toContain("preflight");
  });

  it("applies to a stable dispatch that would attach assets, and nothing else", () => {
    const cond = String(step.if).replace(/\s+/g, " ");
    expect(cond).toContain("github.event_name == 'workflow_dispatch'");
    expect(cond).toContain("steps.version.outputs.is_prerelease == 'false'");
    expect(cond).toContain("!inputs.dry_run");
  });

  function runWith(ghExit: number) {
    const bin = mkdtempSync(join(tmpdir(), "fake-gh-"));
    writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\nexit ${ghExit}\n`);
    chmodSync(join(bin, "gh"), 0o755);
    return spawnSync("bash", ["-c", step.run ?? "true"], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        NODE_ENV: process.env.NODE_ENV,
        TAG: "v9.9.9",
        GITHUB_REPOSITORY: "FailproofAI/failproofai",
      },
    });
  }

  it("fails when the release does not exist", () => {
    const run = runWith(1);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("v9.9.9 has no release");
  });

  it("goes on when the release exists", () => {
    expect(runWith(0).status).toBe(0);
  });
});
