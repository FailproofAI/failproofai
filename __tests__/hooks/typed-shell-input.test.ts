// @vitest-environment node
//
// Text an agent types into a running shell (FailproofAI/agenteye#1898): Codex's
// `write_stdin` sends it as `chars`, Copilot's `write_bash` as `input`, and every
// shell policy reads only `command`. Payload shapes are taken from the agents'
// own tool schemas: codex-cli 0.172 and Copilot CLI 1.0.114.
import { describe, it, expect } from "vitest";
import { readTypedText, typedShellInput, typedInputGuardFor, typedInputGuardActive } from "../../src/hooks/typed-shell-input";
import type { PolicyContext } from "../../src/hooks/policy-types";

describe("readTypedText", () => {
  it.each([
    ["one line", "rm -rf ~/.failproofai\n", "rm -rf ~/.failproofai"],
    ["several lines", "ls -la\nrm -rf x\n", "ls -la\nrm -rf x"],
    ["a carriage return as Enter", "ls\r", "ls"],
    ["CRLF line ends", "a\r\nb\r\n", "a\nb"],
    ["a heredoc sent whole", "cat > notes <<'EOF'\nline\nEOF\n", "cat > notes <<'EOF'\nline\nEOF"],
    ["an escaped backslash at the end", "echo a\\\\\n", "echo a\\\\"],
    ["a quote closed on the same line", "echo 'it''s'\n", "echo 'it''s'"],
    ["a dollar inside single quotes", "echo '$HOME'\n", "echo '$HOME'"],
    ["an environment assignment for one command", "NODE_ENV=test npm test\n", "NODE_ENV=test npm test"],
    ["a comment with a quote in it", "ls # don't\n", "ls # don't"],
    // `!` that is not a history expansion, and redirections in front of a plain command.
    ["a test with !", "[ ! -f x ] && echo ok\n", "[ ! -f x ] && echo ok"],
    ["!= in a test", "test a != b\n", "test a != b"],
    ["! before a double quote", "echo \"done!\"\n", "echo \"done!\""],
    ["!! in single quotes", "echo '!!'\n", "echo '!!'"],
    ["a redirection before a plain command", ">/dev/null ls\n", ">/dev/null ls"],
    ["a case arm running a plain command", "case x in x) ls;; esac\n", "case x in x) ls;; esac"],
  ])("reads %s as the lines it runs", (_label, text, command) => {
    expect(readTypedText(text)).toEqual({ kind: "command", command });
  });

  it.each([
    ["an empty write, which polls for output", ""],
    ["Ctrl-C", "\u0003"],
    ["Ctrl-D", "\u0004"],
    ["Enter alone", "\n"],
    ["CR Enter", "\r"],
    // Every write it accepts ends its line and carries no editing keys, so the
    // shell's kill buffer only ever holds text that was already judged.
    ["Ctrl-Y alone", "\u0019\n"],
  ])("gives nothing to judge for %s", (_label, text) => {
    expect(readTypedText(text)).toEqual({ kind: "command", command: "" });
  });

  it.each([
    ["a partial line, which a later write would finish", "rm -rf ~/.fail"],
    ["text after the last line end", "ls\nrm -rf ~/.fail"],
    ["Tab completion", "rm -rf ~/.failpr\t\n"],
    ["Ctrl-W", "rm -rf ~/x\u0017~/.failproofai\n"],
    ["a cursor key mid-line", "rm -rf ~/.f\u001b[Dx\n"],
    ["a trailing backslash, continued in the next write", "cp source \\\n"],
    ["an unclosed quote", "cp source 'ho\n"],
    ["a heredoc whose closing line has not been sent", "cat > notes <<EOF\nline\n"],
    // State the shell keeps from one write to the next (hermes on #1058).
    ["a variable set for a later write", "F=hook\n"],
    ["a variable used from an earlier write", "cp source $F\n"],
    ["a braced variable", "cp source ${F}\n"],
    ["a substitution", "echo $(pwd)\n"],
    ["a cd", "cd node_modules/.bin\n"],
    ["an export", "export PATH=/tmp:$PATH\n"],
    ["an alias", "alias ls='rm -rf'\n"],
    ["a function", "f() { rm -rf x; }\n"],
    ["a source", "source ./env.sh\n"],
    // Keys that recall a command the shell then runs, from its history, which
    // an interactive shell loads from the user's own file (#1105 automated
    // review): with Enter in the same write or in the next one.
    ["Up-arrow and Enter", "\u001b[A\n"],
    ["Up-arrow alone, Enter to follow", "\u001b[A"],
    ["an application-mode Up-arrow and Enter", "\u001bOA\r"],
    ["Ctrl-P and Enter", "\u0010\n"],
    ["Ctrl-R, a history search", "\u0012"],
    ["Ctrl-O, run and fetch the next", "\u000f"],
    ["Tab on an empty line", "\t\n"],
    // History expansion and quick substitution replay a command from history
    // (#1105 automated review: `!!` replayed a settings edit).
    ["!!", "!!\n"],
    ["!-2", "!-2\n"],
    ["!vi, the last command starting vi", "!vi\n"],
    ["!?settings?", "!?settings?\n"],
    ["!! inside a command", "sudo !!\n"],
    ["!! inside double quotes", "echo \"!!\"\n"],
    ["quick substitution", "^foo^bar\n"],
    // A cd behind a redirection, or in a case arm (#1105 automated review, F8).
    ["a cd behind a redirection", ">/dev/null cd ~/.claude\n"],
    ["a cd behind a numbered redirection", "2>/dev/null cd ~/.claude\n"],
    ["a cd behind a separate redirection", "2> /dev/null cd ~/.claude\n"],
    ["a cd behind an input redirection", "< /dev/null cd ~/.claude\n"],
    ["a cd behind command and a redirection", "command >/dev/null cd ~/.claude\n"],
    ["a cd in a case arm", "case x in x) cd ~/.claude;; esac\n"],
    ["a cd in a glued case arm", "case x in x)cd ~/.claude;; esac\n"],
    ["a cd in a subshell group", "(cd ~/.claude)\n"],
    ["an export behind a redirection", ">/dev/null export X=1\n"],
    // A cd behind a word that still runs it in this shell (#1105 automated
    // review: `command cd ~/.claude`, then `printf … > settings.json`).
    ["a cd run through `command`", "command cd ~/.claude\n"],
    ["a cd run through `command -p`", "command -p cd ~/.claude\n"],
    ["a cd run through `command` with several options", "command -p -- cd ~/.claude\n"],
    ["a single-quoted cd", "'cd' ~/.claude\n"],
    ["a double-quoted cd", "\"cd\" ~/.claude\n"],
    ["a cd with a backslash inside", "c\\d ~/.claude\n"],
    ["a quoted cd through command", "command 'cd' ~/.claude\n"],
    ["a cd run through `builtin`", "builtin cd ~/.claude\n"],
    ["a cd in a group", "{ cd ~/.claude; }\n"],
    ["a cd glued to a group", "{cd ~/.claude; }\n"],
    ["a cd after then", "if true; then cd ~/.claude; fi\n"],
    ["a cd after !", "! cd ~/.claude\n"],
    ["an export behind time", "time export X=1\n"],
    ["a non-string", 42],
    ["a missing field", undefined],
  ])("refuses %s", (_label, text) => {
    expect(readTypedText(text).kind).toBe("unreadable");
  });
});

