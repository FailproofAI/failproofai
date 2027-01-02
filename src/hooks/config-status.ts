/**
 * `failproofai config --status`: what this machine is doing, on one screen.
 *
 *   THIS MACHINE   the daemon and any paused sessions
 *   CLOUD          where this machine's data goes, and whether it arrives
 *   ENFORCEMENT    which agents are traced and which policies are on
 *
 * Then at most ONE line that needs attention, the most severe thing wrong with
 * its fix. Everything a reader could need to act on also stays in a row, so a
 * problem that loses the attention line to a worse one is still on screen.
 *
 * Split in two on purpose. `gatherStatusFacts` reads the machine, and is the
 * only part that touches disk, the service manager or a socket.
 * `renderStatusScreen` turns those facts into lines and is pure, so every row
 * and every priority between problems can be pinned without a daemon, a
 * terminal or a clock.
 *
 * The top-level names here are deliberately long. The CLI ships as one
 * scope-hoisted bundle, and a short one (`cmd`, `row`, `state`, …) that matches
 * a local inside a builtin policy or an audit detector makes the bundler rename
 * that local. That changes the source the audit cache keys on, and every user's
 * history is rescanned at upgrade.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { readCloudCredentials } from "./cloud-enrollment";
import {
  CLAUDE_MANAGED_SETTINGS_PATHS,
  claudeHooksSwitchedOffBy,
  claudeLocalSettingsPaths,
  claudeSettingsLayersByPrecedence,
} from "./claude-hooks-switch";
import { CODEX_UNTRUSTED_NOTICE, codexHookTrust, type CodexHookTrust } from "./codex-system-hooks";
import { describeMachine } from "./cloud-enrollment-cli";
import { cloudBaseFor } from "./cloud-connection";
import { readIngestCredential } from "./collector-config";
import { discoverPolicyFiles } from "./custom-hooks-loader";
import { daemonSocketPresent, isDaemonConfigured } from "./daemon-client";
import {
  daemonServiceStatus,
  daemonStatusCommand,
  daemonVersionSkew,
  isDaemonSupportedPlatform,
  type DaemonServiceStatus,
} from "./daemon-service";
import { deliveryHealth, type DeliveryHealth } from "./delivery-health";
import { spoolBacklog } from "./flush-cli";
import {
  isAgentTraced,
  readConfig,
  readCredentials,
  readDaemonOnUnavailable,
  readVersionFile,
  type DaemonOnUnavailable,
} from "./fp-config";
import { collectorHealthFile, customPoliciesDir } from "./fp-home";
import { getAllHookActivityEntries } from "./hook-activity-store";
import { configuredCustomPolicyPaths, findProjectConfigDir, projectEnabledPolicies, readMergedHooksConfig } from "./hooks-config";
import { claudeCode, detectInstalledClis, listInstallableIds } from "./integrations";
import { cloudPolicyStatus, notEnforcingReason, type NotEnforcingReason } from "./manager";
import { readInstalledPacks } from "./pack-manifest";
import { unenforcedHere } from "./legacy-policies";
import { CORE_SOURCE } from "./pack-store";
import { formatDuration, listActivePauses } from "./session-pause";
import { pauseClockTime, type PauseClock } from "./session-pause-cli";
import { optsFor, screenKit, type ScreenKitOpts, type TTYOut } from "./tui";
import { HOOK_SCOPES, type IntegrationType } from "./types";

/**
 * A health record older than this was left by a daemon that stopped writing it.
 * The daemon rewrites it every 30 s and deletes it on a clean shutdown, so four
 * missed beats is a daemon that died or hung, not one between writes.
 */
export const STATUS_HEALTH_STALE_MS = 2 * 60_000;
/**
 * A queued batch this old, with nothing delivered for as long, is stuck. The
 * collector sweeps a batch once it is two minutes old, every minute, so a
 * quarter of an hour is several passes that delivered nothing.
 */
export const STATUS_QUEUE_STUCK_MS = 15 * 60_000;

/** What `collector-health.json` says, in the units this side uses. */
export interface StatusCollectorHealth {
  /** When the daemon last rewrote the record, epoch ms. */
  writtenAt: number;
  /** The newest event any source produced since the daemon started, epoch ms. */
  lastEventAt?: number;
  /** The last upload the cloud accepted since the daemon started, epoch ms. */
  lastOkAt?: number;
  /** False when the record has no delivery block: the daemon holds no key. */
  delivering: boolean;
}

