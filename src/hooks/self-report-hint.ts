/**
 * Self Reports: one just-in-time hint when a tool call clearly failed.
 *
 * A built-in behaviour of Self Reports, not a policy: nobody toggles it, it
 * never blocks or rewrites a decision, and it runs only after every policy
 * allowed the PostToolUse event with nothing to say. When the call FAILED
 * (`selfReportToolFailed`), the model gets one short line through the
 * harness's own after-a-tool context channel:
 *
 *   If this blocks you and you can't fix it, call failproofai_local's `report` tool once.
 *
 * At most once per session (a marker under `$FAILPROOFAI_HOME/cache`), only
 * while Self Reports is on, never for the report call itself, and never for a
 * failure a failproofai deny caused: those are already recorded as blocks.
 *
 * Only a failure that clearly blocks (`selfReportFailureBlocks`) earns it: an
 * auth or credential error (a 401 or 403, unauthorized, an invalid or expired
 * key or token, a `*_TOKEN` that is not set), or the same tool or command
 * failing a second time in the session. One non-zero exit is ordinary work, and
 * read-only exploration (`ls`, `cat`, `grep`, `find`, `test`, Read, Glob...)
 * failing, however often, is how an agent finds out what is there.
 *
 * Where a hint can reach the model (`SELF_REPORT_HINT_CHANNELS`):
 *
 * | Agent    | Event                 | Channel |
 * |----------|-----------------------|---------|
 * | claude   | PostToolUse, PostToolUseFailure | `hookSpecificOutput.additionalContext` |
 * | codex    | PostToolUse           | `hookSpecificOutput.additionalContext` |
 * | cursor   | PostToolUse           | `{additional_context}` (postToolUse reads only that) |
 * | copilot  | PostToolUseFailure    | `{additionalContext}` (postToolUse reads only a block) |
 * | factory  | PostToolUse           | exit 2 + stderr: droid adds it as an llm-only system message |
 *
 * None elsewhere: OpenCode's only route is a queued follow-up prompt, Pi,
 * Hermes and OpenClaw observe tool results only (through our hooks), Devin's
 * PostToolUse answer never reached the transcript in probes, and Antigravity
 * and Goose discard it (src/hooks/enforcement-capability.ts).
 */
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { failproofaiHome } from "./fp-home";
import { getHookActivityEntriesSince } from "./hook-activity-store";
import { readEnabledSelfReport, selfReportInstructions } from "./self-report";
import { isAnySelfReportToolName, SELF_REPORT_SERVER_NAME, selfReportAntigravityWrappedArgs } from "./self-report-names";
import type { IntegrationType } from "./types";

export const SELF_REPORT_FAILURE_HINT = `If this blocks you and you can't fix it, call ${SELF_REPORT_SERVER_NAME}'s \`report\` tool once.`;

/** Agents and events whose answer can carry the hint, by how. */
export const SELF_REPORT_HINT_CHANNELS: Partial<Record<IntegrationType, Partial<Record<string, "hookSpecificOutput" | "cursor" | "flat" | "exit2">>>> = {
  claude: { PostToolUse: "hookSpecificOutput", PostToolUseFailure: "hookSpecificOutput" },
  codex: { PostToolUse: "hookSpecificOutput" },
  cursor: { PostToolUse: "cursor" },
  copilot: { PostToolUseFailure: "flat" },
  factory: { PostToolUse: "exit2" },
};

const TEXT_LIMIT = 4000;
const SHORT_RESULT = 600;

/** The text of a value, bounded. */
function textOf(v: unknown): string {
  if (typeof v === "string") return v.slice(0, TEXT_LIMIT);
  if (v === undefined || v === null) return "";
  try {
    return JSON.stringify(v).slice(0, TEXT_LIMIT);
  } catch {
    return "";
  }
}

