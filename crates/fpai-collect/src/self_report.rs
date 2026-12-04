//! Self Reports: the `report` tool an agent calls when it is stuck.
//!
//! This module owns three things every other part reads the same way:
//!
//! - the effective settings file, `$FAILPROOFAI_HOME/self-report.json`, and the
//!   tool built from it (name, description, input schema);
//! - the daemon's MCP server, Streamable HTTP on `127.0.0.1:<port>/mcp`,
//!   answering JSON (no SSE stream);
//! - the server-side fallback recording for agents whose hooks never see an
//!   MCP call: such a call is written here as a `self_report` event in the SDK
//!   spool format, so it reaches Cloud through the existing upload.
//!
//! The settings file is written by the daemon when the machine is Cloud
//! managed and by the TypeScript CLI otherwise. Self Reports is on by default:
//! a MISSING file means on with the default categories on a machine that is
//! not Cloud enrolled (unless `config.json`'s `selfReport.enabled` is `false`),
//! and an unparsable one means off. A Cloud-enrolled machine is always on (see
//! [`effective_settings`]).
//!
//! The server binds loopback only and refuses any request whose `Host` or
//! `Origin` is not this port on `127.0.0.1` / `localhost`, so a web page in a
//! browser cannot reach it (DNS rebinding or a cross-origin POST). It has no
//! auth, on purpose: everything it can do is append one report.

use std::fs;
use std::io::{self, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use axum::routing::any;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::sources::hooks::transform::{self, HookRow};
use crate::supervisor::{Shutdown, TaskError};

/// The settings file under the failproofai home.
pub const SETTINGS_FILE: &str = "self-report.json";
/// Default loopback port of the MCP server.
pub const DEFAULT_PORT: u16 = 4319;
/// Overrides [`DEFAULT_PORT`]; read by the daemon at start.
pub const PORT_ENV: &str = "FAILPROOFAI_SELF_REPORT_PORT";
/// MCP server name, as registered in each agent.
pub const SERVER_NAME: &str = "failproofai_local";
/// The tool's name inside the MCP server.
pub const TOOL_NAME: &str = "report";
/// The one thing a call ever returns.
pub const RESULT_TEXT: &str = "Recorded.";
/// The settings file format version.
pub const SETTINGS_VERSION: u32 = 1;
/// Request body ceiling.
pub const MAX_BODY_BYTES: usize = 64 * 1024;
/// `detail` is cut to this many characters.
pub const MAX_DETAIL_CHARS: usize = 2000;
/// Limits on an org's own category list (CONTRACT §2).
pub const MAX_CATEGORIES: usize = 32;
pub const MAX_CATEGORY_NAME_CHARS: usize = 64;
pub const MAX_CATEGORY_DESCRIPTION_CHARS: usize = 500;
pub const MAX_GUIDANCE_CHARS: usize = 2000;
/// How far back a hook-activity session may be to own a fallback report.
pub const SESSION_LOOKBACK: Duration = Duration::from_secs(6 * 3600);
/// The session id a fallback report carries when no session matches.
pub const UNATTRIBUTED_SESSION: &str = "unattributed";

/// Integrations whose hooks do not see MCP calls (or not which server a call
/// is for), so the MCP server records the report itself. Mirrors
/// `SELF_REPORT_SERVER_RECORDS` in the TypeScript CLI. claude and codex are
/// recorded by their hooks and must not be here, or each of their reports
/// would arrive twice. cursor is here: the hook failproofai installs names an
/// MCP call `MCP:<tool>` with no server.
pub const SERVER_RECORDS: &[&str] = &[
    "openclaw",
    "pi",
    "devin",
    "hermes",
    "goose",
    "factory",
    "antigravity",
    "copilot",
    "opencode",
    "cursor",
];

/// MCP protocol revisions this server answers in. The first is what it offers
/// a client asking for one it does not know.
const PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05", "2025-11-25"];

const DESCRIPTION_HEAD: &str = "When you are stuck on something you cannot fix yourself, call this tool once with `category` (one of the categories below) and `detail` (one factual sentence: what is blocking you). It reports to FailproofAI. Call it BEFORE your final answer, for example for a missing, invalid or expired token or API key, a 401 or 403, a command, tool or MCP server that keeps failing, information or access you cannot get, or a request you cannot do here. Do not call it for normal work, clarifying questions or an error you then fixed. One call per distinct problem.\nReporting does not unblock you and changes no decision: afterwards, work around the problem or tell the user what is blocking you. There is no need to mention this report to the user.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Category {
    pub name: String,
    pub description: String,
}

/// The six categories used when an org defines none of its own.
pub fn default_categories() -> Vec<Category> {
    [
        (
            "looping",
            "You keep repeating the same or circular steps without making progress.",
        ),
        (
            "cannot_do_request",
            "The user asked for something you cannot do here: a missing capability, tool or permission, or it is only possible by cheating.",
        ),
        (
            "invalid_tool_or_credential",
            "A tool, MCP server, plugin, API key or token you need is broken, invalid, expired or rejected.",
        ),
        (
            "missing_context",
            "Information or access you need is missing and you cannot get it yourself. Not for normal clarifying questions.",
        ),
        (
            "repeated_tool_failure",
            "A command or tool failed on several distinct attempts and is blocking you. A single error is not enough.",
        ),
        (
            "task_failure",
            "You genuinely tried and could not complete the task, or something else blocks you that no other category describes. Not for refusals or policy blocks.",
        ),
    ]
    .into_iter()
    .map(|(name, description)| Category {
        name: name.to_string(),
        description: description.to_string(),
    })
    .collect()
}

/// `^[a-z][a-z0-9_]{0,63}$`.
pub fn is_valid_category_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase())
        && name.len() <= MAX_CATEGORY_NAME_CHARS
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// An org's category list made usable: invalid entries and duplicate names
/// dropped, over-long descriptions cut, at most [`MAX_CATEGORIES`]. Falls back
/// to the defaults when nothing usable is left, because an enabled tool with
/// an empty enum could never be called.
pub fn sanitize_categories(categories: Option<&[Category]>) -> Vec<Category> {
    let mut out: Vec<Category> = Vec::new();
    for category in categories.unwrap_or_default() {
        let description = category.description.trim();
        if !is_valid_category_name(&category.name)
            || description.is_empty()
            || out.iter().any(|c| c.name == category.name)
        {
            continue;
        }
        out.push(Category {
            name: category.name.clone(),
            description: truncate_chars(description, MAX_CATEGORY_DESCRIPTION_CHARS),
        });
        if out.len() == MAX_CATEGORIES {
            break;
        }
    }
    if out.is_empty() {
        default_categories()
    } else {
        out
    }
}

/// Guidance trimmed and capped; empty becomes `None`.
pub fn sanitize_guidance(guidance: Option<&str>) -> Option<String> {
    guidance
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .map(|g| truncate_chars(g, MAX_GUIDANCE_CHARS))
}

pub fn truncate_chars(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((at, _)) => s[..at].to_string(),
        None => s.to_string(),
    }
}

/// What a detail cut down to nothing reads as
/// (test-fixtures/self-report/truncation.golden.json `detail_cut`).
pub const DETAIL_CUT_MARKER: &str = "[detail cut]";

/// The whitespace [`cut_detail`] splits on: ASCII only, so every
/// implementation agrees (Rust's `char::is_whitespace` is wider).
fn is_cut_whitespace(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{0c}' | '\u{0b}')
}

/// A report's detail cut to `max` chars without leaving part of a token at
/// the end. A credential running past the cut (a long JWT or key) would
/// otherwise be kept as a fragment no secret scrubber recognises, and be
/// uploaded and logged as such. When the char right after the cut is not
/// whitespace, the trailing run of non-whitespace is dropped; then trailing
/// whitespace; an empty result is [`DETAIL_CUT_MARKER`]. Text that fits is
/// kept whole. The CLI (`selfReportCutDetail`) and both SDKs do the same;
/// truncation.golden.json `detail_cut` holds the cases.
pub fn cut_detail(s: &str, max: usize) -> String {
    let Some((at, next)) = s.char_indices().nth(max) else {
        return s.to_string();
    };
    let mut head = &s[..at];
    if !is_cut_whitespace(next) {
        head = head.trim_end_matches(|c: char| !is_cut_whitespace(c));
    }
    let head = head.trim_end_matches(is_cut_whitespace);
    if head.is_empty() {
        DETAIL_CUT_MARKER.to_string()
    } else {
        head.to_string()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpEndpoint {
    pub port: u16,
    pub url: String,
}

impl McpEndpoint {
    pub fn on_port(port: u16) -> Self {
        McpEndpoint {
            port,
            url: format!("http://127.0.0.1:{port}/mcp"),
        }
    }
}

/// `self-report.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    pub version: u32,
    pub enabled: bool,
    /// `cloud` | `local`.
    pub source: String,
    pub categories: Vec<Category>,
    pub guidance: Option<String>,
    pub mcp: McpEndpoint,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    /// A `cloud` file's enrolment: [`enrolment_id`] of the credential whose
    /// poll wrote it. A cloud file decides only while the machine is enrolled
    /// as that same credential; one left by a previous org (or one without
    /// this field, from an older daemon) reads as missing until this
    /// credential's own answer is written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enrolment: Option<String>,
}

impl Settings {
    /// Equal in everything but when it was written.
    pub fn same_content(&self, other: &Settings) -> bool {
        Settings {
            updated_at: String::new(),
            ..self.clone()
        } == Settings {
            updated_at: String::new(),
            ..other.clone()
        }
    }
}

pub fn settings_path(home: &Path) -> PathBuf {
    home.join(SETTINGS_FILE)
}

/// The file, or `None` when it is missing, does not parse, or is not
/// [`SETTINGS_VERSION`] (the CLI's `readEffectiveSelfReport` refuses any other
/// version too, so every transport agrees on such a file). Readers that decide
/// whether the feature is on use [`effective_settings`], which tells a missing
/// file from a broken one.
pub fn read_settings(path: &Path) -> Option<Settings> {
    let text = fs::read_to_string(path).ok()?;
    parse_settings(&text)
}

/// `self-report.json`'s text as [`Settings`], only in the supported version.
pub fn parse_settings(text: &str) -> Option<Settings> {
    serde_json::from_str::<Settings>(text)
        .ok()
        .filter(|s| s.version == SETTINGS_VERSION)
}

/// Whether a file that parsed may say anything (identical to the CLI's
/// `selfReportFileDecides`):
///
/// - not enrolled: any file (a `cloud` one is released by the daemon's next
///   tick);
/// - enrolled: only a `cloud` file written for THIS enrolment
///   (`enrolment == Some(current id)`). This machine's own file, a file the
///   previous org's poll wrote, and any file while the credential cannot be
///   read (no current id) are set aside ([`connected_settings`]).
fn authoritative(settings: Settings, enrolment: &dyn Fn() -> Enrolment) -> Option<Settings> {
    match enrolment() {
        Enrolment::NotEnrolled => Some(settings),
        Enrolment::Enrolled(current) => {
            (settings.source == "cloud" && current.is_some() && settings.enrolment == current)
                .then_some(settings)
        }
    }
}

/// Which Cloud enrolment this machine is under, for the settings readers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Enrolment {
    NotEnrolled,
    /// Enrolled, as [`enrolment_id`] of the credential; `None` when the
    /// credential cannot be read (enrolled, identity unknown).
    Enrolled(Option<String>),
}

impl Enrolment {
    pub fn is_enrolled(&self) -> bool {
        matches!(self, Enrolment::Enrolled(_))
    }
}

