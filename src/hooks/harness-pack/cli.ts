/**
 * `failproofai harness add <id>` / `harness remove <id>`, the harness-pack rows
 * of `harness list`, and the refresh `failproofai update` runs.
 *
 * Wording is deliberately short (one line per outcome): see
 * `~/Desktop/failproofai-harness-api-design.md` §11 for the strings.
 */
import { optsFor, screenKit } from "../tui";
import { isAbsolute } from "node:path";
import { INSTALL_SCHEMAS, isTier1Id, harnessIdProblem, parseHarnessManifest, HARNESS_SOURCE, type HarnessManifest } from "./manifest";
import { HarnessStrayError, harnessSettingsPath, sameFile, installHarnessHooks, moveHarnessHooks, uninstallHarnessHooks, uninstallHarnessHooksAt } from "./install";
import {
  adapterIntact,
  readHarnessRecord,
  readHarnessSidecar,
  siteFile,
  withHarnessLock,
  withSettingsFileLock,
  settingsLockTarget,
  fetchHarnessPack,
  fetchHarnessRelease,
  forgetInstalledHarness,
  readInstalledHarnesses,
  recordInstalledHarness,
  storeAdapter,
  type HarnessRelease,
  type HarnessScope,
  type InstalledHarnessRecord,
} from "./store";

export interface HarnessPackResult {
  lines: string[];
  exitCode: number;
}

const kitFor = () => screenKit(optsFor(process.stdout));
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const SOURCE = `${HARNESS_SOURCE.owner}/${HARNESS_SOURCE.repo}`;

/** Injected in tests; the real one finds the installed failproofai on PATH. */
export interface HarnessPackDeps {
  binaryPath: () => string;
  cwd: () => string;
}

async function defaultBinaryPath(): Promise<string> {
  const { resolveFailproofaiBinary } = await import("../manager");
  return resolveFailproofaiBinary();
}

function parseScope(args: string[]): { scope: HarnessScope | null; rest: string[]; error?: string } {
  const rest: string[] = [];
  let scope: HarnessScope | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--scope") {
      const v = args[i + 1];
      if (v !== "user" && v !== "project") return { scope: null, rest, error: "--scope takes user or project." };
      scope = v;
      i++;
    } else {
      rest.push(args[i]);
    }
  }
  return { scope, rest };
}

function availableLines(release: HarnessRelease): string[] {
  const kit = kitFor();
  if (release.catalog.length === 0) return [`  No harness packs in ${SOURCE} yet.`];
  return kit.rows(
    release.catalog.map((e): [string, string] => [
      e.id,
      `${e.displayName}${e.maintainer ? ` · ${e.maintainer}` : ""}${e.status === "unmaintained" ? " · unmaintained" : ""}`,
    ]),
  );
}

type HookSite = InstalledHarnessRecord["hooks"][number];

function priorManifest(record: InstalledHarnessRecord | undefined): HarnessManifest | null {
  if (!record) return null;
  try {
    return parseHarnessManifest(record.manifest);
  } catch {
    return null;
  }
}

/**
 * Every manifest whose hooks may still be on disk for this record: the
 * releases a pending update replaces, then its own. Unreadable ones are
 * skipped, duplicates dropped.
 */
function recordReleases(
  record: InstalledHarnessRecord | undefined,
): Array<{ manifest: HarnessManifest; adapter: string | null; version: string }> {
  if (!record) return [];
  const out: Array<{ manifest: HarnessManifest; adapter: string | null; version: string }> = [];
  const seen = new Set<string>();
  const raws: Array<{ raw: unknown; adapter: string | null; version: string }> = [
    ...(record.previous ?? []).map((raw, i) => ({
      raw,
      adapter: record.previousAdapters?.[i] ?? null,
      version: record.previousVersions?.[i] ?? "",
    })),
    { raw: record.manifest, adapter: record.adapter?.digest ?? null, version: record.version },
  ];
  for (const { raw, adapter, version } of raws) {
    try {
      const manifest = parseHarnessManifest(raw);
      const key = JSON.stringify([manifest, adapter, version]);
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ manifest, adapter, version });
      }
    } catch {
      // A manifest this build cannot read has no locations to offer.
    }
  }
  return out;
}

