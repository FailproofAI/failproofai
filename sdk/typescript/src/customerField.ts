/**
 * Which of the caller's own event fields names their customer.
 *
 * Cloud reads `account_id`, then `customer_id`, from every event. An agent that
 * already carries its customer under a name of its own (`tenantId`,
 * `org.id`, ...) says so once:
 *
 * ```ts
 * configure({ customerField: "tenant_id" });
 * ```
 *
 * or with `FAILPROOFAI_CUSTOMER_FIELD=tenant_id`, and every event whose own
 * fields hold a value there also carries it as `customer_id`. A dotted name
 * reaches into a nested field (`meta.tenant.id`). The field itself stays on
 * the event as it was.
 *
 * An event that already names a customer (`customer_id` or `account_id`) keeps
 * it; the configured field comes next, then `session({ customerId })`.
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
 * The customer an event is for, from its whole payload (the named fields and the
 * extras): its own `account_id` / `customer_id` when it carries either key (a
 * number as its digits; null names none), else the configured customer field,
 * else the session's. One rule for the event itself (`stampCustomer`) and for
 * the closing events an open run gets at exit.
 */
export function customerFor(payload: Record<string, unknown>): string | null {
  if ("account_id" in payload || "customer_id" in payload) {
    return idOf(payload.account_id) ?? idOf(payload.customer_id);
  }
  return customerFrom(payload) ?? context.accountId();
}

function idOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Write `customer_id` on a built event that names no customer of its own, read
 * against the COMPLETE payload, so a configured path like `input.tenant.id`
 * reaches the named fields too, not only the extras.
 */
export function stampCustomer(event: Record<string, unknown>): void {
  if ("account_id" in event || "customer_id" in event) return;
  const customer = customerFrom(event) ?? context.accountId();
  if (customer !== null) event.customer_id = customer;
}
