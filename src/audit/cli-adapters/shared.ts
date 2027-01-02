/**
 * Shared helpers used by every per-CLI adapter.
 *
 * The lib/<cli>-sessions.ts parsers all produce the same `LogEntry[]` shape
 * (defined in lib/log-entries.ts), so the conversion from LogEntry[] to
 * NormalizedToolEvent[] is uniform across CLIs. The only per-CLI difference is
 * the canonicalization function, which we delegate to
 * `src/hooks/tool-name-canonicalize.ts`.
 */
import { statSync } from "node:fs";
import type { LogEntry } from "../../../lib/log-entries";
import type { ProjectFolder, SessionFile } from "../../../lib/projects";
import type { IntegrationType } from "../../hooks/types";
import {
  canonicalizeToolName,
  canonicalizeToolInput,
} from "../../hooks/tool-name-canonicalize";
import {
  AUDIT_TOOL_RESULT_MAX_BYTES,
  type NormalizedToolEvent,
  type TranscriptMetadata,
} from "../types";
import type { ListOpts } from "./claude";

/** The dashboard slug is lossy: /src/app-web and /src/app/web both encode
 *  as -src-app-web. Filter and enumerate by the original cwd, not the slug. */
export async function listCwdTranscripts(
  cli: "codex" | "copilot" | "cursor" | "pi",
  projects: ProjectFolder[],
  sessionsForCwd: (cwd: string) => Promise<SessionFile[]>,
  opts: ListOpts,
): Promise<TranscriptMetadata[]> {
  const projectFilter = opts.projects ? new Set(opts.projects) : null;
  const sinceMs = opts.sinceMs ?? 0;
  const out: TranscriptMetadata[] = [];
  for (const project of projects) {
    if (projectFilter && !projectFilter.has(project.path)) continue;
    for (const session of await sessionsForCwd(project.path)) {
      const mtimeMs = session.lastModified.getTime();
      if (!session.sessionId || mtimeMs < sinceMs) continue;
      let sizeBytes = 0;
      try { sizeBytes = statSync(session.path).size; } catch { /* unreadable: skip caching */ }
      out.push({
        cli,
        projectName: project.name,
        projectCwd: project.path,
        sessionId: session.sessionId,
        transcriptPath: session.path,
        mtimeMs,
        sizeBytes,
      });
    }
  }
  return out;
}

/** Truncate a string to at most `maxBytes` UTF-8 bytes, preserving valid
 *  encoding (never splits a multi-byte sequence). `String.prototype.length`
 *  counts UTF-16 code units, not bytes — using it to "cap memory" would let
 *  through up to 4× the intended byte budget for non-ASCII text. */
function truncateToUtf8Bytes(s: string, maxBytes: number): string {
  const buf = Buffer.from(s, "utf-8");
  if (buf.byteLength <= maxBytes) return s;
  // Walk back at most 3 bytes to land on a UTF-8 boundary (a leading byte is
  // 0xxxxxxx or 11xxxxxx; continuation bytes are 10xxxxxx).
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf-8");
}

export interface ConvertContext {
  cli: IntegrationType;
  sessionId: string;
  transcriptPath: string;
  /** Cwd resolved by the per-CLI parser. May be empty if the transcript had no
   *  session-start record. The audit falls back to the decoded project name. */
  cwd: string;
}

/** Walks the LogEntry[] in timestamp order and yields one NormalizedToolEvent
 *  per `tool_use` content block, with the matching `tool_result.content` text
 *  attached (truncated). Returns events in chronological order. */
export function logEntriesToEvents(
  entries: LogEntry[],
  ctx: ConvertContext,
): NormalizedToolEvent[] {
  const events: NormalizedToolEvent[] = [];

  for (const entry of entries) {
    if (entry.type !== "assistant") continue;
    for (const block of entry.message.content) {
      if (block.type !== "tool_use") continue;
      const rawName = block.name;
      const canonicalName = canonicalizeToolName(rawName, ctx.cli) ?? rawName;
      const canonicalInput = canonicalizeToolInput(
        canonicalName,
        block.input,
        ctx.cli,
      ) as Record<string, unknown>;

      let toolResultText: string | undefined;
      if (block.result?.content) {
        toolResultText = truncateToUtf8Bytes(block.result.content, AUDIT_TOOL_RESULT_MAX_BYTES);
      }

      events.push({
        cli: ctx.cli,
        sessionId: ctx.sessionId,
        transcriptPath: ctx.transcriptPath,
        cwd: ctx.cwd,
        timestamp: entry.timestamp,
        toolName: canonicalName,
        rawToolName: rawName,
        toolInput: canonicalInput ?? {},
        toolResultText,
      });
    }
  }

  return events;
}
