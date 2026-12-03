/**
 * `policies --install --scope user` registers the Self Reports MCP server with the
 * CLI it resolves for the hooks. With an older `failproofai` first on PATH (one that
 * has no `mcp` command), that registration had to be this CLI's own entry, but the
 * installer passed its own resolution straight through and the sync registered the
 * older one (#1105 automated review). Runs the real CLI, offline, in a scratch HOME.
 */
import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const REPO = resolve(__dirname, "../../..");
const ROOT = mkdtempSync(resolve(tmpdir(), "sr-install-version-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

function setup() {
  const home = resolve(ROOT, `home-${Math.random().toString(36).slice(2)}`);
  const stub = resolve(home, "..", `stub-${Math.random().toString(36).slice(2)}`);
  const pkg = resolve(home, "..", `pkg-${Math.random().toString(36).slice(2)}`);
  mkdirSync(resolve(home, ".claude"), { recursive: true });
  mkdirSync(stub, { recursive: true });
  mkdirSync(resolve(pkg, "dist"), { recursive: true });
  // An older CLI, first on PATH: it says its version and knows no `mcp` command.
  writeFileSync(
    resolve(stub, "failproofai"),
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.0.17; exit 0; fi\necho "old cli: no such command $1"; exit 1\n',
  );
  chmodSync(resolve(stub, "failproofai"), 0o755);
  // This CLI's own package: its version, and the entry npm links as the command.
  const version = (JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8")) as { version: string }).version;
  writeFileSync(resolve(pkg, "package.json"), JSON.stringify({ name: "failproofai", version }));
  writeFileSync(resolve(pkg, "dist", "cli.mjs"), `#!/usr/bin/env bun\nawait import(${JSON.stringify(resolve(REPO, "bin/failproofai.mjs"))});\n`);
  chmodSync(resolve(pkg, "dist", "cli.mjs"), 0o755);
  return { home, stub, pkg };
}

function install(env: { home: string; stub: string; pkg: string }) {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: env.home,
    USERPROFILE: env.home,
    PATH: `${env.stub}:${process.env.PATH ?? ""}`,
    FAILPROOFAI_PACKAGE_ROOT: env.pkg,
    FAILPROOFAI_NO_DOWNLOAD: "1",
    FAILPROOFAI_TELEMETRY_DISABLED: "1",
  };
  // The installer resolves the CLI from PATH, as on a user's machine.
  delete childEnv.FAILPROOFAI_BINARY_OVERRIDE;
  // The child is the real CLI in a scratch HOME, not a test process: the
  // under-test write guard (which reads VITEST) would refuse its agent configs.
  for (const key of Object.keys(childEnv)) if (key.startsWith("VITEST")) delete childEnv[key];
  return spawnSync("bun", [resolve(REPO, "bin/failproofai.mjs"), "policies", "--install", "--cli", "claude", "--scope", "user"], {
    env: childEnv,
    cwd: env.home,
    encoding: "utf8",
    timeout: 60_000,
  });
}

describe("Self Reports registration from policies --install", () => {
  it("registers this CLI's own entry, not an older failproofai earlier on PATH", () => {
    const env = setup();
    const result = install(env);
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const claude = JSON.parse(readFileSync(resolve(env.home, ".claude.json"), "utf8")) as {
      mcpServers?: Record<string, { command?: string; args?: string[] }>;
    };
    const entry = claude.mcpServers?.failproofai_local;
    expect(entry?.command).toBe(resolve(env.pkg, "dist", "cli.mjs"));
    expect(entry?.command).not.toBe(resolve(env.stub, "failproofai"));
    expect(entry?.args).toEqual(["mcp", "--agent", "claude"]);
  }, 90_000);
});