export type StatusCloud =
  | { kind: "none" }
  /** FAILPROOFAI_CLOUD_URL is set; it wins over the credential file in the daemon. */
  | { kind: "env"; url: string }
  | {
      kind: "file";
      host: string;
      /** The dashboard as configured, path included. */
      url?: string;
      /** The org as the server named it at connect time, when it did. */
      org?: string;
      machine?: string;
      pullsPolicies: boolean;
      sendsEvents: boolean;
      splitKeys?: boolean;
    };

/** Where the policies on this machine come from, counted. */
export interface StatusPolicies {
  /** Policies switched on in enforcing packs. */
  packOn: number;
  /** `id@version` of the first enforcing pack with a policy on. */
  firstPack?: string;
  /** Other enforcing packs with a policy on. */
  morePacks: number;
  /** Enforcing cloud-managed policies. */
  cloudOn: number;
  /** Policies on in observe mode, packs and cloud alike: they log, never decide. */
  observing: number;
  /** Configured custom policy files plus convention files on disk. */
  customFiles: number;
  /** Enabled policies nothing enforces: none installed, or (with a pack) ones
   *  this project's config enables that the pack does not take. */
  legacy: number;
  /** Why `legacy` is unenforced; see `unenforcedHere`. */
  legacyReason?: "no-pack" | "not-in-pack";
  /**
   * Enforcing packs that will not load. They fail CLOSED — every tool call
   * their policies cover is denied — so they are counted apart from "on", and
   * a machine holding one is never called "not enforcing".
   */
  refusedPacks: number;
  packsInstalled: number;
  /** `id@version` of the first installed pack, on or not. */
  anyPack?: string;
}

export interface StatusFacts {
  now: number;
  daemon: {
    supported: boolean;
    platform: string;
    service: DaemonServiceStatus;
    /** A daemon socket exists, so something answers hooks whatever the service manager says. */
    answering: boolean;
    /** `failproofai config` set this machine up to evaluate through the daemon only. */
    configured: boolean;
    /** Operator setting for when failproofaid gives no verdict: `"deny"` (default) or `"allow"`. */
    onUnavailable?: DaemonOnUnavailable;
    /** Count of tool calls allowed without policy evaluation (`decision === "allow-unchecked"`). */
    uncheckedAllows?: number;
    /** The daemon version recorded at install. */
    version?: string;
    skew: { installed: string; expected: string } | null;
    checkCommand: string | null;
  };
  pauses: Array<{ sessionId: string; expiresAt: number; cwd?: string }>;
  cloud: StatusCloud;
  /** Absent when nothing is connected. */
  delivery?: {
    health: StatusCollectorHealth | null;
    refused: DeliveryHealth;
    queued: number;
    oldestQueuedMs?: number;
  };
  /** notTraced: found on this machine and left out of the selection. */
  agents: { traced: number; notTraced?: number; notInstalled: number };
  policies: StatusPolicies;
  notEnforcing: NotEnforcingReason | null;
  /**
   * Whether Codex runs failproofai's user-scope hooks. Codex skips hooks.json
   * hooks nobody has trusted, so hooks being installed is not enough.
   */
  codex?: CodexHookTrust;
  /**
   * Present when failproofai's Claude Code hooks are installed and a settings
   * file's `"disableAllHooks": true` is in effect, so Claude Code runs none of
   * them — the always-on guard included. `path` is the file that decides.
   */
  claudeHooksOff?: { path: string };
}

/** Seams for everything that would otherwise reach a service manager, PATH or the network. */
export interface StatusDeps {
  now?: number;
  cwd?: string;
  daemonStatus?: () => DaemonServiceStatus;
  daemonAnswering?: () => boolean;
  detectInstalled?: () => IntegrationType[];
  notEnforcing?: (cwd?: string) => NotEnforcingReason | null;
  codexTrust?: () => CodexHookTrust;
  /** The Claude Code settings file switching failproofai's hooks off, or null. */
  claudeHooksOff?: (cwd: string) => string | null;
}

