/**
 * The Harness API, v1: what a harness pack declares.
 *
 * ## Tiers
 *
 * failproofai ships support for twelve agent CLIs itself (tier 1, the ids in
 * `INTEGRATION_TYPES`). Every other harness reaches failproofai as a HARNESS
 * PACK: one directory in the `FailproofAI/harnesses` repository, written and
 * maintained by the harness's own vendor or community, reviewed and merged by
 * us, and installed on a machine with `failproofai harness add <id>`.
 *
 * ## What a pack is
 *
 * Mostly DATA, this file's `HarnessManifest`: where the harness keeps its hook
 * config, which events it fires and what each one is canonically, how its tool
 * names and argument keys map onto the Claude vocabulary every policy is
 * written against, and which tier-1 CLI's wire protocol it answers in
 * (`respondAs`). Answering in a protocol we already verified live is what lets
 * a pack need no code: the verdict shapes in `policy-evaluator.ts` are reused
 * exactly as they stand, never re-implemented.
 *
 * What data cannot express goes in an optional `adapter.mjs` of pure functions
 * (see `HarnessAdapter`). failproofai owns every file read and write.
 *
 * ## Why validation refuses rather than drops
 *
 * A manifest decides what every policy sees for its harness. A mapping that is
 * silently dropped is a policy that silently stops matching — the exact bug
 * class (Copilot's `path`, agy's renamed file tools) that motivated writing
 * this down as a contract. So anything unreadable is a refusal with a reason,
 * at install time and again at load time.
 */
import { HOOK_EVENT_TYPES, INTEGRATION_TYPES, type HookEventType, type IntegrationType } from "../types";

export const HARNESS_API_VERSION = 1;

/** The one repository `harness add` installs from (decision D2: official only). */
export const HARNESS_SOURCE = { owner: "FailproofAI", repo: "harnesses" } as const;

/** A harness pack id. Lowercase, so the `--cli` an agent passes cannot differ only by case. */
export const HARNESS_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

/**
 * Tier-1 CLIs a pack may answer as.
 *
 * Only the ones whose verdict reaches the agent as the hook command's own
 * stdout / stderr / exit code. Pi, OpenCode, Hermes and OpenClaw answer through
 * a plugin or shim failproofai ships, whose parsing a third-party harness does
 * not have, so their shapes would mean nothing to it.
 */
export const RESPOND_AS_IDS = ["claude", "codex", "copilot", "cursor", "factory", "devin", "antigravity", "goose"] as const;
export type RespondAs = (typeof RESPOND_AS_IDS)[number];

/** How hook entries are laid out in the harness's config file. */
export const INSTALL_SCHEMAS = ["claude-nested", "top-level-events", "flat-array"] as const;
export type InstallSchema = (typeof INSTALL_SCHEMAS)[number];

/** Canonical payload fields a `payloadFields` rename may write. */
export const CANONICAL_PAYLOAD_FIELDS = [
  "session_id",
  "cwd",
  "transcript_path",
  "hook_event_name",
  "tool_name",
  "tool_input",
  "tool_response",
  "tool_use_id",
  "prompt",
  "permission_mode",
  "stop_hook_active",
] as const;

export interface HarnessMaintainer {
  name: string;
  github?: string;
  /** `vendor` = the harness's own maker; `community` = anyone else. */
  tier: "vendor" | "community";
}

export interface HarnessInstall {
  /** `~/…` for user scope, `{cwd}/…` for project scope. At least one. */
  scopes: { user?: string; project?: string };
  schema: InstallSchema;
  /** Seconds, written as the entry's `timeout`. */
  timeout: number;
  /** For `claude-nested` / `top-level-events`: the matcher on tool events, when the harness needs one. */
  toolMatcher?: string;
  /** For `flat-array`: the `version` the file carries at its top level. */
  fileVersion?: number;
}

export interface HarnessCapability {
  effect: "block" | "observe";
  /** Where the claim comes from: a version probed live, a fixture, a doc. */
  evidence: string;
}

/**
 * Where a harness keeps its session transcripts, and how to read a line.
 * Optional: a pack without it is enforced on its hooks and nothing more.
 *
 *  - `claude-jsonl`: Claude Code's transcript line shape, read by failproofai.
 *  - `adapter`: each line goes to the adapter's pure `transcript()` function.
 */
export interface HarnessTranscripts {
  /** Directories under the user's home (`~/…`) searched for transcript files. */
  roots: string[];
  /** A transcript file's name ends with this (`.jsonl`, `transcript.jsonl`). */
  match: string;
  format: "claude-jsonl" | "adapter";
}

