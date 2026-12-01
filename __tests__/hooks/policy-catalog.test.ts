// @vitest-environment node
/**
 * Invariants for the catalog/implementation split.
 *
 * `builtin-policies.ts` no longer holds the policy metadata — `policy-catalog.ts`
 * does, and the exported `POLICY_CATALOG` is a join of the two. Every
 * assertion below guards a failure of that join that is SILENT: the suite that
 * existed before this split passed against a join that dropped rows, reordered
 * them, filled defaults, or wrapped every implementation in a closure.
 *
 * These are also the tripwires the pack migration leans on. When implementations
 * move out of the package entirely, "the catalog says 40 and 40 ran" stops being
 * a tautology and becomes the thing worth checking.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SECRET_PATTERNS } from "../../src/hooks/secret-patterns";
import { registerSelfProtectionGuard } from "../../src/hooks/self-protection-guard";
import { loadPolicyPackFixture, policyPackFixture } from "../helpers/policy-pack-fixture";

beforeAll(async () => {
  await loadPolicyPackFixture();
});
import { POLICY_CATALOG } from "../../src/hooks/policy-catalog";
import { clearPolicies, getAllPolicies } from "../../src/hooks/policy-registry";

const SRC = (p: string) => resolve(__dirname, "../../src", p);

/** The exact catalog order. Order is not cosmetic: evaluation short-circuits on
 *  the first deny, so this decides which policy name reaches the agent, the
 *  activity log, PostHog and the audit report. Nothing else pins it — every
 *  other consumer looks a policy up by name. */
const EXPECTED_ORDER = [
  "sanitize-jwt", "sanitize-api-keys", "sanitize-connection-strings",
  "sanitize-private-key-content", "sanitize-bearer-tokens", "protect-env-vars",
  "block-env-files", "block-read-outside-cwd", "block-sudo", "block-curl-pipe-sh",
  "block-rm-rf", "block-failproofai-commands", "block-kubectl", "block-terraform",
  "block-aws-cli", "block-gcloud", "block-az-cli", "block-helm", "block-gh-pipeline",
  "block-secrets-write", "block-push-master", "block-force-push", "block-work-on-main",
  "warn-git-amend", "warn-git-stash-drop", "warn-git-clean", "warn-all-files-staged",
  "warn-destructive-sql", "warn-schema-alteration", "warn-package-publish",
  "warn-global-package-install", "prefer-package-manager", "warn-large-file-write",
  "warn-background-process", "warn-repeated-tool-calls", "require-commit-before-stop",
  "require-push-before-stop", "require-pr-before-stop",
  "require-no-conflicts-before-stop", "require-ci-green-before-stop",
];

