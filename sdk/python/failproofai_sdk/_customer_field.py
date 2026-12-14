"""Which of the caller's own event fields names their customer.

Cloud reads `account_id`, then `customer_id`, from every event. An agent that
already carries its customer under a name of its own (`tenant_id`,
`org.id`, ...) says so once::

    failproofai_sdk.configure(customer_field="tenant_id")

or with `FAILPROOFAI_CUSTOMER_FIELD=tenant_id`, and every event whose own
fields hold a value there also carries it as `customer_id`. A dotted name
reaches into a nested field (`meta.tenant.id`). The field itself stays on the
event as it was.

An event that already names a customer (`customer_id` or `account_id`) keeps
it; the configured field comes next, then `session(customer_id=...)`.
The field is looked up in the complete event, named fields such as `input`
included, not only the extras.
"""

import math
import os

ENV_VAR = "FAILPROOFAI_CUSTOMER_FIELD"
MAX_CHARS = 128

_field: "tuple[str, ...] | None" = None


def _parse(name: str, source: str) -> "tuple[str, ...]":
    parts = tuple(p.strip() for p in name.strip().split("."))
    if not parts or any(not p for p in parts):
        raise ValueError(f"customer field must be a field name, or dotted names (got {name!r} from {source})")
    return parts


def set_customer_field(name: "str | None") -> None:
    """Set (or, with None, clear) the field. Raises ValueError on a bad name."""
    global _field
    if name is None:
        _field = None
        return
    if not isinstance(name, str):
        raise ValueError(f"customer_field must be a string (got {type(name).__name__})")
    _field = _parse(name, "configure(customer_field=...)")


def validate(name: "str | None") -> None:
    """The checks `set_customer_field` makes, without applying anything."""
    if name is None:
        return
    if not isinstance(name, str):
        raise ValueError(f"customer_field must be a string (got {type(name).__name__})")
    _parse(name, "configure(customer_field=...)")


def _active() -> "tuple[str, ...] | None":
    if _field is not None:
        return _field
    raw = os.environ.get(ENV_VAR, "").strip()
    if not raw:
        return None
    try:
        return _parse(raw, ENV_VAR)
    except ValueError:
        return None  # a malformed variable maps nothing rather than failing every event


def customer_from(fields: dict) -> "str | None":
    """The customer the configured field names in `fields`, or None."""
    path = _active()
    if path is None:
        return None
    value = fields
    for part in path:
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        value = str(value)
    elif isinstance(value, float):
        if not math.isfinite(value):
            return None
        value = str(int(value)) if value.is_integer() else repr(value)
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not value or len(value) > MAX_CHARS:
        return None
    return value


def stamp(entry: dict, session_customer: "str | None") -> None:
    """Write `customer_id` on a built event that names no customer of its own:
    the configured field, looked up in the complete event, else the session's."""
    if "customer_id" in entry or "account_id" in entry:
        return
    customer = customer_from(entry)
    if customer is None:
        customer = session_customer
    if customer is not None:
        entry["customer_id"] = customer
