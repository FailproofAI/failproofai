// @vitest-environment node
/**
 * The `pack` command's OUTPUT, which is the only thing this layer owns.
 *
 * Two behaviours here are deliberate rather than incidental: a partially-taken
 * pack names what it left out (a count reads as fine right up until someone
 * discovers which ones), and a pack that is installed but refuses to load exits
 * NON-ZERO — the machine is enforcing less than its manifest claims, which is
 * the state a person most needs told about.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { cpSync } from "node:fs";
import { POLICY_PACK_FIXTURE_DIR } from "../helpers/policy-pack-fixture";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { packAddSource, runPackCommand } from "@/src/hooks/pack-cli";

// Registers exactly what the manifest below declares. `pack list` imports the
// artifact now — a listing that reports a pack healthy while the machine denies
// every tool call because of it is worse than no listing — so a stub artifact
// IS the broken pack, not a stand-in for a working one.
const ARTIFACT = `
  import { customPolicies } from "failproofai";
  customPolicies.add({ name: "block-big-refund", description: "d",
    match: { events: ["PreToolUse"] }, fn: async () => ({ decision: "allow" }) });
  customPolicies.add({ name: "require-note", description: "d",
    match: { events: ["PreToolUse"] }, fn: async () => ({ decision: "allow" }) });
`;
const DIGEST = createHash("sha256").update(ARTIFACT).digest("hex");
const POLICIES = [
  { name: "block-big-refund", description: "Block big refunds", category: "Finance", defaultEnabled: true, match: {} },
  { name: "require-note", description: "Require a note", category: "Finance", defaultEnabled: true, match: {} },
];

let root: string;
let prev: string | undefined;
let prevPackageRoot: string | undefined;
let coreServer: Server;
let prevBase: string | undefined;
/** A package root carrying a freshly built `policy-pack/`, shared by the file. */
let packageRoot: string;

function install(over: Record<string, unknown> = {}): void {
  writeFileSync(
    join(root, "installed.json"),
    JSON.stringify({
      schemaVersion: 1,
      packs: [{
        id: "acme/finance", version: "1.2.0", source: "github:acme/finance@v1.2.0",
        entry: `artifacts/${DIGEST}.mjs`, sha256: DIGEST, policies: POLICIES, ...over,
      }],
    }),
  );
}

/**
 * A local stand-in for the core pack's GitHub release.
 *
 * `core` is a spelling of `FailproofAI/policies` now — the package carries no
 * copy, so these tests have to serve one. Built with the real
 * `build-policy-pack` script rather than a fixture, so what they install is the
 * artifact this repo actually publishes.
 */
beforeAll(async () => {
  packageRoot = mkdtempSync(join(tmpdir(), "fpai-pack-cli-pkg-"));
  const packDir = join(packageRoot, "policy-pack");
  // The pack's source moved to FailproofAI/policies; this is the frozen release
  // bundle of it (see __tests__/helpers/policy-pack-fixture.ts).
  cpSync(POLICY_PACK_FIXTURE_DIR, packDir, { recursive: true });
  const assets: Record<string, Buffer> = {
    "failproofai-pack.json": readFileSync(join(packDir, "failproofai-pack.json")),
    "failproofai-pack.mjs": readFileSync(join(packDir, "failproofai-pack.mjs")),
    SHA256SUMS: readFileSync(join(packDir, "SHA256SUMS")),
  };
  const version = (JSON.parse(assets["failproofai-pack.json"].toString()) as { version: string }).version;

  coreServer = createServer((req, res) => {
    const url = req.url ?? "";
    // A redirect, exactly as github.com answers it — which is how a tagless
    // source resolves with no second origin and no rate limit.
    if (url === "/FailproofAI/policies/releases/latest") {
      res.writeHead(302, { location: `/FailproofAI/policies/releases/tag/v${version}` }).end();
      return;
    }
    const m = url.match(/^\/FailproofAI\/policies\/releases\/download\/([^/]+)\/([^/]+)$/);
    const body = m ? assets[m[2]] : undefined;
    if (!body) {
      res.writeHead(404).end("no such asset");
      return;
    }
    res.writeHead(200).end(body);
  });
  await new Promise<void>((r) => coreServer.listen(0, "127.0.0.1", r));
}, 120_000);

