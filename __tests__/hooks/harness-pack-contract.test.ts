// @vitest-environment node
//
// The Harness API contract: manifest validation, the pure normalizer, and the
// config writers. No file system outside a temp dir, no network.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  HarnessManifestError,
  harnessIdProblem,
  isTier1Id,
  parseHarnessManifest,
  type HarnessManifest,
} from "../../src/hooks/harness-pack/manifest";
import { HarnessAdapterError, callLacksPath, normalizeHarnessCall, readPath } from "../../src/hooks/harness-pack/normalize";
import { harnessHooksPresent, removeHarnessHooks, writeHarnessHooks } from "../../src/hooks/harness-pack/install";
import { FAILPROOFAI_HOOK_MARKER, INTEGRATION_TYPES } from "../../src/hooks/types";

const ADAL = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/harness-pack/adal.harness.json"), "utf8"),
) as Record<string, unknown>;

const withChange = (change: (m: Record<string, unknown>) => void): Record<string, unknown> => {
  const copy = JSON.parse(JSON.stringify(ADAL)) as Record<string, unknown>;
  change(copy);
  return copy;
};

describe("parseHarnessManifest", () => {
  it("accepts the AdaL manifest and defaults nothing it was given", () => {
    const m = parseHarnessManifest(ADAL);
    expect(m.id).toBe("adal");
    expect(m.respondAs).toBe("claude");
    expect(m.install.schema).toBe("claude-nested");
    expect(m.tools.read_file).toBe("Read");
    expect(m.toolInputs.Write).toEqual({ new_string: "content" });
    expect(m.payloadFields).toEqual({});
  });

  it("defaults respondAs to claude and timeout to 60", () => {
    const m = parseHarnessManifest(
      withChange((x) => {
        delete x.respondAs;
        delete (x.install as Record<string, unknown>).timeout;
      }),
    );
    expect(m.respondAs).toBe("claude");
    expect(m.install.timeout).toBe(60);
  });

  it.each([...INTEGRATION_TYPES])("refuses the tier-1 id %s", (id) => {
    expect(() => parseHarnessManifest(withChange((x) => (x.id = id)))).toThrow(/supports itself/);
  });

  it("refuses retired ids and malformed ids", () => {
    expect(harnessIdProblem("cline")).toMatch(/retired/);
    expect(harnessIdProblem("Adal")).not.toBeNull();
    expect(harnessIdProblem("a")).not.toBeNull();
    expect(harnessIdProblem("adal")).toBeNull();
    expect(isTier1Id("goose")).toBe(true);
    expect(isTier1Id("adal")).toBe(false);
  });

  it("refuses an unsupported apiVersion, naming the remedy", () => {
    expect(() => parseHarnessManifest(withChange((x) => (x.apiVersion = 2)))).toThrow(/failproofai update/);
  });

  it.each([
    ["~/../etc/x.json", "user"],
    ["/etc/passwd.json", "user"],
    ["~/.adal/settings.yaml", "user"],
    ["~/.adal//settings.json", "user"],
    ["{cwd}/../x.json", "project"],
    ["~/x.json", "project"],
  ])("refuses the install path %s for %s scope", (path, scope) => {
    const bad = withChange((x) => {
      ((x.install as Record<string, unknown>).scopes as Record<string, unknown>)[scope] = path;
    });
    expect(() => parseHarnessManifest(bad)).toThrow(HarnessManifestError);
  });

  it("refuses a binary that is not a bare name", () => {
    expect(() => parseHarnessManifest(withChange((x) => (x.binary = "adal; rm -rf ~")))).toThrow(/bare executable/);
  });

  it("refuses a non-canonical event target", () => {
    expect(() => parseHarnessManifest(withChange((x) => ((x.events as Record<string, unknown>).pre = "BeforeTool")))).toThrow(
      /canonical event/,
    );
  });

  it("refuses a payloadFields rename onto a field nothing reads", () => {
    expect(() => parseHarnessManifest(withChange((x) => (x.payloadFields = { conversationId: "conversation" })))).toThrow(
      /not a canonical field/,
    );
  });

  it("refuses a respondAs whose protocol needs a failproofai shim", () => {
    for (const id of ["pi", "opencode", "hermes", "openclaw"]) {
      expect(() => parseHarnessManifest(withChange((x) => (x.respondAs = id)))).toThrow(/respondAs/);
    }
  });

  it("refuses a capability without evidence", () => {
    expect(() =>
      parseHarnessManifest(withChange((x) => (x.capabilities = { PreToolUse: { effect: "block" } }))),
    ).toThrow(/evidence/);
  });
});

