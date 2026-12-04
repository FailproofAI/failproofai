/**
 * Codex "code mode" transcript support.
 *
 * From roughly Codex 0.146, and for every tool call on 0.172, Codex writes a
 * tool call as a `custom_tool_call` record rather than a `function_call`. Two
 * names occur:
 *
 *   - `exec`        — `input` is a JavaScript snippet the model wrote, which
 *                     calls the real tools through `tools.<name>(...)`, e.g.
 *                     `const r = await tools.exec_command({cmd:"ls",workdir:"/x"});`
 *   - `apply_patch` — `input` is the freeform patch text itself.
 *
 * This module turns an `exec` snippet into the tool calls it makes, so the
 * audit sees `exec_command {cmd}` (→ Bash) instead of one opaque script.
 *
 * It READS LITERALS ONLY and never evaluates anything. An argument it cannot
 * read as a literal (a variable, a function call, a spread) is left out, and
 * the call carries the whole snippet as `code` so nothing is hidden: a guessed
 * command would be worse than an unknown one. Template literals are kept as
 * their source text, `${…}` included.
 */

export interface CodeModeCall {
  /** Inner tool name, e.g. `exec_command`, `write_stdin`, `apply_patch`. */
  name: string;
  /** The first argument, read as a literal. Object properties that are not
   *  literals are omitted. A string argument (apply_patch) is returned as-is
   *  under `input` by the caller. */
  arg: unknown;
  /** True when some or all of the argument could not be read as a literal. */
  partial: boolean;
}

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;

/** Template-in-substitution nesting past which the rest of the snippet is
 *  treated as opaque (never as calls). Real snippets nest one or two deep. */
const MAX_NESTING = 16;

/** Characters after which a `/` starts a regex literal rather than division. */
const REGEX_PRECEDERS = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);

/** Skip a quoted string starting at `i` (the opening quote). Returns the index
 *  just past the closing quote, or `s.length` when unterminated. */
function skipQuoted(s: string, i: number): number {
  const q = s[i];
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === "\\") { j += 2; continue; }
    if (c === q) return j + 1;
    if (c === "\n" && q !== "`") return j; // unterminated single-line string
    j++;
  }
  return s.length;
}

/** Skip a template literal starting at `i` (the backtick), including any
 *  `${…}` substitutions and whatever strings they contain. */
function skipTemplate(s: string, i: number, nest = 0): number {
  if (nest > MAX_NESTING) return s.length;
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === "\\") { j += 2; continue; }
    if (c === "`") return j + 1;
    if (c === "$" && s[j + 1] === "{") {
      j = skipCode(s, j + 2, "}", nest + 1);
      continue;
    }
    j++;
  }
  return s.length;
}

function skipRegex(s: string, i: number): number {
  let j = i + 1;
  let inClass = false;
  while (j < s.length) {
    const c = s[j];
    if (c === "\\") { j += 2; continue; }
    if (c === "\n") return j;
    if (inClass) { if (c === "]") inClass = false; }
    else if (c === "[") inClass = true;
    else if (c === "/") {
      j++;
      while (j < s.length && IDENT_PART.test(s[j])) j++;
      return j;
    }
    j++;
  }
  return s.length;
}

/** Advance through code from `i` until the matching `close` at depth 0,
 *  skipping strings, templates, comments and regexes. Returns the index just
 *  past `close`, or `s.length`. */
function skipCode(s: string, i: number, close: string, nest = 0): number {
  if (nest > MAX_NESTING) return s.length;
  let depth = 0;
  let prev = "";
  let j = i;
  while (j < s.length) {
    const c = s[j];
    if (c === "\"" || c === "'") { j = skipQuoted(s, j); prev = "a"; continue; }
    if (c === "`") { j = skipTemplate(s, j, nest + 1); prev = "a"; continue; }
    if (c === "/" && s[j + 1] === "/") { const n = s.indexOf("\n", j); j = n < 0 ? s.length : n; continue; }
    if (c === "/" && s[j + 1] === "*") { const n = s.indexOf("*/", j + 2); j = n < 0 ? s.length : n + 2; continue; }
    if (c === "/" && REGEX_PRECEDERS.has(prev)) { j = skipRegex(s, j); prev = "a"; continue; }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0 && c === close) return j + 1;
      depth--;
    }
    if (!/\s/.test(c)) prev = IDENT_PART.test(c) ? "a" : c;
    j++;
  }
  return s.length;
}

// ── Literal reader ──

class Unreadable extends Error {}

interface Reader { s: string; i: number; partial: boolean }

function ws(r: Reader): void {
  for (;;) {
    while (r.i < r.s.length && /\s/.test(r.s[r.i])) r.i++;
    if (r.s.startsWith("//", r.i)) { const n = r.s.indexOf("\n", r.i); r.i = n < 0 ? r.s.length : n; continue; }
    if (r.s.startsWith("/*", r.i)) { const n = r.s.indexOf("*/", r.i + 2); r.i = n < 0 ? r.s.length : n + 2; continue; }
    return;
  }
}

