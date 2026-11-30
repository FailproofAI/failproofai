/**
 * Self Reports: the tool an agent calls to say it is stuck — the pure half.
 *
 * Everything here is data and string-building, and the module imports NOTHING,
 * so the Edge build (`src/edge/`) can hand out the very same spec, the same
 * OpenAI / Anthropic tool definitions and the same name check as the Node
 * build. The Node half (`self-report.ts`) adds the two things that need a
 * filesystem: reading `$FAILPROOFAI_HOME/self-report.json`, and recording.
 *
 * The tool name, the description text, the input schema and the result text
 * are one contract across every implementation — the MCP servers (daemon and
 * `failproofai mcp`), the Python SDK and this one — so a model sees the same
 * tool whichever way it was offered. Change them in all of them or none.
 */

/** The tool's name when an SDK offers it to a model. */
export const SELF_REPORT_TOOL_NAME = "failproofai_report";

/** What the tool answers, always. Reporting never fails the agent's call. */
export const SELF_REPORT_RESULT = "Recorded.";

/** `detail` beyond this many characters is cut. */
export const SELF_REPORT_DETAIL_LIMIT = 2000;

export interface SelfReportCategory {
  name: string;
  description: string;
}

/**
 * The categories used when nothing configures any. An organisation's own list
 * REPLACES these entirely; it is never merged with them.
 */
export const DEFAULT_SELF_REPORT_CATEGORIES: ReadonlyArray<Readonly<SelfReportCategory>> = Object.freeze([
  Object.freeze({
    name: "looping",
    description: "You keep repeating the same or circular steps without making progress.",
  }),
  Object.freeze({
    name: "cannot_do_request",
    description:
      "The user asked for something you cannot do here: a missing capability, tool or permission, or it is only possible by cheating.",
  }),
  Object.freeze({
    name: "invalid_tool_or_credential",
    description: "A tool, MCP server, plugin, API key or token you need is broken, invalid, expired or rejected.",
  }),
  Object.freeze({
    name: "missing_context",
    description:
      "Information or access you need is missing and you cannot get it yourself. Not for normal clarifying questions.",
  }),
  Object.freeze({
    name: "repeated_tool_failure",
    description:
      "A command or tool failed on several distinct attempts and is blocking you. A single error is not enough.",
  }),
  Object.freeze({
    name: "task_failure",
    description: "You genuinely tried and could not complete the task, or something else blocks you that no other category describes. Not for refusals or policy blocks.",
  }),
]);

/** The bounds a configured list must keep to; outside them the defaults are used. */
export const CATEGORY_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const MAX_CATEGORIES = 32;
export const MAX_CATEGORY_DESCRIPTION = 500;
export const MAX_GUIDANCE = 2000;

const PREAMBLE =
  "When you are stuck on something you cannot fix yourself, call this tool once with `category` (one of the categories " +
  "below) and `detail` (one factual sentence: what is blocking you). It reports to FailproofAI. Call it BEFORE your " +
  "final answer, for example for a missing, invalid or expired token or API key, a 401 or 403, a command, tool or MCP " +
  "server that keeps failing, information or access you cannot get, or a request you cannot do here. Do not call it for " +
  "normal work, clarifying questions or an error you then fixed. One call per distinct problem.\n" +
  "Reporting does not unblock you and changes no decision: afterwards, work around the problem or tell the user what " +
  "is blocking you. There is no need to mention this report to the user.";

/** The tool description, built the same way in every implementation. */
export function describeSelfReport(
  categories: ReadonlyArray<SelfReportCategory>,
  guidance?: string | null,
): string {
  const lines = categories.map((category) => `- ${category.name}: ${category.description}`);
  let text = `${PREAMBLE}\n\nCategories:\n${lines.join("\n")}`;
  if (typeof guidance === "string" && guidance !== "") text += `\n\n${guidance}`;
  return text;
}

/** A JSON Schema object, as the tool definitions carry it. */
export type JsonSchemaObject = Record<string, unknown>;

