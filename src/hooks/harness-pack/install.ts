/**
 * Writing a harness pack's hooks into the harness's own config file.
 *
 * The pack names WHERE (`install.scopes`) and the LAYOUT (`install.schema`);
 * failproofai does every read and write, atomically, and only ever touches
 * entries it owns. An entry is ours when its COMMAND is a failproofai hook for
 * this harness id. The marker alone is not enough: every failproofai entry
 * carries it, so two packs sharing a file (or a pack pointed at a tier-1 CLI's
 * own settings) would strip each other's hooks.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { readJsonFile } from "../integrations";
import { writeConfigFileAtomic } from "../safe-config-write";
import { FAILPROOFAI_HOOK_MARKER, type HookEventType } from "../types";
import type { HarnessManifest } from "./manifest";
import type { HarnessScope } from "./store";

/** Canonical events that carry a tool name, and so take the pack's tool matcher. */
const TOOL_EVENTS = new Set<HookEventType>(["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest"]);

/** The config file a scope resolves to. Null when the pack has no such scope. */
export function harnessSettingsPath(manifest: HarnessManifest, scope: HarnessScope, cwd?: string): string | null {
  const declared = manifest.install.scopes[scope];
  if (!declared) return null;
  if (scope === "user") return resolve(homedir(), declared.slice("~/".length));
  return resolve(cwd ? resolve(cwd) : process.cwd(), declared.slice("{cwd}/".length));
}

/** A release tag as it may appear in a hook command: the 12-character commit, or any plain tag. */
export const RELEASE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The hook command. `--release` names the release whose manifest wrote it,
 * so while an update is pending the handler reads a site the update has not
 * reached with THAT release's maps, adapter and protocol, rather than
 * guessing which release a call came from.
 */
export function harnessHookCommand(
  manifest: HarnessManifest,
  nativeEvent: string,
  scope: HarnessScope,
  binaryPath: string,
  release?: string,
): string {
  const tail = release && RELEASE_TAG_RE.test(release) ? ` --release ${release}` : "";
  return scope === "project"
    ? `npx -y failproofai --hook ${nativeEvent} --cli ${manifest.id}${tail}`
    : `"${binaryPath}" --hook ${nativeEvent} --cli ${manifest.id}${tail}`;
}

function entryFor(manifest: HarnessManifest, nativeEvent: string, scope: HarnessScope, binaryPath: string, release?: string): Record<string, unknown> {
  return {
    type: "command",
    command: harnessHookCommand(manifest, nativeEvent, scope, binaryPath, release),
    timeout: manifest.install.timeout,
    [FAILPROOFAI_HOOK_MARKER]: true,
  };
}

function isOurs(entry: unknown, id: string): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const e = entry as Record<string, unknown>;
  const command = typeof e.command === "string" ? e.command : "";
  // The WHOLE command must be one this module writes (`harnessHookCommand`):
  // a quoted binary path, or the project-scope npx form, then exactly
  // `--hook <event> --cli <id>`. Not the binary's name (a user-scope hook runs
  // the installed binary by its full path, which need not say "failproofai"),
  // and not a substring (another hook may merely print our invocation).
  return new RegExp(`^(?:"[^"]+"|npx -y failproofai) --hook [A-Za-z][A-Za-z0-9_.:-]* --cli ${id}(?: --release [A-Za-z0-9][A-Za-z0-9._-]*)?$`).test(command.trim());
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Where the event lists live in this layout: the file itself, or its `hooks` key. */
function eventTable(manifest: HarnessManifest, settings: Record<string, unknown>, create: boolean): Record<string, unknown> | null {
  if (manifest.install.schema === "top-level-events") return settings;
  if (settings.hooks === undefined) {
    if (!create) return null;
    settings.hooks = {};
  } else if (!isObject(settings.hooks)) {
    // Somebody's value of another shape: refuse rather than replace it.
    throw new Error("hooks in the harness config is not an object, so it was left as it is");
  }
  return settings.hooks as Record<string, unknown>;
}

/** Remove every entry of ours from one event's list, in place. Returns how many. */
function stripOurs(manifest: HarnessManifest, list: unknown[]): { kept: unknown[]; removed: number } {
  let removed = 0;
  const kept: unknown[] = [];
  for (const item of list) {
    if (manifest.install.schema === "flat-array") {
      if (isOurs(item, manifest.id)) removed++;
      else kept.push(item);
      continue;
    }
    // A matcher group: `{ matcher?, hooks: [...] }`. A group we never touched
    // is somebody else's and goes back exactly as found.
    if (!isObject(item) || !Array.isArray(item.hooks)) {
      kept.push(item);
      continue;
    }
    const before = item.hooks.length;
    const hooks = item.hooks.filter((h) => !isOurs(h, manifest.id));
    removed += before - hooks.length;
    if (hooks.length === 0 && before > 0) continue;
    kept.push({ ...item, hooks });
  }
  return { kept, removed };
}

