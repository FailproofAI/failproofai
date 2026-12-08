// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createReminderStore,
  prependReminder,
  reminderFromVerdict,
  reminderText,
} from "../../openclaw-plugin/instruct-reminder.js";
import { registerFailproofaiHooks } from "../../openclaw-plugin/hooks.js";

const instruct = {
  permission: "instruct",
  reason: "Instruction from failproofai: double-check the target branch",
  policyName: "failproofai/warn-git-amend",
  policyNames: ["failproofai/warn-git-amend"],
};
const call = { toolName: "exec", params: { command: "git commit --amend" }, toolCallId: "call-1" };
const ctx = { sessionKey: "agent:main:main", runId: "run-1", agentId: "main" };
const result = { content: [{ type: "text", text: "[main 1a2b3c] amended" }], details: { exitCode: 0 } };
const middlewareEvent = (over: Record<string, unknown> = {}) => ({
  toolCallId: "call-1",
  toolName: "exec",
  args: { command: "git commit --amend" },
  result,
  ...over,
});
const middlewareCtx = { runtime: "openclaw", sessionKey: "agent:main:main", runId: "run-1" };

describe("OpenClaw instruct reminder store", () => {
  it("puts the reminder first in the call's own result and keeps the output", () => {
    const store = createReminderStore();
    store.put(instruct, call, ctx);
    const out = store.attach(middlewareEvent(), middlewareCtx) as { result: typeof result };
    expect(out.result.content).toHaveLength(2);
    expect(out.result.content[0].text).toBe(
      "[FailproofAI policy reminder (failproofai/warn-git-amend)] double-check the target branch"
        + " — the tool call ran; apply this when you use its result.",
    );
    expect(out.result.content[1]).toEqual(result.content[0]);
    expect(out.result.details).toEqual(result.details);
    expect(result.content).toHaveLength(1); // the original is not mutated
  });

  it("leaves results with no pending reminder untouched", () => {
    const store = createReminderStore();
    expect(store.attach(middlewareEvent(), middlewareCtx)).toBeUndefined();
  });

  it("claims a reminder once", () => {
    const store = createReminderStore();
    store.put(instruct, call, ctx);
    expect(store.attach(middlewareEvent(), middlewareCtx)).toBeDefined();
    expect(store.attach(middlewareEvent(), middlewareCtx)).toBeUndefined();
    expect(store.pendingSize).toBe(0);
  });

  it("matches by call id even when the two contexts name the session differently", () => {
    const store = createReminderStore();
    store.put(instruct, call, { sessionKey: "agent:main:main" });
    const out = store.attach(middlewareEvent(), { runtime: "openclaw", sessionId: "s-123" });
    expect(out).toBeDefined();
  });

  it("falls back to tool name and arguments when the host passed no call id", () => {
    const store = createReminderStore();
    store.put(instruct, { toolName: "exec", params: { command: "git commit --amend" } }, ctx);
    const other = store.attach(
      middlewareEvent({ toolCallId: "generated-1", args: { command: "ls" } }),
      middlewareCtx,
    );
    expect(other).toBeUndefined();
    const same = store.attach(middlewareEvent({ toolCallId: "generated-2" }), middlewareCtx);
    expect(same).toBeDefined();
  });

  it("does not attach to a call another plugin blocked", () => {
    const store = createReminderStore();
    store.put(instruct, call, ctx);
    const blocked = { content: [{ type: "text", text: "nope" }], details: { status: "blocked" } };
    expect(store.attach(middlewareEvent({ result: blocked }), middlewareCtx)).toBeUndefined();
    expect(store.pendingSize).toBe(0);
  });

  it("attaches the same reminder once per run, and again in the next run", () => {
    const store = createReminderStore();
    store.put(instruct, call, ctx);
    expect(store.attach(middlewareEvent(), middlewareCtx)).toBeDefined();
    store.put(instruct, { ...call, toolCallId: "call-2" }, ctx);
    expect(store.attach(middlewareEvent({ toolCallId: "call-2" }), middlewareCtx)).toBeUndefined();
    const nextRun = { ...ctx, runId: "run-2" };
    store.put(instruct, { ...call, toolCallId: "call-3" }, nextRun);
    expect(
      store.attach(middlewareEvent({ toolCallId: "call-3" }), { ...middlewareCtx, runId: "run-2" }),
    ).toBeDefined();
  });

  it("expires a handoff whose call never produced a result", () => {
    let now = 0;
    const store = createReminderStore({ ttlMs: 1000, now: () => now });
    store.put(instruct, call, ctx);
    now = 1001;
    expect(store.attach(middlewareEvent(), middlewareCtx)).toBeUndefined();
  });

  it("clears a session's pending reminders when it ends", () => {
    const store = createReminderStore();
    store.put(instruct, call, ctx);
    store.clear({}, { sessionKey: "agent:main:main" });
    expect(store.pendingSize).toBe(0);
  });

  it("never throws, whatever the host hands it", () => {
    const store = createReminderStore();
    store.put(instruct, call, ctx);
    for (const bad of [undefined, null, 42, { toolCallId: "call-1", result: "a string" }]) {
      expect(() => store.attach(bad as never, undefined as never)).not.toThrow();
    }
    expect(() => store.put(undefined as never, undefined as never, undefined as never)).not.toThrow();
  });
});

