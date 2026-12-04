"""Interactive selection helpers (TTY pickers), shared across commands.

Kept in one place so the org picker used at ``login`` and at ``orgs switch`` reads
and behaves identically. Pure presentation + input; no network, no persistence.
"""

from __future__ import annotations

import os
import sys
from typing import List, Optional, Sequence

from . import output


def stdin_is_tty() -> bool:  # noqa: D401
    """True iff stdin is an interactive terminal (so we may prompt for a choice).

    Factored out so it can be stubbed in tests — the CliRunner's stdin is not a
    TTY, so the interactive pickers are otherwise unreachable under test.
    """
    try:
        return sys.stdin.isatty()
    except Exception:
        return False


def choose_org(slugs: Sequence[str], default: Optional[str] = None) -> str:
    """Render ``slugs`` and prompt until the user picks one (by slug or number).

    ``default`` (only if it is one of ``slugs``) is the Enter-to-keep choice and is
    marked ``· current`` in the list. Re-prompts on any out-of-range / unknown input,
    so the return value is always one of ``slugs`` — a non-member slug can never be
    selected through the picker.
    """
    slugs = list(slugs)
    output.org_picker(slugs, current=default)
    prompt_default = default if (default in slugs) else None
    while True:
        choice = str(output.prompt("org", default=prompt_default)).strip()
        if choice in slugs:
            return choice
        if choice.isdigit() and 1 <= int(choice) <= len(slugs):
            return slugs[int(choice) - 1]
        output.warn(f"  '{choice}' is not one of your orgs — try again.")


# ── orgs switch — arrow-key picker (raw mode) + numbered fallback ─────────────


def _supports_raw_picker() -> bool:
    """True iff we can run the raw-mode arrow picker: a real interactive TTY on both stdin
    (we read keys) and stderr (we draw the menu), and POSIX ``termios`` is importable.
    Anything else — pipes, CI, the test runner, Windows — falls back to the numbered prompt
    (so the picker never hangs or crashes off a TTY, per the handoff spec §3/§7)."""
    try:
        import termios  # noqa: F401
    except Exception:
        return False
    try:
        return bool(sys.stdin.isatty() and sys.stderr.isatty())
    except Exception:
        return False


def _read_key(fd: int) -> str:
    """Read one logical keypress from a raw-mode ``fd`` → a token: ``UP``/``DOWN``/``ENTER``/
    ``ESC``/``EOF`` or the raw character. Distinguishes a lone Esc from an arrow escape
    sequence (``\\x1b[A``) with a tiny ``select`` timeout so Esc never blocks."""
    import select as _sel

    ch = os.read(fd, 1)
    if not ch:
        return "EOF"
    if ch == b"\x1b":  # Esc, or the start of an arrow escape sequence
        r, _, _ = _sel.select([fd], [], [], 0.0008)
        if not r:
            return "ESC"
        seq = os.read(fd, 2)
        return {b"[A": "UP", b"[B": "DOWN", b"[C": "RIGHT", b"[D": "LEFT"}.get(seq, "ESC")
    if ch in (b"\r", b"\n"):
        return "ENTER"
    if ch == b"\x03":  # Ctrl-C (also raised as KeyboardInterrupt under cbreak)
        return "CTRL_C"
    return ch.decode("utf-8", "ignore")


def _numbered_pick(orgs: Sequence[dict], *, current: Optional[str]) -> str:
    """Non-TTY fallback: a boxed numbered list + a typed choice (slug or number). Re-prompts on
    bad input, so the return is always one of the orgs' slugs. Default is the current org. With
    no input at all (closed/empty stdin, e.g. CI) the prompt aborts → a clean usage error so the
    run never hangs."""
    import typer

    from . import _click_compat as click  # the Click Typer is running

    slugs: List[str] = [o["slug"] for o in orgs]
    output.render_org_picker_numbered(orgs, current=current)
    default = current if current in slugs else None
    while True:
        try:
            choice = str(output.prompt("org", default=default)).strip()
        except (click.Abort, EOFError):
            raise typer.BadParameter(
                "No org selected and no interactive terminal. "
                "Pass a slug, e.g. `fp orgs switch <slug>`."
            )
        if choice in slugs:
            return choice
        if choice.isdigit() and 1 <= int(choice) <= len(slugs):
            return slugs[int(choice) - 1]
        output.warn(f"  '{choice}' is not one of your orgs — try again.")


def choose_org_interactive(orgs: Sequence[dict], *, current_slug: Optional[str] = None) -> Optional[str]:
    """Pick an org to switch to. ``orgs`` is a list of ``{"slug", "is_current"}`` dicts. Returns
    the chosen slug, or ``None`` if the user cancelled (Esc / Ctrl-C). On a real TTY this is an
    in-place arrow-key menu (cursor starts on the current org); otherwise it falls back to a
    numbered prompt (which can't cancel — it always returns a slug)."""
    orgs = list(orgs)
    if not _supports_raw_picker():
        return _numbered_pick(orgs, current=current_slug)

    import termios
    import tty

    from rich.live import Live

    idx = next((i for i, o in enumerate(orgs) if o.get("is_current")), 0)
    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    try:
        tty.setcbreak(fd)
        with Live(output.org_picker_frame(orgs, idx), console=output._stderr,
                  auto_refresh=False, transient=True) as live:
            while True:
                key = _read_key(fd)
                if key in ("UP", "k"):
                    idx = (idx - 1) % len(orgs)
                elif key in ("DOWN", "j"):
                    idx = (idx + 1) % len(orgs)
                elif key == "ENTER":
                    return orgs[idx]["slug"]
                elif key in ("ESC", "CTRL_C", "q", "EOF"):
                    return None
                else:
                    continue
                live.update(output.org_picker_frame(orgs, idx))
                live.refresh()
    except KeyboardInterrupt:
        return None
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old)


