/**
 * `failproofai harness add <id>` / `harness remove <id>`, the harness-pack rows
 * of `harness list`, and the refresh `failproofai update` runs.
 *
 * Wording is deliberately short (one line per outcome): see
 * `~/Desktop/failproofai-harness-api-design.md` §11 for the strings.
 */
import { optsFor, screenKit } from "../tui";
import { isTier1Id, harnessIdProblem, parseHarnessManifest, HARNESS_SOURCE } from "./manifest";
import { harnessSettingsPath, installHarnessHooks, uninstallHarnessHooks } from "./install";
import {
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
  const hookSite = { scope, ...(scope === "project" ? { cwd } : {}) };
  const hooks = [
    ...(prior?.hooks ?? []).filter((h) => !(h.scope === hookSite.scope && h.cwd === hookSite.cwd)),
    hookSite,
  ];
  const record: InstalledHarnessRecord = {
    id,
    version: release.tag,
    ...(release.commit ? { commit: release.commit } : {}),
    source: SOURCE,
    manifest,
    ...(fetched.adapter ? { adapter: { digest: fetched.adapter.digest } } : {}),
    installedAt: new Date().toISOString(),
    hooks,
  };

  try {
    if (fetched.adapter) storeAdapter(fetched.adapter);
    // The record first: a hook that fires before it exists would be answered
    // as an unknown agent. Rolled back if the hooks cannot be written.
    recordInstalledHarness(record);
    const binaryPath = scope === "user" ? (deps?.binaryPath ? deps.binaryPath() : await defaultBinaryPath()) : "";
    installHarnessHooks(manifest, scope, binaryPath, cwd);
  } catch (err) {
    try {
      if (prior) recordInstalledHarness(prior);
      else forgetInstalledHarness(id);
    } catch {
      // The add already failed; the error below is the one to act on.
    }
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
    if (record.version === release.tag) continue;
    try {
      const fetched = await fetchHarnessPack(release, record.id);
      if (fetched.adapter) storeAdapter(fetched.adapter);
      const next: InstalledHarnessRecord = {
        ...record,
        version: release.tag,
        ...(release.commit ? { commit: release.commit } : {}),
        manifest: fetched.manifest,
        installedAt: new Date().toISOString(),
      };
      if (fetched.adapter) next.adapter = { digest: fetched.adapter.digest };
      else delete next.adapter;
      recordInstalledHarness(next);
      for (const site of record.hooks ?? []) {
        const binaryPath = site.scope === "user" ? (deps?.binaryPath ? deps.binaryPath() : await defaultBinaryPath()) : "";
        installHarnessHooks(fetched.manifest, site.scope, binaryPath, site.cwd);
      }
      rows.push(`  ${record.id}  updated ${record.version} → ${release.tag}`);
      changed = true;
    } catch (err) {
      rows.push(`✕ ${record.id}  could not update: ${errText(err)}`);
      ok = false;
    }
  }
  return { lines: rows.length > 0 ? ["Harness packs:", ...rows] : [], ok, changed };
}
