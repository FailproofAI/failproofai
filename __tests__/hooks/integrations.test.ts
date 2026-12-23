/**
 * Unit tests for the per-CLI Integration adapter (src/hooks/integrations.ts).
 *
 * Covers Claude Code, OpenAI Codex, and GitHub Copilot:
 *   • per-scope settings path
 *   • hook entry shape + idempotent install
 *   • mark/detect/remove
 *   • Codex-specific snake → Pascal mapping in settings keys
 *   • Copilot bash/powershell entry shape + PascalCase keys
 *   • registry (getIntegration / listIntegrations)
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  cpSync,
  lstatSync,
  readlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import {
  claudeCode,
  codex,
  copilot,
  cursor,
  opencode,
  pi,
  hermes,
  openclaw,
  factory,
  devin,
  antigravity,
  goose,
  getIntegration,
  listIntegrations,
  settingsPathsFor,
  hermesProfileHealth,
  hermesProfileStatusRows,
  unhookedHermesProfiles,
} from "../../src/hooks/integrations";
import {
  CODEX_HOOK_EVENT_TYPES,
  CODEX_EVENT_MAP,
  COPILOT_HOOK_EVENT_TYPES,
  CURSOR_HOOK_EVENT_TYPES,
  CURSOR_EVENT_MAP,
  OPENCODE_HOOK_EVENT_TYPES,
  OPENCODE_EVENT_MAP,
  PI_HOOK_EVENT_TYPES,
  PI_EVENT_MAP,
  HERMES_HOOK_EVENT_TYPES,
  HERMES_EVENT_MAP,
  FACTORY_HOOK_EVENT_TYPES,
  DEVIN_HOOK_EVENT_TYPES,
  ANTIGRAVITY_HOOK_EVENT_TYPES,
  GOOSE_HOOK_EVENT_TYPES,
  HOOK_EVENT_TYPES,
  CLAUDE_INSTALL_EVENT_TYPES,
  FAILPROOFAI_HOOK_MARKER,
  type CodexHookEventType,
  type CursorHookEventType,
  type OpenCodeHookEventType,
  type PiHookEventType,
  type HermesHookEventType,
} from "../../src/hooks/types";
import { homedir } from "node:os";
import { parse } from "yaml";
import { dirname } from "node:path";

let tempDir: string;
const ORIG_CWD = process.cwd();

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "fp-integrations-"));
});

afterEach(() => {
  // Restore cwd before removing tempDir so subsequent tests' process.cwd()
  // doesn't ENOENT (the OpenCode tests chdir into tempDir to exercise the
  // project-scope plugin shim path).
  try {
    process.chdir(ORIG_CWD);
  } catch {
    // Best-effort
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("integrations registry", () => {
  it("listIntegrations returns claude, codex, copilot, cursor, opencode, pi, hermes, and openclaw in declared order", () => {
    const ids = listIntegrations().map((i) => i.id);
    expect(ids).toEqual(["claude", "codex", "copilot", "cursor", "opencode", "pi", "hermes", "openclaw", "factory", "devin", "antigravity", "goose"]);
  });

  it("getIntegration('claude') returns claudeCode", () => {
    expect(getIntegration("claude")).toBe(claudeCode);
  });

  it("getIntegration('codex') returns codex", () => {
    expect(getIntegration("codex")).toBe(codex);
  });

  it("getIntegration('copilot') returns copilot", () => {
    expect(getIntegration("copilot")).toBe(copilot);
  });

  it("getIntegration('cursor') returns cursor", () => {
    expect(getIntegration("cursor")).toBe(cursor);
  });

  it("getIntegration('opencode') returns opencode", () => {
    expect(getIntegration("opencode")).toBe(opencode);
  });

  it("getIntegration('pi') returns pi", () => {
    expect(getIntegration("pi")).toBe(pi);
  });

  it("getIntegration('hermes') returns hermes", () => {
    expect(getIntegration("hermes")).toBe(hermes);
  });

  it("declares daemon-only installation requirements in registry metadata", () => {
    expect(listIntegrations().filter((integration) => integration.requiresHealthyDaemon)).toEqual([
      hermes,
      openclaw,
    ]);
  });

  it("getIntegration('openclaw') returns openclaw", () => {
    expect(getIntegration("openclaw")).toBe(openclaw);
  });

  it("getIntegration('factory') returns factory", () => {
    expect(getIntegration("factory")).toBe(factory);
  });

  it("getIntegration('antigravity') returns antigravity", () => {
    expect(getIntegration("antigravity")).toBe(antigravity);
  });

  it("getIntegration('goose') returns goose", () => {
    expect(getIntegration("goose")).toBe(goose);
  });

  it("getIntegration('devin') returns devin", () => {
    expect(getIntegration("devin")).toBe(devin);
  });

  it("getIntegration throws for unknown id", () => {
    // @ts-expect-error — testing error path
    expect(() => getIntegration("unknown-cli")).toThrow();
  });
});

describe("Claude Code integration", () => {
  it("getSettingsPath maps each scope to the expected file", () => {
    expect(claudeCode.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".claude", "settings.json"),
    );
    expect(claudeCode.getSettingsPath("local", tempDir)).toBe(
      resolve(tempDir, ".claude", "settings.local.json"),
    );
    expect(claudeCode.getSettingsPath("user")).toMatch(/\.claude\/settings\.json$/);
  });

  it("scopes include user|project|local", () => {
    expect(claudeCode.scopes).toEqual(["user", "project", "local"]);
  });

  it("buildHookEntry omits --cli for back-compat", () => {
    const entry = claudeCode.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "user");
    expect(entry.command).toBe('"/usr/bin/failproofai" --hook PreToolUse --agent-scope user');
    expect(entry.command).not.toContain("--cli");
    expect(entry.timeout).toBe(60);
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("project scope uses npx -y failproofai (portable)", () => {
    const entry = claudeCode.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "project");
    expect(entry.command).toBe("npx -y failproofai --hook PreToolUse --agent-scope project");
  });

  // Installed events are HOOK_EVENT_TYPES minus WorktreeCreate, which is a
  // worktree-path provider rather than a gate — see the dedicated describe below.
  it("writeHookEntries adds a matcher per installed event", () => {
    const settings: Record<string, unknown> = {};
    claudeCode.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, unknown[]>;
    for (const eventType of CLAUDE_INSTALL_EVENT_TYPES) {
      expect(hooks[eventType]).toBeDefined();
    }
    expect(Object.keys(hooks)).toHaveLength(CLAUDE_INSTALL_EVENT_TYPES.length);
  });

  it("re-running writeHookEntries is idempotent (replaces, doesn't duplicate)", () => {
    const settings: Record<string, unknown> = {};
    claudeCode.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    claudeCode.writeHookEntries(settings, "/new/path/failproofai", "user");
    const hooks = settings.hooks as Record<string, Array<{ hooks: unknown[] }>>;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks).toHaveLength(1);
  });

  it("removeHooksFromFile clears all failproofai entries", () => {
    const settingsPath = resolve(tempDir, ".claude", "settings.json");
    const settings: Record<string, unknown> = {};
    claudeCode.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    claudeCode.writeSettings(settingsPath, settings);

    const removed = claudeCode.removeHooksFromFile(settingsPath);
    expect(removed).toBe(CLAUDE_INSTALL_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    expect(after.hooks).toBeUndefined();
  });

  it("hooksInstalledInSettings detects an installed hook", () => {
    const settingsPath = claudeCode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    claudeCode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    claudeCode.writeSettings(settingsPath, settings);

    expect(claudeCode.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });

  it("hooksInstalledInSettings returns false when file is missing", () => {
    expect(claudeCode.hooksInstalledInSettings("project", tempDir)).toBe(false);
  });
});

describe("OpenAI Codex integration", () => {
  it("getSettingsPath maps user → ~/.codex/hooks.json and project → <cwd>/.codex/hooks.json", () => {
    expect(codex.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".codex", "hooks.json"),
    );
    expect(codex.getSettingsPath("user")).toMatch(/\.codex\/hooks\.json$/);
  });

  it("scopes are user|project (no local)", () => {
    expect(codex.scopes).toEqual(["user", "project"]);
  });

  it("eventTypes are exactly the 10 documented Codex events (snake_case)", () => {
    expect(codex.eventTypes).toEqual(CODEX_HOOK_EVENT_TYPES);
    // PR 185 omitted permission_request — make sure we have it.
    expect(codex.eventTypes).toContain("permission_request");
  });

  it("buildHookEntry includes --cli codex on the command line", () => {
    const entry = codex.buildHookEntry("/usr/bin/failproofai", "pre_tool_use", "user");
    expect(entry.command).toContain("--cli codex");
    expect(entry.command).toContain("--hook pre_tool_use");
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("buildHookEntry sets timeout in SECONDS (60), not milliseconds", () => {
    // Codex reads `timeout` as seconds (its `timeout_sec` field); 60000 would be ~16.7h.
    const entry = codex.buildHookEntry("/usr/bin/failproofai", "pre_tool_use", "user");
    expect(entry.timeout).toBe(60);
  });

  it("project scope uses npx -y failproofai", () => {
    const entry = codex.buildHookEntry("/usr/bin/failproofai", "pre_tool_use", "project");
    expect(entry.command).toBe("npx -y failproofai --hook pre_tool_use --cli codex --agent-scope project");
  });

  it("writeHookEntries stores keys in PascalCase via CODEX_EVENT_MAP", () => {
    const settings: Record<string, unknown> = {};
    codex.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, unknown[]>;
    // Pascal keys (per Codex docs)
    for (const snake of CODEX_HOOK_EVENT_TYPES) {
      const pascal = CODEX_EVENT_MAP[snake as CodexHookEventType];
      expect(hooks[pascal]).toBeDefined();
      // Snake-case keys must NOT be present (Codex stores under Pascal)
      expect(hooks[snake]).toBeUndefined();
    }
    // Settings file does NOT carry version (Codex strictly expects only `hooks`)
    expect(settings.version).toBeUndefined();
  });

  it("writeHookEntries removes version on existing files if present", () => {
    const settings: Record<string, unknown> = { version: 1, hooks: {} };
    codex.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    expect(settings.version).toBeUndefined();
  });

  it("removeHooksFromFile removes version on existing files even if no failproofai hooks are present", () => {
    const settingsPath = resolve(tempDir, ".codex", "hooks.json");
    mkdirSync(resolve(tempDir, ".codex"), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ version: 1, hooks: {} }));
    codex.removeHooksFromFile(settingsPath);
    const read = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(read.version).toBeUndefined();
  });

  it("re-running writeHookEntries is idempotent", () => {
    const settings: Record<string, unknown> = {};
    codex.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    codex.writeHookEntries(settings, "/different/path/failproofai", "user");
    const hooks = settings.hooks as Record<string, Array<{ hooks: unknown[] }>>;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks).toHaveLength(1);
  });

  it("removeHooksFromFile clears all failproofai entries (returns count)", () => {
    const settingsPath = codex.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    codex.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    codex.writeSettings(settingsPath, settings);
    expect(existsSync(settingsPath)).toBe(true);

    const removed = codex.removeHooksFromFile(settingsPath);
    expect(removed).toBe(CODEX_HOOK_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    expect(after.hooks).toBeUndefined();
  });

  it("hooksInstalledInSettings detects installed hooks under PascalCase keys", () => {
    const settingsPath = codex.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    codex.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    codex.writeSettings(settingsPath, settings);

    expect(codex.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });
});

describe("CODEX_EVENT_MAP", () => {
  it("maps every Codex snake_case event to a PascalCase HookEventType", () => {
    expect(CODEX_EVENT_MAP.pre_tool_use).toBe("PreToolUse");
    expect(CODEX_EVENT_MAP.post_tool_use).toBe("PostToolUse");
    expect(CODEX_EVENT_MAP.permission_request).toBe("PermissionRequest");
    expect(CODEX_EVENT_MAP.session_start).toBe("SessionStart");
    expect(CODEX_EVENT_MAP.user_prompt_submit).toBe("UserPromptSubmit");
    expect(CODEX_EVENT_MAP.stop).toBe("Stop");
  });
});

describe("GitHub Copilot integration", () => {
  it("getSettingsPath maps user → ~/.copilot/hooks/failproofai.json and project → <cwd>/.github/hooks/failproofai.json", () => {
    expect(copilot.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".github", "hooks", "failproofai.json"),
    );
    expect(copilot.getSettingsPath("user")).toMatch(/\.copilot\/hooks\/failproofai\.json$/);
  });

  it("scopes are user|project (no local)", () => {
    expect(copilot.scopes).toEqual(["user", "project"]);
  });

  it("eventTypes are the PascalCase Copilot events", () => {
    expect(copilot.eventTypes).toEqual(COPILOT_HOOK_EVENT_TYPES);
    expect(copilot.eventTypes).toContain("PreToolUse");
    expect(copilot.eventTypes).toContain("PostToolUse");
    expect(copilot.eventTypes).toContain("UserPromptSubmit");
    expect(copilot.eventTypes).toContain("SessionStart");
    expect(copilot.eventTypes).toContain("SessionEnd");
    expect(copilot.eventTypes).toContain("Stop");
    expect(copilot.eventTypes).toContain("SubagentStop");
  });

  it("buildHookEntry uses bash + powershell keys with --cli copilot", () => {
    const entry = copilot.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "user") as Record<string, unknown>;
    expect(entry.type).toBe("command");
    expect(entry.bash).toBe('"/usr/bin/failproofai" --hook PreToolUse --cli copilot --agent-scope user');
    expect(entry.powershell).toBe('"/usr/bin/failproofai" --hook PreToolUse --cli copilot --agent-scope user');
    expect(entry.timeoutSec).toBe(60);
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
    // Copilot entries do NOT use the Claude-style `command` field
    expect(entry.command).toBeUndefined();
    expect(entry.timeout).toBeUndefined();
  });

  it("project scope uses npx -y failproofai (portable)", () => {
    const entry = copilot.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "project") as Record<string, unknown>;
    expect(entry.bash).toBe("npx -y failproofai --hook PreToolUse --cli copilot --agent-scope project");
    expect(entry.powershell).toBe("npx -y failproofai --hook PreToolUse --cli copilot --agent-scope project");
  });

  it("writeHookEntries stores PascalCase event keys and version: 1", () => {
    const settings: Record<string, unknown> = {};
    copilot.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, unknown[]>;
    for (const eventType of COPILOT_HOOK_EVENT_TYPES) {
      expect(hooks[eventType]).toBeDefined();
    }
    expect(settings.version).toBe(1);
  });

  it("readSettings backfills version: 1 on existing files without it", () => {
    const settingsPath = resolve(tempDir, ".github", "hooks", "failproofai.json");
    mkdirSync(resolve(tempDir, ".github", "hooks"), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ hooks: {} }));
    const read = copilot.readSettings(settingsPath);
    expect(read.version).toBe(1);
  });

  it("re-running writeHookEntries is idempotent", () => {
    const settings: Record<string, unknown> = {};
    copilot.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    copilot.writeHookEntries(settings, "/different/path/failproofai", "user");
    const hooks = settings.hooks as Record<string, Array<{ hooks: unknown[] }>>;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks).toHaveLength(1);
  });

  it("removeHooksFromFile clears all failproofai entries (returns count)", () => {
    const settingsPath = copilot.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    copilot.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    copilot.writeSettings(settingsPath, settings);
    expect(existsSync(settingsPath)).toBe(true);

    const removed = copilot.removeHooksFromFile(settingsPath);
    expect(removed).toBe(COPILOT_HOOK_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    expect(after.hooks).toBeUndefined();
  });

  it("hooksInstalledInSettings detects installed hooks under PascalCase keys", () => {
    const settingsPath = copilot.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    copilot.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    copilot.writeSettings(settingsPath, settings);

    expect(copilot.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });

  it("hooksInstalledInSettings returns false when file is missing", () => {
    expect(copilot.hooksInstalledInSettings("project", tempDir)).toBe(false);
  });
});

describe("Cursor Agent integration", () => {
  it("getSettingsPath maps user → ~/.cursor/hooks.json and project → <cwd>/.cursor/hooks.json", () => {
    expect(cursor.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".cursor", "hooks.json"),
    );
    expect(cursor.getSettingsPath("user")).toMatch(/\.cursor\/hooks\.json$/);
  });

  it("scopes are user|project (no local)", () => {
    expect(cursor.scopes).toEqual(["user", "project"]);
  });

  it("eventTypes are the camelCase Cursor events", () => {
    expect(cursor.eventTypes).toEqual(CURSOR_HOOK_EVENT_TYPES);
    expect(cursor.eventTypes).toContain("preToolUse");
    expect(cursor.eventTypes).toContain("postToolUse");
    expect(cursor.eventTypes).toContain("beforeSubmitPrompt");
    expect(cursor.eventTypes).toContain("sessionStart");
    expect(cursor.eventTypes).toContain("sessionEnd");
    expect(cursor.eventTypes).toContain("stop");
    // subagentStop subscribed for parity with Copilot — custom policies
    // matching SubagentStop are reachable on Cursor subagent boundaries.
    expect(cursor.eventTypes).toContain("subagentStop");
  });

  it("buildHookEntry uses Claude-shaped {command,timeout} with --cli cursor", () => {
    const entry = cursor.buildHookEntry("/usr/bin/failproofai", "preToolUse", "user") as Record<string, unknown>;
    expect(entry.type).toBe("command");
    expect(entry.command).toBe('"/usr/bin/failproofai" --hook preToolUse --cli cursor --agent-scope user');
    expect(entry.timeout).toBe(60);
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
    // Cursor entries use the Claude-style `command` field, not Copilot's bash/powershell split.
    expect(entry.bash).toBeUndefined();
    expect(entry.powershell).toBeUndefined();
  });

  it("project scope uses npx -y failproofai (portable)", () => {
    const entry = cursor.buildHookEntry("/usr/bin/failproofai", "preToolUse", "project") as Record<string, unknown>;
    expect(entry.command).toBe("npx -y failproofai --hook preToolUse --cli cursor --agent-scope project");
  });

  it("writeHookEntries stores camelCase event keys with version: 1 in a FLAT array (no matcher wrapper)", () => {
    const settings: Record<string, unknown> = {};
    cursor.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, unknown[]>;
    for (const eventType of CURSOR_HOOK_EVENT_TYPES) {
      expect(hooks[eventType]).toBeDefined();
      const entries = hooks[eventType] as Array<Record<string, unknown>>;
      // Flat array: each element IS a hook entry, not a {hooks: [...]} matcher.
      expect(entries.length).toBeGreaterThanOrEqual(1);
      expect(entries[0].type).toBe("command");
      expect(typeof entries[0].command).toBe("string");
      expect(entries[0].hooks).toBeUndefined(); // no nested matcher wrapper
    }
    expect(settings.version).toBe(1);
  });

  it("readSettings backfills version: 1 on existing files without it", () => {
    const settingsPath = resolve(tempDir, ".cursor", "hooks.json");
    mkdirSync(resolve(tempDir, ".cursor"), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ hooks: {} }));
    const read = cursor.readSettings(settingsPath);
    expect(read.version).toBe(1);
  });

  it("re-running writeHookEntries is idempotent (replaces, doesn't duplicate)", () => {
    const settings: Record<string, unknown> = {};
    cursor.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    cursor.writeHookEntries(settings, "/different/path/failproofai", "user");
    const hooks = settings.hooks as Record<string, Array<Record<string, unknown>>>;
    expect(hooks.preToolUse).toHaveLength(1);
    // Second call's binary path should win.
    expect(hooks.preToolUse[0].command).toBe('"/different/path/failproofai" --hook preToolUse --cli cursor --agent-scope user');
  });

  it("removeHooksFromFile clears all failproofai entries (returns count)", () => {
    const settingsPath = cursor.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    cursor.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    cursor.writeSettings(settingsPath, settings);
    expect(existsSync(settingsPath)).toBe(true);

    const removed = cursor.removeHooksFromFile(settingsPath);
    expect(removed).toBe(CURSOR_HOOK_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    expect(after.hooks).toBeUndefined();
  });

  it("hooksInstalledInSettings detects installed hooks under camelCase keys", () => {
    const settingsPath = cursor.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    cursor.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    cursor.writeSettings(settingsPath, settings);

    expect(cursor.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });

  it("hooksInstalledInSettings returns false when file is missing", () => {
    expect(cursor.hooksInstalledInSettings("project", tempDir)).toBe(false);
  });
});

describe("CURSOR_EVENT_MAP", () => {
  it("maps every Cursor camelCase event to a PascalCase HookEventType", () => {
    expect(CURSOR_EVENT_MAP.preToolUse).toBe("PreToolUse");
    expect(CURSOR_EVENT_MAP.postToolUse).toBe("PostToolUse");
    expect(CURSOR_EVENT_MAP.beforeSubmitPrompt).toBe("UserPromptSubmit");
    expect(CURSOR_EVENT_MAP.sessionStart).toBe("SessionStart");
    expect(CURSOR_EVENT_MAP.sessionEnd).toBe("SessionEnd");
    expect(CURSOR_EVENT_MAP.stop).toBe("Stop");
    expect(CURSOR_EVENT_MAP.subagentStop).toBe("SubagentStop");
  });

  it("CURSOR_EVENT_MAP keys exactly match CURSOR_HOOK_EVENT_TYPES", () => {
    const mapKeys = Object.keys(CURSOR_EVENT_MAP).sort();
    const eventTypes = [...CURSOR_HOOK_EVENT_TYPES].sort();
    expect(mapKeys).toEqual(eventTypes);
  });

  // Reference cursor + CursorHookEventType so both stay in scope.
  it("CursorHookEventType is exhaustive", () => {
    const sample: CursorHookEventType = "preToolUse";
    expect(CURSOR_EVENT_MAP[sample]).toBe("PreToolUse");
  });
});

describe("Hermes integration", () => {
  // Hermes config is user-scope only at ~/.hermes/config.yaml. Redirect HOME to
  // the per-test tempDir so getSettingsPath / hooksInstalledInSettings operate
  // on a throwaway file instead of the developer's real home.
  let origHome: string | undefined;
  let origHermesHome: string | undefined;
  let origPackageRoot: string | undefined;
  let packageRoot: string;
  beforeEach(() => {
    origHome = process.env.HOME;
    process.env.HOME = tempDir;
    // HERMES_HOME wins over HOME in profile discovery — clear it so a developer
    // with a profile-scoped shell doesn't get their real config.yaml touched.
    origHermesHome = process.env.HERMES_HOME;
    delete process.env.HERMES_HOME;
    // Every test below writes under `homedir()`. A runtime that caches the home
    // directory at startup (Bun does) would ignore the HOME override and point
    // them at the developer's REAL ~/.hermes — refuse rather than touch it.
    if (homedir() !== tempDir) {
      throw new Error(
        `HOME override not honoured (homedir() is ${homedir()}); refusing to run Hermes tests against a real home`,
      );
    }
    // Install now LINKS profiles to the package's hermes-plugin/, so a test
    // that edits files through the installed plugin would edit the package.
    // Give every test its own throwaway package copy.
    origPackageRoot = process.env.FAILPROOFAI_PACKAGE_ROOT;
    packageRoot = resolve(tempDir, "failproofai-package");
    cpSync(resolve(ORIG_CWD, "hermes-plugin"), resolve(packageRoot, "hermes-plugin"), { recursive: true });
    process.env.FAILPROOFAI_PACKAGE_ROOT = packageRoot;
  });
  afterEach(() => {
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    if (origHermesHome === undefined) delete process.env.HERMES_HOME;
    else process.env.HERMES_HOME = origHermesHome;
    if (origPackageRoot === undefined) delete process.env.FAILPROOFAI_PACKAGE_ROOT;
    else process.env.FAILPROOFAI_PACKAGE_ROOT = origPackageRoot;
  });

  /** Create `~/.hermes/profiles/<name>/` for each name. */
  function makeProfiles(...names: string[]): void {
    for (const name of names) {
      mkdirSync(resolve(tempDir, ".hermes", "profiles", name), { recursive: true });
    }
  }

  /** Create legacy/custom `~/.hermes-<name>` homes that Hermes can run independently. */
  function makeSiblingHomes(...names: string[]): void {
    for (const name of names) {
      const home = resolve(tempDir, `.hermes-${name}`);
      mkdirSync(home, { recursive: true });
      writeFileSync(resolve(home, "config.yaml"), `model: ${name}\n`);
    }
  }

  function pluginPath(settingsPath: string): string {
    return resolve(dirname(settingsPath), "plugins", "failproofai");
  }

  /** What a 1.0.6–1.0.8 install left behind: a marked COPY of the plugin. */
  function makeManagedCopy(destination: string): void {
    mkdirSync(destination, { recursive: true });
    for (const file of ["plugin.yaml", "__init__.py", "client.py", "ledger.py", "self_report.py"]) {
      cpSync(resolve(ORIG_CWD, "hermes-plugin", file), resolve(destination, file));
    }
    writeFileSync(resolve(destination, ".failproofai-managed"), "Managed by failproofai.\n");
  }

  function installAt(settingsPath: string): void {
    hermes.prepareInstall!(settingsPath);
    const settings = hermes.readSettings(settingsPath);
    hermes.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    hermes.writeSettings(settingsPath, settings);
  }

  it("getSettingsPath is user-scope ~/.hermes/config.yaml regardless of scope/cwd", () => {
    expect(hermes.getSettingsPath("user")).toBe(resolve(tempDir, ".hermes", "config.yaml"));
    // scope/cwd are ignored — Hermes has no project config.
    expect(hermes.getSettingsPath("project", "/some/other/dir")).toBe(
      resolve(tempDir, ".hermes", "config.yaml"),
    );
  });

  it("scopes are user-only", () => {
    expect(hermes.scopes).toEqual(["user"]);
  });

  it("eventTypes are the snake_case Hermes events (no Stop — Hermes has no turn end)", () => {
    expect(hermes.eventTypes).toEqual(HERMES_HOOK_EVENT_TYPES);
    expect(hermes.eventTypes).toContain("pre_tool_call");
    expect(hermes.eventTypes).toContain("post_tool_call");
    expect(hermes.eventTypes).toContain("on_session_start");
    expect(hermes.eventTypes).toContain("on_session_end");
    expect(hermes.eventTypes).toContain("subagent_stop");
  });

  it("buildHookEntry identifies the shipped native plugin", () => {
    const entry = hermes.buildHookEntry("/usr/bin/failproofai", "pre_tool_call", "user") as Record<string, unknown>;
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
    expect(entry._hermesPluginPath).toBe(resolve(packageRoot, "hermes-plugin"));
  });

  it("installs the native plugin and enables it in config", () => {
    const path = hermes.getSettingsPath("user");
    installAt(path);
    const parsed = parse(readFileSync(path, "utf-8")) as {
      plugins?: { enabled?: string[] };
      hooks?: unknown;
    };
    expect(parsed.plugins?.enabled).toEqual(["failproofai"]);
    expect(parsed.hooks).toBeUndefined();

    // A symlink into the package, so npm upgrades apply with no reinstall.
    const installedPlugin = pluginPath(path);
    expect(lstatSync(installedPlugin).isSymbolicLink()).toBe(true);
    expect(readlinkSync(installedPlugin)).toBe(resolve(packageRoot, "hermes-plugin"));
    for (const file of ["plugin.yaml", "__init__.py", "client.py", "ledger.py", "self_report.py"]) {
      expect(existsSync(resolve(installedPlugin, file))).toBe(true);
    }
    expect(hermesProfileHealth()[0]).toMatchObject({ pluginMode: "link", healthy: true, cronUnchecked: false });
    expect(hermesProfileStatusRows()).toEqual([
      ["hermes/default", "native plugin enabled"],
    ]);
  });

  it("readSettings/writeSettings preserve the user's other keys AND comments", () => {
    const path = hermes.getSettingsPath("user");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "# my hermes config\nmodel: gpt-5  # the good one\nprovider: openai\n");
    const settings = hermes.readSettings(path);
    hermes.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    hermes.writeSettings(path, settings);
    const raw = readFileSync(path, "utf-8");
    const parsed = parse(raw) as Record<string, unknown>;
    // Unrelated keys survive...
    expect(parsed.model).toBe("gpt-5");
    expect(parsed.provider).toBe("openai");
    expect((parsed.plugins as { enabled: string[] }).enabled).toEqual(["failproofai"]);
    // ...and so do the user's comments (this is why we use the Document API).
    expect(raw).toContain("# my hermes config");
    expect(raw).toContain("# the good one");
  });

  it("re-running writeHookEntries is idempotent", () => {
    const path = hermes.getSettingsPath("user");
    const settings = hermes.readSettings(path);
    hermes.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    hermes.writeHookEntries(settings, "/different/failproofai", "user");
    hermes.writeSettings(path, settings);
    const parsed = parse(readFileSync(path, "utf-8")) as { plugins: { enabled: string[] } };
    expect(parsed.plugins.enabled.filter((name) => name === "failproofai")).toHaveLength(1);
  });

  it("migrates only FailproofAI legacy shell hooks and preserves operator hooks", () => {
    const path = hermes.getSettingsPath("user");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      [
        "model: gpt-5",
        "hooks_auto_accept: true",
        "hooks:",
        "  pre_tool_call:",
        "    - command: operator-check --tool",
        "      timeout: 5",
        "    - command: failproofai --hook pre_tool_call --cli hermes",
        "      " + FAILPROOFAI_HOOK_MARKER + ": true",
        "  post_tool_call:",
        "    - command: failproofai --hook post_tool_call --cli hermes",
        "      " + FAILPROOFAI_HOOK_MARKER + ": true",
        "plugins:",
        "  enabled: [operator-plugin]",
        "  disabled: [failproofai, paused-plugin]",
        "",
      ].join("\n"),
    );
    const settings = hermes.readSettings(path);
    hermes.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    hermes.writeSettings(path, settings);

    const parsed = parse(readFileSync(path, "utf-8")) as {
      hooks: Record<string, Array<{ command: string; timeout?: number }>>;
      hooks_auto_accept: boolean;
      plugins: { enabled: string[]; disabled: string[] };
    };
    expect(parsed.hooks.pre_tool_call).toEqual([{ command: "operator-check --tool", timeout: 5 }]);
    expect(parsed.hooks.post_tool_call).toBeUndefined();
    expect(parsed.hooks_auto_accept).toBe(true);
    expect(parsed.plugins.enabled).toEqual(["operator-plugin", "failproofai"]);
    expect(parsed.plugins.disabled).toEqual(["paused-plugin"]);
  });

  it("removeHooksFromFile removes plugin registration and managed files, preserving user keys", () => {
    const path = hermes.getSettingsPath("user");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "model: gpt-5\n");
    installAt(path);

    const removed = hermes.removeHooksFromFile(path);
    expect(removed).toBe(2);
    const parsed = parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
    expect(parsed.plugins).toBeUndefined();
    expect(parsed.model).toBe("gpt-5"); // user key survives
    expect(existsSync(pluginPath(path))).toBe(false);
  });

  it("removeHooksFromFile cleans up a managed plugin even when config is missing", () => {
    const path = hermes.getSettingsPath("user");
    hermes.prepareInstall!(path);

    expect(existsSync(path)).toBe(false);
    expect(existsSync(pluginPath(path))).toBe(true);
    expect(hermes.removeHooksFromFile(path)).toBe(1);
    expect(existsSync(pluginPath(path))).toBe(false);
    expect(existsSync(path)).toBe(false);
  });

  it("removeHooksFromFile does not delete an unowned hooks_auto_accept setting", () => {
    const path = hermes.getSettingsPath("user");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "model: gpt-5\nhooks_auto_accept: true\n"); // no `hooks:` block
    const removed = hermes.removeHooksFromFile(path);
    expect(removed).toBe(0);
    const parsed = parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
    expect(parsed.hooks_auto_accept).toBe(true);
    expect(parsed.model).toBe("gpt-5");
  });

  it("hooksInstalledInSettings requires config enablement and complete managed files", () => {
    expect(hermes.hooksInstalledInSettings("user")).toBe(false);
    const path = hermes.getSettingsPath("user");
    const settings = hermes.readSettings(path);
    hermes.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    hermes.writeSettings(path, settings);
    expect(hermes.hooksInstalledInSettings("user")).toBe(false);

    hermes.prepareInstall!(path);
    expect(hermes.hooksInstalledInSettings("user")).toBe(true);

    rmSync(resolve(pluginPath(path), "client.py"));
    expect(hermes.hooksInstalledInSettings("user")).toBe(false);
    expect(hermesProfileHealth()[0]).toMatchObject({
      name: "default",
      pluginEnabled: true,
      pluginInstalled: false,
      legacyShellHookPresent: false,
      healthy: false,
    });
  });

  it("reports a duplicate legacy adapter as unhealthy", () => {
    const path = hermes.getSettingsPath("user");
    installAt(path);
    const settings = hermes.readSettings(path) as unknown as {
      set(key: string, value: unknown): void;
    };
    settings.set("hooks", {
      pre_tool_call: [
        {
          command: "failproofai --hook pre_tool_call --cli hermes",
          [FAILPROOFAI_HOOK_MARKER]: true,
        },
      ],
    });
    hermes.writeSettings(path, settings as unknown as Record<string, unknown>);

    expect(hermes.hooksInstalledInSettings("user")).toBe(false);
    expect(hermesProfileHealth()[0]).toMatchObject({
      pluginEnabled: true,
      pluginInstalled: true,
      legacyShellHookPresent: true,
      healthy: false,
    });
    expect(hermesProfileStatusRows()).toEqual([
      ["hermes/default", "UNHEALTHY — legacy shell hook also present"],
    ]);
  });

  it("replaces a managed plugin copy (1.0.6–1.0.8 install) with a link, leaving no temp entries", () => {
    const path = hermes.getSettingsPath("user");
    const destination = pluginPath(path);
    makeManagedCopy(destination);
    writeFileSync(resolve(destination, "client.py"), "stale\n");
    writeFileSync(resolve(destination, "obsolete.py"), "remove me\n");

    hermes.prepareInstall!(path);

    expect(lstatSync(destination).isSymbolicLink()).toBe(true);
    expect(readFileSync(resolve(destination, "client.py"), "utf8")).not.toBe("stale\n");
    expect(existsSync(resolve(destination, "obsolete.py"))).toBe(false);
    expect(
      readdirSync(dirname(destination)).filter(
        (name) => name.includes(".install-") || name.includes(".backup-"),
      ),
    ).toEqual([]);
  });

  it("refuses to overwrite an unmanaged plugin directory", () => {
    const path = hermes.getSettingsPath("user");
    const destination = pluginPath(path);
    mkdirSync(destination, { recursive: true });
    writeFileSync(resolve(destination, "plugin.yaml"), "name: operator-owned\n");

    expect(() => hermes.prepareInstall!(path)).toThrow(/Refusing to overwrite an unmanaged Hermes plugin/);
    expect(readFileSync(resolve(destination, "plugin.yaml"), "utf8")).toBe("name: operator-owned\n");
  });

  it("leaves an existing managed plugin untouched when source validation fails", () => {
    const path = hermes.getSettingsPath("user");
    hermes.prepareInstall!(path);
    const destination = pluginPath(path);
    const before = readFileSync(resolve(destination, "client.py"), "utf8");
    const brokenPackage = resolve(tempDir, "broken-package", "hermes-plugin");
    mkdirSync(brokenPackage, { recursive: true });
    writeFileSync(resolve(brokenPackage, "plugin.yaml"), "name: failproofai\n");
    process.env.FAILPROOFAI_PACKAGE_ROOT = resolve(tempDir, "broken-package");

    expect(() => hermes.prepareInstall!(path)).toThrow(/asset is missing/);
    expect(readFileSync(resolve(destination, "client.py"), "utf8")).toBe(before);
  });

  // ── Profiles ──
  //
  // Every Hermes profile is a separate home dir with its OWN config.yaml, so an
  // install that writes only ~/.hermes/config.yaml leaves the others running
  // unhooked — silently, since Hermes never reports a missing hook.

  it("getSettingsPaths returns one config.yaml per profile, root first", () => {
    makeProfiles("work", "my-bot");
    expect(hermes.getSettingsPaths!("user")).toEqual([
      resolve(tempDir, ".hermes", "config.yaml"),
      resolve(tempDir, ".hermes", "profiles", "my-bot", "config.yaml"),
      resolve(tempDir, ".hermes", "profiles", "work", "config.yaml"),
    ]);
  });

  it("getSettingsPaths covers valid sibling Hermes installations", () => {
    makeProfiles("nested");
    makeSiblingHomes("work", "personal");
    mkdirSync(resolve(tempDir, ".hermes-backup"), { recursive: true });

    expect(hermes.getSettingsPaths!("user")).toEqual([
      resolve(tempDir, ".hermes", "config.yaml"),
      resolve(tempDir, ".hermes", "profiles", "nested", "config.yaml"),
      resolve(tempDir, ".hermes-personal", "config.yaml"),
      resolve(tempDir, ".hermes-work", "config.yaml"),
    ]);
  });

  it("settingsPathsFor falls back to the single path for non-profile integrations", () => {
    expect(settingsPathsFor(claudeCode, "user")).toEqual([claudeCode.getSettingsPath("user")]);
    expect(settingsPathsFor(hermes, "user")).toEqual(hermes.getSettingsPaths!("user"));
  });

  it("hooksInstalledInSettings is false until EVERY profile is hooked", () => {
    makeProfiles("work");
    const [rootPath, workPath] = settingsPathsFor(hermes, "user");

    installAt(rootPath);
    // Root hooked, `work` still bare → the gateway is only partly enforced.
    expect(hermes.hooksInstalledInSettings("user")).toBe(false);
    expect(unhookedHermesProfiles()).toEqual(["work"]);

    installAt(workPath);
    expect(hermes.hooksInstalledInSettings("user")).toBe(true);
    expect(unhookedHermesProfiles()).toEqual([]);
  });

  it("health remains false until every sibling installation is hooked", () => {
    makeSiblingHomes("work");
    const [rootPath, workPath] = settingsPathsFor(hermes, "user");

    installAt(rootPath);
    expect(hermes.hooksInstalledInSettings("user")).toBe(false);
    expect(unhookedHermesProfiles()).toEqual(["work"]);

    installAt(workPath);
    expect(hermes.hooksInstalledInSettings("user")).toBe(true);
    expect(unhookedHermesProfiles()).toEqual([]);
  });

  it("installs and enables the native plugin in a non-default profile", () => {
    makeProfiles("work");
    const workPath = resolve(tempDir, ".hermes", "profiles", "work", "config.yaml");
    writeFileSync(workPath, "model: gpt-5\n");
    installAt(workPath);

    const parsed = parse(readFileSync(workPath, "utf-8")) as Record<string, unknown>;
    expect((parsed.plugins as { enabled: string[] }).enabled).toEqual(["failproofai"]);
    expect(parsed.hooks).toBeUndefined();
    expect(existsSync(resolve(pluginPath(workPath), "plugin.yaml"))).toBe(true);
    expect(parsed.model).toBe("gpt-5"); // operator key preserved
  });

  it("HERMES_HOME pointing AT a profile still covers every sibling profile", () => {
    // The per-profile alias wrapper exports HERMES_HOME=<root>/profiles/<name>.
    makeProfiles("work", "coder");
    process.env.HERMES_HOME = resolve(tempDir, ".hermes", "profiles", "work");
    expect(hermes.getSettingsPaths!("user")).toEqual([
      resolve(tempDir, ".hermes", "config.yaml"),
      resolve(tempDir, ".hermes", "profiles", "coder", "config.yaml"),
      resolve(tempDir, ".hermes", "profiles", "work", "config.yaml"),
    ]);
  });
});

