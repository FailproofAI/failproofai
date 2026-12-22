/**
 * Which of the caller's own event fields names their customer.
 *
 * Cloud reads `customer` first, then the event's own `customer_id`,
 * `tenant_id` and `account_id`. `customer` is the field this SDK writes for a
 * customer YOU configured, so what you configured always wins over whatever
 * else the event carries. An agent whose events name their customer under a
 * field of their own (`user_id`, `org.id`, ...) says so once:
 *
 * ```ts
 * configure({ customerField: "user_id" });
 * ```
 *
 * or with `FAILPROOFAI_CUSTOMER_FIELD=user_id`, and every event whose own
 * fields hold a value there also carries it as `customer`. A dotted name
 * reaches into a nested field (`meta.tenant.id`). The field itself stays on
 * the event as it was, and so do the event's own `customer_id`, `tenant_id`
 * and `account_id`.
 *
 * The order, on each event: a `customer` the call passes itself; else the
 * configured field; else `session({ customer })`.
 *
 * Held in the process-wide settings (./shared.ts), like the environment, so
 * two copies of the SDK in one process agree.
 */

import * as context from "./context.js";
import { shared } from "./shared.js";

export const CUSTOMER_FIELD_ENV = "FAILPROOFAI_CUSTOMER_FIELD";
const MAX_CHARS = 128;

function parse(name: string, source: string): string[] {
  const parts = name.trim().split(".").map((p) => p.trim());
  if (parts.length === 0 || parts.some((p) => p === "")) {
    throw new Error(
      `customer field must be a field name, or dotted names (got ${JSON.stringify(name)} from ${source})`,
    );
  }
  return parts;
}

/** The checks `setCustomerField` makes, without applying anything. */
export function validateCustomerField(name: unknown): void {
  if (name === undefined || name === null) return;
  if (typeof name !== "string") throw new Error(`customerField must be a string (got ${typeof name})`);
  parse(name, "configure({ customerField })");
}

/** Set (or, with null/undefined, clear) the field. Throws on a bad name. */
export function setCustomerField(name: string | null | undefined): void {
  validateCustomerField(name);
  shared().customerField = name === undefined || name === null ? null : parse(name, "configure({ customerField })");
}

function active(): string[] | null {
  const set = shared().customerField;
  if (set) return set;
  const raw = (typeof process !== "undefined" ? process.env?.[CUSTOMER_FIELD_ENV] : undefined)?.trim();
  if (!raw) return null;
  try {
    return parse(raw, CUSTOMER_FIELD_ENV);
  } catch {
    return null; // a malformed variable maps nothing rather than failing every event
  }
}

/** The customer the configured field names in `fields`, or null. */
export function customerFrom(fields: Record<string, unknown>): string | null {
  const path = active();
  if (path === null) return null;
  let value: unknown = fields;
  for (const part of path) {
    if (value === null || typeof value !== "object" || Array.isArray(value) || !(part in (value))) return null;
    value = (value as Record<string, unknown>)[part];
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    value = String(value);
  }
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (id === "" || [...id].length > MAX_CHARS) return null;
  return id;
}

/**
 * The customer this SDK writes as `customer` for an event, from its whole
 * payload (the named fields and the extras): a `customer` the call passed
 * itself (a number as its digits; null names none), else the configured
 * customer field, else the session's. One rule for the event itself
 * (`stampCustomer`) and for the closing events an open run gets at exit.
 */
export function customerFor(payload: Record<string, unknown>): string | null {
  if ("customer" in payload) return idOf(payload.customer);
  return customerFrom(payload) ?? context.accountId();
}

function idOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Write `customer` on a built event, read against the COMPLETE payload, so a
 * configured path like `input.tenant.id` reaches the named fields too, not only
 * the extras. A `customer` the call passed itself is kept; the event's own
 * `customer_id` / `tenant_id` / `account_id` are left as they are, since Cloud
 * reads `customer` before them.
 */
export function stampCustomer(event: Record<string, unknown>): void {
  if ("customer" in event) return;
  const customer = customerFrom(event) ?? context.accountId();
  if (customer !== null) event.customer = customer;
}
