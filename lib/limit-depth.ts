/**
 * Caps how deeply a JSON-like value nests.
 *
 * Transcripts are untrusted input: a tool input or result can nest thousands of
 * levels. `JSON.parse` accepts that, but React's server-component serializer
 * recurses once per level and throws "Maximum call stack size exceeded", which
 * leaves the page request hanging. Anything deeper than `maxDepth` becomes a
 * short placeholder string.
 *
 * Values that are already shallow come back as the same reference, so the
 * cached parse result is never mutated and the common case allocates nothing.
 */
export const MAX_NESTING_DEPTH = 64;
export const DEPTH_PLACEHOLDER = "[nested too deeply to display]";

export function limitDepth<T>(value: T, maxDepth: number = MAX_NESTING_DEPTH): T {
  return limit(value, maxDepth) as T;
}

function limit(value: unknown, remaining: number): unknown {
  if (value === null || typeof value !== "object") return value;
  if (remaining <= 0) return DEPTH_PLACEHOLDER;

  if (Array.isArray(value)) {
    let copy: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const next = limit(value[i], remaining - 1);
      if (next !== value[i] && copy === null) copy = value.slice();
      if (copy !== null) copy[i] = next;
    }
    return copy ?? value;
  }

  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | null = null;
  for (const key of Object.keys(record)) {
    const next = limit(record[key], remaining - 1);
    if (next !== record[key] && copy === null) copy = { ...record };
    if (copy !== null) copy[key] = next;
  }
  return copy ?? record;
}
