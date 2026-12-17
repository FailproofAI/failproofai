/**
 * Installed harness packs: the record on disk, and fetching new ones.
 *
 * ## Layout
 *
 *   ~/.failproofai/harnesses/records/<id>.json    one harness, with its manifest
 *   ~/.failproofai/harnesses/protocols/<id>       its respondAs, for when its record cannot be read
 *   ~/.failproofai/harnesses/adapters/<sha>.mjs   adapter modules, content-addressed
 *
 * The manifest is EMBEDDED in the record rather than kept as a file beside it,
 * so the one read the hook path makes already holds everything needed to
 * answer — including the protocol to answer a broken pack's deny in, which has
 * to be readable precisely when something else is not.
 *
 * ## Trust
 *
 * Fetched only from `FailproofAI/harnesses` releases (decision D2), each asset
 * verified against the release's `SHA256SUMS` before anything is written. As
 * with policy packs that manifest is integrity, not identity; the review that
 * merged the pack is the identity. The adapter's digest is recorded and
 * re-verified before every import, so a file changed after install stops
 * loading rather than running.
 *
 * ## Never on the hook path
 *
 * Everything that touches the network lives here and is reached only from the
 * `harness` command and `failproofai update`. The hook path reads one
 * record, its protocol file and its adapter, nothing else.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, realpathSync, lstatSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve, join, basename } from "node:path";
import { harnessesDir } from "../fp-home";
import { digestFor, packAssetUrl, resolveLatestTag } from "../pack-store";
import { HARNESS_SOURCE, harnessIdProblem, parseHarnessManifest, type HarnessManifest } from "./manifest";

const FETCH_TIMEOUT_MS = 30_000;
/** A manifest or adapter is kilobytes; this is a sanity bound. */
const MAX_ASSET_BYTES = 1024 * 1024;

export const HARNESS_CATALOG_ASSET = "catalog.json";
export const HARNESS_CHECKSUMS_ASSET = "SHA256SUMS";
export const harnessManifestAsset = (id: string) => `${id}.harness.json`;
export const harnessAdapterAsset = (id: string) => `${id}.adapter.mjs`;

export type HarnessScope = "user" | "project";

export interface InstalledHarnessRecord {
  id: string;
  /** The release tag it came from: the 12-character commit it was built at. */
  version: string;
  commit?: string;
  source: string;
  /** The validated manifest, as published. */
  manifest: HarnessManifest;
  /** Present when the pack ships an adapter module. */
  adapter?: { digest: string };
  installedAt: string;
  /** Where hooks were written, so `remove` and `update` can find them again. */
  hooks: Array<{ scope: HarnessScope; cwd?: string }>;
  /**
   * Files holding hooks this harness wrote that its recorded manifest no
   * longer names: a site moved by a release whose update then failed and could
   * not be rolled back. `remove` and the next `update` clean them.
   */
  strays?: Array<{ path: string; schema: HarnessManifest["install"]["schema"] }>;
  /**
   * Set while (or after) a release is being written to the hook sites and not
   * every site has taken it yet: an interrupted or partly failed add or
   * update. `update` treats a pending record as not current and retries.
   */
  pending?: boolean;
  /**
   * While pending: the manifests of the releases this one replaces, oldest
   * first. A site the update has not reached yet still has their hooks, so the
   * hook path maps an event the new release dropped through them (checked,
   * never an unmapped allow), and `update` and `remove` look for hooks at their
   * locations. Cleared once every site has taken the release.
   */
  previous?: HarnessManifest[];
  /** The adapter digest of each `previous` manifest, in the same order (null: it had none). */
  previousAdapters?: Array<string | null>;
  /** The release tag of each `previous` manifest, in the same order. */
  previousVersions?: string[];
  /**
   * Every release this record has had, by tag: its protocol and event map
   * only (small, kept far longer than `previous`). A hook naming a release
   * that is no longer kept whole is still classified by ITS events and
   * denied in ITS protocol, never read as the current release.
   */
  releaseHistory?: Record<string, { respondAs: string; events: Record<string, string> }>;
}

