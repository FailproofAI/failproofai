/**
 * Codex (OpenAI) transcript adapter.
 *
 * Codex stores transcripts at ~/.codex/sessions/YYYY/MM/DD/<*sessionId*>.jsonl
 * with a different layout per project. We enumerate via lib/codex-projects.ts
 * and parse via lib/codex-sessions.ts which produces the same LogEntry[] shape
 * the Claude parser uses, so the shared converter handles the rest.
 */
import { getCodexProjects, getCodexSessionsForCwd } from "../../../lib/codex-projects";
import { getCodexSessionLog } from "../../../lib/codex-sessions";
import type { NormalizedToolEvent, TranscriptMetadata } from "../types";
import type { ListOpts } from "./claude";
import { listCwdTranscripts, logEntriesToEvents } from "./shared";

export async function listCodexTranscriptMetadata(
  opts: ListOpts = {},
): Promise<TranscriptMetadata[]> {
  return listCwdTranscripts("codex", await getCodexProjects(), getCodexSessionsForCwd, opts);
}

export async function streamCodexEvents(meta: TranscriptMetadata): Promise<NormalizedToolEvent[]> {
  const log = await getCodexSessionLog(meta.sessionId);
  if (!log) return [];
  return logEntriesToEvents(log.entries, {
    cli: "codex",
    sessionId: meta.sessionId,
    transcriptPath: meta.transcriptPath,
    cwd: log.cwd ?? "",
  });
}