function decodeEscape(s: string, i: number): [string, number] {
  // s[i] is the character after the backslash.
  const c = s[i];
  switch (c) {
    case "n": return ["\n", i + 1];
    case "t": return ["\t", i + 1];
    case "r": return ["\r", i + 1];
    case "b": return ["\b", i + 1];
    case "f": return ["\f", i + 1];
    case "v": return ["\v", i + 1];
    case "0": return ["\0", i + 1];
    case "\n": return ["", i + 1]; // line continuation
    case "x": {
      const h = s.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(h)) return [String.fromCharCode(parseInt(h, 16)), i + 3];
      return ["x", i + 1];
    }
    case "u": {
      if (s[i + 1] === "{") {
        const end = s.indexOf("}", i + 2);
        const h = end < 0 ? "" : s.slice(i + 2, end);
        if (/^[0-9a-fA-F]{1,6}$/.test(h) && parseInt(h, 16) <= 0x10ffff) return [String.fromCodePoint(parseInt(h, 16)), end + 1];
        return ["u", i + 1];
      }
      const h = s.slice(i + 1, i + 5);
      if (/^[0-9a-fA-F]{4}$/.test(h)) return [String.fromCharCode(parseInt(h, 16)), i + 5];
      return ["u", i + 1];
    }
    default: return [c ?? "", i + 1];
  }
}

function readString(r: Reader): string {
  const q = r.s[r.i];
  let out = "";
  let j = r.i + 1;
  while (j < r.s.length) {
    const c = r.s[j];
    if (c === "\\") { const [t, n] = decodeEscape(r.s, j + 1); out += t; j = n; continue; }
    if (c === q) { r.i = j + 1; return out; }
    if (c === "\n") throw new Unreadable();
    out += c;
    j++;
  }
  throw new Unreadable();
}

/** A template literal's text, escapes decoded, `${…}` kept as written. */
function readTemplate(r: Reader): string {
  let out = "";
  let j = r.i + 1;
  while (j < r.s.length) {
    const c = r.s[j];
    if (c === "\\") { const [t, n] = decodeEscape(r.s, j + 1); out += t; j = n; continue; }
    if (c === "`") { r.i = j + 1; return out; }
    if (c === "$" && r.s[j + 1] === "{") {
      const end = skipCode(r.s, j + 2, "}");
      out += r.s.slice(j, end);
      r.partial = true;
      j = end;
      continue;
    }
    out += c;
    j++;
  }
  throw new Unreadable();
}

function readIdent(r: Reader): string {
  const start = r.i;
  if (!IDENT_START.test(r.s[r.i] ?? "")) throw new Unreadable();
  while (r.i < r.s.length && IDENT_PART.test(r.s[r.i])) r.i++;
  return r.s.slice(start, r.i);
}

/** Skip one expression we cannot read, stopping before a `,` or the closing
 *  bracket at depth 0. */
function skipExpression(r: Reader): void {
  let depth = 0;
  while (r.i < r.s.length) {
    const c = r.s[r.i];
    if (c === "\"" || c === "'") { r.i = skipQuoted(r.s, r.i); continue; }
    if (c === "`") { r.i = skipTemplate(r.s, r.i); continue; }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") { if (depth === 0) return; depth--; }
    else if (c === "," && depth === 0) return;
    r.i++;
  }
}

const NOT_A_VALUE = Symbol("not-a-value");

function readValue(r: Reader, depth: number): unknown {
  if (depth > 32) throw new Unreadable();
  ws(r);
  const c = r.s[r.i];
  if (c === "\"" || c === "'") return readString(r);
  if (c === "`") return readTemplate(r);
  if (c === "{") return readObject(r, depth);
  if (c === "[") return readArray(r, depth);
  const num = /^-?(?:0[xX][0-9a-fA-F]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?)/.exec(r.s.slice(r.i, r.i + 64));
  if (num && num[0] !== "-") {
    const after = r.s[r.i + num[0].length] ?? "";
    if (!IDENT_PART.test(after) && after !== ".") {
      r.i += num[0].length;
      return Number(num[0].replace(/_/g, ""));
    }
  }
  if (IDENT_START.test(c ?? "")) {
    const save = r.i;
    const id = readIdent(r);
    ws(r);
    const next = r.s[r.i] ?? "";
    if ([",", "}", "]", ")"].includes(next)) {
      if (id === "true") return true;
      if (id === "false") return false;
      if (id === "null") return null;
      if (id === "undefined") return undefined;
    }
    r.i = save;
  }
  // Anything else: a variable, a call, arithmetic. Not read.
  skipExpression(r);
  r.partial = true;
  return NOT_A_VALUE;
}