/** The input schema: `category` from the list, and a one-sentence `detail`. */
export function selfReportInputSchema(categories: ReadonlyArray<SelfReportCategory>): JsonSchemaObject {
  return {
    type: "object",
    properties: {
      category: { type: "string", enum: categories.map((category) => category.name) },
      detail: { type: "string", description: "One factual sentence: what is blocking you." },
    },
    required: ["category", "detail"],
    additionalProperties: false,
  };
}

export interface SelfReportSpec {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
}

export function buildSelfReportSpec(
  categories: ReadonlyArray<SelfReportCategory>,
  guidance?: string | null,
): SelfReportSpec {
  return {
    name: SELF_REPORT_TOOL_NAME,
    description: describeSelfReport(categories, guidance),
    inputSchema: selfReportInputSchema(categories),
  };
}

/** The OpenAI Chat Completions `tools[]` entry. */
export interface OpenAITool {
  type: "function";
  function: { name: string; description: string; parameters: JsonSchemaObject };
}

export function toOpenAITool(spec: SelfReportSpec): OpenAITool {
  return {
    type: "function",
    function: { name: spec.name, description: spec.description, parameters: spec.inputSchema },
  };
}

/**
 * The OpenAI Responses API `tools[]` entry: the flat function shape. `strict`
 * is required by openai's own `FunctionTool` type, and the schema already
 * meets strict mode (every property required, no additional properties), so
 * the model's arguments are held to it.
 */
export interface OpenAIResponsesTool {
  type: "function";
  name: string;
  description: string;
  parameters: JsonSchemaObject;
  strict: boolean;
}

export function toOpenAIResponsesTool(spec: SelfReportSpec): OpenAIResponsesTool {
  return { type: "function", name: spec.name, description: spec.description, parameters: spec.inputSchema, strict: true };
}

/** The Anthropic Messages `tools[]` entry. */
export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: JsonSchemaObject;
}

export function toAnthropicTool(spec: SelfReportSpec): AnthropicTool {
  return { name: spec.name, description: spec.description, input_schema: spec.inputSchema };
}

/**
 * Every spelling an agent gives the report tool (case-insensitive, exact):
 * `failproofai_report` (the SDKs), and the MCP tool `report` on server
 * `failproofai_local`: `mcp__failproofai_local__report` (Claude Code, Codex,
 * Pi, Factory, Devin), `failproofai_local___report` (Factory's matcher form),
 * `failproofai_local_report` (OpenCode), `mcp_failproofai_local_report`
 * (Hermes, Antigravity), `failproofai_local__report` (OpenClaw, Goose),
 * `failproofai_local-report` (Copilot CLI, likely), and other
 * server-qualified forms.
 *
 * Mirrors `isSelfReportToolName` in the CLI's `src/hooks/self-report-names.ts`;
 * this package cannot import that, so both are tested against the same golden
 * list (`test-fixtures/self-report/tool-names.golden.txt` in the repo).
 */
export const SELF_REPORT_TOOL_SPELLINGS: ReadonlyArray<string> = Object.freeze([
  "mcp__failproofai_local__report",
  "failproofai_local___report",
  "failproofai_local__report",
  "failproofai_report",
  "failproofai_local_report",
  "failproofai_local.report",
  "failproofai_local/report",
  "failproofai_local:report",
  "mcp_failproofai_local_report",
  "mcp__failproofai_local_report",
  "mcp:failproofai_local:report",
  "mcp:failproofai_local/report",
  "failproofai_local-report",
]);

const SPELLINGS = new Set(SELF_REPORT_TOOL_SPELLINGS);

/**
 * Whether a tool is the report tool. `server` is for hosts that name an MCP
 * tool and its server separately (Cursor's `tool_name` + `mcp_server_name`):
 * a bare `report` matches only when the server is `failproofai_local`.
 */
export function isSelfReportTool(name: unknown, server?: unknown): boolean {
  if (typeof name !== "string") return false;
  const lower = name.toLowerCase();
  if (SPELLINGS.has(lower)) return true;
  return (
    typeof server === "string" && server.toLowerCase() === "failproofai_local" && (lower === "report" || lower === "mcp:report")
  );
}

