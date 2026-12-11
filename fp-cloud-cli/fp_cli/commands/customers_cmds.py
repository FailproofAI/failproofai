"""customers — the org's OWN customers, as its sessions name them.

Many teams run one fleet of agents for many customers of their own and put the
customer in each event (`account_id`, `customer_id`, or a field the org picks in
settings > customer accounts). FailproofAI Cloud maps every session to that
customer; these commands read the map. Filter sessions and evaluations by one
with `fp sessions --account <id>` and `fp evals --account <id>`.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import typer

from .. import client as api
from .. import dates, output
from .._context import GLOBALS_EPILOG, AppState, collect_multi, require_auth, resolve_dates, validate_choice, validate_limit


def _label(a: Dict[str, Any]) -> str:
    name = a.get("name")
    return f"{name} · {a.get('id', '')}" if name else str(a.get("id", ""))


def customers(
    ctx: typer.Context,
    since: Optional[str] = typer.Option(None, "--since", help=f"Relative window from now: {', '.join(dates.SINCE_CHOICES)}. Omitted: the last 30 days."),
    ts_from: Optional[str] = typer.Option(None, "--from", help="Custom-range start, ISO-8601 UTC. Overrides --since."),
    ts_to: Optional[str] = typer.Option(None, "--to", help="Custom-range end, ISO-8601 UTC. Overrides --since."),
    search: Optional[str] = typer.Option(None, "--search", help="Match a customer id or the name you gave it."),
    sort: str = typer.Option("recent", "--sort", help="`recent` (last seen first) or `sessions` (busiest first)."),
    limit: int = typer.Option(100, "--limit", "-n", help="Max customers (at most 1000)."),
    environment: Optional[List[str]] = typer.Option(None, "--env", help="Only sessions in these environments (repeat or comma-separate)."),
    agent_id: Optional[List[str]] = typer.Option(None, "--agent-id", help="Only sessions of these agents (repeat or comma-separate)."),
) -> None:
    """List your **customers**: who your agents served, and who had trouble.

    One row per customer account active in the window: its sessions, the sessions that
    ended with an error, its open issues, and when it was last seen. The footer says how
    many sessions named no customer at all.

    Needs `events:read` or `evaluations:read`. With `--json`: `{"accounts": [...], "totals":
    {...}, "from", "to"}` — each account `{id, name, sessions, errored_sessions,
    open_issues, first_seen, last_seen}`.

    Examples:

    * `fp customers --sort sessions` — your busiest customers this month
    * `fp customers --search acme` — find a customer by name or id
    * `fp sessions --account 66843` — that customer's sessions
    """
    if ctx.invoked_subcommand:
        return
    state: AppState = ctx.obj
    cctx = require_auth(state)
    validate_choice(sort, ("recent", "sessions"), flag="--sort")
    validate_limit(limit)
    frm, to = resolve_dates(since, ts_from, ts_to)
    data = api.list_customer_accounts(
        cctx,
        ts_from=frm,
        ts_to=to,
        q=search,
        sort=sort,
        limit=limit,
        environment=collect_multi(environment),
        agent_id=collect_multi(agent_id),
    )
    if state.json:
        output.emit_json(data)
        return
    rows = [
        [_label(a), a.get("sessions", 0), a.get("errored_sessions", 0), a.get("open_issues", 0), a.get("last_seen") or ""]
        for a in data.get("accounts", [])
    ]
    output.print_table(
        ["customer", "sessions", "with errors", "open issues", "last seen"],
        rows,
        title=f"Customers ({len(rows)})",
    )
    t = data.get("totals") or {}
    if t:
        typer.echo(
            f"{t.get('sessions_with_account', 0)} of {t.get('sessions', 0)} sessions named a customer; "
            f"{t.get('sessions_without_account', 0)} named none (`fp sessions --account __none__`)."
        )


#: Literal routes under /api/accounts/ that win over /api/accounts/{id} on the
#: server: `show status` would print the coverage report as a customer.
RESERVED_IDS = frozenset({"status", "directory", "backfill"})


def customers_show(
    ctx: typer.Context,
    account_id: str = typer.Argument(..., help="The customer account id."),
    since: Optional[str] = typer.Option(None, "--since", help=f"Relative window from now: {', '.join(dates.SINCE_CHOICES)}. Omitted: the last 30 days."),
    ts_from: Optional[str] = typer.Option(None, "--from", help="Custom-range start, ISO-8601 UTC. Overrides --since."),
    ts_to: Optional[str] = typer.Option(None, "--to", help="Custom-range end, ISO-8601 UTC. Overrides --since."),
) -> None:
    """Show one customer: its sessions, errors, open issues, and the agents that served it."""
    if account_id in RESERVED_IDS:
        raise typer.BadParameter(
            f"'{account_id}' is an API route, not a customer: it cannot be shown by id. "
            f"Find it with `fp customers --search {account_id}`.",
            param_hint="ACCOUNT_ID",
        )
    state: AppState = ctx.obj
    cctx = require_auth(state)
    frm, to = resolve_dates(since, ts_from, ts_to)
    data = api.get_customer_account(cctx, account_id, ts_from=frm, ts_to=to)
    if state.json:
        output.emit_json(data)
        return
    output.print_table(
        ["field", "value"],
        [
            ["customer", _label(data)],
            ["sessions", data.get("sessions", 0)],
            ["with errors", data.get("errored_sessions", 0)],
            ["open issues", data.get("open_issues", 0)],
            ["first seen", data.get("first_seen") or ""],
            ["last seen", data.get("last_seen") or ""],
        ],
        title="Customer",
    )
    served = data.get("served_by") or []
    if served:
        output.print_table(
            ["agent", "environment", "sessions"],
            [[s.get("agent_id", ""), s.get("environment", ""), s.get("sessions", 0)] for s in served],
            title="Served by",
        )


def customers_status(ctx: typer.Context) -> None:
    """Which payload keys name a customer, how many recent sessions named one, and the history re-read."""
    state: AppState = ctx.obj
    cctx = require_auth(state)
    data = api.customer_accounts_status(cctx)
    if state.json:
        output.emit_json(data)
        return
    last = data.get("last_7_days") or {}
    backfill = data.get("backfill") or {}
    output.print_table(
        ["field", "value"],
        [
            ["payload keys", ", ".join(data.get("keys") or []) or "(none: not reading customers)"],
            ["last 7 days", f"{last.get('sessions_with_account', 0)} of {last.get('sessions', 0)} sessions named one of {last.get('accounts', 0)} customers"],
            ["named customers", data.get("named_accounts", 0)],
            ["history re-read", backfill.get("state", "never") + (f" ({round(100 * float(backfill.get('progress') or 0))}%)" if backfill else "")],
        ],
        title="Customer accounts",
    )


def register(app: typer.Typer) -> None:
    group = typer.Typer(invoke_without_command=True, rich_markup_mode="markdown", context_settings={"help_option_names": ["-h", "--help"]})
    group.callback(epilog=GLOBALS_EPILOG)(customers)
    group.command("show", epilog=GLOBALS_EPILOG)(customers_show)
    group.command("status", epilog=GLOBALS_EPILOG)(customers_status)
    app.add_typer(group, name="customers")
