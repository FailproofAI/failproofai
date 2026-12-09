/**
 * A harness pack's session transcripts: finding them, reading them, and the
 * three things made from them.
 *
 * One canonical shape, `TranscriptRecord`, sits between a harness's own lines
 * and every consumer, so a pack describes its transcript once:
 *
 *   - the COLLECTOR (`collectHarnessTranscripts`) turns new lines into the
 *     SDK's event format and drops them in `custom-agents/events/`, the spool
 *     failproofaid already ships. Nothing in the daemon is pack-aware.
 *   - the AUDIT (`recordsToToolEvents`) replays policies over the tool calls.
 *   - the DASHBOARD (`recordsToClaudeJsonl`) renders them through the Claude
 *     transcript reader the session page already has.
 *
 * Tool names and argument keys in a record are the harness's own; the
 * manifest's maps canonicalize them here exactly as on the hook path, so a
 * policy sees `Read` + `file_path` whichever way the call reached failproofai.
 *
 * Reading only: nothing here writes inside a transcript root.
 */
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { customAgentsEventsDir } from "../fp-home";
import { hookLogWarn } from "../hook-logger";
import type { HarnessAdapter, HarnessManifest, TranscriptRecord } from "./manifest";
import {
  canonicalToolCall,
  recordsForLine as readLine,
  sessionIdFromPath,
} from "./transcript-read";
import { resolveHarness } from "./runtime";
import { harnessesRoot, readInstalledHarnesses } from "./store";

/** Bounds on a walk: transcript trees are shallow, and a home directory is not. */
const MAX_DEPTH = 6;
const MAX_FILES = 5000;
/** Per collection pass, per file, so one huge backlog cannot stall the worker. */
const MAX_READ_BYTES = 8 * 1024 * 1024;
/**
 * Per collection pass, across ALL files. The pass runs in the warm worker,
 * beside hook evaluations, with synchronous reads: a backlog is worked off
 * over several passes rather than in one long stall.
 */
const PASS_BUDGET_BYTES = 8 * 1024 * 1024;
const EVENTS_PER_BATCH = 500;

export interface PackTranscriptFile {
  harness: string;
  path: string;
  sessionId: string;
  mtimeMs: number;
  sizeBytes: number;
  ino: number;
}

/** The directories a pack names, resolved under the user's home. */
export function transcriptRoots(manifest: HarnessManifest): string[] {
  return (manifest.transcripts?.roots ?? []).map((r) => resolve(homedir(), r.slice(2)));
}

/** Every transcript file of a pack. Symlinks are not followed: a link loop must not hang a walk. */
export function listTranscriptFiles(manifest: HarnessManifest): PackTranscriptFile[] {
  const t = manifest.transcripts;
  if (!t) return [];
  const out: PackTranscriptFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= MAX_FILES || depth > MAX_DEPTH) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (out.length >= MAX_FILES) return;
      const path = resolve(dir, name);
      let st;
      try {
        st = lstatSync(path);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(path, depth + 1);
      else if (st.isFile() && name.endsWith(t.match)) {
        out.push({
          harness: manifest.id,
          path,
          sessionId: sessionIdFromPath(path, t.match),
          mtimeMs: st.mtimeMs,
          sizeBytes: st.size,
          ino: st.ino,
        });
      }
    }
  };
  for (const root of transcriptRoots(manifest)) walk(root, 0);
  return out;
}

export {
  canonicalToolCall,
  readClaudeJsonlLine,
  recordsCwd,
  recordsToClaudeJsonl,
  recordsToToolEvents,
  sessionIdFromPath,
  type PackToolEvent,
} from "./transcript-read";

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** One line → records, with an adapter's throw logged. Never throws. */
export function recordsForLine(
  manifest: HarnessManifest,
  adapter: HarnessAdapter | null,
  line: string,
  ctx: { path: string; sessionId: string; lineNumber: number },
): TranscriptRecord[] {
  return readLine(manifest, adapter, line, ctx, hookLogWarn);
}

/** Every record of a whole file, for the audit and the dashboard. */
export function readTranscriptRecords(
  manifest: HarnessManifest,
  adapter: HarnessAdapter | null,
  file: { path: string; sessionId: string },
): TranscriptRecord[] {
  let content: string;
  try {
    content = readFileSync(file.path, "utf8");
  } catch {
    return [];
  }
  const out: TranscriptRecord[] = [];
  content.split("\n").forEach((line, i) => {
    out.push(...recordsForLine(manifest, adapter, line, { path: file.path, sessionId: file.sessionId, lineNumber: i + 1 }));
  });
  return out;
}