function recordManifests(record: InstalledHarnessRecord | undefined): HarnessManifest[] {
  return recordReleases(record).map((r) => r.manifest);
}

type Stray = NonNullable<InstalledHarnessRecord["strays"]>[number];

interface Reconciled {
  sites: HookSite[];
  errors: string[];
  /** Old locations that could not be cleaned: their hooks may still be there. */
  strays: Stray[];
}

/**
 * Bring every hook site to `next`'s manifest. For each earlier manifest whose
 * hooks may still be at a site (`priors`), a different file or layout has our
 * entries taken out first; a scope the new release dropped is uninstalled and
 * left out of the returned sites. Writing is idempotent: a run that failed or
 * was interrupted is simply run again, with the same priors.
 */
/** Hold the settings-file lock of every path, in one order, so two writers never deadlock. */
async function withFiles<T>(paths: Array<string | null>, fn: () => Promise<T>): Promise<T> {
  // Deduplicated and ordered by the file each path writes, not the name.
  const sorted = [...new Set(paths.filter((p): p is string => Boolean(p)).map(settingsLockTarget))].sort();
  const run = (i: number): Promise<T> => (i === sorted.length ? fn() : withSettingsFileLock(sorted[i], () => run(i + 1)));
  return run(0);
}

async function reconcileHookSites(
  priors: HarnessManifest[],
  next: HarnessManifest,
  sites: HookSite[],
  binaryPath: () => Promise<string>,
  /** The release being written, carried in every hook command (`--release`). */
  release: string,
): Promise<Reconciled> {
  const kept: HookSite[] = [];
  const errors: string[] = [];
  const strays: Stray[] = [];
  for (const site of sites) {
    const newPath = harnessSettingsPath(next, site.scope, site.cwd);
    const moving = priors.filter((prior) => {
      const oldPath = harnessSettingsPath(prior, site.scope, site.cwd);
      return oldPath !== null && (oldPath !== newPath || prior.install.schema !== next.install.schema);
    });
    if (newPath) kept.push(site);
    const bin = site.scope === "user" && newPath ? await binaryPath() : "";
    await withFiles([newPath, ...moving.map((prior) => harnessSettingsPath(prior, site.scope, site.cwd))], async () => {
      if (moving.length === 0) {
        if (!newPath) return;
        try {
          installHarnessHooks(next, site.scope, bin, site.cwd, release);
        } catch (err) {
          errors.push(`${newPath}: ${errText(err)}`);
        }
        return;
      }
      // Each move writes the new location before taking the old one away
      // (or rewrites one file once), so a site never ends up with no hooks.
      for (const prior of moving) {
        try {
          moveHarnessHooks(prior, next, site.scope, bin, site.cwd, release);
        } catch (err) {
          if (err instanceof HarnessStrayError) strays.push({ path: err.path, schema: err.schema });
          errors.push(err instanceof HarnessStrayError ? err.message : `${newPath ?? site.scope}: ${errText(err)}`);
        }
      }
    });
  }
  return { sites: kept, errors, strays };
}

/**
 * Recovered files the new release no longer writes. Compared by FILE, not by
 * path string: an old path that names the same file as a new one (a symlink)
 * holds the hooks just written, and cleaning it would take them out again.
 */
function staleFiles(files: Stray[], sites: HookSite[], manifest: HarnessManifest): Stray[] {
  const live = sites.map((s) => harnessSettingsPath(manifest, s.scope, s.cwd)).filter((p): p is string => p !== null);
  return files.filter((f) => !(f.schema === manifest.install.schema && live.some((p) => sameFile(p, f.path))));
}

/** How many releases' protocol and event maps a record remembers. */
const RELEASE_HISTORY_MAX = 50;

