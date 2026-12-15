//! Which of the user's own customers a harness, or one agent of it, works for.
//!
//! An SDK run says so itself (`session(customer=...)`). A harness cannot:
//! Claude Code, Codex and the rest know nothing of the operator's customers. So
//! the operator says it once in `config.json`:
//!
//! ```json
//! { "collector": { "sources": { "claude": {
//!     "customer": "acme",
//!     "agent_customers": { "claude-billing-api": "globex" }
//! } } } }
//! ```
//!
//! and every event from that harness (or that agent id) carries `customer`,
//! which Cloud reads before anything else the event carries. Stamped in
//! [`crate::spool::SpoolWriter::push`], the one point every transcript and hook
//! event passes through, after the agent id is namespaced, so `agent_customers`
//! is keyed by the agent id Cloud shows.
//!
//! What the operator configured wins: the event's own `customer_id`,
//! `tenant_id` or `account_id` stay as they are, and Cloud reads `customer`
//! before them. Only an event that already carries `customer` (an SDK run that
//! named its customer itself) keeps it.
//!
//! `FAILPROOFAI_<HARNESS>_CUSTOMER` overrides the file's `customer`, the same
//! env → file precedence as `extra_paths`.

use std::collections::BTreeMap;
use std::sync::RwLock;

use serde_json::{Map, Value};

use crate::config::Settings;

/// The payload field the daemon writes: the one Cloud reads first, and the
/// one the SDKs write for a customer someone configured.
pub const FIELD: &str = "customer";

/// Cloud cuts ids to this many characters; a longer one is a mistake.
pub const MAX_CHARS: usize = 128;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Customers {
    by_harness: BTreeMap<String, String>,
    /// Keyed by (harness, agent id): two harnesses can derive the same agent
    /// id (a Claude extra path labelled `goose` and Goose itself), and each
    /// keeps its own assignment.
    by_agent: BTreeMap<(String, String), String>,
}

/// A usable id, or `None`: trimmed, non-empty, at most [`MAX_CHARS`].
pub fn clean(raw: &str) -> Option<String> {
    let s = raw.trim();
    (!s.is_empty() && s.chars().count() <= MAX_CHARS).then(|| s.to_string())
}

impl Customers {
    /// What `settings` configures, with the environment overrides applied.
    /// `harnesses` is the daemon's harness list, so an env override works for a
    /// harness with no table in the file.
    pub fn from_settings(settings: &Settings, harnesses: &[&str]) -> Self {
        let mut out = Customers::default();
        for (harness, source) in &settings.sources {
            if let Some(c) = source.customer.as_deref().and_then(clean) {
                out.by_harness.insert(harness.clone(), c);
            }
            for (agent, customer) in &source.agent_customers {
                // An agent id is a key, not a customer id: no length cap, or a
                // long labelled id would be accepted by the CLI and never match.
                let agent = agent.trim();
                if let (false, Some(c)) = (agent.is_empty(), clean(customer)) {
                    out.by_agent.insert((harness.clone(), agent.to_string()), c);
                }
            }
        }
        for harness in harnesses {
            let var = format!(
                "FAILPROOFAI_{}_CUSTOMER",
                harness.to_ascii_uppercase().replace('-', "_")
            );
            if let Some(c) = std::env::var(&var).ok().as_deref().and_then(clean) {
                out.by_harness.insert((*harness).to_string(), c);
            }
        }
        out
    }

    pub fn is_empty(&self) -> bool {
        self.by_harness.is_empty() && self.by_agent.is_empty()
    }

    /// One line per configured customer, for the daemon's startup log.
    pub fn describe(&self) -> Vec<String> {
        let mut lines: Vec<String> = self
            .by_harness
            .iter()
            .map(|(h, c)| format!("{h}: events carry customer {c:?}"))
            .collect();
        lines.extend(
            self.by_agent
                .iter()
                .map(|((h, a), c)| format!("{h} agent {a}: events carry customer {c:?}")),
        );
        lines
    }

