"""Customers in the CLI: `fp customers`, and `--customer` on sessions and evals.

The server maps every session to the org's own customer (a payload field such as
`customer`). These pin what reaches the wire and what comes back: the filter is a
CSV `customer` (`__none__` included), each session and evaluation keeps its
`customer`, and `fp customers` reads `/api/customers`.
"""

from __future__ import annotations

import json

import httpx
import respx

from fp_cli.app import app
from fp_cli.models import Evaluation, Session

BASE = "https://dash.test"


def test_session_and_evaluation_keep_their_customer():
    s = Session.from_dict({"session_id": "s", "agent_id": "a", "environment": "e", "customer": {"id": "66843", "name": "Acme"}})
    assert s.customer == {"id": "66843", "name": "Acme"}
    assert Session.from_dict({"session_id": "s", "agent_id": "a", "environment": "e"}).customer is None
    e = Evaluation.from_dict({"id": "1", "session_id": "s", "agent_id": "a", "environment": "e", "status": "done", "customer": None})
    assert e.customer is None


@respx.mock
def test_sessions_customer_filter_reaches_the_wire(logged_in, runner):
    route = respx.get(f"{BASE}/api/sessions").mock(
        return_value=httpx.Response(200, json={"sessions": [
            {"session_id": "s1", "agent_id": "a", "environment": "prod", "customer": {"id": "66843", "name": "Acme"}},
        ], "next_cursor": None})
    )
    result = runner.invoke(app, ["--json", "sessions", "--customer", "66843", "--customer", "__none__"])
    assert result.exit_code == 0, result.output
    assert dict(route.calls.last.request.url.params)["customer"] == "66843,__none__"
    assert json.loads(result.stdout)["sessions"][0]["customer"] == {"id": "66843", "name": "Acme"}


@respx.mock
def test_sessions_without_the_flag_send_no_customer(logged_in, runner):
    route = respx.get(f"{BASE}/api/sessions").mock(return_value=httpx.Response(200, json={"sessions": [], "next_cursor": None}))
    result = runner.invoke(app, ["--json", "sessions"])
    assert result.exit_code == 0, result.output
    assert "customer" not in dict(route.calls.last.request.url.params)


@respx.mock
def test_evals_customer_filter_in_both_modes(logged_in, runner):
    listed = respx.get(f"{BASE}/api/evaluations").mock(return_value=httpx.Response(200, json={"evaluations": [], "next_cursor": None}))
    agg = respx.get(f"{BASE}/api/evaluations/aggregate").mock(return_value=httpx.Response(200, json={"total": 0}))
    assert runner.invoke(app, ["--json", "evals", "--customer", "66843"]).exit_code == 0
    assert dict(listed.calls.last.request.url.params)["customer"] == "66843"
    assert runner.invoke(app, ["--json", "evals", "--aggregate", "--customer", "66843"]).exit_code == 0
    assert dict(agg.calls.last.request.url.params)["customer"] == "66843"


@respx.mock
def test_customers_lists_customers_with_the_window_and_search(logged_in, runner):
    body = {
        "customers": [{"id": "66843", "name": "Acme", "sessions": 4, "errored_sessions": 2, "open_issues": 1,
                      "first_seen": "2026-12-01T00:00:00Z", "last_seen": "2026-12-10T00:00:00Z"}],
        "totals": {"customers": 1, "sessions": 10, "sessions_with_customer": 4, "sessions_without_customer": 6},
        "from": "x", "to": "y",
    }
    route = respx.get(f"{BASE}/api/customers").mock(return_value=httpx.Response(200, json=body))
    result = runner.invoke(app, ["customers", "--search", "acme", "--sort", "sessions", "--env", "prod,staging", "--since", "7d"])
    assert result.exit_code == 0, result.output
    params = dict(route.calls.last.request.url.params)
    assert params["q"] == "acme" and params["sort"] == "sessions" and params["environment"] == "prod,staging"
    assert "from" in params
    assert "Acme · 66843" in result.output
    assert "6 named none" in result.output
    # The shared list panel, like fp sessions: a rounded box titled by the command, and the
    # summary as a footer line.
    assert "╭─ customers · 1 · busiest first" in result.output
    assert "1 shown" in result.output and "4 of 10 sessions named a customer" in result.output

    result = runner.invoke(app, ["--json", "customers"])
    assert json.loads(result.stdout) == body


def test_customers_refuses_an_unknown_sort(logged_in, runner):
    result = runner.invoke(app, ["customers", "--sort", "alphabetical"])
    assert result.exit_code == 2


@respx.mock
def test_customers_show_encodes_the_id_and_status_reads_coverage(logged_in, runner):
    one = respx.get(f"{BASE}/api/customers/a%2Fb").mock(return_value=httpx.Response(200, json={
        "id": "a/b", "name": None, "sessions": 1, "errored_sessions": 0, "open_issues": 0,
        "first_seen": None, "last_seen": None, "served_by": [{"agent_id": "faa", "environment": "prod", "sessions": 1}],
    }))
    result = runner.invoke(app, ["customers", "show", "a/b"])
    assert result.exit_code == 0, result.output
    assert one.called
    assert "faa" in result.output

    respx.get(f"{BASE}/api/customers/status").mock(return_value=httpx.Response(200, json={
        "keys": ["customer_id"], "default_keys": ["customer_id", "tenant_id", "account_id"], "has_customers": True,
        "last_7_days": {"sessions": 10, "sessions_with_customer": 4, "customers": 2},
        "named_customers": 1, "backfill": {"state": "running", "progress": 0.5},
    }))
    result = runner.invoke(app, ["customers", "status"])
    assert result.exit_code == 0, result.output
    assert "4 of 10 sessions" in result.output
    assert "running · 50%" in result.output


def test_customers_show_refuses_an_id_the_server_routes_elsewhere(logged_in, runner):
    # GET /api/customers/status is the coverage report, not customer "status".
    for reserved in ("status", "directory", "backfill"):
        route = respx.get(f"{BASE}/api/customers/{reserved}").mock(return_value=httpx.Response(200, json={}))
        result = runner.invoke(app, ["customers", "show", reserved])
        assert result.exit_code == 2, result.output
        assert "is an API route, not a customer" in result.output
        assert not route.called
