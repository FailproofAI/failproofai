/**
 * The Self Reports tool's names (contract §1), in a module that imports
 * NOTHING. `tool-name-canonicalize.ts` needs `isSelfReportToolName` and is
 * bundled ahead of the builtin policies; a module with imports placed there
 * (self-report.ts pulls node:fs and lazily fp-config/safe-config-write) moves
 * other modules ahead of builtin-policies.ts in the scope-hoisted CLI bundle
 * and renames bindings inside the policy functions, which changes the audit
 * cache's `engineVersion` and rescans every user's history at upgrade. Every
 * name here is prefixed so it cannot collide with a local in a policy either.
 *
 * Re-exported from self-report.ts; import from there everywhere else.
 */

/**
 * MCP server name every installer registers. Not `failproofai`: that is the name
 * users give the FailproofAI Cloud gateway MCP server, and the two coexist. An
 * underscore, not a hyphen, because some agents rewrite hyphens in tool names.
 */
export const SELF_REPORT_SERVER_NAME = "failproofai_local";
/** The MCP tool's own name. */
export const SELF_REPORT_TOOL_NAME = "report";
/** How Claude Code and Codex spell it: `mcp__<server>__<tool>`. */
export const SELF_REPORT_MCP_TOOL_NAME = "mcp__failproofai_local__report";
/** The SDK tool's name. */
export const SELF_REPORT_SDK_TOOL_NAME = "failproofai_report";
/** Detail is truncated to this many characters (contract §3). */
export const SELF_REPORT_DETAIL_MAX = 2000;
/** Default loopback port of the daemon's HTTP MCP server (contract §4, D5). */
export const SELF_REPORT_DEFAULT_PORT = 4319;

/**
 * `text` cut to `max` Unicode code points, the unit the daemon
 * (`truncate_chars`) and the Python SDK count in, so all of them keep the same
 * prefix. Never cuts through a surrogate pair, and a lone surrogate already in
 * the input becomes U+FFFD: either one would be written as an unpaired `\ud8xx`
 * escape, which the Rust collector rejects together with the whole activity
 * row (its hook event too). test-fixtures/self-report/truncation.golden.json
 * holds the cases every implementation is tested against.
 */
