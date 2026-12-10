// @vitest-environment node
//
// `harness add` / `harness remove` / the update refresh, against a local HTTP
// server standing in for GitHub releases of FailproofAI/harnesses. HOME and the
// failproofai home both point into a temp dir: these tests write real files.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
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
import { settingsLockTarget, isHarnessPackCli, readInstalledHarnesses, recordInstalledHarness, withHarnessLock } from "../../src/hooks/harness-pack/store";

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

/**
 * Child scripts are FIXED text; every value they need arrives in the
 * environment (FP_T_*), so nothing is ever spliced into code a child runs.
 */
const RECORD_SCRIPT = `
  const { recordInstalledHarness } = await import(process.env.FP_T_MODULE);
  const manifest = JSON.parse(process.env.FP_T_MANIFEST);
  const id = process.env.FP_T_ID;
  recordInstalledHarness({ id, version: "v", source: "s", manifest: { ...manifest, id }, installedAt: "t", hooks: [] });
`;
const ADD_SCRIPT = `
  const { addHarnessPack } = await import(process.env.FP_T_MODULE);
  const args = JSON.parse(process.env.FP_T_ARGS);
  const res = await addHarnessPack(args, { binaryPath: () => process.env.FP_T_BIN, cwd: () => process.env.FP_T_CWD });
  process.exit(res.exitCode);
`;
const runChild = (script: string, vars: Record<string, string>) =>
  spawn("bun", ["-e", script], { env: { ...process.env, ...vars }, stdio: "ignore" });

/** A child's exit code; rejects when it could not even be started. */
const exited = (c: ReturnType<typeof spawn>) =>
  new Promise<number>((resolveExit, reject) => {
    c.once("error", reject);
    c.once("exit", (code) => resolveExit(code ?? 1));
  });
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
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe(`"${BIN}" --hook PreToolUse --cli adal --release aaaaaaaaaaaa`);
  });

  it("installs project scope through npx, into the project", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    const res = await addHarnessPack(["adal", "--scope", "project"], deps);
    expect(res.exitCode).toBe(0);
    const settings = JSON.parse(readFileSync(join(scratch, "proj", ".adal", "settings.json"), "utf8"));
    expect(settings.hooks.Stop[0].hooks[0].command).toBe("npx -y failproofai --hook Stop --cli adal --release aaaaaaaaaaaa");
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

  it("records the harness before writing its first hook, so a hook firing meanwhile is answered as the pack", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    let recognisedWhileWriting: boolean | null = null;
    const res = await addHarnessPack(["adal"], {
      ...deps,
      binaryPath: () => {
        // Called while the hooks are being written.
        recognisedWhileWriting = isHarnessPackCli("adal");
        return BIN;
      },
    });
    expect(res.exitCode).toBe(0);
    expect(recognisedWhileWriting).toBe(true);
  });

  // Root ignores directory modes, so this one only means something as a user.
  it.skipIf(process.getuid?.() === 0)("writes no hooks when the record write fails after a good read", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    const records = join(process.env.FAILPROOFAI_HARNESS_DIR!, "records");
    mkdirSync(records, { recursive: true });
    chmodSync(records, 0o500);
    try {
      const res = await addHarnessPack(["adal"], deps);
      expect(res.exitCode).toBe(1);
      expect(existsSync(settingsFile())).toBe(false);
    } finally {
      chmodSync(records, 0o700);
    }
  });

  it("moves every recorded site when an add brings a new release", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    publish("bbbbbbbbbbbb", [{ manifest: { ...ADAL, events: { ...(ADAL.events as object), SessionStart: "SessionStart" } } }]);
    expect((await addHarnessPack(["adal", "--scope", "project"], deps)).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).hooks.SessionStart).toBeDefined();
    expect(readInstalledHarnesses().records.adal?.hooks).toHaveLength(2);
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