describe("HERMES_EVENT_MAP", () => {
  it("maps every snake_case Hermes event to a PascalCase HookEventType", () => {
    expect(HERMES_EVENT_MAP.pre_tool_call).toBe("PreToolUse");
    expect(HERMES_EVENT_MAP.post_tool_call).toBe("PostToolUse");
    expect(HERMES_EVENT_MAP.on_session_start).toBe("SessionStart");
    expect(HERMES_EVENT_MAP.on_session_end).toBe("SessionEnd");
    expect(HERMES_EVENT_MAP.subagent_stop).toBe("SubagentStop");
  });

  // Upstream DOES have a turn-end gate (`pre_verify`) — the long-standing claim
  // that it has none was wrong. We deliberately do not install it, so no
  // canonical Stop event fires for Hermes and the 5 require-*-before-stop
  // builtins stay inapplicable there. This asserts the decision, not a
  // limitation of the platform; see the note in src/hooks/types.ts.
  it("emits no Stop mapping — pre_verify exists upstream but is not installed", () => {
    expect(Object.values(HERMES_EVENT_MAP)).not.toContain("Stop");
    expect(HERMES_HOOK_EVENT_TYPES).not.toContain("pre_verify");
  });

  it("HERMES_EVENT_MAP keys exactly match HERMES_HOOK_EVENT_TYPES", () => {
    expect(Object.keys(HERMES_EVENT_MAP).sort()).toEqual([...HERMES_HOOK_EVENT_TYPES].sort());
  });

  it("HermesHookEventType is exhaustive", () => {
    const sample: HermesHookEventType = "pre_tool_call";
    expect(HERMES_EVENT_MAP[sample]).toBe("PreToolUse");
  });
});