export function harnessesRoot(): string {
  return process.env.FAILPROOFAI_HARNESS_DIR ?? harnessesDir();
}

/**
 * One file per harness. Two `harness add` runs for different harnesses never
 * write the same file, so neither can drop the other's record, and there is no
 * shared file to lock (an earlier single `installed.json` needed a lock, and
 * every way of recovering a crashed holder's lock had a takeover race).
 */
function recordsDir(): string {
  return resolve(harnessesRoot(), "records");
}

export function recordPath(id: string): string {
  return resolve(recordsDir(), `${id}.json`);
}

/**
 * The harness's `respondAs`, kept beside its record. When the record cannot
 * be read, this is how a broken pack's deny is still written in a format its
 * harness reads: a Claude-shaped deny is an ALLOW to a harness that answers as
 * goose or factory.
 */
function protocolPath(id: string): string {
  return resolve(harnessesRoot(), "protocols", id);
}

export function adapterPath(digest: string): string {
  return resolve(harnessesRoot(), "adapters", `${digest}.mjs`);
}

/** One harness's record. ABSENT is not installed; UNREADABLE was declared and cannot be known. */
export type HarnessRecordRead =
  | { state: "absent" }
  | { state: "ok"; record: InstalledHarnessRecord }
  | { state: "unreadable"; reason: string };

