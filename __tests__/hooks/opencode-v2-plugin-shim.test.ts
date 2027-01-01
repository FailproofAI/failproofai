/**
 * Tests for the OpenCode v2 plugin shim (`plugins/failproofai/index.js`).
 *
 * The generated file is imported as is. Its binary is a stub that records the
 * argv and stdin it gets and answers with whatever `respond()` wrote. The fake
 * plugin context mirrors `Context` from @opencode/plugin 2.x; event fields and
 * tool names are the ones OpenCode 2.6.7 sends.
 */
// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { opencode } from "../../src/hooks/integrations";

type Handler = (event: Record<string, unknown>) => Promise<void>;
type BusEvent = { type: string; data: Record<string, unknown> };

let dir: string;
let origCwd: string;
let origPath: string | undefined;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "fp-opencode-v2-")));
  origCwd = process.cwd();
  origPath = process.env.PATH;
  process.chdir(dir);
  // Project scope runs `npx -y failproofai ...`, so the stub is an `npx` on PATH.
  const stub = join(dir, "npx");
  writeFileSync(stub, `#!${process.execPath}
const fs = require("node:fs");
const stdin = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(${JSON.stringify(join(dir, "calls"))}, JSON.stringify({ argv: process.argv.slice(2), stdin }) + "\\n");
try { process.stdout.write(fs.readFileSync(${JSON.stringify(join(dir, "response"))}, "utf8")); } catch {}
`);
  chmodSync(stub, 0o755);
  process.env.PATH = `${dir}:${origPath}`;
});

afterEach(() => {
  process.env.PATH = origPath;
  process.chdir(origCwd);
  rmSync(dir, { recursive: true, force: true });
});

function calls(): Array<{ argv: string[]; stdin: Record<string, unknown> }> {
  const file = join(dir, "calls");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
}

const eventNames = () => calls().map((c) => c.stdin.hook_event_name);

function respond(hookSpecificOutput: Record<string, unknown>) {
  writeFileSync(join(dir, "response"), JSON.stringify({ hookSpecificOutput }));
}

async function load(events: BusEvent[] = []) {
  opencode.writeHookEntries({}, "/abs/bin/failproofai", "project");
  const { default: plugin } = await import(join(dir, ".opencode", "plugins", "failproofai", "index.js"));
  const hooks: Record<string, Handler> = {};
  const hook = (domain: string) => async (name: string, cb: Handler) => { hooks[`${domain}.${name}`] = cb; };
  const synthetic = vi.fn().mockResolvedValue(undefined);
  let release = () => {};
  const ready = new Promise<void>((r) => { release = r; });
  let drained = () => {};
  const done = new Promise<void>((r) => { drained = r; });
  const cleanup = await plugin.setup({
    location: { directory: dir },
    tool: { hook: hook("tool") },
    session: { hook: hook("session"), synthetic },
    permission: { hook: hook("permission") },
    event: {
      async *subscribe() {
        await ready;
        yield* events;
        drained();
      },
    },
  });
  return { plugin, hooks, synthetic, cleanup, drain: () => { release(); return done; } };
}

const before = (tool: string, input: unknown) => ({ tool, input, sessionID: "ses_1", id: "call_1" });

