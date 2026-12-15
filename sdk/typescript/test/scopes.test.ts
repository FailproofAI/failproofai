import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { current, propagate } from "../src/context.js";
import { agent, session, toolCall } from "../src/scopes.js";
import { runExitClosers } from "../src/exit.js";
import { RunTracker } from "../src/integrations/core.js";
import { runtime } from "../src/runtime.js";
import { setCustomerField } from "../src/customerField.js";
import { flushed, useSpool } from "./helpers.js";
import type { Spool } from "./helpers.js";

let spool: Spool;

beforeEach(() => {
  spool = useSpool();
});
afterEach(async () => {
  await spool.cleanup();
});

const typesOf = (events: Array<Record<string, unknown>>): string[] =>
  events.map((event) => String(event.type));

describe("session", () => {
  it("binds identity and emits nothing on its own", async () => {
    const id = await session(async (sessionId) => {
      expect(current().sessionId).toBe(sessionId);
      return sessionId;
    });
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(await flushed(spool)).toEqual([]);
  });

  it("inherits an already-bound session rather than splitting the run in two", async () => {
    await session({ sessionId: "outer" }, async () => {
      await session(async (inner) => {
        expect(inner).toBe("outer");
      });
    });
  });

  it("unbinds on the way out", async () => {
    await session({ sessionId: "s" }, () => undefined);
    expect(current().sessionId).toBeNull();
  });

  it("stamps its customer on every event in scope, nested scopes inheriting it", async () => {
    await session({ sessionId: "s", customer: "cust-42" }, async () => {
      await agent("planner", () => undefined);
      await session({ customer: "inner" }, async () => {
        await agent("helper", () => undefined);
      });
    });
    await agent("after", { sessionId: "s2" }, () => undefined);
    const events = await flushed(spool);
    expect(events.map((e) => e.customer)).toEqual(["cust-42", "cust-42", "inner", "inner", undefined, undefined]);
  });

  it("takes customerId as an older name for customer, and refuses an empty one", async () => {
    await session({ sessionId: "s", customerId: "cust-9" }, () => {
      runtime.event.agentStart({ agentId: "bot" });
    });
    expect((await flushed(spool)).map((e) => e.customer)).toEqual(["cust-9"]);
    expect(() => session({ sessionId: "s", customer: "a", customerId: "b" }, () => undefined)).toThrow("not both");
    expect(() => session({ sessionId: "s", customerId: " " }, () => undefined)).toThrow("customer");
    expect(() => session({ sessionId: "s", customer: " " }, () => undefined)).toThrow("customer");
  });

  describe("runs still open when the process exits", () => {
    // Review of #1159: the exit closers stamped whatever account was bound
    // where the process exited — none outside every scope, another run's
    // inside one. Each run's closing events carry the customer it opened under.
    const gates: Array<() => void> = [];
    const trackers: RunTracker[] = []; // the exit registry holds trackers weakly
    afterEach(() => {
      gates.splice(0).forEach((release) => release());
      trackers.length = 0;
    });
    const hang = () => new Promise<void>((resolve) => gates.push(resolve));

    /** A scope run, an adapter run and a raw tool call, all left open, for `customerId`. */
    const openRuns = (prefix: string, customerId: string) =>
      session({ sessionId: `${prefix}-scope`, customer: customerId }, () => {
        void agent("bot", () => toolCall("slow", { toolCallId: `${prefix}-t` }, hang));
        const tracker = new RunTracker("t");
        trackers.push(tracker);
        tracker.startAgent(`${prefix}-run`, { agentId: "graph", sessionId: `${prefix}-adapter` });
        runtime.event.toolUse({ sessionId: `${prefix}-raw`, agentId: "bot", toolName: "raw", toolCallId: `${prefix}-r` });
      });
    const closing = async (prefix: string) =>
      (await flushed(spool))
        .filter((e) => String(e.session_id).startsWith(`${prefix}-`))
        .filter((e) => ["tool_result", "error", "agent_end"].includes(String(e.type)))
        .map((e) => `${String(e.session_id)} ${String(e.type)} ${String(e.customer)}`)
        .sort();
    const expected = (prefix: string, account: string) => [
      `${prefix}-adapter agent_end ${account}`,
      `${prefix}-adapter error ${account}`,
      `${prefix}-raw tool_result ${account}`,
      `${prefix}-scope agent_end ${account}`,
      `${prefix}-scope error ${account}`,
      `${prefix}-scope tool_result ${account}`,
    ];

    it("closes each under its own customer when the exit is outside every scope", async () => {
      await openRuns("xa", "customer-A");
      await openRuns("xb", "customer-B");
      runExitClosers(143);
      expect(await closing("xa")).toEqual(expected("xa", "customer-A"));
      expect(await closing("xb")).toEqual(expected("xb", "customer-B"));
    });

    it("does not give them the customer bound where the process exits", async () => {
      await openRuns("ya", "customer-A");
      // A call that named its own customer keeps it on its closing event too.
      runtime.event.toolUse({ sessionId: "ya-own", agentId: "bot", toolName: "raw", toolCallId: "ya-o", customer: "own-Z" });
      await session({ customer: "customer-C" }, () => runExitClosers(143));
      expect(await closing("ya")).toEqual([...expected("ya", "customer-A"), "ya-own tool_result own-Z"].sort());
    });

    it("keeps a numeric customer a raw call named", async () => {
      // Ingest reads 66843 and "66843" as one customer; the closer must not
      // drop the number, nor take the customer bound where the process exits.
      await session({ sessionId: "na-scope", customer: "customer-A" }, () => {
        runtime.event.toolUse({ sessionId: "na-raw", agentId: "bot", toolName: "raw", toolCallId: "na-r", customer: 66843 });
      });
      await session({ customer: "customer-C" }, () => runExitClosers(143));
      expect(await closing("na")).toEqual(["na-raw tool_result 66843"]);
    });

    it("closes a run under the customer its own start named, explicitly or through customerField", async () => {
      // Review of #1159 (F1): an agent scope and an adapter run recorded the
      // customer BOUND where they opened, not the one their agent_start carried,
      // so their closing agent_end and error named the session's customer.
      setCustomerField("tenant_id");
      try {
        await session({ sessionId: "ex-x", customer: "customer-A" }, () => {
          void agent("bot", { sessionId: "ex-own", customer: "own-Z" }, () => toolCall("slow", { toolCallId: "ex-o" }, hang));
          void agent("bot", { sessionId: "ex-map", tenant_id: "mapped-T" }, () => toolCall("slow", { toolCallId: "ex-m" }, hang));
          const tracker = new RunTracker("t");
          trackers.push(tracker);
          tracker.startAgent("ex-run", { agentId: "graph", sessionId: "ex-adapter", tenant_id: "mapped-T" });
          runtime.event.toolUse({ sessionId: "ex-raw", agentId: "bot", toolName: "raw", toolCallId: "ex-r", tenant_id: "mapped-T" });
        });
        await session({ customer: "customer-C" }, () => runExitClosers(143));
        expect(await closing("ex")).toEqual([
          "ex-adapter agent_end mapped-T",
          "ex-adapter error mapped-T",
          // The tool calls inside carried the session's customer when they opened.
          "ex-map agent_end mapped-T",
          "ex-map error mapped-T",
          "ex-map tool_result customer-A",
          "ex-own agent_end own-Z",
          "ex-own error own-Z",
          "ex-own tool_result customer-A",
          "ex-raw tool_result mapped-T",
        ]);
      } finally {
        setCustomerField(null);
      }
    });

    it("keeps the customer an adapter run was started with", async () => {
      await session({ customer: "customer-A" }, () => {
        for (const [key, account] of [["own", "own-Z"], ["num", 66843]] as const) {
          const tracker = new RunTracker("t");
          trackers.push(tracker);
          tracker.startAgent(`aa-${key}`, { agentId: "graph", sessionId: `aa-${key}`, customer: account });
        }
      });
      await session({ customer: "customer-C" }, () => runExitClosers(143));
      expect(await closing("aa")).toEqual([
        "aa-num agent_end 66843",
        "aa-num error 66843",
        "aa-own agent_end own-Z",
        "aa-own error own-Z",
      ]);
    });
  });
});

