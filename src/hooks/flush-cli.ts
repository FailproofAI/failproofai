/**
 * `failproofai flush` — deliver what is already spooled, now.
 *
 * The collector is built to be unhurried on purpose. A batch is swept only once
 * it is older than two minutes, at most 64 per pass, on a 60-second cadence —
 * pacing that keeps a backlog from stampeding a server and is exactly wrong for
 * one case: somebody standing at a dashboard waiting to see their own events.
 * They have no way to tell "not delivered yet" from "not working", and the
 * honest answer is usually the first one.
 *
 * WHY A REQUEST FILE, not the work itself. The uploader's concurrency limiter
 * and in-flight set live in the running daemon. A second uploader started by
 * the CLI would share neither, so both would POST the same batch — the exact
 * double-delivery `delivery.rs` keeps one shared `Delivery` to prevent. So this
 * writes a request the daemon drains on its next tick.
 *
 * What it does NOT hand off is the checking — same rule as `backfill-cli.ts`.
 * Every precondition a person can get wrong is verified here, synchronously,
 * before returning success. A CLI that prints "requested" while the daemon is
 * stopped has told the user the opposite of what happened.
 */
import { existsSync, mkdirSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { customAgentsEventsDir, failedDir, failproofaiHome, heldDir, spoolDir } from "./fp-home";
import { readConfig } from "./fp-config";
import { readIngestCredential } from "./collector-config";
import { daemonServiceStatus, isDaemonSupportedPlatform } from "./daemon-service";

/** How long `--wait` blocks by default. */
export const DEFAULT_FLUSH_TIMEOUT_SECS = 60;

export interface FlushOptions {
  wait?: boolean;
  timeoutSecs?: number;
  home?: string;
  /** Injected in tests so the wait loop does not really sleep. */
  sleep?: (ms: number) => Promise<void>;
}

export interface FlushResult {
  exitCode: number;
  lines: string[];
  /** Batches still spooled when we stopped looking. */
  pending: number;
}

/** Mirrored from the daemon's `paths::flush_request_path()`. */
export function flushRequestPath(home?: string): string {
  return join(failproofaiHome(home), "state", "flush-request.json");
}

/** Every directory the collector spools batches into. The daemon writes its
 *  own batches FLAT into state/spool and the SDKs into custom-agents/events
 *  (`spool_dirs` in crates/fpai-collect/src/config.rs). Counting only
 *  subdirectories of state/spool, as this once did, found nothing on every
 *  machine, so flush always answered "everything already delivered". */
function spoolDirs(home?: string): string[] {
  const root = spoolDir(home);
  const dirs = [root, customAgentsEventsDir(home)];
  if (!existsSync(root)) return dirs;
  try {
    return dirs.concat(
      readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== "failed")
        .map((e) => join(root, e.name)),
    );
  } catch {
    return dirs;
  }
}

/** Batches parked in state/failed after failed uploads, `.poison` excluded.
 *  Flush does not resend these: the daemon retries them about hourly and
 *  when it starts, so all this can do is not call them delivered. */
function parkedBatches(home?: string): number {
  try {
    return readdirSync(failedDir(home)).filter((f) => f.endsWith(".jsonl")).length;
  } catch {
    return 0;
  }
}

function parkedLine(n: number, home?: string): string {
  return `${n} batch${n === 1 ? "" : "es"} parked in ${failedDir(home)} after failed uploads; the daemon retries them about hourly and when it restarts.`;
}

/**
 * Sessions waiting on this machine because the organization is over its plan's
 * session limit, and when the first of them is deleted if there is still no room.
 * The daemon names each `<expires, unix seconds>-<hash>` (`held.rs`). Raw OTLP
 * requests wait beside them, one file each, and say nothing about their sessions.
 */
export function heldSessions(home?: string): { count: number; firstExpiresAt?: number; otlpRequests?: number } {
  let names: string[];
  try {
    names = readdirSync(heldDir(home));
  } catch {
    return { count: 0 };
  }
  const expiries = names.flatMap((name) => {
    const at = /^(\d+)-[0-9a-f]{32}$/.exec(name)?.[1];
    return at === undefined ? [] : [Number(at) * 1000];
  });
  let otlpRequests = 0;
  try {
    otlpRequests = readdirSync(join(heldDir(home), "otlp")).length;
  } catch {
    // None held yet.
  }
  return {
    count: expiries.length,
    ...(expiries.length ? { firstExpiresAt: expiries.reduce((a, b) => Math.min(a, b)) } : {}),
    ...(otlpRequests ? { otlpRequests } : {}),
  };
}

function heldLine(n: number, what = "session"): string {
  return `${n} ${what}${n === 1 ? " is" : "s are"} waiting here because your organization reached its plan's session limit. The daemon sends ${n === 1 ? "it" : "them"} when there is room.`;
}

/** Batches awaiting delivery. `.tmp` files are half-written and not counted. */
export function pendingBatches(home?: string): number {
  return spoolBacklog(home).count;
}

/**
 * {@link pendingBatches}, plus how long the oldest of them has waited.
 *
 * The age is what tells a backlog that is draining from one that is stuck: the
 * collector sweeps a batch only once it is two minutes old, so a few young
 * batches are normal, while one that has sat for a quarter of an hour has not
 * been delivered by several passes. `config --status` reads it for that.
 */