    /// The customer for an event from `prefix`'s writer: its agent's, else its
    /// harness's. `prefix` is the writer's source kind (`claude`,
    /// `claude-subagent`, `openclaw-sqlite`, `hooks`, …).
    fn customer_for(&self, prefix: &str, event: &Map<String, Value>) -> Option<&str> {
        let agent = event.get("agent_id").and_then(Value::as_str);
        // No harness key has a hyphen of its own, so the first part names it:
        // `claude-subagent` → `claude`, `openclaw-sqlite` → `openclaw`.
        let first = |s: &str| s.split('-').next().unwrap_or(s).to_string();
        let harness = if prefix == "hooks" {
            // A hook row's agent id is `<integration>-<project>` (or the bare
            // integration); only self-reports carry `integration` itself.
            match event.get("integration").and_then(Value::as_str) {
                Some(i) => i.to_string(),
                None => first(agent?),
            }
        } else {
            first(prefix)
        };
        if let Some(agent) = agent
            && let Some(c) = self.by_agent.get(&(harness.clone(), agent.to_string()))
        {
            return Some(c);
        }
        self.by_harness.get(&harness).map(String::as_str)
    }

    /// Write [`FIELD`] on `event` unless it already carries one.
    pub fn stamp(&self, prefix: &str, event: &mut Map<String, Value>) {
        if self.is_empty() || names_a_customer(event) {
            return;
        }
        if let Some(c) = self.customer_for(prefix, event) {
            let c = c.to_string();
            event.insert(FIELD.into(), Value::String(c));
        }
    }
}

/// An event names its customer when [`FIELD`] holds a non-empty string or a
/// number. A null or blank one names none, and is filled. Its other fields
/// (`customer_id`, `account_id`, …) do not count: what the operator configured
/// beats them.
fn names_a_customer(event: &Map<String, Value>) -> bool {
    match event.get(FIELD) {
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(Value::Number(_)) => true,
        _ => false,
    }
}

/// The map every writer stamps from. Replaced whole on each collector cycle,
/// which is also when a changed `config.json` takes effect.
static CURRENT: RwLock<Option<Customers>> = RwLock::new(None);

pub fn install(customers: Customers) {
    if let Ok(mut slot) = CURRENT.write() {
        *slot = (!customers.is_empty()).then_some(customers);
    }
}

