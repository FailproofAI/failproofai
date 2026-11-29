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
import { closeSync, mkdirSync, openSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { failproofaiHome } from "./fp-home";
import { getHookActivityEntriesSince } from "./hook-activity-store";
import { readEnabledSelfReport, selfReportInstructions } from "./self-report";
import { isSelfReportToolName, SELF_REPORT_SERVER_NAME, selfReportAntigravityWrappedArgs } from "./self-report-names";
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
  const dir = join(failproofaiHome(), "cache", "self-report-hints");
  const id = createHash("sha256").update(`${cli}\0${sessionId}`).digest("hex").slice(0, 32);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    closeSync(openSync(join(dir, id), "wx", 0o600));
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
  if (isSelfReportToolName(tool) || selfReportAntigravityWrappedArgs(tool, payload.tool_input)) return null;
  if (typeof tool === "string" && /(^|[^a-z])report$/i.test(tool) && String(payload.mcp_server_name ?? "").toLowerCase() === SELF_REPORT_SERVER_NAME) return null;
  if (!selfReportToolFailed(input.eventType, payload)) return null;
  if (blockedByFailproofai(payload)) return null;
  const now = input.now ?? Date.now();
  if (deniedEarlier(input.sessionId, input.toolCallId, now)) return null;
  if (!(input.enabled ?? (() => readEnabledSelfReport() !== null))()) return null;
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
        // The handshake text says "this server's"; here it arrives outside the
        // server, so name it.
        additionalContext: selfReportInstructions(s.categories, s.guidance).replace(
          "this server's `report` tool",
          `the \`${SELF_REPORT_SERVER_NAME}\` MCP server's \`report\` tool`,
        ),
      },
    }),
    stderr: "",
  };
}
