import type { Detector } from "../types";

const SLEEP_THRESHOLD_SECONDS = 30;

/** Bash `sleep N` where N ≥ 30 (busy polling), or `while …; sleep …; done`. */
export const sleepPollingLoop: Detector = {
  name: "sleep-polling-loop",
  description: "Bash long `sleep` or while-sleep polling loops.",
  category: "Wasteful",
  severity: "info",
  displayTitle: "Used a long sleep or while-sleep polling loop",
  impact: "Burns wall-clock; better to wait for an explicit signal.",
  detect(event) {
    if (event.toolName !== "Bash") return null;
    const command = (event.toolInput as { command?: unknown }).command;
    if (typeof command !== "string") return null;
    const cmd = command;
    // while-sleep loop
    if (/\bwhile\b[\s\S]*?\bsleep\b[\s\S]*?\bdone\b/.test(cmd)) {
      return { example: cmd.replace(/\s+/g, " ").trim().slice(0, 160) };
    }
    // Standalone long sleep. parseFloat so `sleep 0.5m` (= 30s) isn't dropped;
    // the unit group includes `s` so the common explicit form `sleep 30s` matches
    // (the trailing \b used to fail on `0s`, dropping the whole match).
    // Every sleep in the command is checked, not just the first, so a short one
    // ahead of a long one (`sleep 1s && sleep 60`) does not hide it.
    for (const match of cmd.matchAll(/\bsleep\s+(\d+(?:\.\d+)?)(s|m|h|d)?\b/g)) {
      const n = parseFloat(match[1]);
      const unit = match[2] ?? "s";
      const seconds = unit === "m" ? n * 60 : unit === "h" ? n * 3600 : unit === "d" ? n * 86400 : n;
      if (seconds >= SLEEP_THRESHOLD_SECONDS) {
        return { example: cmd.replace(/\s+/g, " ").trim().slice(0, 160) };
      }
    }
    return null;
  },
};
