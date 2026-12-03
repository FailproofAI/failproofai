/**
 * What a program handed to an interpreter does with files, as far as its text
 * proves it. For the always-on guard: a program that names an agent's data may
 * run when it only reads, or writes only paths it spells out. Anything that
 * could reach a file some other way, or run something that does, is not proven.
 *
 * The rules hold for Python, JavaScript, Ruby and Perl at once: a word that
 * writes in any of them counts in all.
 */

/** Ways to change a file, run code or a command, or reach a name computed at run time. */
const UNPROVEN_RE = new RegExp(
  [
    // Code and commands made at run time, and names looked up by text.
    String.raw`\b(?:exec|execfile|exec[vl]\w*|eval|compile|importlib|imp|getattr|setattr|delattr|globals|locals|vars|builtins|ctypes|cffi|runpy|pty|marshal|pickle|shelve|dill|joblib|unsafe_load|modules|methodcaller|attrgetter|itemgetter|Function|constructor|prototype|Reflect|Proxy|binding|dlopen|mainModule|instance_eval|class_eval|public_send|__send__|syscall|qx|system|popen\w*|Popen|spawn\w*|fork|forkpty|child_process|worker_threads|create_subprocess\w*|getoutput|getstatusoutput|posix_spawn\w*|startfile)\b`,
    String.raw`__(?!name__|len__|file__|main__|future__|doc__|init__|version__)\w+__`,
    String.raw`\bimport\s*\(`,
    // Files changed, moved or made.
    String.raw`\b(?:remove|removedirs|unlink\w*|rmtree|rmdir\w*|rm\w*Sync|rename\w*|renames|move|copyfile\w*|copytree|copy2|copymode|copystat|shutil|symlink\w*|hardlink_to|symlink_to|chmod\w*|chown\w*|chflags|lchmod|truncate\w*|touch|mkfifo|mknod|utime\w*|mkstemp|NamedTemporaryFile|TemporaryFile|writeFile\w*|appendFile\w*|createWriteStream|writeSync|writev|cp(?:Sync)?|mkdtemp\w*|openSync|fdopen|FileHandler|RotatingFileHandler|fileinput|FileIO|memmap|tofile|savetxt|savez\w*|savefig|extractall|urlretrieve|vacuum|VACUUM|attach|ATTACH|load_extension|writefile|WRITEFILE|outfile|OUTFILE|FileUtils|IO|File|Dir|Tempfile|Pathname|sysopen|syswrite|chdir|fchdir|chroot|putenv|unpack_archive|make_archive|writestr|tarfile|gzip|bz2|lzma|codecs|io)\b`,
    // Other ways in.
    "`",
    String.raw`%x|\$\(`,
    String.raw`\b(?:from|import)\s+(?:shutil|builtins|importlib|ctypes|tempfile|io|codecs|runpy|pty|operator|types|code|codeop|tarfile|multiprocessing|signal|fileinput|pexpect|sh|fabric|invoke|plumbum|asyncio|distutils|setuptools|pip|site|gc|posix|nt|_io|functools|pydoc|webbrowser|antigravity|this|sched|cmd|bdb|pdb|timeit|trace|doctest|unittest)\b`,
    String.raw`\bfrom\s+(?:os|subprocess|sys)\s+import\s+(?!(?:path|environ)\b)`,
    String.raw`\bfrom\s+pathlib\s+import\s+(?!Path\s*(?:[;\n,]|$))`,
    String.raw`\bimport\s+(?:os|subprocess|sys|pathlib)\s+as\b`,
    String.raw`\bPath\s+as\b|=\s*(?:pathlib\.)?Path\s*(?:[;\n,]|$)|=\s*(?:os|subprocess|pathlib|open)\s*(?:[;\n,]|$)`,
  ].join("|"),
);

/** Commands that read, run by name with no shell. */
const READING_COMMANDS: ReadonlySet<string> = new Set(["gh", "wacli", "gog", "jq", "date", "ps", "grep", "cat", "ls", "head", "tail", "wc", "stat"]);

interface Call {
  /** The arguments, split at the top level. */
  args: string[];
  /** Where the call's closing parenthesis is. */
  end: number;
}

/** The arguments of the call whose `(` is at `open`, or null where they do not end. */
function readCall(program: string, open: number): Call | null {
  const args: string[] = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open; i < program.length && i < open + 8192; i++) {
    const ch = program[i];
    if (ch === "'" || ch === '"') {
      const close = endOfString(program, i);
      if (close === -1) return null;
      i = close;
    } else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) {
        args.push(program.slice(from, i).trim());
        return { args, end: i };
      }
    } else if (ch === "," && depth === 1) {
      args.push(program.slice(from, i).trim());
      from = i + 1;
    }
  }
  return null;
}

