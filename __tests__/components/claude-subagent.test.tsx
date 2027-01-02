import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RawLogViewer from "@/app/components/raw-log-viewer";
import { extractSubagentMeta, parseLogContent } from "@/lib/log-entries";
import { calculateLogStats } from "@/lib/log-stats";

vi.mock("@/app/actions/get-hook-activity", () => ({
  searchHookActivityAction: async () => ({ entries: [] }),
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", window.location.pathname);
  vi.unstubAllGlobals();
});

const timestamp = "2026-11-12T08:00:00Z";
const child = JSON.stringify({
  timestamp, type: "assistant", uuid: "child",
  message: { content: [{ type: "text", text: "Found two references" }] },
});

function parent(name: string) {
  return [
    {
      timestamp, type: "assistant", uuid: "parent",
      message: { content: [{
        type: "tool_use", id: "call", name,
        input: { subagent_type: "Explore", description: "Find references" },
      }] },
    },
    {
      timestamp, type: "user", toolUseResult: { agentId: "abc123" },
      message: { content: [{ type: "tool_result", tool_use_id: "call", content: "Done" }] },
    },
  ].map((line) => JSON.stringify(line)).join("\n");
}

async function renderSession(name: string) {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("scrollTo", vi.fn());
  const session = await parseLogContent(parent(name));
  const subagent = await parseLogContent(child, "agent-abc123");
  render(<RawLogViewer entries={[...session, ...subagent]} projectName="-repo" sessionId="session" />);
}

describe.each(["Agent", "Task"])("Claude %s calls", (name) => {
  it("keeps the tool name but counts and labels the spawn as a subagent", async () => {
    const entries = await parseLogContent(parent(name));
    expect(entries).toMatchObject([{ message: { content: [{ name, subagentId: "abc123" }] } }]);
    expect(extractSubagentMeta(entries, "abc123")).toEqual({ type: "Explore", description: "Find references" });
    expect(calculateLogStats(entries)).toMatchObject({ subagentCount: 1, toolCallCount: 0 });
  });

  it("opens the linked transcript from the parent tool card", async () => {
    await renderSession(name);
    expect(screen.getByRole("button", { name: /Explore\s*Find references/ })).toBeInTheDocument();
    expect(screen.queryByText("Found two references")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /view subagent log/i }));
    expect(screen.getByText("Found two references")).toBeInTheDocument();
  });

  it("expands the parent and highlights the child when following an entry link", async () => {
    window.history.replaceState(null, "", "#entry-child");
    await renderSession(name);
    expect(screen.getByText("Found two references")).toBeInTheDocument();
    expect(document.getElementById("entry-child")).toHaveClass("entry-highlighted");
  });
});

it("does not turn a tool called Agent without spawn metadata into a subagent", async () => {
  const entries = await parseLogContent(JSON.stringify({
    timestamp, type: "assistant",
    message: { content: [{ type: "tool_use", name: "Agent", id: "call", input: {} }] },
  }));
  expect(calculateLogStats(entries)).toMatchObject({ subagentCount: 0, toolCallCount: 1 });
});