function mergeReleaseHistory(
  prior: InstalledHarnessRecord | undefined,
  next: InstalledHarnessRecord,
): NonNullable<InstalledHarnessRecord["releaseHistory"]> {
  const history: NonNullable<InstalledHarnessRecord["releaseHistory"]> = { ...(prior?.releaseHistory ?? {}) };
  const add = (version: string | undefined, raw: unknown) => {
    const m = raw as { respondAs?: unknown; events?: unknown } | undefined;
    if (!version || typeof m?.respondAs !== "string" || !m.events || typeof m.events !== "object") return;
    delete history[version]; // re-inserted last: the newest end of the history
    history[version] = { respondAs: m.respondAs, events: m.events as Record<string, string> };
  };
  if (prior) {
    (prior.previous ?? []).forEach((raw, i) => add(prior.previousVersions?.[i], raw));
    add(prior.version, prior.manifest);
  }
  add(next.version, next.manifest);
  const versions = Object.keys(history);
  for (const v of versions.slice(0, Math.max(0, versions.length - RELEASE_HISTORY_MAX))) delete history[v];
  return history;
}

/** The settings files of a record's releases whose manifests no longer validate, read off the raw manifests. */
function unparseableReleaseFiles(record: InstalledHarnessRecord): Stray[] {
  const out: Stray[] = [];
  for (const raw of [...(record.previous ?? []), record.manifest]) {
    try {
      parseHarnessManifest(raw);
      continue;
    } catch {
      // Its locations would be lost with it.
    }
    for (const site of record.hooks ?? []) {
      const f = siteFile(raw, site);
      if (f && (INSTALL_SCHEMAS as readonly string[]).includes(f.schema) && !out.some((x) => x.path === f.path && x.schema === f.schema)) {
        out.push(f as Stray);
      }
    }
  }
  return out;
}

/** Releases kept after an update completes, for hooks of agents still running from before it. */
const KEPT_RELEASES = 3;

/** What an unreadable record's sidecar still knows: its sites and the files they were written to. */
function recoverFromSidecar(id: string): { hooks: HookSite[]; files: Stray[] } {
  const sidecar = readHarnessSidecar(id);
  const hooks = (sidecar.hooks ?? []).filter(
    (s): s is HookSite =>
      !!s && (s.scope === "user" || (s.scope === "project" && typeof s.cwd === "string" && isAbsolute(s.cwd))),
  );
  const files = (sidecar.files ?? []).filter(
    (f): f is Stray =>
      !!f && typeof f.path === "string" && isAbsolute(f.path) && (INSTALL_SCHEMAS as readonly string[]).includes(f.schema),
  );
  return { hooks, files };
}

/** Take this harness's hooks out of every recorded stray file. Returns the ones that could not be cleaned. */
async function cleanStrays(manifest: HarnessManifest, strays: Stray[] | undefined): Promise<Stray[]> {
  const left: Stray[] = [];
  for (const stray of strays ?? []) {
    try {
      await withFiles([stray.path], async () => {
        uninstallHarnessHooksAt(manifest, stray.path, stray.schema);
      });
    } catch {
      left.push(stray);
    }
  }
  return left;
}

/**
 * The record first, then the hooks, so a hook never fires for a harness or an
 * event the record does not know (that call would be answered as an unknown
 * agent, or as an unmapped event, and let through).
 *
 * The new record is written PENDING, with the manifests it replaces kept as
 * `previous`, and stays so until every site has taken the release. An update
 * interrupted half way, or one where a site failed, therefore leaves a record
 * that maps every event any site may still fire, old or new (checked, never an
 * unmapped allow), that `update` treats as not current and retries against the
 * same earlier manifests, and whose every location `remove` can find. A first
 * install that fails is forgotten again: it wrote no hook.
 */