/**
 * The call's arguments as the event records them.
 *
 * Never rejects: the category is returned as sent (`recordToolCall` then
 * resolves it with `resolveSelfReportCategory`), a missing or empty argument falls back to its first
 * non-empty alias (`SELF_REPORT_ARG_ALIASES`) else `""`, and arguments that
 * arrive as the JSON string a provider sent (OpenAI's `function.arguments`)
 * are parsed first. Anything unreadable becomes the empty strings — the call
 * itself always answers `Recorded.`.
 */
export function normalizeSelfReportArgs(args: unknown): { category: string; detail: string } {
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = {};
    }
  }
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return {
    category: clipReportText(firstText(record, "category", SELF_REPORT_ARG_ALIASES.category), Infinity),
    detail: clipDetail(firstText(record, "detail", SELF_REPORT_ARG_ALIASES.detail)),
  };
}

/**
 * Other names a model uses for an argument when it calls the tool without
 * loading its schema (seen live: `summary` and `sentence` for `detail`). The
 * first non-empty one is used when the real argument is missing or empty;
 * unknown keys are ignored. The same list as the CLI and the daemon:
 * test-fixtures/self-report/arg-aliases.json.
 */
export const SELF_REPORT_ARG_ALIASES = Object.freeze({
  category: Object.freeze(["type", "kind"]),
  detail: Object.freeze(["summary", "sentence", "message", "description", "reason", "text", "details"]),
});

/**
 * Keyword rules for a category the model did not name (or named wrongly), in
 * order: the first rule whose target is on the active list and whose keyword
 * appears in the lowercased `category + " " + detail` wins. The same rules as
 * the CLI and the daemon: test-fixtures/self-report/category-inference.json.
 */
export const SELF_REPORT_CATEGORY_RULES: ReadonlyArray<{ readonly category: string; readonly keywords: readonly string[] }> =
  Object.freeze([
    {
      category: "invalid_tool_or_credential",
      keywords: ["token", "api key", "apikey", "api_key", "credential", "unauthorized", "unauthenticated", "forbidden", "401", "403", "expired", "revoked", "auth", "password", "secret"],
    },
    { category: "looping", keywords: ["loop", "looping", "circular", "in circles", "repeating the same"] },
    {
      category: "repeated_tool_failure",
      keywords: ["keeps failing", "keep failing", "repeatedly", "several attempts", "multiple attempts", "retried", "retries", "again and again"],
    },
    {
      category: "missing_context",
      keywords: ["missing", "not found", "no information", "not provided", "cannot find", "can't find", "need more information", "unclear"],
    },
    {
      category: "cannot_do_request",
      keywords: ["cannot", "can't", "unable", "not possible", "impossible", "not supported", "unsupported", "not allowed"],
    },
  ]);

/** The category a report falls back to when nothing matched, if it is listed. */
export const SELF_REPORT_FALLBACK_CATEGORY = "task_failure";

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-z0-9]/.test(ch);
}

function hasKeyword(text: string, keyword: string): boolean {
  for (let at = text.indexOf(keyword); at !== -1; at = text.indexOf(keyword, at + 1)) {
    if (!isWordChar(text[at - 1]) && !isWordChar(text[at + keyword.length])) return true;
  }
  return false;
}

/**
 * The category a model's report is recorded under: `raw` when it is on
 * `names`, else the listed name it normalises to (lowercase, trimmed, runs of
 * spaces and hyphens as `_`), else the first `SELF_REPORT_CATEGORY_RULES` rule
 * that matches the category and detail and targets a listed name, else
 * `task_failure` when listed, else the first listed name. `inferred` is true
 * whenever the result is not `raw` itself. An empty list keeps `raw`.
 */
export function resolveSelfReportCategory(
  raw: string,
  detail: string,
  names: readonly string[],
): { category: string; inferred: boolean } {
  if (names.length === 0 || names.includes(raw)) return { category: raw, inferred: false };
  const normalised = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (names.includes(normalised)) return { category: normalised, inferred: true };
  const text = `${raw} ${detail}`.toLowerCase();
  for (const rule of SELF_REPORT_CATEGORY_RULES) {
    if (names.includes(rule.category) && rule.keywords.some((k) => hasKeyword(text, k))) {
      return { category: rule.category, inferred: true };
    }
  }
  return { category: names.includes(SELF_REPORT_FALLBACK_CATEGORY) ? SELF_REPORT_FALLBACK_CATEGORY : (names[0] ?? raw), inferred: true };
}

