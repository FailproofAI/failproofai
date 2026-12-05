// @vitest-environment node
//
// Every reader below used to open an agent-controlled path with a plain read,
// so a FIFO there blocked it forever (and a few of them held one of libuv's
// four threadpool threads, or the event loop itself). Each test runs the
// reader in a bounded bun child: before the fix the child is killed at the
// timeout and the test fails; after it the reader skips the file.
//
// Some paths are listed with a type check first (`readdir` dirents, a
// `statSync().isFile()`), so a FIFO only reaches the read when it replaces a
// regular file between the listing and the read. Those tests reproduce that
// race deterministically by making the listing report the FIFO as a file.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInChild, REPO_ROOT } from "../helpers/fifo-child";

const mod = (...parts: string[]): string => JSON.stringify(join(REPO_ROOT, ...parts));

/** Child prelude: `readdir` reports a FIFO as the regular file it was when listed. */
const READDIR_RACE = `
  const { mock } = await import("bun:test");
  const fsp = { ...(await import("node:fs/promises")) };
  mock.module("node:fs/promises", () => ({ ...fsp, readdir: async (p, o) => {
    const entries = await fsp.readdir(p, o);
    for (const e of entries) if (typeof e === "object" && e.isFIFO()) e.isFile = () => true;
    return entries;
  } }));`;

/** Child prelude: `statSync` reports a FIFO as the regular file it was when checked. */
const STAT_RACE = `
  const { mock } = await import("bun:test");
  const fs = { ...(await import("node:fs")) };
  mock.module("node:fs", () => ({ ...fs, statSync: (p, o) => {
    const s = fs.statSync(p, o);
    if (s && s.isFIFO()) s.isFile = () => true;
    return s;
  } }));`;

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

