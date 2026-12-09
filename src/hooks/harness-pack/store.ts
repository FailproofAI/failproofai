/**
 * Installed harness packs: the record on disk, and fetching new ones.
 *
 * ## Layout
 *
 *   ~/.failproofai/harnesses/installed.json       which harnesses, and their manifests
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
 * `harness` command and `failproofai update`. The hook path reads
 * `installed.json` and the adapter file, nothing else.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { harnessesDir, harnessesInstalledFile } from "../fp-home";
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
}

interface InstalledFile {
  version: 1;
  harnesses: Record<string, InstalledHarnessRecord>;
}

export function harnessesRoot(): string {
  return process.env.FAILPROOFAI_HARNESS_DIR ?? harnessesDir();
}

function installedPath(): string {
  return process.env.FAILPROOFAI_HARNESS_DIR ? resolve(harnessesRoot(), "installed.json") : harnessesInstalledFile();
}

export function adapterPath(digest: string): string {
  return resolve(harnessesRoot(), "adapters", `${digest}.mjs`);
}

/**
 * What `installed.json` says. Never throws.
 *
 * ABSENT is a machine with no harness packs, which is normal. PRESENT AND
 * UNREADABLE is different: something was declared and cannot be known, so the
 * caller must treat every pack-shaped `--cli` as broken rather than unknown.
 */
export type InstalledHarnesses =
  | { state: "absent"; records: Record<string, never> }
  | { state: "ok"; records: Record<string, InstalledHarnessRecord> }
  | { state: "unreadable"; records: Record<string, never>; reason: string };

