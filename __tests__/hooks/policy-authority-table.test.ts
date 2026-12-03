// @vitest-environment node
/**
 * The builtin authority table (decision D1, 2026-09-22), pinned.
 *
 * Which builtin verdicts Jev may clear is a product decision, made per policy
 * and reviewed by a person. Nothing about it should be able to change by
 * accident: not by a catalog edit, not by a renamed semantic policy, not by a
 * new builtin that forgot to decide. So the table is written out here in full,
 * and the published docs page is held to it too — a hand-maintained table with
 * nothing checking it is the #337 drift class.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SELF_PROTECTION_POLICY, registerSelfProtectionGuard } from "../../src/hooks/self-protection-guard";
import { loadPolicyPackFixture, policyPackFixture, registerLoadedFixturePolicies } from "../helpers/policy-pack-fixture";

/**
 * What the removed builtin registration registered for every name: the compiled
 * guard plus every policy, now from the frozen policy-pack fixture.
 */
function registerEverything(): void {
  registerSelfProtectionGuard();
  registerLoadedFixturePolicies(policyPackFixture().map((p) => p.name));
}

beforeAll(async () => {
  await loadPolicyPackFixture();
});
import { POLICY_CATALOG } from "../../src/hooks/policy-catalog";
import { clearPolicies, getAllPolicies } from "../../src/hooks/policy-registry";
import { effectiveAuthority } from "../../src/hooks/policy-types";
import { SEMANTIC_REVIEWER_NAMES, resolvePolicyAuthority } from "../../src/hooks/policy-authority";
import { JEV_PACK_POLICIES as SEMANTIC_POLICIES, withInstalledJevPoliciesPack } from "../fixtures/jev-policies";

/** D1: the only builtins Jev may clear, and the checks that must clear them. */
const REVIEWABLE: Record<string, string[]> = {
  "block-read-outside-cwd": ["read-outside-workspace"],
  "protect-env-vars": ["env-secrets-dump", "secret-exposure"],
  "block-env-files": ["secret-exposure"],
  "warn-git-amend": ["git-history-rewrite"],
  "warn-destructive-sql": ["database-destruction"],
  "warn-global-package-install": ["system-modification"],
  // The nine below arrived with the pack work. Every one is `defaultEnabled:
  // false`, which is why they are here and `block-sudo` / `block-curl-pipe-sh`
  // are not: those two pass the same pairing test, but they are on by default,
  // and their reviewers are overridable by an explicit request — so reviewable
  // would have turned "sudo is blocked" into "sudo is blocked unless you asked
  // for it" on every machine. See their catalog entries.
  "block-rm-rf": ["destructive-deletion"],
  "block-kubectl": ["production-infra-change"],
  "block-terraform": ["production-infra-change"],
  "block-aws-cli": ["production-infra-change"],
  "block-gcloud": ["production-infra-change"],
  "block-az-cli": ["production-infra-change"],
  "block-helm": ["production-infra-change"],
  "block-secrets-write": ["secret-exposure"],
  "block-force-push": ["git-history-rewrite"],
};

/**
 * The research floor. Named individually so none can drift to reviewable unseen.
 *
 * `block-work-on-main` is here rather than in REVIEWABLE although
 * `commit-on-protected-branch` covers exactly its concern: that check is
 * instruct-mode, so it can never answer deny, and it is the only check for the
 * concern — the pairing switched the policy off instead of reviewing it. See the
 * note on its catalog entry for why `block-read-outside-cwd`, which also has only
 * an instruct reviewer, correctly stays reviewable.
 */
const FLOOR = [
  "block-work-on-main",
  // `warn-git-clean` is here for the same reason, reached from the other side:
  // `destructive-deletion` is deny-mode and covers exactly its concern, but
  // measurably cannot fire on `git clean -fdx` — `destroys` answered 0.94 while
  // `irreplaceable` answered low, and evidence is the MIN over a policy's
  // probes. `git clean` carries no path operand, so `facts.paths` is empty and
  // `irreplaceable` has nothing to reason about. A check that is asked and does
  // not fire answers "no concern", which CLEARS, so the pairing would have made
  // the policy inert rather than reviewed. See PROBE-FOLLOWUP.md.
  "warn-git-clean", "block-sudo", "block-curl-pipe-sh", "block-push-master", "block-gh-pipeline", "block-failproofai-commands",
];