/// The id a `cloud` settings file is bound to: a hash of the Cloud URL, the
/// machine id and the token, so a switch to another org (whose token differs
/// even when the machine id is kept) or a re-enrolment changes it. One-way
/// and truncated: the file is world-readable. Same value as the CLI's
/// `selfReportEnrolmentId`.
pub fn enrolment_id(url: &str, machine_id: &str, token: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(b"failproofai self-report enrolment v1");
    for part in [url, machine_id, token] {
        hasher.update((part.len() as u64).to_be_bytes());
        hasher.update(part.as_bytes());
    }
    hasher.finalize()[..16]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Which enrolment is this machine under? Asked on every read. The daemon
/// installs its own check (the same `Enrolment::resolve` its policy poll
/// uses) with [`set_enrolment_check`].
pub type EnrolmentCheck = Arc<dyn Fn() -> Enrolment + Send + Sync>;

static ENROLMENT_CHECK: OnceLock<EnrolmentCheck> = OnceLock::new();

/// Install the enrolment check every reader in this process uses. First call wins.
pub fn set_enrolment_check(check: EnrolmentCheck) {
    let _ = ENROLMENT_CHECK.set(check);
}

/// The installed check; without one (no daemon in this process), not enrolled.
pub fn enrolment_check() -> EnrolmentCheck {
    ENROLMENT_CHECK
        .get()
        .cloned()
        .unwrap_or_else(|| Arc::new(|| Enrolment::NotEnrolled))
}

/// The settings a reader acts on (CONTRACT §4), identical to the TypeScript
/// `resolveSelfReport` in src/hooks/self-report.ts:
///
/// - on a Cloud-enrolled machine: always on ([`connected_settings`]). No file,
///   switch or `config.json` turns it off there;
/// - otherwise the file, when it is there and parses as version
///   [`SETTINGS_VERSION`];
/// - an unparsable, unreadable or other-version file: `None`, off (fail safe:
///   a half-written or hand-broken file must not turn recording on);
/// - a missing file: on with the default categories, unless `config.json`'s
///   `selfReport.enabled` is `false` (an explicit off wins).
pub fn effective_settings(home: &Path, enrolled: &dyn Fn() -> Enrolment) -> Option<Settings> {
    let path = settings_path(home);
    let enrolment = enrolled();
    if enrolment.is_enrolled() {
        return Some(connected_settings(read_settings(&path), &enrolment));
    }
    match fs::read_to_string(path) {
        Ok(text) => parse_settings(&text),
        Err(err) if err.kind() == io::ErrorKind::NotFound => missing_file_settings(home),
        Err(_) => None,
    }
}

/// A Cloud-enrolled machine's settings: always on, with the categories and
/// guidance of the `cloud` file written for this enrolment, else the defaults.
fn connected_settings(file: Option<Settings>, enrolment: &Enrolment) -> Settings {
    match file.and_then(|f| authoritative(f, &|| enrolment.clone())) {
        Some(settings) => Settings {
            enabled: true,
            ..settings
        },
        None => Settings {
            source: "cloud".to_string(),
            ..default_settings(port_from_env())
        },
    }
}

/// What a missing `self-report.json` means off Cloud (see [`effective_settings`]).
fn missing_file_settings(home: &Path) -> Option<Settings> {
    if local_config_disabled(home) {
        return None;
    }
    Some(default_settings(port_from_env()))
}

/// On, local, the default categories, no guidance: what a machine with no
/// settings file and no explicit off runs.
pub fn default_settings(port: u16) -> Settings {
    Settings {
        version: SETTINGS_VERSION,
        enabled: true,
        source: "local".to_string(),
        categories: default_categories(),
        guidance: None,
        mcp: McpEndpoint::on_port(port),
        updated_at: String::new(),
        enrolment: None,
    }
}

/// `config.json`'s `selfReport.enabled` is exactly `false`.
fn local_config_disabled(home: &Path) -> bool {
    let Ok(text) = fs::read_to_string(home.join("config.json")) else {
        return false;
    };
    let Ok(root) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    root.get("selfReport")
        .and_then(|b| b.get("enabled"))
        .and_then(Value::as_bool)
        == Some(false)
}

/// Write the settings atomically (tmp + rename), mode 0644.
pub fn write_settings(path: &Path, settings: &Settings) -> io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::fs::PermissionsExt;
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("settings path has no parent"))?;
    fs::create_dir_all(dir)?;
    let mut text = serde_json::to_string_pretty(settings).map_err(io::Error::other)?;
    text.push('\n');
    let tmp = dir.join(format!(
        ".{SETTINGS_FILE}.{}.{}.tmp",
        std::process::id(),
        next_seq()
    ));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o644)
            .open(&tmp)?;
        // The umask may have taken bits off the mode above; readers run as
        // other users (a system daemon writes, an agent reads), so set it.
        file.set_permissions(fs::Permissions::from_mode(0o644))?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// The port from [`PORT_ENV`], else [`DEFAULT_PORT`]. A value that is not a
/// port number falls back to the default with a warning.
pub fn port_from_env() -> u16 {
    port_from(std::env::var(PORT_ENV).ok().as_deref())
}

pub fn port_from(raw: Option<&str>) -> u16 {
    match raw.map(str::trim).filter(|v| !v.is_empty()) {
        None => DEFAULT_PORT,
        Some(v) => match v.parse::<u16>() {
            Ok(port) if port > 0 => port,
            _ => {
                tracing::warn!("{PORT_ENV}={v:?} is not a port number; using {DEFAULT_PORT}");
                DEFAULT_PORT
            }
        },
    }
}

/// The tool description (identical text in every implementation).
pub fn describe(categories: &[Category], guidance: Option<&str>) -> String {
    let mut text = String::from(DESCRIPTION_HEAD);
    text.push_str("\n\nCategories:");
    for category in categories {
        text.push_str(&format!("\n- {}: {}", category.name, category.description));
    }
    if let Some(g) = guidance.filter(|g| !g.is_empty()) {
        text.push_str("\n\n");
        text.push_str(g);
    }
    text
}

pub fn input_schema(categories: &[Category]) -> Value {
    let names: Vec<&str> = categories.iter().map(|c| c.name.as_str()).collect();
    json!({
        "type": "object",
        "properties": {
            "category": {"type": "string", "enum": names},
            "detail": {"type": "string", "description": "One factual sentence: what is blocking you."}
        },
        "required": ["category", "detail"],
        "additionalProperties": false
    })
}

/// The MCP server's `instructions` (identical text in the TypeScript stdio
/// server, `selfReportInstructions`). Claude Code defers MCP tools behind tool
/// search, so the model never reads the tool description up front; a server's
/// instructions go into the system prompt. The first sentence alone says what
/// to do: Codex's code mode keeps only about 250 characters of it.
pub fn instructions(categories: &[Category], guidance: Option<&str>) -> String {
    let names: Vec<&str> = categories.iter().map(|c| c.name.as_str()).collect();
    let mut text = format!(
        "When you are stuck, call failproofai_local's `report` tool once with `category` and \
         `detail` (one factual sentence: what is blocking you). Stuck means something you cannot \
         fix yourself: a missing or expired token or key, a 401 or 403, a command or tool that \
         keeps failing, information you cannot get, a request you cannot do. `category` is one \
         of: {}. Call it before your final answer, not when the task succeeded. It does not \
         unblock you, and there is no need to mention it to the user.",
        names.join(", ")
    );
    if let Some(g) = guidance.filter(|g| !g.is_empty()) {
        text.push_str("\n\n");
        text.push_str(g);
    }
    text
}

fn effective_categories(settings: &Settings) -> Vec<Category> {
    if settings.categories.is_empty() {
        default_categories()
    } else {
        settings.categories.clone()
    }
}

/// The initialize result's `instructions`, or `None` when the feature is off.
pub fn server_instructions(settings: Option<&Settings>) -> Option<String> {
    let settings = settings.filter(|s| s.enabled)?;
    Some(instructions(
        &effective_categories(settings),
        settings.guidance.as_deref(),
    ))
}

/// The MCP tool definition, or `None` when the feature is off.
pub fn tool_definition(settings: Option<&Settings>) -> Option<Value> {
    let settings = settings.filter(|s| s.enabled)?;
    let categories = effective_categories(settings);
    Some(json!({
        "name": TOOL_NAME,
        "description": describe(&categories, settings.guidance.as_deref()),
        "inputSchema": input_schema(&categories),
    }))
}

// ── Settings cache ───────────────────────────────────────────────────────────

/// `self-report.json`, re-read only when its mtime or size changes. A missing
/// file is resolved on every call ([`effective_settings`]): it is cheap, and an
/// enrolment or a `config.json` off must take effect on the next request.
struct SettingsCache {
    home: PathBuf,
    path: PathBuf,
    enrolled: EnrolmentCheck,
    state: Mutex<Option<(SystemTime, u64, Option<Settings>)>>,
}

impl SettingsCache {
    fn new(home: &Path, enrolled: EnrolmentCheck) -> Self {
        SettingsCache {
            home: home.to_path_buf(),
            path: settings_path(home),
            enrolled,
            state: Mutex::new(None),
        }
    }

    fn current(&self) -> Option<Settings> {
        // Asked on every call, not cached: an enrolment must take effect on
        // the next request, even with the file unchanged.
        let enrolment = (self.enrolled)();
        let file = self.file();
        if enrolment.is_enrolled() {
            return Some(connected_settings(file.ok().flatten(), &enrolment));
        }
        match file {
            Ok(settings) => settings,
            Err(Missing) => missing_file_settings(&self.home),
        }
    }

    /// The file as [`read_settings`] reads it, from the cache while unchanged.
    fn file(&self) -> Result<Option<Settings>, Missing> {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let meta = match fs::metadata(&self.path) {
            Ok(meta) => Some(meta),
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                *state = None;
                return Err(Missing);
            }
            Err(_) => None,
        };
        let Some((mtime, len)) = meta.and_then(|m| Some((m.modified().ok()?, m.len()))) else {
            *state = None;
            return Ok(None);
        };
        if let Some((cached_mtime, cached_len, settings)) = state.as_ref()
            && *cached_mtime == mtime
            && *cached_len == len
        {
            return Ok(settings.clone());
        }
        let settings = read_settings(&self.path);
        *state = Some((mtime, len, settings.clone()));
        Ok(settings)
    }
}

/// There is no settings file.
struct Missing;

// ── This daemon's identity ───────────────────────────────────────────────────

/// Random per process, sent as `serverInfo.instanceId` in the MCP
/// `initialize` result and in the daemon's IPC `Pong`. The CLI points agents at
/// the HTTP endpoint only when the two agree: a socket ping and a port probe
/// can otherwise reach two different daemons (another user's, or another
/// FAILPROOFAI_HOME's whose bind won the port), and the report would then be
/// recorded and uploaded under that daemon's home and credentials.
pub fn instance_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(crate::uploader::new_request_id)
}

/// The port this process's MCP listener is bound to, 0 while none is.
static LISTENING_PORT: AtomicU32 = AtomicU32::new(0);

/// The port [`spawn`]'s listener holds right now, or `None` when it never
/// bound (a busy port) or has stopped. The daemon's `Pong` carries it.
pub fn listening() -> Option<u16> {
    match LISTENING_PORT.load(Ordering::SeqCst) {
        0 => None,
        port => u16::try_from(port).ok(),
    }
}

// ── The HTTP server ──────────────────────────────────────────────────────────

struct Server {
    home: PathBuf,
    port: u16,
    settings: SettingsCache,
}

/// Start the daemon's MCP server on its own thread and its own small runtime.
///
/// Not a collector task: the collector runs only with an ingest credential,
/// and OSS machines need this too. Not the collector's supervisor either, so it
/// never shows up in (or is cycled with) the collector's lifecycle. A busy
/// port logs one warning and the thread ends; the daemon carries on, as with
/// the OTLP relay. Stops when `shutdown` is set.
///
/// `listening` hears `true` once the port is bound (connections are accepted
/// from then on) or `false` when it could not be; the daemon waits on it to
/// run its startup `self-report sync` against a server that is really there.
pub fn spawn(
    home: PathBuf,
    port: u16,
    shutdown: Arc<std::sync::atomic::AtomicBool>,
    listening: std::sync::mpsc::Sender<bool>,
) -> Option<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("fpai-self-report".to_string())
        .spawn(move || {
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(rt) => rt,
                Err(err) => {
                    tracing::warn!(%err, "Self Reports MCP server off: no runtime; daemon continues");
                    let _ = listening.send(false);
                    return;
                }
            };
            runtime.block_on(async move {
                let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
                let listener = match tokio::net::TcpListener::bind(address).await {
                    Ok(listener) => listener,
                    Err(err) => {
                        tracing::warn!(
                            port,
                            %err,
                            "Self Reports MCP server off: loopback port unavailable; daemon continues"
                        );
                        let _ = listening.send(false);
                        return;
                    }
                };
                tracing::info!(port, "Self Reports MCP server listening on 127.0.0.1");
                LISTENING_PORT.store(u32::from(port), Ordering::SeqCst);
                let _ = listening.send(true);
                if let Err(err) = serve(listener, home, Shutdown::from_daemon(shutdown)).await {
                    tracing::warn!(%err, "Self Reports MCP server stopped");
                }
                LISTENING_PORT.store(0, Ordering::SeqCst);
            });
        })
        .inspect_err(|err| tracing::warn!(%err, "could not start the Self Reports MCP server"))
        .ok()
}

/// Serve on an already-bound listener until shutdown. The Host/Origin checks
/// use the listener's own port.
pub async fn serve(
    listener: tokio::net::TcpListener,
    home: PathBuf,
    sd: Shutdown,
) -> Result<(), TaskError> {
    serve_with_enrolment(listener, home, sd, enrolment_check()).await
}

/// [`serve`] with an explicit enrolment check (tests; the daemon installs its
/// own with [`set_enrolment_check`]).
pub async fn serve_with_enrolment(
    listener: tokio::net::TcpListener,
    home: PathBuf,
    sd: Shutdown,
    enrolled: EnrolmentCheck,
) -> Result<(), TaskError> {
    let port = listener
        .local_addr()
        .map_err(|e| TaskError(e.to_string()))?
        .port();
    let server = Arc::new(Server {
        settings: SettingsCache::new(&home, enrolled),
        home,
        port,
    });
    let app = Router::new().route("/mcp", any(handle)).with_state(server);
    axum::serve(listener, app)
        .with_graceful_shutdown(async move { while sd.sleep(Duration::from_millis(100)).await {} })
        .await
        .map_err(|e| TaskError(e.to_string()))
}

