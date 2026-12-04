// @vitest-environment node
/**
 * The real CLI exits 0 after its Self Reports log events, whatever the daemon
 * does with the connection. The log client half-closes and waits for the
 * daemon to close (macOS drops a not-yet-accepted connection's data when the
 * client destroys it), and that wait is bounded by the budget. With both the
 * socket and the budget timer unref'd, a process with nothing else to do
 * found its flush pending and Node exited 13 (unsettled top-level await).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer, type Server, type Socket } from "node:net";

const ROOT = resolve(__dirname, "..", "..");
const ENTRY = resolve(ROOT, "bin", "fail" + "proofai.mjs");
// The packaged CLI is the bundle run by Node (package.json "bin"), where an
// unsettled top-level await is exit 13; Bun does not report it. Built the way
// `build:cli` builds it, into a cache directory beside node_modules so its
// externals resolve.
const BUNDLE = resolve(ROOT, "node_modules", ".cache", `fp-exit-test-${process.pid}`, "cli.mjs");

beforeAll(() => {
  execFileSync("bun", ["build", "--target=node", "--format=esm", `--outfile=${BUNDLE}`, ENTRY, "--external", "sql.js"], {
    cwd: ROOT,
    stdio: "ignore",
  });
}, 120_000);

afterAll(() => {
  rmSync(dirname(BUNDLE), { recursive: true, force: true });
});
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
const LIST = { jsonrpc: "2.0", id: 2, method: "tools/list" };

let home: string;
let server: Server | null = null;
const held: Socket[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fpai-srlog-exit-"));
});

afterEach(async () => {
  for (const s of held.splice(0)) s.destroy();
  await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
  server = null;
  rmSync(home, { recursive: true, force: true });
});

/** A fake daemon socket: reads every frame, then closes after `closeAfterMs`, or never (null). */
function fakeDaemon(path: string, closeAfterMs: number | null): Promise<{ frames: () => number }> {
  let frames = 0;
  server = createServer((socket) => {
    held.push(socket);
    socket.on("data", () => frames++);
    socket.on("error", () => {});
    socket.on("end", () => {
      if (closeAfterMs !== null) setTimeout(() => socket.destroy(), closeAfterMs);
    });
  });
  return new Promise((ok) => server!.listen(path, () => ok({ frames: () => frames })));
}

function run(args: string[], input: string): Promise<{ code: number | null; ms: number; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const started = Date.now();
    const child = spawn(process.execPath, [BUNDLE, ...args], {
      env: {
        ...process.env,
        HOME: join(home, "user"),
        FAILPROOFAI_HOME: home,
        FAILPROOFAI_DAEMON_SOCKET: join(home, "d.sock"),
        FAILPROOFAI_TELEMETRY_DISABLED: "1",
        FAILPROOFAI_CODEX_SYSTEM_CONFIG: "off",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    child.on("error", fail);
    child.on("close", (code) => done({ code, ms: Date.now() - started, stdout, stderr }));
    child.stdin.end(input);
  });
}

const mcpInput = [INIT, LIST].map((m) => JSON.stringify(m)).join("\n") + "\n";

describe("the CLI exits 0 after its log events", () => {
  it("mcp: the daemon reads and closes late (within the budget)", async () => {
    const daemon = await fakeDaemon(join(home, "d.sock"), 120);
    const r = await run(["mcp", "--agent", "claude"], mcpInput);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('"id":2');
    expect(daemon.frames()).toBeGreaterThan(0);
  }, 30_000);

  it("mcp: the daemon reads and never closes: exits 0 once the budget runs out, not later", async () => {
    const daemon = await fakeDaemon(join(home, "d.sock"), null);
    const control = await run(["--version"], "");
    const r = await run(["mcp", "--agent", "claude"], mcpInput);
    expect(r.code, r.stderr).toBe(0);
    expect(daemon.frames()).toBeGreaterThan(0);
    // Startup varies; the wait for a daemon that never closes is bounded by
    // the budget (250 ms, at most once more when the timer fires late).
    expect(r.ms - control.ms).toBeLessThan(1_500);
  }, 30_000);

  it("mcp: no daemon socket at all", async () => {
    const r = await run(["mcp", "--agent", "claude"], mcpInput);
    expect(r.code, r.stderr).toBe(0);
  }, 30_000);

  it("self-report enable and disable exit 0 with a daemon that never closes", async () => {
    await fakeDaemon(join(home, "d.sock"), null);
    for (const sub of ["disable", "enable"]) {
      const r = await run(["self-report", sub], "");
      expect(r.code, `${sub}: ${r.stderr}${r.stdout}`).toBe(0);
    }
  }, 60_000);
});