describe("the installed record", () => {
  const dir = () => process.env.FAILPROOFAI_HARNESS_DIR!;

  it("treats a record that does not read as this harness's as declared and broken, never as unknown", () => {
    mkdirSync(join(dir(), "records"), { recursive: true });
    writeFileSync(join(dir(), "records", "adal.json"), "[]");
    const installed = readInstalledHarnesses();
    expect(installed.state).toBe("ok");
    expect(installed.state === "ok" && installed.errors.adal).toMatch(/not a record of harness adal/);
    expect(isHarnessPackCli("adal")).toBe(true);
    expect(isHarnessPackCli("nope")).toBe(false);
  });

  it("remembers each native event's canonical event and protocol in the sidecar", () => {
    const older = { ...ADAL, respondAs: "goose", events: { BeforeTool: "PreToolUse" } };
    recordInstalledHarness({ id: "adal", version: "v", source: "s", manifest: ADAL as never, installedAt: "t", hooks: [], pending: true, previous: [older as never] });
    const sidecar = JSON.parse(readFileSync(join(dir(), "protocols", "adal"), "utf8"));
    expect(sidecar.respondAs).toBe("claude");
    expect(sidecar.events.BeforeTool).toEqual({ event: "PreToolUse", respondAs: "goose" });
    expect(sidecar.events.UserPromptSubmit).toEqual({ event: "UserPromptSubmit", respondAs: "claude" });
  });

  it("keeps one file per harness, with its protocol beside it", () => {
    const rec = (id: string) => ({ id, version: "v", source: "s", manifest: { ...ADAL, id, respondAs: "goose" }, installedAt: "t", hooks: [] });
    recordInstalledHarness(rec("adal") as never);
    recordInstalledHarness(rec("other") as never);
    expect(Object.keys(readInstalledHarnesses().records).sort()).toEqual(["adal", "other"]);
    expect(JSON.parse(readFileSync(join(dir(), "protocols", "adal"), "utf8")).respondAs).toBe("goose");
  });

  it("keeps every record when many processes record different harnesses at once", () => {
    const store = resolve(__dirname, "../../src/hooks/harness-pack/store.ts");
    const ids = Array.from({ length: 8 }, (_, i) => `racer-${i}`);
    const children = ids.map((id) =>
      runChild(RECORD_SCRIPT, { FP_T_MODULE: store, FP_T_MANIFEST: JSON.stringify(ADAL), FP_T_ID: id }),
    );
    return Promise.all(children.map(exited)).then((codes) => {
      expect(codes.every((c) => c === 0)).toBe(true);
      expect(Object.keys(readInstalledHarnesses().records).sort()).toEqual([...ids].sort());
    });
  }, 30_000);

  it("keeps every hook site when the same harness is added at several scopes at once", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    const cli = resolve(__dirname, "../../src/hooks/harness-pack/cli.ts");
    const sites = [
      { scope: "user", cwd: join(scratch, "proj") },
      { scope: "project", cwd: join(scratch, "proj-a") },
      { scope: "project", cwd: join(scratch, "proj-b") },
      { scope: "project", cwd: join(scratch, "proj-c") },
    ];
    for (const site of sites) mkdirSync(site.cwd, { recursive: true });
    const children = sites.map((site) =>
      runChild(ADD_SCRIPT, {
        FP_T_MODULE: cli,
        FP_T_ARGS: JSON.stringify(["adal", "--scope", site.scope]),
        FP_T_BIN: BIN,
        FP_T_CWD: site.cwd,
      }),
    );
    const codes = await Promise.all(children.map(exited));
    expect(codes).toEqual([0, 0, 0, 0]);
    const hooks = readInstalledHarnesses().records.adal!.hooks;
    expect(hooks).toHaveLength(4);
    expect(hooks.filter((h) => h.scope === "project").map((h) => h.cwd).sort()).toEqual(
      [join(scratch, "proj-a"), join(scratch, "proj-b"), join(scratch, "proj-c")],
    );
  }, 60_000);

  it("keeps both packs' hooks when two packs sharing a settings file are added at once", async () => {
    const other = { ...ADAL, id: "other", displayName: "Other" };
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }, { manifest: other }]);
    const cli = resolve(__dirname, "../../src/hooks/harness-pack/cli.ts");
    const children = ["adal", "other", "adal", "other"].map((id) =>
      runChild(ADD_SCRIPT, { FP_T_MODULE: cli, FP_T_ARGS: JSON.stringify([id]), FP_T_BIN: BIN, FP_T_CWD: scratch }),
    );
    expect(await Promise.all(children.map(exited))).toEqual([0, 0, 0, 0]);
    const pre = JSON.parse(readFileSync(settingsFile(), "utf8")).hooks.PreToolUse as Array<{ hooks: Array<{ command: string }> }>;
    const commands = pre.flatMap((g) => g.hooks.map((h) => h.command));
    expect(commands.filter((c) => / --cli adal( --release \S+)?$/.test(c))).toHaveLength(1);
    expect(commands.filter((c) => / --cli other( --release \S+)?$/.test(c))).toHaveLength(1);
  }, 60_000);

  it.skipIf(process.getuid?.() === 0)("refuses the lock when the ticket directory cannot be listed", async () => {
    const locks = join(dir(), "locks", "adal");
    mkdirSync(locks, { recursive: true });
    chmodSync(locks, 0o300); // may create entries, may not list them
    try {
      await expect(withHarnessLock("adal", async () => 1)).rejects.toThrow();
    } finally {
      chmodSync(locks, 0o700);
    }
  });

  it("treats a project hook location that is not absolute as unreadable, so remove keeps it", async () => {
    mkdirSync(join(dir(), "records"), { recursive: true });
    for (const cwd of ["", "relative/dir"]) {
      writeFileSync(
        join(dir(), "records", "adal.json"),
        JSON.stringify({ id: "adal", version: "v", source: "s", manifest: ADAL, installedAt: "t", hooks: [{ scope: "project", cwd }] }),
      );
      expect(readInstalledHarnesses().state === "ok" && readInstalledHarnesses().errors.adal).toMatch(/no absolute directory/);
      expect((await removeHarnessPack(["adal"])).exitCode).toBe(1);
      expect(existsSync(join(dir(), "records", "adal.json"))).toBe(true);
    }
  });

  it("treats a record with no hook locations as unreadable, so remove keeps it", async () => {
    mkdirSync(join(dir(), "records"), { recursive: true });
    const { hooks: _hooks, ...noHooks } = { id: "adal", version: "v", source: "s", manifest: ADAL, installedAt: "t", hooks: [] };
    void _hooks;
    writeFileSync(join(dir(), "records", "adal.json"), JSON.stringify(noHooks));
    expect(readInstalledHarnesses().state === "ok" && readInstalledHarnesses().errors.adal).toMatch(/no list of hook locations/);
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(1);
    expect(existsSync(join(dir(), "records", "adal.json"))).toBe(true);
  });

  it("never lets two holders of one harness's lock overlap", async () => {
    let inside = 0;
    let overlapped = false;
    const hold = () =>
      withHarnessLock("adal", async () => {
        inside++;
        if (inside > 1) overlapped = true;
        await new Promise((r) => setTimeout(r, 15));
        inside--;
      });
    await Promise.all([hold(), hold(), hold(), hold()]);
    expect(overlapped).toBe(false);
  });

  it("never takes a live holder's ticket, however old it is", async () => {
    const locks = join(dir(), "locks", "adal");
    mkdirSync(locks, { recursive: true });
    // This test's own pid is alive; the ticket says it has held the lock for an hour.
    const held = join(locks, `${process.pid}-paused.ticket`);
    writeFileSync(held, JSON.stringify({ pid: process.pid, at: Date.now() - 3_600_000, choosing: false, number: 1 }));
    process.env.FAILPROOFAI_HARNESS_LOCK_WAIT_MS = "300";
    try {
      let entered = false;
      await expect(withHarnessLock("adal", async () => { entered = true; })).rejects.toThrow(/try again/);
      expect(entered).toBe(false);
      expect(existsSync(held)).toBe(true);
    } finally {
      delete process.env.FAILPROOFAI_HARNESS_LOCK_WAIT_MS;
      rmSync(held, { force: true });
    }
  });

  it("clears a ticket whose process is gone, and only that one", async () => {
    const locks = join(dir(), "locks", "adal");
    mkdirSync(locks, { recursive: true });
    // A dead process that crashed while still choosing would otherwise block forever.
    writeFileSync(join(locks, "999999-dead.ticket"), JSON.stringify({ pid: 999999, at: Date.now(), choosing: true, number: 0 }));
    expect(await withHarnessLock("adal", async () => 42)).toBe(42);
    expect(existsSync(join(locks, "999999-dead.ticket"))).toBe(false);
  });

  it("refuses to remove a harness whose record cannot be read, naming the repair", async () => {
    mkdirSync(join(dir(), "records"), { recursive: true });
    writeFileSync(join(dir(), "records", "adal.json"), "{ broken");
    const res = await removeHarnessPack(["adal"]);
    expect(res.exitCode).toBe(1);
    expect(text(res.lines)).toMatch(/harness add adal/);
    expect(existsSync(join(dir(), "records", "adal.json"))).toBe(true);
  });
});

