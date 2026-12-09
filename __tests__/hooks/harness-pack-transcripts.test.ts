// @vitest-environment node
//
// Harness pack transcripts (phases 2 and 3): reading them, collecting them
// into the SDK spool, auditing them, and showing them in the dashboard. HOME,
// the failproofai home, the harness records and the spool all point into a
// temp dir: these tests write real files.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "fp-harness-transcripts-"));
const home = join(scratch, "home");
mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.FAILPROOFAI_HOME = join(scratch, "fp");
process.env.FAILPROOFAI_HARNESS_DIR = join(scratch, "harnesses");
process.env.FAILPROOFAI_HARNESS_SPOOL_DIR = join(scratch, "spool");

import { parseHarnessManifest } from "../../src/hooks/harness-pack/manifest";
import {
  collectHarnessTranscripts,
  ingestTimestamp,
  listTranscriptFiles,
  readClaudeJsonlLine,
  readTranscriptRecords,
  recordsToClaudeJsonl,
  recordsToToolEvents,
  sessionIdFromPath,
} from "../../src/hooks/harness-pack/transcripts";
import { recordInstalledHarness } from "../../src/hooks/harness-pack/store";
import { resetHarnessAdapterCacheForTest } from "../../src/hooks/harness-pack/runtime";
import { listHarnessPackTranscripts, streamHarnessPackEvents } from "../../src/audit/cli-adapters/harness-packs";
import { getHarnessPackProjects, getHarnessPackSessionLog } from "../../lib/harness-pack-sessions";

const ADAL = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/harness-pack/adal.harness.json"), "utf8")) as Record<string, unknown>;

/** A pack like AdaL that also keeps Claude-shaped transcripts under ~/.adal/sessions. */
const WITH_TRANSCRIPTS = { ...ADAL, transcripts: { roots: ["~/.adal/sessions"], match: ".jsonl", format: "claude-jsonl" } };

const harnessDir = process.env.FAILPROOFAI_HARNESS_DIR!;
const spoolDir = process.env.FAILPROOFAI_HARNESS_SPOOL_DIR!;
const sessionsDir = join(home, ".adal", "sessions");

function install(manifest: Record<string, unknown>, adapter?: string): void {
  let digest: string | undefined;
  if (adapter) {
    digest = createHash("sha256").update(adapter).digest("hex");
    mkdirSync(join(harnessDir, "adapters"), { recursive: true });
    writeFileSync(join(harnessDir, "adapters", `${digest}.mjs`), adapter);
  }
  recordInstalledHarness({
    id: manifest.id as string,
    version: "abc123def456",
    source: "FailproofAI/harnesses",
    manifest: manifest as never,
    installedAt: "2026-12-09T00:00:00.000Z",
    hooks: [],
    ...(digest ? { adapter: { digest } } : {}),
  });
}

const line = (o: Record<string, unknown>) => JSON.stringify(o) + "\n";
const userLine = (text: string, ts = "2026-12-09T10:00:00.000Z") =>
  line({ type: "user", timestamp: ts, sessionId: "s-1", cwd: "/work/app", message: { role: "user", content: text } });
const toolUseLine = (id: string, name: string, input: Record<string, unknown>, ts = "2026-12-09T10:00:01.000Z") =>
  line({ type: "assistant", timestamp: ts, sessionId: "s-1", cwd: "/work/app", message: { role: "assistant", model: "m-1", content: [{ type: "text", text: "on it" }, { type: "tool_use", id, name, input }] } });
const toolResultLine = (id: string, text: string, ts = "2026-12-09T10:00:02.000Z") =>
  line({ type: "user", timestamp: ts, sessionId: "s-1", cwd: "/work/app", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] } });