const FAILURE_TEXT: RegExp[] = [
  /\b(?:HTTP\/\d(?:\.\d)?\s+|status(?:\s*code)?[:=\s]+|error[:\s]+)40[13]\b/i,
  /\b40[13]\s+(?:unauthori[sz]ed|forbidden)\b/i,
  /\bunauthori[sz]ed\b|\bforbidden\b/i,
  /\bpermission denied\b|\bEACCES\b|\bEPERM\b/i,
  /\bnot found\b|\bENOENT\b|\bno such file or directory\b/i,
  /\bexit(?:ed)?(?: with)? (?:code|status)[:\s]+[1-9]\d*\b/i,
];

function textLooksFailed(text: string): boolean {
  return text !== "" && FAILURE_TEXT.some((re) => re.test(text));
}

function nonZeroExit(v: unknown): boolean {
  return typeof v === "number" && Number.isFinite(v) && v !== 0;
}

/**
 * Whether a PostToolUse (or PostToolUseFailure) payload is a call that clearly
 * FAILED: the failure event itself, an explicit error or error flag (an MCP
 * `isError`), a non-zero exit code, or, in the error-ish text only (stderr, an
 * error message, or a short result), a 401/403, `not found`, `permission
 * denied` or a non-zero exit status. A long successful result that happens to
 * contain such words (a file being read) is never judged by its text.
 */
export function selfReportToolFailed(eventType: string, payload: Record<string, unknown>): boolean {
  if (eventType === "PostToolUseFailure") return true;
  if (eventType !== "PostToolUse") return false;
  if (typeof payload.error === "string" && payload.error.trim() !== "") return true;
  if (payload.is_error === true || payload.isError === true) return true;
  const response = payload.tool_response ?? payload.tool_output ?? payload.toolResult ?? payload.tool_result ?? payload.result;
  if (response && typeof response === "object" && !Array.isArray(response)) {
    const r = response as Record<string, unknown>;
    if (r.isError === true || r.is_error === true || r.success === false) return true;
    for (const k of ["exit_code", "exitCode", "returncode", "returnCode", "status_code"]) {
      if (k === "status_code" ? typeof r[k] === "number" && (r[k] as number) >= 400 : nonZeroExit(r[k])) return true;
    }
    if (typeof r.error === "string" && r.error.trim() !== "") return true;
    if (r.error && typeof r.error === "object") return true;
    if (textLooksFailed(textOf(r.stderr))) return true;
    for (const k of ["output", "content", "text", "message", "result"]) {
      const t = textOf(r[k]);
      if (t.length <= SHORT_RESULT && textLooksFailed(t)) return true;
    }
    return false;
  }
  const t = textOf(response);
  return t.length <= SHORT_RESULT && textLooksFailed(t);
}

/** The error-ish text of a call: its error fields, stderr, and a short result. */
function errorTextOf(payload: Record<string, unknown>): string {
  const parts: string[] = [textOf(payload.error)];
  const response = payload.tool_response ?? payload.tool_output ?? payload.toolResult ?? payload.tool_result ?? payload.result;
  if (response && typeof response === "object" && !Array.isArray(response)) {
    const r = response as Record<string, unknown>;
    parts.push(textOf(r.error), textOf(r.stderr));
    for (const k of ["output", "content", "text", "message", "result", "stdout"]) {
      const t = textOf(r[k]);
      if (t.length <= SHORT_RESULT) parts.push(t);
    }
  } else {
    const t = textOf(response);
    if (t.length <= SHORT_RESULT) parts.push(t);
  }
  return parts.filter((p) => p !== "").join("\n");
}

const AUTH_TEXT: RegExp[] = [
  /\b(?:HTTP\/\d(?:\.\d)?\s+|status(?:\s*code)?[:=\s]+|error[:\s]+)40[13]\b/i,
  /\b40[13]\s+(?:unauthori[sz]ed|forbidden)\b/i,
  /\bunauthori[sz]ed\b|\bforbidden\b|\bunauthenticated\b/i,
  /\bauthentication (?:failed|required|error)\b|\bnot authenticated\b|\bnot logged in\b|\blogin required\b/i,
  /\b(?:invalid|expired|revoked|missing|bad|incorrect)\s+(?:api[\s_-]?key|access[\s_-]?key|token|credentials?|password|secret)\b/i,
  /\b(?:api[\s_-]?key|token|credentials?)\s+(?:is\s+)?(?:invalid|expired|revoked|missing|required|not (?:set|found|provided|valid))\b/i,
  /\b[A-Z][A-Z0-9_]*(?:TOKEN|API_KEY|_KEY|SECRET|PASSWORD|CREDENTIALS?)\b[^\n]{0,40}\b(?:not set|unset|missing|required|is empty|undefined)\b/,
];

