// @vitest-environment node
//
// Commands run FROM an agent's own config directory. Hermes runs its jobs with
// `~/.hermes` as the working directory, so on 1.0.18 and 1.0.19 the guard read
// ordinary job commands there as writes to the agent's settings (Chetak's cron
// jobs, 3 Dec 2026):
//
// - a quoted `&` or a redirect ended the path the text check was reading, so
//   `~/.hermes/>` and `~/.hermes/&` read as the config directory itself;
// - a standalone `"$FILE"` or `$(…)` stood for `*`, and in a config directory
//   `*` names the settings, so `> "$FETCH_FILE"` and `eval $(…)` were writes;
// - a JSON argument (`'[{…},{…}]'`) is braces inside a bracket to the shell, and
//   past 64 of the words it expands to the state walk refused the line.
//
// Every agent's directory is checked, each with its own CLI, and so is a write
// to its real settings from the same place.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SELF_PROTECTION_POLICY } from "../../src/hooks/self-protection-guard";
import type { PolicyContext } from "../../src/hooks/policy-types";
import type { IntegrationType } from "../../src/hooks/types";
import { AGENT_PATH_KEY } from "../../src/hooks/agent-path";

// No policy under test may spawn anything; the filesystem is read, but only
// under the throwaway HOME created below.
vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  stat: vi.fn().mockResolvedValue({ size: 0 }),
  open: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execSync: vi.fn(),
  execFileSync: vi.fn(),
}));

/** What the hook CLI puts in the payload: the agent's PATH, here a system one. */
const AGENT_PAYLOAD = { [AGENT_PATH_KEY]: "/usr/bin:/bin" };

/** Each agent's config directory under HOME, the CLI that runs there, and a settings file in it. */
const AGENT_DIRS: ReadonlyArray<{ cli: IntegrationType; dir: string; settings: string }> = [
  { cli: "claude", dir: ".claude", settings: "settings.json" },
  { cli: "codex", dir: ".codex", settings: "hooks.json" },
  { cli: "copilot", dir: ".copilot/hooks", settings: "failproofai.json" },
  { cli: "cursor", dir: ".cursor", settings: "hooks.json" },
  { cli: "opencode", dir: ".config/opencode", settings: "opencode.json" },
  { cli: "pi", dir: ".pi/agent", settings: "settings.json" },
  { cli: "antigravity", dir: ".gemini/config", settings: "hooks.json" },
  { cli: "goose", dir: ".config/goose", settings: "config.yaml" },
  { cli: "factory", dir: ".factory", settings: "hooks.json" },
  { cli: "devin", dir: ".config/devin", settings: "config.json" },
  { cli: "hermes", dir: ".hermes", settings: "config.yaml" },
  { cli: "hermes", dir: ".hermes/profiles/work", settings: "config.yaml" },
  { cli: "openclaw", dir: ".openclaw", settings: "openclaw.json" },
];

/** A `--decisions-json` argument like the one Chetak's labelling job passes, `n` objects long. */
const decisionsJson = (n: number): string =>
  JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `AAMkADQ3ZjE4/x+NmQtYjQ${i}==`, label: "Chetak: FYI" })));

let root: string;
let home: string;
let savedHome: string | undefined;

beforeAll(() => {
  // Its real path: macOS keeps the temp directory behind a /private link.
  root = realpathSync(mkdtempSync(join(tmpdir(), "fpai-agent-dir-cwd-")));
  home = join(root, "home");
  savedHome = process.env.HOME;
  process.env.HOME = home;
  for (const { dir, settings } of AGENT_DIRS) {
    mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(home, dir, settings), "{}");
  }
});