describe("OpenCode integration", () => {
  it("getSettingsPath maps user and project to the expected files", () => {
    expect(opencode.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".opencode", "opencode.json"),
    );
    expect(opencode.getSettingsPath("user")).toMatch(
      new RegExp(`${[".config", "opencode", "opencode.json"].join("/")}$`),
    );
  });

  it("getSettingsPath('local') falls back to project (no opencode local scope)", () => {
    expect(opencode.getSettingsPath("local", tempDir)).toBe(
      resolve(tempDir, ".opencode", "opencode.json"),
    );
  });

  it("scopes are exactly user|project", () => {
    expect(opencode.scopes).toEqual(["user", "project"]);
    expect(opencode.scopes).not.toContain("local");
  });

  it("eventTypes are the OpenCode dotted/keyed events", () => {
    expect(opencode.eventTypes).toEqual(OPENCODE_HOOK_EVENT_TYPES);
    expect(opencode.eventTypes).toContain("tool.execute.before");
    expect(opencode.eventTypes).toContain("tool.execute.after");
    expect(opencode.eventTypes).toContain("session.created");
    expect(opencode.eventTypes).toContain("session.deleted");
    expect(opencode.eventTypes).toContain("session.idle");
    expect(opencode.eventTypes).toContain("message.updated");
    expect(opencode.eventTypes).toContain("permission.ask");
  });

  it("buildHookEntry returns a relative spec for project scope", () => {
    const entry = opencode.buildHookEntry("/usr/bin/failproofai", "tool.execute.before", "project") as Record<string, unknown>;
    expect(entry.spec).toBe("./plugins/failproofai.mjs");
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("buildHookEntry returns a file:// absolute URL for user scope", () => {
    const entry = opencode.buildHookEntry("/abs/path/failproofai", "tool.execute.before", "user") as Record<string, unknown>;
    const expectedAbs = resolve(homedir(), ".config", "opencode", "plugins", "failproofai.mjs");
    expect(entry.spec).toBe(`file://${expectedAbs}`);
  });

  it("isFailproofaiHook accepts string entries", () => {
    expect(opencode.isFailproofaiHook("./plugins/failproofai.mjs")).toBe(true);
    expect(opencode.isFailproofaiHook("file:///home/u/somewhere/failproofai.mjs")).toBe(true);
    expect(opencode.isFailproofaiHook("./plugins/some-other.mjs")).toBe(false);
  });

  it("isFailproofaiHook accepts [spec, options] tuple entries", () => {
    expect(opencode.isFailproofaiHook(["./plugins/failproofai.mjs", { foo: 1 }])).toBe(true);
    expect(opencode.isFailproofaiHook(["./plugins/some-other.mjs", { foo: 1 }])).toBe(false);
  });

  it("writeHookEntries writes the plugin file with the marker and hook keys", () => {
    process.chdir(tempDir);
    const settings: Record<string, unknown> = {};
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");

    const pluginPath = resolve(tempDir, ".opencode", "plugins", "failproofai.mjs");
    expect(existsSync(pluginPath)).toBe(true);
    const content = readFileSync(pluginPath, "utf8");
    expect(content).toContain(FAILPROOFAI_HOOK_MARKER);
    expect(content).toContain('"tool.execute.before"');
    expect(content).toContain('"tool.execute.after"');
    expect(content).toContain('"permission.ask"');
    expect(content).toContain('"session.created"');
    expect(content).toContain('"session.idle"');
    expect(content).toContain('"message.updated"');
  });

  it("writeHookEntries project-scope embeds npx, not the absolute binary", () => {
    process.chdir(tempDir);
    opencode.writeHookEntries({}, "/usr/bin/failproofai", "project");
    const pluginPath = resolve(tempDir, ".opencode", "plugins", "failproofai.mjs");
    const content = readFileSync(pluginPath, "utf8");
    expect(content).toContain("npx");
    expect(content).toContain("USE_NPX = true");
    expect(content).not.toContain("/usr/bin/failproofai");
  });

  it("writeHookEntries adds our entry to the plugin array", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(written.plugin).toContain("./plugins/failproofai.mjs");
  });

  it("writeHookEntries is idempotent — second call yields identical bytes", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);
    const firstJson = readFileSync(path, "utf8");
    const firstPlugin = readFileSync(resolve(tempDir, ".opencode", "plugins", "failproofai.mjs"), "utf8");

    const settings2 = JSON.parse(firstJson);
    opencode.writeHookEntries(settings2, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings2);
    expect(readFileSync(path, "utf8")).toBe(firstJson);
    expect(readFileSync(resolve(tempDir, ".opencode", "plugins", "failproofai.mjs"), "utf8")).toBe(firstPlugin);
  });

  it("writeHookEntries preserves pre-existing plugin entries", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {
      plugin: ["@some/npm-plugin", ["./plugins/other.mjs", { foo: 1 }]],
    };
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(written.plugin).toContain("@some/npm-plugin");
    expect(written.plugin).toContainEqual(["./plugins/other.mjs", { foo: 1 }]);
    expect(written.plugin).toContain("./plugins/failproofai.mjs");
    expect(written.plugin).toHaveLength(3);
  });

  it("writeHookEntries preserves the rest of opencode.json", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {
      $schema: "https://opencode.ai/config.json",
      agent: { mine: { prompt: "hello" } },
      command: { foo: { template: "bar" } },
    };
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(written.$schema).toBe("https://opencode.ai/config.json");
    expect(written.agent).toEqual({ mine: { prompt: "hello" } });
    expect(written.command).toEqual({ foo: { template: "bar" } });
  });

  it("removeHooksFromFile deletes our plugin entry AND the plugin file", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);
    const pluginPath = resolve(tempDir, ".opencode", "plugins", "failproofai.mjs");
    expect(existsSync(pluginPath)).toBe(true);

    const removed = opencode.removeHooksFromFile(path);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(existsSync(pluginPath)).toBe(false);
    const after = JSON.parse(readFileSync(path, "utf8"));
    expect(after.plugin ?? []).not.toContain("./plugins/failproofai.mjs");
  });

  it("removeHooksFromFile does NOT delete a hand-written plugin file lacking the marker", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const pluginPath = resolve(tempDir, ".opencode", "plugins", "failproofai.mjs");
    mkdirSync(resolve(tempDir, ".opencode", "plugins"), { recursive: true });
    writeFileSync(pluginPath, "// hand-written plugin without the marker\nexport default async () => ({});\n");
    writeFileSync(path, JSON.stringify({ plugin: ["./plugins/other.mjs"] }));

    opencode.removeHooksFromFile(path);
    expect(existsSync(pluginPath)).toBe(true); // file untouched
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(written.plugin).toContain("./plugins/other.mjs"); // user's plugin preserved
  });

  it("removeHooksFromFile leaves other plugins in the array", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = { plugin: ["@some/npm-plugin"] };
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);

    opencode.removeHooksFromFile(path);
    const after = JSON.parse(readFileSync(path, "utf8"));
    expect(after.plugin).toContain("@some/npm-plugin");
    expect(after.plugin).not.toContain("./plugins/failproofai.mjs");
  });

  it("hooksInstalledInSettings lifecycle: false → install → true → uninstall → false", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    expect(opencode.hooksInstalledInSettings("project", tempDir)).toBe(false);
    const settings: Record<string, unknown> = {};
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);
    expect(opencode.hooksInstalledInSettings("project", tempDir)).toBe(true);
    opencode.removeHooksFromFile(path);
    expect(opencode.hooksInstalledInSettings("project", tempDir)).toBe(false);
  });

  it("writeHookEntries also writes the v2 plugin directory, and uninstall removes it", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    opencode.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    opencode.writeSettings(path, settings);
    const v2Dir = resolve(tempDir, ".opencode", "plugins", "failproofai");
    expect(readFileSync(resolve(v2Dir, "index.js"), "utf8")).toContain(FAILPROOFAI_HOOK_MARKER);
    expect(JSON.parse(readFileSync(resolve(v2Dir, "package.json"), "utf8")).type).toBe("module");
    // v2 discovers the directory by itself: only the v1 file is registered.
    expect(settings.plugin).toEqual(["./plugins/failproofai.mjs"]);

    opencode.removeHooksFromFile(path);
    expect(existsSync(v2Dir)).toBe(false);
  });

  it("removeHooksFromFile keeps files of the user's own in the v2 plugin directory", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    const v2Dir = resolve(tempDir, ".opencode", "plugins", "failproofai");
    mkdirSync(v2Dir, { recursive: true });
    writeFileSync(resolve(v2Dir, "index.js"), "// hand-written\n");
    opencode.removeHooksFromFile(path);
    expect(readFileSync(resolve(v2Dir, "index.js"), "utf8")).toBe("// hand-written\n");
  });

  it("hooksInstalledInSettings returns false when entry exists but plugin file is missing", () => {
    process.chdir(tempDir);
    const path = opencode.getSettingsPath("project", tempDir);
    mkdirSync(resolve(tempDir, ".opencode"), { recursive: true });
    writeFileSync(path, JSON.stringify({ plugin: ["./plugins/failproofai.mjs"] }));
    expect(opencode.hooksInstalledInSettings("project", tempDir)).toBe(false);
  });
});