/** An auth or credential failure: the agent cannot fix it by trying again. */
function authFailure(payload: Record<string, unknown>): boolean {
  const text = errorTextOf(payload);
  return text !== "" && AUTH_TEXT.some((re) => re.test(text));
}

/** Tools that only look: a failure of one is finding out, not being blocked. */
const SELF_REPORT_READ_ONLY_TOOLS = new Set([
  "read", "glob", "grep", "ls", "notebookread", "view", "read_file", "list_dir", "list_directory", "search_files",
  "find_files", "file_search", "codebase_search", "tree",
]);
/** Programs that only look, as the first word of a shell command segment. */
const SELF_REPORT_READ_ONLY_PROGRAMS = new Set([
  "ls", "cat", "head", "tail", "less", "more", "grep", "egrep", "fgrep", "rg", "ag", "find", "fd", "test", "[", "[[",
  "stat", "file", "which", "whereis", "type", "command", "wc", "tree", "pwd", "echo", "printf", "readlink", "realpath",
  "du", "df", "env", "printenv", "id", "whoami", "uname", "date", "true", "false", "jq", "sort", "uniq", "cut", "diff",
  "basename", "dirname",
]);
const SELF_REPORT_READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "branch", "ls-files", "rev-parse", "remote", "blame", "grep"]);

function commandOf(payload: Record<string, unknown>): string {
  const input = payload.tool_input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const rec = input as Record<string, unknown>;
  const c = rec.command ?? rec.cmd;
  if (typeof c === "string") return c.trim();
  if (Array.isArray(c)) return c.filter((x) => typeof x === "string").join(" ").trim();
  return "";
}

/** The program each segment of a shell command runs (env assignments, `sudo`, `bash -lc` skipped). */
function programsOf(command: string): string[] {
  let cmd = command;
  // `bash -lc '...'` / `sh -c "..."`: look at the inner command (Codex wraps this way).
  const wrapped = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(cmd);
  if (wrapped) cmd = wrapped[2];
  return cmd
    .split(/&&|\|\||[;|\n]/)
    .map((seg) => seg.trim().split(/\s+/).filter((w) => w !== ""))
    .filter((words) => words.length > 0)
    .map((words) => {
      let i = 0;
      while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || words[i] === "sudo" || words[i] === "time" || words[i] === "!")) i++;
      const prog = (words[i] ?? "").replace(/^.*\//, "");
      return prog === "git" ? `git ${words[i + 1] ?? ""}` : prog;
    });
}

/** A call that only looks: a read-only tool, or a shell command whose every segment only looks. */
export function selfReportReadOnlyCall(payload: Record<string, unknown>): boolean {
  const tool = typeof payload.tool_name === "string" ? payload.tool_name.toLowerCase() : "";
  if (SELF_REPORT_READ_ONLY_TOOLS.has(tool)) return true;
  const command = commandOf(payload);
  if (command === "") return false;
  const programs = programsOf(command);
  return (
    programs.length > 0 &&
    programs.every((p) => (p.startsWith("git ") ? SELF_REPORT_READ_ONLY_GIT.has(p.slice(4)) : SELF_REPORT_READ_ONLY_PROGRAMS.has(p)))
  );
}

/** What "the same tool or command" means: the tool, and for a shell call the programs it ran. */
function failureKey(payload: Record<string, unknown>): string {
  const tool = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const command = commandOf(payload);
  const programs = command === "" ? [] : programsOf(command);
  return programs.length > 0 ? `${tool}\0${programs.join(" ")}` : tool;
}

function hintDir(): string {
  return join(failproofaiHome(), "cache", "self-report-hints");
}

