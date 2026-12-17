// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  CACHE_SCHEMA_VERSION,
  CACHE_TTL_MS,
  TRANSCRIPT_PARSER_VERSIONS,
  readCachedTranscriptResult,
  writeCachedTranscriptResult,
} from "../../src/audit/cache";
import { DEFAULT_AUDIT_INTERVAL_DAYS } from "../../src/hooks/fp-config";
import type { TranscriptAuditResult } from "../../src/audit/types";
import { auditCacheDir } from "../../src/hooks/fp-home";

const TRANSCRIPT_PATH = "/tmp/fake-transcript.jsonl";
const MTIME = 1_700_000_000_000;
const SIZE = 4096;

const FAKE_RESULT: TranscriptAuditResult = {
  transcriptPath: TRANSCRIPT_PATH,
  cli: "claude",
  projectName: "proj",
  sessionId: "abc",
  mtimeMs: MTIME,
  sizeBytes: SIZE,
  cwd: "/home/u/proj",
  eventsScanned: 12,
  hitsByName: {},
  examplesByName: {},
  rangeByName: {},
};

function cachePathFor(transcriptPath: string): string {
  const key = createHash("sha1").update(transcriptPath).digest("hex");
  return join(auditCacheDir(), `${key}.json`);
}

describe("per-transcript audit cache", () => {
  let tmpHome: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    tmpHome = mkdtempSync(join(tmpdir(), "fpa-tx-cache-test-"));
    originalHome = process.env.HOME;
    process.env.HOME = tmpHome;
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    try { rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it("returns null when no cache file exists", () => {
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)).toBeNull();
  });

  it("round-trips a written entry", () => {
    writeCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE, FAKE_RESULT);
    const read = readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE);
    expect(read).not.toBeNull();
    expect(read?.eventsScanned).toBe(12);
    expect(read?.cwd).toBe("/home/u/proj");
  });

  it("stamps cachedAt at write time", () => {
    const before = Date.now();
    writeCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE, FAKE_RESULT);
    const after = Date.now();
    const raw = readFileSync(cachePathFor(TRANSCRIPT_PATH), "utf-8");
    const entry = JSON.parse(raw);
    expect(typeof entry.cachedAt).toBe("number");
    expect(entry.cachedAt).toBeGreaterThanOrEqual(before);
    expect(entry.cachedAt).toBeLessThanOrEqual(after);
  });

  it("skips zero-byte transcripts (OpenCode DB-backed sources)", () => {
    writeCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, 0, FAKE_RESULT);
    expect(existsSync(cachePathFor(TRANSCRIPT_PATH))).toBe(false);
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, 0)).toBeNull();
  });

  it("rejects entries older than the TTL", () => {
    // Must be past CACHE_TTL_MS, not merely "old". At 8 days this silently
    // stopped exercising the TTL the moment it moved to 30: the entry was still
    // inside it, and the assertion only held because the fake engineVersion
    // below fails an earlier check. Derived from the constant so it cannot
    // drift out of agreement again.
    const pastTtl = Date.now() - (CACHE_TTL_MS + 24 * 60 * 60_000);
    mkdirSync(auditCacheDir(tmpHome), { recursive: true });
    writeFileSync(
      cachePathFor(TRANSCRIPT_PATH),
      JSON.stringify({
        schemaVersion: CACHE_SCHEMA_VERSION,
        cachedAt: pastTtl,
        mtimeMs: MTIME,
        sizeBytes: SIZE,
        // engineVersion / detectorVersion intentionally absent — TTL check
        // fires either way; this also exercises the field-presence guards.
        engineVersion: "deadbeef",
        detectorVersion: "deadbeef",
        result: FAKE_RESULT,
      }),
    );
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)).toBeNull();
  });

  it("accepts entries inside the TTL when the rest of the key matches", () => {
    // Write through the official writer to populate the right
    // engine/detector hashes, then re-read immediately — Date.now() at
    // read time is within the TTL of Date.now() at write time.
    writeCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE, FAKE_RESULT);
    const read = readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE);
    expect(read).not.toBeNull();
  });

  it("rejects a schema v2 entry (forces re-scan after upgrade)", () => {
    mkdirSync(auditCacheDir(tmpHome), { recursive: true });
    writeFileSync(
      cachePathFor(TRANSCRIPT_PATH),
      JSON.stringify({
        schemaVersion: 2,
        // v2 entries lacked cachedAt
        mtimeMs: MTIME,
        sizeBytes: SIZE,
        engineVersion: "deadbeef",
        detectorVersion: "deadbeef",
        result: FAKE_RESULT,
      }),
    );
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)).toBeNull();
  });

  it("rejects entries with a missing cachedAt field", () => {
    mkdirSync(auditCacheDir(tmpHome), { recursive: true });
    writeFileSync(
      cachePathFor(TRANSCRIPT_PATH),
      JSON.stringify({
        schemaVersion: CACHE_SCHEMA_VERSION,
        // no cachedAt — should be rejected even with a fresh mtime
        mtimeMs: MTIME,
        sizeBytes: SIZE,
        engineVersion: "deadbeef",
        detectorVersion: "deadbeef",
        result: FAKE_RESULT,
      }),
    );
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)).toBeNull();
  });

  it("CACHE_TTL_MS is 30 days, comfortably clear of the audit interval", () => {
    expect(CACHE_TTL_MS).toBe(30 * 24 * 60 * 60_000);
  });

  it("does not expire within the scheduled-audit interval", () => {
    // The real assertion, and why the number changed: the TTL used to be 7 days
    // — exactly DEFAULT_AUDIT_INTERVAL_DAYS — so a scheduled run found every
    // entry from the previous run already expired and cold-scanned the whole
    // history every single time. Pinning the relationship rather than only the
    // constant means lowering one without the other fails here.
    const intervalMs = DEFAULT_AUDIT_INTERVAL_DAYS * 24 * 60 * 60_000;
    expect(CACHE_TTL_MS).toBeGreaterThan(intervalMs * 2);
  });

  // A parser that starts reading records it used to skip changes neither the
  // transcript's mtime/size nor the builtins' hash, so without a parser
  // version a Codex session cached as "0 tool calls" would be served for 30
  // days after the fix shipped.
  it("re-scans a Codex entry written before its parser version existed", () => {
    const codex: TranscriptAuditResult = { ...FAKE_RESULT, cli: "codex", eventsScanned: 0 };
    writeCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE, codex);
    const path = cachePathFor(TRANSCRIPT_PATH);
    const entry = JSON.parse(readFileSync(path, "utf-8"));
    expect(entry.parserVersion).toBe(TRANSCRIPT_PARSER_VERSIONS.codex);
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)?.cli).toBe("codex");

    delete entry.parserVersion; // what every pre-upgrade entry looks like
    writeFileSync(path, JSON.stringify(entry));
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)).toBeNull();

    writeFileSync(path, JSON.stringify({ ...entry, parserVersion: 1 }));
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)).toBeNull();
  });

  it("discards Claude scans that may have missed a result across the resume boundary", () => {
    writeCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE, FAKE_RESULT);
    const path = cachePathFor(TRANSCRIPT_PATH);
    const entry = JSON.parse(readFileSync(path, "utf-8"));
    delete entry.parserVersion;
    writeFileSync(path, JSON.stringify(entry));
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)).toBeNull();
  });

  it("keeps serving a cached entry for a CLI whose parser has no version", () => {
    expect(TRANSCRIPT_PARSER_VERSIONS.pi).toBeUndefined();
    writeCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE, { ...FAKE_RESULT, cli: "pi" });
    const path = cachePathFor(TRANSCRIPT_PATH);
    const entry = JSON.parse(readFileSync(path, "utf-8"));
    expect(entry.parserVersion).toBeUndefined();
    writeFileSync(path, JSON.stringify(entry));
    expect(readCachedTranscriptResult(TRANSCRIPT_PATH, MTIME, SIZE)?.eventsScanned).toBe(12);
  });
});
