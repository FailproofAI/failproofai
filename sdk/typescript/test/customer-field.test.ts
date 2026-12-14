import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CUSTOMER_FIELD_ENV, setCustomerField } from "../src/customerField.js";
import { configure } from "../src/index.js";
import { session } from "../src/scopes.js";
import { runtime } from "../src/runtime.js";
import { flushed, useSpool } from "./helpers.js";
import type { Spool } from "./helpers.js";

let spool: Spool;

beforeEach(() => {
  spool = useSpool();
  delete process.env[CUSTOMER_FIELD_ENV];
  setCustomerField(null);
});
afterEach(async () => {
  setCustomerField(null);
  delete process.env[CUSTOMER_FIELD_ENV];
  await spool.cleanup();
});

const use = (id: string, fields: Record<string, unknown> = {}) =>
  runtime.event.toolUse({ sessionId: "s", agentId: "bot", toolName: "t", toolCallId: id, ...(fields as { input?: Record<string, unknown> }) });

describe("configure({ customerField })", () => {
  it("copies the caller's own field into customer_id and leaves the field", async () => {
    setCustomerField("tenant_id");
    use("a", { tenant_id: "acme" });
    const [e] = await flushed(spool);
    expect(e?.tenant_id).toBe("acme");
    expect(e?.customer_id).toBe("acme");
  });

  it("reaches a nested field by a dotted name, and reads a number as its digits", async () => {
    setCustomerField("meta.tenant.id");
    use("a", { meta: { tenant: { id: 66843 } } });
    use("b", { meta: { tenant: "x" } });
    const events = await flushed(spool);
    expect(events.map((e) => e.customer_id)).toEqual(["66843", undefined]);
  });

  it("lets an event that names its own customer keep it", async () => {
    setCustomerField("tenant_id");
    use("a", { tenant_id: "acme", account_id: "own" });
    use("b", { tenant_id: "acme", customer_id: "own" });
    const events = await flushed(spool);
    expect(events.map((e) => [e.account_id, e.customer_id])).toEqual([["own", undefined], [undefined, "own"]]);
  });

  it("reaches into named fields such as input, before the session's customer", async () => {
    // Review of #1159 (F2): the lookup saw only the extras, so `input.tenant.id`
    // found nothing and the session's customer won.
    setCustomerField("input.tenant.id");
    await session({ sessionId: "s", customerId: "fallback" }, () => {
      use("a", { input: { tenant: { id: "acme" } } });
      use("b", { input: { tenant: { id: "acme" } }, account_id: "own" });
      use("c", { input: { other: 1 } });
    });
    const events = await flushed(spool);
    expect(events.map((e) => [e.customer_id, e.account_id])).toEqual([["acme", undefined], [undefined, "own"], ["fallback", undefined]]);
  });

  it("comes before the session's customer", async () => {
    setCustomerField("tenant_id");
    await session({ sessionId: "s", customerId: "from-session" }, () => {
      use("a", { tenant_id: "acme" });
      use("b");
    });
    const events = await flushed(spool);
    expect(events.map((e) => e.customer_id)).toEqual(["acme", "from-session"]);
  });

  it("skips values that name no customer", async () => {
    setCustomerField("tenant_id");
    for (const [i, v] of ["", "  ", null, true, { x: 1 }, [1], Number.NaN, "x".repeat(129)].entries()) {
      use(`v${i}`, { tenant_id: v });
    }
    const events = await flushed(spool);
    expect(events.every((e) => e.customer_id === undefined)).toBe(true);
  });

  it("is set by the environment variable too, and a malformed one maps nothing", async () => {
    process.env[CUSTOMER_FIELD_ENV] = "org.id";
    use("a", { org: { id: "globex" } });
    process.env[CUSTOMER_FIELD_ENV] = "bad..name";
    use("b", { org: { id: "globex" } });
    const events = await flushed(spool);
    expect(events.map((e) => e.customer_id)).toEqual(["globex", undefined]);
  });

  it("refuses a bad name in configure and changes nothing", async () => {
    configure({ baseDir: spool.dir, customerField: "tenant_id" });
    for (const bad of ["", "a..b", ".a"]) {
      expect(() => configure({ baseDir: spool.dir, customerField: bad, environment: "prod" })).toThrow("customer field");
    }
    use("a", { tenant_id: "acme" });
    const [e] = await flushed(spool);
    expect(e?.customer_id).toBe("acme");
    expect(e?.environment).not.toBe("prod");
  });
});
