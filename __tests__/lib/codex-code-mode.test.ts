// @vitest-environment node
import { describe, it, expect } from "vitest";
import { extractCodeModeCalls, patchedFiles } from "@/lib/codex-code-mode";

describe("lib/codex-code-mode: extractCodeModeCalls", () => {
  it("reads an exec_command call with unquoted and quoted keys, as Codex 0.172 writes it", () => {
    const code =
      'const r = await tools.exec_command({cmd:"pwd && rg --files -g \'AGENTS.md\'","workdir":"/home/u/proj","yield_time_ms":10000,"max_output_tokens":2000}); text(r.output);\n';
    expect(extractCodeModeCalls(code)).toEqual([
      {
        name: "exec_command",
        arg: { cmd: "pwd && rg --files -g 'AGENTS.md'", workdir: "/home/u/proj", yield_time_ms: 10000, max_output_tokens: 2000 },
        partial: false,
      },
    ]);
  });

  it("decodes escapes in the command", () => {
    const [call] = extractCodeModeCalls('tools.exec_command({cmd:"echo \\"a\\tb\\"\\nls \\u0041"})');
    expect(call.arg).toEqual({ cmd: 'echo "a\tb"\nls A' });
  });

  it("reads write_stdin's session id and typed characters", () => {
    const [call] = extractCodeModeCalls('const r = await tools.write_stdin({session_id:92857,chars:"rm -rf x\\n",yield_time_ms:1000});');
    expect(call).toEqual({ name: "write_stdin", arg: { session_id: 92857, chars: "rm -rf x\n", yield_time_ms: 1000 }, partial: false });
  });

  it("returns every call site in source order", () => {
    const code = [
      'const a = await tools.exec_command({cmd:"git status"});',
      'const b = await tools.exec_command({cmd:"git diff --stat", workdir:"/w"});',
      'await tools.update_plan({plan:[{step:"x",status:"done"}]});',
    ].join("\n");
    expect(extractCodeModeCalls(code).map((c) => [c.name, c.arg])).toEqual([
      ["exec_command", { cmd: "git status" }],
      ["exec_command", { cmd: "git diff --stat", workdir: "/w" }],
      ["update_plan", { plan: [{ step: "x", status: "done" }] }],
    ]);
  });

  it("leaves a command built from a variable unread, and says so", () => {
    const code = 'const jobs = [{cmd:"cargo test"}];\nfor (const j of jobs) { await tools.exec_command({cmd: j.cmd, workdir: "/w"}); }';
    expect(extractCodeModeCalls(code)).toEqual([{ name: "exec_command", arg: { workdir: "/w" }, partial: true }]);
  });

  it("treats shorthand, spread and computed keys as unread", () => {
    expect(extractCodeModeCalls("tools.exec_command({cmd})")[0]).toEqual({ name: "exec_command", arg: {}, partial: true });
    expect(extractCodeModeCalls('tools.exec_command({...opts, workdir:"/w"})')[0]).toEqual({ name: "exec_command", arg: { workdir: "/w" }, partial: true });
    expect(extractCodeModeCalls('tools.exec_command({[k]:"ls"})')[0]).toEqual({ name: "exec_command", arg: {}, partial: true });
    expect(extractCodeModeCalls("tools.exec_command(opts)")[0]).toEqual({ name: "exec_command", arg: undefined, partial: true });
  });

  it("keeps a template literal's text, substitutions as written", () => {
    const code = "tools.apply_patch(`*** Begin Patch\\n*** Add File: ${root}/a.txt\\n+hi\\n*** End Patch`)";
    expect(extractCodeModeCalls(code)).toEqual([
      { name: "apply_patch", arg: "*** Begin Patch\n*** Add File: ${root}/a.txt\n+hi\n*** End Patch", partial: true },
    ]);
  });

  it("finds a call made inside a template substitution", () => {
    const calls = extractCodeModeCalls('text(`out: ${(await tools.exec_command({cmd:"date"})).output}`)');
    expect(calls).toEqual([{ name: "exec_command", arg: { cmd: "date" }, partial: false }]);
  });

  it("never reads text inside a string, a comment or a regex as a call", () => {
    const code = [
      'const note = "tools.exec_command({cmd:\\"rm -rf /\\"})";',
      "// tools.exec_command({cmd:\"rm -rf /\"})",
      "/* tools.exec_command({cmd:\"rm -rf /\"}) */",
      "const re = /tools.exec_command\\(\"/;",
      "const t = `tools.exec_command({cmd:\"x\"})`;",
      "const hits = ALL_TOOLS.filter(x => /exec_command|get_goal/.test(x.name));",
      'await tools.exec_command({cmd:"ls"});',
    ].join("\n");
    expect(extractCodeModeCalls(code)).toEqual([{ name: "exec_command", arg: { cmd: "ls" }, partial: false }]);
  });

  it("does not take x.tools.y() or mytools.y() for a tool call", () => {
    expect(extractCodeModeCalls('ctx.tools.exec_command({cmd:"a"}); mytools.exec_command({cmd:"b"});')).toEqual([]);
  });

  it("returns nothing for a snippet that calls no tool", () => {
    expect(extractCodeModeCalls("const hits = ALL_TOOLS.filter(x => /search/i.test(x.name)); text(hits);")).toEqual([]);
  });

  it("survives truncated and malformed input", () => {
    for (const code of ['tools.exec_command({cmd:"unterminated', "tools.exec_command({cmd:", "tools.exec_command(", "`${", "/*", '"', "tools."]) {
      expect(() => extractCodeModeCalls(code)).not.toThrow();
    }
    expect(extractCodeModeCalls('tools.exec_command({cmd:"unterminated')).toEqual([
      { name: "exec_command", arg: undefined, partial: true },
    ]);
  });

  it("stays linear on a large snippet", () => {
    const code = 'await tools.exec_command({cmd:"' + "a".repeat(500_000) + '"});' + ' "x"'.repeat(50_000) + " `${".repeat(5_000);
    const t = performance.now();
    const calls = extractCodeModeCalls(code);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(calls).toHaveLength(1);
  });
});

describe("lib/codex-code-mode: patchedFiles", () => {
  it("lists every Add/Update/Delete target in order", () => {
    const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: /abs/b.md\n+hi\n*** Delete File: c.txt\n*** End Patch";
    expect(patchedFiles(patch)).toEqual(["src/a.ts", "/abs/b.md", "c.txt"]);
  });

  it("returns an empty list for text that is not a patch", () => {
    expect(patchedFiles("hello")).toEqual([]);
  });
});