/**
 * `collector-health.json`, or null when there is none or it cannot be read.
 *
 * The daemon writes it (`crates/fpai-collect/src/health.rs`) and, until this,
 * nothing on this side read it. Timestamps there are Unix SECONDS, and zero
 * means "none since the daemon started", so zero is read as absent rather than
 * as 1970. Never throws: a status command that crashes on a half-written file
 * describes nothing.
 */
export function readCollectorHealth(file: string = collectorHealthFile()): StatusCollectorHealth | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const ms = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v * 1000 : undefined;
  const writtenAt = ms(record.ts);
  if (writtenAt === undefined) return null;

  let lastEventAt: number | undefined;
  if (record.sources && typeof record.sources === "object") {
    for (const source of Object.values(record.sources as Record<string, unknown>)) {
      const at = source && typeof source === "object" ? ms((source as Record<string, unknown>).last_event_ts) : undefined;
      if (at !== undefined && (lastEventAt === undefined || at > lastEventAt)) lastEventAt = at;
    }
  }
  const delivery =
    record.delivery && typeof record.delivery === "object" ? (record.delivery as Record<string, unknown>) : undefined;
  const lastOkAt = delivery ? ms(delivery.last_ok_ts) : undefined;
  return {
    writtenAt,
    delivering: delivery !== undefined,
    ...(lastEventAt !== undefined ? { lastEventAt } : {}),
    ...(lastOkAt !== undefined ? { lastOkAt } : {}),
  };
}

/**
 * Count where this machine's policies come from.
 *
 * The same sources, read the same way, as `notEnforcingReason` — installed
 * packs minus what was switched off, cloud-managed policies, custom and
 * convention files (counted, never imported), and the legacy shim — so the
 * policies row and the "not enforcing" line can never disagree.
 */
export function summarizePolicySources(cwd?: string): StatusPolicies {
  const summary: StatusPolicies = {
    packOn: 0,
    morePacks: 0,
    cloudOn: 0,
    observing: 0,
    customFiles: 0,
    legacy: 0,
    refusedPacks: 0,
    packsInstalled: 0,
  };
  let config: ReturnType<typeof readMergedHooksConfig>;
  try {
    config = readMergedHooksConfig(cwd);
  } catch {
    config = { enabledPolicies: [] };
  }
  const disabled = new Set(config.disabledCustomPolicies ?? []);

  try {
    const { packs, errors } = readInstalledPacks();
    // The refusals that deny, as `failproofai policies` counts them: an observe
    // pack or a Jev-checks-only one has nothing to fail closed on.
    summary.refusedPacks = errors.filter((err) => err.effect !== "observe" && !err.semanticOnly).length;
    summary.packsInstalled = packs.length;
    if (packs[0]) summary.anyPack = `${packs[0].id}@${packs[0].version}`;
    let enforcing = 0;
    for (const pack of packs) {
      const taken = pack.enabled ?? pack.policies.map((policy) => policy.name);
      const on = taken.filter((name) => !disabled.has(`pack:${pack.id}@${pack.version}:${name}`)).length;
      if (on === 0) continue;
      if (pack.effect === "observe") {
        summary.observing += on;
        continue;
      }
      if (enforcing === 0) summary.firstPack = `${pack.id}@${pack.version}`;
      summary.packOn += on;
      enforcing++;
    }
    summary.morePacks = Math.max(0, enforcing - 1);
  } catch {
    // An unreadable manifest is reported by `failproofai policies`.
  }

  // Every assignment, whatever agent it targets, JS and Cloud Jev alike:
  // counting JS alone showed "None installed" beside a Jev-only deployment the
  // line below it called enforcing.
  const cloud = cloudPolicyStatus();
  summary.cloudOn += cloud.count;
  summary.observing += cloud.observingCount;

  // Deduplicated by path: run from the home directory, the project's convention
  // folder IS the global one.
  const projectDir = resolve(findProjectConfigDir(cwd ?? process.cwd()), ".failproofai", "policies");
  const conventionFiles = new Set([...discoverPolicyFiles(projectDir), ...discoverPolicyFiles(customPoliciesDir())]);
  summary.customFiles = configuredCustomPolicyPaths(config).length + conventionFiles.size;

  // Enabled but enforced by nothing: no pack installed at all, or a name this
  // project's config enables that the installed pack does not take.
  const here = unenforcedHere(config.enabledPolicies, projectEnabledPolicies(cwd));
  summary.legacy = here.names.length;
  if (here.names.length > 0) summary.legacyReason = here.reason;
  return summary;
}

