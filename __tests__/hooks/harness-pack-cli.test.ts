// @vitest-environment node
//
// `harness add` / `harness remove` / the update refresh, against a local HTTP
// server standing in for GitHub releases of FailproofAI/harnesses. HOME and the
// failproofai home both point into a temp dir: these tests write real files.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";

const scratch = mkdtempSync(join(tmpdir(), "fp-harness-cli-"));
const home = join(scratch, "user");
mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.FAILPROOFAI_HOME = join(scratch, "fp");
process.env.FAILPROOFAI_HARNESS_DIR = join(scratch, "harnesses");

import { addHarnessPack, harnessPackListLines, refreshHarnessPacks, removeHarnessPack } from "../../src/hooks/harness-pack/cli";
import { readInstalledHarnesses } from "../../src/hooks/harness-pack/store";

const ADAL = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/harness-pack/adal.harness.json"), "utf8")) as Record<string, unknown>;
const BIN = "/opt/bin/failproofai";
const deps = { binaryPath: () => BIN, cwd: () => join(scratch, "proj") };

/** One release: tag → asset name → bytes. `latest` names the tag releases/latest redirects to. */
const releases: Record<string, Record<string, string>> = {};
let latest = "";
let server: Server;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function publish(tag: string, harnesses: Array<{ manifest: Record<string, unknown>; adapter?: string; status?: string }>, tamper?: string): void {
  const assets: Record<string, string> = {};
  assets["catalog.json"] = JSON.stringify({
    apiVersion: 1,
    commit: `${tag}0000`,
    harnesses: harnesses.map((h) => ({
      id: h.manifest.id,
      displayName: h.manifest.displayName,
      maintainer: (h.manifest.maintainer as { name: string }).name,
      status: h.status ?? "maintained",
      adapter: h.adapter !== undefined,
    })),
  });
  for (const h of harnesses) {
    assets[`${h.manifest.id}.harness.json`] = JSON.stringify(h.manifest);
    if (h.adapter !== undefined) assets[`${h.manifest.id}.adapter.mjs`] = h.adapter;
  }
  assets.SHA256SUMS = Object.entries(assets).map(([name, body]) => `${sha(body)}  ${name}`).join("\n") + "\n";
  if (tamper) assets[tamper] = assets[tamper] + " ";
  releases[tag] = assets;
  latest = tag;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    if (url === "/FailproofAI/harnesses/releases/latest") {
      if (!latest) return void res.writeHead(404).end();
      res.writeHead(302, { location: `/FailproofAI/harnesses/releases/tag/${latest}` }).end();
      return;
    }
    const m = url.match(/^\/FailproofAI\/harnesses\/releases\/download\/([^/]+)\/(.+)$/);
    const body = m ? releases[m[1]]?.[m[2]] : undefined;
    if (body === undefined) return void res.writeHead(404).end();
    res.writeHead(200).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.FAILPROOFAI_PACK_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(process.env.FAILPROOFAI_HARNESS_DIR!, { recursive: true, force: true });
  rmSync(join(home, ".adal"), { recursive: true, force: true });
  rmSync(join(scratch, "proj"), { recursive: true, force: true });
  for (const k of Object.keys(releases)) delete releases[k];
  latest = "";
});

const settingsFile = () => join(home, ".adal", "settings.json");
const text = (lines: string[]) => lines.join("\n");

