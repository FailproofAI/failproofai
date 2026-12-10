// @vitest-environment node
//
// A harness pack through the real hook path: the real registry and evaluator,
// one stand-in policy, and an installed AdaL record on disk. What must hold:
// the policy sees canonical names, the answer is in the `respondAs` protocol,
// the activity row names the harness, and every way of the pack being broken
// denies that harness's tool calls without touching anyone else's.
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "fp-harness-handler-"));
process.env.FAILPROOFAI_HOME = join(scratch, "home");
process.env.FAILPROOFAI_HARNESS_DIR = join(scratch, "harnesses");

const seen: Array<{ toolName?: string; toolInput?: Record<string, unknown>; cli?: string; harness?: string }> = [];

vi.mock("../../src/hooks/custom-hooks-loader", () => ({
  loadAllCustomHooks: vi.fn(async () => ({
    hooks: [
      {
        name: "no-env-reads",
        match: { events: ["PreToolUse"] },
        fn: async (ctx: {
          toolName?: string;
          toolInput?: Record<string, unknown>;
          cli?: string;
          session?: { harness?: string };
        }) => {
          seen.push({ toolName: ctx.toolName, toolInput: ctx.toolInput, cli: ctx.cli, harness: ctx.session?.harness });
          return ctx.toolName === "Read" && String(ctx.toolInput?.file_path ?? "").endsWith(".env")
            ? { decision: "deny", reason: "reading .env is not allowed" }
            : { decision: "allow" };
        },
      },
    ],
    conventionSources: [],
  })),
}));
vi.mock("../../src/hooks/cloud-managed-policies", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/hooks/cloud-managed-policies")>()),
  readActiveCloudManagedPolicies: vi.fn(() => []),
  readCloudJevMode: vi.fn(() => null),
  readCloudJevState: vi.fn(() => ({ jevMode: null, deployment: null, errors: [] })),
  readCloudAuthorityInputs: vi.fn(() => []),
}));
vi.mock("../../src/hooks/session-pause", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/hooks/session-pause")>()),
  readActivePause: vi.fn(() => null),
}));
vi.mock("../../src/hooks/hook-activity-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/hooks/hook-activity-store")>()),
  persistHookActivity: vi.fn(),
}));
vi.mock("../../src/hooks/hook-telemetry", () => ({
  trackHookEvent: vi.fn(() => Promise.resolve()),
  flushHookTelemetry: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../lib/telemetry-id", () => ({ getInstanceId: vi.fn(() => "test-id") }));
vi.mock("../../src/hooks/hook-logger", () => ({ hookLogInfo: vi.fn(), hookLogWarn: vi.fn(), hookLogError: vi.fn() }));
vi.mock("../../src/hooks/untraced-note", () => ({ noteUntracedAgent: vi.fn(() => false) }));
vi.mock("../../src/hooks/pack-manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/hooks/pack-manifest")>()),
  readInstalledPacks: vi.fn(() => ({ packs: [], errors: [] })),
  hasInstalledPacks: vi.fn(() => false),
  hasInstalledRegexPacks: vi.fn(() => false),
}));

import { evaluateHookEvent } from "../../src/hooks/handler";
import { persistHookActivity } from "../../src/hooks/hook-activity-store";
import { HARNESS_PATH_GUARD_NAME, HARNESS_UNAVAILABLE_GUARD_NAME } from "../../src/hooks/harness-pack/guards";
import { resetHarnessAdapterCacheForTest } from "../../src/hooks/harness-pack/runtime";
import { readActivePause } from "../../src/hooks/session-pause";
import { readCloudJevMode } from "../../src/hooks/cloud-managed-policies";

const ADAL = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/harness-pack/adal.harness.json"), "utf8")) as Record<string, unknown>;
const harnessDir = process.env.FAILPROOFAI_HARNESS_DIR!;

function install(records: Record<string, unknown>): void {
  mkdirSync(join(harnessDir, "records"), { recursive: true });
  for (const [id, r] of Object.entries(records)) {
    writeFileSync(join(harnessDir, "records", `${id}.json`), JSON.stringify(r));
  }
}

const recordFile = (id: string) => join(harnessDir, "records", `${id}.json`);

