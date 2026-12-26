/**
 * Codex (OpenAI) session transcript discovery + JSONL parser.
 *
 * Codex stores transcripts at:
 *   $CODEX_HOME/sessions/<YYYY>/<MM>/<DD>/<file containing sessionId>.jsonl
 *
 * The schema is uniform `{ timestamp, type, payload }` records:
 *   - type: session_meta   — metadata (cwd, model, base instructions)
 *   - type: turn_context   — per-turn config (approval_policy, sandbox)
 *   - type: response_item  — message / function_call / function_call_output,
 *                            and in code mode custom_tool_call / _output
 *                            (see lib/codex-code-mode.ts)
 *   - type: event_msg      — task_started, user_message, agent_message,
 *                            exec_command_begin/end, token_count, …
 *
 * `parseCodexLog` maps these into the same `LogEntry` shapes the Claude
 * parser produces (`lib/log-entries.ts`) so the existing log viewer renders
 * Codex sessions without any UI-side branching.
 */
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { cacheByCodexHome, codexSessionsRoot } from "./codex-home";
import { writeJsonAtomically } from "./atomic-write";
import {
  baseEntry,
  isLogRecord,
  parseSessionTimestamp,
  formatTimestamp,
  type LogEntry,
  type UserEntry,
  type AssistantEntry,
  type GenericEntry,
  type QueueOperationEntry,
  type ContentBlock,
  type ToolUseBlock,
  type LogSource,
} from "./log-entries";
import { formatDuration } from "./format-duration";
import { readRegularFile } from "./read-regular-file";
import { codexSessionPathsFile } from "../src/hooks/fp-home";
import { extractCodeModeCalls, patchedFiles } from "./codex-code-mode";

// ── Transcript discovery ──

const CACHE_PATH = codexSessionPathsFile();

