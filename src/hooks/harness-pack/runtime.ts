/**
 * The hook path's view of an installed harness pack.
 *
 * Loaded in-process in the warm worker (decision D3), the way policy packs are.
 * The adapter's digest is re-checked against the record before every first
 * import, and the module is cached by digest, so an adapter swapped on disk
 * after install stops loading instead of running.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { RESPOND_AS_IDS, parseHarnessManifest, type HarnessAdapter, type HarnessManifest, type RespondAs } from "./manifest";
import { adapterPath, readHarnessProtocol, readHarnessRecord, readHarnessSidecar, sha256, type InstalledHarnessRecord } from "./store";

export type ResolvedHarness =
  | {
      kind: "ok";
      id: string;
      record: InstalledHarnessRecord;
      manifest: HarnessManifest;
      adapter: HarnessAdapter | null;
      /**
       * While an update is pending: the releases it replaces, newest first,
       * each with its adapter. `adapterProblem` is set when that release had
       * an adapter that cannot be loaded: a call mapped through it is denied.
       */
      previous: Array<{ manifest: HarnessManifest; adapter: HarnessAdapter | null; adapterProblem?: string; version?: string }>;
    }
  | {
      kind: "broken";
      id: string;
      respondAs: RespondAs;
      reason: string;
      /** Native event → canonical event, from what survived (manifests or the sidecar). */
      events?: HarnessManifest["events"];
      /** Native event → the protocol the release that maps it answers in. */
      protocols?: Record<string, RespondAs>;
      /** By release tag (a hook's `--release`): that release's protocol and event map. */
      releases?: Record<string, { respondAs: RespondAs; events: HarnessManifest["events"] }>;
    };

const adapterCache = new Map<string, HarnessAdapter>();

/** For tests: forget loaded adapters. */
export function resetHarnessAdapterCacheForTest(): void {
  adapterCache.clear();
}

/** The protocol a pack answers in, read defensively from a record that may not parse. */
function asRespondAs(value: unknown): RespondAs | null {
  return typeof value === "string" && (RESPOND_AS_IDS as readonly string[]).includes(value) ? (value as RespondAs) : null;
}

function declaredRespondAs(id: string, record: unknown): RespondAs {
  return (
    asRespondAs((record as { manifest?: { respondAs?: unknown } } | undefined)?.manifest?.respondAs) ??
    asRespondAs(readHarnessProtocol(id)) ??
    "claude"
  );
}

async function loadAdapter(id: string, digest: string): Promise<HarnessAdapter> {
  const cached = adapterCache.get(digest);
  if (cached) return cached;
  const path = adapterPath(digest);
  const bytes = readFileSync(path);
  const actual = sha256(bytes);
  if (actual !== digest) throw new Error(`adapter for ${id} changed on disk (expected ${digest}, found ${actual})`);
  // A file path known only at runtime: the dashboard's bundler must leave it
  // alone, the same marking custom-hooks-loader.ts uses for policy files.
  const url = `${pathToFileURL(path).href}?sha256=${digest}`;
  const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url)) as { default?: unknown };
  const adapter = mod.default;
  if (!adapter || typeof adapter !== "object") throw new Error(`adapter for ${id} has no default export`);
  const a = adapter as Record<string, unknown>;
  for (const fn of ["normalize", "encode", "transcript"] as const) {
    if (a[fn] !== undefined && typeof a[fn] !== "function") throw new Error(`adapter for ${id}: ${fn} is not a function`);
  }
  adapterCache.set(digest, adapter as HarnessAdapter);
  return adapter as HarnessAdapter;
}

/**
 * Resolve `--cli <id>` for a harness pack. Never throws: anything that cannot
 * be loaded comes back `broken`, with the protocol to deny in.
 */
