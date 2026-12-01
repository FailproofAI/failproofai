/**
 * Self Reports events for the daemon's log, from processes outside it: the
 * stdio MCP server (`failproofai mcp`, a child of each agent) and the CLI's
 * `self-report sync`.
 *
 * The daemon's log is what machine logs ship (crates/failproofaid/src/logship.rs),
 * so an event belongs there and nowhere else. It goes over the daemon's own
 * socket as one `selfReportLog` frame (crates/PROTOCOL.md): one-way, no reply
 * read. An older daemon cannot parse the type and closes the connection, so
 * it is dropped. No daemon, a slow one, or any error: dropped too, inside
 * `SELF_REPORT_LOG_BUDGET_MS`. Nothing here ever throws or holds up an agent.
 *
 * A report's detail is sent as the agent sent it, before the 2000-code-point
 * report cut, bounded at 64 KiB: the daemon scrubs secrets from the whole text
 * and only then cuts it for the log line. Cutting it here first cut long credentials (a JWT past 200
 * characters) into pieces the scrubber no longer recognised (F18). The model's
 * category is sent whole too, and the daemon shows it only when it is shaped
 * like a category name (F20).
 *
 * Top-level names are prefixed for the same bundle reason as self-report.ts.
 */
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { daemonSocket } from "./fp-home";
import { SELF_REPORT_DETAIL_MAX, selfReportClip, selfReportCutDetail } from "./self-report-names";


/** The whole budget for one event, connect to close. */
export const SELF_REPORT_LOG_BUDGET_MS = 250;
/** How late a budget timer may fire before it counts as a blocked event loop, not a slow daemon. */
export const SELF_REPORT_LOG_LATE_MS = 50;
/**
 * How much detail is sent: the detail AS SENT, not the 2,000-character report
 * (a credential straddling that cut was split into something the daemon's
 * scrubber no longer recognised, F18), bounded like the daemon's own HTTP
 * body (64 KiB). The daemon scrubs all of it, then logs at most 40 characters.
 */
export const SELF_REPORT_LOG_PREVIEW_CHARS = 64 * 1024;
/** How much of an inferred report's raw category is sent: all of it, for the same reason. */
export const SELF_REPORT_LOG_RAW_CATEGORY_CHARS = SELF_REPORT_DETAIL_MAX;
const SELF_REPORT_LOG_PROTOCOL_VERSION = 2;

export interface SelfReportLogEvent {
  event: "initialize" | "tools/list" | "tools/call" | "sync" | "error";
  agent?: string;
  transport?: "stdio" | "cli";
  outcome?: string;
  reason?: string;
  category?: string;
  /** False when `category` was resolved from something the model sent that is not on the list. */
  knownCategory?: boolean;
  /** What the model sent as the category (maybe empty), when `category` was inferred; cut before sending. */
  rawCategory?: string;
  session?: string;
  /** The report's detail; bounded at `SELF_REPORT_LOG_PREVIEW_CHARS` here, scrubbed then cut by the daemon. */
  preview?: string;
  summary?: string;
}

const selfReportLogPending = new Set<Promise<void>>();

function selfReportLogSocket(): string {
  return process.env.FAILPROOFAI_DAEMON_SOCKET || daemonSocket();
}

/**
 * Send one event, without waiting for it. Returns the send, which always
 * resolves (in at most the budget); callers that are about to exit may await
 * `flushSelfReportLogs` instead.
 */
export function sendSelfReportLog(event: SelfReportLogEvent): Promise<void> {
  const sent = selfReportLogSend(event);
  selfReportLogPending.add(sent);
  void sent.then(() => selfReportLogPending.delete(sent));
  return sent;
}

/** Wait for every event still in flight, at most `maxMs`. */
export async function flushSelfReportLogs(maxMs: number = SELF_REPORT_LOG_BUDGET_MS): Promise<void> {
  if (selfReportLogPending.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([...selfReportLogPending]),
    new Promise<void>((done) => {
      timer = setTimeout(done, maxMs);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}

function selfReportLogSend(event: SelfReportLogEvent): Promise<void> {
  return new Promise<void>((resolve) => {
    let path: string;
    let frame: Buffer;
    try {
      if (process.platform === "win32") return resolve();
      path = selfReportLogSocket();
      if (!existsSync(path)) return resolve();
      const body = Buffer.from(
        JSON.stringify({
          type: "selfReportLog",
          protocolVersion: SELF_REPORT_LOG_PROTOCOL_VERSION,
          event: {
            ...event,
            // Bounded without leaving part of a token at the cut (F18): a
            // fragment is what the daemon's scrubber cannot recognise.
            ...(event.preview !== undefined ? { preview: selfReportCutDetail(event.preview, SELF_REPORT_LOG_PREVIEW_CHARS) } : {}),
            ...(event.rawCategory !== undefined ? { rawCategory: selfReportClip(event.rawCategory, SELF_REPORT_LOG_RAW_CATEGORY_CHARS) } : {}),
          },
        }),
        "utf8",
      );
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length, 0);
      frame = Buffer.concat([header, body]);
    } catch {
      return resolve();
    }
    let settled = false;
    const socket = createConnection({ path });
    const done = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.on("error", () => {});
      socket.destroy();
      resolve();
    };
    // A timer that fires late means the event loop was blocked (a synchronous
    // call elsewhere), not that the daemon is slow: the connect may already be
    // done and simply not delivered yet. Give it one more budget before
    // dropping, so a busy process never reads as an unreachable daemon (#1024).
    //
    // The budget timer is NOT unref'd: it is what keeps the process alive
    // while a send is in flight, and it bounds that to the budget (one more
    // when it fires late). Unref'd along with the socket, a process whose
    // other work had finished saw a pending flush with nothing keeping the
    // loop alive and exited 13 (unsettled top-level await) instead of waiting
    // the few milliseconds for the daemon to close. `done` clears it.
    let armedAt = Date.now();
    let extended = false;
    const expire = (): void => {
      const late = Date.now() - armedAt - SELF_REPORT_LOG_BUDGET_MS;
      if (!extended && late > SELF_REPORT_LOG_LATE_MS) {
        extended = true;
        armedAt = Date.now();
        timer = setTimeout(expire, SELF_REPORT_LOG_BUDGET_MS);
        return;
      }
      done();
    };
    let timer = setTimeout(expire, SELF_REPORT_LOG_BUDGET_MS);
    socket.unref();
    socket.on("error", done);
    socket.on("close", done);
    socket.on("connect", () => {
      // Half-close and wait for the daemon to close its side (`close` above),
      // not just for our write to finish: on macOS a connection the daemon has
      // not accepted yet is dropped, data and all, when the client destroys it,
      // so tearing down on `finish` lost every line after the first.
      socket.end(frame);
    });
  });
}
