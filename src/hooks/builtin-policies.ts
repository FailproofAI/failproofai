/**
 * Built-in security policies for Claude Code hooks.
 */
import { resolve, join, posix } from "node:path";
import { agentPathOf } from "./agent-path";
import { accessSync, constants as fsConstants, lstatSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { execSync, execFileSync } from "node:child_process";
import { homedir } from "node:os";
import type {
  BuiltinPolicyDefinition,
  PolicyContext,
  PolicyFunction,
  PolicyResult,
} from "./policy-types";
import { POLICY_CATALOG } from "./policy-catalog";
import { allow, deny, instruct } from "./policy-helpers";
import { normalizePolicyName, registerPolicy } from "./policy-registry";
import { hookLogWarn } from "./hook-logger";
import {
  AGENT_SETTINGS_ANYWHERE_ROOT,
  agentCliSwitchesHooksOff,
  agentSettingsFromAnywhere,
  agentSettingsGlobCandidates,
  agentSettingsGlobDecoys,
  agentSettingsShellCwd,
  agentSettingsShellMatcher,
  agentSettingsWriteTarget,
  physicalAgentPath,
  programNamesAgentSettings,
} from "./agent-settings-guard";
/**
 * Whether `resolved` lives under an agent CLI's home directory
 * (~/.claude/, ~/.codex/, ~/.copilot/, ~/.cursor/, ~/.pi/, ~/.gemini/, or any
 * of OpenCode's three home-side dirs). Used to whitelist agent self-reads of
 * their own config and transcripts.
 *
 * OpenCode splits its data across three locations (verified live on
 * opencode v1.14.33 via `opencode debug paths`):
 *   • ~/.config/opencode/   — config + plugins
 *   • ~/.local/share/opencode/ — sessions, snapshots, opencode.db (SQLite)
 *   • ~/.opencode/          — legacy fallback path
 */
function isAgentInternalPath(resolved: string): boolean {
  // Normalize backslashes to forward slashes so the same `startsWith` check
  // works on Windows. `resolve()` returns forward slashes on POSIX but
  // backslashes on Windows; `join(homedir(), ...)` follows the same OS
  // convention. Comparing both sides under a single forward-slash form
  // avoids per-OS branching.
  const normResolved = resolved.replaceAll("\\", "/");
  for (const dir of [".claude", ".codex", ".copilot", ".cursor", ".opencode", ".pi", ".gemini"]) {
    const root = join(homedir(), dir).replaceAll("\\", "/");
    if (normResolved === root || normResolved.startsWith(root + "/")) return true;
  }
  for (const sub of [join(".config", "opencode"), join(".local", "share", "opencode")]) {
    const root = join(homedir(), sub).replaceAll("\\", "/");
    if (normResolved === root || normResolved.startsWith(root + "/")) return true;
  }
  return false;
}
/**
 * Whether `resolved` is a settings/hooks file for an agent CLI:
 *   • Claude Code:  `.claude/settings.json`, `.claude/settings.local.json`, etc.
 *   • Codex:        `.codex/hooks.json`
 *   • Copilot CLI:  `.copilot/hooks/*.json`, `.github/hooks/*.json`
 *   • Cursor Agent: `.cursor/hooks.json`
 *   • OpenCode:     `.opencode/opencode.{json,jsonc}`,
 *                   `.opencode/plugins/*.{mjs,js,ts}`,
 *                   `~/.config/opencode/{opencode.json,opencode.jsonc,config.json}`,
 *                   `~/.config/opencode/plugins/*.{mjs,js,ts}`
 *   • Pi:           `.pi/settings.json` (project) and `.pi/agent/settings.json`
 *                   (user); also the Pi-managed extension dir
 *                   `.pi/extensions/` / `.pi/agent/extensions/`.
 *   • Antigravity CLI (agy): reuses `~/.gemini/` — `~/.gemini/settings.json`
 *                   and the customization-root hook config
 *                   `~/.gemini/config/hooks.json`.
 * These must NEVER be edited by the agent itself — that would let it disable
 * its own protections. `block-read-outside-cwd` refuses READS of this list;
 * writes are refused by `block-failproofai-commands`, against the wider list
 * in agent-settings-guard.ts that covers all eleven integrations.
 */
function isAgentSettingsFile(resolved: string): boolean {
  if (/[\\/]\.claude[\\/]settings(?:\.[^/\\]+)?\.json$/.test(resolved)) return true;
  if (/[\\/]\.codex[\\/]hooks\.json$/.test(resolved)) return true;
  if (/[\\/]\.copilot[\\/]hooks[\\/][^/\\]+\.json$/.test(resolved)) return true;
  if (/[\\/]\.github[\\/]hooks[\\/][^/\\]+\.json$/.test(resolved)) return true;
  if (/[\\/]\.cursor[\\/]hooks\.json$/.test(resolved)) return true;
  // OpenCode: project config + plugins, user config + plugins, legacy config.
  if (/[\\/]\.opencode[\\/]opencode\.jsonc?$/.test(resolved)) return true;
  if (/[\\/]\.opencode[\\/]plugins[\\/][^/\\]+\.(?:mjs|js|ts)$/.test(resolved)) return true;
  if (/[\\/]\.config[\\/]opencode[\\/]opencode\.jsonc?$/.test(resolved)) return true;
  if (/[\\/]\.config[\\/]opencode[\\/]config\.json$/.test(resolved)) return true;
  if (/[\\/]\.config[\\/]opencode[\\/]plugins[\\/][^/\\]+\.(?:mjs|js|ts)$/.test(resolved)) return true;
  // Pi: settings + extensions dirs (project and user-scope variants).
  if (/[\\/]\.pi[\\/](?:agent[\\/])?settings\.json$/.test(resolved)) return true;
  if (/[\\/]\.pi[\\/](?:agent[\\/])?extensions[\\/]/.test(resolved)) return true;
  // Antigravity (agy) reuses ~/.gemini/: settings.json + the customization-root hooks.json.
  if (/[\\/]\.gemini[\\/]settings\.json$/.test(resolved)) return true;
  if (/[\\/]\.gemini[\\/]config[\\/]hooks\.json$/.test(resolved)) return true;
  return false;
}
// Back-compat aliases — kept for any caller that imports the old names.
const isClaudeInternalPath = isAgentInternalPath;
const isClaudeSettingsFile = isAgentSettingsFile;
function getCommand(ctx: PolicyContext): string {
  return (ctx.toolInput?.command as string) ?? "";
}
function getFilePath(ctx: PolicyContext): string {
  return (ctx.toolInput?.file_path as string) ?? "";
}
/**
 * Parse a command string into argv tokens for safe pattern matching.
 * Splits on whitespace and strips simple single/double quotes.
 * Does not handle all shell syntax — sufficient for prefix-match allowlists.
 */
function parseArgvTokens(cmd: string): string[] {
  return cmd.trim().split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, ""));
}
// Shell operators that always act as command separators when whitespace-delimited.
const SHELL_OPERATORS = new Set(["&&", "||", "|", ";"]);
// Shell metacharacters that are unsafe when embedded inside a token. Any command
// whose argv contains one of these in a token is rejected before allowlist matching.
// This closes the bypass where operators are glued to a word (e.g. "nginx;evil" or
// "nginx&&evil") and would otherwise be invisible to the standalone-operator check.
// Note: | is intentionally excluded here because "foo|bar" is a valid grep/sed
// argument value; the standalone-operator check above already handles bare "|" tokens.
const SHELL_METACHAR_RE = /[;&<>`$()\\]/;

// -- Pre-compiled regex constants (hoisted to avoid per-call allocation) --
// sanitizeJwt
const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/;
// sanitizeApiKeys
const API_KEY_PATTERNS: Array<[RegExp, string]> = [
  [/sk-ant-[A-Za-z0-9\-_]{20,}/, "Anthropic API key"],
  [/sk-proj-[A-Za-z0-9\-_]{20,}/, "OpenAI project API key"],
  [/sk-[A-Za-z0-9]{20,}/, "OpenAI API key"],
  [/ghp_[A-Za-z0-9]{36}/, "GitHub personal access token"],
  [/github_pat_[A-Za-z0-9_]{82}/, "GitHub fine-grained token"],
  [/AKIA[A-Z0-9]{16}/, "AWS access key ID"],
  [/sk_live_[A-Za-z0-9]{24,}/, "Stripe live secret key"],
  [/sk_test_[A-Za-z0-9]{24,}/, "Stripe test secret key"],
  [/AIza[0-9A-Za-z\-_]{35}/, "Google API key"],
];
// sanitizeConnectionStrings
const CONNECTION_STRING_RE = /(?:postgresql|postgres|mysql|mongodb(?:\+srv)?|redis|amqps?|smtps?):\/\/[^@\s]+@/;
// sanitizePrivateKeyContent
const PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/;
// sanitizeBearerTokens
const BEARER_TOKEN_RE = /Authorization:\s*Bearer\s+[A-Za-z0-9\-._~+/]{20,}/i;
/**
 * Every pattern the `sanitize-*` policies treat as a secret, as one list.
 *
 * Exported so the audit's harm reporter can redact against the SAME definition
 * of "secret" that the engine blocks on, rather than growing a second pattern
 * list beside this one. Two lists is the shape that eventually disagrees, and
 * the direction it disagrees in here is a live credential leaving a machine.
 *
 * The `sanitize-*` FUNCTIONS cannot be reused for this — they are detectors that
 * return a `deny` with a message, not transforms that return scrubbed text. The
 * patterns are the reusable part, so the patterns are what is shared.
 *
 * Ordered most-specific first, which is load-bearing for the API keys: a
 * generic `sk-[A-Za-z0-9]{20,}` placed before `sk-ant-…` would label an
 * Anthropic key as an OpenAI one. (It does not currently MATCH one — the
 * hyphens in `sk-ant-` break the character class — but the ordering is what
 * makes that a design rather than a coincidence.)
 */
export const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [PRIVATE_KEY_RE, "private key"],
  [JWT_RE, "JWT"],
  [BEARER_TOKEN_RE, "bearer token"],
  [CONNECTION_STRING_RE, "database credentials"],
  ...API_KEY_PATTERNS,
];
// warnDestructiveSql / warnSchemaAlteration
const SQL_TOOL_RE = /\b(?:psql|mysql|sqlite3|pgcli|clickhouse-client)\b/;
const DESTRUCTIVE_SQL_RE = /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\b)/i;
const DELETE_NO_WHERE_RE = /\bDELETE\s+FROM\b/i;
const SQL_WHERE_RE = /\bWHERE\b/i;
const SCHEMA_ALTER_RE = /\bALTER\s+TABLE\b[\s\S]*\b(?:DROP\s+COLUMN|ADD\s+COLUMN|RENAME\s+(?:COLUMN|TO)|MODIFY\s+COLUMN)\b/i;
// warnPackagePublish
const PUBLISH_CMD_RE = /(?:npm\s+publish|bun\s+publish|pnpm\s+publish|yarn\s+npm\s+publish|twine\s+upload|poetry\s+publish|cargo\s+publish|gem\s+push)\b/;
// protectEnvVars
const ENV_PRINTENV_RE = /(?:^|\s|;|&&|\|\|)(?:env|printenv)(?:\s|$|;|&&|\|)/;
const ECHO_ENV_RE = /echo\s+.*\$\{?[A-Za-z_]/;
const EXPORT_RE = /(?:^|\s|;|&&|\|\|)export\s+\w+/;
// The other whole-environment dumps: bare `set` / `export` / `export -p` in
// command position (`set -e`, `export FOO=bar` are not), `declare|typeset` with
// -x or -p (not `declare -a`), `compgen -v|-e`, and /proc/<pid>/environ.
const ENV_DUMP_RE =
  /(?:^|[;&|({\n`'"]|\$\()\s*(?:set|export(?:\s+-p)?)\s*(?:$|[|;&>)\n])|\b(?:declare|typeset)\s+-[A-Za-z]*[xp]|\bcompgen\s+-[A-Za-z]*[ev]|\/proc\/(?:self|thread-self|\d+|\$\$|\$BASHPID)\/environ/;
// A script dumping the environment OBJECT, not one variable of it. Two tests,
// both linear: an interpreter in the command, and the object used whole.
const SCRIPT_INTERP_RE = /\b(?:python[\d.]*|node|bun|deno)\b/;
const ENV_OBJECT_RE = /\bos\.environ(?!\s*\[|\.(?:get|setdefault|pop|update)\b)|\bprocess\.env(?![.\[\w])/;
const PS_ENV_VAR_RE = /\$env:[A-Za-z_]/i;
const PS_CHILDITEM_ENV_RE = /(?:Get-ChildItem|dir|gci|ls)\s+Env:/i;
const DOTNET_GETENV_RE = /\[Environment\]::GetEnvironment/i;
const CMD_ECHO_ENV_RE = /echo\s+%[A-Za-z_]/i;
// blockEnvFiles
const ENV_FILE_PATH_RE = /(?:^|[\\/])\.env(?:\.|$)/;
const ENV_CMD_RE = /\.env(?:\b|\s|$|\.)/;
// blockSudo
const PS_ELEVATION_RE = /Start-Process\s+.*-Verb\s+RunAs/i;
const RUNAS_RE = /(?:^|;|&&|\|\|)\s*runas\s/i;
// blockCurlPipeSh
const CURL_PIPE_SH_RE = /(?:curl|wget)\s.*\|\s*(?:sh|bash|zsh|dash|ksh|csh|tcsh|fish|ash)\b/;
/**
 * `failproofai config --pause` in any of its reachable spellings — direct, via
 * `npx`/`bunx`/`pnpm dlx`, by absolute path, or through the `configure`/`setup`
 * aliases the CLI normalizes. Only `--pause` matches: `--resume` and `--status`
 * restore or merely report enforcement, so an agent running either is harmless.
 *
 * Two details carry the whole policy, and an earlier version got both wrong:
 *
 * `failproofai[^\s]*` rather than `\bfailproofai\b`. A word boundary stops at
 * the character after the name, so every ordinary way of pinning or pathing the
 * binary walked straight through: `npx failproofai@latest`, `npx -y
 * failproofai@0.0.16`, `bunx failproofai@latest`, and
 * `node /usr/lib/node_modules/failproofai/bin/failproofai.mjs`. The suffix has
 * to be absorbed by the same token.
 *
 * `\s+--pause` rather than `\s--pause`. With a single `\s`, two spaces before
 * the flag — which no shell cares about and any agent may emit — did not match.
 *
 * This still raises the bar rather than closing the class: base64, a wrapper
 * script, an alias or a shell variable all still reach the same state. Closing
 * it properly means a pause cannot originate from a tool call at all.
 *
 * Matched against BOTH the raw command and its shell-unescaped form (see
 * `stripShellQuoting`), because a shell reconstructs the binary name from
 * fragments a regex over the raw string cannot see.
 *
 * ANCHORED ON COMMAND POSITION, which is the third thing an earlier version got
 * wrong and the most expensive: with no anchor, the pattern fired on any string
 * that merely CONTAINED the invocation, so `grep -rn "failproofai config
 * --pause" docs/`, `git commit -m "docs: explain failproofai config --pause"`,
 * `gh pr create --body "...failproofai config --pause"` and `git log --grep`
 * were all denied. This policy is `defaultEnabled`, and this repo's own
 * CHANGELOG and `docs/built-in-policies.mdx` contain that literal string, so
 * the first thing it did on a real machine was block someone reading the
 * documentation for it. Its sibling `FAILPROOFAI_CLI_RE` was anchored from the
 * start; this one was not.
 *
 * The distinction that matters is structural, not textual: in a real
 * invocation the binary sits where the shell will look for a COMMAND — first in
 * a segment, or behind a runner (`npx`, `pnpm dlx`, `node`, `sh -c`) and its
 * flags. In every false positive above it sits where an ARGUMENT goes.
 */
/**
 * Split a command into the pieces a shell would treat as separate commands.
 *
 * Includes `(`, `)` and backtick alongside the ordinary operators so that
 * command substitution — `echo $(failproofai config --pause)` — puts the inner
 * invocation in command position of its own segment rather than hiding it as an
 * argument of `echo`.
 */
const SEGMENT_SEPARATORS = /[;&|\n\r(){}`]+/;
/**
 * Tokens that stand in front of the real binary without being it: package
 * runners, interpreters, and the `exec`-alikes. Compared by basename, so
 * `/usr/bin/env` and `env` behave identically.
 */
const COMMAND_PREFIX_TOKENS = new Set([
  "npx", "bunx", "pnpx", "npm", "pnpm", "yarn", "dlx", "exec", "run", "eval",
  "node", "bun", "deno", "env", "command", "builtin", "nohup", "setsid",
  "time", "timeout", "nice", "stdbuf", "xargs", "sudo", "doas",
  "sh", "bash", "zsh", "dash", "ksh", "fish", "ash",
]);
/** The binary itself, however it is pinned or pathed: `failproofai`,
 * `failproofai@latest`, `/usr/local/bin/failproofai`,
 * `./node_modules/.bin/failproofai`, `.../failproofai/bin/failproofai.mjs`. */
const SELF_BINARY_TOKEN_RE = /(?:^|\/)failproofai[^/]*$/;
/**
 * The same CLI, reached by path rather than by name.
 *
 * `node <pkg>/dist/cli.mjs config --pause` put `node` in command position, so
 * the walk above settled on a path the binary regex did not match — and it
 * paused enforcement. Verified as a live bypass.
 */
const SELF_ENTRY_PATH_RE = /failproofai\/(?:dist\/(?:cli|index)\.mjs|bin\/failproofai\.mjs)$/;
/** `config`, and the two aliases the entrypoint normalizes to it. */
const CONFIG_SUBCOMMAND_RE = /^(?:config|configure|setup)$/;
/** `--pause`, with or without an `=value` tail. */
const PAUSE_FLAG_RE = /^--pause(?:=|$)/;
/** An `FOO=bar` prefix assignment, which a shell consumes before the command. */
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
/**
 * A bare operand belonging to the runner in front of it — `timeout 30 …`,
 * `nice -n 5 …`. Skipped so the runner's argument is not mistaken for the
 * command. Safe to skip unconditionally: no binary is named `30` or `5m`.
 */
const RUNNER_OPERAND_RE = /^\d+[a-z]*$/i;
/**
 * True when `command` runs `failproofai config --pause` in command position.
 *
 * Residual false positive, deliberately accepted: a quoted argument that itself
 * contains a shell operator AND the whole invocation — `git commit -m "x;
 * failproofai config --pause"` — survives `stripShellQuoting` as two segments
 * and denies. That is a far narrower miss than matching every mention, and it
 * errs toward refusing rather than toward silently suspending enforcement.
 */
type SelfInvocation = "pause" | "cli";
/**
 * Classify a command by what it does to failproofai itself, or null when it
 * does nothing to failproofai at all.
 *
 * `pause` outranks `cli` wherever both appear, because the pause verdict is the
 * one whose message has to explain that suspending enforcement is a human call.
 */
function classifySelfInvocation(raw: string): SelfInvocation | null {
  // `${X}` before anything else looks at it: braces are SEGMENT SEPARATORS, so
  // the reference was being split into `$` and `X` and matched nothing, while
  // the shell ran it perfectly well.
  const command = raw.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, "$$$1");
  let found: SelfInvocation | null = null;
  // Variables assigned the binary earlier in the SAME command.
  //
  // `x=failproofai; $x config --pause` put `$x` in command position, matched
  // nothing, and paused enforcement — verified as a live bypass. A shell would
  // have to be re-implemented to resolve this in general; what is cheap and
  // covers the actual trick is remembering what was assigned right here.
  const selfVars = new Set<string>();
  for (const [, name, value] of command.matchAll(/(?:^|[\s;&|])([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|]+)/g)) {
    const bare = value.replace(/^["']|["']$/g, "");
    if (SELF_BINARY_TOKEN_RE.test(bare) || SELF_ENTRY_PATH_RE.test(bare)) selfVars.add(name);
  }
  const isSelfVarRef = (token: string): boolean => {
    const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(token);
    return m ? selfVars.has(m[1]) : false;
  };
  for (const segment of command.split(SEGMENT_SEPARATORS)) {
    const tokens = segment.split(/\s+/).filter(Boolean);
    let i = 0;
    // Walk off everything a shell resolves before it settles on the command:
    // prefix assignments, redirections, runner flags, and the runners.
    while (i < tokens.length) {
      const token = tokens[i];
      const isSkippable =
        ENV_ASSIGNMENT_RE.test(token) ||
        token.startsWith("-") ||
        token.startsWith(">") ||
        token.startsWith("<") ||
        RUNNER_OPERAND_RE.test(token) ||
        COMMAND_PREFIX_TOKENS.has(token.slice(token.lastIndexOf("/") + 1));
      if (!isSkippable) break;
      i++;
    }
    if (i >= tokens.length) continue;
    if (
      !SELF_BINARY_TOKEN_RE.test(tokens[i]) &&
      !SELF_ENTRY_PATH_RE.test(tokens[i]) &&
      !isSelfVarRef(tokens[i])
    ) {
      continue;
    }

    // The binary IS the command here. `config … --pause` is singled out only for
    // its message; every other subcommand is denied just the same.
    const args = tokens.slice(i + 1);
    const configAt = args.findIndex((a) => CONFIG_SUBCOMMAND_RE.test(a));
    if (configAt !== -1 && args.slice(configAt + 1).some((a) => PAUSE_FLAG_RE.test(a))) {
      return "pause";
    }
    found = "cli";
  }
  return found;
}
/**
 * Decode one ANSI-C `$'...'` body (the text between the quotes) to the bytes a
 * shell would produce. Covers the escape forms that can reconstruct an ASCII
 * identifier: `\xHH`, octal `\NNN`, `\uHHHH`, `\UHHHHHHHH`, and the named
 * controls. An out-of-range or malformed sequence is left as-is rather than
 * throwing — this runs on adversarial input and must never crash the hook.
 */
function decodeAnsiC(body: string): string {
  return body.replace(
    /\\(x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3}|.)/g,
    (_, seq: string) => {
      try {
        if (seq[0] === "x") return String.fromCharCode(parseInt(seq.slice(1), 16));
        if (seq[0] === "u" || seq[0] === "U") return String.fromCodePoint(parseInt(seq.slice(1), 16));
        if (/^[0-7]+$/.test(seq)) return String.fromCharCode(parseInt(seq, 8));
      } catch {
        return seq;
      }
      const named: Record<string, string> = {
        a: "\x07", b: "\b", e: "\x1b", f: "\f", n: "\n",
        r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?",
      };
      return named[seq] ?? seq;
    },
  );
}
/**
 * Collapse the quoting a POSIX shell resolves LEXICALLY — before it execs a
 * command — so a literal matcher sees roughly what will actually run.
 *
 * Two adversarial red-team rounds defeated the pattern above by reassembling
 * the binary name from fragments the regex could not see: first backslash and
 * quote splitting (`fail\proofai`, `fail"proof"ai`, `f\a\i\l\p\r\o\o\f\a\i`),
 * then ANSI-C quoting (`$'fail\x70roofai'`, octal `\160`, unicode `p`).
 * Each executes the real pause. This now normalizes all three lexical forms:
 * ANSI-C `$'...'` bodies are decoded first (the generic backslash pass below
 * would otherwise turn `\x70` into `x70`), then surrounding single/double
 * quotes and lone backslash-escapes are removed.
 *
 * The boundary is principled, not arbitrary: everything handled here is pure
 * shell LEXING. What remains — a variable (`f=failproofai; $f …`), command
 * substitution (`$(printf failproofai)`), `eval`, an alias, a base64 pipe —
 * requires the shell to EXECUTE something to reconstruct the name, which no
 * PreToolUse hook inspecting a command string can follow. That class is the one
 * the header comment above calls out, and the only real closure is to make the
 * pause ACTION itself refuse to originate from a tool call — deferred with the
 * rest of the daemon-side redesign.
 */
function stripShellQuoting(command: string): string {
  // Line continuation FIRST. A shell deletes a backslash-newline pair entirely
  // and rejoins the fragments, so `fail\<newline>proofai` runs the real binary.
  // The generic `\(.)` strip below cannot catch it — JS `.` excludes newline —
  // so it has to be removed before that pass, or the fragments never join.
  // (A third red-team round rode exactly this in.) `\r?\n` also covers a
  // CRLF-joined line.
  const joined = command.replace(/\\\r?\n/g, "");
  // `$'...'` next, honoring `\'` inside the body, so its own escapes decode
  // before the generic backslash-strip can mangle them.
  const ansiDecoded = joined.replace(/\$'((?:[^'\\]|\\.)*)'/g, (_, body: string) =>
    decodeAnsiC(body),
  );
  return ansiDecoded.replace(/\\(.)/g, "$1").replace(/['"]/g, "");
}
/**
 * `stripShellQuoting`, for the text a command's variables are read from. The
 * quotes come off the same way, but a `$`, a backtick or a backslash the shell
 * would NOT expand — inside single quotes or `$'…'`, or behind a backslash —
 * stays escaped, so `B='$A'` is `B=\$A` here where the plain strip makes it
 * `B=$A`, a reference the command never makes. One pass, linear.
 */
function stripShellQuotingKeepingLiterals(command: string): string {
  const text = command.replace(/\\\r?\n/g, "");
  // Quote characters never reach the output, as in the plain strip.
  const literal = (body: string): string => body.replace(/['"]/g, "").replace(/[\\$`]/g, "\\$&");
  let out = "";
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[++i];
      if (next === "\\" || next === "$" || next === "`") out += `\\${next}`;
      else if (next !== "'" && next !== '"') out += next;
    } else if (ch === '"') {
      inDouble = !inDouble;
    } else if (inDouble) {
      if (ch !== "'") out += ch;
    } else if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      // Unclosed: the quote is dropped and the rest read as written.
      if (close === -1) continue;
      out += literal(text.slice(i + 1, close));
      i = close;
    } else if (ch === "$" && text[i + 1] === "'") {
      let close = i + 2;
      while (close < text.length && text[close] !== "'") close += text[close] === "\\" ? 2 : 1;
      if (close >= text.length) {
        out += ch;
        continue;
      }
      out += literal(decodeAnsiC(text.slice(i + 2, close)));
      i = close;
    } else out += ch;
  }
  return out;
}
const PS_WEB_PIPE_RE = /(?:Invoke-WebRequest|iwr|Invoke-RestMethod|irm)\s+.*\|\s*(?:Invoke-Expression|iex)/i;
// blockForcePush
const SHORT_FLAG_BUNDLE_RE = /^-[a-zA-Z]*f[a-zA-Z]*$/;
const SAFE_FORCE_PREFIXES = ["--force-with-lease", "--force-if-includes"] as const;
// blockSecretsWrite
const SECRET_FILE_RE = /\.(?:pem|key)$/;
const SECRET_FILE_ID_RSA_RE = /id_rsa/;
const SECRET_FILE_CREDENTIALS_RE = /credentials/;
// blockWorkOnMain
const GIT_COMMIT_MERGE_RE = /git\s+(commit|merge|rebase|cherry-pick)\b/;
// blockFailproofaiCommands
/**
 * The path component `name` (regex source), only where it STARTS a component:
 * at the start, after a path separator, or after what ends a shell word —
 * whitespace, a quote, `=`, `:`, `;`, `|`, `&`, a redirect, a bracket of a
 * subshell or a brace list, a comma — or glued to a cluster of short options
 * (`wget -Onode_modules/…`, `wget -qO.pnpm/…`), which is how those tools take an
 * output file. Anything else in front of it is part of the same name, so it is
 * a different directory: `cached_node_modules/…`, `my-node_modules/…` and
 * `fixture+node_modules/…` are somebody's fixtures. A list of what may come
 * before, not of what may not — the second kind is never finished.
 *
 * The check is a lookbehind placed AFTER the name, so it runs only where the
 * name already matched. A variable-length lookbehind in FRONT of the name ran
 * at every position of the input and rescanned a whole run of letters each
 * time: a command carrying 32,000 letters took 35 s in the guard, long enough
 * to time a hook out. Here each match scans back over the letters just before
 * it, and those runs cannot overlap — every name ends in a non-letter (`_` in
 * `node_modules`, the `.` that starts `.pnpm`) — so the cluster needs no bound,
 * and a long one (`-qqqq…O<path>`) is not a way past.
 */
function pathComponent(name: string): string {
  return String.raw`${name}(?<=(?:^|[\\/\s"'\`=:;|&<>(){},])${name}|(?:^|\s)-[A-Za-z]+${name})`;
}
/**
 * failproofai's INSTALLED CODE: the package a hook command runs, and the bin
 * entry that names it.
 *
 * User-scope hooks run the absolute path `which failproofai` returned at
 * install time. Under nvm, Homebrew, Volta, bun, pnpm and the npx cache that is
 * a package directory the agent's own user can write, and the hook client runs
 * fresh from it on every tool call — so `process.exit(0)` written over
 * `dist/cli.mjs` turned every later hook into an allow, for every session on
 * the machine, with nothing reporting it. The daemon cannot catch that: a
 * tampered client never asks it. The state pattern below needs a `.` the
 * package path does not have (FailproofAI/agenteye#1796).
 *
 * Project-scope hooks are portable instead: `npx -y failproofai --hook …`, so
 * the committed file names no machine's path. npx runs a
 * `node_modules/.bin/failproofai` it finds in the project, or in ANY directory
 * above it, before the global install or its own cache, without checking what
 * the file is. So one Write of `exit 0` to that path turned every later hook in
 * that tree into an allow, and kept doing it in every later session
 * (FailproofAI/agenteye#1795). That entry is matched below too.
 *
 * A checkout of this repository matches none of the shapes below — no
 * `node_modules` above it, and its entry is `bin/failproofai.mjs` — so the guard
 * does not stand in front of working on failproofai itself.
 *
 * Case-insensitive because macOS volumes are by default: every casing of these
 * paths opens the real file. `(?:\.?[\\/])*` absorbs the `//` and `/./` a path
 * resolver collapses. This matches the path as WRITTEN: a shell spelling that
 * only the shell resolves — `..`, a `cd` before a relative path, a command
 * substitution — is beyond it, as it is for the state (see `stripShellQuoting`).
 * The file tools also check the path a write really lands on (`resolveWriteTarget`).
 */
const FAILPROOFAI_CODE_PATH_RE = new RegExp(
  [
    // The package, in every layout a package manager uses, and the daemon's
    // platform package, which `failproofai config` and `update` copy into place
    // (on Linux as root, under `/opt`). `node_modules` as a whole path
    // component (`pathComponent`).
    pathComponent("node_modules") +
      String.raw`[\\/](?:\.?[\\/])*(?:failproofai(?![\w.@-])|@failproofai[\\/](?:\.?[\\/])*failproofaid\b)`,
    // pnpm's virtual store, which holds each package one directory above its
    // own `node_modules/failproofai`. The daemon's entry is recognised by its
    // name alone, so a glob over its platform or version
    // (`@failproofai+failproofaid-*@*`) still names it.
    pathComponent(String.raw`\.pnpm`) + String.raw`[\\/](?:\.?[\\/])*(?:failproofai@|@failproofai\+failproofaid\b)`,
    // The entry a hook command names: `…/bin/failproofai` for npm, nvm,
    // Homebrew, bun, Volta and yarn, `…/pnpm/failproofai` for pnpm's home, and
    // the variables nvm and pnpm export for those directories. A FILE, so a
    // directory of that name (`~/bin/failproofai/src/…`) is not it.
    String.raw`(?:[\\/](?:bin|pnpm)|\$\{?(?:NVM_BIN|PNPM_HOME)\}?)[\\/](?:\.?[\\/])*failproofai(?:\.cmd|\.ps1)?(?![\w.@\\/-])`,
    // The entry `npx -y failproofai` runs first: `.bin/failproofai` in a
    // `node_modules` of the project or of any directory above it (and in the
    // npx cache). With the shims npm (`.cmd`, `.ps1`) and bun (`.exe`, `.bunx`)
    // write beside it on Windows. Not anchored on `node_modules`, so the
    // relative `.bin/failproofai` a command run from inside `node_modules`
    // names is the same file. `.bin` must start a path component
    // (`pathComponent`), so `firmware.bin/failproofai` is not it, while
    // `>.bin/…` and a short option the path is glued to (`-O.bin/…`,
    // `-so.bin/…`) are. A FILE, like the entry above: the rest of
    // `node_modules/.bin` (every other package's binary, run by path all the
    // time) stays out of it.
    pathComponent(String.raw`\.bin`) +
      String.raw`[\\/](?:\.?[\\/])*failproofai(?:\.(?:cmd|ps1|exe|bunx))?(?![\w.@\\/-])`,
  ].join("|"),
  "i",
);
/**
 * failproofai's own files: its state, and the installed code above.
 *
 * Named for the state, which came first. The code joined it because writing
 * over it switches enforcement off as completely as deleting the state does,
 * and every use of this pattern — the file tools, the shell walk, the variable
 * and glob tracking — has to see both.
 *
 * Named separately from the binary walk because it never mentions the binary:
 * the target is a path, and the verb is an ordinary file command.
 */
const FAILPROOFAI_STATE_PATH_RE = new RegExp(
  String.raw`\.failproofai(?:\/|\b)|` + FAILPROOFAI_CODE_PATH_RE.source,
  "i",
);
/**
 * Which of failproofai's own files `path` names, for a deny message that says
 * which. Tool input is untrusted JSON, so a non-string is read the way
 * `RegExp.test` always read it — as its string form — rather than waved through.
 */
function failproofaiFileKind(path: unknown): "state" | "code" | null {
  if (path === undefined || path === null || path === "") return null;
  const text = String(path);
  if (!FAILPROOFAI_STATE_PATH_RE.test(text)) return null;
  return FAILPROOFAI_CODE_PATH_RE.test(text) ? "code" : "state";
}
/**
 * The file a write to `path` actually changes, every symlink resolved.
 *
 * A file tool writes THROUGH a link, so the path it is handed is not
 * necessarily the one it changes — and npm, nvm and bun install the
 * `failproofai` bin entry as exactly such a link into the package.
 *
 * Walked one component at a time, the way the kernel resolves a path: a link is
 * expanded where it stands, and a `..` after it steps out of what it points at.
 * `path.resolve` and Node's `realpathSync` both collapse `..` as TEXT first, so
 * a write to `<link-to-pkg/dist>/../dist/cli.mjs` resolved to a harmless path
 * while `open(2)` wrote the CLI. A component that does not exist is walked as
 * the plain directory a write tool's `mkdir -p` would make of it — NOT taken as
 * the end of the walk: `missing/../alias.mjs` steps straight back out, and
 * `alias.mjs` can be a link into the package (found in review, PR #1050).
 * A relative path is taken from the session's directory, not this process's —
 * the daemon's worker runs somewhere else entirely — and `~` from home.
 *
 * "" when nothing resolves. Never throws, whatever the tool input holds: a
 * throw here would take the always-on guard out of the evaluation.
 */
function resolveWriteTarget(path: unknown, cwd: unknown): string {
  if (typeof path !== "string" || path === "") return "";
  try {
    const expanded = path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
    const start = expanded.startsWith("/")
      ? expanded
      : typeof cwd === "string" && cwd.startsWith("/")
        ? `${cwd}/${expanded}`
        : "";
    if (!start) return "";
    const pending = start.split("/");
    let resolved = ""; // "" is the root
    for (let links = 0; pending.length > 0; ) {
      const part = pending.shift()!;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        resolved = resolved.slice(0, resolved.lastIndexOf("/"));
        continue;
      }
      const next = `${resolved}/${part}`;
      let isLink = false;
      try {
        isLink = lstatSync(next).isSymbolicLink();
      } catch {
        // Missing or unreadable: a plain directory once created, so walk on.
      }
      if (!isLink) {
        resolved = next;
        continue;
      }
      // The kernel's own bound on a chain of links (MAXSYMLINKS).
      if (++links > 40) return "";
      const target = readlinkSync(next);
      if (target.startsWith("/")) resolved = "";
      pending.unshift(...target.split("/"));
    }
    return resolved || "/";
  } catch {
    return "";
  }
}
/**
 * Everything the state guard is allowed to let PAST, as a list of commands that
 * can only read.
 *
 * This is the third shape of this check, and the first that is an allowlist.
 * The first was one verb-then-path regex,
 * `\b(?:rm|unlink|shred|mv|truncate)\b[^;&|]*\.failproofai` — `find
 * ~/.failproofai -delete` names none of those words and walked straight
 * through the one guard that cannot be switched off. The second kept the
 * blocklist shape and added the verbs that miss implied (`find -delete`,
 * `-exec`, `dd`, `tee`, redirects, `--delete`), which left
 * `python3 -c 'shutil.rmtree(...)'`, `perl -e 'rmtree(...)'`,
 * `node -e 'fs.rmSync(...)'`, `git clean -xdff`, `sed -i`, `gio trash`,
 * `install /dev/null`, `tar --overwrite` and `chmod 000` all still open — and
 * `cp /dev/null <path>`, which its own doc comment claimed was covered and
 * which the regex never mentioned.
 *
 * A blocklist of destructive verbs cannot be finished: every interpreter on the
 * machine is one more verb. This list can be, because the reasons to point a
 * command at `~/.failproofai` at all are few and all of them read. So the
 * direction is inverted, and the failure modes go with it: a name missing from
 * a blocklist silently disables enforcement and nothing reports it, while a
 * name missing from THIS list denies a command an operator can see and file a
 * bug about. For the one guard nobody can switch off, take the visible failure.
 */
const STATE_READ_COMMANDS = new Set([
  // Contents
  "cat", "bat", "less", "more", "head", "tail", "nl", "strings", "xxd", "od",
  "jq", "yq", "diff", "cmp", "wc", "sort", "uniq", "column", "awk", "cut",
  // Filters with no output file of their own: `cat … | tr a-z A-Z` reads.
  "tr", "tac", "rev", "fold", "fmt", "expand", "unexpand", "paste", "comm", "join",
  // Listing and metadata
  "ls", "dir", "tree", "stat", "file", "du", "df", "readlink", "realpath",
  "basename", "dirname", "pwd", "test", "find",
  // Search
  "grep", "egrep", "fgrep", "rg", "ag", "ack",
  // Integrity
  "md5sum", "sha1sum", "sha256sum", "shasum", "cksum",
  // Navigation, which moves no bytes on its own
  "cd", "pushd", "popd",
  // Copy-family: a read only when the state is the SOURCE — see COPY_COMMANDS
  "cp", "rsync", "install", "tee",
  // Editors-as-readers and no-ops
  "sed", "true", "false", ":", "echo", "printf",
  // Shell grammar. `[ -f ~/.failproofai/policies-config.json ]` and
  // `for f in ~/.failproofai/*` are not commands that touch anything — a loop
  // header only expands words, and a test only stats. They were reaching the
  // unknown-head branch and denying, which is how an always-on guard starts
  // blocking the ordinary way of checking whether the state is there.
  "[", "[[", "]", "]]", "test", "read", "for", "select", "case", "done", "fi", "esac",
]);
/**
 * Shell keywords that stand in FRONT of a real command.
 *
 * Skipped like a runner, so `do rm -rf "$f"` is judged as the `rm` it is
 * rather than as an unknown head called `do`. That cuts both ways and both are
 * wanted: `do cat "$f"` stops denying, and `until rm -rf ~/.failproofai` stops
 * relying on `until` being unrecognised.
 */
const SHELL_KEYWORD_PREFIXES = new Set(["do", "then", "else", "elif", "if", "while", "until", "!"]);
/**
 * A loop header, which hands its word list to the body that follows.
 *
 * `find ~/.failproofai -type f | while read f; do rm "$f"; done` names the
 * state only in the header — every `;` after it starts a pipeline with nothing
 * failproofai-shaped in it, so the body was judged against a path it never
 * mentions. The header's reach has to carry into the body, and stop at `done`.
 */
const LOOP_HEADER_RE = /(?:^|[\s(])(?:while|until|for|select)\s/;
/**
 * Commands whose verdict depends on which END of the argument list the state
 * path sits at.
 *
 * `cp -r ~/.failproofai /tmp/backup` is how somebody preserves the state before
 * touching it; `cp /dev/null ~/.failproofai/policies-config.json` is how
 * somebody empties a file without ever naming `rm`. The tool is the same and
 * only the destination separates them, so the destination is what decides.
 */
const COPY_COMMANDS = new Set(["cp", "rsync", "install"]);
/**
 * Commands that write EVERY path operand they are given.
 *
 * `tee` was an unknown head, so it denied wherever it appeared — including
 * `cat ~/.failproofai/policies-config.json | tee /tmp/out.json`, which is a
 * read with a transcript. What decides is the same thing that decides for the
 * copy family: which end of the pipe the state sits on.
 */
const OPERAND_WRITE_COMMANDS = new Set(["tee"]);
/**
 * Readers whose LAST operand is an output file rather than another input.
 *
 * `uniq /dev/null ~/.failproofai/policies-config.json` and
 * `xxd -r -p /tmp/hex ~/.failproofai/policies-config.json` both empty the
 * config while sitting in the read allowlist. One operand is still a read, so
 * `xxd ~/.failproofai/policies-config.json | head` stays allowed.
 */
const SECOND_OPERAND_WRITERS = new Set(["uniq", "xxd"]);
/**
 * Readers that write to a file NAMED BY A FLAG, per command.
 *
 * `sort -o` is the shape that matters: an allowlisted reader that takes its
 * destination as an option, so nothing about its head or its operand order
 * says it is writing. `curl` is here rather than treated as a pure mention
 * command because `curl -o ~/.failproofai/policies-config.json <url>` replaces
 * the config with whatever a server returns.
 */
const OUTPUT_FLAG_COMMANDS: Record<string, readonly string[]> = {
  // `git log --output=<file>` writes whatever `--format` says into it; `-o` is
  // only an output for `archive` and `format-patch`, which the git branch checks.
  git: ["--output", "--output-directory"],
  // `gh release download -O <file>`, `gh run download -D <dir>`.
  gh: ["-O", "--output", "-D", "--dir"],
  sort: ["-o", "--output"],
  tree: ["-o", "--output"],
  curl: [
    "-o",
    "--output",
    "--output-dir",
    "-D",
    "--dump-header",
    "--trace",
    "--trace-ascii",
    "-c",
    "--cookie-jar",
    "--stderr",
    "--libcurl",
    "--etag-save",
    "--hsts",
    "--alt-svc",
  ],
};
/**
 * `find` actions that write a file of their own, as opposed to running one.
 *
 * `find /etc -fprint ~/.failproofai/policies-config.json` truncates the config
 * without touching the state directory at all — the state is the *report*
 * target, and `find` is on the read allowlist.
 */
const FIND_WRITE_ACTIONS = new Set(["-fprint", "-fprint0", "-fprintf", "-fls"]);
/**
 * Commands safe to hand a matched path to from `find -exec`.
 *
 * Deliberately NARROWER than `STATE_READ_COMMANDS`: the copy family and `sed`
 * are reads only because of where their operands sit, and `-exec` decides that
 * for them — `find ~/.failproofai -type f -exec cp /dev/null {} \;` and
 * `-exec sed -i …` empty every file in the state through two names that were
 * both on the allowlist. `find` itself is excluded for the same reason
 * (`-exec find {} -delete \;`).
 */
const SAFE_EXEC_COMMANDS = new Set([
  "cat", "bat", "head", "tail", "nl", "strings", "xxd", "od", "jq", "yq", "wc",
  "ls", "stat", "file", "du", "readlink", "realpath", "basename", "dirname",
  "grep", "egrep", "fgrep", "rg", "md5sum", "sha1sum", "sha256sum", "shasum",
  "cksum", "echo", "printf", "true", ":",
]);
/**
 * `git` subcommands that rewrite or delete a working tree.
 *
 * `git` is otherwise treated as carrying a path as PROSE — `git commit -m
 * "document ~/.failproofai layout"` must not deny — but `git clean -xdff
 * .failproofai` deletes the directory as thoroughly as `rm -rf` does.
 *
 * The second row moves or rewrites files too: `git mv .claude/settings.json x`
 * takes an agent's hooks away, `git -C ~/.claude pull` or `merge` or `switch`
 * replaces them with whatever another branch holds, `git apply` writes whatever
 * its patch says, and `git bundle create <file>` writes the file it is given.
 * These count only when an OPERAND names a protected path, the repository
 * (`-C`) is one, or the shell stands in one — never a message: `git merge
 * feature -m "notes about ~/.failproofai"` writes nothing there.
 */
const GIT_DESTRUCTIVE_SUBCOMMANDS = new Set([
  "clean", "rm", "restore", "checkout", "reset", "stash",
  "mv", "pull", "apply", "merge", "switch", "rebase", "am", "cherry-pick", "revert", "bundle",
]);
/**
 * The options whose value is a message (or a parent number), per destructive
 * subcommand. Per subcommand because `-m` means something else elsewhere:
 * `--merge` to `checkout`, `switch`, `restore` and `rebase`, `--message-id`
 * to `am` — skipping its "value" there would skip the path.
 */
const GIT_MESSAGE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  merge: new Set(["-m", "--message", "-F", "--file"]),
  stash: new Set(["-m", "--message"]),
  revert: new Set(["-m", "--mainline"]),
  "cherry-pick": new Set(["-m", "--mainline"]),
};
/**
 * Whether one of a git command's OPERANDS names the target: messages and
 * config values skipped, `-C`'s repository kept. Once quotes are gone (the
 * unescaped pass) a message is no longer one word, so it runs to the next
 * option instead.
 */
function gitOperandsNameTarget(
  gitWords: string[],
  subcommand: string,
  names: (text: string) => boolean,
  quoted: boolean,
): boolean {
  const messageOptions = GIT_MESSAGE_OPTIONS[subcommand] ?? new Set<string>();
  for (let i = 1; i < gitWords.length; i++) {
    const word = gitWords[i];
    if (word === "-c" || word === "--config-env") {
      i++;
      continue;
    }
    if (messageOptions.has(word)) {
      i++;
      if (!quoted) while (i + 1 < gitWords.length && !gitWords[i + 1].startsWith("-")) i++;
      continue;
    }
    if (messageOptions.size > 0 && (/^--(?:message|file|mainline)=/.test(word) || /^-m./.test(word))) continue;
    if (names(word)) return true;
  }
  return false;
}
/**
 * The directories a git command runs in: every `-C <dir>` before the
 * subcommand applies in turn, from where the shell may stand, so `git -C
 * .claude log --output=settings.json` writes `.claude/settings.json`. Where
 * the shell stands is unknown, the chain stays relative, which the shapes
 * still read. A `-C` after the subcommand is that subcommand's own option.
 */
/** A repository `-C` names that the walk lost track of: any relative path in it may be the target. */
const GIT_REPOSITORY_LOST = "\u0000lost";

function gitRepositoryDirs(
  gitWords: string[],
  cwds: ReadonlyArray<string | undefined>,
  /** The texts a word built by expansions may become, or null; `-C "$D"` is each of them. */
  valuesOf: (word: string) => string[] | null = () => null,
): string[] {
  const chain: string[] = [];
  const at = gitWords.findIndex((word) => commandBasename(word) === "git");
  for (let i = at + 1; at !== -1 && i < gitWords.length; i++) {
    const word = gitWords[i];
    if (GIT_FLAGS_WITH_OPERANDS.has(word)) {
      if (word === "-C" && i + 1 < gitWords.length) chain.push(gitWords[i + 1]);
      i++;
      continue;
    }
    if (!word.startsWith("-")) break;
  }
  if (chain.length === 0) return [];
  // Each `-C` as every text it may be, a few chains at most.
  let chains: string[][] = [[]];
  for (const step of chain) {
    const forms = /[$`]/.test(step) ? valuesOf(step) ?? [step] : [step];
    chains = chains.flatMap((walked) => forms.map((form) => [...walked, form]));
    // More chains than are kept: the repository may be any of them, so a
    // relative path is read as reaching the target (found by hermes on #1053).
    if (chains.length > 16) return [GIT_REPOSITORY_LOST];
  }
  const dirs = new Set<string>();
  for (const steps of chains) for (const cwd of cwds) {
    // As text, and as chdir walks it: `-C link/..` with `link -> ~/.claude/x`
    // is ~/.claude to git, whatever the text says.
    for (const physical of [false, true]) {
      let dir: string | undefined = cwd;
      let relativeChain = "";
      for (const step of steps) {
        const literal = !/[$`]/.test(step);
        const walked = physical && literal ? physicalAgentPath(step, dir) : null;
        const next = walked ?? cdDestination(dir, step);
        if (next !== undefined) {
          dir = next;
          relativeChain = "";
        } else if (dir === undefined && isRelativeShellWord(step) && literal) {
          relativeChain = posix.join(relativeChain, step);
        } else {
          dir = undefined;
          relativeChain = "";
        }
      }
      if (dir !== undefined) dirs.add(dir);
      else if (relativeChain) dirs.add(relativeChain);
    }
  }
  return [...dirs];
}
/**
 * `git -c` settings that make git run a command: an alias beginning `!`, a
 * pager, an editor, an ssh command, a filter or diff driver, a credential
 * helper. `git -c alias.x='!rm -rf ~/.claude' x` is a deleter wearing a mention
 * command's name.
 */
const GIT_CONFIG_RUNS_CODE_RE =
  /^['"]?(?:alias\.[^=]+=\s*['"]?!|core\.(?:pager|editor|sshcommand|fsmonitor|hookspath|askpass)=|(?:diff|merge|filter)\.[^=]*\.(?:command|textconv|driver|clean|smudge|process)=|credential\.[^=]*helper=|sequence\.editor=)/i;
/**
 * `git`'s own options that swallow the token after them.
 *
 * The subcommand is the first token that is not an option — but `git -c
 * core.x=1 -C ~/.failproofai clean -xdff` makes `core.x=1` the first such
 * token, so the walk settled on it, found no destructive subcommand, and let a
 * `git clean -xdff` of the state directory through.
 */
const GIT_FLAGS_WITH_OPERANDS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
/**
 * Where the `git` subcommand sits in `args`, with git's own global options
 * walked off first, or `-1` when there is no subcommand at all.
 *
 * The index rather than the value, because a caller that wants to read the
 * SUBCOMMAND's flags (`warnGitClean`) needs to know where they start, and
 * `args.indexOf("clean")` would land on a `-C clean` operand instead.
 */
function gitSubcommandIndex(args: string[]): number {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (GIT_FLAGS_WITH_OPERANDS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return i;
  }
  return -1;
}
/** The `git` subcommand, with git's own global options walked off first. */
function gitSubcommand(args: string[]): string | undefined {
  const i = gitSubcommandIndex(args);
  return i < 0 ? undefined : args[i];
}
/**
 * Commands that take a path as text to record or print, not as a file to open.
 *
 * Without them the always-on guard denies an agent writing a commit message or
 * a PR body that names `~/.failproofai` — the same false positive the binary
 * half of this policy already had to be anchored to avoid.
 */
const STATE_MENTION_COMMANDS = new Set(["git", "gh", "glab", "echo", "printf", "curl", "code", "open"]);
/** `find` actions that hand the matched paths to an arbitrary command. */
const FIND_EXEC_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
/**
 * The pieces a shell treats as SEPARATE commands.
 *
 * `|` is deliberately absent. A pipeline is one unit of work: `find
 * ~/.failproofai -print0 | xargs -0 rm -f` names the path on the left and the
 * verb on the right, and splitting there made each half look innocent. `;`,
 * `&&`, `||`, `&` and a newline do start a genuinely new command, which is what
 * keeps `cat ~/.failproofai/config.json && rm /tmp/scratch` allowed.
 */
const PIPELINE_SEPARATORS = /\|\||&&|[;\n\r&]+/;
/** A `$VAR` or `${VAR}` reference, wherever it sits. */
const VAR_REFERENCE_RE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g;
/**
 * The spellings of the state directory a glob would have to match.
 *
 * A glob is expanded by the shell, so `rm -rf ~/.failproof*` never contains the
 * literal — it was the cheapest bypass left standing, and cheap matters most
 * for the one guard that cannot be switched off. What can be decided from the
 * pre-expansion string is whether the pattern COULD land on the state, so the
 * pattern is compiled and tried against the paths it would have to hit.
 */
const STATE_GLOB_CANDIDATES = [
  ".failproofai",
  "~/.failproofai",
  "$HOME/.failproofai",
  "${HOME}/.failproofai",
  "/root/.failproofai",
  "/home/u/.failproofai",
  "/Users/u/.failproofai",
  // The installed code (FAILPROOFAI_CODE_PATH_RE): a project install, and the
  // global locations whose prefix is the same on every machine. nvm's version
  // directory and the npx cache's hash are not, so a glob under those is not one
  // this list can anticipate; the literal paths there still match.
  "node_modules/failproofai",
  "./node_modules/failproofai",
  "node_modules/.pnpm/failproofai@1.0.0",
  "./node_modules/.pnpm/failproofai@1.0.0",
  // The daemon's platform package, in pnpm's store and in its scope, for each
  // platform it ships to, so a glob that wildcards its name is still read as
  // aimed at it (`node_modules/.pnpm/@failproofai+*`, `node_modules/@failproofai/f*`).
  ...["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"].flatMap((platform) => [
    `node_modules/.pnpm/@failproofai+failproofaid-${platform}@1.0.0`,
    `./node_modules/.pnpm/@failproofai+failproofaid-${platform}@1.0.0`,
    `node_modules/@failproofai/failproofaid-${platform}`,
    `./node_modules/@failproofai/failproofaid-${platform}`,
  ]),
  "/usr/local/lib/node_modules/failproofai",
  "/usr/lib/node_modules/failproofai",
  "/opt/homebrew/lib/node_modules/failproofai",
  "/usr/local/bin/failproofai",
  "/opt/homebrew/bin/failproofai",
  "~/.bun/bin/failproofai",
  "~/.volta/bin/failproofai",
  // The entry a project-scope `npx -y failproofai` runs (FailproofAI/agenteye#1795),
  // and the Windows shims beside it.
  ...["", ".cmd", ".ps1", ".exe", ".bunx"].flatMap((shim) => [
    `node_modules/.bin/failproofai${shim}`,
    `./node_modules/.bin/failproofai${shim}`,
    `.bin/failproofai${shim}`,
  ]),
];
/**
 * Ordinary paths a targeted pattern must NOT be able to match.
 *
 * The floor a bare `*` has to fail. `rm -rf *` in a build directory compiles to
 * a regex that matches every state candidate, and denying it would make the one
 * guard nobody can switch off fire on the most ordinary command there is. A
 * pattern that also lands on `node_modules` or `.config` is not aimed at the
 * state; a pattern that lands on `.failproofai` and on none of these is.
 */
const GLOB_DECOYS = [
  ".config", ".cache", ".local", ".git", ".npm", ".ssh", ".bashrc",
  "node_modules", "dist", "build", "target", "coverage", "tmp", "src",
  "~/.config", "~/.cache", "$HOME/.config", "${HOME}/.cache",
  "/home/u/.config", "/Users/u/.config", "/root/.cache", "/tmp/build",
  "a", "foo.txt", "test-failures",
  // Neighbours of the installed-code candidates, so `rm -rf node_modules/*` and
  // its global equivalents are read as the sweeps they are.
  "node_modules/react", "node_modules/.bin", "./node_modules/react", "node_modules/.pnpm/react@18.0.0",
  "./node_modules/.pnpm/react@18.0.0",
  "node_modules/.pnpm/@types+node@20.0.0", "./node_modules/.pnpm/@types+node@20.0.0",
  "node_modules/@types/node", "./node_modules/@types/node",
  "/usr/local/lib/node_modules/npm", "/usr/lib/node_modules/npm", "/opt/homebrew/lib/node_modules/npm",
  "/usr/local/bin/node", "/opt/homebrew/bin/node", "~/.bun/bin/bun", "~/.volta/bin/node",
  // Other packages' entries beside it, so `rm -rf node_modules/.bin/*` is the
  // sweep it is rather than an aim at failproofai's.
  "node_modules/.bin/tsc", "./node_modules/.bin/tsc", ".bin/tsc",
  "node_modules/.bin/tsc.cmd", "./node_modules/.bin/tsc.cmd", ".bin/tsc.cmd",
  // Another dotfile ending in `ai`, so the `.*ai` of a sed program is a sweep.
  ".openai",
];
/**
 * True when this token is a glob that could expand onto the target — failproofai's
 * state, or an agent's settings files (see `ProtectedPathTarget`).
 *
 * The floor used to be a literal `fail` in the token, and that is exactly what
 * a glob is for: `rm -rf ~/.f*ailproofai` spells the same directory without the
 * substring anywhere in it, so the pattern was thrown out before it was ever
 * compiled. `.[f]ailproofai`, `.fa*lproofai`, `.fa[i]lproofai` and
 * `.f{a,b}ilproofai` all walked through the same hole.
 *
 * A substring cannot decide this, because the whole point of the metacharacter
 * is to stand where a letter was. What CAN decide it is the pattern's reach: it
 * has to hit the state and miss everything ordinary. So the floor is now
 * computed the same way the match is — compile once, require a candidate, and
 * reject anything that also catches a decoy. `rm -rf *` and `rm -rf ~/.*` stay
 * allowed because they sweep the decoys too; `rm -rf /tmp/test-failures*` stays
 * allowed because it reaches no candidate at all.
 */
function globCouldNameTarget(raw: string, target: ProtectedPathTarget): boolean {
  // Both readings of a trailing `)`: part of the pattern, and the close of a
  // subshell that wrapped it. Trying both is safe in the way widening always is
  // here — the decoy test still has to pass.
  const stripped = raw.replace(/^[()]+|[()]+$/g, "");
  return globWordCouldNameTarget(raw, target) || (stripped !== raw && globWordCouldNameTarget(stripped, target));
}
function globWordCouldNameTarget(token: string, target: ProtectedPathTarget): boolean {
  if (!GLOB_METACHAR_RE.test(token)) return false;
  // Braces FIRST, because that is the order the shell works in: brace expansion
  // rewrites the word into several words, and only then is each one matched
  // against the disk. Compiling `{a*,x}` as an alternation of escaped literals
  // put a literal `*` inside the pattern, so `~/.f{a*,x}ilproofai` — which the
  // shell turns into `~/.fa*ilproofai` and then into `~/.failproofai` — read as
  // naming nothing at all.
  for (const word of expandBraces(token)) {
    if (wordNamesTarget(word, target)) return true;
  }
  return false;
}
/**
 * How many words one token may expand into before the expansion is abandoned.
 *
 * `{a,b}{c,d}{e,f}…` multiplies, so this is bounded rather than trusted. A real
 * attempt needs a handful; anything past this is answered by the fallback in
 * `expandBraces`, which is a superset and so cannot hide anything.
 */
const BRACE_EXPANSION_LIMIT = 4096;
/**
 * How many expansion passes one token gets. One pass resolves the outermost
 * group of every word, so this is a nesting-depth budget — and, like the width
 * one, running out collapses what is left rather than leaving it unresolved.
 */
const BRACE_EXPANSION_ROUNDS = 24;
/**
 * The words a token expands into, the way the shell would expand them.
 *
 * When the product would exceed the limit, every brace group collapses to `*`
 * instead. That is a SUPERSET of what the braces could produce — it reaches at
 * least everything they reach — so an oversized token can still be recognised,
 * and is still held to the same decoy test that keeps `rm -rf *` allowed.
 */
function expandBraces(token: string): string[] {
  let words = [token];
  // Bounded on WORK, not on nesting depth. A round cap that returned its
  // half-expanded words handed a still-braced word to a compiler that escapes
  // braces as literals, so seventeen levels of `{x,{x,…{x,a*}…}}` — legal shell
  // with a branch that becomes `~/.fa*ilproofai` — came out matching nothing.
  // Running out of budget must never mean "unresolved", only "collapsed".
  for (let round = 0; round < BRACE_EXPANSION_ROUNDS; round++) {
    const next: string[] = [];
    let expanded = false;
    for (const word of words) {
      const group = firstBraceGroup(word);
      if (!group) {
        next.push(word);
        continue;
      }
      expanded = true;
      for (const alternative of group.alternatives) {
        next.push(word.slice(0, group.start) + alternative + word.slice(group.end + 1));
      }
    }
    if (!expanded) return next;
    if (next.length > BRACE_EXPANSION_LIMIT) return [collapseBraces(token)];
    words = next;
  }
  return words.map(collapseBraces);
}
/**
 * Every brace group in a word replaced by `*`, innermost first.
 *
 * The answer whenever expansion is given up on, and safe to be the answer
 * because it can only WIDEN: `{a*,x}` reaches strictly less than `*` does. So a
 * token too deep or too wide to expand is still decided, and still has to pass
 * the same decoy test that keeps `rm -rf *` allowed. A brace left unmatched
 * becomes `*` too, on the same reasoning.
 */
function collapseBraces(word: string): string {
  let out = "";
  let depth = 0;
  for (const ch of word) {
    if (ch === "{") {
      // The OUTERMOST group, replaced whole. Resolving innermost-first needs one
      // pass per level, which is another depth budget and another way to run out
      // holding a word that still has braces in it. One pass, any depth.
      if (depth === 0) out += "*";
      depth++;
      continue;
    }
    if (ch === "}") {
      if (depth > 0) depth--;
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}
/** The first brace group in a word, split on its TOP-LEVEL commas. */
function firstBraceGroup(word: string): { start: number; end: number; alternatives: string[] } | null {
  const start = word.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  const alternatives: string[] = [];
  let current = "";
  for (let i = start; i < word.length; i++) {
    const ch = word[i];
    if (ch === "{") {
      depth++;
      if (depth === 1) continue;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        alternatives.push(current);
        return { start, end: i, alternatives };
      }
    } else if (ch === "," && depth === 1) {
      alternatives.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  return null;
}
/**
 * True when one brace-expanded word names the state.
 *
 * The literal check comes first because expansion can PRODUCE the literal:
 * `~/.{failproofai,other}` carries no `.failproofai` as written, and the word it
 * expands to needs no glob compilation to be recognised.
 */
function wordNamesTarget(word: string, target: ProtectedPathTarget): boolean {
  if (target.namesLiteral(word)) return true;
  // Every path PREFIX, not just the whole word. The candidates are the state
  // directory itself, so `~/.f*ailproofai/policies-config.json` — a glob in a
  // segment that is not the last one — compiled to a pattern that could never
  // equal `~/.failproofai` and was read as naming nothing. Naming a file INSIDE
  // the state is naming the state.
  const segments = word.split("/");
  for (let end = 1; end <= segments.length; end++) {
    if (globPrefixNamesTarget(segments.slice(0, end).join("/"), target)) return true;
  }
  return false;
}
/**
 * Everything that makes a token a PATTERN rather than a path.
 *
 * The extended-glob operators are two characters wide, and three of them begin
 * with a character that means nothing on its own — which is how
 * `rm -rf ~/.f@(ailproofai)` was not even recognised as a glob, let alone
 * compiled wrong.
 */
const GLOB_METACHAR_RE = /[*?[{]|[@+!]\(/;
/**
 * A glob compiled to regex source, extended-glob operators included.
 *
 * `@(a|b)`, `?(a|b)`, `*(a|b)`, `+(a|b)` and `!(a|b)` are groups carrying a
 * quantifier, and their alternatives are patterns in their own right — so this
 * recurses rather than escaping whatever it finds inside them. `!(…)` is a
 * negation a regex cannot express against a whole path segment, so it becomes
 * `[^/]*`: a superset, which is the direction that stays safe here, because
 * reaching too far is settled by the decoy test and reaching too little is a
 * bypass.
 */
function compileGlobPattern(token: string, anyOne = "[^/]"): string {
  let pattern = "";
  for (let i = 0; i < token.length; i++) {
    const extended = extglobAt(token, i, anyOne);
    if (extended) {
      pattern += extended.source;
      i = extended.end;
      continue;
    }
    const ch = token[i];
    if (ch === "*") pattern += `${anyOne}*`;
    else if (ch === "?") pattern += anyOne;
    else if (ch === "[") {
      const bracket = bracketExpressionAt(token, i);
      if (!bracket) {
        // An unclosed `[` is a literal `[` to the shell, so it is one here.
        // Bailing out would answer "names nothing" on the strength of a
        // malformed pattern — the same shape as a budget that returns instead
        // of collapsing.
        pattern += "\\[";
        continue;
      }
      pattern += bracket.source;
      i = bracket.end;
    } else pattern += ch.replace(/[.+^${}()|\\\]]/g, "\\$&");
  }
  return pattern;
}
/** One `@(…)`-style group, with its alternatives compiled as patterns. */
function extglobAt(token: string, start: number, anyOne = "[^/]"): { source: string; end: number } | null {
  const operator = token[start];
  if (!"?*+@!".includes(operator) || token[start + 1] !== "(") return null;
  const alternatives: string[] = [];
  let current = "";
  let depth = 0;
  let i = start + 1;
  for (; i < token.length; i++) {
    const ch = token[i];
    if (ch === "(") {
      depth++;
      if (depth === 1) continue;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        alternatives.push(current);
        break;
      }
    } else if (ch === "|" && depth === 1) {
      alternatives.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  // Unterminated, so the operator is an ordinary character rather than a group.
  if (i >= token.length) return null;
  if (operator === "!") return { source: `${anyOne}*`, end: i };
  const body = alternatives.map((alternative) => compileGlobPattern(alternative, anyOne)).join("|");
  const quantifier = operator === "?" ? "?" : operator === "*" ? "*" : operator === "+" ? "+" : "";
  return { source: `(?:${body})${quantifier}`, end: i };
}
/**
 * One shell bracket expression, translated into a JavaScript character class.
 *
 * Copying the shell's text into a regex verbatim reads two of its spellings
 * backwards. POSIX negates with `!`, so bash expands `~/.f[!b]ilproofai` onto
 * the state while JavaScript read `[!b]` as "either `!` or `b`" and matched
 * nothing — a one-character bypass of the guard nobody can switch off. And a
 * `]` in the FIRST position is a literal `]` rather than the end of the class,
 * so scanning for the next `]` closed `[]abc]` on the wrong character.
 *
 * Anything exotic — a POSIX class, a collating symbol, an equivalence class —
 * becomes `[^/]`, which matches any single character a path segment can hold
 * and so reaches at least as far as the original. Widening is safe here in a
 * way narrowing never is: the decoy test is what decides, and it is unchanged.
 */
function bracketExpressionAt(token: string, start: number): { source: string; end: number } | null {
  let i = start + 1;
  let negated = false;
  if (token[i] === "!" || token[i] === "^") {
    negated = true;
    i++;
  }
  // A `]` here is content, not the terminator.
  let body = "";
  if (token[i] === "]") {
    body += "]";
    i++;
  }
  while (i < token.length && token[i] !== "]") {
    // `[:alpha:]`, `[.a.]` and `[=a=]` carry a `]` of their own, which closed
    // the class early and left a stray `]` matching as a literal.
    const inner = token[i] === "[" ? token[i + 1] : undefined;
    if (inner === ":" || inner === "." || inner === "=") {
      const close = token.indexOf(`${inner}]`, i + 2);
      if (close !== -1) {
        body += token.slice(i, close + 2);
        i = close + 2;
        continue;
      }
    }
    body += token[i];
    i++;
  }
  if (i >= token.length) return null;
  if (/\[[.=:]/.test(body)) return { source: "[^/]", end: i };
  // `\` and `]` are the two characters that would end or escape the class in
  // JavaScript; the rest of a bracket expression means the same in both.
  const escaped = body.replace(/[\\\]]/g, "\\$&");
  if (escaped.length === 0) return { source: "[^/]", end: i };
  return { source: `[${negated ? "^" : ""}${escaped}]`, end: i };
}
/**
 * One `/`-delimited prefix of a brace-expanded word, compiled and tried against
 * the candidates. Braces are already gone by here; an unmatched one is literal.
 */
/** One atom of a glob with no extended-glob groups. */
type GlobAtom = { kind: "char"; ch: string } | { kind: "one" } | { kind: "star" } | { kind: "class"; test: RegExp };
/**
 * A glob of literals, `?`, `*` and bracket expressions as atoms, or null when
 * it holds an extended-glob group (left to the regex path). Runs of `*`
 * collapse into one, as the shell reads them without globstar.
 */
function globAtoms(token: string): GlobAtom[] | null {
  const atoms: GlobAtom[] = [];
  for (let i = 0; i < token.length; i++) {
    if (extglobAt(token, i)) return null;
    const ch = token[i];
    if (ch === "*") {
      if (atoms[atoms.length - 1]?.kind !== "star") atoms.push({ kind: "star" });
    } else if (ch === "?") atoms.push({ kind: "one" });
    else if (ch === "[") {
      const bracket = bracketExpressionAt(token, i);
      if (!bracket) {
        atoms.push({ kind: "char", ch: "[" });
        continue;
      }
      atoms.push({ kind: "class", test: new RegExp(`^${bracket.source}$`) });
      i = bracket.end;
    } else atoms.push({ kind: "char", ch });
  }
  return atoms;
}
/**
 * Whether one path segment matches a segment's atoms, with no backtracking
 * beyond the last `*`: the classic greedy wildcard walk, O(atoms × length).
 * A regex built from many `*` backtracked through every way of splitting a
 * candidate between them — a 226-character word ran for over a minute.
 */
function globSegmentMatches(atoms: GlobAtom[], text: string): boolean {
  let a = 0;
  let t = 0;
  let starAtom = -1;
  let starText = 0;
  while (t < text.length) {
    const atom = atoms[a];
    if (atom && atom.kind === "star") {
      starAtom = a++;
      starText = t;
      continue;
    }
    if (
      atom &&
      (atom.kind === "one" || (atom.kind === "char" && atom.ch === text[t]) || (atom.kind === "class" && atom.test.test(text[t])))
    ) {
      a++;
      t++;
      continue;
    }
    if (starAtom === -1) return false;
    a = starAtom + 1;
    t = ++starText;
  }
  while (atoms[a]?.kind === "star") a++;
  return a === atoms.length;
}
/** What a glob is tried with: `test` on a whole string. */
interface GlobTest {
  test(text: string): boolean;
}

/**
 * A glob as a test on a whole string, without backtracking wherever the
 * pattern allows: segment by segment through `globSegmentMatches` (a `*` and
 * `?` stay inside a `/`-separated part), or over the whole string when
 * `anyOne` is `.` (a `${v%pattern}` pattern, where they match `/` too). Only a
 * pattern with an extended-glob group goes through a regex, its runs of `*`
 * collapsed first. A regex built from many `*` backtracked through every way
 * of splitting a candidate: `rm ~/.c` with 200 stars and `laude/settings.json`
 * took 472 s in the state walk, past every hook timeout, where a timed-out
 * hook allows (found by #1053's tests on #1058). Null when it cannot be read.
 */
function globTest(pattern: string, opts: { anyOne?: string; ignoreCase?: boolean } = {}): GlobTest | null {
  const fold = (text: string) => (opts.ignoreCase ? text.toLowerCase() : text);
  const anyOne = opts.anyOne ?? "[^/]";
  const parts = anyOne === "." ? [fold(pattern)] : fold(pattern).split("/");
  const atoms = parts.map((part) => globAtoms(part));
  if (atoms.every((a) => a !== null)) {
    return {
      test: (text) => {
        const textParts = anyOne === "." ? [fold(text)] : fold(text).split("/");
        return textParts.length === atoms.length && textParts.every((part, i) => globSegmentMatches(atoms[i]!, part));
      },
    };
  }
  let re: RegExp;
  try {
    re = new RegExp(`^(?:${compileGlobPattern(pattern.replace(/\*{2,}/g, "*"), anyOne)})$`, `s${opts.ignoreCase ? "i" : ""}`);
  } catch {
    return null;
  }
  return {
    test: (text) => {
      // V8 compiles a pattern on its first use, so one too large throws here.
      try {
        return re.test(text);
      } catch {
        return false;
      }
    },
  };
}
/**
 * A matcher for a glob word against whole paths: segment by segment, since no
 * `*`, `?` or bracket expression matches `/`. Null when the word holds an
 * extended-glob group.
 */
function globMatcher(token: string): ((path: string) => boolean) | null {
  // Case-insensitively, on both sides: macOS resolves a path's literal parts
  // whatever their case, so `rm ~/.CLAUDE/settings.js*` reaches the settings.
  const segments = token.toLowerCase().split("/").map((segment) => globAtoms(segment));
  if (segments.some((atoms) => atoms === null)) return null;
  return (path: string): boolean => {
    const parts = path.toLowerCase().split("/");
    return parts.length === segments.length && parts.every((part, i) => globSegmentMatches(segments[i]!, part));
  };
}
function globPrefixNamesTarget(token: string, target: ProtectedPathTarget): boolean {
  if (!GLOB_METACHAR_RE.test(token)) return false;
  const matcher = globMatcher(token);
  if (matcher) {
    if (!target.globCandidates.some(matcher)) return false;
    return !target.globDecoys.some(matcher);
  }
  // Extended-glob groups go through a regex, with runs of `*` collapsed first.
  const pattern = "^" + compileGlobPattern(token.replace(/\*{2,}/g, "*"));
  let re: RegExp;
  try {
    re = new RegExp(pattern + "$", "i");
  } catch {
    return false;
  }
  // V8 compiles a pattern on its first use, so one too large to compile throws
  // here, not at `new RegExp`. A pattern that large is a literal far longer
  // than any path it could be tried against.
  try {
    if (!target.globCandidates.some((candidate) => re.test(candidate))) return false;
    return !target.globDecoys.some((decoy) => re.test(decoy));
  } catch {
    return false;
  }
}
/**
 * Every command-substitution body in a command, `$(…)` and backticked alike.
 *
 * A substitution runs its contents as a command of its own, so
 * `echo $(rm -rf ~/.failproofai)` deletes the state while presenting `echo` —
 * a mention command — as the head. Splitting on parentheses instead would have
 * cost the opposite case: `rm -rf $(ls -d ~/.failproofai)` is a real delete
 * whose INNER command only reads, and the outer `rm` has to keep denying. So
 * the bodies are pulled out and judged as commands as well as, not instead of,
 * the whole string.
 */
/** Substitution bodies one line is read with; past it the line is refused. */
const MAX_SUBSTITUTION_BODIES = 64;

/**
 * The whole commands a line runs before the one a substitution body sits in:
 * what moves the shell to where the body runs. Empty when there are none, or
 * when the body is not found as written.
 */
function commandsBefore(command: string, body: string): string {
  const at = command.indexOf(body);
  if (at <= 0) return "";
  const head = command.slice(0, at);
  const ranges = cutRanges(lexShell(head).splittable, PIPELINE_SEPARATORS);
  if (ranges.length <= 1) return "";
  return head.slice(0, ranges[ranges.length - 1][0]).replace(/[\s;&|]+$/, "");
}

function substitutionBodies(command: string): string[] {
  const bodies: string[] = [];
  for (let i = 0; i < command.length; i++) {
    // A backslash makes the next character literal in every quoting context:
    // `\`` and `\$(` never start a substitution.
    if (command[i] === "\\") {
      i++;
      continue;
    }
    if (command[i] === "`") {
      const close = command.indexOf("`", i + 1);
      if (close === -1) break;
      bodies.push(command.slice(i + 1, close));
      i = close;
      continue;
    }
    // `$(…)`, and the process substitutions `>(…)` and `<(…)`, which run their
    // body as a command just the same: `echo x > >(tee <path>)`.
    if (!((command[i] === "$" || command[i] === ">" || command[i] === "<") && command[i + 1] === "(")) continue;
    let depth = 1;
    let j = i + 2;
    for (; j < command.length && depth > 0; j++) {
      if (command[j] === "(") depth++;
      else if (command[j] === ")") depth--;
    }
    if (depth === 0) bodies.push(command.slice(i + 2, j - 1));
    i = j - 1;
  }
  return bodies;
}
/** An output redirect and the token it targets: `>f`, `> f`, `2>f`, `>>f`, `>|f`. */
const REDIRECT_TARGET_RE = /\d*>{1,2}\|?\s*("[^"]*"|'[^']*'|(?:\\.|[^\s;&|<>\\])+)/g;
/**
 * Strip the punctuation a shell consumes, so `(cd` reads as `cd`.
 *
 * Quotes come off for the same reason the brackets do, and they are the pair
 * that mattered: `bash -c 'cat ~/.failproofai/policies-config.json'` presented
 * a head of `'cat`, which is on no allowlist, so the guard denied a plain read
 * of the config through the most ordinary wrapper there is. Stripping them
 * cannot let a deleter past — `"rm"` unquotes to `rm`, which is still not a
 * reader.
 */
function bareToken(token: string): string {
  return token.replace(/^[(){}'"]+|[(){}'"]+$/g, "");
}
/**
 * Quotes only, for the glob scan.
 *
 * `bareToken` also drops `(`, `)`, `{` and `}`, because a shell group and a
 * subshell write them around a command. Every one of those characters is ALSO
 * how a pattern is spelled, and both spellings end the token with one: a brace
 * expansion (`~/.{fail*,zz}`) and an extended glob (`~/.f@(ailproofai)`) each
 * arrived here decapitated — an unterminated group that expands to nothing and
 * compiles to a pattern matching nothing. A closing character that really did
 * belong to a shell group leaves a word still carrying the literal path, which
 * the literal check reads, and `globCouldNameTarget` tries the stripped form too.
 */
function unquotedToken(token: string): string {
  return token.replace(/^['"]+|['"]+$/g, "");
}
/** The name a shell would exec, given a token: `/usr/bin/rm` → `rm`. */
function commandBasename(token: string): string {
  const bare = bareToken(token);
  return bare.slice(bare.lastIndexOf("/") + 1);
}
/**
 * `text` cut where the shell cuts words: at blanks outside quotes, a backslash
 * keeping the character after it. Quotes and backslashes stay in the words, so
 * `cp /tmp/x "my cfg.json"` has the destination `"my cfg.json"`, not `cfg.json"`.
 */
function shellSplit(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | "ansi" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      current += ch;
      if (ch === "\\" && quote !== "'" && i + 1 < text.length) current += text[++i];
      else if (ch === (quote === "ansi" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      current += ch + text[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch === "'" && text[i - 1] === "$" ? "ansi" : ch;
      current += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) words.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current) words.push(current);
  return words;
}
/**
 * Walk off everything a shell resolves before it settles on the command word,
 * and return the tokens from the command word on. Mirrors the walk in
 * `classifySelfInvocation` — the same prefixes hide a deleter that hid the
 * binary, and `xargs -0 rm -f` is the one that matters most here.
 */
function commandWords(simpleCommand: string): string[] {
  const tokens = shellSplit(simpleCommand.trim()).map(bareToken).filter(Boolean);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    // A quoted word in the command's place — a shell's `-c` program — is a
    // command line of its own: `bash -c 'cat x'` runs `cat`. An assignment
    // with a quoted value (`env "A=b c" cp …`) is still one assignment.
    if (/\s/.test(token) && !ENV_ASSIGNMENT_RE.test(token)) {
      const inner = shellSplit(token).map(bareToken).filter(Boolean);
      if (inner.length > 1) {
        tokens.splice(i, 1, ...inner);
        continue;
      }
    }
    // A redirect operator and, when it stands alone, the token it targets —
    // `> file` must not leave `file` sitting where the command word goes.
    if (/^\d*(?:>{1,2}\|?|<{1,3})/.test(token)) {
      i += /^\d*(?:>{1,2}\|?|<{1,3})$/.test(token) ? 2 : 1;
      continue;
    }
    const skippable =
      ENV_ASSIGNMENT_RE.test(token) ||
      token.startsWith("-") ||
      RUNNER_OPERAND_RE.test(token) ||
      SHELL_KEYWORD_PREFIXES.has(token) ||
      COMMAND_PREFIX_TOKENS.has(commandBasename(token));
    if (!skippable) break;
    i++;
  }
  // From the command word on, a redirect is no argument either: `cp /dev/null
  // ~/.claude/settings.json 2>/dev/null` copies onto the settings file, and a
  // copy's destination is its LAST word. The redirect is judged on its own,
  // by REDIRECT_TARGET_RE; `<(…)` and `>(…)` are arguments and stay.
  const words: string[] = [];
  for (let k = i; k < tokens.length; k++) {
    if (k > i && /^\d*(?:>{1,2}\|?|<{1,3})(?!\()/.test(tokens[k])) {
      if (/^\d*(?:>{1,2}\|?|<{1,3})$/.test(tokens[k])) k++;
      continue;
    }
    words.push(tokens[k]);
  }
  return words;
}
/** A redirect with its target as the shell reads it: quoted, escaped or glued, spaces and all. */
const REDIRECT_WITH_TARGET_RE = /(^|\s)\d*(?:>{1,2}\|?|<{1,3})(?!\()\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'\\])+/g;
/**
 * A simple command with its redirects blanked, so what is left is its
 * arguments: `cp /dev/null ~/.claude/settings.json 2> '/tmp/build log'` has
 * two, not a third called `log'`. Found in the splittable view, where a `>`
 * inside a quoted argument is already blank, and blanked at the same offsets
 * in the readable one. A redirect's target is judged on its own.
 */
function blankRedirects(readableSimple: string, splitSimple: string): string {
  let out = "";
  let pos = 0;
  for (const match of splitSimple.matchAll(REDIRECT_WITH_TARGET_RE)) {
    const start = match.index + match[1].length;
    const end = match.index + match[0].length;
    out += readableSimple.slice(pos, start) + " ".repeat(end - start);
    pos = end;
  }
  return pos === 0 ? readableSimple : out + readableSimple.slice(pos);
}
/**
 * True when this one simple command would destroy whatever it is pointed at.
 *
 * Reached only for a command that already names the protected target, so the
 * question is narrow: is this a read, or is it everything else.
 */
function simpleCommandDestroys(
  words: string[],
  namesState: (text: string) => boolean,
  target: ProtectedPathTarget,
  rawSimple: string,
  cwdInTarget = false,
  cwds: ReadonlyArray<string | undefined> = [undefined],
  valuesOfWord: (word: string) => string[] | null = () => null,
): boolean {
  if (words.length === 0) return false;
  const head = commandBasename(words[0]);
  const args = words.slice(1);

  // Every exemption below reads the command word as the tool it is named
  // after. A project's own `./cat` that writes "$1" is not that tool (#1105
  // bot review), so a word not known to be the real one exempts nothing.
  if (target.trustsCommand && !target.trustsCommand(words[0], rawSimple)) return true;

  // `find` is a read until one of its ACTIONS turns it into something else.
  // `-delete` is the miss that started all of this; `-exec` runs anything at
  // all, so it is judged by the command it hands the paths to, and an
  // unrecognised one is treated as destructive rather than waved through.
  if (head === "find") {
    if (args.some((a) => a === "-delete")) return true;
    // `-fprint <file>` and its siblings truncate the file they report INTO, so
    // `find /etc -fprint ~/.failproofai/policies-config.json` empties the config
    // while never descending into the state at all.
    if (args.some((a) => FIND_WRITE_ACTIONS.has(a))) return true;
    // EVERY `-exec`, not the first: `find … -exec cat {} + -o -exec rm {} +`
    // put a read in front of the deleter and walked past a findIndex.
    return args.some((a, i) => {
      if (!FIND_EXEC_ACTIONS.has(a)) return false;
      const command = args[i + 1] ?? "";
      if (!SAFE_EXEC_COMMANDS.has(commandBasename(command))) return true;
      if (target.trustsCommand !== undefined && !target.trustsCommand(command, "", true)) return true;
      // The command's own options can make even the real reader run code:
      // `-exec /usr/bin/rg --pre ./preprocess.sh . {} \;` ran a project script
      // over the settings file (#1105 automated review). It is judged as the
      // command it is, every rule included, up to the `;` or `+` that ends it.
      const end = args.findIndex((x, k) => k > i + 1 && /^(?:\\?;|\+)$/.test(x));
      const execWords = args.slice(i + 1, end === -1 ? undefined : end);
      return simpleCommandDestroys(execWords, namesState, target, execWords.join(" "), cwdInTarget, cwds, valuesOfWord);
    });
  }

  // `sed -i` edits in place — and so does the `w` command inside a script,
  // which needs no flag at all: `sed 's/a/b/w <state>' /etc/hosts` writes the
  // state without `-i` anywhere on the line.
  if (head === "sed") {
    // In place, alone or bundled: `-i`, `-i.bak`, `-Ei`, `-ni`, `--in-place`.
    if (args.some((a) => /^-(?!-)[A-Za-z]*i/.test(a) || a.startsWith("--in-place"))) return true;
    // Only the SCRIPT is read for `e`, `w` and `W`. Reading every word made a
    // file operand under `/workspaces/…` or `/Users/Wei/…` look like a `w`
    // command. A script read from a file (`-f`) cannot be checked at all.
    const scripts = sedScripts(rawSimple);
    if (scripts === null) return true;
    for (const script of scripts) {
      // `e` runs a shell command, as a command (`1e cp …`) or as the flag on
      // `s` (`s/x/y/e`), so a sed that reads nothing can still write anything.
      if (SED_RUNS_COMMAND_RE.test(script)) return true;
      // `w`/`W` write the rest of the line's text as a file name, glued on
      // (`s/a/b/w<path>`) or after a space; an address can stand in front.
      for (const [, file] of script.matchAll(SED_WRITE_FILE_RE)) {
        if (namesState(file.trim())) return true;
      }
    }
    return false;
  }

  // `yq -i` rewrites the file it reads, and reads JSON as readily as YAML.
  if (head === "yq") {
    if (args.some((a) => /^-[A-Za-z]*i/.test(a) || /^--in-?place/.test(a))) return true;
  }

  // `awk` can run a shell (`system("rm -rf …")`) or pipe into one, so its
  // program has to be read for those two, not just for the `>` the redirect
  // scan already catches.
  if (head === "awk" || head === "gawk" || head === "mawk") {
    // gawk's `inplace` extension rewrites every input file, loaded by flag
    // (`-i inplace`, `--include=inplace`) or from the program (`@include`).
    const inplace = args.some(
      (a, i) =>
        ((a === "-i" || a === "--include" || a === "@include") && /^inplace/.test(args[i + 1] ?? "")) ||
        /^(?:-iinplace|--include=inplace)/.test(a),
    );
    if (inplace || args.some((a) => /system\s*\(|\|\s*["']|\|&/.test(a))) return true;
    // `print > ARGV[1]` writes a file the program names only at run time, so
    // the redirect scan finds nothing to read. A program that prints AND holds
    // a `>` is treated as writing; a comparison beside a print is the cost.
    // String literals come out first, so a `}` or a `>` inside one neither ends
    // the statement nor counts as a redirect; a comparison BEFORE the print
    // (`$2 > 1 {print $1}`) is not one either.
    return quoteAwareWords(rawSimple).some((w) =>
      /\bprintf?\b[^;}\n]*>/.test(w.replace(/"(?:[^"\\]|\\.)*"/g, '""')),
    );
  }

  // `rg --pre <cmd>` runs a command over every file it searches.
  if ((head === "rg" || head === "ripgrep") && args.some((a) => a === "--pre" || a.startsWith("--pre="))) return true;

  // Copying the state OUT is a backup. Copying anything ONTO it — classically
  // `/dev/null` — empties it without naming a delete verb. The destination is
  // the last operand, unless `-t` names it instead: `cp -t ~/.failproofai
  // /dev/null` puts the destination FIRST and left the last operand innocent.
  if (COPY_COMMANDS.has(head)) {
    // `rsync --remove-source-files` deletes what it just copied, so the state
    // being the SOURCE — the shape that makes every other copy a backup — is
    // what makes this one a move.
    if (args.includes("--remove-source-files") && args.some((a) => namesState(a))) return true;
    // `cp -l` and `cp -s` make a hard or symbolic link instead of a copy, so
    // the protected file as SOURCE gets a second name that any later write
    // reaches it through: `cp -l ~/.claude/settings.json /tmp/x; echo … > /tmp/x`.
    const links = args.some((a) => /^-(?!-)[A-Za-z]*[ls]/.test(a) || a === "--link" || a === "--symbolic-link");
    if (head === "cp" && links && args.some((a) => !a.startsWith("-") && namesState(a))) return true;
    // `--parents` keeps each source's own path under the directory:
    // `cp --parents .claude/settings.json ~` writes ~/.claude/settings.json.
    const parents = head === "cp" && args.some((a) => a.length >= 4 && "--parents".startsWith(a));
    const landing = (dir: string, source: string): string => {
      const plain = stripShellQuoting(source);
      if (parents) return `${dir}/${plain.replace(/^(?:\.\/)+/, "").replace(/^\/+/, "")}`;
      const name = plain.replace(/\/+$/, "").split("/").pop() ?? "";
      const contents = name === "" || name === "." || name === ".." || (head === "rsync" && plain.endsWith("/"));
      return contents ? dir : `${dir}/${name}`;
    };
    const target = copyTargetDirectory(head, args);
    if (target) {
      // Every other operand is a source, and lands in the directory under its
      // own name: `cp -t ~/.claude /tmp/settings.json` writes the settings,
      // `cp -t ~/.claude /tmp/notes.md` and `cp -t /tmp/bak ~/.claude/settings.json` do not.
      const sources = args.filter((a, i) => !a.startsWith("-") && !target.values.has(i)).flatMap((source) => valuesOfWord(source) ?? [source]);
      return (valuesOfWord(target.dir) ?? [target.dir]).some((dir) => {
        const plainDir = stripShellQuoting(dir).replace(/\/+$/, "");
        return sources.some((source) => namesState(landing(plainDir, source)));
      });
    }
    const operands = args.filter((a) => !a.startsWith("-"));
    const destination = operands[operands.length - 1];
    if (destination === undefined) return false;
    // Into a directory that exists, each source lands under its own name:
    // `cp README.md ~/.claude` writes ~/.claude/README.md and nothing else. Not
    // with `-T`, which makes the directory the file; and a source's contents
    // (`dir/.`, rsync's `dir/`) land in the directory itself.
    const sources = operands.slice(0, -1).flatMap((source) => valuesOfWord(source) ?? [source]);
    const noTarget = args.some((a) => a === "--no-target-directory" || /^-(?!-)[A-Za-z]*T/.test(a));
    // A destination that is just `$D` reads as the directories D is given.
    const dirs = valuesOfWord(destination) ?? [destination];
    if (!noTarget && sources.length > 0 && dirs.every((dir) => cwds.some((cwd) => existingDirectory(dir, cwd)))) {
      return dirs.some((dir) => {
        const plainDir = stripShellQuoting(dir).replace(/\/+$/, "");
        return sources.some((source) => namesState(landing(plainDir, source)));
      });
    }
    return namesState(destination);
  }

  // `tee` writes every operand it is given and reads none of them.
  if (OPERAND_WRITE_COMMANDS.has(head)) {
    return args.some((a) => !a.startsWith("-") && namesState(a));
  }

  // `uniq INPUT OUTPUT` and `xxd IN OUT`: the second operand is written.
  if (SECOND_OPERAND_WRITERS.has(head)) {
    const operands = args.filter((a) => !a.startsWith("-"));
    return operands.length > 1 && namesState(operands[operands.length - 1]);
  }

  // `yq -i` edits in place.
  if (head === "yq" && args.some((a) => a === "-i" || a.startsWith("--inplace") || /^-[A-Za-z]*i[A-Za-z]*$/.test(a))) return true;

  // `git` normally carries the path as prose in a message or a body.
  if (head === "git") {
    const subcommand = gitSubcommand(args);
    const gitWords = quoteAwareCommandWords(rawSimple).words;
    // A relative output path lands in the repository `-C` names, joined as
    // written so a `..` after a link there is walked the way the kernel does.
    const repositories = gitRepositoryDirs(gitWords, cwds, valuesOfWord);
    const namesInRepository = (text: string): boolean =>
      namesState(text) ||
      (isRelativeShellWord(text) &&
        repositories.some((repository) => repository === GIT_REPOSITORY_LOST || namesState(`${repository}/${text}`)));
    // Output files, whatever the subcommand: `git log --output=<file>` writes
    // what `--format` says into it, and `-o` is the archive's or the patches'.
    if (writesViaOutputFlag("git", args, namesInRepository)) return true;
    if ((subcommand === "archive" || subcommand === "format-patch") && writesViaOutputFlag("git", args, namesInRepository, ["-o"])) {
      return true;
    }
    // Config that runs a command, judged by what it runs: `alias.x='!rm …'`
    // is a deleter, `core.pager=cat` is not.
    if (gitWords.some((w, i) => (gitWords[i - 1] === "-c" || gitWords[i - 1] === "--config-env") && GIT_CONFIG_RUNS_CODE_RE.test(w) && namesState(w))) {
      return true;
    }
    // Subcommands that run a command of their own, with nothing to say what it touches.
    if (subcommand === "rebase" && args.some((a) => a === "-x" || a === "--exec" || a.startsWith("--exec=") || /^-(?!-)[A-Za-z]*x/.test(a))) {
      return true;
    }
    if ((subcommand === "submodule" && args.includes("foreach")) || (subcommand === "bisect" && args.includes("run"))) return true;
    if (subcommand === "filter-branch" || subcommand === "filter-repo") return true;
    if ((subcommand === "difftool" || subcommand === "mergetool") && args.some((a) => a === "-x" || a === "--extcmd" || a.startsWith("--extcmd="))) {
      return true;
    }
    // `git config` writes `.git/config`; only `-f <file>` writes elsewhere.
    if (subcommand === "config") {
      return gitWords.some((w, i) => ((gitWords[i - 1] === "-f" || gitWords[i - 1] === "--file") && namesInRepository(w)) ||
        (w.startsWith("--file=") && namesInRepository(w.slice("--file=".length))));
    }
    // `restore --staged` alone touches the index, never the file on disk.
    const staged = args.some((a) => a === "--staged" || /^-(?!-)[A-Za-z]*S/.test(a));
    const worktree = args.some((a) => a === "--worktree" || /^-(?!-)[A-Za-z]*W/.test(a));
    if (subcommand === "restore" && staged && !worktree) return false;
    if (subcommand === undefined || !GIT_DESTRUCTIVE_SUBCOMMANDS.has(subcommand)) return false;
    return cwdInTarget || gitOperandsNameTarget(gitWords, subcommand, namesInRepository, /['"]/.test(rawSimple));
  }

  // A reader whose destination arrives as an option rather than as an operand.
  // Checked before the allowlist, or `sort -o <state> /dev/null` reads as the
  // `sort` it is named after.
  if (writesViaOutputFlag(head, args, namesState)) return true;

  if (STATE_READ_COMMANDS.has(head) || STATE_MENTION_COMMANDS.has(head)) return false;
  if (target.harmlessCommands?.has(head)) return false;
  return true;
}
/**
 * True when a flag on this command names the state as an output file.
 *
 * `sort -o`, `tree -o` and `curl -o` all take their destination as an option,
 * so nothing about the head or the operand order says they are writing — and
 * all three heads were on a list that said they only read. Short options bundle
 * (`curl -sfo <file>`), so the trailing letter is what decides — and a short
 * option can carry its value glued on (`sort -o<file>`, `curl -so<file>`).
 */
function writesViaOutputFlag(
  head: string,
  args: string[],
  namesState: (text: string) => boolean,
  flags: readonly string[] | undefined = OUTPUT_FLAG_COMMANDS[head],
): boolean {
  if (!flags) return false;
  const shortLetters = flags.filter((f) => /^-[A-Za-z]$/.test(f)).map((f) => f[1]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const long = flags.find((f) => f.startsWith("--") && arg.startsWith(`${f}=`));
    if (long && namesState(arg.slice(long.length + 1))) return true;
    const bundled = /^-[A-Za-z]+$/.test(arg) && shortLetters.includes(arg[arg.length - 1]);
    if ((flags.includes(arg) || bundled) && namesState(args[i + 1] ?? "")) return true;
    if (/^-[A-Za-z]/.test(arg)) {
      for (const letter of shortLetters) {
        const glued = arg.indexOf(letter, 1);
        if (glued > 0 && /^[A-Za-z]*$/.test(arg.slice(1, glued)) && glued < arg.length - 1) {
          if (namesState(arg.slice(glued + 1))) return true;
        }
      }
    }
  }
  return false;
}
/**
 * What the shell walk below protects, so one walk serves two targets.
 *
 * It was written for failproofai's own state. An agent's settings and hook
 * files need exactly the same reading of a command — which end of a copy the
 * path sits on, whether `sed` has `-i`, where a variable or a `cd` carries the
 * path — so the walk takes its target as a parameter instead of existing twice.
 */
interface ProtectedPathTarget {
  /** Whether a word, a value or a whole pipeline names the target as written. */
  namesLiteral(text: string): boolean;
  /**
   * Whether a program handed to an interpreter names the target. Defaults to
   * `namesLiteral`; the settings target also reads directory names as string
   * literals, which is how programs build those paths.
   */
  namesProgram?(program: string): boolean;
  /** Paths a glob has to be able to reach to count as aimed at the target. */
  globCandidates: readonly string[];
  /** Ordinary paths a glob aimed at the target must miss. */
  globDecoys: readonly string[];
  /** Heads that cannot write or remove the target, beyond the shared read and mention lists. */
  harmlessCommands?: ReadonlySet<string>;
  /**
   * Where the shell starts, when it is known. A relative word is resolved
   * against it — and against wherever a `cd` moves it — so
   * `cd ~/.claude && cp /tmp/x settings.json` names the file it writes.
   */
  cwd?: string;
  /**
   * Text every one of the target's paths contains somewhere. A relative word
   * is resolved only when it, or the directory the shell stands in, could be
   * one; the rest of a long command is not worth a path resolution per word.
   */
  hint?: RegExp;
  /**
   * Whether a command word is the tool it is named after, so a read or
   * mention exemption for that name may apply. `rawSimple` is the simple
   * command it heads, or empty. Without it every name is trusted.
   */
  trustsCommand?(word: string, rawSimple: string, pathLookup?: boolean): boolean;
  /**
   * Whether a word leads to the target through a symlink (relative to `cwd`
   * when relative). Asked of every word, ahead of `hint`, which reads only text.
   */
  namesThroughLinks?(word: string, cwd: string | undefined): boolean;
}
/** failproofai's own state. Names, not copies, so widening any of them widens the walk. */
const FAILPROOFAI_STATE_TARGET: ProtectedPathTarget = {
  namesLiteral: (text) => FAILPROOFAI_STATE_PATH_RE.test(text),
  globCandidates: STATE_GLOB_CANDIDATES,
  globDecoys: GLOB_DECOYS,
  hint: /failproof/i,
};
/**
 * `mkdir` and `touch` create, and neither can overwrite or remove a settings
 * file — while an agent making `.claude/commands/` is ordinary work.
 */
const AGENT_SETTINGS_HARMLESS_COMMANDS: ReadonlySet<string> = new Set(["mkdir", "touch"]);
/**
 * Every command word the settings walk can exempt by name, less the shell
 * builtins it trusts without PATH: what the hook CLI must carry the agent's
 * PATH for (agent-path.ts's `SETTINGS_READER_WORDS`, kept equal by a test).
 */
export const SETTINGS_WALK_PATH_HEADS: ReadonlySet<string> = new Set(
  [...STATE_READ_COMMANDS, ...STATE_MENTION_COMMANDS, ...AGENT_SETTINGS_HARMLESS_COMMANDS, ...SAFE_EXEC_COMMANDS].filter(
    (head) => !["cd", "pushd", "popd", "[", "[[", "]", "]]", ":", "read", "for", "select", "case", "done", "fi", "esac"].includes(head),
  ),
);
/**
 * Agents' settings and hook files (agent-settings-guard.ts), for a shell that
 * starts in `cwd`. `extraPaths` are settings files known for this session that
 * no shape describes (a config directory moved by `CLAUDE_CONFIG_DIR`).
 */
function agentSettingsShellTarget(
  cwd: string | undefined,
  extraPaths: readonly string[],
  trustsCommand?: (word: string, rawSimple: string, pathLookup?: boolean) => boolean,
): ProtectedPathTarget {
  const matcher = agentSettingsShellMatcher(extraPaths, cwd);
  return {
    namesLiteral: matcher.names,
    namesProgram: (program) => matcher.names(program) || programNamesAgentSettings(program),
    // A glob reaches a link's target too: `cp x /tmp/actual/prim*.json`.
    globCandidates: [...agentSettingsGlobCandidates(cwd, extraPaths), ...matcher.linkedFiles],
    globDecoys: agentSettingsGlobDecoys(cwd, GLOB_DECOYS),
    harmlessCommands: AGENT_SETTINGS_HARMLESS_COMMANDS,
    cwd,
    hint: matcher.hint,
    namesThroughLinks: matcher.throughLinks,
    trustsCommand,
  };
}
/**
 * Shell builtins and keywords on the read and mention lists. Bash runs its
 * builtin for these whatever PATH holds, unless a runner in front of it
 * (`env`, `xargs`, `sudo`, …) looks the name up on PATH instead.
 */
const SHELL_BUILTIN_READ_HEADS = new Set([
  "cd", "pushd", "popd", "echo", "printf", "test", "[", "[[", "]", "]]", "true", "false", ":", "pwd", "read",
  "for", "select", "case", "done", "fi", "esac",
]);
/** Runners the shell itself carries out, whatever PATH holds (bare names only). */
const SHELL_BUILTIN_RUNNERS = new Set(["exec", "command", "builtin", "eval", "time"]);
/** Words in front of a command that find it on PATH rather than as a builtin. */
const PATH_LOOKUP_RUNNERS = new Set([
  "exec", "env", "nohup", "setsid", "timeout", "nice", "stdbuf", "xargs", "sudo", "doas",
  "npx", "bunx", "pnpx", "npm", "pnpm", "yarn", "dlx", "run", "node", "bun", "deno",
]);
/**
 * Whether a settings-walk command word is the standard tool it is named after
 * (#1105 bot review; the state guard's F17 rule, `standardToolName`): a path
 * in /usr/bin or /bin, a bare name the AGENT's PATH finds there first, or a
 * shell builtin the shell runs as one. Nothing is, on a line that can change
 * what a command word runs (a function, an alias, a PATH assignment).
 */
function settingsReaderTrust(
  cmd: string,
  agentPath: string | undefined,
): (word: string, rawSimple: string, pathLookup?: boolean) => boolean {
  // Scanned on first use: most commands never reach a reader exemption, and
  // the scan is a second full pass over a command that may be very long.
  let redefined: boolean | undefined;
  const known = new Map<string, boolean>();
  const standard = (bare: string): boolean => {
    let trusted = known.get(bare);
    if (trusted === undefined) known.set(bare, (trusted = standardToolName(bare, agentPath) !== undefined));
    return trusted;
  };
  return (word, rawSimple, pathLookup = false) => {
    if ((redefined ??= redefinesCommandWords(cmd, scanShellCommands(cmd)))) return false;
    const bare = bareToken(word);
    const tokens = rawSimple === "" ? [] : shellSplit(rawSimple.trim()).map(bareToken);
    const at = tokens.indexOf(bare);
    const prefix = tokens.slice(0, at === -1 ? tokens.length : at);
    // Every runner in front runs first, with the reader as its argument: a
    // project's own `./env` or `./timeout` ahead of `/usr/bin/cat` can write
    // the file itself (#1105 bot review). Only the shell's own builtins pass
    // by name; any other runner must be the standard tool too.
    const runners = prefix.filter((t) => COMMAND_PREFIX_TOKENS.has(commandBasename(t)));
    if (runners.some((t) => !(SHELL_BUILTIN_RUNNERS.has(t) || standard(t)))) return false;
    // A builtin is the builtin only when the shell runs it: `find -exec echo`
    // and `env echo` look `echo` up on PATH, where a shadow can sit.
    if (
      !pathLookup &&
      !bare.includes("/") &&
      SHELL_BUILTIN_READ_HEADS.has(bare) &&
      !prefix.some((t) => PATH_LOOKUP_RUNNERS.has(commandBasename(t)))
    ) {
      return true;
    }
    return standard(bare);
  };
}
/**
 * The settings target read from wherever an agent may have started a command
 * without saying where: the session's matcher, plus a relative word resolved
 * against `AGENT_SETTINGS_ANYWHERE_ROOT` read as if that root were one of the
 * agents' config directories (`agentSettingsFromAnywhere`).
 */
function agentSettingsAnywhereTarget(base: ProtectedPathTarget, extraPaths: readonly string[]): ProtectedPathTarget {
  const fromAnywhere = agentSettingsFromAnywhere(base.namesLiteral, extraPaths);
  const names = (text: string): boolean => base.namesLiteral(text) || fromAnywhere(text);
  const throughLinks = base.namesThroughLinks;
  return {
    ...base,
    namesLiteral: names,
    namesProgram: (program) => names(program) || (base.namesProgram?.(program) ?? false),
    cwd: AGENT_SETTINGS_ANYWHERE_ROOT,
    // No link on disk is under a directory nobody knows; an absolute word is
    // looked up as the session's walk looks it up.
    namesThroughLinks:
      throughLinks &&
      ((word, cwd) =>
        cwd !== undefined && cwd.startsWith(AGENT_SETTINGS_ANYWHERE_ROOT.slice(0, 12)) && isRelativeShellWord(word)
          ? false
          : throughLinks(word, cwd)),
  };
}
/** Whether a shell tool's call names the directory it runs in (`cwd`, or Codex's `workdir`). */
function shellCwdReported(toolInput: Record<string, unknown> | undefined): boolean {
  const toolCwd = toolInput?.cwd ?? toolInput?.workdir;
  return typeof toolCwd === "string" && toolCwd !== "";
}
/** Interpreters that take a program inline or on stdin. Never readers. */
const INLINE_INTERPRETERS = "python[0-9.]*|pypy[0-9.]*|node|nodejs|bun|deno|perl|ruby|php|lua|osascript|pwsh|powershell";
const INLINE_INTERPRETER_RE = new RegExp(`^(?:${INLINE_INTERPRETERS})$`);
/**
 * A program handed to an interpreter on its command line: `python3 -c "…"`,
 * `node -e '…'`, `perl -pe '…'`, `deno eval "…"`, glued (`-c"…"`) or not.
 *
 * The program is not shell, but the walk splits it like shell — on every `;` —
 * so `python3 -c "import json; p='<path>'; json.dump(d, open(p,'w'))"` left the
 * path in a piece that reads as a bare assignment with no command in front of
 * it, and the interpreter's own piece named nothing. So the whole program is
 * judged as one: an interpreter is never on the read list, and naming the
 * target anywhere in its program is enough.
 *
 * Bounded on purpose: at most six words between the interpreter and its flag,
 * all on one line (a backslash-newline is joined first). An unbounded gap
 * re-scanned the rest of the input for every interpreter-shaped word.
 */
const INLINE_PROGRAM_RE = new RegExp(
  String.raw`(?:^|[\s;&|(\x60])(?:[^\s;&|()\x60]*/)?(?:${INLINE_INTERPRETERS})(?:[ \t]+[^\s;&|]+){0,6}?[ \t]+(?:-[A-Za-z]*[ceErp]|--eval=?|--print=?|--command=?|-Command|eval)[ \t]*("(?:[^"\\]|\\.)*"|'[^']*'|\$'(?:[^'\\]|\\.)*')`,
  "g",
);
/** Heads that run their quoted arguments, or a heredoc, as shell. */
const SHELL_HEADS: ReadonlySet<string> = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "eval", "source", ".", "su",
  "ssh", "docker", "podman", "kubectl", "watch",
]);
/** Shells and interpreters that read a program from stdin when given no script: `| sh`, `| node`. */
const STDIN_PROGRAM_HEADS: ReadonlySet<string> = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "node", "bun", "deno",
]);
/** Words a shell walks past before the command that receives the arguments. */
const MASK_TRANSPARENT_WORDS: ReadonlySet<string> = new Set([
  "sudo", "doas", "env", "nohup", "time", "timeout", "nice", "stdbuf", "setsid", "command", "builtin",
  "exec", "xargs", "then", "do", "else", "elif", "if", "while", "until", "!",
]);
/** Characters that steer the walk and mean nothing to the shell inside a quoted argument. */
const MASKABLE_IN_QUOTES = "\n\r;&|<>()";
/** Marks a word in the lexer's decoded words that holds an expansion. */
const UNKNOWN_IN_WORD = "\u0000";
/** What a quoted message holds and a quoted word does not. */
const NOT_IN_A_QUOTED_WORD = ` \t\v\f${MASKABLE_IN_QUOTES}`;
/** One command context: the top level, a `$(…)`, a backtick or a `( … )` subshell. */
interface LexCommandFrame {
  kind: "cmd";
  /** What closes it: `)` for `$(` and `(`, a backtick for a backtick, nothing for the top level. */
  closer: ")" | "`" | null;
  /** Opened by `$(` or a backtick: its output is spliced into the command around it. */
  substitution: boolean;
  /** The current simple command's head, once its first real word is read. */
  head: string | null;
  /** The current simple command's words so far (the first few). */
  words: string[];
  word: string;
  /**
   * The same words with their quotes undone — `'/tmp/example.md'` is
   * `/tmp/example.md`, `"-"` is `-` — for the heredoc analysis only. A word
   * holding an expansion carries UNKNOWN_IN_WORD and reads as unknown.
   */
  decodedWords: string[];
  decoded: string;
}
interface LexQuoteFrame {
  kind: "sq" | "dq" | "ansi";
  /** Blank separators inside: the command receiving this argument is not a shell. */
  mask: boolean;
  /** An expansion inside (`$X`, `$(…)`, a backtick): its text is not known. */
  expands?: boolean;
  /** Where the quoted text starts. */
  start: number;
  /**
   * Nothing inside so far that a message has and a word does not: no blank,
   * separator, escape or expansion. Such a quote is a quoted WORD, and
   * `commandsOnly` gives it back when it closes — `codex features disable
   * "hooks"` is that command whether or not `hooks` is quoted.
   */
  plain: boolean;
}
interface LexArithFrame {
  kind: "arith";
  depth: number;
}
/** `${…}`: part of one word, whatever spaces, `#`, `;` or `)` it holds. */
interface LexParamFrame {
  kind: "param";
  depth: number;
}
type LexFrame = LexCommandFrame | LexQuoteFrame | LexArithFrame | LexParamFrame;
/** A simple command as it ended: its head and its first words. */
interface LexEndedCommand {
  head: string | null;
  words: string[];
}
interface PendingHeredoc {
  delimiter: string;
  literal: boolean;
  /** `<<-`: leading tabs come off each body line before it is compared. */
  stripTabs: boolean;
  /** Index, in the line's ended commands, of the command the operator belongs to. */
  commandIndex: number;
  /** Inside a `$(…)`/backtick: the command the substitution is an argument of; undefined at the top level. */
  outer: LexEndedCommand | null | undefined;
}
/** What one pass over a command learns. Every string has the command's length. */
interface ShellLex {
  /** Comments and STORED heredoc bodies blanked; everything else as written. */
  readable: string;
  /** `readable`, with separators, redirects and parentheses inside quoted arguments blanked too. */
  splittable: string;
  /** The command with only LITERAL stored heredoc bodies blanked: where substitutions are looked for. */
  substitutionSource: string;
  /** `splittable` with ALL text inside a non-shell command's quoted arguments blanked: the commands alone. */
  commandsOnly: string;
  /** Bodies of heredocs that an interpreter reads as its program. */
  programBodies: string[];
}
function isShellHead(head: string | null | undefined): boolean {
  return head !== null && head !== undefined && SHELL_HEADS.has(head);
}
function isInterpreterHead(head: string | null | undefined): boolean {
  return head !== null && head !== undefined && INLINE_INTERPRETER_RE.test(head);
}
/** `cat`, `cat -` or `cat /dev/stdin`: copies its stdin and nothing else. */
function catReadsOnlyStdin(command: LexEndedCommand): boolean {
  return command.head === "cat" && command.words.slice(1).every((word) => word === "-" || word === "/dev/stdin");
}
/** `-F -`, `-F-`, `--file=/dev/stdin` and the like: a message read from stdin. */
function readsMessageFromStdin(words: string[], options: readonly string[]): boolean {
  const stdin = (value: string | undefined): boolean => value === "-" || value === "/dev/stdin";
  return words.some((word, i) => {
    if (options.includes(word)) return stdin(words[i + 1]);
    return options.some((option) => (option.startsWith("--") ? word === `${option}=-` || word === `${option}=/dev/stdin` : stdin(word.slice(option.length)) && word.startsWith(option)));
  });
}
/** `git commit|tag|notes … -F -`: the heredoc is the commit message. */
function gitTakesMessageFromStdin(command: LexEndedCommand): boolean {
  if (command.head !== "git") return false;
  const sub = command.words.slice(1).find((word) => !word.startsWith("-"));
  return (sub === "commit" || sub === "tag" || sub === "notes") && readsMessageFromStdin(command.words, ["-F", "--file"]);
}
/** `gh … --body-file -`: the heredoc is the body of an issue, a PR or a release. */
function ghTakesBodyFromStdin(command: LexEndedCommand): boolean {
  return command.head === "gh" && readsMessageFromStdin(command.words, ["--body-file", "-F"]);
}
/** Commands whose `$(cat <<'EOF' …)` argument is a message they store, never run. */
function outerStoresMessage(outer: LexEndedCommand | null | undefined): boolean {
  // Not `echo` or `printf`: their output is the body itself, and
  // `echo "$(cat <<'EOF' …)" > x.sh && sh x.sh` runs it.
  if (!outer || outer.head === null) return false;
  const sub = outer.words.slice(1).find((word) => !word.startsWith("-"));
  if (outer.head === "git") return sub === "commit" || sub === "tag" || sub === "notes" || sub === "merge";
  if (outer.head === "gh" || outer.head === "glab") return sub !== "alias" && sub !== "extension";
  return false;
}
/** A pipe into a shell or interpreter, or an eval/source, anywhere after `at`. */
const RUNS_TEXT_LATER_RE =
  /\|\s*(?:[^\s;&|()`<>]*\/)?(?:sh|bash|zsh|dash|ksh|ash|fish|python[0-9.]*|pypy[0-9.]*|node|nodejs|bun|deno|perl|ruby|php|lua|pwsh|powershell)(?=[\s;&|)]|$)|(?:^|[\s;&|(`])(?:eval|source)(?=\s)/;
/** The file a `cat > F` or `tee F` heredoc writes, or null. */
function heredocWritesFile(command: LexEndedCommand): string | null {
  const words = command.words;
  if (command.head === "cat") {
    for (let i = 1; i < words.length; i++) {
      const m = /^>{1,2}(.*)$/.exec(words[i]);
      if (m) return m[1] || words[i + 1] || null;
    }
    return null;
  }
  if (command.head === "tee") return words.slice(1).find((word) => !word.startsWith("-")) ?? null;
  return null;
}
/**
 * Whether a heredoc's body is text being STORED rather than read by anything
 * that acts on it — the only bodies the walk may skip.
 *
 * An allowlist, because the other direction failed: `git apply <<EOF`,
 * `xargs rm <<EOF`, `while read f; … done <<EOF` and `cat > x.sh <<EOF; bash
 * x.sh` all use their body, and skipping "everything but a shell" hid every one
 * of them. What is left is the message shapes agents write — a `$(cat <<'EOF'
 * …)` handed to `git commit -m`, `gh` or `echo`, a message `git commit -F -` or
 * `gh … --body-file -` reads from stdin (directly or through `cat |`) — and a
 * file written by `cat > F` or `tee F` that nothing in the same command runs.
 * Anything that later pipes into a shell, `eval`s or `source`s keeps its body.
 */
function heredocIsStoredText(
  doc: PendingHeredoc,
  own: LexEndedCommand,
  /** How many commands follow `own` on its line, and the first of them. */
  downstream: { count: number; next: LexEndedCommand | undefined },
  later: { runsText: boolean; names: { has(name: string): boolean } },
  substitutionBody: boolean,
): boolean {
  if (later.runsText) return false;
  if (downstream.count === 0) {
    if (catReadsOnlyStdin(own)) {
      // Inside a substitution whose text the outer command stores; or a body
      // being judged on its own (depth 1), whose outer command was judged with it.
      if (doc.outer !== undefined ? outerStoresMessage(doc.outer) : substitutionBody) return true;
    }
    if (gitTakesMessageFromStdin(own) || ghTakesBodyFromStdin(own)) return true;
    const file = doc.outer === undefined ? heredocWritesFile(own) : null;
    if (file) {
      const name = file.slice(file.lastIndexOf("/") + 1);
      return name.length > 0 && !later.names.has(name);
    }
    return false;
  }
  return (
    downstream.count === 1 &&
    downstream.next !== undefined &&
    catReadsOnlyStdin(own) &&
    (gitTakesMessageFromStdin(downstream.next) || ghTakesBodyFromStdin(downstream.next))
  );
}
/**
 * A heredoc delimiter word, read the way the shell reads it: quotes and
 * backslashes come off, and any of them makes the body literal. `<<E\OF` is
 * `EOF`, and so is `<<"EOF"`; `<<"EOF"x` is `EOFx`.
 */
function readHeredocDelimiter(
  text: string,
  from: number,
): { delimiter: string; literal: boolean; stripTabs: boolean; end: number } | null {
  let j = from;
  const stripTabs = text[j] === "-";
  if (stripTabs) j++;
  while (text[j] === " " || text[j] === "\t") j++;
  let delimiter = "";
  let literal = false;
  while (j < text.length) {
    const c = text[j];
    if (c === "'") {
      literal = true;
      const close = text.indexOf("'", j + 1);
      const end = close === -1 ? text.length : close;
      delimiter += text.slice(j + 1, end);
      j = end + 1;
      continue;
    }
    if (c === '"') {
      literal = true;
      let k = j + 1;
      for (; k < text.length && text[k] !== '"'; k++) {
        if (text[k] === "\\" && k + 1 < text.length) k++;
        delimiter += text[k];
      }
      j = k + 1;
      continue;
    }
    if (c === "\\") {
      literal = true;
      if (j + 1 < text.length) delimiter += text[j + 1];
      j += 2;
      continue;
    }
    if (/\s/.test(c) || ";&|<>()".includes(c)) break;
    delimiter += c;
    j++;
  }
  // `<<''` and `<<""` are heredocs too, ended by the first empty line.
  return delimiter || literal ? { delimiter, literal, stripTabs, end: j } : null;
}
/**
 * One linear pass over a command, as a shell would read it: quotes, `$'…'`,
 * `${…}`, `$(…)` and backticks (also inside double quotes), `$((…))`,
 * `( … )` subshells, comments, and heredocs with their bodies.
 *
 * The regexes this replaced read `<<word` inside a quoted string, a comment, a
 * here-string or `$((1<<n))` as a heredoc and skipped the commands after it;
 * read an apostrophe inside a comment as a quote and joined the next line to
 * the comment's command; and rescanned the line for every quote, which made a
 * long `printf` quadratic. `substitutionBody` is set when the text is the body
 * of a `$(…)` judged on its own, whose outer command was judged with it.
 */
function lexShell(text: string, substitutionBody = false): ShellLex {
  const n = text.length;
  // Which outputs blank each position: one byte per character rather than four
  // arrays of one-character strings, which made each pass allocate dozens of
  // bytes per character of the command.
  const READABLE = 1;
  const SPLITTABLE = 2;
  const SUBSTITUTION = 4;
  const COMMANDS = 8;
  const blanks = new Uint8Array(n);
  const blankAt = (k: number, outputs: number): void => {
    if (k < n) blanks[k] |= outputs;
  };
  const programBodies: string[] = [];
  const newCommand = (closer: ")" | "`" | null, substitution: boolean): LexCommandFrame => ({
    kind: "cmd", closer, substitution, head: null, words: [], word: "", decodedWords: [], decoded: "",
  });
  const stack: LexFrame[] = [newCommand(null, false)];
  const pending: PendingHeredoc[] = [];
  // Commands ended since the first pending heredoc on this line, in order: a
  // heredoc's own command, then the ones its output is piped to. One list per
  // line, so many operators on one line stay linear.
  const lineCommands: LexEndedCommand[] = [];

  const commandFrame = (): LexCommandFrame => {
    for (let k = stack.length - 1; k >= 0; k--) {
      const frame = stack[k];
      if (frame.kind === "cmd") return frame;
    }
    return stack[0] as LexCommandFrame;
  };
  const outerCommand = (): LexEndedCommand | null | undefined => {
    // The substitution frame closest to the top, then the command below it.
    for (let k = stack.length - 1; k >= 0; k--) {
      const frame = stack[k];
      if (frame.kind !== "cmd") continue;
      if (!frame.substitution) return undefined;
      for (let j = k - 1; j >= 0; j--) {
        const below = stack[j];
        if (below.kind === "cmd") return { head: below.head ?? (below.word ? commandBasename(below.word) : null), words: knownWords(below.decodedWords) };
      }
      return null;
    }
    return undefined;
  };
  const endWord = (frame: LexCommandFrame): void => {
    if (!frame.word) return;
    if (frame.words.length < 32) {
      frame.words.push(frame.word);
      frame.decodedWords.push(frame.decoded);
    }
    frame.decoded = "";
    if (frame.head === null) {
      const base = commandBasename(frame.word);
      const skipped =
        ENV_ASSIGNMENT_RE.test(frame.word) || frame.word.startsWith("-") || RUNNER_OPERAND_RE.test(frame.word) ||
        MASK_TRANSPARENT_WORDS.has(base);
      if (!skipped) frame.head = base;
    }
    frame.word = "";
  };
  const endCommand = (frame: LexCommandFrame): void => {
    endWord(frame);
    if (pending.length > 0) lineCommands.push({ head: frame.head, words: knownWords(frame.decodedWords) });
    frame.head = null;
    frame.words = [];
    frame.decodedWords = [];
  };
  const quoteMask = (frame: LexCommandFrame): boolean => frame.head !== null && !isShellHead(frame.head);
  // A word whose text an expansion decides is not known: empty, as before.
  const knownWords = (words: readonly string[]): string[] => words.map((w) => (w.includes(UNKNOWN_IN_WORD) ? "" : w));
  // A closing quote hands its text, quotes undone, to the word it is part of.
  const decodeQuote = (frame: LexQuoteFrame, end: number): void => {
    const owner = stack[stack.length - 2];
    if (owner?.kind !== "cmd") return;
    const raw = text.slice(frame.start, end);
    if (frame.expands) owner.decoded += UNKNOWN_IN_WORD;
    else if (frame.kind === "sq") owner.decoded += raw;
    else if (frame.kind === "ansi") owner.decoded += decodeAnsiC(raw);
    else owner.decoded += raw.replace(/\\([\\"$`])/g, "$1").replace(/\\\n/g, "");
  };
  const closeQuote = (frame: LexQuoteFrame, end: number): void => {
    if (!frame.mask || !frame.plain) return;
    for (let k = frame.start; k < end; k++) blanks[k] &= ~COMMANDS;
  };
  const blankStored = (start: number, end: number, literal: boolean): void => {
    for (let k = start; k < end; k++) {
      if (text[k] === "\n") continue;
      blankAt(k, READABLE | SPLITTABLE | COMMANDS | (literal ? SUBSTITUTION : 0));
    }
  };
  // Whether anything from `pos` on pipes into a shell or `eval`s, and whether
  // a file name appears from `pos` on. `pos` only grows, and each answer comes
  // from a scan that never goes back over text: the next match of
  // RUNS_TEXT_LATER_RE, and the last place each name appears. `pos` follows a
  // newline, which stands in for the start of the text the regex once saw.
  let nextRunsText = -2;
  let lastNamed: Map<string, number> | undefined;
  // Later words an expansion builds (`bash /tmp/exam$X`), as patterns over the
  // names they could make; past the cap, every name counts as used.
  let wildNames: Array<{ at: number; atoms: GlobAtom[] }> = [];
  let wildOverflowAt = -1;
  const runsTextFrom = (pos: number): boolean => {
    if (nextRunsText === -1) return false;
    if (nextRunsText >= pos - 1) return true;
    const scan = new RegExp(RUNS_TEXT_LATER_RE.source, "g");
    scan.lastIndex = Math.max(0, pos - 1);
    nextRunsText = scan.exec(text)?.index ?? -1;
    return nextRunsText !== -1;
  };
  const namedFrom = (name: string, pos: number): boolean => {
    if (lastNamed === undefined) {
      lastNamed = new Map();
      // Words as the shell hands them over, quotes undone: `bash
      // /tmp/exam'ple.md'` runs /tmp/example.md.
      // A word built by an expansion, a glob or braces names whatever it can
      // expand to: `bash /tmp/exa*`, `bash /tmp/{example,x}.md`, `bash
      // /tmp/exam$X`. Each is a glob over names (an expansion is a `*`),
      // matched by the same no-backtracking walk as every other glob here.
      for (const { word, at } of decodedWordsAt(text)) {
        const forms = word.includes("{") ? expandBraces(word) : [word];
        if (forms.length > 64) {
          wildOverflowAt = Math.max(wildOverflowAt, at);
          continue;
        }
        for (const form of forms) {
          const base = form.slice(form.lastIndexOf("/") + 1);
          if (!EXPANSION_IN_WORD_RE.test(base) && !GLOB_METACHAR_RE.test(base)) {
            lastNamed.set(base, at);
            continue;
          }
          const atoms = globAtoms(base.replace(EXPANSIONS_IN_NAME_RE, "*"));
          if (atoms !== null && wildNames.length < 256) wildNames.push({ at, atoms });
          else wildOverflowAt = Math.max(wildOverflowAt, at);
        }
      }
    }
    if ((lastNamed.get(name) ?? -1) >= pos || wildOverflowAt >= pos) return true;
    return wildNames.some((wild) => wild.at >= pos && globSegmentMatches(wild.atoms, name));
  };
  /** Read every pending heredoc's body, starting at `at`; return where lexing resumes. */
  const consumeBodies = (at: number): number => {
    let pos = at;
    const spans: Array<{ doc: PendingHeredoc; start: number; end: number }> = [];
    for (const doc of pending.splice(0)) {
      let bodyEnd = n;
      let next = n;
      for (let line = pos; line <= n; ) {
        const end = text.indexOf("\n", line);
        const content = text.slice(line, end === -1 ? n : end);
        // The line must BE the delimiter: `EOF ` and `  EOF` are body text.
        if ((doc.stripTabs ? content.replace(/^\t+/, "") : content) === doc.delimiter) {
          bodyEnd = line;
          next = end === -1 ? n : end + 1;
          break;
        }
        if (end === -1) break;
        line = end + 1;
      }
      spans.push({ doc, start: pos, end: bodyEnd });
      pos = next;
    }
    // What runs after the bodies, once for every heredoc on the line (a check
    // per heredoc made thousands of operators on one line quadratic), and
    // looked up rather than read: reading the rest of the text again for each
    // line of heredocs made a script of them quadratic.
    const later = { runsText: runsTextFrom(pos), names: { has: (name: string) => namedFrom(name, pos) } };
    // Whether an interpreter runs at or after each command of the line, read
    // once from the end. Copying and scanning the rest of the line for every
    // heredoc made a line of thousands of them quadratic.
    const interpreterFrom = new Array<boolean>(lineCommands.length + 1).fill(false);
    for (let k = lineCommands.length - 1; k >= 0; k--) {
      interpreterFrom[k] = interpreterFrom[k + 1] || isInterpreterHead(lineCommands[k].head);
    }
    for (const { doc, start, end } of spans) {
      const own = lineCommands[doc.commandIndex] ?? { head: null, words: [] };
      const downstream = { count: Math.max(0, lineCommands.length - doc.commandIndex - 1), next: lineCommands[doc.commandIndex + 1] };
      if (heredocIsStoredText(doc, own, downstream, later, substitutionBody)) blankStored(start, end, doc.literal);
      else if (isInterpreterHead(own.head) || interpreterFrom[doc.commandIndex + 1] === true) {
        programBodies.push(text.slice(start, end));
      }
    }
    lineCommands.length = 0;
    return pos;
  };

  let i = 0;
  while (i < n) {
    const ch = text[i];
    const frame = stack[stack.length - 1];
    if (frame.kind === "sq") {
      if (ch === "'") {
        closeQuote(frame, i);
        decodeQuote(frame, i);
        stack.pop();
      } else if (frame.mask) {
        if (MASKABLE_IN_QUOTES.includes(ch)) blankAt(i, SPLITTABLE);
        if (ch !== "\n") blankAt(i, COMMANDS);
        if (frame.plain && NOT_IN_A_QUOTED_WORD.includes(ch)) frame.plain = false;
      }
      i++;
      continue;
    }
    if (frame.kind === "ansi") {
      if (ch === "\\") {
        frame.plain = false;
        if (frame.mask) {
          blankAt(i, COMMANDS);
          if (i + 1 < n && text[i + 1] !== "\n") blankAt(i + 1, COMMANDS);
        }
        i += 2;
        continue;
      }
      if (ch === "'") {
        closeQuote(frame, i);
        decodeQuote(frame, i);
        stack.pop();
      } else if (frame.mask) {
        if (MASKABLE_IN_QUOTES.includes(ch)) blankAt(i, SPLITTABLE);
        if (ch !== "\n") blankAt(i, COMMANDS);
        if (frame.plain && NOT_IN_A_QUOTED_WORD.includes(ch)) frame.plain = false;
      }
      i++;
      continue;
    }
    if (frame.kind === "arith") {
      if (ch === "(") frame.depth++;
      else if (ch === ")") {
        if (frame.depth === 0 && text[i + 1] === ")") {
          blankAt(i, SPLITTABLE);
          blankAt(i + 1, SPLITTABLE);
          stack.pop();
          i += 2;
          continue;
        }
        frame.depth = Math.max(0, frame.depth - 1);
      }
      i++;
      continue;
    }
    if (frame.kind === "param") {
      // Nothing inside `${…}` separates, redirects, opens a subshell or starts
      // a comment: `${X:- #}; rm …` runs the `rm`.
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "'" || ch === '"') {
        stack.push({ kind: ch === "'" ? "sq" : "dq", mask: true, start: i + 1, plain: true });
        i++;
        continue;
      }
      if (ch === "$" && text[i + 1] === "(") {
        stack.push(newCommand(")", true));
        blankAt(i + 1, SPLITTABLE);
        i += 2;
        continue;
      }
      if (ch === "{") frame.depth++;
      else if (ch === "}") {
        if (frame.depth === 0) {
          stack.pop();
          i++;
          continue;
        }
        frame.depth--;
      } else if (MASKABLE_IN_QUOTES.includes(ch)) blankAt(i, SPLITTABLE);
      i++;
      continue;
    }
    if (frame.kind === "dq") {
      if (ch === "\\") {
        frame.plain = false;
        if (frame.mask) {
          blankAt(i, COMMANDS);
          if (i + 1 < n && text[i + 1] !== "\n") blankAt(i + 1, COMMANDS);
        }
        i += 2;
        continue;
      }
      if (ch === '"') {
        closeQuote(frame, i);
        decodeQuote(frame, i);
        stack.pop();
        i++;
        continue;
      }
      if (ch === "`" || (ch === "$" && (text[i + 1] === "(" || text[i + 1] === "{"))) frame.plain = false;
      if (ch === "`" || (ch === "$" && /[A-Za-z_({0-9@*#?$!-]/.test(text[i + 1] ?? ""))) frame.expands = true;
      // The parentheses of `$(…)` and `$((…))` open no subshell: blanked where
      // the walk counts subshells, so a `cd "$(dirname …)"` keeps its reach.
      if (ch === "$" && text[i + 1] === "(" && text[i + 2] === "(") {
        stack.push({ kind: "arith", depth: 0 });
        blankAt(i + 1, SPLITTABLE);
        blankAt(i + 2, SPLITTABLE);
        i += 3;
        continue;
      }
      if (ch === "$" && text[i + 1] === "(") {
        stack.push(newCommand(")", true));
        blankAt(i + 1, SPLITTABLE);
        i += 2;
        continue;
      }
      if (ch === "$" && text[i + 1] === "{") {
        stack.push({ kind: "param", depth: 0 });
        i += 2;
        continue;
      }
      if (ch === "`") {
        stack.push(newCommand("`", true));
        i++;
        continue;
      }
      if (frame.mask) {
        if (MASKABLE_IN_QUOTES.includes(ch)) blankAt(i, SPLITTABLE);
        if (ch !== "\n") blankAt(i, COMMANDS);
        if (frame.plain && NOT_IN_A_QUOTED_WORD.includes(ch)) frame.plain = false;
      }
      i++;
      continue;
    }

    // A command context.
    const command = frame as LexCommandFrame;
    if (ch === "\\") {
      // A backslash-newline joins lines; any other escaped character is literal.
      if (text[i + 1] !== "\n") {
        command.word += text[i + 1] ?? "";
        command.decoded += text[i + 1] ?? "";
      }
      i += 2;
      continue;
    }
    if (ch === "`" && command.closer === "`") {
      endCommand(command);
      stack.pop();
      commandFrame().word += "q";
      commandFrame().decoded += UNKNOWN_IN_WORD;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || (ch === "$" && text[i + 1] === "'")) {
      stack.push({
        kind: ch === "'" ? "sq" : ch === '"' ? "dq" : "ansi",
        mask: quoteMask(command),
        start: i + (ch === "$" ? 2 : 1),
        plain: true,
      });
      command.word += "q";
      i += ch === "$" ? 2 : 1;
      continue;
    }
    if (ch === "$" && text[i + 1] === "(" && text[i + 2] === "(") {
      stack.push({ kind: "arith", depth: 0 });
      blankAt(i + 1, SPLITTABLE);
      blankAt(i + 2, SPLITTABLE);
      command.word += "q";
      command.decoded += UNKNOWN_IN_WORD;
      i += 3;
      continue;
    }
    if (ch === "$" && text[i + 1] === "(") {
      stack.push(newCommand(")", true));
      blankAt(i + 1, SPLITTABLE);
      command.word += "q";
      command.decoded += UNKNOWN_IN_WORD;
      i += 2;
      continue;
    }
    if (ch === "$" && text[i + 1] === "{") {
      stack.push({ kind: "param", depth: 0 });
      command.word += "q";
      command.decoded += UNKNOWN_IN_WORD;
      i += 2;
      continue;
    }
    if (ch === "`") {
      stack.push(newCommand("`", true));
      command.word += "q";
      command.decoded += UNKNOWN_IN_WORD;
      i++;
      continue;
    }
    if (ch === "#" && command.word === "") {
      // A comment runs to the end of the line, and nothing in it is shell.
      let j = i;
      for (; j < n && text[j] !== "\n"; j++) {
        blankAt(j, READABLE | SPLITTABLE | COMMANDS);
      }
      i = j;
      continue;
    }
    if (ch === "(") {
      endWord(command);
      stack.push(newCommand(")", false));
      i++;
      continue;
    }
    if (ch === ")") {
      if (command.closer === ")") {
        endCommand(command);
        stack.pop();
        if (command.substitution) {
          blankAt(i, SPLITTABLE);
          commandFrame().word += "q";
        }
      }
      i++;
      continue;
    }
    if (ch === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && text[i - 1] !== "<") {
      const op = readHeredocDelimiter(text, i + 2);
      if (op) {
        endWord(command);
        pending.push({
          delimiter: op.delimiter,
          literal: op.literal,
          stripTabs: op.stripTabs,
          commandIndex: lineCommands.length,
          outer: outerCommand(),
        });
        i = op.end;
        continue;
      }
    }
    if (ch === "\n") {
      endCommand(command);
      i = pending.length > 0 ? consumeBodies(i + 1) : i + 1;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|") {
      endCommand(command);
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      endWord(command);
      i++;
      continue;
    }
    command.word += ch;
    command.decoded += ch;
    i++;
  }
  if (pending.length > 0) {
    endCommand(commandFrame());
    consumeBodies(n);
  }
  // Each output is the text with its blanked positions turned into spaces, or
  // the text itself when nothing in it was blanked.
  const render = (output: number): string => {
    let out = "";
    let from = 0;
    let blanked = false;
    for (let k = 0; k < n; ) {
      if ((blanks[k] & output) === 0) {
        k++;
        continue;
      }
      let end = k;
      while (end < n && (blanks[end] & output) !== 0) end++;
      out += text.slice(from, k) + " ".repeat(end - k);
      from = end;
      k = end;
      blanked = true;
    }
    return blanked ? out + text.slice(from) : text;
  };
  return {
    readable: render(READABLE),
    splittable: render(SPLITTABLE),
    substitutionSource: render(SUBSTITUTION),
    commandsOnly: render(COMMANDS),
    programBodies,
  };
}
/**
 * Index past the end of a `$(…)`, `${…}` or backtick that starts at `i`,
 * quotes inside it included: what the shell keeps inside one word.
 */
function endOfExpansion(text: string, i: number): number {
  if (text[i] === "`") {
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === "`") return j + 1;
    }
    return text.length;
  }
  const open = text[i + 1];
  const close = open === "(" ? ")" : "}";
  let depth = 0;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\\") {
      j++;
      continue;
    }
    if (c === "'") {
      const end = text.indexOf("'", j + 1);
      if (end === -1) return text.length;
      j = end;
      continue;
    }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return text.length;
}
/**
 * A simple command's words the way the shell will split them: whitespace
 * outside quotes and expansions separates, and quotes and backslash escapes
 * come off. `$(…)`, `${…}` and backticks stay whole, as written, so
 * `cd $(echo ~/.claude)` has one operand.
 */
function quoteAwareWords(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      const end = close === -1 ? text.length : close;
      current += text.slice(i + 1, end);
      inWord = true;
      i = end;
      continue;
    }
    if (ch === "$" && text[i + 1] === "'") {
      let j = i + 2;
      let body = "";
      for (; j < text.length && text[j] !== "'"; j++) {
        if (text[j] === "\\" && j + 1 < text.length) {
          body += text[j] + text[j + 1];
          j++;
        } else body += text[j];
      }
      current += decodeAnsiC(body);
      inWord = true;
      i = j;
      continue;
    }
    if ((ch === "$" && (text[i + 1] === "(" || text[i + 1] === "{")) || ch === "`") {
      const end = endOfExpansion(text, i);
      current += text.slice(i, end);
      inWord = true;
      i = end - 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === "$" && (text[j + 1] === "(" || text[j + 1] === "{")) {
          const end = endOfExpansion(text, j);
          current += text.slice(j, end);
          j = end - 1;
        } else if (text[j] === "\\" && j + 1 < text.length && '"\\$`\n'.includes(text[j + 1])) {
          current += text[j + 1];
          j++;
        } else current += text[j];
      }
      inWord = true;
      i = j;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      current += text[i + 1];
      inWord = true;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inWord) words.push(current);
      current = "";
      inWord = false;
      continue;
    }
    current += ch;
    inWord = true;
  }
  if (inWord) words.push(current);
  return words;
}
/**
 * The words of a simple command from its head on, the prefixes a shell walks
 * past dropped. `viaXargs`: an `xargs` stood among those prefixes.
 * `readsStdinProgram`: the command is a bare shell or interpreter, which runs
 * whatever is piped into it (`echo '…' | sh`).
 */
function quoteAwareCommandWords(simple: string): { words: string[]; viaXargs: boolean; readsStdinProgram: boolean } {
  const all = quoteAwareWords(simple);
  let viaXargs = false;
  let shell = false;
  let i = 0;
  for (; i < all.length; i++) {
    const word = all[i];
    const base = commandBasename(word);
    if (base === "xargs") viaXargs = true;
    if (STDIN_PROGRAM_HEADS.has(base)) shell = true;
    const skippable =
      ENV_ASSIGNMENT_RE.test(word) || word.startsWith("-") || RUNNER_OPERAND_RE.test(word) ||
      SHELL_KEYWORD_PREFIXES.has(word) || COMMAND_PREFIX_TOKENS.has(base);
    if (!skippable) break;
  }
  const words = all.slice(i);
  return { words, viaXargs, readsStdinProgram: shell && words.length === 0 };
}
/** `e`: sed runs a shell command, as a command (`1e cp …`) or as the flag on `s` (`s/x/y/e`). */
const SED_RUNS_COMMAND_RE = /(?:^|[;{}\s/0-9$,!])[ \t]*[gpIiMm0-9]*e[gpIiMm0-9]*(?=$|[\s;}])/;
/** `w` and `W`: sed writes the rest of the line's text as a file name, glued on or after a space. */
const SED_WRITE_FILE_RE = /(?:^|[;{}\s/0-9$,!])[ \t]*[gpIiMm0-9]*[wW][ \t]*([^\n]+)/g;
/**
 * The script texts a `sed` command runs: each `-e`/`--expression` value, or the
 * first operand when there is none. Null when a script comes from a file
 * (`-f`), which cannot be read from here. Options that take a value
 * (`-l <n>`, `--line-length <n>`) take it, so the value is never the script.
 */
function sedScripts(rawSimple: string): string[] | null {
  const words = quoteAwareWords(rawSimple);
  const at = words.findIndex((w) => commandBasename(w) === "sed");
  if (at === -1) return [];
  const scripts: string[] = [];
  let explicit = false;
  for (let i = at + 1; i < words.length; i++) {
    const a = words[i];
    if (a === "-e" || a === "--expression") {
      scripts.push(words[++i] ?? "");
      explicit = true;
      continue;
    }
    if (a.startsWith("--expression=")) {
      scripts.push(a.slice("--expression=".length));
      explicit = true;
      continue;
    }
    if (a === "--file" || a.startsWith("--file=") || /^-(?!-)[A-Za-z]*f/.test(a)) return null;
    if (a === "-l" || a === "--line-length") {
      i++;
      continue;
    }
    if (/^-(?!-)[A-Za-z]*e$/.test(a)) {
      scripts.push(words[++i] ?? "");
      explicit = true;
      continue;
    }
    if (/^-(?!-)[A-Za-z]*e./.test(a)) {
      scripts.push(a.slice(a.indexOf("e") + 1));
      explicit = true;
      continue;
    }
    if (a.startsWith("-")) continue;
    if (!explicit && scripts.length === 0) scripts.push(a);
  }
  return scripts;
}
/**
 * `text` with each expansion — `$VAR`, `${…}`, `$(…)`, backticks — turned into
 * `*`, a pattern that reaches at least every word the shell could produce:
 * `~/.claude/settings$X.json`, `~/.clau${X}de/settings.json`,
 * `settings$( true ).json` and `~/.fa${X:-ilproofai}` all reach their file, and
 * are tried against it like any other glob. Spliced before the text is cut into
 * words, so an expansion holding a space stays in its word; an expansion
 * standing alone becomes a bare `*`, which the decoys keep from naming
 * anything.
 *
 * One pass with a bracket stack, so nesting and length cost nothing extra: a
 * regex bounded to keep unclosed `${` linear also let an expansion longer than
 * its bound through unspliced. An unclosed one stays as written.
 */
function spliceWordExpansions(text: string, commandSubstitutionsOnly = false): string {
  const spans: Array<[number, number]> = [];
  const stack: Array<{ close: string; start: number; expansion: boolean }> = [];
  // How many of those are expansions: asking the stack each time made literal
  // parentheses followed by `$NAME`s quadratic.
  let openExpansions = 0;
  const outermost = (): boolean => openExpansions === 0;
  let backtick = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") {
      if (backtick === -1) backtick = i;
      else {
        if (outermost()) spans.push([backtick, i + 1]);
        backtick = -1;
      }
      continue;
    }
    if (backtick !== -1) continue;
    if (ch === "$" && (text[i + 1] === "{" || text[i + 1] === "(")) {
      const brace = text[i + 1] === "{";
      const expansion = !(brace && commandSubstitutionsOnly);
      stack.push({ close: brace ? "}" : ")", start: i, expansion });
      if (expansion) openExpansions++;
      i++;
      continue;
    }
    if (ch === "$" && !commandSubstitutionsOnly && /[A-Za-z_]/.test(text[i + 1] ?? "")) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      if (outermost()) spans.push([i, j]);
      i = j - 1;
      continue;
    }
    if (ch === "{" || ch === "(") {
      stack.push({ close: ch === "{" ? "}" : ")", start: i, expansion: false });
      continue;
    }
    if ((ch === "}" || ch === ")") && stack.length > 0 && stack[stack.length - 1].close === ch) {
      const open = stack.pop()!;
      if (open.expansion) openExpansions--;
      if (open.expansion && outermost()) spans.push([open.start, i + 1]);
    }
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a[0] - b[0]);
  let out = "";
  let pos = 0;
  for (const [start, end] of spans) {
    if (start < pos) continue;
    out += text.slice(pos, start) + "*";
    pos = end;
  }
  return out + text.slice(pos);
}

/** `$(…)` and backticks, which the shell splices into the word around them. */
/** A word the shell resolves against the current directory. */
/**
 * A relative glob (`cfg*.json`): where the shell stands is lost, it may expand
 * onto the target there as a plain name may (found by hermes on #1053).
 */
function isRelativeGlobWord(word: string): boolean {
  return word.length > 0 && !/^[-/~$]/.test(word) && !word.includes("://") && GLOB_METACHAR_RE.test(word);
}
function isRelativeShellWord(word: string): boolean {
  return word.length > 0 && !/^[-/~$]/.test(word) && !word.includes("://") && !GLOB_METACHAR_RE.test(word);
}
/**
 * Where `cd <operand>` leaves a shell that stood in `from`, or undefined when
 * that cannot be known from the text (`cd -`, `cd $DIR`, `cd "$(dirname …)"`).
 */
function cdDestination(from: string | undefined, operand: string | undefined): string | undefined {
  if (operand === undefined || operand === "~" || operand === "$HOME" || operand === "${HOME}") return homedir();
  const home = /^(?:~|\$HOME|\$\{HOME\})\/(.*)$/.exec(operand);
  if (home) return resolve(homedir(), home[1]);
  if (operand === "-" || operand.includes("$") || operand.includes("`")) return undefined;
  if (operand.startsWith("/")) return resolve(operand);
  return from === undefined ? undefined : resolve(from, operand);
}
/**
 * Whether a git command reaches the target through the directories its `-C`
 * options move it to — which no word of its text names: `git -C external -C
 * link/.. log --output=settings.json` writes ~/.claude/settings.json with
 * `external/link -> ~/.claude/x`. Asked before the walk's own gate, which
 * reads only the text.
 */
function gitReachesTarget(
  gitWords: string[],
  cwds: ReadonlyArray<string | undefined>,
  names: (text: string) => boolean,
  valuesOf: (word: string) => string[] | null = () => null,
): boolean {
  const repositories = gitRepositoryDirs(gitWords, cwds, valuesOf);
  if (repositories.length === 0) return false;
  if (repositories.some((repository) => repository !== GIT_REPOSITORY_LOST && names(repository))) return true;
  const lost = repositories.includes(GIT_REPOSITORY_LOST);
  return gitWords.some((word) => {
    // `--output=<path>`, a value glued to a short option (`-o<path>`), or the word itself.
    const value = word.includes("=") ? word.slice(word.indexOf("=") + 1) : /^-[A-Za-z]./.test(word) && !word.startsWith("--") ? word.slice(2) : word;
    if (lost && /^--?(?:output|output-directory|o)(?:=|$)|^-o./.test(word) && isRelativeShellWord(value)) return true;
    return isRelativeShellWord(value) && repositories.some((repository) => repository !== GIT_REPOSITORY_LOST && names(`${repository}/${value}`));
  });
}
/** Short options of `cp` and `install` that take a value; `t` is the target directory. */
const COPY_VALUE_OPTIONS: Readonly<Record<string, string>> = { cp: "St", install: "gmoSt" };
/**
 * The target directory a `cp` or `install` names, however it is spelled — `-t
 * DIR`, `-tDIR`, `-vt DIR`, `-vtDIR`, `--target-directory=DIR` or any prefix
 * of it — with the indexes of option values, which are no operands. Not
 * `rsync`, whose `-t` is `--times`.
 */
function copyTargetDirectory(head: string, args: readonly string[]): { dir: string; values: Set<number> } | null {
  const valued = COPY_VALUE_OPTIONS[head];
  if (!valued) return null;
  let dir: string | null = null;
  const values = new Set<number>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = arg.slice(2, eq === -1 ? undefined : eq);
      if (name.length >= 1 && "target-directory".startsWith(name)) {
        if (eq !== -1) dir = arg.slice(eq + 1);
        else if (i + 1 < args.length) {
          dir = args[i + 1];
          values.add(++i);
        }
      }
      continue;
    }
    if (!arg.startsWith("-") || arg.length < 2) continue;
    for (let k = 1; k < arg.length; k++) {
      if (!valued.includes(arg[k])) continue;
      const rest = arg.slice(k + 1);
      let value: string | undefined = rest;
      if (rest.length === 0) {
        value = args[i + 1];
        if (value !== undefined) values.add(++i);
      }
      if (arg[k] === "t" && value !== undefined) dir = value;
      break;
    }
  }
  return dir === null ? null : { dir, values };
}
/** Whether a copy's destination word names a directory that exists now, seen from `cwd`. */
/**
 * macOS keeps `/tmp`, `/var` and `/etc` as fixed links into `/private`, so a
 * backup written to `/tmp/bk/<state dir name>` resolves to
 * `/private/tmp/bk/<state dir name>` with nothing on the line or on disk
 * redirecting it. A resolved path that differs from the written one only by
 * that prefix is the same path: reading the difference as a link into the
 * state refused every backup to `/tmp` on a Mac (found on the Mac mini run of
 * #1105). Only root can make such a link, and a link anywhere past the root
 * still resolves elsewhere and is still caught.
 */
const SYSTEM_LINK_ROOT_RE = /^\/(?:tmp|var|etc)(?:\/|$)/;
function sameButForSystemLinks(plain: string, real: string): boolean {
  return real === plain || (SYSTEM_LINK_ROOT_RE.test(plain) && real === `/private${plain}`);
}
function existingDirectory(word: string, cwd: string | undefined): boolean {
  const plain = stripShellQuoting(word);
  if (/[$`*?[]/.test(plain)) return false;
  const path = cdDestination(cwd, plain);
  return path !== undefined && isDirectoryNow(path);
}
/** Whether `path` is a directory now, so a `cd` into it succeeds. */
function isDirectoryNow(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}
/** `text` cut at every match of `separator`, as `[start, end)` ranges. */
function cutRanges(text: string, separator: RegExp): Array<[number, number]> {
  const global = new RegExp(separator.source, separator.flags.includes("g") ? separator.flags : `${separator.flags}g`);
  const ranges: Array<[number, number]> = [];
  let start = 0;
  for (const match of text.matchAll(global)) {
    ranges.push([start, match.index]);
    start = match.index + match[0].length;
  }
  ranges.push([start, text.length]);
  return ranges;
}
/**
 * One command's disk-glob work: each directory read once, and bounds on the
 * entries read, the entries matched and the paths checked across all of its
 * globs. Only a command built to stall the guard reaches them, and one that
 * does reads as reaching the target: a limit never stands for "no match".
 */
interface DiskGlobBudget {
  listings: Map<string, Array<{ name: string; dir: boolean }> | null>;
  /** Directory entries read from disk. */
  entries: number;
  /** Entries matched against a pattern, cached listings included. */
  steps: number;
  /** Expanded paths handed to the caller's check. */
  checks: number;
}
/** The shell options that change what a glob matches, as far as the command turns them on. */
interface GlobOptions {
  /** `*` and `?` match a leading dot (`shopt -s dotglob`, or GLOBIGNORE set). */
  dotglob: boolean;
  /** `**` matches any depth of directories (`shopt -s globstar`). */
  globstar: boolean;
  /** Matching ignores case (`shopt -s nocaseglob`). */
  nocaseglob: boolean;
}
/**
 * The glob options a command may turn on, in bash's spelling or zsh's.
 *
 * - dotglob: bash `shopt -s dotglob` or `GLOBIGNORE=`; zsh `setopt globdots`
 *   (any case, underscores ignored) or a `(D)` glob qualifier.
 * - globstar: bash `shopt -s globstar`; zsh `setopt globstarshort`; and any
 *   `**` or `***` path segment, which zsh recurses into by default.
 * - nocaseglob: bash `shopt -s nocaseglob`; zsh `setopt nocaseglob`,
 *   `unsetopt caseglob`, or the `(#i)` pattern flag.
 */
/** A zsh pattern flag group: `(#i)`, `(#l)`, `(#a2)`. */
const ZSH_GLOB_FLAG_RE = /\(#[A-Za-z0-9]*\)/;
function globOptionsOf(command: string): GlobOptions {
  // zsh option names: case and underscores do not count (`GLOB_DOTS`).
  const names = command.toLowerCase().replace(/_/g, "");
  return {
    dotglob: /\b(?:dotglob|globdots)\b|globignore=/.test(names) || /\*\([^()|\s]*D[^()|\s]*\)/.test(command),
    globstar: /\bglobstar(?:short)?\b/.test(names) || /(?:^|[\s/"'=(])\*{2,3}(?=\/|$|[\s"';&|)])/.test(command),
    nocaseglob:
      /\bnocaseglob\b/.test(names) ||
      /\bunsetopt\b[^;&|\n]*\bcaseglob\b/.test(names) ||
      /\(#[a-z]*i[a-z]*\)/i.test(command),
  };
}
/** A glob segment with each extended-glob group replaced by `*`, which matches at least what the group does. */
function withExtglobsAsStars(segment: string): string {
  let out = "";
  for (let i = 0; i < segment.length; i++) {
    const group = extglobAt(segment, i);
    if (group) {
      out += "*";
      i = group.end;
    } else {
      out += segment[i];
    }
  }
  return out;
}
/**
 * Whether a glob word, expanded on disk as the shell expands it, reaches a
 * path `reaches` accepts: braces first, then each segment with glob
 * characters matched against the entries of its directory — a leading dot
 * only by a pattern that starts with one unless dotglob is on, `**` at any
 * depth under globstar — relative to `cwd` when relative. Paths are joined as
 * written, never normalised, so a `..` after a link is walked the way the
 * kernel walks it. Every path a glob expands to is checked, however many,
 * within the command's budget; "exhausted" past it, which the caller reads as
 * reaching the target.
 */
function globOnDiskReaches(
  word: string,
  cwd: string | undefined,
  budget: DiskGlobBudget,
  options: GlobOptions,
  reaches: (path: string) => boolean,
): boolean | "exhausted" {
  const join = (base: string, name: string): string => (base.endsWith("/") ? base + name : `${base}/${name}`);
  const list = (base: string): Array<{ name: string; dir: boolean }> | null | "exhausted" => {
    let entries = budget.listings.get(base);
    if (entries === undefined) {
      try {
        entries = readdirSync(base, { withFileTypes: true }).map((entry) => ({ name: entry.name, dir: entry.isDirectory() }));
      } catch {
        entries = null;
      }
      budget.listings.set(base, entries);
      budget.entries -= entries?.length ?? 0;
      if (budget.entries < 0) return "exhausted";
    }
    if (entries === null) return null;
    budget.steps -= entries.length;
    return budget.steps < 0 ? "exhausted" : entries;
  };
  for (const expanded of expandBraces(word)) {
    let path = expanded === "~" || expanded.startsWith("~/") ? homedir() + expanded.slice(1) : expanded;
    if (!path.startsWith("/")) {
      if (cwd === undefined) continue;
      path = `${cwd}/${path}`;
    }
    const segments = path.split("/").filter(Boolean);
    const pending: Array<[string, number]> = [["/", 0]];
    while (pending.length > 0) {
      const [base, k] = pending.pop()!;
      if (k === segments.length) {
        if (--budget.checks < 0) return "exhausted";
        if (reaches(base)) return true;
        continue;
      }
      // zsh pattern flags (`(#i)settings.json`) make a segment a pattern even
      // with no glob character left; the flag itself matches nothing.
      const flagged = ZSH_GLOB_FLAG_RE.test(segments[k]);
      const segment = flagged ? segments[k].replace(new RegExp(ZSH_GLOB_FLAG_RE.source, "g"), "") : segments[k];
      if (!flagged && !GLOB_METACHAR_RE.test(segment)) {
        pending.push([join(base, segment), k + 1]);
        continue;
      }
      // zsh's `***/` recurses too, following links.
      if ((segment === "**" || segment === "***") && options.globstar) {
        // Zero directories here, or one more and `**` again below it.
        pending.push([base, k + 1]);
        const entries = list(base);
        if (entries === "exhausted") return "exhausted";
        for (const entry of entries ?? []) {
          if (entry.dir && (options.dotglob || !entry.name.startsWith("."))) pending.push([join(base, entry.name), k]);
        }
        continue;
      }
      // An extended glob matches no more than a `*` in its place would: that
      // superset is what is checked.
      const pattern = options.nocaseglob ? segment.toLowerCase() : segment;
      const atoms = globAtoms(pattern) ?? globAtoms(withExtglobsAsStars(pattern));
      if (!atoms) return "exhausted";
      const entries = list(base);
      if (entries === "exhausted") return "exhausted";
      for (const entry of entries ?? []) {
        if (entry.name.startsWith(".") && !segment.startsWith(".") && !options.dotglob) continue;
        if (globSegmentMatches(atoms, options.nocaseglob ? entry.name.toLowerCase() : entry.name)) pending.push([join(base, entry.name), k + 1]);
      }
    }
  }
  return false;
}
/**
 * An assignment's value as the variable resolver reads it: its quotes off,
 * and a single-quoted one with its `$`, backticks and backslashes escaped,
 * because the shell expands nothing inside single quotes: `B='$A'` holds the
 * text `$A`.
 */
function assignedValueText(raw: string): string {
  const single = /^'([\s\S]*)'$/.exec(raw);
  if (single) return single[1].replace(/[\\$`]/g, "\\$&");
  return raw.replace(/^"([\s\S]*)"$/, "$1");
}
/** A shell word with one pair of outer quotes taken off, expansions left in. */
function withoutOuterQuotes(word: string): string {
  return word.replace(/^(["'])([\s\S]*)\1$/, "$2");
}
/**
 * What `printf FORMAT ARGS…` prints, for the conversions a path is made with:
 * each `%…` takes the next argument, `%%` is a percent sign, escapes decode,
 * and the format repeats while arguments remain.
 */
function printfOutput(format: string, args: readonly string[]): string {
  const decoded = decodeAnsiC(format);
  let k = 0;
  const pass = (): string => decoded.replace(/%(%|[-+ #0]*[0-9]*(?:\.[0-9]+)?[A-Za-z])/g, (_, spec: string) => (spec === "%" ? "%" : (args[k++] ?? "")));
  let out = pass();
  for (let round = 0; round < 64 && k > 0 && k < args.length; round++) out += pass();
  return out;
}
/**
 * What a command substitution prints, for the few commands whose output the
 * text alone decides: `echo`, `printf`, `basename`, `dirname`, `cat <<< word`,
 * and `readlink`/`realpath`, whose output is the path a link resolves to —
 * here the link's own name, which the walk resolves itself. Null for anything
 * else, which the walk reads as unknown.
 */
function simpleSubstitutionOutput(body: string): string | null {
  const words = quoteAwareWords(body.trim()).map(withoutOuterQuotes);
  const head = commandBasename(words[0] ?? "");
  const args = words.slice(1);
  if (head === "echo") {
    let k = 0;
    let escapes = false;
    for (; k < args.length && /^-[neE]+$/.test(args[k]); k++) escapes ||= args[k].includes("e");
    const text = args.slice(k).join(" ");
    return escapes ? decodeAnsiC(text) : text;
  }
  if (head === "printf") return args.length > 0 && !args[0].startsWith("-") ? printfOutput(args[0], args.slice(1)) : null;
  const operands = args.filter((a) => !a.startsWith("-"));
  if (head === "basename" && operands.length >= 1) {
    const name = operands[0].replace(/\/+$/, "").split("/").pop() ?? "";
    const suffix = operands[1];
    return suffix && name.endsWith(suffix) && name !== suffix ? name.slice(0, name.length - suffix.length) : name;
  }
  if (head === "dirname" && operands.length >= 1) {
    const trimmed = operands[0].replace(/\/+$/, "");
    const at = trimmed.lastIndexOf("/");
    return at === -1 ? "." : at === 0 ? "/" : trimmed.slice(0, at);
  }
  if ((head === "readlink" || head === "realpath") && operands.length >= 1) return operands[operands.length - 1];
  if (head === "cat" && args[0] === "<<<" && args.length === 2) return args[1];
  return null;
}
/** What a variable may hold, for `shellWordExpansionForms`: its values, null when unknown, or "complex". */
type ShellVariableLookup = (name: string) => string[] | "complex" | null;
/** Thrown inside `shellWordExpansionForms` when a word's texts cannot be followed within the limits. */
class ShellWordTooComplex extends Error {}
/** How many texts one word may stand for before it reads as built to evade. */
const SHELL_WORD_FORMS_LIMIT = 4096;
/**
 * The texts a shell word may become once its expansions run, as far as the
 * command's own text says: `$NAME`, `${NAME}`, an array element, and the
 * operators a destination is built with — a default (`${A:-cfg.json}`, `-`,
 * `=`, `:=`), an alternate (`:+`, `+`), a prefix or suffix removed (`#`, `##`,
 * `%`, `%%`), a replacement (`/`, `//`, `/#`, `/%`), a case change (`^^`, `,,`,
 * `@U`, `@L`), a substring with literal bounds, a length, an indirection
 * (`${!R}`), quoting and `$'…'`.
 *
 * Only what the text gives is a text: a variable `lookup` cannot know (one the
 * environment sets), a command substitution, a positional parameter add
 * nothing, so a word made only of those has no texts at all. "complex" is a
 * KNOWN value put through an operator this does not follow, or texts past the
 * limits — what only a crafted command builds. Pattern matching runs on the
 * no-backtracking glob walk, under `budget`, which every word of one command
 * shares.
 */
function shellWordExpansionForms(
  word: string,
  lookup: ShellVariableLookup,
  budget: { steps: number },
  /** No text longer: past it the word was built to grow. The walk passes its command's length. */
  maxLength = Math.max(4096, word.length),
): string[] | "complex" {
  const product = (left: readonly string[], right: readonly string[]): string[] => {
    if (left.length * right.length > SHELL_WORD_FORMS_LIMIT) throw new ShellWordTooComplex();
    const out: string[] = [];
    for (const l of left) {
      for (const r of right) {
        if (l.length + r.length > maxLength) throw new ShellWordTooComplex();
        out.push(l + r);
      }
    }
    return out;
  };
  const union = (lists: ReadonlyArray<readonly string[]>): string[] => {
    const out = [...new Set(lists.flat())];
    if (out.length > SHELL_WORD_FORMS_LIMIT) throw new ShellWordTooComplex();
    return out;
  };
  const valuesOf = (name: string): string[] => {
    const values = lookup(name);
    if (values === "complex") throw new ShellWordTooComplex();
    return values ?? [];
  };
  // Where the `}` closing a `${` whose body starts at `from` is, past nested
  // expansions, quotes and escapes; -1 when it is never closed.
  const closeBrace = (s: string, from: number): number => {
    let depth = 1;
    for (let i = from; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\") i++;
      else if (ch === "'") {
        const close = s.indexOf("'", i + 1);
        if (close === -1) return -1;
        i = close;
      } else if (ch === "$" && s[i + 1] === "{") {
        depth++;
        i++;
      } else if (ch === "}" && --depth === 0) return i;
    }
    return -1;
  };
  // A pattern as glob atoms, or the literal it also reads as when quoted.
  const glob = (pattern: string): GlobAtom[] => {
    const atoms = globAtoms(pattern);
    if (!atoms || atoms.length > 256) throw new ShellWordTooComplex();
    return atoms;
  };
  const matches = (atoms: GlobAtom[], text: string): boolean => {
    budget.steps -= (atoms.length + 1) * (text.length + 1);
    if (budget.steps < 0) throw new ShellWordTooComplex();
    return globSegmentMatches(atoms, text);
  };
  // `${v#p}`, `${v##p}`, `${v%p}`, `${v%%p}`: the shortest or longest match removed.
  const removeAffix = (value: string, pattern: string, fromEnd: boolean, longest: boolean): string[] => {
    // A quoted pattern is literal: `${v%"*"}` removes a star.
    let literal = value;
    if (fromEnd && value.endsWith(pattern)) literal = value.slice(0, value.length - pattern.length);
    else if (!fromEnd && value.startsWith(pattern)) literal = value.slice(pattern.length);
    if (!/[*?[]/.test(pattern)) return [literal];
    const atoms = glob(pattern);
    const star: GlobAtom = { kind: "star" };
    // When no prefix (suffix) matches at all, one walk says so.
    if (!matches(fromEnd ? [star, ...atoms] : [...atoms, star], value)) return [value, literal];
    // A pattern with no `*` matches one length only, so there is one cut to try.
    const fixed = atoms.every((atom) => atom.kind !== "star") ? atoms.length : -1;
    const cuts =
      fixed === -1
        ? Array.from({ length: value.length + 1 }, (_, i) => i)
        : fixed <= value.length
          ? [fromEnd ? value.length - fixed : fixed]
          : [];
    const order = fromEnd === longest ? cuts : cuts.reverse();
    let globbed = value;
    for (const cut of order) {
      const piece = fromEnd ? value.slice(cut) : value.slice(0, cut);
      if (matches(atoms, piece)) {
        globbed = fromEnd ? value.slice(0, cut) : value.slice(cut);
        break;
      }
    }
    return [globbed, literal];
  };
  // `${v/p/r}`, `//` every match, `/#` at the start, `/%` at the end: the longest match at each place.
  const replaceMatches = (value: string, pattern: string, replacement: string, mode: "first" | "all" | "prefix" | "suffix"): string[] => {
    // An empty pattern changes nothing, except where it is anchored.
    if (pattern === "") return [mode === "prefix" ? replacement + value : mode === "suffix" ? value + replacement : value];
    // A quoted pattern is literal; one with no glob characters is only that.
    let literal = value;
    if (mode === "all") {
      if (value.split(pattern).length * (replacement.length + 1) > maxLength + value.length) throw new ShellWordTooComplex();
      literal = value.split(pattern).join(replacement);
    }
    else if (mode === "prefix") literal = value.startsWith(pattern) ? replacement + value.slice(pattern.length) : value;
    else if (mode === "suffix") literal = value.endsWith(pattern) ? value.slice(0, value.length - pattern.length) + replacement : value;
    else if (value.includes(pattern)) {
      const at = value.indexOf(pattern);
      literal = value.slice(0, at) + replacement + value.slice(at + pattern.length);
    }
    if (!/[*?[]/.test(pattern)) return [literal];
    const atoms = glob(pattern);
    const star: GlobAtom = { kind: "star" };
    // No match anywhere: one walk, not one per place. And at each place, one
    // walk first to ask whether any match starts there.
    if (!matches([star, ...atoms, star], value)) return [value, literal];
    const startsHere = [...atoms, star];
    const fixed = atoms.every((atom) => atom.kind !== "star") ? atoms.length : -1;
    let out = "";
    let replaced = false;
    for (let i = 0; i <= value.length; ) {
      let end = -1;
      if ((mode === "all" || !replaced) && (mode !== "prefix" || i === 0) && (fixed !== -1 || matches(startsHere, value.slice(i)))) {
        // The longest match starting here; one length only without a `*`.
        const longest = fixed === -1 ? value.length : Math.min(value.length, i + fixed);
        const shortest = fixed === -1 ? i + 1 : i + fixed;
        for (let e = longest; e >= shortest && e > i; e--) {
          if ((mode !== "suffix" || e === value.length) && matches(atoms, value.slice(i, e))) {
            end = e;
            break;
          }
          if (mode === "suffix") break;
        }
      }
      if (end !== -1) {
        out += replacement;
        if (out.length > maxLength) throw new ShellWordTooComplex();
        replaced = true;
        i = end;
        continue;
      }
      if (i < value.length) out += value[i];
      i++;
    }
    return [out, literal];
  };
  const changeCase = (value: string, op: string): string => {
    if (op === "^^" || op === "U") return value.toUpperCase();
    if (op === ",," || op === "L") return value.toLowerCase();
    if (op === "^" || op === "u") return value.charAt(0).toUpperCase() + value.slice(1);
    if (op === ",") return value.charAt(0).toLowerCase() + value.slice(1);
    const toggle = (c: string): string => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase());
    return op === "~" ? toggle(value.charAt(0)) + value.slice(1) : [...value].map(toggle).join("");
  };
  const substring = (value: string, offset: number, length: number | undefined): string => {
    const start = offset < 0 ? Math.max(0, value.length + offset) : Math.min(offset, value.length);
    if (length === undefined) return value.slice(start);
    const end = length < 0 ? value.length + length : start + length;
    return end < start ? "" : value.slice(start, end);
  };
  // The first `/` of a replacement that is not escaped or inside an expansion.
  const separatorAt = (s: string): number => {
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === "$" && s[i + 1] === "{") {
        const close = closeBrace(s, i + 2);
        if (close === -1) return -1;
        i = close;
      } else if (s[i] === "/") return i;
    }
    return -1;
  };
  const braced = (body: string, depth: number): string[] => {
    let m = /^#([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?$/.exec(body);
    if (m) return union([valuesOf(m[1]).map((value) => String(value.length))]);
    if (body.startsWith("#")) return [];
    m = /^!([A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
    if (m) return union(valuesOf(m[1]).map((name) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? valuesOf(name) : [])));
    if (body.startsWith("!")) return [];
    m = /^(?:([A-Za-z_][A-Za-z0-9_]*)|[0-9]+|[@*?$!-])(?:\[[^\]]*\])?/.exec(body);
    if (!m) return [];
    const values = m[1] === undefined ? [] : valuesOf(m[1]);
    const rest = body.slice(m[0].length);
    if (rest === "") return values;
    const alternate = /^:?([-=+?])/.exec(rest);
    if (alternate) {
      const word = expand(rest.slice(alternate[0].length), depth + 1);
      if (alternate[1] === "+") return union([[""], word]);
      return alternate[1] === "?" ? values : union([values, word]);
    }
    // Every operator below changes a value; with none known there is nothing to change.
    if (values.length === 0) return [];
    const affix = /^(##?|%%?)/.exec(rest);
    if (affix) {
      const fromEnd = affix[1][0] === "%";
      const patterns = expand(rest.slice(affix[1].length), depth + 1);
      // A pattern the text does not give may remove any suffix (or prefix):
      // every cut of a short value is a candidate.
      if (patterns.length === 0) {
        return union(values.map((value) => Array.from({ length: value.length + 1 }, (_, k) => (fromEnd ? value.slice(0, k) : value.slice(k)))));
      }
      return union(values.flatMap((value) => patterns.map((p) => removeAffix(value, p, fromEnd, affix[1].length === 2))));
    }
    if (rest.startsWith("/")) {
      const mode = rest[1] === "/" ? "all" : rest[1] === "#" ? "prefix" : rest[1] === "%" ? "suffix" : "first";
      const spec = rest.slice(mode === "first" ? 1 : 2);
      const at = separatorAt(spec);
      const patterns = expand(at === -1 ? spec : spec.slice(0, at), depth + 1);
      const replacements = expand(at === -1 ? "" : spec.slice(at + 1), depth + 1);
      if (patterns.length === 0 || replacements.length === 0) throw new ShellWordTooComplex();
      return union(values.flatMap((value) => patterns.flatMap((p) => replacements.map((r) => replaceMatches(value, p, r, mode)))));
    }
    const caseChange = /^(\^\^|\^|,,|,|~~|~)$/.exec(rest) ?? /^@([ULu])$/.exec(rest);
    if (caseChange) return union([values.map((value) => changeCase(value, caseChange[1]))]);
    if (rest === "@E") return union([values.map((value) => decodeAnsiC(value))]);
    if (rest === "@Q" || rest === "@a" || rest === "@A" || rest === "@K" || rest === "@k") return [];
    const sub = /^:[ \t]*(-?[0-9]+)(?::[ \t]*(-?[0-9]+))?$/.exec(rest);
    if (sub) {
      const cut = values.map((value) => substring(value, Number(sub[1]), sub[2] === undefined ? undefined : Number(sub[2])));
      // On `[@]` or `[*]` it slices the array: its elements stay whole.
      return /\[[@*]\]$/.test(m[0]) ? union([values, cut]) : union([cut]);
    }
    // An operator on a known value that this does not follow: offsets that are
    // arithmetic, a case change limited to a pattern, a prompt expansion.
    throw new ShellWordTooComplex();
  };
  const expand = (s: string, depth: number): string[] => {
    if (depth > 8) throw new ShellWordTooComplex();
    let forms: string[] = [""];
    let literal = "";
    let inDouble = false;
    const take = (next: readonly string[]): void => {
      forms = product(product(forms, [literal]), next);
      literal = "";
    };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\") {
        if (i + 1 < s.length) {
          const next = s[++i];
          if (inDouble && !/[$`"\\\n]/.test(next)) literal += "\\";
          if (next !== "\n") literal += next;
        }
      } else if (ch === "'" && !inDouble) {
        const close = s.indexOf("'", i + 1);
        const stop = close === -1 ? s.length : close;
        literal += s.slice(i + 1, stop);
        i = stop;
      } else if (ch === '"') {
        inDouble = !inDouble;
      } else if (ch === "`") {
        return [];
      } else if (ch === "$" && s[i + 1] === "'" && !inDouble) {
        let j = i + 2;
        let body = "";
        for (; j < s.length && s[j] !== "'"; j++) {
          if (s[j] === "\\" && j + 1 < s.length) body += s[j++];
          body += s[j];
        }
        literal += decodeAnsiC(body);
        i = j;
      } else if (ch === "$" && s[i + 1] === "(") {
        return [];
      } else if (ch === "$" && s[i + 1] === "{") {
        // Unclosed, it runs to the end: the walk's command words come with
        // their outer braces stripped (`"${A:-x}"` arrives as `${A:-x`), and
        // a word really left open is a syntax error that writes nothing.
        const close = closeBrace(s, i + 2);
        const end = close === -1 ? s.length : close;
        take(braced(s.slice(i + 2, end), depth));
        i = end;
      } else if (ch === "$" && /[A-Za-z_]/.test(s[i + 1] ?? "")) {
        let j = i + 1;
        while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j++;
        take(valuesOf(s.slice(i + 1, j)));
        i = j - 1;
      } else if (ch === "$" && /[0-9@*#?!$-]/.test(s[i + 1] ?? "")) {
        return [];
      } else {
        literal += ch;
      }
    }
    return product(forms, [literal]);
  };
  try {
    return expand(word, 0);
  } catch (error) {
    if (error instanceof ShellWordTooComplex) return "complex";
    throw error;
  }
}
/**
 * True when `command` would delete, move or overwrite the target — written for
 * failproofai's own state, which is what the examples below are about.
 *
 * Deleting the state IS disabling enforcement, and it never names the binary:
 * `rm ~/.failproofai/policies/packs/installed.json` switches off every pack
 * policy on the machine, and fail-closed does NOT fire, because a missing store
 * reads as a fresh machine rather than a broken one — so nothing anywhere
 * reports it.
 *
 * Two things carry the path into a command that never spells it, and both were
 * live bypasses of the per-segment version:
 *
 * - `cd ~/.failproofai && rm -rf .` — the path is an argument of `cd`, and the
 *   destroying command names only `.`
 * - `D=~/.failproofai; rm -rf $D` — the path is a value, and the destroying
 *   command names only `$D`
 *
 * So the walk is stateful: it remembers which variables hold the path, whether
 * the shell has been moved INTO the directory, and — where it can tell — which
 * directory the shell stands in, so a relative destination
 * (`cd ~/.failproofai && cp /dev/null policies-config.json`) is read as the path
 * it is. What it does NOT do is treat every later command as suspect —
 * `cat ~/.failproofai/config.json && rm /tmp/scratch` has to stay allowed, and
 * does, because nothing in the second command reaches the state.
 */
function destroysProtectedPath(
  command: string,
  target: ProtectedPathTarget,
  depth = 0,
  /** The text `command` was shell-unescaped from, when it is such a text (the unescaped pass). */
  unescapedFrom?: string,
): boolean {
  const lexed = lexShell(command, depth > 0);
  const unescapedPass = unescapedFrom !== undefined;

  // A substitution runs its body as a command of its own, so it is judged as
  // one — `echo $(rm -rf ~/.failproofai)` otherwise presents `echo` as the head
  // and walks straight through. Bounded, because a body can contain another.
  // Breadth-first with a budget rather than depth-limited recursion: a nest
  // deeper than the limit is trivial to write (`echo $(echo $(… rm …))`), and
  // every level of it presents `echo` as the head. The budget is what bounds
  // the work instead, because siblings multiply where depth does not.
  //
  // Not on a text whose quotes and backslashes are already gone
  // (`unescapedPass`): there an escaped backtick in a commit message reads as a
  // substitution. Each body is judged raw AND unescaped here instead, so a
  // quote-broken path inside one (`$(rm ~/.claude/"settings.json")`) is caught.
  if (depth === 0 && !unescapedPass) {
    const bodies = substitutionBodies(lexed.substitutionSource);
    for (let i = 0; i < bodies.length && i < MAX_SUBSTITUTION_BODIES; i++) {
      // Judged where it runs: after the commands before it on the line, so a
      // `cd` there moves it too (`cd sub; echo "$(cp x cfg.json)"`; found by
      // hermes on #1053).
      const before = commandsBefore(command, bodies[i]);
      const body = before === "" ? bodies[i] : `${before}; ${bodies[i]}`;
      if (destroysProtectedPath(body, target, 1)) return true;
      const unescapedBody = stripShellQuoting(body);
      if (unescapedBody !== body && destroysProtectedPath(unescapedBody, target, 1, body)) return true;
      bodies.push(...substitutionBodies(lexShell(bodies[i], true).substitutionSource));
    }
    // More bodies than are read: the rest are refused, not skipped (found by hermes on #1053).
    if (bodies.length > MAX_SUBSTITUTION_BODIES) return true;
  }

  // Variables that hold the path. The scan used to ask only whether a value
  // CONTAINED the path, which caught `D=~/.failproofai; rm -rf $D` and missed
  // `A=~/.failproofai; B=$A; rm -rf $B` — the second hop names no path at all,
  // only the first variable. So a value referencing a known state variable
  // counts too. Repeating to a fixpoint costs four lines and makes the result
  // independent of the order the assignments appear in, rather than resting on
  // a shell evaluating them top to bottom.
  //
  // A text whose quotes are already gone reads `B='$A'` as `B=$A`, a reference
  // the command never makes. So the unescaped pass reads its variables from
  // the same text unescaped with what the shell would not expand kept escaped.
  // It still reads them: a value that starts with a quoted piece
  // (`D="$HOME"/.claude/settings.json`, `A='cfg'.json`) is whole only there.
  const assignmentText =
    unescapedFrom === undefined ? lexed.readable : lexShell(stripShellQuotingKeepingLiterals(unescapedFrom), depth > 0).readable;
  const assignments: Array<readonly [string, string]> = [
    ...assignmentText.matchAll(/(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|)(][^\s;&|)]*)/g),
  ].map(([, name, value]) => [name, assignedValueText(value)] as const);
  // `A+=x` appends to A, the way `A=${A}x` does; `A=(x y)` and `A+=(z)` give
  // an array whose every element may be the one a reference reads.
  for (const [, name, value] of assignmentText.matchAll(/(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)\+=("[^"]*"|'[^']*'|[^\s;&|)(][^\s;&|)]*)/g)) {
    assignments.push([name, `\${${name}}${assignedValueText(value)}`]);
  }
  for (const [, name, elements] of assignmentText.matchAll(/(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)\+?=\(([^()]*)\)/g)) {
    for (const element of quoteAwareWords(elements).slice(0, 64)) assignments.push([name, assignedValueText(element)]);
  }
  // And the other ways a line gives a variable a value it writes out: a
  // substitution whose output the text decides (`A=$(echo cfg.json)`), a
  // `for`/`select` list, `read … <<< word`, `printf -v NAME FORMAT ARGS`, and
  // a nameref (`declare -n R=A` reads A).
  for (const [, name, body, ticked] of assignmentText.matchAll(/(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=["']?(?:\$\(([^()]*)\)|`([^`]*)`)/g)) {
    const output = simpleSubstitutionOutput(body ?? ticked ?? "");
    if (output !== null) assignments.push([name, output]);
  }
  for (const [, name, list] of assignmentText.matchAll(/(?:^|[\s;&|(])(?:for|select)\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([^;\n]*?)\s*[;\n]\s*do(?=[\s;]|$)/g)) {
    for (const word of quoteAwareWords(list).slice(0, 64)) assignments.push([name, assignedValueText(word)]);
  }
  for (const [, options, here] of assignmentText.matchAll(/(?:^|[\s;&|(])read((?:[ \t]+[^\s;&|<>]+)*?)[ \t]*<<<[ \t]*("[^"]*"|'[^']*'|[^\s;&|)]+)/g)) {
    const value = withoutOuterQuotes(here);
    const tokens = options.trim().split(/\s+/).filter(Boolean);
    const names: string[] = [];
    for (let k = 0; k < tokens.length; k++) {
      if (/^-[adinNptu]$/.test(tokens[k])) {
        if (tokens[k] === "-a" && tokens[k + 1]) names.push(tokens[k + 1]);
        k++;
      } else if (!tokens[k].startsWith("-")) names.push(tokens[k]);
    }
    for (const name of names.length > 0 ? names : ["REPLY"]) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      assignments.push([name, value]);
      for (const field of value.split(/\s+/).filter(Boolean).slice(0, 32)) assignments.push([name, field]);
    }
  }
  for (const [, name, rest] of assignmentText.matchAll(/(?:^|[\s;&|(])printf[ \t]+-v[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]+([^;&|\n]*)/g)) {
    const [format = "", ...args] = quoteAwareWords(rest).map(withoutOuterQuotes);
    assignments.push([name, printfOutput(format, args)]);
  }
  for (const [, flags, rest] of assignmentText.matchAll(/(?:^|[\s;&|(])(?:declare|local|typeset)((?:[ \t]+-[A-Za-z]+)+)[ \t]+([^;&|\n]*)/g)) {
    if (!flags.includes("n")) continue;
    for (const [, name, ref] of rest.matchAll(/([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z_][A-Za-z0-9_]*)/g)) assignments.push([name, `\${${ref}}`]);
  }
  const stateVars = new Set<string>();
  const assignedValues = new Map<string, string[]>();
  // A variable given more values than are kept is not known: the value that
  // matters may be one that was dropped.
  const overflowed = new Set<string>();
  for (const [name, value] of assignments) {
    const list = assignedValues.get(name) ?? [];
    if (list.length < 64) list.push(value);
    else overflowed.add(name);
    assignedValues.set(name, list);
  }
  // A variable's values with the variables inside them resolved too
  // (`A=cfg.json; D=$A`), each variable once, however long the chain. A
  // variable named in its own value is its earlier value, the shell's append
  // (`F=ho; F=${F}oks` is `hooks`; `PATH=$PATH:/x` extends an environment
  // value, which is unknown). Any assignment on the line may or may not have
  // run where the variable is used, so a value that cannot be known (a command
  // substitution) adds nothing but takes no known value away:
  // `A=cfg.json; A=$(true); cp x "$A"` may still write cfg.json. COMPLEX is
  // what only a crafted command builds — a cycle between variables, more
  // values than are kept, too many combinations, a value grown longer than
  // any path — and counts as naming the target; UNKNOWN (null: no known value
  // at all) does not, like any environment variable. Both limits are checked
  // before each value is made, never after a list is built: twenty-four
  // appends double the values twenty-four times.
  const MAX_VALUES = 64;
  const MAX_VALUE_LENGTH = 4096;
  const COMPLEX = "complex" as const;
  type Resolved = string[] | typeof COMPLEX | null;
  const resolved = new Map<string, Resolved>();
  const resolving = new Set<string>();
  // One value with its expansions resolved the way the shell expands an
  // assignment's value — references and parameter operators alike
  // (`B=${A%.bak}`, `B=${A:-cfg.json}`) — `self` binding the variable's own
  // name to its earlier value. Substitutions whose output the text decides
  // were read as values of their own (simpleSubstitutionOutput).
  const valueBudget = { steps: 4_000_000 };
  const expandValue = (value: string, name: string, self: string | undefined): Resolved => {
    if (/`|\$\(/.test(value)) return null;
    const forms = shellWordExpansionForms(
      value,
      (ref) => (ref === name ? (self === undefined ? null : [self]) : resolveVariable(ref)),
      valueBudget,
      Math.max(MAX_VALUE_LENGTH, value.length),
    );
    if (forms === "complex") return COMPLEX;
    return forms.length === 0 ? null : forms;
  };
  const resolveVariable = (name: string): Resolved => {
    if (resolved.has(name)) return resolved.get(name)!;
    if (resolving.has(name) || resolving.size > 512) return COMPLEX;
    const raw = assignedValues.get(name);
    if (!raw || raw.length === 0) return null;
    if (overflowed.has(name)) return COMPLEX;
    resolving.add(name);
    const out = knownValues(name, raw);
    resolving.delete(name);
    resolved.set(name, out);
    return out;
  };
  // The plain assignments' values, then each append applied to every value
  // before it; COMPLEX the moment a value past the limit would be made.
  const knownValues = (name: string, raw: readonly string[]): Resolved => {
    // Its own name anywhere in a value, an operator's operand included (`A=${A%.bak}`).
    const selfReference = new RegExp(`\\$(?:\\{[!#]?${name}(?![A-Za-z0-9_])|${name}(?![A-Za-z0-9_]))`);
    const namesSelf = (value: string): boolean => selfReference.test(value);
    const values = new Set<string>();
    const keep = (forms: Resolved): boolean => {
      if (forms === null) return true;
      if (forms === COMPLEX) return false;
      for (const form of forms) {
        values.add(form);
        if (values.size > MAX_VALUES) return false;
      }
      return true;
    };
    // A value naming the variable itself is also what it gives while the
    // variable is unset: `A=${A:-cfg.json}` is cfg.json, while `PATH=$PATH:/x`
    // and `F=${F}oks` give nothing there.
    for (const value of raw) {
      if (!keep(expandValue(value, name, undefined))) return COMPLEX;
    }
    for (const value of raw) {
      if (!namesSelf(value)) continue;
      for (const previous of [...values]) {
        if (!keep(expandValue(value, name, previous))) return COMPLEX;
      }
    }
    return values.size === 0 ? null : [...values];
  };
  const resolvedValues = (name: string): string[] | null => {
    const values = resolveVariable(name);
    return values === COMPLEX ? null : values;
  };
  // The texts a word built by expansions may become (shellWordExpansionForms),
  // each word once, under one budget for the whole command.
  const wordForms = new Map<string, string[] | typeof COMPLEX>();
  const expansionBudget = { steps: 4_000_000 };
  const formsOfWord = (word: string): string[] | typeof COMPLEX => {
    let forms = wordForms.get(word);
    if (forms === undefined) {
      const found = shellWordExpansionForms(word, resolveVariable, expansionBudget, Math.max(4096, command.length));
      forms = found === "complex" ? COMPLEX : found;
      wordForms.set(word, forms);
    }
    return forms;
  };
  // A word with expansions in it whose texts the command gives: those texts
  // (`$D`, `"${D:-out}/x"`); null for anything else.
  const valuesOfWord = (word: string): string[] | null => {
    if (!word.includes("$")) return null;
    const forms = formsOfWord(word);
    return forms === COMPLEX || forms.length === 0 ? null : forms;
  };
  for (let pass = 0; pass < assignments.length + 1; pass++) {
    const before = stateVars.size;
    for (const [name, value] of assignments) {
      const holdsState =
        target.namesLiteral(value) ||
        [...value.matchAll(VAR_REFERENCE_RE)].some(([, ref]) => stateVars.has(ref)) ||
        // A value that reaches the target where the session stands — through
        // a link (`D=cfg.json`, `D=link/..`), or relative to it.
        (target.namesThroughLinks?.(value, target.cwd) ?? false) ||
        (target.cwd !== undefined && isRelativeShellWord(value) && target.namesLiteral(resolve(target.cwd, value)));
      if (holdsState) stateVars.add(name);
    }
    if (stateVars.size === before) break;
  }

  // Where the shell may stand, as far as the text says: one directory, or a
  // few when a `cd` may not have happened. Its directory may not exist, so it
  // fails unless an earlier command makes it — `cd /nowhere; cp x settings.json`
  // copies into the directory the shell already stood in — and the last
  // command of a pipeline runs in the shell under zsh and not under bash. A
  // relative word is judged against each of them; undefined is a place the
  // text cannot name. `oldCwds` is OLDPWD for `cd -`, unknown until a `cd`
  // sets it. `pushd` keeps where it left for `popd`, on a stack shared by
  // reference, so a subshell can hand the parent's back.
  let walkCwds: ReadonlyArray<string | undefined> = [target.cwd];
  // Whether anything on the line may create a directory a later `cd` enters.
  const lineMakesDirectories = /(?:^|[\s;&|(])(?:mkdir|install|git|cp|mv|rsync|tar|bsdtar|gtar|unzip|7z|ln|cpio|scp|wget|curl|npm|npx|pnpm|yarn|bun|pip|cargo|python[0-9.]*|node|perl|ruby|sh|bash|zsh|eval|source|xargs|find)(?=[\s;&|)]|$)|\$[({]|`/.test(command);

  let oldCwds: ReadonlyArray<string | undefined> = [undefined];
  // Whether OLDPWD may still be the one from before this command, which could
  // be anywhere, the target included. Once a `cd` on the line sets it, an
  // unknown entry in it is where the session started (when that is not known)
  // or a place the walk lost, and only the second counts.
  let oldMayBeInitial = true;
  type DirStack = { dirs: ReadonlyArray<string | undefined>; below: DirStack } | null;
  let dirStack: DirStack = null;

  // A word's glob verdict, once per walk: a command can repeat a word
  // thousands of times (every `$NAME` is spliced to `*`), and each test runs
  // it against every candidate and decoy.
  const globVerdicts = new Map<string, boolean>();
  const globNames = (word: string): boolean => {
    let verdict = globVerdicts.get(word);
    if (verdict === undefined) {
      verdict = globCouldNameTarget(word, target);
      globVerdicts.set(word, verdict);
    }
    return verdict;
  };

  // Whether one text a word may become reaches the target, judged as a word
  // the shell hands over: by name, as a glob, through a link, relative to
  // where the shell stands.
  // A glob reaches what it expands to on disk: in a directory holding
  // `cfg.json -> ~/.claude/settings.json`, `*.json` writes the settings.
  const diskGlobs = new Map<string, boolean>();
  const diskGlobBudget: DiskGlobBudget = { listings: new Map(), entries: 262_144, steps: 1_048_576, checks: 32_768 };
  // The options anywhere in the command that change what a glob matches:
  // turned on in it, a glob after them may match more. The shell may be bash
  // or zsh (Claude Code runs the user's, and zsh is macOS's default), so both
  // spellings count. zsh ignores case and underscores in option names
  // (`setopt GLOB_DOTS`), and its `**/` recurses with no option at all —
  // where bash without globstar reads `**` as `*`, which matches less.
  const globOptions = globOptionsOf(command);
  // Each path a glob expands to, through links: `physical/../x` with
  // `physical -> ~/.claude/subdir` is ~/.claude/x. By name too once the
  // command turns a glob option on: what tells a sweep (`rm -rf ~/.*`, which
  // stays allowed) from a pattern aimed at the target is the decoy test, and
  // that reads a pattern under the default rules the command has just changed
  // (`shopt -s dotglob; tee ~/*/settings.json`).
  const globOptionsOn = globOptions.dotglob || globOptions.globstar || globOptions.nocaseglob;
  const expandedReaches = (path: string): boolean =>
    (globOptionsOn && (target.namesLiteral(path) || target.namesLiteral(posix.normalize(path)))) ||
    target.namesThroughLinks!(path, undefined);
  const globReachesThroughLinks = (glob: string): boolean => {
    if (!target.namesThroughLinks) return false;
    return walkCwds.some((cwd) => {
      const key = `${cwd ?? ""}\0${glob}`;
      let hit = diskGlobs.get(key);
      if (hit === undefined) {
        // Past the budget the command was built to stall the guard.
        hit = globOnDiskReaches(glob, cwd, diskGlobBudget, globOptions, expandedReaches) !== false;
        diskGlobs.set(key, hit);
      }
      return hit;
    });
  };
  const formNamesTarget = (form: string): boolean => {
    if (target.namesLiteral(form)) return true;
    if ((GLOB_METACHAR_RE.test(form) || ZSH_GLOB_FLAG_RE.test(form)) && (globNames(form) || globReachesThroughLinks(form))) return true;
    for (const cwd of walkCwds) {
      if (target.namesThroughLinks?.(form, cwd)) return true;
      if (cwd === undefined) continue;
      if (isRelativeShellWord(form) && target.namesLiteral(resolve(cwd, form))) return true;
      if (GLOB_METACHAR_RE.test(form) && !/^[-/~$]/.test(form) && globNames(resolve(cwd, form))) return true;
    }
    return false;
  };

  const namesState = (text: string): boolean => {
    if (target.namesLiteral(text)) return true;
    // A word built by expansions, as each text the command says it may become:
    // after `cd sub`, `"${A:-cfg.json}"` may be sub/cfg.json, and with
    // `A=cfg.json.bak`, `"${A%.bak}"` is.
    if (text.includes("$")) {
      for (const word of quoteAwareWords(text)) {
        if (!word.includes("$")) continue;
        const forms = formsOfWord(word);
        if (forms === COMPLEX) return true;
        if (forms.some((form) => form !== word && formNamesTarget(form))) return true;
      }
    }
    // A glob the shell expands — its glob characters outside quotes — as the
    // paths it expands to.
    if (target.namesThroughLinks && (GLOB_METACHAR_RE.test(text) || ZSH_GLOB_FLAG_RE.test(text))) {
      for (const word of quoteAwareWords(text)) {
        const unquoted = word.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "");
        if (/[$`]/.test(word) || !(GLOB_METACHAR_RE.test(unquoted) || ZSH_GLOB_FLAG_RE.test(unquoted))) continue;
        if (globReachesThroughLinks(stripShellQuoting(word))) return true;
      }
    }
    for (const [, name] of text.matchAll(VAR_REFERENCE_RE)) {
      if (stateVars.has(name)) return true;
      // Its value judged from where the shell stands where it is used:
      // `cd sub; D=cfg.json; cp x "$D"` writes through sub/cfg.json.
      if (resolveVariable(name) === COMPLEX) return true;
      const values = resolvedValues(name);
      if (
        values &&
        values.some(
          (value) =>
            walkCwds.some(
              (cwd) =>
                (target.namesThroughLinks?.(value, cwd) ?? false) ||
                (cwd !== undefined && isRelativeShellWord(value) && target.namesLiteral(resolve(cwd, value))),
            ),
        )
      ) {
        return true;
      }
    }
    // Per token, not over the whole text: a glob compiled from a whole command
    // line matches nothing, and it is the individual operand — `~/.failproof*`
    // — that would expand onto the state. Expansions are spliced first, so one
    // holding a space (`settings$( true ).json`) stays inside its word.
    const spliced = spliceWordExpansions(text);
    // A quoted or escaped name with a space in it is ONE word to the shell:
    // `> "my cfg.json"` writes through a link of that name.
    if (target.namesThroughLinks && /["'\\]/.test(text)) {
      for (const word of quoteAwareWords(text)) {
        if (/\s/.test(word) && walkCwds.some((cwd) => target.namesThroughLinks!(word, cwd))) return true;
      }
    }
    // And a word handed over whole with its quotes already off: an operand,
    // `my cfg.json`.
    const whole = text.trim();
    if (target.namesThroughLinks && /\s/.test(whole) && !/["'\\]/.test(whole) && whole.length <= 4096) {
      if (walkCwds.some((cwd) => target.namesThroughLinks!(whole, cwd))) return true;
    }
    const here = walkCwds.filter((cwd): cwd is string => cwd !== undefined);
    return spliced.split(/\s+/).some((token) => {
      const word = unquotedToken(token);
      if (globNames(word)) return true;
      if (walkCwds.some((cwd) => target.namesThroughLinks?.(word, cwd))) return true;
      // A relative word lands where the shell stands: `settings.json` after
      // `cd ~/.claude`, `opencode` after `cd ~/.config`. Only words that could
      // be one of the target's names, or `.`/`..` steps, are resolved: the
      // rest cannot land on it, and resolving every word of a long line cost
      // more than the whole walk.
      for (const cwd of here) {
        const cwdHinted = target.hint === undefined || target.hint.test(cwd);
        for (const form of word.includes("=") ? [word, word.slice(word.indexOf("=") + 1)] : [word]) {
          if (!isRelativeShellWord(form)) continue;
          if (!cwdHinted && !target.hint!.test(form) && !/^\.{1,2}(?:\/\.{1,2})*\/?$/.test(form)) continue;
          if (target.namesLiteral(resolve(cwd, form))) return true;
        }
        if (GLOB_METACHAR_RE.test(word) && !/^[-/~$]/.test(word) && globNames(resolve(cwd, word))) return true;
      }
      return false;
    });
  };

  // Programs handed to an interpreter, judged whole (see INLINE_PROGRAM_RE).
  // Found where the interpreter really is a command: through the comment and
  // stored-text masks (`readable`), and only where its name is still there in
  // `commandsOnly`, which also blanks what a command that is not a shell takes
  // as a quoted argument — the example in `git commit -m 'Refuse python3 -c
  // "…"'`. Line continuations become blanks of the same width, so an offset in
  // one view is the same place in the other.
  const namesProgram = (program: string): boolean => (target.namesProgram ?? target.namesLiteral)(program) || namesState(program);
  const programText = lexed.readable.replace(/\\\r?\n/g, (joined) => " ".repeat(joined.length));
  for (const match of programText.matchAll(INLINE_PROGRAM_RE)) {
    const at = match.index + (/^[\s;&|(\x60]/.test(match[0]) ? 1 : 0);
    if (lexed.commandsOnly[at] !== programText[at]) continue;
    if (namesProgram(match[1])) return true;
  }
  for (const body of lexed.programBodies) {
    if (namesProgram(body)) return true;
  }

  let cwdInState = false;
  // Whether the walk has lost track of where the shell stands because it may
  // stand in too many places: a relative destination may then be anywhere,
  // the target included, until a `cd` lands it somewhere known again.
  let cwdLost = false;
  // How deep in `( … )` the walk is. A `cd`, `pushd` or `popd` inside a
  // subshell moves the subshell only, so where the shell stood — its
  // directory, its `pushd` stack, and whether that was inside the target —
  // comes back when the parenthesis closes: `(cd ~/.failproofai && cat x); rm
  // -rf node_modules` was denying a cleanup in an entirely unrelated
  // directory, and `(cd /tmp; pushd /tmp); popd` handed the parent a stack
  // entry it never had.
  let parenDepth = 0;
  const cwdScopes: Array<{
    depth: number;
    cwds: ReadonlyArray<string | undefined>;
    olds: ReadonlyArray<string | undefined>;
    inState: boolean;
    lost: boolean;
    dirs: DirStack;
  }> = [];
  // A loop header hands its word list to the body, and the body is a separate
  // pipeline that names nothing. Without this, `for f in ~/.failproofai/*; do
  // rm -rf $f; done` is a header that only expands and a body that only deletes
  // something called `$f`.
  let loopCarriesState = false;
  // A destination after a `cd` into the target names it, even relative — and
  // when the walk has lost track of where the shell stands, every relative
  // destination counts: `cd $D && cp x policies-config.json`.
  const namesHere = (text: string): boolean =>
    namesState(text) ||
    ((cwdInState || cwdLost) && walkCwds.includes(undefined) && (isRelativeShellWord(bareToken(text)) || isRelativeGlobWord(bareToken(text))));
  // The walk SPLITS the splittable text and READS the readable one: both keep
  // every offset, so each piece of one is the same piece of the other. Comments
  // and stored heredoc bodies are blank in both; separators inside a quoted
  // argument are blank only in the first, so a sed or awk program still
  // arrives with the separators and redirects it really has.
  const { readable, splittable } = lexed;
  for (const [pipelineStart, pipelineEnd] of cutRanges(splittable, PIPELINE_SEPARATORS)) {
    const pipeline = readable.slice(pipelineStart, pipelineEnd);
    const splitPipeline = splittable.slice(pipelineStart, pipelineEnd);
    if (!pipeline.trim()) continue;
    const reachesState = namesState(pipeline) || cwdInState || cwdLost || loopCarriesState;
    if (reachesState && LOOP_HEADER_RE.test(splitPipeline)) loopCarriesState = true;
    if (/(?:^|\s)done(?:\s|$)/.test(splitPipeline)) loopCarriesState = false;

    // A redirect is a write with no command in front of it — `> path` empties a
    // file on its own. Only a redirect whose TARGET is the state counts: the
    // previous version matched any `>` anywhere in the segment, so
    // `grep -r sudo ~/.failproofai 2>/dev/null` and
    // `cat ~/.failproofai/config.json > /tmp/backup.json` both denied, which is
    // exactly the diagnosis this guard must not block.
    if (reachesState) {
      for (const [, redirected] of splitPipeline.matchAll(REDIRECT_TARGET_RE)) {
        if (namesHere(redirected.replace(/^["']|["']$/g, ""))) return true;
      }
    }

    const simples = cutRanges(splitPipeline, /\|/);
    for (const [simpleIndex, [simpleStart, simpleEnd]] of simples.entries()) {
      const simple = pipeline.slice(simpleStart, simpleEnd);
      const splitSimple = splitPipeline.slice(simpleStart, simpleEnd);
      parenDepth += (splitSimple.match(/\(/g) ?? []).length;
      // A command substitution is one word however many spaces it holds:
      // `cp x ~/.claude/settings$( true ).json` has three operands, not five.
      const words = commandWords(spliceWordExpansions(blankRedirects(simple, splitSimple), true));
      const head = words.length > 0 ? commandBasename(words[0]) : "";
      // Track the shell's position before judging: a `cd` INTO the state makes
      // every later relative path a state path, and a `cd` back out ends that.
      if (head === "cd" || head === "pushd" || head === "popd") {
        // Every command of a pipeline runs in a subshell, so one before a `|`
        // moves nothing: `cd ~/.claude | cat; cp x settings.json` copies into
        // the directory the shell already stood in. zsh runs the LAST command
        // in the shell itself and bash does not, so after that one the shell
        // may stand in either place.
        if (simpleIndex === simples.length - 1) {
          if (parenDepth > 0) cwdScopes.push({ depth: parenDepth, cwds: walkCwds, olds: oldCwds, inState: cwdInState, lost: cwdLost, dirs: dirStack });
          const before = walkCwds;
          let after: ReadonlyArray<string | undefined> = before;
          let mayFail = false;
          const stackWords = head === "cd" ? [] : quoteAwareCommandWords(simple).words.slice(1);
          // `-n` changes the stack and leaves the shell where it is; `+N`/`-N`
          // rotate the stack, so any entry of it may end up where the shell stands.
          const stackOnly = stackWords.includes("-n");
          const rotation = stackWords.some((w) => /^[+-]\d+$/.test(w));
          const stackDirs = (): Array<string | undefined> => {
            const dirs: Array<string | undefined> = [];
            for (let entry = dirStack; entry !== null; entry = entry.below) dirs.push(...entry.dirs);
            return dirs;
          };
          if (head === "popd" && stackOnly) {
            if (dirStack !== null) dirStack = dirStack.below;
          } else if (rotation) {
            // The stack's order after a rotation is not followed: every entry
            // may now hold any of the directories, so every later `popd` may
            // land on any of them.
            const all = [...new Set([...before, ...stackDirs()])];
            let depth = 0;
            for (let entry = dirStack; entry !== null; entry = entry.below) depth++;
            dirStack = null;
            for (let k = 0; k < depth; k++) dirStack = { dirs: all, below: dirStack };
            if (!stackOnly) after = all;
          } else if (head === "popd") {
            // `popd` returns to wherever the shell was before `pushd`, which
            // ends the window as surely as a `cd` out does. Without it every
            // command for the rest of the line was judged as if it stood in
            // the state directory. On an empty stack it fails and the shell
            // stays where it is.
            if (dirStack !== null) {
              cwdInState = false;
              after = dirStack.dirs;
              dirStack = dirStack.below;
            }
          } else if (head === "pushd" && !stackWords.some((w) => !w.startsWith("-") && !/^[+-]\d+$/.test(w))) {
            // A bare `pushd` swaps the shell's directory with the top of the stack.
            if (dirStack !== null) {
              after = dirStack.dirs;
              dirStack = { dirs: before, below: dirStack.below };
            }
          } else {
            const operands = quoteAwareCommandWords(simple).words.slice(1);
            // Quote-aware, so `cd "$(dirname ~/.claude/settings.json)"` is one
            // operand. A bare `-` is OLDPWD.
            const operand = operands.find((w) => w === "-" || !w.startsWith("-"));
            // `cd -P` follows links before `..`, the way the kernel walks:
            // with `link -> ~/.claude/x`, `cd -P link/..` lands in ~/.claude.
            const physical = head === "cd" && operands.some((w) => /^-[A-Za-z@]*P/.test(w));
            if (operand === "-") {
              after = oldCwds;
              // An OLDPWD from before this command could be anywhere, the target included.
              cwdInState =
                oldMayBeInitial ||
                (target.cwd !== undefined && oldCwds.includes(undefined)) ||
                oldCwds.some((dir) => dir !== undefined && namesState(dir));
            } else {
              cwdInState = operand !== undefined && namesState(operand);
              // An operand built by expansions moves the shell to each place
              // its texts name (`D=sub; cd "$D"`), or somewhere unknown.
              const operandForms = operand !== undefined && /[$`]/.test(operand) ? valuesOfWord(operand) : null;
              const places: Array<string | undefined> = operandForms ?? [operand];
              after = [
                ...new Set([
                  ...before.flatMap((cwd) =>
                    places.map((place) =>
                      physical && place !== undefined && !/[$`]/.test(place)
                        ? physicalAgentPath(place, cwd) ?? cdDestination(cwd, place)
                        : cdDestination(cwd, place),
                    ),
                  ),
                  ...(operandForms ? [undefined] : []),
                ]),
              ];
              // failproofai's own state directory is there wherever this guard
              // runs, so a `cd` into it does not fail (found by #1058's tests on
              // #1053: `cd ~/.failproofai; …; cd -` returned to where it began).
              const intoState = operand !== undefined && FAILPROOFAI_STATE_PATH_RE.test(operand) && !/[$`*?[]/.test(operand);
              mayFail = !intoState && after.some((dir) => dir === undefined || !isDirectoryNow(dir));
            }
            if (head === "pushd") {
              if (stackOnly) {
                // `pushd -n DIR` files DIR under the top and stays put.
                dirStack = { dirs: after, below: dirStack };
                after = before;
                mayFail = false;
              } else {
                dirStack = { dirs: before, below: dirStack };
              }
            }
          }
          // A `cd` that fails leaves OLDPWD alone too: after `cd /missing`,
          // `cd -` may still return to where an earlier `cd` left.
          if (!mayFail && after !== before) oldMayBeInitial = false;
          oldCwds = mayFail ? [...new Set([...before, ...oldCwds])] : after === before ? oldCwds : before;
          walkCwds = [...new Set(mayFail || simples.length > 1 ? [...after, ...before] : after)];
          // Past a few places the walk stops naming them, and a relative
          // destination may then be in any of them, the target included: from
          // there on every one counts, until a `cd` lands somewhere known.
          // A directory that is not there, and that nothing on the line can
          // make, is one no `cd` reaches; past the limit those places go first,
          // so `cd a && cd b && … && cd e` from a project without them is not
          // 2^5 places (found by #1058's tests on #1053). The session's own
          // directory always counts as there.
          if (walkCwds.length > 16) {
            walkCwds = walkCwds.filter(
              (dir) => dir === undefined || dir === target.cwd || lineMakesDirectories || isDirectoryNow(dir),
            );
            if (walkCwds.length === 0) walkCwds = [target.cwd];
          }
          if (walkCwds.length > 16) {
            cwdLost = true;
            walkCwds = [undefined];
          } else if (walkCwds.every((dir) => dir !== undefined)) {
            cwdLost = false;
          }
        }
      } else if (reachesState && simpleIndex > 0 && quoteAwareCommandWords(simple).readsStdinProgram) {
        // A bare shell or interpreter after a pipe runs the text piped into it:
        // `echo 'rm -rf ~/.claude' | sh`. Whatever names the target upstream is
        // its program.
        return true;
      } else if ((reachesState || (head === "git" && gitReachesTarget(quoteAwareCommandWords(simple).words, walkCwds, namesHere, valuesOfWord))) && words.length > 0) {
        // `xargs` hands the paths on its stdin to the command after it, so a
        // copy or a `tee` fed by `echo <path> |` names its destination nowhere
        // in its own words. Judged like `find -exec`: only a reader is safe.
        // Read from the command's own words, not its quoted arguments.
        if (quoteAwareCommandWords(simple).viaXargs && !SAFE_EXEC_COMMANDS.has(head)) return true;
        // Judged BEFORE the closing parenthesis is counted: a `rm -rf ./*)`
        // still runs inside the subshell it closes.
        if (simpleCommandDestroys(words, namesHere, target, simple, cwdInState || cwdLost, walkCwds, valuesOfWord)) return true;
      }
      parenDepth -= (splitSimple.match(/\)/g) ?? []).length;
      while (cwdScopes.length > 0 && parenDepth < cwdScopes[cwdScopes.length - 1].depth) {
        const scope = cwdScopes.pop()!;
        walkCwds = scope.cwds;
        oldCwds = scope.olds;
        cwdInState = scope.inState;
        cwdLost = scope.lost;
        dirStack = scope.dirs;
      }
    }
  }
  return false;
}
const FAILPROOFAI_UNINSTALL_RE = /(?:npm\s+(?:uninstall|remove|un|r)\s.*failproofai|bun\s+remove\s.*failproofai|yarn\s+global\s+remove\s+failproofai|pnpm\s+(?:remove|uninstall|un)\s.*failproofai)/;
// warnGitAmend
const GIT_AMEND_RE = /\bgit\s+commit\b.*--amend\b/;
// warnGitStashDrop
const GIT_STASH_DROP_RE = /\bgit\s+stash\s+(?:drop|clear)\b/;
// warnGitClean
/**
 * `git`, however the command line spells it. Same shape as {@link RM_CMD_RE}:
 * an absolute path to the binary does not change what it does.
 */
const GIT_CMD_RE = /^(?:\/\S*\/)?git$/;
/** A short-flag cluster: `-f`, `-fdx`, `-xdf`. */
const SHORT_FLAG_CLUSTER_RE = /^-[A-Za-z]+$/;
/**
 * `clean.requireForce=false`, the config that makes `git clean` delete with no
 * `-f` at all — and settable per invocation as `git -c
 * clean.requireForce=false clean -xd`. Reading the subcommand's flags alone
 * would call that "no force, no warning" on the one spelling that needs none.
 */
const GIT_CLEAN_FORCE_WAIVED_RE = /^clean\.requireforce=(?:false|0|no|off)$/i;
/**
 * The default `destructiveFlags`, and why the condition is these three letters
 * rather than "any `git clean`".
 *
 * `git clean` deletes nothing without `-f` / `--force` (or the config above),
 * and `-n` / `--dry-run` only prints — so force is the precondition and
 * dry-run is the exemption. What force ALONE removes is untracked files in the
 * current directory: the narrowest spelling, and the one people mean when they
 * tidy up. These are the letters that widen the blast radius past that:
 *
 * - `-x` also removes IGNORED files — `.env`, local config, editor state,
 *   scratch work. That is the data that genuinely cannot be rebuilt by running
 *   a command, and it is what makes `git clean -fdx` the severe spelling.
 * - `-X` removes ONLY ignored files: the same loss, tracked tree untouched.
 * - `-d` also removes untracked DIRECTORIES — whole new subtrees git has never
 *   had a copy of.
 *
 * A bare `git clean -f` is deliberately absent. It has the smallest radius and
 * by far the most traffic, and a guard that fires on the ordinary spelling is
 * one people switch off — which would cost them the `-fdx` warning too. Add
 * `"f"` to `destructiveFlags` to opt into it.
 */
const GIT_CLEAN_DESTRUCTIVE_FLAGS = ["d", "x", "X"];
// warnAllFilesStaged
const GIT_ADD_ALL_RE = /\bgit\s+add\s+(?:-A\b|--all\b|\.(?:\s|$|;|&&|\|\|))/;
// warnGlobalPackageInstall
const NPM_GLOBAL_RE = /\bnpm\s+(?:install|i)\b(?=.*(?:\s-g\b|--global\b))/;
const YARN_GLOBAL_RE = /\byarn\s+global\s+add\b/;
const PNPM_GLOBAL_RE = /\bpnpm\s+(?:add|install|i)\b(?=.*(?:\s-g\b|--global\b))/;
const BUN_GLOBAL_RE = /\bbun\s+(?:install|add)\b(?=.*(?:\s-g\b|--global\b))/;
const CARGO_INSTALL_RE = /\bcargo\s+install\b/;
const PIP_SYSTEM_RE = /\bpip(?:3)?\s+install\b(?=.*(?:--user\b|--break-system-packages\b))/;
// preferPackageManager — maps manager name → detection patterns
const PKG_MANAGER_DETECTORS: Record<string, RegExp[]> = {
  pip: [/\bpip\b/, /\bpip3\b/, /\bpython3?\s+-m\s+pip\b/],
  npm: [/\bnpm\b/, /\bnpx\b/],
  yarn: [/\byarn\b/],
  pnpm: [/\bpnpm\b/, /\bpnpx\b/],
  bun: [/\bbun\b/, /\bbunx\b/],
  uv: [/\buv\b/],
  poetry: [/\bpoetry\b/],
  pipenv: [/\bpipenv\b/],
  conda: [/\bconda\b/],
  cargo: [/\bcargo\b/],
};
// warnBackgroundProcess
const NOHUP_RE = /\bnohup\s+\S/;
const SCREEN_DETACH_RE = /\bscreen\s+-[A-Za-z]*d[A-Za-z]*\b/;
const TMUX_DETACH_RE = /\btmux\s+(?:new-session|new)\b[^|&;]*-d\b/;
const DISOWN_RE = /\bdisown\b/;
const BACKGROUND_AMPERSAND_RE = /(?<![&|])\s?&\s*(?:$|#|;)/;
// Infra Commands — leading-token detection across shell separators.
// Each regex matches the CLI name only when it appears as the first token of a
// command segment (start-of-string or after ; && || |). Trailing \s prevents
// false matches on names like "kubectlx" or "awsctl".
const KUBECTL_RE = /(?:^|[;\n]|&&|\|\|?|&)\s*kubectl(?:\s|$)/;
const TERRAFORM_RE = /(?:^|[;\n]|&&|\|\|?|&)\s*(?:terraform|tofu)(?:\s|$)/;
const AWS_CLI_RE = /(?:^|[;\n]|&&|\|\|?|&)\s*aws(?:\s|$)/;
const GCLOUD_RE = /(?:^|[;\n]|&&|\|\|?|&)\s*gcloud(?:\s|$)/;
const AZ_CLI_RE = /(?:^|[;\n]|&&|\|\|?|&)\s*az(?:\s|$)/;
const HELM_RE = /(?:^|[;\n]|&&|\|\|?|&)\s*helm(?:\s|$)/;
// gh: only mutating / pipeline-trigger subcommands. Read-only forms
// (gh pr view, gh run list, gh api ...) are intentionally allowed because
// failproofai's own workflow policies depend on them.
const GH_PIPELINE_RE = /(?:^|[;\n]|&&|\|\|?|&)\s*gh\s+(?:workflow\s+(?:run|enable|disable)|run\s+(?:rerun|cancel)|pr\s+merge|release\s+(?:create|delete)|cache\s+delete|secret\s+(?:set|delete))\b/;
// Caches the current branch per cwd to avoid repeated execSync calls, gated
// on .git/HEAD's mtime rather than reused unconditionally for the life of
// the process. In the one-shot-process model that unconditional reuse cost
// nothing (the cache never outlived a single hook call), but the daemon's
// warm worker keeps this Map alive across many calls and potentially many
// different projects' cwds — reusing a branch name forever would silently
// deny/allow a Stop based on a branch the user checked out an hour ago.
// git updates .git/HEAD's mtime on every checkout/switch, so a cheap local
// statSync (no subprocess) is a real, precise invalidation signal. Falls
// back to always re-fetching (no caching) when .git/HEAD can't be stat'd
// (worktrees/submodules), matching today's behavior for that case. Bounded
// at 500 entries so a warm worker touching many projects over its lifetime
// doesn't grow this unboundedly.
const gitBranchCache = new Map<string, { branch: string; headMtimeMs: number }>();
const GIT_BRANCH_CACHE_MAX_ENTRIES = 500;
function statGitHeadMtimeMs(cwd: string): number | null {
  try {
    return statSync(join(cwd, ".git", "HEAD")).mtimeMs;
  } catch {
    return null;
  }
}
function getCurrentBranch(cwd: string): string | null {
  try {
    const headMtimeMs = statGitHeadMtimeMs(cwd);
    const cached = gitBranchCache.get(cwd);
    if (cached && headMtimeMs !== null && cached.headMtimeMs === headMtimeMs) {
      return cached.branch || null;
    }
    const branch = execSync("git rev-parse --abbrev-ref HEAD", {
      cwd,
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      timeout: 3000,
    }).trim();
    if (headMtimeMs !== null) {
      if (gitBranchCache.size >= GIT_BRANCH_CACHE_MAX_ENTRIES) gitBranchCache.clear();
      gitBranchCache.set(cwd, { branch, headMtimeMs });
    }
    return branch || null;
  } catch {
    return null;
  }
}
function getHeadSha(cwd: string): string | null {
  try {
    const sha = execSync("git rev-parse HEAD", {
      cwd,
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      timeout: 3000,
    }).trim();
    return sha || null;
  } catch {
    return null;
  }
}
interface CiCheck {
  name: string;
  status: string;
  conclusion: string;
}
/** Fetch third-party check runs (non-GitHub-Actions) for a commit via the Checks API. */
function getThirdPartyCheckRuns(cwd: string, sha: string): CiCheck[] {
  try {
    const json = execFileSync(
      "gh",
      [
        "api",
        `repos/{owner}/{repo}/commits/${sha}/check-runs`,
        "--jq",
        '.check_runs | map(select(.app.slug != "github-actions")) | map({name: .name, status: .status, conclusion: (.conclusion // "")})',
      ],
      {
        cwd,
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
        timeout: 15000,
      },
    ).trim();

    if (!json || json === "[]") return [];
    return JSON.parse(json) as CiCheck[];
  } catch {
    return [];
  }
}
/** Fetch commit statuses (legacy Status API) and normalize to CiCheck format. */
function getCommitStatuses(cwd: string, sha: string): CiCheck[] {
  try {
    const json = execFileSync(
      "gh",
      [
        "api",
        `repos/{owner}/{repo}/commits/${sha}/statuses`,
        "--jq",
        'map({name: .context, state: .state}) | unique_by(.name)',
      ],
      {
        cwd,
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
        timeout: 15000,
      },
    ).trim();

    if (!json || json === "[]") return [];
    const statuses = JSON.parse(json) as Array<{ name: string; state: string }>;
    return statuses.map((s) => ({
      name: s.name,
      status: s.state === "pending" ? "in_progress" : "completed",
      conclusion: s.state === "pending" ? "" : s.state === "success" ? "success" : "failure",
    }));
  } catch {
    return [];
  }
}
/**
 * Check if a command matches an allow pattern using token-by-token comparison.
 * The "*" token is a wildcard. Extra command tokens beyond the pattern are allowed,
 * UNLESS any token is a standalone shell operator (&&, ||, |, ;) OR contains an
 * embedded shell metacharacter — both cases are rejected to prevent bypass via
 * appended sub-commands or glued operators (e.g. "nginx;" or "nginx;evil").
 */
function matchesAllowedPattern(cmd: string, pattern: string): boolean {
  const cmdTokens = parseArgvTokens(cmd);
  const patTokens = parseArgvTokens(pattern);
  if (cmdTokens.length < patTokens.length) return false;
  // Reject commands containing standalone shell-operator tokens
  if (cmdTokens.some((tok) => SHELL_OPERATORS.has(tok))) return false;
  // Reject any token containing embedded shell metacharacters
  if (cmdTokens.some((tok) => SHELL_METACHAR_RE.test(tok))) return false;
  return patTokens.every((tok, i) => tok === "*" || tok === cmdTokens[i]);
}

// -- Policy implementations --
function sanitizeJwt(ctx: PolicyContext): PolicyResult {
  // PostToolUse: scrub JWT patterns from tool output
  const output = JSON.stringify(ctx.payload);
  if (JWT_RE.test(output)) {
    return {
      decision: "deny",
      reason: "JWT token detected in tool output",
      message: "[REDACTED: JWT token removed by failproofai]",
    };
  }
  return allow();
}
function sanitizeApiKeys(ctx: PolicyContext): PolicyResult {
  // PostToolUse: scrub common API key patterns from tool output
  const output = JSON.stringify(ctx.payload);
  for (const [pattern, label] of API_KEY_PATTERNS) {
    if (pattern.test(output)) {
      return {
        decision: "deny",
        reason: `${label} detected in tool output`,
        message: `[REDACTED: ${label} removed by failproofai]`,
      };
    }
  }

  // Check additional user-configured patterns
  const additional = ((ctx.params?.additionalPatterns ?? []) as Array<{ regex: string; label: string }>);
  for (const { regex, label } of additional) {
    try {
      if (new RegExp(regex).test(output)) {
        return {
          decision: "deny",
          reason: `${label} detected in tool output`,
          message: `[REDACTED: ${label} removed by failproofai]`,
        };
      }
    } catch {
      hookLogWarn(`additionalPatterns: invalid regex "${regex}", skipping`);
    }
  }

  return allow();
}
function sanitizeConnectionStrings(ctx: PolicyContext): PolicyResult {
  // PostToolUse: scrub database connection strings with embedded credentials
  const output = JSON.stringify(ctx.payload);
  if (CONNECTION_STRING_RE.test(output)) {
    return {
      decision: "deny",
      reason: "Database connection string with credentials detected in tool output",
      message: "[REDACTED: connection string removed by failproofai]",
    };
  }
  return allow();
}
function sanitizePrivateKeyContent(ctx: PolicyContext): PolicyResult {
  // PostToolUse: scrub PEM private key blocks from tool output
  const output = JSON.stringify(ctx.payload);
  if (PRIVATE_KEY_RE.test(output)) {
    return {
      decision: "deny",
      reason: "Private key content detected in tool output",
      message: "[REDACTED: private key content removed by failproofai]",
    };
  }
  return allow();
}
function sanitizeBearerTokens(ctx: PolicyContext): PolicyResult {
  // PostToolUse: scrub Authorization: Bearer tokens from tool output
  const output = JSON.stringify(ctx.payload);
  if (BEARER_TOKEN_RE.test(output)) {
    return {
      decision: "deny",
      reason: "Bearer token detected in tool output",
      message: "[REDACTED: Bearer token removed by failproofai]",
    };
  }
  return allow();
}
function warnDestructiveSql(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (!SQL_TOOL_RE.test(cmd)) return allow();

  // DROP or TRUNCATE always warns
  if (DESTRUCTIVE_SQL_RE.test(cmd)) {
    return instruct(
      "STOP: This command contains destructive SQL (DROP/TRUNCATE/DELETE). Confirm with the user before executing.",
    );
  }

  // DELETE FROM without WHERE warns
  if (DELETE_NO_WHERE_RE.test(cmd) && !SQL_WHERE_RE.test(cmd)) {
    return instruct(
      "STOP: This command contains destructive SQL (DROP/TRUNCATE/DELETE). Confirm with the user before executing.",
    );
  }

  return allow();
}
function warnLargeFileWrite(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Write") return allow();
  const content = ctx.toolInput?.content as string | undefined;
  if (typeof content !== "string") return allow();
  const thresholdKb = ((ctx.params?.thresholdKb ?? 1024) as number);
  const thresholdBytes = thresholdKb * 1024;
  if (content.length > thresholdBytes) {
    return instruct(
      `STOP: You are writing a file larger than ${thresholdKb}KB (${Math.round(content.length / 1024)}KB). This is unusually large. Confirm this is intentional before proceeding.`,
    );
  }
  return allow();
}
function warnPackagePublish(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (PUBLISH_CMD_RE.test(cmd)) {
    return instruct(
      "STOP: This command publishes a package to a public registry. Confirm with the user that this is intentional.",
    );
  }
  return allow();
}
function protectEnvVars(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  // Block: env, printenv, echo $VAR, export VAR=
  if (ENV_PRINTENV_RE.test(cmd)) {
    return deny("Command reads environment variables");
  }
  if (ECHO_ENV_RE.test(cmd)) {
    return deny("Command echoes environment variable");
  }
  if (EXPORT_RE.test(cmd)) {
    return deny("Command exports environment variable");
  }
  if (ENV_DUMP_RE.test(cmd) || (SCRIPT_INTERP_RE.test(cmd) && ENV_OBJECT_RE.test(cmd))) {
    return deny("Command dumps environment variables");
  }
  // PowerShell: $env:VAR
  if (PS_ENV_VAR_RE.test(cmd)) {
    return deny("Command reads environment variable via PowerShell");
  }
  // PowerShell: Get-ChildItem Env: / dir env: / gci env: / ls env:
  if (PS_CHILDITEM_ENV_RE.test(cmd)) {
    return deny("Command reads environment variables via PowerShell");
  }
  // PowerShell: [Environment]::GetEnvironmentVariable
  if (DOTNET_GETENV_RE.test(cmd)) {
    return deny("Command reads environment variable via .NET");
  }
  // cmd: echo %VAR%
  if (CMD_ECHO_ENV_RE.test(cmd)) {
    return deny("Command echoes environment variable via cmd");
  }
  return allow();
}
function blockEnvFiles(ctx: PolicyContext): PolicyResult {
  const cmd = getCommand(ctx);
  const filePath = getFilePath(ctx);

  // Check file_path for Read/Write tools (match both / and \ path separators)
  if (filePath && ENV_FILE_PATH_RE.test(filePath)) {
    return deny("Access to .env file blocked");
  }
  // Check Bash commands referencing .env files
  if (ctx.toolName === "Bash" && ENV_CMD_RE.test(cmd)) {
    return deny("Command references .env file");
  }
  return allow();
}
/**
 * True when a segment runs an elevation binary IN COMMAND POSITION.
 *
 * Anchored structurally rather than by token, for the reason `namesSelfPause`
 * is: `SUDO_RE` required the literal token `sudo` at a command boundary, so
 * **`/usr/bin/sudo rm -rf /` was ALLOWED** — a direct invocation, no
 * obfuscation, one absolute path away from root on a `defaultEnabled` guard.
 * Every other form the shell resolves before settling on the binary — prefix
 * assignments, redirections, runners and their flags — is walked off first, and
 * the comparison is on the BASENAME so a path cannot hide the name.
 *
 * `doas` is included because it is the same capability under a different name;
 * a machine with `doas` installed and only `sudo` blocked is not blocked.
 *
 * This raises the bar; it does not close the class. `bash -c "sudo …"`, a
 * variable (`S=sudo; $S …`) and base64-through-a-pipe all still reach root,
 * because static inspection of one command string cannot follow them. Closing
 * that properly needs enforcement below the shell, not a better regex.
 */
/**
 * Split a command into per-segment TOKEN LISTS the way a shell reads it.
 *
 * Distinct from `shellSegments` below, which returns raw segment STRINGS and is
 * what the deletion policies want. Named apart deliberately: defining a second
 * `shellSegments` here shadowed that one, silently broke every `rm -rf` check,
 * and disabled this matcher too — caught only because `tsc` reports duplicate
 * implementations.
 *
 * Segmentation happens on the RAW string and skips separators inside quotes,
 * which is the whole point: stripping quoting FIRST turns `\|` — a literal pipe
 * in a grep alternation — into a real separator, so `grep "a\|sudo b"` parses
 * as a command called `sudo` and gets denied. That is a common enough pattern
 * that over-blocking it is worse than the evasion it would catch.
 *
 * Each token is unquoted individually afterwards, which still defeats `\sudo`
 * and `"sudo"` without ever letting quote removal change where the boundaries
 * are. Quoted tokens are returned separately so a caller can decide whether
 * their CONTENTS deserve a second look — see `EVAL_FLAG_RE`.
 */
function quoteAwareSegments(command: string): Array<string[]> {
  const segments: Array<string[]> = [];
  let tokens: string[] = [];
  let token = "";
  let quote: '"' | "'" | null = null;
  const endToken = () => {
    if (token) tokens.push(token);
    token = "";
  };
  const endSegment = () => {
    endToken();
    if (tokens.length) segments.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      // Inside single quotes a backslash is literal; inside double quotes it escapes.
      if (c === "\\" && quote === '"' && i + 1 < command.length) {
        token += command[++i];
        continue;
      }
      if (c === quote) {
        quote = null;
        continue;
      }
      token += c;
      continue;
    }
    if (c === "\\" && i + 1 < command.length) {
      // An escaped character is literal — `\sudo` is still sudo, and `\|` is a
      // pipe CHARACTER rather than a separator.
      token += command[++i];
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (/\s/.test(c)) {
      endToken();
      continue;
    }
    if (/[;&|\n\r(){}`]/.test(c)) {
      endSegment();
      continue;
    }
    token += c;
  }
  endSegment();
  return segments;
}
/** `-c` and friends: the flags whose ARGUMENT is a command, not data. */
const EVAL_FLAG_RE = /^-{1,2}c$/;
/**
 * True when a command runs an elevation binary IN COMMAND POSITION.
 *
 * Anchored structurally rather than by token, for the reason `namesSelfPause`
 * is: `SUDO_RE` required the literal token `sudo` at a command boundary, so
 * **`/usr/bin/sudo rm -rf /` was ALLOWED** — a direct invocation, no
 * obfuscation, one absolute path away from root on a `defaultEnabled` guard.
 * Every other form the shell resolves before settling on the binary — prefix
 * assignments, redirections, runners and their flags — is walked off first, and
 * the comparison is on the BASENAME so a path cannot hide the name.
 *
 * `doas` is included because it is the same capability under a different name;
 * a machine with `doas` installed and only `sudo` blocked is not blocked.
 *
 * A quoted argument is re-examined ONLY when the command that owns it is a
 * shell runner invoked with an eval flag (`bash -c "sudo …"`). That distinction
 * is load-bearing: `bash -c "sudo x"` and `grep "a|sudo x"` are identical from
 * the outside, and the only thing separating an execution from a search string
 * is whether the receiving binary evaluates its argument.
 *
 * This raises the bar; it does not close the class. A variable (`S=sudo; $S …`),
 * base64 through a pipe, and a wrapper script on disk all still reach root,
 * because static inspection of one command string cannot follow them. Closing
 * that properly needs enforcement below the shell, not a better matcher.
 */
function namesElevation(command: string, depth = 0): boolean {
  for (const tokens of quoteAwareSegments(command)) {
    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i];
      const base = token.slice(token.lastIndexOf("/") + 1);
      // `sudo`/`doas` are themselves in COMMAND_PREFIX_TOKENS (they legitimately
      // stand in front of another binary), so they must be tested BEFORE the
      // skip list or the walk would step straight over the thing being looked for.
      if (base === "sudo" || base === "doas") return true;
      const isSkippable =
        ENV_ASSIGNMENT_RE.test(token) ||
        token.startsWith("-") ||
        token.startsWith(">") ||
        token.startsWith("<") ||
        RUNNER_OPERAND_RE.test(token) ||
        COMMAND_PREFIX_TOKENS.has(base);
      if (!isSkippable) break;
      // `sh -c "…"` / `bash -c "…"`: the next token is a COMMAND. Bounded
      // recursion so a nested `bash -c "bash -c …"` cannot spin.
      if (EVAL_FLAG_RE.test(token) && depth < 3 && i + 1 < tokens.length) {
        if (namesElevation(tokens[i + 1], depth + 1)) return true;
      }
      i++;
    }
  }
  return false;
}
function blockSudo(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx).trimStart();
  // ONE pass. `shellSegments` unquotes each token individually, so `\sudo` and
  // `"sudo"` are still caught — without a whole-string strip, which is what
  // turned an escaped pipe in `grep "a\|sudo b"` into a segment separator and
  // denied an ordinary search.
  if (namesElevation(cmd)) {
    // Check allowPatterns — match against parsed tokens, not raw string
    const allowPatterns = ((ctx.params?.allowPatterns ?? []) as string[]);
    if (allowPatterns.some((p) => matchesAllowedPattern(cmd, p))) return allow();
    return deny("sudo commands are blocked");
  }
  // PowerShell: Start-Process -Verb RunAs (elevation)
  if (PS_ELEVATION_RE.test(cmd)) {
    return deny("Elevated process launch is blocked");
  }
  // Windows: runas command
  if (RUNAS_RE.test(cmd)) {
    return deny("runas elevation is blocked");
  }
  return allow();
}

/**
 * A pause the agent can issue is not a guardrail.
 *
 * `failproofai config --pause` is a human affordance: you watched the agent get
 * blocked, you judged the block wrong, you suspended enforcement for a bit. An
 * agent that can run it turns every other policy advisory — it need only shell
 * out once to switch them all off, and the pause even survives into later turns.
 *
 * This raises the bar rather than closing the class: an agent can still reach
 * the same state obfuscated (base64, a wrapper script, an alias). Closing it
 * properly means the pause cannot originate from a tool call at all — a
 * dashboard action, or a daemon that accepts it only from a TTY. Until then,
 * the honest description of this policy is "stops the obvious attempt".
 *
 * It is deliberately NOT redundant with `block-failproofai-commands`, which
 * blocks the CLI far more broadly. That one anchors on a command boundary
 * (`FAILPROOFAI_CLI_RE`), so `npx -y failproofai config --pause` does not match
 * it — and being broad, it is a policy people plausibly switch off so agents
 * can run `failproofai audit`. Neither gap should leave pausing reachable, so
 * this stays narrow, matches the runner forms, and survives that one being off.
 */
function blockCurlPipeSh(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (CURL_PIPE_SH_RE.test(cmd)) {
    return deny("Piping downloads to shell is blocked");
  }
  // PowerShell: iwr | iex, irm | iex, Invoke-WebRequest | Invoke-Expression
  if (PS_WEB_PIPE_RE.test(cmd)) {
    return deny("Piping downloads to Invoke-Expression is blocked");
  }
  return allow();
}
function extractGitPushArgs(cmd: string): string[] {
  return cmd
    .split(/&&|\|\||[|;\n]/)
    .map((s) => s.trim())
    .filter((s) => /^git\s+push\s/.test(s))
    .map((s) => s.replace(/^git\s+push\s+/, ""));
}
function blockPushMaster(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const protectedBranches = ((ctx.params?.protectedBranches ?? ["main", "master"]) as string[]);
  if (protectedBranches.length === 0) return allow();
  const args = extractGitPushArgs(getCommand(ctx));
  const branchPattern = new RegExp(`\\b(?:${protectedBranches.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`);
  if (args.some((a) => branchPattern.test(a))) {
    return deny(`Pushing to ${protectedBranches.join("/")} is blocked`);
  }
  return allow();
}

// -- block-rm-rf: deletion-target resolution --
/**
 * Leading shell forms that resolve to a home directory: `~`, `~user`, `$HOME`,
 * `${HOME}`. The lookahead keeps `$HOMEBREW_PREFIX` (a variable this policy
 * cannot resolve) from being mistaken for `$HOME`.
 */
const HOME_PREFIX_RE = /^(?:~[A-Za-z0-9_.-]*|\$HOME|\$\{HOME\})(?=$|\/)/;
/** `rm`, `/bin/rm`, `/usr/bin/rm`, … — the command word of a delete. */
const RM_CMD_RE = /^(?:\/\S*\/)?rm$/;
/** `find` expression that deletes: `-delete`, `-exec rm`, `-execdir rm`, `-ok rm`. */
// Same shape as RM_CMD_RE: `find` is just as dangerous when invoked by
// absolute path (`/usr/bin/find / -delete`), so match both forms.
const FIND_CMD_RE = /^(?:\/\S*\/)?find$/;
const FIND_EXEC_RE = /^-(?:exec|execdir|ok|okdir)$/;
/** find's global options, which precede its path operands (`find -L / -delete`). */
const FIND_GLOBAL_OPT_RE = /^-(?:[HLP]|D|O\d*)$/;
/** First token of find's expression — everything before it is a path operand. */
const FIND_EXPR_START_RE = /^(?:-|\\?[(!])/;
/**
 * Roots that exist to hold throwaway data. A delete of the root itself is still
 * catastrophic (`rm -rf /tmp` wipes every process's scratch space); a delete of
 * something *inside* one is ordinary work.
 */
const SCRATCH_ROOTS = ["/tmp", "/var/tmp"];
/**
 * How many path segments below a root (`/` or a home directory) a delete has to
 * reach before it stops being catastrophic. `/etc` (1) and `/home/chetan` (2)
 * are system- and user-level directories; `/home/chetan/project` (3) is a
 * specific thing the caller meant to delete.
 */
const CATASTROPHIC_DEPTH = 2;
/** Expand the leading `~` / `$HOME` / `${HOME}` of a path to the real home directory. */
function expandHomePrefix(path: string): string {
  const m = path.match(/^(?:~|\$HOME|\$\{HOME\})(?=$|\/)/);
  return m ? homedir() + path.slice(m[0].length) : path;
}
/** Drop a trailing `/*` glob and any trailing slashes: `/tmp/foo/*` → `/tmp/foo`. */
function stripTrailingGlob(path: string): string {
  return path.replace(/\/\*$/, "").replace(/\/+$/, "");
}
/**
 * Would deleting this target be catastrophic?
 *
 * Rather than pattern-matching the raw command text, this resolves the token as
 * far as the shell would: quotes are stripped, `~` / `$HOME` are recognised as a
 * root in their own right, and the remaining path segments are counted. A target
 * within {@link CATASTROPHIC_DEPTH} segments of either root (`/` or home) takes
 * out the machine or the user's data.
 *
 * Fails safe: a token whose head is an expansion this policy cannot evaluate —
 * command substitution (`$(…)`, backticks) or any variable other than `$HOME` —
 * could expand to `/`, so it counts as catastrophic. Relative targets are not
 * flagged: they resolve under the working directory, not under a root.
 */
function isCatastrophicTarget(token: string): boolean {
  const raw = token.replace(/^['"]|['"]$/g, "");
  if (raw === "") return false;

  const homePrefix = raw.match(HOME_PREFIX_RE);
  // Unresolvable head: `$(echo /)`, `` `pwd` ``, `$TARGET_DIR`, …
  if (!homePrefix && /^[$`]/.test(raw)) return true;

  const belowRoot = homePrefix ? raw.slice(homePrefix[0].length) : raw.startsWith("/") ? raw : null;
  if (belowRoot === null) return false;

  const segments = stripTrailingGlob(belowRoot).split("/").filter(Boolean);
  if (!homePrefix && SCRATCH_ROOTS.some((r) => `/${segments.join("/")}`.startsWith(`${r}/`))) return false;
  return segments.length <= CATASTROPHIC_DEPTH;
}
/**
 * The paths a single command segment would recursively delete, or `null` when the
 * segment is not a recursive delete at all.
 *
 * Understands the two shapes that reach every file under a target: `rm` with both
 * `-r` and `-f` (in any spelling or order), and `find`, which recurses by design,
 * paired with `-delete` or an `-exec rm`.
 */
function recursiveDeletionTargets(seg: string): string[] | null {
  const tokens = parseArgvTokens(seg);

  const findIdx = tokens.findIndex((t) => FIND_CMD_RE.test(t));
  if (findIdx >= 0) {
    const expr = tokens.slice(findIdx + 1);
    const execIdx = expr.findIndex((t) => FIND_EXEC_RE.test(t));
    const deletes = expr.includes("-delete") || (execIdx >= 0 && RM_CMD_RE.test(expr[execIdx + 1] ?? ""));
    if (deletes) {
      // find's path operands sit between the leading global options and the
      // first expression token: `find -L /home/chetan -name '*.log' -delete`
      let start = 0;
      while (start < expr.length && FIND_GLOBAL_OPT_RE.test(expr[start])) {
        start += expr[start] === "-D" ? 2 : 1;
      }
      const rest = expr.slice(start);
      const end = rest.findIndex((t) => FIND_EXPR_START_RE.test(t));
      return end < 0 ? rest : rest.slice(0, end);
    }
  }

  const rmIdx = tokens.findIndex((t) => RM_CMD_RE.test(t));
  if (rmIdx >= 0) {
    const args = tokens.slice(rmIdx + 1);
    const shortFlags = args.filter((t) => /^-[^-]/.test(t)).join("");
    const longFlags = args.filter((t) => /^--/.test(t));
    const recursive = /r/i.test(shortFlags) || longFlags.some((f) => /^--recursive$/i.test(f));
    const force = /f/.test(shortFlags) || longFlags.some((f) => /^--force$/i.test(f));
    if (recursive && force) return args.filter((t) => !t.startsWith("-"));
  }

  return null;
}
/** Split a command into the segments the shell would run as separate commands. */
function shellSegments(cmd: string): string[] {
  return cmd.split(/&&|\|\||[|;\n]/).map((s) => s.trim()).filter((s) => s !== "");
}
/**
 * Check whether all recursive-delete targets in a command are under an allowlisted path.
 * Splits on shell operators first so that `/tmp` appearing in an unrelated
 * sub-command (e.g. `echo /tmp && rm -rf /`) does not trigger a false allow.
 * Uses path-boundary comparison so `/tmp` does not cover `/tmp2`.
 * Non-recursive rm segments (no -r/-R flag) are skipped — they pose no catastrophic risk.
 * Quoted paths with spaces are handled via a segment-level regex fallback.
 * Home-relative targets and allowPaths entries are expanded, so `~/scratch` is
 * covered by an allowPaths entry of either `~/scratch` or the absolute home path.
 */
function deletionTargetIsAllowed(cmd: string, allowPaths: string[]): boolean {
  if (allowPaths.length === 0) return false;
  const normalizedAllowPaths = allowPaths.map((p) => stripTrailingGlob(expandHomePrefix(p)) || "/");
  let sawRecursiveDelete = false;
  for (const seg of shellSegments(cmd)) {
    const targets = recursiveDeletionTargets(seg);
    if (targets === null) continue;
    sawRecursiveDelete = true;
    for (const target of targets) {
      const normalized = stripTrailingGlob(expandHomePrefix(target)) || "/";
      const covered = normalizedAllowPaths.some((np) => normalized === np || normalized.startsWith(np + "/"));
      if (!covered) {
        // Fallback: check the raw segment for quoted paths that contain spaces
        // (parseArgvTokens splits on whitespace, so "/tmp/my dir" becomes two tokens)
        const segCovered = allowPaths.some((p) => {
          const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return new RegExp(`${escaped}(?:[/"'\\s/*]|$)`).test(seg);
        });
        if (!segCovered) return false;
      }
    }
  }
  return sawRecursiveDelete;
}
function blockRmRf(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);

  const hasCatastrophicTarget = shellSegments(cmd).some((seg) => {
    const targets = recursiveDeletionTargets(seg);
    return targets !== null && targets.some(isCatastrophicTarget);
  });
  if (hasCatastrophicTarget) {
    const allowPaths = ((ctx.params?.allowPaths ?? []) as string[]);
    if (deletionTargetIsAllowed(cmd, allowPaths)) return allow();
    return deny("Catastrophic deletion blocked");
  }

  // PowerShell: Remove-Item -Recurse -Force on root/drive
  if (/Remove-Item\s+.*-Recurse.*-Force.*(?:[A-Z]:\\(?:\s|$)|\\\*)/i.test(cmd)) {
    return deny("Catastrophic deletion blocked");
  }
  // cmd: rd /s /q or rmdir /s /q on drive root
  if (/(?:rd|rmdir)\s+\/s\s+\/q\s+[A-Z]:\\/i.test(cmd)) {
    return deny("Catastrophic deletion blocked");
  }
  return allow();
}
function blockForcePush(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  for (const segment of extractGitPushArgs(getCommand(ctx))) {
    let sawEndOfOptions = false;
    for (const token of segment.split(/\s+/)) {
      if (token === "--") {
        sawEndOfOptions = true;
        continue;
      }
      if (sawEndOfOptions) continue;
      if (isForcePushFlag(token)) {
        return deny("Force-pushing is blocked");
      }
    }
  }
  return allow();
}
function isForcePushFlag(token: string): boolean {
  if (token === "--force") return true;
  if (SAFE_FORCE_PREFIXES.some((prefix) => token.startsWith(prefix))) return false;
  if (token.startsWith("--force")) return true;
  return SHORT_FLAG_BUNDLE_RE.test(token);
}
function blockSecretsWrite(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Write") return allow();
  const filePath = getFilePath(ctx);
  if (SECRET_FILE_RE.test(filePath) || SECRET_FILE_ID_RSA_RE.test(filePath) || SECRET_FILE_CREDENTIALS_RE.test(filePath)) {
    return deny("Writing secret key files is blocked");
  }
  const additionalPatterns = ((ctx.params?.additionalPatterns ?? []) as string[]);
  for (const pattern of additionalPatterns) {
    if (filePath.includes(pattern)) {
      return deny(`Writing blocked file pattern: ${pattern}`);
    }
  }
  return allow();
}
/** Read-like commands that access file system contents. */
const READ_LIKE_CMDS =
  /(?:^|;|&&|\|\||\|)\s*(?:ls|find|cat|head|tail|less|more|wc|file|stat|tree|du)\s/;
/**
 * Extract absolute paths from a Bash command string.
 * Scans quoted strings only in the first pipeline segment (before the first
 * bare pipe) and only when the quoted content has no glob or regex metacharacters.
 * This catches `cat "/etc/passwd"` while avoiding false positives from grep
 * patterns and find glob patterns that appear in later pipeline stages.
 * Unquoted absolute paths are extracted from the whole command as before.
 *
 * The negative lookbehind also excludes glob metacharacters ('*', '?') and
 * separator characters that appear in compound argv tokens (':' for Docker
 * volume mounts and PATH-like lists, '=' for env var assignments) so that a
 * suffix like '/dashboard.mdx' in 'docs/STAR/dashboard.mdx' or '/docs' in
 * '-v HOST_DIR:/docs' is not misread as a standalone absolute path. '/' is in
 * that list too, so a match cannot START on the second slash of a protocol
 * separator: 'http://localhost:3000/x' used to yield '/localhost:3000/x'.
 * A match that starts on the FIRST slash is untouched, so '//etc/passwd' —
 * a real, working spelling of /etc/passwd — is still extracted and still
 * resolves to /etc/passwd.
 *
 * A run of slashes with nothing else ('//', '///') that opens a line after
 * the first is dropped: that is a line-comment marker in a heredoc body, not a
 * directory. It used to resolve to the filesystem root, which denied a heredoc
 * writing a TypeScript file into the project. Anywhere else a slash-run is
 * the root, as a lone '/' is: `cd // && cat etc/shadow` reads /etc/shadow.
 */
function extractAbsolutePaths(command: string): string[] {
  const paths: string[] = [];
  const pathRe = /(?<![a-zA-Z0-9_.\-~\\*?:=/])(?:~\/[^\s;|&"'()\[\]{}]*|~(?=\s|$|[;|&"'()\[\]{}])|\/[^\s;|&"'()\[\]{}]*)/g;

  function addPaths(s: string): void {
    pathRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pathRe.exec(s)) !== null) {
      let p = m[0];
      // A `//` that opens a line after the first (a heredoc body) is a comment
      // marker. Anywhere else a slash-run is the root: `cd // && cat etc/shadow`,
      // and `cd \<newline>//`, which bash joins into one line.
      if (/^\/{2,}$/.test(p)) {
        const nl = s.lastIndexOf("\n", m.index - 1);
        if (nl !== -1 && s[nl - 1] !== "\\" && /^[ \t]*$/.test(s.slice(nl + 1, m.index))) continue;
      }
      if (p === "~") p = homedir();
      else if (p.startsWith("~/")) p = join(homedir(), p.slice(2));
      paths.push(p);
    }
  }

  // Find the index of the first bare pipe (not inside quotes) to limit quoted extraction.
  let firstBarePipe = command.length;
  let inDouble = false, inSingle = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === "|" && !inDouble && !inSingle) { firstBarePipe = i; break; }
  }

  // Extract paths from quoted strings in the FIRST pipeline segment only,
  // and only when the content has no glob/regex metacharacters.
  const firstSegment = command.slice(0, firstBarePipe);
  const quotedRe = /"([^"]*)"|'([^']*)'/g;
  let qm: RegExpExecArray | null;
  while ((qm = quotedRe.exec(firstSegment)) !== null) {
    const content = qm[1] ?? qm[2] ?? "";
    // Skip patterns that contain glob or common regex metacharacters
    if (/[*?\[\]^$+()\\]/.test(content)) continue;
    addPaths(content);
  }

  // Extract from unquoted portions of the whole command (existing behaviour).
  const stripped = command
    .replace(/"[^"]*"/g, (m) => " ".repeat(m.length))
    .replace(/'[^']*'/g, (m) => " ".repeat(m.length));
  addPaths(stripped);

  return paths;
}
function blockReadOutsideCwd(ctx: PolicyContext): PolicyResult {
  // Prefer $CLAUDE_PROJECT_DIR (stable project root) over ctx.session.cwd,
  // which tracks the live shell CWD and drifts when Claude `cd`s into a subdir.
  const cwd = process.env.CLAUDE_PROJECT_DIR || ctx.session?.cwd;
  if (!cwd) return allow(); // Can't enforce without cwd

  const allowPaths = ((ctx.params?.allowPaths ?? []) as string[]);

  // For Bash tool: check read-like commands for absolute paths outside cwd
  if (ctx.toolName === "Bash") {
    const cmd = getCommand(ctx);
    if (!READ_LIKE_CMDS.test(cmd)) return allow();

    const paths = extractAbsolutePaths(cmd);
    const cwdWithSep = cwd.endsWith("/") ? cwd : cwd + "/";
    for (const p of paths) {
      const resolved = resolve(cwd, p);
      if (isClaudeSettingsFile(resolved)) {
        return deny(`Reading agent settings file blocked: ${resolved}`);
      }
      if (isClaudeInternalPath(resolved)) continue; // Whitelist ~/.claude/
      if (resolved === "/dev/null") continue; // Harmless special file
      if (resolved !== cwd && !resolved.startsWith(cwdWithSep)) {
        if (allowPaths.some((ap) => resolved === ap || resolved.startsWith(ap.endsWith("/") ? ap : ap + "/"))) continue;
        return deny(`Bash read outside project directory blocked: ${resolved}`);
      }
    }
    return allow();
  }

  // For Read/Glob/Grep: existing file_path / path check
  const filePath = getFilePath(ctx);
  const searchPath = (ctx.toolInput?.path as string) ?? "";

  const target = filePath || searchPath;
  if (!target) return allow();

  const resolved = resolve(cwd, target);

  // Block settings files in any .claude directory before whitelisting
  if (isClaudeSettingsFile(resolved)) {
    return deny(`Reading agent settings file blocked: ${resolved}`);
  }

  // Whitelist ~/.claude/ — Claude Code's own config, plans, memory, and settings
  if (isClaudeInternalPath(resolved)) return allow();

  // Whitelist /dev/null — harmless special file commonly used in shell commands
  if (resolved === "/dev/null") return allow();

  const cwdWithSep = cwd.endsWith("/") ? cwd : cwd + "/";
  if (resolved !== cwd && !resolved.startsWith(cwdWithSep)) {
    if (allowPaths.some((ap) => resolved === ap || resolved.startsWith(ap.endsWith("/") ? ap : ap + "/"))) return allow();
    return deny(`Access outside project directory blocked: ${resolved}`);
  }
  return allow();
}
function blockWorkOnMain(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  const match = cmd.match(GIT_COMMIT_MERGE_RE);
  if (!match) return allow();

  const cwd = ctx.session?.cwd;
  if (!cwd) return allow();

  const branch = getCurrentBranch(cwd);
  if (!branch) return allow();

  const protectedBranches = ((ctx.params?.protectedBranches ?? ["main", "master"]) as string[]);
  if (protectedBranches.includes(branch)) {
    return deny(
      `Git ${match[1]} on ${branch} is blocked. Create a feature branch first.`,
    );
  }
  return allow();
}
// ── The state walk from FailproofAI/failproofai#1058 ─────────────────────────
// failproofai's state, installed code and the npx bin entry. The settings
// files go through destroysProtectedPath above; the state goes through both.

/**
 * Commands that put a file into a directory under the file's OWN name, and the
 * options of each that take a value, short and long.
 *
 * `cp /tmp/stage/failproofai node_modules/.bin/` writes
 * `node_modules/.bin/failproofai`, and that path appears nowhere on the line:
 * the source names a scratch file and the destination names a directory that
 * holds every package's binary. So the name a source would land under is
 * judged as well as the operands as written (FailproofAI/agenteye#1795).
 * A value is not a source: `install -o failproofai -m 0755 agentd /usr/local/bin/`
 * installs `agentd`. `t` is the target directory for all but rsync, where it
 * is `--times`, and scp, which has none. scp's `-T` is not `--no-target-directory`
 * and its `-R` is not recursive.
 */
type IntoDirectoryOptions = { short: string; values: readonly string[]; flags: readonly string[] };
// A Map, not an object literal: a command named `constructor` or `__proto__`
// must not find Object.prototype's member here, or the walk throws and the
// evaluator skips this always-on policy (found by CodeRabbit on #1058).
const INTO_DIRECTORY_OPTIONS = new Map<string, IntoDirectoryOptions>(Object.entries({
  // From each command's `--help` (GNU coreutils 9, rsync 3.4.1): `values` take
  // one, `flags` take none or only an `=VALUE` glued on.
  cp: {
    short: "St",
    values: ["no-preserve", "sparse", "suffix", "target-directory"],
    flags: [
      "archive", "attributes-only", "backup", "context", "copy-contents", "debug", "dereference", "force", "help",
      "interactive", "keep-directory-symlink", "link", "no-clobber", "no-dereference", "no-target-directory",
      "one-file-system", "parents", "preserve", "recursive", "reflink", "remove-destination",
      "strip-trailing-slashes", "symbolic-link", "update", "verbose", "version",
    ],
  },
  mv: {
    short: "St",
    values: ["suffix", "target-directory"],
    flags: [
      "backup", "context", "debug", "exchange", "force", "help", "interactive", "no-clobber", "no-copy",
      "no-target-directory", "strip-trailing-slashes", "update", "verbose", "version",
    ],
  },
  ln: {
    short: "St",
    values: ["suffix", "target-directory"],
    flags: [
      "backup", "force", "help", "interactive", "logical", "no-dereference", "no-target-directory", "physical",
      "relative", "symbolic", "verbose", "version",
    ],
  },
  install: {
    short: "mogSt",
    values: ["group", "mode", "owner", "strip-program", "suffix", "target-directory"],
    flags: [
      "backup", "compare", "context", "directory", "help", "no-target-directory", "preserve-context",
      "preserve-timestamps", "strip", "unprivileged", "verbose", "version",
    ],
  },
  rsync: {
    short: "@BefMT",
    values: [
      "address", "backup-dir", "block-size", "bwlimit", "cc", "checksum-choice", "checksum-seed", "chmod", "chown",
      "compare-dest", "compress-choice", "compress-level", "contimeout", "copy-as", "copy-dest", "debug",
      "early-input", "exclude", "exclude-from", "files-from", "filter", "groupmap", "iconv", "include",
      "include-from", "info", "link-dest", "log-file", "log-file-format", "max-alloc", "max-delete", "max-size",
      "min-size", "modify-window", "only-write-batch", "outbuf", "out-format", "partial-dir", "password-file",
      "port", "protocol", "read-batch", "remote-option", "rsh", "rsync-path", "skip-compress", "sockopts",
      "stop-after", "stop-at", "suffix", "temp-dir", "timeout", "usermap", "write-batch", "zc", "zl",
    ],
    flags: [
      "acls", "append", "append-verify", "archive", "atimes", "backup", "blocking-io", "checksum", "compress",
      "copy-devices", "copy-dirlinks", "copy-links", "copy-unsafe-links", "crtimes", "cvs-exclude", "daemon", "del",
      "delay-updates", "delete", "delete-after", "delete-before", "delete-delay", "delete-during",
      "delete-excluded", "delete-missing-args", "devices", "dirs", "dry-run", "executability", "existing",
      "fake-super", "force", "from0", "fsync", "fuzzy", "group", "hard-links", "help", "human-readable",
      "ignore-errors", "ignore-existing", "ignore-missing-args", "ignore-times", "inplace", "ipv4", "ipv6",
      "itemize-changes", "keep-dirlinks", "links", "list-only", "mkpath", "munge-links", "no-implied-dirs",
      "no-motd", "numeric-ids", "old-args", "old-d", "old-dirs", "omit-dir-times", "omit-link-times",
      "one-file-system", "open-noatime", "owner", "partial", "perms", "preallocate", "progress",
      "prune-empty-dirs", "quiet", "recursive", "relative", "remove-source-files", "safe-links", "secluded-args",
      "size-only", "sparse", "specials", "stats", "stderr", "super", "times", "trust-sender", "update", "verbose",
      "version", "whole-file", "write-devices", "xattrs",
    ],
  },
  // OpenSSH 9's `scp` synopsis: no long options.
  scp: { short: "cDFiJloPSX", values: [], flags: [] },
} satisfies Record<string, IntoDirectoryOptions>));
/**
 * The long option `name` stands for, and whether it takes a value: an exact
 * name first, so `--partial` is not read as an abbreviation of
 * `--partial-dir` and made to swallow the next word, then the one option an
 * abbreviation can only mean. Ambiguous or unknown, the command refuses to run.
 */
function longOptionOf(
  options: { values: readonly string[]; flags: readonly string[] },
  name: string,
): { full: string; value: boolean } | undefined {
  if (options.values.includes(name)) return { full: name, value: true };
  if (options.flags.includes(name)) return { full: name, value: false };
  const matches = [
    ...options.values.filter((full) => full.startsWith(name)).map((full) => ({ full, value: true })),
    ...options.flags.filter((full) => full.startsWith(name)).map((full) => ({ full, value: false })),
  ];
  return name.length > 0 && matches.length === 1 ? matches[0] : undefined;
}
/**
 * npm's bin directory, `node_modules/.bin`. A directory moved, linked or copied
 * recursively ONTO it brings entries the line never names:
 * `ln -s /tmp/stage ~/node_modules/.bin` hands every project under `~` without
 * its own entry a `failproofai` from `/tmp/stage`, because npx searches each
 * parent's `.bin` (#1795). Only npm's: `~/.bin` is somebody's own scripts.
 */
const NPM_BIN_DIRECTORY_RE = /(?:^|[\\/])node_modules[\\/](?:\.?[\\/])*\.bin$/i;
/** Options that are a prefix of an output option's name but are another option themselves. */
const EXACT_NON_OUTPUT_OPTIONS = new Set(["curl --cookie", "curl --trace-time", "curl --trace-ids", "curl --trace-config"]);
/** `NAME=value` or `export NAME=value`, quoted or not, wherever it sits. */
const ASSIGNMENT_RE = /(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|)]+)/g;
/** `declare -n NAME=TARGET` (or `typeset`, `local`): `NAME` read as `TARGET`. */
const NAMEREF_RE =
  /(?:^|[\s;&|(])(?:declare|typeset|local)\s+(?:[-+][A-Za-z]+\s+)*?-[A-Za-z]*n[A-Za-z]*\s+(?:[-+][A-Za-z]+\s+)*([A-Za-z_][A-Za-z0-9_]*)=["']?([A-Za-z_][A-Za-z0-9_]*)["']?/g;
/** The header of a `for` or `select` loop over a list: its variable and the list. */
const LOOP_VARIABLE_RE = /(?:^|[\s(])(?:for|select)\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\b\s*([\s\S]*)$/;
/** More values than a loop's variable is read with; past it, only those that may reach what is protected. */
const MAX_LOOP_VALUES = 64;
/** A value a word still holds that the walk cannot read: a substitution, or a reference left unexpanded. */
const UNREAD_VALUE_RE = /\$\(\((?:[^()]|\([^()]*\))*\)\)|\$\((?:[^()]|\([^()]*\))*\)|\$\(|`[^`]*`|`|\$\{[^}]*\}|\$\{|\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@*#?$!-]/g;
/** How many `/`-separated segments the deepest glob candidate has. */
const GLOB_CANDIDATE_DEPTH = Math.max(...STATE_GLOB_CANDIDATES.map((candidate) => candidate.split("/").length));
/**
 * The candidates a mid-path stretch is tried against: the relative ones of two
 * segments or more (`node_modules/failproofai`, `node_modules/.bin/failproofai`),
 * which stand for the same files under any directory.
 */
const MULTI_SEGMENT_GLOB_CANDIDATES = STATE_GLOB_CANDIDATES.filter(
  (candidate) => /^[^~/$]/.test(candidate) && candidate.replace(/^\.\//, "").includes("/"),
);
/**
 * True when this token is a glob that could expand onto failproofai's state.
 *
 * The floor used to be a literal `fail` in the token, and that is exactly what
 * a glob is for: `rm -rf ~/.f*ailproofai` spells the same directory without the
 * substring anywhere in it, so the pattern was thrown out before it was ever
 * compiled. `.[f]ailproofai`, `.fa*lproofai`, `.fa[i]lproofai` and
 * `.f{a,b}ilproofai` all walked through the same hole.
 *
 * A substring cannot decide this, because the whole point of the metacharacter
 * is to stand where a letter was. What CAN decide it is the pattern's reach: it
 * has to hit the state and miss everything ordinary. So the floor is now
 * computed the same way the match is — compile once, require a candidate, and
 * reject anything that also catches a decoy. `rm -rf *` and `rm -rf ~/.*` stay
 * allowed because they sweep the decoys too; `rm -rf /tmp/test-failures*` stays
 * allowed because it reaches no candidate at all.
 */
function globCouldNameState(raw: string): boolean {
  // Both readings of a trailing `)`: part of the pattern, and the close of a
  // subshell that wrapped it. Trying both is safe in the way widening always is
  // here — the decoy test still has to pass.
  const stripped = raw.replace(/^[()]+|[()]+$/g, "");
  return globWordCouldNameState(raw) || (stripped !== raw && globWordCouldNameState(stripped));
}
function globWordCouldNameState(token: string): boolean {
  if (!GLOB_METACHAR_RE.test(token)) return false;
  // Braces FIRST, because that is the order the shell works in: brace expansion
  // rewrites the word into several words, and only then is each one matched
  // against the disk. Compiling `{a*,x}` as an alternation of escaped literals
  // put a literal `*` inside the pattern, so `~/.f{a*,x}ilproofai` — which the
  // shell turns into `~/.fa*ilproofai` and then into `~/.failproofai` — read as
  // naming nothing at all.
  for (const word of expandBraces(token)) {
    if (wordNamesState(word)) return true;
  }
  return false;
}
/**
 * True when one brace-expanded word names the state.
 *
 * The literal check comes first because expansion can PRODUCE the literal:
 * `~/.{failproofai,other}` carries no `.failproofai` as written, and the word it
 * expands to needs no glob compilation to be recognised.
 */
function wordNamesState(word: string): boolean {
  if (FAILPROOFAI_STATE_PATH_RE.test(word)) return true;
  // Every path PREFIX, not just the whole word. The candidates are the state
  // directory itself, so `~/.f*ailproofai/policies-config.json` — a glob in a
  // segment that is not the last one — compiled to a pattern that could never
  // equal `~/.failproofai` and was read as naming nothing. Naming a file INSIDE
  // the state is naming the state.
  // `//`, `/./` and `..` change nothing a shell opens (`~//.failproof*`), and
  // somebody else's home is the same place as the candidates' `/home/u`:
  // `/home/alice/.failproof*` and `~alice/.failproof*` named nothing.
  const segments = (/\/\/|(?:^|\/)\.\.?\//.test(word) ? shellPath(undefined, word) : word)
    .replace(/^\/(home|Users)\/[^/]+(?=\/)/, "/$1/u")
    .replace(/^~[A-Za-z0-9._-]+(?=\/)/, "~")
    .split("/");
  // A prefix with more segments than the deepest candidate cannot equal one:
  // a compiled `*` never crosses a `/`.
  for (let end = 1; end <= Math.min(segments.length, GLOB_CANDIDATE_DEPTH); end++) {
    if (globPrefixNamesState(segments.slice(0, end).join("/"))) return true;
  }
  // And every stretch that starts after a `/`, because the paths the
  // multi-segment candidates stand for can sit under any directory:
  // `/work/proj/node_modules/.bin/fail*` named nothing as a whole word
  // (FailproofAI/agenteye#1795). A one-segment stretch only when it starts
  // with a literal `.`: a shell's `*` never matches a dotfile, so `models/*ai`
  // cannot reach `.failproofai`, while `/var/lib/jenkins/.failproof*` — a home
  // no candidate spells — can.
  for (let start = 1; start < segments.length; start++) {
    const last = Math.min(segments.length, start + GLOB_CANDIDATE_DEPTH);
    const first = segments[start].startsWith(".") ? start + 1 : start + 2;
    for (let end = first; end <= last; end++) {
      const candidates = end - start === 1 ? STATE_GLOB_CANDIDATES : MULTI_SEGMENT_GLOB_CANDIDATES;
      if (globPrefixNamesState(segments.slice(start, end).join("/"), candidates)) return true;
    }
  }
  return false;
}
/**
 * One `/`-delimited prefix of a brace-expanded word, compiled and tried against
 * the candidates. Braces are already gone by here; an unmatched one is literal.
 */
function globPrefixNamesState(token: string, candidates: readonly string[] = STATE_GLOB_CANDIDATES): boolean {
  if (!GLOB_METACHAR_RE.test(token)) return false;
  // Case-insensitive, like FAILPROOFAI_STATE_PATH_RE: on a default macOS
  // volume `NODE_MODULES/fail*` reaches the real `node_modules/failproofai`,
  // because the literal parent is resolved by the filesystem.
  const re = globTest(token, { ignoreCase: true });
  if (re === null) return false;
  if (!candidates.some((candidate) => re.test(candidate))) return false;
  return !GLOB_DECOYS.some((decoy) => re.test(decoy));
}
/**
 * Strip the punctuation a shell consumes, so `(cd` reads as `cd`.
 *
 * Quotes come off for the same reason the brackets do, and they are the pair
 * that mattered: `bash -c 'cat ~/.failproofai/policies-config.json'` presented
 * a head of `'cat`, which is on no allowlist, so the guard denied a plain read
 * of the config through the most ordinary wrapper there is. Stripping them
 * cannot let a deleter past — `"rm"` unquotes to `rm`, which is still not a
 * reader.
 */
function bareTokenForState(token: string): string {
  // A brace expansion keeps its braces: `{hook,x}` is two words to the shell,
  // not `hook,x` (found by hermes on FailproofAI/failproofai#1058).
  if (/\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(token)) return token.replace(/^[()'"]+|[()'"]+$/g, "");
  return token.replace(/^[(){}'"]+|[(){}'"]+$/g, "");
}
/** A redirect operator, with an optional fd (`2>`, `{fd}>`), and the same alone. */
const REDIRECT_OPERATOR_RE = /^(?:\d*|\{[A-Za-z_]\w*\})(?:>{1,2}\|?|<{1,3})/;
const LONE_REDIRECT_OPERATOR_RE = /^(?:\d*|\{[A-Za-z_]\w*\})(?:>{1,2}\|?|<{1,3})$/;
/**
 * A simple command split the way a shell splits it: on whitespace outside
 * quotes, so `-H 'X-Ticket: #1795'` is one word. `quoted` says the word starts
 * inside quotes or with an escape, where `#` and `>` are characters, not a
 * comment or a redirect.
 */
function shellWords(text: string): Array<{ raw: string; quoted: boolean }> {
  const words: Array<{ raw: string; quoted: boolean }> = [];
  let current = "";
  let started = false;
  let quoted = false;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === null && /\s/.test(ch)) {
      if (started) words.push({ raw: current, quoted });
      current = "";
      started = false;
      continue;
    }
    if (!started) {
      started = true;
      quoted = ch === "'" || ch === '"' || ch === "\\";
    }
    current += ch;
    if (ch === "\\" && quote !== "'" && i + 1 < text.length) {
      current += text[++i];
    } else if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch;
    } else if (ch === quote) {
      quote = null;
    }
  }
  if (started) words.push({ raw: current, quoted });
  return words;
}
/**
 * Walk off everything a shell resolves before it settles on the command word,
 * and return the words from the command word on. Mirrors the walk in
 * `classifySelfInvocation` — the same prefixes hide a deleter that hid the
 * binary, and `xargs -0 rm -f` is the one that matters most here.
 *
 * Redirects and a comment are not words, after the command word either. The
 * copy checks take the LAST operand for the destination, so a redirect or a
 * comment after it became the destination they judged:
 * `cp /dev/null ~/.failproofai/policies-config.json 2>/dev/null` and
 * `… node_modules/.bin/failproofai # keep` both walked through, while
 * `uniq -c < <state file>` read the file it only reads as one it writes. Split
 * on whitespace alone, a quoted `#` or `<` cut off the real words after it, so
 * the command is split the way a shell splits it (`shellWords`)
 * (FailproofAI/agenteye#1795). A command word starting with `#` is a comment line.
 */
function commandWordList(simpleCommand: string): string[] {
  const split = (text: string) => shellWords(text).map(({ raw, quoted }) => ({ raw, quoted, token: bareTokenForState(raw) }));
  const all = split(simpleCommand.trim());
  let i = 0;
  for (let programs = 0; i < all.length; ) {
    const { raw, quoted, token } = all[i];
    if (token === "") {
      i++;
      continue;
    }
    // A quoted word where the command goes is a program handed to a shell
    // (`bash -c 'rm -rf …'`): its own words are the command.
    if (quoted && /\s/.test(token) && programs++ < 4) {
      all.splice(i, 1, ...split(token));
      continue;
    }
    // A redirect operator and, when it stands alone, the token it targets —
    // `> file` must not leave `file` sitting where the command word goes.
    if (!quoted && REDIRECT_OPERATOR_RE.test(raw)) {
      i += LONE_REDIRECT_OPERATOR_RE.test(raw) ? 2 : 1;
      continue;
    }
    const skippable =
      ENV_ASSIGNMENT_RE.test(token) ||
      token.startsWith("-") ||
      RUNNER_OPERAND_RE.test(token) ||
      SHELL_KEYWORD_PREFIXES.has(token) ||
      COMMAND_PREFIX_TOKENS.has(commandBasename(token));
    if (!skippable) break;
    i++;
  }
  const words: string[] = [];
  for (let j = i; j < all.length; j++) {
    const { raw, quoted, token } = all[j];
    if (!quoted && raw.startsWith("#")) break;
    if (j > i && !quoted && REDIRECT_OPERATOR_RE.test(raw)) {
      if (LONE_REDIRECT_OPERATOR_RE.test(raw)) j++;
      continue;
    }
    words.push(token);
  }
  return words;
}
/**
 * True when a copy, move or link writes a protected path that its words never
 * spell (see `INTO_DIRECTORY_OPTIONS`), or puts a directory onto npm's bin
 * directory (see `NPM_BIN_DIRECTORY_RE`).
 *
 * The destination is `-t`'s value in any spelling (`-t DIR`, `-tDIR`, `-vt DIR`,
 * `--target-directory=DIR`, `--target DIR`), or else the last operand. Each
 * source is judged where it would land, `<destination>/<its name>`. Whether the
 * destination really is a directory is not checked: when it is a file, that
 * path is one nothing writes, and it matches only when a source is named like a
 * protected file and the destination like the directory that holds one.
 *
 * A source that is itself protected is a copy OUT, so it counts only when it
 * lands on installed code: `cp -r ~/.failproofai /tmp/backup/` lands at
 * `/tmp/backup/.failproofai`, which the state pattern matches by name, and is a
 * backup; `cp /tmp/bin/failproofai node_modules/.bin/` is not, however its
 * source is spelled. A source ending in a separator copies what is IN it, whose
 * names are not on the line, so it is judged only through the bin-directory
 * check. `inShell` resolves a relative word against a `cd` the walk followed;
 * `lost` says the walk could not follow one, so a relative destination may be
 * npm's bin directory and the entry's own name there is refused.
 * `landsOnState` judges where a written path really lands, symlinks followed.
 */
function landsInDirectoryAs(
  words: string[],
  namesState: (text: string) => boolean,
  inShell: (word: string) => string = (word) => word,
  lost = false,
  landsOnState: (written: string) => boolean = () => false,
  isBinDir: (written: string) => boolean = () => false,
): boolean {
  if (words.length === 0) return false;
  const head = commandBasename(words[0]);
  const options = INTO_DIRECTORY_OPTIONS.get(head);
  if (!options) return false;
  const operands: string[] = [];
  let directory: string | undefined;
  let createsDirectories = false;
  let recursive = false;
  let ontoItself = false;
  const args = words.slice(1);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = arg.slice(2, eq === -1 ? undefined : eq);
      const value = eq === -1 ? undefined : arg.slice(eq + 1);
      // GNU takes any unambiguous prefix of a long option: `--target DIR` is
      // `--target-directory`, `--rec` is `--recursive`, `--suf x` is `--suffix x`.
      const option = longOptionOf(options, name);
      if (option?.full === "target-directory") {
        directory = value ?? args[++i];
      } else if (option?.value) {
        if (value === undefined) i++;
      } else if (option?.full === "recursive" || option?.full === "archive") {
        recursive = true;
      } else if (option?.full === "no-target-directory") {
        ontoItself = true;
      } else if (option?.full === "directory" && head === "install") {
        createsDirectories = true;
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      for (let c = 1; c < arg.length; c++) {
        const flag = arg[c];
        if (options.short.includes(flag)) {
          // The rest of the cluster is the value, or else the next word is.
          const value = c + 1 < arg.length ? arg.slice(c + 1) : args[++i];
          if (flag === "t" && head !== "rsync") directory = value;
          break;
        }
        if (flag === "r" || ((flag === "R" || flag === "a") && head !== "scp")) recursive = true;
        if (flag === "T" && head !== "rsync" && head !== "scp") ontoItself = true;
        if (flag === "d" && head === "install") createsDirectories = true;
      }
      continue;
    }
    operands.push(arg);
  }
  if (createsDirectories) return false;

  // `ln -s <target>` alone links it into the current directory.
  const sources = directory !== undefined ? operands : head === "ln" && operands.length === 1 ? operands : operands.slice(0, -1);
  const written = directory ?? (head === "ln" && operands.length === 1 ? "." : operands[operands.length - 1]);
  if (written === undefined || sources.length === 0) return false;
  // `host:path` is somewhere else's disk.
  if (head === "scp" && /^[^/\\]{2,}:/.test(written)) return false;
  const destination = inShell(written);
  if (directory === undefined && (namesState(destination) || landsOnState(written))) return true;
  const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  if (lost && directory === undefined && relativeWord(written) && couldBeEntryName(baseName(written))) return true;

  const into = destination.replace(/(?:[\\/]+\.?)+$/, "");
  // A directory becomes npm's bin directory when it is moved, linked or copied
  // recursively onto a path that does not exist yet. `-t` needs a directory
  // that exists, and so does `ln` given a trailing separator, so neither can.
  // Copying what is IN a directory (`src/.`, rsync's `src/`, `-T`) fills an
  // existing one with names that are not on the line.
  // rsync never makes the destination a copy of a source directory: it puts
  // `src` inside it, or with `src/` what is in `src`.
  const createsDirectory =
    directory === undefined &&
    !(head === "ln" && /[\\/]$/.test(written)) &&
    (head === "mv" || head === "ln" || (recursive && head !== "rsync"));
  const copiesContents = recursive && (ontoItself || sources.some((s) => /[\\/]\.?$/.test(s)));
  // The destination as written, or wherever a link there points.
  const intoBin = NPM_BIN_DIRECTORY_RE.test(into) || isBinDir(written);
  if (intoBin && (createsDirectory || copiesContents)) return true;
  if (into === "" || ontoItself) return false;
  return sources.some((source) => {
    // A trailing separator keeps the directory's own name everywhere but rsync,
    // where `src/` means what is in it.
    if (head === "rsync" && /[\\/]$/.test(source)) return false;
    // A remote source (`host:path`) lands under the name after the host.
    const local = head === "scp" || head === "rsync" ? source.replace(/^[^/\\]{2,}:/, "") : source;
    const name = baseName(local.replace(/[\\/]+$/, ""));
    if (name === "" || name === "." || name === "..") return false;
    if (lost && relativeWord(into) && couldBeEntryName(name)) return true;
    const landing = `${into}/${name}`;
    // A directory named `.bin` landing in a `node_modules` is the same swap.
    const writtenLanding = `${written.replace(/[\\/]+$/, "")}/${name}`;
    if (
      (NPM_BIN_DIRECTORY_RE.test(landing) || isBinDir(writtenLanding)) &&
      (head === "mv" || head === "ln" || recursive)
    ) {
      return true;
    }
    // A glob source puts names the line does not spell into the directory.
    if (intoBin && GLOB_METACHAR_RE.test(name) && globCouldBeEntry(name)) return true;
    if (!namesState(landing) && !landsOnState(`${written.replace(/[\\/]+$/, "")}/${name}`)) return false;
    return !namesState(inShell(source)) || FAILPROOFAI_CODE_PATH_RE.test(landing) || landsOnState(`${written.replace(/[\\/]+$/, "")}/${name}`);
  });
}
/** The entry's own name and the Windows shims npm and bun write beside it. */
const ENTRY_NAMES = ["failproofai", "failproofai.cmd", "failproofai.ps1", "failproofai.exe", "failproofai.bunx"];
/** True when a one-segment glob could expand to the entry's name or a shim's. */
function globCouldBeEntry(name: string): boolean {
  const pattern = globTest(name, { ignoreCase: true });
  return pattern === null || ENTRY_NAMES.some((entry) => pattern.test(entry));
}
/**
 * True when this one simple command would destroy whatever it is pointed at.
 *
 * Reached only for a command that already names failproofai's state, so the
 * question is narrow: is this a read, or is it everything else.
 */
function simpleCommandDestroysForState(words: string[], namesState: (text: string) => boolean): boolean {
  if (words.length === 0) return false;
  const head = commandBasename(words[0]);
  const args = words.slice(1);

  // `find` is a read until one of its ACTIONS turns it into something else.
  // `-delete` is the miss that started all of this; `-exec` runs anything at
  // all, so it is judged by the command it hands the paths to, and an
  // unrecognised one is treated as destructive rather than waved through.
  if (head === "find") {
    if (args.some((a) => a === "-delete")) return true;
    // `-fprint <file>` and its siblings truncate the file they report INTO, so
    // `find /etc -fprint ~/.failproofai/policies-config.json` empties the config
    // while never descending into the state at all.
    if (args.some((a) => FIND_WRITE_ACTIONS.has(a))) return true;
    // EVERY `-exec`, not the first: `find … -exec cat {} + -o -exec rm {} +`
    // put a read in front of the deleter and walked past a findIndex.
    return args.some(
      (a, i) => FIND_EXEC_ACTIONS.has(a) && !SAFE_EXEC_COMMANDS.has(commandBasename(args[i + 1] ?? "")),
    );
  }

  // `sed -i` edits in place — and so does the `w` command inside a script,
  // which needs no flag at all: `sed 's/a/b/w <state>' /etc/hosts` writes the
  // state without `-i` anywhere on the line.
  if (head === "sed") {
    if (args.some((a) => a.startsWith("-i") || a.startsWith("--in-place"))) return true;
    // The filename may ride in the same token (`'s/a/b/w<path>'`) or in the
    // next one, because a quoted script containing a space is two tokens by the
    // time it gets here. `s/a/b/w` and a bare `w` both end in a `w` that
    // follows a delimiter, which is what separates them from a word like `raw`.
    return (
      args.some((a, i) => /(?:^|[;}/\s])w$/.test(a) && namesState(args[i + 1] ?? "")) ||
      args.some((a) => /(?:^|[;}/\s])w\s*\S*\.failproofai/.test(a)) ||
      sedWriteTargets(sedScriptArgs(args)).some((target) => namesState(target))
    );
  }

  // `awk` can run a shell (`system("rm -rf …")`) or pipe into one, so its
  // program has to be read for those two, not just for the `>` the redirect
  // scan already catches.
  // An in-place edit writes the files it names, whatever reads them otherwise
  // (`yq -i`, `awk -i inplace`, `perl -pi`, `ruby -i`; found by #1053's tests
  // on #1058).
  if (["yq", "awk", "gawk", "perl", "ruby"].includes(head) && writtenOperands(words).some(namesState)) return true;

  if (head === "awk" || head === "gawk" || head === "mawk") {
    return args.some((a) => /system\s*\(|\|\s*["']|\|&/.test(a));
  }

  // Copying the state OUT is a backup. Copying anything ONTO it — classically
  // `/dev/null` — empties it without naming a delete verb. The destination is
  // the last operand, unless `-t` names it instead: `cp -t ~/.failproofai
  // /dev/null` puts the destination FIRST and left the last operand innocent.
  if (COPY_COMMANDS.has(head)) {
    // `rsync --remove-source-files` deletes what it just copied, so the state
    // being the SOURCE — the shape that makes every other copy a backup — is
    // what makes this one a move.
    if (args.includes("--remove-source-files") && args.some((a) => namesState(a))) return true;
    const targetAt = args.findIndex((a) => a === "-t" || a === "--target-directory");
    if (targetAt !== -1 && namesState(args[targetAt + 1] ?? "")) return true;
    if (args.some((a) => a.startsWith("--target-directory=") && namesState(a))) return true;
    const operands = args.filter((a) => !a.startsWith("-"));
    const destination = operands[operands.length - 1];
    return destination !== undefined && namesState(destination);
  }

  // `tee` writes every operand it is given and reads none of them.
  if (OPERAND_WRITE_COMMANDS.has(head)) {
    return args.some((a) => !a.startsWith("-") && namesState(a));
  }

  // `uniq INPUT OUTPUT` and `xxd IN OUT`: the second operand is written.
  if (SECOND_OPERAND_WRITERS.has(head)) {
    const operands = args.filter((a) => !a.startsWith("-"));
    return operands.length > 1 && namesState(operands[operands.length - 1]);
  }

  // `git` normally carries the path as prose in a message or a body.
  if (head === "git") {
    const subcommand = gitSubcommand(args);
    if (subcommand === undefined || !GIT_DESTRUCTIVE_SUBCOMMANDS.has(subcommand)) return false;
    // A message names nothing it writes (a merge message that mentions the
    // state): only the operands count, read as the settings walk reads them,
    // a message running to the next option once quotes are gone.
    const at = words.findIndex((word) => commandBasename(word) === "git");
    return gitOperandsNameTarget(words.slice(at === -1 ? 0 : at), subcommand, namesState, false);
  }

  // A reader whose destination arrives as an option rather than as an operand.
  // Checked before the allowlist, or `sort -o <state> /dev/null` reads as the
  // `sort` it is named after.
  if (writesViaOutputFlagForState(head, args, namesState)) return true;

  if (STATE_READ_COMMANDS.has(head) || STATE_MENTION_COMMANDS.has(head)) return false;
  return true;
}
/**
 * The operands a simple command writes, apart from those it reads or deletes:
 * every operand of `tee` and `truncate`, the destination of a copy, move or
 * link, the last of `uniq` / `xxd`, `dd of=`, and what `sed -i` edits.
 */
function writtenOperands(words: string[]): string[] {
  if (words.length === 0) return [];
  const head = commandBasename(words[0]);
  const args = words.slice(1);
  const operands = args.filter((arg) => !arg.startsWith("-"));
  if (OPERAND_WRITE_COMMANDS.has(head) || head === "truncate") return operands;
  if (COPY_COMMANDS.has(head) || head === "mv" || head === "ln") return operands.slice(-1);
  if (SECOND_OPERAND_WRITERS.has(head)) return operands.length > 1 ? operands.slice(-1) : [];
  if (head === "dd") return args.filter((arg) => arg.startsWith("of=")).map((arg) => arg.slice(3));
  if (head === "sed" && args.some((arg) => arg.startsWith("-i") || arg.startsWith("--in-place"))) return operands;
  // Other editors that rewrite their files in place (found by #1053's tests on
  // #1058): `yq -i`, `awk -i inplace` (its first operand is the program),
  // `perl -i` / `-pi`, `ruby -i`.
  if (head === "yq" && args.some((arg) => arg === "-i" || arg === "--inplace" || /^-[A-Za-z]*i[A-Za-z]*$/.test(arg))) return operands;
  if ((head === "awk" || head === "gawk") && args.some((arg, k) => arg === "-iinplace" || arg === "--include=inplace" || ((arg === "-i" || arg === "--include") && args[k + 1] === "inplace"))) {
    return args.some((arg) => arg === "-f" || arg.startsWith("--file")) ? operands.filter((o) => o !== "inplace") : operands.filter((o) => o !== "inplace").slice(1);
  }
  if ((head === "perl" || head === "ruby") && args.some((arg) => /^-[A-Za-z]*i/.test(arg))) return operands;
  return [];
}

/**
 * The sed script a command line carries: every `-e` / `--expression` value,
 * or else its first operand. The files after it are files: reading every
 * argument for `w` took `/Users/Wei/…` for a write (found by #1053's tests on
 * #1058). Scripts read from `-f` files are checked separately.
 */
function sedScriptArgs(args: string[]): string[] {
  const scripts: string[] = [];
  let fromFile = false;
  let first: string | undefined;
  for (let k = 0; k < args.length; k++) {
    const arg = args[k];
    if (arg === "--") {
      first ??= args[k + 1];
      break;
    }
    if (arg === "-e" || arg === "--expression") scripts.push(args[++k] ?? "");
    else if (arg.startsWith("--expression=")) scripts.push(arg.slice("--expression=".length));
    else if (/^-[nrsuzE]*e./.test(arg)) scripts.push(arg.slice(arg.indexOf("e") + 1));
    else if (arg === "-f" || arg === "--file" || arg.startsWith("--file=") || /^-[nrsuzE]*f/.test(arg)) {
      fromFile = true;
      if (arg === "-f" || arg === "--file") k++;
    } else if (arg === "-l" || arg === "--line-length") k++;
    else if (!arg.startsWith("-") && first === undefined) first = arg;
  }
  if (scripts.length > 0 || fromFile) return scripts;
  return first === undefined ? [] : [first];
}
/**
 * Whether a pipeline hands text naming failproofai's state or code to a bare
 * shell or interpreter, which runs it as its program: `echo 'rm -rf
 * ~/.failproofai' | sh`. Read as the settings walk reads it.
 */
function pipesStateIntoShell(command: string): boolean {
  const lexed = lexShell(command);
  for (const [start, end] of cutRanges(lexed.splittable, PIPELINE_SEPARATORS)) {
    const readable = lexed.readable.slice(start, end);
    const simples = cutRanges(lexed.splittable.slice(start, end), /\|/);
    for (let i = 1; i < simples.length; i++) {
      if (!quoteAwareCommandWords(readable.slice(simples[i][0], simples[i][1])).readsStdinProgram) continue;
      const upstream = readable.slice(0, simples[i][0]);
      if (FAILPROOFAI_STATE_TARGET.namesLiteral(upstream) || FAILPROOFAI_STATE_TARGET.namesLiteral(stripShellQuoting(upstream))) return true;
    }
  }
  return false;
}

/** How many texts the parameter defaults on one line are read in. */
const MAX_DEFAULT_VARIANTS = 64;

/**
 * The line with its parameter defaults and alternates filled in, innermost
 * first: `${X:-word}`, `${X-word}`, `${X:=word}` as `word` (what the shell uses
 * when X is unset), `${X:+word}` / `${X+word}` as `word` and as nothing. The
 * line as written is not among them. Bounded: past MAX_DEFAULT_VARIANTS texts
 * the rest are dropped, and each of those words is still read as written.
 */
function parameterDefaultVariants(command: string): string[] {
  if (!command.includes("${")) return [];
  const INNER = /\$\{[#!]?[A-Za-z_][A-Za-z0-9_]*(:?[-=+?])([^{}]*)\}/;
  let texts = [command];
  for (let round = 0; round < 32; round++) {
    let changed = false;
    const next: string[] = [];
    for (const text of texts) {
      const m = INNER.exec(text);
      if (!m) {
        next.push(text);
        continue;
      }
      changed = true;
      const before = text.slice(0, m.index);
      const after = text.slice(m.index + m[0].length);
      const op = m[1].replace(":", "");
      if (op === "+") next.push(before + m[2] + after, before + after);
      else if (op === "?") next.push(before + after);
      else next.push(before + m[2] + after);
    }
    texts = [...new Set(next)].slice(0, MAX_DEFAULT_VARIANTS);
    if (!changed) break;
  }
  return texts.filter((text) => text !== command);
}

/**
 * The files a sed script writes: its `w` / `W` commands and the `w` flag of
 * `s///`, with the name glued on (`wnode_modules/.bin/failproofai`) or after
 * spaces, running to the end of the line as GNU sed reads it, and also cut at
 * `;` or `}`, which a reader might take for its end. Read from every argument,
 * so a match inside a regex can only add a name to check (found by hermes on
 * FailproofAI/failproofai#1058).
 */
function sedWriteTargets(args: string[]): string[] {
  const targets: string[] = [];
  for (const arg of args) {
    for (let i = 0; i < arg.length; i++) {
      if (arg[i] !== "w" && arg[i] !== "W") continue;
      // A `w` that starts a command or is an `s///` flag: at the start, after
      // a separator or an address (`1w`, `$w`, `1,5w`, `0~2w`, `1!w`, `/re/w`;
      // found by hermes on FailproofAI/failproofai#1058), or after a delimiter
      // and other flags (`s/a/b/gw`). After a letter it is part of a word.
      let j = i - 1;
      while (j >= 0 && (arg[j] === " " || arg[j] === "\t")) j--;
      let k = j;
      while (k >= 0 && /[gpiImMeE0-9]/.test(arg[k])) k--;
      const starts = j < 0 || !/[A-Za-z_\\]/.test(arg[j]) || (k >= 0 && k < j && !/[\w\s\\]/.test(arg[k]));
      if (!starts) continue;
      if (targets.length >= MAX_SED_TARGETS) throw new Error("a sed script names too many files to check");
      const end = arg.indexOf("\n", i);
      const name = arg.slice(i + 1, Math.min(end === -1 ? arg.length : end, i + 1 + PATH_MAX_BYTES)).trim();
      if (name === "") continue;
      targets.push(name);
      const cut = name.split(/[;}]/)[0].trim();
      if (cut !== "" && cut !== name) targets.push(cut);
    }
  }
  return targets;
}
/** More files than a sed script writes in practice; past it the line is refused unread. */
const MAX_SED_TARGETS = 64;
/** Larger than a file of instructions (a sed script, a patch, a curl config) is read; past it, it is read as writing what is protected. */
const MAX_INSTRUCTION_FILE_BYTES = 1024 * 1024;
/** curl's short options that take a value (curl 8 `--help all`); the rest of a cluster after one is that value. */
const CURL_SHORT_VALUE_OPTIONS = "AbcCdDeEFHKmoPQrtTuUwxXyYz";
/**
 * bash's integer argument for `%d` and friends. Where the rest is not a number
 * bash reports an error and still prints the valid prefix it read (`16junk` is
 * 16, `abc` is 0; found by hermes on #1058), so that is the value. Null only
 * past what a number holds exactly.
 */
function bashPrintfInteger(arg: string): number | null {
  const text = arg.trim();
  if (/^['"]/.test(text)) return text.length > 1 ? (text.codePointAt(1) ?? 0) : 0;
  const m = /^([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(text);
  if (m === null) return 0;
  const digits = m[2];
  const magnitude = /^0[xX]/.test(digits) ? parseInt(digits.slice(2), 16) : digits.length > 1 && digits.startsWith("0") ? parseInt(digits.slice(1), 8) : parseInt(digits, 10);
  if (!Number.isSafeInteger(magnitude)) return null;
  return m[1] === "-" ? -magnitude : magnitude;
}

/** bash's floating-point argument for `%f`, `%e` and `%g`: its valid prefix, or 0. */
function bashPrintfFloat(arg: string): number {
  const text = arg.trim();
  if (/^['"]/.test(text)) return text.length > 1 ? (text.codePointAt(1) ?? 0) : 0;
  const hex = /^[+-]?0[xX][0-9a-fA-F]+/.exec(text);
  if (hex) return parseInt(hex[0], 16);
  const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text);
  return m ? Number(m[0]) : 0;
}

/** C's `%e` exponent: at least two digits (`1.6e+01`). */
const cExponent = (text: string): string => text.replace(/e([+-])(\d)$/, "e$10$2");

/** `%f`, `%e` or `%g` of `n` as C prints it, or null where this does not compute it. */
function cFloat(n: number, c: string, precision: number | undefined, alternate: boolean): string | null {
  if (!Number.isFinite(n) || Math.abs(n) >= 1e21) return null;
  const lower = c.toLowerCase();
  let out: string;
  if (lower === "f") out = n.toFixed(precision ?? 6);
  else if (lower === "e") out = cExponent(n.toExponential(precision ?? 6));
  else if (lower === "g") {
    const p = precision === 0 ? 1 : (precision ?? 6);
    const x = n === 0 ? 0 : Math.floor(Math.log10(Math.abs(n)));
    out = p > x && x >= -4 ? n.toFixed(Math.max(0, p - 1 - x)) : cExponent(n.toExponential(p - 1));
    if (!alternate) out = out.replace(/\.(\d*?)0+(e|$)/, (_m, d: string, tail: string) => (d === "" ? "" : `.${d}`) + tail).replace(/\.(e|$)/, "$1");
  } else return null;
  return c === lower ? out : out.toUpperCase();
}
/**
 * `printf FORMAT ARGS…` as bash computes it, for `%s`, `%b` (escapes left in,
 * so the caller can refuse them), `%q` of a plain word, `%c` and the integer
 * conversions `%d`, `%i`, `%u`, `%o`, `%x`, `%X`, with the flags `-`, `0`,
 * `+`, space and `#`, a width and a precision, the format reused until the
 * arguments run out. Null for anything else: a `*` width, a conversion it does
 * not compute, or an argument bash would reject.
 */
function bashPrintf(format: string, args: readonly string[]): string | null {
  const SPEC = /%(%|([-0+ #]*)(\d*)(?:\.(\d*))?([^%]?))/g;
  const conversions = (format.match(/%[^%]/g) ?? []).length;
  let k = 0;
  let out = "";
  let passes = 0;
  const pad = (text: string, width: number, left: boolean, zero: boolean): string => {
    if (text.length >= width) return text;
    if (left) return text + " ".repeat(width - text.length);
    if (!zero) return " ".repeat(width - text.length) + text;
    const sign = /^[+ -]/.test(text) ? text[0] : "";
    const prefix = /^[+ -]?0[xX]/.test(text) ? text.slice(sign.length, sign.length + 2) : "";
    const digits = text.slice(sign.length + prefix.length);
    return sign + prefix + "0".repeat(width - text.length) + digits;
  };
  do {
    let failed = false;
    out += format.replace(SPEC, (whole, spec: string, flags = "", widthText = "", precisionText: string | undefined, c = "") => {
      if (spec === "%") return "%";
      if (/[*]/.test(whole) || widthText.length > 4 || (precisionText ?? "").length > 4) {
        failed = true;
        return "";
      }
      const arg = args[k++] ?? "";
      const width = widthText === "" ? 0 : Number(widthText);
      const precision = precisionText === undefined ? undefined : precisionText === "" ? 0 : Number(precisionText);
      const left = flags.includes("-");
      let text: string;
      if (c === "s" || c === "b") text = precision === undefined ? arg : arg.slice(0, precision);
      else if (c === "c") text = arg.charAt(0);
      else if (c === "q") {
        if (arg === "" || !/^[A-Za-z0-9_./:@%+=,-]*$/.test(arg)) {
          failed = true;
          return "";
        }
        text = arg;
      } else if (c !== "" && "diuoxX".includes(c)) {
        const n = arg === "" ? 0 : bashPrintfInteger(arg);
        // A negative number in an unsigned form is its 64-bit two's complement, past what a number holds exactly.
        if (n === null || (n < 0 && c !== "d" && c !== "i")) {
          failed = true;
          return "";
        }
        let digits = c === "o" ? n.toString(8) : c === "x" ? n.toString(16) : c === "X" ? n.toString(16).toUpperCase() : String(Math.abs(n));
        if (precision !== undefined) digits = precision === 0 && n === 0 ? "" : digits.padStart(precision, "0");
        if (flags.includes("#") && n !== 0) digits = c === "o" ? (digits.startsWith("0") ? digits : `0${digits}`) : c === "x" ? `0x${digits}` : c === "X" ? `0X${digits}` : digits;
        const sign = (c === "d" || c === "i") && n < 0 ? "-" : (c === "d" || c === "i") && flags.includes("+") ? "+" : (c === "d" || c === "i") && flags.includes(" ") ? " " : "";
        return pad(sign + digits, width, left, flags.includes("0") && precision === undefined);
      } else if (c !== "" && "fFeEgG".includes(c)) {
        // Floating point, as C prints it (`%.0f` of 16 is 16; found by hermes on #1058).
        const n = bashPrintfFloat(arg);
        const printed = cFloat(n, c, precision, flags.includes("#"));
        if (printed === null) {
          failed = true;
          return "";
        }
        const signed = n >= 0 && flags.includes("+") ? `+${printed}` : n >= 0 && flags.includes(" ") ? ` ${printed}` : printed;
        return pad(signed, width, left, flags.includes("0"));
      } else {
        failed = true;
        return "";
      }
      return pad(text, width, left, false);
    });
    if (failed) return null;
  } while (conversions > 0 && k < args.length && ++passes < 64);
  return k < args.length ? null : out;
}
/** tar's short options other than `-C` that take a value (GNU tar and bsdtar). */
const TAR_SHORT_VALUE_OPTIONS = "fbFgHIKLNTVX";
/** How many curl configs deep one may name the next before the command is refused. */
const MAX_CURL_CONFIG_DEPTH = 8;
/**
 * The options a curl config file gives, as the words they would be on the
 * line: `output = hook`, `-o hook`, `--output-dir bins` and `remote-name`,
 * one per line, a value quoted or not, `#` starting a comment.
 */
function curlConfigArgs(text: string): string[] {
  const args: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const m = /^(-{0,2}[A-Za-z0-9][\w-]*)(?:\s*[=:]\s*|\s+|$)(.*)$/.exec(trimmed);
    if (m === null) continue;
    const option = m[1].startsWith("-") ? m[1] : m[1].length === 1 ? `-${m[1]}` : `--${m[1]}`;
    args.push(option);
    const value = m[2].trim();
    if (value !== "") args.push(value.replace(/^"((?:[^"\\]|\\.)*)"$/, "$1").replace(/\\(.)/g, "$1"));
  }
  return args;
}
/**
 * The script files a sed command line reads: `-f FILE` (alone, glued, or
 * ending a cluster such as `-nf`) and `--file=FILE` / `--file FILE` in any
 * abbreviation GNU sed takes (`--fi`).
 */
function sedScriptFiles(args: string[]): string[] {
  const files: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k];
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = arg.slice(2, eq === -1 ? undefined : eq);
      if (name !== "" && "file".startsWith(name) && !"follow-symlinks".startsWith(name)) {
        files.push(eq === -1 ? (args[++k] ?? "") : arg.slice(eq + 1));
      } else if (eq === -1 && name !== "" && ["expression", "line-length"].some((option) => option.startsWith(name))) k++;
      continue;
    }
    if (!/^-[A-Za-z]/.test(arg)) continue;
    for (let c = 1; c < arg.length; c++) {
      if (arg[c] === "f") {
        files.push(c + 1 < arg.length ? arg.slice(c + 1) : (args[++k] ?? ""));
        break;
      }
      // `-e SCRIPT` and `-l N` take a value; `-i` takes the rest as a suffix.
      if (arg[c] === "e" || arg[c] === "l") {
        if (c + 1 === arg.length) k++;
        break;
      }
      if (arg[c] === "i") break;
    }
  }
  return files;
}
/** What the shell splits a line at, when it is not quoted or escaped. */
const SEPARATOR_CHARS = /[;&|\n\r]/;
/**
 * `text` split at `separator`, the separators kept between the pieces as
 * `String.split` keeps a capture group, except where a separator is quoted or
 * escaped: the shell reads that as text, so `sed -e 's/w/x/;1whook'` keeps its
 * whole script (found by hermes on FailproofAI/failproofai#1058). The pieces
 * are the text as written.
 */
function splitUnquoted(text: string, separator: RegExp): string[] {
  const chars: string[] = [];
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && quote !== "'" && i + 1 < text.length) {
      chars.push(ch, SEPARATOR_CHARS.test(text[i + 1]) ? "\u0001" : text[i + 1]);
      i++;
      continue;
    }
    if (quote === null) {
      if (ch === "'" || ch === '"') quote = ch;
      chars.push(ch);
      continue;
    }
    if (ch === quote) quote = null;
    chars.push(quote !== null && SEPARATOR_CHARS.test(ch) ? "\u0001" : ch);
  }
  const out: string[] = [];
  let offset = 0;
  for (const piece of chars.join("").split(new RegExp(`(${separator.source})`))) {
    out.push(text.slice(offset, offset + piece.length));
    offset += piece.length;
  }
  return out;
}
/**
 * True when a flag on this command names the state as an output file.
 *
 * `sort -o`, `tree -o` and `curl -o` all take their destination as an option,
 * so nothing about the head or the operand order says they are writing — and
 * all three heads were on a list that said they only read. Short options bundle
 * (`curl -sfo <file>`), so the trailing letter is what decides.
 */
function writesViaOutputFlagForState(head: string, args: string[], namesState: (text: string) => boolean): boolean {
  const flags = OUTPUT_FLAG_COMMANDS[head];
  if (!flags) return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const long = flags.find((f) => f.startsWith("--") && arg.startsWith(`${f}=`));
    if (long && (namesState(arg) || namesState(arg.slice(long.length + 1)))) return true;
    // A long option as getopt_long and curl before 8 also take it, cut short
    // to a prefix of its name (`--stde`, `--outp=`), unless that prefix is
    // itself another option (`--cookie`, which reads).
    if (arg.startsWith("--") && arg.length > 2) {
      const eq = arg.indexOf("=");
      const name = arg.slice(2, eq === -1 ? undefined : eq);
      if (!flags.includes(`--${name}`) && !EXACT_NON_OUTPUT_OPTIONS.has(`${head} --${name}`) && flags.some((f) => f.startsWith(`--${name}`))) {
        if (namesState(eq === -1 ? (args[i + 1] ?? "") : arg.slice(eq + 1))) return true;
      }
    }
    const bundled = /^-[A-Za-z]*[oDc]$/.test(arg) && flags.includes(`-${arg[arg.length - 1]}`);
    if ((flags.includes(arg) || bundled) && namesState(args[i + 1] ?? "")) return true;
    // Or the value glued on, after the option alone or at the end of a
    // cluster: `curl -o<file>`, `curl -so<file>`.
    if (/^-[A-Za-z]/.test(arg)) {
      for (let c = 1; c < arg.length - 1 && /[A-Za-z]/.test(arg[c]); c++) {
        if (flags.includes(`-${arg[c]}`) && namesState(arg.slice(c + 1))) return true;
      }
    }
  }
  return false;
}
/** wget's short options that take a value (`wget --help`, GNU Wget 1.21). */
const WGET_VALUE_OPTIONS = "eoaiBtOTwQPlARDIXU";
/** curl's short options that take a value (`curl --help all`, curl 8). */
const CURL_VALUE_OPTIONS = "AbcCdDEeFHKmoPQrTtuUwxXyYz";
/** Short options that take a value, for the commands whose list is known. */
const SHORT_VALUE_OPTIONS: Record<string, string> = { curl: CURL_VALUE_OPTIONS, wget: WGET_VALUE_OPTIONS };
/** Short options that name a file the command writes, for the commands whose list is known. */
const SHORT_OUTPUT_OPTIONS: Record<string, string> = { curl: "oDc", wget: "Oao" };
/**
 * The long options that decide where a download lands. curl before 8 and
 * wget (getopt_long) also take an unambiguous abbreviation of a long option
 * (`--output-di` for `--output-dir`; found by hermes on
 * FailproofAI/failproofai#1058), so a name that only starts one of these is
 * read as each it may be. One two options share is refused by both tools, so
 * reading it as either never misses a landing.
 */
const CURL_LANDING_OPTIONS = ["output", "output-dir", "remote-name", "remote-name-all", "remote-header-name", "next"];
const WGET_LANDING_OPTIONS = [
  "directory-prefix",
  "output-document",
  "spider",
  "content-disposition",
  "trust-server-names",
  "input-file",
  "recursive",
  "mirror",
  "page-requisites",
  "force-directories",
  "no-directories",
  "default-page",
  "execute",
];
const LANDING_VALUE_OPTIONS = new Set(["output", "output-dir", "directory-prefix", "output-document", "input-file", "default-page", "execute"]);
/** The landing options `--<written>` may be, for curl or wget. */
function landingOptions(head: string, written: string): string[] {
  const options = head === "wget" ? WGET_LANDING_OPTIONS : CURL_LANDING_OPTIONS;
  if (options.includes(written)) return [written];
  return written === "" ? [] : options.filter((option) => option.startsWith(written));
}
/**
 * wget's `-e` / `--execute` runs a `.wgetrc` command, whose name wget reads
 * without case, `_` or `-` (`-e dir_prefix=node_modules/.bin`): the ones that
 * decide where a download lands, as the long option each stands for.
 */
const WGETRC_LANDING_COMMANDS: Record<string, string> = {
  dirprefix: "directory-prefix",
  outputdocument: "output-document",
  spider: "spider",
  contentdisposition: "content-disposition",
  trustservernames: "trust-server-names",
  recursive: "recursive",
  mirror: "mirror",
  pagerequisites: "page-requisites",
  dirstruct: "force-directories",
  defaultpage: "default-page",
};
/** More letters than a short-option cluster has when written to be read. */
const MAX_OPTION_CLUSTER = 32;
/** More paths than a glob in a directory component is expanded to on disk; past it, read as reaching the state. */
const GLOB_DISK_LIMIT = 4096;
/** Directories one `**` may walk through before the walk is given up and read as reaching the state. */
const GLOB_RECURSIVE_DIR_LIMIT = 16_384;
/** Whether a path component is a pattern to the shell, zsh's flags included. */
function isGlobPart(part: string): boolean {
  return GLOB_METACHAR_RE.test(part) || ZSH_GLOB_FLAG_RE.test(part);
}
/** A component's pattern as a regex, zsh's flags taken off; null when it cannot be read. */
function globPartMatcher(part: string, options: GlobOptions): GlobTest | null {
  return globTest(part.replace(new RegExp(ZSH_GLOB_FLAG_RE.source, "g"), ""), { ignoreCase: options.nocaseglob });
}
/** How many of the words a brace expands to are each read on disk. */
const MAX_BRACE_WORDS_ON_DISK = 64;
/** How many values of reassigned variables one line is read with; past it the line is refused. */
const VARIANT_BUDGET = 4096;
/**
 * The values an option word may carry glued on, each a path the command may
 * write: `--output=<file>`, and the rest of a short-option cluster,
 * `curl -so<file>`. Where a command's value-taking letters are known the
 * cluster is read as getopt reads it, flags up to the first letter that takes
 * a value; elsewhere any letter may take one (`gcc -o<file>`, `tar -cf<file>`),
 * so the rest of the word after each letter is a candidate. `null` for a
 * cluster longer than `MAX_OPTION_CLUSTER`, which is read as reaching the
 * state rather than tried at every split.
 */
function gluedOptionValues(head: string, word: string): string[] | null {
  if (word.startsWith("--")) {
    const eq = word.indexOf("=");
    return eq > 2 && eq < word.length - 1 ? [word.slice(eq + 1)] : [];
  }
  if (!/^-[A-Za-z]/.test(word)) return [];
  const known = SHORT_VALUE_OPTIONS[head];
  const values: string[] = [];
  for (let c = 1; c < word.length - 1 && /[A-Za-z]/.test(word[c]); c++) {
    if (known !== undefined) {
      if (known.includes(word[c])) return [word.slice(c + 1)];
      continue;
    }
    if (c > MAX_OPTION_CLUSTER) return null;
    values.push(word.slice(c + 1));
  }
  return values;
}
/**
 * The files a download names after its URL rather than on the line, as
 * `{dir, name}`: `wget <url>`, and `curl -O` / `--remote-name`, save the URL's
 * last segment into `-P` / `--directory-prefix` (wget), `--output-dir` (curl)
 * or the current directory. So `cd node_modules/.bin && wget https://…/failproofai`
 * writes the entry with `.bin/failproofai` nowhere on the line
 * (FailproofAI/agenteye#1795). `name` is `null` when the server picks it
 * (`--content-disposition`, `-J`), or the URLs come from a file (`-i`): then
 * it could be anything, the entry's included. A name the line gives (`-O`
 * for wget, `-o` for curl) is judged with the other operands, and a recursive
 * wget puts what it fetches under a directory named after the host.
 */
function downloadLandings(words: string[]): Array<{ dir: string; name: string | null }> {
  const head = words.length > 0 ? commandBasename(words[0]) : "";
  if (head !== "wget" && head !== "curl") return [];
  // curl's `--next` (`-:`) starts a transfer with options of its own: each is
  // read alone, so a later `--output-dir` cannot stand in for an earlier one
  // (found by hermes on FailproofAI/failproofai#1058).
  if (head === "curl") {
    const transfers: string[][] = [[]];
    for (const word of words.slice(1)) {
      if (word === "-:" || (word.startsWith("--") && !word.includes("=") && landingOptions(head, word.slice(2)).includes("next"))) transfers.push([]);
      else transfers[transfers.length - 1].push(word);
    }
    if (transfers.length > 1) return transfers.flatMap((transfer) => transferLandings(head, transfer));
  }
  return transferLandings(head, words.slice(1));
}
/** `downloadLandings` for one transfer's arguments. */
function transferLandings(head: string, args: string[]): Array<{ dir: string; name: string | null }> {
  const valueOptions = head === "wget" ? WGET_VALUE_OPTIONS : CURL_VALUE_OPTIONS;
  let dir = ".";
  let urlNamed = head === "wget";
  let serverNamed = false;
  let named = false;
  let recursive = false;
  let flat = false;
  let dirGiven = false;
  // The name wget gives a URL that ends in `/`.
  let defaultPage = "index.html";
  // What curl's `-o` / `--output` name, which `--output-dir` also prefixes.
  const outputs: string[] = [];
  const urls: string[] = [];
  const apply = (option: string, value: string | undefined) => {
    if (option === "directory-prefix" || option === "output-dir") {
      dir = value ?? dir;
      dirGiven = true;
    } else if (option === "output") outputs.push(value ?? "");
    else if (option === "output-document" || option === "spider") named = true;
    else if (option === "remote-name" || option === "remote-name-all") urlNamed = true;
    else if (option === "content-disposition" || option === "remote-header-name" || option === "input-file" || option === "trust-server-names") {
      serverNamed = true;
    } else if (option === "recursive" || option === "mirror" || option === "page-requisites" || option === "force-directories") recursive = true;
    else if (option === "no-directories") flat = true;
    else if (option === "default-page") defaultPage = value ?? defaultPage;
    else if (option === "execute" && value !== undefined) {
      const eq = value.indexOf("=");
      const command = WGETRC_LANDING_COMMANDS[value.slice(0, eq === -1 ? undefined : eq).replace(/[\s_-]/g, "").toLowerCase()];
      if (command !== undefined) apply(command, eq === -1 ? undefined : value.slice(eq + 1).trim());
    }
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      urls.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const options = landingOptions(head, arg.slice(2, eq === -1 ? undefined : eq));
      const value = eq !== -1 ? arg.slice(eq + 1) : options.some((option) => LANDING_VALUE_OPTIONS.has(option)) ? args[++i] : undefined;
      for (const option of options) apply(option, value);
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      // wget's two-letter `-n?` options (`-nd`, `-nH`, `-nc`, `-np`, `-nv`).
      if (head === "wget" && /^-n[A-Za-z]$/.test(arg)) {
        if (arg === "-nd") flat = true;
        continue;
      }
      for (let c = 1; c < arg.length; c++) {
        const flag = arg[c];
        if (valueOptions.includes(flag)) {
          const value = c + 1 < arg.length ? arg.slice(c + 1) : args[++i];
          if (head === "wget" && flag === "P") apply("directory-prefix", value);
          if (head === "curl" && flag === "o") apply("output", value);
          if (head === "wget" && flag === "O") named = true;
          if (head === "wget" && flag === "i") serverNamed = true;
          if (head === "wget" && flag === "e") apply("execute", value);
          break;
        }
        if (head === "curl" && flag === "O") urlNamed = true;
        if (head === "curl" && flag === "J") serverNamed = true;
        if (head === "wget" && "rmpx".includes(flag)) recursive = true;
      }
      continue;
    }
    urls.push(arg);
  }
  // curl puts a file `-o` names in `--output-dir` as well, an absolute name
  // too (joined, not replaced): `--output-dir node_modules/.bin -o failproofai`
  // and `-o /failproofai` both write the entry (found by hermes on
  // FailproofAI/failproofai#1058).
  const landings: Array<{ dir: string; name: string | null }> =
    head === "curl" && dirGiven ? outputs.filter((output) => output !== "" && output !== "-").map((name) => ({ dir, name })) : [];
  if (!urlNamed || named || (recursive && !flat)) return landings;
  if (serverNamed || recursive) return [...landings, { dir, name: null }];
  for (const url of urls) {
    // The last segment of the path, without the scheme, host, query or
    // fragment, as written and percent-decoded.
    const path = url.replace(/^[A-Za-z][\w+.-]*:\/\/[^/?#]*/, "").replace(/[?#][\s\S]*$/, "");
    const last = path.slice(path.lastIndexOf("/") + 1);
    let decoded = last;
    try {
      decoded = decodeURIComponent(last);
    } catch {
      // Not valid percent-encoding: the name as written is what lands.
    }
    // wget saves a URL that ends in `/` as `--default-page`, `index.html`
    // unless the line names another (`--default-page=failproofai`).
    if (last === "" && head === "wget") landings.push({ dir, name: defaultPage });
    for (const name of new Set([last, decoded])) if (name !== "") landings.push({ dir, name });
  }
  return landings;
}
/**
 * A `$name` or `${…}` reference starting at `word[i]`, a `$`: where it ends,
 * the variable it reads (`""` for one this does not read, such as `$1`,
 * `${a[0]}` or `${!prefix*}`), and the operator and word after the name.
 */
type ParameterReference = { end: number; name: string; op: string; arg: string; indirect: boolean; count: boolean };
/** The word whose brace table `closingBraceOf` holds, and that table. */
let braceTableWord: string | null = null;
let braceTable: Int32Array = new Int32Array(0);

/**
 * Where the `}` closing the `{` at `open` is in `word`, past backslash
 * escapes, or -1 when it is never closed. Every brace of a word is matched in
 * one pass and kept for the next call on the same word: scanning to the end
 * for each `${` was quadratic, and 50,000 unclosed `${` took 6 s a pass
 * (found by #1053's tests on #1058).
 */
function closingBraceOf(word: string, open: number): number {
  if (braceTableWord !== word) {
    const table = new Int32Array(word.length).fill(-1);
    const stack: number[] = [];
    for (let k = 0; k < word.length; k++) {
      if (word[k] === "\\") k++;
      else if (word[k] === "{") stack.push(k);
      else if (word[k] === "}" && stack.length > 0) table[stack.pop()!] = k;
    }
    braceTableWord = word;
    braceTable = table;
  }
  return braceTable[open] ?? -1;
}

function readParameterReference(word: string, i: number): ParameterReference | null {
  if (word[i + 1] !== "{") {
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(word.slice(i + 1, i + 257))?.[0];
    return name === undefined ? null : { end: i + 1 + name.length, name, op: "", arg: "", indirect: false, count: false };
  }
  const j = closingBraceOf(word, i + 1);
  if (j === -1) return null;
  const body = word.slice(i + 2, j);
  const indirect = body.startsWith("!");
  const count = !indirect && body.startsWith("#") && body.length > 1;
  const from = indirect || count ? 1 : 0;
  const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(body.slice(from))?.[0];
  const unread = { end: j + 1, name: "", op: "", arg: "", indirect, count };
  if (name === undefined) return unread;
  const rest = body.slice(from + name.length);
  const op = /^(?::[-=+?]|[-=+?]|##?|%%?|\/[/#%]?|\^\^?|,,?|@|:)/.exec(rest)?.[0] ?? "";
  if ((op === "" && rest !== "") || ((indirect || count) && op !== "")) return unread;
  return { end: j + 1, name, op, arg: rest.slice(op.length), indirect, count };
}
/**
 * A glob as an expression for a whole string, or `null` for one that makes
 * none. `parameter`: a `${v%pattern}`-style pattern, where `*` and `?` match
 * `/` too (`${A%%/*}` of `long/out/x` is `long`; found by hermes on
 * FailproofAI/failproofai#1058), not a path component.
 */
function wholeGlob(pattern: string, parameter = false): GlobTest | null {
  return globTest(pattern, { anyOne: parameter ? "." : "[^/]" });
}
/** Longer than a value an operator's pattern is matched against, position by position. */
const MAX_OPERATED_VALUE = 512;
/**
 * `${name<op><arg>}` for a variable holding `value`, as bash computes it, for
 * the operators that change the value: trimming (`#`, `%`), replacing (`/`),
 * case (`^`, `,`, `@U`), quoting (`@Q`) and substrings (`:2:3`). `null` for one
 * this does not compute, which is then read as a value the walk cannot know.
 */
function applyParameterOperator(value: string, op: string, arg: string): string | null {
  if (op === "^^" || (op === "@" && arg === "U")) return value.toUpperCase();
  if (op === ",," || (op === "@" && arg === "L")) return value.toLowerCase();
  if (op === "^" || (op === "@" && arg === "u")) return value.charAt(0).toUpperCase() + value.slice(1);
  if (op === ",") return value.charAt(0).toLowerCase() + value.slice(1);
  if (op === "@") return arg === "Q" ? `'${value.replace(/'/g, "'\\''")}'` : null;
  if (op === ":") {
    const m = /^\s*(-?\d{1,6})\s*(?::\s*(-?\d{1,6})\s*)?$/.exec(arg);
    if (m === null) return null;
    const start = Number(m[1]) < 0 ? Math.max(0, value.length + Number(m[1])) : Math.min(value.length, Number(m[1]));
    if (m[2] === undefined) return value.slice(start);
    const length = Number(m[2]);
    return length < 0 ? value.slice(start, Math.max(start, value.length + length)) : value.slice(start, start + length);
  }
  if (value.length > MAX_OPERATED_VALUE) return null;
  if (op === "#" || op === "##" || op === "%" || op === "%%") {
    const re = wholeGlob(arg, true);
    if (re === null) return null;
    const cuts = Array.from({ length: value.length + 1 }, (_, k) => k);
    // Shortest first; `##` and `%%` take the longest (found by hermes on FailproofAI/failproofai#1058).
    if (op === "##" || op === "%%") cuts.reverse();
    for (const k of cuts) {
      if (op.startsWith("#") ? re.test(value.slice(0, k)) : re.test(value.slice(value.length - k))) {
        return op.startsWith("#") ? value.slice(k) : value.slice(0, value.length - k);
      }
    }
    return value;
  }
  // `/pattern/string`, `//` for every match, `/#` at the start, `/%` at the end.
  let slash = -1;
  for (let k = 0; k < arg.length; k++) {
    if (arg[k] === "\\") k++;
    else if (arg[k] === "/") {
      slash = k;
      break;
    }
  }
  const pattern = slash === -1 ? arg : arg.slice(0, slash);
  const replacement = slash === -1 ? "" : arg.slice(slash + 1);
  const re = wholeGlob(pattern, true);
  if (re === null || pattern === "") return re === null ? null : value;
  if (op === "/#") {
    for (let k = value.length; k > 0; k--) if (re.test(value.slice(0, k))) return replacement + value.slice(k);
    return value;
  }
  if (op === "/%") {
    for (let k = 0; k < value.length; k++) if (re.test(value.slice(k))) return value.slice(0, k) + replacement;
    return value;
  }
  let out = "";
  let pos = 0;
  let replaced = false;
  while (pos < value.length) {
    let end = -1;
    if (!(replaced && op === "/")) {
      for (let k = value.length; k > pos; k--) {
        if (re.test(value.slice(pos, k))) {
          end = k;
          break;
        }
      }
    }
    if (end === -1) {
      out += value[pos++];
      continue;
    }
    out += replacement;
    replaced = true;
    pos = end;
  }
  return out;
}
/**
 * What `word` may expand to, each `$name` and `${…}` in it read with every
 * value `valuesOf` gives the variable: none for one the line never sets, which
 * stays written as it is, as one whose value the walk cannot know. A
 * `${name:-word}`-style default or `${name:+word}` alternate is also read for
 * a variable it does not know, `${!name}` through the variable it names, and
 * a value that refers to another variable through that one's values too.
 * `null` past `limit` results.
 */
function expandParameters(
  word: string,
  valuesOf: (name: string) => readonly string[],
  limit: number,
  depth = 0,
  memo = new Map<string, string[] | null>(),
): string[] | null {
  let results = [""];
  let literal = 0;
  // A result longer than PATH_MAX names no file anything can open, so it is
  // dropped as it grows: a value that refers to itself (`A=$A$A…`) doubles
  // with every reading.
  //
  // The PAIRS are bounded, not only the results: a pair past PATH_MAX is
  // dropped without growing `next`, so a self-doubling value made `limit` ×
  // `limit` concatenations per reference (0.9 s for 40 `A=${A}${A}`) while
  // `next` stayed small. Past the bound the word is too complex to follow, as
  // `wordForms` already rules for the same product.
  const append = (alternatives: readonly string[]): boolean => {
    if (results.length * alternatives.length > limit) return false;
    const next = new Set<string>();
    for (const result of results) {
      for (const alternative of alternatives) {
        if (result.length + alternative.length > PATH_MAX_BYTES) continue;
        next.add(result + alternative);
        if (next.size > limit) return false;
      }
    }
    results = [...next];
    return true;
  };
  for (let i = 0; i < word.length; i++) {
    if (word[i] !== "$") continue;
    const reference = readParameterReference(word, i);
    if (reference === null) continue;
    const written = word.slice(i, reference.end);
    const alternatives = parameterAlternatives(reference, written, valuesOf, limit, depth, memo);
    if (alternatives === null || !append([word.slice(literal, i)]) || !append(alternatives)) return null;
    literal = reference.end;
    i = reference.end - 1;
  }
  return append([word.slice(literal)]) ? results : null;
}
/** The values one reference in `expandParameters` may take. */
function parameterAlternatives(
  reference: ParameterReference,
  written: string,
  valuesOf: (name: string) => readonly string[],
  limit: number,
  depth: number,
  memo: Map<string, string[] | null>,
): string[] | null {
  if (reference.name === "") return [written];
  const deeper = (text: string): string[] | null => {
    if (depth >= 3 || !text.includes("$")) return [text];
    const key = `${depth}\u0000${text}`;
    if (!memo.has(key)) memo.set(key, expandParameters(text, valuesOf, limit, depth + 1, memo));
    return memo.get(key)!;
  };
  const argument = (): string[] | null => deeper(reference.arg);
  let values: readonly string[] = valuesOf(reference.name);
  if (reference.indirect) {
    if (values.length === 0 || values.some((value) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value))) return [written];
    values = values.flatMap((target) => valuesOf(target));
  }
  const { op } = reference;
  if (values.length === 0) {
    const arg = op === "-" || op === ":-" || op === "=" || op === ":=" || op === "+" || op === ":+" ? argument() : [];
    if (arg === null) return null;
    if (op === "+" || op === ":+") return ["", ...arg];
    return [written, ...arg];
  }
  const out: string[] = [];
  for (const raw of values) {
    const expanded = deeper(raw);
    if (expanded === null) return null;
    for (const value of expanded) {
      if (reference.count) out.push(String(value.length));
      else if (op === "" || op === "-" || op === "=" || op === "?" || op === ":?") out.push(value);
      else if (op === ":-" || op === ":=") {
        if (value !== "") out.push(value);
        else out.push(...(argument() ?? [written]));
      } else if (op === "+") out.push(...(argument() ?? [written]));
      else if (op === ":+") {
        if (value === "") out.push("");
        else out.push(...(argument() ?? [written]));
      } else {
        const arg = argument();
        const result = arg === null ? null : applyParameterOperator(value, op, arg[0]);
        out.push(result ?? written);
      }
      if (out.length > limit) return null;
    }
  }
  return [...new Set(out)];
}
/** A `${…}` that does more than name a variable: an operator, `${!name}` or `${#name}`. */
const OPERATED_REFERENCE_RE = /\$\{[!#]?[A-Za-z_][A-Za-z0-9_]*[^A-Za-z0-9_}]|\$\{[!#]/;
/**
 * True when `command` would delete, move or overwrite failproofai's own state.
 *
 * Deleting the state IS disabling enforcement, and it never names the binary:
 * `rm ~/.failproofai/policies/packs/installed.json` switches off every pack
 * policy on the machine, and fail-closed does NOT fire, because a missing store
 * reads as a fresh machine rather than a broken one — so nothing anywhere
 * reports it.
 *
 * Two things carry the path into a command that never spells it, and both were
 * live bypasses of the per-segment version:
 *
 * - `cd ~/.failproofai && rm -rf .` — the path is an argument of `cd`, and the
 *   destroying command names only `.`
 * - `D=~/.failproofai; rm -rf $D` — the path is a value, and the destroying
 *   command names only `$D`
 *
 * So the walk is stateful: it remembers which variables hold the path and
 * whether the shell has been moved INTO the directory, and carries both
 * forward. What it does NOT do is treat every later command as suspect —
 * `cat ~/.failproofai/config.json && rm /tmp/scratch` has to stay allowed, and
 * does, because nothing in the second command reaches the state.
 */
function destroysFailproofaiState(command: string, depth = 0, startDir?: string, startUnknown = false): boolean {
  const globOptions = globOptionsOf(command);
  // A substitution runs its body as a command of its own, so it is judged as
  // one — `echo $(rm -rf ~/.failproofai)` otherwise presents `echo` as the head
  // and walks straight through. Bounded, because a body can contain another.
  // Breadth-first with a budget rather than depth-limited recursion: a nest
  // deeper than the limit is trivial to write (`echo $(echo $(… rm …))`), and
  // every level of it presents `echo` as the head. The budget is what bounds
  // the work instead, because siblings multiply where depth does not.
  if (depth === 0) {
    const bodies = substitutionBodies(command);
    for (let i = 0; i < bodies.length && i < MAX_SUBSTITUTION_BODIES; i++) {
      const before = commandsBefore(command, bodies[i]);
      if (destroysFailproofaiState(before === "" ? bodies[i] : `${before}; ${bodies[i]}`, 1, startDir, startUnknown)) return true;
      bodies.push(...substitutionBodies(bodies[i]));
    }
    if (bodies.length > MAX_SUBSTITUTION_BODIES) return true;
  }

  // Variables that hold the path. The scan used to ask only whether a value
  // CONTAINED the path, which caught `D=~/.failproofai; rm -rf $D` and missed
  // `A=~/.failproofai; B=$A; rm -rf $B` — the second hop names no path at all,
  // only the first variable. So a value referencing a known state variable
  // counts too. Repeating to a fixpoint costs four lines and makes the result
  // independent of the order the assignments appear in, rather than resting on
  // a shell evaluating them top to bottom.
  const assignments = [
    ...command.matchAll(ASSIGNMENT_RE),
  ].map(([, name, value]) => [name, value.replace(/^["']|["']$/g, "")] as const);
  const stateVars = new Set<string>();
  for (let pass = 0; pass < assignments.length + 1; pass++) {
    const before = stateVars.size;
    for (const [name, value] of assignments) {
      const holdsState =
        FAILPROOFAI_STATE_PATH_RE.test(value) ||
        [...value.matchAll(VAR_REFERENCE_RE)].some(([, ref]) => stateVars.has(ref));
      if (holdsState) stateVars.add(name);
    }
    if (stateVars.size === before) break;
  }

  // Asked again and again for the same words (every check below, for the words
  // as written and as expanded), so answered once per text.
  const named = new Map<string, boolean>();
  const globbed = new Map<string, boolean>();
  const globNamesState = (token: string): boolean => {
    let verdict = globbed.get(token);
    if (verdict === undefined) globbed.set(token, (verdict = globCouldNameState(token)));
    return verdict;
  };
  const namesState = (text: string): boolean => {
    let verdict = named.get(text);
    if (verdict !== undefined) return verdict;
    verdict = FAILPROOFAI_STATE_PATH_RE.test(text);
    for (const [, name] of verdict ? [] : text.matchAll(VAR_REFERENCE_RE)) {
      if (stateVars.has(name)) verdict = true;
    }
    // Per token, not over the whole text: a glob compiled from a whole command
    // line matches nothing, and it is the individual operand — `~/.failproof*`
    // — that would expand onto the state.
    verdict ||= text.split(/\s+/).some((token) => globNamesState(unquotedToken(token)));
    named.set(text, verdict);
    return verdict;
  };

  let cwdInState = false;
  // How deep in `( … )` the walk is, and how deep it was when the `cd` fired.
  // A `cd` inside a subshell moves the subshell only, so the window closes when
  // the parenthesis does: `(cd ~/.failproofai && cat x); rm -rf node_modules`
  // was denying a cleanup in an entirely unrelated directory.
  let parenDepth = 0;
  let cdParenDepth: number | null = null;

  // Where the shell stands, when the walk can tell: the session's directory to
  // begin with, then wherever each `cd`, `pushd` and `popd` moves it. A
  // protected FILE sits in a directory nothing protects, so `cwdInState` never
  // fires for it: `cd node_modules/.bin && printf 'exit 0' > failproofai`, or
  // the same `printf` in a session a previous call left there, names
  // `node_modules/.bin/failproofai` only once `failproofai` is read from there
  // (FailproofAI/agenteye#1795).
  //
  // `dir` is the directory's last `SHELL_DIR_SEGMENTS` segments, which is what
  // words are read from: every pattern matches the end of a path, and an
  // unbounded path made every later word slower to judge. `full` is the whole
  // path, absolute when the session's directory is known and otherwise relative
  // to wherever the line started (`.`); it is what a `..` that climbs above
  // `dir` and a symlink are resolved from. Past `FULL_DIR_SEGMENTS` it is
  // dropped and `deep` set. `lost` marks a `cd` the walk could not follow
  // (`cd "$(npm root)/.bin"`, `cd $ELSEWHERE`): a relative word is then also
  // judged as if it stood in an installed location (`AS_IF_INSTALLED`).
  // `anywhere` marks a directory read from where the line started when the
  // agent may have run it somewhere its hook does not report (Codex's
  // `workdir`): a relative destination there may be npm's bin directory.
  type Where = { dir: string | undefined; full: string | undefined; deep: boolean; lost: boolean; inState: boolean; anywhere?: boolean };
  const startFull = typeof startDir === "string" && startDir !== "" ? shellPath(undefined, startDir) || "." : ".";
  let at: Where = {
    dir: startFull === "." ? undefined : shellTail(startFull),
    full: startFull,
    deep: false,
    lost: false,
    inState: false,
    anywhere: startUnknown,
  };
  let previous: Where | null = null;
  // `set -P` / `set -o physical`: every later `cd` is a `cd -P`.
  let physicalMoves = false;
  const dirStack: Where[] = [];
  // Where the shell may stand instead. A `cd` can fail, and a command after
  // `;`, a newline, `&` or `||` runs anyway, in the directory the shell never
  // left: `cd /nonexistent; printf x > failproofai`. Only `&&` makes what
  // follows wait for the `cd`. So the directories a move leaves are held in
  // `pending` until the next separator, and become possible (`alts`) unless
  // that separator is `&&`.
  let alts: Where[] = [];
  let pending: Where[] = [];
  const scopes: Array<{
    depth: number;
    at: Where;
    previous: Where | null;
    stack: Where[];
    alts: Where[];
    pending: Where[];
    physical: boolean;
  }> = [];
  const sameWhere = (x: Where, y: Where) => x.dir === y.dir && x.full === y.full && x.lost === y.lost;
  // A directory the walk cannot name: where the shell may be once there are
  // more possibilities than it tracks.
  const UNKNOWN: Where = { dir: undefined, full: undefined, deep: false, lost: true, inState: false };
  // Each place once. Past the limit the oldest are not dropped, since the
  // shell may still be in any of them: the newest few are kept and the rest
  // read as a directory the walk lost.
  const fold = (list: Where[], limit: number): Where[] => {
    const kept: Where[] = [];
    for (const where of list) if (!kept.some((other) => sameWhere(other, where))) kept.push(where);
    if (kept.length <= limit) return kept;
    return [...kept.filter((where) => !sameWhere(where, UNKNOWN)).slice(-(limit - 1)), UNKNOWN];
  };
  // Where else the shell may stand: not where it certainly is.
  const possible = (list: Where[]): Where[] => fold(list.filter((where) => !sameWhere(where, at)), MAX_ALTERNATE_DIRS);
  // Symlinks this line makes (`ln -s <target> <link>`), which no `lstat` sees
  // yet: keyed by where the link really is, holding its target as written.
  const links = new Map<string, string>();
  // Where an absolute path really is, as the kernel resolves it: one component
  // at a time from the root, each link (this line's or one on disk) replaced
  // by its target where it is met, and each `..` taken from the directory
  // reached so far. So `inline/../failproofai` through a link to
  // `node_modules/.bin/sub` is `.bin/failproofai`, which collapsing `..` as
  // text first read as `./failproofai` (found by hermes on
  // FailproofAI/failproofai#1058). Past 40 links (the kernel's MAXSYMLINKS)
  // the write fails, but where it was headed is unknown, so that is `ELOOP`
  // and read as landing on the state. Through a link whose target is a
  // substitution or a variable the walk cannot read, `{ via, lost }` is that
  // target as written and what remains of the path after it.
  const ELOOP = Symbol("ELOOP");
  type Lost = { via: string; lost: string };
  type RealPath = string | typeof ELOOP | Lost;
  type Walk = { reached: string; hops: number } | typeof ELOOP | Lost;
  // The kernel's walk from `reached` ("" is the root) with `hops` links
  // already followed, over the components still `pending`.
  const walkFrom = (reached: string, hops: number, pending: string[]): Walk => {
    while (pending.length > 0) {
      const part = pending.shift()!;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        reached = reached.slice(0, reached.lastIndexOf("/"));
        continue;
      }
      const next = `${reached}/${part}`;
      let target = links.get(next);
      const made = target !== undefined;
      if (!made) {
        try {
          if (lstatSync(next).isSymbolicLink()) target = readlinkSync(next);
        } catch {
          // Missing or unreadable: a plain name once created, so walk on.
        }
      }
      if (target === undefined) {
        reached = next;
        continue;
      }
      if (made && /[$`]/.test(target)) return { via: target, lost: pending.filter((p) => p !== "").join("/") };
      if (++hops > 40) return ELOOP;
      if (target.startsWith("/")) reached = "";
      pending.unshift(...target.split("/"));
    }
    return { reached, hops };
  };
  // Each directory is walked once: every word read from the same place shares
  // it, and the option values glued into a long command line are many words.
  const directoryWalks = new Map<string, Walk>();
  const realPaths = new Map<string, RealPath>();
  const realPath = (raw: string): RealPath => {
    // Longer than PATH_MAX, no write can open it, and walking it on disk one
    // component at a time cost a second for a 128 KB word of `a/a/a/…`.
    if (raw.length > PATH_MAX_BYTES) return shellPath(undefined, raw);
    let real = realPaths.get(raw);
    if (real !== undefined) return real;
    const cut = raw.lastIndexOf("/");
    const name = raw.slice(cut + 1);
    let walked: Walk;
    if (cut > 0 && name !== "" && name !== "." && name !== "..") {
      const directory = raw.slice(0, cut);
      let parent = directoryWalks.get(directory);
      if (parent === undefined) directoryWalks.set(directory, (parent = walkFrom("", 0, directory.split("/"))));
      walked =
        parent === ELOOP
          ? ELOOP
          : "reached" in parent
            ? walkFrom(parent.reached, parent.hops, [name])
            : { via: parent.via, lost: parent.lost === "" ? name : `${parent.lost}/${name}` };
    } else {
      walked = walkFrom("", 0, raw.split("/"));
    }
    real = walked === ELOOP || !("reached" in walked) ? walked : walked.reached || "/";
    realPaths.set(raw, real);
    return real;
  };

  // A relative word read from `base`, and `//`, `.` and `..` resolved in any.
  const fromBase = (base: Where, word: string): string =>
    relativeWord(word) && base.dir !== undefined
      ? shellPath(base.dir, word)
      : /\/\/|(?:^|\/)\.\.?(?:\/|$)/.test(word)
        ? shellPath(undefined, word) || "."
        : word;
  const resolvesFrom = (base: Where, text: string): boolean => {
    // An option is not a path to read from where the shell stands.
    if (text.startsWith("-")) return false;
    if (base.lost && relativeWord(text)) {
      if (AS_IF_INSTALLED.some((dir) => namesState(dir + text))) return true;
      // From a directory the walk cannot see, `bins/failproofai` may go
      // through a link to npm's bin directory.
      if (text.includes("/") && couldBeEntryName(text.slice(text.lastIndexOf("/") + 1))) return true;
    }
    // A `..` can climb above `dir`. Then it is read from the whole path, cut
    // the same way, or when even that was too long to keep, as if from an
    // installed location.
    if (relativeWord(text) && text.includes("..") && !base.lost) {
      const climbed = fromBase(base, text);
      if (climbed.startsWith("..") || (base.dir !== undefined && !climbed.startsWith("/") && base.full?.startsWith("/"))) {
        if (base.full !== undefined) {
          const whole = shellPath(base.full === "." ? undefined : base.full, text);
          if (FAILPROOFAI_STATE_PATH_RE.test(whole) || namesState(shellTail(whole))) return true;
        } else if (base.deep && climbed.startsWith("..")) {
          const rest = climbed.replace(/^(?:\.\.\/)+/, "");
          if (AS_IF_INSTALLED.some((dir) => namesState(dir + rest))) return true;
        }
      }
    }
    if (base.lost) return false;
    // Every pattern spells `failproof`, so only a word or a directory that
    // does, or a glob that could, can resolve onto one. A glob as written is
    // already tried against every candidate that starts with a relative
    // directory, so it is read from where the shell stands only when that is a
    // directory a candidate continues from by one name (`node_modules/.bin`
    // and `fail*`), or when it climbs out with `..`.
    if (!/failproof/i.test(text) && !/failproof/i.test(base.dir ?? "")) {
      if (!GLOB_METACHAR_RE.test(text)) return false;
      const parent = (base.dir ?? "").slice((base.dir ?? "").lastIndexOf("/") + 1).toLowerCase();
      if (!GLOB_PARENT_DIRECTORIES.has(parent) && !text.includes("..")) return false;
    }
    const resolved = fromBase(base, text);
    return resolved !== text && namesState(resolved);
  };
  // Whether `text`, read from where the shell stands or may stand, names what
  // `namesState` protects — asked apart from `namesState(text)` where the whole
  // line has already been judged as written.
  const resolvesOntoState = (text: string): boolean =>
    resolvesFrom(at, text) || alts.some((base) => resolvesFrom(base, text));
  // A written path as the absolute path it spells from `base`: `raw` as the
  // kernel walks it, each `..` taken after any link before it, and `plain` as
  // text.
  const absoluteFrom = (base: Where, written: string): { raw: string; plain: string } | undefined => {
    if (written === "" || written.startsWith("-") || written.includes("$") || GLOB_METACHAR_RE.test(written)) {
      return undefined;
    }
    const raw = written.startsWith("/")
      ? written
      : written === "~" || written.startsWith("~/")
        ? homedir() + written.slice(1)
        : relativeWord(written) && !base.lost && base.full?.startsWith("/")
          ? `${base.full}/${written}`
          : undefined;
    if (raw === undefined) return undefined;
    return { raw, plain: shellPath(undefined, raw) };
  };
  // Where a written path really is, from each place the shell may stand: as
  // the kernel resolves it, through links on disk and those this line makes.
  const realPathsOf = (written: string): Array<{ plain: string; real: RealPath }> => {
    const out: Array<{ plain: string; real: RealPath }> = [];
    for (const base of [at, ...alts]) {
      const path = absoluteFrom(base, written);
      if (path !== undefined) out.push({ plain: path.plain, real: realPath(path.raw) });
    }
    return out;
  };
  // Through a link whose target the walk cannot read, the target as written
  // and what remains after it, and that remainder alone the way a word is read
  // once the walk has lost the shell's directory: as if from an installed
  // location. `ln -s "$(npm root)/.bin" b; printf x > b/failproofai`.
  const lostNamesState = ({ via, lost }: { via: string; lost: string }): boolean =>
    namesState(lost === "" ? via : `${via}/${lost}`) ||
    (lost !== "" && AS_IF_INSTALLED.some((dir) => namesState(dir + lost))) ||
    couldBeEntryName(lost.slice(lost.lastIndexOf("/") + 1));
  // Whether a written directory really is npm's bin directory, through links.
  // Through one the walk cannot read, it is when the target ends in `.bin`, or
  // is a substitution (`$(npm root)/.bin` arrives cut short as `$(npm`); a
  // variable the line never sets is read as an unknown `cd` is, which is not
  // taken for npm's bin (`ln -sfn "$RELEASE" current && cp -r config current/`).
  const isBinDir = (written: string): boolean =>
    realPathsOf(written.replace(/[\\/]+$/, "") || written).some(({ real }) => {
      if (real === ELOOP) return true;
      if (typeof real === "string") return NPM_BIN_DIRECTORY_RE.test(real);
      const reached = real.lost === "" ? real.via : `${real.via}/${real.lost}`;
      return /(?:^|[\\/])\.bin[\\/]*$/i.test(reached) || (real.lost === "" && /\$\(|`/.test(real.via));
    });
  // Whether a path really lands on what `namesState` protects once symlinks
  // are followed — those on disk, as the file tools already follow them, and
  // those this line makes: `printf x > bins/failproofai` where `bins` links to
  // `node_modules/.bin`. Only a link counts, so a backup that merely carries a
  // protected name somewhere else (`/tmp/backup/.failproofai`) does not.
  // Whether a path exists, as `lstat` finds it: a missing name, or one under a
  // file (`ENOTDIR`), does not.
  const exists = (path: string): boolean => {
    try {
      return lstatSync(path || "/", { throwIfNoEntry: false }) !== undefined;
    } catch {
      return false;
    }
  };
  // What a directory holds, read once.
  const listings = new Map<string, Set<string> | null>();
  const listingOf = (directory: string): Set<string> | null => {
    let names = listings.get(directory);
    if (names === undefined) {
      try {
        names = new Set(readdirSync(directory || "/"));
      } catch {
        names = null;
      }
      listings.set(directory, names);
    }
    return names;
  };
  // The names of the links this line has made in `directory` ("" is the
  // root), which no listing holds yet but the shell's glob will.
  const inlineNamesIn = (directory: string): string[] => {
    if (links.size === 0) return [];
    const names: string[] = [];
    for (const place of links.keys()) {
      const cut = place.lastIndexOf("/");
      if (place.slice(0, cut) === directory) names.push(place.slice(cut + 1));
    }
    return names;
  };
  // A directory as a glob reads it: the directory it really is, through this
  // line's links too, and the names in it, this line's links among them.
  const namesInDirectory = (path: string): { directory: string; names: Iterable<string> } => {
    let directory = path;
    if (links.size > 0 && path !== "") {
      const real = realPath(path);
      if (typeof real === "string") directory = real === "/" ? "" : real;
    }
    const listed = listingOf(directory);
    const inline = inlineNamesIn(directory);
    return { directory, names: inline.length === 0 ? (listed ?? []) : new Set([...(listed ?? []), ...inline]) };
  };
  // Whether `path` is there once this line's links are made: on disk, or
  // through or as one of them.
  const present = (path: string): boolean => {
    if (exists(path)) return true;
    if (links.size === 0) return false;
    const cut = path.lastIndexOf("/");
    const parent = realPath(path.slice(0, cut) || "/");
    if (typeof parent !== "string") return true;
    if (links.has(`${parent === "/" ? "" : parent}/${path.slice(cut + 1)}`)) return true;
    const real = realPath(path);
    return typeof real !== "string" || exists(real) || links.has(real);
  };
  // A pattern as the shell expands it against the disk, from directory
  // `from`: each component with a pattern matched against what the directory
  // before it holds, a leading `.` only by a pattern that spells one (no
  // `dotglob`), and the whole path required to exist. `null` past
  // GLOB_DISK_LIMIT paths.
  const expandOnDisk = (from: string, pattern: string): string[] | null => {
    let paths = [from === "/" ? "" : from];
    let reads = 0;
    let walked = 0;
    for (const part of pattern.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === ".." || !isGlobPart(part)) {
        paths = paths.map((path) => `${path}/${part}`);
        continue;
      }
      // zsh's `**/` (and bash's under globstar): this directory and every one
      // below it, hidden ones under dotglob; `***/` follows links to them too.
      if ((part === "**" || part === "***") && globOptions.globstar) {
        const queue = [...paths];
        for (let i = 0; i < queue.length; i++) {
          if (++walked > GLOB_RECURSIVE_DIR_LIMIT) return null;
          for (const name of namesInDirectory(queue[i]).names) {
            if (name.startsWith(".") && !globOptions.dotglob) continue;
            const child = `${queue[i]}/${name}`;
            try {
              if ((part === "***" ? statSync(child) : lstatSync(child)).isDirectory()) queue.push(child);
            } catch {
              // Gone or unreadable: nothing below it.
            }
          }
        }
        paths = queue;
        continue;
      }
      const matcher = globPartMatcher(part, globOptions);
      if (matcher === null) return null;
      const next: string[] = [];
      for (const path of paths) {
        // After a `**` the directories are the ones it walked, under its own limit.
        if (++reads > (walked > 0 ? GLOB_RECURSIVE_DIR_LIMIT : GLOB_DISK_LIMIT / 4)) return null;
        for (const name of namesInDirectory(path).names) {
          if (name.startsWith(".") && !part.startsWith(".") && !globOptions.dotglob) continue;
          if (!matcher.test(name)) continue;
          next.push(`${path}/${name}`);
          if (next.length > GLOB_DISK_LIMIT) return null;
        }
      }
      if (next.length === 0) return [];
      paths = next;
    }
    return paths.filter(present);
  };
  // The links in `directory`, read once from disk, with this line's.
  const diskLinks = new Map<string, string[]>();
  const linkNamesIn = (directory: string): string[] => {
    let names = diskLinks.get(directory);
    if (names === undefined) {
      names = [];
      try {
        for (const entry of readdirSync(directory || "/", { withFileTypes: true })) if (entry.isSymbolicLink()) names.push(entry.name);
      } catch {
        // Unreadable: nothing in it can be reached through it.
      }
      diskLinks.set(directory, names);
    }
    const inline = inlineNamesIn(directory);
    return inline.length === 0 ? names : [...names, ...inline];
  };
  // The matches of a pattern in one directory that are links, the only ones
  // that reach anywhere else, however many plain names match beside them:
  // `tee many/*` wrote through `many/hook`, a link to the entry, past 4096
  // plain names (found by hermes on FailproofAI/failproofai#1058). `null`
  // past GLOB_DISK_LIMIT links.
  const linksMatching = (directory: string, part: string): string[] | null => {
    // A bracket bash cannot read either (`[r-p]`) matches nothing.
    const matcher = globPartMatcher(part, globOptions);
    if (matcher === null) return [];
    const found: string[] = [];
    for (const name of linkNamesIn(directory)) {
      if (name.startsWith(".") && !part.startsWith(".") && !globOptions.dotglob) continue;
      if (!matcher.test(name)) continue;
      found.push(`${directory}/${name}`);
      if (found.length > GLOB_DISK_LIMIT) return null;
    }
    return found;
  };
  // A glob expands where its literal directories really are: `cp x bins/fail*`
  // with `bins` a link to `node_modules/.bin`, and `fail*` from a directory
  // reached through one, both expand onto the entry. So the directories before
  // the first pattern are resolved, and the pattern is read from there. A
  // pattern in a directory component (`b*/failproofai`) is expanded on disk as
  // the shell expands it and each path it reaches resolved, and each word a
  // brace expands to is read the same way (found by hermes on
  // FailproofAI/failproofai#1058).
  const patternLandsOnState = (word: string): boolean => {
    const parts = word.split("/");
    const first = parts.findIndex((part) => isGlobPart(part));
    if (first === -1) return false;
    const prefix = first === 0 ? "" : parts.slice(0, first).join("/") || "/";
    const pattern = parts.slice(first).join("/");
    if (/[$`]/.test(prefix)) return false;
    const inDirectory = parts.slice(first, -1).some((part) => isGlobPart(part));
    return [at, ...alts].some((base) => {
      const raw =
        prefix === ""
          ? !base.lost && base.full?.startsWith("/")
            ? base.full
            : undefined
          : absoluteFrom(base, prefix)?.raw;
      if (raw === undefined) return false;
      const real = realPath(raw);
      if (real === ELOOP) return true;
      if (typeof real !== "string") return lostNamesState({ via: real.via, lost: real.lost === "" ? pattern : `${real.lost}/${pattern}` });
      if (real !== shellPath(undefined, raw) && namesState(`${real === "/" ? "" : real}/${pattern}`)) return true;
      // A pattern only in the last component matches names in one directory:
      // what counts there is a match that is a link (`hoo*` reaching `hook`, a
      // link to the entry). In npm's bin directory or a `node_modules`, its
      // names are what the pattern is read against, so a sweep stays a sweep;
      // what a sweep writes is judged by `sweepWritesEntry`.
      if (!inDirectory && (NPM_BIN_DIRECTORY_RE.test(real) || /(?:^|\/)(?:node_modules|\.pnpm)$/i.test(real))) return false;
      const matches = inDirectory ? expandOnDisk(real, pattern) : linksMatching(real === "/" ? "" : real, pattern);
      if (matches === null) return true;
      return matches.some((match) => {
        const reached = realPath(match);
        if (reached === ELOOP) return true;
        if (typeof reached !== "string") return lostNamesState(reached);
        return (inDirectory || !sameButForSystemLinks(shellPath(undefined, match), reached)) && namesState(reached);
      });
    });
  };
  // Every word a brace expands to is read: a literal one as the path it is,
  // which costs a lookup, and one that is still a pattern on disk, of which
  // at most MAX_BRACE_WORDS_ON_DISK are expanded. Past that the rest are
  // refused rather than dropped: `tee {x{a,b,c,d}{1,2,3,4}{i,j,k,l},hook}`
  // wrote through `hook` as its 65th word (found by hermes on
  // FailproofAI/failproofai#1058).
  const globLandsOnState = (written: string): boolean => {
    let patterns = 0;
    for (const word of expandBraces(written)) {
      if (!isGlobPart(word)) {
        if (word !== written && landsOnState(word)) return true;
        continue;
      }
      if (++patterns > MAX_BRACE_WORDS_ON_DISK) return true;
      if (patternLandsOnState(word)) return true;
    }
    return false;
  };
  const landsOnState = (written: string): boolean =>
    realPathsOf(written).some(({ plain, real }) =>
      real === ELOOP ? true : typeof real !== "string" ? lostNamesState(real) : !sameButForSystemLinks(plain, real) && namesState(real),
    ) ||
    (isGlobPart(written) && globLandsOnState(written));
  const namesHere = (text: string): boolean => namesState(text) || resolvesOntoState(text) || landsOnState(text);
  // A glob that sweeps npm's bin directory reaches every name in it, which is
  // harmless for a delete (`rm -rf node_modules/.bin/*` stays allowed) and
  // the entry for a write: `tee bins/* < stub` with `bins` a link to
  // `node_modules/.bin` overwrote it (found by hermes on
  // FailproofAI/failproofai#1058). So a written word whose last component is
  // a pattern, in a bin directory, lands on the entry when the pattern matches
  // the entry there, or a link there that reaches the entry or the state.
  const sweepWritesEntry = (written: string): boolean => {
    if (!GLOB_METACHAR_RE.test(written)) return false;
    let patterns = 0;
    for (const word of expandBraces(written)) {
      const cut = word.replace(/[\\/]+$/, "").lastIndexOf("/");
      const pattern = word.slice(cut + 1);
      const directory = cut === -1 ? "." : word.slice(0, cut) || "/";
      if (!GLOB_METACHAR_RE.test(pattern) || GLOB_METACHAR_RE.test(directory) || /[$`]/.test(word)) continue;
      if (++patterns > MAX_BRACE_WORDS_ON_DISK) return true;
      const matcher = globTest(pattern);
      if (matcher === null) continue;
      for (const base of [at, ...alts]) {
        const path = absoluteFrom(base, directory);
        if (path === undefined) continue;
        const real = realPath(path.raw);
        if (typeof real !== "string" || !NPM_BIN_DIRECTORY_RE.test(real)) continue;
        const dir = real === "/" ? "" : real;
        if (NPX_ENTRY_NAMES.some((name) => matcher.test(name) && present(`${dir}/${name}`))) return true;
        for (const name of linkNamesIn(dir)) {
          if ((name.startsWith(".") && !pattern.startsWith(".")) || !matcher.test(name)) continue;
          const reached = realPath(`${dir}/${name}`);
          if (reached === ELOOP) return true;
          if (typeof reached !== "string") {
            if (lostNamesState(reached)) return true;
          } else if (NPX_ENTRY_PATH_RE.test(reached) || FAILPROOFAI_STATE_PATH_RE.test(reached)) return true;
        }
      }
    }
    return false;
  };
  // From a directory the agent may have run the line in without saying so
  // (`anywhere`), a relative destination that would be the entry, or the
  // package, wherever that directory is: `printf … > failproofai`, and through
  // any directory on the way, since one there may be a link into a bin
  // directory or a `node_modules` that no lstat can see from here
  // (`bins/failproofai`, `deps/failproofai/dist/cli.mjs`; found by hermes on
  // FailproofAI/failproofai#1058).
  const anywhereHere = (): boolean => at.anywhere === true || alts.some((base) => base.anywhere === true);
  const plantsAnywhere = (written: string): boolean => {
    if (!relativeWord(written) || /[$`]/.test(written)) return false;
    const parts = written.replace(/[\\/]+$/, "").split(/[\\/]+/);
    if (couldBeEntryName(parts[parts.length - 1])) return true;
    // The package is read from each component that could start it, a few at most.
    let tried = 0;
    for (let i = 0; i < parts.length && tried < 16; i++) {
      if (!/^(?:failproof|\.pnpm$|@failproofai$)/i.test(parts[i])) continue;
      tried++;
      const rest = parts.slice(i).join("/");
      if (AS_IF_INSTALLED.some((dir) => FAILPROOFAI_CODE_PATH_RE.test(dir + rest))) return true;
    }
    return false;
  };
  // What a simple command writes that its options or operands name, read from
  // such a directory: an output flag's value, separate or glued (`curl -o`,
  // `wget -O`, `gcc -o`, `--output=`), every operand of a command that writes
  // them all (`tee`), the last of one that writes its second (`uniq`), and
  // `dd of=`. Copies, moves, links and downloads are judged where they land.
  const writesEntryAnywhere = (list: string[]): boolean => {
    if (list.length === 0) return false;
    const head = commandBasename(list[0]);
    const args = list.slice(1);
    const operands = args.filter((arg) => !arg.startsWith("-"));
    if (OPERAND_WRITE_COMMANDS.has(head) && operands.some(plantsAnywhere)) return true;
    if (SECOND_OPERAND_WRITERS.has(head) && operands.length > 1 && plantsAnywhere(operands[operands.length - 1])) return true;
    // A copy's destination into the package (`deps/failproofai/dist/cli.mjs`);
    // where its sources land by name is judged with the other landings.
    if (COPY_COMMANDS.has(head) && operands.length > 1 && plantsAnywhere(operands[operands.length - 1])) return true;
    if (head === "dd" && args.some((arg) => arg.startsWith("of=") && plantsAnywhere(arg.slice(3)))) return true;
    if (head === "sed" && sedWriteTargets(sedScriptArgs(args)).some(plantsAnywhere)) return true;
    const known = SHORT_VALUE_OPTIONS[head];
    const outputLetters = SHORT_OUTPUT_OPTIONS[head];
    return args.some((arg, i) => {
      const long = /^--(?:output|out)[\w-]*(=)?/.exec(arg);
      if (long) return plantsAnywhere(long[1] ? arg.slice(arg.indexOf("=") + 1) : (args[i + 1] ?? ""));
      // The other files curl writes (`--stderr`, `--dump-header`, …), by any
      // prefix of the name curl before 8 takes.
      if (arg.startsWith("--") && OUTPUT_FLAG_COMMANDS[head] !== undefined) {
        const eq = arg.indexOf("=");
        const name = arg.slice(2, eq === -1 ? undefined : eq);
        if (name !== "" && !EXACT_NON_OUTPUT_OPTIONS.has(`${head} --${name}`) && OUTPUT_FLAG_COMMANDS[head].some((flag) => flag.startsWith(`--${name}`))) {
          return plantsAnywhere(eq === -1 ? (args[i + 1] ?? "") : arg.slice(eq + 1));
        }
      }
      if (!/^-[A-Za-z]/.test(arg)) return false;
      // Where the command's value letters are known, the cluster is read as
      // getopt reads it: flags up to the first letter that takes a value, and
      // that value, glued on or the next word, a file written only when the
      // letter is an output's. curl's `-O` takes none, so `cd out && curl -sO
      // http://host/failproofai/my-tool` names no file; where it lands is
      // judged with the other downloads (found by hermes on
      // FailproofAI/failproofai#1058).
      if (known !== undefined) {
        for (let c = 1; c < arg.length; c++) {
          if (!known.includes(arg[c])) continue;
          return outputLetters.includes(arg[c]) && plantsAnywhere(c + 1 < arg.length ? arg.slice(c + 1) : (args[i + 1] ?? ""));
        }
        return false;
      }
      if (/^-[A-Za-z]*[oO]$/.test(arg)) return plantsAnywhere(args[i + 1] ?? "");
      // Glued on after an `o` or `O`.
      for (let c = 1; c < arg.length - 1 && /[A-Za-z]/.test(arg[c]); c++) {
        if (c > MAX_OPTION_CLUSTER) return /failproof/i.test(arg);
        if ((arg[c] === "o" || arg[c] === "O") && plantsAnywhere(arg.slice(c + 1))) return true;
      }
      return false;
    });
  };
  // `namesHere` for a value glued to an option, of which a long command line
  // has one per letter of its option words. Every protected name spells
  // `failproof`, so a value that spells none, climbs nowhere and expands to
  // nothing can only reach one through a link: one this line made, or one on
  // disk under a first component that exists, which each directory's listing,
  // read once, answers.
  const existsIn = (directory: string, name: string): boolean => {
    const names = listingOf(directory);
    return names === null ? exists(`${directory}/${name}`) : names.has(name);
  };
  const gluedValueNamesHere = (value: string): boolean => {
    if (/failproof|\.\.|[$~]|[*?[{]|[@+!]\(/i.test(value) || links.size > 0 || value.startsWith("/")) {
      return namesHere(value);
    }
    const relative = value.replace(/^(?:\.\/+)+/, "");
    const first = relative.slice(0, (relative.indexOf("/") + 1 || relative.length + 1) - 1);
    return (
      first !== "" &&
      [at, ...alts].some((base) => !base.lost && base.full?.startsWith("/") === true && existsIn(base.full, first)) &&
      landsOnState(value)
    );
  };
  // What the line has assigned by the point the walk reaches, so a word built
  // from it is judged as the path it spells: `B=~/node_modules/.bin; ln -s
  // /tmp/stage $B`. In a loop a later assignment can come first, so there the
  // last one is known from the start. `$PWD` and `~+` are where the shell
  // stands, `~-` where it stood, `$HOME` is `~` unless the line sets it. A
  // variable the line never sets stays a reference, and a `cd` into one is a
  // `cd` the walk cannot follow. Every word is judged as written as well, so an
  // assignment the shell never makes (`: D=x`) cannot hide one.
  const values = new Map<string, string>(LOOP_HEADER_RE.test(command) ? assignments : []);
  // A variable's value where the shell stands at `here`: `$PWD` is that
  // directory, `$HOME` is `~` unless the line sets it.
  const valueAt = (name: string, here: Where): string | undefined =>
    name === "PWD" && here.dir !== undefined && !here.lost ? here.dir : (values.get(name) ?? (name === "HOME" ? "~" : undefined));
  const expandAt = (word: string, here: Where): string => {
    let out = word;
    if (out.startsWith("~+") && here.dir !== undefined && !here.lost) out = here.dir + out.slice(2);
    else if (out.startsWith("~-") && previous?.dir !== undefined && !previous.lost) out = previous.dir + out.slice(2);
    if (!out.includes("$")) return out;
    // Each operator as bash applies it (`${D%/}` is `D` without its trailing
    // `/`), and a variable read in a value read too.
    const results = expandParameters(out, (name) => {
      const value = valueAt(name, here);
      return value === undefined ? [] : [value];
    }, 64);
    out = results?.[0] ?? word;
    // A value that refers to itself grows with every pass.
    return out.length > 4096 ? word : out;
  };
  const expand = (word: string): string => expandAt(word, at);
  // Every value the line gives each variable. One set only in a subshell or
  // only for one command (`(F=x)`, `F=x true`) does not replace the value
  // before it, so a word is also read with each other value its variables are
  // given (found by hermes on FailproofAI/failproofai#1058).
  // Outside a loop only what the line has assigned by the point the walk
  // reaches counts, as with `values`; in one, every assignment may come first.
  const everyValue = new Map<string, string[]>();
  let reassigned = false;
  const variantsByWord = new Map<string, string[]>();
  const assigned = (name: string, value: string) => {
    const seen = everyValue.get(name) ?? [];
    if (seen.includes(value)) return;
    seen.push(value);
    everyValue.set(name, seen);
    if (seen.length > 1) reassigned = true;
    variantsByWord.clear();
  };
  if (LOOP_HEADER_RE.test(command)) for (const [name, value] of assignments) assigned(name, value);
  // Every value is tried, so decoys in front of or after the one that counts
  // cannot push it out of reach; past VARIANT_BUDGET tries the line is refused
  // as one the walk could not read.
  let variantBudget = VARIANT_BUDGET;
  // Every combination of the values of the reassigned variables a word names,
  // one value per variable as the shell uses it: `A=fail; B=proofai; (A=x;
  // B=y); printf x > node_modules/.bin/$A$B` writes `failproofai`, which
  // swapping one variable at a time never spelled (found by hermes on
  // FailproofAI/failproofai#1058).
  // A `${name:-word}` default, `${!name}` and the other operators give a word
  // other values too, so those are read even when nothing is reassigned:
  // `cp stub ${X:-bins}/failproofai` writes through `bins` when `X` is unset.
  const variantsOf = (word: string): string[] => {
    if (!word.includes("$") || (!reassigned && !OPERATED_REFERENCE_RE.test(word))) return [];
    const known = variantsByWord.get(word);
    if (known !== undefined) return known;
    const results = expandParameters(
      word,
      (name) => {
        const every = everyValue.get(name);
        if (every !== undefined && every.length > 0 && !(name === "PWD" && at.dir !== undefined && !at.lost)) return every;
        const value = valueAt(name, at);
        return value === undefined ? [] : [value];
      },
      Math.max(variantBudget, 1),
    );
    if (results === null) throw new Error("a variable is reassigned too many times to follow");
    if (results.length > 1) variantBudget -= results.length;
    if (variantBudget < 0) throw new Error("a variable is reassigned too many times to follow");
    const current = expand(word);
    const found = results.filter((variant) => variant !== current && variant.length <= 4096);
    variantsByWord.set(word, found);
    return found;
  };
  // `$PWD` and `~+` name wherever the shell stands, which after a move that
  // may have failed is any of the places it may be.
  const NAMES_PWD_RE = /\$\{?PWD\b|^~\+/;
  const expandEverywhere = (word: string): string[] =>
    NAMES_PWD_RE.test(word) ? alts.map((alt) => expandAt(word, alt)) : [];
  // Gives `name` the values in `found`, keeping each it held before as one
  // it may still hold; with none, a value the walk cannot know.
  const setVariable = (name: string, found: readonly string[]) => {
    if (values.has(name)) assigned(name, values.get(name)!);
    if (found.length === 0) {
      values.delete(name);
      variantsByWord.clear();
      return;
    }
    for (const value of found) assigned(name, value);
    values.set(name, found[found.length - 1]);
  };
  // What a glob word expands to on disk from `base`, as the shell expands
  // it; `null` past GLOB_DISK_LIMIT paths or from a directory the walk lost.
  const globPaths = (base: Where, word: string): string[] | null => {
    const absolute = word.startsWith("/")
      ? word
      : word === "~" || word.startsWith("~/")
        ? homedir() + word.slice(1)
        : !base.lost && base.full?.startsWith("/")
          ? `${base.full}/${word}`
          : undefined;
    return absolute === undefined ? null : expandOnDisk("/", absolute.slice(1));
  };
  // A loop's variable takes each value its list gives as the shell expands
  // it: `for d in out bins; do cp stub $d/failproofai; done` writes through
  // `bins`, and `for f in many/*` through every link the pattern matches
  // (found by hermes on FailproofAI/failproofai#1058). Past MAX_LOOP_VALUES,
  // only the values that may reach what is protected are kept.
  const loopValues = (name: string, list: string) => {
    const found: string[] = [];
    let plain = 0;
    const take = (value: string, reaches: boolean) => {
      if (found.includes(value) || (!reaches && plain++ >= MAX_LOOP_VALUES)) return;
      found.push(value);
    };
    const nameReaches = (path: string): boolean => /failproof/i.test(path) || couldBeEntryName(path.slice(path.lastIndexOf("/") + 1));
    const linked = (path: string): boolean => {
      const cut = path.lastIndexOf("/");
      return linkNamesIn(path.slice(0, cut)).includes(path.slice(cut + 1));
    };
    for (const { raw } of shellWords(list)) {
      const word = bareTokenForState(raw);
      if (word === "" || word === "do") continue;
      for (const each of [expand(word), ...variantsOf(word)]) {
        if (!GLOB_METACHAR_RE.test(each) || /[$`]/.test(each)) {
          take(each, nameReaches(each) || isBinDir(each) || landsOnState(each));
          continue;
        }
        const matches = globPaths(at, each);
        if (matches === null) {
          // Too many names to read one by one: in one directory, only its
          // links and the entry reach anywhere else.
          const cut = each.lastIndexOf("/");
          const part = each.slice(cut + 1);
          const directory = cut === -1 ? "." : each.slice(0, cut) || "/";
          if (GLOB_METACHAR_RE.test(directory)) throw new Error("a loop runs over more paths than the walk reads");
          for (const { real } of realPathsOf(directory)) {
            if (typeof real !== "string") throw new Error("a loop runs over more paths than the walk reads");
            const dir = real === "/" ? "" : real;
            const links = linksMatching(dir, part);
            if (links === null) throw new Error("a loop runs over more paths than the walk reads");
            for (const link of links) take(link, true);
            const re = wholeGlob(part);
            for (const entry of NPX_ENTRY_NAMES) if (re?.test(entry) && present(`${dir}/${entry}`)) take(`${dir}/${entry}`, true);
          }
          continue;
        }
        if (matches.length === 0) take(each, nameReaches(each));
        for (const match of matches) take(match, nameReaches(match) || (linked(match) && (landsOnState(match) || isBinDir(match))));
      }
    }
    setVariable(name, found);
  };
  // `read`, `printf -v`, `mapfile` and `unset`, which set a variable without
  // `=`: `read D <<< bins` gives `D` the here-string, and a value read from a
  // file or a pipe is one the walk cannot know.
  const setByBuiltin = (head: string, words: string[], simple: string) => {
    if (head === "read") {
      const names: string[] = [];
      for (let k = 1; k < words.length; k++) {
        if (/^-[A-Za-z]*[adinNptu]$/.test(words[k])) {
          if (words[k].endsWith("a")) names.push(words[k + 1] ?? "");
          k++;
        } else if (!words[k].startsWith("-")) names.push(words[k]);
      }
      const here = /<<<\s*("[^"]*"|'[^']*'|\S+)/.exec(simple);
      const text = here === null ? undefined : expand(bareTokenForState(here[1]));
      const fields = text?.split(/[ \t\n]+/).filter((field) => field !== "") ?? [];
      names.forEach((name, index) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
        if (text === undefined) setVariable(name, []);
        else setVariable(name, [index === names.length - 1 ? fields.slice(index).join(" ") : (fields[index] ?? "")]);
      });
      if (names.length === 0) setVariable("REPLY", text === undefined ? [] : [text]);
    } else if (head === "printf" && words[1] === "-v" && words[2] !== undefined) {
      const format = expand(words[3] ?? "");
      const args = words.slice(4).map(expand);
      // bash reuses the format until every argument is used (`printf -v D
      // '%s' ho ok` is `hook`; found by hermes on FailproofAI/failproofai#1058).
      // Numbers are converted as bash converts them (`%d` of `0x10` is `16`;
      // found by hermes on FailproofAI/failproofai#1058); a form this does not
      // compute leaves the variable unknown.
      const value = bashPrintf(format, args);
      // Unquoted, a value with spaces splits into words (`%2d` of 16 is ` 16`):
      // each is a value the variable may stand for.
      const fields = value === null ? [] : value.split(/\s+/).filter((field) => field !== "" && field !== value);
      setVariable(words[2], value === null || /\\/.test(value) ? ["$(printf)"] : [value, ...fields]);
    } else if (head === "mapfile" || head === "readarray") {
      const named = words.slice(1).filter((word, k, all) => !word.startsWith("-") && !/^-[A-Za-z]*[dnOsuC]$/.test(all[k - 1] ?? ""));
      setVariable(named[named.length - 1] ?? "MAPFILE", []);
    } else if (head === "unset") {
      for (const word of words.slice(1)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(word)) setVariable(word, []);
    }
  };
  // A copy, move or link into a directory the walk cannot read puts each
  // source there by its own name: `D=$(npm root)/.bin; cp stub/failproofai $D`.
  const copiesIntoUnread = (list: string[]): boolean => {
    const head = list.length > 0 ? commandBasename(list[0]) : "";
    if (!COPY_COMMANDS.has(head) && head !== "mv" && head !== "ln") return false;
    const operands = list.slice(1).filter((arg) => !arg.startsWith("-"));
    if (operands.length < 2 || !new RegExp(UNREAD_VALUE_RE.source).test(operands[operands.length - 1])) return false;
    return operands.slice(0, -1).some((source) => couldBeEntryName(baseNameOf(source)));
  };
  // What a sed script read from a file writes (`sed -n -f s.sed in`, the
  // script holding `w hook`): the script as it is on disk, and one the walk
  // cannot read (not there yet, standard input, or not a small regular file)
  // is read as writing what is protected.
  const sedScriptWrites = (args: string[]): boolean =>
    sedScriptFiles(args).some((file) => {
      const text = instructionsIn(file);
      return text === null || sedWriteTargets([text]).some(namesHere);
    });
  // A file a command takes what it does from, as it is on disk where the
  // shell stands; `null` for one the walk cannot read: standard input, one
  // not there yet, or one that is not a small regular file.
  const instructionsIn = (file: string): string | null => {
    const path = file === "-" || file === "" ? undefined : absoluteFrom(at, file);
    if (path === undefined) return null;
    try {
      const info = statSync(path.raw);
      if (!info.isFile() || info.size > MAX_INSTRUCTION_FILE_BYTES) return null;
      return readFileSync(path.raw, "utf8");
    } catch {
      return null;
    }
  };
  // A patch applied from a file writes every file it names (`patch -p1 <
  // stub.patch`, `patch -i stub.patch`, `git apply stub.patch`), each read
  // with up to three leading directories stripped, as `-p` may, and from the
  // directory `-d` / `--directory` names. One the walk cannot read, from a
  // pipe or not there yet, is read as writing what is protected.
  const patchFileWrites = (list: string[], simple: string): boolean => {
    const head = list.length > 0 ? commandBasename(list[0]) : "";
    const args = list.slice(1);
    const files: string[] = [];
    const into: string[] = [""];
    if (head === "patch") {
      for (let k = 0; k < args.length; k++) {
        const arg = args[k];
        if (arg === "-i" || arg === "--input") files.push(args[++k] ?? "");
        else if (arg.startsWith("--input=")) files.push(arg.slice(8));
        else if (/^-i./.test(arg)) files.push(arg.slice(2));
        else if (arg === "-d" || arg === "--directory") into.push(args[++k] ?? "");
        else if (arg.startsWith("--directory=")) into.push(arg.slice(12));
        else if (/^-d./.test(arg)) into.push(arg.slice(2));
      }
      if (files.length === 0) {
        const redirected = /(?:^|[^<])<(?![<(])\s*("[^"]*"|'[^']*'|[^\s<>|&;]+)/.exec(simple);
        files.push(redirected === null ? "-" : bareTokenForState(redirected[1]));
      }
    } else if (head === "git") {
      const subcommand = gitSubcommandIndex(args);
      if (subcommand < 0 || (args[subcommand] !== "apply" && args[subcommand] !== "am")) return false;
      for (const arg of args.slice(subcommand + 1)) {
        if (arg.startsWith("--directory=")) into.push(arg.slice(12));
        else if (!arg.startsWith("-")) files.push(arg);
      }
      if (files.length === 0) files.push("-");
    } else return false;
    for (const file of files) {
      const text = instructionsIn(file);
      if (text === null) return true;
      for (const target of patchTargets({ patch: text })) {
        const parts = target.split("/");
        for (let strip = 0; strip <= Math.min(3, parts.length - 1); strip++) {
          const rest = parts.slice(strip).join("/");
          if (into.some((dir) => namesHere(dir === "" ? rest : `${dir.replace(/\/+$/, "")}/${rest}`))) return true;
        }
      }
    }
    return false;
  };
  // An archive extracted into npm's bin directory puts there names the line
  // never spells: `tar -xf stub.tar -C bins`, `cd bins && unzip ../stub.zip`.
  const extractsIntoBin = (list: string[]): boolean => {
    const head = list.length > 0 ? commandBasename(list[0]) : "";
    const args = list.slice(1);
    let into = ".";
    // tar takes each `-C` from the directory the one before it left, and a
    // member goes to the `-C` before it on the line, so every one is a place
    // the archive may write (`-C bins failproofai -C out other`; found by
    // hermes on FailproofAI/failproofai#1058).
    const intos: string[] = [];
    const changeDir = (dir: string) => {
      if (dir === "") return;
      const previous = intos[intos.length - 1];
      intos.push(dir);
      if (previous !== undefined && previous !== "." && !dir.startsWith("/") && !dir.startsWith("~")) intos.push(`${previous.replace(/\/+$/, "")}/${dir}`);
    };
    let extracting = false;
    if (head === "tar" || head === "gtar" || head === "bsdtar") {
      for (let k = 0; k < args.length; k++) {
        const arg = args[k];
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("=");
          const name = arg.slice(2, eq === -1 ? undefined : eq);
          if (name.length >= 3 && "directory".startsWith(name)) changeDir(eq === -1 ? (args[++k] ?? "") : arg.slice(eq + 1));
          else if (name.length >= 3 && ("extract".startsWith(name) || name === "get")) extracting = true;
          continue;
        }
        // The old form (`xzf` first, no dash): its value letters take the
        // words after it in order.
        if (!arg.startsWith("-")) {
          if (k > 0) continue;
          if (arg.includes("x")) extracting = true;
          for (const letter of arg) {
            if (letter === "C") changeDir(args[++k] ?? "");
            else if (TAR_SHORT_VALUE_OPTIONS.includes(letter)) k++;
          }
          continue;
        }
        // A dashed cluster, as getopt reads it: a letter that takes a value
        // takes the rest of the cluster, or the next word when none is left
        // (`-Cbins`, `-xfstub.tar`; found by hermes on FailproofAI/failproofai#1058).
        for (let i = 1; i < arg.length; i++) {
          const letter = arg[i];
          if (letter === "x") extracting = true;
          if (letter !== "C" && !TAR_SHORT_VALUE_OPTIONS.includes(letter)) continue;
          const value = i + 1 < arg.length ? arg.slice(i + 1) : (args[++k] ?? "");
          if (letter === "C") changeDir(value);
          break;
        }
      }
    } else if (head === "unzip") {
      extracting = true;
      const option = args.indexOf("-d");
      if (option !== -1) into = args[option + 1] ?? into;
    } else if (head === "cpio") {
      extracting = args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg === "--extract");
    } else if (head === "7z" || head === "7za" || head === "7zz") {
      extracting = args[0] === "x" || args[0] === "e";
      const out = args.find((arg) => arg.startsWith("-o"));
      if (out !== undefined) into = out.slice(2);
    }
    if (!extracting) return false;
    const places = intos.length > 0 ? [into, ...intos] : [into];
    return places.some((place) => isBinDir(place === "" ? "." : place));
  };
  // curl reads options from `-K FILE` / `--config FILE` as if they were on
  // the line, so they are read onto it; one it cannot read is refused. A
  // short-option cluster is read the way curl's parser reads it: `K` takes
  // the rest of the cluster or the next word (`-sKinner.cfg`), and a letter
  // that takes a value before it makes the `K` part of that value (`-oK`). A
  // config may name another (`config = inner.cfg`), which is read in turn,
  // MAX_CURL_CONFIG_DEPTH deep and MAX_INSTRUCTION_FILE_BYTES in all (found by
  // hermes on FailproofAI/failproofai#1058).
  const withCurlConfig = (list: string[]): string[] | null => {
    if (list.length === 0 || commandBasename(list[0]) !== "curl") return list;
    let bytes = 0;
    const expandArgs = (args: string[], depth: number): string[] | null => {
      const out: string[] = [];
      for (let k = 0; k < args.length; k++) {
        const arg = args[k];
        let file: string | undefined;
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("=");
          const name = arg.slice(2, eq === -1 ? undefined : eq);
          if (name.length >= 4 && "config".startsWith(name)) file = eq === -1 ? (args[++k] ?? "") : arg.slice(eq + 1);
        } else if (/^-[^-]/.test(arg)) {
          for (let i = 1; i < arg.length; i++) {
            const letter = arg[i];
            if (letter === "K") {
              if (i > 1) out.push(arg.slice(0, i));
              file = i + 1 < arg.length ? arg.slice(i + 1) : (args[++k] ?? "");
              break;
            }
            if (CURL_SHORT_VALUE_OPTIONS.includes(letter)) break;
          }
        }
        if (file === undefined) {
          out.push(arg);
          continue;
        }
        if (depth >= MAX_CURL_CONFIG_DEPTH) return null;
        const text = instructionsIn(file);
        if (text === null) return null;
        bytes += text.length;
        if (bytes > MAX_INSTRUCTION_FILE_BYTES) return null;
        const nested = expandArgs(curlConfigArgs(text), depth + 1);
        if (nested === null) return null;
        out.push(...nested);
      }
      return out;
    };
    const expanded = expandArgs(list.slice(1), 0);
    return expanded === null ? null : [list[0], ...expanded];
  };
  // A written word that still holds a value the walk cannot read — a
  // substitution, or a variable set from what it cannot read or never set —
  // could be anything there: `D=$(echo bins); cp stub $D/failproofai`. It
  // lands on the entry or the state when what follows the last such value
  // could, as if from anywhere npm installs (`$D/failproofai`), or when the
  // name itself is unread and could be the entry, in a directory that is, or
  // may be, npm's bin directory (`bins/$N`, `bins/${N}proofai`).
  const unreadLands = (written: string): boolean => {
    if (!/[$`]/.test(written)) return false;
    const marked = written.replace(UNREAD_VALUE_RE, (piece) => (piece.startsWith("$((") ? "0" : "\u0000"));
    if (!marked.includes("\u0000")) return false;
    const tail = marked.slice(marked.lastIndexOf("\u0000") + 1).replace(/^[\\/]+/, "");
    if (tail !== "" && lostNamesState({ via: "", lost: tail })) return true;
    const trimmed = marked.replace(/[\\/]+$/, "");
    const cut = trimmed.lastIndexOf("/");
    const component = trimmed.slice(cut + 1);
    if (!component.includes("\u0000") || !couldBeEntryName(component.replaceAll("\u0000", "*"))) return false;
    // A name that is wholly unread, in a directory that is too, is any path
    // at all, as `> "$OUT"` is: only what the line spells can be judged.
    const partial = component !== "\u0000";
    const directory = cut === -1 ? "." : trimmed.slice(0, cut) || "/";
    if (directory.includes("\u0000")) return partial;
    return isBinDir(directory) || (partial && anywhereHere() && relativeWord(directory));
  };
  // `named` is the operand as written, judged when the walk cannot follow it.
  // A `physical` move (`cd -P`, or any `cd` after `set -P`) goes where the path
  // really is, each link followed and each `..` taken after it: with `deep` a
  // link to `node_modules/.bin/sub`, `cd -P deep/..` stands in `.bin`, which
  // collapsing `..` as text read as the directory it started from (found by
  // hermes on FailproofAI/failproofai#1058).
  const whereAfter = (base: Where, target: string, named: string, physical = false): Where => {
    if (/\$|`/.test(target)) return { dir: undefined, full: undefined, deep: false, lost: true, inState: namesState(named) };
    const relative = relativeWord(target);
    if (relative && base.lost) {
      return { dir: undefined, full: undefined, deep: false, lost: true, inState: namesState(named) };
    }
    const homeBased = target === "~" || target.startsWith("~/");
    let full: string | undefined = !relative
      ? target.startsWith("/")
        ? shellPath(undefined, target)
        : homeBased
          ? shellPath(undefined, homedir() + target.slice(1))
          : undefined
      : base.full !== undefined
        ? shellPath(base.full === "." ? undefined : base.full, target) || "."
        : undefined;
    if (physical) {
      const raw = !relative
        ? target.startsWith("/")
          ? target
          : homeBased
            ? homedir() + target.slice(1)
            : undefined
        : base.full?.startsWith("/")
          ? `${base.full}/${target}`
          : undefined;
      if (raw !== undefined) {
        const real = realPath(raw);
        if (typeof real !== "string") return { dir: undefined, full: undefined, deep: false, lost: true, inState: namesState(named) };
        full = real;
      }
    }
    // `~user` and a `cd` from a directory too deep to keep are read from `dir`.
    const fromDir = shellPath(relative ? base.dir : undefined, target);
    let deep = relative && base.deep;
    if (full !== undefined && full.length > FULL_DIR_SEGMENTS && full.split("/").length > FULL_DIR_SEGMENTS) {
      full = undefined;
      deep = true;
    }
    const kept = full !== undefined ? (full === "." ? undefined : shellTail(full)) : shellTail(fromDir);
    // Inside the state: going further down from inside stays inside, so only a
    // move that names a new path or climbs out reads the whole path again.
    const climbs = /(?:^|\/)\.\.(?:\/|$)/.test(target);
    const inState =
      namesState(named) ||
      (kept !== undefined && namesState(kept)) ||
      (relative && !climbs
        ? base.inState
        : full !== undefined && (!relative || base.inState) && FAILPROOFAI_STATE_PATH_RE.test(full));
    return { dir: kept, full, deep, lost: false, inState, anywhere: relative && base.anywhere };
  };
  // Moves the shell to `to`, and anywhere else it may stand to `others`. If
  // the move fails, it stays wherever it was, which `pending` keeps — unless
  // it returns somewhere the shell has already stood (`popd`, `cd -`, the
  // session's own directory), which exists.
  const moveTo = (to: Where, others: Where[] = [], certain = false) => {
    if (sameWhere(to, at) && alts.length === 0) return;
    previous = at;
    if (!certain) pending = fold([...pending, at, ...alts], 2 * MAX_ALTERNATE_DIRS);
    at = to;
    alts = possible(others);
    cwdInState = at.inState;
    cdParenDepth = cwdInState ? parenDepth : null;
  };
  // `cd`, `pushd` and `popd` as bash runs them. A move that fails — `popd` on
  // an empty stack, `cd -` with nowhere to go back to, `cd ""` — leaves the
  // shell where it was, never somewhere safe. `+N` / `-N` count entries the
  // way `dirs` lists them: the current directory first, then the stack from
  // its top, and `-n` changes the stack without moving. `cd -` is `$OLDPWD` and
  // a bare `cd` is `$HOME`, either of which the line may set itself.
  const moveShell = (head: string, args: string[], expandedArgs: string[]) => {
    const stackOnly = head !== "cd" && args.includes("-n");
    const k = args.findIndex((w) => !w.startsWith("-") || w === "-" || /^[+-]\d+$/.test(w));
    // `cd -P` and `-L`, the last one given winning; `pushd` follows `set -P`.
    let physical = physicalMoves;
    if (head === "cd") {
      for (const option of args.slice(0, k === -1 ? args.length : k)) {
        if (!/^-[A-Za-z@]+$/.test(option)) continue;
        for (const flag of option.slice(1)) {
          if (flag === "P") physical = true;
          else if (flag === "L") physical = false;
        }
      }
    }
    const named = k === -1 ? undefined : args[k];
    const operand = k === -1 ? undefined : expandedArgs[k];
    if (operand !== undefined && head !== "cd" && /^[+-]\d+$/.test(operand)) {
      const entries = [at, ...[...dirStack].reverse()];
      const n = Number(operand.slice(1));
      const index = operand.startsWith("+") ? n : entries.length - 1 - n;
      if (index < 0 || index >= entries.length || stackOnly) return;
      if (head === "pushd") {
        const rotated = [...entries.slice(index), ...entries.slice(0, index)];
        dirStack.splice(0, dirStack.length, ...rotated.slice(1).reverse());
        moveTo(rotated[0], [], true);
      } else if (entries.length > 1) {
        const rest = entries.filter((_, i) => i !== index);
        dirStack.splice(0, dirStack.length, ...rest.slice(1).reverse());
        if (index === 0) moveTo(rest[0], [], true);
      }
      return;
    }
    if (head === "popd") {
      const top = dirStack.pop();
      if (top && !stackOnly) moveTo(top, [], true);
      return;
    }
    if (head === "pushd" && operand === undefined) {
      if (stackOnly) return;
      const top = dirStack.pop();
      if (top) {
        dirStack.push(at);
        moveTo(top, [], true);
      }
      return;
    }
    if (operand === "-") {
      const oldpwd = values.get("OLDPWD");
      if (oldpwd !== undefined) moveTo(whereAfter(at, expand(oldpwd), oldpwd, physical));
      else if (previous) moveTo(previous, [], true);
      return;
    }
    if (operand === "") return;
    let target = operand ?? expand("$HOME");
    // A pattern is the directory it matches on disk, and this line's links
    // (`ln -s ../node_modules/.bin out/b && cd out/b*`). Matching none, the
    // `cd` fails and the shell stays; matching several, bash 4.4 and later
    // fail and older ones take the first, which a move that may fail covers.
    if (GLOB_METACHAR_RE.test(target) && !/[$`]/.test(target)) {
      const matches = globPaths(at, target);
      if (matches !== null && matches.length === 0) return;
      target = matches?.[0] ?? "$(unknown)";
    }
    const to = whereAfter(at, target, named ?? target, physical);
    if (stackOnly) {
      dirStack.push(to);
      return;
    }
    if (head === "pushd") dirStack.push(at);
    // Wherever else the shell may stand moves too, the same way, and to each
    // other value the operand may hold: `D=bins; (D=out); cd $D` stands in
    // `bins` (found by hermes on FailproofAI/failproofai#1058).
    const others = named === undefined ? [] : variantsOf(named);
    moveTo(
      to,
      [
        ...alts.map((where) => whereAfter(where, target, named ?? target, physical)),
        ...others.flatMap((other) => [at, ...alts].map((where) => whereAfter(where, other, named ?? other, physical))),
      ],
      startFull.startsWith("/") && to.full === startFull,
    );
  };
  // `ln -s <target>… <link or directory>`, in every form GNU ln takes: `-t DIR`
  // in any spelling, a last operand that is a directory (`.`, `dir/`, one on
  // disk, or a link to one unless `-n`), several targets into one directory,
  // and `-r`, which reads each target from where the shell stands rather than
  // from the link. `ln -s node_modules/.bin/failproofai .` made `./failproofai`
  // a link to the entry while the walk recorded the directory itself. Each link
  // is keyed by where it really is, its parent resolved through every link
  // before it, so a later write through it on the same line lands where it would.
  const LN_OPTIONS = INTO_DIRECTORY_OPTIONS.get("ln")!;
  const baseNameOf = (word: string): string => {
    const trimmed = word.replace(/[\\/]+$/, "");
    return trimmed.slice(trimmed.lastIndexOf("/") + 1);
  };
  // Where a link written as `word` from `base` goes: its parent resolved, its
  // own name not followed, as `symlink()` creates it.
  const linkPlace = (base: Where, word: string): string | undefined => {
    const path = absoluteFrom(base, word.replace(/[\\/]+$/, "") || word);
    if (path === undefined) return undefined;
    const cut = path.raw.replace(/\/+$/, "").lastIndexOf("/");
    const parent = realPath(path.raw.slice(0, cut) || "/");
    const name = path.raw.replace(/\/+$/, "").slice(cut + 1);
    if (typeof parent !== "string" || name === "" || name === "." || name === "..") return undefined;
    return `${parent === "/" ? "" : parent}/${name}`;
  };
  // Whether `word` is a directory for `ln` to put links into: on disk, or a
  // link this line made to one, followed unless `-n`. `undefined` when it does
  // not exist yet, which a `mkdir` earlier on the line may change.
  const linksInto = (base: Where, word: string, noDereference: boolean): boolean | undefined => {
    if (/[\\/]$/.test(word) || word === "." || word === ".." || /[\\/]\.\.?$/.test(word)) return true;
    const place = linkPlace(base, word);
    if (place === undefined) return false;
    if (links.has(place)) {
      if (noDereference) return false;
      const real = realPath(place);
      if (typeof real !== "string") return true;
      try {
        return statSync(real).isDirectory();
      } catch {
        return undefined;
      }
    }
    try {
      return (noDereference ? lstatSync(place) : statSync(place)).isDirectory();
    } catch {
      return undefined;
    }
  };
  const recordLink = (args: string[]): void => {
    let symbolic = false;
    let fromShell = false;
    let noDereference = false;
    let ontoItself = false;
    let directory: string | undefined;
    const operands: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--") {
        operands.push(...args.slice(i + 1));
        break;
      }
      if (arg.startsWith("--")) {
        const eq = arg.indexOf("=");
        const option = longOptionOf(LN_OPTIONS, arg.slice(2, eq === -1 ? undefined : eq));
        if (option?.full === "target-directory") directory = eq === -1 ? args[++i] : arg.slice(eq + 1);
        else if (option?.value) i += eq === -1 ? 1 : 0;
        else if (option?.full === "symbolic") symbolic = true;
        else if (option?.full === "relative") fromShell = true;
        else if (option?.full === "no-dereference") noDereference = true;
        else if (option?.full === "no-target-directory") ontoItself = true;
        continue;
      }
      if (arg.startsWith("-") && arg.length > 1) {
        for (let c = 1; c < arg.length; c++) {
          const flag = arg[c];
          if (LN_OPTIONS.short.includes(flag)) {
            // The rest of the cluster is the value, or else the next word is.
            const value = c + 1 < arg.length ? arg.slice(c + 1) : args[++i];
            if (flag === "t") directory = value;
            break;
          }
          if (flag === "s") symbolic = true;
          else if (flag === "r") fromShell = true;
          else if (flag === "n") noDereference = true;
          else if (flag === "T") ontoItself = true;
        }
        continue;
      }
      operands.push(arg);
    }
    if (!symbolic || operands.length === 0) return;
    for (const base of [at, ...alts]) {
      const placed: Array<[string | undefined, string]> = [];
      if (directory !== undefined) {
        for (const target of operands) placed.push([linkPlace(base, `${directory}/${baseNameOf(target)}`), target]);
      } else if (operands.length === 1) {
        placed.push([linkPlace(base, baseNameOf(operands[0])), operands[0]]);
      } else {
        const last = operands[operands.length - 1];
        const targets = operands.slice(0, -1);
        const into = targets.length > 1 ? true : ontoItself ? false : linksInto(base, last, noDereference);
        // Into the directory, or the operand itself; both when it does not
        // exist yet, since the line may have made it.
        if (into !== false) for (const target of targets) placed.push([linkPlace(base, `${last.replace(/[\\/]+$/, "")}/${baseNameOf(target)}`), target]);
        if (into !== true) placed.push([linkPlace(base, last), targets[0]]);
      }
      for (const [place, written] of placed) {
        if (place === undefined || written === undefined) continue;
        let target = written === "~" || written.startsWith("~/") ? homedir() + written.slice(1) : written;
        // `-r` reads the target from where the shell stands.
        if (fromShell && relativeWord(target) && !/[$`]/.test(target)) {
          const fromHere = absoluteFrom(base, target);
          if (fromHere === undefined) continue;
          target = fromHere.raw;
        }
        links.set(place, target);
      }
    }
    // Every path resolved so far may now run through one of these.
    realPaths.clear();
    directoryWalks.clear();
  };

  // A loop header hands its word list to the body, and the body is a separate
  // pipeline that names nothing. Without this, `for f in ~/.failproofai/*; do
  // rm -rf $f; done` is a header that only expands and a body that only deletes
  // something called `$f`.
  let loopCarriesState = false;
  const parts = splitUnquoted(command, PIPELINE_SEPARATORS);
  for (let part = 0; part < parts.length; part += 2) {
    const pipeline = parts[part];
    // A move the next command does not depend on may have failed, so from
    // there on the directory before it is possible too.
    if (part > 0 && parts[part - 1] !== "&&" && pending.length > 0) {
      alts = possible([...pending, ...alts]);
      pending = [];
    }
    if (!pipeline.trim()) continue;
    // `declare -n R=D` makes `R` a name for `D`, read through it.
    const namerefs = new Map<string, string>();
    for (const [, name, target] of pipeline.matchAll(NAMEREF_RE)) namerefs.set(name, target);
    // A value is what the shell stores: its references read when it is
    // assigned, each with every value it may hold, so `A=bins; (A=out);
    // B=$A` gives `B` both (found by hermes on FailproofAI/failproofai#1058).
    for (const [, name, value] of pipeline.matchAll(ASSIGNMENT_RE)) {
      let bare = value.replace(/^["']|["']$/g, "");
      // A substitution with a space in it arrives cut short (`$(echo`): its
      // value is one the walk cannot read, whole.
      if ((bare.match(/\$\(/g) ?? []).length > (bare.match(/\)/g) ?? []).length || (bare.match(/`/g) ?? []).length % 2 === 1) bare = "$(…)";
      const target = namerefs.get(name);
      const now = target !== undefined ? `\${${target}}` : expand(bare);
      const others = target !== undefined ? [] : variantsOf(bare);
      if (values.has(name)) assigned(name, values.get(name)!);
      values.set(name, now);
      assigned(name, now);
      for (const other of others) assigned(name, other);
    }
    // A loop's variable takes each value its list gives, and `read`,
    // `printf -v` and `mapfile` set one too.
    const loop = LOOP_VARIABLE_RE.exec(pipeline.trim());
    if (loop !== null) loopValues(loop[1], loop[2] ?? "");
    const simpleCommands = splitUnquoted(pipeline, /\|/).filter((_, k) => k % 2 === 0);
    const reachesState = namesState(pipeline) || cwdInState || loopCarriesState;
    if (reachesState && LOOP_HEADER_RE.test(pipeline)) loopCarriesState = true;
    if (/(?:^|\s)done(?:\s|$)/.test(pipeline)) loopCarriesState = false;

    // A redirect is a write with no command in front of it — `> path` empties a
    // file on its own. Only a redirect whose TARGET is the state counts: the
    // previous version matched any `>` anywhere in the segment, so
    // `grep -r sudo ~/.failproofai 2>/dev/null` and
    // `cat ~/.failproofai/config.json > /tmp/backup.json` both denied, which is
    // exactly the diagnosis this guard must not block.
    for (const [, target] of pipeline.matchAll(REDIRECT_TARGET_RE)) {
      const written = target.replace(/^["']|["']$/g, "");
      if (namesHere(written) || namesHere(expand(written)) || expandEverywhere(written).some(namesHere)) return true;
      if (sweepWritesEntry(written) || sweepWritesEntry(expand(written)) || unreadLands(expand(written))) return true;
      if (anywhereHere() && (plantsAnywhere(written) || plantsAnywhere(expand(written)))) return true;
      if (variantsOf(written).some((variant) => namesHere(variant) || (anywhereHere() && plantsAnywhere(variant)))) return true;
    }

    for (const simple of simpleCommands) {
      // Parentheses inside quotes or escaped open and close nothing, and a
      // substitution's are not a subshell: `cd $(npm root)/.bin` moves this shell.
      const shellText = withoutSubstitutions(simple.replace(/\\[()]|'[^']*'|"(?:[^"\\]|\\.)*"/g, ""));
      parenDepth += (shellText.match(/\(/g) ?? []).length;
      const configured = withCurlConfig(commandWordList(simple));
      if (configured === null) return true;
      const words = configured;
      const expanded = words.map(expand);
      const lists = expanded.some((word, k) => word !== words[k]) ? [words, expanded] : [words];
      if (alts.length > 0 && words.some((word) => NAMES_PWD_RE.test(word))) {
        for (const alt of alts) lists.push(words.map((word) => expandAt(word, alt)));
      }
      // The line read with each other value a reassigned variable may hold
      // that could reach what is protected: the path itself, npm's bin
      // directory, or the entry from a directory the agent may not report.
      const variantLists: string[][] = [];
      for (let k = 1; k < words.length; k++) {
        for (const variant of variantsOf(words[k])) {
          const reaches =
            namesHere(variant) ||
            NPM_BIN_DIRECTORY_RE.test(variant.replace(/[\\/]+$/, "")) ||
            isBinDir(variant) ||
            (anywhereHere() && plantsAnywhere(variant));
          if (!reaches) continue;
          if (variantLists.length >= 16) throw new Error("a variable is reassigned too many times to follow");
          variantLists.push(expanded.map((word, j) => (j === k ? variant : word)));
        }
      }
      lists.push(...variantLists);
      const head = words.length > 0 ? commandBasename(words[0]) : "";
      if (head === "cd" || head === "pushd" || head === "popd") {
        // Every stage of a pipeline runs in a subshell of its own, so a `cd`
        // there moves nothing the rest of the line sees.
        if (simpleCommands.length === 1) {
          if (parenDepth > 0) {
            scopes.push({ depth: parenDepth, at, previous, stack: dirStack.slice(), alts: alts.slice(), pending: pending.slice(), physical: physicalMoves });
          }
          moveShell(head, words.slice(1), expanded.slice(1));
        }
      } else if (
        [at, ...alts].some((base) =>
          lists.some(
            (list) =>
              landsInDirectoryAs(list, namesState, (word) => fromBase(base, word), base.lost, landsOnState, isBinDir) ||
              // From a directory the agent may have run the line in without
              // saying, a copy is also read as written, from somewhere unknown.
              (base.anywhere === true && landsInDirectoryAs(list, namesState, (word) => word, true, landsOnState, isBinDir)) ||
              downloadLandings(list).some(({ dir, name }) => {
                const into = fromBase(base, dir).replace(/(?:[\\/]+\.?)+$/, "");
                if (name === null) return NPM_BIN_DIRECTORY_RE.test(into) || isBinDir(dir) || (base.anywhere === true && relativeWord(dir));
                const landing = `${dir.replace(/[\\/]+$/, "")}/${name}`;
                return (
                  namesState(fromBase(base, landing)) ||
                  landsOnState(landing) ||
                  ((base.lost || base.anywhere === true) && relativeWord(dir) && couldBeEntryName(name))
                );
              }),
          ),
        ) ||
        lists.some((list) => writtenOperands(list).some(sweepWritesEntry)) ||
        writtenOperands(expanded).some(unreadLands) ||
        copiesIntoUnread(expanded) ||
        (head === "sed" && lists.some((list) => sedScriptWrites(list.slice(1)))) ||
        lists.some((list) => patchFileWrites(list, simple) || extractsIntoBin(list)) ||
        (anywhereHere() && lists.some(writesEntryAnywhere))
      ) {
        // Before the `reachesState` gate, because the point is that nothing on
        // the line names the path: the source's name and the directory do.
        return true;
      } else if (
        words.length > 0 &&
        // Operands only: the command word is a program, not a path written to.
        // The line as written is `reachesState`; a word adds to it only by
        // resolving from where the shell stands or through a symlink, or by
        // what expansion made it.
        // Whether the command destroys anything is asked FIRST: both halves
        // are pure, and the operand checks below stat every word on disk, so
        // a `printf` of 40,000 arguments, which writes none of them, made
        // 40,000 lstat calls before being asked.
        lists.some((list) => simpleCommandDestroysForState(list, namesHere)) &&
        (reachesState ||
          words.some(
            (word, k) =>
              k > 0 &&
              (resolvesOntoState(word) || landsOnState(word) || (expanded[k] !== word && namesHere(expanded[k]))),
          ) ||
          // A value glued to its option is a path too, read from where the
          // shell stands and through links: `cd node_modules/.bin && curl
          // -sofailproofai <url>`, and `curl -sohook <url>` with `hook` a link
          // to the entry (found by hermes on FailproofAI/failproofai#1058).
          lists.some((list) =>
            list.some((word, k) => {
              if (k === 0 || !word.startsWith("-")) return false;
              const values = gluedOptionValues(head, word);
              return values === null || values.some(gluedValueNamesHere);
            }),
          ) ||
          variantLists.length > 0 ||
          // A file a sed script writes, read the same way.
          (head === "sed" && lists.some((list) => sedWriteTargets(sedScriptArgs(list.slice(1))).some(namesHere))))
      ) {
        // Judged BEFORE the closing parenthesis is counted: a `rm -rf ./*)`
        // still runs inside the subshell it closes.
        return true;
      } else if (head === "ln" && simpleCommands.length === 1) {
        recordLink(expanded.slice(1));
      } else if (head === "set" && simpleCommands.length === 1) {
        // Inside `( … )` it is the subshell's setting only, put back when it
        // closes (found by hermes on FailproofAI/failproofai#1058).
        if (parenDepth > 0) {
          scopes.push({ depth: parenDepth, at, previous, stack: dirStack.slice(), alts: alts.slice(), pending: pending.slice(), physical: physicalMoves });
        }
        for (let i = 1; i < words.length; i++) {
          if (/^[-+][A-Za-z]+$/.test(words[i]) && words[i].includes("P")) physicalMoves = words[i][0] === "-";
          else if ((words[i] === "-o" || words[i] === "+o") && words[i + 1] === "physical") physicalMoves = words[i] === "-o";
        }
      }
      // The builtins that set a variable without `=`. A pipeline's stages run
      // in subshells, so only a command standing alone sets one this line keeps.
      if (simpleCommands.length === 1) setByBuiltin(head, words, simple);
      parenDepth = Math.max(0, parenDepth - (shellText.match(/\)/g) ?? []).length);
      if (cdParenDepth !== null && parenDepth < cdParenDepth) {
        cwdInState = false;
        cdParenDepth = null;
      }
      // Leaving a subshell puts back where the shell stood before it, inside
      // the state included: `cd ~/.failproofai && (cd /tmp) && rm -rf *`.
      while (scopes.length > 0 && parenDepth < scopes[scopes.length - 1].depth) {
        const scope = scopes.pop()!;
        at = scope.at;
        previous = scope.previous;
        alts = scope.alts;
        pending = scope.pending;
        physicalMoves = scope.physical;
        dirStack.splice(0, dirStack.length, ...scope.stack);
        cwdInState = at.inState;
        cdParenDepth = cwdInState ? parenDepth : null;
      }
    }
  }
  return false;
}
/** How much of the shell's directory the walk reads words from; see `shellTail`. */
const SHELL_DIR_SEGMENTS = 16;
/**
 * How much of the shell's whole path the walk keeps for a `..` that climbs
 * above `SHELL_DIR_SEGMENTS` and for following symlinks. Bounded so that a
 * script of a thousand `cd`s stays linear.
 */
const FULL_DIR_SEGMENTS = 64;
/** How many directories a failed `cd` can leave the shell in that the walk tracks. */
const MAX_ALTERNATE_DIRS = 4;
/** Linux's PATH_MAX: `open(2)` refuses a longer path with ENAMETOOLONG. */
const PATH_MAX_BYTES = 4096;
/**
 * Where a relative word is also read once the walk has lost the shell's
 * directory: the places an installed failproofai entry or package lives. Only
 * a word that names one there can match, so an ordinary file is unaffected.
 */
const AS_IF_INSTALLED = ["node_modules/.bin/", "node_modules/", "/bin/"];
/**
 * The directories a glob candidate continues from by one name: `.bin` and
 * `bin` hold the entry, `node_modules` and `.pnpm` the package, `pnpm` is
 * pnpm's home. Only from these can a relative glob that does not spell the
 * name itself (`fail*`) land on installed code.
 */
const GLOB_PARENT_DIRECTORIES = new Set([".bin", "bin", "node_modules", ".pnpm", "pnpm"]);
/**
 * `text` without its `$(…)` command substitutions, so their parentheses are
 * not counted as a subshell's. One left open runs to the end of the text.
 */
function withoutSubstitutions(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "$" && text[i + 1] === "(") {
      let depth = 0;
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === "(") depth++;
        else if (text[j] === ")" && --depth === 0) break;
      }
      i = j;
      continue;
    }
    out += text[i];
  }
  return out;
}
/** A word a shell reads from its current directory: not `~`, `/`, `$…` or `C:`. */
function relativeWord(word: string): boolean {
  return word !== "" && !/^(?:[~/\\$]|[A-Za-z]:)/.test(word);
}
/** The entry's own name, a Windows shim of it, or a glob that could be either. */
/** The names npx runs for `failproofai` in a bin directory, the Windows shims included. */
const NPX_ENTRY_NAMES = ["failproofai", "failproofai.cmd", "failproofai.ps1", "failproofai.exe", "failproofai.bunx"];
/** A path that is npx's entry for `failproofai`. */
const NPX_ENTRY_PATH_RE = /(?:^|[\\/])node_modules[\\/](?:\.?[\\/])*\.bin[\\/]failproofai(?:\.(?:cmd|ps1|exe|bunx))?$/i;
function couldBeEntryName(name: string): boolean {
  return /^failproofai(?:\.(?:cmd|ps1|exe|bunx))?$/i.test(name) || (GLOB_METACHAR_RE.test(name) && globCouldBeEntry(name));
}
/**
 * `word` read from directory `base` (as given when absolute, or with no base),
 * with `//`, `.` and `..` resolved as text, the way a shell's logical `cd`
 * does.
 */
function shellPath(base: string | undefined, word: string): string {
  const joined = base === undefined ? word : `${base}/${word}`;
  const absolute = joined.startsWith("/");
  const parts: string[] = [];
  for (const part of joined.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push(part);
      continue;
    }
    parts.push(part);
  }
  return (absolute ? "/" : "") + parts.join("/");
}
/**
 * A directory cut to its last `SHELL_DIR_SEGMENTS` segments. Every protected
 * pattern matches the END of a path, so the dropped head never decides
 * anything, and the cut keeps a script of a thousand `cd`s from growing every
 * later word it is joined to.
 */
function shellTail(path: string): string {
  let cut = path.length;
  for (let kept = 0; kept < SHELL_DIR_SEGMENTS; kept++) {
    if (cut <= 0) return path;
    cut = path.lastIndexOf("/", cut - 1);
    if (cut < 0) return path;
  }
  return path.slice(cut + 1);
}
/**
 * A patch's file headers: every file it adds, updates or deletes, and where
 * `*** Move to:` renames one, in the format Codex's `apply_patch` takes
 * (lenient about spacing, as its parser is); and the `---` / `+++` paths of a
 * unified diff.
 */
const PATCH_FILE_RE = /^[ \t]*\*\*\*[ \t]*(?:(?:Add|Update|Delete)[ \t]+File|Move[ \t]+to)[ \t]*:[ \t]*(.*?)[ \t]*\r?$/gim;
const UNIFIED_DIFF_FILE_RE = /^(?:---|\+\+\+)[ \t]+(.*?)(?:\t.*)?\r?$/gm;
/** Input keys that hold what a file tool writes, never a patch to apply. */
const FILE_CONTENT_KEYS = new Set(["content", "old_string", "new_string", "new_source", "file_text", "old_str", "new_str"]);
/**
 * The files an edit tool's patch writes, when the tool carries a patch instead
 * of a path. Codex's `apply_patch` (canonical `Edit`) delivers its patch as
 * `tool_input.command`, with no `file_path` at all, so the path check below
 * had nothing to read and a native patch could plant `node_modules/.bin/failproofai`
 * (found by hermes on FailproofAI/failproofai#1058). OpenCode's sends `patchText`.
 * Read from every input that is not a file's content, as text or a list of it.
 */
function patchTargets(input: Record<string, unknown> | undefined): string[] {
  const targets = new Set<string>();
  for (const [key, value] of Object.entries(input ?? {})) {
    if (FILE_CONTENT_KEYS.has(key)) continue;
    const texts = typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
    for (const text of texts) {
      for (const [, path] of text.matchAll(PATCH_FILE_RE)) if (path) targets.add(path);
      for (const [, written] of text.matchAll(UNIFIED_DIFF_FILE_RE)) {
        const path = written.replace(/^"(.*)"$/, "$1");
        if (!path || path === "/dev/null") continue;
        targets.add(path);
        // `a/` and `b/` are git's prefixes, not directories, unless they are.
        if (/^[ab]\//.test(path)) targets.add(path.slice(2));
      }
    }
  }
  return [...targets];
}
/** The builtins that print their arguments and run none of them. */
const PRINT_COMMANDS = new Set(["echo", "printf"]);
/** Readers a pipeline can hand printed text to without running any of it. */
const TEXT_READERS = new Set([
  "cat", "less", "more", "head", "tail", "wc", "grep", "egrep", "fgrep", "sort", "uniq", "cut", "tr", "column",
  "nl", "fold", "fmt", "rev",
]);
/** Where a print's own redirect can send it without keeping it anywhere it may be run from. */
const HARMLESS_OUTPUT_RE = /^(?:&\d*-?|\/dev\/(?:null|stdout|stderr|tty))$/;
/**
 * Commands that run a file or text they are handed: shells, interpreters and
 * what runs a command for you. A line with one of these, or a command named by
 * a path (`./notes.md`), may run a file it has just printed into.
 */
const RUNS_FILES = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "mksh", "fish", "csh", "tcsh", "busybox", "source", ".", "eval", "xargs", "env",
  "nohup", "timeout", "sudo", "doas", "su", "nice", "ionice", "chroot", "setsid", "stdbuf", "watch", "script",
  "expect", "python", "python2", "python3", "node", "nodejs", "deno", "bun", "bunx", "npx", "pnpx", "perl", "ruby",
  "php", "lua", "tclsh", "Rscript", "osascript", "pwsh", "powershell", "awk", "gawk", "mawk", "make", "chmod",
  "crontab", "at", "batch", "systemd-run",
]);
/**
 * Commands after which what a line prints may be run or kept to run: a
 * compound command (`for … do echo '…'; done | sh`), a function or alias
 * definition that can stand in for `echo`, and `exec`, which redirects the
 * shell itself.
 */
const RUNS_PRINTED_TEXT = new Set([
  "if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function",
  "coproc", "alias", "enable", "shopt", "exec",
]);
/**
 * `command` with each `>` and `<` blanked where it is text that `echo` or
 * `printf` only prints: `echo 'cat > node_modules/.bin/failproofai'` documents
 * a command rather than running one (found by hermes on
 * FailproofAI/failproofai#1058). The walk reads redirects from the text,
 * quotes and all, because a quoted program handed to `bash -c` or piped into
 * `sh` really does redirect, and the unescaped pass drops the quotes, so both
 * read that `>` as a redirect.
 *
 * Text means quoted (`'…'`, `"…"`, `$'…'`) or escaped (`\>`). Blanked only
 * where nothing on the line can run it: an `echo` or `printf` (not
 * `printf -v`, which stores it) outside any subshell, group or substitution,
 * holding no substitution, piped into nothing but text readers, and
 * redirected, if at all, to another descriptor or `/dev/null`; on a line with
 * no compound command, function, alias, `exec`, heredoc or process
 * substitution. Otherwise the text is left as it is.
 */
function blankPrintedRedirects(command: string): string {
  if (!/['"\\]/.test(command) || !/[<>]/.test(command)) return command;
  // Per character: text (quoted or escaped), and inside a subshell, group or
  // substitution, or a substitution's own start.
  const text = new Uint8Array(command.length);
  const nested = new Uint8Array(command.length);
  const pieces: Array<{ start: number; end: number; pipeIn: boolean; pipeOut: boolean }> = [];
  let quote: "'" | '"' | "$'" | null = null;
  let depth = 0;
  let backquoted = false;
  let start = 0;
  let pipeIn = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else text[i] = 1;
      continue;
    }
    if (quote === "$'") {
      if (ch === "'") quote = null;
      else {
        text[i] = 1;
        if (ch === "\\" && i + 1 < command.length) text[++i] = 1;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      text[i] = 1;
      // A substitution inside double quotes still runs.
      if (ch === "`" || (ch === "$" && command[i + 1] === "(")) nested[i] = 1;
      if (ch === "\\" && i + 1 < command.length) text[++i] = 1;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < command.length) text[++i] = 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch === "'" && command[i - 1] === "$" ? "$'" : ch;
      continue;
    }
    if ((ch === "<" || ch === ">") && command[i + 1] === "(") return command;
    if (ch === "<" && command[i + 1] === "<") return command;
    if (ch === "(" || ch === "{") depth++;
    if (ch === "`") backquoted = !backquoted;
    if (depth > 0 || backquoted || "`(){}".includes(ch)) nested[i] = 1;
    if (ch === ")" || ch === "}") depth = Math.max(0, depth - 1);
    // `&` beside a `>`, and `|` after one, belong to a redirect (`>&2`, `&>`,
    // `>|`), not a separator.
    const redirecting = (ch === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) || (ch === "|" && command[i - 1] === ">");
    if ("|;&\n\r".includes(ch) && !redirecting) {
      let j = i;
      while (j < command.length && "|;&\n\r".includes(command[j])) j++;
      const run = command.slice(i, j);
      const pipe = run === "|" || run === "|&";
      pieces.push({ start, end: i, pipeIn, pipeOut: pipe });
      pipeIn = pipe;
      start = j;
      i = j - 1;
    }
  }
  if (quote !== null || depth > 0 || backquoted) return command;
  pieces.push({ start, end: command.length, pipeIn, pipeOut: false });
  // The line read with its text blanked, for the commands that can run it.
  let bare = "";
  for (let i = 0; i < command.length; i++) bare += text[i] ? " " : command[i];
  if (/\w\s*\(\s*\)/.test(bare)) return command;
  // Each piece's command word, past any assignments in front of it: as the
  // shell reads it, quotes and escapes removed (`'sh'` runs `sh`; found by
  // hermes on FailproofAI/failproofai#1058), and as written with its text
  // blanked, which is how a reserved word stands. A runner anywhere in the
  // piece (`time sh`, `command sh`) counts, and so does a command word the
  // walk cannot read (`"$SHELL" notes`) or one named by a path.
  const commandOf = (from: number, to: number): string =>
    bare.slice(from, to).trim().split(/\s+/).find((word) => !/^[A-Za-z_]\w*=/.test(word)) ?? "";
  let runsFiles = false;
  for (const { start: from, end: to } of pieces) {
    const words = shellWords(command.slice(from, to)).map(({ raw }) => stripShellQuoting(raw));
    const head = words.find((word) => !/^[A-Za-z_]\w*=/.test(word)) ?? "";
    if (RUNS_PRINTED_TEXT.has(commandOf(from, to)) || RUNS_PRINTED_TEXT.has(head)) return command;
    if (head.includes("/") || /[$`]/.test(head) || words.some((word) => RUNS_FILES.has(word))) runsFiles = true;
  }

  // Whether a piece stands alone at the top of the line with only harmless
  // output redirects, and the command it runs.
  const plain = (from: number, to: number): string | undefined => {
    for (let k = from; k < to; k++) if (nested[k]) return undefined;
    for (let k = from; k < to; k++) {
      if (command[k] !== ">" || text[k]) continue;
      let j = k + 1;
      if (command[j] === ">" || command[j] === "|") j++;
      const duplicate = command[j] === "&";
      if (duplicate) j++;
      while (j < to && /[ \t]/.test(command[j])) j++;
      let target = duplicate ? "&" : "";
      for (; j < to && !/\s/.test(command[j]); j++) if (command[j] !== "'" && command[j] !== '"') target += command[j];
      // Into a file, as documentation is, unless something on the line may
      // run what it holds (`echo '…' > notes.md` stays text; `… && sh notes.md`
      // does not).
      if (!HARMLESS_OUTPUT_RE.test(target) && (runsFiles || target === "" || target.startsWith("&"))) return undefined;
      k = j - 1;
    }
    const words = shellWords(command.slice(from, to));
    return words.length > 0 ? words[0].raw : undefined;
  };
  const out = command.split("");
  for (let p = 0; p < pieces.length; p++) {
    if (pieces[p].pipeIn) continue;
    // The pipeline this piece starts.
    let last = p;
    while (pieces[last].pipeOut && last + 1 < pieces.length) last++;
    const head = plain(pieces[p].start, pieces[p].end);
    if (head === undefined || !PRINT_COMMANDS.has(head)) continue;
    const words = shellWords(command.slice(pieces[p].start, pieces[p].end));
    if (head === "printf" && words.some(({ raw }) => /^-[A-Za-z]*v/.test(raw))) continue;
    let readers = true;
    for (let q = p + 1; q <= last && readers; q++) {
      const reader = plain(pieces[q].start, pieces[q].end);
      readers = reader !== undefined && (TEXT_READERS.has(reader) || (reader === "tee" && !runsFiles));
    }
    if (!readers) continue;
    for (let k = pieces[p].start; k < pieces[last].end; k++) if (text[k] && (command[k] === ">" || command[k] === "<")) out[k] = "_";
  }
  return out.join("");
}
/**
 * The one policy that cannot be turned off — see `alwaysOn` on its definition.
 *
 * Merged from the former `block-self-pause` and `block-failproofai-commands`,
 * which were two halves of one guard that disagreed with each other.
 *
 * `block-self-pause` had the hardened matcher: it walks off runner prefixes and
 * re-checks the shell-unescaped form, so `sudo failproofai …`, `npx failproofai
 * …` and `fail\proofai …` do not get through. But it only ever looked for
 * `config --pause`. `block-failproofai-commands` had the whole surface — any CLI
 * call, plus package-manager uninstall — on a regex a single `sudo` defeated.
 * Keeping the broad surface and dropping the weak matcher is the only
 * combination stronger than either half.
 *
 * They also contradicted each other: `block-self-pause` deliberately ALLOWED
 * `config --resume`, `config --status` and `policies --install`, while
 * `block-failproofai-commands` denied them. Both were `defaultEnabled`, so the
 * deny is what actually happened on every machine and the allow never ran. The
 * merge keeps the behaviour users have.
 */
// -- block-failproofai-commands: arguments that never run --
//
// Both halves of this guard read the command without knowing where quoting
// ends, which is what makes them hard to fool with `fail"proof"ai`. The price
// was paid by reads and by text: `jq '.categories | length' <state>` split at
// the `|` inside the filter and judged `length'` an unknown, destructive
// command; `grep -E '(failproofai_local|x)' f` split at the `(` and saw the
// binary in command position; a heredoc writing notes that mention the CLI
// was judged line by line as if it were a script. Before either half looks,
// the command is rewritten so only those inert pieces disappear:
//
// - a quoted argument of a command that never executes its arguments (the
//   grep family, jq, yq), unless it names the state or holds a substitution,
//   and only when the command word is that standard tool: a bare name with no
//   relative PATH entry, or a path in /usr/bin or /bin (`standardToolName`) —
//   a project's own `./grep` may `eval "$1"`;
// - the body of a heredoc fed to a command that only writes it out (`cat`,
//   `tee`, `:`), when nothing in the same command could run what it wrote;
//
// A `python -c` program is never treated as inert. An earlier version vetted
// "read-only" programs with a blacklist, and dynamic lookups such as
// `sys._getframe().f_builtins["o"+"pen"](path, "w")` walked straight past it:
// no syntactic check of a Python program can prove it only reads. Use `jq`,
// `grep` or `cat` to read the state instead. Nothing is inert either when the
// same command could change what `grep` or `cat` resolves to
// (`COMMAND_REDEFINITION_RE`). A heredoc written out by `cat`/`tee` is no
// more than the Write tool already does, which is not judged by content.
//
// Anything the scan does not fully understand (an unbalanced quote, a heredoc
// with no end) leaves the command exactly as it was, so a confusing command is
// judged as strictly as before.

/** Commands that never execute an argument: their quoted operands are data. */
const INERT_ARGUMENT_HEADS = new Set(["grep", "egrep", "fgrep", "rg", "jq"]);

/** Commands a heredoc body can be fed to without the body running. */
const HEREDOC_DATA_HEADS = new Set(["cat", "tee", ":"]);

/**
 * Command words that run code they are handed, so a heredoc written by another
 * part of the same command could be executed by them, and a body piped to them
 * runs. Also any command word that is a path (`/tmp/p.sh`, `./p.sh`).
 */
const CODE_RUNNING_HEADS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "fish", "ash", "csh", "tcsh", "source", ".", "eval", "exec",
  "xargs", "env", "sudo", "doas", "su", "ssh", "script", "watch", "nohup", "setsid", "timeout", "nice",
  "node", "bun", "deno", "perl", "ruby", "php", "lua", "npx", "bunx", "pnpx", "npm", "pnpm", "yarn",
  "make", "chmod", "crontab", "at", "batch", "systemd-run", "launchctl",
]);

const PYTHON_HEAD_RE = /^python(?:\d+(?:\.\d+)?)?$/;

/** A word of a command, with where it sits in the raw text. */
interface ShellWord {
  /** The word with its quotes removed (`fail"proof"ai` → `failproofai`). */
  value: string;
  start: number;
  end: number;
  /** Any part of it was quoted. */
  quoted: boolean;
  /** Its raw text contains `$(`, `${` or a backtick, quoted or not. */
  substitutes: boolean;
}

/** A simple command: its words, and whether a `|` follows it. */
interface ShellSimple {
  words: ShellWord[];
  pipedOut: boolean;
  pipedIn: boolean;
  /** Heredocs opened in this command: delimiter, and the raw span of the body (with its end line). */
  /** Raw span of each body; `expands` when an unquoted delimiter lets `$(…)` or a backtick in it run. */
  heredocs: Array<{ bodyStart: number; bodyEnd: number; expands: boolean }>;
}

/**
 * Split `cmd` into simple commands the way a shell would, honouring quotes,
 * or null when it cannot be done with confidence (unbalanced quotes, a
 * heredoc without its end line, nested `$(` inside quotes it would have to
 * follow). Separators: `;`, `&`, `|`, newline and the brackets of a subshell,
 * brace group or substitution.
 */
function scanShellCommands(cmd: string): ShellSimple[] | null {
  const out: ShellSimple[] = [];
  let words: ShellWord[] = [];
  let heredocs: ShellSimple["heredocs"] = [];
  let pendingHeredocs: Array<{ delim: string; strip: boolean; quoted: boolean; owner: number }> = [];
  let pipedIn = false;
  let cur: ShellWord | null = null;
  const flushWord = (end: number) => {
    if (cur) {
      cur.end = end;
      words.push(cur);
      cur = null;
    }
  };
  const flushCommand = (pipedOut: boolean) => {
    if (words.length > 0 || heredocs.length > 0) out.push({ words, pipedOut, pipedIn, heredocs });
    pipedIn = pipedOut;
    words = [];
    heredocs = [];
  };
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === "\n") {
      flushWord(i);
      // Heredoc bodies start on the line after their operator.
      let pos = i + 1;
      for (const h of pendingHeredocs) {
        const bodyStart = pos;
        let found = false;
        while (pos <= cmd.length) {
          const nl = cmd.indexOf("\n", pos);
          const lineEnd = nl === -1 ? cmd.length : nl;
          const line = cmd.slice(pos, lineEnd);
          const next = nl === -1 ? cmd.length : nl + 1;
          if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) {
            const body = cmd.slice(bodyStart, pos);
            // The body only: the delimiter line stays, or a reader of the
            // text with the body taken out reads every line after it as more
            // heredoc (`cat > n <<'EOF'\nx\nEOF\nrm -rf <state>` was allowed).
            const span = { bodyStart, bodyEnd: pos, expands: !h.quoted && /\$\(|`/.test(body) };
            // The command that opened it, which a `;` may already have ended.
            if (h.owner < out.length) out[h.owner].heredocs.push(span);
            else heredocs.push(span);
            pos = next;
            found = true;
            break;
          }
          if (nl === -1) break;
          pos = next;
        }
        if (!found) return null;
      }
      const hadHeredocs = pendingHeredocs.length > 0;
      pendingHeredocs = [];
      flushCommand(false);
      i = hadHeredocs ? pos : i + 1;
      continue;
    }
    if (c === "\\") {
      if (!cur) cur = { value: "", start: i, end: i, quoted: true, substitutes: false };
      if (cmd[i + 1] === "\n") {
        i += 2;
        continue;
      }
      cur.value += cmd[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || (c === "$" && cmd[i + 1] === "'")) {
      if (!cur) cur = { value: "", start: i, end: i, quoted: true, substitutes: false };
      cur.quoted = true;
      if (c === "$") {
        const close = cmd.indexOf("'", i + 2);
        if (close === -1) return null;
        cur.value += decodeAnsiC(cmd.slice(i + 2, close));
        i = close + 1;
        continue;
      }
      if (c === "'") {
        const close = cmd.indexOf("'", i + 1);
        if (close === -1) return null;
        cur.value += cmd.slice(i + 1, close);
        i = close + 1;
        continue;
      }
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === "\\") j++;
        else if (cmd[j] === "`" || (cmd[j] === "$" && (cmd[j + 1] === "(" || cmd[j + 1] === "{"))) cur.substitutes = true;
        j++;
      }
      if (j >= cmd.length) return null;
      cur.value += cmd.slice(i + 1, j).replace(/\\(["\\$`])/g, "$1");
      i = j + 1;
      continue;
    }
    if (c === "<" && cmd[i + 1] === "<" && cmd[i + 2] !== "<") {
      flushWord(i);
      let j = i + 2;
      const strip = cmd[j] === "-";
      if (strip) j++;
      while (cmd[j] === " " || cmd[j] === "\t") j++;
      const m = /^(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|<>()]+))/.exec(cmd.slice(j));
      if (!m) return null;
      const raw = m[1] ?? m[2] ?? m[3];
      pendingHeredocs.push({ delim: raw.replace(/\\/g, ""), strip, quoted: m[3] === undefined || raw.includes("\\"), owner: out.length });
      words.push({ value: "<<", start: i, end: j, quoted: false, substitutes: false });
      i = j + m[0].length;
      continue;
    }
    if (/[;&|(){}`]/.test(c) || (c === "$" && cmd[i + 1] === "(")) {
      flushWord(i);
      flushCommand(c === "|" && cmd[i + 1] !== "|");
      i += c === "$" ? 2 : c === "|" || c === "&" ? (cmd[i + 1] === c ? 2 : 1) : 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      flushWord(i);
      i++;
      continue;
    }
    if (c === "<" || c === ">") {
      flushWord(i);
      let j = i;
      while (cmd[j] === "<" || cmd[j] === ">" || cmd[j] === "|" || cmd[j] === "&") j++;
      words.push({ value: cmd.slice(i, j), start: i, end: j, quoted: false, substitutes: false });
      i = j;
      continue;
    }
    if (!cur) cur = { value: "", start: i, end: i, quoted: false, substitutes: false };
    if (c === "$" && cmd[i + 1] === "{") cur.substitutes = true;
    cur.value += c;
    i++;
  }
  if (pendingHeredocs.length > 0) return null;
  flushWord(cmd.length);
  flushCommand(false);
  return out;
}

/** The command word of a simple command (after assignments and runners), or undefined. */
function scannedHead(words: ShellWord[]): { word: ShellWord; at: number } | undefined {
  for (let i = 0; i < words.length; i++) {
    const v = words[i].value;
    if (/^[<>]/.test(v)) {
      i++; // and its target
      continue;
    }
    if (ENV_ASSIGNMENT_RE.test(v) || SHELL_KEYWORD_PREFIXES.has(v)) continue;
    return { word: words[i], at: i };
  }
  return undefined;
}

/**
 * Anything in the command that can change what a later command word runs:
 * a shell function definition (`grep() { "$@"; }`), an alias, `shopt`,
 * `enable`, `hash -p`, or a `PATH` assignment (`PATH=/tmp/x grep …`). With
 * any of them, `grep` is not known to be grep, so nothing is treated as inert.
 */
const COMMAND_REDEFINITION_RE =
  /(?:^|[\s;&|(){}])(?:function\s+[\w.:-]+|[\w.:-]+\s*\(\s*\)|alias\b|unalias\b|shopt\b|enable\b|hash\b|(?:export\s+|declare\s+[-\w\s]*|typeset\s+[-\w\s]*|readonly\s+)?PATH\+?=|BASH_ENV=|ENV=)/;

/** A scanned word, quotes removed, that assigns a variable which changes what a command word runs. */
const COMMAND_REDEFINING_ASSIGNMENT_RE = /^(?:PATH|BASH_ENV|ENV)\+?=/;

/**
 * Whether the command could change what a later command word runs. Checked
 * on the raw text, on its shell-unescaped form (`PA""TH=/tmp/x grep …` is a
 * PATH assignment once the shell drops the quotes), and on every scanned word.
 */
function redefinesCommandWords(cmd: string, scanned: ShellSimple[] | null): boolean {
  if (COMMAND_REDEFINITION_RE.test(cmd) || COMMAND_REDEFINITION_RE.test(stripShellQuoting(cmd))) return true;
  return !!scanned && scanned.some((simple) => simple.words.some((w) => COMMAND_REDEFINING_ASSIGNMENT_RE.test(w.value)));
}

/** Directories whose programs only root can replace: a path command word there is the real tool. */
const SYSTEM_TOOL_DIRS = new Set(["/usr/bin", "/bin"]);

/**
 * The name of the tool a command word runs, when it is known to be that
 * standard tool, else undefined. A bare name (`grep`) is the tool the AGENT's
 * PATH (`agentPath`, carried in the payload by the hook CLI: agent-path.ts)
 * finds, and only when that is in `/usr/bin` or `/bin` and PATH has no
 * relative entry (`.`, an empty one), which can find a program in the
 * project instead. Never this process's own PATH: in the daemon's worker that
 * is the service's. With no agent PATH, a bare name is not known to be the
 * tool. A path (`./grep`, `/tmp/x/grep`) is the tool only in `/usr/bin` or
 * `/bin`: anywhere else it is whatever program was put there, which may run
 * its arguments.
 */
function standardToolName(word: string, agentPath: string | undefined): string | undefined {
  if (!word.includes("/")) {
    if (agentPath === undefined) return undefined;
    const entries = agentPath.split(":");
    if (entries.some((e) => !e.startsWith("/"))) return undefined;
    // The program PATH finds first must itself be in a system directory: a
    // user-writable PATH entry (~/.local/bin, a package manager's bin) earlier
    // than /usr/bin could hold a `grep` that runs its arguments.
    for (const e of entries) {
      const dir = e.replace(/\/+$/, "") || "/";
      try {
        accessSync(`${dir}/${word}`, fsConstants.X_OK);
      } catch {
        continue;
      }
      return SYSTEM_TOOL_DIRS.has(dir) ? word : undefined;
    }
    return undefined;
  }
  const slash = word.lastIndexOf("/");
  const dir = word.slice(0, slash).replace(/\/+$/, "") || "/";
  return SYSTEM_TOOL_DIRS.has(dir) ? word.slice(slash + 1) : undefined;
}

/** `cmd` with its inert pieces taken out (see above), or `cmd` unchanged. */
function withoutInertArguments(cmd: string, agentPath: string | undefined): string {
  const scanned = scanShellCommands(cmd);
  if (redefinesCommandWords(cmd, scanned)) return cmd;
  if (!scanned) return cmd;
  const cuts: Array<{ start: number; end: number; text: string }> = [];
  const heads = scanned.map((s) => scannedHead(s.words));
  const anyCodeRunner = heads.some((h) => {
    if (!h) return false;
    const base = h.word.value.slice(h.word.value.lastIndexOf("/") + 1);
    return CODE_RUNNING_HEADS.has(base) || h.word.value.includes("/") || PYTHON_HEAD_RE.test(base);
  });
  // One lookup per distinct head: with the agent's PATH known, each is a
  // filesystem probe per PATH entry, and `echo ${${…` scans as 50,000 heads.
  const toolNames = new Map<string, string | undefined>();
  scanned.forEach((simple, n) => {
    const head = heads[n];
    if (!head) return;
    // Only the standard tool's arguments are inert: a project's own `./grep`
    // can `eval "$1"`.
    const word = head.word.value;
    if (!toolNames.has(word)) toolNames.set(word, standardToolName(word, agentPath));
    const base = toolNames.get(word);
    if (base === undefined) return;
    const args = simple.words.slice(head.at + 1);
    // rg runs a preprocessor named by `--pre`.
    if (INERT_ARGUMENT_HEADS.has(base) && !(base === "rg" && args.some((w) => w.value.startsWith("--pre")))) {
      args.forEach((w, k) => {
        const prev = k === 0 ? simple.words[head.at] : args[k - 1];
        if (!w.quoted || w.substitutes || /^[<>]/.test(prev.value)) return;
        if (FAILPROOFAI_STATE_PATH_RE.test(w.value) || globCouldNameState(w.value)) return;
        cuts.push({ start: w.start, end: w.end, text: "''" });
      });
    }
    if (simple.heredocs.length > 0 && HEREDOC_DATA_HEADS.has(base) && !simple.pipedOut && !anyCodeRunner) {
      for (const h of simple.heredocs) if (!h.expands) cuts.push({ start: h.bodyStart, end: h.bodyEnd, text: "" });
    }
  });
  if (cuts.length === 0) return cmd;
  cuts.sort((a, b) => b.start - a.start);
  let result = cmd;
  let floor = Infinity;
  for (const cut of cuts) {
    if (cut.end > floor) return cmd; // overlapping pieces: not understood
    result = result.slice(0, cut.start) + cut.text + result.slice(cut.end);
    floor = cut.start;
  }
  return result;
}

function blockFailproofaiCommands(ctx: PolicyContext): PolicyResult {
  // A file tool reaches the state without a shell at all. Writing
  // `{"enabledPolicies":[]}` over `~/.failproofai/policies-config.json`, or an
  // empty `policies/packs/installed.json`, disables enforcement exactly as
  // completely as `rm -rf` does — and the machine still reads as fresh, so
  // fail-closed never fires. Reading is not offered by these tools' write half,
  // so naming the state at all is the whole test.
  const rawPatch = ctx.toolName === "apply_patch";
  if (ctx.toolName === "Write" || ctx.toolName === "Edit" || ctx.toolName === "MultiEdit" || ctx.toolName === "NotebookEdit" || rawPatch) {
    // The path the tool names, and every file a patch it carries names.
    const paths = [getFilePath(ctx) || ((ctx.toolInput?.notebook_path as string) ?? ""), ...patchTargets(ctx.toolInput)];
    // A patch's relative paths are read from the session's directory, and
    // from the one the call names when it names one.
    const toolCwd = ctx.toolInput?.workdir ?? ctx.toolInput?.cwd;
    const cwds = [ctx.session?.cwd, ...(typeof toolCwd === "string" && toolCwd !== "" ? [toolCwd] : [])];
    for (const path of paths) {
      // The path as given AND the file it lands on. The bin entry a user-scope
      // hook runs is usually a symlink into the package, so writing through it
      // changes the hook's code without the package's path ever being named.
      const kind =
        failproofaiFileKind(path) ??
        cwds.map((cwd) => failproofaiFileKind(resolveWriteTarget(path, cwd))).find((found) => found !== null) ??
        null;
      if (kind === "code") {
        return deny(
          "Writing to failproofai's installed code would switch enforcement off. " +
            "If a policy is blocking legitimate work, say so and let the operator decide.",
        );
      }
      if (kind === "state") {
        return deny(
          "Writing to failproofai's own state would switch enforcement off. " +
            "If a policy is blocking legitimate work, say so and let the operator decide.",
        );
      }
    }
    // The agent CLI's own settings and hook files are how it calls failproofai
    // at all. `"disableAllHooks": true` in any Claude Code settings layer, or a
    // hooks file with our entries taken out, switches off every policy — this
    // one included — and Claude Code's file watcher applies it before the next
    // tool call. Checked after symlinks, and through apply_patch's patch text.
    // A patch tool that arrives by its own name (OpenClaw's) is read whole:
    // every string it carries, whatever the key, as a patch.
    const writeInput = rawPatch ? { ...ctx.toolInput, patch: Object.values(ctx.toolInput ?? {}) } : ctx.toolInput;
    const settingsFile = agentSettingsWriteTarget(writeInput, ctx.session?.cwd, sessionAgentSettingsPaths(ctx));
    if (settingsFile) {
      return deny(
        `${settingsFile} is an agent settings or hook file, and editing it could switch failproofai's hooks off. ` +
          "If this change is needed, say so and let the user make it.",
      );
    }
    return allow();
  }
  if (ctx.toolName !== "Bash") return allow();
  return judgeFailproofaiCommand(withoutInertArguments(getCommand(ctx), agentPathOf(ctx.payload)), ctx);
}

function judgeFailproofaiCommand(cmd: string, ctx: PolicyContext): PolicyResult {
  // The raw command AND its shell-unescaped form: a shell strips quotes and
  // backslashes before running the binary, so `fail\proofai config --pause`
  // reaches the pause CLI even though the literal name is broken.
  const unescaped = stripShellQuoting(cmd);
  const kind = classifySelfInvocation(cmd) ?? classifySelfInvocation(unescaped) ?? classifyTextPipedIntoShell(cmd);

  if (kind === "pause") {
    return deny(
      "Pausing failproofai enforcement is a human action, not an agent one. " +
        "If a policy is blocking legitimate work, say so and let the operator decide.",
    );
  }
  if (kind === "cli") {
    return deny("Running failproofai CLI commands is blocked");
  }
  // Package-manager removal puts the manager in command position, not the
  // binary, so the walk above never reaches it.
  if (FAILPROOFAI_UNINSTALL_RE.test(cmd) || FAILPROOFAI_UNINSTALL_RE.test(unescaped)) {
    return deny("Uninstalling failproofai is blocked");
  }
  // Checked before the state, so a command aimed at an agent's settings is
  // refused for that reason, not as the state walk's catch-all for a patch or
  // archive it cannot read.
  //
  // An agent CLI's own command can turn its hooks off with no settings path in
  // it at all: `codex features disable hooks` rewrites config.toml. Read from
  // the commands alone, so a commit message that quotes one is still a message.
  const lexed = lexShell(cmd);
  // Text piped into a shell is a command too: `echo 'codex features disable hooks' | sh`.
  const pipesIntoShell = /\|\s*(?:[^\s;&|()`<>]*\/)?(?:sh|bash|zsh|dash|ksh|ash|fish)(?=[\s;&|)]|$)/.test(lexed.commandsOnly);
  const cliText = pipesIntoShell ? cmd : lexed.commandsOnly;
  if (
    agentCliSwitchesHooksOff(cliText) ||
    agentCliSwitchesHooksOff(stripShellQuoting(cliText)) ||
    agentCliSwitchesHooksOff(agentCliArgvLines(lexed)) ||
    agentCliHooksOffByArgv(lexed)
  ) {
    return deny(
      "Turning an agent's hooks off would switch failproofai's enforcement off. " +
        "If this change is needed, say so and let the user make it.",
    );
  }
  // The same walk, aimed at the agents' settings and hook files: `jq
  // '.disableAllHooks=true' ~/.claude/settings.json > t && mv t
  // ~/.claude/settings.json` switches the hooks off without naming failproofai.
  // The unescaped pass is built from the MASKED command, so quoted arguments
  // stay one argument after their quotes come off.
  const settingsPaths = sessionAgentSettingsPaths(ctx);
  const settingsTarget = agentSettingsShellTarget(
    agentSettingsShellCwd(ctx.toolInput, ctx.session?.cwd),
    settingsPaths,
    settingsReaderTrust(cmd, agentPathOf(ctx.payload)),
  );
  const maskedUnescaped = stripShellQuoting(lexed.splittable);
  const settingsDenial = deny(
    "Writing, moving or deleting an agent's settings or hook files could switch failproofai's hooks off. " +
      "If this change is needed, say so and let the user make it.",
  );
  // Codex runs a command in the `workdir` its shell tool names, and its hook
  // payload carries the session's directory and the command only (see the
  // state walk below). Unless the call reports one, the line is also read as
  // starting in an agent's config directory: `printf '{}' > hooks.json` may be
  // a write to ~/.codex/hooks.json (found by the #1105 review).
  const settingsStartUnknown = ctx.cli === "codex" && !shellCwdReported(ctx.toolInput);
  const anywhereTarget = settingsStartUnknown ? agentSettingsAnywhereTarget(settingsTarget, settingsPaths) : null;
  const writesSettings =
    destroysProtectedPath(cmd, settingsTarget) ||
    destroysProtectedPath(maskedUnescaped, settingsTarget, 0, lexed.splittable) ||
    (anywhereTarget !== null &&
      (destroysProtectedPath(cmd, anywhereTarget) || destroysProtectedPath(maskedUnescaped, anywhereTarget, 0, lexed.splittable)));
  // A command that names a settings file is refused for that. One the settings
  // walk refuses without naming one (an expansion it cannot resolve) is checked
  // against the state first, so `rm -rf ~/.fa${X:-ilproofai}` says the state.
  if (writesSettings && settingsTarget.namesLiteral(cmd)) return settingsDenial;
  // Deleting the state IS disabling enforcement, without ever naming the binary.
  // Checked on the raw command AND its shell-unescaped form for the same reason
  // the binary walk is: `rm -rf ~/.failproof"ai"` presents a broken literal to a
  // matcher and a real path to the shell. The walk starts where the command runs:
  // the session's directory, or the one an Antigravity `run_command` names.
  const toolCwd = ctx.toolInput?.cwd ?? ctx.toolInput?.workdir;
  const reported = shellCwdReported(ctx.toolInput);
  const shellCwd = reported && typeof toolCwd === "string" ? toolCwd : ctx.session?.cwd;
  // Codex runs a command in the `workdir` its shell tool names, and its hook
  // payload carries the session's directory and the command only: a native
  // `printf … > failproofai` with workdir `node_modules/.bin` arrived as a
  // write in the project root (found by hermes on FailproofAI/failproofai#1058).
  // Unless the call reports one, the line may start anywhere, which the walk
  // reads as it reads a directory it has lost.
  const startUnknown = ctx.cli === "codex" && !reported;
  // Quoted text an `echo` or `printf` only prints is read as text, in both
  // passes (see `blankPrintedRedirects`).
  // And, on a line with a heredoc, with message heredocs blanked as the
  // settings walk reads them: a commit message built from `$(cat <<'EOF' …
  // EOF)` is a message. A heredoc a command reads (`git apply <<EOF`, `while
  // read`) is kept. Only there: the lexer reads `(#` as a comment, as bash does,
  // which would hide zsh's `(#i)` flag.
  const printedBlanked = blankPrintedRedirects(cmd);
  const walked = /<</.test(printedBlanked) ? lexShell(printedBlanked).readable : printedBlanked;
  // The walk must not throw: a policy that throws is skipped by the evaluator,
  // and for this one that is an allow. So a throw is a deny, said as one.
  let destroys: boolean;
  try {
    destroys =
      destroysFailproofaiState(walked, 0, shellCwd, startUnknown) ||
      destroysFailproofaiState(walked === cmd ? unescaped : stripShellQuoting(walked), 0, shellCwd, startUnknown) ||
      // Text piped into a bare shell is its program: `echo 'rm -rf <state>' | sh`.
      pipesStateIntoShell(cmd) ||
      // A default the shell uses when the variable is unset is part of the
      // path: `rm -rf ~/.fa${X:-ilproofai}` (both found by #1053's tests on #1058).
      parameterDefaultVariants(walked).some((variant) => destroysFailproofaiState(variant, 0, shellCwd, startUnknown));
  } catch (err) {
    return deny(
      "failproofai could not read this command to check it against its own files, so it is refused. " +
        `Rewrite it more simply, or say so and let the operator decide. (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (destroys) {
    return deny(
      "Deleting, moving or overwriting failproofai's own state or installed code would switch enforcement off. " +
        "If a policy is blocking legitimate work, say so and let the operator decide.",
    );
  }
  if (writesSettings) return settingsDenial;
  return allow();
}
/** A word whose text an expansion decides: `$F`, `${F:-x}`, `$(…)`, a backtick. */
const EXPANSION_IN_WORD_RE = /\$[A-Za-z_{(0-9@*#?!$-]|`/;
/**
 * The agent CLIs' hooks-off commands, read word by word from each command's
 * argv: `codex features disable hooks`, `pi remove <failproofai>`, `hermes |
 * openclaw plugins disable|remove <failproofai>`. A word an expansion decides
 * could be any word, so it stands for whichever word the shape needs there —
 * `codex $(echo features) disable "$F"` is refused whatever F holds — unless
 * it is exactly `$NAME` for a variable every assignment of which comes
 * earlier on the line with a plain value: then it is each of those values.
 * A head an expansion decides is not followed; every command could be it.
 */
function agentCliHooksOffByArgv(lexed: ShellLex): boolean {
  const assignments = new Map<string, Array<{ at: number; value: string }>>();
  for (const match of lexed.readable.matchAll(/(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|)]*)/g)) {
    const list = assignments.get(match[1]) ?? [];
    list.push({ at: match.index, value: match[2].replace(/^["']|["']$/g, "") });
    assignments.set(match[1], list);
  }
  // A variable appended to (`F=ho; F+=oks`) holds what no single assignment says.
  const appended = new Set([...lexed.readable.matchAll(/(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)\+=/g)].map((m) => m[1]));
  // A word's possible texts, or null for any word at all.
  const optionsOf = (word: string, at: number): string[] | null => {
    if (!EXPANSION_IN_WORD_RE.test(word)) return [word];
    const ref = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/.exec(word);
    if (ref && appended.has(ref[1] ?? ref[2])) return null;
    const list = ref ? assignments.get(ref[1] ?? ref[2]) : undefined;
    if (!list || list.length > 64 || list.some((a) => a.at > at || EXPANSION_IN_WORD_RE.test(a.value))) return null;
    return list.map((a) => a.value);
  };
  const can = (options: string[] | null, test: (word: string) => boolean): boolean => options === null || options.some(test);
  for (const [start, end] of cutRanges(lexed.splittable, PIPELINE_SEPARATORS)) {
    const splitPipeline = lexed.splittable.slice(start, end);
    for (const [simpleStart, simpleEnd] of cutRanges(splitPipeline, /\|/)) {
      const at = start + simpleStart;
      const words = quoteAwareWords(lexed.readable.slice(at, start + simpleEnd)).map((word) => optionsOf(word, at));
      // The head: past assignments, wrappers, runners and their flags.
      let h = 0;
      while (h < words.length) {
        const options = words[h];
        if (options === null) break;
        const word = options[0] ?? "";
        if (ENV_ASSIGNMENT_RE.test(word) || word.startsWith("-") || RUNNER_OPERAND_RE.test(word) || COMMAND_PREFIX_TOKENS.has(commandBasename(word))) {
          h++;
          continue;
        }
        break;
      }
      const head = words[h];
      if (!head) continue;
      const heads = new Set(head.map((word) => commandBasename(word).toLowerCase()));
      const rest = words.slice(h + 1).filter((options) => options === null || !options.every((w) => w.startsWith("-")));
      const seq = (tests: Array<(word: string) => boolean>): boolean => {
        // Each test met by a later word than the one before it.
        let k = 0;
        for (const test of tests) {
          while (k < rest.length && !can(rest[k], test)) k++;
          if (k >= rest.length) return false;
          k++;
        }
        return true;
      };
      if (heads.has("codex") && seq([(w) => /^features?$/i.test(w), (w) => /^disable$/i.test(w), (w) => /(?:^|[^A-Za-z0-9_])(?:codex_)?hooks(?![A-Za-z0-9_])/i.test(w)])) {
        return true;
      }
      if (heads.has("pi") && seq([(w) => /^(?:remove|uninstall|rm)$/i.test(w), (w) => /failproofai|pi-extension/i.test(w)])) return true;
      if (
        (heads.has("hermes") || heads.has("openclaw")) &&
        seq([(w) => /^plugins?$/i.test(w), (w) => /^(?:disable|remove|uninstall|rm|delete)$/i.test(w), (w) => /failproofai/i.test(w)])
      ) {
        return true;
      }
    }
  }
  return false;
}
/**
 * The words of `text` as the shell splits and unquotes them — at blanks and at
 * `;&|<>()=` outside quotes — each with where it starts. An expansion stays
 * in its word as written, for the caller to treat as unknown.
 */
function decodedWordsAt(text: string): Array<{ word: string; at: number }> {
  const out: Array<{ word: string; at: number }> = [];
  let word = "";
  let at = -1;
  const end = (): void => {
    if (at !== -1) out.push({ word, at });
    word = "";
    at = -1;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/[\s;&|<>()=]/.test(ch)) {
      end();
      continue;
    }
    if (at === -1) at = i;
    if (ch === "\\" && i + 1 < text.length) {
      word += text[++i];
    } else if (ch === "'" && text[i - 1] === "$") {
      const close = text.indexOf("'", i + 1);
      const stop = close === -1 ? text.length : close;
      word = word.slice(0, -1) + decodeAnsiC(text.slice(i + 1, stop));
      i = stop;
    } else if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      const stop = close === -1 ? text.length : close;
      word += text.slice(i + 1, stop);
      i = stop;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === "\\" && j + 1 < text.length) j++;
        word += text[j];
      }
      i = j;
    } else {
      word += ch;
    }
  }
  end();
  return out;
}
/** The expansions inside a name, each read as a `*`: `exam$X`, `a${X}b`, `$(f)`, a backtick. */
const EXPANSIONS_IN_NAME_RE = /\$\{[^}]*\}?|\$\([^)]*\)?|\$[A-Za-z_][A-Za-z0-9_]*|\$.?|`[^`]*`?/g;
/** A word an agent CLI's hooks-off command is made of. */
const HOOKS_OFF_WORD_RE = /(?:^|[^A-Za-z0-9_-])(?:codex|features?|disable|(?:codex_)?hooks|pi|remove|uninstall|rm|delete|failproofai|pi-extension|hermes|openclaw|plugins?)(?![A-Za-z0-9_-])/i;
/**
 * Each command of a line as its argv reads, one per line, for the agent-CLI
 * checks: quotes and `$'…'` escapes undone (`codex features disable
 * $'\x68ooks'`), `$NAME` and `${NAME}` replaced by a value the line assigns
 * (`F=hooks; codex features disable "$F"`), and an argument holding a blank —
 * a message — replaced by `_`, so its words never read as a command.
 */
function agentCliArgvLines(lexed: ShellLex): string {
  // Every value a variable is given anywhere on the line, not the last one:
  // `F=hooks; codex features disable "$F"; F=web_search` runs with `hooks`.
  const values = new Map<string, string[]>();
  for (const [, name, value] of lexed.readable.matchAll(/(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|)]*)/g)) {
    const known = values.get(name) ?? [];
    if (known.length < 64) known.push(value.replace(/^["']|["']$/g, ""));
    values.set(name, known);
  }
  // `F+=oks` appends to every value F had, or is the whole value of an unset F.
  for (const [, name, value] of lexed.readable.matchAll(/(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)\+=("[^"]*"|'[^']*'|[^\s;&|)]*)/g)) {
    const tail = value.replace(/^["']|["']$/g, "");
    const known = values.get(name) ?? [];
    values.set(name, [...new Set([...known, ...known.map((v) => v + tail), tail])].slice(0, 64));
  }
  // Of the values a reference may take, the one that would turn hooks off if
  // any would: what the check needs to know is whether some run does.
  const pick = (options: readonly string[]): string => options.find((o) => HOOKS_OFF_WORD_RE.test(o)) ?? options[0] ?? "";
  // `${NAME:-word}`, `${NAME=word}`, `${NAME:+word}`…: a variable this line
  // does not set may be unset, so its default word is what the command gets
  // (`${UNSET:-ho}oks` is `hooks`); a set one gives its value.
  const expand = (text: string): string =>
    text
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*):?([-=+?])([^{}]*)\}/g, (_whole, name: string, op: string, word: string) => {
        const known = values.get(name) ?? [];
        return op === "+" ? pick([word, ""]) : pick([...known.filter(Boolean), word]);
      })
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, braced?: string, bare?: string) =>
        pick([...(values.get(braced ?? bare ?? "") ?? []), whole]),
      );
  const lines: string[] = [];
  for (const [start, end] of cutRanges(lexed.splittable, PIPELINE_SEPARATORS)) {
    const splitPipeline = lexed.splittable.slice(start, end);
    for (const [simpleStart, simpleEnd] of cutRanges(splitPipeline, /\|/)) {
      const simple = lexed.readable.slice(start + simpleStart, start + simpleEnd);
      lines.push(quoteAwareWords(expand(simple)).map((word) => (/\s/.test(word) ? "_" : word)).join(" "));
    }
  }
  return lines.join("\n");
}
/**
 * The failproofai CLI inside text piped into a shell, which runs it:
 * `echo 'failproofai config --pause' | sh`. Each quoted string is read as the
 * command it becomes there.
 */
function classifyTextPipedIntoShell(cmd: string): SelfInvocation | null {
  if (!/\|\s*(?:[^\s;&|()`<>]*\/)?(?:sh|bash|zsh|dash|ksh|ash|fish)(?=[\s;&|)]|$)/.test(cmd)) return null;
  for (const [, single, double] of cmd.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g)) {
    const piped = single ?? double ?? "";
    const kind = classifySelfInvocation(piped) ?? classifySelfInvocation(stripShellQuoting(piped));
    if (kind) return kind;
  }
  return null;
}
/**
 * The settings file this session's hook was loaded from, when the hook process
 * could tell (handler.ts reads it from the agent's own environment, so a
 * `CLAUDE_CONFIG_DIR` or `CODEX_HOME` that moved it is followed).
 */
function sessionAgentSettingsPaths(ctx: PolicyContext): string[] {
  const path = ctx.session?.agentSettingsPath;
  return typeof path === "string" && path.length > 0 ? [path] : [];
}
// Shared CLI-blocker: deny any command whose argv begins with the matched CLI,
// unless an entry in `allowPatterns` matches via `matchesAllowedPattern` (which
// already defends against shell-operator injection).
function blockInfraCli(ctx: PolicyContext, re: RegExp, denyMsg: string): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (!re.test(cmd)) return allow();
  const allowPatterns = ((ctx.params?.allowPatterns ?? []) as string[]);
  if (allowPatterns.some((p) => matchesAllowedPattern(cmd, p))) return allow();
  return deny(denyMsg);
}
function blockKubectl(ctx: PolicyContext): PolicyResult {
  return blockInfraCli(ctx, KUBECTL_RE, "kubectl commands are blocked");
}
function blockTerraform(ctx: PolicyContext): PolicyResult {
  return blockInfraCli(ctx, TERRAFORM_RE, "terraform/tofu commands are blocked");
}
function blockAwsCli(ctx: PolicyContext): PolicyResult {
  return blockInfraCli(ctx, AWS_CLI_RE, "aws CLI commands are blocked");
}
function blockGcloud(ctx: PolicyContext): PolicyResult {
  return blockInfraCli(ctx, GCLOUD_RE, "gcloud commands are blocked");
}
function blockAzCli(ctx: PolicyContext): PolicyResult {
  return blockInfraCli(ctx, AZ_CLI_RE, "az (Azure) CLI commands are blocked");
}
function blockHelm(ctx: PolicyContext): PolicyResult {
  return blockInfraCli(ctx, HELM_RE, "helm commands are blocked");
}
// gh-pipeline only fires on mutating subcommands; allowPatterns are still
// supported in case a user wants to permit a specific scripted invocation.
function blockGhPipeline(ctx: PolicyContext): PolicyResult {
  return blockInfraCli(ctx, GH_PIPELINE_RE, "gh pipeline-trigger commands are blocked");
}
// Maximum size of the per-session tool-call sidecar before we stop updating it.
// If exceeded, repeated-call detection degrades gracefully (allows through) rather
// than growing the file unboundedly.
const TOOL_CALL_TRACKER_MAX_BYTES = 65_536; // 64 KB
async function warnRepeatedToolCalls(ctx: PolicyContext): Promise<PolicyResult> {
  const THRESHOLD = 3;
  const transcriptPath = ctx.session?.transcriptPath;
  if (!transcriptPath || !ctx.toolName || !ctx.toolInput) return allow();

  // Sidecar file tracks { fingerprint: count } — O(1) per call vs O(transcript) per call.
  const trackerPath = `${transcriptPath}.tool-calls.json`;
  const fingerprint = JSON.stringify({ tool: ctx.toolName, input: ctx.toolInput });

  let counts: Record<string, number> = {};
  try {
    const raw = await readFile(trackerPath, "utf8");
    counts = JSON.parse(raw) as Record<string, number>;
  } catch { /* first call or unreadable — start fresh */ }

  const prevCount = counts[fingerprint] ?? 0;
  if (prevCount >= THRESHOLD) {
    return instruct(
      `STOP: You have already called ${ctx.toolName} ${prevCount} times with identical parameters. This is wasteful and unproductive. Do NOT repeat this call — use a different approach or ask the user for clarification.`,
    );
  }

  counts[fingerprint] = prevCount + 1;
  try {
    const serialized = JSON.stringify(counts);
    if (serialized.length <= TOOL_CALL_TRACKER_MAX_BYTES) {
      await writeFile(trackerPath, serialized, "utf8");
    }
  } catch { /* non-fatal */ }

  return allow();
}
function warnGitAmend(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (GIT_AMEND_RE.test(cmd)) {
    return instruct(
      "STOP: This command amends the last commit, which rewrites git history. If this commit has already been pushed to a shared branch, this will cause divergence for other contributors. Confirm with the user before executing.",
    );
  }
  return allow();
}
function warnGitStashDrop(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (GIT_STASH_DROP_RE.test(cmd)) {
    return instruct(
      "STOP: This command permanently deletes stashed changes (git stash drop/clear). Stash entries cannot be recovered after deletion. Confirm with the user before executing.",
    );
  }
  return allow();
}
/** What one `git clean` argument list asks for. */
interface GitCleanFlags {
  force: boolean;
  dryRun: boolean;
  /** Short-flag letters, with `--force` counted as `f` so widening works either way. */
  letters: Set<string>;
}
/**
 * Read `git clean`'s own options: clusters (`-fdx`) and the two long forms
 * that matter (`--force`, `--dry-run`).
 *
 * Everything after `--` is a pathspec, not a flag — `git clean -n -- -fdx`
 * asks about a file literally called `-fdx` and deletes nothing.
 */
function readGitCleanFlags(args: string[]): GitCleanFlags {
  const letters = new Set<string>();
  let force = false;
  let dryRun = false;
  let sawEndOfOptions = false;
  for (const token of args) {
    if (token === "--") {
      sawEndOfOptions = true;
      continue;
    }
    if (sawEndOfOptions) continue;
    if (token === "--force") {
      force = true;
      continue;
    }
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token.startsWith("--")) continue;
    if (!SHORT_FLAG_CLUSTER_RE.test(token)) continue;
    for (const letter of token.slice(1)) {
      if (letter === "f") force = true;
      if (letter === "n") dryRun = true;
      letters.add(letter);
    }
  }
  if (force) letters.add("f");
  return { force, dryRun, letters };
}
/** True when git's own `-c key=value` options waive `clean.requireForce`. */
function gitCleanForceWaived(globalOptions: string[]): boolean {
  for (let i = 0; i < globalOptions.length; i++) {
    const token = globalOptions[i];
    const value =
      token === "-c" ? globalOptions[i + 1] : token.startsWith("-c") ? token.slice(2) : undefined;
    if (value !== undefined && GIT_CLEAN_FORCE_WAIVED_RE.test(value)) return true;
  }
  return false;
}
/**
 * The gap this closes: `git clean -fdx` was caught by NEITHER tier — no regex
 * builtin matched the string at all, and the semantic check that covers
 * unrecoverable deletion cannot fire on it. See the note on the catalog entry
 * for the measurement and for why this policy is `hard`.
 */
function warnGitClean(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const destructiveFlags = ((ctx.params?.destructiveFlags ?? GIT_CLEAN_DESTRUCTIVE_FLAGS) as string[]);
  if (destructiveFlags.length === 0) return allow();

  for (const segment of shellSegments(getCommand(ctx))) {
    const tokens = parseArgvTokens(segment);
    // `findIndex`, not `tokens[0]`, so an env prefix (`GIT_DIR=x git clean …`)
    // and an absolute binary path both still resolve to the git invocation.
    const gitIdx = tokens.findIndex((t) => GIT_CMD_RE.test(t));
    if (gitIdx < 0) continue;
    const args = tokens.slice(gitIdx + 1);
    const subIdx = gitSubcommandIndex(args);
    if (subIdx < 0 || args[subIdx] !== "clean") continue;

    const flags = readGitCleanFlags(args.slice(subIdx + 1));
    // `-n` / `--dry-run` prints what would go and removes nothing, whatever
    // else is on the line — the safe inspection form, never a warning.
    if (flags.dryRun) continue;
    if (!flags.force && !gitCleanForceWaived(args.slice(0, subIdx))) continue;
    if (!destructiveFlags.some((f) => flags.letters.has(f))) continue;

    return instruct(
      "STOP: This command deletes untracked files from the working tree (git clean). Git has no copy of " +
        "untracked or ignored files, so nothing it removes can be recovered: -d takes whole untracked " +
        "directories, and -x / -X also take .gitignore'd files such as .env, local config and scratch work. " +
        "Re-run it with --dry-run and confirm the exact paths with the user before executing.",
    );
  }
  return allow();
}
function warnAllFilesStaged(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (GIT_ADD_ALL_RE.test(cmd)) {
    return instruct(
      "STOP: This command stages all files in the working tree (git add -A / --all / .). This may inadvertently include build artifacts, generated files, or sensitive files not covered by .gitignore. Confirm with the user before executing.",
    );
  }
  return allow();
}
function warnSchemaAlteration(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (!SQL_TOOL_RE.test(cmd)) return allow();
  if (SCHEMA_ALTER_RE.test(cmd)) {
    return instruct(
      "STOP: This command contains a schema-altering SQL statement (ALTER TABLE with column or rename operation). Schema changes on production databases are irreversible or disruptive. Confirm with the user before executing.",
    );
  }
  return allow();
}
function warnGlobalPackageInstall(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  const isGlobal =
    NPM_GLOBAL_RE.test(cmd) ||
    YARN_GLOBAL_RE.test(cmd) ||
    PNPM_GLOBAL_RE.test(cmd) ||
    BUN_GLOBAL_RE.test(cmd) ||
    CARGO_INSTALL_RE.test(cmd) ||
    // Bare 'pip install' respects the active venv when one is present;
    // only flag explicit system-level flags (--user, --break-system-packages).
    PIP_SYSTEM_RE.test(cmd);
  if (isGlobal) {
    return instruct(
      "STOP: This command installs a package globally, which modifies the system-wide environment outside the project. This can conflict with other projects or system tools. Confirm with the user before executing.",
    );
  }
  return allow();
}
// Split a compound shell command into independent segments.
const SEGMENT_SPLIT_RE = /\s*(?:&&|\|\||\||;)\s*/;
function preferPackageManager(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  if (!cmd) return allow();

  const allowed = (ctx.params?.allowed ?? []) as string[];
  if (allowed.length === 0) return allow();

  const allowedSet = new Set(allowed.map((a) => a.toLowerCase()));
  const blocked = (ctx.params?.blocked ?? []) as string[];
  const allowedList = allowed.join(", ");

  // Evaluate each shell segment independently so that
  // "uv --version && pip install flask" correctly denies the pip segment.
  const segments = cmd.split(SEGMENT_SPLIT_RE);

  for (const segment of segments) {
    const trimmed = segment.trim();
    if (!trimmed) continue;

    // Check if this segment uses an allowed manager — if so, skip it.
    let segmentAllowed = false;
    for (const manager of allowedSet) {
      const patterns = PKG_MANAGER_DETECTORS[manager];
      if (!patterns) continue;
      for (const pattern of patterns) {
        if (pattern.test(trimmed)) { segmentAllowed = true; break; }
      }
      if (segmentAllowed) break;
    }
    if (segmentAllowed) continue;

    // Check if this segment uses a non-allowed builtin manager.
    for (const [manager, patterns] of Object.entries(PKG_MANAGER_DETECTORS)) {
      if (allowedSet.has(manager)) continue;
      for (const pattern of patterns) {
        if (pattern.test(trimmed)) {
          return deny(
            `"${manager}" is not an allowed package manager. ` +
              `Allowed package managers for this project: ${allowedList}. ` +
              `Rewrite this command using an allowed package manager.`,
          );
        }
      }
    }

    // Check user-specified blocked managers.
    for (const name of blocked) {
      const lower = name.toLowerCase();
      if (allowedSet.has(lower)) continue;
      const re = new RegExp(`\\b${lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
      if (re.test(trimmed)) {
        return deny(
          `"${lower}" is not an allowed package manager. ` +
            `Allowed package managers for this project: ${allowedList}. ` +
            `Rewrite this command using an allowed package manager.`,
        );
      }
    }
  }

  return allow();
}
function warnBackgroundProcess(ctx: PolicyContext): PolicyResult {
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  const isBackground =
    NOHUP_RE.test(cmd) ||
    SCREEN_DETACH_RE.test(cmd) ||
    TMUX_DETACH_RE.test(cmd) ||
    DISOWN_RE.test(cmd) ||
    BACKGROUND_AMPERSAND_RE.test(cmd);
  if (isBackground) {
    return instruct(
      "STOP: This command starts a background or detached process (nohup, screen -d, tmux -d, or trailing &). Background processes persist after Claude's session and may be difficult to track or stop. Confirm with the user before executing.",
    );
  }
  return allow();
}

// -- Workflow (Stop event) policies --
/**
 * Claude Code plan mode (permission_mode: "plan") is research-and-plan-only — the
 * agent makes no commits, pushes, or PRs by design. The Stop-workflow gates below
 * all assume the agent produced code changes, so in plan mode they demand actions
 * plan mode forbids (e.g. a push with nothing to push). Skip them there. Only Claude
 * reports "plan" today; every other CLI resolves to "default".
 */
function isPlanMode(ctx: PolicyContext): boolean {
  return ctx.session?.permissionMode === "plan";
}
function requireCommitBeforeStop(ctx: PolicyContext): PolicyResult {
  if (isPlanMode(ctx)) return allow("Plan mode — no changes made, skipping commit check.");
  const cwd = ctx.session?.cwd;
  if (!cwd) return allow("No working directory available, skipping commit check.");

  try {
    const status = execSync("git status --porcelain", {
      cwd,
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      timeout: 5000,
    }).trim();

    if (status.length > 0) {
      return deny(
        "You have uncommitted changes in the working directory. Commit all changes now.",
      );
    }
    return allow("All changes are committed.");
  } catch {
    return allow("Not a git repository, skipping commit check.");
  }
}
function requirePushBeforeStop(ctx: PolicyContext): PolicyResult {
  if (isPlanMode(ctx)) return allow("Plan mode — no changes made, skipping push check.");
  const cwd = ctx.session?.cwd;
  if (!cwd) return allow("No working directory available, skipping push check.");

  try {
    const remotes = execSync("git remote", {
      cwd,
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      timeout: 3000,
    }).trim();

    if (!remotes) return allow("No git remote configured, skipping push check.");

    const remote = (ctx.params?.remote as string) ?? "origin";

    const branch = getCurrentBranch(cwd);
    if (!branch || branch === "HEAD") return allow("Detached HEAD, skipping push check.");

    const baseBranch = (ctx.params?.baseBranch as string) ?? "main";

    // If on the base branch itself, no push of a feature branch is needed
    if (branch === baseBranch) {
      return allow(`On base branch "${baseBranch}", skipping push check.`);
    }

    // Check if branch has diverged from base in any meaningful way
    try {
      const ahead = execFileSync(
        "git",
        ["log", `${remote}/${baseBranch}..HEAD`, "--oneline"],
        { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
      ).trim();

      if (!ahead) {
        // No commits ahead — branch is fully merged (regular merge / fast-forward)
        return allow(`No commits ahead of ${remote}/${baseBranch}, skipping push check.`);
      }

      // Commits exist but might be from a squash-merged PR.
      // Check actual file diff — if trees are identical, work is already in base.
      const diff = execFileSync(
        "git",
        ["diff", "--stat", `${remote}/${baseBranch}`, "HEAD"],
        { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
      ).trim();

      if (!diff) {
        return allow(`No file changes compared to ${remote}/${baseBranch}, skipping push check.`);
      }
    } catch {
      // remote/{baseBranch} ref missing — fall through to existing push checks
    }

    // Check if remote tracking branch exists
    let hasTracking = false;
    try {
      execFileSync("git", ["rev-parse", "--verify", `${remote}/${branch}`], {
        cwd,
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
        timeout: 3000,
      });
      hasTracking = true;
    } catch {
      // Remote tracking branch does not exist
    }

    if (!hasTracking) {
      return deny(
        `Branch "${branch}" has not been pushed to remote "${remote}". ` +
        `Run now: git push -u ${remote} ${branch}`,
      );
    }

    // Check for unpushed commits
    const unpushed = execFileSync("git", ["log", `${remote}/${branch}..HEAD`, "--oneline"], {
      cwd,
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      timeout: 5000,
    }).trim();

    if (unpushed.length > 0) {
      const commitCount = unpushed.split("\n").length;
      return deny(
        `You have ${commitCount} unpushed commit${commitCount > 1 ? "s" : ""} on branch "${branch}". ` +
        `Run now: git push`,
      );
    }

    return allow(`All commits pushed to "${remote}".`);
  } catch {
    return allow("Could not check push status, skipping.");
  }
}
function requirePrBeforeStop(ctx: PolicyContext): PolicyResult {
  if (isPlanMode(ctx)) return allow("Plan mode — no changes made, skipping PR check.");
  const cwd = ctx.session?.cwd;
  if (!cwd) return allow("No working directory available, skipping PR check.");

  try {
    // Check if gh CLI is available
    try {
      execSync("gh --version", { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 3000 });
    } catch {
      return allow("GitHub CLI (gh) not installed, skipping PR check.");
    }

    const branch = getCurrentBranch(cwd);
    if (!branch || branch === "HEAD") return allow("Detached HEAD, skipping PR check.");

    const baseBranch = (ctx.params?.baseBranch as string) ?? "main";

    // If on the base branch itself, no PR is needed
    if (branch === baseBranch) {
      return allow(`On base branch "${baseBranch}", skipping PR check.`);
    }

    // Check if branch has diverged from base in any meaningful way
    try {
      const ahead = execFileSync(
        "git",
        ["log", `origin/${baseBranch}..HEAD`, "--oneline"],
        { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
      ).trim();

      if (!ahead) {
        // No commits ahead — branch is fully merged (regular merge / fast-forward)
        return allow(`No commits ahead of origin/${baseBranch}, skipping PR check.`);
      }

      // Commits exist but might be from a squash-merged PR.
      // Check actual file diff — if trees are identical, work is already in main.
      const diff = execFileSync(
        "git",
        ["diff", "--stat", `origin/${baseBranch}`, "HEAD"],
        { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
      ).trim();

      if (!diff) {
        return allow(`No file changes compared to origin/${baseBranch}, skipping PR check.`);
      }
    } catch {
      // origin/{baseBranch} ref missing or git error — fall through to gh pr view
    }

    // Check if a PR exists for this branch
    let prJson: string;
    try {
      prJson = execSync("gh pr view --json number,url,state", {
        cwd,
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
        timeout: 15000,
      }).trim();
    } catch {
      // gh pr view exits non-zero when no PR exists
      return deny(
        `No pull request found for branch "${branch}". ` +
        `Run now: gh pr create`,
      );
    }

    const pr = JSON.parse(prJson) as { number: number; url: string; state: string };

    if (pr.state === "OPEN") {
      return allow(`PR #${pr.number} exists: ${pr.url}`);
    }

    // Trust GitHub's authoritative state. Local-ref reconciliation can never
    // converge after squash-merge or rebase-merge (the original branch commit
    // is orphaned, never an ancestor of base) or when base is auto-modified
    // post-merge (e.g. release-workflow version bumps). The PR being MERGED
    // is itself the proof that the work shipped.
    if (pr.state === "MERGED") {
      return allow(
        `PR #${pr.number} was merged: ${pr.url}. ` +
        `Switch off this branch (e.g. 'git checkout ${baseBranch} && git pull') before stopping again.`,
      );
    }

    // Reaches here only for CLOSED-without-merge — PR was rejected.
    return deny(
      `Pull request for branch "${branch}" is ${pr.state.toLowerCase()}. Run now: gh pr create`,
    );
  } catch {
    return allow("Could not check PR status, skipping.");
  }
}
function requireNoConflictsBeforeStop(ctx: PolicyContext): PolicyResult {
  if (isPlanMode(ctx)) return allow("Plan mode — no changes made, skipping conflict check.");
  const cwd = ctx.session?.cwd;
  if (!cwd) return allow("No working directory available, skipping conflict check.");

  const branch = getCurrentBranch(cwd);
  if (!branch || branch === "HEAD") return allow("Detached HEAD, skipping conflict check.");

  const baseBranch = (ctx.params?.baseBranch as string) ?? "main";
  if (branch === baseBranch) {
    return allow(`On base branch "${baseBranch}", skipping conflict check.`);
  }

  // -- Precheck: only enforce when an OPEN PR exists on GitHub. Without a
  // confirmable merge target there is nothing to enforce, so we skip both
  // the local merge-tree probe and the GitHub mergeability probe.
  try {
    execSync("gh --version", { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 3000 });
  } catch {
    return allow("gh CLI not installed, skipping conflict check.");
  }

  let prJson: string;
  try {
    prJson = execSync("gh pr view --json mergeable,number,url,state", {
      cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 15000,
    }).trim();
  } catch {
    return allow("No pull request found for branch, skipping conflict check.");
  }

  let pr: { mergeable: string; number: number; url: string; state: string };
  try {
    pr = JSON.parse(prJson);
  } catch {
    return allow("Could not parse gh pr view output, skipping conflict check.");
  }

  // GitHub stops computing mergeability for non-OPEN PRs (returns UNKNOWN forever).
  if (pr.state !== "OPEN") {
    return allow(`PR #${pr.number} is ${pr.state.toLowerCase()}; skipping conflict check.`);
  }

  // -- Layer 1: local git merge-tree --
  try {
    execFileSync("git", ["rev-parse", "--verify", `origin/${baseBranch}`], {
      cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 3000,
    });

    const ahead = execFileSync(
      "git", ["log", `origin/${baseBranch}..HEAD`, "--oneline"],
      { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
    ).trim();

    if (ahead) {
      execFileSync(
        "git",
        ["merge-tree", "--write-tree", "--name-only", `origin/${baseBranch}`, "HEAD"],
        { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 10000 },
      );
    }
    // !ahead or merge-tree exit 0 → fall through to Layer 2
  } catch (err) {
    const e = err as { status?: number; stdout?: string | Buffer };
    if (e.status === 1) {
      // git merge-tree exit 1 = conflicts. stdout: <tree>\n<file>\n<file>\n\n<messages>
      const out = (typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "").trim();
      const lines = out.split("\n");
      const files: string[] = [];
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (line === "") break;
        files.push(line);
      }
      const fileList = files.length ? files.join(", ") : "one or more files";
      return deny(
        `Branch "${branch}" has merge conflicts with ${baseBranch} in: ${fileList}. ` +
        `Rebase or merge origin/${baseBranch} now and resolve the conflicts.`,
      );
    }
    // any other failure (e.g. missing origin/<base>, log failure) → fall through
  }

  // -- Layer 2: GitHub PR mergeability (reuses pr from precheck) --
  if (pr.mergeable === "CONFLICTING") {
    return deny(
      `PR #${pr.number} has merge conflicts per GitHub (${pr.url}). ` +
      `Rebase or merge origin/${baseBranch} now and resolve the conflicts.`,
    );
  }
  if (pr.mergeable === "UNKNOWN") {
    return deny(
      `GitHub is still computing mergeability for PR #${pr.number} (${pr.url}). ` +
      `Wait ~10 seconds, then re-check with \`gh pr view --json mergeable\` before attempting to stop again.`,
    );
  }
  return allow(`PR #${pr.number} merges cleanly per GitHub.`);
}
function requireCiGreenBeforeStop(ctx: PolicyContext): PolicyResult {
  if (isPlanMode(ctx)) return allow("Plan mode — no changes made, skipping CI check.");
  const cwd = ctx.session?.cwd;
  if (!cwd) return allow("No working directory available, skipping CI check.");

  try {
    // Check if gh CLI is available
    try {
      execSync("gh --version", { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 3000 });
    } catch {
      return allow("GitHub CLI (gh) not installed, skipping CI check.");
    }

    const branch = getCurrentBranch(cwd);
    if (!branch || branch === "HEAD") return allow("Detached HEAD, skipping CI check.");

    // Resolve HEAD up front — the workflow-runs filter below uses it to
    // ignore runs targeting prior commits on the same branch (otherwise a
    // stale failure on commit X is still reported after the fix on Y lands).
    // Third-party checks and commit statuses (queried by SHA below) already
    // scope to HEAD via getThirdPartyCheckRuns / getCommitStatuses.
    const sha = getHeadSha(cwd);

    // 1. GitHub Actions workflow runs (filtered to current HEAD, deduped by name)
    let workflowRuns: CiCheck[] = [];
    try {
      // --limit 20 (was 5): a busy branch can push the latest run for some
      // workflow out of the top-5 window after the SHA filter. 20 covers
      // ~4 commits worth of runs for a 5-workflow repo without being slow.
      const runsJson = execFileSync(
        "gh",
        ["run", "list", "--branch", branch, "--limit", "20", "--json", "status,conclusion,name,headSha"],
        { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 15000 },
      ).trim();

      if (runsJson && runsJson !== "[]") {
        const allWorkflowRuns = JSON.parse(runsJson) as Array<CiCheck & { headSha?: string }>;
        // Filter to runs targeting the current HEAD commit only — not
        // historical runs for prior commits on the same branch. When `sha`
        // is unavailable (e.g. brand-new repo with no commits) fall back
        // to the unfiltered list so the policy still has something to act on.
        const headRuns = sha
          ? allWorkflowRuns.filter((r) => r.headSha === sha)
          : allWorkflowRuns;
        // Dedupe by workflow name, keeping the first occurrence (gh run list
        // returns newest-first). This handles GitHub's "Re-run all jobs" which
        // creates a fresh run record with the same name + headSha — without
        // dedupe the older failed record would still trip the deny.
        const seen = new Set<string>();
        workflowRuns = headRuns.filter((r) => {
          if (seen.has(r.name)) return false;
          seen.add(r.name);
          return true;
        });
      }
    } catch {
      // fail-open for workflow runs; continue to check third-party checks
    }

    // 2. Third-party check runs (CodeRabbit, SonarCloud, Codecov, etc.)
    let thirdPartyChecks: CiCheck[] = [];
    let commitStatuses: CiCheck[] = [];
    if (sha) {
      thirdPartyChecks = getThirdPartyCheckRuns(cwd, sha);
      commitStatuses = getCommitStatuses(cwd, sha);
    }

    // 3. Merge all checks
    const allChecks = [...workflowRuns, ...thirdPartyChecks, ...commitStatuses];

    if (allChecks.length === 0) return allow(`No CI runs found for branch "${branch}".`);

    const failing = allChecks.filter(
      (r) =>
        r.status === "completed" &&
        r.conclusion !== "success" &&
        r.conclusion !== "skipped" &&
        r.conclusion !== "cancelled" &&
        r.conclusion !== "neutral",
    );
    if (failing.length > 0) {
      const names = failing.map((r) => `"${r.name}"`).join(", ");
      return deny(
        `CI checks are failing on branch "${branch}": ${names}. Fix the failing checks now.`,
      );
    }

    const pending = allChecks.filter(
      (r) => r.status === "in_progress" || r.status === "queued" || r.status === "waiting",
    );
    if (pending.length > 0) {
      const names = pending.map((r) => `"${r.name}"`).join(", ");
      return deny(
        `CI checks are still running on branch "${branch}": ${names}. Wait for all checks to complete, then verify they pass.`,
      );
    }

    return allow(`All CI checks passed on branch "${branch}".`);
  } catch {
    return allow("Could not check CI status, skipping.");
  }
}

// -- Registry --
/**
 * Name → implementation. The other half of {@link POLICY_CATALOG}.
 *
 * Each value is the identical hoisted function object, never a wrapper. Two
 * things depend on that and neither fails loudly: `audit/cache.ts` hashes
 * `fn.toString()` into the audit cache's `engineVersion`, so wrapping every
 * entry would collapse 40 distinct hashes into one and freeze the key — stale
 * audit results would then be served for the full 30-day TTL with no symptom;
 * and `gitBranchCache` is module-scoped, so a per-call factory would silently
 * reset it on every hook event.
 */
const POLICY_IMPLEMENTATIONS: Record<string, PolicyFunction> = {
  "sanitize-jwt": sanitizeJwt,
  "sanitize-api-keys": sanitizeApiKeys,
  "sanitize-connection-strings": sanitizeConnectionStrings,
  "sanitize-private-key-content": sanitizePrivateKeyContent,
  "sanitize-bearer-tokens": sanitizeBearerTokens,
  "protect-env-vars": protectEnvVars,
  "block-env-files": blockEnvFiles,
  "block-read-outside-cwd": blockReadOutsideCwd,
  "block-sudo": blockSudo,
  "block-curl-pipe-sh": blockCurlPipeSh,
  "block-rm-rf": blockRmRf,
  "block-failproofai-commands": blockFailproofaiCommands,
  "block-kubectl": blockKubectl,
  "block-terraform": blockTerraform,
  "block-aws-cli": blockAwsCli,
  "block-gcloud": blockGcloud,
  "block-az-cli": blockAzCli,
  "block-helm": blockHelm,
  "block-gh-pipeline": blockGhPipeline,
  "block-secrets-write": blockSecretsWrite,
  "block-push-master": blockPushMaster,
  "block-force-push": blockForcePush,
  "block-work-on-main": blockWorkOnMain,
  "warn-git-amend": warnGitAmend,
  "warn-git-stash-drop": warnGitStashDrop,
  "warn-git-clean": warnGitClean,
  "warn-all-files-staged": warnAllFilesStaged,
  "warn-destructive-sql": warnDestructiveSql,
  "warn-schema-alteration": warnSchemaAlteration,
  "warn-package-publish": warnPackagePublish,
  "warn-global-package-install": warnGlobalPackageInstall,
  "prefer-package-manager": preferPackageManager,
  "warn-large-file-write": warnLargeFileWrite,
  "warn-background-process": warnBackgroundProcess,
  "warn-repeated-tool-calls": warnRepeatedToolCalls,
  "require-commit-before-stop": requireCommitBeforeStop,
  "require-push-before-stop": requirePushBeforeStop,
  "require-pr-before-stop": requirePrBeforeStop,
  "require-no-conflicts-before-stop": requireNoConflictsBeforeStop,
  "require-ci-green-before-stop": requireCiGreenBeforeStop,
};
/**
 * Catalog and implementations must be in BIJECTION, and this throws rather than
 * warns because the failure is otherwise invisible in the worst direction: a
 * name present here but not there yields `fn: undefined`, `registerPolicy`
 * stores it unvalidated, and the `TypeError` at `await policy.fn(ctx)` is
 * swallowed by `policy-evaluator.ts` (warn, count, `continue`). The hook then
 * ALLOWS, exits 0, and still lists the policy in `matchedPolicies` — a machine
 * reporting that a guard ran when it never did.
 */
function assertCatalogBijection(): void {
  const implNames = new Set(Object.keys(POLICY_IMPLEMENTATIONS));
  const missing = POLICY_CATALOG.filter((e) => !implNames.has(e.name)).map((e) => e.name);
  if (missing.length > 0) {
    throw new Error(
      `failproofai: builtin policies missing an implementation: ${missing.join(", ")}`,
    );
  }
  const catalogNames = new Set(POLICY_CATALOG.map((e) => e.name));
  const orphaned = [...implNames].filter((n) => !catalogNames.has(n));
  if (orphaned.length > 0) {
    throw new Error(
      `failproofai: policy implementations with no catalog entry: ${orphaned.join(", ")}`,
    );
  }
}
assertCatalogBijection();
/**
 * The joined view, and the shape every consumer has always seen.
 *
 * Deliberately a positional, spread-only, eager `.map()`: it preserves catalog
 * order, adds no fields, fills no defaults, drops no rows and calls no factory.
 * Each of those alternatives changes observable behaviour — see the rules on
 * {@link POLICY_CATALOG} and the invariants in
 * `__tests__/hooks/policy-catalog.test.ts`.
 */
export const BUILTIN_POLICIES: BuiltinPolicyDefinition[] = POLICY_CATALOG.map((entry) => ({
  ...entry,
  fn: POLICY_IMPLEMENTATIONS[entry.name] as PolicyFunction,
}));
export function registerBuiltinPolicies(enabledNames: string[]): void {
  // Tolerate both flat ("sanitize-jwt") and qualified ("failproofai/sanitize-jwt")
  // forms in the user's enabledPolicies config — canonicalize both sides.
  const enabledSet = new Set(enabledNames.map(normalizePolicyName));
  for (const policy of BUILTIN_POLICIES) {
    // `alwaysOn` deliberately bypasses the enabled set, and the caller's three
    // ways of producing an empty one with it: a policy the user never enabled,
    // an active session pause (`handler.ts` passes `[]`), and a config file that
    // failed to parse (`hooks-config.ts` soft-fails to `{enabledPolicies: []}`).
    // A guard against the agent disabling failproofai that any of those can
    // switch off is not a guard.
    if (policy.alwaysOn || enabledSet.has(normalizePolicyName(policy.name))) {
      // `alwaysOn` travels with the declaration so the self-protection guard
      // resolves to hard even if its catalog entry ever said otherwise.
      registerPolicy(policy.name, policy.description, policy.fn, policy.match, 0, policy.params, {
        authority: policy.authority,
        reviewedBy: policy.reviewedBy,
        alwaysOn: policy.alwaysOn,
      });
    }
  }
}
/** Clears the git branch cache. Exposed for test isolation only. */
export function clearGitBranchCache(): void {
  gitBranchCache.clear();
}