describe("normalizeHarnessCall", () => {
  const m = parseHarnessManifest(ADAL);

  it("maps AdaL's tool names onto the Claude vocabulary", () => {
    const call = normalizeHarnessCall(m, null, "PreToolUse", {
      session_id: "s",
      tool_name: "read_file",
      tool_input: { file_path: ".env" },
    });
    expect(call.event).toBe("PreToolUse");
    expect(call.payload.tool_name).toBe("Read");
    expect(call.payload.hook_event_name).toBe("PreToolUse");
    expect(call.payload.tool_input).toEqual({ file_path: ".env" });
  });

  it("maps create_file's new_string onto content, keyed by the canonical tool", () => {
    const call = normalizeHarnessCall(m, null, "PreToolUse", {
      tool_name: "create_file",
      tool_input: { file_path: "a.txt", new_string: "SECRET" },
    });
    expect(call.payload.tool_input).toEqual({ file_path: "a.txt", content: "SECRET" });
  });

  it("keeps a canonical key the harness already sent over a renamed one", () => {
    const call = normalizeHarnessCall(m, null, "PreToolUse", {
      tool_name: "create_file",
      tool_input: { file_path: "a.txt", new_string: "old", content: "real" },
    });
    expect((call.payload.tool_input as Record<string, unknown>).content).toBe("real");
  });

  it("passes unknown and MCP tools through unchanged", () => {
    for (const name of ["mcp__srv__exec", "some_future_tool"]) {
      expect(normalizeHarnessCall(m, null, "PreToolUse", { tool_name: name }).payload.tool_name).toBe(name);
    }
  });

  it("returns a null event for a native event the pack does not map", () => {
    expect(normalizeHarnessCall(m, null, "OnSomethingNew", {}).event).toBeNull();
  });

  it("leaves array tool inputs untouched", () => {
    const call = normalizeHarnessCall(m, null, "PreToolUse", { tool_name: "create_file", tool_input: ["a"] });
    expect(call.payload.tool_input).toEqual(["a"]);
  });

  it("applies payloadFields before anything else, never over a canonical field", () => {
    const agyLike: HarnessManifest = {
      ...m,
      payloadFields: { "toolCall.name": "tool_name", "toolCall.args": "tool_input", "workspacePaths[0]": "cwd", conversationId: "session_id" },
      tools: { view_file: "Read" },
      toolInputs: { Read: { AbsolutePath: "file_path" } },
    };
    const call = normalizeHarnessCall(agyLike, null, "PreToolUse", {
      conversationId: "c1",
      workspacePaths: ["/w"],
      toolCall: { name: "view_file", args: { AbsolutePath: "/w/.env" } },
    });
    expect(call.payload.session_id).toBe("c1");
    expect(call.payload.cwd).toBe("/w");
    expect(call.payload.tool_name).toBe("Read");
    expect(call.payload.tool_input).toEqual({ file_path: "/w/.env" });
    const kept = normalizeHarnessCall(agyLike, null, "PreToolUse", { session_id: "mine", conversationId: "c1" });
    expect(kept.payload.session_id).toBe("mine");
  });

  it("runs the adapter after the maps and validates what it returns", () => {
    const adapter = {
      normalize: (call: { event: string | null; nativeEvent: string; payload: Record<string, unknown> }) => ({
        ...call,
        payload: { ...call.payload, cwd: "/from-adapter" },
      }),
    };
    const call = normalizeHarnessCall(m, adapter as never, "PreToolUse", { tool_name: "bash" });
    expect(call.payload.tool_name).toBe("Bash");
    expect(call.payload.cwd).toBe("/from-adapter");
    expect(() => normalizeHarnessCall(m, { normalize: () => null } as never, "PreToolUse", {})).toThrow(HarnessAdapterError);
    expect(() =>
      normalizeHarnessCall(m, { normalize: (c: never) => ({ ...(c as object), event: "Nope" }) } as never, "PreToolUse", {}),
    ).toThrow(/unknown event/);
  });

  it("readPath walks dots and indexes, and is undefined on a miss", () => {
    expect(readPath({ a: { b: [1, { c: 2 }] } }, "a.b[1].c")).toBe(2);
    expect(readPath({ a: 1 }, "a.b")).toBeUndefined();
    expect(readPath({ a: [1] }, "a[3]")).toBeUndefined();
  });
});

