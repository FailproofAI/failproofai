// @vitest-environment node
/**
 * Self Reports: the CLI side of the shared golden files in
 * test-fixtures/self-report/. The Rust daemon (crates/fpai-collect) and the
 * TypeScript SDK (sdk/typescript) are tested against the same files, so the
 * tool description, input schema, default categories, recognised tool names,
 * server-recorded integrations and the `self_report` event's fields cannot
 * drift apart between them. Change a golden file only together with every
 * implementation.
 */
import { INTEGRATION_TYPES } from "../../src/hooks/types";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import {
  SELF_REPORT_ARG_ALIASES,
  SELF_REPORT_CATEGORY_RULES,
  SELF_REPORT_DEFAULT_CATEGORIES,
  SELF_REPORT_FALLBACK_CATEGORY,
  resolveSelfReportCategory,
  SELF_REPORT_SERVER_RECORDS,
  selfReportArgs,
  selfReportClip,
  selfReportCutDetail,
  SELF_REPORT_DETAIL_CUT_MARKER,
  describeSelfReportTool,
  isSelfReportCursorCall,
  isSelfReportToolName,
  isAnySelfReportToolName,
  selfReportToolSpellings,
  selfReportInputSchema,
  selfReportInstructions,
} from "../../src/hooks/self-report";
import { writeSelfReportEvent } from "../../src/hooks/self-report-mcp";

const ROOT = resolve(__dirname, "..", "..");
const GOLDEN = join(ROOT, "test-fixtures", "self-report");
const golden = (name: string) => readFileSync(join(GOLDEN, name), "utf8");
const lines = (name: string) => golden(name).split("\n").filter((l) => l !== "");