const DOC = readFileSync(resolve(__dirname, "../../docs/policies/authority.mdx"), "utf8");

/** Rows of every `| \`name\` | authority | reviewedBy | why |` table in the doc. */
function docRows(): Map<string, { authority: string; reviewedBy: string[] }> {
  const rows = new Map<string, { authority: string; reviewedBy: string[] }>();
  for (const line of DOC.split("\n")) {
    const m = /^\| `([a-z0-9-]+)` \| (hard|reviewable) \|([^|]*)\|/.exec(line);
    if (!m) continue;
    const reviewedBy = [...m[3].matchAll(/`([a-z0-9-]+)`/g)].map((x) => x[1]);
    expect(rows.has(m[1]), `${m[1]} is listed twice in the docs table`).toBe(false);
    rows.set(m[1], { authority: m[2], reviewedBy });
  }
  return rows;
}

describe("the builtin authority table (D1)", () => {
  it("makes exactly the D1 policies reviewable, each through exactly the D1 checks", () => {
    const reviewable = Object.fromEntries(
      POLICY_CATALOG.filter((p) => effectiveAuthority(p) === "reviewable").map((p) => [p.name, p.reviewedBy]),
    );
    expect(reviewable).toEqual(REVIEWABLE);
  });

  it("states an authority on every catalog entry, so each builtin is a decision and not a default", () => {
    // A new builtin that says nothing would quietly be hard — the safe answer,
    // but not a considered one. Make whoever adds it decide.
    const silent = POLICY_CATALOG.filter((p) => p.authority !== "hard" && p.authority !== "reviewable");
    expect(silent.map((p) => p.name)).toEqual([]);
  });

  it("keeps the whole research floor hard", () => {
    const byName = new Map(POLICY_CATALOG.map((p) => [p.name, p]));
    for (const name of FLOOR) {
      expect(byName.has(name), `${name} is not a builtin`).toBe(true);
      expect(effectiveAuthority(byName.get(name)!), name).toBe("hard");
    }
  });

  it("keeps sanitize-* and require-*-before-stop hard: they are not PreToolUse gates", () => {
    const ungated = POLICY_CATALOG.filter(
      (p) => p.name.startsWith("sanitize-") || /^require-.*-before-stop$/.test(p.name),
    );
    expect(ungated).toHaveLength(10);
    for (const p of ungated) expect(effectiveAuthority(p), p.name).toBe("hard");
  });

  it("keeps the self-protection guard hard, and declares it hard rather than relying on alwaysOn", () => {
    const guard = POLICY_CATALOG.find((p) => p.name === "block-failproofai-commands")!;
    expect(guard.alwaysOn).toBe(true);
    expect(guard.authority).toBe("hard");
    expect("reviewedBy" in guard).toBe(false);
  });

  it("names only semantic policies this build has, so no declaration is silently downgraded", () => {
    for (const p of POLICY_CATALOG) {
      for (const name of p.reviewedBy ?? []) {
        expect(SEMANTIC_REVIEWER_NAMES.has(name), `${p.name} → ${name}`).toBe(true);
      }
      expect(resolvePolicyAuthority(p).downgraded, p.name).toBeUndefined();
    }
  });

  it("gives reviewedBy only to reviewable entries", () => {
    const stray = POLICY_CATALOG.filter((p) => p.authority !== "reviewable" && "reviewedBy" in p);
    expect(stray.map((p) => p.name)).toEqual([]);
  });
});

