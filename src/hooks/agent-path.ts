/**
 * The agent's own PATH, carried to wherever a hook is evaluated (review
 * finding F17).
 *
 * `block-failproofai-commands` treats a quoted argument of `grep`/`rg`/`jq`
 * (and a heredoc fed to `cat`/`tee`) as data only when the command word is
 * the standard tool, which for a bare name means: where the AGENT's PATH finds
 * it. On a daemon-configured machine the policy runs in the daemon's warm
 * worker, whose PATH is the service's, not the agent's; a shadow `grep` early
 * on the agent's PATH was judged by the daemon's PATH and ran its argument.
 *
 * So the hook CLI, running in the process the agent started, puts its own
 * PATH in the stdin payload as `AGENT_PATH_KEY` before it forwards or
 * evaluates it (crates/PROTOCOL.md: the daemon relays stdin untouched, so an
 * older daemon carries it too, and an older client simply sends none). The
 * guard reads it from the payload only; with none (an older client, the
 * Hermes/OpenClaw plugins that talk to the daemon directly, a PATH past the
 * bound) a bare name is not known to be the standard tool and nothing is
 * exempt. Only a payload that could reach that exemption is touched, and a
 * value already in the payload is replaced or dropped, never trusted.
 */

/** Payload key the hook CLI sets to its own PATH. */
export const AGENT_PATH_KEY = "failproofai_agent_path";

/** Longest PATH carried; a longer one is dropped (no exemption). */
export const AGENT_PATH_MAX = 16_384;

/** Command words whose exemption depends on PATH (see builtin-policies.ts). */
const PATH_SENSITIVE_RE = /(?:e|f)?grep|\brg\b|\bjq\b|\bcat\b|\btee\b/;

/**
 * The commands the settings walk reads as reads or mentions of an agent's
 * settings file (`block-failproofai-commands`): each is exempt only as the
 * real tool the agent's PATH finds (#1105 bot review), so a payload that
 * names one beside an agent settings word carries the PATH too. A test keeps
 * this list equal to the walk's own (`SETTINGS_WALK_PATH_HEADS`).
 */
export const SETTINGS_READER_WORDS: readonly string[] = [
  "cat", "bat", "less", "more", "head", "tail", "nl", "strings", "xxd", "od", "jq", "yq", "diff", "cmp", "wc",
  "sort", "uniq", "column", "awk", "cut", "tr", "tac", "rev", "fold", "fmt", "expand", "unexpand", "paste",
  "comm", "join", "ls", "dir", "tree", "stat", "file", "du", "df", "readlink", "realpath", "basename",
  "dirname", "find", "grep", "egrep", "fgrep", "rg", "ag", "ack", "md5sum", "sha1sum", "sha256sum", "shasum",
  "cksum", "cp", "rsync", "install", "tee", "sed", "git", "gh", "glab", "curl", "code", "open", "mkdir", "touch",
  // Builtins as well, for a runner (`env echo`) that finds them on PATH.
  "echo", "printf", "test", "true", "false", "pwd",
];
const SETTINGS_READER_RE = new RegExp(`(?<![\\w.-])(?:${SETTINGS_READER_WORDS.join("|")})(?![\\w.-])`);
/** Text every agent settings path or directory contains (agent-settings-guard.ts's hint). */
const SETTINGS_WORD_RE =
  /claude|codex|cursor|copilot|github|opencode|\.pi\b|gemini|agents|factory|devin|goose|hermes|openclaw|vscode|settings|hooks|config|plugins|extensions/i;

/** Whether the guard's answer for this payload may depend on the agent's PATH. */
function pathSensitive(stdin: string): boolean {
  return PATH_SENSITIVE_RE.test(stdin) || (SETTINGS_WORD_RE.test(stdin) && SETTINGS_READER_RE.test(stdin));
}

/**
 * In the hook process: `stdin` with `AGENT_PATH_KEY` set to `path` when the
 * payload mentions a PATH-sensitive command word, and with any value it
 * already carried removed otherwise. Never throws; an unparseable payload is
 * returned as it was.
 */
export function markAgentPath(stdin: string, path: string | undefined = process.env.PATH): string {
  const sensitive = pathSensitive(stdin);
  const carried = stdin.includes(AGENT_PATH_KEY);
  if (!sensitive && !carried) return stdin;
  try {
    const parsed = JSON.parse(stdin) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return stdin;
    const { [AGENT_PATH_KEY]: _dropped, ...rest } = parsed as Record<string, unknown>;
    if (sensitive && typeof path === "string" && path.length > 0 && path.length <= AGENT_PATH_MAX) {
      return JSON.stringify({ ...rest, [AGENT_PATH_KEY]: path });
    }
    return _dropped === undefined ? stdin : JSON.stringify(rest);
  } catch {
    return stdin;
  }
}

/** The agent PATH a payload carries, or undefined. */
export function agentPathOf(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const v = (payload as Record<string, unknown>)[AGENT_PATH_KEY];
  return typeof v === "string" && v.length > 0 && v.length <= AGENT_PATH_MAX ? v : undefined;
}