/**
 * One thing a transcript line said, in the shape every consumer reads: the
 * collector (Cloud events), the audit (policy replay) and the dashboard.
 * `name` and `input` of a tool use are the harness's OWN; the manifest's maps
 * canonicalize them, exactly as on the hook path.
 */
export type TranscriptRecord =
  | { kind: "session"; sessionId?: string; cwd?: string; timestamp?: string }
  | { kind: "user"; timestamp: string; text: string }
  | { kind: "assistant"; timestamp: string; text?: string; model?: string }
  | { kind: "tool_use"; timestamp: string; id: string; name: string; input: Record<string, unknown> }
  | { kind: "tool_result"; timestamp: string; id: string; output?: string; error?: string };

export interface HarnessManifest {
  apiVersion: 1;
  id: string;
  displayName: string;
  maintainer: HarnessMaintainer;
  homepage?: string;
  /** Executable whose presence on PATH means the harness is installed. */
  binary?: string;
  /** The harness versions the pack's fixtures were captured from. */
  verifiedAgainst?: string;
  respondAs: RespondAs;
  install: HarnessInstall;
  /** Native event name (as the hook command passes it) → canonical event. */
  events: Record<string, HookEventType>;
  /** Native tool name → canonical tool name. Unknown names pass through. */
  tools: Record<string, string>;
  /** Keyed by CANONICAL tool name: native argument key → canonical key. */
  toolInputs: Record<string, Record<string, string>>;
  /** Payload path (`a.b`, `a[0]`) → canonical field, applied before anything else. */
  payloadFields: Record<string, string>;
  capabilities: Partial<Record<HookEventType, HarnessCapability>>;
  transcripts?: HarnessTranscripts;
}

/** The canonical shape a pack's adapter receives and returns. */
export interface HarnessCall {
  /** The canonical event, or null when the native one is not mapped (the call is let through). */
  event: HookEventType | null;
  /** The native event name, as the hook command passed it. */
  nativeEvent: string;
  /** The payload, already through the manifest's maps. */
  payload: Record<string, unknown>;
}

/**
 * An optional `adapter.mjs` default export. Every function is pure: no file,
 * network or process access. failproofai does all I/O.
 */
export interface HarnessAdapter {
  /** Adjust a call after the manifest's maps ran. Return the call to use. */
  normalize?(call: HarnessCall): HarnessCall;
  /**
   * Replace the wire answer. Receives the answer failproofai produced in the
   * `respondAs` protocol; returning undefined keeps it.
   */
  encode?(input: {
    event: HookEventType;
    nativeEvent: string;
    decision: "allow" | "deny" | "instruct";
    reason: string | null;
    policyNames: string[];
    answer: { exitCode: number; stdout: string; stderr: string };
  }): { exitCode: number; stdout: string; stderr: string } | undefined;
  /**
   * One transcript line → what it said. Only with `transcripts.format:
   * "adapter"`. Pure, like the rest: it is handed the line, never the file.
   */
  transcript?(line: string, ctx: { path: string; sessionId: string; lineNumber: number }): TranscriptRecord[];
}

const TIER1 = new Set<string>(INTEGRATION_TYPES);
/** Ids earlier releases installed hooks under; never reusable (bin/failproofai.mjs RETIRED_HOOK_CLIS). */
const RETIRED = new Set(["gemini", "cline", "grok", "qwen", "ori"]);
const CANONICAL_EVENTS = new Set<string>(HOOK_EVENT_TYPES);
const NATIVE_NAME_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;
const TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(\[\d+\])?(\.[A-Za-z_][A-Za-z0-9_]*(\[\d+\])?)*$/;

export class HarnessManifestError extends Error {}

function fail(id: string, msg: string): never {
  throw new HarnessManifestError(`harness ${id || "(unnamed)"}: ${msg}`);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(id: string, v: unknown, field: string, max = 200): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > max) fail(id, `${field} must be a non-empty string`);
  return v;
}

/** A bare executable name: it is looked up on PATH, so it may carry no path or shell syntax. */
function binaryName(id: string, v: unknown): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v)) {
    fail(id, "binary must be a bare executable name (letters, digits, . _ -)");
  }
  return v;
}

/** True for one of the twelve CLIs failproofai ships. */
export function isTier1Id(id: string): id is IntegrationType {
  return TIER1.has(id);
}