/** Read everything the status screen shows. The only part of it that touches the machine. */
export async function gatherStatusFacts(deps: StatusDeps = {}): Promise<StatusFacts> {
  const now = deps.now ?? Date.now();
  const cwd = deps.cwd ?? process.cwd();
  const config = readConfig();
  let uncheckedAllows = 0;
  try {
    uncheckedAllows = getAllHookActivityEntries().filter((e) => e.decision === "allow-unchecked").length;
  } catch {
    uncheckedAllows = 0;
  }

  const daemon: StatusFacts["daemon"] = {
    supported: isDaemonSupportedPlatform(),
    platform: process.platform,
    service: (deps.daemonStatus ?? daemonServiceStatus)(),
    answering: (deps.daemonAnswering ?? daemonSocketPresent)(),
    configured: isDaemonConfigured(),
    onUnavailable: readDaemonOnUnavailable(config),
    uncheckedAllows,
    version: readVersionFile()?.daemon,
    skew: daemonVersionSkew(),
    checkCommand: daemonStatusCommand(),
  };

  let cloud: StatusCloud = { kind: "none" };
  const envUrl = process.env.FAILPROOFAI_CLOUD_URL;
  if (envUrl) {
    // The daemon takes the environment over the file, so the file's org and
    // machine may describe a connection that is not the one in effect.
    cloud = { kind: "env", url: envUrl };
  } else {
    const creds = readCloudCredentials();
    const ingest = readIngestCredential();
    if (creds || ingest) {
      const org = readCredentials().org;
      const orgName = org
        ? org.name && org.slug && org.name !== org.slug
          ? `${org.name} (${org.slug})`
          : (org.name ?? org.slug ?? org.id)
        : undefined;
      const base = creds?.url ?? cloudBaseFor(ingest!.url);
      let host = base;
      try {
        host = new URL(base).host || base;
      } catch {
        // Not a URL we can parse: show it as written.
      }
      const machineId = creds?.machineId ?? readConfig().collector.machineId;
      cloud = {
        kind: "file",
        host,
        url: base,
        ...(orgName ? { org: orgName } : {}),
        ...(machineId ? { machine: describeMachine(machineId, creds?.machineLabel) } : {}),
        pullsPolicies: Boolean(creds),
        sendsEvents: Boolean(ingest),
        ...(creds && ingest && creds.token !== ingest.key ? { splitKeys: true } : {}),
      };
    }
  }

  let delivery: StatusFacts["delivery"];
  if (cloud.kind !== "none") {
    const backlog = spoolBacklog(undefined, now);
    delivery = {
      health: readCollectorHealth(),
      refused: deliveryHealth(undefined, now),
      queued: backlog.count,
      ...(backlog.oldestAgeMs !== undefined ? { oldestQueuedMs: backlog.oldestAgeMs } : {}),
    };
  }

  const known = listInstallableIds();
  let detected: Set<string>;
  try {
    detected = new Set((deps.detectInstalled ?? detectInstalledClis)());
  } catch {
    detected = new Set();
  }

  let notEnforcing: NotEnforcingReason | null = null;
  try {
    notEnforcing = (deps.notEnforcing ?? notEnforcingReason)(cwd);
  } catch {
    notEnforcing = null;
  }

  return {
    now,
    daemon,
    pauses: listActivePauses(now).map((pause) => ({
      sessionId: pause.sessionId,
      expiresAt: pause.expiresAt,
      ...(pause.cwd ? { cwd: pause.cwd } : {}),
    })),
    cloud,
    ...(delivery ? { delivery } : {}),
    agents: {
      traced: known.filter((id) => isAgentTraced(id, config)).length,
      notTraced: known.filter((id) => detected.has(id) && !isAgentTraced(id, config)).length,
      notInstalled: known.filter((id) => !detected.has(id)).length,
    },
    policies: summarizePolicySources(cwd),
    notEnforcing,
    codex: readCodexTrust(deps),
    ...claudeHooksOffFact(deps, cwd),
  };
}

function readCodexTrust(deps: StatusDeps): CodexHookTrust {
  try {
    return (deps.codexTrust ?? codexHookTrust)();
  } catch {
    return { kind: "none" };
  }
}

