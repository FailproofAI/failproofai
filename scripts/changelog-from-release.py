#!/usr/bin/env python3
"""Write a release's notes into its package's CHANGELOG, as that version's section.

    changelog-from-release.py <changelog> <version> <notes-file> [<date>]

Each publish workflow's `changelog` job calls this (through
`.github/workflows/changelog-pr.yml`) after a STABLE release has published, with
the notes from its GitHub Release. The release notes are the source; the changelog
is where they are kept in the repository. Pull requests do not edit changelogs.

What it does to the file:

- `## <version> — <date>` with the notes under it. An existing section for that
  version is REPLACED, heading included, so a re-run with the same notes is a
  no-op and a re-run with edited notes rewrites only that section.
- A version with no section yet gets one above the newest existing section, below
  the file's preamble.
- Headings in the notes move down until the highest is `###` (`#` -> `###` and
  `##` -> `####`; notes already written with `### Fixes` stay as they are), so
  nothing in them reads as a `## <version>` heading to the scripts that parse
  these files (`scripts/release-announcement.mjs`). Fenced code is left alone, and
  a `## ` line inside fenced code is never taken for a section boundary here.
- The one-line "`<pkg> <version>` is on PyPI/npm: <url>" header the package
  workflows put on top of a GitHub Release, and the `---` under it, are dropped:
  they describe the release page, not the changes.

The version is matched up to the next space, so `1.0.21` never matches
`1.0.21-beta.0` and `0.0.1b1` never matches `0.0.1b10`.

Stdlib only: it runs in a job that holds a token that can push a branch, and that
job installs nothing.
"""

from __future__ import annotations

import re
import sys
from datetime import datetime, timezone
from itertools import accumulate

# The header the package workflows write above the notes on the release page.
_RELEASE_HEADER = re.compile(r"\A\s*`[^`\n]+` is on (?:PyPI|npm): \S+[ \t]*\n(?:[ \t]*\n)*(?:---[ \t]*(?:\n|\Z))?")
_HEADING = re.compile(r"^(#{1,6})(?=\s|$)")
_RUN = re.compile(r"`{3,}|~{3,}")
_ITEM = re.compile(r"(?:[-+*]|[0-9]{1,9}[.)])(?= |$)")
_ANY_SECTION = re.compile(r"^##[ \t]")


class ChangelogError(Exception):
    """A message a maintainer can act on, printed without a traceback."""


def _prose(lines: list[str]) -> tuple[list[bool], str | None]:
    """For each line, whether it is prose rather than fenced code; and a closer for
    the fence still open after the last line, if any.

    CommonMark's fence rules, with the one container that matters here, the list
    item: a fence opens or closes only within 3 columns of its item's content (or
    of the margin, outside lists), so a line indented 4 more is text or indented
    code; a line indented less than an item's content ends the item, and any fence
    in it. A fence closes on a bare run of its own character at least as long as
    the one that opened it, so ```` ```` ```` can hold a ``` ``` ``` example. A
    backtick run with another backtick after it on the line (```` ```x``` ````) is
    inline code. `fencedLines` in scripts/release-announcement.mjs is the same
    function, so the announcement reads these files the way this script writes
    them; __tests__/ci/release-notes-changelog.test.ts holds them to one table.

    Block quotes need nothing: their lines start with `>`, which reads as neither.
    ponytail: lazy continuation is not modelled, so an unindented line inside a list
    item ends it here; a fence the item then leaves open reads as top-level.
    """
    prose: list[bool] = []
    items: list[int] = []  # content columns of the open list items, outermost first
    fence: tuple[int, str, str] | None = None  # (its item's column, its run, its closer)
    for line in lines:
        s = line.expandtabs(4)
        n = len(s) - len(s.lstrip(" "))
        if fence and s.strip():
            col, run, _ = fence
            if n >= col:
                close = _RUN.match(s, n)
                if (
                    n - col <= 3
                    and close
                    and close.group()[0] == run[0]
                    and len(close.group()) >= len(run)
                    and not s[close.end() :].strip()
                ):
                    fence = None
                prose.append(False)
                continue
            fence = None  # its list item ends here, and the fence with it
        if fence or not s.strip():
            prose.append(fence is None)
            continue
        while items and n < items[-1]:
            items.pop()
        col = items[-1] if items else 0
        while n - col <= 3 and (item := _ITEM.match(s, n)):
            rest = s[item.end() :]
            gap = len(rest) - len(rest.lstrip(" "))
            col = item.end() + (gap if 1 <= gap <= 4 and rest.strip() else 1)
            items.append(col)
            n = item.end() + gap
        run = _RUN.match(s, n)
        if n - col <= 3 and run and not (run.group()[0] == "`" and "`" in s[run.end() :]):
            fence = (col, run.group(), " " * n + run.group())
        prose.append(fence is None)
    return prose, fence[2] if fence else None


