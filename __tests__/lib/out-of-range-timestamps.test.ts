// @vitest-environment node
//
// One session row whose timestamp is not a representable date used to empty an
// agent's whole project list (#1086): a REAL `1e20` passed through the epoch
// normalisers unchanged and `formatDate` threw `Invalid time value`, and under
// Node an INTEGER above 2^53 made `node:sqlite` throw ERR_OUT_OF_RANGE for the
// whole query. Every other session must still list.
//
// A session with no readable time shows no date and sorts last. It used to
// fall back to "now", which made it look like the newest session on every
// refresh and let it replace a healthy session's date in its project.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import initSqlJs from "sql.js/dist/sql-asm.js";
import { formatDate, isRepresentableEpochMs, MAX_DATE_MS, newestFirst } from "@/lib/format-date";
import { epochToMs } from "@/lib/hermes-sessions";
import { devinEpochToMs } from "@/lib/devin-sessions";
import { gooseTimestampToMs } from "@/lib/goose-sessions";
import { openSqliteReadonly } from "@/lib/sqlite-reader";

const GOOD_ID = "20260709_102452_good";
const BAD_ID = "20260709_102453_bad";
// Shares GOOD_ID's project, so it must not replace GOOD_ID's date there.
const BAD_SLACK_ID = "20260709_102454_bad_slack";
const GOOD_MS = 1_752_000_001_000;
// 2^62: a nanosecond-scale epoch, well past Number.MAX_SAFE_INTEGER.
const HUGE_INTEGER = "4611686018427387904";

let root: string;
const prevHome = process.env.HERMES_HOME;
const prevDbPath = process.env.HERMES_DB_PATH;
const prevOpenCodeDb = process.env.OPENCODE_DB_PATH;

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
  hermes.run("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)", [
    BAD_SLACK_ID, "slack", null, "bad", "U1", "C1", "dm", 1e20, 1e20, 1,
  ]);
  hermes.run("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?)", [3, BAD_SLACK_ID, "user", "hi", null, null, null, 1e20]);
  writeFileSync(join(root, "state.db"), Buffer.from(hermes.export()));
  hermes.close();

  // A plain table holding an INTEGER above 2^53, written as a literal so it is
  // stored as a 64-bit integer rather than a REAL.
  const big = new SQL.Database();
  big.run("CREATE TABLE t (id INTEGER PRIMARY KEY, updated_at INTEGER, label TEXT)");
  big.run(`INSERT INTO t VALUES (1, 1752000000000, 'ok'), (2, ${HUGE_INTEGER}, 'huge')`);
  writeFileSync(join(root, "big.sqlite"), Buffer.from(big.export()));
  big.close();

  // An OpenCode session whose second message and tool result carry times a
  // Date cannot hold: a nanosecond INTEGER and a REAL 1e20.
  const oc = new SQL.Database();
  oc.run("CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, slug TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER)");
  oc.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)");
  oc.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)");
  oc.run("INSERT INTO session VALUES ('ses_1', 'p1', 's', '/work', 't', ?, ?)", [GOOD_MS, GOOD_MS]);
  oc.run(`INSERT INTO message VALUES ('m1', 'ses_1', ${GOOD_MS}, ${GOOD_MS}, '{"role":"user"}'), ('m2', 'ses_1', ${HUGE_INTEGER}, ${HUGE_INTEGER}, '{"role":"assistant"}'), ('m3', 'ses_1', 1e20, 1e20, '{"role":"assistant"}')`);
  oc.run("INSERT INTO part VALUES ('p1', 'm1', 'ses_1', ?, ?, ?)", [GOOD_MS, GOOD_MS, JSON.stringify({ type: "text", text: "hi" })]);
  oc.run(`INSERT INTO part VALUES ('p2', 'm2', 'ses_1', ${HUGE_INTEGER}, ${HUGE_INTEGER}, ?)`, [
    JSON.stringify({ type: "tool", tool: "read", state: { status: "completed", input: {}, output: "ok", time: { start: GOOD_MS, end: 1e20 } } }),
  ]);
  writeFileSync(join(root, "opencode.db"), Buffer.from(oc.export()));
  oc.close();

  delete process.env.HERMES_DB_PATH;
  process.env.HERMES_HOME = root;
  process.env.OPENCODE_DB_PATH = join(root, "opencode.db");
});

