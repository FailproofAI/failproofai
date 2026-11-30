// @vitest-environment node
//
// One session row whose timestamp is not a representable date used to empty an
// agent's whole project list (#1086): a REAL `1e20` passed through the epoch
// normalisers unchanged and `formatDate` threw `Invalid time value`, and under
// Node an INTEGER above 2^53 made `node:sqlite` throw ERR_OUT_OF_RANGE for the
// whole query. Every other session must still list.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import initSqlJs from "sql.js/dist/sql-asm.js";
import { formatDate, isRepresentableEpochMs, MAX_DATE_MS } from "@/lib/format-date";
import { epochToMs } from "@/lib/hermes-sessions";
import { devinEpochToMs } from "@/lib/devin-sessions";
import { gooseTimestampToMs } from "@/lib/goose-sessions";
import { openSqliteReadonly } from "@/lib/sqlite-reader";

const GOOD_ID = "20260709_102452_good";
const BAD_ID = "20260709_102453_bad";
// 2^62: a nanosecond-scale epoch, well past Number.MAX_SAFE_INTEGER.
const HUGE_INTEGER = "4611686018427387904";

let root: string;
const prevHome = process.env.HERMES_HOME;
const prevDbPath = process.env.HERMES_DB_PATH;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "fpai-out-of-range-"));
  const SQL = await initSqlJs();

  // A Hermes state.db with one healthy session and one whose timestamps are 1e20.
  const hermes = new SQL.Database();
  hermes.run(
    "CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, title TEXT, user_id TEXT, chat_id TEXT, chat_type TEXT, started_at REAL, ended_at REAL, message_count INTEGER);",
  );
  hermes.run(
    "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL);",
  );
  hermes.run("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)", [
    GOOD_ID, "slack", null, "good", "U1", "C1", "dm", 1_752_000_000, 1_752_000_010, 1,
  ]);
  hermes.run("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)", [
    BAD_ID, "telegram", null, "bad", "U1", "C1", "dm", 1e20, 1e20, 1,
  ]);
  hermes.run("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?)", [1, GOOD_ID, "user", "hi", null, null, null, 1_752_000_001]);
  hermes.run("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?)", [2, BAD_ID, "user", "hi", null, null, null, 1e20]);
  writeFileSync(join(root, "state.db"), Buffer.from(hermes.export()));
  hermes.close();

  // A plain table holding an INTEGER above 2^53, written as a literal so it is
  // stored as a 64-bit integer rather than a REAL.
  const big = new SQL.Database();
  big.run("CREATE TABLE t (id INTEGER PRIMARY KEY, updated_at INTEGER, label TEXT)");
  big.run(`INSERT INTO t VALUES (1, 1752000000000, 'ok'), (2, ${HUGE_INTEGER}, 'huge')`);
  writeFileSync(join(root, "big.sqlite"), Buffer.from(big.export()));
  big.close();

  delete process.env.HERMES_DB_PATH;
  process.env.HERMES_HOME = root;
});

afterAll(() => {
  if (prevHome === undefined) delete process.env.HERMES_HOME;
  else process.env.HERMES_HOME = prevHome;
  if (prevDbPath === undefined) delete process.env.HERMES_DB_PATH;
  else process.env.HERMES_DB_PATH = prevDbPath;
  rmSync(root, { recursive: true, force: true });
});

describe("formatDate on an Invalid Date", () => {
  it("returns an empty string instead of throwing", () => {
    expect(formatDate(new Date(1e20))).toBe("");
    expect(formatDate(new Date(Number.NaN))).toBe("");
  });

  it("still formats the largest representable date", () => {
    expect(formatDate(new Date(MAX_DATE_MS))).not.toBe("");
  });
});

describe("isRepresentableEpochMs", () => {
  it("accepts the Date range and rejects what lies beyond it", () => {
    expect(isRepresentableEpochMs(1_752_000_000_000)).toBe(true);
    expect(isRepresentableEpochMs(MAX_DATE_MS)).toBe(true);
    expect(isRepresentableEpochMs(MAX_DATE_MS + 1)).toBe(false);
    expect(isRepresentableEpochMs(1e20)).toBe(false);
    expect(isRepresentableEpochMs(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isRepresentableEpochMs(Number.NaN)).toBe(false);
  });
});

describe.each([
  ["hermes epochToMs", epochToMs],
  ["devinEpochToMs", devinEpochToMs],
  ["gooseTimestampToMs", gooseTimestampToMs],
])("%s", (_name, toMs) => {
  it("never returns a value a Date cannot hold", () => {
    for (const value of [1e20, 4.611686018427388e18, Number.MAX_VALUE]) {
      expect(isRepresentableEpochMs(toMs(value))).toBe(true);
    }
  });

  it("keeps ordinary millisecond and second epochs unchanged", () => {
    expect(toMs(1_752_000_000_000)).toBe(1_752_000_000_000);
    expect(toMs(1_752_000_000)).toBe(1_752_000_000_000);
  });
});

describe("openSqliteReadonly with an INTEGER above 2^53", () => {
  it.each([
    ["the preferred reader", false],
    ["the portable reader", true],
  ])("returns every row through %s", async (_name, forcePortable) => {
    const reader = await openSqliteReadonly(join(root, "big.sqlite"), { forcePortable });
    expect(reader).not.toBeNull();
    try {
      const rows = reader!.query<{ id: number; updated_at: number; label: string }>(
        "SELECT id, updated_at, label FROM t ORDER BY id",
      );
      expect(rows.map((r) => r.label)).toEqual(["ok", "huge"]);
      // Safe integers stay exact numbers; the oversized one is the nearest double.
      expect(rows[0].id).toBe(1);
      expect(rows[0].updated_at).toBe(1_752_000_000_000);
      expect(typeof rows[1].updated_at).toBe("number");
      expect(rows[1].updated_at).toBe(Number(BigInt(HUGE_INTEGER)));
    } finally {
      reader?.close();
    }
  });
});

describe("Hermes project list with one out-of-range session", () => {
  it("still lists every project, each with a formatted date", async () => {
    const { getHermesProjects } = await import("@/lib/hermes-projects");
    const projects = await getHermesProjects();
    expect(projects.map((p) => p.name).sort()).toEqual([
      "hermes-default-slack",
      "hermes-default-telegram",
    ]);
    for (const project of projects) {
      expect(Number.isFinite(project.lastModified.getTime())).toBe(true);
      expect(project.lastModifiedFormatted).not.toBe("");
    }
  });
});