function spoolEvents(): Array<Record<string, unknown>> {
  let names: string[] = [];
  try {
    names = readdirSync(spoolDir).filter((n) => n.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
  return names.flatMap((n) => readFileSync(join(spoolDir, n), "utf8").trim().split("\n").map((l) => JSON.parse(l)));
}

beforeEach(() => {
  rmSync(harnessDir, { recursive: true, force: true });
  rmSync(spoolDir, { recursive: true, force: true });
  rmSync(join(home, ".adal"), { recursive: true, force: true });
  mkdirSync(sessionsDir, { recursive: true });
  resetHarnessAdapterCacheForTest();
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("the transcripts contract", () => {
  it("validates a transcripts block, refusing roots outside the home", () => {
    expect(parseHarnessManifest(WITH_TRANSCRIPTS).transcripts).toEqual({ roots: ["~/.adal/sessions"], match: ".jsonl", format: "claude-jsonl" });
    expect(() => parseHarnessManifest({ ...ADAL, transcripts: { roots: ["/etc"], match: ".jsonl", format: "claude-jsonl" } })).toThrow(/start with ~\//);
    expect(() => parseHarnessManifest({ ...ADAL, transcripts: { roots: ["~/../x"], match: ".jsonl", format: "claude-jsonl" } })).toThrow();
    expect(() => parseHarnessManifest({ ...ADAL, transcripts: { roots: ["~/x"], match: "*.jsonl", format: "claude-jsonl" } })).toThrow(/match/);
    expect(() => parseHarnessManifest({ ...ADAL, transcripts: { roots: ["~/x"], match: ".jsonl", format: "xml" } })).toThrow(/format/);
  });

  it("names a session from the file, or from its directory when the file name is the whole ending", () => {
    expect(sessionIdFromPath("/a/b/abc-123.jsonl", ".jsonl")).toBe("abc-123");
    expect(sessionIdFromPath("/a/sess-9/transcript.jsonl", "transcript.jsonl")).toBe("sess-9");
  });

  it("reads Claude-shaped lines into records", () => {
    expect(readClaudeJsonlLine(toolUseLine("t1", "read_file", { file_path: ".env" }).trim())).toEqual([
      { kind: "session", sessionId: "s-1", cwd: "/work/app", timestamp: "2026-12-09T10:00:01.000Z" },
      { kind: "assistant", timestamp: "2026-12-09T10:00:01.000Z", text: "on it", model: "m-1" },
      { kind: "tool_use", timestamp: "2026-12-09T10:00:01.000Z", id: "t1", name: "read_file", input: { file_path: ".env" } },
    ]);
    expect(readClaudeJsonlLine("not json")).toEqual([]);
  });

  it("formats timestamps the way ingest requires", () => {
    expect(ingestTimestamp("2026-12-09T10:00:01.123Z", 0)).toBe("2026-12-09T10:00:01.123000Z");
    expect(ingestTimestamp("garbage", Date.UTC(2026, 0, 1))).toBe("2026-01-01T00:00:00.000000Z");
  });
});

describe("audit and dashboard views", () => {
  it("canonicalizes a transcript's tool calls the way the hook path does, with results attached", () => {
    const manifest = parseHarnessManifest(WITH_TRANSCRIPTS);
    const path = join(sessionsDir, "s-1.jsonl");
    writeFileSync(path, userLine("hi") + toolUseLine("t1", "create_file", { file_path: "a.txt", new_string: "x" }) + toolResultLine("t1", "done"));
    const records = readTranscriptRecords(manifest, null, { path, sessionId: "s-1" });
    expect(recordsToToolEvents(manifest, { path, sessionId: "s-1" }, records)).toEqual([
      expect.objectContaining({ cli: "adal", cwd: "/work/app", toolName: "Write", rawToolName: "create_file", toolInput: { file_path: "a.txt", content: "x" }, toolResultText: "done" }),
    ]);
    const jsonl = recordsToClaudeJsonl(manifest, "s-1", records);
    expect(jsonl).toContain('"name":"Write"');
    expect(jsonl).toContain('"tool_use_id":"t1"');
  });

  it("lists and streams pack transcripts for the audit", async () => {
    install(WITH_TRANSCRIPTS);
    writeFileSync(join(sessionsDir, "s-1.jsonl"), toolUseLine("t1", "read_file", { file_path: "/work/app/.env" }));
    const metas = await listHarnessPackTranscripts();
    expect(metas).toEqual([expect.objectContaining({ cli: "adal", sessionId: "s-1", projectName: "-work-app" })]);
    const events = await streamHarnessPackEvents(metas[0]);
    expect(events[0]).toMatchObject({ cli: "adal", toolName: "Read", toolInput: { file_path: "/work/app/.env" } });
    expect(await listHarnessPackTranscripts({ sinceMs: Date.now() + 60_000 })).toEqual([]);
  });

  it("contributes nothing for a pack with no transcripts (AdaL today)", async () => {
    install(ADAL);
    writeFileSync(join(sessionsDir, "s-1.jsonl"), toolUseLine("t1", "read_file", {}));
    expect(await listHarnessPackTranscripts()).toEqual([]);
    expect(listTranscriptFiles(parseHarnessManifest(ADAL))).toEqual([]);
  });

  it("shows pack sessions as dashboard projects and renders a session log", async () => {
    install(WITH_TRANSCRIPTS);
    writeFileSync(join(sessionsDir, "s-1.jsonl"), userLine("hi") + toolUseLine("t1", "bash", { command: "ls" }) + toolResultLine("t1", "a.txt"));
    const projects = await getHarnessPackProjects();
    expect(projects).toEqual([expect.objectContaining({ name: "-work-app", path: "/work/app", cli: ["adal"] })]);
    const log = await getHarnessPackSessionLog("s-1");
    expect(log).toMatchObject({ harness: "adal", displayName: "AdaL", cwd: "/work/app" });
    expect(JSON.stringify(log!.entries)).toContain("Bash");
  });
});

describe("the collector", () => {
  it("publishes new lines as SDK events once, and only the new ones after", async () => {
    install(WITH_TRANSCRIPTS);
    const path = join(sessionsDir, "s-1.jsonl");
    writeFileSync(path, userLine("hi") + toolUseLine("t1", "read_file", { file_path: ".env" }));
    const first = await collectHarnessTranscripts();
    expect(first).toMatchObject({ harnesses: 1, files: 1 });
    const events = spoolEvents();
    expect(events.map((e) => e.type)).toEqual(["agent_start", "model_request", "model_response", "tool_use"]);
    expect(events.every((e) => e.agent_id === "adal" && e.session_id === "s-1")).toBe(true);
    expect(events[3]).toMatchObject({ tool_name: "Read", tool_call_id: "t1", input: { file_path: ".env" } });
    expect(String(events[0].timestamp)).toMatch(/\.\d{6}Z$/);

    expect((await collectHarnessTranscripts()).events).toBe(0);
    expect(spoolEvents()).toHaveLength(4);

    // A result in a later pass is still named after its call.
    appendFileSync(path, toolResultLine("t1", "SECRET=1"));
    await collectHarnessTranscripts();
    const after = spoolEvents();
    expect(after).toHaveLength(5);
    expect(after[4]).toMatchObject({ type: "tool_result", tool_name: "Read", tool_call_id: "t1", output: "SECRET=1" });
  });

  it("never publishes half a line, and picks it up once it is whole", async () => {
    install(WITH_TRANSCRIPTS);
    const path = join(sessionsDir, "s-1.jsonl");
    const whole = userLine("hi");
    writeFileSync(path, whole.slice(0, 20));
    await collectHarnessTranscripts();
    expect(spoolEvents()).toHaveLength(0);
    writeFileSync(path, whole);
    await collectHarnessTranscripts();
    expect(spoolEvents().map((e) => e.type)).toEqual(["agent_start", "model_request"]);
  });

  it("reads a truncated (rewritten) transcript again from the start", async () => {
    install(WITH_TRANSCRIPTS);
    const path = join(sessionsDir, "s-1.jsonl");
    writeFileSync(path, userLine("one") + userLine("two"));
    await collectHarnessTranscripts();
    writeFileSync(path, userLine("three"));
    await collectHarnessTranscripts();
    const requests = spoolEvents().filter((e) => e.type === "model_request").map((e) => (e.messages as Array<{ content: string }>)[0].content);
    expect(requests).toEqual(["one", "two", "three"]);
  });

  it("reads an adapter-format pack through its transcript() function", async () => {
    const adapter = [
      "export default {",
      "  transcript(line, ctx) {",
      "    const o = JSON.parse(line);",
      "    if (o.t !== 'call') return [];",
      "    return [{ kind: 'session', cwd: o.dir }, { kind: 'tool_use', timestamp: o.at, id: o.id, name: o.tool, input: o.args }];",
      "  },",
      "};",
    ].join("\n");
    install({ ...ADAL, transcripts: { roots: ["~/.adal/sessions"], match: ".log", format: "adapter" } }, adapter);
    writeFileSync(join(sessionsDir, "x-7.log"), JSON.stringify({ t: "call", at: "2026-12-09T10:00:00Z", id: "c1", tool: "bash", args: { command: "ls" }, dir: "/w" }) + "\n");
    await collectHarnessTranscripts();
    expect(spoolEvents().filter((e) => e.type === "tool_use")).toEqual([expect.objectContaining({ tool_name: "Bash", session_id: "x-7" })]);
  });

  it("does nothing when no pack declares transcripts", async () => {
    install(ADAL);
    expect(await collectHarnessTranscripts()).toEqual({ harnesses: 0, files: 0, events: 0 });
    expect(spoolEvents()).toEqual([]);
  });
});
