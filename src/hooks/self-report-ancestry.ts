/**
 * Which agent process a hook event or a stdio report came from, so the stdio
 * server can tell its own agent's hook rows and session from another's
 * (review finding F14).
 *
 * The hook process and the stdio MCP server are both started by the agent:
 * the hook through the agent's hook runner (often a shell, sometimes `npx`),
 * the server as the agent's child. Each side names its agent as the NEAREST
 * process above it that is not such a runner (`selfReportAgentPid`), and the
 * two match only when that is the same pid, exactly. An ancestor further up
 * is never enough: an agent B started inside agent A (A's shell tool running
 * `claude -p …` in the same directory) has A above it too, and B's hook rows
 * and reports are B's, not A's.
 *
 * The hook side has to read its ancestry in the hook process the agent
 * started, not in the daemon's warm worker (whose parent is the daemon): the
 * hook CLI adds `SELF_REPORT_AGENT_PID_KEY` to the payload before it forwards
 * or evaluates it, and the handler copies it onto the activity row as
 * `agentPid`. It is added to a Claude Code / Codex report call (the stdio
 * server's dedup) and to every agent's session-start and prompt events (the
 * server's session attribution), so ordinary tool traffic pays nothing.
 * Anything unreadable gives no pid, and a row with no pid never vouches for a
 * call: the server records rather than suppresses.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { isSelfReportToolName } from "./self-report-names";
import { readEnabledSelfReport } from "./self-report";

/** Payload key the hook CLI adds: the pid of the agent process above the hook. */
export const SELF_REPORT_AGENT_PID_KEY = "failproofai_report_agent_pid";

/**
 * The earlier form of the stamp: a pid list a worker of the previous build
 * copies onto a report row as `selfReportAgentPids`. The client writes BOTH,
 * the list holding just the agent pid, because after `npm i -g` the daemon's
 * warm worker keeps running the previous build until the daemon restarts, and
 * a row it wrote without a stamp made the new stdio server record the report
 * a second time.
 */
export const SELF_REPORT_AGENT_PIDS_KEY_V1 = "failproofai_report_agent_pids";

/** How many processes above this one are looked at. */
export const SELF_REPORT_ANCESTRY_DEPTH = 8;

/** Agents whose hook records the report and whose stdio server must recognise that row. */
const HOOK_RECORDED: readonly string[] = ["claude", "codex"];

/** Canonical events that stamp the agent pid on every agent: they name the session. */
const SESSION_EVENTS: readonly string[] = ["SessionStart", "UserPromptSubmit"];

/**
 * Processes that run something on an agent's behalf and are not the agent:
 * shells and the usual exec wrappers. `npm exec`/`npx` (a project-scope hook
 * is `npx -y failproofai --hook …`) show as `npm…`/`npx…` once npm sets its
 * process title.
 */
const RUNNER_NAMES: ReadonlySet<string> = new Set([
  "sh", "bash", "zsh", "dash", "ash", "ksh", "mksh", "fish", "csh", "tcsh",
  "env", "timeout", "nice", "nohup", "setsid", "stdbuf", "xargs",
  "npx", "npm", "pnpm", "pnpx", "yarn", "bunx",
]);

function isRunner(name: string): boolean {
  const n = basename(name).toLowerCase().replace(/^-/, ""); // a login shell's `-bash`
  return RUNNER_NAMES.has(n) || /^(?:npm|npx)[\s-]/.test(n);
}

export interface SelfReportProcess {
  pid: number;
  name: string;
}

/**
 * The processes above this one, nearest first (its parent first), up to
 * `depth`, stopping after the first one `until` accepts. Best effort: `[]` on
 * any failure.
 *
 * Linux reads `/proc/<pid>/stat`. macOS asks `ps` for one process per level
 * (`ps -o pid=,ppid=,comm= -p <pid>`), not the whole table (`ps -A`): the
 * agent is normally one or two levels up, so with `until` that is one or two
 * small lookups instead of listing every process on the machine.
 */
export function selfReportAncestry(
  depth: number = SELF_REPORT_ANCESTRY_DEPTH,
  until?: (p: SelfReportProcess) => boolean,
): SelfReportProcess[] {
  const out: SelfReportProcess[] = [];
  try {
    if (process.platform === "linux") {
      let pid = process.ppid;
      for (let i = 0; i < depth && pid > 1; i++) {
        // "<pid> (<comm>) <state> <ppid> …"; comm may itself hold ") ".
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const close = stat.lastIndexOf(")");
        const p = { pid, name: stat.slice(stat.indexOf("(") + 1, close) };
        out.push(p);
        if (until?.(p)) break;
        pid = Number(stat.slice(close + 2).split(" ")[1]) || 0;
      }
    } else if (process.platform === "darwin") {
      let pid = process.ppid;
      for (let i = 0; i < depth && pid > 1; i++) {
        const ps = execFileSync("/bin/ps", ["-o", "pid=,ppid=,comm=", "-p", String(pid)], { encoding: "utf8", timeout: 1000 });
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/m.exec(ps);
        if (!m || Number(m[1]) !== pid) break;
        const p = { pid, name: basename(m[3].trim()) };
        out.push(p);
        if (until?.(p)) break;
        pid = Number(m[2]);
      }
    }
  } catch {
    // Unreadable /proc, no ps: no more ancestry (what was read is kept).
  }
  return out;
}

