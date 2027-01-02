import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "audit-cwd-"));
const repos = [
  { id: "11111111-1111-1111-1111-111111111111", cwd: "/src/app-web" },
  { id: "22222222-2222-2222-2222-222222222222", cwd: "/src/app/web" },
];

function write(dir: string, name: string, content: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), content);
}

beforeAll(() => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("FAILPROOFAI_HOME", join(home, "fp"));
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  vi.stubEnv("COPILOT_HOME", join(home, "copilot"));
  vi.stubEnv("CURSOR_HOME", join(home, "cursor"));
  vi.stubEnv("PI_SESSIONS_DIR", join(home, "pi"));
  for (const { id, cwd } of repos) {
    const timestamp = "2026-05-01T00:00:00Z";
    const meta = { timestamp, type: "session_meta", payload: { id, cwd } };
    const call = {
      timestamp, type: "response_item",
      payload: { type: "function_call", name: "exec_command", call_id: id,
        arguments: JSON.stringify({ cmd: `cd ${cwd} && pwd` }) },
    };
    write(join(home, ".codex/sessions/2026/05/01"), `rollout-${id}.jsonl`,
      `${JSON.stringify(meta)}\n${JSON.stringify(call)}\n`);
    const copilot = join(home, "copilot/session-state", id);
    write(copilot, "workspace.yaml", `cwd: ${cwd}\n`);
    write(copilot, "events.jsonl", "{}\n");
    const cursor = join(home, "cursor/agent-sessions", id);
    write(cursor, "meta.json", JSON.stringify({ cwd }));
    write(cursor, "events.jsonl", "{}\n");
    write(join(home, "pi/--src-app-web--"), `2026-05-01T00-00-00Z_${id}.jsonl`,
      JSON.stringify({ type: "session", id, cwd }));
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe.each(["codex", "copilot", "cursor", "pi"] as const)("%s projects sharing a URL slug", (cli) => {
  it("visits each transcript once, without round-tripping through the slug", async () => {
    const { getAdapter } = await import("@/src/audit/cli-adapters");
    const all = await getAdapter(cli).listTranscripts({});
    expect(all.map((t) => t.sessionId).sort()).toEqual(repos.map((r) => r.id));
  });

  it("keeps each exact cwd independently selectable", async () => {
    const { getAdapter } = await import("@/src/audit/cli-adapters");
    for (const { cwd, id } of repos) {
      const selected = await getAdapter(cli).listTranscripts({ projects: [cwd] });
      expect(selected.map((t) => t.sessionId)).toEqual([id]);
      expect(selected[0].projectName).toBe("-src-app-web");
      expect(await getAdapter(cli).listTranscripts({
        projects: [cwd], sinceMs: selected[0].mtimeMs + 1,
      })).toEqual([]);
    }
  });
});

it("counts hits and affected projects separately for the two repositories", async () => {
  const { runAudit } = await import("@/src/audit");
  const result = await runAudit({ clis: ["codex"], noCache: true, noReport: true });
  expect(result.eventsScanned).toBe(2);
  expect(result.totals.projectsWithHits).toBe(2);
  expect(result.results.find((r) => r.name === "redundant-cd-cwd")).toMatchObject({ hits: 2, projects: 2 });
});

it("keeps the original project paths on cold and cached scans of tool-free logs", async () => {
  const { runAudit } = await import("@/src/audit");
  for (let pass = 0; pass < 2; pass++) {
    const result = await runAudit({ clis: ["cursor"], noReport: true });
    expect(result.projectsScanned).toEqual(repos.map((r) => r.cwd));
  }
});

it("does not split a worktree when another agent also ran in a subdirectory", async () => {
  const { runAudit } = await import("@/src/audit");
  const { getAdapter } = await import("@/src/audit/cli-adapters");
  const adapter = getAdapter("opencode");
  const list = vi.spyOn(adapter, "listTranscripts").mockResolvedValue([
    { cli: "opencode", projectName: "-src-app-web", sessionId: "ses_A",
      transcriptPath: "opencode://ses_A", mtimeMs: 1, sizeBytes: 0 },
  ]);
  const cwd = "/src/app-web/subdir";
  const stream = vi.spyOn(adapter, "streamEvents").mockImplementation(async (meta) => [{
    ...meta, cwd, timestamp: "2026-05-01T00:00:00Z",
    toolName: "Bash", rawToolName: "bash", toolInput: { command: `cd ${cwd} && pwd` },
  }]);
  try {
    const result = await runAudit({
      clis: ["codex", "opencode"], projects: ["/src/app-web"], noCache: true, noReport: true,
    });
    expect(result.totals.projectsWithHits).toBe(1);
    expect(result.results.find((r) => r.name === "redundant-cd-cwd")).toMatchObject({ hits: 2, projects: 1 });
  } finally {
    list.mockRestore();
    stream.mockRestore();
  }
});