export function readInstalledHarnesses(): InstalledHarnesses {
  const path = installedPath();
  if (!existsSync(path)) return { state: "absent", records: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<InstalledFile>;
    // An array is an object too, and an empty one would read as "nothing
    // installed": every recorded harness would then be answered as an unknown
    // agent instead of as a broken one.
    if (
      !parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== 1 ||
      typeof parsed.harnesses !== "object" || !parsed.harnesses || Array.isArray(parsed.harnesses)
    ) {
      return { state: "unreadable", records: {}, reason: `${path} is not a harness record this failproofai can read` };
    }
    return { state: "ok", records: parsed.harnesses as Record<string, InstalledHarnessRecord> };
  } catch (err) {
    return { state: "unreadable", records: {}, reason: `${path}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Should a `--cli <id>` that is not tier 1 be answered as a harness pack?
 *
 * Yes when it is installed; also yes when the record is unreadable and the id
 * could be a pack, because then the honest answer is "declared and broken",
 * not "never heard of it".
 */
export function isHarnessPackCli(id: string): boolean {
  if (harnessIdProblem(id) !== null) return false;
  const installed = readInstalledHarnesses();
  if (installed.state === "unreadable") return true;
  return Object.prototype.hasOwnProperty.call(installed.records, id);
}

function writeAtomic(target: string, bytes: Buffer | string): void {
  const temp = `${target}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(temp, bytes);
    renameSync(temp, target);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

function protocolsPath(): string {
  return resolve(harnessesRoot(), "protocols.json");
}

/**
 * Each installed harness's `respondAs`, kept beside the record. When
 * `installed.json` cannot be read, this is how a broken pack's deny is still
 * written in a format its harness reads: a Claude-shaped deny is an ALLOW to a
 * harness that answers as goose or factory.
 */
export function readHarnessProtocols(): Record<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(protocolsPath(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeInstalled(records: Record<string, InstalledHarnessRecord>): void {
  const body: InstalledFile = { version: 1, harnesses: records };
  const protocols: Record<string, string> = {};
  for (const [id, r] of Object.entries(records)) {
    const respondAs = (r.manifest as { respondAs?: unknown } | undefined)?.respondAs;
    if (typeof respondAs === "string") protocols[id] = respondAs;
  }
  // The sidecar first: a crash between the two leaves an entry for a harness
  // the record does not name yet, which nothing reads.
  writeAtomic(protocolsPath(), JSON.stringify(protocols, null, 2) + "\n");
  writeAtomic(installedPath(), JSON.stringify(body, null, 2) + "\n");
}

const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

/** What a lock file holds, read from one open file so its age and its token are the same lock's. */
function readLock(lock: string): { token: string; ageMs: number } | null {
  let fd: number;
  try {
    fd = openSync(lock, "r");
  } catch {
    return null;
  }
  try {
    return { token: readFileSync(fd, "utf8"), ageMs: Date.now() - fstatSync(fd).mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/**
 * Take a stale lock away, but only the one that was judged stale.
 *
 * Deleting it by name is a race: several processes can judge it stale, and a
 * late one deletes the FRESH lock an earlier one has just created. So takeover
 * goes through a second, exclusive lock (`<lock>.reap`): only its holder may
 * remove the main lock, and only after re-reading it under the reap lock and
 * finding the same token, still stale. A process that judged the old lock
 * stale and arrives after someone else took over finds a fresh token and
 * leaves it alone. The reap lock is held for microseconds; one older than the
 * stale limit belongs to a crashed reaper and is cleared.
 *
 * Returns true when the main lock was removed (the caller retries at once).
 * Exported for the test that forces the interleaving.
 */
export function reapStaleLock(lock: string, judged: string, self: string): boolean {
  const reaper = `${lock}.reap`;
  try {
    writeFileSync(reaper, self, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    const held = readLock(reaper);
    if (held && held.ageMs > LOCK_STALE_MS) rmSync(reaper, { force: true });
    return false;
  }
  try {
    const current = readLock(lock);
    if (current === null) return true;
    if (current.token !== judged || current.ageMs <= LOCK_STALE_MS) return false;
    rmSync(lock, { force: true });
    return true;
  } finally {
    rmSync(reaper, { force: true });
  }
}

/**
 * Run a read-modify-write of `installed.json` holding a cross-process lock.
 * Two `harness add` runs at once would otherwise each write their own snapshot
 * and the second would drop the first one's record, leaving its hooks answered
 * as an unknown agent. The lock holds a token unique to its holder: release
 * removes only a lock that still holds that token, and a lock older than 30 s
 * (a crashed holder) is taken over through `reapStaleLock`.
 */
export function withInstalledLock<T>(fn: () => T): T {
  const lock = resolve(harnessesRoot(), "installed.lock");
  mkdirSync(dirname(lock), { recursive: true });
  const token = `${process.pid}-${randomBytes(8).toString("hex")}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      writeFileSync(lock, token, { flag: "wx" });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const held = readLock(lock);
    if (held === null) continue;
    if (held.ageMs > LOCK_STALE_MS && reapStaleLock(lock, held.token, token)) continue;
    if (Date.now() > deadline) throw new Error(`another failproofai is changing ${installedPath()}; try again`);
    Atomics.wait(nap, 0, 0, 50);
  }
  try {
    return fn();
  } finally {
    if (readLock(lock)?.token === token) rmSync(lock, { force: true });
  }
}

/** Record (or replace) one harness. The adapter file must already be in place. */
export function recordInstalledHarness(record: InstalledHarnessRecord): void {
  withInstalledLock(() => {
    const current = readInstalledHarnesses();
    if (current.state === "unreadable") throw new Error(current.reason);
    writeInstalled({ ...current.records, [record.id]: record });
  });
}

/** Forget one harness. Returns the record it removed, or null. */
export function forgetInstalledHarness(id: string): InstalledHarnessRecord | null {
  return withInstalledLock(() => {
    const current = readInstalledHarnesses();
    if (current.state === "unreadable") throw new Error(current.reason);
    const record = current.records[id];
    if (!record) return null;
    const rest = { ...current.records };
    delete rest[id];
    writeInstalled(rest);
    return record;
  });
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
