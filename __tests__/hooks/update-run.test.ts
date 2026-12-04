/**
 * The upgrade steps `update` runs, shared with `config`: the first setup on a
 * new version restarts running gateways so they load the plugin now on disk,
 * instead of leaving that to a `failproofai update` nobody knew to run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const svc = vi.hoisted(() => ({
  isDaemonSupportedPlatform: vi.fn(() => true),
  daemonServiceStatus: vi.fn(() => "running"),
  refreshDaemonToCliVersion: vi.fn(async () => ({ ok: true, lines: ["failproofaid 1.0.0 is already installed and running; nothing to update."] })),
  probeDaemonPolicyEvaluation: vi.fn(async () => true),
}));
const hermes = vi.hoisted(() => ({ runHermesUpdateMigration: vi.fn() }));
const gateways = vi.hoisted(() => ({
  restartHermesGateway: vi.fn(() => ({ host: "hermes", profile: "default", status: "restarting" })),
  restartOpenClawGateways: vi.fn(() => [] as unknown[]),
  openclawRestartLines: vi.fn((r: unknown[]) => (r.length > 0 ? ["OpenClaw:", "  openclaw/default  gateway restarting"] : [])),
}));
const corePack = vi.hoisted(() => ({
  installCorePackIfMissing: vi.fn(async (): Promise<{ status: string; lines: string[] }> => ({ status: "not-needed", lines: [] })),
}));
vi.mock("../../src/hooks/core-pack-migration", () => corePack);
const codexHooks = vi.hoisted(() => ({
  refreshCodexSystemHooks: vi.fn(
    (): {
      status: string;
      path?: string;
      runner?: string;
      reason?: string;
      migrated?: boolean;
      dropped?: Array<{ uid: number; reason: string }>;
    } => ({ status: "absent" }),
  ),
}));
vi.mock("../../src/hooks/daemon-service", () => svc);
vi.mock("../../src/hooks/hermes-update", () => hermes);
vi.mock("../../src/hooks/gateway-restart", () => gateways);
vi.mock("../../src/hooks/codex-system-hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/hooks/codex-system-hooks")>()),
  refreshCodexSystemHooks: codexHooks.refreshCodexSystemHooks,
}));

import {
  markUpdated,
  readGatewayReport,
  readUpdatedVersion,
  restartNewlyPlugged,
  runUpdateSteps,
  setupGatewayLine,
  setupNeedsUpdateSteps,
  type PluggedProfile,
} from "../../src/hooks/update-run";
import type { GatewayRestart } from "../../src/hooks/gateway-restart";

/** Hermes as `runHermesUpdateMigration` reports it, calling the restart it was handed. */
function hermesWith(status: "current" | "migrated" | "untouched") {
  hermes.runHermesUpdateMigration.mockImplementation(async (deps: { restartGateway?: (p: unknown) => { status: string } }) => {
    if (status === "untouched") return { ok: true, lines: [], profiles: [{ name: "default", status }] };
    const restart = deps.restartGateway?.({ name: "default", home: "/h" });
    const gw = restart?.status === "restarting" ? ", gateway restarting" : "";
    const label = status === "current" ? "already current" : "migrated — linked";
    return { ok: true, lines: ["Hermes:", `  hermes/default  ${label}${gw}`], profiles: [{ name: "default", status }] };
  });
}

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fp-update-run-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("FAILPROOFAI_HOME", join(home, ".failproofai"));
  svc.daemonServiceStatus.mockReturnValue("running");
  gateways.restartOpenClawGateways.mockReturnValue([]);
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("the version marker", () => {
  it("asks for the steps until this version has finished them, then stops asking", () => {
    const fp = home;
    expect(readUpdatedVersion(fp)).toBeNull();
    expect(setupNeedsUpdateSteps("1.0.16", fp)).toBe(true);
    markUpdated("1.0.16", fp);
    expect(readUpdatedVersion(fp)).toBe("1.0.16");
    expect(setupNeedsUpdateSteps("1.0.16", fp)).toBe(false);
    // The next npm upgrade asks again.
    expect(setupNeedsUpdateSteps("1.0.17", fp)).toBe(true);
    const file = join(home, ".failproofai", "state", "updated-version");
    expect(readFileSync(file, "utf8")).toBe("1.0.16\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("runUpdateSteps as config runs it (no layout, no daemon, restart)", () => {
  const AS_CONFIG = { layout: false, daemon: false, restart: true } as const;

  it("restarts running gateways onto the plugin on disk, printing nothing routine but keeping it for status", async () => {
    hermesWith("current");
    gateways.restartOpenClawGateways.mockReturnValue([{ host: "openclaw", profile: "default", status: "restarting" }]);
    const run = await runUpdateSteps(AS_CONFIG);
    expect(run.ok).toBe(true);
    expect(run.changed).toBe(true);
    expect(gateways.restartHermesGateway).toHaveBeenCalledTimes(1);
    expect(gateways.restartOpenClawGateways).toHaveBeenCalledTimes(1);
    expect(run.lines.join("\n")).not.toMatch(/Hermes|OpenClaw|gateway restarting|already current/);
    expect(readGatewayReport()?.rows).toEqual(["hermes/default  already current, gateway restarting", "openclaw/default  gateway restarting"]);
    // Setup already brought the daemon to this version.
    expect(svc.refreshDaemonToCliVersion).not.toHaveBeenCalled();
  });

  it("still prints a gateway the user has to restart by hand", async () => {
    hermesWith("current");
    gateways.restartHermesGateway.mockReturnValueOnce({ host: "hermes", profile: "default", status: "not-supervised" });
    gateways.restartOpenClawGateways.mockReturnValue([
      { host: "openclaw", profile: "default", status: "restarting" },
      { host: "openclaw", profile: "work", status: "failed" },
    ]);
    const run = await runUpdateSteps(AS_CONFIG);
    const text = run.lines.join("\n");
    expect(text).toContain("Hermes:");
    expect(text).toContain("OpenClaw:");
    expect(gateways.openclawRestartLines).toHaveBeenCalledWith([{ host: "openclaw", profile: "work", status: "failed" }]);
  });

  it("touches no gateway when the daemon is not running", async () => {
    hermesWith("current");
    svc.daemonServiceStatus.mockReturnValue("stopped");
    const run = await runUpdateSteps(AS_CONFIG);
    expect(gateways.restartHermesGateway).not.toHaveBeenCalled();
    expect(gateways.restartOpenClawGateways).not.toHaveBeenCalled();
    // "already current" with nothing restarted is not worth a report.
    expect(run.changed).toBe(false);
  });

  it("is silent on a machine without Hermes or OpenClaw", async () => {
    hermesWith("untouched");
    const run = await runUpdateSteps(AS_CONFIG);
    expect(run).toMatchObject({ ok: true, changed: false, lines: [] });
  });

  // An upgrade from a version that registered the MCP server in Hermes and
  // OpenClaw: those entries come out before any gateway restarts, so no
  // restarted gateway loads them again. The user's own servers stay.
  it("takes out Hermes' and OpenClaw's old Self Reports MCP entries before restarting their gateways", async () => {
    const hermesCfg = join(home, ".hermes", "config.yaml");
    const openclawCfg = join(home, ".openclaw", "openclaw.json");
    mkdirSync(dirname(hermesCfg), { recursive: true });
    mkdirSync(dirname(openclawCfg), { recursive: true });
    const cli = "/usr/local/bin/failproofai";
    writeFileSync(hermesCfg, `model: x\nmcp_servers:\n  failproofai_local:\n    url: http://127.0.0.1:4319/mcp?agent=hermes\n  mine:\n    command: node\n`);
    writeFileSync(
      openclawCfg,
      JSON.stringify({ mcp: { servers: { failproofai_local: { command: cli, args: ["mcp", "--agent", "openclaw"] }, mine: { command: "node" } } } }),
    );
    const seenAtRestart: string[] = [];
    hermes.runHermesUpdateMigration.mockImplementation(async (deps: { restartGateway?: (p: unknown) => unknown }) => {
      seenAtRestart.push(readFileSync(hermesCfg, "utf8"), readFileSync(openclawCfg, "utf8"));
      deps.restartGateway?.({ name: "default", home: join(home, ".hermes") });
      return { ok: true, lines: [], profiles: [{ name: "default", status: "current" }] };
    });
    await runUpdateSteps(AS_CONFIG);
    expect(gateways.restartHermesGateway).toHaveBeenCalledTimes(1);
    expect(seenAtRestart.join("\n")).not.toContain("failproofai_local");
    expect(readFileSync(hermesCfg, "utf8")).toContain("mine:");
    expect((JSON.parse(readFileSync(openclawCfg, "utf8")) as { mcp: { servers: Record<string, unknown> } }).mcp.servers).toEqual({
      mine: { command: "node" },
    });
  });
});

describe("runUpdateSteps as update runs it", () => {
  it("refreshes the daemon, and --no-daemon also leaves gateways alone", async () => {
    hermesWith("current");
    await runUpdateSteps({ layout: false, daemon: true, restart: true });
    expect(svc.refreshDaemonToCliVersion).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    hermesWith("current");
    const skipped = await runUpdateSteps({ layout: false, daemon: false, restart: false, noteSkippedDaemon: true });
    expect(svc.refreshDaemonToCliVersion).not.toHaveBeenCalled();
    expect(gateways.restartHermesGateway).not.toHaveBeenCalled();
    expect(skipped.lines).toContain("Skipped the daemon (--no-daemon). Its version may not match this CLI.");
  });

  it("does not restart gateways onto a daemon that failed to update", async () => {
    hermesWith("current");
    svc.refreshDaemonToCliVersion.mockResolvedValueOnce({ ok: false, lines: ["✕ failproofaid could not be updated"] });
    const run = await runUpdateSteps({ layout: false, daemon: true, restart: true });
    expect(run.ok).toBe(false);
    expect(gateways.restartHermesGateway).not.toHaveBeenCalled();
    expect(gateways.restartOpenClawGateways).not.toHaveBeenCalled();
  });
});

describe("Codex's system config, on every update", () => {
  const AS_UPDATE = { layout: false, daemon: false, restart: false } as const;

  it("is checked, and a block rewritten to run through the hook runner is reported", async () => {
    hermesWith("untouched");
    codexHooks.refreshCodexSystemHooks.mockReturnValueOnce({
      status: "rewritten",
      path: "/etc/codex/config.toml",
      runner: "/opt/failproofai-codex/codex-hook",
      migrated: true,
      dropped: [],
    });
    const run = await runUpdateSteps(AS_UPDATE);
    expect(codexHooks.refreshCodexSystemHooks).toHaveBeenCalledTimes(1);
    expect(run).toMatchObject({ ok: true, changed: true });
    expect(run.lines).toContain(
      "✓ Codex: failproofai's hooks in /etc/codex/config.toml now go through /opt/failproofai-codex/codex-hook,",
    );
  });

  it("fails the update when the hooks have to change and root was not available", async () => {
    hermesWith("untouched");
    codexHooks.refreshCodexSystemHooks.mockReturnValueOnce({
      status: "needs-root",
      path: "/etc/codex/config.toml",
      reason: "they predate the hook runner",
    });
    const run = await runUpdateSteps(AS_UPDATE);
    expect(run.ok).toBe(false);
    expect(run.lines).toContain("  Run `sudo -v` and then `failproofai update` again.");
  });

  it("tells an account the hooks are not for to ask one that set them up, without failing its update", async () => {
    hermesWith("untouched");
    codexHooks.refreshCodexSystemHooks.mockReturnValueOnce({
      status: "others",
      path: "/etc/codex/config.toml",
      reason: "they predate the hook runner",
    });
    const run = await runUpdateSteps(AS_UPDATE);
    expect(run.ok).toBe(true);
    expect(run.lines).toContain(
      "▲ Codex: failproofai's hooks in /etc/codex/config.toml need updating by an account that set them up, or by root: they predate the hook runner.",
    );
    expect(run.lines).toContain("  If you set them up, run `failproofai config`; otherwise tell whoever administers this machine.");
  });

  it("says nothing when the hooks are current", async () => {
    hermesWith("untouched");
    codexHooks.refreshCodexSystemHooks.mockReturnValueOnce({ status: "current", path: "/etc/codex/config.toml" });
    expect(await runUpdateSteps(AS_UPDATE)).toMatchObject({ ok: true, changed: false, lines: [] });
  });
});

describe("what config prints about it", () => {
  const r = (host: "hermes" | "openclaw", profile: string, status: string) => ({ host, profile, status }) as never;

  it("is one line, in update's own words, naming every profile", () => {
    expect(setupGatewayLine([r("hermes", "default", "restarting"), r("hermes", "work", "restarting"), r("openclaw", "ops", "restarting")])).toEqual({
      ok: true,
      text: "hermes/default, hermes/work, openclaw/ops: gateway restarting",
    });
  });

  it("asks for a manual restart first when a gateway could not be restarted", () => {
    expect(setupGatewayLine([r("hermes", "default", "restarting"), r("openclaw", "lab", "not-supervised")])).toEqual({
      ok: false,
      text: "openclaw/lab: restart the gateway",
    });
  });

  it("says nothing when no gateway runs", () => {
    expect(setupGatewayLine([r("hermes", "default", "not-running")])).toBeNull();
    expect(setupGatewayLine([])).toBeNull();
  });

  it("collects each profile's restart, Hermes and OpenClaw", async () => {
    hermesWith("current");
    gateways.restartOpenClawGateways.mockReturnValue([{ host: "openclaw", profile: "ops", status: "restarting" }]);
    const run = await runUpdateSteps({ layout: false, daemon: false, restart: true });
    expect(run.restarts.map((x) => `${x.host}/${x.profile}:${x.status}`)).toEqual([
      "hermes/default:restarting",
      "openclaw/ops:restarting",
    ]);
  });
});

describe("a setup that plugs in a profile created after the version's first setup", () => {
  const p = (host: "hermes" | "openclaw", name: string): PluggedProfile => ({ host, name, home: `/h/${host}-${name}` });
  const before = [p("hermes", "default"), p("openclaw", "default")];
  const restarted =
    (host: "hermes" | "openclaw") =>
    (q: { name: string; home: string }): GatewayRestart => ({ host, profile: q.name, status: "restarting" });

  it("restarts only the gateways of the profiles it plugged in", async () => {
    const restartHermes = vi.fn(restarted("hermes"));
    const restartOpenClaw = vi.fn(restarted("openclaw"));
    const restarts = await restartNewlyPlugged(before, {
      plugged: async () => [...before, p("hermes", "work"), p("openclaw", "work")],
      daemonRunning: async () => true,
      restartHermes,
      restartOpenClaw,
    });
    expect(restartHermes).toHaveBeenCalledTimes(1);
    expect(restartHermes.mock.calls[0][0]).toMatchObject({ name: "work", home: "/h/hermes-work" });
    expect(restartOpenClaw).toHaveBeenCalledTimes(1);
    expect(setupGatewayLine(restarts)).toEqual({ ok: true, text: "hermes/work, openclaw/work: gateway restarting" });
  });

  it("restarts nothing when every plugged profile already was", async () => {
    const restartHermes = vi.fn(restarted("hermes"));
    const restarts = await restartNewlyPlugged(before, {
      plugged: async () => before,
      daemonRunning: async () => true,
      restartHermes,
      restartOpenClaw: restartHermes,
    });
    expect(restarts).toEqual([]);
    expect(restartHermes).not.toHaveBeenCalled();
    expect(setupGatewayLine(restarts)).toBeNull();
  });

  it("restarts nothing onto a daemon that is not running", async () => {
    const restartHermes = vi.fn(restarted("hermes"));
    const restarts = await restartNewlyPlugged([], {
      plugged: async () => [p("hermes", "work")],
      daemonRunning: async () => false,
      restartHermes,
      restartOpenClaw: restartHermes,
    });
    expect(restarts).toEqual([]);
    expect(restartHermes).not.toHaveBeenCalled();
  });
});

// Policies left the npm package: a machine that enabled them under an older build
// enforces nothing but the guard until the pack is installed, and update does it.
describe("the policy pack step", () => {
  it("reports the pack it installed", async () => {
    hermesWith("untouched");
    corePack.installCorePackIfMissing.mockResolvedValueOnce({
      status: "installed",
      lines: ["Installed FailproofAI/policies@3.0.0 with your 2 enabled policies."],
    });
    const run = await runUpdateSteps({ layout: false, daemon: false, restart: false });
    expect(run.ok).toBe(true);
    expect(run.changed).toBe(true);
    expect(run.lines).toContain("Installed FailproofAI/policies@3.0.0 with your 2 enabled policies.");
  });

  it("fails the update when the pack could not be installed", async () => {
    hermesWith("untouched");
    corePack.installCorePackIfMissing.mockResolvedValueOnce({
      status: "failed",
      lines: ["✕ Your 2 enabled policies are NOT enforced: the policy pack could not be installed (offline)."],
    });
    const run = await runUpdateSteps({ layout: false, daemon: false, restart: false });
    expect(run.ok).toBe(false);
    expect(run.lines.join("\n")).toContain("NOT enforced");
  });

  it("fails the update, rather than passing silently, when the step itself throws", async () => {
    hermesWith("untouched");
    corePack.installCorePackIfMissing.mockRejectedValueOnce(new Error("boom"));
    const run = await runUpdateSteps({ layout: false, daemon: false, restart: false });
    expect(run.ok).toBe(false);
    expect(run.lines.join("\n")).toContain("boom");
  });
});