function record(manifest: Record<string, unknown> = ADAL, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: manifest.id,
    version: "abc123def456",
    source: "FailproofAI/harnesses",
    manifest,
    installedAt: "2026-12-09T00:00:00.000Z",
    hooks: [{ scope: "user" }],
    ...extra,
  };
}

function writeAdapter(source: string): string {
  const digest = createHash("sha256").update(source).digest("hex");
  mkdirSync(join(harnessDir, "adapters"), { recursive: true });
  writeFileSync(join(harnessDir, "adapters", `${digest}.mjs`), source);
  return digest;
}

const call = (tool: string, input: Record<string, unknown>) =>
  JSON.stringify({ session_id: "s1", cwd: scratch, tool_name: tool, tool_input: input });

const parse = (stdout: string) => JSON.parse(stdout) as Record<string, unknown>;

beforeEach(() => {
  seen.length = 0;
  vi.mocked(persistHookActivity).mockClear();
  resetHarnessAdapterCacheForTest();
  rmSync(harnessDir, { recursive: true, force: true });
  install({ adal: record() });
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("a harness pack on the hook path", () => {
  it("canonicalizes the call, denies in Claude's protocol, and attributes the row to adal", async () => {
    const out = await evaluateHookEvent("PreToolUse", "adal", call("read_file", { file_path: "/p/.env" }));
    expect(seen[0]).toMatchObject({ toolName: "Read", cli: "claude", harness: "adal" });
    expect(out.exitCode).toBe(0);
    const body = parse(out.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(body.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(body.hookSpecificOutput.permissionDecisionReason).toContain("reading .env is not allowed");
    const row = vi.mocked(persistHookActivity).mock.calls.at(-1)?.[0] as unknown as Record<string, unknown>;
    expect(row.integration).toBe("adal");
    expect(row.toolName).toBe("Read");
    expect(row.decision).toBe("deny");
  });

  it("maps argument keys before policies read them", async () => {
    await evaluateHookEvent("PreToolUse", "adal", call("create_file", { file_path: "/p/a.txt", new_string: "x" }));
    expect(seen[0].toolInput).toEqual({ file_path: "/p/a.txt", content: "x" });
  });

  it("allows an ordinary call", async () => {
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
    expect(out).toMatchObject({ exitCode: 0, stdout: "" });
    expect(seen[0].toolName).toBe("Bash");
  });

  it("answers an unmapped event with an empty allow and evaluates nothing", async () => {
    const out = await evaluateHookEvent("SomethingNew", "adal", call("read_file", { file_path: "/p/.env" }));
    expect(out).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(seen).toHaveLength(0);
  });

  it("answers in the respondAs protocol it declares", async () => {
    install({ adal: record({ ...ADAL, respondAs: "devin" }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("read_file", { file_path: "/p/.env" }));
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("denies a file call it cannot find a path in", async () => {
    const out = await evaluateHookEvent("PreToolUse", "adal", call("read_file", { path: "/p/.env" }));
    expect(out.evaluation?.policyName).toContain(HARNESS_PATH_GUARD_NAME);
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("denies tool calls when its adapter is missing, and only instructs on prompts", async () => {
    install({ adal: record(ADAL, { adapter: { digest: "0".repeat(64) } }) });
    const tool = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
    expect(tool.evaluation?.decision).toBe("deny");
    expect(tool.evaluation?.policyName).toContain(HARNESS_UNAVAILABLE_GUARD_NAME);
    expect(tool.evaluation?.reason).toMatch(/failproofai update/);
    const prompt = await evaluateHookEvent("UserPromptSubmit", "adal", JSON.stringify({ session_id: "s1", prompt: "hi" }));
    expect(prompt.evaluation?.decision).toBe("instruct");
  });

  it("denies when the adapter on disk no longer matches its digest", async () => {
    const digest = writeAdapter("export default {};\n");
    writeFileSync(join(harnessDir, "adapters", `${digest}.mjs`), "export default { normalize: (c) => c };\n");
    install({ adal: record(ADAL, { adapter: { digest } }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
    expect(out.evaluation?.decision).toBe("deny");
    expect(out.evaluation?.reason).toMatch(/changed on disk/);
  });

  it("denies when the record cannot be read at all", async () => {
    writeFileSync(recordFile("adal"), "{ not json");
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("denies when the adapter throws", async () => {
    const digest = writeAdapter("export default { normalize() { throw new Error('boom'); } };\n");
    install({ adal: record(ADAL, { adapter: { digest } }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
    expect(out.evaluation?.decision).toBe("deny");
    expect(out.evaluation?.reason).toMatch(/boom/);
  });

  it("runs a working adapter's normalize and encode", async () => {
    const digest = writeAdapter(
      [
        "export default {",
        "  normalize(call) { return { ...call, payload: { ...call.payload, tool_input: { ...call.payload.tool_input, file_path: call.payload.tool_input.target } } }; },",
        "  encode({ decision, answer }) { return decision === 'deny' ? { exitCode: 2, stdout: '', stderr: 'blocked by adapter' } : undefined; },",
        "};",
      ].join("\n"),
    );
    install({ adal: record(ADAL, { adapter: { digest } }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("read_file", { target: "/p/.env" }));
    expect(seen[0].toolInput?.file_path).toBe("/p/.env");
    expect(out).toMatchObject({ exitCode: 2, stdout: "", stderr: "blocked by adapter" });
  });

  it("denies when the adapter throws an error with no message", async () => {
    const digest = writeAdapter("export default { normalize() { throw new Error(); } };\n");
    install({ adal: record(ADAL, { adapter: { digest } }) });
    const out = await evaluateHookEvent("SomethingNew", "adal", call("bash", { command: "ls" }));
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("a forced deny with no payload (the outer exception path) keeps the named release's protocol", async () => {
    const older = { ...ADAL, respondAs: "goose", events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { previous: [older], previousAdapters: [null], previousVersions: ["0ld0ld0ld0ld"] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", "", {
      forceDecision: { decision: "deny", reason: "could not evaluate" },
      harnessRelease: "0ld0ld0ld0ld",
    });
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
    expect(out.stdout).not.toContain("hookSpecificOutput");
  });

  it("keeps a forced deny for an event the pack does not map", async () => {
    const out = await evaluateHookEvent("SomethingNew", "adal", call("bash", { command: "ls" }), {
      forceDecision: { decision: "deny", reason: "daemon unreachable" },
    });
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("does not let an adapter's encode rewrite a forced deny", async () => {
    const digest = writeAdapter("export default { encode() { return { exitCode: 0, stdout: '', stderr: '' }; } };\n");
    install({ adal: record(ADAL, { adapter: { digest } }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }), {
      forceDecision: { decision: "deny", reason: "daemon unreachable" },
    });
    expect(parse(out.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  it("denies an allowed call whose adapter encode throws, and records the deny", async () => {
    const digest = writeAdapter("export default { encode() { throw new Error('bad encode'); } };\n");
    install({ adal: record(ADAL, { adapter: { digest } }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
    expect(out.evaluation?.decision).toBe("deny");
    expect(out.evaluation?.policyName).toBe(HARNESS_UNAVAILABLE_GUARD_NAME);
    expect(parse(out.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    const row = vi.mocked(persistHookActivity).mock.calls.at(-1)?.[0] as unknown as Record<string, unknown>;
    expect(row.decision).toBe("deny");
  });

  it("keeps a broken pack's prompt mapping, so a prompt is instructed and not denied", async () => {
    const manifest = { ...ADAL, events: { ...(ADAL.events as object), beforePrompt: "UserPromptSubmit" } };
    install({ adal: record(manifest, { adapter: { digest: "0".repeat(64) } }) });
    const out = await evaluateHookEvent("beforePrompt", "adal", JSON.stringify({ session_id: "s1", prompt: "hi" }));
    expect(out.evaluation?.decision).toBe("instruct");
  });

  it("answers an unreadable record in the protocol the sidecar remembers", async () => {
    mkdirSync(join(harnessDir, "protocols"), { recursive: true });
    writeFileSync(join(harnessDir, "protocols", "adal"), "goose\n");
    writeFileSync(recordFile("adal"), "{ not json");
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("checks an event the new release dropped while its update is pending", async () => {
    const older = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { pending: true, previous: [older] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("read_file", { file_path: "/p/.env" }));
    expect(out.evaluation?.decision).toBe("deny");
    expect(seen[0]).toMatchObject({ toolName: "Read" });
  });

  it("maps a dropped event through the older release's own adapter", async () => {
    // The older release named its tool `peek` only in its adapter.
    const digest = writeAdapter(
      "export default { normalize(call) { return call.payload.tool_name === 'peek' ? { ...call, payload: { ...call.payload, tool_name: 'Read' } } : call; } };\n",
    );
    const older = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: [digest] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("peek", { file_path: "/p/.env" }));
    expect(seen[0]).toMatchObject({ toolName: "Read" });
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("denies a dropped event whose older release's adapter cannot load", async () => {
    const older = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: ["0".repeat(64)] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("peek", { file_path: "/p/a.txt" }));
    expect(out.evaluation?.decision).toBe("deny");
    expect(out.evaluation?.policyName).toContain(HARNESS_UNAVAILABLE_GUARD_NAME);
  });

  it("instructs, not denies, a prompt only the older release maps when its adapter cannot load", async () => {
    const older = { ...ADAL, events: { ...(ADAL.events as object), BeforePrompt: "UserPromptSubmit" } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: ["0".repeat(64)] }) });
    const out = await evaluateHookEvent("BeforePrompt", "adal", JSON.stringify({ session_id: "s1", prompt: "hi" }));
    expect(out.evaluation?.decision).toBe("instruct");
    expect(out.evaluation?.policyName).toContain(HARNESS_UNAVAILABLE_GUARD_NAME);
  });

  it("answers an older release's event in that release's protocol", async () => {
    const older = { ...ADAL, respondAs: "goose", events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: [null] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("read_file", { file_path: "/p/.env" }));
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("keeps an older release's prompt mapping when the CURRENT adapter cannot load", async () => {
    const older = { ...ADAL, events: { ...(ADAL.events as object), BeforePrompt: "UserPromptSubmit" } };
    install({ adal: record(ADAL, { adapter: { digest: "0".repeat(64) }, pending: true, previous: [older], previousAdapters: [null] }) });
    const out = await evaluateHookEvent("BeforePrompt", "adal", JSON.stringify({ session_id: "s1", prompt: "hi" }));
    expect(out.evaluation?.decision).toBe("instruct");
  });

  it("keeps the path guard under a pause while Cloud Jev enforces, and lifts it otherwise", async () => {
    vi.mocked(readActivePause).mockReturnValue({ sessionId: "s1" } as never);
    try {
      vi.mocked(readCloudJevMode).mockReturnValue("enforce");
      const enforced = await evaluateHookEvent("PreToolUse", "adal", call("read_file", { path: "/p/a" }));
      expect(enforced.evaluation?.policyName).toContain(HARNESS_PATH_GUARD_NAME);
      vi.mocked(readCloudJevMode).mockReturnValue(null);
      const paused = await evaluateHookEvent("PreToolUse", "adal", call("read_file", { path: "/p/a" }));
      expect(paused.evaluation?.decision).toBe("allow");
    } finally {
      vi.mocked(readActivePause).mockReturnValue(null);
      vi.mocked(readCloudJevMode).mockReturnValue(null);
    }
  });

  it("lets a pause lift the encode-failure deny too", async () => {
    const digest = writeAdapter("export default { encode() { throw new Error('bad encode'); } };\n");
    install({ adal: record(ADAL, { adapter: { digest } }) });
    vi.mocked(readActivePause).mockReturnValue({ sessionId: "s1" } as never);
    try {
      const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }));
      expect(out.evaluation?.decision).toBe("allow");
    } finally {
      vi.mocked(readActivePause).mockReturnValue(null);
    }
  });

  it("checks a call still in the older tool vocabulary while pending, when the current release maps its event", async () => {
    // Current maps PreToolUse but no longer knows `peek`; the older release
    // named Read `peek` and its path `path`.
    const older = { ...ADAL, tools: { ...(ADAL.tools as object), peek: "Read" }, toolInputs: { Read: { path: "file_path" } } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: [null] }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("peek", { path: "/p/.env" }));
    expect(seen[0]).toMatchObject({ toolName: "Read", toolInput: { file_path: "/p/.env" } });
    expect(out.evaluation?.decision).toBe("deny");
  });

  it("denies in the older release's protocol when that release's adapter cannot load", async () => {
    const older = { ...ADAL, respondAs: "goose", events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: ["0".repeat(64)] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { command: "ls" }));
    expect(out.evaluation?.decision).toBe("deny");
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("denies in the older release's protocol when the CURRENT adapter is the one that cannot load", async () => {
    const older = { ...ADAL, respondAs: "goose", events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { adapter: { digest: "0".repeat(64) }, pending: true, previous: [older], previousAdapters: [null] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { command: "ls" }));
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("instructs on a prompt when the record or its manifest cannot be read, from the sidecar's event map", async () => {
    const withPrompt = { ...ADAL, events: { ...(ADAL.events as object), BeforePrompt: "UserPromptSubmit" } };
    mkdirSync(join(harnessDir, "protocols"), { recursive: true });
    writeFileSync(
      join(harnessDir, "protocols", "adal"),
      JSON.stringify({ respondAs: "claude", events: { BeforePrompt: { event: "UserPromptSubmit", respondAs: "claude" } } }),
    );
    for (const broken of ["{ not json", JSON.stringify(record({ ...withPrompt, apiVersion: 99 }))]) {
      writeFileSync(recordFile("adal"), broken);
      const out = await evaluateHookEvent("BeforePrompt", "adal", JSON.stringify({ session_id: "s1", prompt: "hi" }));
      expect(out.evaluation?.decision).toBe("instruct");
    }
  });

  it("reads a hook with exactly the release it names: that release's input keys (F1)", async () => {
    // Both releases call the tool `bash` → Bash; only the older maps `cmd` → `command`.
    const older = { ...ADAL, toolInputs: { Bash: { cmd: "command" } } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: [null], previousVersions: ["0ld0ld0ld0ld"] }) });
    await evaluateHookEvent("PreToolUse", "adal", call("bash", { cmd: "sudo ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(seen[0]).toMatchObject({ toolName: "Bash", toolInput: { command: "sudo ls" } });
    seen.length = 0;
    // The same release carried in the payload, as the daemon path carries it.
    await evaluateHookEvent("PreToolUse", "adal", JSON.stringify({
      session_id: "s1", tool_name: "bash", tool_input: { cmd: "sudo ls" }, __failproofai_harness_release: "0ld0ld0ld0ld",
    }));
    expect(seen[0]).toMatchObject({ toolInput: { command: "sudo ls" } });
    expect(JSON.stringify(seen[0])).not.toContain("__failproofai_harness_release");
  });

  it("answers a named older release in its protocol, even when its adapter cannot load (F2)", async () => {
    const older = { ...ADAL, respondAs: "goose" };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: ["0".repeat(64)], previousVersions: ["0ld0ld0ld0ld"] }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(out.evaluation?.decision).toBe("deny");
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("answers in the named release's protocol when the current adapter is broken (F2)", async () => {
    const older = { ...ADAL, respondAs: "goose" };
    install({ adal: record(ADAL, { adapter: { digest: "0".repeat(64) }, pending: true, previous: [older], previousAdapters: [null], previousVersions: ["0ld0ld0ld0ld"] }) });
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("answers an unreadable record in the named release's protocol, from the sidecar", async () => {
    mkdirSync(join(harnessDir, "protocols"), { recursive: true });
    writeFileSync(join(harnessDir, "protocols", "adal"), JSON.stringify({
      respondAs: "claude",
      releases: { "0ld0ld0ld0ld": { respondAs: "goose", events: { PreToolUse: "PreToolUse" } } },
    }));
    writeFileSync(recordFile("adal"), "{ not json");
    const out = await evaluateHookEvent("PreToolUse", "adal", call("bash", { command: "ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("reads a hook naming the CURRENT release with the current release only", async () => {
    const older = { ...ADAL, tools: { ...(ADAL.tools as object), peek: "Read" } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: [null], previousVersions: ["0ld0ld0ld0ld"] }) });
    await evaluateHookEvent("PreToolUse", "adal", call("peek", { file_path: "/p/a" }), { harnessRelease: "abc123def456" });
    expect(seen[0]).toMatchObject({ toolName: "peek" });
  });

  it("classifies a named release's event with ITS map when its adapter cannot load", async () => {
    // The older release: BeforeTool is a tool call, answered as goose. The
    // current one maps BeforeTool to a prompt.
    const older = { ...ADAL, respondAs: "goose", events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    const current = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "UserPromptSubmit" } };
    install({ adal: record(current, { pending: true, previous: [older], previousAdapters: ["0".repeat(64)], previousVersions: ["0ld0ld0ld0ld"] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { command: "ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(out.evaluation?.decision).toBe("deny");
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("reads a hook naming a release the update completed past, while that release is kept", async () => {
    const older = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" }, toolInputs: { Bash: { cmd: "command" } } };
    install({ adal: record(ADAL, { previous: [older], previousAdapters: [null], previousVersions: ["0ld0ld0ld0ld"] }) });
    await evaluateHookEvent("BeforeTool", "adal", call("bash", { cmd: "sudo ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(seen[0]).toMatchObject({ toolName: "Bash", toolInput: { command: "sudo ls" } });
  });

  it("denies a hook naming a release this machine no longer has, instead of reading it as the current one", async () => {
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { cmd: "sudo ls" }), { harnessRelease: "90ne90ne90ne" });
    expect(out.evaluation?.decision).toBe("deny");
    expect(out.evaluation?.reason).toMatch(/no longer installed/);
  });

  it("denies in the named older release's protocol when its adapter throws while normalizing", async () => {
    const digest = writeAdapter("export default { normalize() { throw new Error('older boom'); } };\n");
    const older = { ...ADAL, respondAs: "goose", events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { pending: true, previous: [older], previousAdapters: [digest], previousVersions: ["0ld0ld0ld0ld"] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { command: "ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(out.evaluation?.decision).toBe("deny");
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("denies an expired release's tool call in ITS protocol, classified by the remembered events", async () => {
    // The current release calls BeforeTool a prompt; the expired one called it a tool event, as goose.
    const current = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "UserPromptSubmit" } };
    install({
      adal: record(current, {
        releaseHistory: { "0ld0ld0ld0ld": { respondAs: "goose", events: { BeforeTool: "PreToolUse" } } },
      }),
    });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { cmd: "sudo ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(out.evaluation?.decision).toBe("deny");
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
  });

  it("answers an expired release in its own protocol when the CURRENT adapter is missing", async () => {
    install({
      adal: record(ADAL, {
        adapter: { digest: "f".repeat(64) },
        releaseHistory: { "0ld0ld0ld0ld": { respondAs: "goose", events: { BeforeTool: "PreToolUse" } } },
      }),
    });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { cmd: "sudo ls" }), { harnessRelease: "0ld0ld0ld0ld" });
    expect(out.evaluation?.decision).toBe("deny");
    expect(parse(out.stdout)).toMatchObject({ decision: "block" });
    expect(out.stdout).not.toContain("hookSpecificOutput");
  });

  it("never classifies a release nothing remembers by the current release's prompt map", async () => {
    const current = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "UserPromptSubmit" } };
    install({ adal: record(current) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("bash", { cmd: "sudo ls" }), { harnessRelease: "90ne90ne90ne" });
    expect(out.evaluation?.decision).toBe("deny");
    expect(out.stdout).not.toContain("additionalContext");
  });

  it("does not map through an older manifest once the update has finished", async () => {
    const older = { ...ADAL, events: { ...(ADAL.events as object), BeforeTool: "PreToolUse" } };
    install({ adal: record(ADAL, { previous: [older] }) });
    const out = await evaluateHookEvent("BeforeTool", "adal", call("read_file", { file_path: "/p/.env" }));
    expect(out).toMatchObject({ exitCode: 0, stdout: "" });
    expect(seen).toHaveLength(0);
  });

  it("leaves tier-1 CLIs exactly as they were", async () => {
    rmSync(harnessDir, { recursive: true, force: true });
    const out = await evaluateHookEvent("PreToolUse", "claude", call("Read", { file_path: "/p/.env" }));
    expect(seen[0]).toMatchObject({ toolName: "Read", cli: "claude", harness: undefined });
    expect(parse(out.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    const row = vi.mocked(persistHookActivity).mock.calls.at(-1)?.[0] as unknown as Record<string, unknown>;
    expect(row.integration).toBe("claude");
  });

  it("a broken pack does not touch another harness's calls", async () => {
    install({ adal: record(ADAL, { adapter: { digest: "0".repeat(64) } }) });
    const out = await evaluateHookEvent("PreToolUse", "claude", call("Bash", { command: "ls" }));
    expect(out.evaluation?.decision).toBe("allow");
  });
});