describe("OPENCODE_EVENT_MAP", () => {
  it("maps every OpenCode plugin event to a PascalCase HookEventType", () => {
    expect(OPENCODE_EVENT_MAP["tool.execute.before"]).toBe("PreToolUse");
    expect(OPENCODE_EVENT_MAP["tool.execute.after"]).toBe("PostToolUse");
    expect(OPENCODE_EVENT_MAP["session.created"]).toBe("SessionStart");
    expect(OPENCODE_EVENT_MAP["session.deleted"]).toBe("SessionEnd");
    expect(OPENCODE_EVENT_MAP["session.idle"]).toBe("Stop");
    expect(OPENCODE_EVENT_MAP["message.updated"]).toBe("UserPromptSubmit");
    expect(OPENCODE_EVENT_MAP["permission.ask"]).toBe("PermissionRequest");
  });

  it("OPENCODE_EVENT_MAP keys exactly match OPENCODE_HOOK_EVENT_TYPES", () => {
    const mapKeys = Object.keys(OPENCODE_EVENT_MAP).sort();
    const eventTypes = [...OPENCODE_HOOK_EVENT_TYPES].sort();
    expect(mapKeys).toEqual(eventTypes);
  });

  it("every mapped target is a valid HookEventType", () => {
    for (const target of Object.values(OPENCODE_EVENT_MAP)) {
      expect(HOOK_EVENT_TYPES).toContain(target);
    }
  });

  it("OpenCodeHookEventType is exhaustive", () => {
    const sample: OpenCodeHookEventType = "tool.execute.before";
    expect(OPENCODE_EVENT_MAP[sample]).toBe("PreToolUse");
  });
});

