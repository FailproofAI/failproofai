// @vitest-environment node
import { describe, it, expect } from "vitest";
import { DEPTH_PLACEHOLDER, MAX_NESTING_DEPTH, limitDepth } from "@/lib/limit-depth";

function nest(depth: number, leaf: unknown = 1): unknown {
  let value = leaf;
  for (let i = 0; i < depth; i++) value = { a: value };
  return value;
}

function depthOf(value: unknown): number {
  let depth = 0;
  let cursor = value;
  while (cursor !== null && typeof cursor === "object") {
    cursor = (cursor as Record<string, unknown>).a;
    depth++;
  }
  return depth;
}

describe("lib/limit-depth", () => {
  it("returns the same reference when nothing is too deep", () => {
    const entry = { type: "assistant", content: [{ input: nest(5) }], tags: ["x"] };
    expect(limitDepth(entry)).toBe(entry);
  });

  it("replaces anything below the cap with a placeholder", () => {
    const result = limitDepth({ input: nest(5_000) }, 10);
    expect(depthOf((result as { input: unknown }).input)).toBe(9);
    expect(JSON.stringify(result)).toContain(DEPTH_PLACEHOLDER);
  });

  it("handles a nesting depth that would overflow a recursive walk", () => {
    const result = limitDepth(nest(200_000));
    expect(depthOf(result)).toBe(MAX_NESTING_DEPTH);
  });

  it("caps nesting inside arrays", () => {
    const result = limitDepth([[[[[[1]]]]]], 3);
    expect(result).toEqual([[["[nested too deeply to display]"]]]);
  });

  it("does not mutate its input and leaves shallow siblings shared", () => {
    const shallow = { a: 1 };
    const input = { shallow, deep: nest(MAX_NESTING_DEPTH + 5) };
    const before = JSON.stringify(input);
    const result = limitDepth(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(result.shallow).toBe(shallow);
    expect(result.deep).not.toBe(input.deep);
  });
});
