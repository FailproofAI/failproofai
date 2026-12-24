/**
 * A harness pack's call → the canonical, Claude-shaped call every policy is
 * written against. Pure: the same function runs on the hook path, in
 * `harness add`'s preview, and in the `FailproofAI/harnesses` conformance kit,
 * so a fixture that passes there is a call that behaves the same here.
 *
 * Order matters and is fixed:
 *   1. `payloadFields` renames (camelCase protojson and the like) — so every
 *      later step reads canonical field names;
 *   2. the event, from the NATIVE name the hook command passed;
 *   3. the tool name, then its argument keys under the CANONICAL tool name
 *      (the same keying tier 1 uses for its `*_TOOL_INPUT_MAP`s);
 *   4. the adapter's `normalize`, when the pack ships one.
 */
import { HOOK_EVENT_TYPES, type HookEventType } from "../types";
import type { HarnessAdapter, HarnessCall, HarnessManifest } from "./manifest";

const CANONICAL_EVENTS = new Set<string>(HOOK_EVENT_TYPES);

/** Tools whose policies check a path: a call that reaches one with no path is refused. */
export const PATH_TOOLS = ["Read", "Write", "Edit"] as const;

/** Read `a.b[0].c` out of an object. Undefined when any step is missing. */
export function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split(".")) {
    const m = seg.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\[(\d+)\])?$/);
    if (!m || cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[m[1]];
    if (m[2] !== undefined) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(m[2])];
    }
  }
  return cur;
}

/** Apply the manifest's maps. The adapter, if any, runs after (see `normalizeHarnessCall`). */
export function applyHarnessMaps(
  manifest: HarnessManifest,
  nativeEvent: string,
  input: Record<string, unknown>,
): HarnessCall {
  const payload: Record<string, unknown> = { ...input };

  // A rename never overwrites a canonical field the payload already carries:
  // the harness sending both means the canonical one is the deliberate one.
  for (const [from, to] of Object.entries(manifest.payloadFields)) {
    const value = readPath(input, from);
    if (value !== undefined && payload[to] === undefined) payload[to] = value;
  }

  const event = Object.prototype.hasOwnProperty.call(manifest.events, nativeEvent)
    ? manifest.events[nativeEvent]
    : null;
  if (event) payload.hook_event_name = event;

  const rawTool = payload.tool_name;
  if (typeof rawTool === "string" && Object.prototype.hasOwnProperty.call(manifest.tools, rawTool)) {
    payload.tool_name = manifest.tools[rawTool];
  }

  const tool = typeof payload.tool_name === "string" ? payload.tool_name : undefined;
  const keys = tool && Object.prototype.hasOwnProperty.call(manifest.toolInputs, tool) ? manifest.toolInputs[tool] : undefined;
  const rawInput = payload.tool_input;
  // Arrays pass through untouched, as tier 1's canonicalizeToolInput does.
  if (keys && rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawInput as Record<string, unknown>)) {
      const target = keys[k] ?? k;
      // A canonical key the harness already sent wins over a renamed one.
      if (target !== k && Object.prototype.hasOwnProperty.call(rawInput, target)) continue;
      out[target] = v;
    }
    payload.tool_input = out;
  }

  return { event, nativeEvent, payload };
}

/** Thrown when a pack's adapter returns something that is not a call. */
export class HarnessAdapterError extends Error {}

/** The manifest's maps, then the adapter. Throws `HarnessAdapterError` on a malformed adapter result. */
export function normalizeHarnessCall(
  manifest: HarnessManifest,
  adapter: HarnessAdapter | null,
  nativeEvent: string,
  input: Record<string, unknown>,
): HarnessCall {
  const mapped = applyHarnessMaps(manifest, nativeEvent, input);
  if (!adapter?.normalize) return mapped;
  const result = adapter.normalize(mapped);
  if (!result || typeof result !== "object" || !result.payload || typeof result.payload !== "object" || Array.isArray(result.payload)) {
    throw new HarnessAdapterError(`harness ${manifest.id}: adapter normalize() did not return a call`);
  }
  if (result.event !== null && !CANONICAL_EVENTS.has(result.event as string)) {
    throw new HarnessAdapterError(`harness ${manifest.id}: adapter normalize() returned unknown event ${JSON.stringify(result.event)}`);
  }
  if (result.event) result.payload.hook_event_name = result.event;
  return { event: result.event as HookEventType | null, nativeEvent, payload: result.payload };
}

/**
 * A file tool call with no path any policy can check.
 *
 * The bug class this contract exists for: a harness renames an argument key,
 * the map misses it, and every path policy sees nothing and allows. Tier 1
 * guards Antigravity alone this way (`antigravity-path-guard.ts`); for packs it
 * is unconditional, because the people writing the maps are not the people
 * who verified the policies.
 */
export function callLacksPath(event: HookEventType | null, payload: Record<string, unknown>): boolean {
  if (event !== "PreToolUse" && event !== "PermissionRequest") return false;
  const tool = payload.tool_name;
  if (typeof tool !== "string" || !(PATH_TOOLS as readonly string[]).includes(tool)) return false;
  const input = payload.tool_input;
  const path = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>).file_path : undefined;
  return typeof path !== "string" || path.trim() === "";
}