/** Why an id may not name a harness pack, or null when it may. */
export function harnessIdProblem(id: string): string | null {
  if (!HARNESS_ID_RE.test(id)) return "must be 2-32 characters: lowercase letters, digits and dashes, starting with a letter";
  if (TIER1.has(id)) return "is one of the agents failproofai supports itself";
  if (RETIRED.has(id)) return "is retired";
  return null;
}

/**
 * A scope path. Only `~/…` (user) and `{cwd}/…` (project), a `.json` file, and
 * no `..`: a pack decides where failproofai writes, so it may only name a file
 * inside the user's home or the project.
 */
function scopePath(id: string, v: unknown, prefix: "~/" | "{cwd}/"): string {
  const p = str(id, v, `install.scopes path`, 300);
  if (!p.startsWith(prefix)) fail(id, `install path ${JSON.stringify(p)} must start with ${prefix}`);
  const rest = p.slice(prefix.length);
  if (rest === "" || rest.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) {
    fail(id, `install path ${JSON.stringify(p)} must name a file under ${prefix} with no empty, . or .. segments`);
  }
  if (!rest.endsWith(".json")) fail(id, `install path ${JSON.stringify(p)} must be a .json file`);
  return p;
}

function stringMap(id: string, v: unknown, field: string, keyRe: RegExp, valRe: RegExp): Record<string, string> {
  if (v === undefined) return {};
  if (!isObject(v)) fail(id, `${field} must be an object`);
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (!keyRe.test(k)) fail(id, `${field} key ${JSON.stringify(k)} is not a valid name`);
    if (typeof val !== "string" || !valRe.test(val)) fail(id, `${field}.${k} must be a valid name`);
    out[k] = val;
  }
  return out;
}