describe("recovering an unreadable record", () => {
  it("re-adds every earlier hook site from the sidecar, so remove still finds them all", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    await addHarnessPack(["adal", "--scope", "project"], deps);
    const projectFile = join(scratch, "proj", ".adal", "settings.json");
    writeFileSync(join(process.env.FAILPROOFAI_HARNESS_DIR!, "records", "adal.json"), "{ corrupted");
    // remove refuses and names the repair; the repair is a re-add at one scope.
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(1);
    expect((await addHarnessPack(["adal"], deps)).exitCode).toBe(0);
    const hooks = readInstalledHarnesses().records.adal!.hooks;
    expect(hooks).toEqual(expect.arrayContaining([{ scope: "user" }, { scope: "project", cwd: join(scratch, "proj") }]));
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(0);
    for (const f of [settingsFile(), projectFile]) expect(readFileSync(f, "utf8")).not.toContain("--cli adal");
  });

  it("refuses to re-add over an unreadable record with no sidecar, unless --replace", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    await addHarnessPack(["adal", "--scope", "project"], deps);
    writeFileSync(join(process.env.FAILPROOFAI_HARNESS_DIR!, "records", "adal.json"), "{ corrupted");
    rmSync(join(process.env.FAILPROOFAI_HARNESS_DIR!, "protocols", "adal"), { force: true });
    const refused = await addHarnessPack(["adal"], deps);
    expect(refused.exitCode).toBe(1);
    expect(refused.lines.join("\n")).toMatch(/--replace/);
    expect((await addHarnessPack(["adal", "--replace"], deps)).exitCode).toBe(0);
  });

  it("cleans the locations of a previous release whose manifest no longer parses", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    const record = readInstalledHarnesses().records.adal!;
    // A pending move whose previous manifest is damaged (apiVersion 99).
    recordInstalledHarness({
      ...record, version: "bbbbbbbbbbbb", manifest: moved as never, pending: true,
      previous: [{ ...(record.manifest as object), apiVersion: 99 }] as never, previousVersions: ["aaaaaaaaaaaa"],
    });
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    expect((await refreshHarnessPacks(deps)).ok).toBe(true);
    expect(readFileSync(settingsFile(), "utf8")).not.toContain("--cli adal");
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(0);
    for (const f of [settingsFile(), join(home, ".adal", "hooks.json")]) expect(readFileSync(f, "utf8")).not.toContain("--cli adal");
  });

  it("keeps the hooks when an invalid previous manifest names the live settings file", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const record = readInstalledHarnesses().records.adal!;
    recordInstalledHarness({
      ...record, version: "bbbbbbbbbbbb", pending: true,
      previous: [{ ...(record.manifest as object), apiVersion: 99 }] as never, previousVersions: ["aaaaaaaaaaaa"],
    });
    publish("bbbbbbbbbbbb", [{ manifest: ADAL }]);
    expect((await refreshHarnessPacks(deps)).ok).toBe(true);
    expect(readFileSync(settingsFile(), "utf8")).toContain("--cli adal");
  });

  it("keeps the hooks through two failed updates over an invalid previous manifest", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const next = { ...ADAL, events: { ...(ADAL.events as object), SessionStart: "SessionStart" } };
    const record = readInstalledHarnesses().records.adal!;
    recordInstalledHarness({
      ...record, version: "bbbbbbbbbbbb", manifest: next as never, pending: true,
      previous: [{ ...(record.manifest as object), apiVersion: 99 }] as never, previousVersions: ["aaaaaaaaaaaa"],
    });
    publish("bbbbbbbbbbbb", [{ manifest: next }]);
    const settings = JSON.parse(readFileSync(settingsFile(), "utf8"));
    settings.hooks.SessionStart = { not: "a list" };
    writeFileSync(settingsFile(), JSON.stringify(settings));
    expect((await refreshHarnessPacks(deps)).ok).toBe(false);
    expect((await refreshHarnessPacks(deps)).ok).toBe(false);
    expect(readFileSync(settingsFile(), "utf8")).toContain("--cli adal");
    expect(readInstalledHarnesses().records.adal?.strays ?? []).toEqual([]);
  });

  it("keeps the hooks when an invalid current manifest is re-added at the same path", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const recordFile = join(process.env.FAILPROOFAI_HARNESS_DIR!, "records", "adal.json");
    const broken = JSON.parse(readFileSync(recordFile, "utf8"));
    broken.manifest.apiVersion = 99;
    writeFileSync(recordFile, JSON.stringify(broken));
    expect((await addHarnessPack(["adal"], deps)).exitCode).toBe(0);
    expect(readFileSync(settingsFile(), "utf8")).toContain("--cli adal");
  });

  it("keeps the new hooks when an invalid manifest's old path is a symlink to the new file", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    symlinkSync(settingsFile(), join(home, ".adal", "hooks.json"));
    const recordFile = join(process.env.FAILPROOFAI_HARNESS_DIR!, "records", "adal.json");
    const broken = JSON.parse(readFileSync(recordFile, "utf8"));
    broken.manifest.apiVersion = 99;
    writeFileSync(recordFile, JSON.stringify(broken));
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    expect((await addHarnessPack(["adal"], deps)).exitCode).toBe(0);
    expect(readFileSync(join(home, ".adal", "hooks.json"), "utf8")).toContain("--cli adal");
  });

  it("locks one settings file once, whatever name (symlink, dangling link, linked parent) reaches it", () => {
    const real = join(scratch, "real.json");
    writeFileSync(real, "{}");
    symlinkSync(real, join(scratch, "alias.json"));
    symlinkSync(join(scratch, "later.json"), join(scratch, "dangling.json"));
    symlinkSync(scratch, join(home, "linkdir"));
    expect(settingsLockTarget(join(scratch, "alias.json"))).toBe(settingsLockTarget(real));
    expect(settingsLockTarget(join(home, "linkdir", "real.json"))).toBe(settingsLockTarget(real));
    expect(settingsLockTarget(join(scratch, "dangling.json"))).toBe(settingsLockTarget(join(scratch, "later.json")));
  });

  it("keeps the new hooks when a recovered old path is a symlink to the new file", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    symlinkSync(settingsFile(), join(home, ".adal", "hooks.json"));
    writeFileSync(join(process.env.FAILPROOFAI_HARNESS_DIR!, "records", "adal.json"), "{ corrupted");
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    expect((await addHarnessPack(["adal"], deps)).exitCode).toBe(0);
    expect(readFileSync(join(home, ".adal", "hooks.json"), "utf8")).toContain("--cli adal");
  });

  it("cleans the old file of a recovered site whose path the new release moved", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    writeFileSync(join(process.env.FAILPROOFAI_HARNESS_DIR!, "records", "adal.json"), "{ corrupted");
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    expect((await addHarnessPack(["adal"], deps)).exitCode).toBe(0);
    expect(readFileSync(settingsFile(), "utf8")).not.toContain("--cli adal");
    expect(readFileSync(join(home, ".adal", "hooks.json"), "utf8")).toContain("--cli adal");
    expect(readInstalledHarnesses().records.adal?.pending).toBeUndefined();
  });
});