afterAll(() => {
  if (prevHome === undefined) delete process.env.HERMES_HOME;
  else process.env.HERMES_HOME = prevHome;
  if (prevDbPath === undefined) delete process.env.HERMES_DB_PATH;
  else process.env.HERMES_DB_PATH = prevDbPath;
  if (prevOpenCodeDb === undefined) delete process.env.OPENCODE_DB_PATH;
  else process.env.OPENCODE_DB_PATH = prevOpenCodeDb;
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
  it("gives no time (NaN), never now, for a value a Date cannot hold", () => {
    for (const value of [1e20, 4.611686018427388e18, Number.MAX_VALUE, -1e20, null, "garbage"]) {
      expect(toMs(value)).toBeNaN();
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

describe("newestFirst", () => {
  it("sorts newest first with unknown times last", () => {
    expect([NaN, 1, 3, NaN, 2].sort(newestFirst)).toEqual([3, 2, 1, NaN, NaN]);
  });

  it("never treats an unknown time as newer than a real one", () => {
    expect(newestFirst(NaN, 5)).toBeGreaterThan(0);
    expect(newestFirst(5, NaN)).toBeLessThan(0);
    expect(newestFirst(NaN, NaN)).toBe(0);
  });
});

describe("Hermes project list with out-of-range sessions", () => {
  it("lists every project; a broken one shows no date and sorts last", async () => {
    const { getHermesProjects } = await import("@/lib/hermes-projects");
    const projects = await getHermesProjects();
    expect(projects.map((p) => p.name)).toEqual([
      "hermes-default-slack",
      "hermes-default-telegram",
    ]);
    const [slack, telegram] = projects;
    // The broken slack session does not replace the healthy one's date.
    expect(slack.lastModified.getTime()).toBe(GOOD_MS);
    expect(slack.lastModifiedFormatted).not.toBe("");
    // A project with no readable time is shown without one, not as "now".
    expect(Number.isNaN(telegram.lastModified.getTime())).toBe(true);
    expect(telegram.lastModifiedFormatted).toBe("");
  });

  it("lists a broken session after the healthy one, without a date", async () => {
    const { getHermesSessionsByEncodedName } = await import("@/lib/hermes-projects");
    const { sessions } = await getHermesSessionsByEncodedName("hermes-default-slack");
    expect(sessions.map((s) => s.sessionId)).toEqual([GOOD_ID, BAD_SLACK_ID]);
    expect(sessions[1].lastModifiedFormatted).toBe("");
  });
});

describe("OpenCode session with out-of-range times", () => {
  it("opens, giving each unreadable time the previous one", async () => {
    const { getOpenCodeSessionLog } = await import("@/lib/opencode-sessions");
    const log = await getOpenCodeSessionLog("ses_1");
    expect(log).not.toBeNull();
    const times = log!.entries.map((e) => e.timestamp);
    expect(times).toHaveLength(3);
    const good = new Date(GOOD_MS).toISOString();
    expect(times).toEqual([good, good, good]);
    const tool = log!.entries[1] as unknown as {
      message: { content: { type: string; result?: { timestamp: string; durationMs: number; durationFormatted: string } }[] };
    };
    const result = tool.message.content.find((b) => b.type === "tool_use")?.result;
    expect(result?.timestamp).toBe(good);
    // An end time of 1e20 gives no duration, not trillions of hours.
    expect(result?.durationMs).toBe(0);
    expect(result?.durationFormatted).toBe("");
  });
});