/**
 * Which Claude Code settings file, if any, switches failproofai's hooks off.
 *
 * Asked only when failproofai's Claude hooks are installed at some scope: the
 * key matters to this screen only because it silences them. Never throws.
 */
export function claudeHooksSwitchedOff(
  cwd: string,
  managed: string | null = CLAUDE_MANAGED_SETTINGS_PATHS[process.platform] ?? null,
): string | null {
  const local = claudeLocalSettingsPaths(cwd);
  // Installed hooks are looked for where Claude Code reads the local file too:
  // from a subdirectory, that is the repository root's.
  const installed =
    HOOK_SCOPES.some((scope) => claudeCode.hooksInstalledInSettings(scope, cwd)) ||
    local.some((path) => claudeCode.hooksInstalledInSettings("local", dirname(dirname(path))));
  if (!installed) return null;
  return claudeHooksSwitchedOffBy(
    claudeSettingsLayersByPrecedence(
      {
        user: claudeCode.getSettingsPath("user", cwd),
        project: claudeCode.getSettingsPath("project", cwd),
        local,
      },
      managed,
    ),
  );
}

function claudeHooksOffFact(deps: StatusDeps, cwd: string): Pick<StatusFacts, "claudeHooksOff"> {
  try {
    const path = (deps.claudeHooksOff ?? claudeHooksSwitchedOff)(cwd);
    return path ? { claudeHooksOff: { path } } : {};
  } catch {
    return {};
  }
}

/** The one line that needs attention, before it is painted. */
export interface StatusAttention {
  severity: "fail" | "caution";
  text: string;
  fix?: string;
  /** A second line for a fix that is more than one command; `backticks` mark commands. */
  detail?: string;
}

/**
 * The most severe thing wrong, or null.
 *
 * Ordered by what it costs the user: tool calls being denied (all of them, then
 * the ones a refused pack covers), then data refused outright, then enforcement
 * that is not happening (the whole machine, then one Hermes profile), then the
 * cloud connection standing idle, then refusals that lose some batches, then a
 * daemon older or newer than this CLI.
 */
export function pickStatusAttention(facts: StatusFacts): StatusAttention | null {
  const { daemon, cloud, delivery, policies } = facts;
  if (daemon.configured && !daemon.answering) {
    if (daemon.onUnavailable === "allow") {
      return {
        severity: "caution",
        text: "failproofaid is not answering, so tool calls are allowed without policy checks.",
        fix: "failproofai config",
      };
    }
    return { severity: "fail", text: "failproofaid is not answering, so every tool call is denied.", fix: "failproofai config" };
  }
  if (policies.refusedPacks > 0) {
    return {
      severity: "fail",
      text:
        policies.refusedPacks === 1
          ? "A pack will not load, so the tool calls it covers are denied."
          : `${policies.refusedPacks} packs will not load, so the tool calls they cover are denied.`,
      fix: "failproofai policies",
    };
  }
  if (delivery && delivery.refused.credentialRejected > 0) {
    return {
      severity: "fail",
      text: "The cloud is refusing this machine's key, so nothing reaches the dashboard.",
      fix: "failproofai config",
    };
  }
  // Ahead of "not enforcing": this one is silent from inside the session, and
  // it is what an agent switching its own enforcement off leaves behind.
  if (facts.claudeHooksOff) {
    return {
      severity: "fail",
      text: "Claude Code is running none of failproofai's hooks: disableAllHooks is true.",
      detail: `Remove "disableAllHooks" from ${facts.claudeHooksOff.path}.`,
    };
  }
  if (facts.notEnforcing) {
    const fix =
      facts.notEnforcing === "no-hooks"
        ? "failproofai config"
        : facts.notEnforcing === "observe-only"
          ? "failproofai policies"
          : cloud.kind === "env"
            ? cloud.url
            : cloud.kind === "file" && cloud.pullsPolicies
              ? (cloud.url ?? cloud.host)
            : policies.packsInstalled > 0
              ? "failproofai policies add"
              : `failproofai policies add ${CORE_SOURCE}`;
    return { severity: "caution", text: "Policies are not enforcing yet.", fix };
  }
  if (facts.codex?.kind === "untrusted") {
    // One line: the fix that needs no one at the Codex prompt (sudo puts the
    // hooks in Codex's system config, which runs them without trust).
    return { severity: "caution", text: CODEX_UNTRUSTED_NOTICE.split("\n")[0], fix: "failproofai config" };
  }
  if (cloud.kind !== "none" && !daemon.answering && daemon.service !== "running") {
    const idle =
      cloud.kind === "file" && !cloud.sendsEvents
        ? "no cloud policy is pulled"
        : cloud.kind === "file" && !cloud.pullsPolicies
          ? "nothing is delivered"
          : "nothing is pulled or delivered";
    if (!daemon.supported) return { severity: "caution", text: `failproofaid does not run on this platform, so ${idle}.` };
    if (daemon.service === "unknown") {
      return {
        severity: "caution",
        text: `No daemon is answering, so ${idle}.`,
        ...(daemon.checkCommand ? { fix: daemon.checkCommand } : {}),
      };
    }
    return {
      severity: "caution",
      text: `failproofaid is ${daemon.service === "not-installed" ? "not installed" : "not running"}, so ${idle}.`,
      fix: "failproofai config",
    };
  }
  if (delivery && delivery.refused.rejected > 0) {
    const n = delivery.refused.rejected;
    const codes = Object.keys(delivery.refused.byStatus).map(Number).sort((a, b) => a - b).join("/");
    return {
      severity: "caution",
      text: `The cloud refused ${n} batch${n === 1 ? "" : "es"} (${codes}); they are not retried.`,
    };
  }
  if (daemon.skew) {
    return {
      severity: "caution",
      text: `failproofaid ${daemon.skew.installed} does not match this CLI (${daemon.skew.expected}).`,
      fix: "failproofai update",
    };
  }
  return null;
}

