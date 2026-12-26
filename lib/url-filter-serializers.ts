/**
 * Pure encode/decode functions for URL filter serialization.
 *
 * Each pair converts between in-memory filter state and URL query-param
 * strings.  Default values return `undefined` so they are omitted from
 * the URL (keeping URLs clean).
 */

import type { FilterPreset, DateRange } from "./date-filters";

// ── Active filter state types (mirrors dashboard-client.tsx) ──

export type BooleanFilterState = "all" | "true" | "false";
export type NumberFilterState = { min: number; max: number };
export type StringFilterState = Set<string>;
export type DateFilterState = { from: string | null; to: string | null };

export type ActiveFilterState =
  | BooleanFilterState
  | NumberFilterState
  | StringFilterState
  | DateFilterState;

// ── Shared: preset ──

export function presetToParam(preset: FilterPreset): string | undefined {
  return preset === "all" ? undefined : preset;
}

export function paramToPreset(value: string | null): FilterPreset {
  const valid: FilterPreset[] = [
    "all",
    "last-hour",
    "today",
    "last-7-days",
    "last-30-days",
    "custom",
  ];
  if (value && (valid as string[]).includes(value)) return value as FilterPreset;
  return "all";
}

// ── Shared: date range ──

export function dateRangeToParams(range: DateRange): {
  from?: string;
  to?: string;
} {
  const result: { from?: string; to?: string } = {};
  if (range.from) result.from = formatDate(range.from);
  if (range.to) result.to = formatDate(range.to);
  return result;
}

export function paramsToDateRange(
  from: string | null,
  to: string | null,
): DateRange {
  return {
    from: parseDate(from),
    to: parseDate(to),
  };
}

// ── Shared: keywords ──

export function keywordsToParam(keywords: string[]): string | undefined {
  if (keywords.length === 0) return undefined;
  return keywords.map((k) => encodeURIComponent(k)).join(",");
}

export function paramToKeywords(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((k) => safeDecode(k.trim()))
    .filter((k) => k.length > 0);
}

/**
 * `decodeURIComponent` throws a `URIError` on a stray `%` (`?q=100%`) or a
 * broken escape. The keywords come from the address bar, where anyone can type
 * or paste such a URL, and they are read while the list renders, so the throw
 * took the whole project list down. A keyword that cannot be decoded is kept
 * as typed.
 */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ── Shared: page ──

export function pageToParam(page: number): string | undefined {
  return page <= 1 ? undefined : String(page);
}

export function paramToPage(value: string | null): number {
  if (!value) return 1;
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

// ── Helpers ──

function formatDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDate(s: string | null): Date | null {
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  // Parse as local date (noon to avoid timezone edge cases)
  const [year, month, day] = s.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12, 0, 0);
  // `Date.parse` accepts any day up to 31 in every month, and `new Date` rolls
  // the excess over, so `2024-02-30` became March 1. A date that does not come
  // back as written is not a calendar date.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}