/** Where the string that opens at `i` closes, or -1. */
function endOfString(program: string, i: number): number {
  const quote = program[i];
  const triple = program.startsWith(quote.repeat(3), i);
  const close = triple ? quote.repeat(3) : quote;
  for (let j = i + close.length; j < program.length; j++) {
    if (program[j] === "\\") j++;
    else if (program.startsWith(close, j)) return j + close.length - 1;
  }
  return -1;
}

/** What is spelled of a path expression: its text, with `\0` for a number the program fills in. Null when it is not spelled. */
type Spell = ((expression: string, depth?: number) => string | null) & { list: (expression: string) => string | null };

function spelledString(text: string): string | null {
  const match = /^([rfRF]{0,2})(["'])((?:(?!\2)[^\\\n])*)\2$/.exec(text.trim());
  if (!match) return null;
  let body = match[3];
  // Only a number, formatted: `f'{i:03d}.json'`.
  if (/f/i.test(match[1])) body = body.replace(/\{\w+:0?\d{0,2}d\}/g, "\0");
  return /[{}\\]/.test(body) ? null : body;
}

/**
 * Whether the code may give `name` another value than its one assignment.
 * Every other time it is written must be a use that cannot bind it: followed by
 * `.`, `/` or `+`, filled into an f-string, or an argument of a call. Nothing
 * here is a list of the ways to bind a name: a use that is none of these counts.
 */
function boundElsewhere(code: string, name: string): boolean {
  if (/\bcase\b|\\\n/.test(code)) return true;
  let assignments = 0;
  for (const match of code.matchAll(new RegExp(`(?<![\\w.])${name}(?!\\w)`, "g"))) {
    const before = code.slice(0, match.index);
    const after = code.slice(match.index + name.length, match.index + name.length + 64);
    if (/^[ \t]*=(?!=)/.test(after) && /(?:^|[\n;:])[ \t]*$/.test(before)) {
      assignments++;
      continue;
    }
    // A call's keyword of the same name: `f(x, name=1)`.
    if (/^[ \t]*=(?!=)/.test(after) && /[(,]\s*$/.test(before) && insideCall(before)) continue;
    if (/^[ \t]*(?:\.|\/(?![/=])|\+(?!=))/.test(after)) continue;
    if (/\{$/.test(before) && /^[ \t]*[}:!]/.test(after)) continue;
    if (/[(,]\s*$/.test(before) && /^\s*[,)]/.test(after) && insideCall(before)) continue;
    return true;
  }
  return assignments !== 1;
}

/** Whether what follows `before` is inside the parentheses of a call, not of a definition or a target. */
function insideCall(before: string): boolean {
  let depth = 0;
  for (let i = before.length - 1; i >= 0 && i > before.length - 4096; i--) {
    const ch = before[i];
    if (ch === ")" || ch === "]" || ch === "}") depth++;
    else if (ch === "[" || ch === "{") {
      if (depth === 0) return false;
      depth--;
    } else if (ch === "(") {
      if (depth > 0) {
        depth--;
        continue;
      }
      const head = /(?:^|[\n;])([^\n;]*)$/.exec(before.slice(0, i))![1];
      return /\w$/.test(head) && !/\b(?:for|in|and|or|not|if|elif|else|return|with|as|del|lambda|case|while|yield|import|print)$/.test(head) && !/\b(?:def|class|lambda)\b/.test(head);
    }
  }
  return false;
}

/** The program's path expressions, read through the names it gives one spelled value. */
function speller(program: string, code = program): Spell {
  const assigned = new Map<string, string[]>();
  for (const match of program.matchAll(/(?:^|[\n;:])[ \t]*([A-Za-z_]\w*)[ \t]*=(?!=)[ \t]*([^\n;]*)/g)) {
    if (code[match.index + match[0].length - match[2].length - 1] === " " && code.slice(match.index, match.index + match[0].length).trim() === "") continue;
    assigned.set(match[1], [...(assigned.get(match[1]) ?? []), match[2]]);
  }
  const once = (name: string): string | null => {
    const values = assigned.get(name);
    if (values?.length !== 1) return null;
    return boundElsewhere(code, name) ? null : values[0].trim();
  };
  const read = (expression: string, depth = 0): string | null => {
    if (depth > 6) return null;
    let text = expression.trim();
    while (/^\(/.test(text) && readCall(text, 0)?.end === text.length - 1) text = text.slice(1, -1).trim();
    const literal = spelledString(text);
    if (literal !== null) return literal;
    if (/^(?:pathlib\.)?Path\.home\(\)$/.test(text)) return "~";
    if (/^[A-Za-z_]\w*$/.test(text)) {
      const value = once(text);
      return value === null ? null : read(value, depth + 1);
    }
    const tidy = text.replace(/\.(?:expanduser|absolute)\(\)$/, "");
    if (tidy !== text) return read(tidy, depth + 1);
    const wrapped = /^(?:(?:pathlib\.)?Path|os\.path\.expanduser|str)\(/.exec(text);
    if (wrapped) {
      const call = readCall(text, wrapped[0].length - 1);
      if (call && call.end === text.length - 1 && call.args.length === 1) return read(call.args[0], depth + 1);
    }
    const joined = /^os\.path\.join\(/.exec(text);
    if (joined) {
      const call = readCall(text, joined[0].length - 1);
      if (!call || call.end !== text.length - 1) return null;
      const parts = call.args.map((arg) => read(arg, depth + 1));
      return parts.some((part) => part === null || part.startsWith("/")) && parts[0] === null ? null : parts.includes(null) || parts.slice(1).some((part) => part!.startsWith("/")) ? null : parts.join("/");
    }
    // `base / 'x.json'`, `base + '/x.json'`: at the top level only.
    const operator = /^(.+?)\s*([+/])\s*([rfRF]{0,2}["'][^"'\\\n]*["'])$/.exec(text);
    if (operator) {
      const left = read(operator[1], depth + 1);
      const right = spelledString(operator[3]);
      if (left === null || right === null || (operator[2] === "/" && right.startsWith("/"))) return null;
      return operator[2] === "/" ? `${left}/${right}` : left + right;
    }
    return null;
  };
  return Object.assign(read, { list: (expression: string): string | null => (/^[A-Za-z_]\w*$/.test(expression.trim()) ? once(expression.trim()) : null) });
}

/** The expression a method is called on: what ends just before `.` at `dot`. */
function receiver(program: string, dot: number): string | null {
  let i = dot - 1;
  while (/\s/.test(program[i] ?? "")) i--;
  if (program[i] === ")") {
    let depth = 0;
    let j = i;
    for (; j >= 0 && j > dot - 2048; j--) {
      if (program[j] === ")") depth++;
      else if (program[j] === "(" && --depth === 0) break;
    }
    if (depth !== 0) return null;
    const name = /[\w.]*$/.exec(program.slice(Math.max(0, j - 64), j))![0];
    return program.slice(j - name.length, i + 1);
  }
  const name = /[A-Za-z_]\w*$/.exec(program.slice(Math.max(0, i - 63), i + 1))?.[0];
  return name ?? null;
}

/**
 * A Python program with its comments and the text of its strings blank, every
 * offset kept: what is left is code. An f-string keeps what follows its first
 * brace. A string that does not end is left as written, with all after it.
 */
export function pythonCode(program: string): string {
  let out = "";
  for (let i = 0; i < program.length; ) {
    const ch = program[i];
    if (ch === "#") {
      const end = program.indexOf("\n", i);
      const to = end === -1 ? program.length : end;
      out += " ".repeat(to - i);
      i = to;
    } else if (ch === "'" || ch === '"') {
      const close = endOfString(program, i);
      const triple = program.startsWith(ch.repeat(3), i);
      if (close === -1 || (!triple && program.slice(i, close + 1).includes("\n"))) return out + program.slice(i);
      const body = program.slice(i, close + 1);
      const formatted = /(?:^|[^\w])(?:[rR]?[fF][rR]?)$/.test(program.slice(Math.max(0, i - 3), i));
      const brace = formatted ? body.search(/\{/) : -1;
      out += brace === -1 ? " ".repeat(body.length) : " ".repeat(brace) + body.slice(brace).replace(/["']/g, " ");
      i = close + 1;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** The user's script, or a reading command (""), that a command's words run; null for anything else. */
function scriptOf(words: readonly string[], spell: Spell): string | null {
  const at = words[0] === "sys.executable" || /^["'](?:[\w./~-]*\/)?python3?["']$/.test(words[0] ?? "") ? 1 : 0;
  const path = spell(words[at] ?? "");
  if (path === null) return null;
  if (at === 0 && READING_COMMANDS.has(path)) return words.some((word) => /--pre\b|alias|extension/.test(word)) ? null : "";
  return /^(?!\/(?:usr|bin|sbin|opt)\/)[\w./~@+-]*\/[\w.@+-]+\.(?:py|sh|mjs)$/.test(path) && !path.includes("..") ? path : null;
}

/**
 * The program with each command it runs without a shell, where that command is
 * the user's own script or only reads, taken out. Null where one is neither.
 */
export function withoutProvenCommands(program: string, python = false): string | null {
  const code = python ? pythonCode(program) : program;
  const spell = speller(program, code);
  const lists: string[] = [];
  let rest = "";
  let from = 0;
  for (const match of program.matchAll(/\bsubprocess\.(?:run|check_output|check_call)\(/g)) {
    if (match.index < from || code[match.index] === " ") continue;
    const call = readCall(program, match.index + match[0].length - 1);
    if (!call || /\bshell\b|\bexecutable\s*=/.test(call.args.join(","))) return null;
    const listed = /^\[/.test(call.args[0] ?? "") ? call.args[0] : spell.list(call.args[0] ?? "");
    const words = listed?.startsWith("[") ? readCall(`(${listed.slice(1, -1)})`, 0)?.args ?? [] : [];
    if (scriptOf(words, spell) === null) return null;
    if (listed !== null && call.args[0] !== listed) lists.push(listed);
    rest += program.slice(from, match.index) + "ran(";
    from = call.args[0] === listed ? program.indexOf(call.args[0], match.index) + call.args[0].length : match.index + match[0].length;
  }
  rest += program.slice(from);
  for (const list of lists) rest = rest.replace(list, "[]");
  return rest;
}

/**
 * Whether the program only reads, or writes only paths it spells out that
 * `mayWrite` accepts. A spelled path may hold `\0`, a number filled in.
 * `python` when it is known to be Python: the text of its strings is then not
 * read as code.
 */
export function programProvesItsWrites(program: string, mayWrite: (path: string) => boolean, python = false): boolean {
  if (program.length > 32_000) return false;
  const text = withoutProvenCommands(program, python);
  if (text === null) return false;
  const code = python ? pythonCode(text) : text;
  const spell = speller(text, code);
  for (const match of code.matchAll(/\breplace\b/g)) {
    // `.replace('a', 'b')` is text; `p.replace(q)` moves a file.
    const open = match.index + match[0].length;
    const call = text[match.index - 1] === "." && text[open] === "(" ? readCall(text, open) : null;
    if (!call || call.args.filter((arg) => arg !== "").length < 2 || call.args[0].startsWith("*")) return false;
  }
  // Each call the code makes must prove itself, where it stands.
  const writes = (pattern: RegExp, judge: (at: number, name: string) => boolean): boolean =>
    [...code.matchAll(pattern)].every((match) => judge(match.index, match[0]));
  const opens = writes(/\bopen\b/g, (index, name) => {
    const at = index + name.length;
    const call = text[at] === "(" ? readCall(text, at) : null;
    if (!call) return false;
    const method = text[index - 1] === ".";
    const args = call.args.filter((arg) => arg !== "" && !/^(?:encoding|errors|newline|buffering)\s*=\s*(?:["'][^"'\\]*["']|-?\d+)$/.test(arg));
    const mode = method ? args : args.slice(1);
    if ((!method && (args.length === 0 || args[0].startsWith("*"))) || mode.length > 1) {
      // `Image.open(p)`, `fitz.open(p)`: a library's, with a path of its own.
      return false;
    }
    if (mode.length === 0 || /^(?:mode\s*=\s*)?["']r[bt]?["']$/.test(mode[0])) return true;
    const library = method && /(?:Image|fitz|pdfplumber|openpyxl|wave|webbrowser)$/.test(text.slice(Math.max(0, index - 12), index - 1));
    if (library) return true;
    if (!/^(?:mode\s*=\s*)?["'][wax][bt]?["']$/.test(mode[0])) return false;
    const on = method ? receiver(text, index - 1) : args[0];
    const path = on === null ? null : spell(on);
    return path !== null && mayWrite(path);
  });
  if (!opens) return false;
  const written = writes(/\bwrite_(?:text|bytes)\b/g, (index) => {
    const on = text[index - 1] === "." ? receiver(text, index - 1) : null;
    const path = on === null ? null : spell(on);
    return path !== null && mayWrite(path);
  });
  if (!written) return false;
  const saved = writes(/\b(?:save|to_(?:csv|json|excel|parquet|pickle|sql|html|markdown|feather|hdf|latex|xml))\b/g, (index, name) => {
    const call = text[index + name.length] === "(" ? readCall(text, index + name.length) : null;
    if (!call) return false;
    const first = call.args[0] ?? "";
    if (first === "") return name !== "save";
    const path = spell(first);
    return path !== null && mayWrite(path);
  });
  if (!saved) return false;
  return !/\bsubprocess\b(?!\.(?:PIPE|DEVNULL|STDOUT|CalledProcessError|TimeoutExpired)\b)/.test(code.replace(/\bimport\s+[\w, .]*/g, (list) => list.replace(/\bsubprocess\b(?!\s+as)/g, "x"))) &&
    !UNPROVEN_RE.test(code.replace(/\bre\.compile\(/g, "re.search("));
}