def clean_notes(raw: str) -> str:
    """The notes as they go into the changelog: no release-page header, headings demoted."""
    lines = _RELEASE_HEADER.sub("", raw.replace("\r\n", "\n"), count=1).split("\n")
    prose, unclosed = _prose(lines)

    # A `## ` line inside fenced code is kept as is: this script and
    # release-announcement.mjs both skip fenced lines.
    levels = [len(m.group(1)) for line, ok in zip(lines, prose) if ok and (m := _HEADING.match(line))]
    shift = max(0, 3 - min(levels)) if levels else 0
    if shift:
        lines = [
            _HEADING.sub(lambda m: "#" * min(6, len(m.group(1)) + shift), line, count=1) if ok else line
            for line, ok in zip(lines, prose)
        ]

    # Blank lines go, not the first line's indentation: an indented fence keeps its
    # opener level with the closer added below.
    notes = re.sub(r"\A(?:[ \t]*\n)+", "", "\n".join(lines)).rstrip()
    if not notes:
        raise ChangelogError("the release notes are empty; nothing to write")
    # Closed where the notes end, as the release page renders it: left open, it
    # would turn every older section below it into code.
    return f"{notes}\n{unclosed}" if unclosed else notes


def write_section(text: str, version: str, notes: str, date: str) -> str:
    """`text` with `version`'s section set to `notes`."""
    block = f"## {version} — {date}\n\n{notes}\n"
    lines = text.split("\n")
    offsets = list(accumulate((len(line) + 1 for line in lines), initial=0))
    prose, unclosed = _prose(lines)
    if unclosed:
        # Every heading after it reads as code, so a replacement could drop them all.
        raise ChangelogError(f"a code fence ({unclosed}) in the changelog is never closed; close it, then re-run")
    # Section headings, never a `## ` line inside a fenced example.
    heads = [i for i, (line, ok) in enumerate(zip(lines, prose)) if ok and _ANY_SECTION.match(line)]
    mine = re.compile(rf"##[ \t]+{re.escape(version)}(?=[ \t]|$)")
    found = next((i for i in heads if mine.match(lines[i])), None)
    if found is not None:
        after = next((i for i in heads if i > found), None)
        rest = text[offsets[after] :] if after is not None else ""
        return text[: offsets[found]] + block + ("\n" + rest if rest else "")

    # Above the newest section, never at the end: the file is newest-first, and its
    # preamble sits above the first heading.
    if heads:
        first = offsets[heads[0]]
        return text[:first] + block + "\n" + text[first:]
    return text.rstrip("\n") + "\n\n" + block


def main(argv: list[str]) -> int:
    if len(argv) < 4:
        print(__doc__ or "", file=sys.stderr)
        return 2
    path, version, notes_path = argv[1], argv[2], argv[3]
    date = argv[4] if len(argv) >= 5 else datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise ChangelogError(f"'{date}' is not a YYYY-MM-DD date")
    if not version or re.search(r"\s", version):
        raise ChangelogError(f"'{version}' is not a version")

    try:
        with open(notes_path, encoding="utf-8") as handle:
            notes = clean_notes(handle.read())
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
    except OSError as exc:
        raise ChangelogError(str(exc)) from exc

    updated = write_section(text, version, notes, date)
    if updated == text:
        print(f"{path} already carries these notes for {version}.")
        return 0
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(updated)
    print(f"wrote '## {version} — {date}' in {path}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv))
    except ChangelogError as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1) from None