async function withRecordFirst(
  next: InstalledHarnessRecord,
  prior: InstalledHarnessRecord | undefined,
  work: (priors: HarnessManifest[]) => Promise<Reconciled>,
  /** A re-add recovering an unreadable record: never forgotten on failure, its sidecar is the only map of its hooks. */
  recovering = false,
): Promise<Reconciled> {
  const nextKey = JSON.stringify([parseHarnessManifest(next.manifest), next.adapter?.digest ?? null]);
  // A release is replaced unless it IS the new one (same manifest and adapter);
  // its version travels with it, since hooks name it in `--release`.
  const replaced = recordReleases(prior).filter((r) => JSON.stringify([r.manifest, r.adapter]) !== nextKey || r.version !== next.version);
  const previous = replaced.map((r) => r.manifest);
  // Each with its adapter: the hook path maps a dropped event through the
  // older release, and that release may need its adapter to name the tool.
  // Every release's protocol and events, kept long after its manifest is gone.
  const releaseHistory = mergeReleaseHistory(prior, next);
  // A prior release whose manifest no longer validates has no locations in
  // `recordReleases`; read them off the raw manifest so they are cleaned.
  // Only files the new release does not write itself: a live file recorded as
  // a stray would be cleaned by the next retry BEFORE its hooks are rewritten.
  const lost = prior ? staleFiles(unparseableReleaseFiles(prior), next.hooks, parseHarnessManifest(next.manifest)) : [];
  if (lost.length > 0) {
    next.strays = [...(next.strays ?? []), ...lost.filter((l) => !(next.strays ?? []).some((s) => s.path === l.path && s.schema === l.schema))];
  }
  const pending: InstalledHarnessRecord = {
    ...next,
    releaseHistory,
    pending: true,
    ...(previous.length > 0
      ? { previous, previousAdapters: replaced.map((r) => r.adapter), previousVersions: replaced.map((r) => r.version) }
      : {}),
  };
  if (previous.length === 0) {
    delete pending.previous;
    delete pending.previousAdapters;
    delete pending.previousVersions;
  }
  recordInstalledHarness(pending);
  let result: Reconciled;
  try {
    result = await work(previous);
  } catch (err) {
    result = { sites: next.hooks, errors: [errText(err)], strays: [] };
  }
  const strays = [...(next.strays ?? []), ...result.strays];
  if (result.errors.length > 0) {
    try {
      if (!prior && !recovering) forgetInstalledHarness(next.id);
      else recordInstalledHarness({ ...pending, hooks: result.sites, ...(strays.length > 0 ? { strays } : {}) });
    } catch (err) {
      result.errors.push(`could not record the partial update: ${errText(err)}`);
    }
    return result;
  }
  // Every site has the new hooks: old files can be cleaned now. A stray that
  // cannot be may still fire an event only the replaced releases map, so the
  // record stays pending with that history and `update` keeps trying.
  // A recovered location that is the very file (and layout) just written holds
  // the new hooks: never cleaned.
  const nextManifest = parseHarnessManifest(next.manifest);
  const stale = staleFiles(strays, result.sites, nextManifest);
  const left = stale.length > 0 ? await cleanStrays(nextManifest, stale) : [];
  if (left.length > 0) {
    recordInstalledHarness({ ...pending, hooks: result.sites, strays: left });
    return { ...result, strays: left };
  }
  const done: InstalledHarnessRecord = { ...next, hooks: result.sites, releaseHistory };
  delete done.pending;
  delete done.strays;
  // The last few releases are KEPT, not cleared: an agent loads its hooks
  // when it starts, so one already running still fires hooks that name a
  // release this update replaced. Those are read with that release, and a
  // release older than these is refused (see the handler), never evaluated
  // with a manifest that did not write it.
  const keep = Math.min(previous.length, KEPT_RELEASES);
  if (keep > 0) {
    done.previous = pending.previous!.slice(-keep);
    done.previousAdapters = pending.previousAdapters!.slice(-keep);
    done.previousVersions = pending.previousVersions!.slice(-keep);
  } else {
    delete done.previous;
    delete done.previousAdapters;
    delete done.previousVersions;
  }
  recordInstalledHarness(done);
  return result;
}

