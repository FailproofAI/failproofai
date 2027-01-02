import type { ToolUseBlock } from "./log-entries";

/** Claude Code renamed Task to Agent. Keep the recorded name in the log. */
export function isSubagentTool(name: string): boolean {
  return name === "Agent" || name === "Task";
}

export function isSubagentCall(block: ToolUseBlock): boolean {
  return isSubagentTool(block.name) && Boolean(block.subagentType || block.subagentId);
}