describe("agent", () => {
  it("brackets the block with agent_start and agent_end", async () => {
    await agent("planner", { goal: "g" }, () => undefined);
    const events = await flushed(spool);
    expect(typesOf(events)).toEqual(["agent_start", "agent_end"]);
    expect(events[0]!.goal).toBe("g");
    expect(events[1]!.outcome).toBe("success");
  });

  it("emits error BEFORE agent_end, and marks the outcome 'failed' not 'failure'", async () => {
    await expect(
      agent("planner", async () => {
        throw new TypeError("boom");
      }),
    ).rejects.toThrow("boom");

    const events = await flushed(spool);
    expect(typesOf(events)).toEqual(["agent_start", "error", "agent_end"]);
    expect(events[1]!.error_type).toBe("TypeError");
    expect(events[1]!.message).toBe("boom");
    expect(typeof events[1]!.traceback).toBe("string");
    // The server only counts error|failed|timeout|rejected as a failure.
    expect(events[2]!.outcome).toBe("failed");
  });

  it("names the error by its class when a subclass leaves `name` as 'Error'", async () => {
    // openai's BadRequestError (and many SDKs' errors) never set `name`, so
    // `error.name` reads "Error" and the class was lost from the Errors surface.
    class BadRequestError extends Error {}
    await expect(
      agent("planner", async () => {
        await toolCall("t", () => {
          throw new BadRequestError("model does not exist");
        });
      }),
    ).rejects.toThrow("model does not exist");
    const events = await flushed(spool);
    expect(events.find((e) => e.type === "tool_result")!.error).toBe("BadRequestError: model does not exist");
    expect(events.find((e) => e.type === "error")!.error_type).toBe("BadRequestError");
  });

  it("treats an AbortError as cancellation: no error event, outcome 'cancelled'", async () => {
    const abort = new Error("stopped");
    abort.name = "AbortError";
    await expect(
      agent("planner", async () => {
        throw abort;
      }),
    ).rejects.toThrow("stopped");

    const events = await flushed(spool);
    expect(typesOf(events)).toEqual(["agent_start", "agent_end"]);
    expect(events[1]!.outcome).toBe("cancelled");
  });

  it("nests, with parent_id taken from the enclosing agent", async () => {
    await agent("supervisor", async () => {
      await agent("worker", () => undefined);
    });
    const starts = (await flushed(spool)).filter((event) => event.type === "agent_start");
    expect(starts[0]!.parent_id).toBeUndefined();
    expect(starts[1]!.agent_id).toBe("worker");
    expect(starts[1]!.parent_id).toBe("supervisor");
  });

  it("does NOT inherit a parent across an explicit new session", async () => {
    // The span tree is keyed by session, so a cross-session parent would render
    // as a dangling reference or get grafted onto an unrelated agent.
    await agent("server", { sessionId: "boot" }, async () => {
      await agent("handler", { sessionId: "request-1" }, () => undefined);
    });
    const handler = (await flushed(spool)).find(
      (event) => event.type === "agent_start" && event.agent_id === "handler",
    )!;
    expect(handler.session_id).toBe("request-1");
    expect(handler.parent_id).toBeUndefined();
  });

  it("honours an explicit parentId of null as a forced root", async () => {
    await agent("outer", async () => {
      await agent("inner", { parentId: null }, () => undefined);
    });
    const inner = (await flushed(spool)).find(
      (event) => event.type === "agent_start" && event.agent_id === "inner",
    )!;
    expect(inner.parent_id).toBeUndefined();
  });

  it("stays synchronous for a synchronous body", () => {
    const value = agent("sync", () => 42);
    expect(value).toBe(42);
  });

  it("leaves no frame behind when agent_start itself throws", () => {
    expect(() => agent("bad", { type: "reserved" }, () => undefined)).toThrow(/Reserved field/);
    expect(current().sessionId).toBeNull();
    expect(current().depth).toBe(0);
  });
});