export async function addHarnessPack(args: string[], deps?: Partial<HarnessPackDeps>): Promise<HarnessPackResult> {
  const kit = kitFor();
  const parsed = parseScope(args);
  if (parsed.error) return { lines: [kit.fail(parsed.error)], exitCode: 1 };
  const replace = parsed.rest.includes("--replace");
  const id = parsed.rest.filter((a) => a !== "--replace")[0]?.toLowerCase();

  if (!id) {
    let release: HarnessRelease;
    try {
      release = await fetchHarnessRelease();
    } catch (err) {
      return { lines: [kit.fail(`Could not read ${SOURCE}: ${errText(err)}`)], exitCode: 1 };
    }
    return {
      lines: [kit.fail("Name a harness to add."), ...availableLines(release), `  ${kit.cmd("failproofai harness add <harness>")}`],
      exitCode: 1,
    };
  }
  if (isTier1Id(id)) {
    return { lines: [kit.fail(`${id} is supported built in.`, "failproofai policies --install --cli " + id)], exitCode: 1 };
  }
  const problem = harnessIdProblem(id);
  if (problem) return { lines: [kit.fail(`${id} ${problem}.`)], exitCode: 1 };

  let release: HarnessRelease;
  let fetched: Awaited<ReturnType<typeof fetchHarnessPack>>;
  try {
    release = await fetchHarnessRelease();
    if (!release.catalog.some((e) => e.id === id)) {
      return { lines: [kit.fail(`No harness named ${id} in ${SOURCE}.`), ...availableLines(release)], exitCode: 1 };
    }
    fetched = await fetchHarnessPack(release, id);
  } catch (err) {
    return { lines: [kit.fail(`Could not add ${id}: ${errText(err)}`)], exitCode: 1 };
  }
  const manifest = fetched.manifest;
  const scope: HarnessScope = parsed.scope ?? (manifest.install.scopes.user ? "user" : "project");
  if (!manifest.install.scopes[scope]) {
    return { lines: [kit.fail(`${manifest.displayName} has no ${scope} scope.`)], exitCode: 1 };
  }
  const cwd = (deps?.cwd ?? (() => process.cwd()))();
  const hookSite: HookSite = { scope, ...(scope === "project" ? { cwd } : {}) };
  const binaryPath = () => (deps?.binaryPath ? Promise.resolve(deps.binaryPath()) : defaultBinaryPath());

  // The network is done; everything from reading the prior record to writing
  // the final one holds this harness's lock.
  let failure: string | null = null;
  try {
    failure = await withHarnessLock(id, async () => {
      const read = readHarnessRecord(id);
      const prior = read.state === "ok" ? read.record : undefined;
      // A record that exists but cannot be read is NOT a first install: its
      // sidecar still knows every site and every file they were written to,
      // so the re-add keeps them all, and old files no longer used are cleaned.
      // Also when the record reads but its manifest does not: that manifest's
      // file locations are otherwise lost with it.
      const recovered =
        read.state === "unreadable" || (prior !== undefined && priorManifest(prior) === null) ? recoverFromSidecar(id) : null;
      // Unreadable, and nothing else says where its hooks are: a re-add would
      // forget them and a later remove would leave them behind. Only an
      // explicit --replace starts over.
      if (read.state === "unreadable" && !Array.isArray(readHarnessSidecar(id).hooks) && !replace) {
        return `its record cannot be read and nothing else records where its hooks are; to start over and lose track of them, run failproofai harness add ${id} --replace`;
      }
      const priorSites = prior?.hooks ?? recovered?.hooks ?? [];
      const others = priorSites.filter((h) => !(h.scope === hookSite.scope && h.cwd === hookSite.cwd));
      // A new release replaces the one manifest every site shares, so every
      // site moves with it; on the same, settled release only the new one is written.
      const sameRelease = Boolean(prior && prior.version === release.tag && !prior.pending);
      const sites = sameRelease ? [hookSite] : [...others, hookSite];
      const next: InstalledHarnessRecord = {
        id,
        version: release.tag,
        ...(release.commit ? { commit: release.commit } : {}),
        source: SOURCE,
        manifest,
        ...(fetched.adapter ? { adapter: { digest: fetched.adapter.digest } } : {}),
        installedAt: new Date().toISOString(),
        hooks: [...others, hookSite],
        ...(prior?.strays?.length ? { strays: prior.strays } : {}),
      };
      if (recovered) {
        // Files the recovered sites no longer resolve to under this release
        // may still hold hooks: recorded as strays, cleaned now or by update.
        const stale = staleFiles(recovered.files, next.hooks, manifest);
        if (stale.length > 0) next.strays = stale;
      }
      if (fetched.adapter) storeAdapter(fetched.adapter);
      const reconciled = await withRecordFirst(
        next,
        prior,
        async (priors) => {
          const done = await reconcileHookSites(priors, manifest, sites, binaryPath, release.tag);
          // Old files from a recovered record, cleaned only now that every
          // site's new hooks are written; any left stay recorded as strays.
          if (recovered && next.strays?.length && done.errors.length === 0) {
            // Never the very file just written (by any name): it holds the new hooks.
            const written = sameRelease ? [...others, ...done.sites] : done.sites;
            const left = await cleanStrays(manifest, staleFiles(next.strays, written, manifest));
            if (left.length > 0) next.strays = left;
            else delete next.strays;
          }
          return { ...done, sites: sameRelease ? [...others, ...done.sites] : done.sites };
        },
        recovered !== null,
      );
      return reconciled.errors.length > 0 ? reconciled.errors.join("; ") : null;
    });
  } catch (err) {
    failure = errText(err);
  }
  if (failure !== null) return { lines: [kit.fail(`Could not add ${id}: ${failure}`)], exitCode: 1 };

  const entry = release.catalog.find((e) => e.id === id);
  const lines = [
    kit.ok(
      `Added ${manifest.displayName} (${id}@${release.tag}), maintained by ${manifest.maintainer.name}. Hooks installed: ${scope}.`,
    ),
  ];
  if (entry?.status === "unmaintained") lines.push(kit.caution(`${manifest.displayName} is marked unmaintained in ${SOURCE}.`));
  return { lines, exitCode: 0 };
}

