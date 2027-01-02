// @vitest-environment node
/**
 * Tests daemon-client.ts against a REAL net.Server speaking the actual
 * length-prefixed framing — not a mock of node:net. The point is catching a
 * bug in daemon-client.ts's OWN framing/parsing code, which a mocked socket
 * cannot do (see the plan's Verification section).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeConfig, DEFAULT_CONFIG } from "../../src/hooks/fp-config";
import type { DaemonHookRequest, DaemonHookResponse } from "../../src/hooks/daemon-client";

vi.mock("../../src/hooks/hook-logger", () => ({
  hookLogInfo: vi.fn(),
  hookLogWarn: vi.fn(),
  hookLogError: vi.fn(),
}));

function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Reads exactly one length-prefixed frame off a connected socket. */
function readFrame(socket: Socket): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, reject) => {
    let buf = Buffer.alloc(0);
    let declaredLen: number | null = null;
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (declaredLen === null) {
        if (buf.length < 4) return;
        declaredLen = buf.readUInt32BE(0);
        buf = buf.subarray(4);
      }
      if (buf.length < declaredLen) return;
      socket.off("data", onData);
      resolvePromise(JSON.parse(buf.subarray(0, declaredLen).toString("utf8")));
    };
    socket.on("data", onData);
    socket.on("error", reject);
  });
}

