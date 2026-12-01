/**
 * Codex sessions may not open an interactive shell or REPL.
 *
 * Codex can leave a command running and type into it later (`exec_command`,
 * then `write_stdin`; in code mode both are called from inside its JavaScript
 * `exec` tool). It runs PreToolUse for the command that starts the session and
 * for nothing typed into it afterwards: in a live codex-cli 0.172 session the
 * only hook call was `Bash` with `{"command": "bash -i"}`, and
 * `failproofai policies list` typed into that shell ran unchecked (found by
 * hermes on FailproofAI/failproofai#1058, FailproofAI/agenteye#1898). Turning
 * `unified_exec` off does not remove those tools in code mode, and turning code
 * mode off leaves Codex's model with no shell at all.
 *
 * So the one point failproofai can enforce is the start: under Codex, a command
 * that opens a program which runs what is typed into it — a shell with no
 * script, an interpreter with no program, a multiplexer, a remote or container
 * shell, an editor or pager with a shell escape, a database client that can
 * shell out — is refused, and the agent is told to run each command on its own,
 * which Codex does hook. A server or build left running (`npm run dev`) stays
 * allowed: it does not run what is typed into it.
 *
 * The list cannot be complete: a program not named here that runs typed text
 * is not refused. Pagers (`less`, `man`) are left off on purpose: agents read
 * documentation with them, and their `!` shell escape needs a terminal.
 */
import { posix } from "node:path";
import { deny, allow } from "./policy-helpers";
import type { PolicyContext, PolicyMatcher, PolicyResult } from "./policy-types";

export const CODEX_SESSION_GUARD_NAME = "failproofai/codex-interactive-session";

export const CODEX_SESSION_GUARD_DESCRIPTION =
  "Refuse a Codex command that opens an interactive shell or REPL, whose typed input Codex runs no hooks for.";

export const CODEX_SESSION_GUARD_MATCH: PolicyMatcher = {
  events: ["PreToolUse"],
  toolNames: ["Bash"],
};

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "mksh", "ash", "fish", "tcsh", "csh", "nu", "xonsh", "elvish", "pwsh", "powershell", "busybox"]);
/** Interpreters that read their program from what is typed when given none. */
const STDIN_INTERPRETERS = new Set(["ruby", "perl", "php", "lua", "luajit", "tclsh", "wish"]);
const ALWAYS_INTERACTIVE = new Set([
  "irb", "pry", "ipython", "bpython", "ptpython", "ghci", "iex", "erl", "scala", "clj", "clojure", "R", "julia", "sbcl", "racket",
  "tmux", "screen", "byobu", "zellij", "mosh", "telnet", "ftp", "sftp", "lftp",
  "vi", "vim", "nvim", "view", "ex", "ed", "emacs", "nano", "pico",
  "gdb", "lldb", "pdb", "nix-repl", "redis-cli", "mongosh", "mongo", "expect", "login",
]);
/** Words before the program that run it rather than being it. */
const WRAPPERS = new Set(["env", "exec", "command", "builtin", "nohup", "time", "nice", "ionice", "stdbuf", "timeout", "setsid", "chrt", "taskset", "unbuffer", "caffeinate"]);

