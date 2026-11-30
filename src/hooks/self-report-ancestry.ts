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

/** Payload key the hook CLI adds: the pid of the agent process above the hook. */
export const SELF_REPORT_AGENT_PID_KEY = "failproofai_report_agent_pid";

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

/** The processes above this one, nearest first (its parent first). Best effort: `[]` on any failure. */
export function selfReportAncestry(depth: number = SELF_REPORT_ANCESTRY_DEPTH): SelfReportProcess[] {
  const out: SelfReportProcess[] = [];
  try {
    if (process.platform === "linux") {
      let pid = process.ppid;
      for (let i = 0; i < depth && pid > 1; i++) {
        // "<pid> (<comm>) <state> <ppid> …"; comm may itself hold ") ".
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const close = stat.lastIndexOf(")");
        out.push({ pid, name: stat.slice(stat.indexOf("(") + 1, close) });
        pid = Number(stat.slice(close + 2).split(" ")[1]) || 0;
      }
    } else if (process.platform === "darwin") {
      const ps = execFileSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8", timeout: 1000 });
      const table = new Map<number, { ppid: number; comm: string }>();
      for (const line of ps.split("\n")) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        if (m) table.set(Number(m[1]), { ppid: Number(m[2]), comm: m[3].trim() });
      }
      let pid = process.ppid;
      for (let i = 0; i < depth && pid > 1; i++) {
        const row = table.get(pid);
        if (!row) break;
        out.push({ pid, name: basename(row.comm) });
        pid = row.ppid;
      }
    }
  } catch {
    // Unreadable /proc, no ps: no ancestry, so no agent pid.
  }
  return out;
}

/** The nearest process above this one that is not a shell or exec wrapper: the agent. */
export function selfReportAgentPid(ancestry: () => SelfReportProcess[] = selfReportAncestry): number | undefined {
  for (const p of ancestry()) {
    if (!isRunner(p.name)) return p.pid > 1 ? p.pid : undefined;
  }
  return undefined;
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

/** A pid in a payload or row field, kept only in its declared shape. */
export function selfReportAgentPidOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 1 ? value : undefined;
}

/**
 * In the hook process: `stdin` with `SELF_REPORT_AGENT_PID_KEY` set to the
 * agent's pid on a Claude Code / Codex report call and on any agent's
 * session-start or prompt event (`canonicalEvent`), else `stdin` unchanged
 * (a value it already carried is replaced or dropped, never trusted). Never
 * throws.
 */
export function selfReportMarkAgentPid(
  cli: string,
  canonicalEvent: string,
  stdin: string,
  agentPid: () => number | undefined = selfReportAgentPid,
): string {
  const sessionEvent = SESSION_EVENTS.includes(canonicalEvent);
  const maybeReport = HOOK_RECORDED.includes(cli) && /failproofai_local/i.test(stdin);
  const carried = stdin.includes(SELF_REPORT_AGENT_PID_KEY);
  if (!sessionEvent && !maybeReport && !carried) return stdin;
  try {
    const parsed = JSON.parse(stdin) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return stdin;
    const { [SELF_REPORT_AGENT_PID_KEY]: dropped, ...rest } = parsed as Record<string, unknown>;
    const stamp = sessionEvent || (maybeReport && isSelfReportToolName(rest.tool_name));
    const pid = stamp ? agentPid() : undefined;
    if (pid !== undefined) return JSON.stringify({ ...rest, [SELF_REPORT_AGENT_PID_KEY]: pid });
    return dropped === undefined ? stdin : JSON.stringify(rest);
  } catch {
    return stdin;
  }
}