/** A hint file untouched this long belongs to a session that is over. */
const HINT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** The directory is scanned at most this often, across hook processes. */
const HINT_PRUNE_EVERY_MS = 60 * 60 * 1000;
/** Its mtime is when the directory was last scanned. */
const HINT_PRUNE_STAMP = ".pruned";
/** When this process last looked at the stamp: one hook process scans once. */
let hintPrunedAt = 0;

/** Tests: forget this process's last scan, as a new hook process would. */
export function _resetSelfReportHintPruneForTest(): void {
  hintPrunedAt = 0;
}

/**
 * Remove hint files older than 7 days (each session leaves one or two).
 * Called only after a write, so a machine with no failures never scans; and
 * at most once an hour, kept in a stamp file because each hook is its own
 * short-lived process. Best effort: anything that fails is left as it is.
 */
function pruneHintDir(now: number = Date.now()): void {
  if (now - hintPrunedAt < HINT_PRUNE_EVERY_MS) return;
  hintPrunedAt = now;
  const dir = hintDir();
  const stamp = join(dir, HINT_PRUNE_STAMP);
  try {
    if (now - statSync(stamp).mtimeMs < HINT_PRUNE_EVERY_MS) return;
  } catch {
    // no stamp yet: scan
  }
  try {
    writeFileSync(stamp, "", { mode: 0o600 });
    utimesSync(stamp, now / 1000, now / 1000);
    for (const name of readdirSync(dir)) {
      if (name === HINT_PRUNE_STAMP) continue;
      const path = join(dir, name);
      try {
        const st = lstatSync(path);
        if (st.isFile() && now - st.mtimeMs > HINT_MAX_AGE_MS) unlinkSync(path);
      } catch {
        // gone already, or not ours to remove
      }
    }
  } catch {
    // unreadable directory: try again in another process
  }
}

function sessionDigest(cli: string, sessionId: string): string {
  return createHash("sha256").update(`${cli}\0${sessionId}`).digest("hex").slice(0, 32);
}

/**
 * Note this failure for the session; true when the same tool or command had
 * already failed in it (the second failure). Best effort: an unreadable file
 * counts nothing.
 */
