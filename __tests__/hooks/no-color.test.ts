// @vitest-environment node
//
// NO_COLOR=1 `failproofai policies` once emitted ANSI (issue #688): manager.ts
// hardcoded escapes, and there was no --no-color flag at all. Everything now
// routes through tui.ts, and the bin spells the env var as a flag. These lock
// the gate, the absence of hardcoded escapes, and where the flag is consumed;
// __tests__/e2e/cli/cli-args.e2e.test.ts runs the flag end to end.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { colorsEnabled, paint } from "../../src/hooks/tui";

describe("NO_COLOR support", () => {
  const saved = process.env.NO_COLOR;

  beforeEach(() => {
    delete process.env.NO_COLOR;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = saved;
  });

  it("colorsEnabled reports false for a TTY when NO_COLOR is set", () => {
    const tty = { isTTY: true } as typeof process.stdout;
    expect(colorsEnabled(tty)).toBe(true);
    process.env.NO_COLOR = "1";
    expect(colorsEnabled(tty)).toBe(false);
  });

  it("the painter the warning now uses emits no ESC bytes under NO_COLOR", () => {
    const text = "Warning: Failproof AI hooks are also installed at user (user).";
    expect(paint(true).warn(text)).toContain("\x1B[");
    process.env.NO_COLOR = "1";
    expect(paint(!process.env.NO_COLOR).warn(text)).toBe(text);
  });

  it("the bin consumes --no-color before every dispatch, without loading tui.ts", () => {
    // Inline on purpose. Importing tui.ts at the top of the bin reorders the
    // bundle, which renames the builtin policies' `ctx` parameters and changes
    // the audit cache key, and it would load the kit on every --hook call.
    const bin = readFileSync(resolve(__dirname, "..", "..", "bin", "failproofai.mjs"), "utf-8");
    const flag = bin.indexOf('args.includes("--no-color")');
    const aliases = bin.indexOf("// ── one noun for policies");
    const hook = bin.indexOf('const hookIdx = args.indexOf("--hook")');
    expect(flag).toBeGreaterThan(-1);
    expect(aliases).toBeGreaterThan(flag);
    expect(hook).toBeGreaterThan(flag);
    expect(bin.slice(0, hook)).not.toMatch(/import\([^)]*src\/hooks\/tui/);
  });

  it("manager.ts holds no hardcoded ANSI escapes - the 16-site bug stays dead", () => {
    const src = readFileSync(
      resolve(__dirname, "..", "..", "src", "hooks", "manager.ts"),
      "utf-8",
    );
    expect(src.match(/\\x1[Bb]\[|\\u001[bB]\[|\\033\[/)).toBeNull();
  });
});
