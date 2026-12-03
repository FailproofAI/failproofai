//! The JSON envelope carried inside each [`crate::framing`] frame.
//!
//! This mirrors the `(argv --hook <Event> --cli <cli>, stdin JSON payload)
//! -> (stdout, stderr, exitCode)` contract every hook invocation already
//! has today — see `src/hooks/handler.ts`'s `handleHookEvent`. The daemon
//! adds nothing to that contract; it only relays it over a socket instead
//! of a fresh process's argv/stdin/stdout.

use serde::{Deserialize, Serialize};

/// Bumped whenever a request or reply gains a field that changes how a request
/// is answered. A new one-way message ([`ClientMessage::SelfReportLog`]) needs
/// no bump: an older daemon fails to parse its unknown `type` and closes the
/// connection, which is exactly "ignored" for a message that expects no reply.
pub const PROTOCOL_VERSION: u32 = 2;

/// The oldest version the daemon still answers, and the oldest a client will
/// fall back to when an older daemon answers it.
///
/// A long-lived host (a Hermes or OpenClaw gateway) keeps the plugin it loaded
/// at start, so after an upgrade it speaks the previous version until it is
/// restarted. Refusing it denied every tool call that host made. Each version
/// only ADDS optional fields, so an older request is answered by dropping
/// nothing and inferring nothing: the fields it predates stay absent, and the
/// reply carries the version the client sent.
///
/// Raise this only when an older request can no longer be answered safely.
pub const MIN_PROTOCOL_VERSION: u32 = 1;

/// The first version that carries `agentSettingsPath`.
pub const AGENT_SETTINGS_PATH_SINCE: u32 = 2;

pub fn is_supported_protocol_version(version: u32) -> bool {
    (MIN_PROTOCOL_VERSION..=PROTOCOL_VERSION).contains(&version)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ClientMessage {
    /// Cheap liveness/handshake check — used by tests and by a client that
    /// only wants to confirm a compatible daemon is listening.
    #[serde(rename_all = "camelCase")]
    Ping { protocol_version: u32 },
    /// One hook evaluation request, corresponding 1:1 to one
    /// `failproofai --hook <Event> --cli <cli>` invocation.
    #[serde(rename_all = "camelCase")]
    Hook {
        protocol_version: u32,
        hook_event: String,
        cli: String,
        /// The raw stdin payload the calling agent CLI wrote to the
        /// one-shot `failproofai` process — forwarded verbatim.
        stdin: String,
        /// Best-effort cwd of the *originating* CLI process, not the
        /// daemon's own cwd (the daemon is a single long-lived process; its
        /// own `cwd` does not vary per request and must never be used to
        /// resolve project config or custom policies).
        cwd: Option<String>,
        /// Exact settings path selected by the originating integration (e.g.
        /// HERMES_HOME). The daemon worker must not use its own environment
        /// to guess which profile called it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_settings_path: Option<String>,
    },
    /// Structured policy evaluation for native in-process integrations.
    /// Unlike `Hook`, this does not expose CLI-specific stdout/stderr shapes:
    /// the daemon returns an explicit allow/deny/instruct verdict instead.
    #[serde(rename_all = "camelCase")]
    PolicyEvaluation {
        protocol_version: u32,
        integration: String,
        event: String,
        payload: serde_json::Value,
        cwd: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_settings_path: Option<String>,
    },
    /// One Self Reports MCP event from a process outside the daemon (the
    /// stdio server `failproofai mcp`, or a CLI `self-report sync`), for the
    /// daemon's log. One-way: the daemon writes no reply and the sender does
    /// not wait for one. An older daemon cannot parse it and closes the
    /// connection, which drops it.
    #[serde(rename_all = "camelCase")]
    SelfReportLog {
        protocol_version: u32,
        event: SelfReportLogEvent,
    },
}

/// See [`ClientMessage::SelfReportLog`]. Every field but `event` is optional
/// and unknown fields are ignored, so either side can add one.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SelfReportLogEvent {
    /// `initialize`, `tools/list`, `tools/call`, `sync` or `error`.
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// `stdio` (the stdio server) or `cli` (a sync).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<String>,
    /// For a call: `recorded`, `skipped` or `failed`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    /// Whether the category the model sent is on the settings' list; when it
    /// is not, `category` is the one it was resolved to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub known_category: Option<bool>,
    /// What the model sent as the category (maybe empty), when `category`
    /// was inferred from it. Absent from a sender older than inference.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// The start of the report's detail. The daemon scrubs secrets from it
    /// and cuts it again before it logs anything.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// A sync's result: `added claude (http); removed pi; failed …`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServerMessage {
    #[serde(rename_all = "camelCase")]
    Pong {
        protocol_version: u32,
        /// The Self Reports MCP server this daemon is serving, present only
        /// while its loopback listener is bound. An optional, additive field
        /// that older clients ignore. A client about to point agents at
        /// `http://127.0.0.1:<port>/mcp` compares this with the `instanceId`
        /// the endpoint's `initialize` returns, which proves the port is held
        /// by the daemon behind THIS socket and not by another daemon (another
        /// user or another FAILPROOFAI_HOME) whose own bind won.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        self_report: Option<SelfReportServer>,
    },
    #[serde(rename_all = "camelCase")]
    HookResult {
        protocol_version: u32,
        exit_code: i32,
        stdout: String,
        stderr: String,
    },
    /// Integration-neutral policy result consumed by native plugins.
    #[serde(rename_all = "camelCase")]
    PolicyResult {
        protocol_version: u32,
        decision: String,
        policy_names: Vec<String>,
        reason: Option<String>,
        matched_policies: Vec<String>,
        duration_ms: u64,
        tool_name: Option<String>,
    },
    /// The daemon accepted the connection and parsed the request, but could
    /// not produce a verdict (e.g. the worker is down/hung). Distinct from
    /// `HookResult` so a client can tell "ran and decided" apart from
    /// "daemon couldn't evaluate at all" — the latter is what drives the
    /// client's fail-closed path.
    #[serde(rename_all = "camelCase")]
    Error {
        protocol_version: u32,
        message: String,
    },
}

