from __future__ import annotations

from datetime import datetime, timezone

import httpx
import respx

from fp_cli import auth, config

BASE = "https://dash.test"


def test_persist_session_computes_expiry_and_writes_0600(home):
    cfg = config.CliConfig()
    now = datetime(2026, 5, 25, 12, 0, 0, tzinfo=timezone.utc)
    auth.persist_session(cfg, BASE, "tok", 3600, {"email": "me@test", "id": "u1"}, now=now)

    reloaded = config.load_config()
    assert reloaded.session_token == "tok"
    assert reloaded.expires_at == "2026-05-25T13:00:00Z"
    assert reloaded.email == "me@test"
    assert reloaded.user_id == "u1"
    assert reloaded.base_url == BASE
    assert not config.is_expired(reloaded, now=now)


@respx.mock
def test_logout_is_best_effort_on_network_error():
    respx.post(f"{BASE}/api/auth/logout").mock(side_effect=httpx.ConnectError("down"))
    # Must not raise even though the server is unreachable.
    auth.logout(BASE, "tok")


def test_logout_noop_without_token():
    # No registered routes — if it tried to call out, respx would complain.
    auth.logout(BASE, None)
