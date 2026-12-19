/**
 * `VERSION`, `config.json` and `credentials.json` — the three files a human
 * might actually open in `~/.failproofai`.
 *
 * ## Why the split
 *
 * `config.json` inherits the umask and lands at 0664 on a normal machine.
 * `credentials.json` is written 0600 and holds every token. That boundary is
 * not tidiness: it is why `ingest.json` and `cloud.json` were separate files
 * before this, and it means CI, tooling and a screen-shared `cat config.json`
 * can read a machine's configuration without ever seeing a live credential.
 *
 * ## One format, not two
 *
 * These were TOML through layout 2, for the comments — the file explained what
 * `oss` meant and why `daemon.configured` must never be hand-set. Layout 3
 * moved them to JSON so the home speaks one format end to end: one parser, one
 * escaping rule, and no `toml` dependency in either the CLI or the daemon for
 * files that were always flat key/value.
 *
 * The comments are the cost, and they were not decoration — this is the file
 * someone opens when something is wrong. That guidance now lives in
 * `failproofai config --status` and the docs, which is a worse place for it.
 */
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomically } from "../../lib/atomic-write";
import { version as cliVersion } from "../../package.json";
import {
  LAYOUT_VERSION,
  configFile,
  credentialsFile,
  failproofaiHome,
  legacy,
  versionFile,
} from "./fp-home";

// ── VERSION ──────────────────────────────────────────────────────────────────

export interface VersionFile {
  /** The on-disk layout this home was written by. */
  layout: number;
  /** The CLI version that last wrote it — replaces the old `last-version`. */
  cli: string;
  /** The daemon binary version installed, if any. */
  daemon?: string;
}

export type LayoutState =
  /** No home yet, or an empty one. A fresh install. */
  | { kind: "absent" }
  /** A home written by this layout. `inferred` means the layout was recovered
   *  from a landmark because `VERSION` was missing or unreadable — the caller
   *  should write the marker back. */
  | { kind: "current"; version: VersionFile; inferred?: boolean }
  /** A home from an older layout — must be reset, never half-read. */
  | { kind: "stale"; found: number }
  /** A home from a NEWER layout: a downgrade. Refuse rather than corrupt it. */
  | { kind: "future"; found: number };

/**
 * What layout the home on disk speaks.
 *
 * The `VERSION` file is the primary signal; its absence is only treated as
 * "layout 1" when the home actually contains something, because an empty or
 * missing directory is a fresh install and must not be reported as stale.
 *
 * A NEWER layout is called out separately from an older one. Both are
 * unreadable, but only one of them is fixable by re-running setup — telling a
 * user to reset a home written by a newer CLI would delete data that a simple
 * upgrade would have read fine.
 */
export function detectLayout(): LayoutState {
  const raw = readVersionFile();
  if (raw) {
    if (raw.layout === LAYOUT_VERSION) return { kind: "current", version: raw };
    return raw.layout > LAYOUT_VERSION
      ? { kind: "future", found: raw.layout }
      : { kind: "stale", found: raw.layout };
  }

  // No VERSION file — fall back to landmarks.
  //
  // ORDER MATTERS, because layout 3 collides with layout 1 on one of them.
  // Layout 3 put `policies-config.json` back at the home root, which is exactly
  // where layout 1 kept it. A layout-3 home that lost its VERSION would
  // therefore match a layout-1 landmark and be reported as layout 1 — and
  // `resetHome(1)` runs layout-1 MIGRATIONS, which move `policies/*.mjs` on the
  // assumption they are in layout 1's positions. In layout 3 those are the
  // user's own convention policies, sitting where they belong.
  //
  // So check for a marker only the newer layouts have first — and DISTINGUISH
  // them, because the two answers are not equally safe.
  //
  // `config.json` is layout 3's OWN file. Layout 2 wrote `config.toml`, layout 1
  // had neither, and nothing but setup writes either one. So its presence does
  // not merely prove "newer than layout 1" — it identifies THIS layout, and the
  // only thing actually missing is the marker. Reporting it as stale instead ran
  // a destructive reset over a healthy machine: `resettablePaths()` lists
  // `configFile()` and `credentialsFile()`, so the home lost its live cloud
  // token AND `daemon.configured` — which is what makes a machine fail closed.
  // A machine that dropped out of fail-closed enforcement because a marker file
  // went missing is the exact failure this module exists to prevent, and it
  // announced itself as a routine "reorganised your home" message.
  if (existsSync(configFile())) {
    // `config.json` proves layout 3 OR LATER — it cannot tell them apart, since
    // layout 4 changed nothing about it. What separates the two is solely WHERE
    // the audit's files sit, so ask that directly: any of layout 3's three
    // root-level positions still occupied means the 3 → 4 move has not run.
    //
    // When none of them exist the two layouts are IDENTICAL on disk (the step
    // would move nothing), and "current" is the correct, non-destructive answer.
    const layoutThreePositions = [
      legacy.authJson(),
      legacy.nextAudit(),
      legacy.auditSchedule(),
    ];
    if (layoutThreePositions.some((p) => existsSync(p))) return { kind: "stale", found: 3 };

    // `inferred`: the layout is right but the MARKER is missing, and nothing
    // else rewrites it — so every later command re-derives it from a landmark,
    // and the daemon version recorded in that file is gone for good
    // (`daemonVersionSkew()` reads it, and stops nudging about a stale daemon).
    // The caller re-stamps, exactly as it already does for a fresh home.
    return { kind: "current", version: { layout: LAYOUT_VERSION, cli: "" }, inferred: true };
  }

  // `config.toml` and no `config.json` is genuinely layout 2, and a reset is
  // right: its files are the ones being replaced.
  //
  // The literal 2, NOT `LAYOUT_VERSION - 1`. That expression was correct while
  // current was 3 and became a data-loss bug the moment layout 4 landed: it
  // reported a real layout-2 home as layout 3, so `planMigration` ran only the
  // 3 → 4 step — which finds none of layout 3's files, moves nothing, and stamps
  // the home as current. `config.toml` and `credentials.toml` would never be
  // carried into JSON, orphaning the cloud token and `daemon.configured` on a
  // machine that now reads as fully migrated. A landmark identifies ONE layout;
  // it is never relative to whatever this build happens to speak.
  if (existsSync(legacy.configToml())) return { kind: "stale", found: 2 };

  // Layout 1 if any of its landmarks are present, otherwise this is simply a
  // home that has not been set up yet.
  const layoutOneMarkers = [
    legacy.policyConfig(),
    legacy.cacheDir(),
    legacy.launcherMarker(),
    legacy.lastVersion(),
    legacy.cloudCredentials(),
    legacy.ingestCredentials(),
    legacy.auditDashboard(),
  ];
  return layoutOneMarkers.some((p) => existsSync(p)) ? { kind: "stale", found: 1 } : { kind: "absent" };
}