/** Top-level simple commands of a line, each with whether its stdin comes from a pipe and whether from a redirect. */
function simpleCommands(command: string): Array<{ words: string[]; piped: boolean; redirected: boolean }> {
  const out: Array<{ words: string[]; piped: boolean; redirected: boolean }> = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  let piped = false;
  let redirected = false;
  // The word after `<` or `>` names the redirect's file, not an argument.
  let skipNext = false;
  const endWord = () => {
    if (inWord) {
      if (skipNext) skipNext = false;
      else words.push(word);
    }
    word = "";
    inWord = false;
  };
  const endCommand = (nextPiped: boolean) => {
    endWord();
    if (words.length > 0) out.push({ words, piped, redirected });
    words = [];
    piped = nextPiped;
    redirected = false;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (ch === "#" && !inWord) {
      while (i < command.length && command[i] !== "\n") i++;
      endCommand(false);
    } else if (ch === "|" && command[i + 1] !== "|") {
      endCommand(true);
    } else if (ch === ";" || ch === "\n" || ch === "&" || ch === "|" || ch === "(" || ch === ")" || ch === "{" || ch === "}") {
      if ((ch === "&" || ch === "|") && command[i + 1] === ch) i++;
      endCommand(false);
    } else if (ch === "<" && command[i + 1] !== "(") {
      // `< file`, `<<EOF`, `<<<word`: what the program reads is not typed.
      // Except the terminal itself (`< /dev/tty`, `< /dev/stdin`, `<&0`),
      // which is what is typed (found by hermes on #1058).
      if (/^\d+$/.test(word)) {
        word = "";
        inWord = false;
      }
      endWord();
      let arrows = 1;
      while (command[i + 1] === "<") {
        i++;
        arrows++;
      }
      if (command[i + 1] === ">") i++; // `<>`: opened read-write, read like `<`
      skipNext = command[i + 1] !== "&";
      const rest = command.slice(i + 1).replace(/^\s+/, "");
      // `<<EOF` and `<<<word` hand the program text written on the line: data.
      // `< target` reads the target, which is the terminal itself when it names
      // it however it is spelled (`'/dev/stdin'`, `\/dev/stdin`, `/dev//tty`;
      // the quoted forms walked past a raw-text match, #1105 automated review),
      // or when the shell decides it at run time (`$IN`, `` `tty` ``).
      if (arrows > 1) redirected = true;
      else if (!/^&\s*0\b/.test(rest) && !redirectReadsTerminal(rest)) redirected = true;
    } else if (ch === ">" && command[i + 1] !== "(") {
      // `> out.log`, `2>&1`, `&> log`: output elsewhere, still typed into.
      if (/^\d+$/.test(word)) {
        word = "";
        inWord = false;
      }
      endWord();
      while (command[i + 1] === ">") i++;
      if (command[i + 1] === "&") {
        i++;
        while (/\d/.test(command[i + 1] ?? "")) i++;
      } else skipNext = true;
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      word += ch;
      inWord = true;
    }
  }
  endCommand(false);
  return out;
}

const baseName = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/** A program operand that reads the program from stdin: `node -`, `bash /dev/stdin`. */
const STDIN_OPERAND_RE = /^(?:-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0|\/dev\/tty)$/;

/**
 * Filters that pass what they read from stdin on to stdout, so a shell or
 * interpreter after them in a pipe runs what is typed into them: `cat | bash`
 * (found by the #1105 review). Each with the options that take a value, so
 * that value is not read as a file it reads instead.
 */
const STDIN_FORWARDERS: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  ["cat", new Set()],
  ["tac", new Set(["-s"])],
  ["head", new Set(["-n", "-c"])],
  ["tail", new Set(["-n", "-c", "-s", "--pid"])],
  ["tr", new Set()],
  ["sort", new Set(["-k", "-t", "-o", "-S", "-T"])],
  ["uniq", new Set(["-f", "-s", "-w"])],
  ["cut", new Set(["-d", "-f", "-c", "-b"])],
  ["nl", new Set(["-b", "-d", "-f", "-h", "-i", "-l", "-n", "-s", "-v", "-w"])],
  ["rev", new Set()],
  ["fold", new Set(["-w"])],
  ["fmt", new Set(["-w"])],
  ["iconv", new Set(["-f", "-t"])],
  ["col", new Set()],
  ["pv", new Set(["-L", "-s", "-N"])],
  ["base64", new Set(["-w"])],
  ["xxd", new Set(["-c", "-g", "-l", "-s"])],
  ["sed", new Set(["-e", "-f", "-l"])],
  ["awk", new Set(["-F", "-v", "-f"])],
  ["gawk", new Set(["-F", "-v", "-f"])],
  ["mawk", new Set(["-F", "-v", "-f"])],
  ["grep", new Set(["-e", "-f", "-m", "-A", "-B", "-C"])],
  ["egrep", new Set(["-e", "-f", "-m", "-A", "-B", "-C"])],
  ["fgrep", new Set(["-e", "-f", "-m", "-A", "-B", "-C"])],
  ["tee", new Set()],
  ["dd", new Set()],
]);

