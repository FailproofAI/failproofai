/**
 * Pi (pi-coding-agent) transcript adapter.
 */
import { getPiProjects, getPiSessionsForCwd } from "../../../lib/pi-projects";
import { getPiSessionLog } from "../../../lib/pi-sessions";
import type { NormalizedToolEvent, TranscriptMetadata } from "../types";
import type { ListOpts } from "./claude";
import { listCwdTranscripts, logEntriesToEvents } from "./shared";

export async function listPiTranscriptMetadata(
  opts: ListOpts = {},
): Promise<TranscriptMetadata[]> {
  return listCwdTranscripts("pi", await getPiProjects(), getPiSessionsForCwd, opts);
}

export async function streamPiEvents(meta: TranscriptMetadata): Promise<NormalizedToolEvent[]> {
  const log = await getPiSessionLog(meta.sessionId);
  if (!log) return [];
  return logEntriesToEvents(log.entries, {
    cli: "pi",
    sessionId: meta.sessionId,
    transcriptPath: meta.transcriptPath,
    cwd: log.cwd ?? "",
  });
}