describe("OpenClaw reminder formatting", () => {
  it("strips the evaluator's prefix and names every policy", () => {
    expect(reminderFromVerdict({ ...instruct, policyNames: ["a", "b"] })).toEqual({
      policies: "a, b",
      reason: "double-check the target branch",
    });
  });

  it("compacts long reminders", () => {
    const long = Array.from({ length: 5 }, (_, i) => ({ policies: `p${i}`, reason: "x".repeat(500) }));
    const text = reminderText(long, true);
    expect(text).toContain("(+2 more FailproofAI policy reminders)");
    expect(text.split("\n")[0].length).toBeLessThan(200);
  });

  it("stays within OpenClaw's 200-block limit by merging into the first text block", () => {
    const full = { content: Array.from({ length: 200 }, (_, i) => ({ type: "text", text: `b${i}` })) };
    const out = prependReminder(full, "reminder") as typeof full;
    expect(out.content).toHaveLength(200);
    expect(out.content[0].text).toBe("reminder\nb0");
  });

  it("returns a result it cannot carry a reminder on as it is", () => {
    const images = { content: Array.from({ length: 200 }, () => ({ type: "image", mimeType: "image/png", data: "x" })) };
    expect(prependReminder(images, "reminder")).toBe(images);
    expect(prependReminder({ text: "no content array" }, "reminder")).toEqual({ text: "no content array" });
  });
});

type Handler = (payload: unknown, ctx: unknown) => Promise<unknown>;

function fakeApi(extra: Record<string, unknown> = {}) {
  const handlers = new Map<string, Handler>();
  const middlewares: Array<{ handler: (e: unknown, c: unknown) => unknown; options: unknown }> = [];
  const logged: string[] = [];
  const api = {
    config: {},
    logger: { info() {}, warn() {}, error: (line: string) => logged.push(line) },
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
    },
    registerAgentToolResultMiddleware(handler: (e: unknown, c: unknown) => unknown, options: unknown) {
      middlewares.push({ handler, options });
    },
    ...extra,
  };
  return { api, handlers, middlewares, logged };
}

const instructing = async () => ({ ok: true, verdict: instruct });

describe("OpenClaw plugin: instruct never blocks", () => {
  it("lets the call run and puts the reminder on its result", async () => {
    const { api, handlers, middlewares } = fakeApi();
    registerFailproofaiHooks(api, { evaluate: instructing, reminders: createReminderStore() });
    expect(middlewares).toHaveLength(1);
    expect(middlewares[0].options).toEqual({ runtimes: ["openclaw"] });

    const verdict = await handlers.get("before_tool_call")!(call, ctx);
    expect(verdict).toBeUndefined();

    const out = await middlewares[0].handler(middlewareEvent(), middlewareCtx) as { result: typeof result };
    expect(out.result.content[0].text).toMatch(/^\[FailproofAI policy reminder/);
  });

  it("still blocks a deny", async () => {
    const { api, handlers } = fakeApi();
    registerFailproofaiHooks(api, {
      evaluate: async () => ({ ok: true, verdict: { permission: "deny", reason: "no" } }),
      reminders: createReminderStore(),
    });
    expect(await handlers.get("before_tool_call")!(call, ctx)).toEqual({ block: true, blockReason: "no" });
  });

  it("queues the reminder for the next turn on an OpenClaw without middleware", async () => {
    const enqueueNextTurnInjection = vi.fn(async () => ({ enqueued: true, id: "1", sessionKey: ctx.sessionKey }));
    const { api, handlers } = fakeApi({
      registerAgentToolResultMiddleware: undefined,
      session: { workflow: { enqueueNextTurnInjection } },
    });
    registerFailproofaiHooks(api, { evaluate: instructing, reminders: createReminderStore() });
    expect(await handlers.get("before_tool_call")!(call, ctx)).toBeUndefined();
    await new Promise((r) => setImmediate(r));
    expect(enqueueNextTurnInjection).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "agent:main:main",
      agentId: "main",
      text: expect.stringContaining("double-check the target branch"),
    }));
  });

  it("logs the reminder when it has no way to deliver it, and still does not block", async () => {
    const { api, handlers, logged } = fakeApi({ registerAgentToolResultMiddleware: undefined });
    registerFailproofaiHooks(api, { evaluate: instructing, reminders: createReminderStore() });
    expect(await handlers.get("before_tool_call")!(call, ctx)).toBeUndefined();
    expect(logged.join("\n")).toContain("could not deliver a policy reminder");
  });

  it("declares the middleware contract OpenClaw requires before registering it", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(__dirname, "../../openclaw-plugin/openclaw.plugin.json"), "utf8"),
    );
    expect(manifest.contracts.agentToolResultMiddleware).toEqual(["openclaw"]);
  });
});
