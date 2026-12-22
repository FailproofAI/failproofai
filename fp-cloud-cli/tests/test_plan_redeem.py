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
from fp_cli.commands import _write
from fp_cli.errors import NotFoundError

BASE = "https://dash.test"
CHECKED = {"code": "PLUMCAKE", "words": "$100 off your bills", "balance_usd": 100.0}
REDEEMED = {"code": "PLUMCAKE", "credited_usd": 100.0, "balance_usd": 100.0}
PAID = {"enabled": True, "balance_usd": 99.0, "subscription": {"tier": "team", "status": "active"}}
FREE = {"enabled": True, "balance_usd": 0.0, "subscription": None}
QUESTION = "Do you want to continue? [y/N]"


@pytest.fixture
def terminal(monkeypatch):
    """Answer as an interactive terminal would: the CliRunner's stdin is never a TTY, so the
    question is otherwise skipped. `--yes` and `--json` still skip it, as they do for real."""
    monkeypatch.setattr(_write, "should_prompt", lambda state, yes: not (yes or state.json))


def _check(mock, status=200, body=CHECKED):
    return mock.post(f"{BASE}/api/billing/code/check").respond(status, json=body)


def _redeem(mock, status=200, body=REDEEMED):
    return mock.post(f"{BASE}/api/billing/code/redeem").respond(status, json=body)


def test_json_sends_the_code_and_returns_the_response_unchanged(logged_in, runner):
    with respx.mock as mock:
        route = _redeem(mock)
        result = runner.invoke(app, ["--json", "plan", "redeem", "  PLUMCAKE "])
        # Under --json nothing but the redeem is sent: the check, the plan read and the
        # summary are for a person, and a script has already decided.
        assert len(mock.calls) == 1
    assert result.exit_code == 0, result.output
    assert json.loads(route.calls[0].request.content) == {"code": "PLUMCAKE"}
    assert json.loads(result.stdout) == REDEEMED


def test_the_summary_comes_first_and_names_what_will_happen(logged_in, runner):
    with respx.mock as mock:
        check = _check(mock)
        _redeem(mock, body={**REDEEMED, "balance_usd": 199.0})
        mock.get(f"{BASE}/api/billing").respond(200, json=PAID)
        result = runner.invoke(app, ["--org", "acme", "plan", "redeem", " PLUMCAKE "])
        order = [call.request.url.path for call in mock.calls]
    assert result.exit_code == 0, result.output
    assert order == ["/api/billing/code/check", "/api/billing", "/api/billing/code/redeem"]
    assert json.loads(check.calls[0].request.content) == {"code": "PLUMCAKE"}
    out = result.stdout
    summary, _, after = out.partition("CODE REDEEMED")
    assert "Checking code PLUMCAKE... Done" in summary
    assert "The following code will be redeemed:" in summary
    assert "$100 off your bills" in summary
    assert "acme" in summary and "team" in summary
    assert "$99.00 → $199.00" in summary
    # The sentence names the balance the org ends with, the $99 already there included,
    # not the $100 the code adds.
    assert "After this operation, acme's balance will be $199.00." in " ".join(summary.split())
    assert "$100.00 will be on" not in summary
    assert "starting with the next one" in summary
    assert "cannot be undone" in summary
    assert "$199.00" in after


def test_free_org_is_told_the_balance_waits_and_sent_to_its_upgrade_page(logged_in, runner):
    with respx.mock as mock:
        _check(mock)
        route = _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(200, json=FREE)
        result = runner.invoke(app, ["--org", "acme", "plan", "redeem", "PLUMCAKE"])
    assert result.exit_code == 0, result.output
    assert route.calls[0].request.headers["x-agenteye-org"] == "acme"
    summary, _, after = result.stdout.partition("CODE REDEEMED")
    assert "$0.00 → $100.00" in summary
    assert "After this operation, acme's balance will be $100.00." in " ".join(summary.split())
    assert "acme is on Free" in summary
    assert "on Free" in after
    assert f"{BASE}/acme/upgrade" in after


def test_yes_at_the_question_redeems(logged_in, runner, terminal):
    with respx.mock as mock:
        _check(mock)
        route = _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(200, json=FREE)
        result = runner.invoke(app, ["plan", "redeem", "PLUMCAKE"], input="y\n")
    assert result.exit_code == 0, result.output
    assert QUESTION in result.output
    assert route.called
    assert "CODE REDEEMED" in result.stdout


@pytest.mark.parametrize("answer", ["n\n", "\n"])
def test_no_or_enter_at_the_question_uses_nothing(logged_in, runner, terminal, answer):
    with respx.mock as mock:
        _check(mock)
        route = _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(200, json=FREE)
        result = runner.invoke(app, ["plan", "redeem", "PLUMCAKE"], input=answer)
    assert result.exit_code == 1
    assert "The following code will be redeemed:" in result.stdout
    assert QUESTION in result.output
    assert not route.called
    assert "CODE REDEEMED" not in result.stdout


