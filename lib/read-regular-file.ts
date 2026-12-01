/**
 * Safe reads for small metadata files that live in agent-controlled directories.
 *
 * `readFile` on a FIFO waits for a writer forever, and on a device such as
 * `/dev/zero` it never reaches the end. Both stall the scanner, and
 * `readFileSync` stalls the whole server. These helpers `stat` first (which
 * follows symlinks and never blocks) and read only a regular file under a size
 * cap. Anything else returns `null`, so callers skip it like a missing file.
 */
import { readFileSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { logWarn } from "./logger";

export const MAX_METADATA_BYTES = 8 * 1024 * 1024;

/** Why a path must not be read, or null when it is a regular file within the cap. */
export function skipReason(info: { isFile(): boolean; size: number }, maxBytes: number): string | null {
  if (!info.isFile()) return "not a regular file";
  if (info.size > maxBytes) return `larger than ${maxBytes} bytes`;
  return null;
}

export async function readRegularFile(
  path: string,
  maxBytes: number = MAX_METADATA_BYTES,
): Promise<string | null> {
  try {
    const info = await stat(path);
    const reason = skipReason(info, maxBytes);
    if (reason) {
      logWarn(`Skipping ${path}: ${reason}`);
      return null;
    }
    return await readFile(path, "utf-8");
  } catch {
    return null;
  }
}

export function readRegularFileSync(
  path: string,
  maxBytes: number = MAX_METADATA_BYTES,
): string | null {
  try {
    const info = statSync(path);
    const reason = skipReason(info, maxBytes);
    if (reason) {
      logWarn(`Skipping ${path}: ${reason}`);
      return null;
    }
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}
