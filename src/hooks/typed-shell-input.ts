/**
 * Text an agent types into a shell that is already running.
 *
 * Codex's `write_stdin` and Copilot's `write_bash` / `write_powershell` send
 * keystrokes to a shell an earlier call started. They are canonicalized to
 * `Bash` so the shell policies judge them, but their text is not in `command`,
 * the one field those policies read: Codex sends it as `chars`
 * (`{session_id, chars}`, codex-cli 0.172) and Copilot as `input`
 * (`{shellId, input, delay}`, Copilot CLI 1.0.114). With `command` empty every
 * shell policy allowed what was typed.
 *
 * So `handler.ts` moves the text into `command`, as far as it can be read as
 * whole command lines, and refuses the rest:
 *   - An empty write reads a shell's output (Codex polls that way): nothing to judge.
 *   - Text that ends a line is the lines it runs.
 *   - Keys alone (Ctrl-C, Ctrl-D, an arrow key, Enter) add no text of their own;
 *     a line they bring back from history was judged when it was first typed.
 *   - Everything else is refused: text that does not end its command (no line
 *     end, a trailing backslash, an open quote or heredoc), because the
 *     shell runs it once a later write adds the rest, which is then judged
 *     without it (`rm -rf ~/.fail` now, `proofai` and Enter next); and text
 *     mixed with editing keys (Tab completion, Ctrl-W, Ctrl-Y, a cursor key),
 *     because the line the shell runs is then not the text sent.
 *
 * Text typed into a program the shell started (a REPL, an editor) is judged as
 * shell text too: the payload does not say what reads it.
 *
 * Live codex-cli 0.172 runs no hook at all for `write_stdin`, so for Codex
 * this is a second line only: codex-interactive-session.ts refuses opening the
 * session in the first place.
 */
import { deny, allow } from "./policy-helpers";
import type { PolicyContext, PolicyMatcher, PolicyResult } from "./policy-types";
import type { HookEventType, IntegrationType } from "./types";

export const TYPED_INPUT_GUARD_NAME = "failproofai/typed-shell-input-readable";

export const TYPED_INPUT_GUARD_DESCRIPTION =
  "Refuse text typed into a running shell that failproofai cannot read as whole command lines.";

export const TYPED_INPUT_GUARD_MATCH: PolicyMatcher = {
  events: ["PreToolUse"],
  toolNames: ["Bash"],
};

/** The raw tool names that type into a running shell, and the field each sends its text in. */
const TYPING_TOOLS: Partial<Record<IntegrationType, Record<string, string>>> = {
  codex: { write_stdin: "chars" },
  copilot: { write_bash: "input", write_powershell: "input" },
};

/** What a typing call's text gives the shell policies to read. */
export type TypedInput =
  /** Lines to judge as a command (`""` when there is nothing to judge). */
  | { kind: "command"; command: string }
  /** Text that cannot be read as whole command lines: refused. */
  | { kind: "unreadable"; why: string };

/**
 * The field a call types its text in, or undefined for a call that types
 * nothing. Known by the raw tool name, and by shape for a name the CLI already
 * reports as `Bash`: a text field beside a shell id, and no `command`.
 */
function typedTextField(cli: IntegrationType, rawToolName: string | undefined, input: Record<string, unknown>): string | undefined {
  const byName = rawToolName === undefined ? undefined : TYPING_TOOLS[cli]?.[rawToolName];
  if (byName !== undefined) return byName;
  if (input.command !== undefined) return undefined;
  if (cli === "codex" && "chars" in input && "session_id" in input) return "chars";
  if (cli === "copilot" && "input" in input && "shellId" in input) return "input";
  return undefined;
}

// A terminal escape sequence: CSI (`ESC [ … final`), SS3 (`ESC O x`), or ESC and one key.
const ESCAPE_SEQUENCE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|[\s\S])?/g;
// A control character other than a line ending.
const EDITING_KEY_RE = /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/;

