// @vitest-environment node
//
// End to end for the audit's Codex path: a Codex 0.172 code-mode transcript
// (record shapes copied from a real session) through the parser, the shared
// LogEntry → event mapping and the replay engine. Before code mode was parsed
// this produced zero events, so no builtin could fire on any Codex 0.172
// session; and before exec_command mapped to Bash, none could fire on an older
// one either.
import { describe, it, expect, beforeEach } from "vitest";
import { parseCodexLog } from "@/lib/codex-sessions";
import { logEntriesToEvents } from "@/src/audit/cli-adapters/shared";
import { resetReplay, replayEvent } from "@/src/audit/replay";
import { canonicalizeToolInput, canonicalizeToolName } from "@/src/hooks/tool-name-canonicalize";

const rec = (o: Record<string, unknown>) => JSON.stringify(o);
const ctx = { cli: "codex" as const, sessionId: "s1", transcriptPath: "/tmp/codex.jsonl", cwd: "/home/u/proj" };

async function eventsOf(lines: string[]) {
  const { entries } = await parseCodexLog(lines.join("\n"));
  return logEntriesToEvents(entries, ctx);
}

describe("audit: Codex code-mode transcripts", () => {
  beforeEach(() => resetReplay());

  it("sees the shell command inside an exec snippet as Bash, and a builtin fires on it", async () => {
    const events = await eventsOf([
      rec({ timestamp: "2026-11-29T18:15:42.000Z", type: "session_meta", payload: { id: "s1", cwd: "/home/u/proj", cli_version: "0.172.0" } }),
      rec({
        timestamp: "2026-11-29T18:15:43.000Z",
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          status: "completed",
          call_id: "call_1",
          name: "exec",
          input: 'const r = await tools.exec_command({cmd:"sudo ls /root","workdir":"/home/u/proj","yield_time_ms":10000}); text(r.output);\n',
        },
      }),
      rec({ timestamp: "2026-11-29T18:15:43.200Z", type: "response_item", payload: { type: "custom_tool_call_output", call_id: "call_1", output: [{ type: "input_text", text: "Script completed\n" }] } }),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      toolName: "Bash",
      rawToolName: "exec_command",
      toolInput: { command: "sudo ls /root", cwd: "/home/u/proj" },
      toolResultText: "Script completed\n",
    });
    const hits = await replayEvent(events[0]);
    expect(hits.map((h) => h.policyName).some((n) => n.includes("block-sudo"))).toBe(true);
  });

  it("sees an apply_patch to .env as an Edit of that file, and a builtin fires on it", async () => {
    const patch = "*** Begin Patch\n*** Update File: /home/u/proj/.env\n@@\n-A=1\n+A=2\n*** End Patch\n";
    const events = await eventsOf([
      rec({ timestamp: "2026-11-29T18:16:00.000Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "call_2", name: "apply_patch", input: patch } }),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ toolName: "Edit", rawToolName: "apply_patch", toolInput: { file_path: "/home/u/proj/.env" } });
    const hits = await replayEvent(events[0]);
    expect(hits.map((h) => h.policyName).some((n) => n.includes("block-env-files"))).toBe(true);
  });

  it("maps an older function_call exec_command to Bash too", async () => {
    const events = await eventsOf([
      rec({ timestamp: "2026-06-01T00:00:00.000Z", type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: '{"cmd":"sudo whoami","workdir":"/w"}', call_id: "c" } }),
    ]);
    expect(events[0]).toMatchObject({ toolName: "Bash", toolInput: { command: "sudo whoami", cwd: "/w" } });
  });

  it("does not change the live hook's Codex Bash payload", () => {
    // Live PreToolUse already delivers `Bash {command}`; the cmd → command map
    // must be a no-op on it.
    const live = { command: "ls", description: "list" };
    expect(canonicalizeToolName("Bash", "codex")).toBe("Bash");
    expect(canonicalizeToolInput("Bash", live, "codex")).toEqual(live);
    expect(canonicalizeToolName("write_stdin", "codex")).toBe("Bash");
    expect(canonicalizeToolInput("Bash", { session_id: 3, chars: "ls\n" }, "codex")).toEqual({ session_id: 3, chars: "ls\n" });
  });
});
