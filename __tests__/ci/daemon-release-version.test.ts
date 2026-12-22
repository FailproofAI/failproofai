// @vitest-environment node
/**
 * A release builds the daemon AS the version it publishes.
 *
 * The daemon reports its Cargo version (`failproofaid --version`, its user
 * agent, the `daemonVersion` it sends Cloud) while the npm package takes the
 * release tag's. 1.0.21 and 1.0.22 were tagged without anyone bumping
 * Cargo.toml and shipped a daemon calling itself 1.0.20. publish.yml now hands
 * the publish version to build-daemon.yml, which writes it into the Cargo
 * workspace before building and checks the binary reports it.
 *
 * The steps' own shell runs here, against a copy of the workspace manifest,
 * with stand-ins for `cargo` and the built binary: deleting or breaking a step
 * fails this file, not the next release.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";

type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> };

const ROOT = resolve(__dirname, "../..");
const workflow = (name: string) => parse(readFileSync(join(ROOT, ".github/workflows", name), "utf8"));

const publish = workflow("publish.yml");
const build = workflow("build-daemon.yml");
const steps: Step[] = build.jobs.build.steps;
const step = (name: string) => {
  const found = steps.find((s) => s.name === name);
  if (!found) throw new Error(`build-daemon.yml has no step "${name}"`);
  return found;
};
const STAMP = "Build as the published version";
const BUILD = "cargo build --release";
const CHECK = "The binary reports the published version";

/** The repository's own workspace manifest, at another version. */
const manifestAt = (version: string) =>
  readFileSync(join(ROOT, "Cargo.toml"), "utf8").replace(
    /(\[workspace\.package\]\n(?:[^[]*?\n)?version = ")[^"]*(")/,
    `$1${version}$2`,
  );
const workspaceVersion = (manifest: string) =>
  /\[workspace\.package\][^[]*?version = "([^"]*)"/.exec(manifest)?.[1];

describe("the daemon is built as the published version", () => {
  it("publish.yml passes the publish version to the daemon build", () => {
    expect(publish.jobs.daemon.uses).toBe("./.github/workflows/build-daemon.yml");
    expect(publish.jobs.daemon.with.version).toBe("${{ needs.preflight.outputs.publish_version }}");
    // Only a ref that carries the Rust workspace builds a daemon at all.
    expect(publish.jobs.daemon.if).toBe("needs.preflight.outputs.has_daemon == 'true'");
  });

  it("is an optional input, so pull requests build as the repository says", () => {
    const input = build.on.workflow_call.inputs.version;
    expect(input.required).toBe(false);
    expect(input.default).toBe("");
    for (const name of [STAMP, CHECK]) {
      expect(step(name).if).toBe("inputs.version != ''");
      expect(step(name).env?.VERSION).toBe("${{ inputs.version }}");
    }
  });

  it("stamps before the --locked build and checks after it", () => {
    const at = (name: string) => steps.findIndex((s) => s.name === name);
    expect(at(STAMP)).toBeLessThan(at(BUILD));
    expect(at(CHECK)).toBeGreaterThan(at(BUILD));
    expect(step(BUILD).run).toContain("--locked");
  });
});

describe("the steps' shell", () => {
  let dir: string;
  let bin: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "daemon-version-"));
    bin = join(dir, "bin");
    mkdirSync(bin);
    // A `cargo` that records what it was asked to do; the lockfile update is
    // cargo's own job and is exercised by a real build, not here.
    writeFileSync(join(bin, "cargo"), `#!/bin/sh\necho "$@" >> "${join(dir, "cargo-calls")}"\n`);
    chmodSync(join(bin, "cargo"), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (script: string, version: string) =>
    spawnSync("bash", ["-e", "-c", script], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VERSION: version },
      encoding: "utf8",
    });

  it("moves the workspace version from a stale one to the published one, and only that line", () => {
    const before = manifestAt("1.0.20");
    writeFileSync(join(dir, "Cargo.toml"), before);
    for (const version of ["1.0.23", "1.0.23-beta.4"]) {
      const r = run(step(STAMP).run!, version);
      expect(r.status, r.stderr + r.stdout).toBe(0);
      const after = readFileSync(join(dir, "Cargo.toml"), "utf8");
      expect(workspaceVersion(after)).toBe(version);
      expect(after.replace(`version = "${version}"`, 'version = "1.0.20"')).toBe(before);
    }
    expect(readFileSync(join(dir, "cargo-calls"), "utf8")).toContain("update --workspace --offline");
  });

  it("fails when the manifest has no workspace version to stamp", () => {
    writeFileSync(join(dir, "Cargo.toml"), '[workspace]\nmembers = ["crates/*"]\n');
    const r = run(step(STAMP).run!, "1.0.23");
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("Could not set the Cargo workspace version");
  });

  it("passes a binary that reports the published version and refuses one that does not", () => {
    // The step names the binary through the matrix target; point it at a stand-in.
    const script = step(CHECK).run!.replace("target/${{ matrix.target }}/release/failproofaid", join(dir, "failproofaid"));
    const binary = (reports: string) => {
      writeFileSync(join(dir, "failproofaid"), `#!/bin/sh\necho "failproofaid ${reports}"\n`);
      chmodSync(join(dir, "failproofaid"), 0o755);
    };
    binary("1.0.23");
    expect(run(script, "1.0.23").status).toBe(0);
    binary("1.0.20");
    const stale = run(script, "1.0.23");
    expect(stale.status).not.toBe(0);
    expect(stale.stdout).toContain("expected 'failproofaid 1.0.23'");
    binary("1.0.23-beta.4");
    expect(run(script, "1.0.23").status).not.toBe(0);
  });
});