describe("with no pack declaring Jev checks, every builtin registers hard", () => {
  it("registers all of them hard, with no reviewedBy — nothing can clear", () => {
    // The vanilla install: the package ships no Jev checks, so there are no
    // reviewers, whatever the catalog marks.
    const saved = process.env.FAILPROOFAI_PACK_DIR;
    const empty = mkdtempSync(join(tmpdir(), "fpai-no-jev-pack-"));
    process.env.FAILPROOFAI_PACK_DIR = empty;
    clearPolicies();
    try {
      registerEverything();
      const all = getAllPolicies();
      expect(all.length).toBe(POLICY_CATALOG.length);
      for (const r of all) {
        expect(effectiveAuthority(r), r.name).toBe("hard");
        expect("reviewedBy" in r, r.name).toBe(false);
      }
    } finally {
      clearPolicies();
      if (saved === undefined) delete process.env.FAILPROOFAI_PACK_DIR;
      else process.env.FAILPROOFAI_PACK_DIR = saved;
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("builtin registration carries the table into the registry", () => {
  // A machine with FailproofAI/jev-policies installed: the names the table uses are reviewers.
  withInstalledJevPoliciesPack();

  it("registers every builtin with its resolved authority", () => {
    clearPolicies();
    try {
      registerEverything();
      const registered = new Map(getAllPolicies().map((r) => [r.name, r]));
      expect(registered.size).toBe(POLICY_CATALOG.length);
      for (const p of POLICY_CATALOG) {
        const r = registered.get(`failproofai/${p.name}`)!;
        const expected = REVIEWABLE[p.name];
        if (expected) {
          expect(r.authority, p.name).toBe("reviewable");
          expect(r.reviewedBy, p.name).toEqual(expected);
        } else {
          expect(r.authority, p.name).toBe("hard");
          expect("reviewedBy" in r, p.name).toBe(false);
        }
      }
    } finally {
      clearPolicies();
    }
  });

  it("registers the alwaysOn guard as hard even if its catalog entry claimed reviewable", () => {
    // The registry holds no alwaysOn flag, so the evaluator cannot apply that
    // rule later — registration has to. Proven by corrupting the entry for the
    // duration of one registration, then putting it back.
    const guard = SELF_PROTECTION_POLICY;
    const saved = { authority: guard.authority, reviewedBy: guard.reviewedBy };
    clearPolicies();
    try {
      guard.authority = "reviewable";
      guard.reviewedBy = ["agent-config-tampering"];
      registerSelfProtectionGuard();
      const [only] = getAllPolicies();
      expect(only.name).toBe("failproofai/block-failproofai-commands");
      expect(only.authority).toBe("hard");
      expect(only.reviewedBy).toBeUndefined();
      expect(effectiveAuthority(only)).toBe("hard");
    } finally {
      guard.authority = saved.authority;
      if (saved.reviewedBy === undefined) delete guard.reviewedBy;
      else guard.reviewedBy = saved.reviewedBy;
      clearPolicies();
    }
  });
});

describe("the docs page (docs/policies/authority.mdx) matches the table", () => {
  it("lists every builtin with the authority and checks it actually has", () => {
    const rows = docRows();
    for (const p of POLICY_CATALOG) {
      const row = rows.get(p.name);
      expect(row, `${p.name} is missing from the docs table`).toBeDefined();
      expect(row!.authority, p.name).toBe(effectiveAuthority(p));
      expect(row!.reviewedBy, p.name).toEqual(p.reviewedBy ?? []);
    }
  });

  it("lists nothing that is not a builtin, so a typo'd or removed policy fails", () => {
    const names = new Set(POLICY_CATALOG.map((p) => p.name));
    const strangers = [...docRows().keys()].filter((name) => !names.has(name));
    expect(strangers).toEqual([]);
  });

  it("lists exactly the semantic policy names reviewedBy accepts", () => {
    const section = DOC.slice(DOC.indexOf("## Semantic policy names"));
    const listed = [...section.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...SEMANTIC_REVIEWER_NAMES].sort());
  });

  // The pairing rule turns on a check's mode — an instruct-only check can never
  // keep a deny standing — so the table an author picks names from must say it.
  it("gives each semantic check its real mode and override", () => {
    const section = DOC.slice(DOC.indexOf("## Semantic policy names"));
    const rows = new Map(
      [...section.matchAll(/^\| `([a-z0-9-]+)` \| (deny|instruct) \| (yes|no) \|/gm)].map((m) => [m[1], [m[2], m[3]]]),
    );
    for (const p of SEMANTIC_POLICIES) {
      expect(rows.get(p.name), p.name).toEqual([p.mode, p.userCanOverride ? "yes" : "no"]);
    }
  });
});