/**
 * Read a layout-2 `VERSION`, which is TOML.
 *
 * Layout 3 made this file JSON, so `JSON.parse` throws on every layout-2 home —
 * and "unreadable" is NOT a harmless answer here. It sends `detectLayout()` to
 * the landmarks, and a layout-2 home whose owner never completed setup has no
 * `config.toml` to match: it falls through every layout-1 marker too (layout 2
 * nested `policies-config.json`, so the root file layout 1 is recognised by is
 * absent) and reads as `absent` — a FRESH INSTALL. The CLI then stamps it
 * layout 3 with no reset and no migration, and
 * `policies/local-policies/policies-config.json` plus
 * `policies/custom-policies/*.mjs` are orphaned permanently: the user's enabled
 * policies revert to the defaults, their own policy files stop loading, and
 * nothing says so. Reproduced exactly that way on a seeded home.
 *
 * A regex rather than a TOML parser because removing that dependency is half
 * the point of layout 3, and this file is three flat `key = value` lines that
 * this codebase itself wrote.
 *
 * ALL THREE fields are read, including `daemon`. It is tempting to take only the
 * layout number on the grounds that the home is about to be reset — but
 * `writeVersionFile()` carries the daemon version forward from `existing?.daemon`,
 * so a field missing here is not re-derived, it is ERASED. The machine then
 * reports "daemon not installed" with the binary sitting in `bin/`, and
 * `daemonVersionSkew()` stops nudging about a stale daemon precisely when an
 * upgrade has just happened.
 */
function readLegacyTomlVersion(text: string): VersionFile | null {
  const layout = Number(/^\s*layout\s*=\s*(\d+)\s*$/m.exec(text)?.[1]);
  if (!Number.isFinite(layout)) return null;
  const str = (key: string) => new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m").exec(text)?.[1];
  return { layout, cli: str("cli") ?? "", daemon: str("daemon") };
}

export function readVersionFile(): VersionFile | null {
  let text: string;
  try {
    text = readFileSync(versionFile(), "utf8");
  } catch {
    // Absent or unreadable. The landmark check decides what that implies.
    return null;
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const layout = Number(parsed.layout);
    if (!Number.isFinite(layout)) return null;
    return {
      layout,
      cli: typeof parsed.cli === "string" ? parsed.cli : "",
      daemon: typeof parsed.daemon === "string" ? parsed.daemon : undefined,
    };
  } catch {
    // Not JSON. Before concluding "no layout", try the one other format this
    // file has ever had — see `readLegacyTomlVersion` for what guessing wrong
    // costs. Genuinely corrupt content still yields null from there.
    return readLegacyTomlVersion(text);
  }
}

/**
 * Stamp `VERSION`.
 *
 * `layout` defaults to {@link LAYOUT_VERSION} — every ordinary caller is saying
 * "this home now speaks what this build speaks". It is honoured when passed
 * ONLY so a failed migration can put the marker back where the home actually
 * is: the signature has always accepted `layout` (it is part of `VersionFile`)
 * and the body used to ignore it, so a caller asking for 3 silently got 4, and
 * the one place that needs to ask is the one place where being wrong strands a
 * half-migrated home as "current" forever. See `runMigrations`.
 */
export function writeVersionFile(
  v: Partial<VersionFile> & { /** Erase the daemon version rather than keeping it. */ clearDaemon?: boolean } = {},
): void {
  const existing = readVersionFile();
  const next: VersionFile = {
    layout: v.layout ?? LAYOUT_VERSION,
    cli: v.cli ?? cliVersion,
    // `undefined` means "leave whatever is there" — a CLI-only rewrite must not
    // drop a daemon version it never touched. Erasing it is therefore an
    // explicit act, used on uninstall.
    daemon: v.clearDaemon ? undefined : (v.daemon ?? existing?.daemon),
  };
  writeFileAt(
    versionFile(),
    `${JSON.stringify(
      { layout: next.layout, cli: next.cli, ...(next.daemon ? { daemon: next.daemon } : {}) },
      null,
      2,
    )}\n`,
  );
}

// ── config.json ──────────────────────────────────────────────────────────────

/**
 * How this machine relates to FailproofAI Cloud.
 *
 * `oss` is not merely "no credentials configured" — it is a hard gate. In OSS
 * mode nothing constructs a cloud URL, polls for policy, or spools an event
 * for upload. A machine that never opted in must be provably silent, not
 * silent-by-happenstance because a token lookup returned undefined.
 */
export type Mode = "oss" | "cloud";

/**
 * Operator setting for what happens when a hook gets no verdict from
 * `failproofaid`: `"deny"` (default when absent) or `"allow"`.
 */
export type DaemonOnUnavailable = "deny" | "allow";

export interface FpConfig {
  mode: Mode;
  daemon: {
    /**
     * Route hooks through the daemon — and FAIL CLOSED when it is unreachable.
     *
     * The installed binary VERSION deliberately does not live here; it is in
     * `VERSION`, which is the file about versions. Two copies could disagree,
     * and a stale one would misreport which daemon a machine is running.
     */
    configured: boolean;
    /**
     * What a hook does when `failproofaid` gives no usable verdict
     * (`unreachable`, `timeout`, or `invalid`). Absent means `"deny"`.
     */
    onUnavailable?: DaemonOnUnavailable;
  };
  collector: {
    sessions: boolean;
    /**
     * Per-agent transcript transport overrides. Orthogonal to `agents.selected`,
     * which gates collection: a traced agent using OTEL keeps its hooks, but
     * must not also send transcripts. Retain the original OTEL key layout so
     * upgrades and recovery snapshots can restore the previous preference.
     */
    agents?: Record<string, { sessions?: boolean }>;
    otlp?: { enabled: boolean; port?: number };
    hooks: boolean;
    hooksVerbosity: "all" | "decisions" | "off";
    redact: "minimal" | "off";
    environment: string;
    machineId?: string;
    /**
     * Extra locations to capture per harness, beyond the one each source ships
     * with — `collector.sources.<harness>.extra_paths` in `config.json`.
     *
     * Each entry is `label=path` or a bare `path`; the label becomes an agent-id
     * namespace (`<label>-<agentId>`), which is what keeps two copies of one
     * project from merging into a single agent. The daemon is the authority on
     * the grammar and on which harness names are real — see
     * `crates/fpai-collect/src/extra_paths.rs` and `HARNESS_KEYS` in
     * `crates/failproofaid/src/main.rs`. This side stores and edits the strings;
     * it deliberately does not re-implement the parser, because two parsers is
     * how the CLI comes to accept a path the daemon then silently drops.
     *
     * Absent for every machine that has not configured one, which is almost all
     * of them — so `writeConfig` emits nothing at all in that case and a config
     * file is byte-identical to what this version wrote before the field
     * existed.
     */
    sources?: Record<string, SourceConfig>;
  };
  telemetry: {
    /**
     * Anonymous product telemetry. On unless switched off.
     *
     * This is the ONLY off-switch that can reach the daemon.
     * `FAILPROOFAI_TELEMETRY_DISABLED=1` is read from `process.env`, and
     * failproofaid runs as a system-scope service whose environment carries
     * essentially nothing — so a shell export is structurally incapable of
     * turning it off there. A file both sides read is the only thing that works.
     */
    enabled: boolean;
  };
  audit: {
    /**
     * Scan this machine on a schedule, and mail a digest when a scan finds
     * something harmful.
     *
     * ONE switch, not two. An earlier revision split this into `auto` (scan
     * locally, no account) and `email_enabled` (mail me, sign in), and the two
     * could only ever disagree — a machine scanning on a timer with nothing to
     * report it to is a feature that looks on and does nothing visible. The
     * reason to put a scan on a timer is to be TOLD, so scheduling and mailing
     * are the same decision and take the same switch.
     *
     * A signed-out machine with this on is therefore a real, expected state
     * rather than a contradiction: it keeps scanning and keeps its local
     * dashboard current, and the UI says "signed out" until somebody signs back
     * in. Auth gates SETTING it up, never the machine's ongoing work — a
     * refresh token expiring must not silently switch off a background feature
     * somebody configured months ago.
     *
     * OFF by default, and the asymmetry with `telemetry.enabled` above is
     * deliberate: the audit reads the CONTENTS of every session transcript on
     * disk — prompts, file contents, command output — so nothing scans on a
     * timer until somebody asks for it.
     */
    auto: boolean;
    /**
     * When this machine's owner agreed that a scheduled scan may send what it
     * finds off the box, as epoch ms. Absent means they never did.
     *
     * This does NOT reintroduce the second switch the comment above rejects,
     * and it is never drawn as one. `auto` is what a person sets; this is a
     * record of the disclosure they were shown when they set it. The two cannot
     * drift, because every path that turns `auto` on stamps this in the same
     * call and nothing stamps it alone.
     *
     * It exists because `auto` CHANGED MEANING. Through 1.0.0 it meant "scan
     * this machine on a timer" and nothing more — no account, no network, and
     * the toggle that wrote it said as much in as many words. Harm digests gave
     * the same stored bit a second job: uploading redacted transcript excerpts
     * to the api-server and mailing them. Without a separate record, every
     * machine that opted into the old meaning would have started sending on
     * upgrade, having agreed to nothing of the kind, with the only notice a
     * line in the journal. Gating on the stamp rather than the switch is what
     * keeps that upgrade silent in the safe direction: those machines keep
     * scanning locally and send nothing until somebody opts in again.
     */
    reportsConsentedAt?: number;
    /** Days between scheduled runs. Wall clock, so it survives suspend. */
    intervalDays: number;
  };
  /**
   * Which agents failproofai traces: the remembered answer to `failproofai
   * config`'s "which agents should failproofai trace?".
   *
   * `selected` drives every per-agent thing at once — which CLIs get hooks,
   * which harnesses the daemon's collector reads, and which `backfill` re-sends.
   * `seen` is every agent that was detected at the last setup, which is how a
   * newly installed agent is recognised and offered as "new on this machine".
   * Ids are the integration ids (`claude`, `codex`, …).
   *
   * ABSENT means today's behaviour, everything, and that is what every machine
   * set up before this existed has. So `writeConfig` emits nothing in that case,
   * and the daemon — which reads `agents.selected` from this same file — keeps
   * collecting every harness. The direction matters: an unreadable or missing
   * selection must never quietly switch tracing OFF.
   */
  agents?: { selected: string[]; seen: string[] };
}

