// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { join } from "path";

// Mock os module before importing paths
vi.mock("os", () => ({
  homedir: vi.fn(() => "/mock/home"),
}));

import {
  decodeFolderName,
  projectDisplayName,
  getDefaultClaudeProjectsPath,
  getClaudeProjectsPath,
} from "@/lib/paths";

describe("projectDisplayName", () => {
  it("decodes filesystem-backed project folder names as before", () => {
    expect(projectDisplayName("-home-user-project", "/home/user/project")).toBe(
      "/home/user/project",
    );
    expect(projectDisplayName("-home-user-project")).toBe("/home/user/project");
  });

  it("renders gateway projects from their path, keeping hyphens in the segments", () => {
    // decodeFolderName would split the Hermes profile `my-bot` into `my/bot`.
    expect(projectDisplayName("hermes-my-bot-cron", "hermes:my-bot:cron")).toBe(
      "hermes/my-bot/cron",
    );
    expect(projectDisplayName("hermes-default-slack", "hermes:default:slack")).toBe(
      "hermes/default/slack",
    );
    expect(projectDisplayName("openclaw-telegram", "openclaw:telegram")).toBe(
      "openclaw/telegram",
    );
  });

  it("does not mistake a lowercase Windows drive letter for a gateway path", () => {
    expect(projectDisplayName("c--code-project", "c:/code/project")).toBe("c:/code/project");
  });
});

describe("decodeFolderName", () => {
  it("decodes Windows drive-letter path: C--code-project", () => {
    expect(decodeFolderName("C--code-project")).toBe("C:/code/project");
  });

  it("decodes Unix path: -home-user-project", () => {
    expect(decodeFolderName("-home-user-project")).toBe("/home/user/project");
  });

  it("handles name with no dashes", () => {
    expect(decodeFolderName("project")).toBe("project");
  });

  it("handles single dash (root path)", () => {
    expect(decodeFolderName("-")).toBe("/");
  });
});

describe("getDefaultClaudeProjectsPath", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.FAILPROOFAI_LAUNCH_CWD;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns {homedir}/.claude/projects", () => {
    const result = getDefaultClaudeProjectsPath();
    expect(result).toContain(".claude");
    expect(result).toContain("projects");
    expect(result).toContain("/mock/home");
  });

  it("uses CLAUDE_CONFIG_DIR/projects when CLAUDE_CONFIG_DIR is set", () => {
    process.env.CLAUDE_CONFIG_DIR = "/mock/home/.claude-work";
    expect(getDefaultClaudeProjectsPath()).toBe(
      join("/mock/home/.claude-work", "projects"),
    );
  });

  it("resolves a relative CLAUDE_CONFIG_DIR from the launch directory", () => {
    process.env.FAILPROOFAI_LAUNCH_CWD = "/mock/home/work";
    process.env.CLAUDE_CONFIG_DIR = ".claude-work";
    expect(getDefaultClaudeProjectsPath()).toBe(
      join("/mock/home/work", ".claude-work", "projects"),
    );
  });

  it("ignores a blank CLAUDE_CONFIG_DIR", () => {
    process.env.CLAUDE_CONFIG_DIR = "   ";
    expect(getDefaultClaudeProjectsPath()).toBe(
      join("/mock/home", ".claude", "projects"),
    );
  });
});

describe("getClaudeProjectsPath", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns CLAUDE_PROJECTS_PATH when set", () => {
    process.env.CLAUDE_PROJECTS_PATH = "/custom/path";
    expect(getClaudeProjectsPath()).toBe("/custom/path");
  });

  it("prefers CLAUDE_PROJECTS_PATH over CLAUDE_CONFIG_DIR", () => {
    process.env.CLAUDE_PROJECTS_PATH = "/custom/path";
    process.env.CLAUDE_CONFIG_DIR = "/mock/home/.claude-work";
    expect(getClaudeProjectsPath()).toBe("/custom/path");
  });

  it("falls back to default when CLAUDE_PROJECTS_PATH is not set", () => {
    delete process.env.CLAUDE_PROJECTS_PATH;
    const result = getClaudeProjectsPath();
    expect(result).toContain(".claude");
    expect(result).toContain("projects");
  });
});