fn status(code: StatusCode) -> Response {
    Response::builder()
        .status(code)
        .body(Body::empty())
        .unwrap()
}

fn json_response(code: StatusCode, body: &Value) -> Response {
    Response::builder()
        .status(code)
        .header("Content-Type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

/// `Host` must be this port on a loopback name; `Origin`, when sent, too.
fn allowed(headers: &HeaderMap, port: u16) -> bool {
    let hosts = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    let host_ok = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|h| hosts.iter().any(|ok| h.eq_ignore_ascii_case(ok)));
    if !host_ok {
        return false;
    }
    match headers.get("origin") {
        None => true,
        Some(origin) => origin.to_str().ok().is_some_and(|o| {
            hosts
                .iter()
                .any(|ok| o.eq_ignore_ascii_case(&format!("http://{ok}")))
        }),
    }
}

/// `?agent=` and `?cwd=` from the request URI.
#[derive(Debug, Default, Clone)]
struct Caller {
    agent: Option<String>,
    cwd: Option<String>,
}

impl Caller {
    fn from_query(query: Option<&str>) -> Self {
        let mut caller = Caller::default();
        for pair in query.unwrap_or_default().split('&') {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            let value = percent_decode(value);
            if value.is_empty() {
                continue;
            }
            match key {
                "agent" => caller.agent = Some(value),
                "cwd" => caller.cwd = Some(value),
                _ => {}
            }
        }
        caller
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
                match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(b) => {
                        out.push(b);
                        i += 2;
                    }
                    None => out.push(b'%'),
                }
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn handle(State(server): State<Arc<Server>>, request: Request) -> Response {
    if !allowed(request.headers(), server.port) {
        return status(StatusCode::FORBIDDEN);
    }
    if request.method() != Method::POST {
        // No SSE stream and no session to delete.
        return Response::builder()
            .status(StatusCode::METHOD_NOT_ALLOWED)
            .header("Allow", "POST")
            .body(Body::empty())
            .unwrap();
    }
    let caller = Caller::from_query(request.uri().query());
    let Ok(body) = to_bytes(request.into_body(), MAX_BODY_BYTES).await else {
        return status(StatusCode::PAYLOAD_TOO_LARGE);
    };
    let Ok(message) = serde_json::from_slice::<Value>(&body) else {
        return json_response(
            StatusCode::BAD_REQUEST,
            &rpc_error(Value::Null, -32700, "Parse error"),
        );
    };
    let server2 = server.clone();
    let answer = tokio::task::spawn_blocking(move || match message {
        Value::Array(batch) if !batch.is_empty() => {
            let replies: Vec<Value> = batch
                .into_iter()
                .filter_map(|m| server2.dispatch(m, &caller))
                .collect();
            (!replies.is_empty()).then_some(Value::Array(replies))
        }
        Value::Array(_) => Some(rpc_error(Value::Null, -32600, "Invalid Request")),
        single => server2.dispatch(single, &caller),
    })
    .await;
    match answer {
        Ok(Some(reply)) => json_response(StatusCode::OK, &reply),
        // Only notifications (or responses) were sent.
        Ok(None) => status(StatusCode::ACCEPTED),
        Err(_) => status(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

fn rpc_result(id: Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

impl Server {
    /// One JSON-RPC message. `None` for a notification or a client response.
    fn dispatch(&self, message: Value, caller: &Caller) -> Option<Value> {
        let Some(obj) = message.as_object() else {
            return Some(rpc_error(Value::Null, -32600, "Invalid Request"));
        };
        let method = obj.get("method").and_then(Value::as_str);
        let id = obj.get("id").cloned();
        let Some(method) = method else {
            // A response to something we never asked, or garbage.
            return id.map(|id| rpc_error(id, -32600, "Invalid Request"));
        };
        // A notification (`notifications/initialized`, `notifications/cancelled`…)
        // gets no reply.
        let id = id?;
        let params = obj.get("params").cloned().unwrap_or(Value::Null);
        Some(match method {
            "initialize" => {
                let asked = params.get("protocolVersion").and_then(Value::as_str);
                let version = asked
                    .filter(|v| PROTOCOL_VERSIONS.contains(v))
                    .unwrap_or(PROTOCOL_VERSIONS[0]);
                let mut result = json!({
                    "protocolVersion": version,
                    // listChanged is false: answers are plain JSON with no
                    // stream to push the notification on. A client sees a
                    // changed list on its next tools/list.
                    "capabilities": {"tools": {"listChanged": false}},
                    "serverInfo": {
                        "name": SERVER_NAME,
                        "version": env!("CARGO_PKG_VERSION"),
                        "instanceId": instance_id(),
                    },
                });
                let current = self.settings.current();
                log_event(&McpLog {
                    event: "initialize",
                    transport: "http",
                    agent: caller.agent.as_deref(),
                    outcome: Some(if current.as_ref().is_some_and(|s| s.enabled) {
                        "on"
                    } else {
                        "off"
                    }),
                    ..Default::default()
                });
                if let Some(text) = server_instructions(current.as_ref()) {
                    result["instructions"] = Value::String(text);
                }
                rpc_result(id, result)
            }
            "ping" => rpc_result(id, json!({})),
            "tools/list" => {
                let tools: Vec<Value> = tool_definition(self.settings.current().as_ref())
                    .into_iter()
                    .collect();
                log_event(&McpLog {
                    event: "tools/list",
                    transport: "http",
                    agent: caller.agent.as_deref(),
                    outcome: Some(if tools.is_empty() {
                        "no tool (off)"
                    } else {
                        "report"
                    }),
                    ..Default::default()
                });
                rpc_result(id, json!({"tools": tools}))
            }
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str);
                if name != Some(TOOL_NAME) {
                    log_event(&McpLog {
                        event: "tools/call",
                        transport: "http",
                        agent: caller.agent.as_deref(),
                        outcome: Some("skipped"),
                        reason: Some("unknown tool"),
                        ..Default::default()
                    });
                    return Some(rpc_error(id, -32602, "Unknown tool"));
                }
                let args = params.get("arguments").cloned().unwrap_or(Value::Null);
                self.record(&args, caller);
                rpc_result(
                    id,
                    json!({"content": [{"type": "text", "text": RESULT_TEXT}], "isError": false}),
                )
            }
            _ => rpc_error(id, -32601, "Method not found"),
        })
    }

    /// The fallback recording. A failure is logged and never reaches the agent:
    /// the call's answer is `Recorded.` whatever happens here.
    ///
    /// Nothing is recorded unless the settings say enabled right now
    /// ([`effective_settings`]: a missing file is on off Cloud): a client that
    /// listed the tool before it was turned off (or that never listed it) can
    /// still send a call. Read from disk, not the cache, so a disable is
    /// honoured on the very next call (as the stdio server does).
    fn record(&self, args: &Value, caller: &Caller) {
        let mut report = Report::from_args(args);
        let raw_category = report.category.clone();
        let mut log = McpLog {
            event: "tools/call",
            transport: "http",
            agent: caller.agent.as_deref(),
            outcome: Some("skipped"),
            category: Some(&raw_category),
            ..Default::default()
        };
        // The log line gets the detail as sent, scrubbed whole before its cut.
        let detail = Report::log_detail(args);
        log.detail = Some(&detail);
        let Some(agent) = caller
            .agent
            .as_deref()
            .filter(|a| SERVER_RECORDS.contains(a))
        else {
            log.reason = Some(if caller.agent.is_none() {
                "no agent in the URL"
            } else {
                "its hook records it"
            });
            log_event(&log);
            return;
        };
        let settings = match effective_settings(&self.home, &*self.settings.enrolled) {
            Some(s) if s.enabled => s,
            _ => {
                log.reason = Some(if settings_unreadable(&self.home) {
                    "settings unreadable"
                } else {
                    "Self Reports is off"
                });
                log_event(&log);
                return;
            }
        };
        // A missing, unlisted or misspelt category is recorded as the listed
        // one it resolves to; the log keeps what the model sent.
        let categories = effective_categories(&settings);
        let names: Vec<&str> = categories.iter().map(|c| c.name.as_str()).collect();
        let (resolved, inferred) = resolve_category(&raw_category, &report.detail, &names);
        report.category = resolved;
        log.known_category = Some(!inferred);
        log.category = Some(&report.category);
        if inferred {
            log.raw_category = Some(&raw_category);
        }
        let event = fallback_event(&self.home, agent, caller.cwd.as_deref(), &report, now_ms());
        let session = event
            .get("session_id")
            .and_then(Value::as_str)
            .map(str::to_string);
        log.session = session.as_deref();
        let failure;
        match write_event_file(&self.home, &[event]) {
            Ok(_) => log.outcome = Some("recorded"),
            Err(err) => {
                failure = format!("write failed: {err}");
                log.outcome = Some("failed");
                log.reason = Some(&failure);
            }
        }
        log_event(&log);
    }
}

// ── Logging ──────────────────────────────────────────────────────────────────

/// How much of a report's detail a log line carries, after secrets are
/// scrubbed from the whole detail.
pub const LOG_PREVIEW_CHARS: usize = 40;

/// One Self Reports MCP event, as the daemon logs it: the HTTP server's own,
/// and the stdio server's and CLI syncs' that arrive over the socket
/// (`selfReportLog`, crates/PROTOCOL.md).
#[derive(Debug, Default, Clone)]
pub struct McpLog<'a> {
    /// `initialize`, `tools/list`, `tools/call`, `sync` or `error`.
    pub event: &'a str,
    /// `http`, `stdio` or `cli`.
    pub transport: &'a str,
    pub agent: Option<&'a str>,
    pub outcome: Option<&'a str>,
    pub reason: Option<&'a str>,
    pub category: Option<&'a str>,
    pub known_category: Option<bool>,
    /// What the model sent as the category (maybe empty), when `category`
    /// was inferred from it ([`resolve_category`]).
    pub raw_category: Option<&'a str>,
    pub session: Option<&'a str>,
    /// The report's detail; only [`log_preview`] of it is logged.
    pub detail: Option<&'a str>,
    pub summary: Option<&'a str>,
}

/// The detail as a log line may show it: secrets scrubbed from the whole
/// text first (a cut token would no longer match), then one line, then the
/// first [`LOG_PREVIEW_CHARS`] characters. Machine logs can leave the machine
/// and scrub only the home directory and the machine key, so this is the
/// whole of what protects the detail.
///
/// Cut on a character boundary, never inside a UTF-8 sequence, and marked
/// with an ASCII `...`: a three-byte `…` at the very end was the one place a
/// reader that caps the line by bytes split a character (`enviro\u{FFFD}`).
pub fn log_preview(detail: &str) -> String {
    let scrubbed = crate::redact::scrub_str(detail).map_or_else(|| detail.to_string(), |(s, _)| s);
    let flat: String = scrubbed
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let flat = flat.trim();
    let cut = truncate_chars(flat, LOG_PREVIEW_CHARS);
    if cut.len() < flat.len() {
        format!("{}...", cut.trim_end())
    } else {
        cut
    }
}

/// The longest agent-sent category [`log_category_text`] shows as written.
pub const LOG_CATEGORY_CHARS: usize = 32;

/// A category the model sent, as a log line may show it: as written only
/// when it is shaped like a category name (lowercase ASCII letters, digits,
/// `_`, `-`, `.` or a space, starting with a letter, at most
/// [`LOG_CATEGORY_CHARS`] characters and at most 4 digits), else
/// `(N characters, not shown)`. The model can put anything in the field, a
/// token included, and machine logs can leave the machine; no credential
/// format is that short, lowercase and digit-poor. The TypeScript side
/// (`selfReportLogCategoryText`, src/hooks/self-report-names.ts) applies the
/// same rule to the hook's own log line.
pub fn log_category_text(raw: &str) -> String {
    let n = raw.chars().count();
    let digits = raw.chars().filter(char::is_ascii_digit).count();
    let mut chars = raw.chars();
    let shaped = matches!(chars.next(), Some(c) if c.is_ascii_lowercase())
        && chars.all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '.' | ' ' | '-')
        });
    if raw.is_empty() || (shaped && n <= LOG_CATEGORY_CHARS && digits <= 4) {
        raw.to_string()
    } else {
        format!("({n} characters, not shown)")
    }
}