/**
 * Days between scheduled audits when nothing says otherwise, and the bounds a
 * hand-written value is held to.
 *
 * Both ends fail quietly, which is why they are clamped at all. A measured full
 * scan is ~104 seconds over 3,277 transcripts and grows with history, so an
 * interval under a day spends minutes of disk every day re-reading transcripts
 * that have barely changed. At the other end a typo'd `interval_days = 3650`
 * reads as "never", which on a status line is indistinguishable from the
 * feature being broken — and "never" already has its own switch, `auto = false`.
 */
export const DEFAULT_AUDIT_INTERVAL_DAYS = 7;
const MIN_AUDIT_INTERVAL_DAYS = 1;
const MAX_AUDIT_INTERVAL_DAYS = 90;

/**
 * Resolve `interval_days`, refusing anything that is not a whole number of days.
 *
 * 0, a negative, a fraction below a day, and any non-number all resolve to the
 * DEFAULT rather than clamping up to the 1-day floor. A `0` almost certainly
 * means "off", and reading it as a DAILY 104-second scan of every transcript on
 * the machine is the loudest possible way to get that wrong. A too-large value
 * is clamped DOWN to 90 instead, because that is the conservative direction of
 * the two available: falling back to 7 there would scan an order of magnitude
 * more often than was asked for.
 */
function readIntervalDays(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_AUDIT_INTERVAL_DAYS;
  const days = Math.floor(raw);
  if (days < MIN_AUDIT_INTERVAL_DAYS) return DEFAULT_AUDIT_INTERVAL_DAYS;
  return Math.min(days, MAX_AUDIT_INTERVAL_DAYS);
}

export const DEFAULT_CONFIG: FpConfig = {
  mode: "oss",
  daemon: { configured: false },
  collector: {
    sessions: false,
    hooks: true,
    hooksVerbosity: "decisions",
    redact: "minimal",
    environment: "local",
  },
  telemetry: { enabled: true },
  audit: { auto: false, intervalDays: DEFAULT_AUDIT_INTERVAL_DAYS },
};

/**
 * One `collector.sources.<harness>` table.
 *
 * `customer` and `agentCustomers` say which of the operator's own customers
 * this harness (or one agent id of it) works for; the daemon stamps
 * `customer` on their events (`crates/fpai-collect/src/customers.rs`), which
 * Cloud reads before the event's own `customer_id`, `tenant_id` and
 * `account_id`.
 */
export interface SourceConfig {
  extraPaths: string[];
  customer?: string;
  agentCustomers?: Record<string, string>;
}

/** A table worth writing: it configures at least one thing. */
export function sourceConfigured(s: SourceConfig | undefined): boolean {
  return !!s && (s.extraPaths.length > 0 || !!s.customer || Object.keys(s.agentCustomers ?? {}).length > 0);
}

/**
 * `[collector.sources.*]` → the in-memory shape, dropping anything unusable.
 *
 * Entries are kept as written rather than normalised. The daemon parses them
 * (label derivation, overlap rejection, `~` expansion) and reports what it
 * rejected at startup; normalising here would give the two sides two answers
 * and hide the daemon's rejection behind a value the CLI had already rewritten.
 * The only things dropped are shapes that could not survive a round trip at
 * all — a non-array, or a non-string element.
 *
 * `undefined` rather than `{}` when nothing is configured, so `writeConfig`
 * emits no table and an untouched config file keeps its exact previous bytes.
 */