describe("Self Reports golden files (CLI)", () => {
  it("builds the description byte for byte", () => {
    expect(describeSelfReportTool(SELF_REPORT_DEFAULT_CATEGORIES, null)).toBe(golden("description.golden.txt"));
    expect(
      describeSelfReportTool(SELF_REPORT_DEFAULT_CATEGORIES, "Report a missing repository as missing_context."),
    ).toBe(golden("description-guidance.golden.txt"));
  });

  it("builds the MCP server instructions byte for byte", () => {
    expect(selfReportInstructions(SELF_REPORT_DEFAULT_CATEGORIES, null)).toBe(golden("instructions.golden.txt"));
    expect(
      selfReportInstructions(SELF_REPORT_DEFAULT_CATEGORIES, "Report a missing repository as missing_context."),
    ).toBe(golden("instructions-guidance.golden.txt"));
    expect(golden("instructions.golden.txt").length).toBeLessThan(600);
  });

  it("cuts text in code points, as the shared truncation cases say", () => {
    const fixture = JSON.parse(golden("truncation.golden.json")) as {
      max: number;
      cases: { pad_char: string; pad: number; tail: string; expected_tail: string }[];
    };
    for (const c of fixture.cases) {
      const input = c.pad_char.repeat(c.pad) + c.tail;
      const want = c.pad_char.repeat(c.pad) + c.expected_tail;
      const label = `${c.pad} x ${JSON.stringify(c.pad_char)} + ${JSON.stringify(c.tail)}`;
      expect(selfReportClip(input, fixture.max), label).toBe(want);
    }
    // A lone surrogate (which no golden JSON can carry) becomes U+FFFD, never an unpaired escape.
    expect(selfReportClip("a\ud83d")).toBe("a\ufffd");
    expect(selfReportClip("\ude00b")).toBe("\ufffdb");
    expect(JSON.stringify(selfReportArgs({ detail: "x\ud83d" }))).not.toMatch(/\\ud83d/);
  });

  // Round 3: a credential running past the 2000 cut was kept as a fragment no
  // scrubber recognised, and uploaded raw. The detail cut never leaves part of
  // a token at the end, the same way in every implementation.
  it("cuts a report's detail without leaving part of a token, as the shared detail_cut cases say", () => {
    const fixture = JSON.parse(golden("truncation.golden.json")) as {
      max: number;
      detail_cut: { marker: string; whitespace: string; cases: { name: string; input: [string, number][]; expected: [string, number][] }[] };
    };
    const join = (parts: [string, number][]) => parts.map(([t, n]) => t.repeat(n)).join("");
    expect(SELF_REPORT_DETAIL_CUT_MARKER).toBe(fixture.detail_cut.marker);
    expect(fixture.detail_cut.cases.length).toBeGreaterThan(5);
    for (const c of fixture.detail_cut.cases) {
      const input = join(c.input);
      const want = join(c.expected);
      expect(selfReportCutDetail(input, fixture.max), c.name).toBe(want);
      expect(selfReportArgs({ category: "looping", detail: input }).detail, c.name).toBe(want);
    }
    // Every whitespace character in the list splits a token; nothing else does.
    for (const ws of fixture.detail_cut.whitespace) {
      expect(selfReportCutDetail(`ok${ws}${"t".repeat(2100)}`, fixture.max), JSON.stringify(ws)).toBe("ok");
    }
    expect(selfReportCutDetail(`ok\u00a0${"t".repeat(2100)}`, fixture.max)).toBe(SELF_REPORT_DETAIL_CUT_MARKER);
  });

  it("resolves a report's category by the shared rules and runs every shared case", () => {
    const fixture = JSON.parse(golden("category-inference.json")) as {
      rules: { category: string; keywords: string[] }[];
      fallback: string;
      cases: { name: string; categories?: string[]; args: Record<string, unknown>; category: string; inferred: boolean }[];
    };
    expect(SELF_REPORT_CATEGORY_RULES).toEqual(fixture.rules);
    expect(SELF_REPORT_FALLBACK_CATEGORY).toBe(fixture.fallback);
    const defaults = SELF_REPORT_DEFAULT_CATEGORIES.map((c) => c.name);
    expect(fixture.cases.length).toBeGreaterThan(0);
    for (const c of fixture.cases) {
      const { category, detail } = selfReportArgs(c.args);
      expect(resolveSelfReportCategory(category, detail, c.categories ?? defaults), c.name).toEqual({
        category: c.category,
        inferred: c.inferred,
      });
    }
  });

  it("reads argument aliases from the shared list, for raw and hook-wrapped arguments", () => {
    const fixture = JSON.parse(golden("arg-aliases.json")) as {
      aliases: { category: string[]; detail: string[] };
      cases: { args: Record<string, unknown>; category: string; detail: string }[];
    };
    expect(SELF_REPORT_ARG_ALIASES).toEqual(fixture.aliases);
    for (const c of fixture.cases) {
      const want = { category: c.category, detail: c.detail };
      expect(selfReportArgs(c.args), JSON.stringify(c.args)).toEqual(want);
      expect(selfReportArgs(JSON.stringify(c.args)), JSON.stringify(c.args)).toEqual(want);
      expect(selfReportArgs({ arguments: c.args }), JSON.stringify(c.args)).toEqual(want);
      expect(selfReportArgs({ args: JSON.stringify(c.args) }), JSON.stringify(c.args)).toEqual(want);
    }
  });

  it("builds the input schema byte for byte", () => {
    expect(`${JSON.stringify(selfReportInputSchema(SELF_REPORT_DEFAULT_CATEGORIES))}\n`).toBe(golden("input-schema.golden.json"));
  });

  it("ships the six default categories", () => {
    expect(SELF_REPORT_DEFAULT_CATEGORIES).toEqual(JSON.parse(golden("categories.golden.json")));
  });

  it("recognises every per-agent spelling of the tool, and nothing near it", () => {
    // The golden list is the SDKs' and includes their own `failproofai_report`,
    // which the hook path must never match: it is also OpenCode's name for
    // tool `report` on a server called `failproofai`.
    // The hook takes each agent's own spellings only (review #1105), a subset
    // of the SDKs' golden list.
    const golden = new Set(lines("tool-names.golden.txt"));
    for (const cli of INTEGRATION_TYPES) {
      for (const name of selfReportToolSpellings(cli)) {
        expect(golden.has(name), name).toBe(true);
        expect(isSelfReportToolName(name, cli), `${cli} ${name}`).toBe(true);
        expect(isSelfReportToolName(name.toUpperCase(), cli), `${cli} ${name}`).toBe(true);
      }
    }
    expect(isAnySelfReportToolName("failproofai_report")).toBe(false);
    // The Cloud gateway's server is `failproofai`; its tools are never ours.
    const gateway = ["mcp__failproofai__report", "failproofai__report", "failproofai___report", "mcp_failproofai_report", "failproofai-report", "failproofai/report"];
    for (const name of ["report", "MCP:report", "mcp__other__report", "failproofai_report_x", "xfailproofai_local__report", "failproofai", "failproofai_local", ...gateway]) {
      expect(isAnySelfReportToolName(name), name).toBe(false);
    }
  });

  it("recognises Cursor's MCP hook only with the failproofai_local server name", () => {
    expect(isSelfReportCursorCall({ tool_name: "report", mcp_server_name: "failproofai" })).toBe(false);
    expect(isSelfReportCursorCall({ tool_name: "report", mcp_server_name: "failproofai_local" })).toBe(true);
    expect(isSelfReportCursorCall({ tool_name: "MCP:report", mcp_server_name: "failproofai_local" })).toBe(true);
    expect(isSelfReportCursorCall({ tool_name: "report", mcp_server_name: "linear" })).toBe(false);
    expect(isSelfReportCursorCall({ tool_name: "report" })).toBe(false);
    expect(isSelfReportCursorCall({ tool_name: "MCP:report" })).toBe(false);
    expect(isSelfReportCursorCall({ tool_name: "search", mcp_server_name: "failproofai_local" })).toBe(false);
  });

  it("keeps the TypeScript SDK's tool-name list equal to the golden list", () => {
    const src = readFileSync(join(ROOT, "sdk", "typescript", "src", "self-report-spec.ts"), "utf8");
    const block = src.match(/SELF_REPORT_TOOL_SPELLINGS[^=]*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/);
    expect(block, "SELF_REPORT_TOOL_SPELLINGS in the SDK").not.toBeNull();
    const names = [...block![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(names).toEqual(lines("tool-names.golden.txt"));
  });

  it("lists the same server-recorded integrations as the Rust daemon", () => {
    expect([...SELF_REPORT_SERVER_RECORDS]).toEqual(lines("server-records.golden.txt"));
    const rs = readFileSync(join(ROOT, "crates", "fpai-collect", "src", "self_report.rs"), "utf8");
    const block = rs.match(/pub const SERVER_RECORDS: &\[&str\] = &\[([\s\S]*?)\];/);
    expect(block, "SERVER_RECORDS in self_report.rs").not.toBeNull();
    expect([...block![1].matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([...SELF_REPORT_SERVER_RECORDS]);
    for (const hooked of ["claude", "codex"]) expect(SELF_REPORT_SERVER_RECORDS).not.toContain(hooked);
  });

  describe("the stdio server's fallback event", () => {
    let home: string;
    let saved: string | undefined;
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), "fpai-sr-golden-"));
      saved = process.env.FAILPROOFAI_HOME;
      process.env.FAILPROOFAI_HOME = home;
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.FAILPROOFAI_HOME;
      else process.env.FAILPROOFAI_HOME = saved;
      rmSync(home, { recursive: true, force: true });
    });

    it("writes the golden fields in wire order", async () => {
      const spec = JSON.parse(golden("event-fields.golden.json")) as { order: string[]; fallbackExtras: string[]; identityExtras: string[] };
      writeFileSync(join(home, "config.json"), JSON.stringify({ collector: { machine_id: "m-123" } }));
      const { path, event } = await writeSelfReportEvent({
        integration: "hermes",
        category: "looping",
        detail: "Same step again.",
        cwd: home,
        now: Date.parse("2026-11-25T10:00:00Z"),
      });
      const want = [...spec.order, ...spec.fallbackExtras, ...spec.identityExtras];
      expect(Object.keys(event)).toEqual(want);
      expect(Object.keys(JSON.parse(readFileSync(path, "utf8").trim()))).toEqual(want);
    });

    it("carries the machine id and OS user the daemon stamps on every other event", async () => {
      // A report goes into the SDK spool, which is uploaded as written: without
      // these it reached Cloud with neither, and a view by machine left it out.
      const report = () =>
        writeSelfReportEvent({ integration: "hermes", category: "looping", detail: "d", cwd: home, now: Date.parse("2026-11-25T10:00:00Z") });
      const bare = (await report()).event;
      expect(bare.machine_id).toBeUndefined();
      expect(bare.user).toBe(userInfo().username);

      writeFileSync(join(home, "config.json"), JSON.stringify({ collector: { machine_id: "m-123" } }));
      expect((await report()).event.machine_id).toBe("m-123");
    });

    it("writes a detail cut at a surrogate boundary as valid UTF-8, with no lone surrogate", async () => {
      const { path, event } = await writeSelfReportEvent({
        integration: "hermes",
        category: "looping",
        detail: `${"a".repeat(1999)}\u{1F600} tail \ud83d`,
        cwd: home,
        now: Date.parse("2026-11-25T10:00:00Z"),
      });
      expect(event.detail).toBe(`${"a".repeat(1999)}\u{1F600}`);
      expect(readFileSync(path, "utf8")).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
    });
  });
});