/// See [`ServerMessage::Pong`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SelfReportServer {
    /// Random per daemon process; the MCP `initialize` result carries the
    /// same value as `serverInfo.instanceId`.
    pub instance_id: String,
    /// The loopback port the MCP listener bound.
    pub port: u16,
}

impl ClientMessage {
    pub fn protocol_version(&self) -> u32 {
        match self {
            ClientMessage::Ping { protocol_version } => *protocol_version,
            ClientMessage::Hook {
                protocol_version, ..
            } => *protocol_version,
            ClientMessage::PolicyEvaluation {
                protocol_version, ..
            } => *protocol_version,
            ClientMessage::SelfReportLog {
                protocol_version, ..
            } => *protocol_version,
        }
    }
}

impl ClientMessage {
    /// Drops fields the request's own version predates. A v1 client never
    /// sends `agentSettingsPath`, so one that does is not a v1 client, and its
    /// profile is treated as unknown rather than trusted.
    pub fn without_fields_newer_than_its_version(self) -> Self {
        let keep_settings = self.protocol_version() >= AGENT_SETTINGS_PATH_SINCE;
        match self {
            ClientMessage::Hook {
                protocol_version,
                hook_event,
                cli,
                stdin,
                cwd,
                agent_settings_path,
            } => ClientMessage::Hook {
                protocol_version,
                hook_event,
                cli,
                stdin,
                cwd,
                agent_settings_path: agent_settings_path.filter(|_| keep_settings),
            },
            ClientMessage::PolicyEvaluation {
                protocol_version,
                integration,
                event,
                payload,
                cwd,
                agent_settings_path,
            } => ClientMessage::PolicyEvaluation {
                protocol_version,
                integration,
                event,
                payload,
                cwd,
                agent_settings_path: agent_settings_path.filter(|_| keep_settings),
            },
            other @ (ClientMessage::Ping { .. } | ClientMessage::SelfReportLog { .. }) => other,
        }
    }
}

impl ServerMessage {
    /// Stamps the reply with the version the client spoke, so a client that
    /// checks for its own version accepts an answer from a newer daemon.
    pub fn with_protocol_version(mut self, version: u32) -> Self {
        match &mut self {
            ServerMessage::Pong {
                protocol_version, ..
            }
            | ServerMessage::HookResult {
                protocol_version, ..
            }
            | ServerMessage::PolicyResult {
                protocol_version, ..
            }
            | ServerMessage::Error {
                protocol_version, ..
            } => *protocol_version = version,
        }
        self
    }