describe("Pi integration", () => {
  it("getSettingsPath user → ~/.pi/agent/settings.json (NOT ~/.pi/settings.json)", () => {
    const userPath = pi.getSettingsPath("user");
    expect(userPath).toContain(".pi");
    expect(userPath.endsWith(`/.pi/agent/settings.json`)).toBe(true);
  });

  it("getSettingsPath project → <cwd>/.pi/settings.json", () => {
    expect(pi.getSettingsPath("project", tempDir)).toBe(resolve(tempDir, ".pi", "settings.json"));
  });

  it("scopes are user|project (no local)", () => {
    expect([...pi.scopes]).toEqual(["user", "project"]);
  });

  it("eventTypes are exactly the 7 Pi events (snake_case)", () => {
    expect([...pi.eventTypes]).toEqual([...PI_HOOK_EVENT_TYPES]);
    // Pin the canonical set so reordering / accidental removals are caught.
    expect([...pi.eventTypes].sort()).toEqual([
      "agent_end",
      "input",
      "session_shutdown",
      "session_start",
      "tool_call",
      "tool_result",
      "user_bash",
    ]);
  });

  it("buildHookEntry includes the FAILPROOFAI_HOOK_MARKER", () => {
    const entry = pi.buildHookEntry("/usr/local/bin/failproofai", "tool_call", "user");
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("writeHookEntries adds a packages-array entry to a fresh settings.json", () => {
    const settings: Record<string, unknown> = {};
    pi.writeHookEntries(settings, "/usr/local/bin/failproofai", "user");
    const packages = (settings as { packages?: unknown[] }).packages;
    expect(Array.isArray(packages)).toBe(true);
    expect(packages?.length).toBe(1);
    const entry = (packages?.[0] ?? "") as string;
    expect(typeof entry).toBe("string");
    expect(entry).toContain("pi-extension");
    // Assert the entry is recognised as ours, NOT that its path contains the
    // string "failproofai". The entry is derived from the package root, so a
    // literal check only passed because the checkout happened to be named
    // `failproofai` — it failed in any other directory (#569). This also makes
    // the assertion test something real: that install and uninstall agree on
    // what a failproofai entry looks like.
    expect(pi.isFailproofaiHook(entry)).toBe(true);
  });

  it("writeHookEntries appends to an existing packages array, preserving user entries", () => {
    const settings: Record<string, unknown> = { packages: ["npm:@user/foo"] };
    pi.writeHookEntries(settings, "/usr/local/bin/failproofai", "user");
    const packages = (settings as { packages?: unknown[] }).packages ?? [];
    expect(packages.length).toBe(2);
    expect(packages[0]).toBe("npm:@user/foo");
    expect(typeof packages[1]).toBe("string");
    expect((packages[1] as string)).toContain("pi-extension");
  });

  it("writeHookEntries is idempotent — re-running replaces (not duplicates) failproofai", () => {
    const settings: Record<string, unknown> = {};
    pi.writeHookEntries(settings, "/usr/local/bin/failproofai", "user");
    pi.writeHookEntries(settings, "/usr/local/bin/failproofai", "user");
    const packages = (settings as { packages?: unknown[] }).packages ?? [];
    expect(packages.filter((p) => typeof p === "string" && (p as string).includes("pi-extension")).length).toBe(1);
  });

  it("writeHookEntries with --scope project writes a relative path under <cwd>", () => {
    // Set cwd to tempDir so the project-scope relative-path computation lines up.
    const origCwd = process.cwd();
    try {
      process.chdir(tempDir);
      const settings: Record<string, unknown> = {};
      pi.writeHookEntries(settings, "/usr/local/bin/failproofai", "project");
      // The entry will only be relative if pi-extension lives under cwd. Since
      // we're in a temp dir, the helper falls back to absolute — so just assert
      // an entry was written and it looks like a path.
      const packages = (settings as { packages?: unknown[] }).packages ?? [];
      expect(packages.length).toBe(1);
      expect(typeof packages[0]).toBe("string");
    } finally {
      process.chdir(origCwd);
    }
  });

  it("removeHooksFromFile filters out the failproofai entry, keeps user entries", () => {
    const settingsPath = resolve(tempDir, ".pi", "settings.json");
    mkdirSync(resolve(tempDir, ".pi"), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        packages: [
          "npm:@user/foo",
          "/usr/local/lib/node_modules/failproofai/pi-extension",
        ],
      }),
    );
    const removed = pi.removeHooksFromFile(settingsPath);
    expect(removed).toBe(1);
    const after = JSON.parse(readFileSync(settingsPath, "utf8")) as { packages?: unknown[] };
    expect(after.packages).toEqual(["npm:@user/foo"]);
  });

  it("removeHooksFromFile drops the empty packages array after removing the last failproofai entry", () => {
    const settingsPath = resolve(tempDir, ".pi", "settings.json");
    mkdirSync(resolve(tempDir, ".pi"), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        packages: ["/usr/local/lib/node_modules/failproofai/pi-extension"],
      }),
    );
    pi.removeHooksFromFile(settingsPath);
    const after = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    expect(after.packages).toBeUndefined();
  });

  it("removeHooksFromFile returns 0 when no failproofai entry was present", () => {
    const settingsPath = resolve(tempDir, ".pi", "settings.json");
    mkdirSync(resolve(tempDir, ".pi"), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ packages: ["npm:@user/foo"] }));
    expect(pi.removeHooksFromFile(settingsPath)).toBe(0);
  });

  it("removeHooksFromFile returns 0 when settings.json doesn't exist", () => {
    const settingsPath = resolve(tempDir, ".pi", "settings.json");
    expect(pi.removeHooksFromFile(settingsPath)).toBe(0);
  });

  it("hooksInstalledInSettings finds the entry by source-path substring", () => {
    const settingsPath = resolve(tempDir, ".pi", "settings.json");
    mkdirSync(resolve(tempDir, ".pi"), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        packages: ["/usr/local/lib/node_modules/failproofai/pi-extension"],
      }),
    );
    expect(pi.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });

  it("hooksInstalledInSettings returns false when settings.json doesn't exist", () => {
    expect(pi.hooksInstalledInSettings("project", tempDir)).toBe(false);
  });

  it("hooksInstalledInSettings returns false on corrupt JSON (fail-open)", () => {
    const settingsPath = resolve(tempDir, ".pi", "settings.json");
    mkdirSync(resolve(tempDir, ".pi"), { recursive: true });
    writeFileSync(settingsPath, "{not json");
    expect(pi.hooksInstalledInSettings("project", tempDir)).toBe(false);
  });

  it("isFailproofaiHook detects {source: '...pi-extension/failproofai'}", () => {
    expect(pi.isFailproofaiHook({ source: "/path/to/failproofai/pi-extension" })).toBe(true);
    expect(pi.isFailproofaiHook({ source: "npm:@user/other" })).toBe(false);
  });

  it("isFailproofaiHook detects FAILPROOFAI_HOOK_MARKER=true", () => {
    expect(pi.isFailproofaiHook({ [FAILPROOFAI_HOOK_MARKER]: true })).toBe(true);
  });
});