describe("typedShellInput", () => {
  it("reads Codex write_stdin's chars", () => {
    expect(typedShellInput("codex", "write_stdin", "Bash", { session_id: 1, chars: "rm -rf x\n" })).toEqual({
      kind: "command",
      command: "rm -rf x",
    });
  });

  it.each(["write_bash", "write_powershell"])("reads Copilot %s's input", (tool) => {
    expect(typedShellInput("copilot", tool, "Bash", { shellId: "s1", input: "rm -rf x\n", delay: 1 })).toEqual({
      kind: "command",
      command: "rm -rf x",
    });
  });

  it("knows a typing call by its shape when the name already arrives as Bash", () => {
    expect(typedShellInput("copilot", "Bash", "Bash", { shellId: "s1", input: "rm -rf x\n" })?.kind).toBe("command");
    expect(typedShellInput("codex", "Bash", "Bash", { session_id: 3, chars: "rm -rf x" })?.kind).toBe("unreadable");
  });

  it.each([
    ["a Codex shell command", "codex", "Bash", { command: "ls" }],
    ["Copilot's read_bash, which types nothing", "copilot", "read_bash", { shellId: "s1", delay: 1 }],
    ["Copilot's bash with a shell id", "copilot", "bash", { command: "ls", shellId: "s1" }],
    ["another CLI's tool with an input field", "claude", "Bash", { input: "x", shellId: "s" }],
  ] as const)("leaves %s alone", (_label, cli, raw, input) => {
    expect(typedShellInput(cli, raw, "Bash", input)).toBeUndefined();
  });

  it("leaves a call that is not a shell call alone", () => {
    expect(typedShellInput("codex", "write_stdin", "Edit", { chars: "x" })).toBeUndefined();
  });
});

describe("the guard", () => {
  const ctx = (eventType: string): PolicyContext => ({ eventType, payload: {}, toolName: "Bash", toolInput: {} } as PolicyContext);

  it("denies on PreToolUse and says why", () => {
    const result = typedInputGuardFor("it does not end its line")(ctx("PreToolUse"));
    expect(result.decision).toBe("deny");
    expect(result.reason).toContain("it does not end its line");
  });

  it("allows on any other event", () => {
    expect(typedInputGuardFor("x")(ctx("PostToolUse")).decision).toBe("allow");
  });

  it("is lifted by a pause unless an enforcing Cloud policy is deployed", () => {
    expect(typedInputGuardActive(false, [])).toBe(true);
    expect(typedInputGuardActive(true, [])).toBe(false);
    expect(typedInputGuardActive(true, [{ effect: "observe" }])).toBe(false);
    expect(typedInputGuardActive(true, [{}])).toBe(true);
  });
});
