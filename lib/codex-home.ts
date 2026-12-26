import { homedir } from "node:os";
import { resolve } from "node:path";
import { runtimeCache } from "./runtime-cache";

/** Codex stores settings and rollouts under the same profile. */
export function codexHome(): string {
  const dir = process.env.CODEX_HOME?.trim();
  return dir ? resolve(dir) : resolve(homedir(), ".codex");
}

export function codexSessionsRoot(): string {
  return resolve(codexHome(), "sessions");
}

/** A copied profile can have the same project slugs and session IDs as its source. */
export function cacheByCodexHome<Args extends unknown[], Result>(
  read: (...args: Args) => Promise<Result>,
  seconds: number,
  maxSize = 1,
) {
  const cached = runtimeCache(
    (_home: string, ...args: Args) => read(...args),
    seconds,
    { maxSize },
  );
  return (...args: Args) => cached(codexHome(), ...args);
}
