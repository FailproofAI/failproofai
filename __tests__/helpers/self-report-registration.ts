/**
 * Test helper: a temp HOME in which every agent's `failproofai_local` entry is
 * failproofai's own, as `self-report sync` writes it. The hook early-allows the
 * report tool only while that is so (`selfReportRegistrationOwned`), so a test
 * of the early allow needs a HOME like this one. Never the developer's real
 * agent configs: HOME and every agent-home override point into `home`.
 */
import { resolve } from "node:path";
import { vi } from "vitest";
import { syncSelfReportMcp } from "../../src/hooks/self-report-install";

export const AGENT_HOME_ENV = [
  "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "PI_CODING_AGENT_DIR", "HERMES_HOME",
  "OPENCLAW_STATE_DIR", "OPENCLAW_HOME", "OPENCLAW_CONFIG_PATH", "GOOSE_PATH_ROOT", "XDG_CONFIG_HOME",
];

/** Point HOME (and each agent's own home override) at `home`. Undo with `vi.unstubAllEnvs()`. */
export function isolateAgentHome(home: string): void {
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  for (const k of AGENT_HOME_ENV) vi.stubEnv(k, "");
}

/**
 * The stdio command the registrations name: this checkout's own CLI entry
 * point, which the report exemption requires (never run by these tests).
 */
export const REGISTERED_CLI = resolve(__dirname, "..", "..", "bin", "fail" + "proofai.mjs");

/** Write failproofai's own `failproofai_local` entry for every agent under the isolated HOME. */
export async function registerOwnSelfReportServer(): Promise<void> {
  await syncSelfReportMcp({
    quiet: true,
    binaryPath: REGISTERED_CLI,
    deps: {
      daemonLive: async () => false,
      hooksInstalled: () => true,
      hookRecords: () => true,
      settings: { enabled: true, port: 4319 },
      httpAgents: [],
    },
  });
}
