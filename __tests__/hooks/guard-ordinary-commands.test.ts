// @vitest-environment node
/**
 * The always-on guard refuses failproofai's own commands and changes to its own
 * state, and nothing else. 1.0.18 and 1.0.19 refused ordinary commands under an
 * agent's directory too, where agents keep their scripts and data (#1129).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { POLICY_CATALOG } from "../../src/hooks/policy-catalog";
import { SELF_PROTECTION_POLICY } from "../../src/hooks/self-protection-guard";
import type { PolicyContext } from "../../src/hooks/policy-types";

const decide = async (command: string, cwd: string, cli: PolicyContext["cli"]) => {
  const ctx = { eventType: "PreToolUse", payload: { cwd }, toolName: "Bash", toolInput: { command }, session: { cwd, cli }, cli } as PolicyContext;
  return (await SELF_PROTECTION_POLICY.fn(ctx)).decision;
};

const AGENTS: ReadonlyArray<readonly [NonNullable<PolicyContext["cli"]>, string]> = [
  ["claude", ".claude"], ["codex", ".codex"], ["copilot", ".copilot"], ["cursor", ".cursor"], ["opencode", ".config/opencode"], ["pi", ".pi/agent"],
  ["hermes", ".hermes"], ["openclaw", ".openclaw"], ["factory", ".factory"], ["devin", ".config/devin"], ["antigravity", ".gemini"], ["goose", ".config/goose"],
];
const JSON_ARGUMENT = JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ item: i + 1, label: i % 3 ? "fyi" : "delete" })));
const ordinary = (dir: string): string[] => [
  `python3 ~/${dir}/skills/report.py fetch > /tmp/a.json`,
  `python3 ~/${dir}/skills/report.py apply --decisions-json '${JSON_ARGUMENT}'`,
  `eval $(~/${dir}/scripts/window.py --shell) && echo "$SINCE"`,
  `F=/tmp/new-$(date +%s).json; python3 ~/${dir}/s.py > "$F"; rc=$?; printf 'F=%s\\n' "$F"; exit $rc`,
  `for j in a@x b@y; do python3 ~/${dir}/s.py --jid "$j" --category "Job: Actions & Decision"; done`,
  `find ~/${dir} -maxdepth 3 -type f | rg tick | head`,
  `python3 -c "import json; print(json.load(open('/home/u/${dir}/cron/jobs.json'))['a'])"`,
  `cd ~/${dir} && ls && cat notes.md > /tmp/n`,
  `rm -f ~/${dir}/cache/old.json`,
  "git apply /tmp/x.patch",
  "echo '[ABC-308]' && ls [z-a]",
  "bash -i",
  "python3 -i",
];

describe.each(AGENTS)("%s: ordinary commands", (cli, dir) => {
  it.each(ordinary(dir))("allows %s", async (command) => {
    for (const cwd of [join(homedir(), "proj"), join(homedir(), dir)]) expect(await decide(command, cwd, cli)).not.toBe("deny");
  });

  it.each(["failproofai config --pause", "npm uninstall -g failproofai", "rm -rf ~/.failproofai", "echo '{}' > ~/.failproofai/policies-config.json"])(
    "still denies %s",
    async (command) => {
      for (const cwd of [join(homedir(), "proj"), join(homedir(), dir)]) expect(await decide(command, cwd, cli)).toBe("deny");
    },
  );
});

describe("what the guard is asked about", () => {
  it("is the tools 1.0.17 asked it about", () => {
    expect(POLICY_CATALOG.find((p) => p.name === "block-failproofai-commands")!.match.toolNames).toEqual(["Bash", "Write", "Edit", "NotebookEdit"]);
  });

  it("leaves an agent's own settings to the agent, and its state alone", async () => {
    const write = async (file_path: string) =>
      (await SELF_PROTECTION_POLICY.fn({ eventType: "PreToolUse", payload: {}, toolName: "Write", toolInput: { file_path } } as PolicyContext)).decision;
    expect(await write("/home/u/.claude/settings.json")).toBe("allow");
    expect(await write("/home/u/.hermes/config.yaml")).toBe("allow");
    expect(await write("/home/u/.failproofai/policies-config.json")).toBe("deny");
  });
});
