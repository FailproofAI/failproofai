/**
 * Which agent process a report call came from, so the stdio server can tell
 * its own call's hook row from another session's (review finding F14).
 *
 * The hook process and the stdio MCP server are both started by the agent:
 * the hook through the agent's hook runner (often a shell), the server as the
 * agent's direct child. So the server's parent is one of the hook's
 * ancestors exactly when the two belong to the same agent process. Another
 * session in the same directory is another agent process, with another pid.
 *
 * The hook side has to read its ancestry in the hook process the agent
 * started, not in the daemon's warm worker (whose parent is the daemon): the
 * hook CLI adds `SELF_REPORT_AGENT_PIDS_KEY` to a Claude Code or Codex report
 * call before it forwards or evaluates the payload, and the handler copies it
 * onto the activity row. Only a report call is looked at, so ordinary hook
 * traffic pays nothing. Anything unreadable gives no pids, and a row with no
 * pids never vouches for a call: the server records rather than suppresses.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isSelfReportToolName } from "./self-report-names";

/** Payload key the hook CLI adds to a Claude Code / Codex report call: its ancestor pids. */
export const SELF_REPORT_AGENT_PIDS_KEY = "failproofai_report_agent_pids";

/** How many processes above the hook are kept (hook runner shells, wrappers, the agent). */
export const SELF_REPORT_AGENT_PIDS_DEPTH = 8;

/** Agents whose hook records the report and whose stdio server must recognise that row. */
const HOOK_RECORDED: readonly string[] = ["claude", "codex"];

/** The pid of `pid`'s parent, or 0. */
function parentOf(pid: number, table: Map<number, number> | null): number {
  if (table) return table.get(pid) ?? 0;
  // "<pid> (<comm>) <state> <ppid> …"; comm may itself hold ") ".
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) || 0;
}

/** Pids above this process, nearest first (its parent first). Best effort: `[]` on any failure. */
export function selfReportAncestorPids(depth: number = SELF_REPORT_AGENT_PIDS_DEPTH): number[] {
  const out: number[] = [];
  try {
    let table: Map<number, number> | null = null;
    if (process.platform === "darwin") {
      table = new Map();
      const ps = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 1000 });
      for (const line of ps.split("\n")) {
        const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
        if (m) table.set(Number(m[1]), Number(m[2]));
      }
    } else if (process.platform !== "linux") {
      return [];
    }
    let pid = process.ppid;
    for (let i = 0; i < depth && pid > 1; i++) {
      out.push(pid);
      pid = parentOf(pid, table);
    }
  } catch {
    // Unreadable /proc, no ps: no ancestry, so no row will vouch for a call.
  }
  return out;
}

/** The pids in a payload or row field, kept only in their declared shape. */
export function selfReportAgentPids(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const pids = value
    .filter((p): p is number => typeof p === "number" && Number.isSafeInteger(p) && p > 1)
    .slice(0, SELF_REPORT_AGENT_PIDS_DEPTH);
  return pids.length > 0 ? pids : undefined;
}

/**
 * In the hook process: return `stdin` with `SELF_REPORT_AGENT_PIDS_KEY` set
 * when this is a Claude Code or Codex report call, else `stdin` unchanged.
 * Never throws.
 */
export function selfReportMarkAgentPids(
  cli: string,
  stdin: string,
  ancestry: () => number[] = selfReportAncestorPids,
): string {
  if (!HOOK_RECORDED.includes(cli) || !/failproofai_local/i.test(stdin)) return stdin;
  try {
    const parsed = JSON.parse(stdin) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return stdin;
    const rec = parsed as Record<string, unknown>;
    if (!isSelfReportToolName(rec.tool_name)) return stdin;
    const pids = ancestry();
    if (pids.length === 0) {
      const { [SELF_REPORT_AGENT_PIDS_KEY]: _drop, ...rest } = rec;
      return _drop === undefined ? stdin : JSON.stringify(rest);
    }
    return JSON.stringify({ ...rec, [SELF_REPORT_AGENT_PIDS_KEY]: pids });
  } catch {
    return stdin;
  }
}
