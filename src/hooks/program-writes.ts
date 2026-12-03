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
const READING_COMMANDS: ReadonlySet<string> = new Set(["jq", "ps", "grep", "cat", "ls", "head", "tail", "wc", "stat"]);

/** The standard library's modules. Any other module is the user's own, or a package they installed. */
const STANDARD_MODULES: ReadonlySet<string> = new Set(
  (
    "abc aifc antigravity argparse array ast asyncio atexit audioop base64 bdb binascii bisect builtins bz2 cProfile calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib imghdr importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt multiprocessing netrc nis nntplib nt ntpath nturl2path numbers opcode operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtplib sndhdr socket socketserver spwd sqlite3 sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo"
  ).split(" "),
);

/** The standard modules a program may use here: what each offers is in the lists below, and no more. */
const READING_MODULES: ReadonlySet<string> = new Set(
  "json re os sys glob pathlib datetime time collections csv math hashlib subprocess sqlite3 html textwrap itertools statistics zoneinfo base64 struct uuid email urllib string random decimal fractions difflib pprint concurrent zipfile unicodedata calendar heapq bisect copy typing dataclasses enum traceback __future__".split(" "),
);

/** What may be named of `os` and `sys`, whose other names change files or run things. */
const READING_ATTRIBUTES: Readonly<Record<string, RegExp>> = {
  os: /^(?:path|environ|getenv|listdir|scandir|walk|stat|lstat|getcwd|sep|linesep|getpid|fspath|makedirs|mkdir)$/,
  sys: /^(?:argv|stdin|stdout|stderr|exit|path|executable|version|version_info|maxsize|getsizeof)$/,
  subprocess: /^(?:PIPE|DEVNULL|STDOUT|CalledProcessError|TimeoutExpired)$/,
};

/** Functions and methods that change no file, whatever they are called on. */
const READING_CALLS: ReadonlySet<string> = new Set(
  (
    // Built in.
    "print len str int float bool list dict set tuple frozenset sorted reversed enumerate range zip map filter sum min max any all abs round isinstance issubclass repr ord chr hex bin format iter next bytes bytearray type slice divmod pow hash id input SystemExit Exception ValueError KeyError RuntimeError AssertionError TypeError FileNotFoundError ran " +
    // Text.
    "strip lstrip rstrip split rsplit splitlines partition rpartition join lower upper title capitalize casefold startswith endswith find rfind index rindex count isdigit isalpha isalnum isspace isupper islower zfill ljust rjust center encode decode expandtabs translate maketrans removeprefix removesuffix replace swapcase isnumeric isdecimal " +
    // Collections.
    "get items keys values append extend insert pop popitem clear update setdefault add discard union intersection difference issubset issuperset sort reverse copy fromkeys Counter defaultdict OrderedDict deque namedtuple most_common elements appendleft popleft total chain from_iterable groupby islice product combinations permutations accumulate zip_longest count repeat heappush heappop nlargest nsmallest " +
    // json, re, dates, numbers.
    "loads dumps load dump JSONDecodeError raw_decode JSONDecoder search match fullmatch findall finditer sub subn escape group groups groupdict start end span now utcnow today fromtimestamp utcfromtimestamp fromisoformat strptime strftime isoformat timestamp date time datetime timedelta timezone ZoneInfo astimezone total_seconds weekday isoweekday isocalendar combine utcoffset year month day perf_counter monotonic localtime gmtime mktime ctime mean median stdev pstdev sqrt floor ceil log log10 exp Decimal quantize Fraction gcd fsum isnan isinf hypot " +
    // Reading files and what is in them.
    "open read readline readlines read_text read_bytes exists isfile isdir is_file is_dir stat lstat getsize getmtime glob rglob iglob iterdir listdir scandir walk expanduser home resolve absolute relative_to as_posix with_suffix with_name joinpath basename dirname splitext commonpath abspath normpath realpath relpath isabs samefile cwd getcwd getenv Path PurePath reader DictReader namelist infolist getinfo ZipFile close seek tell flush fileno " +
    // Writing what `open` and `write_text` proved, and making directories.
    "write writelines write_text write_bytes writer DictWriter writerow writerows writeheader mkdir makedirs save to_csv to_json to_excel to_parquet to_html to_markdown to_latex to_dict to_records " +
    // Digests, encodings, databases, spreadsheets, pages, images read.
    "md5 sha1 sha256 sha512 hexdigest digest b64encode b64decode urlsafe_b64decode urlsafe_b64encode unpack pack calcsize uuid4 uuid5 connect cursor execute executemany fetchone fetchall fetchmany commit Row load_workbook iter_rows iter_cols cell active max_row rows columns sheet_by_name append_rows BeautifulSoup find_all select select_one get_text unescape quote unquote urlparse urlencode parse_qs urljoin Request urlopen getcode info crop resize convert getbbox getpixel getdata size rotate thumbnail point sharpen enhance head tail iterrows itertuples groupby agg merge read_csv read_excel read_json astype fillna dropna sort_values reset_index set_index value_counts nunique unique describe apply tolist shape wrap fill dedent indent shorten pprint pformat unified_diff ndiff SequenceMatcher ratio get_close_matches ThreadPoolExecutor submit result as_completed normalize category sleep fsdecode check_returncode communicate shuffle choice sample seed randint uniform format_exc print_exc message_from_string message_from_bytes get_payload walk get_content_type get_filename month_name monthrange field dataclass asdict isatty insert exit hasattr pp deepcopy is_relative_to quit"
  ).split(" "),
);

