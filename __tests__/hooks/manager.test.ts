// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { globalPolicyConfigFile } from "../../src/hooks/fp-home";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execSync: vi.fn(),
}));
// Agent configs are written through the crash-safe writer (temp file, fsync,
// rename). This suite mocks node:fs wholesale and asserts on writeFileSync, so
// route that writer to the mocked writeFileSync: every assertion below is about
// WHAT is written where, which is unchanged. The writer itself is covered by
// safe-config-write.test.ts against a real filesystem.
vi.mock("../../src/hooks/safe-config-write", async () => {
  const fs = await import("node:fs");
  const { dirname } = await import("node:path");
  return {
    writeConfigFileAtomic: (path: string, content: string) => {
      fs.mkdirSync(dirname(path), { recursive: true });
      fs.writeFileSync(path, content, "utf8");
    },
    configBackupPath: (path: string) => `${path}.failproofai-backup`,
  };
});

vi.mock("../../src/hooks/hooks-config", () => ({
  readHooksConfig: vi.fn(() => ({ enabledPolicies: [] })),
  // listHooks resolves the project root by walking up to the nearest
  // `.failproofai` marker, the same way enforcement does. The real function
  // hits the filesystem; for these tests the cwd IS the project root.
  findProjectConfigDir: vi.fn((start: string) => start),
  readMergedHooksConfig: vi.fn(() => ({ enabledPolicies: [] })),
  configuredCustomPolicyPaths: vi.fn((config: { customPoliciesPaths?: string[]; customPoliciesPath?: string }) =>
    config.customPoliciesPaths ?? (config.customPoliciesPath ? [config.customPoliciesPath] : [])),
  writeHooksConfig: vi.fn(),
  readScopedHooksConfig: vi.fn(() => ({ enabledPolicies: [] })),
  projectEnabledPolicies: vi.fn(() => []),
  writeScopedHooksConfig: vi.fn(),
  getConfigPathForScope: vi.fn((scope: string, cwd?: string) => {
    if (scope === "user") return globalPolicyConfigFile();
    if (scope === "local") return `${cwd ?? process.cwd()}/.failproofai/policies-config.local.json`;
    return `${cwd ?? process.cwd()}/.failproofai/policies-config.json`;
  }),
}));

// The pack layer, mocked so `installHooks` cannot reach a real manifest or the
// network. `addPack` FETCHES — it is the one path in `policies --install` that
// needs it — and the tests below assert precisely that a bare `--install` never
// gets there.
vi.mock("../../src/hooks/pack-store", () => ({
  CORE_SOURCE: "FailproofAI/policies",
  addPack: vi.fn(() => Promise.resolve()),
  setPackPolicyEnabled: vi.fn(() => true),
}));

vi.mock("../../src/hooks/pack-manifest", () => ({
  hasInstalledPacks: vi.fn(() => false),
  hasInstalledRegexPacks: vi.fn(() => false),
  readInstalledPacks: vi.fn(() => ({ packs: [], errors: [] })),
}));

