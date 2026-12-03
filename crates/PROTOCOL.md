# failproofaid wire protocol

The contract between the `failproofai` CLI (thin client) and the `failproofaid`
daemon over a Unix domain socket. This is the same contract every hook
invocation already has today — see `src/hooks/handler.ts`'s
`handleHookEvent`: `(argv --hook <Event> --cli <cli>, stdin JSON payload) ->
(stdout, stderr, exitCode)`. The daemon adds nothing to that contract; it only
relays it over a socket instead of a fresh process's argv/stdin/stdout.

Implemented in `crates/fpai-ipc` (framing + envelope + peer verification) and
`crates/failproofaid` (the socket server and worker supervisor). The daemon
answers `ping` directly and relays `hook` requests to its warm Node/Bun worker.

## Transport

One Unix domain socket, one connection per request. The daemon reads exactly
one frame, dispatches it, writes exactly one frame back, and lets the
connection close — there is no request-ID multiplexing because there is never
more than one logical request in flight per connection.

Default path: `~/.failproofai/run/failproofaid.sock`. Overridable via the
`FAILPROOFAI_DAEMON_SOCKET` env var (used by local dev and tests — never point
this at a directory failproofaid doesn't own itself; see
`crates/failproofaid/src/paths.rs`'s `ensure_run_dir`, which refuses to modify
permissions on a pre-existing directory it didn't create).

Permissions: the run directory is `0700` and the socket file `0600`. Although
the service definition is installed system-wide, the daemon process runs as
the configured OS user. `crates/fpai-ipc/src/peer.rs`'s `SO_PEERCRED` (Linux) /
`getpeereid` (macOS) check is defense-in-depth on top of that, not a stronger
boundary — same-user access can always reach this daemon regardless.

## Framing

Every message, in both directions, is:

```
+----------------------------+------------------------------+
| length (4 bytes, big-endian u32) | UTF-8 JSON body (length bytes) |
+----------------------------+------------------------------+
```

A declared length over `MAX_FRAME_LEN` (16 MiB) is rejected without
allocating a body buffer for it — a hook payload is at most 1 MiB (see
`handler.ts`'s own stdin cap), so 16 MiB is headroom, not an expected size.
Below the cap, the body buffer grows as bytes arrive rather than being
allocated at the declared length up front.

## Envelope

Tagged JSON, `"type"` as the discriminant, camelCase field names.

### Client → daemon (`ClientMessage`)

```jsonc
// Liveness/handshake check.
{ "type": "ping", "protocolVersion": 2 }

// One hook evaluation request — one per `failproofai --hook <Event> --cli <cli>` invocation.
{
  "type": "hook",
  "protocolVersion": 2,
  "hookEvent": "PreToolUse",
  "cli": "claude",
  "stdin": "<raw stdin payload the calling agent CLI wrote to the one-shot failproofai process, forwarded verbatim>",
  "cwd": "/path/to/session/cwd", // optional; see the note below
  "agentSettingsPath": "/path/to/the/agent/settings" // optional; empty means unresolved
}
```

`stdin` is the agent's payload with top-level keys added by the hook client,
because only the process the agent started can know them (the daemon's
worker has the daemon's PATH and parent). The client overwrites or removes
each one, so none is ever taken from the payload the agent sent, and the
daemon relays `stdin` untouched, so neither side needs a version bump: an
older daemon carries them, and from an older client they are simply absent.

- `failproofai_agent_path` (string, at most 16,384 characters): the client's
  `PATH`, set only on a payload that names `grep`, `rg`, `jq`, `cat` or `tee`.
  `block-failproofai-commands` decides whether a bare command word is the
  standard tool from this PATH alone; without it (an older client, or the
  Hermes and OpenClaw plugins, which call the daemon directly) nothing is
  exempt.
- `failproofai_report_agent_pid` (number): the agent process above the hook
  (the nearest that is not a shell or exec wrapper), on a Claude Code / Codex
  Self Reports call and on every agent's session-start and prompt events. The
  worker keeps it on the activity row as `agentPid` (local only), and the
  stdio server matches rows and sessions to its own agent by it, exactly.
  The client also sends `failproofai_report_agent_pids: [pid]`, the earlier
  list form, which a worker of the previous build (still running after an
  upgrade until the daemon restarts) copies onto the row as
  `selfReportAgentPids`; the server reads the first pid of that list too.
- `failproofai_agent_env` (object of strings, each at most 4,096 characters):
  the client's config-locating variables (`HOME`, `USERPROFILE`, `APPDATA`,
  `XDG_CONFIG_HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_HOME`,
  `PI_CODING_AGENT_DIR`, `HERMES_HOME`, `OPENCLAW_STATE_DIR`, `OPENCLAW_HOME`,
  `OPENCLAW_CONFIG_PATH`, `OPENCLAW_PROFILE`, `GOOSE_PATH_ROOT`,
  `OPENCODE_CONFIG`; unset ones are left out), set only on a payload that
  names `failproofai_local`. The worker decides the Self Reports exemption
  (whether the `failproofai_local` registration the agent uses is
  failproofai's own) under exactly these, never its own environment, and
  refuses the exemption without them (an older client, a value past the
  bound). The Hermes and OpenClaw plugins send none; their exemption reads
  the profile config named by the request's `agentSettingsPath`, and none
  without it.
- `failproofai_via_devin` (true): a Claude-path Self Reports call made under
  Devin.

```jsonc
// One Self Reports MCP event from outside the daemon — the stdio server
// `failproofai mcp` (a child of each agent) or a CLI `self-report sync` —
// for the daemon's log, which machine logs ship. ONE-WAY: the daemon writes
// no reply and closes the connection; the sender never reads one.
{
  "type": "selfReportLog",
  "protocolVersion": 2,
  "event": {
    "event": "tools/call",          // initialize | tools/list | tools/call | sync | error
    "agent": "hermes",              // every field below is optional
    "transport": "stdio",           // stdio | cli
    "outcome": "recorded",          // recorded | skipped | failed (calls); on | off (initialize)
    "reason": "Self Reports is off",
    "category": "looping",
    "knownCategory": true,           // false: the category sent is not listed, and `category` was resolved from it
    "rawCategory": "",               // only when knownCategory is false: what was sent (maybe empty), ≤ 2000 chars; logged only when shaped like a name
    "session": "…",
    "preview": "the detail as the agent sent it (before the 2000-char report cut), ≤ 65,536 chars; the daemon scrubs secrets from all of it, then logs ≤ 40",
    "summary": "added claude (stdio); failed codex (…)" // sync only
  }
}
```

`selfReportLog` needs no version bump: a daemon that predates it fails to parse
the unknown `type` and closes the connection (see "Malformed input handling"),
which drops the event — exactly what a one-way message wants. Unknown fields in
`event` are ignored, so either side can add one. The client sends it only when
the socket file exists, gives the whole send 250 ms, and drops it on any error,
so an agent is never held up.

`cwd` must be the *originating* CLI process's cwd, captured by the thin
client before dispatch — never the daemon's own cwd. The daemon is a single
long-lived process; its own `cwd` does not vary per request and must never be
used to resolve project config or custom policies (this is the "process.cwd()
hazard" the TS-side plan calls out explicitly).

Protocol v2 carries the originating agent's settings path for both `hook` and
native `policyEvaluation` requests. A missing path is unresolved, never
inferred from the long-lived daemon's environment. A v1 daemon cannot be
trusted with a v2 scoped request: it may discard this field and evaluate for
the wrong profile. So a v2 client never uses a v1 daemon's answer to a v2
request; it asks again in v1, without the field (see "Protocol versioning"),
except where the machine's Cloud deployment targets policies at agents, which
an unnamed agent would escape: there it fails closed.

### Daemon → client (`ServerMessage`)

```jsonc
{ "type": "pong", "protocolVersion": 2 }
// While the Self Reports MCP listener is bound, a pong also carries
//   "selfReport": { "instanceId": "<random per process>", "port": 4319 }
// (optional and additive: older clients ignore it). The endpoint's MCP
// initialize returns the same id as serverInfo.instanceId, so a client can
// prove the HTTP port belongs to the daemon behind this socket.

{
  "type": "hookResult",
  "protocolVersion": 2,
  "exitCode": 0,
  "stdout": "...",
  "stderr": "..."
}

// The daemon accepted the connection and parsed the request, but could not
// produce a verdict (for example, the worker is down or hung). Distinct from
// hookResult so the client can
// tell "ran and decided" apart from "daemon couldn't evaluate at all" — the
// latter is what drives the client's fail-closed path.
{ "type": "error", "protocolVersion": 2, "message": "..." }
```

## Protocol versioning

`protocolVersion` is carried on every message in both directions. The daemon
answers every version from `MIN_PROTOCOL_VERSION` (1) to `PROTOCOL_VERSION` (2)
and stamps its reply with the version the client sent. A request older than the
field it carries is read without it: a v1 request's `agentSettingsPath` is
dropped, so its profile is unknown, never trusted.

A client that gets a reply stamped with an older version still inside that range
asks once more in that version, without the fields that version predates. The
answer to the original request is never used. Anything outside the range gets an
explicit `error`, and a daemon-configured client fails closed on it.

Neither fallback runs where the active Cloud deployment targets policies at
agents (`active.json` schema 3), or cannot be read: an older request names no
agent, and a targeted policy does not apply to an unknown one. There the daemon
refuses a v1 request (stamped v1, so the old client's own fail-closed path
blocks it) and a current client does not re-ask an older daemon.

This exists because a long-lived host (a Hermes or OpenClaw gateway) keeps the
plugin it loaded at start: after an upgrade it speaks the previous version until
it restarts, and refusing it denied every call it made. Versions only add
optional fields; raise `MIN_PROTOCOL_VERSION` only when an older request can no
longer be answered safely.

## Peer verification

Every connection is checked with `SO_PEERCRED`/`getpeereid` before a single
byte of the request is read. A peer running as a different OS user gets the
connection dropped with **no response at all** — not even an `error` frame —
so a connection from the wrong user can't even confirm a daemon is listening
there.

## Malformed input handling

- A frame whose declared length exceeds `MAX_FRAME_LEN`: connection closed,
  no response, no allocation attempted for the declared size.
- A syntactically invalid or truncated frame: connection closed, no response.
- A well-formed frame with an unrecognized `"type"`: fails to deserialize,
  same as above.

None of these crash the daemon or the connection-handling thread — a bad
frame from one connection has no effect on any other connection.

## Machine logs (HTTP, not this socket)

Not part of the socket protocol: the daemon's cloud maintenance lane sends its
own log to FailproofAI Cloud, only when something is wrong
(`crates/failproofaid/src/logship.rs`). `POST /enforcement/v1/machine-logs`,
bearer = the machine key, body ≤ 256 KiB:

```json
{ "machineId": "…", "daemonVersion": "1.0.16-beta.0",
  "kind": "errors | incident | requested",
  "trigger": "incident only, ≤ 200 chars", "requestId": "requested only",
  "entries": [{ "ts": "…", "level": "ERROR|WARN|INFO|DEBUG", "target": "…",
                "message": "≤ 2 KiB", "count": 1, "lastTs": "errors only" }] }
```

- `errors`: distinct warnings/errors (digits folded), counted; ≤ every 5 min, only when there is one.
- `incident`: the last 5 min of INFO-and-up lines around an ERROR, or the previous run's log tail when it ended without a clean shutdown (`logs/daemon.running` still present at start); ≤ 1 per 15 min (stamped in `logs/.incident-sent`, so a crash loop does not resend), ≤ 10 per day.
- `requested`: the `daemon.log` tail, answering `logRequest: {id}` on the desired-state response.
- One body per poll. `2xx` stored; `404` → no uploads for 24 h; `429` → wait `Retry-After`; other `4xx` → dropped; network/`5xx` → kept for the next poll.
- Home directory → `~`, machine token → `[redacted]`. `FAILPROOFAI_NO_LOG_UPLOAD=1` turns uploads off.