/** The nearest process above this one that is not a shell or exec wrapper: the agent. */
export function selfReportAgentPid(
  ancestry: () => SelfReportProcess[] = () => selfReportAncestry(SELF_REPORT_ANCESTRY_DEPTH, (p) => !isRunner(p.name)),
): number | undefined {
  for (const p of ancestry()) {
    if (!isRunner(p.name)) return p.pid > 1 ? p.pid : undefined;
  }
  return undefined;
}

/** Whether Self Reports is on now; an unreadable setting counts as off. */
function selfReportStampWanted(): boolean {
  try {
    return readEnabledSelfReport() !== null;
  } catch {
    return false;
  }
}

let serverAgentPid: { value: number | undefined } | null = null;

/**
 * This stdio server's agent: the nearest process above it that is not a shell
 * or exec wrapper (normally its parent). Read once per server process.
 */
export function selfReportServerAgentPid(): number | undefined {
  if (!serverAgentPid) serverAgentPid = { value: selfReportAgentPid() };
  return serverAgentPid.value;
}

/**
 * The agent pid a hook-activity row was stamped with, in either form: this
 * build's `agentPid`, or `selfReportAgentPids` (a list, nearest process
 * first) from a worker of the previous build. Only the list's FIRST pid
 * counts: the client stamps `[pid]`, and a longer list from an older client
 * names the agent only there when the hook ran with no shell between; any
 * later entry may be an outer agent, and taking it would suppress a report
 * that is not its own. With neither, undefined: the server records.
 */
export function selfReportRowAgentPid(row: Record<string, unknown>): number | undefined {
  const pid = selfReportAgentPidOf(row.agentPid);
  if (pid !== undefined) return pid;
  const list = row.selfReportAgentPids;
  return Array.isArray(list) ? selfReportAgentPidOf(list[0]) : undefined;
}

/** A pid in a payload or row field, kept only in its declared shape. */
export function selfReportAgentPidOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 1 ? value : undefined;
}

/**
 * In the hook process: `stdin` with `SELF_REPORT_AGENT_PID_KEY` set to the
 * agent's pid on a Claude Code / Codex report call and on any agent's
 * session-start or prompt event (`canonicalEvent`), else `stdin` unchanged
 * (a value it already carried is replaced or dropped, never trusted). Only
 * while Self Reports is on (`enabled`, by default the effective settings
 * file): off, nothing is looked up. Never throws.
 */
export function selfReportMarkAgentPid(
  cli: string,
  canonicalEvent: string,
  stdin: string,
  agentPid: () => number | undefined = selfReportAgentPid,
  enabled: () => boolean = selfReportStampWanted,
): string {
  const sessionEvent = SESSION_EVENTS.includes(canonicalEvent);
  const maybeReport = HOOK_RECORDED.includes(cli) && /failproofai_local/i.test(stdin);
  const carried = stdin.includes(SELF_REPORT_AGENT_PID_KEY); // also matches the V1 key, which it prefixes
  if (!sessionEvent && !maybeReport && !carried) return stdin;
  try {
    const parsed = JSON.parse(stdin) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return stdin;
    const { [SELF_REPORT_AGENT_PID_KEY]: dropped, [SELF_REPORT_AGENT_PIDS_KEY_V1]: droppedV1, ...rest } = parsed as Record<string, unknown>;
    // Only while Self Reports is on: nothing reads the stamp otherwise, and on
    // macOS the lookup runs `ps` on every session start and prompt.
    const stamp = (sessionEvent || (maybeReport && isSelfReportToolName(rest.tool_name, cli))) && enabled();
    const pid = stamp ? agentPid() : undefined;
    if (pid !== undefined) return JSON.stringify({ ...rest, [SELF_REPORT_AGENT_PID_KEY]: pid, [SELF_REPORT_AGENT_PIDS_KEY_V1]: [pid] });
    return dropped === undefined && droppedV1 === undefined ? stdin : JSON.stringify(rest);
  } catch {
    return stdin;
  }
}