export async function removeHarnessPack(args: string[]): Promise<HarnessPackResult> {
  const kit = kitFor();
  const id = args[0]?.toLowerCase();
  if (!id) return { lines: [kit.fail("Name a harness to remove."), `  ${kit.cmd("failproofai harness remove <harness>")}`], exitCode: 1 };
  if (harnessIdProblem(id) !== null) return { lines: [kit.fail(`No harness named ${id} is installed.`)], exitCode: 1 };
  try {
    return await withHarnessLock(id, async () => {
      const read = readHarnessRecord(id);
      // A record that cannot be read cannot say where its hooks are; forgetting
      // it would leave them answering as an unknown agent. `add` rewrites it.
      if (read.state === "unreadable") return { lines: [kit.fail(read.reason, `failproofai harness add ${id}`)], exitCode: 1 };
      if (read.state === "absent") return { lines: [kit.fail(`No harness named ${id} is installed.`)], exitCode: 1 };
      const record = read.record;
      // Hooks out first: removing the record first would leave hooks answering
      // as an unknown agent in between. Every manifest a pending update still
      // has hooks under is searched, not only the newest.
      const manifests = recordManifests(record);
      const problems: string[] = [];
      if (manifests.length === 0) problems.push(`the record of ${id} holds no manifest this failproofai can read`);
      for (const manifest of manifests) {
        for (const site of record.hooks ?? []) {
          const path = harnessSettingsPath(manifest, site.scope, site.cwd);
          try {
            await withFiles([path], async () => {
              uninstallHarnessHooks(manifest, site.scope, site.cwd);
            });
          } catch (err) {
            problems.push(`${path ?? site.scope}: ${errText(err)}`);
          }
        }
      }
      if (manifests.length > 0) {
        // Every file the sidecar recorded too: a manifest that no longer parses
        // takes its locations with it, and the sidecar still has them.
        const sidecarFiles = recoverFromSidecar(id).files;
        const known = [...(record.strays ?? []), ...sidecarFiles.filter((f) => !(record.strays ?? []).some((s) => s.path === f.path && s.schema === f.schema))];
        for (const stray of await cleanStrays(manifests[manifests.length - 1], known)) problems.push(`${stray.path}: could not be cleaned`);
      }
      if (problems.length > 0) {
        return { lines: [kit.fail(`Could not remove ${id}'s hooks: ${[...new Set(problems)].join("; ")}`)], exitCode: 1 };
      }
      forgetInstalledHarness(id);
      return { lines: [kit.ok(`Removed ${record.manifest?.displayName ?? id}.`)], exitCode: 0 };
    });
  } catch (err) {
    return { lines: [kit.fail(`Could not remove ${id}: ${errText(err)}`)], exitCode: 1 };
  }
}