    pub fn protocol_version(&self) -> u32 {
        match self {
            ServerMessage::Pong {
                protocol_version, ..
            } => *protocol_version,
            ServerMessage::HookResult {
                protocol_version, ..
            } => *protocol_version,
            ServerMessage::PolicyResult {
                protocol_version, ..
            } => *protocol_version,
            ServerMessage::Error {
                protocol_version, ..
            } => *protocol_version,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ping_serializes_with_a_type_tag() {
        let msg = ClientMessage::Ping {
            protocol_version: PROTOCOL_VERSION,
        };
        let json = serde_json::to_value(&msg).unwrap();
        assert_eq!(json["type"], "ping");
        assert_eq!(json["protocolVersion"], PROTOCOL_VERSION);
    }

    #[test]
    fn hook_request_uses_camel_case_field_names_on_the_wire() {
        let msg = ClientMessage::Hook {
            protocol_version: PROTOCOL_VERSION,
            hook_event: "PreToolUse".to_string(),
            cli: "claude".to_string(),
            stdin: "{}".to_string(),
            cwd: Some("/repo".to_string()),
            agent_settings_path: None,
        };
        let json = serde_json::to_value(&msg).unwrap();
        assert_eq!(json["type"], "hook");
        assert_eq!(json["hookEvent"], "PreToolUse");
        assert_eq!(json["cli"], "claude");
        assert_eq!(json["cwd"], "/repo");
    }

    #[test]
    fn hook_request_cwd_is_optional() {
        let json = serde_json::json!({
            "type": "hook",
            "protocolVersion": PROTOCOL_VERSION,
            "hookEvent": "Stop",
            "cli": "codex",
            "stdin": "{}"
        });
        let msg: ClientMessage = serde_json::from_value(json).unwrap();
        match msg {
            ClientMessage::Hook { cwd, .. } => assert_eq!(cwd, None),
            _ => panic!("expected Hook variant"),
        }
    }

    #[test]
    fn policy_evaluation_uses_structured_camel_case_fields() {
        let msg = ClientMessage::PolicyEvaluation {
            protocol_version: PROTOCOL_VERSION,
            integration: "hermes".to_string(),
            event: "pre_tool_call".to_string(),
            payload: serde_json::json!({"tool_name": "terminal"}),
            cwd: Some("/repo".to_string()),
            agent_settings_path: None,
        };
        let json = serde_json::to_value(&msg).unwrap();
        assert_eq!(json["type"], "policyEvaluation");
        assert_eq!(json["integration"], "hermes");
        assert_eq!(json["event"], "pre_tool_call");
        assert_eq!(json["payload"]["tool_name"], "terminal");
    }

    #[test]
    fn unknown_message_type_fails_to_deserialize() {
        let json = serde_json::json!({ "type": "bogus", "protocolVersion": PROTOCOL_VERSION });
        let result: Result<ClientMessage, _> = serde_json::from_value(json);
        assert!(result.is_err());
    }

    #[test]
    fn server_hook_result_round_trips() {
        let msg = ServerMessage::HookResult {
            protocol_version: PROTOCOL_VERSION,
            exit_code: 2,
            stdout: String::new(),
            stderr: "blocked".to_string(),
        };
        let json = serde_json::to_string(&msg).unwrap();
        let decoded: ServerMessage = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn structured_policy_result_round_trips() {
        let msg = ServerMessage::PolicyResult {
            protocol_version: PROTOCOL_VERSION,
            decision: "instruct".to_string(),
            policy_names: vec!["custom/approved-write-route".to_string()],
            reason: Some("Use the approved write route.".to_string()),
            matched_policies: vec!["custom/approved-write-route".to_string()],
            duration_ms: 4,
            tool_name: Some("Write".to_string()),
        };
        let json = serde_json::to_string(&msg).unwrap();
        let decoded: ServerMessage = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn a_pong_carries_the_self_report_server_only_when_there_is_one() {
        let bare = ServerMessage::Pong {
            protocol_version: PROTOCOL_VERSION,
            self_report: None,
        };
        let json = serde_json::to_value(&bare).unwrap();
        assert!(json.get("selfReport").is_none(), "{json}");
        // A pong from a daemon that predates the field still parses.
        let old: ServerMessage =
            serde_json::from_value(serde_json::json!({"type": "pong", "protocolVersion": 2}))
                .unwrap();
        assert_eq!(old, bare);
        let full = ServerMessage::Pong {
            protocol_version: PROTOCOL_VERSION,
            self_report: Some(SelfReportServer {
                instance_id: "abc".into(),
                port: 4319,
            }),
        };
        let json = serde_json::to_value(&full).unwrap();
        assert_eq!(json["selfReport"]["instanceId"], "abc");
        assert_eq!(json["selfReport"]["port"], 4319);
        assert_eq!(serde_json::from_value::<ServerMessage>(json).unwrap(), full);
    }

    #[test]
    fn a_self_report_log_reads_with_only_its_event_and_ignores_unknown_fields() {
        let msg: ClientMessage = serde_json::from_value(serde_json::json!({
            "type": "selfReportLog",
            "protocolVersion": PROTOCOL_VERSION,
            "event": {"event": "tools/call", "agent": "copilot", "knownCategory": false, "rawCategory": "", "later": 1}
        }))
        .unwrap();
        let ClientMessage::SelfReportLog { event, .. } = msg else {
            panic!("expected SelfReportLog");
        };
        assert_eq!(event.event, "tools/call");
        assert_eq!(event.agent.as_deref(), Some("copilot"));
        assert_eq!(event.known_category, Some(false));
        assert_eq!(event.raw_category.as_deref(), Some(""));
        assert_eq!(event.session, None);
        // Absent fields stay off the wire.
        let json = serde_json::to_value(ClientMessage::SelfReportLog {
            protocol_version: PROTOCOL_VERSION,
            event: SelfReportLogEvent {
                event: "initialize".into(),
                ..Default::default()
            },
        })
        .unwrap();
        assert_eq!(json["type"], "selfReportLog");
        assert_eq!(json["event"], serde_json::json!({"event": "initialize"}));
    }

    #[test]
    fn protocol_version_accessor_matches_every_variant() {
        assert_eq!(
            ClientMessage::Ping {
                protocol_version: 7
            }
            .protocol_version(),
            7
        );
        assert_eq!(
            ServerMessage::Error {
                protocol_version: 9,
                message: "x".to_string()
            }
            .protocol_version(),
            9
        );
    }
}
