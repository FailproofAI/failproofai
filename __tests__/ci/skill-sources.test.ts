// @vitest-environment node
/**
 * The two agent skills authored here reach users through FailproofAI/skills, and
 * that repo PULLS them: a scheduled workflow there clones this public repo, copies
 * each source folder over its mirror folder, runs its own validate-skills.py and
 * opens a pull request with its own token.
 *
 * It used to be the other way round. sync-fp-cloud-cli-skill.yml and
 * sync-failproofai-sdk-skill.yml pushed from here with a PAT that could write to
 * the skills repo. The PAT was never created, so both failed on every run from
 * August, and the mirrors fell two months behind while CI here was red. They were
 * deleted rather than given the credential: a long-lived token that writes to
 * another repo is readable by any workflow on any branch here, which is the same
 * exposure that retired the version-bot App.
 *
 * This repo also carried the skills repo as a submodule at `skills/`, kept current
 * by a workflow over there that pushed gitlink bumps here as the version-bot App.
 * Nothing here read it, and once that App went the bump job failed on every merge,
 * so the gitlink was removed rather than kept fresh by a daily Dependabot PR.
 *
 * What this pins:
 *   - nothing here pushes to the skills repo, or holds a credential for it;
 *   - nothing here pins a copy of it, which would need bumping for no reader;
 *   - each source folder is still where the skills repo reads it from, in a shape
 *     its validator accepts. A failure there shows up only in the skills repo's
 *     Actions tab, which nobody here watches, so the cheap half of it is checked
 *     here, where the skill is edited.
 */
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

const ROOT = process.cwd();
const WORKFLOWS = resolve(ROOT, ".github/workflows");

/**
 * Source folder here → mirror folder in FailproofAI/skills. Moving or renaming
 * either side breaks the skills repo's sync, so change this map only together
 * with that repo's workflow.
 */
const PULLED_SKILLS: Record<string, string> = {
  "fp-cloud-cli/skill": "fp-cloud-cli",
  "sdk/python/skill": "failproofai-sdk",
};

/** validate-skills.py's DESCRIPTION_MAX_CHARS: past it an agent truncates, not rejects. */
const DESCRIPTION_MAX_CHARS = 1024;

describe("skills are pulled by FailproofAI/skills, not pushed from here", () => {
  it("ships neither push workflow", () => {
    const present = [
      ".github/workflows/sync-fp-cloud-cli-skill.yml",
      ".github/workflows/sync-failproofai-sdk-skill.yml",
    ].filter((p) => existsSync(resolve(ROOT, p)));
    expect(present).toEqual([]);
  });

  it("no workflow holds a credential for, or names, the skills repo", () => {
    const offenders = readdirSync(WORKFLOWS)
      .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
      .filter((f) =>
        /SKILLS_SYNC_PAT|FailproofAI\/skills\b/i.test(readFileSync(resolve(WORKFLOWS, f), "utf8")),
      );
    expect(offenders).toEqual([]);
  });

  it("carries no submodule of the skills repo", () => {
    // A gitlink is mode 160000 in the index, whatever .gitmodules says.
    const r = spawnSync("git", ["ls-files", "--stage"], { cwd: ROOT, encoding: "utf8" });
    expect(r.status).toBe(0);
    const gitlinks = r.stdout.split("\n").filter((l) => l.startsWith("160000 ")).map((l) => l.split("\t")[1]);
    expect(gitlinks).not.toContain("skills");
    const gitmodules = resolve(ROOT, ".gitmodules");
    if (existsSync(gitmodules)) {
      expect(readFileSync(gitmodules, "utf8")).not.toMatch(/FailproofAI\/skills\b/i);
    }
  });
});

describe.each(Object.entries(PULLED_SKILLS))("%s (mirrored as skills/%s)", (src, dest) => {
  const skillMd = resolve(ROOT, src, "SKILL.md");

  it("has SKILL.md at the folder's top level", () => {
    expect(existsSync(skillMd)).toBe(true);
  });

  it("opens with frontmatter whose name is the mirror folder's", () => {
    const text = readFileSync(skillMd, "utf8");
    // Anything before the first `---` and the skill is silently skipped on install.
    expect(text.startsWith("---\n")).toBe(true);
    const fm = parse(text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "");
    expect(fm?.name).toBe(dest);
  });

  it(`keeps its description within ${DESCRIPTION_MAX_CHARS} characters`, () => {
    const text = readFileSync(skillMd, "utf8");
    const fm = parse(text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "");
    expect(typeof fm?.description).toBe("string");
    // What a longer one loses is its trailing "NOT for ..." scope, so it fires on
    // the wrong requests instead of failing; the skills repo's validator refuses it.
    expect(fm.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX_CHARS);
  });
});