@pytest.mark.parametrize("flag", ["-y", "--yes"])
def test_yes_flag_shows_the_summary_and_does_not_ask(logged_in, runner, terminal, flag):
    with respx.mock as mock:
        _check(mock)
        route = _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(200, json=FREE)
        result = runner.invoke(app, ["plan", "redeem", "PLUMCAKE", flag])
    assert result.exit_code == 0, result.output
    assert "The following code will be redeemed:" in result.stdout
    assert QUESTION not in result.output
    assert route.called


def test_a_code_the_check_refuses_stops_before_the_question(logged_in, runner, terminal):
    with respx.mock as mock:
        _check(mock, 409, {"error": "code_unknown", "message": "that code is not valid"})
        route = _redeem(mock)
        result = runner.invoke(app, ["plan", "redeem", "NOPE"], input="y\n")
    assert result.exit_code == 1
    assert "that code is not valid (code_unknown)" in result.output
    assert QUESTION not in result.output
    assert not route.called


@pytest.mark.parametrize("status,body,expected", [
    # Usually the org has simply used it: redeem says so.
    (409, {"error": "code_already_used", "message": "this organization has already used that code"},
     "this organization has already used that code (code_already_used)"),
    # An earlier redeem took the code and failed at Stripe: redeem pays what is owed.
    (200, REDEEMED, "CODE REDEEMED"),
])
def test_a_code_the_org_holds_goes_to_redeem_without_asking(logged_in, runner, terminal, status, body, expected):
    with respx.mock as mock:
        _check(mock, 409, {"error": "code_already_used", "message": "this organization has already used that code"})
        route = _redeem(mock, status, body)
        result = runner.invoke(app, ["plan", "redeem", "PLUMCAKE"])
    assert route.called
    assert QUESTION not in result.output
    assert expected in result.output
    assert result.exit_code == (0 if status == 200 else 1)


def test_a_percent_code_is_sent_to_the_upgrade_page_unused(logged_in, runner):
    with respx.mock as mock:
        _check(mock, body={"code": "HALF", "words": "50% off for 3 months", "balance_usd": None})
        route = _redeem(mock)
        result = runner.invoke(app, ["--org", "acme", "plan", "redeem", "HALF"])
    assert result.exit_code == 1
    assert "goes on when you choose a plan" in result.output
    assert f"{BASE}/acme/upgrade" in result.output
    assert not route.called


def test_a_failed_plan_read_leaves_the_plan_out_and_still_redeems(logged_in, runner):
    with respx.mock as mock:
        _check(mock)
        _redeem(mock)
        mock.get(f"{BASE}/api/billing").respond(502, json={"error": "billing_unavailable"})
        result = runner.invoke(app, ["plan", "redeem", "PLUMCAKE"])
    assert result.exit_code == 0, result.output
    summary, _, after = result.stdout.partition("CODE REDEEMED")
    assert "Reading the plan" not in summary
    assert "+$100.00" in summary
    # With the balance before unknown, the sentence says what is added, not a total.
    assert "After this operation, $100.00 will be added to" in " ".join(summary.split())
    assert "plan bills" in after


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


@pytest.mark.parametrize("reply", [
    {"text": "<html>404</html>", "headers": {"content-type": "text/html"}},
    # A Cloud's generic JSON 404, with a code and a sentence: that is the router, not a
    # handler, so it still reads as a missing route rather than a missing record.
    {"json": {"error": "not_found", "message": "Not found."}},
], ids=["html", "json"])
@pytest.mark.parametrize("path,args", [
    ("redeem", ["--json"]),
    ("check", []),
])
def test_a_cloud_without_the_route_says_so(logged_in, runner, path, args, reply):
    with respx.mock as mock:
        mock.post(f"{BASE}/api/billing/code/{path}").respond(404, **reply)
        result = runner.invoke(app, [*args, "plan", "redeem", "PLUMCAKE"])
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


@pytest.mark.parametrize("body,expected", [
    ({"error": "code_already_used", "message": "this organization has already used that code"}, "code_already_used"),
    ({"error": "setting not found"}, None),
    ({"message": "only a message"}, None),
])
def test_error_code_is_the_machine_code_only(body, expected):
    assert api._error_code(httpx.Response(409, json=body)) == expected


@pytest.mark.parametrize("path,expected", [
    # A collection is a capability: a generic 404 there means the route is missing.
    ("/api/dashboards", "not available on this FailproofAI Cloud yet"),
    # A record path keeps its "Record not found" reading.
    ("/api/dashboards/d1", "Record not found at /api/dashboards/d1"),
])
def test_a_generic_404_reads_as_it_did_before_codes_got_their_sentence(path, expected):
    """The sentence beside a machine code is for errors a person reads, not for a 404,
    whose raw `error` decides route against record. `{"error": "not_found", "message":
    "Not found."}` must not become the specific `Not found. (not_found)`."""
    ctx = api.ClientContext(BASE, token="tok")
    body = {"error": "not_found", "message": "Not found."}
    assert api._unknown_route_response(httpx.Response(404, json=body)) is None
    with respx.mock as mock:
        mock.get(f"{BASE}{path}").respond(404, json=body)
        with pytest.raises(NotFoundError) as exc:
            api.cloud_request(ctx, "GET", path)
    assert exc.value.message == expected
    assert "(not_found)" not in exc.value.message