/** Add (or replace) our entry for every event the pack maps. Idempotent. */
export function writeHarnessHooks(
  manifest: HarnessManifest,
  settings: Record<string, unknown>,
  scope: HarnessScope,
  binaryPath: string,
  release?: string,
): Record<string, unknown> {
  const table = eventTable(manifest, settings, true)!;
  if (manifest.install.schema === "flat-array" && manifest.install.fileVersion !== undefined && settings.version === undefined) {
    settings.version = manifest.install.fileVersion;
  }
  // Drop ours from events the pack no longer maps, so an event removed from a
  // pack does not keep its hook forever.
  for (const key of Object.keys(table)) {
    if (Object.prototype.hasOwnProperty.call(manifest.events, key)) continue;
    const list = table[key];
    if (!Array.isArray(list)) continue;
    const { kept, removed } = stripOurs(manifest, list);
    if (removed === 0) continue;
    if (kept.length === 0) delete table[key];
    else table[key] = kept;
  }
  for (const [native, canonical] of Object.entries(manifest.events)) {
    const existing = table[native];
    // A value that is not a list is not ours to reshape; refuse rather than
    // overwrite somebody's config.
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new Error(`${native} in the harness config is not a list; failproofai will not rewrite it`);
    }
    const { kept } = stripOurs(manifest, existing ?? []);
    const entry = entryFor(manifest, native, scope, binaryPath, release);
    if (manifest.install.schema === "flat-array") {
      table[native] = [...kept, entry];
    } else {
      const group: Record<string, unknown> = { hooks: [entry] };
      if (manifest.install.toolMatcher !== undefined && TOOL_EVENTS.has(canonical)) group.matcher = manifest.install.toolMatcher;
      table[native] = [...kept, group];
    }
  }
  return settings;
}

/** Remove every entry of ours. Returns how many were removed. */
export function removeHarnessHooks(manifest: HarnessManifest, settings: Record<string, unknown>): number {
  const table = eventTable(manifest, settings, false);
  if (!table) return 0;
  let total = 0;
  for (const key of Object.keys(table)) {
    const list = table[key];
    if (!Array.isArray(list)) continue;
    const { kept, removed } = stripOurs(manifest, list);
    total += removed;
    if (removed === 0) continue;
    if (kept.length === 0) delete table[key];
    else table[key] = kept;
  }
  if (manifest.install.schema !== "top-level-events" && isObject(settings.hooks) && Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }
  return total;
}

/** Whether any entry of ours is present. */
export function harnessHooksPresent(manifest: HarnessManifest, settings: Record<string, unknown>): boolean {
  const table = eventTable(manifest, settings, false);
  if (!table) return false;
  return Object.values(table).some(
    (list) => Array.isArray(list) && stripOurs(manifest, list).removed > 0,
  );
}

/** Install into one scope's file. Throws on an unreadable config rather than replacing it. */
export function installHarnessHooks(
  manifest: HarnessManifest,
  scope: HarnessScope,
  binaryPath: string,
  cwd?: string,
  release?: string,
): string {
  const path = harnessSettingsPath(manifest, scope, cwd);
  if (!path) throw new Error(`${manifest.displayName} has no ${scope} scope`);
  const settings = readJsonFile(path);
  writeHarnessHooks(manifest, settings, scope, binaryPath, release);
  writeConfigFileAtomic(path, JSON.stringify(settings, null, 2) + "\n");
  return path;
}

/**
 * Move one site from `prior`'s location and layout to `next`'s, never leaving
 * it with no working hooks. Same file (only the layout changed): both edits in
 * one read and one write, so a file that cannot be read keeps its old hooks.
 * Different files: the new one is written FIRST and the old one cleaned
 * after; a failure cleaning the old one is thrown as `HarnessStrayError` so
 * the caller can record the old file for a later retry.
 */
export class HarnessStrayError extends Error {
  constructor(readonly path: string, readonly schema: HarnessManifest["install"]["schema"], cause: unknown) {
    super(`${path}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

export function moveHarnessHooks(
  prior: HarnessManifest,
  next: HarnessManifest,
  scope: HarnessScope,
  binaryPath: string,
  cwd?: string,
  release?: string,
): void {
  const from = harnessSettingsPath(prior, scope, cwd);
  const to = harnessSettingsPath(next, scope, cwd);
  // The same FILE, not just the same string: two paths may name one file
  // through a symlink, and cleaning "the other one" would take the new
  // hooks out of it again.
  if (from && to && sameFile(from, to)) {
    const settings = readJsonFile(to);
    removeHarnessHooks(prior, settings);
    writeHarnessHooks(next, settings, scope, binaryPath, release);
    writeConfigFileAtomic(to, JSON.stringify(settings, null, 2) + "\n");
    return;
  }
  if (to) installHarnessHooks(next, scope, binaryPath, cwd, release);
  if (!from) return;
  try {
    uninstallHarnessHooksAt(prior, from, prior.install.schema);
  } catch (err) {
    throw new HarnessStrayError(from, prior.install.schema, err);
  }
}

/** Whether two paths name one file (through a symlink, say). */
export function sameFile(a: string, b: string): boolean {
  if (a === b) return true;
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a) === real(b);
}

/** Remove from one scope's file. Returns how many entries were removed (0 when the file is absent). */
export function uninstallHarnessHooks(manifest: HarnessManifest, scope: HarnessScope, cwd?: string): number {
  const path = harnessSettingsPath(manifest, scope, cwd);
  if (!path) return 0;
  return uninstallHarnessHooksAt(manifest, path, manifest.install.schema);
}

/**
 * Remove from a file named directly, read in the given layout. For hooks a
 * release wrote somewhere its manifest no longer names (a record's `strays`).
 */
export function uninstallHarnessHooksAt(manifest: HarnessManifest, path: string, schema: HarnessManifest["install"]["schema"]): number {
  const layout = { ...manifest, install: { ...manifest.install, schema } };
  const settings = readJsonFile(path);
  const removed = removeHarnessHooks(layout, settings);
  if (removed > 0) writeConfigFileAtomic(path, JSON.stringify(settings, null, 2) + "\n");
  return removed;
}