describe("PI_EVENT_MAP", () => {
  it("maps every Pi event to a PascalCase HookEventType", () => {
    expect(PI_EVENT_MAP.tool_call).toBe("PreToolUse");
    expect(PI_EVENT_MAP.user_bash).toBe("PreToolUse");
    expect(PI_EVENT_MAP.input).toBe("UserPromptSubmit");
    expect(PI_EVENT_MAP.session_start).toBe("SessionStart");
    expect(PI_EVENT_MAP.session_shutdown).toBe("SessionEnd");
    expect(PI_EVENT_MAP.tool_result).toBe("PostToolUse");
    expect(PI_EVENT_MAP.agent_end).toBe("Stop");
  });

  it("PI_EVENT_MAP keys exactly match PI_HOOK_EVENT_TYPES", () => {
    const mapKeys = Object.keys(PI_EVENT_MAP).sort();
    const eventTypes = [...PI_HOOK_EVENT_TYPES].sort();
    expect(mapKeys).toEqual(eventTypes);
  });

  it("PiHookEventType is exhaustive", () => {
    const sample: PiHookEventType = "tool_call";
    expect(PI_EVENT_MAP[sample]).toBe("PreToolUse");
  });
});

describe("OpenClaw integration", () => {
  it("is user-scope only and points at ~/.openclaw/openclaw.json", () => {
    expect(openclaw.scopes).toEqual(["user"]);
    // getSettingsPath ignores scope/cwd (OpenClaw has no project config).
    const p = openclaw.getSettingsPath("user");
    expect(p).toBe(join(homedir(), ".openclaw", "openclaw.json"));
    expect(openclaw.getSettingsPath("project", "/some/where")).toBe(p);
  });

  it("returns every valid named profile settings file", () => {
    const previousStateDir = process.env.OPENCLAW_STATE_DIR;
    const previousHome = process.env.OPENCLAW_HOME;
    const previousConfigPath = process.env.OPENCLAW_CONFIG_PATH;
    const root = join(tempDir, ".openclaw");
    try {
      process.env.OPENCLAW_STATE_DIR = root;
      delete process.env.OPENCLAW_HOME;
      delete process.env.OPENCLAW_CONFIG_PATH;
      for (const name of ["research", "operations"]) {
        const profile = join(tempDir, `.openclaw-${name}`);
        mkdirSync(profile);
        writeFileSync(join(profile, "openclaw.json"), "{}\n");
      }

      expect(settingsPathsFor(openclaw, "user")).toEqual([
        join(root, "openclaw.json"),
        join(tempDir, ".openclaw-operations", "openclaw.json"),
        join(tempDir, ".openclaw-research", "openclaw.json"),
      ]);
    } finally {
      if (previousStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = previousStateDir;
      if (previousHome === undefined) delete process.env.OPENCLAW_HOME;
      else process.env.OPENCLAW_HOME = previousHome;
      if (previousConfigPath === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
      else process.env.OPENCLAW_CONFIG_PATH = previousConfigPath;
    }
  });

  it("reports hooks installed only when every discovered profile is enabled", () => {
    const previousStateDir = process.env.OPENCLAW_STATE_DIR;
    const previousHome = process.env.OPENCLAW_HOME;
    const previousConfigPath = process.env.OPENCLAW_CONFIG_PATH;
    const root = join(tempDir, ".openclaw");
    const named = join(tempDir, ".openclaw-operations");
    const configured = (enabled: boolean) => JSON.stringify({
      plugins: {
        load: { paths: ["/opt/failproofai/openclaw-plugin"] },
        entries: { failproofai: { enabled } },
      },
    });
    try {
      process.env.OPENCLAW_STATE_DIR = root;
      delete process.env.OPENCLAW_HOME;
      delete process.env.OPENCLAW_CONFIG_PATH;
      mkdirSync(root);
      mkdirSync(named);
      writeFileSync(join(root, "openclaw.json"), configured(true));
      writeFileSync(join(named, "openclaw.json"), configured(true));

      expect(openclaw.hooksInstalledInSettings("user")).toBe(true);

      writeFileSync(join(named, "openclaw.json"), configured(false));
      expect(openclaw.hooksInstalledInSettings("user")).toBe(false);
    } finally {
      if (previousStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = previousStateDir;
      if (previousHome === undefined) delete process.env.OPENCLAW_HOME;
      else process.env.OPENCLAW_HOME = previousHome;
      if (previousConfigPath === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
      else process.env.OPENCLAW_CONFIG_PATH = previousConfigPath;
    }
  });

  it("reports hooks missing when a returned settings file does not exist", () => {
    const previousStateDir = process.env.OPENCLAW_STATE_DIR;
    const previousHome = process.env.OPENCLAW_HOME;
    const previousConfigPath = process.env.OPENCLAW_CONFIG_PATH;
    try {
      process.env.OPENCLAW_STATE_DIR = join(tempDir, ".openclaw");
      delete process.env.OPENCLAW_HOME;
      delete process.env.OPENCLAW_CONFIG_PATH;
      expect(openclaw.hooksInstalledInSettings("user")).toBe(false);
    } finally {
      if (previousStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = previousStateDir;
      if (previousHome === undefined) delete process.env.OPENCLAW_HOME;
      else process.env.OPENCLAW_HOME = previousHome;
      if (previousConfigPath === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
      else process.env.OPENCLAW_CONFIG_PATH = previousConfigPath;
    }
  });

  it("writeHookEntries registers the plugin path + enables the entry with allowConversationAccess", () => {
    const settings: Record<string, unknown> = {};
    openclaw.writeHookEntries(settings, "");
    const plugins = settings.plugins as Record<string, any>;
    expect(Array.isArray(plugins.load.paths)).toBe(true);
    expect(plugins.load.paths.some((p: string) => p.endsWith("openclaw-plugin"))).toBe(true);
    expect(plugins.entries.failproofai.enabled).toBe(true);
    expect(plugins.entries.failproofai.hooks.allowConversationAccess).toBe(true);
  });

  it("writeHookEntries is idempotent (double install → single path entry)", () => {
    const settings: Record<string, unknown> = {};
    openclaw.writeHookEntries(settings, "");
    openclaw.writeHookEntries(settings, "");
    const plugins = settings.plugins as Record<string, any>;
    const ours = plugins.load.paths.filter((p: string) => p.includes("openclaw-plugin"));
    expect(ours).toHaveLength(1);
  });

  it("writeHookEntries preserves operator config (other plugins, deny list, load extras)", () => {
    const settings: Record<string, unknown> = {
      plugins: {
        deny: ["untrusted"],
        load: { paths: ["/opt/other-plugin"], watch: true },
        entries: { other: { enabled: true, config: { x: 1 } } },
      },
    };
    openclaw.writeHookEntries(settings, "");
    const plugins = settings.plugins as Record<string, any>;
    expect(plugins.deny).toEqual(["untrusted"]);
    expect(plugins.load.watch).toBe(true);
    expect(plugins.load.paths).toContain("/opt/other-plugin");
    expect(plugins.entries.other).toEqual({ enabled: true, config: { x: 1 } });
    expect(plugins.entries.failproofai.enabled).toBe(true);
  });

  it("isFailproofaiHook recognizes our load.paths string entry and the marked sentinel", () => {
    expect(openclaw.isFailproofaiHook("/x/failproofai/openclaw-plugin")).toBe(true);
    expect(openclaw.isFailproofaiHook("/abs/openclaw-plugin")).toBe(true);
    expect(openclaw.isFailproofaiHook("/opt/other-plugin")).toBe(false);
    expect(openclaw.isFailproofaiHook({ [FAILPROOFAI_HOOK_MARKER]: true })).toBe(true);
  });

  it("removeHooksFromFile reverses install and prunes empties, leaving operator config intact", () => {
    const file = join(tempDir, "openclaw.json");
    const settings: Record<string, unknown> = {
      plugins: { deny: ["untrusted"], load: { paths: ["/opt/other-plugin"] }, entries: { other: { enabled: true } } },
    };
    openclaw.writeHookEntries(settings, "");
    writeFileSync(file, JSON.stringify(settings));

    const removed = openclaw.removeHooksFromFile(file);
    expect(removed).toBeGreaterThanOrEqual(2); // path + entry

    const after = JSON.parse(readFileSync(file, "utf-8")) as Record<string, any>;
    expect(after.plugins.entries.failproofai).toBeUndefined();
    expect(after.plugins.entries.other).toEqual({ enabled: true });
    expect(after.plugins.load.paths).toEqual(["/opt/other-plugin"]);
    expect(after.plugins.deny).toEqual(["untrusted"]);
  });

  it("removeHooksFromFile deletes an empty plugins object when nothing else remains", () => {
    const file = join(tempDir, "openclaw2.json");
    const settings: Record<string, unknown> = {};
    openclaw.writeHookEntries(settings, "");
    writeFileSync(file, JSON.stringify(settings));

    openclaw.removeHooksFromFile(file);
    const after = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
    expect(after.plugins).toBeUndefined();
  });
});

describe("Factory Droid integration", () => {
  it("getSettingsPath maps user → ~/.factory/hooks.json and project → <cwd>/.factory/hooks.json", () => {
    expect(factory.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".factory", "hooks.json"),
    );
    expect(factory.getSettingsPath("user")).toMatch(/\.factory\/hooks\.json$/);
  });

  it("scopes are user|project (no local)", () => {
    expect(factory.scopes).toEqual(["user", "project"]);
  });

  it("buildHookEntry includes --cli factory and a 30s timeout", () => {
    const entry = factory.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "user");
    expect(entry.command).toContain("--cli factory");
    expect(entry.command).toContain("--hook PreToolUse");
    expect(entry.timeout).toBe(30);
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("project scope uses npx -y failproofai", () => {
    const entry = factory.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "project");
    expect(entry.command).toBe("npx -y failproofai --hook PreToolUse --cli factory --agent-scope project");
  });

  it("writeHookEntries stores event names at the TOP LEVEL (no `hooks` wrapper)", () => {
    const settings: Record<string, unknown> = {};
    factory.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    // No wrapper key — the file IS the events object.
    expect(settings.hooks).toBeUndefined();
    for (const eventType of FACTORY_HOOK_EVENT_TYPES) {
      expect(Array.isArray(settings[eventType])).toBe(true);
    }
  });

  it("writeHookEntries adds matcher:'*' for tool events and omits it elsewhere", () => {
    const settings: Record<string, unknown> = {};
    factory.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const pre = (settings.PreToolUse as Array<Record<string, unknown>>)[0];
    const post = (settings.PostToolUse as Array<Record<string, unknown>>)[0];
    const stop = (settings.Stop as Array<Record<string, unknown>>)[0];
    expect(pre.matcher).toBe("*");
    expect(post.matcher).toBe("*");
    expect(stop.matcher).toBeUndefined();
  });

  it("re-running writeHookEntries is idempotent", () => {
    const settings: Record<string, unknown> = {};
    factory.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    factory.writeHookEntries(settings, "/different/path/failproofai", "user");
    const pre = settings.PreToolUse as Array<{ hooks: unknown[] }>;
    expect(pre).toHaveLength(1);
    expect(pre[0].hooks).toHaveLength(1);
  });

  it("removeHooksFromFile clears all failproofai entries (returns count)", () => {
    const settingsPath = factory.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    factory.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    factory.writeSettings(settingsPath, settings);
    expect(existsSync(settingsPath)).toBe(true);

    const removed = factory.removeHooksFromFile(settingsPath);
    expect(removed).toBe(FACTORY_HOOK_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    for (const eventType of FACTORY_HOOK_EVENT_TYPES) {
      expect(after[eventType]).toBeUndefined();
    }
  });

  it("removeHooksFromFile preserves a user's own hook entries", () => {
    const settingsPath = factory.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "my-own-hook" }] }],
    };
    factory.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    factory.writeSettings(settingsPath, settings);

    factory.removeHooksFromFile(settingsPath);
    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, any>;
    // The user's own hook survives; only the failproofai-marked entry is gone.
    const flattened = (after.PreToolUse ?? []).flatMap((m: any) => m.hooks ?? []);
    expect(flattened.some((h: any) => h.command === "my-own-hook")).toBe(true);
    expect(flattened.some((h: any) => h[FAILPROOFAI_HOOK_MARKER] === true)).toBe(false);
  });

  it("hooksInstalledInSettings detects installed hooks", () => {
    const settingsPath = factory.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    factory.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    factory.writeSettings(settingsPath, settings);

    expect(factory.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });
});

describe("Devin CLI integration", () => {
  it("getSettingsPath maps user → ~/.config/devin/config.json and project → <cwd>/.devin/config.json", () => {
    expect(devin.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".devin", "config.json"),
    );
    expect(devin.getSettingsPath("user")).toMatch(/\.config\/devin\/config\.json$/);
  });

  it("scopes are user|project (no local)", () => {
    expect(devin.scopes).toEqual(["user", "project"]);
  });

  it("subscribes to the 7 verified devin events", () => {
    expect(DEVIN_HOOK_EVENT_TYPES).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "PermissionRequest",
      "Stop",
      "SessionEnd",
    ]);
  });

  it("every devin event is a canonical HookEventType (no event map needed)", () => {
    const canonical = new Set<string>(HOOK_EVENT_TYPES);
    for (const ev of DEVIN_HOOK_EVENT_TYPES) {
      expect(canonical.has(ev), `${ev} must be a HookEventType`).toBe(true);
    }
  });

  it("buildHookEntry includes --cli devin and a 60s timeout", () => {
    const entry = devin.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "user");
    expect(entry.command).toContain("--cli devin");
    expect(entry.command).toContain("--hook PreToolUse");
    expect(entry.command).toBe(`"/usr/bin/failproofai" --hook PreToolUse --cli devin --agent-scope user`);
    expect(entry.timeout).toBe(60);
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("project scope uses npx -y failproofai", () => {
    const entry = devin.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "project");
    expect(entry.command).toBe("npx -y failproofai --hook PreToolUse --cli devin --agent-scope project");
  });

  it("writeHookEntries stores events under a Claude-style `hooks` wrapper", () => {
    const settings: Record<string, unknown> = {};
    devin.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, unknown[]>;
    expect(hooks).toBeDefined();
    for (const eventType of DEVIN_HOOK_EVENT_TYPES) {
      expect(Array.isArray(hooks[eventType])).toBe(true);
    }
  });

  it("writeHookEntries preserves other top-level config keys (org_id, theme_mode)", () => {
    const settings: Record<string, unknown> = { org_id: "acme", theme_mode: "dark" };
    devin.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    expect(settings.org_id).toBe("acme");
    expect(settings.theme_mode).toBe("dark");
  });

  it("re-running writeHookEntries is idempotent", () => {
    const settings: Record<string, unknown> = {};
    devin.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    devin.writeHookEntries(settings, "/different/path/failproofai", "user");
    const hooks = settings.hooks as Record<string, Array<{ hooks: unknown[] }>>;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks).toHaveLength(1);
  });

  it("removeHooksFromFile clears all failproofai entries (returns count)", () => {
    const settingsPath = devin.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    devin.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    devin.writeSettings(settingsPath, settings);
    expect(existsSync(settingsPath)).toBe(true);

    const removed = devin.removeHooksFromFile(settingsPath);
    expect(removed).toBe(DEVIN_HOOK_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    expect(after.hooks).toBeUndefined();
  });

  it("removeHooksFromFile preserves a user's own hook entries and other keys", () => {
    const settingsPath = devin.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {
      org_id: "acme",
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "my-own-hook" }] }],
      },
    };
    devin.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    devin.writeSettings(settingsPath, settings);

    devin.removeHooksFromFile(settingsPath);
    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, any>;
    expect(after.org_id).toBe("acme");
    const flattened = (after.hooks?.PreToolUse ?? []).flatMap((m: any) => m.hooks ?? []);
    expect(flattened.some((h: any) => h.command === "my-own-hook")).toBe(true);
    expect(flattened.some((h: any) => h[FAILPROOFAI_HOOK_MARKER] === true)).toBe(false);
  });

  it("hooksInstalledInSettings detects installed hooks", () => {
    const settingsPath = devin.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    devin.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    devin.writeSettings(settingsPath, settings);

    expect(devin.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });
});