/** `harness list`'s rows for installed packs. Empty when none are installed. */
export function harnessPackListLines(): string[] {
  const kit = kitFor();
  const installed = readInstalledHarnesses();
  if (installed.state === "unreadable") return ["", kit.head("Harness packs"), kit.fail(installed.reason)];
  const records = Object.values(installed.records);
  const unreadable = installed.state === "ok" ? Object.entries(installed.errors) : [];
  if (records.length === 0 && unreadable.length === 0) return [];
  return [
    "",
    kit.head("Harness packs", `${records.length} from ${SOURCE}`),
    ...kit.rows(
      records.map((r): [string, string] => {
        let status = "ok";
        try {
          parseHarnessManifest(r.manifest);
        } catch (err) {
          status = `broken: ${errText(err)}`;
        }
        if (status === "ok" && r.pending) status = "update incomplete; run failproofai update";
        return [r.id, `${r.manifest?.displayName ?? r.id} · ${r.manifest?.maintainer?.name ?? "?"} · ${r.version} · ${status}`];
      }),
    ),
    ...kit.rows(unreadable.map(([id, reason]): [string, string] => [id, `broken: ${reason}`])),
  ];
}

/**
 * Bring every installed harness pack to the newest release (decision D4).
 * Re-writes each recorded hook site, since a new version may map new events.
 */
