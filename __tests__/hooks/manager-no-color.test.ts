// @vitest-environment node
//
// `failproofai policies` (listHooks) once hardcoded ANSI escapes in
// src/hooks/manager.ts, so it printed color even when NO_COLOR=1 / --no-color
// was set under a TTY (issue #688). The listing now renders through tui.ts,
// whose `printBlock` strips every escape when `colorsEnabled` says no.
//
// These assert the gate both ways: colored when a TTY has color on, and zero
// ESC bytes the moment NO_COLOR is set — with stdout.isTTY forced true so the
// off-TTY short-circuit is not what is being measured.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listHooks } from "@/src/hooks/manager";

const ESC = "\x1B[";

function policySource(hookName: string): string {
  return `
    import { customPolicies, allow } from "failproofai";
    customPolicies.add({
      name: ${JSON.stringify(hookName)},
      description: "test policy",
      match: { events: ["PreToolUse"] },
      fn: async () => allow(),
    });
  `;
}

describe("listHooks — NO_COLOR / --no-color gating", () => {
  let tmp: string;
  let emptyHome: string;
  let packRoot: string;
  let out: string[];
  let origIsTTY: boolean | undefined;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "fp-nocolor-"));
    emptyHome = mkdtempSync(join(tmpdir(), "fp-nocolor-home-"));
    packRoot = mkdtempSync(join(tmpdir(), "fp-nocolor-packs-"));
    vi.stubEnv("HOME", emptyHome);
    vi.stubEnv("USERPROFILE", emptyHome);
    // The listing mirrors convention policies into the user config and reads
    // installed packs; keep both off the real machine.
    vi.stubEnv("FAILPROOFAI_HOME", join(emptyHome, ".failproofai"));
    vi.stubEnv("FAILPROOFAI_PACK_DIR", packRoot);
    // Seed a convention policy so the listing has a row of its own to color.
    const dir = join(tmp, ".failproofai", "policies");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "team-policies.mjs"), policySource("team-rule"), "utf8");

    out = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      out.push(String(chunk));
      return true;
    });
    // Color is off for anything but a TTY; force one so we measure the
    // NO_COLOR gate, not the isTTY gate.
    origIsTTY = process.stdout.isTTY;
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    Object.defineProperty(process.stdout, "isTTY", { value: origIsTTY, configurable: true });
    for (const dir of [tmp, emptyHome, packRoot]) rmSync(dir, { recursive: true, force: true });
  });

  it("emits ANSI escapes on a color TTY", async () => {
    // Register NO_COLOR with vi.stubEnv (empty = unset) so afterEach's
    // vi.unstubAllEnvs() restores the worker's original value instead of
    // leaving it deleted for later tests.
    vi.stubEnv("NO_COLOR", "");
    await listHooks(tmp);
    const text = out.join("");
    expect(text).toContain("Policies");
    expect(text).toContain("team-policies.mjs");
    expect(text).toContain(ESC);
  });

  it("emits zero ESC bytes when NO_COLOR is set", async () => {
    vi.stubEnv("NO_COLOR", "1");
    await listHooks(tmp);
    const text = out.join("");
    expect(text).not.toContain(ESC);
    // The same rows still render as plain text — the header and the convention
    // policy's file — proving only the color was dropped.
    expect(text).toContain("Policies");
    expect(text).toContain("team-policies.mjs");
  });
});
