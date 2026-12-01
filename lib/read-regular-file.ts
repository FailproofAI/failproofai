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

export const MAX_METADATA_BYTES = 8 * 1024 * 1024;

export async function readRegularFile(
  path: string,
  maxBytes: number = MAX_METADATA_BYTES,
): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > maxBytes) return null;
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
    if (!info.isFile() || info.size > maxBytes) return null;
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}
