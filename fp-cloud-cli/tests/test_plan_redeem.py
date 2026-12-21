"""`fp plan redeem CODE`: a coupon code's dollars onto the org's balance.

The route is the one the dashboard's usage page calls (`POST /api/billing/code/redeem`,
body `{"code"}`), so these pin the request the CLI sends, what it prints for a paid and a
Free org, and the refusals a person can meet. Coupons replaced the campaign offers that
`fp plan claim` claimed, so the claim command's 410 now points here.
"""

from __future__ import annotations

import json

import httpx
import pytest
import respx

from fp_cli import client as api
from fp_cli.app import app

BASE = "https://dash.test"
REDEEMED = {"code": "PLUMCAKE", "credited_usd": 100.0, "balance_usd": 100.0}
PAID = {"enabled": True, "balance_usd": 100.0, "subscription": {"tier": "team", "status": "active"}}
FREE = {"enabled": True, "balance_usd": 100.0, "subscription": None}


def _redeem(mock, status=200, body=REDEEMED):
    return mock.post(f"{BASE}/api/billing/code/redeem").respond(status, json=body)


def test_json_sends_the_code_and_returns_the_response_unchanged(logged_in, runner):
    with respx.mock as mock:
        route = _redeem(mock)
        result = runner.invoke(app, ["--json", "plan", "redeem", "  PLUMCAKE "])
        # Under --json nothing but the redeem is sent: the plan read is for the human view.
        assert len(mock.calls) == 1
    assert result.exit_code == 0, result.output
    assert json.loads(route.calls[0].request.content) == {"code": "PLUMCAKE"}
    assert json.loads(result.stdout) == REDEEMED


def test_paid_org_is_told_the_balance_pays_its_next_bills(logged_in, runner):
    with respx.mock as mock:
        _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(200, json=PAID)
        result = runner.invoke(app, ["plan", "redeem", "PLUMCAKE"])
    assert result.exit_code == 0, result.output
    out = result.stdout
    assert "CODE REDEEMED" in out
    assert "$100.00" in out
    assert "team" in out
    assert "starting with the next one" in out
    assert "upgrade" not in out


def test_free_org_is_sent_to_its_upgrade_page(logged_in, runner):
    with respx.mock as mock:
        route = _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(200, json=FREE)
        result = runner.invoke(app, ["--org", "acme", "plan", "redeem", "PLUMCAKE"])
    assert result.exit_code == 0, result.output
    assert route.calls[0].request.headers["x-agenteye-org"] == "acme"
    out = result.stdout
    assert "free" in out
    assert "on Free" in out
    assert f"{BASE}/acme/upgrade" in out


def test_a_failed_plan_read_does_not_turn_a_used_code_into_an_error(logged_in, runner):
    with respx.mock as mock:
        _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(502, json={"error": "billing_unavailable"})
        result = runner.invoke(app, ["plan", "redeem", "PLUMCAKE"])
    assert result.exit_code == 0, result.output
    assert "CODE REDEEMED" in result.stdout
    assert "plan bills" in result.stdout


@pytest.mark.parametrize("json_mode", [False, True])
def test_an_api_key_is_refused_before_any_request(logged_in, runner, json_mode):
    with respx.mock as mock:
        result = runner.invoke(app, ["--api-key", "key", *(["--json"] if json_mode else []),
                                     "plan", "redeem", "PLUMCAKE"])
        assert not mock.calls
    assert result.exit_code == 2
    assert "`fp plan redeem` needs a signed-in session: run `fp login`" in result.output


def test_an_empty_code_is_refused_before_any_request(logged_in, runner):
    with respx.mock as mock:
        result = runner.invoke(app, ["plan", "redeem", "   "])
        assert not mock.calls
    assert result.exit_code == 2
    assert "Code cannot be empty" in result.output


@pytest.mark.parametrize("status,body,expected", [
    (409, {"error": "code_unknown", "message": "that code is not valid"},
     "that code is not valid (code_unknown)"),
    (409, {"error": "code_already_used", "message": "this organization has already used that code"},
     "this organization has already used that code (code_already_used)"),
    (409, {"error": "open_bill", "message": "pay this month's open bill first: a code's dollars pay the bills after it"},
     "pay this month's open bill first"),
    (429, {"error": "too_many_tries", "message": "too many codes tried; wait a few minutes and try again"},
     "too many codes tried"),
    (501, {"error": "billing_not_configured", "message": "self-serve billing is not enabled on this deployment"},
     "self-serve billing is not enabled on this deployment (billing_not_configured)"),
])
def test_a_refusal_says_why_in_words(logged_in, runner, status, body, expected):
    with respx.mock as mock:
        _redeem(mock, status, body)
        result = runner.invoke(app, ["--json", "plan", "redeem", "PLUMCAKE"])
    assert result.exit_code == 1
    assert expected in result.output


def test_a_cloud_without_the_route_says_so(logged_in, runner):
    with respx.mock as mock:
        mock.post(f"{BASE}/api/billing/code/redeem").respond(
            404, text="<html>404</html>", headers={"content-type": "text/html"})
        result = runner.invoke(app, ["--json", "plan", "redeem", "PLUMCAKE"])
    assert result.exit_code == 6
    assert "not available on this FailproofAI Cloud yet" in result.output


def test_claim_points_a_coupon_code_at_redeem(logged_in, runner):
    retired = {
        "error": "offers_retired",
        "message": "Campaign offers were replaced by coupons and unlocks. Open Usage in the dashboard to see and claim them.",
    }
    with respx.mock as mock:
        mock.post(f"{BASE}/api/offers/claim").respond(410, json=retired)
        result = runner.invoke(app, ["--json", "plan", "claim", "PLUMCAKE"])
    assert result.exit_code == 1
    assert "Campaign offers were replaced by coupons" in result.output
    assert "offers_retired" in result.output
    assert "fp plan redeem <code>" in result.output


@pytest.mark.parametrize("body,expected", [
    # A sentence in `error` is left as it is, message or not.
    ({"error": "setting not found"}, "setting not found"),
    ({"error": "Session expired", "message": "sign in again"}, "Session expired"),
    # A bare code with no sentence beside it stays the code.
    ({"error": "offers_retired"}, "offers_retired"),
    # A one-word error is not read as a code.
    ({"error": "forbidden", "message": "no access"}, "forbidden"),
    ({"error": "code_unknown", "message": "that code is not valid"}, "that code is not valid (code_unknown)"),
    ({"message": "only a message"}, "only a message"),
])
def test_extract_error_shows_the_sentence_beside_a_machine_code(body, expected):
    assert api._extract_error(httpx.Response(409, json=body)) == expected
