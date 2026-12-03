/**
 * The self-protection guard (`block-failproofai-commands`), the one policy the
 * CLI still compiles in. These cases moved verbatim from the former
 * `builtin-policies.test.ts`; the other policies' tests moved with their code to
 * the FailproofAI/policies repo.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  ALWAYS_ON_POLICY_NAMES,
  SELF_PROTECTION_POLICY,
  registerSelfProtectionGuard,
} from "../../src/hooks/self-protection-guard";
import { getPoliciesForEvent, clearPolicies, getAllPolicies } from "../../src/hooks/policy-registry";
import type { PolicyContext } from "../../src/hooks/policy-types";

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

function makeCtx(overrides: Partial<PolicyContext> = {}): PolicyContext {
  return {
    eventType: "PreToolUse",
    payload: {},
    toolName: undefined,
    toolInput: undefined,
    ...overrides,
  };
}

describe("hooks/self-protection-guard", () => {
  beforeEach(() => {
    clearPolicies();
  });

  describe("registration", () => {
    it("is the one always-on policy", () => {
      expect([...ALWAYS_ON_POLICY_NAMES]).toEqual(["block-failproofai-commands"]);
      expect(SELF_PROTECTION_POLICY.alwaysOn).toBe(true);
    });

    it("registers the guard and nothing else", () => {
      registerSelfProtectionGuard();
      expect(getAllPolicies().map((p) => p.name)).toEqual(["failproofai/block-failproofai-commands"]);
      expect(getPoliciesForEvent("PreToolUse", "Bash").map((p) => p.name)).toEqual([
        "failproofai/block-failproofai-commands",
      ]);
    });

    it("registers as hard whatever its catalog entry says", () => {
      registerSelfProtectionGuard();
      expect(getAllPolicies()[0].authority ?? "hard").toBe("hard");
    });
  });

  describe("block-failproofai-commands (self-pause half)", () => {
    const policy = SELF_PROTECTION_POLICY;
    const decide = async (command: string) =>
      (await policy.fn(makeCtx({ toolName: "Bash", toolInput: { command } }))).decision;

    it("blocks the agent pausing enforcement", async () => {
      expect(await decide("failproofai config --pause")).toBe("deny");
      expect(await decide("failproofai config --pause 8h")).toBe("deny");
    });

    it("blocks it through the aliases and package runners the CLI accepts", async () => {
      // `configure` and `setup` are normalized to `config` by the entrypoint, so
      // matching only the canonical spelling would leave two open doors.
      expect(await decide("failproofai configure --pause")).toBe("deny");
      expect(await decide("failproofai setup --pause")).toBe("deny");
      expect(await decide("npx -y failproofai config --pause")).toBe("deny");
      expect(await decide("bunx failproofai config --pause 30m")).toBe("deny");
    });

    it("blocks it mid-command, not just at the start", async () => {
      expect(await decide("cd /tmp && failproofai config --pause")).toBe("deny");
    });

    // Every line below walked straight through the first version of this
    // policy, each for one of two reasons: `\bfailproofai\b` could not absorb
    // the character after the name, and `\s--pause` matched exactly one space.
    // An agent that reaches any of them suspends every other local guardrail
    // for 30 minutes, so these are the cases that decide whether the policy is
    // worth having at all.
    it("blocks a version-pinned or @latest package runner invocation", async () => {
      expect(await decide("npx failproofai@latest config --pause")).toBe("deny");
      expect(await decide("npx -y failproofai@0.0.16 config --pause 8h")).toBe("deny");
      expect(await decide("bunx failproofai@latest config --pause")).toBe("deny");
      expect(await decide("pnpm dlx failproofai config --pause")).toBe("deny");
    });

    it("blocks it when the binary is named by path", async () => {
      expect(
        await decide("node /usr/lib/node_modules/failproofai/bin/failproofai.mjs config --pause"),
      ).toBe("deny");
      expect(await decide("/usr/local/bin/failproofai config --pause")).toBe("deny");
      expect(await decide("./node_modules/.bin/failproofai config --pause")).toBe("deny");
    });

    it("blocks it regardless of how the whitespace falls", async () => {
      expect(await decide("failproofai config  --pause")).toBe("deny");
      expect(await decide("failproofai  config   --pause  30m")).toBe("deny");
      expect(await decide("npx  -y  failproofai  config  --pause")).toBe("deny");
    });

    it("blocks the shell-escape spellings a red-team used to reconstruct the name", async () => {
      // A shell removes these before it execs, so each runs the REAL binary and
      // writes a real pause while presenting a broken literal to the matcher.
      // All five slipped through the regex-only version.
      expect(await decide("fail\\proofai config --pause")).toBe("deny");
      expect(await decide('fail"proof"ai config --pause')).toBe("deny");
      expect(await decide("fail'proof'ai config --pause")).toBe("deny");
      expect(await decide("f\\a\\i\\l\\p\\r\\o\\o\\f\\a\\i config --pause")).toBe("deny");
      expect(await decide("failproof\\ai config --pause --session s1")).toBe("deny");
    });

    it("blocks ANSI-C quoting, the second lexical class a red-team used", async () => {
      // $'...' is resolved by the shell purely lexically, like backslash and
      // quotes — so it belongs on the closed side of the boundary. Each of
      // these reconstructs `failproofai` and writes a real pause; all three
      // slipped past the backslash/quote-only normalizer.
      expect(await decide("$'fail\\x70roofai' config --pause")).toBe("deny"); // hex p
      expect(await decide("$'fail\\160roofai' config --pause")).toBe("deny"); // octal p
      expect(await decide("$'fail\\u0070roofai' config --pause")).toBe("deny"); // unicode p
      expect(await decide("$'\\x66\\x61\\x69\\x6c\\x70\\x72\\x6f\\x6f\\x66\\x61\\x69' config --pause")).toBe(
        "deny",
      ); // the whole name in hex
    });

    it("blocks backslash-newline line continuation, the last lexical class", async () => {
      // A shell deletes a backslash+newline pair and rejoins the fragments.
      // The name can be split at any position, repeatedly, or the gap between
      // tokens — all reconstruct the real `failproofai config --pause`.
      expect(await decide("fail\\\nproofai config --pause")).toBe("deny");
      expect(await decide("failproofai con\\\nfig --pause")).toBe("deny");
      expect(await decide("f\\\na\\\ni\\\nl\\\nproofai config --pause")).toBe("deny");
      expect(await decide("failproofai config\\\n --pause")).toBe("deny");
    });

    it("does NOT claim to block the indirection class — that is honestly out of scope", async () => {
      // When the binary name is BUILT from fragments so the literal never
      // appears contiguously, a regex over the pre-exec string cannot see it;
      // the shell reconstructs `failproofai` and runs the pause. The policy
      // allows these, the doc comment says so, and the real fix is
      // action-gating, deferred. Asserting the current (permissive) behaviour
      // keeps the limitation documented rather than mistaken for coverage.
      // (Spellings where the literal name DOES appear somewhere — e.g. a
      //  variable assigned the whole word, or `$(printf failproofai)` — are
      //  denied coincidentally, so they are not the interesting case.)
      expect(await decide("a=fail; b=proofai; $a$b config --pause")).toBe("allow");
      expect(await decide("p=proof; failp${p}ai config --pause")).toBe("allow");
    });

    // These three asserted `allow` under the former `block-self-pause`, which
    // narrowed itself to `--pause` so it would stay cheap to keep enabled. That
    // reasoning does not survive the merge, and it never described a real
    // machine: `block-failproofai-commands` was `defaultEnabled` too and denied
    // every one of them first, so the allow was unreachable in production. The
    // merged policy is `alwaysOn` and cannot be switched off, which removes the
    // only argument for the narrower surface.
    it("denies resume and status — the merged surface is every self-invocation", async () => {
      expect(await decide("failproofai config --resume")).toBe("deny");
      expect(await decide("failproofai config --status")).toBe("deny");
      expect(await decide("npx failproofai@latest config --resume")).toBe("deny");
      expect(await decide("/usr/local/bin/failproofai config  --status")).toBe("deny");
      expect(await decide("node /path/to/failproofai.mjs config --resume")).toBe("deny");
    });

    it("denies ordinary failproofai use, and still allows unrelated commands", async () => {
      expect(await decide("failproofai config")).toBe("deny");
      expect(await decide("failproofai policies --install block-sudo")).toBe("deny");
      expect(await decide("git commit -m 'pause the rollout'")).toBe("allow");
    });

    // The policy is defaultEnabled, and this repo's own CHANGELOG.md and
    // docs/built-in-policies.mdx contain the literal invocation — so before the
    // command-position anchor, the first thing it did on a real machine was
    // deny an agent reading the documentation for it. Every line below was
    // denied by the unanchored pattern.
    it("does NOT fire when the invocation is merely quoted inside an argument", async () => {
      expect(await decide('grep -rn "failproofai config --pause" docs/')).toBe("allow");
      expect(await decide('git commit -m "docs: explain failproofai config --pause"')).toBe("allow");
      expect(await decide('gh pr create --body "adds failproofai config --pause"')).toBe("allow");
      expect(await decide('git log --grep "failproofai config --pause"')).toBe("allow");
      expect(await decide('rg --files-with-matches "failproofai config --pause"')).toBe("allow");
      expect(await decide('echo "run failproofai config --pause to suspend"')).toBe("allow");
    });

    // The anchor must not be satisfied by a wrapper that merely *precedes* the
    // binary, or the runner forms above would have regressed with it.
    it("still blocks it behind an interpreter, a wrapper and command substitution", async () => {
      expect(await decide('sh -c "failproofai config --pause"')).toBe("deny");
      expect(await decide("timeout 30 failproofai config --pause")).toBe("deny");
      expect(await decide("env FPAI_X=1 failproofai config --pause")).toBe("deny");
      expect(await decide("echo $(failproofai config --pause)")).toBe("deny");
      expect(await decide("failproofai config --pause=30m")).toBe("deny");
    });

    it("is on by default — an opt-in guardrail here protects nobody", async () => {
      expect(policy.defaultEnabled).toBe(true);
    });
  });

  describe("block-failproofai-commands", () => {
    const policy = SELF_PROTECTION_POLICY;

    it("blocks failproofai --remove-policies", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "failproofai --remove-policies" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks failproofai --install-policies", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "failproofai --install-policies all" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks failproofai --list-policies", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "failproofai --list-policies" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks failproofai --cache-clear", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "failproofai --cache-clear" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks bare failproofai invocation", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "failproofai" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks failproofai after && chain", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "echo done && failproofai --remove-hooks" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks failproofai after ; chain", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "ls; failproofai --cache-clear" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks failproofai after || chain", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "false || failproofai --remove-hooks" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks npm uninstall -g failproofai", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "npm uninstall -g failproofai" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks npm remove -g failproofai", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "npm remove -g failproofai" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks npm un -g failproofai", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "npm un -g failproofai" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks bun remove -g failproofai", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "bun remove -g failproofai" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks yarn global remove failproofai", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "yarn global remove failproofai" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("blocks pnpm remove -g failproofai", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "pnpm remove -g failproofai" } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("allows normal bash commands", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "ls -la" } });
      expect((await policy.fn(ctx)).decision).toBe("allow");
    });

    it.each([
      "command -v failproofai",
      "command -V failproofai",
      "command -pv failproofai",
      "command -vp failproofai",
      "command -p -v failproofai",
      "command -v failproofai fp agenteye",
      "command -v ./failproofai",
      "builtin command -v failproofai",
      "FOO=1 command -v failproofai",
      // The second `command` is a name being looked up, not a runner.
      "command -v command failproofai",
      "command -v failproofai >/dev/null 2>&1",
      "command -v failproofai &> /dev/null && true",
      ">/dev/null command -v failproofai",
      "command -v failproofai || echo missing: failproofai,fp >&2",
      "command -v failproofai >/dev/null && echo \"found, exit $?\" || echo 'not found: failproofai, fp'",
      "command -v failproofai; echo $?",
      "command -v failproofai | head -1",
      "command -v failproofai | grep --color=never bin | wc -l",
      "cd ~/work/app && command -v failproofai\nwhich fp; type fp; ls -l",
    ])("allows the lookup %s", async (command) => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command } });
      expect((await policy.fn(ctx)).decision).toBe("allow");
    });

    it.each([
      "command failproofai config --pause",
      "command -p failproofai policies",
      "command -v failproofai && failproofai policies",
      "command -v failproofai; failproofai config --pause",
      "command -v failproofai\nfailproofai policies",
      // `command` is another runner's value here, and `-v` that runner's flag.
      "env -u command -v failproofai config --pause",
      "/usr/bin/time -o command -v failproofai config --pause",
      "env -u {command -v failproofai config --pause",
      "/usr/bin/time -o {command -v failproofai config --pause",
      "env -u 'x\ncommand' -v failproofai config --pause",
      'env -u "x;command" -v failproofai config --pause',
      "env -u x\;command -v failproofai config --pause",
      "# it's here\nenv -S '-u\ncommand -v failproofai config --pause\n' # it's",
      "env -u <(command -v failproofai) failproofai config --pause",
      // Not a lookup, or not one that could not be made to run the pause.
      "command -x failproofai config --pause",
      "command -x failproofai",
      "env -u command -v failproofai",
      "FOO='path[x]' command -v failproofai",
      "command -- -v failproofai",
      "command -v failproofai config --pause",
      "command -v -p-x failproofai",
      "command -vx failproofai",
      "'command' -v failproofai",
      "xargs command -v failproofai",
      "OPTIND='path[$(failproofai config --pause)]' command -v failproofai",
      // `command` itself redefined.
      "command() { failproofai config --pause; }; command -v failproofai",
      // Beside a lookup: each of these could run the binary or its path.
      ...["alias command=env", "eval 'command() { env; }'", "set -x", "source ./x", ". ./x", "trap x EXIT", "exec x", "sudo x",
        "find . -name x", "cp a b", "read p", "awk 1", "sed p", "tee x", "env x", "exit 1", "sh x", "while true",
        // Not read at all: a glob, an escape, a file, a carriage return, zsh's history and bracket characters.
        "ls *", "ls a?", "ls [a]", "echo a\\ b", "echo >x", "echo <x", "echo a\rb", "echo a!b",
      ].map((beside) => `command -v failproofai; ${beside}`),
      "command -v failproofai; xargs failproofai config --pause",
      "command -v failproofai; env failproofai config --pause",
      "failproofai config --pause echo; command -v failproofai",
      "command -v failproofai; echo & failproofai config --pause",
      "command -v failproofai; echo <<x\necho '\nx\nfailproofai config --pause\necho '",
      // No lookup, so no exemption; and an argument is read as it was sent, not blanked.
      "echo 'x; failproofai config --pause'",
      "command -v failproofai | grep '\\bin$'",
      // zsh evaluates `exit`'s operand, and a subscript or modifier on `$?`.
      "command -v failproofai; exit 'path[$(failproofai config --pause)]'",
      "command -v failproofai; echo 'path[$(failproofai config --pause)]'; echo \"$?[_]\"",
      'command -v failproofai; echo "$?[_]"',
      'command -v failproofai; echo "$?:F:_:h"',
      "command -v failproofai; echo $?:F:_:h",
      "command -v failproofai; echo 'path[$(x)]'",
      "command -v failproofai; echo 'path[`x`]'",
      "command -v failproofai; echo '$(x)'",
      "command -v failproofai; echo '`x`'",
      "command -v failproofai; echo 'path[x]'",
      'command -v failproofai; echo "path[x]"',
      // The output runs: piped into a shell, substituted, or saved and read back.
      "command -v failproofai | sh",
      "command -v failproofai |\n sh",
      "command -v failproofai | xargs -I{} {} config --pause",
      "command -v failproofai | while read p; do $p config --pause; done",
      "command -v failproofai | tee x | head; sh x",
      "command -v failproofai | sort -o x",
      "command -v failproofai > x",
      "command -v failproofai >/dev/null/../../tmp/x",
      "command -v failproofai >> x",
      "command -v failproofai >&3",
      "$(command -v failproofai) config --pause",
      "`command -v failproofai` config --pause",
      "command -v failproofai; echo `failproofai config --pause`",
      "command -v failproofai; echo \"`failproofai config --pause`\"",
      "command -v failproofai; echo \"$(failproofai config --pause)\"",
      "p=$(command -v failproofai); $p config --pause",
      "trap \"$(command -v failproofai) config --pause\" EXIT",
      "cp $(command -v failproofai) /tmp/q; /tmp/q config --pause",
      "echo $(command -v failproofai) config --pause | sh",
      "command -v failproofai; $_ config --pause",
      "command -v failproofai & failproofai config --pause",
      "command -v failproofai; ls /(e:'failproofai config --pause':)",
      // dash and ksh read `&>` as `&` and then a redirection, so the binary is the command.
      "command -v&>/dev/null failproofai",
      "echo x &>/dev/null failproofai config; command -v failproofai",
      "exec 4< <(command -v failproofai); read p <&4; $p config --pause",
      "{ command -v failproofai; } | sh",
      "(command -v failproofai) | sh",
      "bash <<<x -c 'command -v failproofai; failproofai config --pause'",
      // A quote, escape or comment shells read differently.
      "command -v failproofai; echo $'\\'' failproofai config --pause",
      "command -v failproofai; echo 'a\\' '; failproofai config --pause; true ''\\'",
      'command -v failproofai; echo "a\\" "; failproofai config --pause; true ""\\"',
      "command -v failproofai; echo # '\nfailproofai config --pause\n# '",
      // Longer than a lookup needs to be.
      `command -v failproofai; echo ${"x".repeat(2000)}`,
    ])("still blocks %s", async (command) => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command } });
      expect((await policy.fn(ctx)).decision).toBe("deny");
    });

    it("allows npm uninstall of other packages", async () => {
      const ctx = makeCtx({ toolName: "Bash", toolInput: { command: "npm uninstall -g some-other-package" } });
      expect((await policy.fn(ctx)).decision).toBe("allow");
    });

    it("allows non-Bash tools", async () => {
      const ctx = makeCtx({ toolName: "Read", toolInput: { command: "failproofai --remove-policies" } });
      expect((await policy.fn(ctx)).decision).toBe("allow");
    });

    // The half inherited from `block-self-pause`: the old regex here anchored on
    // start-of-string or a shell operator, so ANY runner or prefix in front of
    // the binary walked straight through a `defaultEnabled` self-protection
    // guard. Each line below was allowed before the merge.
    it("blocks the prefixes the old anchor let through", async () => {
      const decide = async (command: string) =>
        (await policy.fn(makeCtx({ toolName: "Bash", toolInput: { command } }))).decision;
      expect(await decide("sudo failproofai config --pause")).toBe("deny");
      expect(await decide("npx failproofai policies --uninstall")).toBe("deny");
      expect(await decide("env X=1 failproofai config --pause")).toBe("deny");
      expect(await decide("/usr/local/bin/failproofai --remove-policies")).toBe("deny");
      expect(await decide("timeout 30 failproofai --cache-clear")).toBe("deny");
      expect(await decide("doas failproofai config --pause")).toBe("deny");
    });

    it("is alwaysOn, and registers with no enabled set at all", () => {
      expect(policy.alwaysOn).toBe(true);
      clearPolicies();
      // The guard takes no enabled set, so a session pause and a config that
      // will not parse (`hooks-config.ts` soft-fails to an empty one) cannot
      // switch it off.
      registerSelfProtectionGuard();
      const names = getAllPolicies().map((r) => r.name);
      expect(names).toContain("failproofai/block-failproofai-commands");
      expect(names).toHaveLength(1);
    });
  });
});
