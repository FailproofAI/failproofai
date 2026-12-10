// @vitest-environment node
/**
 * Changelogs are written from GitHub Release notes, not by pull requests.
 *
 * Every pull request used to add its entry to the top of CHANGELOG.md, so any two
 * open at once conflicted there. Now each publish workflow ends, after a STABLE
 * release, with a `changelog` job (`.github/workflows/changelog-pr.yml`) that writes
 * the release's notes into its package's changelog through scripts/
 * changelog-from-release.py and opens a pull request for it.
 *
 * This file runs that script for real, and pins the four publish workflows to the
 * shared job, so a package cannot quietly drop out of the flow.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const ROOT = process.cwd();
const SCRIPT = resolve(ROOT, "scripts/changelog-from-release.py");
const WORKFLOWS = resolve(ROOT, ".github/workflows");

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "fp-changelog-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
/** Run the script on a fresh copy of `changelog` with `notes`; return the result and the file. */
function write(changelog: string, version: string, notes: string, date = "2026-12-09") {
  n += 1;
  const file = join(dir, `CHANGELOG-${n}.md`);
  const notesFile = join(dir, `notes-${n}.md`);
  writeFileSync(file, changelog);
  writeFileSync(notesFile, notes);
  let ok = true;
  let out = "";
  try {
    out = execFileSync("python3", [SCRIPT, file, version, notesFile, date], { encoding: "utf8" });
  } catch (error: any) {
    ok = false;
    out = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
  return { ok, out, text: readFileSync(file, "utf8"), file, notesFile };
}

const PREAMBLE = "# Changelog\n\nWritten from release notes.\n\n";

describe("scripts/changelog-from-release.py", () => {
  it("replaces the version's section, heading included, and leaves the others", () => {
    const before = `${PREAMBLE}## 1.0.21 — 2026-12-04\n\n### Fixes\n\n- an entry a PR wrote\n\n## 1.0.20 — 2026-12-03\n\n- older\n`;
    const { ok, text } = write(before, "1.0.21", "### Highlights\n\n- what the release says\n");
    expect(ok).toBe(true);
    expect(text).toBe(
      `${PREAMBLE}## 1.0.21 — 2026-12-09\n\n### Highlights\n\n- what the release says\n\n## 1.0.20 — 2026-12-03\n\n- older\n`,
    );
  });

  it("is a no-op when run again with the same notes", () => {
    const first = write(`${PREAMBLE}## 1.0.20 — 2026-12-03\n\n- older\n`, "1.0.21", "- new\n");
    const again = write(first.text, "1.0.21", "- new\n");
    expect(again.ok).toBe(true);
    expect(again.text).toBe(first.text);
    expect(again.out).toContain("already carries");
  });

  it("opens a section above the newest one, below the preamble, when there is none", () => {
    const { text } = write(`${PREAMBLE}## 1.0.20 — 2026-12-03\n\n- older\n`, "1.0.21", "- new\n");
    expect(text).toBe(`${PREAMBLE}## 1.0.21 — 2026-12-09\n\n- new\n\n## 1.0.20 — 2026-12-03\n\n- older\n`);
  });

  it("never mistakes a beta's or a longer version's section for this one", () => {
    // `1.0.21` against `1.0.21-beta.0`, and `0.0.1b1` against `0.0.1b10`: matched up
    // to the next space, so the wrong release never gets the notes.
    const betas = `${PREAMBLE}## 1.0.21-beta.0 — 2026-12-01\n\n- beta\n`;
    const stable = write(betas, "1.0.21", "- stable\n").text;
    expect(stable).toContain("## 1.0.21-beta.0 — 2026-12-01\n\n- beta\n");
    expect(stable.indexOf("## 1.0.21 — ")).toBeLessThan(stable.indexOf("## 1.0.21-beta.0"));

    const ten = `${PREAMBLE}## 0.0.1b10 — 2026-12-01\n\n- tenth\n`;
    const first = write(ten, "0.0.1b1", "- first\n").text;
    expect(first).toContain("- tenth");
    expect(first).toMatch(/^## 0\.0\.1b1 — 2026-12-09$/m);
  });

  it("moves the notes' headings down until the highest is ###, and leaves code alone", () => {
    // `#`/`##` in the notes would read as version sections to every parser of
    // these files. 1.0.20's real notes open with a `#` title and `##` headings.
    const notes = "# failproofai 1.0.21\n\n## Highlights\n\n- a\n\n```md\n## not a heading\n```\n\n### Detail\n";
    const { text } = write(PREAMBLE, "1.0.21", notes);
    expect(text).toContain("### failproofai 1.0.21\n\n#### Highlights\n");
    expect(text).toContain("```md\n## not a heading\n```");
    expect(text).toContain("##### Detail");
    // The version heading, and the fenced line left as it was.
    expect(text.match(/^## .*$/gm)).toEqual(["## 1.0.21 — 2026-12-09", "## not a heading"]);

    // Notes already written the changelog's way keep their headings.
    const same = write(PREAMBLE, "0.0.5", "### Fixes\n\n- a fix\n").text;
    expect(same).toContain("## 0.0.5 — 2026-12-09\n\n### Fixes\n\n- a fix\n");
  });

  it("never takes a `##` line inside fenced code for a section boundary", () => {
    const notes = "### Setup\n\n```sh\n## Configure the SDK\nfp login\n```\n\n### Fixes\n\n- a fix\n";
    const older = "## 1.0.20 — 2026-12-03\n\n- older\n";
    const first = write(`${PREAMBLE}${older}`, "1.0.21", notes);
    // Run again with the same notes: nothing changes, nothing is duplicated.
    const again = write(first.text, "1.0.21", notes);
    expect(again.text).toBe(first.text);
    expect(again.out).toContain("already carries");
    // Replaced with other notes: nothing of the fenced example is left behind.
    const replaced = write(first.text, "1.0.21", "### Fixes\n\n- only this\n");
    expect(replaced.text).toBe(`${PREAMBLE}## 1.0.21 — 2026-12-09\n\n### Fixes\n\n- only this\n\n${older}`);
  });

  it("closes a fence only on a run as long as the one that opened it", () => {
    // A ```` fence holding a ``` example: the inner ``` does not end the code.
    const notes = "## Notes\n\n````md\n```\n## code\n```\n````\n\n## Fixes\n\n- y\n";
    const { text } = write(PREAMBLE, "2.0.0", notes);
    expect(text).toContain("```\n## code\n```");
    expect(text).toMatch(/^### Fixes$/m);
    expect(write(text, "2.0.0", notes).text).toBe(text);
  });

  it("closes a fence the notes leave open, so older sections survive a re-run", () => {
    const older = "## 1.0.20 — 2026-12-03\n\n- older\n";
    const notes = "- new\n\n```sh\nfp login\n";
    const first = write(`${PREAMBLE}${older}`, "1.0.21", notes);
    expect(first.text).toContain("```sh\nfp login\n```\n\n## 1.0.20");
    const again = write(first.text, "1.0.21", notes);
    expect(again.text).toBe(first.text);
    expect(write(first.text, "1.0.21", "- other\n").text).toContain(older);
  });

  it("closes an open fence at its own indentation, and takes ```x``` on one line for inline code", () => {
    const older = "## 1.0.20 — 2026-12-03\n\n- older\n";
    // In a list item, the closer stays inside the item.
    const listed = write(`${PREAMBLE}${older}`, "1.0.21", "- Example\n\n  ```sh\n  fp login\n");
    expect(listed.text).toContain("  ```sh\n  fp login\n  ```\n\n## 1.0.20");
    // Inline code is not a fence: nothing is appended, and a re-run keeps older sections.
    const inline = write(`${PREAMBLE}${older}`, "1.0.21", "```example``` is inline\n");
    expect(inline.text).toBe(`${PREAMBLE}## 1.0.21 — 2026-12-09\n\n\`\`\`example\`\`\` is inline\n\n${older}`);
    expect(write(inline.text, "1.0.21", "- other\n").ok).toBe(true);
    // An indented fence on the first line keeps its indentation, level with its closer.
    const indented = write(`${PREAMBLE}${older}`, "1.0.21", "\n    ```sh\n    fp login\n");
    expect(indented.text).toContain("## 1.0.21 — 2026-12-09\n\n    ```sh\n    fp login\n    ```\n\n## 1.0.20");
  });

  it("refuses a changelog with a fence that never closes, and leaves it as it was", () => {
    const before = `${PREAMBLE}## 1.0.21 — 2026-12-04\n\n\`\`\`sh\nopen\n\n## 1.0.20 — 2026-12-03\n\n- older\n`;
    const { ok, out, text } = write(before, "1.0.21", "- new\n");
    expect(ok).toBe(false);
    expect(out).toContain("never closed");
    expect(text).toBe(before);
  });

  it("drops the 'is on PyPI/npm' line the package workflows put on the release page", () => {
    for (const header of [
      "`fp-cloud-cli 0.0.5` is on PyPI: https://pypi.org/project/fp-cloud-cli/0.0.5/",
      "`@failproofai/sdk 0.0.2` is on npm: https://www.npmjs.com/package/@failproofai/sdk/v/0.0.2",
    ]) {
      const { text } = write(PREAMBLE, "0.0.5", `${header}\n\n---\n\n### Fixes\n\n- a fix\n`);
      expect(text).not.toContain(header);
      expect(text).not.toMatch(/^---$/m);
      expect(text).toContain("### Fixes\n\n- a fix");
    }
  });

  it("refuses empty notes, header-only notes and a bad date, and leaves the file as it was", () => {
    const before = `${PREAMBLE}## 1.0.20 — 2026-12-03\n\n- older\n`;
    for (const [notes, date] of [
      ["  \n\n", "2026-12-09"],
      ["`x 1.0` is on PyPI: https://pypi.org/project/x/1.0/\n", "2026-12-09"],
      ["- fine\n", "09-12-2026"],
    ]) {
      const got = write(before, "1.0.21", notes, date);
      expect(got.ok).toBe(false);
      expect(got.text).toBe(before);
    }
  });

  // What the package workflows publish (header, `---`, then the section they used to
  // build it from) must come back as exactly that section: the first release through
  // the new flow then changes nothing it should not.
  it.each(["CHANGELOG.md", "sdk/python/CHANGELOG.md", "sdk/typescript/CHANGELOG.md", "fp-cloud-cli/CHANGELOG.md"])(
    "round-trips the newest section of %s unchanged",
    (path) => {
      const live = readFileSync(resolve(ROOT, path), "utf8");
      const heading = /^## (\S+) — (\d{4}-\d{2}-\d{2})$/m.exec(live)!;
      expect(heading).not.toBeNull();
      const after = live.slice(heading.index + heading[0].length);
      const next = after.search(/^## /m);
      const body = (next === -1 ? after : after.slice(0, next)).trim();
      const notes = `\`pkg ${heading[1]}\` is on PyPI: https://pypi.org/project/pkg/${heading[1]}/\n\n---\n\n${body}\n`;
      const { ok, text } = write(live, heading[1]!, notes, heading[2]);
      expect(ok).toBe(true);
      expect(text).toBe(live);
    },
  );
});

const PUBLISHERS = [
  { file: "publish.yml", changelog: "CHANGELOG.md", after: "publish", version: "publish_version" },
  { file: "publish-failproofai-ts-sdk.yml", changelog: "sdk/typescript/CHANGELOG.md", after: "publish", version: "version" },
  { file: "publish-failproofai-sdk.yml", changelog: "sdk/python/CHANGELOG.md", after: "release", version: "version" },
  { file: "publish-fp-cloud-cli.yml", changelog: "fp-cloud-cli/CHANGELOG.md", after: "release", version: "version" },
] as const;

function workflow(file: string): Record<string, any> {
  return parse(readFileSync(resolve(WORKFLOWS, file), "utf8")) as Record<string, any>;
}

describe.each(PUBLISHERS)("$file", ({ file, changelog, after, version }) => {
  const job = workflow(file).jobs.changelog as Record<string, any>;

  it("ends with the changelog pull request, after the release exists", () => {
    expect(job?.uses).toBe("./.github/workflows/changelog-pr.yml");
    expect(job.needs).toEqual(["preflight", after]);
    expect(job.with).toEqual({
      tag: "${{ needs.preflight.outputs.tag }}",
      version: `\${{ needs.preflight.outputs.${version} }}`,
      changelog,
    });
    expect(job.permissions).toEqual({ contents: "write", "pull-requests": "write" });
  });

  it("only for a stable release that really published", () => {
    const cond = String(job.if);
    expect(cond).toContain("needs.preflight.outputs.is_prerelease == 'false'");
    expect(cond).toMatch(/dry_run/);
  });
});

describe("the shared changelog job", () => {
  const wf = workflow("changelog-pr.yml");

  it("is called with a tag, a version and a changelog", () => {
    expect(Object.keys(wf.on.workflow_call.inputs).sort()).toEqual(["changelog", "tag", "version"]);
  });

  it("writes onto main's tip and keeps the notes off the command line", () => {
    const steps = wf.jobs.pr.steps as Array<Record<string, any>>;
    const checkout = steps.find((s) => String(s.uses ?? "").startsWith("actions/checkout"));
    expect(checkout?.with?.ref).toBe("main");
    const run = steps.map((s) => String(s.run ?? "")).join("\n");
    // Inputs reach the script through env, never `${{ }}` pasted into the shell.
    expect(run).not.toContain("${{");
    expect(run).toContain('> "$RUNNER_TEMP/release-notes.md"');
    expect(run).toContain("python3 scripts/changelog-from-release.py");
  });

  it("dates the section with the day the release was published, and skips an empty body", () => {
    const run = (wf.jobs.pr.steps as Array<Record<string, any>>).map((s) => String(s.run ?? "")).join("\n");
    // A re-run on a later day must not change an unchanged section.
    expect(run).toContain("--json publishedAt --jq '.publishedAt[0:10]'");
    expect(run).toMatch(/changelog-from-release\.py "\$CHANGELOG" "\$VERSION" "\$RUNNER_TEMP\/release-notes\.md" "\$DATE"/);
    // Edited notes get their own branch, so a re-run brings them to a pull request.
    expect(run).toContain('git hash-object "$RUNNER_TEMP/release-notes.md"');
    expect(run).toContain('"version-bump/changelog-$TAG-$NOTES_ID"');
    // publish.yml's preflight accepts an empty body when CHANGELOG.md has the notes.
    const skip = run.indexOf("grep -q '[^[:space:]]'");
    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(run.indexOf("changelog-from-release.py"));
  });

  it("is the main CLI's only for a release published from the Releases page", () => {
    // A dispatch has no notes of its own, just "Automated build of ...".
    expect(String(workflow("publish.yml").jobs.changelog.if)).toContain("github.event_name == 'release'");
  });

  it("lets a published release start only its own package's publish", () => {
    // Every published release starts every workflow listening for releases.
    const npm = String(workflow("publish.yml").jobs.preflight.if);
    expect(npm).toContain("github.event_name != 'release'");
    for (const { file } of PUBLISHERS.slice(1)) {
      const gate = String(workflow(file).jobs.preflight.if);
      const prefix = /startsWith\(github\.event\.release\.tag_name, '([a-z-]+-v)'\)/.exec(gate)?.[1];
      expect(prefix, file).toBeDefined();
      // publish.yml skips exactly the tags a package workflow takes.
      expect(npm).toContain(`startsWith(github.event.release.tag_name, '${prefix}')`);
    }
  });

  it("left nothing behind that reads a changelog to build release notes", () => {
    for (const file of readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f))) {
      const text = readFileSync(resolve(WORKFLOWS, file), "utf8");
      expect(text, file).not.toMatch(/changelog-section\.py|changelog-open\.py|release\.mjs changelog/);
    }
  });
});