function readCache(): Record<string, string> {
  try {
    if (!existsSync(CACHE_PATH)) return {};
    return JSON.parse(readFileSync(CACHE_PATH, "utf-8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeCacheEntry(sessionId: string, path: string): void {
  try {
    const cache = readCache();
    cache[sessionId] = path;
    // Temp file beside the cache, then rename over it: a write that dies
    // halfway leaves the previous cache whole, instead of a torn JSON file
    // that readCache() would discard along with every entry in it (#689).
    writeJsonAtomically(CACHE_PATH, cache);
  } catch {
    // Cache is best-effort
  }
}

function dirSearch(dir: string, sessionId: string): string | null {
  try {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (f.isFile() && f.name.includes(sessionId) && f.name.endsWith(".jsonl")) {
        return join(dir, f.name);
      }
    }
  } catch {
    // dir doesn't exist or unreadable
  }
  return null;
}

/**
 * Locate a Codex transcript by sessionId. Tries the cache, then today/
 * yesterday's date directories, then a full tree scan as fallback.
 * Synchronous so the hook hot path can call it without awaits.
 */
export function findCodexTranscript(sessionId: string): string | null {
  const root = codexSessionsRoot();
  const cache = readCache();
  const cached = cache[sessionId];
  // The persistent path cache is shared across Codex profiles and processes.
  if (typeof cached === "string" && resolve(cached).startsWith(root + sep) && existsSync(cached)) {
    return cached;
  }

  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const datedDirs = [today, yesterday].map((d) => {
    const y = String(d.getUTCFullYear());
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return join(root, y, m, day);
  });
  for (const dir of datedDirs) {
    const hit = dirSearch(dir, sessionId);
    if (hit) {
      writeCacheEntry(sessionId, hit);
      return hit;
    }
  }

  try {
    for (const y of readdirSync(root, { withFileTypes: true })) {
      if (!y.isDirectory()) continue;
      for (const m of readdirSync(join(root, y.name), { withFileTypes: true })) {
        if (!m.isDirectory()) continue;
        for (const d of readdirSync(join(root, y.name, m.name), { withFileTypes: true })) {
          if (!d.isDirectory()) continue;
          const hit = dirSearch(join(root, y.name, m.name, d.name), sessionId);
          if (hit) {
            writeCacheEntry(sessionId, hit);
            return hit;
          }
        }
      }
    }
  } catch {
    // Session may not have flushed yet, or the path doesn't exist
  }
  return null;
}

// ── Parser ──

interface CodexRecord {
  timestamp?: string | number;
  type?: string;
  payload?: Record<string, unknown>;
}

interface CodexContentBlock {
  type?: string;
  text?: string;
}

interface CodexParseResult {
  entries: LogEntry[];
  rawLines: Record<string, unknown>[];
  /** Working directory pulled from the first session_meta record, when present. */
  cwd?: string;
}

function safeJsonParse(s: string | undefined): Record<string, unknown> {
  if (!s) return {};
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** A Codex patch as a tool input: the patch text, plus the file(s) it names so
 *  path policies have a `file_path` to check. */
function patchInput(patch: string): Record<string, unknown> {
  const files = patchedFiles(patch);
  const input: Record<string, unknown> = { patch };
  if (files.length > 0) input.file_path = files[0];
  if (files.length > 1) input.files = files;
  return input;
}

/** The tool_use blocks one code-mode `custom_tool_call` stands for. */
function codeModeToolUses(name: string, rawInput: unknown, id: string): ToolUseBlock[] {
  const text = typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput ?? "");
  if (name === "apply_patch") {
    return [{ type: "tool_use", id, name, input: patchInput(text) }];
  }
  if (name !== "exec") {
    return [{ type: "tool_use", id, name, input: { input: text } }];
  }
  const calls = extractCodeModeCalls(text);
  if (calls.length === 0) {
    // A snippet that calls no tool (e.g. filtering ALL_TOOLS) still ran code.
    return [{ type: "tool_use", id, name: "exec", input: { code: text } }];
  }
  return calls.map((call, i) => {
    let input: Record<string, unknown>;
    if (call.name === "apply_patch" && typeof call.arg === "string") input = patchInput(call.arg);
    else if (call.arg && typeof call.arg === "object" && !Array.isArray(call.arg)) input = { ...(call.arg as Record<string, unknown>) };
    else if (call.arg !== undefined) input = { input: call.arg };
    else input = {};
    // Whatever could not be read as a literal stays visible as the snippet.
    if (call.partial) input.code = text;
    return { type: "tool_use", id: calls.length === 1 ? id : `${id}#${i}`, name: call.name, input };
  });
}

/** `custom_tool_call_output.output`: a string, or `[{type:"input_text",text}]`. */
function customOutputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output
      .map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : ""))
      .join("");
  }
  return JSON.stringify(output ?? "");
}

function joinTexts(blocks: CodexContentBlock[] | undefined, wantedType: "input_text" | "output_text"): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b) => b?.type === wantedType && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n");
}

/**
 * Parse a Codex JSONL transcript into `LogEntry[]` plus the raw lines.
 * Yields to the event loop every 200 lines so big transcripts don't block.
 */