/**
 * The screen, as lines without outer margins (`printBlock` adds those).
 *
 * Every kv row of every section goes through ONE `kv` call, so the three
 * sections share a value column derived from the widest label rather than each
 * computing its own. Values are never cut: they are ids, URLs and counts.
 */
export function renderStatusScreen(facts: StatusFacts, opts: ScreenKitOpts & { clock?: PauseClock } = {}): string[] {
  const kit = screenKit(opts);
  const { now, daemon, cloud, delivery, policies, agents } = facts;
  const ago = (at: number) => `${formatDuration(Math.max(0, now - at))} ago`;
  const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

  const daemonValue = (): string => {
    if (!daemon.supported) return `${kit.off} Not supported on ${daemon.platform}`;
    if (daemon.service === "running") {
      // The mismatch stays on the row, not only in the attention line: a worse
      // problem can take that line, and this one still needs `failproofai update`.
      const skew = daemon.skew ? `, this CLI is ${daemon.skew.expected}` : "";
      return `${kit.on} Running failproofaid${daemon.version ? ` ${daemon.version}` : ""}${skew}`;
    }
    if (daemon.service === "unknown") {
      return daemon.answering
        ? `${kit.on} Answering, its service state needs root to read`
        : `${kit.off} Not answering, its service state needs root to read`;
    }
    if (daemon.answering) return `${kit.on} Running outside the service manager`;
    if (daemon.service === "stopped") return `${kit.off} Installed, not running`;
    if (daemon.service === "condition-failed") return `${kit.off} Installed, will not start: its binary or worker is missing`;
    return `${kit.off} Not installed`;
  };

  const deliveryValue = (): string => {
    if (!delivery) return `${kit.off} Not sending`;
    if (cloud.kind === "file" && !cloud.sendsEvents) return `${kit.off} Not sending, connected for policy only`;
    const { refused, health, queued, oldestQueuedMs } = delivery;
    if (refused.rejected > 0) {
      const codes = Object.keys(refused.byStatus).map(Number).sort((a, b) => a - b).join("/");
      const oldest = refused.oldestAgeMs !== undefined ? `, oldest ${formatDuration(refused.oldestAgeMs)}` : "";
      return kit.caution(`${many(refused.rejected, "batch", "batches")} refused (${codes})${oldest}`);
    }
    if (!health) return `${kit.off} No report from failproofaid yet`;
    if (now - health.writtenAt > STATUS_HEALTH_STALE_MS) {
      return kit.caution(`No report from failproofaid for ${formatDuration(now - health.writtenAt)}`);
    }
    if (!health.delivering) return `${kit.off} Not delivering, failproofaid has no key`;
    // Batches an earlier key had refused wait for the daemon to re-send them
    // with the key that works now: queued, not refused.
    // So do batches an outage parked: the daemon retries them itself.
    const retrying = refused.retrying ?? 0;
    const pending = queued + (refused.resending ?? 0) + retrying;
    const backlog = pending === 0 ? "nothing queued" : `${many(pending, "batch", "batches")} queued`;
    // A long outage moves the spool into `failed/` batch by batch, so the spool
    // alone always looks young: the parked batches' age counts too.
    const waiting = queued + retrying;
    const oldestWaitingMs = Math.max(
      queued > 0 ? (oldestQueuedMs ?? 0) : 0,
      retrying > 0 ? (refused.oldestAgeMs ?? 0) : 0,
    );
    const stuck =
      waiting > 0 &&
      oldestWaitingMs > STATUS_QUEUE_STUCK_MS &&
      (health.lastOkAt === undefined || now - health.lastOkAt > STATUS_QUEUE_STUCK_MS);
    if (stuck) {
      const last = health.lastOkAt !== undefined ? `last delivered ${ago(health.lastOkAt)}` : "nothing delivered since failproofaid started";
      return kit.caution(`${many(waiting, "batch", "batches")} queued, oldest ${formatDuration(oldestWaitingMs)}, ${last}`);
    }
    const lastEvent = health.lastEventAt !== undefined ? `last event ${ago(health.lastEventAt)}` : "no events since failproofaid started";
    return `${kit.on} Healthy, ${lastEvent}, ${backlog}`;
  };

  // Its policies are deployed from Cloud, so "install some" is the wrong advice.
  const cloudManaged = cloud.kind === "env" || (cloud.kind === "file" && cloud.pullsPolicies);
  const policiesValue = (): string => {
    const clauses: string[] = [];
    if (policies.packOn > 0) {
      const more = policies.morePacks > 0 ? ` and ${many(policies.morePacks, "more pack")}` : "";
      clauses.push(`${policies.packOn} on from ${policies.firstPack}${more}`);
    }
    if (policies.cloudOn > 0) clauses.push(`${policies.cloudOn} ${clauses.length > 0 ? "" : "on "}from cloud`);
    if (policies.legacy > 0) {
      clauses.push(
        policies.legacyReason === "not-in-pack"
          ? `${kit.off} ${policies.legacy} enabled in this project but not in your pack`
          : `${kit.off} ${policies.legacy} enabled but not enforced (no pack installed)`,
      );
    }
    if (policies.customFiles > 0) {
      clauses.push(`${clauses.length > 0 ? "custom" : "Custom"} policies from ${many(policies.customFiles, "file")}`);
    }
    if (policies.observing > 0) clauses.push(`${policies.observing} observing`);
    if (policies.refusedPacks > 0) clauses.push(`${many(policies.refusedPacks, "pack")} will not load`);
    if (clauses.length > 0) return clauses.join(", ");
    if (policies.anyPack) return `0 on from ${policies.anyPack}`;
    return cloudManaged ? "None deployed from Cloud" : "None installed";
  };

  // Only when failproofai's Codex hooks are installed at user scope: whether
  // Codex actually runs them is the one per-agent fact this screen keeps,
  // because hooks being written does not make them run.
  const codexValue = (): string | null => {
    const codex = facts.codex;
    // Hooks in Codex's system config always run: nothing to say.
    if (!codex || codex.kind === "none" || codex.kind === "system") return null;
    if (codex.kind === "trusted") return `${kit.on} Enforcing (hooks trusted)`;
    if (codex.kind === "ungated") return `${kit.on} Enforcing`;
    return `${kit.off} Not enforcing: ${codex.untrusted === codex.total ? "hooks not trusted" : `${codex.untrusted} of ${codex.total} hooks not trusted`}`;
  };

  const uncheckedCount = daemon.uncheckedAllows ?? 0;
  const showFallback = daemon.onUnavailable === "allow" || uncheckedCount > 0;
  const fallbackValue = (): string => {
    const base =
      daemon.onUnavailable === "allow"
        ? kit.caution("Allow without policy checks when failproofaid is unavailable")
        : "Deny when failproofaid is unavailable";
    if (uncheckedCount === 0) return base;
    return `${base} (${many(uncheckedCount, "unchecked allow")} recorded)`;
  };

  const machineRows: Array<[string, string]> = [
    ["daemon", daemonValue()],
    ...(showFallback ? [["fallback", fallbackValue()] as [string, string]] : []),
    ["paused", facts.pauses.length === 0 ? "No" : many(facts.pauses.length, "session")],
    // One row per pause, under the value column: the id is what
    // `--resume --session <id>` needs, so it is never folded into a count.
    ...facts.pauses.map((pause): [string, string] => [
      "",
      `${pause.sessionId}  ${formatDuration(Math.max(0, pause.expiresAt - now))} left, until ` +
        `${pauseClockTime(pause.expiresAt, opts.clock)}${pause.cwd ? `${kit.sep}${pause.cwd}` : ""}`,
    ]),
    // An enforcement fact, not fine print: a pause suspends local policy only.
    ...(facts.pauses.length > 0 ? [["", "Cloud-managed policies, and FailproofAI Cloud's Jev checks, keep enforcing."] as [string, string]] : []),
  ];

  const cloudRows: Array<[string, string]> =
    cloud.kind === "none"
      ? [["account", `Not connected${kit.sep}${kit.cmd("failproofai config")}`]]
      : cloud.kind === "env"
        ? [
            ["account", `Set by FAILPROOFAI_CLOUD_URL to ${cloud.url}`],
            ["delivery", deliveryValue()],
          ]
        : [
            [
              "account",
              `${cloud.org ? `${cloud.org} on ${cloud.host}` : `Connected to ${cloud.host}`}` +
                `${cloud.pullsPolicies ? "" : ", for reporting only"}`,
            ],
            ...(cloud.machine ? [["machine", cloud.machine] as [string, string]] : []),
            ...(cloud.splitKeys
              ? [["keys", `Policy and ingest use different keys; reconnect with ${kit.cmd("failproofai config")}.`] as [string, string]]
              : []),
            ["delivery", deliveryValue()],
          ];

  const enforcementRows: Array<[string, string]> = [
    [
      "agents",
      `${agents.traced} traced` +
        (agents.notTraced ? `, ${agents.notTraced} not traced` : "") +
        (agents.notInstalled > 0 ? `, ${agents.notInstalled} not installed` : ""),
    ],
    ["policies", policiesValue()],
    ...(codexValue() ? [["codex", codexValue()!] as [string, string]] : []),
    ...(facts.claudeHooksOff
      ? [["claude", `${kit.off} Not enforcing: disableAllHooks in ${facts.claudeHooksOff.path}`] as [string, string]]
      : []),
  ];

  const sections: Array<[string, Array<[string, string]>]> = [
    ["This machine", machineRows],
    ["Cloud", cloudRows],
    ["Enforcement", enforcementRows],
  ];
  const aligned = kit.kv(sections.flatMap(([, items]) => items));
  const screen = [kit.header("Status")];
  let taken = 0;
  for (const [heading, items] of sections) {
    screen.push("", kit.head(heading), ...aligned.slice(taken, taken + items.length));
    taken += items.length;
  }

  const attention = pickStatusAttention(facts);
  if (attention) {
    if (attention.detail) {
      screen.push("", ...kit.notice(attention.severity, `${attention.text}\n${attention.detail}`));
    } else {
      screen.push("", attention.severity === "fail" ? kit.fail(attention.text, attention.fix) : kit.caution(attention.text, attention.fix));
    }
  }
  if (facts.pauses.length > 0) {
    const id = facts.pauses.length === 1 ? facts.pauses[0].sessionId : "<id>";
    screen.push("", `Resume early:  ${kit.cmd(`failproofai config --resume --session ${id}`)}`);
  }
  return screen;
}

/** `config --status`: read the machine, draw it for `stdout`. */
export async function runStatusCommand(
  opts: { cwd?: string; stdout?: TTYOut; deps?: StatusDeps } = {},
): Promise<{ lines: string[]; paused: number }> {
  const facts = await gatherStatusFacts({ ...opts.deps, cwd: opts.cwd ?? opts.deps?.cwd });
  return { lines: renderStatusScreen(facts, optsFor(opts.stdout ?? process.stdout)), paused: facts.pauses.length };
}