export function readHarnessRecord(id: string): HarnessRecordRead {
  const path = recordPath(id);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    return { state: "unreadable", reason: `${path}: ${err instanceof Error ? err.message : String(err)}` };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || (parsed as { id?: unknown }).id !== id) {
      return { state: "unreadable", reason: `${path} is not a record of harness ${id}` };
    }
    // Where the hooks are is what `remove` needs; a record without a readable
    // list of them cannot be removed safely, so it is unreadable, not empty.
    const problem = recordShapeProblem(parsed as Record<string, unknown>);
    if (problem) return { state: "unreadable", reason: `${path}: ${problem}` };
    return { state: "ok", record: parsed as InstalledHarnessRecord };
  } catch (err) {
    return { state: "unreadable", reason: `${path}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function recordShapeProblem(r: Record<string, unknown>): string | null {
  if (!Array.isArray(r.hooks)) return "has no list of hook locations";
  for (const site of r.hooks as unknown[]) {
    const s = site as { scope?: unknown; cwd?: unknown } | null;
    if (!s || typeof s !== "object" || (s.scope !== "user" && s.scope !== "project")) return "has a hook location of no known scope";
    // Absolute only: a relative or empty one would resolve against wherever
    // `remove` happens to run, and miss the hooks it was installed with.
    if (s.scope === "project" && (typeof s.cwd !== "string" || !isAbsolute(s.cwd))) {
      return "has a project hook location with no absolute directory";
    }
  }
  if (r.strays !== undefined) {
    if (!Array.isArray(r.strays)) return "has an unreadable list of stray hook files";
    for (const stray of r.strays as unknown[]) {
      const st = stray as { path?: unknown; schema?: unknown } | null;
      if (!st || typeof st.path !== "string" || typeof st.schema !== "string") return "has an unreadable stray hook file";
    }
  }
  return null;
}

/**
 * What a harness's sidecar remembers, kept beside its record so it survives
 * the record (or its manifest) becoming unreadable: the protocol it answers
 * in, and each native event's canonical event and protocol, across the
 * releases a pending update still has hooks for. A broken pack then still
 * instructs on its prompts, in a format its harness reads.
 */
export interface HarnessSidecar {
  respondAs?: string;
  events?: Record<string, { event: string; respondAs: string }>;
  /** Where hooks were written, so a re-add after the record is lost keeps every site. */
  hooks?: Array<{ scope: HarnessScope; cwd?: string }>;
  /** Every settings file those sites resolve to, under each recorded release, with its layout. */
  files?: Array<{ path: string; schema: string }>;
  /** Each recorded release's protocol and event map, by release tag (a hook's `--release`). */
  releases?: Record<string, { respondAs: string; events: Record<string, string> }>;
}

/** A site's settings file under one manifest, resolved as `install.ts` resolves it. Reads the raw manifest: works where it does not validate. */
export function siteFile(manifest: unknown, site: { scope: HarnessScope; cwd?: string }): { path: string; schema: string } | null {
  const m = manifest as { install?: { scopes?: Record<string, unknown>; schema?: unknown } } | undefined;
  const declared = m?.install?.scopes?.[site.scope];
  const schema = m?.install?.schema;
  if (typeof declared !== "string" || typeof schema !== "string") return null;
  if (site.scope === "user" && declared.startsWith("~/")) return { path: resolve(homedir(), declared.slice(2)), schema };
  if (site.scope === "project" && declared.startsWith("{cwd}/") && site.cwd) return { path: resolve(site.cwd, declared.slice(6)), schema };
  return null;
}

export function readHarnessSidecar(id: string): HarnessSidecar {
  let raw: string;
  try {
    raw = readFileSync(protocolPath(id), "utf8").trim();
  } catch {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as HarnessSidecar;
  } catch {
    // A sidecar from before it carried events: the protocol alone, as text.
  }
  return raw ? { respondAs: raw } : {};
}

/** The respondAs remembered for a harness, or null. */
export function readHarnessProtocol(id: string): string | null {
  return readHarnessSidecar(id).respondAs ?? null;
}

function sidecarFor(record: InstalledHarnessRecord): HarnessSidecar | null {
  const current = record.manifest as { respondAs?: unknown; events?: unknown } | undefined;
  if (!current || typeof current.respondAs !== "string") return null;
  const events: Record<string, { event: string; respondAs: string }> = {};
  for (const m of [...(record.previous ?? []), current] as Array<{ respondAs?: unknown; events?: unknown }>) {
    if (!m || typeof m.respondAs !== "string" || !m.events || typeof m.events !== "object") continue;
    for (const [native, event] of Object.entries(m.events as Record<string, unknown>)) {
      if (typeof event === "string") events[native] = { event, respondAs: m.respondAs };
    }
  }
  const files: Array<{ path: string; schema: string }> = [];
  for (const m of [...(record.previous ?? []), current]) {
    for (const site of record.hooks ?? []) {
      const f = siteFile(m, site);
      if (f && !files.some((x) => x.path === f.path && x.schema === f.schema)) files.push(f);
    }
  }
  for (const s of record.strays ?? []) if (!files.some((x) => x.path === s.path && x.schema === s.schema)) files.push(s);
  const releases: Record<string, { respondAs: string; events: Record<string, string> }> = {};
  const tagged: Array<[string | undefined, { respondAs?: unknown; events?: unknown }]> = [
    ...(record.previous ?? []).map((m, i): [string | undefined, { respondAs?: unknown; events?: unknown }] => [record.previousVersions?.[i], m as { respondAs?: unknown; events?: unknown }]),
    [record.version, current],
  ];
  for (const [version, r] of Object.entries(record.releaseHistory ?? {})) {
    if (typeof r?.respondAs === "string" && r.events && typeof r.events === "object") releases[version] = r;
  }
  for (const [version, m] of tagged) {
    if (!version || typeof m?.respondAs !== "string" || !m.events || typeof m.events !== "object") continue;
    releases[version] = { respondAs: m.respondAs, events: m.events as Record<string, string> };
  }
  return { respondAs: current.respondAs, events, hooks: record.hooks ?? [], files, releases };
}

/**
 * Every installed harness. Never throws. `errors` names records that exist and
 * cannot be read; `state` is unreadable only when the directory itself is.
 */
export type InstalledHarnesses =
  | { state: "absent"; records: Record<string, never>; errors: Record<string, never> }
  | { state: "ok"; records: Record<string, InstalledHarnessRecord>; errors: Record<string, string> }
  | { state: "unreadable"; records: Record<string, never>; errors: Record<string, never>; reason: string };

export function readInstalledHarnesses(): InstalledHarnesses {
  const dir = recordsDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent", records: {}, errors: {} };
    return { state: "unreadable", records: {}, errors: {}, reason: `${dir}: ${err instanceof Error ? err.message : String(err)}` };
  }
  const records: Record<string, InstalledHarnessRecord> = {};
  const errors: Record<string, string> = {};
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    if (harnessIdProblem(id) !== null) continue;
    const read = readHarnessRecord(id);
    if (read.state === "ok") records[id] = read.record;
    else if (read.state === "unreadable") errors[id] = read.reason;
  }
  if (Object.keys(records).length === 0 && Object.keys(errors).length === 0) return { state: "absent", records: {}, errors: {} };
  return { state: "ok", records, errors };
}

/**
 * Should a `--cli <id>` that is not tier 1 be answered as a harness pack?
 *
 * Yes when its record exists, readable or not: an unreadable record is
 * "declared and broken", which denies, never "never heard of it", which would
 * answer as claude. Yes too when the records directory itself cannot be read.
 */
export function isHarnessPackCli(id: string): boolean {
  if (harnessIdProblem(id) !== null) return false;
  if (existsSync(recordPath(id))) return true;
  try {
    readdirSync(recordsDir());
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

function writeAtomic(target: string, bytes: Buffer | string): void {
  const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(temp, bytes);
    renameSync(temp, target);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** How long to wait for another process changing the same harness. FAILPROOFAI_HARNESS_LOCK_WAIT_MS is for tests. */
function lockWaitMs(): number {
  const v = Number(process.env.FAILPROOFAI_HARNESS_LOCK_WAIT_MS);
  return Number.isFinite(v) && v > 0 ? v : 30_000;
}

interface Ticket {
  name: string;
  pid: number;
  at: number;
  choosing: boolean;
  number: number;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: alive, owned by someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Every other live ticket. A dead process's ticket is deleted: its name is
 * unique to it, so nobody else's ticket can be hit. Age alone never deletes
 * one: a holder paused for minutes (a suspended laptop, a stopped process) is
 * still the holder, and taking its ticket would let two processes write. A
 * reused pid can therefore keep a dead ticket alive; the cost of that is a
 * timeout with "try again", never two writers.
 */
function liveTickets(dir: string, mine: string): Ticket[] {
  const out: Ticket[] = [];
  // A failed listing is not "nobody else is here": a directory can allow
  // creating a ticket but not listing them, and two processes would each see
  // an empty room. The error goes up, and the caller's `finally` removes its ticket.
  const names = readdirSync(dir);
  for (const name of names) {
    if (name === mine || !name.endsWith(".ticket")) continue;
    let t: Ticket;
    try {
      t = { name, ...(JSON.parse(readFileSync(resolve(dir, name), "utf8")) as Omit<Ticket, "name">) };
    } catch {
      continue; // gone between the listing and the read
    }
    if (!Number.isInteger(t.pid) || t.pid <= 0 || !pidAlive(t.pid)) {
      rmSync(resolve(dir, name), { force: true });
      continue;
    }
    out.push(t);
  }
  return out;
}

/**
 * Run `fn` holding this harness's lock, so `add`, `update` and `remove` of one
 * harness never interleave (two adds at different scopes would otherwise each
 * write the hook-site list they read, and one site would be dropped).
 *
 * Lamport's bakery, over files. Each process writes only its OWN ticket, under
 * a name unique to it, atomically: it takes a number one above every number it
 * sees, then waits until no other ticket is still choosing or holds a smaller
 * (number, name). Nothing ever deletes another process's ticket except one
 * whose process is dead, so there is no "stale lock taken over twice" race of
 * the kind a single shared lock file has. Different harnesses never wait on
 * each other.
 */
export async function withHarnessLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const dir = resolve(harnessesRoot(), "locks", id);
  mkdirSync(dir, { recursive: true });
  const mine = `${process.pid}-${randomBytes(6).toString("hex")}.ticket`;
  const path = resolve(dir, mine);
  const write = (choosing: boolean, number: number) =>
    writeAtomic(path, JSON.stringify({ pid: process.pid, at: Date.now(), choosing, number }));
  try {
    write(true, 0);
    const number = 1 + Math.max(0, ...liveTickets(dir, mine).map((t) => t.number || 0));
    write(false, number);
    const deadline = Date.now() + lockWaitMs();
    for (;;) {
      const ahead = liveTickets(dir, mine).some(
        (t) => t.choosing || (t.number > 0 && (t.number < number || (t.number === number && t.name < mine))),
      );
      if (!ahead) break;
      if (Date.now() > deadline) throw new Error(`another failproofai is changing harness ${id}; try again`);
      await new Promise((r) => setTimeout(r, 20));
    }
    return await fn();
  } finally {
    rmSync(path, { force: true });
  }
}

/**
 * Serialize changes to one agent settings file. Two packs may name the same
 * file, and they hold different harness locks; without this, both could read
 * the file before either wrote it, and the second write would drop the first
 * pack's hooks. Always taken INSIDE a harness lock, never the other way round.
 */
export function withSettingsFileLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  return withHarnessLock(`file-${sha256(settingsLockTarget(path)).slice(0, 32)}`, fn);
}

/**
 * The file a write to `path` actually lands in: symlinks followed (also a
 * dangling one, and through a parent directory that is a link), so two names
 * for one file share one lock.
 */
export function settingsLockTarget(path: string): string {
  let p = resolve(path);
  for (let hops = 0; hops < 40; hops++) {
    try {
      return realpathSync(p);
    } catch {
      // Missing: a dangling link is followed by hand; otherwise resolve the parent.
    }
    let link: string | null = null;
    try {
      if (lstatSync(p).isSymbolicLink()) link = readlinkSync(p);
    } catch {
      // Not there at all.
    }
    if (link === null) {
      const parent = dirname(p);
      return parent === p ? p : join(settingsLockTarget(parent), basename(p));
    }
    p = resolve(dirname(p), link);
  }
  return p;
}

/** Record (or replace) one harness. The adapter file must already be in place. */
export function recordInstalledHarness(record: InstalledHarnessRecord): void {
  // The sidecar first: a crash between the two leaves one for a harness with
  // no record yet, which nothing reads.
  const sidecar = sidecarFor(record);
  if (sidecar) writeAtomic(protocolPath(record.id), JSON.stringify(sidecar) + "\n");
  writeAtomic(recordPath(record.id), JSON.stringify(record, null, 2) + "\n");
}

/** Forget one harness. Returns the record it removed, or null. */
export function forgetInstalledHarness(id: string): InstalledHarnessRecord | null {
  const read = readHarnessRecord(id);
  rmSync(recordPath(id), { force: true });
  rmSync(protocolPath(id), { force: true });
  return read.state === "ok" ? read.record : null;
}

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fetchAsset(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: "follow" });
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_ASSET_BYTES) throw new Error(`${url} is over the ${MAX_ASSET_BYTES} byte limit`);
  return bytes;
}

export interface CatalogEntry {
  id: string;
  displayName: string;
  maintainer: string;
  status: "maintained" | "unmaintained";
  adapter: boolean;
  verifiedAgainst?: string;
}

export interface HarnessRelease {
  tag: string;
  commit?: string;
  sums: string;
  catalog: CatalogEntry[];
}

function parseCatalog(bytes: Buffer): { commit?: string; harnesses: CatalogEntry[] } {
  const parsed = JSON.parse(bytes.toString("utf8")) as { apiVersion?: unknown; commit?: unknown; harnesses?: unknown };
  if (!parsed || !Array.isArray(parsed.harnesses)) throw new Error("catalog.json lists no harnesses");
  const harnesses: CatalogEntry[] = [];
  for (const raw of parsed.harnesses as Array<Record<string, unknown>>) {
    if (!raw || typeof raw.id !== "string" || harnessIdProblem(raw.id) !== null) continue;
    harnesses.push({
      id: raw.id,
      displayName: typeof raw.displayName === "string" ? raw.displayName : raw.id,
      maintainer: typeof raw.maintainer === "string" ? raw.maintainer : "",
      status: raw.status === "unmaintained" ? "unmaintained" : "maintained",
      adapter: raw.adapter === true,
      ...(typeof raw.verifiedAgainst === "string" ? { verifiedAgainst: raw.verifiedAgainst } : {}),
    });
  }
  return { ...(typeof parsed.commit === "string" ? { commit: parsed.commit } : {}), harnesses };
}

/** The newest release of `FailproofAI/harnesses` (or a named tag) and its catalog, verified. */
export async function fetchHarnessRelease(tag?: string): Promise<HarnessRelease> {
  const resolved = tag ?? (await resolveLatestTag({ ...HARNESS_SOURCE, tag: null }));
  const spec = { ...HARNESS_SOURCE, tag: resolved };
  const sums = (await fetchAsset(packAssetUrl(spec, HARNESS_CHECKSUMS_ASSET))).toString("utf8");
  const catalogBytes = await fetchAsset(packAssetUrl(spec, HARNESS_CATALOG_ASSET));
  verify(sums, HARNESS_CATALOG_ASSET, catalogBytes);
  const catalog = parseCatalog(catalogBytes);
  return { tag: resolved, ...(catalog.commit ? { commit: catalog.commit } : {}), sums, catalog: catalog.harnesses };
}

function verify(sums: string, asset: string, bytes: Buffer): string {
  const expected = digestFor(sums, asset);
  if (!expected) throw new Error(`SHA256SUMS has no line for ${asset}`);
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${asset} does not match SHA256SUMS (expected ${expected}, got ${actual})`);
  return actual;
}