export async function parseCodexLog(
  fileContent: string,
  source: LogSource = "session",
): Promise<CodexParseResult> {
  const lines = fileContent.split("\n").filter((line) => line.trim() !== "");

  const entries: LogEntry[] = [];
  const rawLines: Record<string, unknown>[] = [];
  // call_id → tool_use block, so we can attach exec_command_end results back to the originating call.
  const toolUseById = new Map<string, ToolUseBlock>();
  // call_id → tool_use entry timestamp, used to compute durationMs from end records that lack a duration.
  const toolUseStartMs = new Map<string, number>();
  let cwd: string | undefined;
  let seenTaskStart = false;

  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && i % 200 === 0) await new Promise<void>((r) => setImmediate(r));

    const line = lines[i];
    let raw: CodexRecord;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isLogRecord(parsed)) continue;
      raw = parsed as CodexRecord;
    } catch {
      continue;
    }

    const rawCopy = { ...(raw as Record<string, unknown>), _source: source };
    rawLines.push(rawCopy);

    const date = parseSessionTimestamp(raw.timestamp);
    if (!date) continue;
    const timestamp = typeof raw.timestamp === "string" ? raw.timestamp : date.toISOString();

    const recType = raw.type;
    const payload = raw.payload ?? {};

    if (recType === "session_meta") {
      const c = payload.cwd;
      if (typeof c === "string" && !cwd) cwd = c;
      entries.push({
        type: "system",
        ...baseEntry(rawCopy, timestamp, date, source),
        raw: rawCopy,
      } satisfies GenericEntry);
      continue;
    }

    if (recType === "response_item") {
      const subType = payload.type as string | undefined;

      if (subType === "message") {
        const role = payload.role as string | undefined;
        const content = payload.content as CodexContentBlock[] | undefined;

        if (role === "user" || role === "developer") {
          const text = joinTexts(content, "input_text");
          if (!text) continue;
          const message = role === "developer" ? `[developer] ${text}` : text;
          entries.push({
            type: "user",
            ...baseEntry(rawCopy, timestamp, date, source),
            message: { role: "user", content: message },
          } satisfies UserEntry);
          continue;
        }

        if (role === "assistant") {
          const text = joinTexts(content, "output_text");
          if (!text) continue;
          const blocks: ContentBlock[] = [{ type: "text", text }];
          entries.push({
            type: "assistant",
            ...baseEntry(rawCopy, timestamp, date, source),
            message: { role: "assistant", content: blocks },
          } satisfies AssistantEntry);
          continue;
        }

        // Unknown role — preserve as system so nothing is lost.
        entries.push({
          type: "system",
          ...baseEntry(rawCopy, timestamp, date, source),
          raw: rawCopy,
        } satisfies GenericEntry);
        continue;
      }

      if (subType === "function_call") {
        const callId = payload.call_id as string | undefined;
        const name = (payload.name as string | undefined) ?? "function_call";
        const input = safeJsonParse(payload.arguments as string | undefined);
        const toolUse: ToolUseBlock = {
          type: "tool_use",
          id: callId ?? `${timestamp}-${name}`,
          name,
          input,
        };
        const entry: AssistantEntry = {
          type: "assistant",
          ...baseEntry(rawCopy, timestamp, date, source),
          message: { role: "assistant", content: [toolUse] },
        };
        entries.push(entry);
        if (callId) {
          toolUseById.set(callId, toolUse);
          toolUseStartMs.set(callId, date.getTime());
        }
        continue;
      }

      if (subType === "function_call_output") {
        const callId = payload.call_id as string | undefined;
        const block = callId ? toolUseById.get(callId) : undefined;
        if (block) {
          const startMs = toolUseStartMs.get(callId!) ?? date.getTime();
          const duration = Math.max(0, date.getTime() - startMs);
          block.result = {
            timestamp,
            timestampFormatted: formatTimestamp(date),
            content: typeof payload.output === "string" ? (payload.output as string) : JSON.stringify(payload.output),
            durationMs: duration,
            durationFormatted: formatDuration(duration),
          };
          continue;
        }
        // Orphan output — preserve as system.
        entries.push({
          type: "system",
          ...baseEntry(rawCopy, timestamp, date, source),
          raw: rawCopy,
        } satisfies GenericEntry);
        continue;
      }

      // Codex code mode (≈0.146+, every tool call on 0.172): `exec` carries a
      // JavaScript snippet that calls the real tools via `tools.<name>(…)`;
      // `apply_patch` carries the freeform patch text. Emit one tool_use per
      // inner call so the audit sees `exec_command {cmd}` rather than nothing.
      if (subType === "custom_tool_call") {
        const callId = payload.call_id as string | undefined;
        const name = (payload.name as string | undefined) ?? "custom_tool_call";
        const rawInput = payload.input;
        const blocks = codeModeToolUses(name, rawInput, callId ?? `${timestamp}-${name}`);
        entries.push({
          type: "assistant",
          ...baseEntry(rawCopy, timestamp, date, source),
          message: { role: "assistant", content: blocks },
        } satisfies AssistantEntry);
        if (callId && blocks.length > 0) {
          // One output covers the whole snippet; it is attached to the first
          // inner call only, so a result-scanning policy counts it once.
          toolUseById.set(callId, blocks[0]);
          toolUseStartMs.set(callId, date.getTime());
        }
        continue;
      }

      if (subType === "custom_tool_call_output") {
        const callId = payload.call_id as string | undefined;
        const block = callId ? toolUseById.get(callId) : undefined;
        if (block) {
          const startMs = toolUseStartMs.get(callId!) ?? date.getTime();
          const duration = Math.max(0, date.getTime() - startMs);
          block.result = {
            timestamp,
            timestampFormatted: formatTimestamp(date),
            content: customOutputText(payload.output),
            durationMs: duration,
            durationFormatted: formatDuration(duration),
          };
          continue;
        }
        entries.push({
          type: "system",
          ...baseEntry(rawCopy, timestamp, date, source),
          raw: rawCopy,
        } satisfies GenericEntry);
        continue;
      }

      // Unknown response_item subtype — preserve raw.
      entries.push({
        type: "system",
        ...baseEntry(rawCopy, timestamp, date, source),
        raw: rawCopy,
      } satisfies GenericEntry);
      continue;
    }

    if (recType === "event_msg") {
      const subType = payload.type as string | undefined;

      if (subType === "task_started") {
        const label: QueueOperationEntry["label"] = seenTaskStart ? "Session Resumed" : "Session Started";
        seenTaskStart = true;
        entries.push({
          type: "queue-operation",
          ...baseEntry(rawCopy, timestamp, date, source),
          label,
        } satisfies QueueOperationEntry);
        continue;
      }

      if (subType === "exec_command_end") {
        const callId = payload.call_id as string | undefined;
        const block = callId ? toolUseById.get(callId) : undefined;
        if (block) {
          const duration = isLogRecord(payload.duration) ? payload.duration : undefined;
          const durationMs = duration
            ? (typeof duration.secs === "number" ? duration.secs : 0) * 1000 +
              Math.round((typeof duration.nanos === "number" ? duration.nanos : 0) / 1e6)
            : Math.max(0, date.getTime() - (toolUseStartMs.get(callId!) ?? date.getTime()));
          const aggregated = payload.aggregated_output;
          block.result = {
            timestamp,
            timestampFormatted: formatTimestamp(date),
            content: typeof aggregated === "string" ? aggregated : JSON.stringify(aggregated),
            durationMs,
            durationFormatted: formatDuration(durationMs),
          };
          continue;
        }
        // Orphan exec end — preserve as system.
        entries.push({
          type: "system",
          ...baseEntry(rawCopy, timestamp, date, source),
          raw: rawCopy,
        } satisfies GenericEntry);
        continue;
      }

      if (subType === "user_message" || subType === "agent_message") {
        // Already rendered via the corresponding response_item; skip to avoid duplicates.
        continue;
      }

      // Other event_msg subtypes (token_count, exec_command_begin, etc.) — preserve raw.
      entries.push({
        type: "system",
        ...baseEntry(rawCopy, timestamp, date, source),
        raw: rawCopy,
      } satisfies GenericEntry);
      continue;
    }

    // turn_context and any unrecognized type — preserve raw so nothing is silently dropped.
    entries.push({
      type: "system",
      ...baseEntry(rawCopy, timestamp, date, source),
      raw: rawCopy,
    } satisfies GenericEntry);
  }

  if (entries.length > 500) await new Promise<void>((r) => setImmediate(r));
  entries.sort((a, b) => a.timestampMs - b.timestampMs);

  return { entries, rawLines, cwd };
}

// ── Public loader ──

export interface CodexSessionLogData {
  entries: LogEntry[];
  rawLines: Record<string, unknown>[];
  cwd?: string;
  filePath: string;
}

export async function getCodexSessionLog(sessionId: string): Promise<CodexSessionLogData | null> {
  const filePath = findCodexTranscript(sessionId);
  if (!filePath) return null;
  const fileContent = await readRegularFile(filePath, Infinity);
  if (fileContent === null) return null;
  const { entries, rawLines, cwd } = await parseCodexLog(fileContent, "session");
  return { entries, rawLines, cwd, filePath };
}

export const getCachedCodexSessionLog = cacheByCodexHome(getCodexSessionLog, 60, 50);

// ── Test helpers ──

/** For tests: inspect cache file path. */
export function _getCacheFilePath(): string {
  return CACHE_PATH;
}

/** For tests: confirm the file exists at a path. Wraps fs to keep tests minimal. */
export function _statFile(path: string): { isFile: boolean } | null {
  try {
    return { isFile: statSync(path).isFile() };
  } catch {
    return null;
  }
}
