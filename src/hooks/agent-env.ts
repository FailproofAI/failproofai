/**
 * The agent's own config-locating environment, carried to wherever a hook is
 * evaluated (bot review of #1105).
 *
 * The Self Reports exemption skips every policy only while the
 * `failproofai_local` registration the agent would use is failproofai's own
 * (`selfReportRegistrationOwned`) and nothing else it reads could carry the
 * same tool name (`selfReportNameCollides`). Where those files are depends on
 * the AGENT's environment: CODEX_HOME, CLAUDE_CONFIG_DIR, HOME, … On a
 * daemon-configured machine the hook is evaluated in the daemon's warm
 * worker, whose environment is the service's, so a foreign server registered
 * under an agent's own CODEX_HOME was judged by the daemon's genuine one and
 * exempted.
 *
 * So the hook CLI, running in the process the agent started, puts those
 * variables in the stdin payload as `AGENT_ENV_KEY`, like `AGENT_PATH_KEY`
 * (agent-path.ts; crates/PROTOCOL.md): the daemon relays stdin untouched, a
 * value the agent's payload carried is replaced or dropped, never trusted,
 * and only a payload that could be a report call (it names
 * `failproofai_local`) is touched. The worker evaluates the exemption under
 * exactly that environment, and with none (an older client, a raw socket
 * request, a value past the bound) the exemption is refused: the policies
 * decide. The Hermes and OpenClaw plugins call the daemon directly and send
 * no payload key; their profile comes from the request's `agentSettingsPath`.
 */

/** Payload key the hook CLI sets to the variables below. */
export const AGENT_ENV_KEY = "failproofai_agent_env";

/** Every variable that moves an agent config the exemption reads. */
export const AGENT_ENV_VARS: readonly string[] = [
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "XDG_CONFIG_HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "COPILOT_HOME",
  "PI_CODING_AGENT_DIR",
  "HERMES_HOME",
  "OPENCLAW_STATE_DIR",
  "OPENCLAW_HOME",
  "OPENCLAW_CONFIG_PATH",
  "OPENCLAW_PROFILE",
  "GOOSE_PATH_ROOT",
  "OPENCODE_CONFIG",
];

/** Longest value carried; with a longer one nothing is carried (no exemption). */
export const AGENT_ENV_VALUE_MAX = 4096;

/** Every spelling of the report tool, and the server-named calls, contain this. */
const MAYBE_REPORT_RE = /failproofai_local/i;

/** The set variables among `AGENT_ENV_VARS`, or undefined when one is past the bound. */
function pick(env: Record<string, string | undefined>): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const name of AGENT_ENV_VARS) {
    const v = env[name];
    if (v === undefined || v === "") continue;
    if (typeof v !== "string" || v.length > AGENT_ENV_VALUE_MAX) return undefined;
    out[name] = v;
  }
  return out;
}

/**
 * In the hook process: `stdin` with `AGENT_ENV_KEY` set to this process's
 * config-locating variables when the payload could be a report call, and
 * with any value it already carried removed otherwise. Never throws; an
 * unparseable payload is returned as it was.
 */
export function markAgentEnv(stdin: string, env: Record<string, string | undefined> = process.env): string {
  const maybeReport = MAYBE_REPORT_RE.test(stdin);
  const carried = stdin.includes(AGENT_ENV_KEY);
  if (!maybeReport && !carried) return stdin;
  try {
    const parsed = JSON.parse(stdin) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return stdin;
    const { [AGENT_ENV_KEY]: dropped, ...rest } = parsed as Record<string, unknown>;
    const picked = maybeReport ? pick(env) : undefined;
    if (picked) return JSON.stringify({ ...rest, [AGENT_ENV_KEY]: picked });
    return dropped === undefined ? stdin : JSON.stringify(rest);
  } catch {
    return stdin;
  }
}

/** The agent environment a payload carries (only known variables, bounded), or undefined. */
export function agentEnvOf(payload: unknown): Record<string, string> | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const v = (payload as Record<string, unknown>)[AGENT_ENV_KEY];
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!AGENT_ENV_VARS.includes(k) || typeof x !== "string" || x === "" || x.length > AGENT_ENV_VALUE_MAX) return undefined;
    out[k] = x;
  }
  return out;
}

/**
 * Run `fn` with every `AGENT_ENV_VARS` variable set exactly as in `env` (one
 * absent from it is unset), then put the process's own back. `fn` must be
 * synchronous: nothing else in the process may run while the variables are
 * swapped (the worker evaluates other requests between awaits).
 */
export function withAgentEnv<T>(env: Record<string, string>, fn: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const name of AGENT_ENV_VARS) {
    saved.set(name, process.env[name]);
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  }
  try {
    const out = fn();
    if (out instanceof Promise) throw new Error("withAgentEnv needs a synchronous function");
    return out;
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
