// @vitest-environment node
import { describe, expect, it } from "vitest";
import { antigravityLinesToLogEntries } from "@/lib/antigravity-sessions";
import { parseCodexLog } from "@/lib/codex-sessions";
import { parseCopilotLog } from "@/lib/copilot-sessions";
import { parseCursorLog } from "@/lib/cursor-sessions";
import { devinRowsToLogEntries } from "@/lib/devin-sessions";
import { factoryLinesToLogEntries } from "@/lib/factory-sessions";
import { gooseRowsToLogEntries } from "@/lib/goose-sessions";
import { hermesRowsToLogEntries } from "@/lib/hermes-sessions";
import { parseLogContent, parseRawLines, type LogEntry } from "@/lib/log-entries";
import { openclawLinesToLogEntries } from "@/lib/openclaw-sessions";
import { parsePiLog } from "@/lib/pi-sessions";

const timestamp = "2026-11-30T12:00:00Z";
const epoch = Date.parse(timestamp);
const outsideDateRange = 8_640_000_000_000_001;
const text = (value: string) => ({ type: "text", text: value });
const claude = (content: unknown, at: string | number = timestamp) => ({
  type: "user", timestamp: at, message: { role: "user", content },
});
const cursor = (content: unknown) => ({ role: "user", message: { content } });
const jsonl = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n");
const userMessages = (entries: LogEntry[]) =>
  entries.flatMap((entry) => entry.type === "user" ? [entry.message.content] : []);

