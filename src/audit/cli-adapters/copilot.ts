/**
 * GitHub Copilot CLI transcript adapter.
 */
import { getCopilotProjects, getCopilotSessionsForCwd } from "../../../lib/copilot-projects";
import { getCopilotSessionLog } from "../../../lib/copilot-sessions";
import type { NormalizedToolEvent, TranscriptMetadata } from "../types";
import type { ListOpts } from "./claude";
import { listCwdTranscripts, logEntriesToEvents } from "./shared";

export async function listCopilotTranscriptMetadata(
  opts: ListOpts = {},
): Promise<TranscriptMetadata[]> {
  return listCwdTranscripts("copilot", await getCopilotProjects(), getCopilotSessionsForCwd, opts);
}

export async function streamCopilotEvents(meta: TranscriptMetadata): Promise<NormalizedToolEvent[]> {
  const log = await getCopilotSessionLog(meta.sessionId);
  if (!log) return [];
  return logEntriesToEvents(log.entries, {
    cli: "copilot",
    sessionId: meta.sessionId,
    transcriptPath: meta.transcriptPath,
    cwd: log.cwd ?? "",
  });
}