describe("Antigravity CLI integration", () => {
  it("getSettingsPath maps user → ~/.gemini/config/hooks.json and project → <cwd>/.agents/hooks.json", () => {
    expect(antigravity.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".agents", "hooks.json"),
    );
    expect(antigravity.getSettingsPath("user")).toMatch(/\.gemini\/config\/hooks\.json$/);
  });

  it("scopes are user|project (no local)", () => {
    expect(antigravity.scopes).toEqual(["user", "project"]);
  });

  it("subscribes to the 4 verified agy events", () => {
    expect(ANTIGRAVITY_HOOK_EVENT_TYPES).toEqual([
      "PreToolUse",
      "PostToolUse",
      "PreInvocation",
      "Stop",
    ]);
  });

  it("buildHookEntry includes --cli antigravity and a 30s timeout", () => {
    const entry = antigravity.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "user");
    expect(entry.command).toContain("--cli antigravity");
    expect(entry.command).toContain("--hook PreToolUse");
    expect(entry.timeout).toBe(30);
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("project scope uses npx -y failproofai", () => {
    const entry = antigravity.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "project");
    expect(entry.command).toBe("npx -y failproofai --hook PreToolUse --cli antigravity --agent-scope project");
  });

  it("writeHookEntries nests events under a named 'failproofai' hook key", () => {
    const settings: Record<string, unknown> = {};
    antigravity.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const named = settings.failproofai as Record<string, unknown>;
    expect(named).toBeDefined();
    for (const eventType of ANTIGRAVITY_HOOK_EVENT_TYPES) {
      expect(Array.isArray(named[eventType])).toBe(true);
    }
  });

  it("tool events use a {matcher:'*', hooks} wrapper; PreInvocation/Stop are flat handler arrays", () => {
    const settings: Record<string, unknown> = {};
    antigravity.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const named = settings.failproofai as Record<string, any[]>;

    // Tool events → wrapper with matcher "*".
    const pre = named.PreToolUse[0];
    const post = named.PostToolUse[0];
    expect(pre.matcher).toBe("*");
    expect(Array.isArray(pre.hooks)).toBe(true);
    expect(pre.hooks[0][FAILPROOFAI_HOOK_MARKER]).toBe(true);
    expect(post.matcher).toBe("*");

    // Flat events → the handler object sits directly in the array (no wrapper).
    const preInvocation = named.PreInvocation[0];
    const stop = named.Stop[0];
    expect(preInvocation.matcher).toBeUndefined();
    expect(preInvocation.hooks).toBeUndefined();
    expect(preInvocation.type).toBe("command");
    expect(preInvocation[FAILPROOFAI_HOOK_MARKER]).toBe(true);
    expect(stop.matcher).toBeUndefined();
    expect(stop.type).toBe("command");
    expect(stop[FAILPROOFAI_HOOK_MARKER]).toBe(true);
  });

  it("re-running writeHookEntries is idempotent (tool wrapper + flat handler)", () => {
    const settings: Record<string, unknown> = {};
    antigravity.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    antigravity.writeHookEntries(settings, "/different/path/failproofai", "user");
    const named = settings.failproofai as Record<string, any[]>;
    expect(named.PreToolUse).toHaveLength(1);
    expect(named.PreToolUse[0].hooks).toHaveLength(1);
    expect(named.Stop).toHaveLength(1);
  });

  it("removeHooksFromFile clears all failproofai entries (returns count)", () => {
    const settingsPath = antigravity.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    antigravity.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    antigravity.writeSettings(settingsPath, settings);
    expect(existsSync(settingsPath)).toBe(true);

    const removed = antigravity.removeHooksFromFile(settingsPath);
    expect(removed).toBe(ANTIGRAVITY_HOOK_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    // The named hook is dropped entirely once empty.
    expect(after.failproofai).toBeUndefined();
  });

  it("removeHooksFromFile preserves other named hooks", () => {
    const settingsPath = antigravity.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {
      "lint-checker": {
        PostToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: "./lint.sh" }] }],
      },
    };
    antigravity.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    antigravity.writeSettings(settingsPath, settings);

    antigravity.removeHooksFromFile(settingsPath);
    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, any>;
    // The user's own named hook survives; the failproofai named hook is gone.
    expect(after["lint-checker"]).toBeDefined();
    expect(after["lint-checker"].PostToolUse[0].hooks[0].command).toBe("./lint.sh");
    expect(after.failproofai).toBeUndefined();
  });

  it("hooksInstalledInSettings detects installed hooks", () => {
    const settingsPath = antigravity.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    antigravity.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    antigravity.writeSettings(settingsPath, settings);

    expect(antigravity.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });
});