# ── login — the single-box interactive flow (one Live panel, raw-mode in-box input) ──


class LoginCancelled(Exception):
    """The user pressed Esc / Ctrl-C during the login flow (calm cancel, not an error)."""


def login_box_supported() -> bool:
    """True iff the single-box interactive login can run (real TTY on stdin+stderr + termios) —
    otherwise ``login`` uses the plain prompt flow (tests, pipes, CI, ``--json``)."""
    return _supports_raw_picker()


class LoginBox:
    """Drives the single-box ``login``: ONE Rich ``Live`` panel redrawn in place as steps advance.
    Keys are read in **raw mode** (echo off); the org step is the shared arrow picker as a nested
    inset. Restores the terminal on exit. Used only on a real TTY — the non-interactive path prints
    the link and waits."""

    def __init__(self) -> None:
        self.done: List = []      # collapsed ✓ steps: (label, value)
        self._fd = sys.stdin.fileno()
        self._old = None
        self._live = None
        self._link_rows = 0       # rows `show_link` printed above the live part

    def __enter__(self) -> "LoginBox":
        import termios
        import tty

        from rich.live import Live

        self._old = termios.tcgetattr(self._fd)
        tty.setcbreak(self._fd)  # canonical + echo off, signals on (Ctrl-C → KeyboardInterrupt)
        self._live = Live(output.render_login_frame(self.done), console=output._stderr,
                          auto_refresh=False, transient=False)
        self._live.__enter__()
        return self

    def __exit__(self, *exc) -> None:
        import termios

        try:
            if self._live is not None:
                self._live.__exit__(*exc)
        finally:
            termios.tcsetattr(self._fd, termios.TCSADRAIN, self._old)

    def _draw(self, **kw) -> None:
        if self._link_rows:  # take down what `show_link` printed
            from rich.control import Control
            from rich.segment import ControlType
            from rich.text import Text

            self._live.update(Text(""), refresh=True)  # the cursor is now just under those rows
            up_and_erase = ((ControlType.CURSOR_UP, 1), (ControlType.ERASE_IN_LINE, 2))
            self._live.console.control(Control(*up_and_erase * self._link_rows))
            self._link_rows = 0
        self._live.update(output.render_login_frame(self.done, **kw))
        self._live.refresh()

    def note(self, label: str, value=None) -> None:
        """Add a completed ✓ line (e.g. ``✓ org acme``)."""
        self.done.append((label, value))
        self._draw()

    def working(self, text: str) -> None:
        """Show a transient dim ``· {text}`` line (e.g. while a network call runs)."""
        self._draw(note=text)

    def show_link(self, intro: str, url: str) -> None:
        """Put a link in the box. It's printed, not drawn: the frame redraws on every tick, which
        clears a person's selection, and Rich would break a long link across lines, where it
        can't be clicked or copied whole. Only the waiting line under it stays live, and the next
        frame takes it all down again."""
        from rich.text import Text

        self._live.update(Text(""), refresh=True)
        self._link_rows = output.print_login_link(self.done, intro, url)

    def waiting(self, line: str, keys: str) -> None:
        """Redraw the live part under a link, leaving the link alone."""
        self._live.update(output.render_login_waiting(line, keys))
        self._live.refresh()

    def wait_key(self, seconds: float) -> Optional[str]:
        """Up to ``seconds`` for a keypress: its token, or ``None``. Esc / Ctrl-C raise
        ``LoginCancelled``."""
        import select as _sel

        try:
            ready, _, _ = _sel.select([self._fd], [], [], seconds)
            key = _read_key(self._fd) if ready else None
        except KeyboardInterrupt:
            raise LoginCancelled()
        if key in ("ESC", "CTRL_C", "EOF"):
            raise LoginCancelled()
        return key

    def link_ended(self, message: str) -> None:
        """A link that can't be used any more, inside the box. Returns on Enter, for a new link.
        Esc and Ctrl-C raise ``LoginCancelled``."""
        self._draw(failed=(message, "enter new link · esc cancel"))
        while True:
            try:
                key = _read_key(self._fd)
            except KeyboardInterrupt:
                raise LoginCancelled()
            if key == "ENTER":
                return
            if key in ("ESC", "CTRL_C", "EOF"):
                raise LoginCancelled()

    def pick(self, slugs: Sequence[str], *, default: Optional[str] = None) -> str:
        """The nested org-picker inset: arrow keys move the cursor, Enter selects (collapses to
        ``✓ org {slug}``), Esc / Ctrl-C raise ``LoginCancelled``."""
        slugs = list(slugs)
        idx = slugs.index(default) if default in slugs else 0
        self._draw(inset=output.login_inset(slugs, idx))
        while True:
            try:
                key = _read_key(self._fd)
            except KeyboardInterrupt:
                raise LoginCancelled()
            if key in ("UP", "k"):
                idx = (idx - 1) % len(slugs)
            elif key in ("DOWN", "j"):
                idx = (idx + 1) % len(slugs)
            elif key == "ENTER":
                chosen = slugs[idx]
                self.done.append(("org", chosen))
                self._draw()
                return chosen
            elif key in ("ESC", "CTRL_C", "q", "EOF"):
                raise LoginCancelled()
            else:
                continue
            self._draw(inset=output.login_inset(slugs, idx))

    def finish(self, email: str, org: Optional[str]) -> None:
        """Final state: the outer border + legend flip SUCCESS green; ``● signed in`` + email + org."""
        self._draw(signed_in=(email, org))

    def cancel(self, persisted: bool) -> None:
        """Render the calm close — ``○ cancelled — not signed in`` (or ``○ signed in · pick an org …``
        when the session was already persisted)."""
        self._draw(cancelled=bool(persisted))