export function selfReportClip(text: string, max: number = SELF_REPORT_DETAIL_MAX): string {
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

/** The longest agent-sent category a log line shows as written. */
export const SELF_REPORT_LOG_CATEGORY_MAX = 32;

/**
 * A category the model sent, as a log line may show it: as written only when
 * it is shaped like a category name (lowercase letters, digits, `_`, `-`, `.`
 * or a space, starting with a letter, at most 32 characters and at most 4
 * digits), else `(N characters, not shown)`. The model can put anything in
 * the field, a token included, and a log line can leave the machine; no
 * credential format is that short, lowercase and digit-poor. The daemon
 * (`log_category_text`, crates/fpai-collect/src/self_report.rs) applies the
 * same rule to what it logs.
 */
export function selfReportLogCategoryText(raw: string): string {
  const n = [...raw].length;
  const digits = (raw.match(/[0-9]/g) ?? []).length;
  if (raw === "" || (n <= SELF_REPORT_LOG_CATEGORY_MAX && digits <= 4 && /^[a-z][a-z0-9_. -]*$/.test(raw))) return raw;
  return `(${n} characters, not shown)`;
}

/** What a detail cut down to nothing reads as (test-fixtures/self-report/truncation.golden.json `detail_cut`). */
export const SELF_REPORT_DETAIL_CUT_MARKER = "[detail cut]";

/** The whitespace the detail cut splits on: ASCII only, so every implementation agrees. */
const SELF_REPORT_CUT_WHITESPACE = new Set([" ", "\t", "\n", "\r", "\f", "\v"]);

/**
 * A report's detail cut to `max` code points without leaving part of a token
 * at the end. A credential that runs past the cut (a JWT, a long key) would
 * otherwise be kept as a fragment that no secret scrubber recognises any more,
 * and be uploaded and logged as such (review round 3). So when the cut lands
 * inside a run of non-whitespace, that whole trailing run is dropped; trailing
 * whitespace goes too; and if nothing is left the detail is
 * `SELF_REPORT_DETAIL_CUT_MARKER`. Text that fits is returned whole (with
 * lone surrogates replaced, as `selfReportClip` does). The same rule runs in
 * the daemon (`cut_detail`) and both SDKs; truncation.golden.json `detail_cut`
 * holds the cases.
 */
export function selfReportCutDetail(text: string, max: number = SELF_REPORT_DETAIL_MAX): string {
  const points = [...selfReportClip(text, Number.MAX_SAFE_INTEGER)];
  if (points.length <= max) return points.join("");
  const head = points.slice(0, max);
  if (!SELF_REPORT_CUT_WHITESPACE.has(points[max])) {
    while (head.length > 0 && !SELF_REPORT_CUT_WHITESPACE.has(head[head.length - 1])) head.pop();
  }
  while (head.length > 0 && SELF_REPORT_CUT_WHITESPACE.has(head[head.length - 1])) head.pop();
  return head.length > 0 ? head.join("") : SELF_REPORT_DETAIL_CUT_MARKER;
}

/**
 * How one agent flattens an MCP server and tool into the tool name its hook
 * sees: `<prefix><server><sep><tool>`.
 */
export interface SelfReportFlattening {
  readonly prefix: string;
  readonly sep: string;
}

/**
 * Each agent's own spelling(s) of the report tool (installer research,
 * 2026-11-25; see self-report-install.ts). The exemption takes ONLY the
 * calling agent's spelling, exactly: a name another agent would use is, on
 * this agent, some other server's tool (review #1105: OpenCode flattens server
 * `mcp_failproofai_local` + tool `report` to Hermes's spelling).
 *
 * - `mcp__failproofai_local__report`: Claude Code, Codex, Pi (its extension
 *   registers that name), Factory, Devin.
 * - `failproofai_local___report`: Factory's matcher-regex form of the same name.
 * - `mcp_failproofai_local_report`: Hermes (its plugin's name), and
 *   Antigravity's eager tools.
 * - `failproofai_local_report`: OpenCode (`<server>_<tool>`).
 * - `failproofai_local__report`: OpenClaw (its plugin's name) and Goose.
 * - `failproofai_local-report` and `failproofai_local/report`: Copilot CLI's
 *   likely forms. Its hook spelling of an MCP tool is not documented and could
 *   not be observed without a signed-in run, so both are exempt.
 * - Cursor: none. See `isSelfReportCursorCall`; its preToolUse name
 *   `MCP:report` carries no server, so it is never matched by name alone.
 * - Antigravity's lazy path, `call_mcp_tool`: see
 *   `selfReportAntigravityWrappedArgs`; matched only on its server and tool.
 * - Never `failproofai_report`, the SDK tool's name: it is OpenCode's spelling
 *   of tool `report` on a server named `failproofai` (the Cloud gateway's
 *   usual name). The SDKs recognise it themselves (`isSelfReportTool`).
 *
 * The earlier catch-all forms (`failproofai_local.report`, `…:report`,
 * `mcp__failproofai_local_report`, `mcp:failproofai_local:report`, …), kept
 * "so a spelling change cannot route a report through the policies", are
 * gone: no agent delivers them, and on some agent each is another server's
 * tool. A spelling change now sends the report through the policies, which is
 * the safe direction.
 *
 * A spelling whose separator is a single character (`_`, `-`, `/`) is
 * ambiguous: other server/tool pairs flatten to the same string. The hook
 * refuses the exemption while the agent's config registers any such server
 * (`selfReportNameCollides` in self-report-install.ts).
 */
const SELF_REPORT_FLATTENINGS: Readonly<Record<string, readonly SelfReportFlattening[]>> = {
  claude: [{ prefix: "mcp__", sep: "__" }],
  codex: [{ prefix: "mcp__", sep: "__" }],
  pi: [{ prefix: "mcp__", sep: "__" }],
  devin: [{ prefix: "mcp__", sep: "__" }],
  factory: [{ prefix: "mcp__", sep: "__" }, { prefix: "", sep: "___" }],
  hermes: [{ prefix: "mcp_", sep: "_" }],
  antigravity: [{ prefix: "mcp_", sep: "_" }],
  opencode: [{ prefix: "", sep: "_" }],
  openclaw: [{ prefix: "", sep: "__" }],
  goose: [{ prefix: "", sep: "__" }],
  copilot: [{ prefix: "", sep: "-" }, { prefix: "", sep: "/" }],
  cursor: [],
};

const selfReportSpelling = (f: SelfReportFlattening): string =>
  `${f.prefix}${SELF_REPORT_SERVER_NAME}${f.sep}${SELF_REPORT_TOOL_NAME}`;

/** The flattening of `cli` that spells `name` as our tool, if any (case-insensitive, exact). */
export function selfReportFlatteningOf(name: unknown, cli: string): SelfReportFlattening | undefined {
  if (typeof name !== "string") return undefined;
  const lower = name.toLowerCase();
  return (SELF_REPORT_FLATTENINGS[cli] ?? []).find((f) => selfReportSpelling(f) === lower);
}

/** `cli`'s own spellings of the report tool. */
export function selfReportToolSpellings(cli: string): string[] {
  return (SELF_REPORT_FLATTENINGS[cli] ?? []).map(selfReportSpelling);
}

/**
 * True when `name` is `cli`'s own spelling of the report tool (contract §1).
 * Exact matches only, and only the calling agent's: a prefix or substring
 * match, or another agent's spelling, could be any other server's tool, and
 * this name is the one thing that skips every policy.
 */
export function isSelfReportToolName(name: unknown, cli: string): boolean {
  return selfReportFlatteningOf(name, cli) !== undefined;
}

/**
 * True for any agent's spelling. NOT for the exemption: only for choices that
 * skip nothing (not adding a "report it" hint to the report call itself).
 */
export function isAnySelfReportToolName(name: unknown): boolean {
  return Object.keys(SELF_REPORT_FLATTENINGS).some((cli) => isSelfReportToolName(name, cli));
}

/**
 * Cursor's MCP hook (`beforeMCPExecution`) names the tool bare (`report`) and
 * the server separately, as `mcp_server_name` (its key in mcp.json). Only that
 * pair identifies our tool: a bare `report`, or preToolUse's `MCP:report`
 * without a server name, could be any server's tool and is NOT matched.
 */
export function isSelfReportCursorCall(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const p = payload as Record<string, unknown>;
  const server = p.mcp_server_name;
  if (typeof server !== "string" || server.toLowerCase() !== SELF_REPORT_SERVER_NAME) return false;
  const tool = typeof p.tool_name === "string" ? p.tool_name.toLowerCase() : "";
  return tool === SELF_REPORT_TOOL_NAME || tool === `mcp:${SELF_REPORT_TOOL_NAME}` || isAnySelfReportToolName(tool);
}

/**
 * Antigravity's lazy (default) MCP path: the model calls the built-in
 * `call_mcp_tool` wrapper with `{ServerName, ToolName, Arguments}` (agy 1.5's
 * own description says to judge it by ServerName + ToolName). Returns the
 * wrapped call's arguments when, and only when, the wrapper names server
 * `failproofai_local` and tool `report`; `undefined` for any other server or tool,
 * whose calls keep going through the policies.
 */
export function selfReportAntigravityWrappedArgs(toolName: unknown, toolInput: unknown): { args: unknown } | undefined {
  if (typeof toolName !== "string" || toolName.toLowerCase() !== "call_mcp_tool") return undefined;
  let input: unknown = toolInput;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const i = input as Record<string, unknown>;
  const pick = (...keys: string[]): unknown => keys.map((k) => i[k]).find((v) => v !== undefined);
  const server = pick("ServerName", "serverName", "server_name");
  const tool = pick("ToolName", "toolName", "tool_name");
  if (typeof server !== "string" || server.toLowerCase() !== SELF_REPORT_SERVER_NAME) return undefined;
  if (typeof tool !== "string") return undefined;
  const t = tool.toLowerCase();
  if (t !== SELF_REPORT_TOOL_NAME && !isAnySelfReportToolName(t)) return undefined;
  return { args: pick("Arguments", "arguments", "args") ?? {} };
}

/**
 * Integrations whose hooks do not see MCP tool calls, or do not see which
 * server a call is for, so the MCP server itself records a report (contract
 * §8). Claude Code and Codex are recorded by the hook. Cursor is here because
 * the hook failproofai installs (preToolUse) names an MCP call `MCP:<tool>`
 * with no server, and its MCP hook (beforeMCPExecution) is not installed.
 * Kept identical to the Rust list.
 */
export const SELF_REPORT_SERVER_RECORDS: readonly string[] = [
  "openclaw",
  "pi",
  "devin",
  "hermes",
  "goose",
  "factory",
  "antigravity",
  "copilot",
  "opencode",
  "cursor",
];

