/**
 * Safe reads for files that live in agent-controlled directories.
 *
 * Opening a FIFO waits for a writer forever, and reading a device such as
 * `/dev/zero` never reaches the end. An async read that waits holds one of
 * libuv's four threadpool threads, so a few of them stop all file I/O in the
 * server, and a sync read stops the event loop at once.
 *
 * These helpers open the path once with `O_NONBLOCK`, so opening a FIFO
 * returns at once, then `fstat` that same handle and read from it only when it
 * is a regular file within the size cap. A path swapped for a FIFO after the
 * check is never read, because nothing is opened by path twice. Symlinks to
 * regular files still work. Anything else returns `null`, so callers skip it
 * like a missing file.
 */
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { logWarn } from "./logger";

export const MAX_METADATA_BYTES = 8 * 1024 * 1024;

// O_NONBLOCK changes nothing for a regular file. O_NOCTTY keeps a terminal
// device from becoming the server's controlling terminal. Both are undefined
// on Windows, where this is plain O_RDONLY.
export const SAFE_READ_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY;

/** Why a path must not be read, or null when it is a regular file within the cap. */
export function skipReason(info: { isFile(): boolean; size: number }, maxBytes: number): string | null {
  if (!info.isFile()) return "not a regular file";
  if (info.size > maxBytes) return `larger than ${maxBytes} bytes`;
  return null;
}

/**
 * Open `path` for reading, or null when it is missing, unreadable, not a
 * regular file, or larger than `maxBytes`. The caller closes the handle.
 */
export async function openRegularFile(
  path: string,
  maxBytes: number = Infinity,
): Promise<FileHandle | null> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, SAFE_READ_FLAGS);
    const reason = skipReason(await handle.stat(), maxBytes);
    if (!reason) return handle;
    logWarn(`Skipping ${path}: ${reason}`);
  } catch {
    // Missing or unreadable: skipped like a missing file, without a log line.
  }
  await handle?.close().catch(() => {});
  return null;
}

export async function readRegularFile(
  path: string,
  maxBytes: number = MAX_METADATA_BYTES,
): Promise<string | null> {
  const handle = await openRegularFile(path, maxBytes);
  if (!handle) return null;
  try {
    return await handle.readFile("utf-8");
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}

export function readRegularFileSync(
  path: string,
  maxBytes: number = MAX_METADATA_BYTES,
): Buffer | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, SAFE_READ_FLAGS);
    const reason = skipReason(fstatSync(fd), maxBytes);
    if (reason) {
      logWarn(`Skipping ${path}: ${reason}`);
      return null;
    }
    return readFileSync(fd);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Nothing useful to do.
      }
    }
  }
}
