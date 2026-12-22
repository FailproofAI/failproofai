/**
 * The markdown report quotes what the agent actually ran, so its examples carry
 * arbitrary text. Backslash escapes do not work inside a CommonMark code span,
 * which is why escaping backticks there never held: the first backtick in an
 * example closed the span and the rest rendered as markdown.
 */
import { describe, it, expect } from "vitest";

import { formatMarkdown } from "../../src/audit/report";
import type { AuditResult } from "../../src/audit/types";

const SCANNED_AT = "2026-08-14T12:00:00.000Z";

function withExample(example: string, displayTitle = "Ran rm -rf"): AuditResult {
  return {
    version: 2,
    scannedAt: SCANNED_AT,
    scope: { cli: [], projects: "all", since: null },
    transcripts: { scanned: 1, skipped: 0, errors: 0, durationMs: 1 },
    results: [
      {
        name: "failproofai/block-rm-rf",
        source: "builtin",
        category: "Dangerous Commands",
        severity: "deny",
        hits: 1,
        projects: 1,
        firstSeen: SCANNED_AT,
        lastSeen: SCANNED_AT,
        examples: [{ sessionId: "s", cwd: "/home/x", timestamp: SCANNED_AT, example }],
        displayTitle,
        impact: "",
        enabledInConfig: false,
        installHint: "",
      },
    ],
    totals: { hits: 1, projectsWithHits: 1 },
    projectsScanned: [],
    eventsScanned: 1,
    enabledBuiltinNames: [],
  };
}

const exampleLine = (md: string) => md.split("\n").find((l) => l.startsWith("- ") && l.includes("_(/home/x"))!;

describe("formatMarkdown examples", () => {
  it("keeps a plain example in a single-backtick span", () => {
    expect(exampleLine(formatMarkdown(withExample("rm -rf /tmp/x")))).toMatch(/^- `rm -rf \/tmp\/x` _\(/);
  });

  it("fences an example containing backticks with a longer run instead of escaping", () => {
    const line = exampleLine(formatMarkdown(withExample("echo `id` && echo ``x``")));
    // Longest run inside is two, so the fence is three; the example is verbatim.
    expect(line).toMatch(/^- ``` echo `id` && echo ``x`` ``` _\(/);
  });

  it("leaves a backslash before a backtick inside the span verbatim", () => {
    const line = exampleLine(formatMarkdown(withExample("printf '\\`'")));
    expect(line).toMatch(/^- `` printf '\\`' `` _\(/);
  });

  it("escapes both backslash and backtick in heading text", () => {
    const md = formatMarkdown(withExample("rm -rf /tmp/x", "Ran \\`rm`"));
    expect(md).toContain("### Ran \\\\\\`rm\\` (`block-rm-rf`)");
  });
});