// ── Collector ───────────────────────────────────────────────────────────────

/** Ingest wants RFC 3339 with microseconds, as every source emits. */
export function ingestTimestamp(value: string | undefined, fallbackMs: number): string {
  const ms = value ? Date.parse(value) : NaN;
  const iso = new Date(Number.isFinite(ms) ? ms : fallbackMs).toISOString();
  return iso.replace(/\.(\d{3})Z$/, ".$1000Z");
}

function environment(): string {
  const raw = process.env.AGENTEYE_ENVIRONMENT;
  return raw && !raw.includes(",") ? raw : "dev";
}

/** Records → events in the SDK's wire format (`sdk/typescript/src/schema.ts`), stamped with the harness id. */
export function recordsToSpoolEvents(
  manifest: HarnessManifest,
  sessionId: string,
  records: TranscriptRecord[],
  toolNames: Map<string, string>,
  fallbackMs: number,
): Array<Record<string, unknown>> {
  const env = environment();
  const base = (type: string, timestamp: string | undefined) => ({
    timestamp: ingestTimestamp(timestamp, fallbackMs),
    session_id: sessionId,
    agent_id: manifest.id,
    type,
    environment: env,
  });
  const out: Array<Record<string, unknown>> = [];
  for (const r of records) {
    switch (r.kind) {
      case "user":
        out.push({ ...base("model_request", r.timestamp), messages: [{ role: "user", content: r.text }] });
        break;
      case "assistant":
        out.push({
          ...base("model_response", r.timestamp),
          ...(r.model ? { model: r.model } : {}),
          ...(r.text !== undefined ? { content: r.text } : {}),
          role: "assistant",
        });
        break;
      case "tool_use": {
        const { toolName, toolInput } = canonicalToolCall(manifest, r.name, r.input);
        toolNames.set(r.id, toolName);
        out.push({ ...base("tool_use", r.timestamp), tool_name: toolName, tool_call_id: r.id, input: toolInput });
        break;
      }
      case "tool_result":
        out.push({
          ...base("tool_result", r.timestamp),
          tool_name: toolNames.get(r.id) ?? "unknown",
          tool_call_id: r.id,
          ...(r.output !== undefined ? { output: r.output } : {}),
          ...(r.error !== undefined ? { error: r.error } : {}),
        });
        break;
    }
  }
  return out;
}

interface FileCursor {
  ino: number;
  offset: number;
  /** Recent tool-call id → canonical name, so a result in a later pass is named. */
  tools: Array<[string, string]>;
}

function cursorsPath(id: string): string {
  return resolve(harnessesRoot(), "cursors", `${id}.json`);
}

function readCursors(id: string): Record<string, FileCursor> {
  try {
    const parsed = JSON.parse(readFileSync(cursorsPath(id), "utf8")) as unknown;
    return isObject(parsed) ? (parsed as Record<string, FileCursor>) : {};
  } catch {
    return {};
  }
}