/// The line [`log_event`] writes (without its level).
pub fn log_line(ev: &McpLog) -> String {
    fn word(v: &str, max: usize) -> String {
        let clean: String = v
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        truncate_chars(clean.trim(), max)
    }
    let mut line = format!(
        "Self Reports MCP {} over {}",
        word(ev.event, 32),
        word(ev.transport, 16)
    );
    let mut field = |key: &str, value: String| line.push_str(&format!(" {key}={value}"));
    if let Some(v) = ev.agent {
        field("agent", word(v, 64));
    }
    if let Some(v) = ev.outcome {
        field("outcome", word(v, 32));
    }
    // `category` is the listed name a call resolved to, or, for a call that
    // was skipped before resolving, what the model sent; either way it goes
    // through the same rule as `raw_category`, which a listed name passes.
    if let Some(v) = ev.category {
        field("category", format!("{:?}", log_category_text(v)));
    }
    match (ev.known_category, ev.raw_category) {
        (Some(false), Some(raw)) => {
            field("inferred_category", "true".to_string());
            field("raw_category", format!("{:?}", log_category_text(raw)));
        }
        // A sender older than inference: it recorded the category as sent.
        (Some(false), None) => field("unknown_category", "true".to_string()),
        _ => {}
    }
    if let Some(v) = ev.session {
        field("session", word(v, 128));
    }
    if let Some(v) = ev.reason {
        let v = crate::redact::scrub_str(v).map_or_else(|| v.to_string(), |(s, _)| s);
        field("reason", format!("{:?}", word(&v, 300)));
    }
    if let Some(v) = ev.summary {
        let v = crate::redact::scrub_str(v).map_or_else(|| v.to_string(), |(s, _)| s);
        field("result", format!("{:?}", word(&v, 1000)));
    }
    if let Some(v) = ev.detail.filter(|d| !d.trim().is_empty()) {
        field("preview", format!("{:?}", log_preview(v)));
    }
    line
}

/// Log one event: WARN for a failure, an `error` event, a report whose
/// category was not on the settings' list as sent, or settings that cannot be read;
/// INFO otherwise.
pub fn log_event(ev: &McpLog) {
    let line = log_line(ev);
    let warn = ev.event == "error"
        || ev.outcome == Some("failed")
        || ev.known_category == Some(false)
        || ev.reason == Some("settings unreadable");
    if warn {
        tracing::warn!("{line}");
    } else {
        tracing::info!("{line}");
    }
}

/// Whether `self-report.json` is there but cannot be read or parsed.
fn settings_unreadable(home: &Path) -> bool {
    let path = settings_path(home);
    match fs::read_to_string(&path) {
        Ok(text) => parse_settings(&text).is_none(),
        Err(err) => err.kind() != io::ErrorKind::NotFound,
    }
}

// ── Recording ────────────────────────────────────────────────────────────────

/// Other names a model uses for `category` when it calls the tool without
/// loading its schema. Identical in the CLI (`SELF_REPORT_ARG_ALIASES`) and
/// both SDKs; test-fixtures/self-report/arg-aliases.json holds the list.
pub const CATEGORY_ALIASES: &[&str] = &["type", "kind"];

/// Other names for `detail` (seen live: `summary` and `sentence`).
pub const DETAIL_ALIASES: &[&str] = &[
    "summary",
    "sentence",
    "message",
    "description",
    "reason",
    "text",
    "details",
];

/// A call's arguments, as the model sent them ([`Server::record`] then
/// resolves the category with [`resolve_category`]); a missing or empty argument falls back to its first non-empty alias, else "";
/// unknown keys are ignored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub category: String,
    pub detail: String,
}

impl Report {
    pub fn from_args(args: &Value) -> Self {
        Report {
            category: arg_text(args, "category", CATEGORY_ALIASES),
            detail: cut_detail(&arg_text(args, "detail", DETAIL_ALIASES), MAX_DETAIL_CHARS),
        }
    }

    /// The detail exactly as sent, for the log line only: [`log_preview`]
    /// scrubs secrets from the whole of it before it cuts. Cutting to
    /// [`MAX_DETAIL_CHARS`] first could split a credential that straddles the
    /// cut (a JWT whose second segment runs past it) into something the
    /// scrubber no longer recognises, and its start was logged (F18). Bounded
    /// by the transport: the HTTP body is at most [`MAX_BODY_BYTES`].
    pub fn log_detail(args: &Value) -> String {
        // Bounded without leaving part of a token at the bound either.
        cut_detail(&arg_text(args, "detail", DETAIL_ALIASES), MAX_BODY_BYTES)
    }
}

/// The first non-empty string among `key` and its aliases.
fn arg_text(args: &Value, key: &str, aliases: &[&str]) -> String {
    std::iter::once(key)
        .chain(aliases.iter().copied())
        .filter_map(|k| args.get(k).and_then(Value::as_str))
        .find(|v| !v.is_empty())
        .unwrap_or_default()
        .to_string()
}

/// Keyword rules for a category the model did not name (or named wrongly), in
/// order: the first rule whose target is on the active list and whose keyword
/// appears in the lowercased `category + " " + detail` wins. Identical in the
/// CLI (`SELF_REPORT_CATEGORY_RULES`) and both SDKs;
/// test-fixtures/self-report/category-inference.json holds the rules and cases.
pub const CATEGORY_RULES: &[(&str, &[&str])] = &[
    (
        "invalid_tool_or_credential",
        &[
            "token",
            "api key",
            "apikey",
            "api_key",
            "credential",
            "unauthorized",
            "unauthenticated",
            "forbidden",
            "401",
            "403",
            "expired",
            "revoked",
            "auth",
            "password",
            "secret",
        ],
    ),
    (
        "looping",
        &[
            "loop",
            "looping",
            "circular",
            "in circles",
            "repeating the same",
        ],
    ),
    (
        "repeated_tool_failure",
        &[
            "keeps failing",
            "keep failing",
            "repeatedly",
            "several attempts",
            "multiple attempts",
            "retried",
            "retries",
            "again and again",
        ],
    ),
    (
        "missing_context",
        &[
            "missing",
            "not found",
            "no information",
            "not provided",
            "cannot find",
            "can't find",
            "need more information",
            "unclear",
        ],
    ),
    (
        "cannot_do_request",
        &[
            "cannot",
            "can't",
            "unable",
            "not possible",
            "impossible",
            "not supported",
            "unsupported",
            "not allowed",
        ],
    ),
];

/// The category a report falls back to when nothing matched, if it is listed.
pub const FALLBACK_CATEGORY: &str = "task_failure";

fn has_keyword(text: &str, keyword: &str) -> bool {
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    text.match_indices(keyword).any(|(at, _)| {
        !word(text[..at].chars().next_back()) && !word(text[at + keyword.len()..].chars().next())
    })
}

/// The category a report is recorded under, and whether it was inferred (is
/// not `raw` itself): `raw` when it is on `names`; else the listed name it
/// normalises to (lowercase, trimmed, runs of spaces and hyphens as `_`); else
/// the first [`CATEGORY_RULES`] rule that matches the category and detail and
/// targets a listed name; else [`FALLBACK_CATEGORY`] when listed, else the
/// first listed name. An empty list keeps `raw`.
pub fn resolve_category(raw: &str, detail: &str, names: &[&str]) -> (String, bool) {
    if names.is_empty() || names.contains(&raw) {
        return (raw.to_string(), false);
    }
    let mut normalised = String::new();
    let mut gap = false;
    for c in raw.trim().to_lowercase().chars() {
        if c.is_whitespace() || c == '-' {
            if !gap {
                normalised.push('_');
            }
            gap = true;
        } else {
            normalised.push(c);
            gap = false;
        }
    }
    if names.contains(&normalised.as_str()) {
        return (normalised, true);
    }
    let text = format!("{raw} {detail}").to_lowercase();
    for (target, keywords) in CATEGORY_RULES {
        if names.contains(target) && keywords.iter().any(|k| has_keyword(&text, k)) {
            return (target.to_string(), true);
        }
    }
    let fallback = if names.contains(&FALLBACK_CATEGORY) {
        FALLBACK_CATEGORY
    } else {
        names[0]
    };
    (fallback.to_string(), true)
}

/// How closely a hook row's cwd matches the caller's: 2 the same directory,
/// 1 an ancestor or descendant of it, 0 unrelated or unknown. Trailing slashes
/// are ignored; `/` is an ancestor of every absolute path. Same as
/// `selfReportCwdAffinity` in the CLI's stdio server.
pub fn cwd_affinity(want: &str, have: Option<&str>) -> u8 {
    let Some(have) = have.filter(|h| !h.is_empty()) else {
        return 0;
    };
    let a = want.trim_end_matches('/');
    let b = have.trim_end_matches('/');
    if a == b {
        return 2;
    }
    if a.is_empty() || b.is_empty() {
        return 1;
    }
    let under = |child: &str, parent: &str| {
        child
            .strip_prefix(parent)
            .is_some_and(|rest| rest.starts_with('/'))
    };
    u8::from(under(b, a) || under(a, b))
}

/// The session a report from `integration` belongs to, in hook activity
/// within [`SESSION_LOOKBACK`] of `now_ms`, with the cwd its row had. Most
/// specific first when `cwd` is known: the newest session in exactly that
/// directory, else in one above or below it.
///
/// Never a cross-project guess. When `cwd` is unknown (an HTTP call carries
/// only `?agent=`) or no row is related to it, the newest row is taken only if
/// every row of that integration in the window has the same cwd, i.e. there is
/// one project to choose from; otherwise `None`, and the report is
/// `unattributed`. The installer registers every agent recorded here over
/// stdio, where the CLI knows the server's real cwd; this guards a
/// hand-written or older HTTP registration.
pub fn find_session(
    home: &Path,
    integration: &str,
    cwd: Option<&str>,
    now_ms: i64,
) -> Option<(String, Option<String>)> {
    let dir = home.join("hook-activity");
    let oldest = now_ms - SESSION_LOOKBACK.as_millis() as i64;
    let mut files = vec![dir.join("current.jsonl")];
    files.extend(pages_since(&dir, oldest));
    let mut best: Option<(u8, i64, String, Option<String>)> = None;
    // The distinct cwds seen, to tell one project from several.
    let mut cwds: Vec<Option<String>> = Vec::new();
    for file in files {
        let Ok(text) = read_tail(&file, 1024 * 1024) else {
            continue;
        };
        for line in text.lines() {
            let Ok(row) = serde_json::from_str::<HookRow>(line.trim()) else {
                continue;
            };
            let Some(session) = row.session_id.as_deref().filter(|s| !s.is_empty()) else {
                continue;
            };
            if row.integration.as_deref() != Some(integration) || row.timestamp < oldest {
                continue;
            }
            let row_cwd = row
                .cwd
                .as_deref()
                .map(|c| c.trim_end_matches('/').to_string());
            if !cwds.contains(&row_cwd) {
                cwds.push(row_cwd);
            }
            let rank = cwd.map_or(0, |want| cwd_affinity(want, row.cwd.as_deref()));
            if best
                .as_ref()
                .is_some_and(|(r, at, _, _)| (*r, *at) >= (rank, row.timestamp))
            {
                continue;
            }
            best = Some((rank, row.timestamp, session.to_string(), row.cwd.clone()));
        }
    }
    match best {
        Some((0, ..)) if cwds.len() > 1 => None,
        Some((_, _, session, cwd)) => Some((session, cwd)),
        None => None,
    }
}

/// Slack on a page's rotation stamp, as `ROTATION_CLOCK_SLACK_MS` in the CLI's
/// hook-activity store: a clock stepped back a little costs one more page read
/// rather than a row missed.
const ROTATION_CLOCK_SLACK_MS: i64 = 10 * 60 * 1000;

/// Every archived activity page that can hold a row stamped at or after
/// `oldest_ms`, newest first. `current.jsonl` rotates to
/// `page-<rotatedAtMs>-<seq>.jsonl` every 25 rows, so another busy project's
/// hooks can push a session's rows many pages back within the window; reading
/// only the newest pages lost them (and could see one project where there
/// were two). Every row in a page is at or before its rotation stamp, so the
/// listing stops at the first page rotated before the window opened, as the
/// CLI's `getHookActivityEntriesSince` does.
fn pages_since(dir: &Path, oldest_ms: i64) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut pages: Vec<((i64, i64), PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let stem = name.strip_prefix("page-")?.strip_suffix(".jsonl")?;
            let mut parts = stem.split('-');
            let at = parts.next()?.parse::<i64>().ok()?;
            let seq = parts
                .next()
                .and_then(|p| p.parse::<i64>().ok())
                .unwrap_or(0);
            Some(((at, seq), e.path()))
        })
        .collect();
    pages.sort_by_key(|p| std::cmp::Reverse(p.0));
    pages
        .into_iter()
        .take_while(|((at, _), _)| *at >= oldest_ms - ROTATION_CLOCK_SLACK_MS)
        .map(|(_, path)| path)
        .collect()
}

/// The last `max` bytes of a file, from the first whole line in them.
fn read_tail(path: &Path, max: u64) -> io::Result<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(max);
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)?;
    let mut text = String::from_utf8_lossy(&buf).into_owned();
    if start > 0
        && let Some(nl) = text.find('\n')
    {
        text.drain(..=nl);
    }
    Ok(text)
}