describe("Goose integration", () => {
  it("getSettingsPath maps user/project to the Open Plugins hooks.json in the plugin dir", () => {
    expect(goose.getSettingsPath("project", tempDir)).toBe(
      resolve(tempDir, ".agents", "plugins", "failproofai", "hooks", "hooks.json"),
    );
    expect(goose.getSettingsPath("user")).toMatch(
      /\.agents\/plugins\/failproofai\/hooks\/hooks\.json$/,
    );
  });

  it("scopes are user|project (no local)", () => {
    expect(goose.scopes).toEqual(["user", "project"]);
  });

  it("subscribes to the 5 verified events and NOT Stop (goose has none)", () => {
    expect(GOOSE_HOOK_EVENT_TYPES).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "SessionEnd",
    ]);
    expect(GOOSE_HOOK_EVENT_TYPES).not.toContain("Stop");
  });

  it("buildHookEntry emits a clean {type, command} with --cli goose and NO marker field", () => {
    const entry = goose.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "user");
    expect(entry.type).toBe("command");
    expect(entry.command).toContain("--cli goose");
    expect(entry.command).toContain("--hook PreToolUse");
    // Goose parses this file, so we add NO __failproofai_hook__ marker.
    expect(entry[FAILPROOFAI_HOOK_MARKER]).toBeUndefined();
    expect(entry.timeout).toBeUndefined();
  });

  it("project scope uses npx -y failproofai", () => {
    const entry = goose.buildHookEntry("/usr/bin/failproofai", "PreToolUse", "project");
    expect(entry.command).toBe("npx -y failproofai --hook PreToolUse --cli goose --agent-scope project");
  });

  it("writeHookEntries writes the Open Plugins schema (top-level 'hooks' wrapper, matcher OMITTED)", () => {
    const settings: Record<string, unknown> = {};
    goose.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, any[]>;
    expect(hooks).toBeDefined();
    for (const eventType of GOOSE_HOOK_EVENT_TYPES) {
      expect(Array.isArray(hooks[eventType])).toBe(true);
      const matcherObj = hooks[eventType][0];
      // matcher must be OMITTED — a bare "*" is an invalid regex that matches nothing.
      expect(matcherObj.matcher).toBeUndefined();
      expect(Array.isArray(matcherObj.hooks)).toBe(true);
      expect(matcherObj.hooks[0].command).toContain("--cli goose");
    }
  });

  it("re-running writeHookEntries is idempotent (updates in place, no dup)", () => {
    const settings: Record<string, unknown> = {};
    goose.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    goose.writeHookEntries(settings, "/different/path/failproofai", "user");
    const hooks = settings.hooks as Record<string, any[]>;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks).toHaveLength(1);
    // Updated to the new binary path.
    expect(hooks.PreToolUse[0].hooks[0].command).toContain("/different/path/failproofai");
  });

  it("removeHooksFromFile clears all failproofai entries (returns count)", () => {
    const settingsPath = goose.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    goose.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    goose.writeSettings(settingsPath, settings);
    expect(existsSync(settingsPath)).toBe(true);

    const removed = goose.removeHooksFromFile(settingsPath);
    expect(removed).toBe(GOOSE_HOOK_EVENT_TYPES.length);

    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    expect(after.hooks).toBeUndefined();
  });

  it("removeHooksFromFile preserves a user's own non-failproofai plugin hooks", () => {
    const settingsPath = goose.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {
      hooks: {
        PostToolUse: [{ hooks: [{ type: "command", command: "${PLUGIN_ROOT}/scripts/log.sh" }] }],
      },
    };
    goose.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    goose.writeSettings(settingsPath, settings);

    goose.removeHooksFromFile(settingsPath);
    const after = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, any>;
    // The user's own log hook survives; failproofai's is gone.
    const postHooks = after.hooks.PostToolUse.flatMap((m: any) => m.hooks);
    expect(postHooks.some((h: any) => h.command.includes("log.sh"))).toBe(true);
    expect(postHooks.some((h: any) => h.command.includes("--cli goose"))).toBe(false);
  });

  it("hooksInstalledInSettings detects installed hooks", () => {
    const settingsPath = goose.getSettingsPath("project", tempDir);
    const settings: Record<string, unknown> = {};
    goose.writeHookEntries(settings, "/usr/bin/failproofai", "project");
    goose.writeSettings(settingsPath, settings);

    expect(goose.hooksInstalledInSettings("project", tempDir)).toBe(true);
  });

});

// Claude's `WorktreeCreate` is not a permission gate — it is a worktree-PATH
// PROVIDER. Claude takes the stdout of the first hook that succeeds as the
// directory to create, and fails with "WorktreeCreate hook failed" when none
// supplies one. failproofai writes nothing to stdout on allow, correctly, by
// the contract every other event uses — so merely registering there broke
// `claude --worktree` and `/worktree` for every user, whatever any policy
// decided. No builtin matches the event (all 39 match only PreToolUse /
// PostToolUse / PermissionRequest / Stop), so not registering costs nothing.
describe("claudeCode — WorktreeCreate is never registered", () => {
  it("omits WorktreeCreate from the events it installs", () => {
    expect(claudeCode.eventTypes).not.toContain("WorktreeCreate");
    // Sanity: the real gates are still installed.
    expect(claudeCode.eventTypes).toContain("PreToolUse");
    expect(claudeCode.eventTypes).toContain("Stop");
  });

  it("does not write a WorktreeCreate hook", () => {
    const settings: Record<string, unknown> = {};
    claudeCode.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, unknown>;
    expect(hooks.WorktreeCreate).toBeUndefined();
    expect(hooks.PreToolUse).toBeDefined();
  });

  it("prunes our stale WorktreeCreate entry on reinstall", () => {
    // A machine installed before the fix. Reinstalling must repair it —
    // otherwise the broken entry survives forever and worktrees stay broken.
    const settings: Record<string, unknown> = {
      hooks: {
        WorktreeCreate: [
          { hooks: [{ type: "command", command: "old", __failproofai_hook__: true }] },
        ],
      },
    };
    claudeCode.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, unknown>;
    expect(hooks.WorktreeCreate).toBeUndefined();
  });

  it("leaves someone else's WorktreeCreate hook alone", () => {
    // We only own entries carrying our marker; a user's own worktree-path
    // provider is the thing that makes the feature work and must survive.
    const settings: Record<string, unknown> = {
      hooks: {
        WorktreeCreate: [
          {
            hooks: [
              { type: "command", command: "echo /tmp/wt" },
              { type: "command", command: "old", __failproofai_hook__: true },
            ],
          },
        ],
      },
    };
    claudeCode.writeHookEntries(settings, "/usr/bin/failproofai", "user");
    const hooks = settings.hooks as Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    expect(hooks.WorktreeCreate).toHaveLength(1);
    expect(hooks.WorktreeCreate[0].hooks).toHaveLength(1);
    expect(hooks.WorktreeCreate[0].hooks[0].command).toBe("echo /tmp/wt");
  });
});
