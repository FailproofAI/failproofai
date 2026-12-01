// @vitest-environment node
/**
 * F21: a Pi started while Self Reports was off (or while it waited for
 * FailproofAI Cloud's setting) kept no report tool for the whole process.
 * The extension now asks again on session_start / before_agent_start, at most
 * once a minute, registers the tool when it appears, and takes it out of the
 * active tools when it goes away.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => ({
  // No server in these tests: every lookup goes through the injected `discover`.
  spawn: () => {
    throw new Error("no server in this test");
  },
  spawnSync: () => ({ pid: 0, output: [], status: 0, signal: null, stderr: "", stdout: "" }),
}));

import failproofaiBridge, { selfReportToolSync } from "../../pi-extension/index";

const TOOL = { description: "Report it.", inputSchema: { type: "object", properties: {} }, instructions: "Report when stuck." };
const NAME = "mcp__failproofai_local__report";

function fakePi(bound = true) {
  const tools = new Map<string, Record<string, unknown>>();
  let active: string[] = ["read", "bash"];
  const pi = {
    on: vi.fn(),
    registerTool: vi.fn((t: Record<string, unknown>) => {
      tools.set(t.name as string, t);
      if (!active.includes(t.name as string)) active = [...active, t.name as string];
    }),
    getActiveTools: vi.fn(() => {
      if (!bound) throw new Error("Extension runtime not initialized");
      return active;
    }),
    setActiveTools: vi.fn((names: string[]) => {
      active = names;
    }),
  };
  return { pi, tools, active: () => active };
}

describe("selfReportToolSync", () => {
  it("off at start, then turned on: the tool is registered on the next look, without a restart", async () => {
    let offered: typeof TOOL | null = null;
    let now = 0;
    const { pi, tools, active } = fakePi();
    const sync = selfReportToolSync(pi, async () => offered, () => now);
    await sync.refresh(true);
    expect(tools.size).toBe(0);
    expect(sync.offered()).toBe(false);
    offered = TOOL;
    // Within the minute: not asked again.
    await sync.refresh();
    expect(tools.size).toBe(0);
    now += 60_000;
    await sync.refresh();
    expect(tools.get(NAME)).toMatchObject({ name: NAME, description: "Report it.", promptGuidelines: ["Report when stuck."] });
    expect(active()).toContain(NAME);
    expect(sync.offered()).toBe(true);
  });

  it("turned off again: taken out of the active tools; back on: active again, re-registered only when its text changed", async () => {
    let offered: typeof TOOL | null = TOOL;
    let now = 0;
    const { pi, active } = fakePi();
    const sync = selfReportToolSync(pi, async () => offered, () => now);
    await sync.refresh(true);
    expect(pi.registerTool).toHaveBeenCalledTimes(1);
    offered = null;
    now += 60_000;
    await sync.refresh();
    expect(active()).not.toContain(NAME);
    expect(sync.offered()).toBe(false);
    offered = TOOL;
    now += 60_000;
    await sync.refresh();
    expect(active()).toContain(NAME);
    expect(pi.registerTool).toHaveBeenCalledTimes(1);
    offered = { ...TOOL, instructions: "New guidance." };
    now += 60_000;
    await sync.refresh();
    expect(pi.registerTool).toHaveBeenCalledTimes(2);
  });

  it("a lookup that fails or throws leaves nothing registered and never rejects", async () => {
    const { pi, tools } = fakePi();
    const sync = selfReportToolSync(pi, async () => {
      throw new Error("spawn failed");
    });
    await expect(sync.refresh(true)).resolves.toBeUndefined();
    expect(tools.size).toBe(0);
  });

  it("does not ask twice at once", async () => {
    let calls = 0;
    let release: (v: typeof TOOL | null) => void = () => {};
    const { pi } = fakePi();
    const sync = selfReportToolSync(pi, () => {
      calls++;
      return new Promise((r) => (release = r));
    });
    const a = sync.refresh(true);
    const b = sync.refresh(true);
    release(TOOL);
    await Promise.all([a, b]);
    expect(calls).toBe(1);
  });
});

describe("the extension asks again on session_start and before_agent_start", () => {
  it("registers handlers that start a lookup without waiting on it", async () => {
    const handlers: Record<string, (e: unknown) => unknown> = {};
    const { pi } = fakePi(false);
    pi.on.mockImplementation((name: string, fn: (e: unknown) => unknown) => {
      handlers[name] = fn;
    });
    await failproofaiBridge(pi);
    // No server here, so no tool; the handlers still answer synchronously.
    expect(pi.registerTool).not.toHaveBeenCalled();
    expect(handlers.session_start({ type: "session_start", cwd: "/p" })).toBeUndefined();
    expect(handlers.before_agent_start({ type: "before_agent_start", cwd: "/p", systemPrompt: "" })).toBeUndefined();
  });
});