/** Words that stand before a parenthesis and call nothing. */
const CODE_KEYWORDS: ReadonlySet<string> = new Set("if elif else for in and or not while return lambda with as assert except yield is raise print from import global nonlocal pass del".split(" "));

/** Whether every module, name and call the code uses is one known to change no file. Anything else is not proven. */
function usesOnlyReadingCalls(code: string): boolean {
  if (/[^\t\n\x20-\x7e]/.test(code)) return false;
  // A decorator calls what it names; so does what a call or an index gives back.
  if (/(?:^|\n)[ \t]*@/.test(code) || /[)\]][ \t]*\(/.test(code)) return false;
  const own = new Set<string>();
  const ownModules = new Set<string>();
  for (const [, list] of code.matchAll(/(?:^|[\n;:])[ \t]*import[ \t]+([^\n;]+)/g)) {
    for (const item of list.split(",")) {
      const parts = /^[ \t]*([A-Za-z_]\w*)((?:\.\w+)*)(?:[ \t]+as[ \t]+(\w+))?[ \t]*$/.exec(item);
      if (!parts) return false;
      const [, top, , alias] = parts;
      if (STANDARD_MODULES.has(top) || top === "__future__" || top.startsWith("_")) {
        if (!READING_MODULES.has(top) || alias !== undefined) return false;
      } else ownModules.add(alias ?? top);
    }
  }
  for (const [, top, list] of code.matchAll(/(?:^|[\n;:])[ \t]*from[ \t]+([A-Za-z_.]\w*)(?:\.\w+)*[ \t]+import[ \t]+([^\n;]+)/g)) {
    const names = list.replace(/[()]/g, " ").split(",").map((item) => item.trim()).filter(Boolean);
    const standard = STANDARD_MODULES.has(top) || top === "__future__" || top.startsWith("_");
    for (const item of names) {
      const parts = /^([A-Za-z_]\w*)(?:[ \t]+as[ \t]+(\w+))?$/.exec(item);
      if (!parts) return false;
      if (!standard) own.add(parts[2] ?? parts[1]);
      else if (!READING_MODULES.has(top) || parts[2] !== undefined || (!READING_CALLS.has(parts[1]) && !/^[A-Z]/.test(parts[1]) && !/^(?:path|environ|argv|futures|annotations|parse|request)$/.test(parts[1]))) return false;
      else if (top in READING_ATTRIBUTES && !READING_ATTRIBUTES[top].test(parts[1])) return false;
    }
  }
  for (const [, name] of code.matchAll(/\b(?:def|class)[ \t]+(\w+)/g)) own.add(name);
  // Nothing here may be the program's own: what is trusted by name must be what it names.
  for (const name of own) if (/^(?:str|Path|open|ran|ZipFile|save|to_\w+)$/.test(name) || name in READING_ATTRIBUTES || READING_MODULES.has(name)) return false;
  for (const name of ownModules) if (name in READING_ATTRIBUTES || READING_MODULES.has(name)) return false;
  if (/\b(?:str|Path|open|print|json|os|sys|glob|pathlib|subprocess|expanduser|ran)(?:\.\w+)*[ \t]*(?:[-+*/|&^]|\/\/|:)?=(?!=)(?![^\n;]*\bencoding)/.test(code.replace(/[(,][ \t]*\w+[ \t]*=(?!=)/g, "("))) return false;
  for (const match of code.matchAll(/(?<![\w.])(open|os|sys|subprocess|pathlib|Path|json|glob|ran)\b(?![ \t]*[.(])/g)) {
    const line = code.slice(code.lastIndexOf("\n", match.index) + 1, match.index);
    if (!/(?:^|[;:])[ \t]*(?:import|from)\b[^;]*$/.test(line)) return false;
  }
  for (const [, , ref] of code.matchAll(/(\bfor|\bas|\bglobal|\bdef\s+\w+\s*\([^)]*|\blambda[^:\n]*)\s+(str|open|Path|os|sys|json)\b/g)) if (ref) return false;
  for (const [, module, attribute] of code.matchAll(/(?<![\w.])(os|sys|subprocess)[ \t]*\.[ \t]*(\w+)/g)) {
    if (!READING_ATTRIBUTES[module].test(attribute)) return false;
  }
  if (/(?<![\w.])(?:os|sys|subprocess)[ \t]*\.(?![ \t]*\w)/.test(code)) return false;
  // What turns `~` into a path must be what it was, and so must the home it reads.
  if (/\b(?:expanduser|expandvars|home)\b(?![ \t]*\()/.test(code.replace(/\bimport[^\n;]*/g, ""))) return false;
  if (/\bos\.path\.join\b(?![ \t]*\()/.test(code)) return false;
  if (/\benviron\b(?![ \t]*\.[ \t]*get[ \t]*\()/.test(code.replace(/\bimport[^\n;]*/g, "")) && /\b(?:expanduser|home)\b/.test(code)) return false;
  for (const match of code.matchAll(/([A-Za-z_]\w*)[ \t]*\(/g)) {
    const name = match[1];
    const method = /\.[ \t]*$/.test(code.slice(Math.max(0, match.index - 8), match.index));
    if (!method && (CODE_KEYWORDS.has(name) || own.has(name))) continue;
    if (method) {
      const on = /([A-Za-z_]\w*)[ \t]*\.[ \t]*$/.exec(code.slice(Math.max(0, match.index - 64), match.index))?.[1];
      if (on !== undefined && ownModules.has(on)) continue;
    }
    if (!READING_CALLS.has(name)) return false;
  }
  return true;
}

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
  // A loop's or a comprehension's target, wherever it stands.
  const target = new RegExp(`(?<![\\w.])${name}(?!\\w)`);
  for (const { index } of code.matchAll(/\bfor\b/g)) {
    const loop = /^for\b((?:(?!\bin\b)[\s\S]){0,400})/.exec(code.slice(index, index + 410))![1];
    if (target.test(loop)) return true;
  }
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
    // Less a comment after it: blank in the code, not in the text.
    const kept = code.slice(match.index + match[0].length - match[2].length, match.index + match[0].length).trimEnd().length;
    const value = /["']\s*$/.test(match[2]) || !match[2].includes("#") ? match[2] : match[2].slice(0, Math.max(kept, match[2].indexOf("#")));
    assigned.set(match[1], [...(assigned.get(match[1]) ?? []), value]);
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
  if (at === 0 && path === "gh") {
    // `gh api`, and what only shows: `gh release download -O` writes a file.
    const [group, verb] = words.slice(1, 3).map((word) => spell(word));
    return group === "api" || (/^(?:pr|issue|run|repo|release|workflow|search)$/.test(group ?? "") && /^(?:view|list|diff|checks|status|issues|prs|code)$/.test(verb ?? "")) ? "" : null;
  }
  if (at === 0 && READING_COMMANDS.has(path)) return "";
  return /^(?!\/(?:usr|bin|sbin|opt)\/)[\w./~@+-]*\/[\w.@+-]+\.(?:py|sh|mjs)$/.test(path) && !path.includes("..") ? path : null;
}

/**
 * The program with each command it runs without a shell, where that command is
 * the user's own script or only reads, taken out. Null where one is neither.
 */
/**
 * Whether the program runs agent files as commands and names them nowhere else,
 * with no way to get a name back from a command it ran. What it writes is then
 * no different from a program that names no agent directory.
 */
export function namesOnlyCommands(program: string, names: (rest: string) => boolean): boolean {
  const rest = withoutProvenCommands(program, true);
  if (rest === null || names(rest)) return false;
  const code = pythonCode(rest);
  return !/\.(?:args|cmd)\b/.test(code) && !/[\r\f\v]/.test(program) && !UNPROVEN_RE.test(code.replace(/\bre\.compile\(/g, "re.search(")) && usesOnlyReadingCalls(code);
}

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
  // Text that opens as one long string is a program still in its quotes.
  if (/^\s*["']/.test(program) && endOfString(program.trim(), 0) === program.trim().length - 1) return false;
  // Only Python is read this closely; `\r` ends a comment there and not here.
  if (!python || /[\r\f\v]/.test(program) || /coding[:=]/.test(program.split("\n", 2).join("\n"))) return false;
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
  // `zipfile.ZipFile(p)` reads; with a mode it may not.
  if (!writes(/\bZipFile\b/g, (index, name) => readCall(text, index + name.length)?.args.length === 1)) return false;
  if (!usesOnlyReadingCalls(code)) return false;
  return !/\bsubprocess\b(?!\.(?:PIPE|DEVNULL|STDOUT|CalledProcessError|TimeoutExpired)\b)/.test(code.replace(/\bimport\s+[\w, .]*/g, (list) => list.replace(/\bsubprocess\b(?!\s+as)/g, "x"))) &&
    !UNPROVEN_RE.test(code.replace(/\bre\.compile\(/g, "re.search("));
}
