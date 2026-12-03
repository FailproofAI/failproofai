from __future__ import annotations

import dataclasses

import httpx
import pytest
import respx
from typer.testing import CliRunner

from fp_cli import auth, config

BASE_URL = "https://dash.test"


@pytest.fixture(autouse=True)
def pinned_terminal(monkeypatch):
    """Pin the terminal rich renders against, for every test.

    Without this the suite means something different on every machine: CI has no TTY
    and falls back to 80 columns, while a developer's terminal is whatever width the
    window happens to be — so panels wrap in different places — and `FORCE_COLOR`
    pushes ANSI escapes into output the assertions read as plain text. That is how a
    green CI run coexisted with ~41 local failures.

    `COLUMNS`/`LINES` are the lever because rich reads them from ``os.environ`` at
    render time (and at Console construction), so they also reach the consoles
    ``output.py`` builds at import, which nothing here replaces. 140 is deliberately
    wider than the boxes so nothing wraps; `TERM=dumb` costs rich its colour system,
    so plain text survives even a `-s` run on a real terminal.
    """
    monkeypatch.setenv("COLUMNS", "140")
    monkeypatch.setenv("LINES", "50")
    monkeypatch.setenv("TERM", "dumb")
    # Every knob that forces colour back on regardless of the above (or off, which
    # some assertions would equally depend on) — the run must not inherit any of them.
    for var in ("FORCE_COLOR", "CLICOLOR_FORCE", "NO_COLOR", "TTY_COMPATIBLE"):
        monkeypatch.delenv(var, raising=False)


@pytest.fixture
def home(tmp_path, monkeypatch):
    """Isolate the CLI config dir to a temp dir, and clear env that would leak in.

    `FP_HOME` names the CLI's own directory, so the config lands directly in
    `tmp_path`. `FAILPROOFAI_HOME` is cleared rather than set: it is the LOWER
    precedence of the two, so leaving a developer's real one exported would not
    change where this fixture points — but it would leave the suite one deleted
    `setenv` away from writing into a real `~/.failproofai`.
    """
    monkeypatch.setenv("FP_HOME", str(tmp_path))
    monkeypatch.delenv("FAILPROOFAI_HOME", raising=False)
    for var in (
        "FP_DASHBOARD_URL",
        "FP_TOKEN",
        # Every env var the app callback reads has to be listed here. A developer with
        # FP_API_KEY exported would otherwise run the whole auth-sensitive
        # suite in API-key mode, and one with FP_ORG exported would send a tenant
        # header the test never asked for — a different suite from CI's either way,
        # passing or failing for a reason invisible in the diff.
        "FP_API_KEY",
        "FP_ORG",
        "FP_JSON",
        # FP_INSECURE was missing from this list for as long as it has existed (it was
        # AGENTEYE_INSECURE then). A developer with it exported ran the entire suite
        # with TLS verification disabled — exactly the invisible-in-the-diff divergence
        # the comment above warns about, in the one variable where it is a security
        # property rather than a formatting one.
        "FP_INSECURE",
        "NO_COLOR",
    ):
        monkeypatch.delenv(var, raising=False)
    return tmp_path


@pytest.fixture
def runner():
    # Click >=8.2 dropped the mix_stderr argument (stdout/stderr are always split).
    try:
        return CliRunner(mix_stderr=False)
    except TypeError:
        return CliRunner()


@pytest.fixture
def logged_in(home):
    """Seed a valid, unexpired session pointing at BASE_URL."""
    config.save_config(
        config.CliConfig(
            base_url=BASE_URL,
            session_token="tok",
            expires_at="2999-01-01T00:00:00Z",
            email="me@test",
            user_id="u1",
        )
    )
    return home


@pytest.fixture
def approved_links(monkeypatch):
    """`fp login` with no waiting and no browser: for tests about what follows the approval."""
    real = auth.start_browser_login

    def start(*a, **k):
        login = real(*a, **k)
        return login and dataclasses.replace(login, interval=0.0)

    monkeypatch.setattr(auth, "start_browser_login", start)
    monkeypatch.setattr(auth, "can_open_browser", lambda *_a: False)
    monkeypatch.setattr("fp_cli.commands.auth_cmds.time.sleep", lambda _s: None)


def mock_link_login(token="tok", *, id="u1", email="me@test"):
    """A Cloud whose login link is approved on the first poll. Returns the start route."""
    start = respx.post(f"{BASE_URL}/api/auth/cli/start").mock(
        return_value=httpx.Response(
            201,
            json={
                "verification_url": f"{BASE_URL}/cli/authorize?r=abc",
                "poll_secret": "POLL",
                "expires_in": 600,
                "interval": 2,
                "kind": "session",
            },
        )
    )
    respx.post(f"{BASE_URL}/api/auth/cli/poll").mock(
        return_value=httpx.Response(200, json={"status": "approved"})
    )
    respx.post(f"{BASE_URL}/api/auth/cli/claim").mock(
        return_value=httpx.Response(
            201, json={"session_token": token, "expires_in_secs": 3600, "user": {"id": id, "email": email}}
        )
    )
    return start
