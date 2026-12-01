/**
 * The largest epoch-milliseconds value a `Date` can hold (±100,000,000 days
 * around 1970, ECMA-262 §21.4.1.1). Anything beyond it is an Invalid Date.
 */
export const MAX_DATE_MS = 8.64e15;

/** True when `ms` is an epoch-milliseconds value a `Date` can represent. */
export function isRepresentableEpochMs(ms: number): boolean {
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_DATE_MS;
}

/**
 * Newest-first order for epoch-ms values, with an unknown time (NaN, from a
 * session whose timestamp could not be read) last. A plain `b - a` is NaN for
 * an unknown, which `sort` reads as "equal", so that row landed anywhere.
 * Also answers "is `a` newer than `b`": `newestFirst(a, b) < 0`, which is
 * false for an unknown `a`, so an unknown never replaces a real time.
 */
export function newestFirst(a: number, b: number): number {
  const aKnown = Number.isFinite(a);
  const bKnown = Number.isFinite(b);
  if (aKnown && bKnown) return b - a;
  return aKnown ? -1 : bKnown ? 1 : 0;
}

/**
 * Formats a date to a readable string format (e.g., "Jan 15, 2024, 3:45 PM").
 *
 * Creates a new Intl.DateTimeFormat on each call intentionally — this runs
 * server-side where there's no shared state concern. The client-side hot-path
 * formatter in lib/log-format.ts caches its instance at module scope instead.
 *
 * Lives in its own module (rather than lib/utils.ts) so server-side callers
 * — including the hook handler's transitive imports — don't need to pull in
 * clsx/tailwind-merge just to format a date.
 */
export function formatDate(date: Date): string {
  // An Invalid Date makes Intl throw `RangeError: Invalid time value`. One bad
  // timestamp in an agent's session store used to take that agent's whole
  // project list down with it; a row with no readable date is shown without one.
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}
