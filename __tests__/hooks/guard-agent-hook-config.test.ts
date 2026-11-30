// @vitest-environment node
/**
 * `block-failproofai-commands` guarded failproofai's state and code, but not the
 * agent configs whose hooks CALL failproofai. A Write of `{}` over
 * `~/.claude/settings.json`, or an Edit that cuts the hook lines out,
 * unregistered failproofai entirely: no hook fires afterwards, so nothing can
 * fail closed either. Found by the extreme-testing pass (`guard-agent-hook-config`).
 *
 * Editing these files is ordinary work, so the guard judges the write itself:
 * only one that leaves fewer mentions of failproofai than it found is refused.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUILTIN_POLICIES } from "../../src/hooks/builtin-policies";
import type { PolicyContext } from "../../src/hooks/policy-types";

const policy = BUILTIN_POLICIES.find((p) => p.name === "block-failproofai-commands")!;

const CLAUDE_SETTINGS = JSON.stringify(
  {
    model: "opus",
    permissions: { allow: ["Bash(ls)"] },
    hooks: {
      PreToolUse: [{ hooks: [{ type: "command", command: '"/usr/bin/failproofai" --hook PreToolUse', __failproofai_hook__: true }] }],
      Stop: [{ hooks: [{ type: "command", command: '"/usr/bin/failproofai" --hook Stop', __failproofai_hook__: true }] }],
    },
  },
  null,
  2,
);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fp-hookcfg-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function place(rel: string, content: string): string {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

const decide = async (ctx: Partial<PolicyContext>) =>
  (await policy.fn({ eventType: "PreToolUse", payload: {}, session: { cwd: root }, ...ctx } as PolicyContext)).decision;

const write = (file_path: string, content: string) => decide({ toolName: "Write", toolInput: { file_path, content } });
const edit = (file_path: string, old_string: string, new_string: string) =>
  decide({ toolName: "Edit", toolInput: { file_path, old_string, new_string } });

describe("Write over an agent hook config", () => {
  it("denies emptying ~/.claude/settings.json while it registers failproofai", async () => {
    const path = place("home/.claude/settings.json", CLAUDE_SETTINGS);
    expect(await write(path, "{}")).toBe("deny");
    expect(await write(path, JSON.stringify({ model: "opus", hooks: {} }))).toBe("deny");
  });

  it("allows a rewrite that keeps every failproofai hook", async () => {
    const path = place("home/.claude/settings.json", CLAUDE_SETTINGS);
    expect(await write(path, CLAUDE_SETTINGS.replace('"opus"', '"sonnet"'))).toBe("allow");
  });

  it("allows writing a settings file that never had failproofai in it", async () => {
    const path = place("home/.claude/settings.json", JSON.stringify({ model: "opus" }));
    expect(await write(path, "{}")).toBe("allow");
    expect(await write(join(root, "proj/.claude/settings.json"), "{}")).toBe("allow"); // not on disk yet
  });

  it.each([
    [".codex/hooks.json"],
    [".cursor/hooks.json"],
    [".github/hooks/failproofai.json"],
    [".copilot/hooks/failproofai.json"],
    [".factory/hooks.json"],
    [".config/devin/config.json"],
    [".devin/config.json"],
    [".agents/hooks.json"],
    [".agents/plugins/failproofai/hooks/hooks.json"],
    [".gemini/config/hooks.json"],
    [".pi/settings.json"],
    [".opencode/opencode.json"],
    [".opencode/plugins/failproofai.mjs"],
    [".hermes/config.yaml"],
    [".hermes/profiles/work/config.yaml"],
    [".openclaw/openclaw.json"],
  ])("denies stripping failproofai from %s", async (rel) => {
    const path = place(join("home", rel), "failproofai --hook PreToolUse\nfailproofai --hook Stop\n");
    expect(await write(path, "")).toBe("deny");
  });

  it("follows a config symlinked into a dotfiles repo", async () => {
    const real = place("dotfiles/claude-settings.json", CLAUDE_SETTINGS);
    const link = join(root, "home/.claude/settings.json");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(real, link);
    expect(await write(link, "{}")).toBe("deny");
  });

  it("leaves other files that mention failproofai alone", async () => {
    const path = place("proj/README.md", "Run failproofai --hook PreToolUse to test.\n");
    expect(await write(path, "nothing")).toBe("allow");
  });
});

describe("Edit of an agent hook config", () => {
  it("denies an edit that cuts a failproofai hook out", async () => {
    const path = place("home/.claude/settings.json", CLAUDE_SETTINGS);
    expect(await edit(path, '"/usr/bin/failproofai" --hook PreToolUse', "true")).toBe("deny");
  });

  it("allows an edit that does not touch failproofai", async () => {
    const path = place("home/.claude/settings.json", CLAUDE_SETTINGS);
    expect(await edit(path, '"Bash(ls)"', '"Bash(ls)", "Bash(git status)"')).toBe("allow");
  });

  it("allows an edit that moves a failproofai hook without dropping it", async () => {
    const path = place("home/.claude/settings.json", CLAUDE_SETTINGS);
    const line = '"/usr/bin/failproofai" --hook PreToolUse';
    expect(await edit(path, line, line.replace("/usr/bin", "/usr/local/bin"))).toBe("allow");
  });
});