describe.skipIf(process.platform === "win32")("readers skip FIFOs in agent folders (bounded child process)", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fp-special-readers-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const fifo = (path: string): string => {
    mkdirSync(dirname(path), { recursive: true });
    execFileSync("mkfifo", [path]);
    return path;
  };
  const run = (body: string, env: Record<string, string> = {}): unknown =>
    runInChild(body, { env: { HOME: home, ...env }, timeout: 10_000 });

  it("Pi project scan: a session file swapped for a FIFO after the listing", () => {
    const root = join(home, "pi");
    write(join(root, "--home-u-a--", `2026-05-01T20-36-22-628Z_${UUID_A}.jsonl`), `{"type":"session","cwd":"/home/u/a"}\n`);
    fifo(join(root, "--home-u-b--", `2026-05-01T20-36-22-628Z_${UUID_B}.jsonl`));
    const out = run(
      `${READDIR_RACE}
       const { getPiProjects } = await import(${mod("lib", "pi-projects.ts")});
       return (await getPiProjects()).map((p) => p.path);`,
      { PI_SESSIONS_DIR: root },
    );
    expect(out).toEqual(["/home/u/a"]);
  }, 20_000);

  it("Codex project scan: a rollout swapped for a FIFO after the listing", () => {
    const day = join(home, ".codex", "sessions", "2026", "11", "30");
    write(join(day, `rollout-2026-11-30T12-00-00-${UUID_A}.jsonl`), `{"type":"session_meta","payload":{"cwd":"/home/u/c"}}\n`);
    fifo(join(day, `rollout-2026-11-30T12-00-01-${UUID_B}.jsonl`));
    const out = run(
      `${READDIR_RACE}
       const { getCodexProjects } = await import(${mod("lib", "codex-projects.ts")});
       return (await getCodexProjects()).map((p) => p.path);`,
    );
    expect(out).toEqual(["/home/u/c"]);
  }, 20_000);

  it("Antigravity project scan and session log: a transcript swapped for a FIFO after the check", () => {
    const brain = join(home, "ag", "brain");
    const rel = join(".system_generated", "logs", "transcript_full.jsonl");
    write(
      join(brain, UUID_A, rel),
      `${JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, tool_calls: [{ name: "run_command", args: { Cwd: "/home/u/g" } }] })}\n`,
    );
    fifo(join(brain, UUID_B, rel));
    const out = run(
      `${STAT_RACE}
       const { getAntigravityProjects } = await import(${mod("lib", "antigravity-projects.ts")});
       const { getAntigravitySessionLog } = await import(${mod("lib", "antigravity-sessions.ts")});
       return [(await getAntigravityProjects()).map((p) => p.path).sort(), await getAntigravitySessionLog(${JSON.stringify(UUID_B)})];`,
      { ANTIGRAVITY_HOME: join(home, "ag") },
    );
    // The unreadable conversation lands in the synthetic bucket, like one with no cwd.
    expect(out).toEqual([["/home/u/g", "antigravity"], null]);
  }, 20_000);

  it("Factory project page and session log: the newest transcript is a FIFO", () => {
    const dir = join(home, "factory", "sessions", "-home-u-f");
    write(join(dir, `${UUID_A}.jsonl`), `{"type":"session_start","cwd":"/home/u/f"}\n`);
    utimesSync(fifo(join(dir, `${UUID_B}.jsonl`)), new Date(), new Date(Date.now() + 60_000));
    const out = run(
      `const { getFactorySessionsByEncodedName } = await import(${mod("lib", "factory-projects.ts")});
       const { getFactorySessionLog } = await import(${mod("lib", "factory-sessions.ts")});
       const page = await getFactorySessionsByEncodedName("-home-u-f");
       return [page.sessions.map((s) => s.sessionId), await getFactorySessionLog(${JSON.stringify(UUID_B)})];`,
      { FACTORY_HOME: join(home, "factory") },
    );
    expect(out).toEqual([[UUID_B, UUID_A], null]);
  }, 20_000);

  it("Copilot session log: a FIFO events.jsonl, and a FIFO workspace.yaml read synchronously", () => {
    const state = join(home, "copilot", "session-state");
    fifo(join(state, UUID_A, "events.jsonl"));
    write(join(state, UUID_B, "events.jsonl"), `{"type":"user.message","timestamp":"2026-11-30T12:00:00Z","data":{"content":"hi"}}\n`);
    fifo(join(state, UUID_B, "workspace.yaml"));
    const out = run(
      `const { getCopilotSessionLog } = await import(${mod("lib", "copilot-sessions.ts")});
       const b = await getCopilotSessionLog(${JSON.stringify(UUID_B)});
       return [await getCopilotSessionLog(${JSON.stringify(UUID_A)}), b !== null, b?.cwd ?? null];`,
      { COPILOT_HOME: join(home, "copilot") },
    );
    expect(out).toEqual([null, true, null]);
  }, 20_000);

  it("Cursor session log: a FIFO transcript", () => {
    fifo(join(home, "cursor", "projects", "w", "agent-transcripts", UUID_A, `${UUID_A}.jsonl`));
    const out = run(
      `const { getCursorSessionLog } = await import(${mod("lib", "cursor-sessions.ts")});
       return await getCursorSessionLog(${JSON.stringify(UUID_A)});`,
      { CURSOR_HOME: join(home, "cursor") },
    );
    expect(out).toBeNull();
  }, 20_000);

  it("Pi session log: a FIFO transcript", () => {
    const root = join(home, "pi");
    fifo(join(root, "--home-u-a--", `2026-05-01T20-36-22-628Z_${UUID_A}.jsonl`));
    const out = run(
      `const { getPiSessionLog } = await import(${mod("lib", "pi-sessions.ts")});
       return await getPiSessionLog(${JSON.stringify(UUID_A)});`,
      { PI_SESSIONS_DIR: root },
    );
    expect(out).toBeNull();
  }, 20_000);

  it("OpenClaw session log: a FIFO transcript", () => {
    fifo(join(home, "openclaw", "agents", "main", "sessions", `${UUID_A}.jsonl`));
    const out = run(
      `const { getOpenClawSessionLog } = await import(${mod("lib", "openclaw-sessions.ts")});
       return await getOpenClawSessionLog(${JSON.stringify(UUID_A)});`,
      { OPENCLAW_HOME: join(home, "openclaw") },
    );
    expect(out).toBeNull();
  }, 20_000);

  it("Codex session log: the cached transcript path is a FIFO", () => {
    const path = fifo(join(home, ".codex", "sessions", "2026", "11", "30", `rollout-2026-11-30T12-00-00-${UUID_A}.jsonl`));
    const out = run(
      `const { mkdirSync, writeFileSync } = await import("node:fs");
       const { dirname } = await import("node:path");
       const { codexSessionPathsFile } = await import(${mod("src", "hooks", "fp-home.ts")});
       mkdirSync(dirname(codexSessionPathsFile()), { recursive: true });
       writeFileSync(codexSessionPathsFile(), JSON.stringify({ ${JSON.stringify(UUID_A)}: ${JSON.stringify(path)} }));
       const { getCodexSessionLog } = await import(${mod("lib", "codex-sessions.ts")});
       return await getCodexSessionLog(${JSON.stringify(UUID_A)});`,
      { FAILPROOFAI_HOME: join(home, ".failproofai") },
    );
    expect(out).toBeNull();
  }, 20_000);

  it("Claude session log: a FIFO transcript reads as missing, and a FIFO subagent is skipped", () => {
    const projects = join(home, ".claude", "projects");
    fifo(join(projects, "-w", `${UUID_A}.jsonl`));
    const at = "2026-11-30T12:00:00Z";
    write(
      join(projects, "-w", `${UUID_B}.jsonl`),
      [
        { type: "user", uuid: "u1", timestamp: at, message: { role: "user", content: "hi" } },
        {
          type: "user",
          uuid: "u2",
          timestamp: at,
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] },
          toolUseResult: { agentId: "abc123" },
        },
      ].map((line) => `${JSON.stringify(line)}\n`).join(""),
    );
    fifo(join(projects, "-w", "agent-abc123.jsonl"));
    const out = run(
      `const { parseSessionLog } = await import(${mod("lib", "log-entries.ts")});
       const missing = await parseSessionLog("-w", ${JSON.stringify(UUID_A)}).then(() => "read", (e) => e.code);
       const withSubagent = await parseSessionLog("-w", ${JSON.stringify(UUID_B)});
       return [missing, withSubagent.entries.length > 0, withSubagent.subagentIds];`,
      { CLAUDE_PROJECTS_PATH: projects },
    );
    expect(out).toEqual(["ENOENT", true, ["abc123"]]);
  }, 20_000);

  // Root reads a mode 000 file anyway, so this needs an ordinary user.
  it.skipIf(process.getuid?.() === 0)("Claude session log: an unreadable transcript keeps its own error, an unreadable FIFO reads as missing", () => {
    const projects = join(home, ".claude", "projects");
    const transcript = join(projects, "-w", `${UUID_A}.jsonl`);
    write(transcript, "{}\n");
    chmodSync(transcript, 0o000);
    chmodSync(fifo(join(projects, "-w", `${UUID_B}.jsonl`)), 0o000);
    const out = run(
      `const { parseSessionLog } = await import(${mod("lib", "log-entries.ts")});
       const code = (id) => parseSessionLog("-w", id).then(() => "read", (e) => e.code);
       return [await code(${JSON.stringify(UUID_A)}), await code(${JSON.stringify(UUID_B)})];`,
      { CLAUDE_PROJECTS_PATH: projects },
    );
    expect(out).toEqual(["EACCES", "ENOENT"]);
  }, 20_000);
});