describe("policy catalog / implementation split", () => {
  // The catalog is metadata. The implementations ship in the FailproofAI/policies
  // pack (here: its frozen fixture), every policy but the compiled-in guard. The
  // CLI lists, selects and installs by this catalog, so it must not drift from
  // the pack it describes.
  describe("the catalog and the policy pack", () => {
    it("keeps the catalog's length and exact positional order", () => {
      expect(POLICY_CATALOG).toHaveLength(40);
      expect(POLICY_CATALOG.map((p) => p.name)).toEqual(EXPECTED_ORDER);
    });

    it("the pack carries every catalog entry but the always-on guard, in catalog order, and nothing else", () => {
      expect(policyPackFixture().map((p) => p.name)).toEqual(
        POLICY_CATALOG.filter((e) => !e.alwaysOn).map((e) => e.name),
      );
    });

    it("the pack's manifest agrees with the catalog on every field the CLI reads", () => {
      const drift: string[] = [];
      for (const entry of POLICY_CATALOG.filter((e) => !e.alwaysOn)) {
        const packed = policyPackFixture().find((p) => p.name === entry.name)!;
        for (const key of ["description", "category", "defaultEnabled", "match", "params", "displayTitle", "impact"] as const) {
          if (JSON.stringify(packed[key]) !== JSON.stringify(entry[key])) drift.push(`${entry.name}.${key}`);
        }
      }
      expect(drift).toEqual([]);
    });

    it("gives every pack policy a real, DISTINCT implementation", () => {
      const fns = policyPackFixture().map((p) => p.fn);
      expect(fns.every((fn) => typeof fn === "function")).toBe(true);
      expect(new Set(fns.map((fn) => fn.toString())).size).toBe(fns.length);
    });

    it("has unique names", () => {
      expect(new Set(POLICY_CATALOG.map((p) => p.name)).size).toBe(40);
    });
  });

  describe("absent optionals stay absent", () => {
    // Asserted with `in`, not truthiness: a join spreading defaults
    // (`{beta: false, ...entry}`) would pass a truthiness check and still break
    // builtin-policies.test.ts's `expect(p.beta).toBeUndefined()`.
    it("sets beta on zero entries", () => {
      expect(POLICY_CATALOG.filter((p) => "beta" in p).map((p) => p.name)).toEqual([]);
    });

    it("sets alwaysOn on exactly the self-protection policy", () => {
      expect(POLICY_CATALOG.filter((p) => "alwaysOn" in p).map((p) => p.name)).toEqual([
        "block-failproofai-commands",
      ]);
    });

    it("sets params on exactly the entries that take them", () => {
      expect(POLICY_CATALOG.filter((p) => "params" in p).map((p) => p.name)).toEqual([
        "sanitize-api-keys", "block-read-outside-cwd", "block-sudo", "block-rm-rf",
        "block-kubectl", "block-terraform", "block-aws-cli", "block-gcloud",
        "block-az-cli", "block-helm", "block-gh-pipeline", "block-secrets-write",
        "block-push-master", "block-work-on-main", "warn-git-clean",
        "prefer-package-manager", "warn-large-file-write", "require-push-before-stop",
        "require-pr-before-stop", "require-no-conflicts-before-stop",
      ]);
    });
  });

  describe("counts and ordering the UI depends on", () => {
    it("has 11 default-enabled policies", () => {
      expect(POLICY_CATALOG.filter((p) => p.defaultEnabled)).toHaveLength(11);
    });

    it("pins the category first-appearance order", () => {
      // This is the section order in the TUI picker (install-prompt.ts) and in the
      // dashboard (hooks-client.tsx). Neither has a test of its own, so a reshuffle
      // ships green.
      const seen: string[] = [];
      for (const p of POLICY_CATALOG) if (!seen.includes(p.category)) seen.push(p.category);
      expect(seen).toEqual([
        "Sanitize", "Environment", "Dangerous Commands", "Infra Commands", "Git",
        "Database", "Packages & System", "AI Behavior", "Workflow",
      ]);
    });

    it("this build registers ONLY the alwaysOn guard", () => {
      clearPolicies();
      registerSelfProtectionGuard();
      expect(getAllPolicies().map((r) => r.name)).toEqual([
        "failproofai/block-failproofai-commands",
      ]);
      clearPolicies();
    });
  });

  describe("the catalog is pure data", () => {
    it("survives a JSON round-trip unchanged", () => {
      // The property that lets the catalog become a shipped manifest rather than
      // code. A RegExp or function smuggled into an entry survives every other
      // test here and fails only once the catalog is serialized.
      expect(JSON.parse(JSON.stringify(POLICY_CATALOG))).toEqual(POLICY_CATALOG);
    });

    it("carries no functions on any entry", () => {
      const offenders: string[] = [];
      const walk = (v: unknown, path: string) => {
        if (typeof v === "function") offenders.push(path);
        else if (v && typeof v === "object") {
          for (const [k, sub] of Object.entries(v)) walk(sub, `${path}.${k}`);
        }
      };
      POLICY_CATALOG.forEach((e, i) => walk(e, `[${i}:${e.name}]`));
      expect(offenders).toEqual([]);
    });

    it("never value-imports from self-protection-guard (cycle guard)", () => {
      // The guard reads its own entry out of this catalog at MODULE SCOPE. A
      // cycle here is a ReferenceError under ESM and `.find of undefined` under
      // the CJS bundle — thrown at import time, on the hook critical path.
      const src = readFileSync(SRC("hooks/policy-catalog.ts"), "utf8");
      const valueImports = src
        .split("\n")
        .filter((l) => /^import\s/.test(l) && !/^import\s+type\s/.test(l));
      expect(valueImports.filter((l) => l.includes("self-protection-guard"))).toEqual([]);
    });
  });

  describe("shared pattern list", () => {
    it("still exports SECRET_PATTERNS, intact, for outbound redaction", () => {
      // Neither catalog metadata nor an implementation: semantic/redact.ts and
      // audit/redact-example.ts scrub with it (the sanitize-* policies carry
      // their own copy in the pack).
      // Its hand-written most-specific-first ORDER is load-bearing — a
      // Bearer-wrapped JWT reports as "JWT" today and as "bearer token" if two
      // entries swap.
      expect(SECRET_PATTERNS).toHaveLength(13);
      for (const [re] of SECRET_PATTERNS) expect(re).toBeInstanceOf(RegExp);
    });
  });

  describe("hand-copied name tables still resolve", () => {
    // The #337 drift class: tables authored against the catalog by hand, with
    // nothing asserting they still match it. A rename makes the audit card fall
    // back to generic copy AND flips `alreadyEnabled` to false — telling users to
    // enable a policy they already have.
    const findings = readFileSync(SRC("audit/findings.ts"), "utf8");
    const names = new Set(POLICY_CATALOG.map((p) => p.name));

    const section = (start: string): string => {
      const i = findings.indexOf(start);
      expect(i, `${start} not found in findings.ts`).toBeGreaterThan(-1);
      const j = findings.indexOf("\n};", i);
      return findings.slice(i, j);
    };

    it("DETECTOR_TO_POLICY names a live policy in every primary/also", () => {
      const block = section("const DETECTOR_TO_POLICY");
      const refs = [...block.matchAll(/(?:primary|also):\s*"([^"]+)"/g)].map((m) => m[1]);
      expect(refs.length).toBeGreaterThan(0);
      expect(refs.filter((r) => !names.has(r))).toEqual([]);
    });

    it("POLICY_META is keyed entirely by live policy names", () => {
      const block = section("const POLICY_META");
      const keys = [...block.matchAll(/(?:^|\n)\s{2}"([^"]+)":\s*\{/g)].map((m) => m[1]);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.filter((k) => !names.has(k))).toEqual([]);
    });
  });
});