describe("hooks/daemon-client", () => {
  let tmpDir: string;
  let socketPath: string;
  let server: Server | null;
  let prevHome: string | undefined;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "fpai-daemon-client-test-"));
    socketPath = join(tmpDir, "test.sock");
    server = null;
    process.env.FAILPROOFAI_DAEMON_SOCKET = socketPath;
    // The fallback to an older daemon reads the Cloud deployment; never the
    // developer's own.
    process.env.FAILPROOFAI_CLOUD_POLICY_DIR = join(tmpDir, "cloud-policies");
    // And its config: one in `oss` mode (a CI runner's, say) hides any
    // deployment, so the runner's own home must not decide these tests.
    prevHome = process.env.FAILPROOFAI_HOME;
    process.env.FAILPROOFAI_HOME = join(tmpDir, "home");
    vi.resetModules();
  });

  afterEach(async () => {
    delete process.env.FAILPROOFAI_DAEMON_SOCKET;
    delete process.env.FAILPROOFAI_CLOUD_POLICY_DIR;
    if (prevHome === undefined) delete process.env.FAILPROOFAI_HOME;
    else process.env.FAILPROOFAI_HOME = prevHome;
    if (server) {
      await new Promise<void>((r) => server!.close(() => r()));
    }
    rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** Starts a real Unix-socket server driven by a per-connection handler. */
  async function startServer(onConnection: (socket: Socket) => void): Promise<void> {
    server = createServer(onConnection);
    await new Promise<void>((resolvePromise) => server!.listen(socketPath, resolvePromise));
  }

  async function daemonResult(req: DaemonHookRequest): Promise<DaemonHookResponse | null> {
    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook(req);
    return attempt.ok ? attempt.response : null;
  }

  it("returns the parsed result on a real hookResult response", async () => {
    await startServer(async (socket) => {
      const req = await readFrame(socket);
      expect(req.type).toBe("hook");
      expect(req.protocolVersion).toBe(2);
      expect(req.hookEvent).toBe("PreToolUse");
      expect(req.cli).toBe("claude");
      // An unresolved source is sent explicitly, never re-inferred by the daemon.
      expect(req.agentSettingsPath).toBe("");
      socket.end(
        encodeFrame({
          type: "hookResult",
          protocolVersion: 2,
          exitCode: 0,
          stdout: "",
          stderr: "",
        }),
      );
    });

    const result = await daemonResult({
      hookEvent: "PreToolUse",
      cli: "claude",
      stdin: "{}",
      cwd: "/repo",
      agentSettingsPath: "",
    });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  });

  it("proves native policy evaluation only from a complete policyResult", async () => {
    await startServer(async (socket) => {
      const req = await readFrame(socket);
      expect(req).toMatchObject({
        type: "policyEvaluation",
        protocolVersion: 2,
        integration: "hermes",
        event: "on_session_start",
        payload: { hook_event_name: "on_session_start" },
      });
      socket.end(
        encodeFrame({
          type: "policyResult",
          protocolVersion: 2,
          decision: "allow",
          policyNames: [],
          reason: null,
          matchedPolicies: [],
          durationMs: 1,
          toolName: null,
        }),
      );
    });

    const { attemptDaemonPolicyEvaluation } = await import("../../src/hooks/daemon-client");
    await expect(
      attemptDaemonPolicyEvaluation({
        integration: "hermes",
        event: "on_session_start",
        payload: { hook_event_name: "on_session_start" },
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("does not mistake a matching-version hook response for native policy support", async () => {
    await startServer(async (socket) => {
      await readFrame(socket);
      socket.end(
        encodeFrame({
          type: "hookResult",
          protocolVersion: 2,
          exitCode: 0,
          stdout: "",
          stderr: "",
        }),
      );
    });

    const { attemptDaemonPolicyEvaluation } = await import("../../src/hooks/daemon-client");
    await expect(
      attemptDaemonPolicyEvaluation({
        integration: "hermes",
        event: "on_session_start",
        payload: {},
      }),
    ).resolves.toEqual({ ok: false, failure: "unreachable" });
  });

  it("round-trips a deny response with real stdout/stderr content", async () => {
    await startServer(async (socket) => {
      await readFrame(socket);
      socket.end(
        encodeFrame({
          type: "hookResult",
          protocolVersion: 2,
          exitCode: 2,
          stdout: "",
          stderr: "blocked: sudo is not allowed",
        }),
      );
    });

    const result = await daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(result).toEqual({ exitCode: 2, stdout: "", stderr: "blocked: sudo is not allowed" });
  });

  it("returns null when the daemon sends an error-type message", async () => {
    await startServer(async (socket) => {
      await readFrame(socket);
      socket.end(encodeFrame({ type: "error", protocolVersion: 2, message: "daemon unreachable" }));
    });

    const result = await daemonResult({ hookEvent: "Stop", cli: "codex", stdin: "{}" });
    expect(result).toBeNull();
  });

  it("returns null on a protocol-version mismatch", async () => {
    await startServer(async (socket) => {
      await readFrame(socket);
      socket.end(
        encodeFrame({ type: "hookResult", protocolVersion: 999, exitCode: 0, stdout: "", stderr: "" }),
      );
    });

    const result = await daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(result).toBeNull();
  });

  it("reports WHY it failed, so the caller can tell skew from absence", async () => {
    // The distinction this exists for: a protocol mismatch means a daemon
    // ANSWERED and is healthy — we just cannot speak its format, which is what
    // an npm upgrade produces before the daemon is reinstalled. Collapsing that
    // into the same `null` as "nothing is listening" is what would deny every
    // tool call fleet-wide on the first PROTOCOL_VERSION bump.
    await startServer(async (socket) => {
      await readFrame(socket);
      socket.end(
        encodeFrame({ type: "hookResult", protocolVersion: 999, exitCode: 0, stdout: "", stderr: "" }),
      );
    });

    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(attempt).toEqual({ ok: false, failure: "protocol-mismatch" });
  });

  it("re-asks an older daemon in its own version instead of denying", async () => {
    // npm replaced the CLI before the daemon was replaced. The older daemon
    // refuses v2; the client asks again in v1 rather than deny every call.
    const requests: Record<string, unknown>[] = [];
    await startServer(async (socket) => {
      const request = (await readFrame(socket)) as Record<string, unknown>;
      requests.push(request);
      socket.end(encodeFrame(
        request.protocolVersion === 1
          ? { type: "hookResult", protocolVersion: 1, exitCode: 0, stdout: "ok", stderr: "" }
          : { type: "error", protocolVersion: 1, message: "protocol version mismatch" },
      ));
    });

    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(attempt).toEqual({ ok: true, response: { exitCode: 0, stdout: "ok", stderr: "" } });
    expect(requests.map((r) => r.protocolVersion)).toEqual([2, 1]);
  });

  it("never accepts a v1 answer to a scoped v2 request; it re-asks unscoped", async () => {
    const requests: Record<string, unknown>[] = [];
    await startServer(async (socket) => {
      requests.push((await readFrame(socket)) as Record<string, unknown>);
      // A v1 daemon ignores unknown JSON fields. Its allow is not proof that
      // it identified this profile or applied schema-3 targets.
      socket.end(encodeFrame({
        type: "hookResult", protocolVersion: 1, exitCode: 0, stdout: "", stderr: "",
      }));
    });
    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    await expect(attemptDaemonHook({
      hookEvent: "PreToolUse",
      cli: "claude",
      stdin: "{}",
      agentSettingsPath: "/home/agent/claude/settings.json",
    })).resolves.toMatchObject({ ok: true });
    expect(requests[0]).toMatchObject({ protocolVersion: 2, agentSettingsPath: "/home/agent/claude/settings.json" });
    // The answer accepted is the one to a request that never claimed a profile.
    expect(requests[1].protocolVersion).toBe(1);
    expect(requests[1]).not.toHaveProperty("agentSettingsPath");
    expect(requests).toHaveLength(2);
  });

  it("does not fall back to an older daemon where the deployment targets agents", async () => {
    // The older daemon evaluates with the agent unknown, and an agent-targeted
    // policy does not apply to an unknown agent: its allow could be wrong.
    mkdirSync(process.env.FAILPROOFAI_CLOUD_POLICY_DIR!, { recursive: true });
    writeFileSync(
      join(process.env.FAILPROOFAI_CLOUD_POLICY_DIR!, "active.json"),
      JSON.stringify({ schemaVersion: 3, deployment: 4, policies: [] }),
    );
    let connections = 0;
    await startServer(async (socket) => {
      connections++;
      await readFrame(socket);
      socket.end(encodeFrame({ type: "hookResult", protocolVersion: 1, exitCode: 0, stdout: "", stderr: "" }));
    });
    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(attempt).toEqual({ ok: false, failure: "protocol-mismatch" });
    expect(connections).toBe(1);
  });

  it("discards the older daemon's answer when a targeted deployment arrives during the retry", async () => {
    // Cloud activated agent-targeted policies while the v1 daemon evaluated:
    // its allow was made without this agent and is no safer than before.
    const requests: number[] = [];
    await startServer(async (socket) => {
      const request = (await readFrame(socket)) as Record<string, unknown>;
      requests.push(request.protocolVersion as number);
      if (request.protocolVersion === 1) {
        mkdirSync(process.env.FAILPROOFAI_CLOUD_POLICY_DIR!, { recursive: true });
        writeFileSync(
          join(process.env.FAILPROOFAI_CLOUD_POLICY_DIR!, "active.json"),
          JSON.stringify({ schemaVersion: 3, deployment: 5, policies: [] }),
        );
        socket.end(encodeFrame({ type: "hookResult", protocolVersion: 1, exitCode: 0, stdout: "", stderr: "" }));
      } else {
        socket.end(encodeFrame({ type: "error", protocolVersion: 1, message: "protocol version mismatch" }));
      }
    });
    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(requests).toEqual([2, 1]);
    expect(attempt).toEqual({ ok: false, failure: "protocol-mismatch" });
  });

  it("does not fall back where the deployment cannot be read to rule targets out", async () => {
    mkdirSync(process.env.FAILPROOFAI_CLOUD_POLICY_DIR!, { recursive: true });
    writeFileSync(join(process.env.FAILPROOFAI_CLOUD_POLICY_DIR!, "active.json"), "{");
    let connections = 0;
    await startServer(async (socket) => {
      connections++;
      await readFrame(socket);
      socket.end(encodeFrame({ type: "hookResult", protocolVersion: 1, exitCode: 0, stdout: "", stderr: "" }));
    });
    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    expect(await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" }))
      .toEqual({ ok: false, failure: "protocol-mismatch" });
    expect(connections).toBe(1);
  });

  it("does not retry below the oldest supported version", async () => {
    let connections = 0;
    await startServer(async (socket) => {
      connections++;
      await readFrame(socket);
      socket.end(encodeFrame({ type: "error", protocolVersion: 0, message: "protocol version mismatch" }));
    });
    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(attempt).toEqual({ ok: false, failure: "protocol-mismatch" });
    expect(connections).toBe(1);
  });

  it("an error at a MATCHING protocol version is unreachable, not skew", async () => {
    // A daemon that answers "worker call failed" at the right version is not a
    // version problem — it is a broken daemon, and must keep failing closed.
    await startServer(async (socket) => {
      await readFrame(socket);
      socket.end(encodeFrame({ type: "error", protocolVersion: 2, message: "worker call failed" }));
    });

    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook({ hookEvent: "Stop", cli: "codex", stdin: "{}" });
    expect(attempt).toEqual({ ok: false, failure: "unreachable" });
  });

  it("nothing listening is unreachable", async () => {
    process.env.FAILPROOFAI_DAEMON_SOCKET = "/tmp/fpai-nonexistent-socket-for-test.sock";
    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const attempt = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(attempt).toEqual({ ok: false, failure: "unreachable" });
  });

  it("returns null on a well-formed but wrong-shape response (no partial trust)", async () => {
    await startServer(async (socket) => {
      await readFrame(socket);
      // Right protocol version, right general shape, but missing exitCode.
      socket.end(encodeFrame({ type: "hookResult", protocolVersion: 2, stdout: "", stderr: "" }));
    });

    const result = await daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(result).toBeNull();
  });

  it("returns null immediately when no socket file exists at all", async () => {
    // No server started — socketPath was never bound.
    const start = Date.now();
    const result = await daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    const elapsedMs = Date.now() - start;
    expect(result).toBeNull();
    // ENOENT/ECONNREFUSED on a nonexistent socket is a kernel-level rejection,
    // not a real network timeout — should resolve in well under the 150ms
    // attempt budget, not wait for it to expire.
    expect(elapsedMs).toBeLessThan(100);
  });

  it("waits out a slow evaluation on a connected daemon rather than denying it", async () => {
    // The connect budget answers "is anything listening"; once connected,
    // the budget has to cover the daemon's whole evaluation. On a
    // daemon-configured machine a timeout here is a DENY, not a fallback —
    // so budgeting an evaluation at connect speed turned a slow-but-correct
    // verdict into an intermittent block of a legitimate tool call.
    await startServer(async (socket) => {
      await readFrame(socket);
      setTimeout(() => {
        socket.end(
          encodeFrame({ type: "hookResult", protocolVersion: 2, exitCode: 0, stdout: "ok", stderr: "" }),
        );
      }, 600);
    });

    const start = Date.now();
    const result = await daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(result).toEqual({ exitCode: 0, stdout: "ok", stderr: "" });
    expect(Date.now() - start).toBeGreaterThanOrEqual(500);
  });

  it("does not resolve at the connect budget when the server is connected but silent", async () => {
    let serverSocket: Socket | null = null;
    await startServer(async (socket) => {
      serverSocket = socket;
      await readFrame(socket);
      // Deliberately never write a response.
    });

    let settled = false;
    const pending = daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" }).then((r) => {
      settled = true;
      return r;
    });

    await new Promise((r) => setTimeout(r, 800));
    expect(settled).toBe(false);

    // A severed connection is a different signal from a slow one, and still
    // resolves immediately — the client never hangs on a daemon that went away.
    (serverSocket as Socket | null)?.destroy();
    await expect(pending).resolves.toBeNull();
  });

  it("returns null on a garbage (non-JSON) frame body", async () => {
    await startServer(async (socket) => {
      await readFrame(socket);
      const body = Buffer.from("not json", "utf8");
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length, 0);
      socket.end(Buffer.concat([header, body]));
    });

    const result = await daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(result).toBeNull();
  });

  it("skips the attempt entirely on win32, never touching the socket", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const start = Date.now();
      const result = await daemonResult({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
      const elapsedMs = Date.now() - start;
      expect(result).toBeNull();
      expect(elapsedMs).toBeLessThan(20);
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
    }
  });

  describe("isDaemonConfigured", () => {
    let globalConfigDir: string;
    let originalHome: string | undefined;

    beforeEach(() => {
      globalConfigDir = mkdtempSync(join(tmpdir(), "fpai-daemon-configured-test-"));
      originalHome = process.env.HOME;
      process.env.HOME = globalConfigDir;
    });

    afterEach(() => {
      if (originalHome !== undefined) process.env.HOME = originalHome;
      else delete process.env.HOME;
      rmSync(globalConfigDir, { recursive: true, force: true });
    });

    it("is false when no global config file exists", async () => {
      const { isDaemonConfigured } = await import("../../src/hooks/daemon-client");
      expect(isDaemonConfigured()).toBe(false);
    });

    it("is true when the global config has daemonConfigured: true", async () => {
      writeConfig({ ...DEFAULT_CONFIG, daemon: { configured: true } });
      const { isDaemonConfigured } = await import("../../src/hooks/daemon-client");
      expect(isDaemonConfigured()).toBe(true);
    });

    it("is false when daemonConfigured is explicitly false", async () => {
      writeConfig({ ...DEFAULT_CONFIG, daemon: { configured: false } });
      const { isDaemonConfigured } = await import("../../src/hooks/daemon-client");
      expect(isDaemonConfigured()).toBe(false);
    });

    it("is false and does not throw when the config file is malformed JSON", async () => {
      const dir = join(globalConfigDir, ".failproofai");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "policies-config.json"), "{ not valid json");
      const { isDaemonConfigured } = await import("../../src/hooks/daemon-client");
      expect(isDaemonConfigured()).toBe(false);
    });

    it("readDaemonOnUnavailable defaults to deny when absent or corrupt and reads allow when set", async () => {
      const { readDaemonOnUnavailable } = await import("../../src/hooks/daemon-client");
      expect(readDaemonOnUnavailable()).toBe("deny");

      writeConfig({ ...DEFAULT_CONFIG, daemon: { configured: true, onUnavailable: "allow" } });
      expect(readDaemonOnUnavailable()).toBe("allow");

      writeConfig({ ...DEFAULT_CONFIG, daemon: { configured: true, onUnavailable: "deny" } });
      expect(readDaemonOnUnavailable()).toBe("deny");

      writeFileSync(join(process.env.FAILPROOFAI_HOME!, "config.json"), "{ broken json");
      expect(readDaemonOnUnavailable()).toBe("deny");
    });
  });

  it("classifies response timeout as timeout and malformed response as invalid", async () => {
    if (process.platform === "win32") return;
    let mode: "timeout" | "invalid-json" | "invalid-shape" = "timeout";
    let openSocket: Socket | null = null;
    await startServer(async (socket) => {
      openSocket = socket;
      await readFrame(socket);
      if (mode === "timeout") {
        // Stay silent past responseTimeoutMs
        return;
      }
      if (mode === "invalid-json") {
        const body = Buffer.from("{not-json", "utf8");
        const header = Buffer.alloc(4);
        header.writeUInt32BE(body.length, 0);
        socket.end(Buffer.concat([header, body]));
        return;
      }
      socket.end(encodeFrame({ type: "hookResult", protocolVersion: 2, stdout: "", stderr: "" }));
    });

    const { attemptDaemonHook } = await import("../../src/hooks/daemon-client");
    const timedOut = await attemptDaemonHook(
      { hookEvent: "PreToolUse", cli: "claude", stdin: "{}" },
      { responseTimeoutMs: 60 },
    );
    (openSocket as Socket | null)?.destroy();
    expect(timedOut).toEqual({ ok: false, failure: "timeout" });

    mode = "invalid-json";
    const badJson = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(badJson).toEqual({ ok: false, failure: "invalid" });

    mode = "invalid-shape";
    const badShape = await attemptDaemonHook({ hookEvent: "PreToolUse", cli: "claude", stdin: "{}" });
    expect(badShape).toEqual({ ok: false, failure: "invalid" });
  });
});