describe("session transcript recovery", () => {
  const jsonlParsers = [
    {
      name: "Claude",
      parse: parseLogContent,
      createRow: claude,
    },
    {
      name: "Codex",
      parse: async (input: string) => (await parseCodexLog(input)).entries,
      createRow: (value: string) => ({
        type: "response_item", timestamp,
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: value }] },
      }),
    },
    {
      name: "Copilot",
      parse: async (input: string) => (await parseCopilotLog(input)).entries,
      createRow: (value: string) => ({ type: "user.message", timestamp, data: { content: value } }),
    },
    {
      name: "Cursor",
      parse: async (input: string) => (await parseCursorLog(input)).entries,
      createRow: (value: string) => cursor([text(value)]),
    },
    {
      name: "Pi",
      parse: async (input: string) => (await parsePiLog(input)).entries,
      createRow: (value: string) => ({
        type: "message", timestamp, message: { role: "user", content: [text(value)] },
      }),
    },
  ];

  it.each(jsonlParsers)("$name keeps valid messages around a null record", async ({ parse, createRow }) => {
    const before = createRow("before");
    const after = createRow("after");
    const transcript = [JSON.stringify(before), "null", "42", "[]", "{", JSON.stringify(after)].join("\n");
    expect(userMessages(await parse(transcript))).toEqual(["before", "after"]);
  });

  const datedJsonlParsers = jsonlParsers.filter(({ name }) => name !== "Claude");

  it.each(datedJsonlParsers)("$name preserves valid messages around malformed timestamp fields", async ({ name, parse, createRow }) => {
    const createDatedRow = (value: string, at: unknown) => name === "Cursor"
      ? { type: "user.message", timestamp: at, data: { content: value } }
      : { ...createRow(value), timestamp: at };

    const entries = await parse(jsonl(
      createDatedRow("before", timestamp),
      createDatedRow("malformed object", { toString: null }),
      createDatedRow("missing date", undefined),
      createDatedRow("invalid date", "not-a-date"),
      createDatedRow("after", epoch + 1),
    ));
    expect(userMessages(entries)).toEqual(["before", "after"]);
  });

  it("returns only objects from the raw JSONL parser", () => {
    expect(parseRawLines('null\n42\n[]\n{"type":"user"}')).toEqual([{ type: "user" }]);
  });

  it("skips Claude rows with bad dates or null content blocks", async () => {
    const result = await parseLogContent(jsonl(
      claude("before"), claude("bad date", "not-a-date"), claude([null]),
      { type: "assistant", timestamp, message: { content: [null, text("good block")] } },
      claude("after"),
    ));
    expect(userMessages(result)).toEqual(["before", "after"]);
    const assistant = result.find((entry) => entry.type === "assistant");
    expect(assistant?.message.content).toEqual([text("good block")]);
  });

  it("keeps valid Claude assistant text and thinking beside malformed blocks", async () => {
    const assistant = (content: unknown[]) => ({ type: "assistant", timestamp, message: { content } });
    const result = await parseLogContent(jsonl(
      assistant([text("first"), { type: "text", text: {} }, { type: "thinking", thinking: null },
        { type: "thinking", thinking: "reasoning" }, text("")]),
      assistant([{ type: "text" }, { type: "thinking", thinking: 42 }]),
      claude("after"),
    ));
    const assistantBlocks = result.flatMap((entry) => entry.type === "assistant" ? [entry.message.content] : []);
    expect(assistantBlocks).toEqual([[text("first"), { type: "thinking", thinking: "reasoning" }, text("")]]);
    expect(userMessages(result)).toEqual(["after"]);
  });

  it("skips malformed Claude tool names and keeps valid tool results", async () => {
    const result = await parseLogContent(jsonl(
      { type: "assistant", timestamp, message: { content: [
        text("before tool"),
        { type: "tool_use", id: "invalid", name: {}, input: {} },
        { type: "tool_use", id: "valid", name: "Read", input: { file_path: "example.txt" } },
        { type: "tool_use", id: "missing", input: {} },
        text("after tool"),
      ] } },
      claude([{ type: "tool_result", tool_use_id: "valid", content: "kept result" }]),
    ));
    const assistant = result.find((entry) => entry.type === "assistant");
    expect(assistant?.message.content).toMatchObject([
      text("before tool"),
      { type: "tool_use", id: "valid", name: "Read", input: { file_path: "example.txt" }, result: { content: "kept result" } },
      text("after tool"),
    ]);
  });

  it("keeps only string Claude Task metadata while preserving the tool input", async () => {
    const invalidType = { invalid: true };
    const invalidDescription = { invalid: true };
    const result = await parseLogContent(jsonl(
      { type: "assistant", timestamp, message: { content: [
        { type: "tool_use", id: "one", name: "Task", input: { subagent_type: invalidType, description: "valid description" } },
        { type: "tool_use", id: "two", name: "Task", input: { subagent_type: "explore", description: invalidDescription } },
      ] } },
    ));
    const assistant = result.find((entry) => entry.type === "assistant");
    expect(assistant?.message.content).toMatchObject([
      { id: "one", name: "Task", input: { subagent_type: invalidType }, subagentDescription: "valid description" },
      { id: "two", name: "Task", input: { description: invalidDescription }, subagentType: "explore" },
    ]);
    expect(assistant?.message.content[0]).not.toHaveProperty("subagentType");
    expect(assistant?.message.content[1]).not.toHaveProperty("subagentDescription");
  });

  it("keeps Claude assistant messages when the optional model is not a string", async () => {
    const assistant = (model: unknown, value: string) => ({
      type: "assistant", timestamp, message: { model, content: [text(value)] },
    });
    const result = await parseLogContent(jsonl(
      assistant({ name: "unexpected" }, "first"), assistant("claude-model", "second"),
    ));
    expect(result).toMatchObject([
      { type: "assistant", message: { content: [text("first")], model: undefined } },
      { type: "assistant", message: { content: [text("second")], model: "claude-model" } },
    ]);
  });

  it("keeps Claude messages written with legacy numeric timestamps", async () => {
    const result = await parseLogContent(jsonl(claude("legacy", epoch)));
    expect(userMessages(result)).toEqual(["legacy"]);
    expect(result[0]?.timestampMs).toBe(epoch);
  });

  it("preserves valid Claude tool result text beside a null image source", async () => {
    const result = await parseLogContent(jsonl(
      { type: "assistant", timestamp, message: {
        content: [{ type: "tool_use", id: "one", name: "Read", input: {} }],
      }},
      claude([{ type: "tool_result", tool_use_id: "one", content: [
        null, { type: "image", source: null }, text("readable result"),
      ] }]),
      claude("after"),
    ));
    expect(userMessages(result)).toEqual(["after"]);
    const assistant = result.find((entry) => entry.type === "assistant");
    expect(assistant?.message.content).toMatchObject([
      { type: "tool_use", result: { content: "readable result" } },
    ]);
  });

  it("skips Cursor rows with non-array content", async () => {
    const { entries } = await parseCursorLog(jsonl(
      cursor([text("before")]), cursor("unexpected compact content"), cursor([text("after")]),
    ));
    expect(userMessages(entries)).toEqual(["before", "after"]);
  });

  const antigravityCall = (at: number, value: string) => ({
    type: "PLANNER_RESPONSE", created_at: at, tool_calls: [{ name: "read", args: { value } }],
  });
  const antigravityResult = (at: number, content: string) => ({ type: "READ", created_at: at, content });

  it("keeps Antigravity tool results aligned after a malformed result", () => {
    const entries = antigravityLinesToLogEntries([
      antigravityCall(epoch, "first"),
      antigravityCall(epoch + 1, "second"),
      { type: "USER_INPUT", created_at: outsideDateRange, content: "not a result" },
      antigravityResult(outsideDateRange, "invalid result"),
      antigravityResult(epoch + 3, "second result"),
    ]);
    expect(entries).toMatchObject([
      { type: "assistant", message: { content: [{ type: "tool_use", input: { value: "first" } }] } },
      { type: "assistant", message: { content: [{
        type: "tool_use", input: { value: "second" }, result: { content: "second result", durationMs: 2 },
      }] } },
    ]);
    const first = entries[0];
    expect(first.type === "assistant" && first.message.content[0]).not.toHaveProperty("result");
  });

  it("keeps Antigravity tool results aligned after a malformed planner response", () => {
    const entries = antigravityLinesToLogEntries([
      antigravityCall(outsideDateRange, "dropped"),
      antigravityCall(epoch, "kept"),
      antigravityResult(epoch + 1, "dropped result"),
      antigravityResult(epoch + 3, "kept result"),
      antigravityResult(epoch + 4, "unpaired"),
    ]);
    expect(entries).toMatchObject([
      { type: "assistant", message: { content: [{
        type: "tool_use", input: { value: "kept" }, result: { content: "kept result", durationMs: 3 },
      }] } },
      { type: "system", timestampMs: epoch + 4 },
    ]);
  });

  type DatedRow = [timestamp: number, content: string];
  const datedParsers = [
    { name: "Factory", parse: (rows: DatedRow[]) => factoryLinesToLogEntries(
      rows.map(([at, value]) => ({ type: "message", timestamp: at, message: { role: "user", content: value } })),
    ) },
    { name: "OpenClaw", parse: (rows: DatedRow[]) => openclawLinesToLogEntries(
      rows.map(([at, value]) => ({ type: "message", timestamp: at, message: { role: "user", content: value } })),
    ) },
    { name: "Antigravity", parse: (rows: DatedRow[]) => antigravityLinesToLogEntries(
      rows.map(([at, value]) => ({ type: "USER_INPUT", created_at: at, content: value })),
    ) },
    { name: "Hermes", parse: (rows: DatedRow[]) => hermesRowsToLogEntries(
      rows.map(([at, value]) => ({ role: "user", timestamp: at, content: value })),
    ) },
    { name: "Devin", parse: (rows: DatedRow[]) => devinRowsToLogEntries(
      rows.map(([at, value]) => ({ role: "user", _created_at: at, content: value })),
    ) },
  ];

  it.each(datedParsers)("$name keeps valid messages around a timestamp outside Date's range", ({ parse }) => {
    const rows: DatedRow[] = [
      [epoch, "before"], [outsideDateRange, "invalid"], [epoch + 1, "after"],
    ];
    expect(userMessages(parse(rows))).toEqual(["before", "after"]);
  });

  it("keeps a Goose row whose timestamp is outside Date's range, at a fallback time", () => {
    const entries = gooseRowsToLogEntries([epoch, outsideDateRange, epoch + 1].map((at, i) => ({
      role: "user", created_timestamp: at, content_json: JSON.stringify([text(["before", "kept", "after"][i])]),
    })));
    expect(userMessages(entries).sort()).toEqual(["after", "before", "kept"]);
  });

  // `{"toString": null}` is valid JSON, and String() or arithmetic on it throws.
  const unprintable = { toString: null };

  it.each([
    { name: "Factory", parse: factoryLinesToLogEntries },
    { name: "OpenClaw", parse: openclawLinesToLogEntries },
  ])("$name keeps a message whose id, parent id or tool name is not text", ({ parse }) => {
    const entries = parse([
      { type: "message", timestamp, id: unprintable, parentId: unprintable, message: { role: "user", content: "kept" } },
      { type: "message", timestamp, message: { role: "assistant", content: [
        { type: "tool_use", name: unprintable, input: {} }, { type: "toolCall", name: unprintable, arguments: {} },
      ] } },
    ]);
    expect(userMessages(entries)).toEqual(["kept"]);
    expect(entries.find((entry) => entry.type === "assistant")?.message.content).toMatchObject([{ name: "tool" }]);
  });

  it("keeps a Devin message whose message_id is not text", () => {
    const entries = devinRowsToLogEntries([{ role: "user", _created_at: epoch, message_id: unprintable, content: "kept" }]);
    expect(userMessages(entries)).toEqual(["kept"]);
  });

  it("keeps a Codex command result whose duration is not a number", async () => {
    const { entries } = await parseCodexLog(jsonl(
      { type: "response_item", timestamp, payload: { type: "function_call", name: "shell", call_id: "c", arguments: "{}" } },
      { type: "event_msg", timestamp, payload: { type: "exec_command_end", call_id: "c", aggregated_output: "out",
        duration: { secs: unprintable, nanos: unprintable } } },
    ));
    expect(entries).toMatchObject([{ type: "assistant", message: { content: [{ result: { content: "out", durationMs: 0 } }] } }]);
  });
});