/** Whether `program args`, reading typed input, passes it on to the next command in a pipe. */
function forwardsStdin(program: string, args: string[]): boolean {
  const valued = STDIN_FORWARDERS.get(program);
  if (!valued) return false;
  // `tee` writes its operands and still passes stdin on.
  if (program === "tee") return true;
  if (program === "dd") return !args.some((a) => a.startsWith("if=") && !STDIN_OPERAND_RE.test(a.slice(3)));
  // Their first operand is the program or pattern, unless an option gave one.
  const scripted =
    (program === "sed" || program === "grep" || program === "egrep" || program === "fgrep" || /awk$/.test(program)) &&
    !args.some((a) => a === "-e" || a === "-f" || a.startsWith("--expression") || a.startsWith("--file") || a.startsWith("--regexp"));
  // `tr`'s operands are sets of characters, never files.
  const files = program === "tr" ? [] : operands(args, valued).slice(scripted ? 1 : 0);
  return files.every((file) => STDIN_OPERAND_RE.test(file));
}

/** Whether an option word is a cluster carrying `letter` (`-lc` carries `c`). */
const clusterHas = (word: string, letter: string): boolean => /^-[A-Za-z]+$/.test(word) && word.includes(letter);

/** The program a simple command runs, past assignments and wrappers, with its arguments. */
function programOf(words: string[]): { program: string; args: string[] } | null {
  let i = 0;
  while (i < words.length) {
    const word = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      i++;
      continue;
    }
    const name = baseName(word);
    if (!WRAPPERS.has(name)) break;
    i++;
    // A wrapper's own options and values (`env -u X`, `nice -n 5`, `timeout 30s`).
    while (i < words.length && (words[i].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || (name === "timeout" && /^\d/.test(words[i])))) {
      if (["-n", "-u", "-C", "-S", "-o", "-e", "-i", "-c", "-k", "-s", "-p"].includes(words[i]) && name !== "env") i++;
      else if (name === "env" && (words[i] === "-u" || words[i] === "-C" || words[i] === "-S")) i++;
      i++;
    }
  }
  if (i >= words.length) return null;
  return { program: baseName(words[i]), args: words.slice(i + 1) };
}

/** The terminal's own paths, as a redirection reads them once normalized. */
const TERMINAL_PATH_RE = /^(?:\/dev\/(?:tty|stdin|fd\/0|pts\/\d+|console)|\/proc\/(?:self|\d+)\/fd\/0)$/;

/**
 * Whether a `<` redirection whose target starts `rest` reads the terminal. The
 * target word is read as the shell reads it: quotes removed, backslashes
 * resolved, adjacent pieces joined, the path normalized (`//`, `/./`). A target
 * the shell only knows at run time (a `$` expansion, a backquote) may be the
 * terminal, so it counts as one.
 */
function redirectReadsTerminal(rest: string): boolean {
  let word = "";
  let quote: "'" | '"' | null = null;
  for (let k = 0; k < rest.length; k++) {
    const ch = rest[k];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\" && k + 1 < rest.length && '"\\$`'.includes(rest[k + 1])) word += rest[++k];
      else if (quote === '"' && (ch === "$" || ch === "`")) return true;
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "\\" && k + 1 < rest.length) word += rest[++k];
    else if (ch === "$" || ch === "`") return true;
    else if (/[\s;&|()<>]/.test(ch)) break;
    else word += ch;
  }
  if (!word.startsWith("/")) return false;
  return TERMINAL_PATH_RE.test(posix.normalize(word).replace(/\/+$/, ""));
}

