/**
 * The pure half of reading a harness pack's transcripts: one line to records,
 * records to canonical tool calls and to Claude-shaped log lines. No file,
 * network or process access, and no imports beyond the manifest and the
 * normalizer, so the `FailproofAI/harnesses` conformance kit can run it from a
 * bare checkout of `src/`. `transcripts.ts` adds the file walking and the
 * collector on top.
 */
import { basename, dirname } from "node:path";
import type { HarnessAdapter, HarnessManifest, TranscriptRecord } from "./manifest";
import { applyHarnessMaps } from "./normalize";

/** Lines past this are skipped: a transcript line is a message, not a file dump. */
export const MAX_LINE_BYTES = 4 * 1024 * 1024;
/** Tool-result text kept per call for the audit, like tier 1's adapters. */
const RESULT_TEXT_MAX = 64 * 1024;

/**
 * A session id from a file: its name without the ending, or, when the name IS
 * the ending (`transcript.jsonl` per session directory), the directory's name.
 */
export function sessionIdFromPath(path: string, match: string): string {
  const name = basename(path);
  if (name === match) return basename(dirname(path));
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function textOf(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap((b) => (isObject(b) && b.type === "text" && typeof b.text === "string" ? [b.text] : []));
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/** Claude Code's transcript line shape → records. Lines of any other type say nothing. */
export function readClaudeJsonlLine(line: string): TranscriptRecord[] {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return [];
  }
  if (!isObject(raw)) return [];
  const timestamp = typeof raw.timestamp === "string" ? raw.timestamp : "";
  const out: TranscriptRecord[] = [];
  if (typeof raw.sessionId === "string" || typeof raw.cwd === "string") {
    out.push({
      kind: "session",
      ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
      ...(typeof raw.cwd === "string" ? { cwd: raw.cwd } : {}),
      ...(timestamp ? { timestamp } : {}),
    });
  }
  const message = raw.message;
  if (!isObject(message) || !timestamp) return out;
  const content = message.content;
  if (raw.type === "user") {
    if (typeof content === "string") {
      out.push({ kind: "user", timestamp, text: content });
    } else if (Array.isArray(content)) {
      for (const b of content) {
        if (!isObject(b)) continue;
        if (b.type === "text" && typeof b.text === "string") out.push({ kind: "user", timestamp, text: b.text });
        if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
          const text = textOf(b.content);
          out.push({
            kind: "tool_result",
            timestamp,
            id: b.tool_use_id,
            ...(b.is_error === true ? { error: text ?? "error" } : text !== undefined ? { output: text } : {}),
          });
        }
      }
    }
  } else if (raw.type === "assistant" && Array.isArray(content)) {
    const model = typeof message.model === "string" ? message.model : undefined;
    const text = textOf(content);
    if (text !== undefined) out.push({ kind: "assistant", timestamp, text, ...(model ? { model } : {}) });
    for (const b of content) {
      if (isObject(b) && b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
        out.push({ kind: "tool_use", timestamp, id: b.id, name: b.name, input: isObject(b.input) ? b.input : {} });
      }
    }
  }
  return out;
}

/** Keep only well-formed records from an adapter: it is someone else's code. */
function validRecords(value: unknown): TranscriptRecord[] {
  if (!Array.isArray(value)) return [];
  const out: TranscriptRecord[] = [];
  for (const r of value) {
    if (!isObject(r) || typeof r.kind !== "string") continue;
    const ts = typeof r.timestamp === "string" ? r.timestamp : "";
    switch (r.kind) {
      case "session":
        out.push({
          kind: "session",
          ...(typeof r.sessionId === "string" ? { sessionId: r.sessionId } : {}),
          ...(typeof r.cwd === "string" ? { cwd: r.cwd } : {}),
          ...(ts ? { timestamp: ts } : {}),
        });
        break;
      case "user":
        if (ts && typeof r.text === "string") out.push({ kind: "user", timestamp: ts, text: r.text });
        break;
      case "assistant":
        if (ts) {
          out.push({
            kind: "assistant",
            timestamp: ts,
            ...(typeof r.text === "string" ? { text: r.text } : {}),
            ...(typeof r.model === "string" ? { model: r.model } : {}),
          });
        }
        break;
      case "tool_use":
        if (ts && typeof r.id === "string" && typeof r.name === "string") {
          out.push({ kind: "tool_use", timestamp: ts, id: r.id, name: r.name, input: isObject(r.input) ? r.input : {} });
        }
        break;
      case "tool_result":
        if (ts && typeof r.id === "string") {
          out.push({
            kind: "tool_result",
            timestamp: ts,
            id: r.id,
            ...(typeof r.output === "string" ? { output: r.output } : {}),
            ...(typeof r.error === "string" ? { error: r.error } : {}),
          });
        }
        break;
    }
  }
  return out;
}

