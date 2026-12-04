// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInChild, REPO_ROOT } from "../helpers/fifo-child";

const logWarn = vi.fn();
vi.mock("@/lib/logger", () => ({ logWarn: (...args: unknown[]) => logWarn(...args) }));

import { openRegularFile, readRegularFile, readRegularFileSync } from "@/lib/read-regular-file";

const HELPER = JSON.stringify(join(REPO_ROOT, "lib", "read-regular-file.ts"));
const isWindows = process.platform === "win32";

/** All three entry points on one path: [async text, sync text, opened]. */
async function readAll(path: string, maxBytes?: number) {
  const handle = await openRegularFile(path, maxBytes);
  await handle?.close();
  const sync = readRegularFileSync(path, maxBytes);
  return [await readRegularFile(path, maxBytes), sync === null ? null : sync.toString("utf-8"), handle !== null];
}

/**
 * The same three reads in a bounded bun child, for paths that could block.
 * `setup` runs first (in the child), and the log lines the helper wrote are
 * returned alongside the results.
 */
function readAllInChild(path: string, setup = "") {
  return runInChild(
    `const logs = [];
     console.warn = (...args) => logs.push(args.join(" "));
     ${setup}
     const { openRegularFile, readRegularFile, readRegularFileSync } = await import(${HELPER});
     const p = ${JSON.stringify(path)};
     const handle = await openRegularFile(p);
     await handle?.close();
     const sync = readRegularFileSync(p);
     return { results: [await readRegularFile(p), sync === null ? null : sync.toString("utf-8"), handle !== null], logs };`,
    { env: {}, timeout: 10_000 },
  ) as { results: unknown[]; logs: string[] };
}

