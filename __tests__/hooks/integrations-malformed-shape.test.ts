/**
 * Agent config files that parse as JSON but hold a hook container of the wrong
 * shape.
 *
 * Two failures this pins down, both found by running `policies --install`
 * against hand-broken files in a clean container:
 *
 *  - `"hooks": []` kept the array (it is truthy), took every event as an
 *    array PROPERTY, and `JSON.stringify` dropped them all. The install printed
 *    ✓ for Claude, Codex, Cursor, Devin and Copilot and wrote no hook at all.
 *  - A non-array event value (`"PreToolUse": {}`) or a `null` matcher crashed
 *    the install with `matchers is not iterable` / `reading 'hooks'`.
 *
 * A file the user's agent also reads is now refused, untouched, with the file
 * named. A file or key failproofai alone writes is repaired instead.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  HookConfigShapeError,
  claudeCode,
  codex,
  copilot,
  cursor,
  factory,
  devin,
  antigravity,
  goose,
  type Integration,
} from "../../src/hooks/integrations";

const BIN = "/usr/bin/failproofai";

function countOurHooks(json: string): number {
  return (json.match(/failproofai\\" --hook /g) ?? []).length;
}

/** Integrations whose `hooks` object lives in a file the agent itself reads. */
const SHARED: Array<[string, Integration]> = [
  ["claude", claudeCode],
  ["codex", codex],
  ["cursor", cursor],
  ["devin", devin],
];

describe("writeHookEntries on a shared config with a mis-shaped hooks container", () => {
  for (const [name, integration] of SHARED) {
    describe(name, () => {
      for (const [label, value] of [
        ["an array", []],
        ["a string", "x"],
        ["a number", 3],
        ["a boolean", true],
      ] as const) {
        it(`refuses "hooks" as ${label} instead of reporting success`, () => {
          const settings: Record<string, unknown> = { model: "opus", hooks: value };
          expect(() => integration.writeHookEntries(settings, BIN, "user")).toThrow(HookConfigShapeError);
          expect(() => integration.writeHookEntries({ hooks: value }, BIN, "user")).toThrow(
            `"hooks" is ${label}, not a JSON object`,
          );
          // Nothing of ours was grafted onto the value.
          expect(JSON.stringify(settings.hooks)).toBe(JSON.stringify(value));
        });
      }

      it("treats a null hooks container as absent and installs", () => {
        const settings: Record<string, unknown> = { hooks: null };
        integration.writeHookEntries(settings, BIN, "user");
        expect(countOurHooks(JSON.stringify(settings))).toBe(integration.eventTypes.length);
      });

      it("refuses an installed event whose value is not an array", () => {
        const eventKey = name === "cursor" ? "preToolUse" : "PreToolUse";
        const settings: Record<string, unknown> = { hooks: { [eventKey]: { a: 1 } } };
        expect(() => integration.writeHookEntries(settings, BIN, "user")).toThrow(
          `"hooks.${eventKey}" is an object, not a JSON array`,
        );
        // The installer writes nothing after a throw; the value itself is untouched.
        expect((settings.hooks as Record<string, unknown>)[eventKey]).toEqual({ a: 1 });
      });
    });
  }

  it("claude/codex/devin skip null and non-list matcher groups and keep them", () => {
    for (const integration of [claudeCode, codex, devin]) {
      const settings: Record<string, unknown> = {
        hooks: { PreToolUse: [null, { matcher: "Bash", hooks: "not-a-list" }] },
      };
      integration.writeHookEntries(settings, BIN, "user");
      const groups = (settings.hooks as Record<string, unknown[]>).PreToolUse;
      expect(groups[0]).toBeNull();
      expect(groups[1]).toEqual({ matcher: "Bash", hooks: "not-a-list" });
      expect(countOurHooks(JSON.stringify(groups))).toBe(1);
    }
  });
});

describe("factory: top-level events in a shared hooks.json", () => {
  it("refuses an event whose value is not an array", () => {
    const settings: Record<string, unknown> = { PreToolUse: { a: 1 } };
    expect(() => factory.writeHookEntries(settings, BIN, "user")).toThrow(
      `"PreToolUse" is an object, not a JSON array`,
    );
    expect(settings.PreToolUse).toEqual({ a: 1 });
  });

  it("skips a null matcher group instead of crashing", () => {
    const settings: Record<string, unknown> = { PreToolUse: [null] };
    factory.writeHookEntries(settings, BIN, "user");
    expect((settings.PreToolUse as unknown[])[0]).toBeNull();
    expect(countOurHooks(JSON.stringify(settings))).toBe(factory.eventTypes.length);
  });
});

describe("files and keys failproofai owns are repaired, not refused", () => {
  it("copilot's failproofai.json: an array hooks container is replaced", () => {
    const settings: Record<string, unknown> = { version: 1, hooks: [] };
    copilot.writeHookEntries(settings, BIN, "user");
    expect(Array.isArray(settings.hooks)).toBe(false);
    expect(JSON.stringify(settings)).toContain("--cli copilot");
  });

  it("copilot: a non-array event value is replaced", () => {
    const settings: Record<string, unknown> = { version: 1, hooks: { PreToolUse: { a: 1 } } };
    copilot.writeHookEntries(settings, BIN, "user");
    expect(Array.isArray((settings.hooks as Record<string, unknown>).PreToolUse)).toBe(true);
  });

  it("antigravity: an array under the failproofai named hook is replaced", () => {
    const settings: Record<string, unknown> = { failproofai: [], "lint-checker": { Stop: [] } };
    antigravity.writeHookEntries(settings, BIN, "user");
    expect(Array.isArray(settings.failproofai)).toBe(false);
    expect(countOurHooks(JSON.stringify(settings.failproofai))).toBe(antigravity.eventTypes.length);
    expect(settings["lint-checker"]).toEqual({ Stop: [] });
  });

  it("goose's plugin hooks.json: an array hooks container is replaced", () => {
    const settings: Record<string, unknown> = { hooks: [] };
    goose.writeHookEntries(settings, BIN, "user");
    expect(Array.isArray(settings.hooks)).toBe(false);
    expect(JSON.stringify(settings)).toContain("--cli goose");
  });
});

describe("removeHooksFromFile tolerates null and non-list matcher groups", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fp-shape-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  for (const integration of [claudeCode, codex, copilot, devin]) {
    it(`${integration.id} removes ours and keeps the rest`, () => {
      const path = join(dir, integration.id, "settings.json");
      mkdirSync(dirname(path), { recursive: true });
      const settings: Record<string, unknown> = { hooks: {} };
      integration.writeHookEntries(settings, BIN, "user");
      const hooks = settings.hooks as Record<string, unknown[]>;
      const firstEvent = Object.keys(hooks)[0];
      hooks[firstEvent].push(null, { hooks: "x" });
      writeFileSync(path, JSON.stringify(settings));

      const removed = integration.removeHooksFromFile(path);

      expect(removed).toBe(integration.eventTypes.length);
      const after = JSON.parse(readFileSync(path, "utf8")) as { hooks: Record<string, unknown[]> };
      expect(after.hooks[firstEvent]).toEqual([null, { hooks: "x" }]);
    });
  }
});