export interface FetchedHarness {
  manifest: HarnessManifest;
  adapter?: { bytes: Buffer; digest: string };
}

/** Fetch and validate one harness from a release. Writes nothing. */
export async function fetchHarnessPack(release: HarnessRelease, id: string): Promise<FetchedHarness> {
  const entry = release.catalog.find((e) => e.id === id);
  if (!entry) throw new Error(`no harness named ${id} in FailproofAI/harnesses@${release.tag}`);
  const spec = { ...HARNESS_SOURCE, tag: release.tag };
  const manifestBytes = await fetchAsset(packAssetUrl(spec, harnessManifestAsset(id)));
  verify(release.sums, harnessManifestAsset(id), manifestBytes);
  const manifest = parseHarnessManifest(JSON.parse(manifestBytes.toString("utf8")));
  if (manifest.id !== id) throw new Error(`${harnessManifestAsset(id)} declares id ${manifest.id}`);
  if (!entry.adapter) return { manifest };
  const bytes = await fetchAsset(packAssetUrl(spec, harnessAdapterAsset(id)));
  const digest = verify(release.sums, harnessAdapterAsset(id), bytes);
  return { manifest, adapter: { bytes, digest } };
}

/** Put a fetched adapter in place. Content-addressed, so it never disturbs a live one. */
export function storeAdapter(adapter: { bytes: Buffer; digest: string }): void {
  const target = adapterPath(adapter.digest);
  if (existsSync(target) && sha256(readFileSync(target)) === adapter.digest) return;
  writeAtomic(target, adapter.bytes);
}

/** Whether an adapter is on disk and still matches the digest it was recorded with. */
export function adapterIntact(digest: string): boolean {
  try {
    return sha256(readFileSync(adapterPath(digest))) === digest;
  } catch {
    return false;
  }
}
