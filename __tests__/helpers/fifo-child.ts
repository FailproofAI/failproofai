import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(__dirname, "..", "..");

/**
 * Runs `body` (an async function body, `await` allowed) in a bounded `bun`
 * child and returns the JSON it prints on its last stdout line.
 *
 * A reader that blocks on a FIFO cannot be stopped from inside the test worker:
 * vitest's timeout does not interrupt a synchronous syscall, so the worker
 * would hang. In a child, `spawnSync`'s timeout kills it and the test fails.
 */
export function runInChild(body: string, options: { env: Record<string, string>; timeout: number }): unknown {
  const dir = mkdtempSync(join(tmpdir(), "fp-fifo-child-"));
  try {
    const script = join(dir, "probe.ts");
    writeFileSync(script, `const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\n`);
    const child = spawnSync("bun", [script], {
      env: { ...process.env, FAILPROOFAI_TELEMETRY_DISABLED: "1", ...options.env },
      encoding: "utf8",
      timeout: options.timeout,
    });
    if (child.signal !== null) throw new Error(`the reader blocked (child killed by ${child.signal})`);
    if (child.status !== 0) throw new Error(child.stderr);
    return JSON.parse(child.stdout.trim().split("\n").pop() as string);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