/** Operands: arguments that are not options (and not an option's value from `valued`). */
function operands(args: string[], valued: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k];
    if (arg === "--") return [...out, ...args.slice(k + 1)];
    if (arg.startsWith("-") && arg !== "-") {
      if (valued.has(arg)) k++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

const SHELL_VALUED = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
const SSH_VALUED = new Set(["-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p", "-Q", "-R", "-S", "-W", "-w", "-B", "-P"]);

/**
 * Flags that print something and exit, per program: a flag one program reads as
 * "help" another reads as something else. `bash -h` turns on command hashing and
 * leaves the shell running (#1105 automated review), and `psql -h` names a host.
 * Only flags known to exit are listed; a program not named here gets
 * `GENERIC_INFO_FLAGS`, and a shell not named here gets none.
 */
const INFO_FLAGS_BY_PROGRAM: Readonly<Record<string, ReadonlySet<string>>> = {
  bash: new Set(["--help", "--version"]),
  zsh: new Set(["--help", "--version"]),
  fish: new Set(["--help", "--version"]),
  tcsh: new Set(["--help", "--version"]),
  nu: new Set(["--help", "--version"]),
  xonsh: new Set(["--help", "--version"]),
  elvish: new Set(["-help", "-version"]),
  pwsh: new Set(["-Help", "-Version", "-?", "--help", "--version"]),
  powershell: new Set(["-Help", "-Version", "-?"]),
  python: new Set(["-h", "--help", "-V", "-VV", "--version"]),
  node: new Set(["-h", "--help", "-v", "--version"]),
  nodejs: new Set(["-h", "--help", "-v", "--version"]),
  deno: new Set(["-h", "--help", "-V", "--version"]),
  bun: new Set(["-h", "--help", "-v", "--version"]),
  ruby: new Set(["-h", "--help", "--version"]),
  irb: new Set(["-h", "--help", "-v", "--version"]),
  perl: new Set(["-v", "-V", "-h"]),
  php: new Set(["-h", "--help", "-v", "--version"]),
};
/** Long-form informational flags most other programs read the same way (no `-h`). */
const GENERIC_INFO_FLAGS: ReadonlySet<string> = new Set(["--version", "--help", "-?", "--usage", "-version", "-help", "-V", "-VV"]);
const NO_INFO_FLAGS: ReadonlySet<string> = new Set();

function infoFlagsFor(name: string): ReadonlySet<string> {
  return INFO_FLAGS_BY_PROGRAM[name] ?? (SHELLS.has(name) ? NO_INFO_FLAGS : GENERIC_INFO_FLAGS);
}
/** Interpreter one-liners that hand the terminal to a shell: `pty.spawn("/bin/bash")`, `os.execv("/bin/sh", …)`. */
const SPAWNS_SHELL_RE = /(?:pty\.spawn|os\.exec[lv]p?e?|os\.system|subprocess\.(?:call|run|Popen)|child_process|spawnSync|execSync|\bexec\s*\(|\bsystem\s*\(|\bexec\s+["'qQ{]|\bsystem\s+["'qQ{])[^\n]*?\b(?:bash|sh|zsh|dash|ksh|fish)\b/;

/**
 * The options a program reads as its own: the leading ones, up to the first
 * operand, `--`, or an option that takes the program to run (`-c`, `-e`, …),
 * whose value and everything after it are that program's arguments.
 */
function ownOptions(args: string[], programFlags: readonly string[], valued: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k];
    if (arg === "--" || (!arg.startsWith("-") && !arg.startsWith("+")) || arg === "-") break;
    if (programFlags.includes(arg) || programFlags.some((f) => (f.length === 2 && /^-[A-Za-z]+$/.test(arg) && arg.endsWith(f[1])) || (f.startsWith("--") && arg.startsWith(`${f}=`)))) break;
    out.push(arg);
    if (valued.has(arg)) k++; // `bash -O extglob --version`: the option's value, not an operand
  }
  return out;
}

/** The value a `-c` (or `-e`, `--eval`, …) option carries, if the command has one. */
function inlineProgram(args: string[], flags: readonly string[]): string | undefined {
  for (let k = 0; k < args.length; k++) {
    const arg = args[k];
    if (flags.includes(arg)) return args[k + 1];
    for (const flag of flags) {
      if (flag.length === 2 && /^-[A-Za-z]+$/.test(arg) && arg.endsWith(flag[1]) && arg.length > 2) return args[k + 1];
      if (flag.startsWith("--") && arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

/** Why `program args` opens an interactive session, or null when it does not. */
function sessionReason(program: string, args: string[], stdinFed: boolean, depth = 0): string | null {
  const name = /^python[0-9.]*$|^pypy[0-9.]*$/.test(program) ? "python" : program;
  // A program handed to a shell or an interpreter can open a session of its
  // own: `bash -c 'bash -i'`, `python3 -c 'import pty; pty.spawn("/bin/bash")'`
  // (found by hermes on #1058). Inspected FIRST: no flag after it decides
  // anything about what it runs.
  const programFlags = SHELLS.has(name) ? ["-c", "--command"] : ["-c", "-e", "-E", "--eval", "-p", "--print"];
  const program1 = inlineProgram(args, programFlags);
  if (program1 !== undefined && depth < 4) {
    if (SHELLS.has(name)) {
      const nested = opensInteractiveSessionAt(program1, depth + 1);
      if (nested) return nested;
    } else if (SPAWNS_SHELL_RE.test(program1)) {
      return `a shell started from ${name}`;
    }
  }
  // A version or help flag prints and exits (`python3 --version`; found by
  // hermes on #1058). `-V` is that for the interpreters, not for the shells.
  // Only as one of the program's OWN options: after `-c PROGRAM` or the first
  // operand a `--help` is an argument (bash's `$0`, Python's `sys.argv`), and
  // `bash -c 'bash -i' --help` still opened a shell (#1105 automated review).
  const own = ownOptions(args, programFlags, SHELLS.has(name) ? SHELL_VALUED : new Set(["-W", "-X", "-Q"]));
  const info = infoFlagsFor(name);
  if (own.some((a) => info.has(a))) return null;
  if (SHELLS.has(name)) {
    if (args.some((a) => a === "-c" || clusterHas(a, "c") || a === "--command")) return null;
    const ops = operands(args, SHELL_VALUED);
    if (name === "busybox" && ops[0] !== undefined && !SHELLS.has(ops[0])) return null;
    // `bash -` and `bash /dev/stdin` read the script from what is typed.
    const script = name === "busybox" ? ops[1] : ops[0];
    if (script !== undefined && STDIN_OPERAND_RE.test(script)) return stdinFed ? null : `an interactive ${name} shell`;
    if ((name === "busybox" ? ops.length > 1 : ops.length > 0) && !args.includes("-s")) return null;
    return stdinFed ? null : `an interactive ${name} shell`;
  }
  if (name === "python") {
    if (args.some((a) => a === "-i" || clusterHas(a, "i"))) return "an interactive Python session";
    const m = args.indexOf("-m");
    if (m !== -1) return ["code", "asyncio", "pdb", "IPython", "idlelib", "ptpython", "bpython"].includes(args[m + 1] ?? "") ? "an interactive Python session" : null;
    if (args.includes("-c")) return null;
    const ops = operands(args, new Set(["-W", "-X", "-Q"]));
    if (ops.length > 0 && !STDIN_OPERAND_RE.test(ops[0])) return null;
    return stdinFed ? null : "an interactive Python session";
  }
  if (name === "node" || name === "nodejs") {
    if (args.some((a) => a === "-i" || a === "--interactive")) return "an interactive Node.js session";
    if (args.some((a) => ["-e", "-p", "--eval", "--print", "--test", "--check", "-c", "--version", "-v", "--help", "-h"].includes(a))) return null;
    const ops = operands(args, new Set(["-r", "--require", "--import", "--loader", "--input-type"]));
    return (ops.length > 0 && !STDIN_OPERAND_RE.test(ops[0])) || stdinFed ? null : "an interactive Node.js session";
  }
  if (name === "bun" || name === "deno") {
    if (args[0] === "repl") return `an interactive ${name} session`;
    return name === "deno" && args.length === 0 && !stdinFed ? "an interactive deno session" : null;
  }
  if (STDIN_INTERPRETERS.has(name)) {
    if (name === "php" && args.includes("-a")) return "an interactive PHP session";
    if ((name === "lua" || name === "luajit") && args.includes("-i")) return `an interactive ${name} session`;
    if (name === "perl" && args.some((a) => /^-d/.test(a))) return "the Perl debugger";
    if (args.some((a) => a === "-e" || a === "-E" || a === "-r" || clusterHas(a, "e") || clusterHas(a, "E"))) return null;
    const ops = operands(args, new Set(["-I", "-M", "-f", "-F", "-v"]));
    return (ops.length > 0 && !STDIN_OPERAND_RE.test(ops[0])) || stdinFed ? null : `${name} reading its program from typed input`;
  }
  if (ALWAYS_INTERACTIVE.has(name)) {
    if (name === "tmux" && ["send-keys", "send", "ls", "list-sessions", "kill-session", "kill-server", "capture-pane", "has-session", "-V"].includes(operands(args, new Set(["-L", "-S", "-f", "-c", "-t"]))[0] ?? args[0] ?? "")) return null;
    if (name === "screen" && args.some((a) => a === "-ls" || a === "-list" || a === "-X" || a === "-Q" || a === "-v")) return null;
    if ((name === "gdb" || name === "lldb") && args.some((a) => a === "-batch" || a === "--batch")) return null;
    if (name === "emacs" && args.some((a) => a === "--batch" || a === "--script" || a === "-batch")) return null;
    if ((name === "redis-cli" || name === "mongosh" || name === "mongo") && args.some((a) => a === "--eval" || a === "-e")) return null;
    if (name === "redis-cli" && operands(args, new Set(["-h", "-p", "-a", "-n", "-u", "--user", "--pass"])).length > 0) return null;
    if ((name === "sftp" || name === "ftp" || name === "lftp") && args.some((a) => a === "-b" || a === "-c" || a === "-f")) return null;
    if (name === "R" && args.some((a) => a === "-e" || a === "-f" || a.startsWith("--file") || a === "CMD")) return null;
    if (name === "julia" && (args.some((a) => a === "-e" || a === "-E") || operands(args, new Set(["-p", "-t", "-J"])).length > 0)) return null;
    if (name === "erl" && args.some((a) => a === "-noshell" || a === "-eval" || a === "-s")) return null;
    if (name === "expect" && operands(args, new Set(["-c"])).length > 0) return null;
    return `an interactive ${name} session`;
  }
  if (name === "sqlite3") return operands(args, new Set(["-cmd", "-separator", "-nullvalue"])).length > 1 || stdinFed ? null : "an interactive sqlite3 session";
  if (name === "psql") return args.some((a) => /^(-c|-f|--command|--file)(=|$)/.test(a)) || stdinFed ? null : "an interactive psql session";
  if (name === "mysql" || name === "mariadb") return args.some((a) => /^(-e|--execute)(=|$)/.test(a)) || stdinFed ? null : `an interactive ${name} session`;
  if (name === "ssh") {
    const ops = operands(args, SSH_VALUED);
    if (args.some((a) => a === "-N" || a === "-V" || a === "-G" || a === "-Q")) return null;
    return ops.length === 1 && !stdinFed ? "a remote shell over ssh" : ops.length > 1 && /^(bash|sh|zsh|fish|-?i?bash)$/.test(baseName(ops[1])) && ops.length === 2 ? "a remote shell over ssh" : null;
  }
  if (name === "su" || name === "script") {
    // The command `-c` hands over runs as a shell line of its own:
    // `script -qc bash /dev/null` is a shell (found by the #1105 review).
    const line = inlineProgram(args, ["-c", "--command"]);
    if (line !== undefined) return depth < 4 ? opensInteractiveSessionAt(line, depth + 1) : `a command started from ${name}`;
    if (args.some((a) => a === "-c" || a === "--command" || clusterHas(a, "c"))) return null;
    return name === "su" ? "a shell through su" : "a recorded interactive shell (script)";
  }
  if (name === "sudo" || name === "doas") {
    if (args.some((a) => a === "-i" || a === "-s" || a === "--login" || a === "--shell" || clusterHas(a, "i") || clusterHas(a, "s"))) return `a shell through ${name}`;
    const rest = programOf(skipSudoOptions(args));
    return rest ? sessionReason(rest.program, rest.args, stdinFed, depth) : null;
  }
  if (name === "docker" || name === "podman" || name === "nerdctl") {
    const sub = args.find((a) => !a.startsWith("-"));
    if (sub === "attach") return `an attached ${name} container`;
    if (sub !== "exec" && sub !== "run") return null;
    const after = args.slice(args.indexOf(sub) + 1);
    return after.some((a) => a === "-i" || a === "--interactive" || a === "--interactive=true" || clusterHas(a, "i")) ? `an interactive ${name} ${sub}` : null;
  }
  if (name === "kubectl" || name === "oc") {
    const sub = args.find((a) => !a.startsWith("-"));
    if (sub === "attach") return `an attached ${name} pod`;
    if (sub !== "exec" && sub !== "run" && sub !== "debug") return null;
    return args.some((a) => a === "-i" || a === "--stdin" || a === "--stdin=true" || clusterHas(a, "i")) ? `an interactive ${name} ${sub}` : null;
  }
  if (name === "nix-shell") return args.some((a) => a === "--run" || a === "--command") ? null : "an interactive nix-shell";
  if (name === "nix" && (args[0] === "repl" || ((args[0] === "develop" || args[0] === "shell") && !args.some((a) => a === "-c" || a === "--command")))) return `an interactive nix ${args[0]}`;
  if ((name === "poetry" || name === "pipenv" || name === "hatch") && args[0] === "shell") return `an interactive ${name} shell`;
  if (name === "vagrant" && args[0] === "ssh" && !args.some((a) => a === "-c" || a === "--command")) return "a remote shell over vagrant ssh";
  return null;
}

function skipSudoOptions(args: string[]): string[] {
  let k = 0;
  while (k < args.length && args[k].startsWith("-")) {
    if (["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "--user", "--group"].includes(args[k])) k++;
    k++;
  }
  return args.slice(k);
}

/** Why this command opens an interactive session (the first one found), or null. */
export function opensInteractiveSession(command: string): string | null {
  return opensInteractiveSessionAt(command, 0);
}

function opensInteractiveSessionAt(command: string, depth: number): string | null {
  // Whether the previous command in the pipe passes typed input on.
  let forwardsTyped = false;
  for (const { words, piped, redirected } of simpleCommands(command)) {
    const typed: boolean = !redirected && (!piped || forwardsTyped);
    const found = programOf(words);
    forwardsTyped = typed && found !== null && forwardsStdin(found.program, found.args);
    if (!found) continue;
    const reason = sessionReason(found.program, found.args, !typed, depth);
    if (reason) return reason;
  }
  return null;
}

/** Whether a canonicalized Codex call is a shell command that opens one. */
export function codexCallOpensSession(eventType: string, toolName: string | undefined, toolInput: unknown): string | null {
  if (eventType !== "PreToolUse" || toolName !== "Bash") return null;
  const command = (toolInput as Record<string, unknown> | null | undefined)?.command;
  return typeof command === "string" ? opensInteractiveSession(command) : null;
}

/** The guard for one Codex call found to open an interactive session. */
export function codexSessionGuardFor(reason: string): (ctx: PolicyContext) => PolicyResult {
  return (ctx) => {
    if (ctx.eventType !== "PreToolUse") return allow();
    return deny(
      `failproofai refused this because it opens ${reason}, and Codex runs no hooks for what is typed into one. ` +
        "Run each command on its own instead, without keeping a shell or REPL open.",
    );
  };
}