vi.mock("../../src/hooks/hook-telemetry", () => ({
  trackHookEvent: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../src/hooks/daemon-service", () => ({
  probeDaemonPolicyEvaluation: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("../../lib/telemetry-id", () => ({
  getInstanceId: vi.fn(() => "test-instance-id"),
  hashToId: vi.fn((raw: string) => `hashed:${raw}`),
}));

vi.mock("../../src/hooks/custom-hooks-loader", () => ({
  loadCustomHooks: vi.fn(() => Promise.resolve([])),
  discoverPolicyFiles: vi.fn(() => []),
}));

const USER_SETTINGS_PATH = resolve(homedir(), ".claude", "settings.json");
const PROJECT_SETTINGS_PATH = resolve(process.cwd(), ".claude", "settings.json");
const LOCAL_SETTINGS_PATH = resolve(process.cwd(), ".claude", "settings.local.json");

// Self Reports MCP registration has its own suite (self-report-install.test.ts);
// here only the calls into it are checked.
vi.mock("../../src/hooks/self-report-install", () => ({
  syncSelfReportMcp: vi.fn(() => []),
  removeSelfReportMcp: vi.fn(() => []),
  selfReportSyncLines: vi.fn(() => []),
  selfReportSummary: vi.fn(() => null),
}));

describe("hooks/manager", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(execSync).mockReturnValue("/usr/local/bin/failproofai\n");
    vi.spyOn(console, "log").mockImplementation(() => {});
    // `listHooks` prints one block through `process.stdout` rather than a
    // console.log per line. These tests read their output from console.log's
    // recorded calls, so the stream feeds that same recorder — one line per
    // call, exactly as before — instead of the assertions being rewritten.
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      for (const line of String(chunk).split("\n")) console.log(line);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("installHooks", () => {
    it("refuses to enable Hermes before a daemon proves native policy evaluation support", async () => {
      const { probeDaemonPolicyEvaluation } = await import("../../src/hooks/daemon-service");
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(probeDaemonPolicyEvaluation).mockResolvedValue(false);

      const { installHooks } = await import("../../src/hooks/manager");
      await expect(
        installHooks(undefined, "user", undefined, false, undefined, undefined, false, ["hermes"]),
      ).rejects.toThrow("failproofai config");

      expect(writeScopedHooksConfig).not.toHaveBeenCalled();
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("enforces daemon readiness from integration metadata rather than a Hermes ID check", async () => {
      const { probeDaemonPolicyEvaluation } = await import("../../src/hooks/daemon-service");
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      const { claudeCode } = await import("../../src/hooks/integrations");
      const previous = claudeCode.requiresHealthyDaemon;
      claudeCode.requiresHealthyDaemon = true;
      vi.mocked(probeDaemonPolicyEvaluation).mockResolvedValue(false);

      try {
        const { installHooks } = await import("../../src/hooks/manager");
        await expect(
          installHooks(undefined, "user", undefined, false, undefined, undefined, false, ["claude"]),
        ).rejects.toThrow("Claude Code requires a compatible failproofaid daemon with native policy evaluation");
      } finally {
        claudeCode.requiresHealthyDaemon = previous;
      }

      expect(writeScopedHooksConfig).not.toHaveBeenCalled();
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    // 28, not 29: WorktreeCreate is deliberately not installed — Claude uses it
    // as a worktree-PATH PROVIDER (first hook's stdout becomes the directory),
    // and our silent-on-allow contract broke `claude --worktree` for every user.
    it("installs hooks for all 28 installed event types into empty settings", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks();

      expect(writeFileSync).toHaveBeenCalledOnce();
      const [path, content] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(USER_SETTINGS_PATH);

      const written = JSON.parse(content as string);
      expect(Object.keys(written.hooks)).toHaveLength(28);
      expect(written.hooks.WorktreeCreate).toBeUndefined();

      for (const [eventType, matchers] of Object.entries(written.hooks)) {
        expect(matchers).toHaveLength(1);
        const hook = (matchers as Array<{ hooks: Array<Record<string, unknown>> }>)[0].hooks[0];
        expect(hook.__failproofai_hook__).toBe(true);
        expect(hook.type).toBe("command");
        expect(hook.timeout).toBe(60);
        expect(hook.command).toBe(`"/usr/local/bin/failproofai" --hook ${eventType} --agent-scope user`);
      }
    });

    it("syncs the Self Reports MCP server for the agents it just hooked, with the hooks' binary", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const sr = await import("../../src/hooks/self-report-install");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks();

      expect(sr.syncSelfReportMcp).toHaveBeenCalledWith({
        quiet: true,
        alsoHooked: ["claude"],
        binaryPath: "/usr/local/bin/failproofai",
      });
    });

    it("a project-scope install never touches the agents' user-wide MCP configs", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const sr = await import("../../src/hooks/self-report-install");
      vi.mocked(sr.syncSelfReportMcp).mockClear();

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(undefined, "project", "/tmp/some-project");

      expect(sr.syncSelfReportMcp).not.toHaveBeenCalled();
    });

    // `--install` with no names WIRES HOOKS. It does not choose policies, and
    // it used to: a second picker opened here over BUILTIN_POLICIES — the
    // compiled catalog, which is not how policies arrive any more — and wrote
    // its answer to `enabledPolicies`, while every pack records its selection
    // in installed.json. Two enabled-sets, one silently overwriting the other:
    // `policies remove block-env-files` then `policies --install` put
    // block-env-files back on, because the picker pre-ticked from the legacy
    // key and saved all of it again.
    it("interactive install asks nothing and leaves the policy selection alone", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: ["block-sudo"] });

      const { installHooks } = await import("../../src/hooks/manager");
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");

      await installHooks();

      // Written back UNCHANGED — not re-derived, not defaulted, not widened.
      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        { enabledPolicies: ["block-sudo"] },
        "user",
        undefined,
      );
    });

    it("non-interactive: --install-hooks all enables all policies", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");

      await installHooks(["all"]);

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        { enabledPolicies: expect.arrayContaining(["block-sudo", "block-rm-rf", "sanitize-jwt"]) },
        "user",
        undefined,
      );
    });

    it("non-interactive: --install-hooks with specific names", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");

      await installHooks(["block-sudo", "block-rm-rf"]);

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        { enabledPolicies: ["block-sudo", "block-rm-rf"] },
        "user",
        undefined,
      );
    });

    it("non-interactive: rejects unknown policy names", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");

      await expect(installHooks(["block-sudo", "fake-policy"])).rejects.toThrow("Unknown policy name");
    });

    // The other half of the same bug: `fromPack` is ADDITIVE — it can switch a
    // policy on and never off — so re-applying whatever sat in `enabledPolicies`
    // resurrected a policy the user had deliberately removed. Nothing writes
    // pack selections to that key any more, so anything left in it is a
    // leftover from before packs, kept for the migration shim. A leftover is
    // not a decision.
    it("does not push the legacy enabled list back into an installed pack", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: ["block-sudo", "block-env-files"],
      });
      const { addPack, setPackPolicyEnabled } = await import("../../src/hooks/pack-store");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks();

      expect(addPack).not.toHaveBeenCalled();
      expect(setPackPolicyEnabled).not.toHaveBeenCalled();
    });

    // A `failproofai/<name>` carried from an older config, or a stale name, used
    // to reach the pack's `only` verbatim, which refuses the whole install.
    it("hands the pack bare, known names only, whatever the saved config spelled", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: ["failproofai/block-rm-rf", "block-sudoo"],
      });
      const { addPack } = await import("../../src/hooks/pack-store");
      vi.mocked(addPack).mockClear();

      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const { installHooks } = await import("../../src/hooks/manager");
        await installHooks(["block-sudo"]);
        // And the stale `block-sudoo` is not announced as enabled.
        const out = log.mock.calls.map((c) => String(c[0])).join("\n");
        expect(out).toMatch(/Enabled 2 policies: block-rm-rf, block-sudo/);
        expect(out).not.toMatch(/block-sudoo|failproofai\/block-rm-rf/);
      } finally {
        log.mockRestore();
      }

      expect(addPack).toHaveBeenCalledWith(expect.any(String), { only: ["block-rm-rf", "block-sudo"] });
    });

    // With only somebody else's pack installed, switching nothing on and
    // announcing the name enabled would enforce nothing: ours is fetched for
    // the names that pack lacks, and a name it carries is switched on in it.
    it("fetches ours for names an installed third-party pack lacks, and switches on the ones it carries", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const manifest = await import("../../src/hooks/pack-manifest");
      vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(true);
      vi.mocked(manifest.readInstalledPacks).mockReturnValue({
        packs: [{ id: "acme/guards", policies: [{ name: "block-sudo" }] }],
        errors: [],
      } as never);
      const { addPack, setPackPolicyEnabled } = await import("../../src/hooks/pack-store");
      vi.mocked(addPack).mockClear();
      vi.mocked(setPackPolicyEnabled).mockClear();
      vi.mocked(setPackPolicyEnabled).mockReturnValue({ ok: true } as never);
      try {
        const { installHooks } = await import("../../src/hooks/manager");
        await installHooks(["block-sudo", "block-rm-rf"]);
        expect(setPackPolicyEnabled).toHaveBeenCalledWith("acme/guards", "block-sudo", true);
        expect(addPack).toHaveBeenCalledWith(expect.any(String), { only: ["block-rm-rf"] });
      } finally {
        vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(false);
        vi.mocked(manifest.readInstalledPacks).mockReturnValue({ packs: [], errors: [] });
        vi.mocked(setPackPolicyEnabled).mockReturnValue(true as never);
      }
    });

    // A name carried from the saved config, which an installed observe-mode pack
    // declares: observe packs log and never decide, so ours is fetched for it.
    it("does not count an observe-mode pack as providing a carried name: ours is fetched for it", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: ["block-rm-rf"] });
      const manifest = await import("../../src/hooks/pack-manifest");
      vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(true);
      vi.mocked(manifest.readInstalledPacks).mockReturnValue({
        packs: [{ id: "acme/watch", effect: "observe", policies: [{ name: "block-rm-rf" }] }],
        errors: [],
      } as never);
      const { addPack } = await import("../../src/hooks/pack-store");
      vi.mocked(addPack).mockClear();
      try {
        const { installHooks } = await import("../../src/hooks/manager");
        await installHooks(["block-sudo"]);
        expect(addPack).toHaveBeenCalledWith(expect.any(String), { only: ["block-rm-rf", "block-sudo"] });
      } finally {
        vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: [] });
        vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(false);
        vi.mocked(manifest.readInstalledPacks).mockReturnValue({ packs: [], errors: [] });
      }
    });

    it("does not announce a policy it could not switch on in the installed pack, and exits non-zero", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: ["block-rm-rf"] });
      const manifest = await import("../../src/hooks/pack-manifest");
      vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(true);
      vi.mocked(manifest.readInstalledPacks).mockReturnValue({
        packs: [{ id: "acme/guards", policies: [{ name: "block-rm-rf" }] }],
        errors: [],
      } as never);
      const { setPackPolicyEnabled } = await import("../../src/hooks/pack-store");
      vi.mocked(setPackPolicyEnabled).mockReturnValue({ ok: false, reason: "installed.json is unreadable" } as never);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const savedExit = process.exitCode;
      try {
        const { installHooks } = await import("../../src/hooks/manager");
        // `block-sudo` is in no installed pack, so the classifier passes it on;
        // `block-rm-rf` is carried from the saved config, and acme/guards
        // carries it, so this step tries to switch it on there and fails.
        // Thrown after the hooks are written, so both CLI callers exit non-zero.
        await expect(installHooks(["block-sudo"])).rejects.toThrow(/policy pack was not installed/);
        const out = log.mock.calls.map((c) => String(c[0])).join("\n");
        expect(out).toMatch(/Couldn't turn on block-rm-rf in acme\/guards \(installed\.json is unreadable\)/);
        expect(out).not.toMatch(/Enabled \d+ polic/);
      } finally {
        log.mockRestore();
        process.exitCode = savedExit;
        vi.mocked(setPackPolicyEnabled).mockReturnValue(true as never);
        vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: [] });
        vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(false);
        vi.mocked(manifest.readInstalledPacks).mockReturnValue({ packs: [], errors: [] });
      }
    });

    it("fetches nothing when an installed pack carries every requested name", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const manifest = await import("../../src/hooks/pack-manifest");
      vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(true);
      vi.mocked(manifest.readInstalledPacks).mockReturnValue({
        packs: [{ id: "FailproofAI/policies", policies: [{ name: "block-sudo" }, { name: "block-rm-rf" }] }],
        errors: [],
      } as never);
      const { addPack, setPackPolicyEnabled } = await import("../../src/hooks/pack-store");
      vi.mocked(addPack).mockClear();
      vi.mocked(setPackPolicyEnabled).mockClear();
      vi.mocked(setPackPolicyEnabled).mockReturnValue({ ok: true } as never);
      try {
        const { installHooks } = await import("../../src/hooks/manager");
        await installHooks(["block-rm-rf"]);
        expect(addPack).not.toHaveBeenCalled();
        expect(setPackPolicyEnabled).toHaveBeenCalledWith("FailproofAI/policies", "block-rm-rf", true);
      } finally {
        vi.mocked(manifest.hasInstalledRegexPacks).mockReturnValue(false);
        vi.mocked(manifest.readInstalledPacks).mockReturnValue({ packs: [], errors: [] });
        vi.mocked(setPackPolicyEnabled).mockReturnValue(true as never);
      }
    });

    // Nothing enforces a name in config without a pack behind it any more, so a
    // failed fetch must not be reported as enabled policies.
    it("does not report policies enabled when the pack cannot be fetched, and exits non-zero", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { addPack } = await import("../../src/hooks/pack-store");
      vi.mocked(addPack).mockRejectedValueOnce(new Error("getaddrinfo ENOTFOUND github.com"));
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const savedExit = process.exitCode;
      try {
        const { installHooks } = await import("../../src/hooks/manager");
        // Thrown after the hooks are written, so both CLI callers exit non-zero.
        await expect(installHooks(["block-sudo"])).rejects.toThrow(/policy pack was not installed/);
        const out = log.mock.calls.map((c) => String(c[0])).join("\n");
        expect(out).toMatch(/Couldn't fetch the policy pack \(getaddrinfo ENOTFOUND github\.com\), so this policy is not enforced/);
        expect(out).not.toMatch(/Enabled 1 policy/);
      } finally {
        log.mockRestore();
        process.exitCode = savedExit;
      }
    });

    it("preserves existing non-failproofai hooks", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const existingSettings = {
        hooks: {
          PreToolUse: [
            {
              hooks: [
                { type: "command", command: "my-custom-hook", timeout: 5000 },
              ],
            },
          ],
        },
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(existingSettings));

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks();

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      expect(written.hooks.PreToolUse).toHaveLength(2);
      expect(written.hooks.PreToolUse[0].hooks[0].command).toBe("my-custom-hook");
      expect(written.hooks.PreToolUse[1].hooks[0].__failproofai_hook__).toBe(true);
    });

    it("re-install updates existing failproofai hooks without duplicating", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const existingSettings = {
        hooks: {
          PreToolUse: [
            {
              hooks: [
                {
                  type: "command",
                  command: "/old/path/failproofai --hook PreToolUse",
                  timeout: 10_000,
                  __failproofai_hook__: true,
                },
              ],
            },
          ],
        },
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(existingSettings));

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks();

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      expect(written.hooks.PreToolUse).toHaveLength(1);
      expect(written.hooks.PreToolUse[0].hooks[0].command).toBe(
        '"/usr/local/bin/failproofai" --hook PreToolUse --agent-scope user',
      );
    });

    it("creates settings file when none exists", async () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks();

      expect(writeFileSync).toHaveBeenCalledOnce();
      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);
      expect(Object.keys(written.hooks)).toHaveLength(28);
    });

    it("uses 'where' on Windows and handles multi-line output", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      vi.mocked(execSync).mockReturnValue("C:\\Program Files\\failproofai\\failproofai.exe\nC:\\other\\failproofai.exe\n");
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks();

      expect(execSync).toHaveBeenCalledWith("where failproofai", { encoding: "utf8" });

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);
      const hook = written.hooks.PreToolUse[0].hooks[0];
      expect(hook.command).toBe('"C:\\Program Files\\failproofai\\failproofai.exe" --hook PreToolUse --agent-scope user');

      Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    });

    it("throws when failproofai binary is not found", async () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });

      const { installHooks } = await import("../../src/hooks/manager");
      await expect(installHooks()).rejects.toThrow("failproofai binary not found");
    });

    it("default scope is user", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"]);

      const [path] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(USER_SETTINGS_PATH);
    });

    it("install at project scope writes to {cwd}/.claude/settings.json", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "project");

      const [path] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(PROJECT_SETTINGS_PATH);
    });

    it("project scope uses portable npx -y failproofai command for all event types", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "project");

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      for (const [eventType, matchers] of Object.entries(written.hooks)) {
        const hook = (matchers as Array<{ hooks: Array<Record<string, unknown>> }>)[0].hooks[0];
        expect(hook.command).toBe(`npx -y failproofai --hook ${eventType} --agent-scope project`);
      }
    });

    it("user scope uses absolute binary path, not npx", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "user");

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      const hook = written.hooks.PreToolUse[0].hooks[0];
      expect(hook.command).toBe('"/usr/local/bin/failproofai" --hook PreToolUse --agent-scope user');
    });

    it("local scope uses absolute binary path, not npx", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "local");

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      const hook = written.hooks.PreToolUse[0].hooks[0];
      expect(hook.command).toBe('"/usr/local/bin/failproofai" --hook PreToolUse --agent-scope local');
    });

    it("re-install on project scope migrates absolute-path hooks to npx format", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const existingSettings = {
        hooks: {
          PreToolUse: [
            {
              hooks: [
                {
                  type: "command",
                  command: '"/old/path/failproofai" --hook PreToolUse',
                  timeout: 10_000,
                  __failproofai_hook__: true,
                },
              ],
            },
          ],
        },
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(existingSettings));

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "project");

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      expect(written.hooks.PreToolUse[0].hooks[0].command).toBe(
        "npx -y failproofai --hook PreToolUse --agent-scope project",
      );
    });

    it("detects npx-format hooks as failproofai hooks (legacy fallback without marker)", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const settings = {
        hooks: {
          PreToolUse: [{
            hooks: [{
              type: "command",
              command: "npx -y failproofai --hook PreToolUse",
              timeout: 60000,
            }],
          }],
        },
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(settings));

      const { hooksInstalledInSettings } = await import("../../src/hooks/manager");
      expect(hooksInstalledInSettings("project")).toBe(true);
    });

    it("project scope console output shows portable command info", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "project");

      const logs = vi.mocked(console.log).mock.calls.map((c) => c[0]);
      expect(logs.some((l: unknown) => typeof l === "string" && (l as string).includes("npx -y failproofai"))).toBe(true);
      expect(logs.some((l: unknown) => typeof l === "string" && (l as string).includes("committed to git"))).toBe(true);
      expect(logs.some((l: unknown) => typeof l === "string" && /^ {2}binary +\S/.test(l as string))).toBe(false);
    });

    it("install at local scope writes to {cwd}/.claude/settings.local.json", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "local");

      const [path] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(LOCAL_SETTINGS_PATH);
    });

    it("install with cwd writes to that directory's .claude/settings.json", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "project", "/tmp/my-project");

      const [path] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(resolve("/tmp/my-project", ".claude", "settings.json"));
    });

    it("install with cwd at local scope writes to that directory", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "local", "/tmp/my-project");

      const [path] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(resolve("/tmp/my-project", ".claude", "settings.local.json"));
    });

    it("install with cwd at user scope ignores cwd", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "user", "/tmp/my-project");

      const [path] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(USER_SETTINGS_PATH);
    });

    it("warns when hooks exist in another scope", async () => {
      // Mock: project scope has existing hooks, installing to user scope
      vi.mocked(existsSync).mockImplementation((p) => {
        return p === PROJECT_SETTINGS_PATH || p === USER_SETTINGS_PATH;
      });
      const projectSettings = {
        hooks: {
          PreToolUse: [{
            hooks: [{ type: "command", command: "failproofai --hook PreToolUse", timeout: 10000, __failproofai_hook__: true }],
          }],
        },
      };
      vi.mocked(readFileSync).mockImplementation((p) => {
        if (p === PROJECT_SETTINGS_PATH) return JSON.stringify(projectSettings);
        return "{}";
      });

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(["all"], "user");

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining("Hooks are also installed at"),
      );
    });

    it("names the CLAUDE_CONFIG_DIR settings file in the other-scope warning", async () => {
      const configDir = resolve("/tmp/claude-work");
      const userSettings = resolve(configDir, "settings.json");
      vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
      try {
        vi.mocked(existsSync).mockImplementation((p) => p === userSettings);
        const userHooks = {
          hooks: {
            PreToolUse: [{
              hooks: [{ type: "command", command: "failproofai --hook PreToolUse", timeout: 10000, __failproofai_hook__: true }],
            }],
          },
        };
        vi.mocked(readFileSync).mockImplementation((p) => {
          if (p === userSettings) return JSON.stringify(userHooks);
          return "{}";
        });

        const { installHooks } = await import("../../src/hooks/manager");
        await installHooks(["all"], "project");

        const output = vi.mocked(console.log).mock.calls.map((c) => String(c[0])).join("\n");
        expect(output).toContain(`user (${userSettings})`);
        expect(output).not.toContain("~/.claude/settings.json");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("fires hooks_installed telemetry with correct properties", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { installHooks } = await import("../../src/hooks/manager");
      const { trackHookEvent } = await import("../../src/hooks/hook-telemetry");

      await installHooks(["block-sudo", "block-rm-rf"], "user");

      expect(trackHookEvent).toHaveBeenCalledWith(
        "test-instance-id",
        "hooks_installed",
        expect.objectContaining({
          scope: "user",
          policies: ["block-sudo", "block-rm-rf"],
          policy_count: 2,
          platform: expect.any(String),
          arch: expect.any(String),
          os_release: expect.any(String),
          hostname_hash: expect.any(String),
        }),
      );
    });

    it("saves resolved absolute customPoliciesPath when customPoliciesPath provided", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
      vi.mocked(loadCustomHooks).mockResolvedValue([
        { name: "test-hook", fn: async () => ({ decision: "allow" as const }) },
      ]);

      const { installHooks } = await import("../../src/hooks/manager");
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");

      await installHooks(["block-sudo"], "user", undefined, false, undefined, "/tmp/my-hooks.js");

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          customPoliciesPaths: [resolve("/tmp/my-hooks.js")],
        }),
        "user",
        undefined,
      );
      const logs = vi.mocked(console.log).mock.calls.map((c) => c[0]);
      expect(logs.some((l: unknown) => typeof l === "string" && l.includes(resolve("/tmp/my-hooks.js")))).toBe(true);
    });

    // Installing with --custom is ADDITIVE, mirroring enabledPolicies in the
    // same function. Replacing was the surprising half of the old single-path
    // field: `-c a` then `-c b` left only `b`, and nothing said `a` had stopped
    // applying — the policies just quietly went inert.
    it("adds to the configured paths instead of replacing them", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
      vi.mocked(loadCustomHooks).mockResolvedValue([
        { name: "test-hook", fn: async () => ({ decision: "allow" as const }) },
      ]);
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: [],
        customPoliciesPaths: [resolve("/tmp/a.js")],
      });

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks([], "user", undefined, false, undefined, "/tmp/b.js");

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          customPoliciesPaths: [resolve("/tmp/a.js"), resolve("/tmp/b.js")],
        }),
        "user",
        undefined,
      );
    });

    it("replace: true rewrites the policy set without touching custom or convention policies", async () => {
      // What the configure wizard's Recommended path relies on. `replace: true`
      // makes the given list the whole enabled set — which is the point, since
      // unticking a policy has to remove it — but it must NOT reach the two
      // things a user configured separately:
      //
      //   • customPoliciesPaths — explicit `-c` files. Wiping them would stop
      //     policies loading that the user never touched in this run.
      //   • customPoliciesEnabled — the convention-discovery flag for
      //     `.failproofai/policies/*.mjs`. Writing `false` here would disable
      //     every one of those files as a side effect of choosing a preset.
      //
      // Both survive because the wizard passes no `customPoliciesPath` and
      // `removeCustomHooks: false`, so neither branch that rewrites them runs
      // and `{...previousConfig}` carries them through. That is load-bearing
      // rather than incidental, so it is asserted.
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: ["block-kubectl"],
        customPoliciesPaths: [resolve("/tmp/mine.js")],
        customPoliciesEnabled: true,
      });

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks(
        ["block-sudo", "block-rm-rf"],
        "user",
        undefined,
        false,
        "configure-wizard",
        undefined,
        false,
        ["claude"],
        { replace: true, quiet: true },
      );

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          // Replaced, as asked — block-kubectl is gone.
          enabledPolicies: ["block-sudo", "block-rm-rf"],
          // Preserved, untouched.
          customPoliciesPaths: [resolve("/tmp/mine.js")],
          customPoliciesEnabled: true,
        }),
        "user",
        undefined,
      );
    });

    it("does not duplicate a path that is already configured", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
      vi.mocked(loadCustomHooks).mockResolvedValue([
        { name: "test-hook", fn: async () => ({ decision: "allow" as const }) },
      ]);
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: [],
        customPoliciesPaths: [resolve("/tmp/a.js")],
      });

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks([], "user", undefined, false, undefined, "/tmp/a.js");

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({ customPoliciesPaths: [resolve("/tmp/a.js")] }),
        "user",
        undefined,
      );
    });

    // A carried-over path whose file was deleted must not make every future
    // install fail — the strict validation below would exit(1) on it.
    it("drops a carried-over path whose file no longer exists", async () => {
      vi.mocked(readFileSync).mockReturnValue("{}");
      vi.mocked(existsSync).mockImplementation((p: unknown) => String(p) !== resolve("/tmp/gone.js"));
      const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
      vi.mocked(loadCustomHooks).mockResolvedValue([
        { name: "test-hook", fn: async () => ({ decision: "allow" as const }) },
      ]);
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: [],
        customPoliciesPaths: [resolve("/tmp/gone.js")],
      });

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks([], "user", undefined, false, undefined, "/tmp/b.js");

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({ customPoliciesPaths: [resolve("/tmp/b.js")] }),
        "user",
        undefined,
      );
    });

    // The configure wizard passes replace=true so its selection is authoritative.
    it("replaces rather than adds when replace is set", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
      vi.mocked(loadCustomHooks).mockResolvedValue([
        { name: "test-hook", fn: async () => ({ decision: "allow" as const }) },
      ]);
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: [],
        customPoliciesPaths: [resolve("/tmp/a.js")],
      });

      const { installHooks } = await import("../../src/hooks/manager");
      await installHooks([], "user", undefined, false, undefined, "/tmp/b.js", false, undefined, { replace: true });

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({ customPoliciesPaths: [resolve("/tmp/b.js")] }),
        "user",
        undefined,
      );
    });

    it("validates and saves multiple explicit custom policy paths", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
      vi.mocked(loadCustomHooks).mockResolvedValue([
        { name: "test-hook", fn: async () => ({ decision: "allow" as const }) },
      ]);
      const { installHooks } = await import("../../src/hooks/manager");
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");

      await installHooks(["block-sudo"], "user", undefined, false, undefined, ["/tmp/a.js", "/tmp/b.js"]);

      expect(loadCustomHooks).toHaveBeenCalledTimes(2);
      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({ customPoliciesPaths: [resolve("/tmp/a.js"), resolve("/tmp/b.js")] }),
        "user",
        undefined,
      );
    });

    it("treats an empty custom policy path array as absent", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: ["block-sudo"],
        customPoliciesPath: "/tmp/legacy.js",
      });
      const { loadCustomHooks } = await import("../../src/hooks/custom-hooks-loader");
      const { installHooks } = await import("../../src/hooks/manager");

      await installHooks(["block-sudo"], "user", undefined, false, undefined, []);

      expect(loadCustomHooks).not.toHaveBeenCalled();
      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        expect.objectContaining({ customPoliciesPath: "/tmp/legacy.js" }),
        "user",
        undefined,
      );
    });

    it("clears customPoliciesPath when removeCustomHooks is true", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: ["block-sudo"],
        customPoliciesPath: "/tmp/old-hooks.js",
      });

      const { installHooks } = await import("../../src/hooks/manager");

      await installHooks(["block-sudo"], "user", undefined, false, undefined, undefined, true);

      const [[written]] = vi.mocked(writeScopedHooksConfig).mock.calls;
      expect((written as unknown as Record<string, unknown>).customPoliciesPath).toBeUndefined();
      expect((written as unknown as Record<string, unknown>).customPoliciesPaths).toBeUndefined();
      const logs = vi.mocked(console.log).mock.calls.map((c) => c[0]);
      expect(logs.some((l: unknown) => typeof l === "string" && l.includes("Custom hooks path cleared"))).toBe(true);
    });
  });

  describe("removeHooks", () => {
    it("removes the Self Reports MCP server for the agents whose user-scope hooks go", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      const sr = await import("../../src/hooks/self-report-install");
      const { removeHooks } = await import("../../src/hooks/manager");

      await removeHooks(undefined, "all", undefined, { cli: ["claude", "codex"] });
      expect(sr.removeSelfReportMcp).toHaveBeenCalledWith({ agents: ["claude", "codex"], quiet: true });

      vi.mocked(sr.removeSelfReportMcp).mockClear();
      await removeHooks(undefined, "project", undefined, { cli: ["claude"] });
      expect(sr.removeSelfReportMcp).not.toHaveBeenCalled();

      await removeHooks(["block-sudo"], "user", undefined, { cli: ["claude"] });
      expect(sr.removeSelfReportMcp).not.toHaveBeenCalled();
    });

    it("removes only failproofai hooks, preserving others", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const settings = {
        hooks: {
          PreToolUse: [
            {
              hooks: [
                { type: "command", command: "my-custom-hook", timeout: 5000 },
              ],
            },
            {
              hooks: [
                {
                  type: "command",
                  command: "/usr/local/bin/failproofai --hook PreToolUse",
                  timeout: 10_000,
                  __failproofai_hook__: true,
                },
              ],
            },
          ],
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: "/usr/local/bin/failproofai --hook SessionStart",
                  timeout: 10_000,
                  __failproofai_hook__: true,
                },
              ],
            },
          ],
        },
        someOtherSetting: true,
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(settings));

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks();

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      expect(written.hooks.PreToolUse).toHaveLength(1);
      expect(written.hooks.PreToolUse[0].hooks[0].command).toBe("my-custom-hook");
      expect(written.hooks.SessionStart).toBeUndefined();
      expect(written.someOtherSetting).toBe(true);
    });

    it("removes legacy failproofai hooks that lack the __failproofai_hook__ marker", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const settings = {
        hooks: {
          PreToolUse: [
            {
              hooks: [
                { type: "command", command: "other-tool --check", timeout: 5000 },
                // Legacy entry: command matches but no marker
                { type: "command", command: "/usr/local/bin/failproofai --hook PreToolUse", timeout: 60_000 },
              ],
            },
          ],
          SessionStart: [
            {
              hooks: [
                { type: "command", command: "failproofai --hook SessionStart", timeout: 60_000 },
              ],
            },
          ],
        },
        someOtherSetting: true,
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(settings));

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks();

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      // Legacy failproofai hook removed; other-tool hook preserved
      expect(written.hooks.PreToolUse).toHaveLength(1);
      expect(written.hooks.PreToolUse[0].hooks[0].command).toBe("other-tool --check");

      // SessionStart fully removed (was only legacy failproofai hook)
      expect(written.hooks.SessionStart).toBeUndefined();
      expect(written.someOtherSetting).toBe(true);
    });

    it("removes hooks object when empty after cleanup", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const settings = {
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: "/usr/local/bin/failproofai --hook SessionStart",
                  timeout: 10_000,
                  __failproofai_hook__: true,
                },
              ],
            },
          ],
        },
        someOtherSetting: true,
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(settings));

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks();

      const [, content] = vi.mocked(writeFileSync).mock.calls[0];
      const written = JSON.parse(content as string);

      expect(written.hooks).toBeUndefined();
      expect(written.someOtherSetting).toBe(true);
    });

    it("refuses to disable the alwaysOn self-protection policy", async () => {
      // Stripping it from enabledPolicies writes fine and changes nothing:
      // `registerBuiltinPolicies` registers it regardless. Reporting success
      // would tell the operator a policy is off while it keeps denying.
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { removeHooks } = await import("../../src/hooks/manager");

      await expect(removeHooks(["block-failproofai-commands"])).rejects.toThrow(
        "Cannot disable: block-failproofai-commands",
      );
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("still disables an ordinary policy alongside the refusal check", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue("{}");

      const { removeHooks } = await import("../../src/hooks/manager");
      await expect(removeHooks(["block-sudo"])).resolves.not.toThrow();
    });

    it("handles missing settings file gracefully", async () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks();

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining("No settings file found"),
      );
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("handles settings with no hooks key", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue('{"someOtherSetting": true}');

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks();

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining("No hooks found"),
      );
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("removes specific policies from config when names provided", async () => {
      const { readScopedHooksConfig, writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: ["block-sudo", "block-rm-rf", "sanitize-jwt"],
      });

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks(["block-sudo"]);

      expect(writeScopedHooksConfig).toHaveBeenCalledWith(
        { enabledPolicies: ["block-rm-rf", "sanitize-jwt"] },
        "user",
        undefined,
      );
      // Should NOT write to settings file
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("warns about policies not currently enabled", async () => {
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: ["block-sudo"] });

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks(["block-rm-rf"]);

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining("not currently enabled"),
      );
    });

    it("remove with scope: 'all' removes from all files", async () => {
      const hooksPayload = (event: string) => ({
        hooks: {
          [event]: [{
            hooks: [{
              type: "command",
              command: `/usr/local/bin/failproofai --hook ${event}`,
              timeout: 10_000,
              __failproofai_hook__: true,
            }],
          }],
        },
      });

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((p) => {
        if (p === USER_SETTINGS_PATH) return JSON.stringify(hooksPayload("SessionStart"));
        if (p === PROJECT_SETTINGS_PATH) return JSON.stringify(hooksPayload("PreToolUse"));
        if (p === LOCAL_SETTINGS_PATH) return JSON.stringify(hooksPayload("PostToolUse"));
        return "{}";
      });

      // Mock scoped config reads so the clear-all logic finds something to clear
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: ["block-sudo"] });

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks(undefined, "all");

      // Should write to all three settings files
      expect(writeFileSync).toHaveBeenCalledTimes(3);

      // Verify all files had hooks removed
      for (const call of vi.mocked(writeFileSync).mock.calls) {
        const written = JSON.parse(call[1] as string);
        expect(written.hooks).toBeUndefined();
      }

      // Should clear policy config across scopes
      const { writeScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      expect(writeScopedHooksConfig).toHaveBeenCalled();
    });
    it("removeHooks with cwd targets that directory", async () => {
      const customProjectPath = resolve("/tmp/my-project", ".claude", "settings.json");
      vi.mocked(existsSync).mockImplementation((p) => p === customProjectPath);
      const settings = {
        hooks: {
          PreToolUse: [{
            hooks: [{
              type: "command",
              command: "/usr/local/bin/failproofai --hook PreToolUse",
              timeout: 10_000,
              __failproofai_hook__: true,
            }],
          }],
        },
      };
      vi.mocked(readFileSync).mockImplementation((p) => {
        if (p === customProjectPath) return JSON.stringify(settings);
        return "{}";
      });

      const { removeHooks } = await import("../../src/hooks/manager");
      await removeHooks(undefined, "project", "/tmp/my-project");

      expect(writeFileSync).toHaveBeenCalledOnce();
      const [path] = vi.mocked(writeFileSync).mock.calls[0];
      expect(path).toBe(customProjectPath);
    });

    it("fires hooks_removed telemetry for policy-only removal", async () => {
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({
        enabledPolicies: ["block-sudo", "block-rm-rf", "sanitize-jwt"],
      });

      const { removeHooks } = await import("../../src/hooks/manager");
      const { trackHookEvent } = await import("../../src/hooks/hook-telemetry");

      await removeHooks(["block-sudo"]);

      expect(trackHookEvent).toHaveBeenCalledWith(
        "test-instance-id",
        "hooks_removed",
        expect.objectContaining({
          scope: "user",
          removal_mode: "policies",
          policies_removed: ["block-sudo"],
          removed_count: 1,
          platform: expect.any(String),
          arch: expect.any(String),
          os_release: expect.any(String),
          hostname_hash: expect.any(String),
        }),
      );
    });

    it("fires hooks_removed telemetry for full hooks removal", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      const settings = {
        hooks: {
          SessionStart: [{
            hooks: [{
              type: "command",
              command: "/usr/local/bin/failproofai --hook SessionStart",
              timeout: 60_000,
              __failproofai_hook__: true,
            }],
          }],
        },
      };
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(settings));

      // readScopedHooksConfig is module-mocked; configure it to return the policies that
      // were enabled before removal (used in the telemetry policies_removed field).
      const { readScopedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readScopedHooksConfig).mockReturnValue({ enabledPolicies: ["sanitize-jwt", "block-sudo"] });

      const { removeHooks } = await import("../../src/hooks/manager");
      const { trackHookEvent } = await import("../../src/hooks/hook-telemetry");

      await removeHooks(undefined, "user");

      expect(trackHookEvent).toHaveBeenCalledWith(
        "test-instance-id",
        "hooks_removed",
        expect.objectContaining({
          scope: "user",
          removal_mode: "hooks",
          policies_removed: ["sanitize-jwt", "block-sudo"],
          removed_count: expect.any(Number),
          platform: expect.any(String),
          arch: expect.any(String),
          os_release: expect.any(String),
          hostname_hash: expect.any(String),
        }),
      );
    });
  });

  describe("listHooks", () => {
    // The builtin table is gone: this build registers no policy of its own
    // except the always-on guard, which has no row because no listing can switch
    // it off. What the listing renders now — packs, convention files, cloud —
    // is covered against real files in `policies-listing.test.ts`; these keep
    // the mock-level contract that survived.
    it("says nothing is enforcing on an empty machine, without naming policies this build no longer runs", async () => {
      // "nothing installed" became the redesign's generic line and next step
      // (D14, D18) — deliberately; the half that matters here is unchanged.
      const { readMergedHooksConfig } = await import("../../src/hooks/hooks-config");
      vi.mocked(readMergedHooksConfig).mockReturnValue({ enabledPolicies: [] });
      vi.mocked(existsSync).mockReturnValue(false);

      const { listHooks } = await import("../../src/hooks/manager");
      await listHooks();
      const output = vi.mocked(console.log).mock.calls.map((c) => c[0]).join("\n");

      expect(output).toContain("Policies are not enforcing yet.");
      expect(output).toContain("Turn on ours:  failproofai policies add FailproofAI/policies");
      // Naming a builtin here would advertise enforcement that is not happening.
      expect(output).not.toContain("sanitize-jwt");
      expect(output).not.toContain("block-sudo");
    });

    it("warns when hooks exist in multiple scopes", async () => {
      // The screen has one attention line (D14), and "not enforcing" outranks
      // this one — so the machine gets a pack with a policy on, which leaves the
      // scopes as the most severe thing to say.
      const { readMergedHooksConfig } = await import("../../src/hooks/hooks-config");
      const { readInstalledPacks } = await import("../../src/hooks/pack-manifest");
      vi.mocked(readMergedHooksConfig).mockReturnValue({ enabledPolicies: [] });
      vi.mocked(readInstalledPacks).mockReturnValue({
        packs: [
          {
            id: "acme/ops",
            version: "1.0.0",
            source: "github:acme/ops@v1.0.0",
            path: "/tmp/none.mjs",
            sha256: "0".repeat(64),
            effect: "enforce",
            enabled: null,
            clis: null,
            policies: [
              { name: "block-prod-deploy", description: "d", category: "Ops", defaultEnabled: true, match: {} },
            ],
          },
        ],
        errors: [],
      } as never);
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: "failproofai --hook PreToolUse" }] }] } }),
      );

      const { listHooks } = await import("../../src/hooks/manager");
      await listHooks();
      const output = vi.mocked(console.log).mock.calls.map((c) => c[0]).join("\n");

      expect(output).toMatch(/multiple scopes/i);
      expect(output).toContain("failproofai policies --uninstall --scope <scope>");
    });
  });
});