function writeAtomic(target: string, body: string): void {
  const temp = `${target}.${process.pid}.tmp`;
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(temp, body);
    renameSync(temp, target);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

let batchSeq = 0;

/**
 * Publish events as spool batches. `.tmp` then rename, the contract the daemon
 * reads by (a batch ends in `.jsonl`, never `.tmp`); the stem carries the pid
 * and a counter so two writers never collide.
 */
function writeSpool(id: string, events: Array<Record<string, unknown>>): void {
  const dir = process.env.FAILPROOFAI_HARNESS_SPOOL_DIR ?? customAgentsEventsDir();
  for (let i = 0; i < events.length; i += EVENTS_PER_BATCH) {
    const chunk = events.slice(i, i + EVENTS_PER_BATCH);
    const stem = `harness-${id}-${process.pid}-${Date.now()}-${++batchSeq}`;
    writeAtomic(resolve(dir, `${stem}.jsonl`), chunk.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }
}

function readSpan(path: string, from: number, upTo: number): { text: string; end: number } {
  const fd = openSync(path, "r");
  try {
    const length = Math.min(upTo - from, MAX_READ_BYTES);
    const buf = Buffer.alloc(length);
    const read = readSync(fd, buf, 0, length, from);
    const chunk = buf.subarray(0, read);
    // Only whole lines: a transcript being written ends mid-line, and that
    // tail is read next time, whole.
    const lastNewline = chunk.lastIndexOf(0x0a);
    // No newline in a full read: one line bigger than a pass. It is skipped
    // (lines past MAX_LINE_BYTES are anyway), or the cursor would never move.
    if (lastNewline < 0) return { text: "", end: read === MAX_READ_BYTES ? from + read : from };
    return { text: chunk.subarray(0, lastNewline + 1).toString("utf8"), end: from + lastNewline + 1 };
  } finally {
    closeSync(fd);
  }
}

export interface CollectResult {
  harnesses: number;
  files: number;
  events: number;
}

/**
 * One collection pass over every installed pack that declares transcripts.
 *
 * At-least-once: a batch is published BEFORE its cursor advances, so a crash
 * in between re-reads the same lines and produces byte-identical events,
 * which the server's content-hash dedup collapses. Never throws.
 */
export async function collectHarnessTranscripts(): Promise<CollectResult> {
  const result: CollectResult = { harnesses: 0, files: 0, events: 0 };
  let budget = PASS_BUDGET_BYTES;
  const installed = readInstalledHarnesses();
  if (installed.state !== "ok") return result;
  for (const id of Object.keys(installed.records)) {
    try {
      const harness = await resolveHarness(id);
      if (harness.kind !== "ok" || !harness.manifest.transcripts) continue;
      const { manifest, adapter } = harness;
      if (manifest.transcripts?.format === "adapter" && !adapter?.transcript) continue;
      result.harnesses++;
      const cursors = readCursors(id);
      const seen = new Set<string>();
      for (const file of listTranscriptFiles(manifest)) {
        seen.add(file.path);
        let cursor = cursors[file.path];
        // A new file, a replaced one (another inode) or a truncated one is read from the start.
        if (!cursor || cursor.ino !== file.ino || file.sizeBytes < cursor.offset) cursor = { ino: file.ino, offset: 0, tools: [] };
        if (file.sizeBytes === cursor.offset) {
          cursors[file.path] = cursor;
          continue;
        }
        const fd = openSync(file.path, "r");
        let size: number;
        try {
          size = fstatSync(fd).size;
        } finally {
          closeSync(fd);
        }
        if (budget <= 0) {
          cursors[file.path] = cursor;
          continue;
        }
        const { text, end } = readSpan(file.path, cursor.offset, size);
        budget -= end - cursor.offset;
        if (end === cursor.offset) {
          cursors[file.path] = cursor;
          continue;
        }
        const startLine = cursor.offset === 0 ? 1 : 0;
        const records: TranscriptRecord[] = [];
        text.split("\n").forEach((line, i) => {
          records.push(...recordsForLine(manifest, adapter, line, { path: file.path, sessionId: file.sessionId, lineNumber: startLine ? i + 1 : 0 }));
        });
        const tools = new Map<string, string>(cursor.tools);
        const sessionId = records.find((r): r is Extract<TranscriptRecord, { kind: "session" }> => r.kind === "session" && !!r.sessionId)?.sessionId ?? file.sessionId;
        const events = recordsToSpoolEvents(manifest, sessionId, records, tools, file.mtimeMs);
        if (cursor.offset === 0) {
          const first = records.find((r) => "timestamp" in r && r.timestamp) as { timestamp?: string } | undefined;
          events.unshift({
            timestamp: ingestTimestamp(first?.timestamp, file.mtimeMs),
            session_id: sessionId,
            agent_id: manifest.id,
            type: "agent_start",
            environment: environment(),
          });
        }
        if (events.length > 0) writeSpool(id, events);
        result.files++;
        result.events += events.length;
        cursors[file.path] = { ino: file.ino, offset: end, tools: [...tools].slice(-200) };
      }
      // Forget files that are gone, so the cursor file does not grow forever.
      for (const path of Object.keys(cursors)) if (!seen.has(path)) delete cursors[path];
      writeAtomic(cursorsPath(id), JSON.stringify(cursors));
    } catch (err) {
      hookLogWarn(`harness ${id}: transcript collection failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

/** Collection interval in the warm worker. */
const COLLECT_EVERY_MS = 30_000;
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/**
 * Collect pack transcripts periodically inside the warm worker, which
 * failproofaid keeps running for as long as the machine is set up. A pass
 * never overlaps the previous one, and the timer never keeps the process up.
 */
export function startHarnessTranscriptCollector(): void {
  if (timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await collectHarnessTranscripts();
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 5_000).unref?.();
  timer = setInterval(() => void tick(), COLLECT_EVERY_MS);
  timer.unref?.();
}
