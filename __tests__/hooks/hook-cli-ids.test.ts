// @vitest-environment node
//
// Hand-kept copies of INTEGRATION_TYPES. An id missing from the hook path's set
// is answered in Claude Code's format, so that agent can ignore a deny.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { INTEGRATION_TYPES } from "@/src/hooks/types";
import { KNOWN_CLI_IDS } from "@/lib/cli-registry";

// Read as text: importing bin would run the CLI.
const bin = readFileSync(resolve(__dirname, "../../bin/failproofai.mjs"), "utf8");

function idsIn(source: string, name: string): string[] {
  const block = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`).exec(source);
  expect(block, `${name} not found in bin/failproofai.mjs — did it move or get renamed?`).toBeTruthy();
  return [...block![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe("agent id lists", () => {
  const expected = [...INTEGRATION_TYPES].sort();

  it("KNOWN_HOOK_CLIS matches INTEGRATION_TYPES", () => {
    expect(
      idsIn(bin, "KNOWN_HOOK_CLIS").sort(),
      "edit KNOWN_HOOK_CLIS in bin/failproofai.mjs to match INTEGRATION_TYPES in src/hooks/types.ts",
    ).toEqual(expected);
  });

  it("no retired id is also a current one", () => {
    const retired = idsIn(bin, "RETIRED_HOOK_CLIS");
    expect(
      retired.filter((id) => (expected as string[]).includes(id)),
      "remove these from RETIRED_HOOK_CLIS in bin/failproofai.mjs",
    ).toEqual([]);
  });

  it("KNOWN_CLI_IDS matches INTEGRATION_TYPES", () => {
    expect(
      [...KNOWN_CLI_IDS].sort(),
      "edit KNOWN_CLI_IDS in lib/cli-registry.ts to match INTEGRATION_TYPES in src/hooks/types.ts",
    ).toEqual(expected);
  });
});