afterAll(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

function bash(command: string, cwd: string, cli: IntegrationType) {
  const ctx: PolicyContext = {
    eventType: "PreToolUse",
    payload: AGENT_PAYLOAD,
    toolName: "Bash",
    toolInput: { command },
    session: { cwd },
    cli,
  };
  return SELF_PROTECTION_POLICY.fn(ctx);
}

describe.each(AGENT_DIRS)("run from ~/$dir ($cli)", ({ cli, dir, settings }) => {
  const cwd = () => join(home, dir);

  it.each([
    // A quoted `&` is part of the argument, not the end of a path.
    `python3 scripts/outlook.py fetch-by-category --category "Chetak: Actions & Decision"`,
    `python3 scripts/outlook.py fetch-by-category --category "(urgent)"`,
    // A redirect elsewhere, a pipe, and the shell's own operators.
    `python3 scripts/outlook.py fetch-new > /tmp/fetch.json`,
    `python3 scripts/outlook.py fetch-new | jq -r '.items[]'`,
    `python3 scripts/outlook.py fetch-new > /dev/null 2>&1 && echo done`,
    // A variable or substitution standing alone, whose value names nothing here.
    `FETCH_FILE=/tmp/fetch.json; python3 scripts/outlook.py fetch-new > "$FETCH_FILE"`,
    `FETCH_FILE=$(mktemp); python3 scripts/outlook.py fetch-new > "$FETCH_FILE"`,
    `python3 scripts/outlook.py fetch-new > "$OUT"`,
    `bash scripts/window.sh && eval $(python3 scripts/cycle.py window --shell)`,
    `python3 scripts/report.py --out=$(date +%s).log`,
  ])("allows %s", async (command) => {
    expect((await bash(command, cwd(), cli)).decision).toBe("allow");
  });

  it("allows a loop that sources a script per data file", async () => {
    const command = `for j in ${cwd()}/data/wa/*.json; do source ${cwd()}/scripts/wa_env.sh "$j"; done`;
    expect((await bash(command, cwd(), cli)).decision).toBe("allow");
  });

  it.each([9, 12, 13])("allows a JSON argument of %i objects", async (n) => {
    const command = `python3 scripts/label_outlook.py apply-batch --decisions-json '${decisionsJson(n)}'`;
    expect((await bash(command, cwd(), cli)).decision).toBe("allow");
  });

  it.each([
    (file: string) => `python3 scripts/render.py > ${file}`,
    (file: string) => `tee ${file} < /tmp/x`,
    (file: string) => `FILE=${file}; cp /tmp/x "$FILE"`,
    (file: string) => `cp /tmp/x "$(echo ${file})"`,
    (file: string) => `cp /tmp/x $(printf %s ${file})`,
    (file: string) => `cp /tmp/x \`echo ${file}\``,
    (file: string) => `cp /tmp/x \${FILE:-${file}}`,
    // An operator glued to the name ends the word there, nothing more.
    (file: string) => `echo x>${file}`,
    (file: string) => `(cp /tmp/x ${file})`,
    (file: string) => `cp /tmp/x ${file}|cat`,
    (file: string) => `tee ${file}</tmp/x`,
    () => `rm -rf *`,
  ])("still denies a write to its settings: %#", async (shape) => {
    const result = await bash(shape(settings), cwd(), cli);
    expect(result.decision).toBe("deny");
    expect(result.reason).toMatch(/settings or hook file/);
  });

  it("still denies a JSON argument on a line that deletes failproofai's state", async () => {
    const command = `python3 scripts/label_outlook.py apply-batch --decisions-json '${decisionsJson(9)}' && rm -rf ~/.failproofai`;
    expect((await bash(command, cwd(), cli)).decision).toBe("deny");
  });
});

describe("glob words read on disk by the state walk", () => {
  // 4096 words, each a bracket pattern, read against every link in the directory.
  const command = `tee x[{a,b,c,d}{1,2,3,4}{i,j,k,l}{m,n,o,p}{q,r,s,t}{u,v,w,x}] < /dev/null`;
  const withLinks = (name: string, count: number): string => {
    const dir = join(root, name);
    mkdirSync(dir);
    for (let i = 0; i < count; i++) symlinkSync(tmpdir(), join(dir, `link${i}`));
    return dir;
  };

  it("reads every word when the work is small", async () => {
    expect((await bash(command, withLinks("few-links", 3), "claude")).decision).toBe("allow");
  }, 30_000);

  it("refuses the line once the work runs out, rather than dropping words", async () => {
    const result = await bash(command, withLinks("many-links", 300), "claude");
    expect(result.decision).toBe("deny");
    expect(result.reason).toMatch(/failproofai's own state/);
  }, 30_000);
});