export async function refreshHarnessPacks(deps?: Partial<HarnessPackDeps>): Promise<{ lines: string[]; ok: boolean; changed: boolean }> {
  const installed = readInstalledHarnesses();
  if (installed.state === "absent") return { lines: [], ok: true, changed: false };
  if (installed.state === "unreadable") return { lines: [`✕ Harness packs: ${installed.reason}`], ok: false, changed: false };
  const ids = Object.keys(installed.records);
  const listedVersions: Record<string, string> = Object.fromEntries(ids.map((id) => [id, installed.records[id].version]));
  const unreadable = Object.entries(installed.errors);
  if (ids.length === 0 && unreadable.length === 0) return { lines: [], ok: true, changed: false };

  let release: HarnessRelease;
  try {
    release = await fetchHarnessRelease();
  } catch (err) {
    return { lines: [`✕ Harness packs: could not read ${SOURCE}: ${errText(err)}`], ok: false, changed: false };
  }

  const rows: string[] = [];
  let ok = true;
  let changed = false;
  // Its record cannot say where its hooks are, so update cannot move them.
  for (const [id, reason] of unreadable) {
    rows.push(`✕ ${id}  ${reason}; run failproofai harness add ${id}`);
    ok = false;
  }
  const binaryPath = () => (deps?.binaryPath ? Promise.resolve(deps.binaryPath()) : defaultBinaryPath());
  for (const id of ids) {
    try {
      const row = await withHarnessLock(id, async (): Promise<{ text: string; failed: boolean } | null> => {
        // Read again under the lock: an add may have changed it since the listing.
        const read = readHarnessRecord(id);
        if (read.state !== "ok") return null;
        const record = read.record;
        // Changed since the listing (an add in between): the release looked up
        // above may be OLDER than what that add installed, and tags are commits,
        // which do not sort. Leave it; the next update looks again.
        if (record.version !== listedVersions[id]) return null;
        if (!release.catalog.some((e) => e.id === id)) {
          return { text: `  ${id}  no longer in ${SOURCE}; kept at ${record.version}`, failed: false };
        }
        const current = priorManifest(record);
        // Current only when its manifest still reads, its adapter is on disk as
        // recorded (the unavailable guard tells the user to run update, so update
        // must repair it on the same release), and nothing is left pending.
        const intact =
          current !== null && (!record.adapter || adapterIntact(record.adapter.digest)) && !record.strays?.length && !record.pending;
        if (record.version === release.tag && intact) return null;
        const fetched = await fetchHarnessPack(release, id);
        if (fetched.adapter) storeAdapter(fetched.adapter);
        const next: InstalledHarnessRecord = {
          ...record,
          version: release.tag,
          ...(release.commit ? { commit: release.commit } : {}),
          manifest: fetched.manifest,
          installedAt: new Date().toISOString(),
        };
        delete next.pending;
        delete next.previous;
        delete next.previousAdapters;
        delete next.previousVersions;
        if (fetched.adapter) next.adapter = { digest: fetched.adapter.digest };
        else delete next.adapter;
        // Hooks a failed earlier update could not take back: cleaned first,
        // and any still uncleanable stay recorded.
        // Never a file this release still writes (a stray an older version
        // recorded may name one): cleaned here, before the new hooks are
        // written, it would leave the site with none if this update fails.
        const strays = current
          ? await cleanStrays(current, staleFiles(record.strays ?? [], record.hooks ?? [], current))
          : record.strays ?? [];
        if (strays.length > 0) next.strays = strays;
        else delete next.strays;
        // A recorded manifest that no longer parses: its locations come from
        // the sidecar, and are cleaned once the new hooks are written.
        const recoveredFiles = current === null ? recoverFromSidecar(id).files : [];
        const reconciled = await withRecordFirst(next, record, async (priors) => {
          const done = await reconcileHookSites(priors, fetched.manifest, record.hooks ?? [], binaryPath, release.tag);
          if (recoveredFiles.length > 0 && done.errors.length === 0) {
            const stale = staleFiles(recoveredFiles, record.hooks ?? [], fetched.manifest);
            const left = await cleanStrays(fetched.manifest, stale);
            if (left.length > 0) next.strays = [...(next.strays ?? []), ...left];
          }
          return done;
        });
        if (reconciled.errors.length > 0) {
          return { text: `✕ ${id}  could not update: ${reconciled.errors.join("; ")}`, failed: true };
        }
        // Every site moved, but an old hook file still holds hooks it could
        // not take out: the record stays pending, and so does this update.
        const left = readHarnessRecord(id);
        if (left.state === "ok" && left.record.strays?.length) {
          return { text: `✕ ${id}  update incomplete: could not clean ${left.record.strays.map((s) => s.path).join(", ")}`, failed: true };
        }
        return {
          text: record.version === release.tag ? `  ${id}  repaired at ${release.tag}` : `  ${id}  updated ${record.version} → ${release.tag}`,
          failed: false,
        };
      });
      if (!row) continue;
      rows.push(row.text);
      if (row.failed) ok = false;
      else if (!row.text.includes("no longer in")) changed = true;
    } catch (err) {
      rows.push(`✕ ${id}  could not update: ${errText(err)}`);
      ok = false;
    }
  }
  return { lines: rows.length > 0 ? ["Harness packs:", ...rows] : [], ok, changed };
}
