/**
 * `failproofai harness add <id>` / `harness remove <id>`, the harness-pack rows
 * of `harness list`, and the refresh `failproofai update` runs.
 *
 * Wording is deliberately short (one line per outcome): see
 * `~/Desktop/failproofai-harness-api-design.md` §11 for the strings.
 */
import { optsFor, screenKit } from "../tui";
import { isTier1Id, harnessIdProblem, parseHarnessManifest, HARNESS_SOURCE, type HarnessManifest } from "./manifest";
import { harnessSettingsPath, installHarnessHooks, uninstallHarnessHooks } from "./install";
import {
  adapterIntact,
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
 * Bring every hook site to `next`'s manifest. A site whose file or layout
 * changed between versions has the old entries taken out of the OLD location
 * first, and a scope the new version dropped is uninstalled and left out of
 * the returned sites, so `remove` can still find every hook later. Writing is
 * idempotent: a run that failed partway is simply run again.
 */
async function reconcileHookSites(
  prior: HarnessManifest | null,
  next: HarnessManifest,
  sites: HookSite[],
  binaryPath: () => Promise<string>,
): Promise<{ sites: HookSite[]; errors: string[] }> {
  const kept: HookSite[] = [];
  const errors: string[] = [];
  for (const site of sites) {
    const newPath = harnessSettingsPath(next, site.scope, site.cwd);
    try {
      if (prior) {
        const oldPath = harnessSettingsPath(prior, site.scope, site.cwd);
        if (oldPath && (oldPath !== newPath || prior.install.schema !== next.install.schema)) {
          uninstallHarnessHooks(prior, site.scope, site.cwd);
        }
      }
      if (!newPath) continue;
      installHarnessHooks(next, site.scope, site.scope === "user" ? await binaryPath() : "", site.cwd);
      kept.push(site);
    } catch (err) {
      kept.push(site);
      errors.push(`${newPath ?? site.scope}: ${errText(err)}`);
    }
  }
  return { sites: kept, errors };
}

/**
 * The record first, then the hooks. A hook that fires before its harness is
 * recorded is answered as an unknown agent (Claude's format, a warning, no
 * pack checks), so the record must already name the new manifest when the
 * first hook is written. When any site fails, the prior record is put back
 * (or a first install's record removed), so nothing is left marked current
 * that is not, and the next `update` retries every site.
 */
async function withRecordFirst(
  next: InstalledHarnessRecord,
  prior: InstalledHarnessRecord | undefined,
  work: () => Promise<{ sites: HookSite[]; errors: string[] }>,
): Promise<{ sites: HookSite[]; errors: string[] }> {
  recordInstalledHarness(next);
  let result: { sites: HookSite[]; errors: string[] };
  try {
    result = await work();
  } catch (err) {
    result = { sites: next.hooks, errors: [errText(err)] };
  }
  if (result.errors.length > 0) {
    try {
      if (prior) recordInstalledHarness(prior);
      else forgetInstalledHarness(next.id);
    } catch (err) {
      result.errors.push(`could not restore the previous record: ${errText(err)}`);
    }
    return result;
  }
  // The sites actually kept (a scope the release dropped is gone).
  if (JSON.stringify(result.sites) !== JSON.stringify(next.hooks)) recordInstalledHarness({ ...next, hooks: result.sites });
  return result;
}

export async function addHarnessPack(args: string[], deps?: Partial<HarnessPackDeps>): Promise<HarnessPackResult> {
  const kit = kitFor();
  const parsed = parseScope(args);
  if (parsed.error) return { lines: [kit.fail(parsed.error)], exitCode: 1 };
  const id = parsed.rest[0]?.toLowerCase();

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

  const installed = readInstalledHarnesses();
  if (installed.state === "unreadable") return { lines: [kit.fail(installed.reason)], exitCode: 1 };
  const prior = installed.records[id];
  const cwd = (deps?.cwd ?? (() => process.cwd()))();
  const hookSite: HookSite = { scope, ...(scope === "project" ? { cwd } : {}) };
  const others = (prior?.hooks ?? []).filter((h) => !(h.scope === hookSite.scope && h.cwd === hookSite.cwd));
  // A new release replaces the one manifest every site shares, so every site
  // moves with it; on the same release only the new site is written.
  const sites = prior && prior.version === release.tag ? [hookSite] : [...others, hookSite];
  const binaryPath = () => (deps?.binaryPath ? Promise.resolve(deps.binaryPath()) : defaultBinaryPath());

  const next: InstalledHarnessRecord = {
    id,
    version: release.tag,
    ...(release.commit ? { commit: release.commit } : {}),
    source: SOURCE,
    manifest,
    ...(fetched.adapter ? { adapter: { digest: fetched.adapter.digest } } : {}),
    installedAt: new Date().toISOString(),
    hooks: [...others, hookSite],
  };
  try {
    if (fetched.adapter) storeAdapter(fetched.adapter);
    const reconciled = await withRecordFirst(next, prior, async () => {
      const done = await reconcileHookSites(priorManifest(prior), manifest, sites, binaryPath);
      return { ...done, sites: prior && prior.version === release.tag ? [...others, ...done.sites] : done.sites };
    });
    if (reconciled.errors.length > 0) {
      return { lines: [kit.fail(`Could not add ${id}: ${reconciled.errors.join("; ")}`)], exitCode: 1 };
    }
  } catch (err) {
    return { lines: [kit.fail(`Could not add ${id}: ${errText(err)}`)], exitCode: 1 };
  }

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
  const installed = readInstalledHarnesses();
  if (installed.state === "unreadable") return { lines: [kit.fail(installed.reason)], exitCode: 1 };
  const record = installed.records[id];
  if (!record) return { lines: [kit.fail(`No harness named ${id} is installed.`)], exitCode: 1 };
  // Hooks out first: removing the record first would leave hooks answering as
  // an unknown agent in between.
  const problems: string[] = [];
  try {
    const manifest = parseHarnessManifest(record.manifest);
    for (const site of record.hooks ?? []) {
      try {
        uninstallHarnessHooks(manifest, site.scope, site.cwd);
      } catch (err) {
        problems.push(`${harnessSettingsPath(manifest, site.scope, site.cwd) ?? site.scope}: ${errText(err)}`);
      }
    }
  } catch (err) {
    problems.push(errText(err));
  }
  if (problems.length > 0) {
    return { lines: [kit.fail(`Could not remove ${id}'s hooks: ${problems.join("; ")}`)], exitCode: 1 };
  }
  forgetInstalledHarness(id);
  return { lines: [kit.ok(`Removed ${record.manifest?.displayName ?? id}.`)], exitCode: 0 };
}

/** `harness list`'s rows for installed packs. Empty when none are installed. */
export function harnessPackListLines(): string[] {
  const kit = kitFor();
  const installed = readInstalledHarnesses();
  if (installed.state === "unreadable") return ["", kit.head("Harness packs"), kit.fail(installed.reason)];
  const records = Object.values(installed.records);
  if (records.length === 0) return [];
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
        return [r.id, `${r.manifest?.displayName ?? r.id} · ${r.manifest?.maintainer?.name ?? "?"} · ${r.version} · ${status}`];
      }),
    ),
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
  const records = Object.values(installed.records);
  if (records.length === 0) return { lines: [], ok: true, changed: false };

  let release: HarnessRelease;
  try {
    release = await fetchHarnessRelease();
  } catch (err) {
    return { lines: [`✕ Harness packs: could not read ${SOURCE}: ${errText(err)}`], ok: false, changed: false };
  }

  const rows: string[] = [];
  let ok = true;
  let changed = false;
  for (const record of records) {
    if (!release.catalog.some((e) => e.id === record.id)) {
      rows.push(`  ${record.id}  no longer in ${SOURCE}; kept at ${record.version}`);
      continue;
    }
    const prior = priorManifest(record);
    // Current only when its manifest still reads and its adapter is still on
    // disk as recorded: the unavailable guard tells the user to run update, so
    // update must be able to repair a missing adapter on the same release.
    const intact = prior !== null && (!record.adapter || adapterIntact(record.adapter.digest));
    if (record.version === release.tag && intact) continue;
    try {
      const fetched = await fetchHarnessPack(release, record.id);
      if (fetched.adapter) storeAdapter(fetched.adapter);
      const binaryPath = () => (deps?.binaryPath ? Promise.resolve(deps.binaryPath()) : defaultBinaryPath());
      const next: InstalledHarnessRecord = {
        ...record,
        version: release.tag,
        ...(release.commit ? { commit: release.commit } : {}),
        manifest: fetched.manifest,
        installedAt: new Date().toISOString(),
      };
      if (fetched.adapter) next.adapter = { digest: fetched.adapter.digest };
      else delete next.adapter;
      const reconciled = await withRecordFirst(next, record, () =>
        reconcileHookSites(prior, fetched.manifest, record.hooks ?? [], binaryPath),
      );
      if (reconciled.errors.length > 0) {
        // The old record is back, so the next update retries every site.
        rows.push(`✕ ${record.id}  could not update: ${reconciled.errors.join("; ")}`);
        ok = false;
        continue;
      }
      rows.push(
        record.version === release.tag
          ? `  ${record.id}  repaired at ${release.tag}`
          : `  ${record.id}  updated ${record.version} → ${release.tag}`,
      );
      changed = true;
    } catch (err) {
      rows.push(`✕ ${record.id}  could not update: ${errText(err)}`);
      ok = false;
    }
  }
  return { lines: rows.length > 0 ? ["Harness packs:", ...rows] : [], ok, changed };
}