describe("lib/read-regular-file", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "read-regular-file-"));
    logWarn.mockClear();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads a regular file without logging", async () => {
    const file = join(dir, "meta.json");
    writeFileSync(file, "hello");
    expect(await readAll(file)).toEqual(["hello", "hello", true]);
    expect(logWarn).not.toHaveBeenCalled();
  });

  it.skipIf(isWindows)("follows a symlink to a regular file", async () => {
    const file = join(dir, "real.json");
    writeFileSync(file, "linked");
    symlinkSync(file, join(dir, "link.json"));
    expect(await readAll(join(dir, "link.json"))).toEqual(["linked", "linked", true]);
  });

  it("reads an empty file as empty", async () => {
    const file = join(dir, "empty.json");
    writeFileSync(file, "");
    expect(await readAll(file)).toEqual(["", "", true]);
  });

  it("returns null for a missing file without logging", async () => {
    expect(await readAll(join(dir, "nope"))).toEqual([null, null, false]);
    expect(logWarn).not.toHaveBeenCalled();
  });

  it("logs the path and reason when it skips a directory", async () => {
    const sub = join(dir, "sub");
    mkdirSync(sub);
    expect(await readAll(sub)).toEqual([null, null, false]);
    expect(logWarn).toHaveBeenCalledTimes(3);
    expect(logWarn).toHaveBeenCalledWith(`Skipping ${sub}: not a regular file`);
  });

  it("reads a file exactly at the cap and skips one a byte over", async () => {
    const atCap = join(dir, "at-cap.json");
    const overCap = join(dir, "over-cap.json");
    writeFileSync(atCap, "0123");
    writeFileSync(overCap, "01234");
    expect(await readAll(atCap, 4)).toEqual(["0123", "0123", true]);
    expect(logWarn).not.toHaveBeenCalled();
    expect(await readAll(overCap, 4)).toEqual([null, null, false]);
    expect(logWarn).toHaveBeenCalledWith(`Skipping ${overCap}: larger than 4 bytes`);
  });

  it("keeps the 8 MiB cap by default for the text readers, and none for the open", async () => {
    const big = join(dir, "big.json");
    writeFileSync(big, Buffer.alloc(8 * 1024 * 1024 + 1, 0x61));
    expect(await readRegularFile(big)).toBeNull();
    expect(readRegularFileSync(big)).toBeNull();
    const handle = await openRegularFile(big);
    expect(handle).not.toBeNull();
    await handle?.close();
  });

  it.skipIf(isWindows || process.getuid?.() === 0)("returns null for a file it cannot read", async () => {
    const file = join(dir, "secret.json");
    writeFileSync(file, "nope");
    chmodSync(file, 0o000);
    expect(await readAll(file)).toEqual([null, null, false]);
    expect(logWarn).not.toHaveBeenCalled();
  });

  // Each case below blocks a plain read forever, so it runs in a bounded child.

  it.skipIf(isWindows)("skips a FIFO with no writer instead of waiting for one (bounded child process)", () => {
    const fifo = join(dir, "fifo.json");
    execFileSync("mkfifo", [fifo]);
    const { results, logs } = readAllInChild(fifo);
    expect(results).toEqual([null, null, false]);
    expect(logs.filter((l) => l.includes(`Skipping ${fifo}: not a regular file`))).toHaveLength(3);
  }, 20_000);

  it.skipIf(isWindows)("skips a FIFO that has a writer attached (bounded child process)", () => {
    const fifo = join(dir, "fifo.json");
    execFileSync("mkfifo", [fifo]);
    // Opening read-write attaches a writer that never writes, so a plain read
    // would wait for data forever.
    const { results } = readAllInChild(
      fifo,
      `const { openSync } = await import("node:fs");
       globalThis.writer = openSync(${JSON.stringify(fifo)}, "r+");`,
    );
    expect(results).toEqual([null, null, false]);
  }, 20_000);

  it.skipIf(isWindows)("skips a Unix socket (bounded child process)", () => {
    const sock = join(dir, "meta.sock");
    const { results } = readAllInChild(
      sock,
      `const { createServer } = await import("node:net");
       const server = createServer();
       await new Promise((r) => server.listen(${JSON.stringify(sock)}, r));
       server.unref();`,
    );
    expect(results).toEqual([null, null, false]);
  }, 20_000);

  it.skipIf(isWindows)("skips a symlink to /dev/zero (bounded child process)", () => {
    const link = join(dir, "zero.json");
    symlinkSync("/dev/zero", link);
    const { results, logs } = readAllInChild(link);
    expect(results).toEqual([null, null, false]);
    expect(logs.some((l) => l.includes(`Skipping ${link}: not a regular file`))).toBe(true);
  }, 20_000);

  it.skipIf(isWindows)(
    "never reads a path swapped for a FIFO after the check (bounded child process)",
    async () => {
      // A second process swaps the path between a regular file and a FIFO as
      // fast as it can. A helper that checked the path and then read it by
      // path would sooner or later open the FIFO and wait forever.
      const target = join(dir, "meta.json");
      writeFileSync(join(dir, "regular"), "content");
      execFileSync("mkfifo", [join(dir, "fifo")]);
      const swapper = spawn(
        "bun",
        [
          "-e",
          `const { linkSync, renameSync } = require("node:fs");
           const d = ${JSON.stringify(dir)};
           const end = Date.now() + 30_000;
           while (Date.now() < end) {
             for (const name of ["regular", "fifo"]) {
               try { linkSync(d + "/" + name, d + "/tmp-" + name); renameSync(d + "/tmp-" + name, d + "/meta.json"); } catch {}
             }
           }`,
        ],
        { stdio: "ignore" },
      );
      try {
        const seen = runInChild(
          `console.warn = () => {};
           const { existsSync } = await import("node:fs");
           const { readRegularFile, readRegularFileSync } = await import(${HELPER});
           const p = ${JSON.stringify(target)};
           while (!existsSync(p)) await new Promise((r) => setTimeout(r, 1));
           const seen = new Set();
           for (const end = Date.now() + 2_000; Date.now() < end; ) {
             seen.add(String(await readRegularFile(p)));
             seen.add(String(readRegularFileSync(p)?.toString("utf-8") ?? null));
           }
           return [...seen].sort();`,
          { env: {}, timeout: 20_000 },
        ) as string[];
        // Every read either got the regular file or skipped the FIFO, and both happened.
        expect(seen).toEqual(["content", "null"]);
      } finally {
        swapper.kill("SIGKILL");
      }
    },
    40_000,
  );
});
