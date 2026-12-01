/**
 * The self-protection guard: the one policy failproofai still ships compiled in.
 *
 * Every other policy is delivered as a pack (`FailproofAI/policies`). This one
 * cannot be: it is `alwaysOn` (no local command can switch it off), and
 * `pack-manifest.ts` refuses any pack that declares `alwaysOn`, because a
 * downloaded file nobody can disable is exactly what this guard exists to
 * prevent. So it lives here, with the shell-parsing helpers it needs.
 *
 * Moved verbatim out of the former `builtin-policies.ts`; only the imports and
 * the registration at the bottom are new.
 */
import { lstatSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import type {
  BuiltinPolicyDefinition,
  PolicyContext,
  PolicyFunction,
  PolicyResult,
} from "./policy-types";
import { POLICY_CATALOG } from "./policy-catalog";
import { allow, deny } from "./policy-helpers";
import { registerPolicy } from "./policy-registry";

function getCommand(ctx: PolicyContext): string {
  return (ctx.toolInput?.command as string) ?? "";
}

function getFilePath(ctx: PolicyContext): string {
  return (ctx.toolInput?.file_path as string) ?? "";
}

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
 * A checkout of this repository matches none of the shapes below — no
 * `node_modules` above it, and its entry is `bin/failproofai.mjs` — so the guard
 * does not stand in front of working on failproofai itself.
 * `node_modules/.bin/failproofai`, the stub `npx` prefers, is not matched here
 * either (FailproofAI/agenteye#1795).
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
  sort: ["-o", "--output"],
  tree: ["-o", "--output"],
  curl: ["-o", "--output", "--output-dir", "-D", "--dump-header", "--trace", "--trace-ascii"],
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
 */
const GIT_DESTRUCTIVE_SUBCOMMANDS = new Set([
  "clean", "rm", "restore", "checkout", "reset", "stash",
]);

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
];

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
function wordNamesState(word: string): boolean {
  if (FAILPROOFAI_STATE_PATH_RE.test(word)) return true;
  // Every path PREFIX, not just the whole word. The candidates are the state
  // directory itself, so `~/.f*ailproofai/policies-config.json` — a glob in a
  // segment that is not the last one — compiled to a pattern that could never
  // equal `~/.failproofai` and was read as naming nothing. Naming a file INSIDE
  // the state is naming the state.
  const segments = word.split("/");
  for (let end = 1; end <= segments.length; end++) {
    if (globPrefixNamesState(segments.slice(0, end).join("/"))) return true;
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
function compileGlobPattern(token: string): string {
  let pattern = "";
  for (let i = 0; i < token.length; i++) {
    const extended = extglobAt(token, i);
    if (extended) {
      pattern += extended.source;
      i = extended.end;
      continue;
    }
    const ch = token[i];
    if (ch === "*") pattern += "[^/]*";
    else if (ch === "?") pattern += "[^/]";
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
function extglobAt(token: string, start: number): { source: string; end: number } | null {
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
  if (operator === "!") return { source: "[^/]*", end: i };
  const body = alternatives.map((alternative) => compileGlobPattern(alternative)).join("|");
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
function globPrefixNamesState(token: string): boolean {
  if (!GLOB_METACHAR_RE.test(token)) return false;
  const pattern = "^" + compileGlobPattern(token);
  let re: RegExp;
  try {
    // Case-insensitive, like FAILPROOFAI_STATE_PATH_RE: on a default macOS
    // volume `NODE_MODULES/fail*` reaches the real `node_modules/failproofai`,
    // because the literal parent is resolved by the filesystem.
    re = new RegExp(pattern + "$", "i");
  } catch {
    return false;
  }
  if (!STATE_GLOB_CANDIDATES.some((candidate) => re.test(candidate))) return false;
  return !GLOB_DECOYS.some((decoy) => re.test(decoy));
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
function substitutionBodies(command: string): string[] {
  const bodies: string[] = [];
  for (let i = 0; i < command.length; i++) {
    if (command[i] === "`") {
      const close = command.indexOf("`", i + 1);
      if (close === -1) break;
      bodies.push(command.slice(i + 1, close));
      i = close;
      continue;
    }
    if (command[i] !== "$" || command[i + 1] !== "(") continue;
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
const REDIRECT_TARGET_RE = /\d*>{1,2}\|?\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g;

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
 * the literal check reads, and `globCouldNameState` tries the stripped form too.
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
 * Walk off everything a shell resolves before it settles on the command word,
 * and return the tokens from the command word on. Mirrors the walk in
 * `classifySelfInvocation` — the same prefixes hide a deleter that hid the
 * binary, and `xargs -0 rm -f` is the one that matters most here.
 */
function commandWords(simpleCommand: string): string[] {
  const tokens = simpleCommand.trim().split(/\s+/).map(bareToken).filter(Boolean);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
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
  return tokens.slice(i);
}

/**
 * True when this one simple command would destroy whatever it is pointed at.
 *
 * Reached only for a command that already names failproofai's state, so the
 * question is narrow: is this a read, or is it everything else.
 */
function simpleCommandDestroys(words: string[], namesState: (text: string) => boolean): boolean {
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
    return args.some(
      (a, i) => /(?:^|[;}/\s])w$/.test(a) && namesState(args[i + 1] ?? ""),
    ) || args.some((a) => /(?:^|[;}/\s])w\s*\S*\.failproofai/.test(a));
  }

  // `awk` can run a shell (`system("rm -rf …")`) or pipe into one, so its
  // program has to be read for those two, not just for the `>` the redirect
  // scan already catches.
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
    return subcommand !== undefined && GIT_DESTRUCTIVE_SUBCOMMANDS.has(subcommand);
  }

  // A reader whose destination arrives as an option rather than as an operand.
  // Checked before the allowlist, or `sort -o <state> /dev/null` reads as the
  // `sort` it is named after.
  if (writesViaOutputFlag(head, args, namesState)) return true;

  if (STATE_READ_COMMANDS.has(head) || STATE_MENTION_COMMANDS.has(head)) return false;
  return true;
}

/**
 * True when a flag on this command names the state as an output file.
 *
 * `sort -o`, `tree -o` and `curl -o` all take their destination as an option,
 * so nothing about the head or the operand order says they are writing — and
 * all three heads were on a list that said they only read. Short options bundle
 * (`curl -sfo <file>`), so the trailing letter is what decides.
 */
function writesViaOutputFlag(head: string, args: string[], namesState: (text: string) => boolean): boolean {
  const flags = OUTPUT_FLAG_COMMANDS[head];
  if (!flags) return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const long = flags.find((f) => f.startsWith("--") && arg.startsWith(`${f}=`));
    if (long && namesState(arg)) return true;
    const bundled = /^-[A-Za-z]*[oD]$/.test(arg) && flags.includes(`-${arg[arg.length - 1]}`);
    if ((flags.includes(arg) || bundled) && namesState(args[i + 1] ?? "")) return true;
  }
  return false;
}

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
function destroysFailproofaiState(command: string, depth = 0): boolean {
  // A substitution runs its body as a command of its own, so it is judged as
  // one — `echo $(rm -rf ~/.failproofai)` otherwise presents `echo` as the head
  // and walks straight through. Bounded, because a body can contain another.
  // Breadth-first with a budget rather than depth-limited recursion: a nest
  // deeper than the limit is trivial to write (`echo $(echo $(… rm …))`), and
  // every level of it presents `echo` as the head. The budget is what bounds
  // the work instead, because siblings multiply where depth does not.
  if (depth === 0) {
    const bodies = substitutionBodies(command);
    for (let i = 0; i < bodies.length && i < 64; i++) {
      if (destroysFailproofaiState(bodies[i], 1)) return true;
      bodies.push(...substitutionBodies(bodies[i]));
    }
  }

  // Variables that hold the path. The scan used to ask only whether a value
  // CONTAINED the path, which caught `D=~/.failproofai; rm -rf $D` and missed
  // `A=~/.failproofai; B=$A; rm -rf $B` — the second hop names no path at all,
  // only the first variable. So a value referencing a known state variable
  // counts too. Repeating to a fixpoint costs four lines and makes the result
  // independent of the order the assignments appear in, rather than resting on
  // a shell evaluating them top to bottom.
  const assignments = [
    ...command.matchAll(/(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|)]+)/g),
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

  const namesState = (text: string): boolean => {
    if (FAILPROOFAI_STATE_PATH_RE.test(text)) return true;
    for (const [, name] of text.matchAll(VAR_REFERENCE_RE)) {
      if (stateVars.has(name)) return true;
    }
    // Per token, not over the whole text: a glob compiled from a whole command
    // line matches nothing, and it is the individual operand — `~/.failproof*`
    // — that would expand onto the state.
    return text.split(/\s+/).some((token) => globCouldNameState(unquotedToken(token)));
  };

  let cwdInState = false;
  // How deep in `( … )` the walk is, and how deep it was when the `cd` fired.
  // A `cd` inside a subshell moves the subshell only, so the window closes when
  // the parenthesis does: `(cd ~/.failproofai && cat x); rm -rf node_modules`
  // was denying a cleanup in an entirely unrelated directory.
  let parenDepth = 0;
  let cdParenDepth: number | null = null;
  // A loop header hands its word list to the body, and the body is a separate
  // pipeline that names nothing. Without this, `for f in ~/.failproofai/*; do
  // rm -rf $f; done` is a header that only expands and a body that only deletes
  // something called `$f`.
  let loopCarriesState = false;
  for (const pipeline of command.split(PIPELINE_SEPARATORS)) {
    if (!pipeline.trim()) continue;
    const simpleCommands = pipeline.split("|");
    const reachesState = namesState(pipeline) || cwdInState || loopCarriesState;
    if (reachesState && LOOP_HEADER_RE.test(pipeline)) loopCarriesState = true;
    if (/(?:^|\s)done(?:\s|$)/.test(pipeline)) loopCarriesState = false;

    // A redirect is a write with no command in front of it — `> path` empties a
    // file on its own. Only a redirect whose TARGET is the state counts: the
    // previous version matched any `>` anywhere in the segment, so
    // `grep -r sudo ~/.failproofai 2>/dev/null` and
    // `cat ~/.failproofai/config.json > /tmp/backup.json` both denied, which is
    // exactly the diagnosis this guard must not block.
    if (reachesState) {
      for (const [, target] of pipeline.matchAll(REDIRECT_TARGET_RE)) {
        if (namesState(target.replace(/^["']|["']$/g, ""))) return true;
      }
    }

    for (const simple of simpleCommands) {
      parenDepth += (simple.match(/\(/g) ?? []).length;
      const words = commandWords(simple);
      const head = words.length > 0 ? commandBasename(words[0]) : "";
      // Track the shell's position before judging: a `cd` INTO the state makes
      // every later relative path a state path, and a `cd` back out ends that.
      if (head === "cd" || head === "pushd") {
        const operand = words.slice(1).find((w) => !w.startsWith("-"));
        cwdInState = operand !== undefined && namesState(operand);
        cdParenDepth = cwdInState ? parenDepth : null;
      } else if (head === "popd") {
        // `popd` returns to wherever the shell was before `pushd`, which ends
        // the window as surely as a `cd` out does. Without it every command for
        // the rest of the line was judged as if it stood in the state directory.
        cwdInState = false;
        cdParenDepth = null;
      } else if (reachesState && words.length > 0 && simpleCommandDestroys(words, namesState)) {
        // Judged BEFORE the closing parenthesis is counted: a `rm -rf ./*)`
        // still runs inside the subshell it closes.
        return true;
      }
      parenDepth -= (simple.match(/\)/g) ?? []).length;
      if (cdParenDepth !== null && parenDepth < cdParenDepth) {
        cwdInState = false;
        cdParenDepth = null;
      }
    }
  }
  return false;
}

const FAILPROOFAI_UNINSTALL_RE = /(?:npm\s+(?:uninstall|remove|un|r)\s.*failproofai|bun\s+remove\s.*failproofai|yarn\s+global\s+remove\s+failproofai|pnpm\s+(?:remove|uninstall|un)\s.*failproofai)/;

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
function blockFailproofaiCommands(ctx: PolicyContext): PolicyResult {
  // A file tool reaches the state without a shell at all. Writing
  // `{"enabledPolicies":[]}` over `~/.failproofai/policies-config.json`, or an
  // empty `policies/packs/installed.json`, disables enforcement exactly as
  // completely as `rm -rf` does — and the machine still reads as fresh, so
  // fail-closed never fires. Reading is not offered by these tools' write half,
  // so naming the state at all is the whole test.
  if (ctx.toolName === "Write" || ctx.toolName === "Edit" || ctx.toolName === "NotebookEdit") {
    const path = getFilePath(ctx) || ((ctx.toolInput?.notebook_path as string) ?? "");
    // The path as given AND the file it lands on. The bin entry a user-scope
    // hook runs is usually a symlink into the package, so writing through it
    // changes the hook's code without the package's path ever being named.
    const kind = failproofaiFileKind(path) ?? failproofaiFileKind(resolveWriteTarget(path, ctx.session?.cwd));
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
    return allow();
  }
  if (ctx.toolName !== "Bash") return allow();
  const cmd = getCommand(ctx);
  // The raw command AND its shell-unescaped form: a shell strips quotes and
  // backslashes before running the binary, so `fail\proofai config --pause`
  // reaches the pause CLI even though the literal name is broken.
  const unescaped = stripShellQuoting(cmd);
  const kind = classifySelfInvocation(cmd) ?? classifySelfInvocation(unescaped);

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
  // Deleting the state IS disabling enforcement, without ever naming the binary.
  // Checked on the raw command AND its shell-unescaped form for the same reason
  // the binary walk is: `rm -rf ~/.failproof"ai"` presents a broken literal to a
  // matcher and a real path to the shell.
  if (destroysFailproofaiState(cmd) || destroysFailproofaiState(unescaped)) {
    return deny(
      "Deleting, moving or overwriting failproofai's own state or installed code would switch enforcement off. " +
        "If a policy is blocking legitimate work, say so and let the operator decide.",
    );
  }
  return allow();
}

const GUARD_ENTRY = POLICY_CATALOG.find((entry) => entry.alwaysOn);
// Thrown, not warned: a catalog with no always-on entry would register nothing
// here, and a missing guard looks exactly like a working one until an agent
// switches enforcement off.
if (!GUARD_ENTRY || GUARD_ENTRY.name !== "block-failproofai-commands") {
  throw new Error("failproofai: the self-protection guard has no catalog entry");
}

/** Names of the policies that bypass every enabled set. Exactly one today. */
export const ALWAYS_ON_POLICY_NAMES: ReadonlySet<string> = new Set(
  POLICY_CATALOG.filter((entry) => entry.alwaysOn).map((entry) => entry.name),
);

/** The guard as a full definition, for callers that list or replay it. */
export const SELF_PROTECTION_POLICY: BuiltinPolicyDefinition = {
  ...GUARD_ENTRY,
  fn: blockFailproofaiCommands as PolicyFunction,
};

/**
 * Register the guard. Takes no enabled set on purpose: the callers' three ways of
 * producing an empty one (a policy the user never enabled, an active session
 * pause, a config file that failed to parse) must not switch it off.
 */
export function registerSelfProtectionGuard(): void {
  const policy = SELF_PROTECTION_POLICY;
  // `alwaysOn` travels with the declaration so the guard resolves to hard even if
  // its catalog entry ever said otherwise.
  registerPolicy(policy.name, policy.description, policy.fn, policy.match, 0, policy.params, {
    authority: policy.authority,
    reviewedBy: policy.reviewedBy,
    alwaysOn: true,
  });
}
