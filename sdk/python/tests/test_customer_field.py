"""configure(customer_field=...): a field of the caller's own names the customer."""

import pytest

import failproofai_sdk
from failproofai_sdk import _customer_field, _runtime


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv(_customer_field.ENV_VAR, raising=False)
    _customer_field.set_customer_field(None)
    yield
    _customer_field.set_customer_field(None)


def use(**fields):
    _runtime.event.tool_use(session_id="s", agent_id="bot", tool_name="t", tool_call_id="c", **fields)


def last(events):
    return events.entries[-1]


def test_the_configured_field_becomes_customer_id_and_stays(events):
    failproofai_sdk.configure(customer_field="tenant_id")
    use(tenant_id="acme")
    assert last(events)["tenant_id"] == "acme"
    assert last(events)["customer_id"] == "acme"


def test_a_dotted_field_reaches_into_a_nested_one(events):
    failproofai_sdk.configure(customer_field="meta.tenant.id")
    use(meta={"tenant": {"id": 66843}})
    assert last(events)["customer_id"] == "66843"
    use(meta={"tenant": "x"})
    assert "customer_id" not in last(events)


def test_the_field_reaches_named_payload_fields_before_the_session(events):
    # Review of #1159 (F2): the lookup saw only the extras, so `input.tenant.id`
    # found nothing and the session's customer won.
    failproofai_sdk.configure(customer_field="input.tenant.id")
    with failproofai_sdk.session("s", agent_id="bot", customer_id="fallback"):
        use(input={"tenant": {"id": "acme"}})
        assert last(events)["customer_id"] == "acme"
        use(input={"tenant": {"id": "acme"}}, account_id="own")
        assert last(events)["account_id"] == "own" and "customer_id" not in last(events)
        use(input={"other": 1})
        assert last(events)["customer_id"] == "fallback"


def test_an_event_that_names_its_customer_keeps_it(events):
    failproofai_sdk.configure(customer_field="tenant_id")
    use(tenant_id="acme", account_id="own")
    assert last(events)["account_id"] == "own" and "customer_id" not in last(events)
    use(tenant_id="acme", customer_id="own")
    assert last(events)["customer_id"] == "own"


def test_the_field_beats_the_session_customer(events):
    failproofai_sdk.configure(customer_field="tenant_id")
    with failproofai_sdk.session("s1", agent_id="a", customer_id="from-session"):
        use(tenant_id="acme")
        assert last(events)["customer_id"] == "acme"
        use()
        assert last(events)["customer_id"] == "from-session"


def test_values_that_name_no_customer_are_skipped(events):
    failproofai_sdk.configure(customer_field="tenant_id")
    for v in ["", "   ", True, {"x": 1}, [1], float("nan"), "x" * 129]:
        use(tenant_id=v)
        assert "customer_id" not in last(events), v
    use(tenant_id=" acme ")
    assert last(events)["customer_id"] == "acme"
    use(tenant_id=7.0)
    assert last(events)["customer_id"] == "7"


def test_the_environment_variable_sets_it(events, monkeypatch):
    monkeypatch.setenv(_customer_field.ENV_VAR, "org.id")
    use(org={"id": "globex"})
    assert last(events)["customer_id"] == "globex"
    monkeypatch.setenv(_customer_field.ENV_VAR, "bad..name")
    use(org={"id": "globex"})
    assert "customer_id" not in last(events)


def test_configure_refuses_a_bad_name_and_changes_nothing(events):
    failproofai_sdk.configure(customer_field="tenant_id")
    for bad in ["", "a..b", ".a", 5]:
        with pytest.raises(ValueError):
            failproofai_sdk.configure(customer_field=bad, environment="prod")
    use(tenant_id="acme")
    assert last(events)["customer_id"] == "acme"


def test_without_a_field_nothing_changes(events):
    use(tenant_id="acme")
    assert "customer_id" not in last(events)