/** What the sidecar remembers of each native event, for a record that cannot be read. */
function sidecarMaps(id: string): {
  events?: HarnessManifest["events"];
  protocols?: Record<string, RespondAs>;
  releases?: Record<string, { respondAs: RespondAs; events: HarnessManifest["events"] }>;
} {
  const sidecar = readHarnessSidecar(id);
  const releases: Record<string, { respondAs: RespondAs; events: HarnessManifest["events"] }> = {};
  for (const [version, r] of Object.entries(sidecar.releases ?? {})) {
    const respondAs = asRespondAs(r?.respondAs);
    if (respondAs && r.events && typeof r.events === "object") releases[version] = { respondAs, events: r.events as HarnessManifest["events"] };
  }
  const remembered = sidecar.events;
  if (!remembered) return Object.keys(releases).length > 0 ? { releases } : {};
  const events: HarnessManifest["events"] = {};
  const protocols: Record<string, RespondAs> = {};
  for (const [native, { event, respondAs }] of Object.entries(remembered)) {
    events[native] = event as HarnessManifest["events"][string];
    const r = asRespondAs(respondAs);
    if (r) protocols[native] = r;
  }
  return { events, protocols, ...(Object.keys(releases).length > 0 ? { releases } : {}) };
}

export async function resolveHarness(id: string): Promise<ResolvedHarness> {
  const read = readHarnessRecord(id);
  if (read.state === "unreadable") {
    return { kind: "broken", id, respondAs: declaredRespondAs(id, undefined), reason: read.reason, ...sidecarMaps(id) };
  }
  if (read.state === "absent") {
    return { kind: "broken", id, respondAs: declaredRespondAs(id, undefined), reason: `harness ${id} is not installed` };
  }
  const record = read.record;
  const respondAs = declaredRespondAs(id, record);
  let manifest: HarnessManifest;
  try {
    manifest = parseHarnessManifest(record.manifest);
    if (manifest.id !== id) throw new Error(`record for ${id} holds the manifest of ${manifest.id}`);
  } catch (err) {
    return { kind: "broken", id, respondAs, reason: err instanceof Error ? err.message : String(err), ...sidecarMaps(id) };
  }
  const previous: Array<{ manifest: HarnessManifest; adapter: HarnessAdapter | null; adapterProblem?: string; version?: string }> = [];
  // Always, not only while pending: a hook naming a release an update has
  // since replaced (an agent still running from before it) is read with it.
  {
    const raws = record.previous ?? [];
    for (let i = raws.length - 1; i >= 0; i--) {
      let older: HarnessManifest;
      try {
        older = parseHarnessManifest(raws[i]);
      } catch {
        continue; // An unreadable earlier manifest maps nothing.
      }
      const digest = record.previousAdapters?.[i] ?? null;
      const version = record.previousVersions?.[i];
      const tag = version ? { version } : {};
      if (!digest) {
        previous.push({ manifest: older, adapter: null, ...tag });
        continue;
      }
      try {
        previous.push({ manifest: older, adapter: await loadAdapter(id, digest), ...tag });
      } catch (err) {
        previous.push({ manifest: older, adapter: null, adapterProblem: (err instanceof Error ? err.message : String(err)) || `adapter for ${id} could not load`, ...tag });
      }
    }
  }
  if (!record.adapter) return { kind: "ok", id, record, manifest, adapter: null, previous };
  try {
    const adapter = await loadAdapter(id, record.adapter.digest);
    return { kind: "ok", id, record, manifest, adapter, previous };
  } catch (err) {
    // The event maps of the releases a pending update replaces come too: a
    // prompt only an older release names is still a prompt, instructed, not denied.
    const events: HarnessManifest["events"] = {};
    const protocols: Record<string, RespondAs> = {};
    const releases: Record<string, { respondAs: RespondAs; events: HarnessManifest["events"] }> = {};
    // Releases only the history remembers (expired from `previous`) first;
    // fuller entries below overwrite them.
    for (const [version, r] of Object.entries(record.releaseHistory ?? {})) {
      if ((RESPOND_AS_IDS as readonly string[]).includes(r?.respondAs) && r.events && typeof r.events === "object") {
        releases[version] = { respondAs: r.respondAs as RespondAs, events: r.events as HarnessManifest["events"] };
      }
    }
    for (const p of [...previous].reverse()) if (p.version) releases[p.version] = { respondAs: p.manifest.respondAs, events: p.manifest.events };
    releases[record.version] = { respondAs: manifest.respondAs, events: manifest.events };
    for (const m of [...[...previous].reverse().map((p) => p.manifest), manifest]) {
      for (const [native, event] of Object.entries(m.events)) {
        events[native] = event;
        protocols[native] = m.respondAs;
      }
    }
    return {
      kind: "broken",
      id,
      respondAs: manifest.respondAs,
      reason: (err instanceof Error ? err.message : String(err)) || `adapter for ${id} could not load`,
      events,
      protocols,
      releases,
    };
  }
}
