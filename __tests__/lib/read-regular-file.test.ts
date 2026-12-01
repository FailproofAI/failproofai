// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const logWarn = vi.fn();
vi.mock("@/lib/logger", () => ({ logWarn: (...args: unknown[]) => logWarn(...args) }));

import { readRegularFile, readRegularFileSync } from "@/lib/read-regular-file";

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
    expect(await readRegularFile(file)).toBe("hello");
    expect(readRegularFileSync(file)).toBe("hello");
    expect(logWarn).not.toHaveBeenCalled();
  });

  it("returns null for a missing file without logging", async () => {
    expect(await readRegularFile(join(dir, "nope"))).toBeNull();
    expect(readRegularFileSync(join(dir, "nope"))).toBeNull();
    expect(logWarn).not.toHaveBeenCalled();
  });

  it("logs the path and reason when it skips a non-regular file", async () => {
    const sub = join(dir, "sub");
    mkdirSync(sub);
    expect(await readRegularFile(sub)).toBeNull();
    expect(readRegularFileSync(sub)).toBeNull();
    expect(logWarn).toHaveBeenCalledTimes(2);
    expect(logWarn).toHaveBeenCalledWith(`Skipping ${sub}: not a regular file`);
  });

  it("logs the path and reason when a file is over the size cap", async () => {
    const file = join(dir, "big.json");
    writeFileSync(file, "0123456789");
    expect(await readRegularFile(file, 4)).toBeNull();
    expect(readRegularFileSync(file, 4)).toBeNull();
    expect(logWarn).toHaveBeenCalledWith(`Skipping ${file}: larger than 4 bytes`);
  });
});