function failedBefore(cli: string, sessionId: string, key: string): boolean {
  const file = join(hintDir(), `${sessionDigest(cli, sessionId)}.failures`);
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 16);
  let seen: string[] = [];
  try {
    seen = readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
  } catch {
    seen = [];
  }
  if (seen.includes(digest)) return true;
  try {
    mkdirSync(hintDir(), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${[...seen.slice(-49), digest].join("\n")}\n`, { mode: 0o600 });
    pruneHintDir();
  } catch {
    // no record: the next failure counts as a first one again
  }
  return false;
}

/**
 * Whether a failed call clearly blocks the agent: an auth or credential error,
 * or (for anything but read-only exploration) the same tool or command failing
 * a second time this session. Records the failure for that count.
 */
export function selfReportFailureBlocks(cli: string, sessionId: string, payload: Record<string, unknown>): boolean {
  if (authFailure(payload)) return true;
  if (selfReportReadOnlyCall(payload)) return false;
  return failedBefore(cli, sessionId, failureKey(payload));
}

/** The call's text mentions a failproofai block (a deny's own message). */
function blockedByFailproofai(payload: Record<string, unknown>): boolean {
  const t = textOf(payload.tool_response ?? payload.error ?? payload.tool_output ?? payload.toolResult ?? "");
  return /\b(?:blocked|denied) by failproofai\b|\bfailproofai\b.*\b(?:blocked|denied)\b|FailproofAI could not check this call/i.test(t);
}

/** A PreToolUse deny for this very call (same session and tool call id) in the last 10 minutes. */
function deniedEarlier(sessionId: string, toolCallId: string | undefined, now: number): boolean {
  if (!toolCallId) return false;
  try {
    return (getHookActivityEntriesSince(now - 10 * 60 * 1000) as unknown as Array<Record<string, unknown>>).some(
      (row) => row.sessionId === sessionId && row.toolCallId === toolCallId && row.decision === "deny",
    );
  } catch {
    return false;
  }
}

/** Claim the per-session marker: true only for the first claim of this session. */
function claimOnce(cli: string, sessionId: string): boolean {
  const dir = hintDir();
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    closeSync(openSync(join(dir, sessionDigest(cli, sessionId)), "wx", 0o600));
    pruneHintDir();
    return true;
  } catch {
    return false;
  }
}

export interface SelfReportHintInput {
  cli: IntegrationType;
  /** Canonical event: PostToolUse or PostToolUseFailure. */
  eventType: string;
  payload: Record<string, unknown>;
  sessionId: string | undefined;
  toolCallId?: string;
  now?: number;
  /** Test seam: whether Self Reports is on (default: the settings readers). */
  enabled?: () => boolean;
}

/**
 * The answer that carries the hint, or null to answer as usual. Consumes the
 * session's one hint when it returns one.
 */
export function selfReportFailureHint(input: SelfReportHintInput): { exitCode: number; stdout: string; stderr: string } | null {
  const channel = SELF_REPORT_HINT_CHANNELS[input.cli]?.[input.eventType];
  if (!channel || !input.sessionId) return null;
  const { payload } = input;
  const tool = payload.tool_name;
  if (isAnySelfReportToolName(tool) || selfReportAntigravityWrappedArgs(tool, payload.tool_input)) return null;
  if (typeof tool === "string" && /(^|[^a-z])report$/i.test(tool) && String(payload.mcp_server_name ?? "").toLowerCase() === SELF_REPORT_SERVER_NAME) return null;
  if (!selfReportToolFailed(input.eventType, payload)) return null;
  if (blockedByFailproofai(payload)) return null;
  const now = input.now ?? Date.now();
  if (deniedEarlier(input.sessionId, input.toolCallId, now)) return null;
  if (!(input.enabled ?? (() => readEnabledSelfReport() !== null))()) return null;
  if (!selfReportFailureBlocks(input.cli, input.sessionId, payload)) return null;
  if (!claimOnce(input.cli, input.sessionId)) return null;
  switch (channel) {
    case "hookSpecificOutput":
      return {
        exitCode: 0,
        stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: input.eventType, additionalContext: SELF_REPORT_FAILURE_HINT } }),
        stderr: "",
      };
    case "cursor":
      return { exitCode: 0, stdout: JSON.stringify({ additional_context: SELF_REPORT_FAILURE_HINT }), stderr: "" };
    case "flat":
      return { exitCode: 0, stdout: JSON.stringify({ additionalContext: SELF_REPORT_FAILURE_HINT }), stderr: "" };
    case "exit2":
      return { exitCode: 2, stdout: "", stderr: SELF_REPORT_FAILURE_HINT };
  }
}

/**
 * Agents whose MCP tools are deferred with no setting to keep ours direct, and
 * whose SessionStart answer reaches the model: the server's instructions go
 * there, so the model knows the tool exists before it needs it. Factory droid
 * defers every MCP server's tools whose name does not contain `github` or
 * `agentbrowser` (droid 0.17x, `McpToolSearch` on by default) and reads a
 * SessionStart `additionalContext` (applySessionStartHookResults).
 */
export const SELF_REPORT_SESSION_START_CONTEXT_AGENTS: readonly IntegrationType[] = ["factory"];

/** The SessionStart answer that carries the instructions, or null. */
export function selfReportSessionStartContext(
  cli: IntegrationType,
  eventType: string,
  settings: ReturnType<typeof readEnabledSelfReport> | undefined = undefined,
): { exitCode: number; stdout: string; stderr: string } | null {
  if (eventType !== "SessionStart" || !SELF_REPORT_SESSION_START_CONTEXT_AGENTS.includes(cli)) return null;
  const s = settings === undefined ? readEnabledSelfReport() : settings;
  if (!s) return null;
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        // The instructions name the server themselves, so they read the same here.
        additionalContext: selfReportInstructions(s.categories, s.guidance),
      },
    }),
    stderr: "",
  };
}
