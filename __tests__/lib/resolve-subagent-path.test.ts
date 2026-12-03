// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, relative } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveSubagentPath } from "@/lib/resolve-subagent-path";

/** The one path `access` refuses with EACCES; every other path hits the real filesystem. */
let deniedPath: string | null = null;

vi.mock("fs/promises", async () => {
  const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises");
  return {
    ...actual,
    access: vi.fn(async (path, mode) => {
      if (path === deniedPath) {
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      }
      return actual.access(path, mode);
    }),
  };
});

describe("resolveSubagentPath", () => {
  let fixtureRoot: string;
  let projectsPath: string;

  const projectName = "project";
  const sessionId = "session";
  const agentId = "abc123";

  beforeEach(async () => {
    deniedPath = null;
    fixtureRoot = await mkdtemp(join(tmpdir(), "failproofai-subagents-"));
    projectsPath = join(fixtureRoot, "projects");
    await mkdir(join(projectsPath, projectName, sessionId, "subagents"), { recursive: true });
  });

  afterEach(async () => {
    deniedPath = null;
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  async function touch(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "");
  }

  it("returns candidate 1 when the project-level agent log exists", async () => {
    const candidate = join(projectsPath, projectName, `agent-${agentId}.jsonl`);
    await touch(candidate);

    await expect(resolveSubagentPath(projectsPath, projectName, sessionId, agentId)).resolves.toBe(candidate);
  });

  it("returns candidate 2 when candidate 1 is missing", async () => {
    const candidate = join(projectsPath, projectName, sessionId, `agent-${agentId}.jsonl`);
    await touch(candidate);

    await expect(resolveSubagentPath(projectsPath, projectName, sessionId, agentId)).resolves.toBe(candidate);
  });

  it("returns candidate 3 when candidates 1 and 2 are missing", async () => {
    const candidate = join(projectsPath, projectName, sessionId, "subagents", `agent-${agentId}.jsonl`);
    await touch(candidate);

    await expect(resolveSubagentPath(projectsPath, projectName, sessionId, agentId)).resolves.toBe(candidate);
  });

  it("returns candidate 1 when all candidate paths exist", async () => {
    const candidate1 = join(projectsPath, projectName, `agent-${agentId}.jsonl`);
    const candidate2 = join(projectsPath, projectName, sessionId, `agent-${agentId}.jsonl`);
    const candidate3 = join(projectsPath, projectName, sessionId, "subagents", `agent-${agentId}.jsonl`);
    await touch(candidate3);
    await touch(candidate2);
    await touch(candidate1);

    await expect(resolveSubagentPath(projectsPath, projectName, sessionId, agentId)).resolves.toBe(candidate1);
  });

  it("returns null when none of the candidate paths exist", async () => {
    await expect(resolveSubagentPath(projectsPath, projectName, sessionId, agentId)).resolves.toBeNull();
  });

  it("does not resolve an existing candidate outside the projects path", async () => {
    const traversalAgentId = "../../../../escape";
    const escapedCandidate = join(projectsPath, projectName, `agent-${traversalAgentId}.jsonl`);
    expect(relative(projectsPath, escapedCandidate).startsWith("..")).toBe(true);
    expect(relative(fixtureRoot, escapedCandidate).startsWith("..")).toBe(false);
    await touch(escapedCandidate);

    await expect(resolveSubagentPath(projectsPath, projectName, sessionId, traversalAgentId)).resolves.toBeNull();
  });

  it("prevents path traversal when projectName attempts to escape projectsPath", async () => {
    const traversalProject = "../outside";
    const escapedCandidate = join(projectsPath, traversalProject, `agent-${agentId}.jsonl`);
    await touch(escapedCandidate);

    await expect(resolveSubagentPath(projectsPath, traversalProject, sessionId, agentId)).resolves.toBeNull();
  });

  it("stops searching on an unexpected error (EACCES) even when a later candidate exists", async () => {
    deniedPath = join(projectsPath, projectName, `agent-${agentId}.jsonl`);
    await touch(join(projectsPath, projectName, sessionId, `agent-${agentId}.jsonl`));

    await expect(resolveSubagentPath(projectsPath, projectName, sessionId, agentId)).resolves.toBeNull();
  });
});