describe("releases kept after an update", () => {
  it("keeps the replaced release (and only a few) once the update completes", async () => {
    for (const tag of ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd", "eeeeeeeeeeee"]) {
      publish(tag, [{ manifest: { ...ADAL, displayName: `AdaL ${tag}` } }]);
      if (tag === "aaaaaaaaaaaa") await addHarnessPack(["adal"], deps);
      else expect((await refreshHarnessPacks(deps)).ok).toBe(true);
    }
    const record = readInstalledHarnesses().records.adal!;
    expect(record.pending).toBeUndefined();
    expect(record.previousVersions).toEqual(["bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd"]);
  });

  it("cleans a re-add's old locations from the sidecar when the recorded manifest no longer parses", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const recordFile = join(process.env.FAILPROOFAI_HARNESS_DIR!, "records", "adal.json");
    const broken = JSON.parse(readFileSync(recordFile, "utf8"));
    broken.manifest.apiVersion = 99;
    writeFileSync(recordFile, JSON.stringify(broken));
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    expect((await addHarnessPack(["adal"], deps)).exitCode).toBe(0);
    expect(readFileSync(settingsFile(), "utf8")).not.toContain("--cli adal");
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(0);
    for (const f of [settingsFile(), join(home, ".adal", "hooks.json")]) expect(readFileSync(f, "utf8")).not.toContain("--cli adal");
  });
});

