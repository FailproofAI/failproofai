// @vitest-environment node
//
// `harness set-customer` / `clear-customer` and the `collector.sources.<h>`
// keys they write. The daemon reads them (`crates/fpai-collect/src/customers.rs`),
// so what matters is the JSON on disk, and that writing one key never drops a
// sibling: an extra path, another harness, or a key a newer build added.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";

import { readConfig, updateConfig } from "@/src/hooks/fp-config";
import { configFile } from "@/src/hooks/fp-home";
import { addPath, clearCustomer, listPaths, removePath, runHarnessCommand, setCustomer } from "@/src/hooks/harness-cli";

const onDisk = () => JSON.parse(readFileSync(configFile(), "utf8"));
const text = (r: { lines: string[] }) => r.lines.join("\n");

describe("harness customers", () => {
  let home: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    prevHome = process.env.FAILPROOFAI_HOME;
    home = mkdtempSync(join(tmpdir(), "fpai-hc-"));
    process.env.FAILPROOFAI_HOME = home;
  });
  afterEach(() => {
    if (prevHome === undefined) delete process.env.FAILPROOFAI_HOME;
    else process.env.FAILPROOFAI_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("writes the harness customer and the per-agent ones as the daemon reads them", () => {
    expect(setCustomer("claude", " acme ").exitCode).toBe(0);
    expect(setCustomer("claude", "globex", "claude-billing").exitCode).toBe(0);
    expect(onDisk().collector.sources.claude).toEqual({
      customer: "acme",
      agent_customers: { "claude-billing": "globex" },
    });
    expect(readConfig().collector.sources?.claude).toEqual({
      extraPaths: [],
      customer: "acme",
      agentCustomers: { "claude-billing": "globex" },
    });
  });

  it("keeps the extra paths beside it, both ways round", () => {
    addPath("claude", "work=/srv/team/.claude/projects");
    setCustomer("claude", "acme");
    expect(onDisk().collector.sources.claude).toEqual({
      extra_paths: ["work=/srv/team/.claude/projects"],
      customer: "acme",
    });
    removePath("claude", "work");
    expect(onDisk().collector.sources.claude).toEqual({ customer: "acme" });
    clearCustomer("claude");
    expect(onDisk().collector?.sources).toBeUndefined();
  });

  it("survives a write that touches something else", () => {
    setCustomer("codex", "acme", "codex-web");
    updateConfig({ telemetry: { enabled: false } });
    expect(onDisk().collector.sources.codex).toEqual({ agent_customers: { "codex-web": "acme" } });
  });

  it("keeps a key a newer build wrote in the same table", () => {
    const file = configFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ collector: { sources: { goose: { customer: "acme", future_knob: 3 } } } }));
    setCustomer("goose", "globex");
    expect(onDisk().collector.sources.goose).toEqual({ customer: "globex", future_knob: 3 });
  });

  it("clears one agent and keeps the rest", () => {
    setCustomer("claude", "a", "claude-x");
    setCustomer("claude", "b", "claude-y");
    expect(clearCustomer("claude", "claude-x").exitCode).toBe(0);
    expect(onDisk().collector.sources.claude).toEqual({ agent_customers: { "claude-y": "b" } });
  });

  it("counts the environment override in what still applies", () => {
    // Review of #1159: with FAILPROOFAI_CLAUDE_CUSTOMER set, clearing an agent's
    // override said "no longer carry a customer" while the daemon kept stamping
    // the environment's customer.
    const prev = process.env.FAILPROOFAI_CLAUDE_CUSTOMER;
    process.env.FAILPROOFAI_CLAUDE_CUSTOMER = " env-customer ";
    try {
      setCustomer("claude", "globex", "claude-billing");
      const agent = JSON.stringify(clearCustomer("claude", "claude-billing"));
      expect(agent).toContain("override removed; it now carries env-customer (from FAILPROOFAI_CLAUDE_CUSTOMER)");
      expect(agent).not.toContain("no longer carry");
      setCustomer("claude", "acme");
      expect(JSON.stringify(setCustomer("claude", "acme"))).toContain("FAILPROOFAI_CLAUDE_CUSTOMER=env-customer is set, it wins over this");
      const harness = JSON.stringify(clearCustomer("claude"));
      expect(harness).toContain("customer removed from the config; events still carry env-customer");
      expect(harness).toContain("Unset FAILPROOFAI_CLAUDE_CUSTOMER");
      setCustomer("claude", "acme");
      expect(JSON.stringify(runHarnessCommand(["list"]))).toContain("customer env-customer · from FAILPROOFAI_CLAUDE_CUSTOMER");
      // With only the environment setting it, the default listing still shows it.
      clearCustomer("claude");
      const bare = JSON.stringify(runHarnessCommand(["list"]));
      expect(bare).toContain("customer env-customer · from FAILPROOFAI_CLAUDE_CUSTOMER");
      expect(bare).not.toContain("No extra capture paths configured");
    } finally {
      if (prev === undefined) delete process.env.FAILPROOFAI_CLAUDE_CUSTOMER;
      else process.env.FAILPROOFAI_CLAUDE_CUSTOMER = prev;
    }
  });

  it("says what still applies after a clear", () => {
    setCustomer("claude", "acme");
    setCustomer("claude", "globex", "claude-x");
    expect(JSON.stringify(clearCustomer("claude", "claude-x"))).toContain("now carries acme");
    setCustomer("claude", "globex", "claude-x");
    expect(JSON.stringify(clearCustomer("claude"))).toContain("1 agent keeps its own");
    expect(JSON.stringify(clearCustomer("claude", "claude-x"))).toContain("no longer carry a customer");
  });

  it("refuses an unknown harness, an empty id, a long id, and clearing nothing", () => {
    expect(setCustomer("claud", "acme").exitCode).toBe(1);
    expect(setCustomer("claude", "   ").exitCode).toBe(1);
    expect(setCustomer("claude", "x".repeat(129)).exitCode).toBe(1);
    expect(setCustomer("claude", "x".repeat(128)).exitCode).toBe(0);
    expect(clearCustomer("codex").exitCode).toBe(1);
    expect(clearCustomer("claude", "claude-none").exitCode).toBe(1);
  });

  it("dispatches with --agent anywhere after the subcommand", () => {
    expect(runHarnessCommand(["set-customer", "claude", "--agent", "claude-x", "acme"]).exitCode).toBe(0);
    expect(runHarnessCommand(["set-customer", "claude", "acme", "corp"]).exitCode).toBe(0);
    expect(onDisk().collector.sources.claude).toEqual({ customer: "acme corp", agent_customers: { "claude-x": "acme" } });
    expect(runHarnessCommand(["set-customer", "claude"]).exitCode).toBe(1);
    expect(runHarnessCommand(["set-customer", "claude", "acme", "--agent"]).exitCode).toBe(1);
    expect(runHarnessCommand(["clear-customer", "claude", "--agent", "claude-x"]).exitCode).toBe(0);
  });

  it("lists customers beside paths, and a harness with only a customer", () => {
    setCustomer("codex", "acme");
    setCustomer("codex", "globex", "codex-billing");
    const out = text(listPaths());
    expect(out).toContain("codex");
    expect(out).toContain("customer acme");
    expect(out).toContain("agent codex-billing");
    expect(out).toContain("customer globex");
  });
});
