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
    { name: "Goose", parse: (rows: DatedRow[]) => gooseRowsToLogEntries(
      rows.map(([at, value]) => ({ role: "user", created_timestamp: at, content_json: JSON.stringify([text(value)]) })),
    ) },
  ];

  it.each(datedParsers)("$name keeps valid messages around a timestamp outside Date's range", ({ parse }) => {
    const rows: DatedRow[] = [
      [epoch, "before"], [outsideDateRange, "invalid"], [epoch + 1, "after"],
    ];
    expect(userMessages(parse(rows))).toEqual(["before", "after"]);
  });
});