function readSources(raw: unknown): FpConfig["collector"]["sources"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, SourceConfig> = {};
  for (const [name, table] of Object.entries(raw as Record<string, unknown>)) {
    if (!table || typeof table !== "object" || Array.isArray(table)) continue;
    const t = table as Record<string, unknown>;
    const entries = Array.isArray(t.extra_paths) ? t.extra_paths : [];
    const paths = entries.filter((e): e is string => typeof e === "string" && e.trim() !== "");
    const source: SourceConfig = { extraPaths: paths };
    if (typeof t.customer === "string" && t.customer.trim() !== "") source.customer = t.customer;
    if (t.agent_customers && typeof t.agent_customers === "object" && !Array.isArray(t.agent_customers)) {
      const agents = Object.fromEntries(
        Object.entries(t.agent_customers as Record<string, unknown>).filter(
          (e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== "" && e[0].trim() !== "",
        ),
      );
      if (Object.keys(agents).length > 0) source.agentCustomers = agents;
    }
    if (sourceConfigured(source)) out[name] = source;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function readAgentSessions(raw: unknown): FpConfig["collector"]["agents"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const agents = Object.fromEntries(Object.entries(raw).flatMap(([agent, settings]) => {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return [];
    const sessions = (settings as Record<string, unknown>).sessions;
    return typeof sessions === "boolean" ? [[agent, { sessions }]] : [];
  }));
  return Object.keys(agents).length ? agents : undefined;
}

function readOtlpSettings(raw: unknown): FpConfig["collector"]["otlp"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const settings = raw as Record<string, unknown>;
  return {
    enabled: settings.enabled === true,
    ...(typeof settings.port === "number" && Number.isInteger(settings.port) ? { port: settings.port } : {}),
  };
}

/**
 * `agents` → the in-memory shape. Kept as written (strings only, de-duplicated
 * in order): the daemon owns the list of real agent ids and warns about an
 * unknown one, so dropping it here would hide that warning behind a value the
 * CLI had already rewritten — the same reasoning as {@link readSources}.
 *
 * `undefined` unless `selected` is an array, because absent means everything
 * and a garbage value must fail in that direction too.
 */
function readAgents(raw: unknown): FpConfig["agents"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const ids = (v: unknown): string[] =>
    Array.isArray(v)
      ? [...new Set(v.filter((e): e is string => typeof e === "string" && e.trim() !== ""))]
      : [];
  const table = raw as Record<string, unknown>;
  if (!Array.isArray(table.selected)) return undefined;
  return { selected: ids(table.selected), seen: ids(table.seen) };
}

/**
 * {@link readConfig}, plus the raw object it was projected from.
 *
 * `readConfig` is a WHITELIST PROJECTION, not a merge: it names every key it
 * understands and builds a fresh `FpConfig`. Paired with a `writeConfig` that
 * regenerates the file wholesale, that means **any key this build does not know
 * is erased on the next write** — and that is a data-loss bug with no layout
 * change involved at all. Two CLI versions on the same layout round-trip the
 * file and silently delete each other's keys, and most releases do not bump the
 * layout, so `detectLayout()`'s `future` refusal never fires to protect it.
 *
 * `collector.sources` is the live example: added inside layout 3, so a CLI that
 * predates it drops every extra path a user typed on the first `updateConfig()`
 * call — from `harness add-path`, which is the one command whose entire output is
 * that key.
 *
 * So every mutation path reads the raw object and hands it back to `writeConfig`,
 * which preserves what it does not own. `readConfig` stays as it was for the many
 * read-only callers that genuinely only want the projection.
 */
export function readConfigRaw(): { raw: Record<string, unknown>; config: FpConfig } {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(configFile(), "utf8")) as unknown;
    // An array or a scalar is not a config object, and spreading one into the
    // merge below would produce index keys. Anything unusable reads as empty,
    // which is what the projection already falls back to.
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch {
    // Absent or unparseable. `readConfig` returns defaults for the same input;
    // an empty raw means the write below carries nothing forward, which is the
    // only honest answer when the previous bytes could not be read.
  }
  return { raw, config: readConfig() };
}

export function readConfig(): FpConfig {
  try {
    const parsed = JSON.parse(readFileSync(configFile(), "utf8")) as Record<string, unknown>;
    return projectConfig(parsed);
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

/**
 * Project a parsed config object onto {@link FpConfig}.
 *
 * Split out of `readConfig` so the layout-2 → 3 carry can run the SAME
 * projection over a `config.toml` it parsed itself, rather than a second reader
 * that has to be kept in step with this one. The two formats use identical key
 * names (`hooks_verbosity`, `machine_id`, `interval_days`,
 * `sources.<h>.extra_paths`), so the only difference between them is how the
 * bytes become an object — and once that is a parameter there is nothing left to
 * drift. Every failure-direction decision below is therefore made once, for both.
 */
export function projectConfig(parsed: Record<string, unknown>): FpConfig {
  {
    const mode = (parsed.mode as Record<string, unknown> | undefined)?.kind;
    const daemon = (parsed.daemon ?? {}) as Record<string, unknown>;
    const collector = (parsed.collector ?? {}) as Record<string, unknown>;
    const telemetry = (parsed.telemetry ?? {}) as Record<string, unknown>;
    const audit = (parsed.audit ?? {}) as Record<string, unknown>;
    return {
      // Anything unrecognised reads as `oss`. The failure direction matters: a
      // corrupt config must not be able to turn cloud reporting ON.
      //
      // This is a real check rather than `?? "oss"`, which only caught a MISSING
      // mode and passed every present-but-unknown value straight through — so
      // `"enterprise"`, or a typo like `"clod"`, became the machine's mode. The
      // test named for this branch was writing a TOML body into a `.json` file,
      // so the parse failed, the whole function fell to its defaults, and the
      // assertion passed without the branch ever running.
      mode: mode === "cloud" ? "cloud" : "oss",
      daemon: {
        configured: daemon.configured === true,
        ...(daemon.on_unavailable === "allow"
          ? { onUnavailable: "allow" as const }
          : daemon.on_unavailable === "deny"
            ? { onUnavailable: "deny" as const }
            : {}),
      },
      collector: {
        sessions: collector.sessions === true,
        hooks: collector.hooks !== false,
        hooksVerbosity:
          collector.hooks_verbosity === "all" || collector.hooks_verbosity === "off"
            ? collector.hooks_verbosity
            : "decisions",
        redact: collector.redact === "off" ? "off" : "minimal",
        environment:
          typeof collector.environment === "string" ? collector.environment : "local",
        machineId: typeof collector.machine_id === "string" ? collector.machine_id : undefined,
        sources: readSources(collector.sources),
        agents: readAgentSessions(collector.agents),
        otlp: readOtlpSettings(collector.otlp),
      },
      // Only an explicit `false` switches it off. Absent, or any other value,
      // reads as on — the shipped default, and what a config with no
      // [telemetry] block at all means.
      telemetry: { enabled: telemetry.enabled !== false },
      // Mirror image of telemetry above: only an explicit `true` switches the
      // scheduled scan on. Absent, misspelled, or `"yes"` all read as off,
      // because the failure direction here is a machine that starts reading
      // every transcript it can find on a timer nobody set.
      audit: {
        auto: audit.auto === true,
        intervalDays: readIntervalDays(audit.interval_days),
        // A finite number or nothing. A garbage value reads as absent, which is
        // the direction that sends nothing.
        reportsConsentedAt:
          typeof audit.reports_consented_at === "number" &&
          Number.isFinite(audit.reports_consented_at)
            ? audit.reports_consented_at
            : undefined,
      },
      agents: readAgents(parsed.agents),
      // Same shape as `audit.auto` above and for the same reason: only an
      // explicit `true` opts in. Anything else — absent, misspelled, `"yes"` —
      // reads as off, because the failure direction is a machine that starts
      // mailing a report nobody asked for to an org address it never sees.
    };
  }
}

/**
 * Every key `writeConfig` owns, as a path into the emitted JSON.
 *
 * Ownership is what makes preserving unknown keys safe in BOTH directions, and
 * getting the direction wrong is a bug either way:
 *
 *  - An **owned** key absent from the projection is a DELIBERATE OMISSION and
 *    must be deleted. `writeConfig` uses absence to express state — `telemetry`
 *    is emitted only when switched off, `machine_id` only when set, `sources`
 *    only when non-empty. Merging blindly over the old bytes would resurrect
 *    them, so switching telemetry back on would leave `enabled: false` in the
 *    file and the opt-out would become un-revokable.
 *  - An **unowned** key belongs to a build that knows more than this one and
 *    must survive. That is the bug this list exists to fix; see
 *    {@link readConfigRaw}.
 *
 * A `"*"` segment matches every key at that level. `collector.sources` is keyed
 * by harness name, so its paths cannot be enumerated — and owning the subtree
 * wholesale would delete a future per-harness sibling of `extra_paths`, which is
 * the same class of loss one level down.
 *
 * Held honest by `config-round-trip.test.ts`, which populates every optional
 * field, runs `writeConfig`, and asserts the emitted key set is exactly this.
 */
const OWNED_CONFIG_KEYS: readonly (readonly string[])[] = [
  ["mode", "kind"],
  ["daemon", "configured"],
  ["daemon", "on_unavailable"],
  ["collector", "sessions"],
  ["collector", "hooks"],
  ["collector", "hooks_verbosity"],
  ["collector", "redact"],
  ["collector", "environment"],
  ["collector", "machine_id"],
  ["collector", "sources", "*", "extra_paths"],
  ["collector", "sources", "*", "customer"],
  ["collector", "sources", "*", "agent_customers"],
  ["collector", "agents", "*", "sessions"],
  ["collector", "otlp", "enabled"],
  ["collector", "otlp", "port"],
  ["telemetry", "enabled"],
  ["audit", "auto"],
  ["audit", "interval_days"],
  ["audit", "reports_consented_at"],
  ["agents", "selected"],
  ["agents", "seen"],
];

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Remove one owned path, pruning any container the removal emptied.
 *
 * The pruning is not tidiness. Without it, deleting `telemetry.enabled` from a
 * file that held nothing else under `[telemetry]` leaves `telemetry: {}` — so a
 * default install would stop producing the byte-identical file that
 * `readSources` and `writeConfig` both document, and every fixture asserting
 * exact bytes would drift. A container that still holds an UNKNOWN key is never
 * pruned, which is the whole point.
 */
function deleteOwnedPath(node: Record<string, unknown>, path: readonly string[]): void {
  const [head, ...rest] = path;
  if (head === undefined) return;
  const keys = head === "*" ? Object.keys(node) : [head];
  for (const key of keys) {
    if (rest.length === 0) {
      delete node[key];
      continue;
    }
    const child = node[key];
    if (!isPlainObject(child)) continue;
    deleteOwnedPath(child, rest);
    if (Object.keys(child).length === 0) delete node[key];
  }
}

/**
 * Deep-merge `patch` onto `base`, recursing only where both sides are objects.
 *
 * Keys reaching here are not all ours: `collector.sources` and
 * `agent_customers` are maps keyed by whatever the parsed file said. A
 * `__proto__` key from `JSON.parse` is an ordinary own property of `patch`, but
 * `base["__proto__"]` is `Object.prototype` — a plain object by `isPlainObject`
 * — so the recursion would have written that entry's keys onto every object in
 * the process. Those keys are skipped, and only `base`'s OWN value is merged into.
 */
const UNSAFE_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function mergeOnto(base: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (UNSAFE_MERGE_KEYS.has(key)) continue;
    const existing = Object.hasOwn(base, key) ? base[key] : undefined;
    if (isPlainObject(existing) && isPlainObject(value)) {
      mergeOnto(existing, value);
    } else {
      base[key] = value;
    }
  }
}

/**
 * Regenerates the keys `config.json` owns, preserving every key it does not.
 *
 * The layout-2 file was hand-written TOML carrying its own documentation — what
 * `oss` meant, why `daemon.configured` must never be hand-set. JSON cannot hold
 * a comment, so that guidance now lives in `failproofai config --status` and the
 * docs. It is a real loss on the one file a user opens when something is wrong;
 * the trade is one serialisation format across the whole home instead of two.
 *
 * `raw` is the object the projection came from — pass it whenever you have one
 * ({@link readConfigRaw} returns both together). Omitting it re-reads the file,
 * which is the safe default: a caller who forgets still preserves, where the
 * alternative silently erases. Pass `{}` deliberately to write a clean file.
 */
export function writeConfig(config: FpConfig, raw?: Record<string, unknown>): void {
  const c = config.collector;
  const out: Record<string, unknown> = {
    mode: { kind: config.mode },
    daemon: {
      configured: config.daemon.configured,
      ...(config.daemon.onUnavailable !== undefined
        ? { on_unavailable: config.daemon.onUnavailable }
        : {}),
    },
    collector: {
      sessions: c.sessions,
      hooks: c.hooks,
      hooks_verbosity: c.hooksVerbosity,
      redact: c.redact,
      environment: c.environment,
      // Omitted when unset rather than written null: the Rust side treats an
      // absent machine_id as "derive one", and an explicit null is not that.
      ...(c.machineId ? { machine_id: c.machineId } : {}),
      ...(c.agents ? { agents: c.agents } : {}),
      ...(c.otlp ? { otlp: c.otlp } : {}),
      // Extra capture paths per harness. Emitted ONLY when non-empty, so a
      // machine that never configured one gets a file byte-identical to what
      // this function produced before the field existed — the same reasoning as
      // `telemetry` below. (In TOML this also had to come after every scalar of
      // `[collector]`, or the scalars after it read as belonging to the
      // sub-table. JSON has no such ordering hazard, which is one of the things
      // the format change buys.)
      // Each key of a table only when set, for the same reason.
      ...(Object.values(c.sources ?? {}).some(sourceConfigured)
        ? {
            sources: Object.fromEntries(
              Object.entries(c.sources ?? {})
                .filter(([, s]) => sourceConfigured(s))
                .map(([name, s]) => [
                  name,
                  {
                    ...(s.extraPaths.length ? { extra_paths: s.extraPaths } : {}),
                    ...(s.customer ? { customer: s.customer } : {}),
                    ...(Object.keys(s.agentCustomers ?? {}).length ? { agent_customers: s.agentCustomers } : {}),
                  },
                ]),
            ),
          }
        : {}),
    },
    // Written ONLY when switched off. A default install therefore carries no
    // telemetry block at all, but an operator who switched it off keeps it:
    // this function regenerates the file wholesale, so emitting the key only
    // when it is set is what stops a later rewrite from silently switching
    // telemetry back on underneath them.
    ...(config.telemetry.enabled ? {} : { telemetry: { enabled: false } }),
    // Written ALWAYS, unlike telemetry directly above — the two are opposites
    // on purpose. Telemetry ships on and is deliberately not advertised;
    // the scheduled audit ships off and is meant to be FOUND, and a switch
    // nobody can see is the same as a switch that does not exist. Emitting both
    // keys unconditionally also makes "a user's setting survives a rewrite"
    // total rather than conditional.
    audit: {
      auto: config.audit.auto,
      interval_days: config.audit.intervalDays,
      // Written only once there IS consent, so an untouched machine's config
      // does not grow a key implying it was asked. It is in
      // `OWNED_CONFIG_KEYS`, so omitting it here really removes it.
      ...(config.audit.reportsConsentedAt === undefined
        ? {}
        : { reports_consented_at: config.audit.reportsConsentedAt }),
    },
    // Written ONLY when a selection exists — absent means "every agent", and a
    // machine that never chose keeps a file byte-identical to what this
    // function wrote before the field existed.
    ...(config.agents
      ? { agents: { selected: config.agents.selected, seen: config.agents.seen } }
      : {}),
  };
  // Start from the previous bytes, strip the keys this build owns — so an
  // omission above really removes — then lay the projection on top. What is left
  // untouched in between is exactly the set of keys a newer build wrote and this
  // one has never heard of.
  const merged = structuredClone(raw ?? readConfigRaw().raw);
  for (const path of OWNED_CONFIG_KEYS) deleteOwnedPath(merged, path);
  mergeOnto(merged, out);
  writeFileAt(configFile(), `${JSON.stringify(merged, null, 2)}\n`);
}

/** Merge a partial update into the config on disk. */
export function updateConfig(patch: {
  mode?: Mode;
  daemon?: Partial<FpConfig["daemon"]>;
  collector?: Partial<FpConfig["collector"]>;
  telemetry?: Partial<FpConfig["telemetry"]>;
  audit?: Partial<FpConfig["audit"]>;
  /** Replace the agent selection; `null` removes it (back to "every agent"). */
  agents?: FpConfig["agents"] | null;
}): FpConfig {
  // `readConfigRaw`, not `readConfig` — this is the function EVERY mutation path
  // goes through (the wizard, `harness add-path`, `healDaemonFlag`, the telemetry
  // opt-out), so carrying the raw object here is what makes unknown-key
  // preservation total rather than per-caller.
  const { raw, config: current } = readConfigRaw();
  const next: FpConfig = {
    mode: patch.mode ?? current.mode,
    daemon: { ...current.daemon, ...patch.daemon },
    collector: { ...current.collector, ...patch.collector },
    telemetry: { ...current.telemetry, ...patch.telemetry },
    audit: { ...current.audit, ...patch.audit },
    // Carried forward when the patch does not name it. Every other mutation
    // path goes through here — the wizard's own connect step among them — and
    // a selection dropped by an unrelated write would silently turn tracing
    // back on for every agent the user switched off.
    agents: patch.agents === undefined ? current.agents : (patch.agents ?? undefined),
  };
  writeConfig(next, raw);
  return next;
}

/**
 * Read the machine-wide `daemon.on_unavailable` setting (`"deny"` | `"allow"`).
 *
 * Absent, unrecognised, or unreadable config always means `"deny"`.
 */
export function readDaemonOnUnavailable(config?: FpConfig): DaemonOnUnavailable {
  try {
    const resolved = config ?? readConfig();
    return resolved.daemon.onUnavailable === "allow" ? "allow" : "deny";
  } catch {
    return "deny";
  }
}

/**
 * Whether failproofai traces this agent: hooked, collected and backfilled.
 * True for every agent when no selection has been saved, which is today's
 * behaviour and what every machine set up before the selection existed has.
 */
export function isAgentTraced(id: string, config: FpConfig = readConfig()): boolean {
  return !config.agents || config.agents.selected.includes(id);
}

// ── credentials.json ─────────────────────────────────────────────────────────

export interface FpCredentials {
  /** Successful connection time, epoch milliseconds; resets stale refusal status. */
  connectedAt?: number;
  cloud?: { url: string; machineId: string; token: string; machineLabel?: string };
  /**
   * Which organisation this machine's credentials report into, as the server
   * named it at connect time (`/v1/auth/introspect`).
   *
   * ONE table, not a field on `[cloud]` and `[ingest]` both: it describes the
   * TOKEN, and connect uses the same token for both capabilities, so two copies
   * could only ever drift or disagree. It also has to survive the case that
   * motivated recording it at all — an `events:add`-only key, which configures
   * ingest and never writes `[cloud]`.
   *
   * Recorded so `--status` can answer "where does this machine's data go?"
   * with no network call: the question asked when a dashboard looks empty, and
   * the one a key pasted from the wrong org gets silently wrong. Absent against
   * a server predating introspect, and in files written by an older CLI.
   */
  org?: { id?: string; slug?: string; name?: string; since?: number };
  ingest?: { url: string; key: string };
  auth?: { baseUrl?: string; sessionToken?: string; expiresAt?: number; email?: string };
  /**
   * The key Jev's FailproofAI Cloud route sends, and the Cloud ORIGIN it was
   * verified against. Written by connect only when introspect reports
   * `jev:evaluate`; cleared by disconnect. See {@link readJevCloudCredential}.
   *
   * A slot of its own, not a reuse of `[cloud]` or `[ingest]`, although it holds
   * the same key today: those two are written under their own permission checks
   * and can hold DIFFERENT keys (see `cloud-connection.ts`), and "which of the
   * two backs Jev" is a question nobody reading the file should have to answer.
   * One slot per capability keeps revoking one from ever silently re-routing
   * another.
   */
  jev?: JevCloudCredential;
}

/** The `jev` slot of `credentials.json`. */
export interface JevCloudCredential {
  /** The Cloud origin the key was verified against, e.g. `https://app.befailproof.ai`. */
  url: string;
  key: string;
}

/**
 * Every key `writeCredentials` owns. Same contract as {@link OWNED_CONFIG_KEYS},
 * same reason — `readCredentials` is a whitelist projection too, and
 * `writeCredentials` regenerates the file wholesale.
 *
 * `org` is the live example on this side: its own doc records that it is "absent
 * against a server predating introspect, and in files written by an older CLI" —
 * which is precisely a key an older CLI would delete on write, taking with it the
 * only local answer to "where does this machine's data go?".
 */
const OWNED_CREDENTIAL_KEYS: readonly (readonly string[])[] = [
  ["connectedAt"],
  ["cloud", "url"],
  ["cloud", "machine_id"],
  ["cloud", "machine_label"],
  ["cloud", "token"],
  ["org", "id"],
  ["org", "slug"],
  ["org", "name"],
  ["org", "since"],
  ["ingest", "url"],
  ["ingest", "key"],
  ["jev", "url"],
  ["jev", "key"],
  ["auth", "base_url"],
  ["auth", "session_token"],
  ["auth", "expires_at"],
  ["auth", "email"],
];

/** {@link readCredentials}, plus the raw object it was projected from. */
export function readCredentialsRaw(): { raw: Record<string, unknown>; credentials: FpCredentials } {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(credentialsFile(), "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch {
    // Absent or unparseable — nothing to carry forward.
  }
  return { raw, credentials: readCredentials() };
}

export function readCredentials(): FpCredentials {
  try {
    return projectCredentials(
      JSON.parse(readFileSync(credentialsFile(), "utf8")) as Record<string, unknown>,
    );
  } catch {
    return {};
  }
}

/**
 * Whether FailproofAI Cloud sets this machine's Jev mode: it is connected for
 * policies (a machine id in `credentials.json`). Cloud then runs Jev in enforce
 * while a Jev policy is deployed here and switches it off when none is; local
 * mode settings do not apply. Never throws.
 */
export function cloudManagesJevMode(): boolean {
  try {
    const cloud = readCredentials().cloud;
    return Boolean(cloud?.url && cloud.machineId);
  } catch {
    return false;
  }
}

/** The one line a local mode switch answers with on such a machine. */
export const CLOUD_MANAGED_JEV_MODE =
  "Jev mode is managed by FailproofAI Cloud on this machine: enforce while a Jev policy is deployed here, off when none is.";

/**
 * Project a parsed credentials object onto {@link FpCredentials}.
 *
 * Split out for the reason {@link projectConfig} is: the layout-2 → 3 carry
 * parses `credentials.toml` itself and needs the SAME validation, not a copy of
 * it. The validation is the part worth not duplicating — "a cloud block without
 * a token is not a cloud block" is a security property, and two readers
 * disagreeing about it is how a half-written credential gets treated as live.
 */
export function projectCredentials(parsed: Record<string, unknown>): FpCredentials {
  {
    const cloud = parsed.cloud as Record<string, unknown> | undefined;
    const ingest = parsed.ingest as Record<string, unknown> | undefined;
    const auth = parsed.auth as Record<string, unknown> | undefined;
    const out: FpCredentials = {};
    if (typeof parsed.connectedAt === "number" && Number.isSafeInteger(parsed.connectedAt) && parsed.connectedAt >= 0) {
      out.connectedAt = parsed.connectedAt;
    }
    if (
      cloud &&
      typeof cloud.url === "string" &&
      typeof cloud.machine_id === "string" &&
      typeof cloud.token === "string" &&
      cloud.url &&
      cloud.token
    ) {
      const machineLabel =
        typeof cloud.machine_label === "string" && cloud.machine_label ? cloud.machine_label : undefined;
      out.cloud = { url: cloud.url, machineId: cloud.machine_id, token: cloud.token, machineLabel };
    }
    const org = parsed.org as Record<string, unknown> | undefined;
    if (org) {
      // Every field independently optional: a server may send fewer than three,
      // and a partial org record is still better than none for `--status`.
      const pick = (v: unknown) => (typeof v === "string" && v ? v : undefined);
      const since = typeof org.since === "number" && Number.isSafeInteger(org.since) && org.since >= 0
        ? org.since : undefined;
      const built = { id: pick(org.id), slug: pick(org.slug), name: pick(org.name), ...(since !== undefined ? { since } : {}) };
      if (built.id || built.slug || built.name || since !== undefined) out.org = built;
    }
    if (ingest && typeof ingest.url === "string" && typeof ingest.key === "string" && ingest.url && ingest.key) {
      out.ingest = { url: ingest.url, key: ingest.key };
    }
    const jev = projectJevSlot(parsed.jev);
    if (jev) out.jev = jev;
    if (auth) {
      out.auth = {
        baseUrl: typeof auth.base_url === "string" ? auth.base_url : undefined,
        sessionToken: typeof auth.session_token === "string" ? auth.session_token : undefined,
        expiresAt: typeof auth.expires_at === "number" ? auth.expires_at : undefined,
        email: typeof auth.email === "string" ? auth.email : undefined,
      };
    }
    return out;
  }
}

/**
 * Write credentials at 0600, tightening the home that holds them.
 *
 * A 0600 file inside a 0775 directory is still reachable by every local user,
 * so the directory is tightened too. `mode` on `writeFileSync` applies only
 * when the file is CREATED, so an existing over-permissive file keeps its mode
 * without the explicit chmod.
 */
export function writeCredentials(creds: FpCredentials, raw?: Record<string, unknown>): void {
  const out: Record<string, unknown> = {};
  if (creds.connectedAt !== undefined) out.connectedAt = creds.connectedAt;
  if (creds.cloud) {
    out.cloud = {
      url: creds.cloud.url,
      machine_id: creds.cloud.machineId,
      ...(creds.cloud.machineLabel ? { machine_label: creds.cloud.machineLabel } : {}),
      token: creds.cloud.token,
    };
  }
  if (creds.ingest) {
    out.ingest = { url: creds.ingest.url, key: creds.ingest.key };
  }
  if (creds.jev) {
    out.jev = { url: creds.jev.url, key: creds.jev.key };
  }
  if (creds.org && (creds.org.id || creds.org.slug || creds.org.name || creds.org.since !== undefined)) {
    out.org = {
      ...(creds.org.id ? { id: creds.org.id } : {}),
      ...(creds.org.slug ? { slug: creds.org.slug } : {}),
      ...(creds.org.name ? { name: creds.org.name } : {}),
      ...(creds.org.since !== undefined ? { since: creds.org.since } : {}),
    };
  }
  if (creds.auth && (creds.auth.sessionToken || creds.auth.email)) {
    out.auth = {
      ...(creds.auth.baseUrl ? { base_url: creds.auth.baseUrl } : {}),
      ...(creds.auth.sessionToken ? { session_token: creds.auth.sessionToken } : {}),
      ...(creds.auth.expiresAt ? { expires_at: creds.auth.expiresAt } : {}),
      ...(creds.auth.email ? { email: creds.auth.email } : {}),
    };
  }

  // Same three-step as `writeConfig`: previous bytes, minus the keys this build
  // owns, plus the projection. An unowned key here is a credential a newer build
  // stored, and deleting one costs the machine an enrolment it cannot re-derive.
  const merged = structuredClone(raw ?? readCredentialsRaw().raw);
  for (const path of OWNED_CREDENTIAL_KEYS) deleteOwnedPath(merged, path);
  mergeOnto(merged, out);

  const home = failproofaiHome();
  mkdirSync(home, { recursive: true });
  try {
    if (statSync(home).mode & 0o077) chmodSync(home, 0o700);
  } catch {
    // Not fatal: the file's own 0600 is the primary protection.
  }
  writeJsonAtomically(credentialsFile(), merged);
  try {
    chmodSync(credentialsFile(), 0o600);
  } catch {
    /* best effort on filesystems without POSIX modes */
  }
}

/** True when this machine has any cloud credential at all. */
export function hasCloudCredentials(): boolean {
  const c = readCredentials();
  return Boolean(c.cloud || c.ingest);
}

// ── The Jev slot ─────────────────────────────────────────────────────────────
//
// The one credential in this file that a HOOK reads. Everything else here is
// read by the daemon or a CLI command; this is read by `inspectJevConfig` on
// every gated tool call of a machine whose `jev.json` names the FailproofAI
// Cloud provider — and the key it yields is what lets Jev's answers clear a
// deny. So it is read the way `jev.json` itself is (`semantic/jev-config.ts`),
// not the way `readCredentials` reads: a file or directory other users could
// have written is REFUSED rather than read, because a routing credential for a
// tier that can clear denies must not be one somebody else chose.
//
// And only from `credentialsFile()`, never from `FAILPROOFAI_CLOUD_CREDENTIALS`.
// That override relocates the policy credential for the daemon and CI; honoured
// here it would be an environment variable choosing the key Jev spends, which a
// repository's `.claude/settings.json` can set for a session. `FAILPROOFAI_HOME`
// is not an exception to that rule for the reason `jev-config.ts` gives: it
// moves the whole layout, `jev.json` included.
//
// # A slot counts only while the connection it came with is still there
//
// The slot is written by `config --token` and cleared by `config --disconnect`
// — by THIS build. An older one (1.0.7-beta.2 and before) knows nothing about
// it: its disconnect clears `[cloud]` and `[ingest]` and carries the `jev`
// table over as a key it does not own. So downgrade, disconnect, upgrade, and
// a machine its owner disconnected would find a Cloud key and a Cloud
// `jev.json` both still in place, and Jev would start spending on an org the
// machine had left. So the slot is read as usable only when a FailproofAI Cloud
// connection on the SAME origin — a policy (`[cloud]`) or reporting
// (`[ingest]`) credential — is in the same file. A key carrying `jev:evaluate`
// always carries `events:add` and `policies:pull` too (the server refuses it
// otherwise), so a live Jev connection always has one of them.
//
// And that connection must hold the SAME KEY. The origin alone does not say
// whose connection it is: on hosted FailproofAI Cloud every organisation shares
// one origin. An older build's `config --token` with another org's key
// rewrites `[cloud]` and `[ingest]` to that key and carries the `jev` table
// over untouched, so the origin still matches while the machine now reports
// into the other org — and Jev would go on spending the first org's budget.
// This build's connect writes one key to all three (a partial connect may
// leave one of `[cloud]`/`[ingest]` holding an earlier key, never both), so a
// live slot always has a same-origin credential holding its key.
//
// Only from this file, for the reason above: under `FAILPROOFAI_CLOUD_CREDENTIALS`
// the policy credential lives elsewhere, and an environment variable must not
// be able to re-arm a slot either. The reporting credential is always here,
// and connecting a Jev key writes it.

/** Same bound `jev.json` gets; no legitimate `credentials.json` is near it. */
const MAX_CREDENTIALS_BYTES = 64 * 1024;
/**
 * Non-blocking, so a FIFO in the file's place cannot hang a hook in `open()`.
 * A function, not a module-level constant: this module is imported everywhere,
 * and reading `fs.constants` at import time would make every importer depend on
 * it — including test doubles of `node:fs` that never needed it before.
 */
const credentialsOpenFlags = (): number => fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0);
/** Group- or world-WRITE bits on the directory: whoever has them can replace the file. */
const DIR_WRITABLE_BY_OTHERS = 0o022;

export type JevCloudCredentialRead =
  | { status: "ok"; path: string; credential: JevCloudCredential }
  /**
   * No usable Jev credential: no file, no `jev` slot, or a slot no live
   * connection backs (see "A slot counts only while…" above).
   */
  | {
      status: "absent";
      path: string;
      /**
       * This machine IS connected to FailproofAI Cloud — a policy or reporting
       * credential is stored — just not with a Jev key. Tells "connected, but
       * the key does not carry Jev" apart from "not connected at all".
       */
      connected: boolean;
      /** A `jev` slot is there, but no connection on its origin holding its key is: it is ignored. */
      orphaned?: true;
    }
  | {
      status: "refused";
      path: string;
      /** The file's permission bits, when they are the reason. */
      mode: number | null;
      reason: "too-open" | "unreadable" | "too-large" | "not-json";
      problem: string;
      /** The command that fixes it, when one does. */
      fix?: string;
    };

/** A `jev` table with two non-empty strings, or null. Shape only; `jev-config.ts` validates the values. */
function projectJevSlot(raw: unknown): JevCloudCredential | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { url, key } = raw as Record<string, unknown>;
  return typeof url === "string" && url && typeof key === "string" && key ? { url, key } : null;
}

/**
 * The `jev` slot, read owner-only.
 *
 * The file is opened once and every check runs against that descriptor, so the
 * permissions checked are the permissions of the bytes read — the same shape
 * as `inspectJevConfig`, for the same reason. Never throws.
 */
export function readJevCloudCredential(): JevCloudCredentialRead {
  const path = credentialsFile();
  let fd: number;
  try {
    fd = openSync(path, credentialsOpenFlags());
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "absent", path, connected: false };
    return { status: "refused", path, mode: null, reason: "unreadable", problem: `cannot open ${path} (${code ?? "error"})` };
  }
  let text: string;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { status: "refused", path, mode: null, reason: "unreadable", problem: `${path} is not a regular file` };
    // On Windows `mode` is synthesized and would refuse every file while
    // protecting nothing; Jev setup is refused there anyway.
    const meaningful = process.platform !== "win32";
    const mode = st.mode & 0o777;
    if (meaningful && (mode & 0o077) !== 0) {
      return {
        status: "refused",
        path,
        mode,
        reason: "too-open",
        problem:
          `${path} is ${mode.toString(8).padStart(4, "0")}; it holds the key Jev sends to FailproofAI Cloud, ` +
          `so it must be owner-only (chmod 600 ${path})`,
        fix: `chmod 600 ${path}`,
      };
    }
    if (meaningful) {
      let dirMode: number | null = null;
      try {
        const m = statSync(dirname(path)).mode & 0o777;
        if ((m & DIR_WRITABLE_BY_OTHERS) !== 0) dirMode = m;
      } catch {
        // No permission to stat it: the read below reports what it can.
      }
      if (dirMode !== null) {
        return {
          status: "refused",
          path,
          mode,
          reason: "too-open",
          problem:
            `its directory ${dirname(path)} is ${dirMode.toString(8).padStart(4, "0")} — other users can write there, ` +
            `so they can put their own credentials in its place; it must be owner-only (chmod 700 ${dirname(path)})`,
          fix: `chmod 700 ${dirname(path)}`,
        };
      }
    }
    if (st.size > MAX_CREDENTIALS_BYTES) {
      return { status: "refused", path, mode, reason: "too-large", problem: `${path} is larger than ${MAX_CREDENTIALS_BYTES} bytes` };
    }
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < buf.length) {
      const n = readSync(fd, buf, off, buf.length - off, off);
      if (n === 0) break;
      off += n;
    }
    text = buf.subarray(0, off).toString("utf8");
  } catch (err) {
    return { status: "refused", path, mode: null, reason: "unreadable", problem: `cannot read ${path} (${(err as NodeJS.ErrnoException).code ?? "error"})` };
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Nothing useful to do.
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: "refused", path, mode: null, reason: "not-json", problem: `${path} is not valid JSON` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "refused", path, mode: null, reason: "not-json", problem: `${path} does not hold a JSON object` };
  }
  const fields = parsed as Record<string, unknown>;
  // The same projection `readCredentials` uses, so "a cloud block without a
  // token is not a cloud block" means the same thing here as everywhere else.
  const others = projectCredentials(fields);
  const connections = [
    others.cloud ? { origin: originOrNull(others.cloud.url), key: others.cloud.token } : null,
    others.ingest ? { origin: originOrNull(others.ingest.url), key: others.ingest.key } : null,
  ].filter((c): c is { origin: string; key: string } => c !== null && c.origin !== null);
  const connected = connections.length > 0;
  const credential = projectJevSlot(fields.jev);
  if (!credential) return { status: "absent", path, connected };
  const slotOrigin = originOrNull(credential.url);
  // The same origin AND the same key: see "A slot counts only while…" above.
  const backed = slotOrigin !== null && connections.some((c) => c.origin === slotOrigin && c.key === credential.key);
  if (!backed) return { status: "absent", path, connected, orphaned: true };
  return { status: "ok", path, credential };
}

/** A URL's origin, or null for a missing or unparseable one. */
function originOrNull(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/** Store the `jev` slot (0600, owner-only home), keeping every other credential. */
export function writeJevCloudCredential(credential: JevCloudCredential): string {
  writeCredentials({ ...readCredentials(), jev: { url: credential.url, key: credential.key } });
  return credentialsFile();
}

/** Remove the `jev` slot. True if there was one. Every other credential stays. */
export function clearJevCloudCredential(): boolean {
  const current = readCredentials();
  if (!current.jev) return false;
  const { jev: _dropped, ...rest } = current;
  writeCredentials(rest);
  return true;
}

function writeFileAt(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, "utf8");
}