describe("OpenCode v2 plugin shim", () => {
  it("default-exports an object with an id and setup, and registers its hooks", async () => {
    const { plugin, hooks, cleanup } = await load();
    expect(plugin.id).toBe("failproofai");
    expect(Object.keys(hooks).sort()).toEqual([
      "permission.evaluate", "session.prompt", "tool.execute.after", "tool.execute.before",
    ]);
    expect(typeof cleanup).toBe("function");
  });

  it.each([
    ["shell", { command: "ls" }, "Bash", { command: "ls" }],
    ["read", { path: "/etc/passwd", limit: 5 }, "Read", { file_path: "/etc/passwd", limit: 5 }],
    ["write", { path: "a", content: "x" }, "Write", { file_path: "a", content: "x" }],
    ["edit", { path: "a", oldString: "x", newString: "y" }, "Edit", { file_path: "a", old_string: "x", new_string: "y" }],
    ["patch", { patchText: "p" }, "Edit", { patchText: "p" }],
    ["grep", { pattern: "x", path: "src" }, "Grep", { pattern: "x", path: "src" }],
    ["mcp_foo", { path: "a" }, "mcp_foo", { path: "a" }],
  ])("execute.before reports %s to PreToolUse in canonical form", async (tool, input, name, toolInput) => {
    const { hooks } = await load();
    await hooks["tool.execute.before"](before(tool, input));
    const [call] = calls();
    expect(call.argv).toEqual(["-y", "failproofai", "--hook", "PreToolUse", "--cli", "opencode", "--agent-scope", "project"]);
    expect(call.stdin).toEqual({
      session_id: "ses_1", cwd: dir, hook_event_name: "PreToolUse", tool_name: name, tool_input: toolInput,
    });
  });

  it("execute.before throws on deny, which blocks the call", async () => {
    respond({ permissionDecision: "deny", permissionDecisionReason: "Bad command" });
    const { hooks } = await load();
    await expect(hooks["tool.execute.before"](before("shell", { command: "x" }))).rejects.toThrow("Bad command");
  });

  it("additionalContext on a tool call is sent as a synthetic message", async () => {
    respond({ additionalContext: "Note" });
    const { hooks, synthetic } = await load();
    await hooks["tool.execute.before"](before("shell", { command: "x" }));
    expect(synthetic).toHaveBeenCalledWith({ sessionID: "ses_1", text: "Note" });
  });

  it("execute.after reports completed calls only", async () => {
    const { hooks } = await load();
    const event = before("shell", { command: "ls" });
    await hooks["tool.execute.after"]({ ...event, status: "error", error: { message: "no" } });
    expect(calls()).toHaveLength(0);
    await hooks["tool.execute.after"]({
      ...event, status: "completed", result: { content: [{ type: "text", text: "hi" }], metadata: { exit: 0 } },
    });
    expect(calls()[0].stdin).toMatchObject({
      hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: { output: "hi", metadata: { exit: 0 } },
    });
  });

  it("permission evaluate only runs when OpenCode would ask, and a deny sets the effect", async () => {
    const { hooks } = await load();
    await hooks["tool.execute.before"](before("shell", { command: "ls" }));
    respond({ decision: { behavior: "deny", message: "Not here" } });
    const event = { sessionID: "ses_1", action: "shell", resources: ["ls"], source: { type: "tool", id: "call_1" } };
    const allowed = { ...event, effect: "allow" };
    await hooks["permission.evaluate"](allowed);
    expect(allowed.effect).toBe("allow");
    const asked = { ...event, effect: "ask" };
    await hooks["permission.evaluate"](asked);
    expect(asked).toMatchObject({ effect: "deny", message: "Not here" });
    expect(eventNames()).toEqual(["PreToolUse", "PermissionRequest"]);
    expect(calls()[1].stdin).toMatchObject({ tool_name: "Bash", tool_input: { command: "ls" } });
  });

  it("the prompt hook reports SessionStart once and appends additionalContext to the prompt", async () => {
    respond({ additionalContext: "Note" });
    const { hooks } = await load();
    const event = { sessionID: "ses_1", prompt: { text: "hello" } };
    await hooks["session.prompt"](event);
    await hooks["session.prompt"]({ sessionID: "ses_1", prompt: { text: "again" } });
    expect(eventNames()).toEqual(["SessionStart", "UserPromptSubmit", "UserPromptSubmit"]);
    expect(calls()[1].stdin.prompt).toBe("hello");
    expect(event.prompt.text).toBe("hello\n\nNote");
  });

  it("maps lifecycle events, ignoring sessions of other directories", async () => {
    const { drain } = await load([
      { type: "session.created", data: { sessionID: "ses_other", location: { directory: "/elsewhere" } } },
      { type: "session.execution.succeeded", data: { sessionID: "ses_other" } },
      { type: "session.created", data: { sessionID: "ses_1", location: { directory: dir } } },
      { type: "session.execution.succeeded", data: { sessionID: "ses_1" } },
      { type: "session.deleted", data: { sessionID: "ses_1" } },
    ]);
    await drain();
    expect(calls().map((c) => [c.stdin.hook_event_name, c.stdin.session_id])).toEqual([
      ["SessionStart", "ses_1"], ["Stop", "ses_1"], ["SessionEnd", "ses_1"],
    ]);
  });
});