describe("policy packs scoped to a harness", () => {
  it("accepts an installed harness id in --cli, and still refuses an unknown one", async () => {
    const { parseCliList } = await import("../../src/hooks/pack-cli");
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    expect(parseCliList(["--cli", "claude,adal"])).toEqual({ clis: ["claude", "adal"] });
    expect(parseCliList(["--cli", "nope"])).toHaveProperty("error");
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

  it("repairs a missing adapter on the same release", async () => {
    const adapter = "export default {};\n";
    publish("aaaaaaaaaaaa", [{ manifest: ADAL, adapter }]);
    await addHarnessPack(["adal"], deps);
    const file = join(process.env.FAILPROOFAI_HARNESS_DIR!, "adapters", `${sha(adapter)}.mjs`);
    rmSync(file);
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(true);
    expect(text(res.lines)).toContain("adal  repaired at aaaaaaaaaaaa");
    expect(existsSync(file)).toBe(true);
  });

  it("leaves a failed update pending, so the next update retries every site", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    publish("bbbbbbbbbbbb", [{ manifest: { ...ADAL, events: { ...(ADAL.events as object), SessionStart: "SessionStart" } } }]);
    const settings = JSON.parse(readFileSync(settingsFile(), "utf8"));
    settings.hooks.SessionStart = { not: "a list" };
    writeFileSync(settingsFile(), JSON.stringify(settings));
    const failed = await refreshHarnessPacks(deps);
    expect(failed.ok).toBe(false);
    expect(readInstalledHarnesses().records.adal).toMatchObject({ version: "bbbbbbbbbbbb", pending: true });
    expect(text(harnessPackListLines())).toMatch(/update incomplete/);
    delete settings.hooks.SessionStart;
    writeFileSync(settingsFile(), JSON.stringify(settings));
    const retried = await refreshHarnessPacks(deps);
    expect(retried.ok).toBe(true);
    expect(readInstalledHarnesses().records.adal?.pending).toBeUndefined();
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).hooks.SessionStart[0].hooks[0].command).toContain("--cli adal");
  });

  it("finishes an update that was interrupted after its record was written", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const next = { ...ADAL, events: { ...(ADAL.events as object), SessionStart: "SessionStart" } };
    publish("bbbbbbbbbbbb", [{ manifest: next }]);
    // What a process killed right after writing the pending record leaves.
    const record = readInstalledHarnesses().records.adal!;
    recordInstalledHarness({ ...record, version: "bbbbbbbbbbbb", manifest: next as never, pending: true });
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(true);
    expect(readInstalledHarnesses().records.adal?.pending).toBeUndefined();
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).hooks.SessionStart).toBeDefined();
  });

  it("moves hooks out of a path the new release no longer uses", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    expect((await refreshHarnessPacks(deps)).ok).toBe(true);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toEqual({});
    expect(JSON.parse(readFileSync(join(home, ".adal", "hooks.json"), "utf8")).hooks.PreToolUse).toBeDefined();
    await removeHarnessPack(["adal"]);
    expect(JSON.parse(readFileSync(join(home, ".adal", "hooks.json"), "utf8"))).toEqual({});
  });

  it("keeps a partly moved update fail-closed and removable", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    await addHarnessPack(["adal", "--scope", "project"], deps);
    // The new release moves the user file and maps one more event.
    const next = {
      ...ADAL,
      events: { ...(ADAL.events as object), SessionStart: "SessionStart" },
      install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json", project: "{cwd}/.adal/settings.json" } },
    };
    publish("bbbbbbbbbbbb", [{ manifest: next }]);
    // The project file refuses the new event, so the update fails partway.
    const projectFile = join(scratch, "proj", ".adal", "settings.json");
    const project = JSON.parse(readFileSync(projectFile, "utf8"));
    project.hooks.SessionStart = { not: "a list" };
    writeFileSync(projectFile, JSON.stringify(project));
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(false);
    // The record names the new release, so the moved site's new event is mapped
    // (checked, never an unmapped allow), and it is pending, so update retries.
    const record = readInstalledHarnesses().records.adal!;
    expect(record).toMatchObject({ version: "bbbbbbbbbbbb", pending: true });
    expect(record.manifest.events.SessionStart).toBe("SessionStart");
    expect(JSON.parse(readFileSync(join(home, ".adal", "hooks.json"), "utf8")).hooks.SessionStart).toBeDefined();
    // And remove leaves no hook of ours anywhere.
    delete project.hooks.SessionStart;
    writeFileSync(projectFile, JSON.stringify(project));
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(0);
    for (const f of [settingsFile(), join(home, ".adal", "hooks.json"), projectFile]) {
      expect(readFileSync(f, "utf8")).not.toContain("--cli adal");
    }
  });

  it("records the old location of a site that failed to move, and remove cleans it", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    // The new file cannot be written, so the move fails after the old hooks were read.
    mkdirSync(join(home, ".adal"), { recursive: true });
    writeFileSync(join(home, ".adal", "hooks.json"), "{ not json");
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(false);
    // The new file was written first and failed, so the old hooks are still
    // working; and the record is pending, still knowing the release it replaces.
    expect(readFileSync(settingsFile(), "utf8")).toContain("--cli adal");
    const record = readInstalledHarnesses().records.adal!;
    expect(record.pending).toBe(true);
    expect(record.previous?.[0]?.install.scopes.user).toBe("~/.adal/settings.json");
    writeFileSync(join(home, ".adal", "hooks.json"), "{}");
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(0);
    expect(readFileSync(settingsFile(), "utf8")).not.toContain("--cli adal");
  });

  it("finishes a path move that was interrupted before it touched the old file", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: moved }]);
    // What a process killed right after writing the pending record leaves:
    // the record names the new path, the hooks are still at the old one.
    const record = readInstalledHarnesses().records.adal!;
    recordInstalledHarness({ ...record, version: "bbbbbbbbbbbb", manifest: moved as never, pending: true, previous: [record.manifest] });
    expect(readFileSync(settingsFile(), "utf8")).toContain("--cli adal");
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(true);
    expect(readFileSync(settingsFile(), "utf8")).not.toContain("--cli adal");
    expect(readFileSync(join(home, ".adal", "hooks.json"), "utf8")).toContain("--cli adal");
    const after = readInstalledHarnesses().records.adal!;
    expect(after.pending).toBeUndefined();
    // Kept for hooks of agents still running from before the update.
    expect(after.previous).toHaveLength(1);
  });

  it("removes hooks from the old location of an interrupted path move", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const moved = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/hooks.json" } } };
    const record = readInstalledHarnesses().records.adal!;
    recordInstalledHarness({ ...record, version: "bbbbbbbbbbbb", manifest: moved as never, pending: true, previous: [record.manifest] });
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(0);
    expect(readFileSync(settingsFile(), "utf8")).not.toContain("--cli adal");
  });

  it("stays pending, keeping the old releases, while a stray cannot be cleaned", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const stray = join(home, ".adal", "broken.json");
    writeFileSync(stray, "{ not json");
    const record = readInstalledHarnesses().records.adal!;
    const older = { ...record.manifest, events: { ...record.manifest.events, BeforeTool: "PreToolUse" as const } };
    recordInstalledHarness({ ...record, pending: true, previous: [older], strays: [{ path: stray, schema: "claude-nested" }] });
    const res = await refreshHarnessPacks(deps);
    expect(res.ok).toBe(false);
    expect(text(res.lines)).toMatch(/update incomplete: could not clean .*broken\.json/);
    const after = readInstalledHarnesses().records.adal!;
    expect(after.pending).toBe(true);
    expect(after.previous).toHaveLength(1);
    expect(after.strays).toEqual([{ path: stray, schema: "claude-nested" }]);
  });

  it("does not roll a record back to a release it looked up before an add moved it on", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    // Make the record not current, so refresh would act on it.
    const record = readInstalledHarnesses().records.adal!;
    recordInstalledHarness({ ...record, version: "0000000000aa" });
    let release!: () => void;
    const held = withHarnessLock("adal", () => new Promise<void>((r) => { release = r; }));
    await new Promise((r) => setTimeout(r, 50));
    const refreshing = refreshHarnessPacks(deps);
    await new Promise((r) => setTimeout(r, 300));
    // An add installs a newer release while refresh waits for the lock.
    recordInstalledHarness({ ...record, version: "bbbbbbbbbbbb" });
    release();
    await held;
    await refreshing;
    expect(readInstalledHarnesses().records.adal?.version).toBe("bbbbbbbbbbbb");
  });

  it("keeps the hooks when a release moves them to another name for the same file", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    symlinkSync(settingsFile(), join(home, ".adal", "alias.json"));
    const aliased = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/alias.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: aliased }]);
    expect((await refreshHarnessPacks(deps)).ok).toBe(true);
    expect(readFileSync(settingsFile(), "utf8")).toContain("--hook PreToolUse --cli adal");
  });

  it("cleans hooks left in a recorded stray file on remove", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal"], deps);
    const stray = join(home, ".adal", "old-hooks.json");
    writeFileSync(stray, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `"${BIN}" --hook Stop --cli adal` }] }] } }));
    const record = readInstalledHarnesses().records.adal!;
    recordInstalledHarness({ ...record, strays: [{ path: stray, schema: "claude-nested" }] });
    expect((await removeHarnessPack(["adal"])).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(stray, "utf8"))).toEqual({});
  });

  it("drops a scope the new release removed, taking its hooks out", async () => {
    publish("aaaaaaaaaaaa", [{ manifest: ADAL }]);
    await addHarnessPack(["adal", "--scope", "project"], deps);
    const userOnly = { ...ADAL, install: { ...(ADAL.install as object), scopes: { user: "~/.adal/settings.json" } } };
    publish("bbbbbbbbbbbb", [{ manifest: userOnly }]);
    expect((await refreshHarnessPacks(deps)).ok).toBe(true);
    expect(readInstalledHarnesses().records.adal?.hooks).toEqual([]);
    expect(JSON.parse(readFileSync(join(scratch, "proj", ".adal", "settings.json"), "utf8"))).toEqual({});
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