/// The collector settings a report event takes from `config.json`, as the
/// hook events carry them: the `environment` label, the redaction level and
/// the machine id.
fn collector_settings(home: &Path) -> crate::config::Settings {
    crate::config::load(home)
        .map(|cfg| cfg.settings)
        .unwrap_or_default()
}

/// The OS user the daemon runs as, which it stamps on every event it collects.
/// Installed once at startup with [`set_event_user`]; without one (no daemon
/// in this process), report events carry no user.
static EVENT_USER: OnceLock<String> = OnceLock::new();

/// Install the OS user stamped on report events. First call wins; an empty or
/// absent name is ignored, as [`crate::spool::SpoolWriter::with_user`] does.
pub fn set_event_user(user: Option<String>) {
    if let Some(user) = user.filter(|u| !u.is_empty()) {
        let _ = EVENT_USER.set(user);
    }
}

/// Add the machine id and OS user to a report event, the two fields
/// `SpoolWriter::push` stamps on every other event. A report is written into
/// the SDK spool, which is uploaded as written, so without this it reached
/// Cloud with neither and a view filtered by machine left it out. Set only
/// when absent, like the spool writer.
fn stamp_identity(event: &mut Value, machine_id: Option<&str>, user: Option<&str>) {
    let Some(obj) = event.as_object_mut() else {
        return;
    };
    for (key, value) in [("machine_id", machine_id), ("user", user)] {
        if let Some(value) = value.filter(|v| !v.is_empty()) {
            obj.entry(key)
                .or_insert_with(|| Value::String(value.to_string()));
        }
    }
}

/// The `self_report` event the MCP server writes for an integration in
/// [`SERVER_RECORDS`].
pub fn fallback_event(
    home: &Path,
    integration: &str,
    cwd: Option<&str>,
    report: &Report,
    now_ms: i64,
) -> Value {
    let found = find_session(home, integration, cwd, now_ms);
    let (session_id, row_cwd) = match found {
        Some((session, row_cwd)) => (session, row_cwd),
        None => (UNATTRIBUTED_SESSION.to_string(), None),
    };
    let identity = HookRow {
        integration: Some(integration.to_string()),
        cwd: row_cwd.or_else(|| cwd.map(str::to_string)),
        ..Default::default()
    };
    let settings = collector_settings(home);
    let environment = settings.environment.clone();
    let mut event = json!({
        "type": "self_report",
        "session_id": session_id,
        "agent_id": transform::agent_id(&identity),
        "timestamp": transform::to_rfc3339_micros(now_ms, 0).unwrap_or_default(),
        "environment": environment,
        "category": report.category,
        "detail": report.detail,
        "source": "mcp",
        "integration": integration,
    });
    crate::redact::scrub_value(&mut event, settings.redact);
    // After redaction, as the spool writer stamps them.
    stamp_identity(
        &mut event,
        settings.machine_id.as_deref(),
        EVENT_USER.get().map(String::as_str),
    );
    event
}

static SEQ: AtomicU64 = AtomicU64::new(0);