afterAll(async () => {
  await new Promise<void>((r) => coreServer.close(() => r()));
  rmSync(packageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fpai-pack-cli-"));
  mkdirSync(join(root, "artifacts"), { recursive: true });
  writeFileSync(join(root, "artifacts", `${DIGEST}.mjs`), ARTIFACT);
  prev = process.env.FAILPROOFAI_PACK_DIR;
  process.env.FAILPROOFAI_PACK_DIR = root;
  // `core` reads the pack VENDORED in the package. Pointing at the repo root
  // works locally and fails in CI: `test` and `build` are separate jobs, so
  // `policy-pack/` does not exist there. Generate it, like the conformance test.
  prevPackageRoot = process.env.FAILPROOFAI_PACKAGE_ROOT;
  process.env.FAILPROOFAI_PACKAGE_ROOT = packageRoot;
  prevBase = process.env.FAILPROOFAI_PACK_BASE_URL;
  process.env.FAILPROOFAI_PACK_BASE_URL =
    `http://127.0.0.1:${(coreServer.address() as AddressInfo).port}`;
});

afterEach(() => {
  if (prev === undefined) delete process.env.FAILPROOFAI_PACK_DIR;
  else process.env.FAILPROOFAI_PACK_DIR = prev;
  if (prevPackageRoot === undefined) delete process.env.FAILPROOFAI_PACKAGE_ROOT;
  else process.env.FAILPROOFAI_PACKAGE_ROOT = prevPackageRoot;
  if (prevBase === undefined) delete process.env.FAILPROOFAI_PACK_BASE_URL;
  else process.env.FAILPROOFAI_PACK_BASE_URL = prevBase;
  rmSync(root, { recursive: true, force: true });
});

const text = (r: { lines: string[] }) => r.lines.join("\n");

describe("our own policies, named the way anyone else's are", () => {
  // There is no short name. `core` used to be one and was retired: a spelling
  // only WE can type makes our policies read as part of the tool rather than as
  // one pack among many, which is the distinction this surface exists to
  // remove. Ours is FETCHED like everyone's — which is why these tests stand up
  // a release server rather than pointing at a directory.
  it.each(["core", "failproofai", "official"])(
    "refuses `%s`, and names what to type instead",
    async (retired) => {
      const r = await runPackCommand(["add", retired]);
      expect(r.exitCode).not.toBe(0);
      expect(text(r)).toMatch(/FailproofAI\/policies/);
    },
  );

  // The add result is the redesign's (D14): one ✓ sentence with the count and
  // the reason, then how many are on per category. It names categories, not
  // policies, so these read the count and the category back.
  it("takes one policy by name, and does not read the flag's value as the source", async () => {
    const r = await runPackCommand(["add", "FailproofAI/policies", "--policy", "block-rm-rf"]);
    expect(r.exitCode).toBe(0);
    expect(text(r)).toMatch(/✓ Turned on 1 policy from FailproofAI\/policies@\S+: your selection\./);
    // block-rm-rf's own category, and nothing else.
    expect(text(r)).toMatch(/^ {2}dangerous commands 1$/m);
  });

  it("still takes --only, so anything scripted against it keeps working", async () => {
    const r = await runPackCommand(["add", "FailproofAI/policies", "--only", "block-rm-rf"]);
    expect(r.exitCode).toBe(0);
    expect(text(r)).toMatch(/✓ Turned on 1 policy from FailproofAI\/policies@\S+: your selection\./);
  });

  it("takes a whole category", async () => {
    const r = await runPackCommand(["add", "FailproofAI/policies", "--category", "dangerous-commands"]);
    expect(r.exitCode).toBe(0);
    expect(text(r)).toMatch(/✓ Turned on \d+ policies from FailproofAI\/policies@\S+: your selection\./);
    // Every one of them from that category, and only that category.
    expect(text(r)).toMatch(/^ {2}dangerous commands \d+$/m);
  });

  it("names the categories that exist when given one that does not", async () => {
    const r = await runPackCommand(["add", "FailproofAI/policies", "--category", "nope"]);
    expect(r.exitCode).toBe(1);
    expect(text(r)).toMatch(/no such category: nope/);
    expect(text(r)).toContain("dangerous-commands");
  });

  it("says how to take the rest when it did not install everything", async () => {
    // Deliberately narrowed (D14, D6): the design closes on the one command
    // that takes everything else; --policy and --category stay in the help.
    const r = await runPackCommand(["add", "FailproofAI/policies"]);
    expect(text(r)).toMatch(
      /^Turn on the other \d+ with failproofai policies add FailproofAI\/policies --all$/m,
    );
  });

  it("does not offer the rest once everything is on", async () => {
    const r = await runPackCommand(["add", "FailproofAI/policies", "--all"]);
    expect(text(r)).toMatch(/✓ Turned on \d+ policies from FailproofAI\/policies@\S+: everything in the pack\./);
    expect(text(r)).not.toContain("Turn on the other");
  });

  it("opens with the header and makes the pin visible on a tagless add", async () => {
    const r = await runPackCommand(["add", "FailproofAI/policies"]);
    expect(r.lines[0]).toMatch(/^failproof ai {2}v\S+ {2}· {2}Policies$/);
    expect(text(r)).toMatch(/^ {2}Pinned to github:FailproofAI\/policies@\S+, the newest release\.$/m);
  });
});

describe("pack list", () => {
  it("tells a user with no packs how to get one", async () => {
    const r = await runPackCommand(["list"]);
    expect(r.exitCode).toBe(0);
    expect(text(r)).toContain("No packs installed.");
    expect(text(r)).toContain("policies add github:owner/repo@tag");
  });

  it("marks every policy on or off, including the ones not taken", async () => {
    install({ enabled: ["block-big-refund"] });
    const r = await runPackCommand(["list"]);
    expect(r.exitCode).toBe(0);
    // Chips, not bare words: the state has to survive NO_COLOR, so it carries a
    // symbol and a word rather than a colour.
    expect(text(r)).toContain("✓ ON     block-big-refund");
    expect(text(r)).toContain("· OFF    require-note");
    expect(text(r)).toContain("github:acme/finance@v1.2.0");
  });

  it("exits non-zero and names a pack that will not load", async () => {
    // Enforcing less than the manifest claims. Reporting success here is how a
    // machine ends up quietly unprotected.
    install({ sha256: "0".repeat(64) });
    const r = await runPackCommand(["list"]);
    expect(r.exitCode).toBe(1);
    expect(text(r)).toContain("NOT LOADED");
    expect(text(r)).toContain("acme/finance");
  });

  it("defaults to list with no subcommand", async () => {
    expect((await runPackCommand([])).exitCode).toBe(0);
  });
});

describe("pack remove", () => {
  it("removes an installed pack", async () => {
    install();
    const r = await runPackCommand(["remove", "acme/finance"]);
    expect(r.exitCode).toBe(0);
    expect(text(r)).toContain("Removed acme/finance");
    expect(text(await runPackCommand(["list"]))).toContain("No packs installed.");
  });

  it("fails on an id that is not installed", async () => {
    const r = await runPackCommand(["remove", "nope/nope"]);
    expect(r.exitCode).toBe(1);
    expect(text(r)).toContain("No installed pack with id nope/nope");
  });

  it("needs an id", async () => {
    expect((await runPackCommand(["remove"])).exitCode).toBe(1);
  });
});

describe("pack add usage", () => {
  it("does not mistake separate flag values for the source", () => {
    expect(packAddSource(["--only", "block-refunds", "acme/support-agent"]))
      .toBe("acme/support-agent");
    expect(packAddSource(["--category", "finance", "acme/support-agent", "--all"]))
      .toBe("acme/support-agent");
    expect(packAddSource(["--only=block-refunds", "acme/support-agent"]))
      .toBe("acme/support-agent");
  });

  it("needs a source", async () => {
    const r = await runPackCommand(["add"]);
    expect(r.exitCode).toBe(1);
    expect(text(r)).toContain("Usage:");
  });

  it("rejects an empty --only rather than silently taking everything", async () => {
    const r = await runPackCommand(["add", "github:a/b@v1", "--only"]);
    expect(r.exitCode).toBe(1);
    expect(text(r)).toContain("at least one policy name");
  });

  it("reports a bad source as a failure, not a crash", async () => {
    const r = await runPackCommand(["add", "not-a-source"]);
    expect(r.exitCode).toBe(1);
    expect(text(r)).toContain("Could not install pack");
  });
});

describe("unknown subcommand", () => {
  it("lists what it accepts", async () => {
    const r = await runPackCommand(["frobnicate"]);
    expect(r.exitCode).toBe(1);
    expect(text(r)).toContain("add, remove, list");
  });
});
