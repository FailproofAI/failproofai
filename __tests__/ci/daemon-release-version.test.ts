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
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> };

const workflow = (name: string) =>
  parse(readFileSync(resolve(__dirname, "../../.github/workflows", name), "utf8"));

describe("the daemon is built as the published version", () => {
  const publish = workflow("publish.yml");
  const build = workflow("build-daemon.yml");
  const steps: Step[] = build.jobs.build.steps;
  const index = (name: string) => steps.findIndex((s) => s.name === name);

  it("publish.yml passes the publish version to the daemon build", () => {
    expect(publish.jobs.daemon.uses).toBe("./.github/workflows/build-daemon.yml");
    expect(publish.jobs.daemon.with.version).toBe("${{ needs.preflight.outputs.publish_version }}");
  });

  it("build-daemon.yml takes it as an optional input, so pull requests build as the repository says", () => {
    const input = build.on.workflow_call.inputs.version;
    expect(input.required).toBe(false);
    expect(input.default).toBe("");
  });

  it("stamps the Cargo workspace and lockfile before the --locked build, then checks the binary", () => {
    const stamp = index("Build as the published version");
    const cargo = index("cargo build --release");
    const check = index("The binary reports the published version");
    expect(stamp).toBeGreaterThan(-1);
    expect(stamp).toBeLessThan(cargo);
    expect(check).toBeGreaterThan(cargo);
    for (const i of [stamp, check]) {
      expect(steps[i].if).toBe("inputs.version != ''");
      expect(steps[i].env?.VERSION).toBe("${{ inputs.version }}");
    }
    expect(steps[stamp].run).toContain("[workspace\\.package\\]");
    expect(steps[stamp].run).toContain("cargo update --workspace");
    expect(steps[cargo].run).toContain("--locked");
    expect(steps[check].run).toContain('"failproofaid $VERSION"');
  });
});