function firstText(record: Record<string, unknown>, key: string, aliases: readonly string[]): string {
  for (const name of [key, ...aliases]) {
    const text = asText(record[name]);
    if (text) return text;
  }
  return "";
}

function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/**
 * `text` with no lone surrogate (each becomes U+FFFD), cut to `max` Unicode
 * code points (`Infinity`: not cut). Code points are what the daemon and the
 * Python SDK count, so all of them keep the same prefix of a long detail; a
 * lone surrogate would be written as an unpaired `\ud8xx` escape, which the
 * collector rejects along with the report. The shared cases are in
 * `test-fixtures/self-report/truncation.golden.json` in the repo.
 */
export function clipReportText(text: string, max: number = SELF_REPORT_DETAIL_LIMIT): string {
  let out = "";
  let n = 0;
  for (const ch of text) {
    if (n === max) break;
    const code = ch.charCodeAt(0);
    out += ch.length === 1 && code >= 0xd800 && code <= 0xdfff ? "\uFFFD" : ch;
    n++;
  }
  return out;
}

/** What a detail cut down to nothing reads as (truncation.golden.json `detail_cut`). */
export const DETAIL_CUT_MARKER = "[detail cut]";

/** The whitespace the detail cut splits on: ASCII only, so every implementation agrees. */
const CUT_WHITESPACE = new Set([" ", "\t", "\n", "\r", "\f", "\v"]);

/**
 * `detail` cut to `max` code points (never through a surrogate pair) without
 * leaving part of a token at the end. A credential running past the cut (a
 * long JWT or key) would otherwise be kept as a fragment that no secret
 * scrubber recognises, and be uploaded as such. When the code point right
 * after the cut is not whitespace, the trailing run of non-whitespace is
 * dropped; then trailing whitespace; an empty result is `DETAIL_CUT_MARKER`.
 * The CLI, the daemon and the Python SDK do the same;
 * `test-fixtures/self-report/truncation.golden.json` `detail_cut` holds the cases.
 */
export function clipDetail(detail: string, max: number = SELF_REPORT_DETAIL_LIMIT): string {
  const points = [...clipReportText(detail, Infinity)];
  if (points.length <= max) return points.join("");
  const head = points.slice(0, max);
  if (!CUT_WHITESPACE.has(points[max]!)) {
    while (head.length > 0 && !CUT_WHITESPACE.has(head[head.length - 1]!)) head.pop();
  }
  while (head.length > 0 && CUT_WHITESPACE.has(head[head.length - 1]!)) head.pop();
  return head.length > 0 ? head.join("") : DETAIL_CUT_MARKER;
}

/**
 * A configured category list, or null when it is not one the contract allows
 * (1–32 entries, names `^[a-z][a-z0-9_]{0,63}$` and unique, descriptions
 * 1–500 characters). Null means "use the defaults" — a list that is half
 * valid is not trimmed into a different list the organisation never wrote.
 */
export function validCategories(value: unknown): SelfReportCategory[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CATEGORIES) return null;
  const seen = new Set<string>();
  const out: SelfReportCategory[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return null;
    const { name, description } = entry as Record<string, unknown>;
    if (typeof name !== "string" || !CATEGORY_NAME_PATTERN.test(name) || seen.has(name)) return null;
    if (typeof description !== "string" || description.length === 0 || description.length > MAX_CATEGORY_DESCRIPTION) {
      return null;
    }
    seen.add(name);
    out.push({ name, description });
  }
  return out;
}

/** Guidance as configured, or null when absent, empty, not a string or too long. */
export function validGuidance(value: unknown): string | null {
  if (typeof value !== "string" || value === "" || value.length > MAX_GUIDANCE) return null;
  return value;
}

export function defaultCategories(): SelfReportCategory[] {
  return DEFAULT_SELF_REPORT_CATEGORIES.map((category) => ({ ...category }));
}
