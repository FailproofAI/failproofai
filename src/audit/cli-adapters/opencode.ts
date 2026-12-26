/**
 * OpenCode (sst/opencode) transcript adapter.
 *
 * OpenCode is the outlier — sessions live in a SQLite database, not on disk
 * as JSONL files. The `transcriptPath` is therefore a virtual `opencode://<id>`
 * URI and `sizeBytes` is 0 (the file cache layer treats it as uncacheable).
 */
import { queryOpenCodeDb } from "../../../lib/opencode-db";
import { getOpenCodeSessionLog } from "../../../lib/opencode-sessions";
import { encodeFolderName } from "../../../lib/paths";
import type { NormalizedToolEvent, TranscriptMetadata } from "../types";
import type { ListOpts } from "./claude";
import { logEntriesToEvents } from "./shared";

export async function listOpenCodeTranscriptMetadata(
  opts: ListOpts = {},
): Promise<TranscriptMetadata[]> {
  const projectFilter = opts.projects ? new Set(opts.projects) : null;
  const sinceMs = opts.sinceMs ?? 0;
  const out: TranscriptMetadata[] = [];

  // One metadata query for the whole scan. Going through the dashboard
  // re-opened the database and re-read its newest 1,000 sessions per project.
  const sessions = await queryOpenCodeDb<{
    id: string;
    project_id: string;
    cwd: string | null;
    time_updated: number;
  }>(
    `SELECT s.id, s.project_id, COALESCE(p.worktree, s.directory) AS cwd, s.time_updated
       FROM session s LEFT JOIN project p ON p.id = s.project_id
      WHERE s.time_updated >= ? ORDER BY s.time_updated DESC`,
    [sinceMs],
  );
  for (const s of sessions ?? []) {
    if (!s.id || !s.project_id) continue;
    if (projectFilter && (!s.cwd || !projectFilter.has(s.cwd))) continue;
    out.push({
      cli: "opencode",
      projectName: s.cwd ? encodeFolderName(s.cwd) : s.project_id,
      sessionId: s.id,
      transcriptPath: `opencode://${s.id}`,
      mtimeMs: s.time_updated,
      sizeBytes: 0,
    });
  }
  return out;
}

export async function streamOpenCodeEvents(meta: TranscriptMetadata): Promise<NormalizedToolEvent[]> {
  const log = await getOpenCodeSessionLog(meta.sessionId);
  if (!log) return [];
  return logEntriesToEvents(log.entries, {
    cli: "opencode",
    sessionId: meta.sessionId,
    transcriptPath: meta.transcriptPath,
    cwd: log.cwd ?? "",
  });
}