describe("toolCall", () => {
  it("records the body's resolved value as the output", async () => {
    await session({ sessionId: "s" }, async () => {
      const hits = await toolCall("search", { input: { q: "x" } }, async () => ["a", "b"]);
      expect(hits).toEqual(["a", "b"]);
    });
    const result = (await flushed(spool)).find((event) => event.type === "tool_result")!;
    expect(result.output).toEqual(["a", "b"]);
    expect(result.tool_name).toBe("search");
  });

  it("prefers an explicitly assigned output over the return value", async () => {
    await session({ sessionId: "s" }, async () => {
      await toolCall("search", async (call) => {
        call.output = { chosen: true };
        return "ignored";
      });
    });
    const result = (await flushed(spool)).find((event) => event.type === "tool_result")!;
    expect(result.output).toEqual({ chosen: true });
  });

  it("records a failure on the leaf and emits NO error event", async () => {
    await session({ sessionId: "s" }, async () => {
      await expect(
        toolCall("search", async () => {
          throw new RangeError("nope");
        }),
      ).rejects.toThrow("nope");
    });
    const events = await flushed(spool);
    expect(typesOf(events)).toEqual(["tool_use", "tool_result"]);
    expect(events[1]!.error).toBe("RangeError: nope");
  });

  it("closes a cancelled tool call with no error string", async () => {
    const abort = new Error("cancelled");
    abort.name = "AbortError";
    await session({ sessionId: "s" }, async () => {
      await expect(
        toolCall("search", async () => {
          throw abort;
        }),
      ).rejects.toThrow();
    });
    const result = (await flushed(spool)).find((event) => event.type === "tool_result")!;
    expect("error" in result).toBe(false);
  });

  it("resolves identity once, at entry, so a nested scope cannot move the result", async () => {
    await agent("outer", async () => {
      await toolCall("search", async () => {
        await agent("inner", () => undefined);
      });
    });
    const result = (await flushed(spool)).find((event) => event.type === "tool_result")!;
    expect(result.agent_id).toBe("outer");
  });
});