/// Stamp `event` from the installed map; nothing when none is configured.
pub fn stamp(prefix: &str, event: &mut Value) {
    let Some(obj) = event.as_object_mut() else {
        return;
    };
    if let Ok(slot) = CURRENT.read()
        && let Some(customers) = slot.as_ref()
    {
        customers.stamp(prefix, obj);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn settings(raw: &str) -> Settings {
        serde_json::from_str(raw).expect("settings")
    }

    fn customers() -> Customers {
        Customers::from_settings(
            &settings(
                r#"{"sources":{
                    "claude":{"customer":" acme ","agent_customers":{"claude-billing":"globex"}},
                    "codex":{"extra_paths":["/srv/x"]},
                    "hermes":{"customer":"   "}
                }}"#,
            ),
            &[],
        )
    }

    fn stamped(prefix: &str, event: Value) -> Value {
        let mut e = event;
        customers().stamp(prefix, e.as_object_mut().unwrap());
        e
    }

    #[test]
    fn a_harness_customer_lands_on_its_events_and_its_subagents() {
        let e = stamped("claude", json!({"agent_id":"claude-web"}));
        assert_eq!(e["customer"], "acme");
        let e = stamped("claude-subagent", json!({"agent_id":"claude-web"}));
        assert_eq!(e["customer"], "acme");
    }

    #[test]
    fn an_agent_customer_beats_its_harness() {
        let e = stamped("claude", json!({"agent_id":"claude-billing"}));
        assert_eq!(e["customer"], "globex");
    }

    #[test]
    fn hook_rows_use_their_integration() {
        let e = stamped(
            "hooks",
            json!({"agent_id":"claude-web","integration":"claude"}),
        );
        assert_eq!(e["customer"], "acme");
        let e = stamped(
            "hooks",
            json!({"agent_id":"codex-web","integration":"codex"}),
        );
        assert!(e.get("customer").is_none());
    }

    #[test]
    fn hook_rows_without_integration_use_their_agent_id() {
        // Ordinary hook events and allow aggregates carry no `integration`.
        let e = stamped(
            "hooks",
            json!({"agent_id":"claude-web","type":"hook_completed"}),
        );
        assert_eq!(e["customer"], "acme");
        let e = stamped("hooks", json!({"agent_id":"claude"}));
        assert_eq!(e["customer"], "acme");
        let e = stamped("hooks", json!({"agent_id":"claude-billing"}));
        assert_eq!(e["customer"], "globex");
        assert!(
            stamped("hooks", json!({"agent_id":"codex-web"}))
                .get("customer")
                .is_none()
        );
        assert!(stamped("hooks", json!({})).get("customer").is_none());
    }

    #[test]
    fn an_agent_customer_belongs_to_its_harness() {
        let c = Customers::from_settings(
            &settings(
                r#"{"sources":{
                    "claude":{"agent_customers":{"goose-claude-web":"acme"}},
                    "goose":{"agent_customers":{"goose-claude-web":"globex"}}
                }}"#,
            ),
            &[],
        );
        let mut e = json!({"agent_id":"goose-claude-web"});
        c.stamp("claude", e.as_object_mut().unwrap());
        assert_eq!(e["customer"], "acme");
        let mut e = json!({"agent_id":"goose-claude-web"});
        c.stamp("goose", e.as_object_mut().unwrap());
        assert_eq!(e["customer"], "globex");
    }

    #[test]
    fn a_long_agent_id_still_matches() {
        let long = format!("{}-claude-web", "x".repeat(MAX_CHARS));
        let raw =
            format!(r#"{{"sources":{{"claude":{{"agent_customers":{{"{long}":"acme"}}}}}}}}"#);
        let c = Customers::from_settings(&settings(&raw), &[]);
        let mut e = json!({"agent_id": long});
        c.stamp("claude", e.as_object_mut().unwrap());
        assert_eq!(e["customer"], "acme");
    }

    #[test]
    fn the_configured_customer_beats_the_events_own_fields_which_stay() {
        let e = stamped(
            "claude",
            json!({"agent_id":"claude-web","customer_id":"c-42","account_id":66843}),
        );
        assert_eq!(e["customer"], "acme");
        assert_eq!(e["customer_id"], "c-42");
        assert_eq!(e["account_id"], 66843);
    }

    #[test]
    fn an_event_that_carries_its_own_customer_keeps_it() {
        for own in [json!("sdk-set"), json!(66843)] {
            let e = stamped(
                "claude",
                json!({"agent_id":"claude-web","customer":own.clone()}),
            );
            assert_eq!(e["customer"], own);
        }
        // A blank or null one names none, and is filled.
        let e = stamped("claude", json!({"agent_id":"claude-web","customer":" "}));
        assert_eq!(e["customer"], "acme");
        let e = stamped("claude", json!({"agent_id":"claude-web","customer":null}));
        assert_eq!(e["customer"], "acme");
    }

    #[test]
    fn harnesses_without_a_customer_and_blank_ones_stamp_nothing() {
        assert!(
            stamped("codex", json!({"agent_id":"codex-x"}))
                .get("customer")
                .is_none()
        );
        assert!(
            stamped("hermes", json!({"agent_id":"hermes-x"}))
                .get("customer")
                .is_none()
        );
        assert!(Customers::from_settings(&settings("{}"), &[]).is_empty());
    }

    #[test]
    fn ids_are_trimmed_and_bounded() {
        assert_eq!(clean("  a  ").as_deref(), Some("a"));
        assert_eq!(clean("   "), None);
        assert_eq!(
            clean(&"x".repeat(MAX_CHARS)).map(|s| s.len()),
            Some(MAX_CHARS)
        );
        assert_eq!(clean(&"x".repeat(MAX_CHARS + 1)), None);
    }
}