function readObject(r: Reader, depth: number): Record<string, unknown> {
  r.i++; // {
  const out: Record<string, unknown> = {};
  for (;;) {
    ws(r);
    if (r.s[r.i] === "}") { r.i++; return out; }
    if (r.i >= r.s.length) throw new Unreadable();
    let key: string | undefined;
    const c = r.s[r.i];
    if (c === "\"" || c === "'") key = readString(r);
    else if (r.s.startsWith("...", r.i) || c === "[") { skipExpression(r); r.partial = true; }
    else if (/\d/.test(c)) { const m = /^\d+/.exec(r.s.slice(r.i))!; key = m[0]; r.i += m[0].length; }
    else key = readIdent(r);
    ws(r);
    if (key !== undefined) {
      if (r.s[r.i] === ":") {
        r.i++;
        const v = readValue(r, depth + 1);
        if (v !== NOT_A_VALUE) out[key] = v;
      } else if (r.s[r.i] === "(") {
        skipExpression(r); // method shorthand
        r.partial = true;
      } else {
        r.partial = true; // shorthand `{ cmd }` — a variable
      }
    }
    ws(r);
    if (r.s[r.i] === ",") { r.i++; continue; }
    if (r.s[r.i] === "}") { r.i++; return out; }
    throw new Unreadable();
  }
}

function readArray(r: Reader, depth: number): unknown[] {
  r.i++; // [
  const out: unknown[] = [];
  for (;;) {
    ws(r);
    if (r.s[r.i] === "]") { r.i++; return out; }
    if (r.i >= r.s.length) throw new Unreadable();
    const v = readValue(r, depth + 1);
    if (v !== NOT_A_VALUE) out.push(v);
    ws(r);
    if (r.s[r.i] === ",") { r.i++; continue; }
    if (r.s[r.i] === "]") { r.i++; return out; }
    throw new Unreadable();
  }
}

/** Read the first argument of a call whose `(` is at `open`. */
function readFirstArgument(code: string, open: number): { arg: unknown; partial: boolean } {
  const r: Reader = { s: code, i: open + 1, partial: false };
  try {
    ws(r);
    if (r.s[r.i] === ")") return { arg: undefined, partial: false };
    const v = readValue(r, 0);
    if (v === NOT_A_VALUE) return { arg: undefined, partial: true };
    return { arg: v, partial: r.partial };
  } catch {
    return { arg: undefined, partial: true };
  }
}

/** Upper bound on calls taken from one snippet. A loop issues one call site
 *  however many times it runs, so real snippets stay far below this. */
const MAX_CALLS = 64;

/**
 * The `tools.<name>(…)` call sites in a Codex code-mode `exec` snippet, in
 * source order. Text inside strings, templates, comments and regex literals is
 * never mistaken for a call. A call site inside a loop appears once.
 */
export function extractCodeModeCalls(code: string, nest = 0): CodeModeCall[] {
  if (nest > MAX_NESTING) return [];
  const calls: CodeModeCall[] = [];
  let prev = "";
  let i = 0;
  while (i < code.length && calls.length < MAX_CALLS) {
    const c = code[i];
    if (c === "\"" || c === "'") { i = skipQuoted(code, i); prev = "a"; continue; }
    if (c === "`") {
      // A template's own substitutions can make calls: `${await tools.x(…)}`.
      const end = skipTemplate(code, i);
      const inner = code.slice(i + 1, end - 1);
      let k = inner.indexOf("${");
      while (k >= 0 && calls.length < MAX_CALLS) {
        const close = skipCode(inner, k + 2, "}");
        for (const call of extractCodeModeCalls(inner.slice(k + 2, close - 1), nest + 1)) {
          if (calls.length < MAX_CALLS) calls.push(call);
        }
        k = inner.indexOf("${", close);
      }
      i = end;
      prev = "a";
      continue;
    }
    if (c === "/" && code[i + 1] === "/") { const n = code.indexOf("\n", i); i = n < 0 ? code.length : n; continue; }
    if (c === "/" && code[i + 1] === "*") { const n = code.indexOf("*/", i + 2); i = n < 0 ? code.length : n + 2; continue; }
    if (c === "/" && REGEX_PRECEDERS.has(prev)) { i = skipRegex(code, i); prev = "a"; continue; }

    if (IDENT_START.test(c)) {
      let j = i;
      while (j < code.length && IDENT_PART.test(code[j])) j++;
      const word = code.slice(i, j);
      // `tools` as its own identifier, not `x.tools` or `mytools`.
      if (word === "tools" && prev !== ".") {
        const m = /^\s*\.\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(code.slice(j, j + 256));
        if (m) {
          const open = j + m[0].length - 1;
          const { arg, partial } = readFirstArgument(code, open);
          calls.push({ name: m[1], arg, partial });
          // Keep scanning inside the arguments: `tools.a({x: await tools.b()})`
          // is rare but real calls should not hide in each other.
          i = open + 1;
          prev = "(";
          continue;
        }
      }
      i = j;
      prev = "a";
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return calls;
}

/** Every `*** Add|Update|Delete File:` path in a Codex patch, in order. */
export function patchedFiles(patch: string): string[] {
  const out: string[] = [];
  const re = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(patch)) !== null) out.push(m[1]);
  return out;
}