describe("harness add", () => {
  it("installs from the newest release: record, hooks, and one line saying so", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    const res = await addHarnessPack(["adal"], deps);
    expect(res.exitCode).toBe(0);
    expect(text(res.lines)).toContain("Added AdaL (adal@aaaaaaaaaaaa), maintained by FailproofAI (seeking a maintainer). Hooks installed: user.");
    const installed = readInstalledHarnesses();
    expect(installed.state).toBe("ok");
    expect(installed.records.adal?.version).toBe("aaaaaaaaaaaa");
    expect(installed.records.adal?.hooks).toEqual([{ scope: "user" }]);
    const settings = JSON.parse(readFileSync(settingsFile(), "utf8"));
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe(`"${BIN}" --hook PreToolUse --cli adal`);
  });

  it("installs project scope through npx, into the project", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    const res = await addHarnessPack(["adal", "--scope", "project"], deps);
    expect(res.exitCode).toBe(0);
    const settings = JSON.parse(readFileSync(join(scratch, "proj", ".adal", "settings.json"), "utf8"));
    expect(settings.hooks.Stop[0].hooks[0].command).toBe("npx -y failproofai --hook Stop --cli adal");
    expect(readInstalledHarnesses().records.adal?.hooks).toEqual([{ scope: "project", cwd: join(scratch, "proj") }]);
  });

  it("stores an adapter content-addressed and records its digest", async () => {
    const adapter = "export default {};\n";
    publish("aaaaaaaaaaaa", [{ manifest: ADAL, adapter }]);
    expect((await addHarnessPack(["adal"], deps)).exitCode).toBe(0);
    expect(readInstalledHarnesses().records.adal?.adapter).toEqual({ digest: sha(adapter) });
    expect(existsSync(join(process.env.FAILPROOFAI_HARNESS_DIR!, "adapters", `${sha(adapter)}.mjs`))).toBe(true);
  });

  it("refuses a manifest that does not match SHA256SUMS, writing nothing", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }], "adal.harness.json");
    const res = await addHarnessPack(["adal"], deps);
    expect(res.exitCode).toBe(1);
    expect(text(res.lines)).toMatch(/does not match SHA256SUMS/);
    expect(readInstalledHarnesses().state).toBe("absent");
    expect(existsSync(settingsFile())).toBe(false);
  });

  it("names what is available when the harness is not in the catalog", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    const res = await addHarnessPack(["nope"], deps);
    expect(res.exitCode).toBe(1);
    expect(text(res.lines)).toMatch(/No harness named nope/);
    expect(text(res.lines)).toContain("adal");
  });

  it("lists the catalog when no harness is named", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL, status: "unmaintained" }]);
    const res = await addHarnessPack([], deps);
    expect(res.exitCode).toBe(1);
    expect(text(res.lines)).toMatch(/adal.*AdaL.*unmaintained/);
  });

  it("points a tier-1 id at the built-in install", async () => {
    const res = await addHarnessPack(["goose"], deps);
    expect(res.exitCode).toBe(1);
    expect(text(res.lines)).toMatch(/supported built in/);
  });

  it("warns, in one line, when the pack is marked unmaintained", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL, status: "unmaintained" }]);
    const res = await addHarnessPack(["adal"], deps);
    expect(res.exitCode).toBe(0);
    expect(text(res.lines)).toMatch(/marked unmaintained/);
  });

  it("does not record the harness when its config cannot be written", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    mkdirSync(join(home, ".adal"), { recursive: true });
    writeFileSync(settingsFile(), "{ not json");
    const res = await addHarnessPack(["adal"], deps);
    expect(res.exitCode).toBe(1);
    expect(readInstalledHarnesses().records.adal).toBeUndefined();
    expect(readFileSync(settingsFile(), "utf8")).toBe("{ not json");
  });
});

describe("harness remove", () => {
  it("takes its hooks out, keeps everyone else's, and forgets the record", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    mkdirSync(join(home, ".adal"), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "notify" }] }] } }));
    await addHarnessPack(["adal"], deps);
    const res = await removeHarnessPack(["adal"]);
    expect(res.exitCode).toBe(0);
    expect(text(res.lines)).toContain("Removed AdaL.");
    expect(readInstalledHarnesses().records.adal).toBeUndefined();
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toEqual({
      hooks: { Stop: [{ hooks: [{ type: "command", command: "notify" }] }] },
    });
  });

  it("says so when the harness is not installed", async () => {
    const res = await removeHarnessPack(["adal"]);
    expect(res.exitCode).toBe(1);
    expect(text(res.lines)).toMatch(/No harness named adal is installed/);
  });
});

describe("harness list", () => {
  it("shows an installed pack with its maintainer and version", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    expect(text(harnessPackListLines())).toMatch(/adal.*AdaL.*FailproofAI \(seeking a maintainer\).*aaaaaaaaaaaa.*ok/);
  });

  it("shows nothing when no pack is installed", () => {
    expect(harnessPackListLines()).toEqual([]);
  });
});

describe("refresh on update", () => {
  it("is a no-op with nothing installed, and touches no network", async () => {
    expect(await refreshHarnessPacks(deps)).toEqual({ lines: [], ok: true, changed: false });
  });

  it("moves an installed pack to the newest release and rewrites its hooks", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const next = { ...ADAL, events: { ...(ADAL.events as object), SessionStart: "SessionStart" } };
    publish("bbbbbbbbbbbb", [{ manifest: next }]);
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(true);
    expect(res.changed).toBe(true);
    expect(text(res.lines)).toContain("adal  updated aaaaaaaaaaaa → bbbbbbbbbbbb");
    expect(readInstalledHarnesses().records.adal?.version).toBe("bbbbbbbbbbbb");
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).hooks.SessionStart).toBeDefined();
  });

  it("says nothing when already current", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    expect(await refreshHarnessPacks(deps)).toEqual({ lines: [], ok: true, changed: false });
  });

  it("fails the update, keeping the installed version, when the release cannot be read", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    latest = "";
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(false);
    expect(readInstalledHarnesses().records.adal?.version).toBe("aaaaaaaaaaaa");
  });
});
