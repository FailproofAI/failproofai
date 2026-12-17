import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import initSqlJs from "sql.js/dist/sql-asm.js";
import {
  getOpenCodeProjects,
  getOpenCodeSessionsByEncodedName,
  getOpenCodeSessionsForCwd,
} from "@/lib/opencode-projects";
import { listOpenCodeTranscriptMetadata } from "@/src/audit/cli-adapters/opencode";

const dir = mkdtempSync(join(tmpdir(), "opencode-history-"));

beforeAll(async () => {
  const path = join(dir, "opencode.db");
  vi.stubEnv("OPENCODE_DB_PATH", path);
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  try {
    db.run(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, vcs TEXT, name TEXT,
                            time_created INTEGER, time_updated INTEGER);
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, slug TEXT, directory TEXT,
                            title TEXT, time_created INTEGER, time_updated INTEGER);
      INSERT INTO project VALUES ('quiet', '/quiet', 'git', NULL, 1, 2), ('busy', '/busy', 'git', NULL, 1, 2);
      INSERT INTO session VALUES ('ses_first', 'quiet', NULL, '/quiet', 'First', 3, 4),
                                 ('ses_last', 'quiet', NULL, '/quiet/sub', 'Last', 5, 6);
      WITH RECURSIVE seq(n) AS (VALUES(10) UNION ALL SELECT n+1 FROM seq WHERE n < 1010)
        INSERT INTO session SELECT 'ses_' || n, 'busy', NULL, '/busy', NULL, n, n FROM seq;
    `);
    writeFileSync(path, db.export());
  } finally {
    db.close();
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("OpenCode history after 1,000 newer sessions in another project", () => {
  it("keeps project activity and all sessions, including runs in a subdirectory", async () => {
    const projects = await getOpenCodeProjects();
    expect(projects.find((p) => p.path === "/quiet")?.lastModified.getTime()).toBe(6);
    const quiet = await getOpenCodeSessionsByEncodedName("-quiet");
    expect(quiet.sessions.map((s) => s.sessionId)).toEqual(["ses_last", "ses_first"]);
    expect((await getOpenCodeSessionsByEncodedName("-busy")).sessions).toHaveLength(1001);
  });

  it("matches the exact working directory before considering unrelated sessions", async () => {
    expect(await getOpenCodeSessionsForCwd("/quiet")).toMatchObject([{ sessionId: "ses_first" }]);
    expect(await getOpenCodeSessionsForCwd("/quiet/sub")).toMatchObject([{ sessionId: "ses_last" }]);
  });

  it("audits the entire history once and applies project and time filters together", async () => {
    const all = await listOpenCodeTranscriptMetadata();
    expect(all).toHaveLength(1003);
    expect(new Set(all.map((s) => s.sessionId)).size).toBe(1003);
    expect(await listOpenCodeTranscriptMetadata({ projects: ["/quiet"], sinceMs: 6 })).toMatchObject([
      { sessionId: "ses_last", transcriptPath: "opencode://ses_last", mtimeMs: 6 },
    ]);
  });
});