export function spoolBacklog(home?: string, now: number = Date.now()): { count: number; oldestAgeMs?: number } {
  let count = 0;
  let oldest: number | undefined;
  for (const dir of spoolDirs(home)) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      // A directory that vanished mid-scan is one the collector just drained.
      continue;
    }
    count += names.length;
    for (const name of names) {
      try {
        const mtime = statSync(join(dir, name)).mtimeMs;
        if (oldest === undefined || mtime < oldest) oldest = mtime;
      } catch {
        // Delivered between the listing and the stat.
      }
    }
  }
  return oldest === undefined ? { count } : { count, oldestAgeMs: Math.max(0, now - oldest) };
}

export async function runFlushCommand(opts: FlushOptions = {}): Promise<FlushResult> {
  const { home, wait = false } = opts;
  const timeoutSecs = opts.timeoutSecs ?? DEFAULT_FLUSH_TIMEOUT_SECS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lines: string[] = [];

  // Preconditions, in the order that produces the most useful message. Each of
  // these makes a flush a no-op, and each has a different remedy.
  const cfg = readConfig();
  if (!cfg.collector?.hooks && !cfg.collector?.sessions) {
    return {
      exitCode: 1,
      pending: 0,
      lines: [
        "Collection is off, so nothing is spooled to flush.",
        "Turn it on with `failproofai config`.",
      ],
    };
  }

  if (!readIngestCredential()) {
    return {
      exitCode: 1,
      pending: 0,
      lines: [
        "This machine is not connected, so there is nowhere to flush to.",
        "Connect it with `failproofai config`.",
      ],
    };
  }

  // Nothing on an unsupported platform will ever read the request file, so
  // writing one and reporting success is a lie the user cannot detect: the
  // command exits 0, the batches stay exactly where they were, and the only
  // symptom is data that never arrives.
  //
  // Refusing here matches what `failproofai config` now does on the same
  // platforms rather than completing unenforced — the two commands should not
  // disagree about whether this machine has a daemon.
  if (!isDaemonSupportedPlatform()) {
    return {
      exitCode: 1,
      pending: pendingBatches(home),
      lines: [
        `failproofaid does not run on ${process.platform}, and it is what delivers batches.`,
        "Nothing would pick this request up, so nothing was written.",
      ],
    };
  }

  const status = daemonServiceStatus();
  if (status !== "running") {
    return {
      exitCode: 1,
      pending: pendingBatches(home),
      lines: [
        `failproofaid is ${status}, and it is what delivers batches.`,
        "Start it with `failproofai config`.",
      ],
    };
  }

  const before = pendingBatches(home);
  const parked = parkedBatches(home);
  const { count: held, otlpRequests = 0 } = heldSessions(home);
  if (before === 0 && held === 0 && otlpRequests === 0) {
    const nothing = parked
      ? ["Nothing spooled.", parkedLine(parked, home)]
      : ["Nothing spooled — everything already delivered."];
    return { exitCode: 0, pending: 0, lines: nothing };
  }

  const path = flushRequestPath(home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ requestedAtMs: Date.now() }, null, 2)}\n`, {
    mode: 0o600,
  });

  lines.push(before === 0 ? "Nothing spooled." : `${before} batch${before === 1 ? "" : "es"} spooled. Requested delivery.`);
  if (parked) lines.push(parkedLine(parked, home));
  // Asked about now rather than within the hour: whoever just upgraded
  // runs this to see their sessions arrive.
  if (held) lines.push(heldLine(held));
  if (otlpRequests) lines.push(heldLine(otlpRequests, "OpenTelemetry request"));
  if (before === 0) return { exitCode: 0, pending: 0, lines };

  if (!wait) {
    lines.push("The daemon picks this up within a few seconds.");
    return { exitCode: 0, pending: before, lines };
  }

  // `--wait` exists so a script can flush and then assert. Poll the spool
  // rather than the server: the question is whether THIS machine still holds
  // events, and the spool is the only place that can answer it locally.
  const deadline = Date.now() + timeoutSecs * 1000;
  let pending = before;
  while (Date.now() < deadline) {
    await sleep(1000);
    pending = pendingBatches(home);
    if (pending === 0) {
      lines.push("Spool drained.");
      // Out of the spool is not always in Cloud: over the session limit it waits.
      const waiting = heldSessions(home).count;
      if (waiting > held) lines.push(heldLine(waiting));
      return { exitCode: 0, pending: 0, lines };
    }
  }

  // A timeout is not necessarily a failure — a large backlog legitimately takes
  // longer than the budget — so say what is still outstanding rather than
  // calling it broken. Marked ▲ on its own line: the report opens on the
  // "Requested delivery." line, and an unmarked failed report puts its ✕ on
  // whichever line comes first.
  lines.push(
    `▲ Still ${pending} batch${pending === 1 ? "" : "es"} spooled after ${timeoutSecs}s.`,
    "  Delivery continues in the background; re-run with a longer --timeout to keep watching.",
  );
  return { exitCode: 1, pending, lines };
}
