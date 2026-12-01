// @vitest-environment node
/**
 * The dashboard's install action when the policy pack cannot be installed.
 *
 * `installHooks` throws after writing the hooks. The action RETURNS the reason
 * instead of re-throwing it: a production build replaces a thrown server-action
 * message with a generic one, and the panel needs this one to say what to fix.
 */
import { describe, it, expect, vi } from "vitest";
import { CliError } from "@/src/cli-error";

vi.mock("@/src/hooks/manager", () => ({
  installHooks: vi.fn(async () => {
    throw new CliError("The policy pack was not installed, so the policies above are not enforced.");
  }),
  removeHooks: vi.fn(async () => undefined),
}));
vi.mock("@/src/hooks/hooks-config", () => ({
  // Isolation: unmocked this reads the real ~/.failproofai.
  readHooksConfig: vi.fn(() => ({ enabledPolicies: ["block-sudo"] })),
}));
vi.mock("@/src/hooks/integrations", () => ({ detectInstalledClis: vi.fn(() => ["claude"]) }));

import { installHooksWebAction } from "@/app/actions/install-hooks-web";
import { installHooks } from "@/src/hooks/manager";

describe("installHooksWebAction", () => {
  it("returns the reason when the pack was not installed, rather than reporting success", async () => {
    await expect(installHooksWebAction("user", ["claude"])).resolves.toEqual({
      error: "The policy pack was not installed, so the policies above are not enforced.",
    });
  });

  it("returns no error when the install succeeds", async () => {
    vi.mocked(installHooks).mockResolvedValueOnce(undefined);
    await expect(installHooksWebAction("user", ["claude"])).resolves.toEqual({});
  });

  it("still throws anything that is not an install failure", async () => {
    vi.mocked(installHooks).mockRejectedValueOnce(new Error("disk full"));
    await expect(installHooksWebAction("user", ["claude"])).rejects.toThrow("disk full");
  });
});