/** Validate a manifest. Throws `HarnessManifestError` naming the first problem. */
export function parseHarnessManifest(value: unknown): HarnessManifest {
  if (!isObject(value)) throw new HarnessManifestError("harness manifest is not an object");
  const id = typeof value.id === "string" ? value.id : "";
  if (value.apiVersion !== HARNESS_API_VERSION) {
    fail(id, `apiVersion ${JSON.stringify(value.apiVersion)} is not supported by this failproofai (expects ${HARNESS_API_VERSION}); run failproofai update`);
  }
  const idProblem = harnessIdProblem(id);
  if (idProblem) fail(id, `id ${JSON.stringify(id)} ${idProblem}`);
  const displayName = str(id, value.displayName, "displayName", 60);

  const m = value.maintainer;
  if (!isObject(m)) fail(id, "maintainer must be an object");
  if (m.tier !== "vendor" && m.tier !== "community") fail(id, `maintainer.tier must be "vendor" or "community"`);
  const maintainer: HarnessMaintainer = {
    name: str(id, m.name, "maintainer.name", 100),
    tier: m.tier,
    ...(m.github !== undefined ? { github: str(id, m.github, "maintainer.github", 100) } : {}),
  };

  const respondAs = value.respondAs ?? "claude";
  if (typeof respondAs !== "string" || !(RESPOND_AS_IDS as readonly string[]).includes(respondAs)) {
    fail(id, `respondAs must be one of ${RESPOND_AS_IDS.join(", ")}`);
  }

  const inst = value.install;
  if (!isObject(inst)) fail(id, "install must be an object");
  if (!isObject(inst.scopes)) fail(id, "install.scopes must be an object");
  const scopes: HarnessInstall["scopes"] = {};
  if (inst.scopes.user !== undefined) scopes.user = scopePath(id, inst.scopes.user, "~/");
  if (inst.scopes.project !== undefined) scopes.project = scopePath(id, inst.scopes.project, "{cwd}/");
  for (const k of Object.keys(inst.scopes)) {
    if (k !== "user" && k !== "project") fail(id, `install.scopes.${k} is not a scope (user, project)`);
  }
  if (!scopes.user && !scopes.project) fail(id, "install.scopes must name a user or project path");
  if (typeof inst.schema !== "string" || !(INSTALL_SCHEMAS as readonly string[]).includes(inst.schema)) {
    fail(id, `install.schema must be one of ${INSTALL_SCHEMAS.join(", ")}`);
  }
  const timeout = inst.timeout ?? 60;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 600) {
    fail(id, "install.timeout must be a whole number of seconds from 1 to 600");
  }
  const install: HarnessInstall = { scopes, schema: inst.schema as InstallSchema, timeout };
  if (inst.toolMatcher !== undefined) install.toolMatcher = str(id, inst.toolMatcher, "install.toolMatcher", 100);
  if (inst.fileVersion !== undefined) {
    if (typeof inst.fileVersion !== "number" || !Number.isInteger(inst.fileVersion)) fail(id, "install.fileVersion must be an integer");
    install.fileVersion = inst.fileVersion;
  }

  if (!isObject(value.events) || Object.keys(value.events).length === 0) fail(id, "events must map at least one event");
  const events: Record<string, HookEventType> = {};
  for (const [native, canonical] of Object.entries(value.events)) {
    if (!NATIVE_NAME_RE.test(native)) fail(id, `event ${JSON.stringify(native)} is not a valid name`);
    if (typeof canonical !== "string" || !CANONICAL_EVENTS.has(canonical)) {
      fail(id, `events.${native} must be a canonical event (${JSON.stringify(canonical)} is not one)`);
    }
    events[native] = canonical as HookEventType;
  }

  const tools = stringMap(id, value.tools, "tools", TOOL_NAME_RE, TOOL_NAME_RE);
  const toolInputs: Record<string, Record<string, string>> = {};
  if (value.toolInputs !== undefined) {
    if (!isObject(value.toolInputs)) fail(id, "toolInputs must be an object");
    for (const [tool, keys] of Object.entries(value.toolInputs)) {
      if (!TOOL_NAME_RE.test(tool)) fail(id, `toolInputs key ${JSON.stringify(tool)} is not a tool name`);
      toolInputs[tool] = stringMap(id, keys, `toolInputs.${tool}`, KEY_RE, KEY_RE);
    }
  }
  const payloadFields = stringMap(id, value.payloadFields, "payloadFields", PATH_RE, KEY_RE);
  for (const [from, to] of Object.entries(payloadFields)) {
    if (!(CANONICAL_PAYLOAD_FIELDS as readonly string[]).includes(to)) {
      fail(id, `payloadFields.${from} writes ${JSON.stringify(to)}, which is not a canonical field (${CANONICAL_PAYLOAD_FIELDS.join(", ")})`);
    }
  }

  const capabilities: HarnessManifest["capabilities"] = {};
  if (value.capabilities !== undefined) {
    if (!isObject(value.capabilities)) fail(id, "capabilities must be an object");
    for (const [event, cap] of Object.entries(value.capabilities)) {
      if (!CANONICAL_EVENTS.has(event)) fail(id, `capabilities.${event} is not a canonical event`);
      if (!isObject(cap) || (cap.effect !== "block" && cap.effect !== "observe")) {
        fail(id, `capabilities.${event}.effect must be "block" or "observe"`);
      }
      capabilities[event as HookEventType] = { effect: cap.effect, evidence: str(id, cap.evidence, `capabilities.${event}.evidence`, 500) };
    }
  }

  let transcripts: HarnessTranscripts | undefined;
  if (value.transcripts !== undefined) {
    const t = value.transcripts;
    if (!isObject(t)) fail(id, "transcripts must be an object");
    if (!Array.isArray(t.roots) || t.roots.length === 0 || t.roots.length > 8) fail(id, "transcripts.roots must list 1 to 8 directories");
    const roots = (t.roots as unknown[]).map((r) => transcriptRoot(id, r));
    if (typeof t.match !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(t.match)) {
      fail(id, "transcripts.match must be a file-name ending such as .jsonl");
    }
    if (t.format !== "claude-jsonl" && t.format !== "adapter") fail(id, `transcripts.format must be "claude-jsonl" or "adapter"`);
    transcripts = { roots, match: t.match as string, format: t.format };
  }

  return {
    apiVersion: 1,
    id,
    displayName,
    maintainer,
    ...(value.homepage !== undefined ? { homepage: str(id, value.homepage, "homepage", 300) } : {}),
    ...(value.binary !== undefined ? { binary: binaryName(id, value.binary) } : {}),
    ...(value.verifiedAgainst !== undefined ? { verifiedAgainst: str(id, value.verifiedAgainst, "verifiedAgainst", 100) } : {}),
    respondAs: respondAs as RespondAs,
    install,
    events,
    tools,
    toolInputs,
    payloadFields,
    capabilities,
    ...(transcripts ? { transcripts } : {}),
  };
}

/** A transcript root: under the user's home only, no `..`, read but never written. */
function transcriptRoot(id: string, v: unknown): string {
  if (typeof v !== "string" || !v.startsWith("~/")) fail(id, "transcripts.roots entries must start with ~/");
  const rest = (v as string).slice(2);
  if (rest === "" || rest.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) {
    fail(id, `transcripts root ${JSON.stringify(v)} must name a directory under ~/ with no empty, . or .. segments`);
  }
  return v as string;
}
