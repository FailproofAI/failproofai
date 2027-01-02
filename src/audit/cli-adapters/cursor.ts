/**
 * Cursor Agent CLI transcript adapter.
 */
import { getCursorProjects, getCursorSessionsForCwd } from "../../../lib/cursor-projects";
import { getCursorSessionLog } from "../../../lib/cursor-sessions";
import type { NormalizedToolEvent, TranscriptMetadata } from "../types";
import type { ListOpts } from "./claude";
import { listCwdTranscripts, logEntriesToEvents } from "./shared";

export async function listCursorTranscriptMetadata(
  opts: ListOpts = {},
): Promise<TranscriptMetadata[]> {
  return listCwdTranscripts("cursor", await getCursorProjects(), getCursorSessionsForCwd, opts);
}

export async function streamCursorEvents(meta: TranscriptMetadata): Promise<NormalizedToolEvent[]> {
  const log = await getCursorSessionLog(meta.sessionId);
  if (!log) return [];
  return logEntriesToEvents(log.entries, {
    cli: "cursor",
    sessionId: meta.sessionId,
    transcriptPath: meta.transcriptPath,
    cwd: log.cwd ?? "",
  });
}