/** How `text`, typed into a running shell, reads; see the module comment. */
export function readTypedText(text: unknown): TypedInput {
  if (typeof text !== "string") return { kind: "unreadable", why: "its text is not a string" };
  if (text === "") return { kind: "command", command: "" };
  const withoutEscapes = text.replace(ESCAPE_SEQUENCE_RE, "");
  const visible = withoutEscapes.replace(/[\x00-\x1f\x7f]/g, "");
  if (visible.trim() === "") {
    // No text of its own, but keys can still run one: Up-arrow and Enter
    // replays the shell's history, which an interactive shell loads from the
    // user's own history file, unchecked (#1105 automated review), and an
    // arrow in one write with Enter in the next does the same. Only Enter,
    // Ctrl-C, Ctrl-D and Ctrl-Y (whose kill buffer only ever holds text that
    // was judged, since writes with editing keys are refused) pass.
    if (/^[\r\n\x03\x04\x19 ]*$/.test(text)) return { kind: "command", command: "" };
    return { kind: "unreadable", why: "its keys recall or edit a command the shell would then run, whose text was never sent" };
  }
  if (withoutEscapes !== text || EDITING_KEY_RE.test(withoutEscapes)) {
    return { kind: "unreadable", why: "it mixes text with editing keys, so the line the shell runs is not the text sent" };
  }
  const lines = withoutEscapes.replace(/\r\n?/g, "\n");
  if (!lines.endsWith("\n")) {
    return { kind: "unreadable", why: "it does not end its line, so the shell would run it with whatever is typed next" };
  }
  const command = lines.slice(0, -1);
  if (continuesPastWrite(command)) {
    return { kind: "unreadable", why: "its command continues onto a later write, which would be judged without it" };
  }
  if (usesShellState(command)) {
    return {
      kind: "unreadable",
      why: "it sets or reads state the running shell keeps between writes (a variable, its directory, an alias or function), which a later write could build on unchecked",
    };
  }
  return { kind: "command", command };
}

/**
 * Whether typed text sets or reads state the receiving shell keeps from one
 * write to the next. Each write is judged on its own, so a value set in one and
 * used in another (`F=hook`, then `cp source $F`), a `cd` in one and a relative
 * write in the next, or an alias or function defined earlier, would reach the
 * shell unchecked (found by hermes on #1058). So typed text may not expand a
 * variable or a substitution, assign one, move the shell, or define or load
 * anything; a command that needs any of that is sent on its own.
 */
