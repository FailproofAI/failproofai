/**
 * Devin runs Claude Code's hooks as well as its own: it reads the `hooks` in
 * `~/.claude/settings.json` too, so one Devin call to `report` reaches the
 * hook twice, once as `--cli devin` and once as `--cli claude`. Devin's report
 * is written by its MCP server (it is in `SELF_REPORT_SERVER_RECORDS`), while
 * the Claude hook is the recorder for Claude Code, so without this check the
 * one report is filed twice: as devin and as claude.
 *
 * `selfReportClaudeHookFromDevin` says whether a `--cli claude` invocation was
 * really Devin's, so the Claude path can leave the report to Devin's server.
 * Signals, any one of which is enough:
 *
 * - the nearest agent above this process is a `devin` process (Linux reads
 *   `/proc`, macOS asks `ps` once; Windows has no check). A `claude` process
 *   met first wins, so Claude Code started from a Devin shell still records.
 * - the payload carries `tool_provenance`, a field of Devin's Claude-hook
 *   input that Claude Code never sends.
 * - no `transcript_path` (Claude Code sends one on every event; Devin keeps
 *   sessions in SQLite and sends none) together with Devin's `call-<uuid>`
 *   tool call id (Claude Code's ids are `toolu_…`).
 *
 * The process walk has to run in the hook process Devin started, not in the
 * daemon's warm worker (whose parent is the daemon). So the one-shot hook CLI
 * calls `selfReportMarkDevinOrigin` before it forwards the payload, which
 * adds `SELF_REPORT_DEVIN_MARKER` to a Claude-path report call made under
 * Devin; the worker then reads the marker. Only a report call on the Claude
 * path is looked at, so ordinary hook traffic pays nothing.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { isSelfReportToolName } from "./self-report-names";

/** Every spelling of the report tool's name carries the server name. */
const SELF_REPORT_SERVER_NAME_FRAGMENT = /failproofai_local/i;

/** Payload key the hook CLI adds when a Claude-path report call runs under Devin. */
export const SELF_REPORT_DEVIN_MARKER = "failproofai_via_devin";
const SELF_REPORT_DEVIN_CALL_ID_RE = /^call-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SELF_REPORT_ANCESTRY_DEPTH = 8;

/** Names of the processes above this one, nearest first. Best effort: `[]` on any failure. */
export function selfReportParentProcessNames(depth: number = SELF_REPORT_ANCESTRY_DEPTH): string[] {
  const names: string[] = [];
  try {
    if (process.platform === "linux") {
      let pid = process.ppid;
      for (let i = 0; i < depth && pid > 1; i++) {
        // "<pid> (<comm>) <state> <ppid> …"; comm may itself hold ") ".
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const close = stat.lastIndexOf(")");
        names.push(stat.slice(stat.indexOf("(") + 1, close));
        pid = Number(stat.slice(close + 2).split(" ")[1]);
      }
    } else if (process.platform === "darwin") {
      const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8", timeout: 1000 });
      const table = new Map<number, { ppid: number; comm: string }>();
      for (const line of out.split("\n")) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        if (m) table.set(Number(m[1]), { ppid: Number(m[2]), comm: m[3].trim() });
      }
      let pid = process.ppid;
      for (let i = 0; i < depth && pid > 1; i++) {
        const row = table.get(pid);
        if (!row) break;
        names.push(basename(row.comm));
        pid = row.ppid;
      }
    }
  } catch {
    // Unreadable /proc, no ps: no ancestry signal.
  }
  return names;
}

/** Whether the nearest agent process above this one is Devin (a `claude` met first says no). */
export function selfReportAncestryIsDevin(names: readonly string[]): boolean {
  for (const raw of names) {
    const name = basename(raw).toLowerCase();
    if (name === "claude") return false;
    if (name === "devin") return true;
  }
  return false;
}

/** Whether a `--cli claude` hook payload was sent by Devin rather than Claude Code. */
export function selfReportClaudeHookFromDevin(
  parsed: Record<string, unknown>,
  ancestry: () => readonly string[] = selfReportParentProcessNames,
): boolean {
  if (parsed[SELF_REPORT_DEVIN_MARKER] === true || "tool_provenance" in parsed) return true;
  const id = parsed.tool_use_id ?? parsed.tool_call_id;
  if (typeof parsed.transcript_path !== "string" && typeof id === "string" && SELF_REPORT_DEVIN_CALL_ID_RE.test(id)) {
    return true;
  }
  return selfReportAncestryIsDevin(ancestry());
}

/**
 * In the hook process: return `stdin` with `SELF_REPORT_DEVIN_MARKER` set when
 * this is a `--cli claude` report call and Devin is the agent above us, else
 * `stdin` unchanged. Never throws.
 */
export function selfReportMarkDevinOrigin(
  cli: string,
  stdin: string,
  ancestry: () => readonly string[] = selfReportParentProcessNames,
): string {
  if (cli !== "claude" || !SELF_REPORT_SERVER_NAME_FRAGMENT.test(stdin)) return stdin;
  try {
    const parsed = JSON.parse(stdin) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return stdin;
    const rec = parsed as Record<string, unknown>;
    if (!isSelfReportToolName(rec.tool_name, "claude") || !selfReportAncestryIsDevin(ancestry())) return stdin;
    return JSON.stringify({ ...rec, [SELF_REPORT_DEVIN_MARKER]: true });
  } catch {
    return stdin;
  }
}
