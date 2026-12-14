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


def fields_after(**fields):
    _runtime.event._validate_fields(fields)
    return fields


def test_the_configured_field_becomes_customer_id_and_stays():
    failproofai_sdk.configure(customer_field="tenant_id")
    out = fields_after(tenant_id="acme")
    assert out == {"tenant_id": "acme", "customer_id": "acme"}


def test_a_dotted_field_reaches_into_a_nested_one():
    failproofai_sdk.configure(customer_field="meta.tenant.id")
    assert fields_after(meta={"tenant": {"id": 66843}})["customer_id"] == "66843"
    assert "customer_id" not in fields_after(meta={"tenant": "x"})


def test_an_event_that_names_its_customer_keeps_it():
    failproofai_sdk.configure(customer_field="tenant_id")
    assert fields_after(tenant_id="acme", account_id="own") == {"tenant_id": "acme", "account_id": "own"}
    assert fields_after(tenant_id="acme", customer_id="own")["customer_id"] == "own"


def test_the_field_beats_the_session_customer():
    failproofai_sdk.configure(customer_field="tenant_id")
    with failproofai_sdk.session("s1", agent_id="a", customer_id="from-session"):
        assert fields_after(tenant_id="acme")["customer_id"] == "acme"
        assert fields_after()["customer_id"] == "from-session"


def test_values_that_name_no_customer_are_skipped():
    failproofai_sdk.configure(customer_field="tenant_id")
    for v in ["", "   ", None, True, {"x": 1}, [1], float("nan"), "x" * 129]:
        assert "customer_id" not in fields_after(tenant_id=v), v
    assert fields_after(tenant_id=" acme ")["customer_id"] == "acme"
    assert fields_after(tenant_id=7.0)["customer_id"] == "7"


def test_the_environment_variable_sets_it(monkeypatch):
    monkeypatch.setenv(_customer_field.ENV_VAR, "org.id")
    assert fields_after(org={"id": "globex"})["customer_id"] == "globex"
    monkeypatch.setenv(_customer_field.ENV_VAR, "bad..name")
    assert "customer_id" not in fields_after(org={"id": "globex"})


def test_configure_refuses_a_bad_name_and_changes_nothing():
    failproofai_sdk.configure(customer_field="tenant_id")
    for bad in ["", "a..b", ".a", 5]:
        with pytest.raises(ValueError):
            failproofai_sdk.configure(customer_field=bad, environment="prod")
    assert fields_after(tenant_id="acme")["customer_id"] == "acme"


def test_without_a_field_nothing_changes():
    assert fields_after(tenant_id="acme") == {"tenant_id": "acme"}