describe("callLacksPath", () => {
  it("flags a file tool call with no usable path, on gating events only", () => {
    expect(callLacksPath("PreToolUse", { tool_name: "Read", tool_input: {} })).toBe(true);
    expect(callLacksPath("PreToolUse", { tool_name: "Write", tool_input: { file_path: "  " } })).toBe(true);
    expect(callLacksPath("PermissionRequest", { tool_name: "Edit", tool_input: { path: "x" } })).toBe(true);
    expect(callLacksPath("PreToolUse", { tool_name: "Read", tool_input: { file_path: "x" } })).toBe(false);
    expect(callLacksPath("PreToolUse", { tool_name: "Bash", tool_input: {} })).toBe(false);
    expect(callLacksPath("PostToolUse", { tool_name: "Read", tool_input: {} })).toBe(false);
  });
});

describe("harness hook writers", () => {
  const m = parseHarnessManifest(ADAL);
  const BIN = "/usr/local/bin/failproofai";

  it("claude-nested: one entry per mapped event, idempotent, others' hooks kept", () => {
    const settings: Record<string, unknown> = {
      model: "x",
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "my-linter" }] }] },
    };
    writeHarnessHooks(m, settings, "user", BIN);
    writeHarnessHooks(m, settings, "user", BIN);
    const hooks = settings.hooks as Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>;
    expect(Object.keys(hooks).sort()).toEqual(Object.keys(m.events).sort());
    expect(hooks.PreToolUse).toHaveLength(2);
    expect(hooks.PreToolUse[0].hooks[0].command).toBe("my-linter");
    const ours = hooks.PreToolUse[1].hooks[0];
    expect(ours.command).toBe(`"${BIN}" --hook PreToolUse --cli adal`);
    expect(ours.timeout).toBe(60);
    expect(ours[FAILPROOFAI_HOOK_MARKER]).toBe(true);
    expect(settings.model).toBe("x");
    expect(harnessHooksPresent(m, settings)).toBe(true);
  });

  it("project scope runs through npx", () => {
    const settings: Record<string, unknown> = {};
    writeHarnessHooks(m, settings, "project", BIN);
    const hooks = settings.hooks as Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    expect(hooks.Stop[0].hooks[0].command).toBe("npx -y failproofai --hook Stop --cli adal");
  });

  it("removes only its own entries, recognised by marker or by command", () => {
    const settings: Record<string, unknown> = {
      hooks: {
        PreToolUse: [
          { hooks: [{ type: "command", command: "my-linter" }] },
          { hooks: [{ type: "command", command: "npx -y failproofai --hook PreToolUse --cli adal" }] },
          { hooks: [{ type: "command", command: "npx -y failproofai --hook PreToolUse --cli adalx" }] },
        ],
      },
    };
    writeHarnessHooks(m, settings, "user", BIN);
    const removed = removeHarnessHooks(m, settings);
    expect(removed).toBe(Object.keys(m.events).length);
    const hooks = settings.hooks as Record<string, unknown[]>;
    expect(hooks.PreToolUse).toHaveLength(2);
    expect(JSON.stringify(hooks)).toContain("my-linter");
    expect(JSON.stringify(hooks)).toContain("--cli adalx");
    expect(harnessHooksPresent(m, settings)).toBe(false);
  });

  it("drops its hook from an event the pack stopped mapping", () => {
    const settings: Record<string, unknown> = {};
    writeHarnessHooks(m, settings, "user", BIN);
    const fewer = { ...m, events: { PreToolUse: "PreToolUse" as const } };
    writeHarnessHooks(fewer, settings, "user", BIN);
    expect(Object.keys(settings.hooks as object)).toEqual(["PreToolUse"]);
  });

  it("top-level-events puts events at the root and the matcher on tool events only", () => {
    const tl: HarnessManifest = { ...m, install: { ...m.install, schema: "top-level-events", toolMatcher: "*" } };
    const settings: Record<string, unknown> = { other: true };
    writeHarnessHooks(tl, settings, "user", BIN);
    expect((settings.PreToolUse as Array<Record<string, unknown>>)[0].matcher).toBe("*");
    expect((settings.Stop as Array<Record<string, unknown>>)[0].matcher).toBeUndefined();
    expect(settings.other).toBe(true);
    expect(removeHarnessHooks(tl, settings)).toBe(Object.keys(m.events).length);
    expect(Object.keys(settings)).toEqual(["other"]);
  });

  it("flat-array writes bare entries and the file version", () => {
    const flat: HarnessManifest = { ...m, install: { ...m.install, schema: "flat-array", fileVersion: 1 } };
    const settings: Record<string, unknown> = {};
    writeHarnessHooks(flat, settings, "user", BIN);
    expect(settings.version).toBe(1);
    const list = (settings.hooks as Record<string, Array<Record<string, unknown>>>).PreToolUse;
    expect(list).toHaveLength(1);
    expect(list[0].command).toContain("--cli adal");
  });

  it("tags each hook with its release, and still owns one written without a tag", () => {
    const settings: Record<string, unknown> = {
      hooks: { Stop: [{ hooks: [{ type: "command", command: `"${BIN}" --hook Stop --cli adal` }] }] },
    };
    writeHarnessHooks(m, settings, "user", BIN, "abc123def456");
    const stop = (settings.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>).Stop;
    expect(stop).toHaveLength(1);
    expect(stop[0].hooks[0].command).toBe(`"${BIN}" --hook Stop --cli adal --release abc123def456`);
    expect(removeHarnessHooks(m, settings)).toBe(Object.keys(m.events).length);
  });

  it("never takes another hook that merely prints our invocation", () => {
    const settings: Record<string, unknown> = {
      hooks: { PreToolUse: [{ hooks: [{ type: "command", command: 'echo "failproofai --hook PreToolUse --cli adal"' }] }] },
    };
    writeHarnessHooks(m, settings, "user", BIN);
    removeHarnessHooks(m, settings);
    expect(JSON.stringify(settings)).toContain("echo");
  });

  it("finds its own hooks whatever the installed binary is called", () => {
    const settings: Record<string, unknown> = {};
    writeHarnessHooks(m, settings, "user", "/opt/tools/fp-renamed");
    writeHarnessHooks(m, settings, "user", "/opt/tools/fp-renamed");
    const hooks = settings.hooks as Record<string, Array<{ hooks: unknown[] }>>;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(removeHarnessHooks(m, settings)).toBe(Object.keys(m.events).length);
    expect(settings.hooks).toBeUndefined();
  });

  it("leaves another harness's (or a tier-1 CLI's) marked entries alone", () => {
    const settings: Record<string, unknown> = {
      hooks: {
        PreToolUse: [
          { hooks: [{ type: "command", command: `"${BIN}" --hook PreToolUse --cli other`, [FAILPROOFAI_HOOK_MARKER]: true }] },
          { hooks: [{ type: "command", command: `"${BIN}" --hook PreToolUse --agent-scope user`, [FAILPROOFAI_HOOK_MARKER]: true }] },
        ],
      },
    };
    writeHarnessHooks(m, settings, "user", BIN);
    removeHarnessHooks(m, settings);
    const hooks = (settings.hooks as Record<string, unknown[]>).PreToolUse;
    expect(hooks).toHaveLength(2);
    expect(JSON.stringify(hooks)).toContain("--cli other");
    expect(JSON.stringify(hooks)).toContain("--agent-scope user");
  });

  it("refuses a hooks value that is not an object instead of replacing it", () => {
    for (const hooks of ["text", ["a"]]) {
      const settings: Record<string, unknown> = { hooks };
      expect(() => writeHarnessHooks(m, settings, "user", BIN)).toThrow(/not an object/);
      expect(settings.hooks).toEqual(hooks);
    }
  });

  it("refuses to rewrite an event whose value is not a list", () => {
    const settings: Record<string, unknown> = { hooks: { PreToolUse: { not: "a list" } } };
    expect(() => writeHarnessHooks(m, settings, "user", BIN)).toThrow(/not a list/);
  });
});