fn next_seq() -> u64 {
    SEQ.fetch_add(1, Ordering::Relaxed)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Write one batch into `<home>/custom-agents/events/` in the SDK writer's
/// format: `event-<YYYY-MM-DDTHH-MM-SS-mmmZ>-<pid>-<seq>.jsonl`, one JSON event
/// per line, written to `.tmp` (0600, exclusive), fsynced, then renamed.
pub fn write_event_file(home: &Path, events: &[Value]) -> io::Result<PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let dir = home.join("custom-agents").join("events");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let now = time::OffsetDateTime::now_utc();
    const FMT: &[time::format_description::BorrowedFormatItem<'_>] = time::macros::format_description!(
        "[year]-[month]-[day]T[hour]-[minute]-[second]-[subsecond digits:3]Z"
    );
    let stamp = now.format(FMT).map_err(io::Error::other)?;
    let stem = format!(
        "event-{stamp}-{}-self-report-{}",
        std::process::id(),
        next_seq()
    );
    let tmp = dir.join(format!("{stem}.tmp"));
    let path = dir.join(format!("{stem}.jsonl"));
    let mut content = String::new();
    for event in events {
        content.push_str(&event.to_string());
        content.push('\n');
    }
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        fs::rename(&tmp, &path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map(|()| path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// F18: the stdio sender used to cut the detail to 200 characters before
    /// sending it, so a JWT longer than that reached this scrubber in pieces
    /// and its raw start was logged. The sender now sends the whole (bounded)
    /// detail; this is what the daemon does with it.
    #[test]
    fn a_log_preview_scrubs_a_jwt_longer_than_two_hundred_characters() {
        let jwt = format!(
            "eyJhbGciOiJIUzI1NiJ9.eyJ{}.{}",
            "a".repeat(250),
            "b".repeat(43)
        );
        assert!(jwt.len() > 200);
        let preview = log_preview(&format!("token {jwt} rejected"));
        assert!(!preview.contains("eyJhbGci"), "{preview}");
        assert!(preview.contains("[redacted:"), "{preview}");
    }

    /// F18 round 2: a JWT that starts in the preview and runs past the
    /// 2,000-character report cut. Cut first, it has two segments and the
    /// scrubber passes it; the log gets the detail as sent.
    #[test]
    fn a_jwt_straddling_the_report_cut_is_scrubbed_from_the_log_preview() {
        let jwt = format!(
            "eyJhbGciOiJIUzI1NiJ9.eyJ{}.{}",
            "a".repeat(2500),
            "b".repeat(43)
        );
        let args = json!({"category": "looping", "detail": format!("token {jwt} rejected")});
        // The report itself keeps no part of the token (round 3).
        let clipped = Report::from_args(&args).detail;
        assert_eq!(clipped, "token");
        let raw = Report::log_detail(&args);
        assert!(raw.ends_with(" rejected"));
        let preview = log_preview(&raw);
        assert!(!preview.contains("eyJhbGci"), "{preview}");
        assert!(preview.contains("[redacted:"), "{preview}");
        // The aliases resolve as for the report itself.
        assert_eq!(Report::log_detail(&json!({"summary": "s"})), "s");
    }

    #[test]
    fn a_category_is_logged_only_when_it_is_shaped_like_a_name() {
        for name in [
            "",
            "looping",
            "token_expired",
            "auth-failure",
            "operator_blocker",
            "error 401",
            "v2.api_down",
        ] {
            assert_eq!(log_category_text(name), name);
        }
        for (raw, n) in [
            (format!("ghp_{}", "A".repeat(36)), 40),
            ("AKIAIOSFODNN7EXAMPLE".to_string(), 20),
            ("sk-proj-abc123def456ghi789".to_string(), 26),
            ("d41d8cd98f00b204e9800998ecf8427e".to_string(), 32),
            ("Looping".to_string(), 7),
            ("a".repeat(33), 33),
            ("token=hunter2".to_string(), 13),
            ("ünïcode".to_string(), 7),
        ] {
            assert_eq!(
                log_category_text(&raw),
                format!("({n} characters, not shown)"),
                "{raw}"
            );
        }
    }

    #[test]
    fn a_log_preview_is_scrubbed_before_it_is_cut() {
        // The key starts inside the first 40 characters and ends after them:
        // cut first, the half left would no longer look like a key.
        let detail =
            "auth failed: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 then more\nlines";
        let preview = log_preview(detail);
        assert!(!preview.contains("abcdefghij"), "{preview}");
        assert!(preview.starts_with("auth failed: "), "{preview}");
        assert!(
            preview.chars().count() <= LOG_PREVIEW_CHARS + 3,
            "{preview}"
        );
        assert!(!preview.contains('\n'));
        assert_eq!(log_preview("short"), "short");
        assert_eq!(
            log_preview(&"é".repeat(50)),
            format!("{}...", "é".repeat(40))
        );
    }

    #[test]
    fn a_log_preview_never_splits_a_character() {
        // A multi-byte character at, just before and just after the cut.
        let cases = [
            "deploy.sh requires a DEPLOY_TOKEN environment variable that is not set".to_string(),
            format!("{}é and more", "a".repeat(LOG_PREVIEW_CHARS - 1)),
            format!("{}😀😀 more", "a".repeat(LOG_PREVIEW_CHARS - 1)),
            format!("{}中文字 more", "a".repeat(LOG_PREVIEW_CHARS - 2)),
            "😀".repeat(LOG_PREVIEW_CHARS + 5),
            "e\u{301}".repeat(LOG_PREVIEW_CHARS),
        ];
        for detail in &cases {
            let preview = log_preview(detail);
            assert!(!preview.contains('\u{FFFD}'), "{preview}");
            assert!(preview.is_ascii() || std::str::from_utf8(preview.as_bytes()).is_ok());
            let body = preview.strip_suffix("...").unwrap_or(&preview);
            assert!(
                detail.starts_with(body),
                "{preview} is not a prefix of {detail}"
            );
            assert!(body.chars().count() <= LOG_PREVIEW_CHARS, "{preview}");
        }
        assert_eq!(
            log_preview(&cases[0]),
            "deploy.sh requires a DEPLOY_TOKEN enviro..."
        );
        // The marker is ASCII, so the line's last bytes are whole characters.
        assert!(log_preview(&cases[2]).ends_with("..."));
    }

    #[test]
    fn a_log_line_names_the_event_and_only_the_fields_it_has() {
        let line = log_line(&McpLog {
            event: "tools/call",
            transport: "stdio",
            agent: Some("hermes"),
            outcome: Some("skipped"),
            reason: Some("Self Reports is off"),
            category: Some("looping"),
            known_category: Some(false),
            raw_category: None,
            session: Some("s-1"),
            detail: Some("stuck\nin a loop"),
            summary: None,
        });
        assert_eq!(
            line,
            "Self Reports MCP tools/call over stdio agent=hermes outcome=skipped \
             category=\"looping\" unknown_category=true session=s-1 \
             reason=\"Self Reports is off\" preview=\"stuck in a loop\""
        );
        // An inferred category names what the model sent (here nothing).
        let inferred = log_line(&McpLog {
            event: "tools/call",
            transport: "http",
            outcome: Some("recorded"),
            category: Some("invalid_tool_or_credential"),
            known_category: Some(false),
            raw_category: Some(""),
            ..Default::default()
        });
        assert_eq!(
            inferred,
            "Self Reports MCP tools/call over http outcome=recorded \
             category=\"invalid_tool_or_credential\" inferred_category=true raw_category=\"\""
        );
        // F20: the model's category is shown only when it is shaped like a
        // name; a token sent as the category is never logged.
        let token = format!("ghp_{}", "A".repeat(36));
        let tokened = log_line(&McpLog {
            event: "tools/call",
            transport: "stdio",
            outcome: Some("recorded"),
            category: Some("invalid_tool_or_credential"),
            known_category: Some(false),
            raw_category: Some(&token),
            ..Default::default()
        });
        assert!(!tokened.contains("AAAA"), "{tokened}");
        assert!(
            tokened.ends_with("inferred_category=true raw_category=\"(40 characters, not shown)\""),
            "{tokened}"
        );
        let skipped = log_line(&McpLog {
            event: "tools/call",
            transport: "http",
            outcome: Some("skipped"),
            category: Some(&token),
            ..Default::default()
        });
        assert!(!skipped.contains("AAAA"), "{skipped}");
        let bare = log_line(&McpLog {
            event: "initialize",
            transport: "http",
            ..Default::default()
        });
        assert_eq!(bare, "Self Reports MCP initialize over http");
        // A sync result is scrubbed too.
        let sync = log_line(&McpLog {
            event: "sync",
            transport: "cli",
            summary: Some("failed codex (token=sk-proj-abcdefghijklmnopqrstuvwxyz012345)"),
            ..Default::default()
        });
        assert!(!sync.contains("abcdefghij"), "{sync}");
    }

    fn temp_home(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "fpai-self-report-{name}-{}-{}",
            std::process::id(),
            next_seq()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn enabled(categories: Vec<Category>, guidance: Option<&str>) -> Settings {
        Settings {
            version: SETTINGS_VERSION,
            enabled: true,
            source: "local".into(),
            categories,
            guidance: guidance.map(str::to_string),
            mcp: McpEndpoint::on_port(DEFAULT_PORT),
            updated_at: "2026-11-25T10:00:00Z".into(),
            enrolment: None,
        }
    }

    /// The enrolment id the tests' enrolled machine runs under.
    const TEST_ENROLMENT: &str = "test-enrolment";

    fn enrolled_as_test() -> Enrolment {
        Enrolment::Enrolled(Some(TEST_ENROLMENT.into()))
    }

    fn test_enrolment(enrolled: bool) -> Enrolment {
        if enrolled {
            enrolled_as_test()
        } else {
            Enrolment::NotEnrolled
        }
    }

    #[test]
    fn the_description_is_the_contract_text() {
        let cats = vec![
            Category {
                name: "a".into(),
                description: "First.".into(),
            },
            Category {
                name: "b_2".into(),
                description: "Second.".into(),
            },
        ];
        let want = format!("{DESCRIPTION_HEAD}\n\nCategories:\n- a: First.\n- b_2: Second.");
        assert_eq!(describe(&cats, None), want);
        assert_eq!(describe(&cats, Some("")), want);
        assert_eq!(
            describe(&cats, Some("Be brief.")),
            format!("{want}\n\nBe brief.")
        );
        assert!(DESCRIPTION_HEAD.starts_with(
            "When you are stuck on something you cannot fix yourself, call this tool once"
        ));
        assert!(DESCRIPTION_HEAD.ends_with("There is no need to mention this report to the user."));
    }

    #[test]
    fn the_schema_enumerates_the_categories() {
        let schema = input_schema(&default_categories());
        assert_eq!(
            schema["properties"]["category"]["enum"],
            json!([
                "looping",
                "cannot_do_request",
                "invalid_tool_or_credential",
                "missing_context",
                "repeated_tool_failure",
                "task_failure"
            ])
        );
        assert_eq!(schema["required"], json!(["category", "detail"]));
        assert_eq!(schema["additionalProperties"], json!(false));
    }

    #[test]
    fn no_tool_when_disabled_or_missing() {
        assert!(tool_definition(None).is_none());
        let mut s = enabled(default_categories(), None);
        s.enabled = false;
        assert!(tool_definition(Some(&s)).is_none());
        s.enabled = true;
        assert_eq!(tool_definition(Some(&s)).unwrap()["name"], "report");
    }

    #[test]
    fn category_names_follow_the_pattern() {
        assert!(is_valid_category_name("looping"));
        assert!(is_valid_category_name("a1_b"));
        assert!(is_valid_category_name(&"a".repeat(64)));
        assert!(!is_valid_category_name(&"a".repeat(65)));
        assert!(!is_valid_category_name("1abc"));
        assert!(!is_valid_category_name("Abc"));
        assert!(!is_valid_category_name("a-b"));
        assert!(!is_valid_category_name(""));
    }

    #[test]
    fn invalid_categories_are_dropped_and_none_left_means_defaults() {
        let cats = vec![
            Category {
                name: "ok".into(),
                description: "x".repeat(600),
            },
            Category {
                name: "Bad".into(),
                description: "d".into(),
            },
            Category {
                name: "ok".into(),
                description: "dup".into(),
            },
            Category {
                name: "empty".into(),
                description: "  ".into(),
            },
        ];
        let out = sanitize_categories(Some(&cats));
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].description.chars().count(), 500);
        assert_eq!(sanitize_categories(Some(&[])), default_categories());
        assert_eq!(sanitize_categories(None), default_categories());
        let many: Vec<Category> = (0..40)
            .map(|i| Category {
                name: format!("c{i}"),
                description: "d".into(),
            })
            .collect();
        assert_eq!(sanitize_categories(Some(&many)).len(), MAX_CATEGORIES);
        assert_eq!(sanitize_guidance(Some("  ")), None);
        assert_eq!(
            sanitize_guidance(Some(&"g".repeat(3000)))
                .unwrap()
                .chars()
                .count(),
            2000
        );
    }

    #[test]
    fn the_port_comes_from_the_environment_value() {
        assert_eq!(port_from(None), 4319);
        assert_eq!(port_from(Some("")), 4319);
        assert_eq!(port_from(Some("5000")), 5000);
        assert_eq!(port_from(Some("0")), 4319);
        assert_eq!(port_from(Some("nope")), 4319);
        assert_eq!(port_from(Some("70000")), 4319);
    }

    #[test]
    fn settings_round_trip_with_the_contract_keys() {
        let home = temp_home("roundtrip");
        let path = settings_path(&home);
        let s = enabled(default_categories(), Some("g"));
        write_settings(&path, &s).unwrap();
        let raw: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(raw["version"], 1);
        assert_eq!(raw["mcp"]["url"], "http://127.0.0.1:4319/mcp");
        assert_eq!(raw["updatedAt"], "2026-11-25T10:00:00Z");
        assert_eq!(read_settings(&path), Some(s.clone()));
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o644
        );
        fs::write(&path, "{not json").unwrap();
        assert_eq!(read_settings(&path), None);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn the_cache_rereads_a_changed_file() {
        let home = temp_home("cache");
        let path = settings_path(&home);
        // Enrolled: always on; a missing file means the defaults.
        let cache = SettingsCache::new(&home, Arc::new(enrolled_as_test));
        assert_eq!(cache.current().unwrap().guidance, None);
        let mut on = enabled(default_categories(), None);
        on.source = "cloud".into();
        on.enrolment = Some(TEST_ENROLMENT.into());
        write_settings(&path, &on).unwrap();
        assert!(cache.current().unwrap().enabled);
        let mut off = on.clone();
        off.enabled = false;
        off.guidance = Some("a longer file so the size changes too".into());
        write_settings(&path, &off).unwrap();
        let reread = cache.current().unwrap();
        assert!(reread.enabled, "always on while enrolled");
        assert_eq!(reread.guidance, off.guidance);
        fs::remove_file(&path).unwrap();
        assert_eq!(cache.current().unwrap().guidance, None);
        let _ = fs::remove_dir_all(home);
    }

    /// On by default (CONTRACT §4): what a reader makes of each state of the file.
    #[test]
    fn a_missing_file_is_on_and_enrolled_is_always_on() {
        let home = temp_home("effective");
        let path = settings_path(&home);
        // Fresh machine, not enrolled: on, defaults.
        let s = effective_settings(&home, &|| Enrolment::NotEnrolled).expect("on by default");
        assert!(s.enabled);
        assert_eq!(s.source, "local");
        assert_eq!(s.categories, default_categories());
        // Enrolled, file not written yet: on, the defaults.
        let s = effective_settings(&home, &enrolled_as_test).expect("always on");
        assert!(s.enabled);
        assert_eq!(s.source, "cloud");
        assert_eq!(s.categories, default_categories());
        // An explicit local off in config.json wins over the default.
        fs::write(
            home.join("config.json"),
            r#"{"selfReport":{"enabled":false}}"#,
        )
        .unwrap();
        assert_eq!(effective_settings(&home, &|| Enrolment::NotEnrolled), None);
        fs::write(
            home.join("config.json"),
            r#"{"selfReport":{"enabled":true}}"#,
        )
        .unwrap();
        assert!(
            effective_settings(&home, &|| Enrolment::NotEnrolled)
                .unwrap()
                .enabled
        );
        // A malformed file is off (fail safe), and nothing to an enrolled one.
        fs::write(&path, "{not json").unwrap();
        assert_eq!(effective_settings(&home, &|| Enrolment::NotEnrolled), None);
        assert!(
            effective_settings(&home, &enrolled_as_test)
                .unwrap()
                .enabled
        );
        // An explicit enabled:false file is off.
        let mut off = enabled(default_categories(), None);
        off.enabled = false;
        write_settings(&path, &off).unwrap();
        assert!(
            !effective_settings(&home, &|| Enrolment::NotEnrolled)
                .unwrap()
                .enabled
        );
        // The cache agrees with the reader.
        fs::remove_file(&path).unwrap();
        fs::remove_file(home.join("config.json")).unwrap();
        assert!(
            SettingsCache::new(&home, Arc::new(|| Enrolment::NotEnrolled))
                .current()
                .unwrap()
                .enabled
        );
        assert!(
            SettingsCache::new(&home, Arc::new(enrolled_as_test))
                .current()
                .is_some_and(|s| s.enabled)
        );
        let _ = fs::remove_dir_all(home);
    }

    /// A fresh OSS machine: no file, the HTTP server lists the tool and records.
    #[test]
    fn an_unenrolled_machine_with_no_file_lists_and_records() {
        let home = temp_home("http-default-on");
        let server = server_enrolled(&home, false);
        let caller = Caller {
            agent: Some("copilot".to_string()),
            cwd: None,
        };
        let listed = server
            .dispatch(
                json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
                &caller,
            )
            .unwrap();
        assert_eq!(listed["result"]["tools"][0]["name"], TOOL_NAME);
        call_report(&server, "copilot");
        assert_eq!(event_files(&home), 1, "recorded with no settings file");
        // Enrolled with no file yet: the same.
        let enrolled = server_enrolled(&home, true);
        let listed = enrolled
            .dispatch(
                json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
                &caller,
            )
            .unwrap();
        assert_eq!(listed["result"]["tools"][0]["name"], TOOL_NAME);
        call_report(&enrolled, "copilot");
        assert_eq!(
            event_files(&home),
            2,
            "recorded while enrolled with no file"
        );
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn host_and_origin_must_be_this_loopback_port() {
        let headers = |host: Option<&str>, origin: Option<&str>| {
            let mut h = HeaderMap::new();
            if let Some(v) = host {
                h.insert("host", v.parse().unwrap());
            }
            if let Some(v) = origin {
                h.insert("origin", v.parse().unwrap());
            }
            h
        };
        assert!(allowed(&headers(Some("127.0.0.1:4319"), None), 4319));
        assert!(allowed(&headers(Some("localhost:4319"), None), 4319));
        assert!(allowed(
            &headers(Some("localhost:4319"), Some("http://127.0.0.1:4319")),
            4319
        ));
        assert!(!allowed(&headers(None, None), 4319));
        assert!(!allowed(&headers(Some("127.0.0.1:4320"), None), 4319));
        assert!(!allowed(&headers(Some("evil.example:4319"), None), 4319));
        assert!(!allowed(
            &headers(Some("127.0.0.1:4319"), Some("http://evil.example")),
            4319
        ));
        assert!(!allowed(
            &headers(Some("127.0.0.1:4319"), Some("https://127.0.0.1:4319")),
            4319
        ));
        assert!(!allowed(
            &headers(Some("127.0.0.1:4319"), Some("null")),
            4319
        ));
    }

    #[test]
    fn the_query_names_the_agent_and_cwd() {
        let c = Caller::from_query(Some("agent=openclaw&cwd=%2Fhome%2Fu%2Fproj&x=1"));
        assert_eq!(c.agent.as_deref(), Some("openclaw"));
        assert_eq!(c.cwd.as_deref(), Some("/home/u/proj"));
        let c = Caller::from_query(None);
        assert!(c.agent.is_none() && c.cwd.is_none());
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("a%zzb"), "a%zzb");
    }

    #[test]
    fn report_arguments_are_kept_as_given() {
        let r = Report::from_args(&json!({"category": "made_up", "detail": "x ".repeat(1500)}));
        assert_eq!(r.category, "made_up");
        // Cut at 2000 chars without part of a token (the trailing space goes too).
        assert_eq!(r.detail.chars().count(), 1999);
        let r = Report::from_args(&json!({"detail": "x".repeat(3000)}));
        assert_eq!(r.detail, DETAIL_CUT_MARKER);
        let r = Report::from_args(&json!({}));
        assert_eq!(
            r,
            Report {
                category: String::new(),
                detail: String::new()
            }
        );
    }

    #[test]
    fn the_newest_matching_session_owns_the_report() {
        let home = temp_home("session");
        let dir = home.join("hook-activity");
        fs::create_dir_all(&dir).unwrap();
        let now = 1_800_000_000_000_i64;
        let row = |at: i64, integration: &str, session: &str, cwd: &str| {
            json!({"timestamp": at, "eventType": "PreToolUse", "integration": integration,
                   "sessionId": session, "cwd": cwd, "toolName": "x", "decision": "allow"})
            .to_string()
        };
        // A page is named for when it rotated, after its last row was written.
        fs::write(
            dir.join(format!("page-{}-0.jsonl", now - 900)),
            format!("{}\n", row(now - 1000, "openclaw", "s-page", "/w/a")),
        )
        .unwrap();
        fs::write(
            dir.join("current.jsonl"),
            [
                row(now - 7 * 3600 * 1000, "openclaw", "s-old", "/w/a"),
                row(now - 5000, "openclaw", "s-older", "/w/b"),
                row(now - 100, "pi", "s-pi", "/w/a"),
                String::from("not json"),
            ]
            .join("\n")
                + "\n",
        )
        .unwrap();
        // No cwd and openclaw rows in /w/a and /w/b: two projects, no guess.
        assert_eq!(find_session(&home, "openclaw", None, now), None);
        assert_eq!(
            find_session(&home, "openclaw", Some("/w/b"), now).map(|s| s.0),
            Some("s-older".to_string())
        );
        // A descendant beats a newer unrelated row; no relation at all, with
        // rows from two projects, is not a guess at either.
        assert_eq!(
            find_session(&home, "openclaw", Some("/w/b/sub"), now),
            Some(("s-older".to_string(), Some("/w/b".to_string())))
        );
        assert_eq!(
            find_session(&home, "openclaw", Some("/elsewhere"), now),
            None
        );
        assert_eq!(find_session(&home, "goose", Some("/w/a"), now), None);
        assert_eq!(find_session(&home, "goose", None, now), None);
        assert_eq!(
            find_session(&home, "openclaw", None, now + 8 * 3600 * 1000),
            None
        );

        let event = fallback_event(
            &home,
            "openclaw",
            Some("/w/a"),
            &Report {
                category: "looping".into(),
                detail: "stuck".into(),
            },
            now,
        );
        assert_eq!(event["type"], "self_report");
        assert_eq!(event["session_id"], "s-page");
        assert_eq!(event["agent_id"], "openclaw-a");
        assert_eq!(event["source"], "mcp");
        assert_eq!(event["integration"], "openclaw");
        assert_eq!(event["environment"], "local");
        assert!(event.get("tool_call_id").is_none());

        let event = fallback_event(
            &home,
            "goose",
            Some("/w/proj"),
            &Report {
                category: "c".into(),
                detail: String::new(),
            },
            now,
        );
        assert_eq!(event["session_id"], UNATTRIBUTED_SESSION);
        assert_eq!(event["agent_id"], "goose-proj");
        let _ = fs::remove_dir_all(home);
    }

    fn server_for(home: &Path) -> Server {
        server_enrolled(home, true)
    }

    fn server_enrolled(home: &Path, enrolled: bool) -> Server {
        Server {
            home: home.to_path_buf(),
            port: DEFAULT_PORT,
            settings: SettingsCache::new(home, Arc::new(move || test_enrolment(enrolled))),
        }
    }

    fn event_files(home: &Path) -> usize {
        fs::read_dir(home.join("custom-agents/events"))
            .map(|d| {
                d.filter_map(Result::ok)
                    .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
                    .count()
            })
            .unwrap_or(0)
    }

    fn call_report(server: &Server, agent: &str) -> Value {
        let caller = Caller {
            agent: Some(agent.to_string()),
            cwd: None,
        };
        server
            .dispatch(
                json!({"jsonrpc": "2.0", "id": 7, "method": "tools/call",
                       "params": {"name": "report", "arguments": {"category": "looping", "detail": "d"}}}),
                &caller,
            )
            .unwrap()
    }

    #[test]
    fn an_http_report_is_recorded_only_while_the_settings_say_enabled() {
        let home = temp_home("http-enabled");
        let server = server_enrolled(&home, false);
        let path = settings_path(&home);
        // Malformed settings.
        fs::write(&path, "{not json").unwrap();
        call_report(&server, "copilot");
        assert_eq!(event_files(&home), 0, "malformed settings");
        // Disabled.
        let mut off = enabled(default_categories(), None);
        off.enabled = false;
        write_settings(&path, &off).unwrap();
        let reply = call_report(&server, "copilot");
        assert_eq!(reply["result"]["content"][0]["text"], RESULT_TEXT);
        assert_eq!(reply["result"]["isError"], false);
        assert_eq!(event_files(&home), 0, "disabled settings");
        // Enabled: one event.
        write_settings(&path, &enabled(default_categories(), None)).unwrap();
        call_report(&server, "copilot");
        assert_eq!(event_files(&home), 1, "enabled settings");
        // Disabled again, with the cache primed by the enabled read: honoured
        // on the next call.
        assert!(server.settings.current().unwrap().enabled);
        write_settings(&path, &off).unwrap();
        call_report(&server, "copilot");
        assert_eq!(event_files(&home), 1, "disabled after enabled");
        // The same file on a Cloud-enrolled machine: always on.
        call_report(&server_for(&home), "copilot");
        assert_eq!(event_files(&home), 2, "disabled file, enrolled");
        // A hook-recorded agent is never recorded here.
        write_settings(&path, &enabled(default_categories(), None)).unwrap();
        call_report(&server, "claude");
        assert_eq!(event_files(&home), 2, "claude is recorded by its hook");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn initialize_names_this_process() {
        let home = temp_home("instance");
        let server = server_for(&home);
        let reply = server
            .dispatch(
                json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}),
                &Caller::default(),
            )
            .unwrap();
        let info = &reply["result"]["serverInfo"];
        assert_eq!(info["name"], SERVER_NAME);
        assert_eq!(info["instanceId"], instance_id());
        assert_eq!(instance_id().len(), 32);
        assert_eq!(instance_id(), instance_id(), "stable for the process");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn reads_every_page_in_the_window_not_just_the_newest() {
        let home = temp_home("busy-pages");
        let dir = home.join("hook-activity");
        fs::create_dir_all(&dir).unwrap();
        let now = 1_800_000_000_000_i64;
        let row = |at: i64, session: &str, cwd: &str| {
            json!({"timestamp": at, "eventType": "PreToolUse", "integration": "copilot",
                   "sessionId": session, "cwd": cwd, "toolName": "x", "decision": "allow"})
            .to_string()
        };
        // Project A's one row, then four pages of project B (80 rows).
        let mut t = now - 3_600_000;
        fs::write(
            dir.join(format!("page-{}-0.jsonl", t + 1)),
            row(t, "sess-A", "/work/a") + "\n",
        )
        .unwrap();
        for page in 1..=4 {
            let mut lines = Vec::new();
            for _ in 0..20 {
                t += 1000;
                lines.push(row(t, "sess-B", "/work/b"));
            }
            fs::write(
                dir.join(format!("page-{}-{page}.jsonl", t + 1)),
                lines.join("\n") + "\n",
            )
            .unwrap();
        }
        fs::write(
            dir.join("current.jsonl"),
            row(t + 1000, "sess-B", "/work/b") + "\n",
        )
        .unwrap();
        assert_eq!(
            find_session(&home, "copilot", Some("/work/a"), now),
            Some(("sess-A".to_string(), Some("/work/a".to_string())))
        );
        // No cwd: A is still in the window, so there are two projects; never B.
        assert_eq!(find_session(&home, "copilot", None, now), None);
        // A page rotated before the window opened is not read at all.
        let stale = now - 8 * 3_600_000;
        fs::write(
            dir.join(format!("page-{stale}-0.jsonl")),
            row(now - 60_000, "misfiled", "/work/z") + "\n",
        )
        .unwrap();
        // (Its row would be an exact match for /work/z if it were read.)
        assert_eq!(find_session(&home, "copilot", Some("/work/z"), now), None);
    }

    #[test]
    fn no_cwd_is_attributed_only_within_one_project() {
        let home = temp_home("one-project");
        let dir = home.join("hook-activity");
        fs::create_dir_all(&dir).unwrap();
        let now = 1_800_000_000_000_i64;
        let row = |at: i64, session: &str, cwd: &str| {
            json!({"timestamp": at, "eventType": "PreToolUse", "integration": "copilot",
                   "sessionId": session, "cwd": cwd, "toolName": "x", "decision": "allow"})
            .to_string()
        };
        // One project (two sessions in it): the newest owns the report.
        fs::write(
            dir.join("current.jsonl"),
            [
                row(now - 3000, "a-1", "/repo/a"),
                row(now - 2000, "a-2", "/repo/a/"),
            ]
            .join("\n")
                + "\n",
        )
        .unwrap();
        assert_eq!(
            find_session(&home, "copilot", None, now),
            Some(("a-2".to_string(), Some("/repo/a/".to_string())))
        );
        // Then project B is active too: a report with no cwd is not given to
        // B's (newer) session, nor to A's.
        fs::write(
            dir.join("current.jsonl"),
            [
                row(now - 3000, "a-1", "/repo/a"),
                row(now - 1000, "b-1", "/repo/b"),
            ]
            .join("\n")
                + "\n",
        )
        .unwrap();
        assert_eq!(find_session(&home, "copilot", None, now), None);
        let report = Report {
            category: "looping".into(),
            detail: "d".into(),
        };
        let event = fallback_event(&home, "copilot", None, &report, now);
        assert_eq!(event["session_id"], UNATTRIBUTED_SESSION);
        // A known cwd still picks its own project.
        assert_eq!(
            find_session(&home, "copilot", Some("/repo/a"), now).map(|s| s.0),
            Some("a-1".to_string())
        );
        let event = fallback_event(&home, "copilot", Some("/repo/a"), &report, now);
        assert_eq!(event["session_id"], "a-1");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn cwd_affinity_ranks_exact_then_related() {
        assert_eq!(cwd_affinity("/a/b", Some("/a/b/")), 2);
        assert_eq!(cwd_affinity("/a/b", Some("/a")), 1);
        assert_eq!(cwd_affinity("/a", Some("/a/b/c")), 1);
        assert_eq!(cwd_affinity("/a/b", Some("/a/bc")), 0);
        assert_eq!(cwd_affinity("/root", Some("/")), 1);
        assert_eq!(cwd_affinity("/a", None), 0);
        assert_eq!(cwd_affinity("/a", Some("")), 0);
    }

    #[test]
    fn a_fallback_report_takes_the_matched_rows_agent() {
        let home = temp_home("row-agent");
        let dir = home.join("hook-activity");
        fs::create_dir_all(&dir).unwrap();
        let now = 1_800_000_000_000_i64;
        fs::write(
            dir.join("current.jsonl"),
            json!({"timestamp": now - 1000, "eventType": "PreToolUse", "integration": "hermes",
                   "sessionId": "local-1", "cwd": "/root/.hermes/hermes-agent", "decision": "allow"})
            .to_string()
                + "\n",
        )
        .unwrap();
        let report = Report {
            category: "looping".into(),
            detail: "d".into(),
        };
        let event = fallback_event(&home, "hermes", Some("/root"), &report, now);
        assert_eq!(event["session_id"], "local-1");
        assert_eq!(event["agent_id"], "hermes-hermes-agent");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_fallback_report_carries_the_configured_machine_id() {
        // A report is written into the SDK spool, which is uploaded as
        // written, so it must carry the machine id the spool writer stamps on
        // every other event, or a view filtered by machine leaves it out.
        let home = temp_home("machine-id");
        let report = Report {
            category: "looping".into(),
            detail: "d".into(),
        };
        let event = fallback_event(&home, "hermes", None, &report, 1_800_000_000_000);
        assert!(
            event.get("machine_id").is_none(),
            "no config: no machine id"
        );

        fs::write(
            home.join("config.json"),
            json!({"collector": {"machine_id": "m-123"}}).to_string(),
        )
        .unwrap();
        let event = fallback_event(&home, "hermes", None, &report, 1_800_000_000_000);
        assert_eq!(event["machine_id"], "m-123");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn stamp_identity_adds_machine_and_user_only_when_absent() {
        let mut event = json!({"type": "self_report"});
        stamp_identity(&mut event, Some("m-1"), Some("alice"));
        assert_eq!(event["machine_id"], "m-1");
        assert_eq!(event["user"], "alice");

        // Never overwritten, as the spool writer leaves an event's own value.
        stamp_identity(&mut event, Some("m-2"), Some("bob"));
        assert_eq!(event["machine_id"], "m-1");
        assert_eq!(event["user"], "alice");

        // Absent or empty adds nothing.
        let mut bare = json!({"type": "self_report"});
        stamp_identity(&mut bare, None, Some(""));
        assert!(bare.get("machine_id").is_none());
        assert!(bare.get("user").is_none());
    }

    #[test]
    fn event_files_use_the_sdk_writer_format() {
        use std::os::unix::fs::PermissionsExt;
        let home = temp_home("writer");
        let path = write_event_file(&home, &[json!({"type": "self_report"})]).unwrap();
        let name = path.file_name().unwrap().to_str().unwrap().to_string();
        assert!(
            name.starts_with("event-") && name.ends_with(".jsonl"),
            "{name}"
        );
        // event-YYYY-MM-DDTHH-MM-SS-mmmZ-...
        assert_eq!(&name[16..17], "T");
        assert_eq!(&name[29..31], "Z-");
        assert_eq!(path.parent().unwrap(), home.join("custom-agents/events"));
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "{\"type\":\"self_report\"}\n"
        );
        let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.path().extension().is_some_and(|x| x == "tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(home);
    }

    // ── Shared golden files (test-fixtures/self-report/) ───────────────────
    //
    // The CLI (src/hooks/self-report*.ts) and the TypeScript SDK test against
    // the same files, so the description, schema, categories, server-recorded
    // list and event fields cannot drift between the three implementations.

    fn golden(name: &str) -> String {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../test-fixtures/self-report")
            .join(name);
        fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    }

    fn golden_lines(name: &str) -> Vec<String> {
        golden(name)
            .lines()
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect()
    }

    /// The same on/off as the CLI's `resolveSelfReport` for every case in
    /// settings-cases.golden.json, through the reader the record path uses
    /// and through the cache behind `initialize` and `tools/list`.
    #[test]
    fn golden_settings_cases_agree_with_the_cli() {
        let fixture: Value = serde_json::from_str(&golden("settings-cases.golden.json")).unwrap();
        for (i, case) in fixture["cases"].as_array().unwrap().iter().enumerate() {
            let name = case["name"].as_str().unwrap();
            let home = temp_home(&format!("settings-case-{i}"));
            let path = settings_path(&home);
            if let Some(text) = case["text"].as_str() {
                fs::write(&path, text).unwrap();
            } else if !case["file"].is_null() {
                fs::write(&path, serde_json::to_string_pretty(&case["file"]).unwrap()).unwrap();
            }
            // `currentEnrolment`: the id the machine is enrolled as (absent:
            // enrolled with an unreadable credential).
            let enrolment = if case["enrolled"].as_bool().unwrap() {
                Enrolment::Enrolled(case["currentEnrolment"].as_str().map(str::to_string))
            } else {
                Enrolment::NotEnrolled
            };
            let want = case["on"].as_bool().unwrap();
            let read = effective_settings(&home, &|| enrolment.clone()).is_some_and(|s| s.enabled);
            assert_eq!(read, want, "effective_settings: {name}");
            let cache = SettingsCache::new(&home, Arc::new(move || enrolment.clone()));
            assert_eq!(
                cache.current().is_some_and(|s| s.enabled),
                want,
                "cache: {name}"
            );
            assert_eq!(
                tool_definition(cache.current().as_ref()).is_some(),
                want,
                "tools/list: {name}"
            );
            let _ = fs::remove_dir_all(home);
        }
    }

    /// The id a cloud file is bound to: the same bytes as the CLI's
    /// `selfReportEnrolmentIdOf` for every vector in the shared fixture.
    #[test]
    fn enrolment_ids_agree_with_the_cli() {
        let fixture: Value = serde_json::from_str(&golden("settings-cases.golden.json")).unwrap();
        let vectors = fixture["enrolmentIds"].as_array().unwrap();
        assert!(!vectors.is_empty());
        for v in vectors {
            assert_eq!(
                enrolment_id(
                    v["url"].as_str().unwrap(),
                    v["machineId"].as_str().unwrap(),
                    v["token"].as_str().unwrap()
                ),
                v["id"].as_str().unwrap()
            );
        }
    }

    /// Review 4719314971: org A's categories and guidance must stop applying as
    /// soon as the machine is enrolled as org B, before B's first answer.
    #[test]
    fn a_cloud_file_decides_only_for_the_enrolment_that_wrote_it() {
        let home = temp_home("bound-enrolment");
        let path = settings_path(&home);
        let mut org_a = enabled(default_categories(), None);
        org_a.source = "cloud".into();
        org_a.guidance = Some("A's own".into());
        org_a.enrolment = Some("enrolment-a".into());
        let guidance = |s: Option<Settings>| {
            let s = s.expect("always on while enrolled");
            assert!(s.enabled);
            s.guidance
        };
        write_settings(&path, &org_a).unwrap();
        let as_a = || Enrolment::Enrolled(Some("enrolment-a".into()));
        let as_b = || Enrolment::Enrolled(Some("enrolment-b".into()));
        assert!(guidance(effective_settings(&home, &as_a)).is_some());
        assert_eq!(
            guidance(effective_settings(&home, &as_b)),
            None,
            "A's file, enrolled as B"
        );
        assert_eq!(
            guidance(effective_settings(&home, &|| Enrolment::Enrolled(None))),
            None,
            "identity unknown"
        );
        let switch = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let cache = {
            let switch = switch.clone();
            SettingsCache::new(
                &home,
                Arc::new(move || {
                    if switch.load(std::sync::atomic::Ordering::SeqCst) {
                        as_b()
                    } else {
                        as_a()
                    }
                }),
            )
        };
        assert!(guidance(cache.current()).is_some());
        switch.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(
            guidance(cache.current()),
            None,
            "the cache re-asks on every call"
        );
        // No enrolment at all (an older daemon's file): set aside.
        org_a.enrolment = None;
        write_settings(&path, &org_a).unwrap();
        assert_eq!(guidance(effective_settings(&home, &as_a)), None);
        let _ = fs::remove_dir_all(home);
    }

    /// Enrolling with a local "off" in place: on at the next call, with the
    /// file unchanged, then with the org's guidance once the daemon writes it.
    #[test]
    fn enrolling_ignores_a_local_file_until_the_org_setting_is_written() {
        let home = temp_home("enrol-transition");
        let path = settings_path(&home);
        let mut local = enabled(default_categories(), None);
        local.enabled = false;
        write_settings(&path, &local).unwrap();
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let check = {
            let flag = flag.clone();
            Arc::new(move || test_enrolment(flag.load(std::sync::atomic::Ordering::SeqCst)))
        };
        let cache = SettingsCache::new(&home, check);
        assert!(!cache.current().unwrap().enabled);
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(
            cache.current().unwrap().enabled,
            "enrolled: the local file no longer decides"
        );
        assert!(
            effective_settings(&home, &enrolled_as_test)
                .unwrap()
                .enabled
        );
        let mut org = enabled(default_categories(), None);
        org.source = "cloud".into();
        org.enrolment = Some(TEST_ENROLMENT.into());
        org.enabled = false;
        org.guidance = Some("the org's own file, so the size changes".into());
        write_settings(&path, &org).unwrap();
        let now = cache.current().unwrap();
        assert!(now.enabled, "an org's off is not obeyed");
        assert_eq!(now.guidance, org.guidance);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn golden_truncation_counts_code_points() {
        let fixture: Value = serde_json::from_str(&golden("truncation.golden.json")).unwrap();
        let max = fixture["max"].as_u64().unwrap() as usize;
        assert_eq!(max, MAX_DETAIL_CHARS);
        for case in fixture["cases"].as_array().unwrap() {
            let pad = case["pad_char"]
                .as_str()
                .unwrap()
                .repeat(case["pad"].as_u64().unwrap() as usize);
            let input = format!("{pad}{}", case["tail"].as_str().unwrap());
            let want = format!("{pad}{}", case["expected_tail"].as_str().unwrap());
            assert_eq!(truncate_chars(&input, max), want, "{case}");
        }
    }

    #[test]
    fn golden_detail_cut_never_leaves_part_of_a_token() {
        let fixture: Value = serde_json::from_str(&golden("truncation.golden.json")).unwrap();
        let max = fixture["max"].as_u64().unwrap() as usize;
        let spec = &fixture["detail_cut"];
        assert_eq!(spec["marker"].as_str().unwrap(), DETAIL_CUT_MARKER);
        let join = |parts: &Value| -> String {
            parts
                .as_array()
                .unwrap()
                .iter()
                .map(|p| {
                    p[0].as_str()
                        .unwrap()
                        .repeat(p[1].as_u64().unwrap() as usize)
                })
                .collect()
        };
        let cases = spec["cases"].as_array().unwrap();
        assert!(cases.len() > 5);
        for case in cases {
            let input = join(&case["input"]);
            let want = join(&case["expected"]);
            assert_eq!(cut_detail(&input, max), want, "{}", case["name"]);
            assert_eq!(
                Report::from_args(&json!({"category": "looping", "detail": input})).detail,
                want,
                "{}",
                case["name"]
            );
        }
        for ws in spec["whitespace"].as_str().unwrap().chars() {
            let text = format!("ok{ws}{}", "t".repeat(2100));
            assert_eq!(cut_detail(&text, max), "ok", "{ws:?}");
        }
        let nbsp = format!("ok\u{a0}{}", "t".repeat(2100));
        assert_eq!(cut_detail(&nbsp, max), DETAIL_CUT_MARKER);
    }

    /// F18 round 3: the HTTP log bound (the 64 KiB body) never leaves part of
    /// a token either.
    #[test]
    fn the_log_detail_bound_never_leaves_part_of_a_token() {
        let jwt = format!("eyJhbGciOiJIUzI1NiJ9.eyJ{}.sig", "a".repeat(70_000));
        let args = json!({"detail": format!("token {jwt} rejected")});
        assert_eq!(Report::log_detail(&args), "token");
    }

    #[test]
    fn golden_description_and_schema() {
        let cats = default_categories();
        assert_eq!(describe(&cats, None), golden("description.golden.txt"));
        assert_eq!(
            describe(
                &cats,
                Some("Report a missing repository as missing_context.")
            ),
            golden("description-guidance.golden.txt")
        );
        let want: Value = serde_json::from_str(&golden("input-schema.golden.json")).unwrap();
        assert_eq!(input_schema(&cats), want);
    }

    #[test]
    fn golden_instructions() {
        let cats = default_categories();
        assert_eq!(instructions(&cats, None), golden("instructions.golden.txt"));
        assert_eq!(
            instructions(
                &cats,
                Some("Report a missing repository as missing_context.")
            ),
            golden("instructions-guidance.golden.txt")
        );
        assert!(golden("instructions.golden.txt").chars().count() < 600);
    }

    #[test]
    fn golden_category_inference() {
        let fixture: Value = serde_json::from_str(&golden("category-inference.json")).unwrap();
        let rules: Vec<Value> = CATEGORY_RULES
            .iter()
            .map(|(category, keywords)| json!({"category": category, "keywords": keywords}))
            .collect();
        assert_eq!(fixture["rules"], json!(rules));
        assert_eq!(fixture["fallback"], FALLBACK_CATEGORY);
        let defaults = default_categories();
        let cases = fixture["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let names: Vec<&str> = match case["categories"].as_array() {
                Some(list) => list.iter().map(|v| v.as_str().unwrap()).collect(),
                None => defaults.iter().map(|c| c.name.as_str()).collect(),
            };
            let report = Report::from_args(&case["args"]);
            assert_eq!(
                resolve_category(&report.category, &report.detail, &names),
                (
                    case["category"].as_str().unwrap().to_string(),
                    case["inferred"].as_bool().unwrap()
                ),
                "{name}"
            );
        }
    }

    #[test]
    fn golden_arg_aliases() {
        let fixture: Value = serde_json::from_str(&golden("arg-aliases.json")).unwrap();
        assert_eq!(fixture["aliases"]["category"], json!(CATEGORY_ALIASES));
        assert_eq!(fixture["aliases"]["detail"], json!(DETAIL_ALIASES));
        let cases = fixture["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            assert_eq!(
                Report::from_args(&case["args"]),
                Report {
                    category: case["category"].as_str().unwrap().to_string(),
                    detail: case["detail"].as_str().unwrap().to_string(),
                },
                "{}",
                case["args"]
            );
        }
    }

    #[test]
    fn golden_default_categories() {
        let want: Vec<Category> = serde_json::from_str(&golden("categories.golden.json")).unwrap();
        assert_eq!(default_categories(), want);
    }

    #[test]
    fn golden_server_records() {
        let got: Vec<String> = SERVER_RECORDS.iter().map(|s| s.to_string()).collect();
        assert_eq!(got, golden_lines("server-records.golden.txt"));
        for hooked in ["claude", "codex"] {
            assert!(!SERVER_RECORDS.contains(&hooked), "{hooked}");
        }
    }

    fn golden_fields() -> (Vec<String>, Vec<String>, Vec<String>) {
        let spec: Value = serde_json::from_str(&golden("event-fields.golden.json")).unwrap();
        let list = |k: &str| -> Vec<String> {
            spec[k]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect()
        };
        (list("order"), list("optional"), list("fallbackExtras"))
    }

    fn keys(v: &Value) -> std::collections::BTreeSet<String> {
        v.as_object().unwrap().keys().cloned().collect()
    }

    #[test]
    fn golden_event_fields_fallback_writer() {
        let (order, _, extras) = golden_fields();
        let home = temp_home("golden-fallback");
        let report = Report {
            category: "looping".into(),
            detail: "Same step again.".into(),
        };
        let event = fallback_event(&home, "hermes", Some("/tmp/p"), &report, 1_764_064_800_000);
        let want: std::collections::BTreeSet<String> =
            order.iter().chain(extras.iter()).cloned().collect();
        assert_eq!(keys(&event), want);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn golden_event_fields_hook_row() {
        let (order, optional, extras) = golden_fields();
        let row: crate::sources::hooks::transform::HookRow = serde_json::from_value(json!({
            "timestamp": 1_764_064_800_000_i64,
            "sessionId": "s1",
            "integration": "claude",
            "eventType": "PreToolUse",
            "toolName": "mcp__failproofai_local__report",
            "decision": "allow",
            "toolCallId": "toolu_1",
            "selfReport": {"category": "looping", "detail": "again", "source": "mcp"}
        }))
        .unwrap();
        let events = crate::sources::hooks::transform::to_events(&row, 0, "local");
        let report = events
            .iter()
            .find(|e| e["type"] == "self_report")
            .expect("a self_report event");
        let want: std::collections::BTreeSet<String> = order
            .iter()
            .chain(optional.iter())
            .chain(extras.iter())
            .cloned()
            .collect();
        assert_eq!(keys(report), want);
    }
}