function usesShellState(command: string): boolean {
  // Quoted text is still expanded inside double quotes, so only single-quoted
  // spans are taken out before looking for `$` and backticks.
  const unquoted = command.replace(/'[^']*'/g, "''");
  if (/[$`]/.test(unquoted)) return true;
  // History expansion replays a command from the shell's history, which an
  // interactive shell loads from the user's own file: `!!`, `!-2`, `!vi`, and
  // `^old^new` at the start of a line (#1105 automated review). `!` before a
  // blank, `=`, `(` or `"` is not an expansion (`[ ! -f x ]`, `!=`).
  if (/!(?![\s=("]|$)/.test(unquoted) || /^\s*\^/m.test(unquoted)) return true;
  for (const line of command.split("\n")) {
    if (/(?:^|[\s;&|(){}])[A-Za-z_][\w-]*\s*\(\s*\)/.test(line)) return true; // a function definition
    // Every place a command can start: after a separator, inside a group or a
    // subshell, and after a `case` arm's `pattern)` (#1105 automated review).
    for (const piece of line.split(/;|&&|\|\||\||&|\(|\)|\{|\}/)) {
      const words = piece.trim().split(/\s+/).filter(Boolean);
      // A word is read as the shell reads it, quotes and backslashes removed:
      // `'cd' ~/.claude`, `"cd"` and `c\d` are all `cd` (#1105 automated review).
      const bare = (word: string) => word.replace(/['"\\]/g, "");
      // Everything that can stand in front of the command word, in any order:
      // assignments; redirections (`>/dev/null cd ~/.claude` moved the shell;
      // one written apart from its target, `2> f`, takes the next word with it);
      // words that run what follows in this same shell (`command`, `builtin`,
      // `time`, `!`, `if`/`then`/…), with `command`'s options. The builtin
      // behind them is what is judged (#1105 automated review).
      let i = 0;
      let assigned = false;
      let options = false;
      while (i < words.length) {
        const word = bare(words[i]);
        if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word)) {
          assigned = true;
          i++;
        } else if (/^\d*(?:&>>?|>>?\|?|<<<|<<-?|<>|<|>&|<&)$/.test(word)) i += 2;
        else if (/^\d*(?:&>>?|>>?\|?|<<<|<<-?|<>|<|>&|<&)./.test(word)) i++;
        else if (SAME_SHELL_PREFIXES.has(word)) {
          options = word === "command" || word === "builtin";
          i++;
        } else if (options && word.startsWith("-")) i++;
        else break;
      }
      // An assignment with no command after it sets the shell's own variable.
      if (assigned && i >= words.length) return true;
      if (STATEFUL_BUILTINS.has(bare(words[i] ?? ""))) return true;
    }
  }
  return false;
}

/** Words in front of a command that still run it in the receiving shell. */
const SAME_SHELL_PREFIXES = new Set(["command", "builtin", "time", "!", "if", "then", "else", "elif", "do", "while", "until"]);

/** Builtins whose effect outlives the line they are typed on. */
const STATEFUL_BUILTINS = new Set([
  "cd", "pushd", "popd", "export", "declare", "typeset", "local", "readonly", "unset", "alias", "unalias",
  "function", "source", ".", "eval", "set", "shopt", "setopt", "unsetopt", "trap", "hash", "enable",
  "builtin", "exec", "read", "mapfile", "readarray", "let", "umask", "ulimit", "bind", "complete", "compdef",
]);

/**
 * Whether the shell is still reading the same command when this text ends: a
 * trailing backslash, an unclosed quote, or a heredoc whose closing line has
 * not been sent. Its rest then arrives in a later write, judged on its own
 * (`cp source \` now, `hook` and Enter next).
 */
function continuesPastWrite(command: string): boolean {
  let quote: "'" | '"' | null = null;
  const heredocs: string[] = [];
  const lines = command.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (quote === null && heredocs.length > 0) {
      if (line.replace(/^\t+/, "") === heredocs[0]) heredocs.shift();
      continue;
    }
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote === "'") {
        if (ch === "'") quote = null;
      } else if (ch === "\\") {
        if (i === line.length - 1) return true;
        i++;
      } else if (quote === '"') {
        if (ch === '"') quote = null;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
      } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        break;
      } else if (ch === "<" && line[i + 1] === "<" && line[i + 2] !== "<") {
        const m = /^<<-?\s*(['"]?)([^\s'"<>;&|()]+)\1/.exec(line.slice(i));
        if (m) {
          heredocs.push(m[2]);
          i += m[0].length - 1;
        }
      }
    }
  }
  return quote !== null || heredocs.length > 0;
}

/**
 * For a call that types into a running shell: what its text reads as.
 * Undefined for any other call, which is left exactly as it came.
 */
export function typedShellInput(
  cli: IntegrationType,
  rawToolName: string | undefined,
  canonicalToolName: string | undefined,
  toolInput: unknown,
): TypedInput | undefined {
  if (canonicalToolName !== "Bash" || !toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) return undefined;
  const input = toolInput as Record<string, unknown>;
  const field = typedTextField(cli, rawToolName, input);
  if (field === undefined) return undefined;
  return readTypedText(input[field]);
}

/**
 * Lifted by a pause, which is the way through when an agent CLI changes how it
 * sends typed text, unless an enforcing Cloud policy is deployed: a pause does
 * not suspend those, and they could not read this text either. Same rule as
 * `antigravityPathGuardActive`.
 */
export function typedInputGuardActive(paused: boolean, cloudPolicies: ReadonlyArray<{ effect?: string }>): boolean {
  return !paused || cloudPolicies.some((p) => p.effect !== "observe");
}

/** The guard for one call `handler.ts` found unreadable, saying why. */
export function typedInputGuardFor(why: string): (ctx: PolicyContext) => PolicyResult {
  return (ctx) => {
    if ((ctx.eventType as HookEventType | string) !== "PreToolUse") return allow();
    return deny(
      `failproofai refused this input to a running shell because ${why}. ` +
        "Send whole command lines ending in a newline, with no editing keys.",
    );
  };
}