/** One line → records, by the pack's declared format. Never throws. */
export function recordsForLine(
  manifest: HarnessManifest,
  adapter: HarnessAdapter | null,
  line: string,
  ctx: { path: string; sessionId: string; lineNumber: number },
  onError?: (message: string) => void,
): TranscriptRecord[] {
  if (!line.trim() || line.length > MAX_LINE_BYTES) return [];
  if (manifest.transcripts?.format === "claude-jsonl") return readClaudeJsonlLine(line);
  if (!adapter?.transcript) return [];
  try {
    return validRecords(adapter.transcript(line, ctx));
  } catch (err) {
    onError?.(`harness ${manifest.id}: adapter transcript() threw on ${ctx.path}:${ctx.lineNumber}: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** A tool call's canonical name and input, through the manifest's maps. */
export function canonicalToolCall(manifest: HarnessManifest, name: string, input: Record<string, unknown>) {
  const mapped = applyHarnessMaps(manifest, "", { tool_name: name, tool_input: input }).payload;
  return {
    toolName: typeof mapped.tool_name === "string" ? mapped.tool_name : name,
    toolInput: isObject(mapped.tool_input) ? mapped.tool_input : input,
  };
}

/** The session's working directory, as its records say. */
export function recordsCwd(records: TranscriptRecord[]): string {
  for (const r of records) if (r.kind === "session" && r.cwd) return r.cwd;
  return "";
}

// ── Audit ──

export interface PackToolEvent {
  cli: string;
  sessionId: string;
  transcriptPath: string;
  cwd: string;
  timestamp: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  rawToolName: string;
  toolResultText?: string;
}

/** Tool calls, canonicalized, each with the text of its result when the transcript has one. */
export function recordsToToolEvents(
  manifest: HarnessManifest,
  file: { path: string; sessionId: string },
  records: TranscriptRecord[],
): PackToolEvent[] {
  const cwd = recordsCwd(records);
  const results = new Map<string, string>();
  for (const r of records) {
    if (r.kind === "tool_result") {
      const text = r.output ?? r.error;
      if (text !== undefined) results.set(r.id, text.slice(0, RESULT_TEXT_MAX));
    }
  }
  const out: PackToolEvent[] = [];
  for (const r of records) {
    if (r.kind !== "tool_use") continue;
    const { toolName, toolInput } = canonicalToolCall(manifest, r.name, r.input);
    const result = results.get(r.id);
    out.push({
      cli: manifest.id,
      sessionId: file.sessionId,
      transcriptPath: file.path,
      cwd,
      timestamp: r.timestamp,
      toolName,
      toolInput,
      rawToolName: r.name,
      ...(result !== undefined ? { toolResultText: result } : {}),
    });
  }
  return out;
}

// ── Dashboard ──

/**
 * Records as Claude Code transcript lines, so the session page's existing
 * reader renders them: tool calls show under their canonical names, with
 * their results attached.
 */
export function recordsToClaudeJsonl(
  manifest: HarnessManifest,
  sessionId: string,
  records: TranscriptRecord[],
): string {
  const cwd = recordsCwd(records);
  const lines: string[] = [];
  let n = 0;
  const line = (type: "user" | "assistant", timestamp: string, message: Record<string, unknown>) => {
    n++;
    lines.push(JSON.stringify({ type, uuid: `${manifest.id}-${sessionId}-${n}`, parentUuid: null, timestamp, sessionId, cwd, message }));
  };
  for (const r of records) {
    if (r.kind === "user") line("user", r.timestamp, { role: "user", content: r.text });
    else if (r.kind === "assistant" && r.text !== undefined) {
      line("assistant", r.timestamp, { role: "assistant", ...(r.model ? { model: r.model } : {}), content: [{ type: "text", text: r.text }] });
    } else if (r.kind === "tool_use") {
      const { toolName, toolInput } = canonicalToolCall(manifest, r.name, r.input);
      line("assistant", r.timestamp, { role: "assistant", content: [{ type: "tool_use", id: r.id, name: toolName, input: toolInput }] });
    } else if (r.kind === "tool_result") {
      line("user", r.timestamp, {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: r.id, content: r.error ?? r.output ?? "", ...(r.error !== undefined ? { is_error: true } : {}) }],
      });
    }
  }
  return lines.join("\n") + (lines.length > 0 ? "\n" : "");
}