describe("using-style scopes", () => {
  it("emits the same events as the callback form", async () => {
    {
      using span = agent.open("planner", { goal: "g" });
      expect(span.agentId).toBe("planner");
      using call = toolCall.open("search", { input: { q: "x" } });
      call.call.output = "done";
    }
    const events = await flushed(spool);
    expect(typesOf(events)).toEqual(["agent_start", "tool_use", "tool_result", "agent_end"]);
    expect(events[2]!.output).toBe("done");
    expect(events[3]!.outcome).toBe("success");
    expect(current().sessionId).toBeNull();
  });

  it("records a failure the block caught, via fail()", async () => {
    {
      using span = agent.open("planner");
      span.fail(new Error("handled"));
    }
    const events = await flushed(spool);
    expect(events.at(-1)!.outcome).toBe("failed");
  });
});

describe("propagate", () => {
  it("carries identity into a callback invoked outside the scope", async () => {
    let stored: (() => void) | null = null;
    await session({ sessionId: "s1" }, async () => {
      await agent("planner", () => {
        stored = propagate(() => {
          expect(current().sessionId).toBe("s1");
          expect(current().agentId).toBe("planner");
        });
      });
    });
    expect(current().sessionId).toBeNull();
    stored!();
  });

  it("binds the same identity on every invocation, not the previous call's leftovers", async () => {
    const seen: Array<string | null> = [];
    const wrapped = await session({ sessionId: "s1" }, () =>
      propagate(() => {
        seen.push(current().sessionId);
      }),
    );
    wrapped();
    wrapped();
    expect(seen).toEqual(["s1", "s1"]);
  });
});

describe("concurrency", () => {
  it("keeps two concurrent runs on separate identities", async () => {
    await Promise.all([
      agent("a", { sessionId: "sa" }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(current().sessionId).toBe("sa");
      }),
      agent("b", { sessionId: "sb" }, async () => {
        expect(current().sessionId).toBe("sb");
      }),
    ]);
    const starts = (await flushed(spool)).filter((event) => event.type === "agent_start");
    expect(new Set(starts.map((event) => event.session_id))).toEqual(new Set(["sa", "sb"]));
  });
});
