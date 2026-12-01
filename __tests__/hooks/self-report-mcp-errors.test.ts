// @vitest-environment node
/**
 * The stdio Self Reports MCP server never leaves a request unanswered (review
 * #1105 item 8): a handler that throws gets a JSON-RPC internal error for that
 * request, a notification gets nothing, and the server keeps serving.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PassThrough } from "node:stream";

const boom = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/hooks/self-report", async (orig) => {
  const real = await orig<typeof import("../../src/hooks/self-report")>();
  return {
    ...real,
    readEnabledSelfReport: (...args: Parameters<typeof real.readEnabledSelfReport>) => {
      if (boom.on) throw new Error("forced failure");
      return real.readEnabledSelfReport(...args);
    },
  };
});
vi.mock("../../src/hooks/self-report-log", async (orig) => {
  const real = await orig<typeof import("../../src/hooks/self-report-log")>();
  return { ...real, sendSelfReportLog: vi.fn(async () => {}), flushSelfReportLogs: vi.fn(async () => {}) };
});

import { runSelfReportMcpServer } from "../../src/hooks/self-report-mcp";

async function exchange(lines: unknown[]): Promise<unknown[]> {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = "";
  output.on("data", (d: Buffer) => (text += d.toString("utf8")));
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    const run = runSelfReportMcpServer({ agent: "goose", cwd: "/", input, output });
    input.end(lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    await run;
  } finally {
    stderr.mockRestore();
  }
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as unknown);
}

beforeEach(() => {
  boom.on = false;
});

describe("stdio MCP server: a handler that throws", () => {
  it("answers that request with -32603, says nothing to a notification, and keeps serving", async () => {
    boom.on = true;
    const replies = await exchange([
      { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "s1", method: "tools/list" },
      { jsonrpc: "2.0", id: 8, method: "ping" },
    ]);
    expect(replies).toEqual([
      { jsonrpc: "2.0", id: 7, error: { code: -32603, message: "Internal error: forced failure" } },
      { jsonrpc: "2.0", id: "s1", error: { code: -32603, message: "Internal error: forced failure" } },
      { jsonrpc: "2.0", id: 8, result: {} },
    ]);
  });

  it("inside a batch: the throwing request gets its error, the others their results", async () => {
    boom.on = true;
    const replies = await exchange([
      [
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
      ],
    ]);
    expect(replies).toEqual([
      [
        { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal error: forced failure" } },
        { jsonrpc: "2.0", id: 2, result: {} },
      ],
    ]);
  });

  it("control: without the forced failure the same request is answered normally", async () => {
    const [reply] = await exchange([{ jsonrpc: "2.0", id: 7, method: "tools/list" }]);
    expect(reply).toMatchObject({ jsonrpc: "2.0", id: 7, result: { tools: expect.any(Array) } });
  });
});
