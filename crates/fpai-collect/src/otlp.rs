//! Opaque OTLP/HTTP relay. No translation, decompression or event-uploader reuse.
//! Each batch is a JSON metadata line followed by the exact request bytes.
//! SDK exporters publish the same format; only atomic .jsonl files are read.
//!
//! Manual recovery of credential refusals (401/403): stop the daemon and verify
//! a working `events:add` key for the SAME Cloud origin and organization. Back up
//! the affected files under `<FAILPROOFAI_HOME>/state/failed/otlp/`, then move only
//! those batches into `state/spool-otlp/` with fresh `otlp-<unique>.jsonl` names,
//! never overwriting another file or changing their metadata/body bytes. Restart
//! the daemon and confirm delivery before removing the backup. Never recover
//! queues archived by `org_boundary` into a different organization's spool.
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::routing::post;
use serde::{Deserialize, Serialize};

use crate::config::{DEFAULT_HELD_MAX_MB, Ingest, OtlpSettings};
use crate::held::{self, PlanLimit};
use crate::supervisor::{Shutdown, TaskError, TaskSpec};
use crate::uploader::{ParkedName, cleartext_refusal, new_request_id};

pub const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
/// The local OTLP paths: what the relay listens on and what the SDK spool
/// metadata carries. Standard OTLP, because agents and SDKs speak it to us.
const PATHS: [&str; 3] = ["/v1/traces", "/v1/logs", "/v1/metrics"];
/// Cloud's OTLP base is `<origin>/otel`; each batch goes to that plus its path.
const CLOUD_OTLP_PREFIX: &str = "/otel";

#[derive(Debug, Serialize, Deserialize)]
pub struct Metadata {
    pub path: String,
    pub content_type: String,
    pub encoding: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct RelayHealth {
    relay: String,
    last_upload: Option<String>,
}

/// The relay's queue under the state root. Shared with `org_boundary`, which
/// must archive it on an org change before a relay with the new key starts.
pub fn spool_dir(state: &Path) -> PathBuf {
    state.join("spool-otlp")
}

/// Nested under failed, isolated from the NDJSON events sweeper.
pub fn failed_dir(state: &Path) -> PathBuf {
    state.join("failed").join("otlp")
}

struct Relay {
    spool: PathBuf,
    failed: PathBuf,
    /// Requests holding a session refused over the plan limit, kept whole.
    held: PathBuf,
    /// Half of `collector.held_max_mb`; the sessions in [`crate::held`] get the rest.
    held_max_bytes: u64,
    health_file: PathBuf,
    health: Mutex<RelayHealth>,
    client: reqwest::Client,
    /// Cloud's OTLP base URL, `<origin>/otel`.
    cloud_base: String,
    key: String,
    receiving: tokio::sync::Semaphore,
    /// First in-request retry delay; doubles per attempt. Tests shrink it.
    retry_base: Duration,
}

/// What became of one delivery attempt.
#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    /// Delivered, parked or abandoned for shutdown: the loop moves on.
    Settled,
    /// No HTTP response at all. The batch keeps its name and place — a
    /// transport failure says nothing about the batch, so it never counts
    /// toward poison — and the loop backs off before trying again.
    Unreachable,
    /// It waits in `held`: Cloud refused a session in it over the plan limit.
    Held,
    /// It was in `held` and got no answer about the limit, so it stays there.
    Unanswered,
}

impl Outcome {
    /// After a pass over `held` that ended like this, how long until the next.
    fn next_held_pass(&self) -> Duration {
        match self {
            Outcome::Settled | Outcome::Held => held::ASK_EVERY,
            Outcome::Unreachable | Outcome::Unanswered => held::ASK_AGAIN_AFTER_FAILURE,
        }
    }
}

/// Loop pause after an unreachable endpoint; doubles up to the cap.
const OFFLINE_BACKOFF_START: Duration = Duration::from_secs(5);
const OFFLINE_BACKOFF_MAX: Duration = Duration::from_secs(300);

impl Relay {
    fn new(home: &Path, ingest: &Ingest) -> Result<Self, TaskError> {
        // The relay forwards with the same key to the same origin as the
        // uploader, so it refuses the same URLs (see `cleartext_refusal`).
        if let Some(reason) = cleartext_refusal(&ingest.url) {
            return Err(TaskError(reason));
        }
        let url = reqwest::Url::parse(&ingest.url).map_err(|e| TaskError(e.to_string()))?;
        let cloud_base = format!("{}{CLOUD_OTLP_PREFIX}", url.origin().ascii_serialization());
        let health_file = home.join("state/otlp-health.json");
        let mut health = fs::read(&health_file)
            .ok()
            .and_then(|b| serde_json::from_slice::<RelayHealth>(&b).ok())
            .unwrap_or_default();
        health.relay = "off".to_string();
        Ok(Self {
            spool: spool_dir(&home.join("state")),
            failed: failed_dir(&home.join("state")),
            held: held::otlp_dir(&home.join("state")),
            held_max_bytes: crate::config::load(home)
                .map_or(DEFAULT_HELD_MAX_MB, |cfg| cfg.settings.held_max_mb)
                .saturating_mul(1024 * 1024 / 2),
            health_file,
            health: Mutex::new(health),
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(30))
                .build()
                .map_err(|e| TaskError(e.to_string()))?,
            cloud_base,
            key: ingest.key.clone(),
            receiving: tokio::sync::Semaphore::new(16),
            retry_base: Duration::from_secs(1),
        })
    }

    fn report(&self, relay: Option<&str>, upload: Option<String>) {
        let Ok(mut health) = self.health.lock() else {
            return;
        };
        if let Some(relay) = relay {
            health.relay = relay.to_string();
        }
        if let Some(upload) = upload {
            health.last_upload = Some(upload);
        }
        if let Ok(bytes) = serde_json::to_vec(&*health) {
            let _ = atomic_write(&self.health_file, &bytes);
        }
    }

    async fn deliver(&self, path: &Path, sd: &Shutdown) -> Outcome {
        let bytes = match tokio::fs::read(path).await {
            Ok(bytes) => bytes,
            Err(_) => return Outcome::Settled,
        };
        let Some(split) = bytes.iter().position(|b| *b == b'\n') else {
            self.park(path, None).await;
            return Outcome::Settled;
        };
        let metadata: Metadata = match serde_json::from_slice(&bytes[..split]) {
            Ok(metadata) => metadata,
            Err(_) => {
                self.park(path, None).await;
                return Outcome::Settled;
            }
        };
        if !PATHS.contains(&metadata.path.as_str()) || bytes.len() - split - 1 > MAX_BODY_BYTES {
            self.park(path, Some(400)).await;
            return Outcome::Settled;
        }
        let body = &bytes[split + 1..];
        // The outcome of the LAST attempt decides: a 503 followed by a dropped
        // connection is still an unreachable endpoint, not a server verdict.
        let mut status = None;
        let waiting = path.parent() == Some(self.held.as_path());
        let attempts = if waiting { 1 } else { 5 };
        for attempt in 0..attempts {
            if sd.is_set() {
                return Outcome::Settled;
            }
            let mut request = self
                .client
                .post(format!("{}{}", self.cloud_base, metadata.path))
                .bearer_auth(&self.key)
                .header("Content-Type", &metadata.content_type)
                // Tells Cloud that this sender holds what it refuses.
                .header("X-Failproofai-Collector-Version", env!("CARGO_PKG_VERSION"))
                .body(body.to_vec());
            if let Some(encoding) = &metadata.encoding {
                request = request.header("Content-Encoding", encoding);
            }
            let response = request.send().await;
            let mut delay = self.retry_base * (1 << attempt);
            match response {
                Ok(response) => {
                    let code = response.status().as_u16();
                    status = Some(code);
                    if code == 200 {
                        let content_type = response
                            .headers()
                            .get("content-type")
                            .and_then(|h| h.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        // Bound response size too; an ingest proxy need not be trusted.
                        let mut response = response;
                        let mut result = Vec::new();
                        loop {
                            let chunk = match response.chunk().await {
                                Ok(Some(chunk)) => chunk,
                                Ok(None) => break,
                                Err(_) => {
                                    self.report(
                                        None,
                                        Some("response interrupted; retained".into()),
                                    );
                                    return Outcome::Unreachable;
                                }
                            };
                            if result.len() + chunk.len() > 64 * 1024 {
                                self.park(path, Some(code)).await;
                                return Outcome::Settled;
                            }
                            result.extend_from_slice(&chunk);
                        }
                        let rejected = rejected_count(&result, &content_type);
                        if rejected > 0 {
                            tracing::warn!(rejected, signal = %metadata.path, "OTLP partial_success delivered");
                        }
                        self.report(None, Some(format!("200 delivered; rejected={rejected}")));
                        let _ = tokio::fs::remove_file(path).await;
                        return Outcome::Settled;
                    }
                    delay = retry_after(response.headers()).unwrap_or(delay);
                    if code == 429
                        && PlanLimit::parse(&response.bytes().await.unwrap_or_default()).is_some()
                    {
                        self.report(None, Some("429 over the plan's session limit; held".into()));
                        if let Err(err) = self.hold(path) {
                            tracing::warn!(%err, "could not hold an OTLP request; it stays queued");
                            // Still first in the queue: back off, or a full disk
                            // would send it again four times a second.
                            return Outcome::Unreachable;
                        }
                        return Outcome::Held;
                    }
                    if waiting && !matches!(code, 400 | 413 | 415 | 422) {
                        // A bad key or a server in trouble says nothing about
                        // this request, and the next would get the same.
                        self.report(None, Some(format!("{code}; held")));
                        return Outcome::Unanswered;
                    }
                    self.report(None, Some(format!("{code} parked")));
                    if !retryable_status(code) {
                        break;
                    }
                }
                Err(_) => {
                    status = None;
                    self.report(None, Some("network error; retained".to_string()));
                }
            }
            if attempt + 1 < attempts && !sd.sleep(delay).await {
                return Outcome::Settled;
            }
        }
        if status.is_none() {
            return Outcome::Unreachable;
        }
        self.park(path, status).await;
        Outcome::Settled
    }

    /// Keep a request until its sessions are let in or expire. It is opaque, so
    /// it cannot be split: Cloud stored the sessions it let in, and drops them as
    /// duplicates when the request goes again.
    fn hold(&self, path: &Path) -> io::Result<()> {
        if path.parent() == Some(self.held.as_path()) {
            return Ok(());
        }
        let Some(name) = path.file_name() else {
            return Ok(());
        };
        fs::create_dir_all(&self.held)?;
        fs::rename(path, self.held.join(name))?;
        File::open(&self.held)?.sync_all()?;
        let mut total = held::tree_bytes(&self.held);
        for (size, oldest) in self.held_oldest_first() {
            if total <= self.held_max_bytes {
                break;
            }
            fs::remove_file(&oldest)?;
            total = total.saturating_sub(size);
            tracing::warn!(
                file = %oldest.display(),
                "dropped an OTLP request held over the plan limit: collector.held_max_mb is full"
            );
        }
        Ok(())
    }

    fn held_oldest_first(&self) -> Vec<(u64, PathBuf)> {
        let mut found: Vec<_> = fs::read_dir(&self.held)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let meta = entry.metadata().ok()?;
                Some((meta.modified().ok()?, meta.len(), entry.path()))
            })
            .collect();
        found.sort();
        found
            .into_iter()
            .map(|(_, size, path)| (size, path))
            .collect()
    }

    /// Send held requests, oldest first, until one has to go on waiting.
    async fn drain_held(&self, sd: &Shutdown) -> Outcome {
        for (_, path) in self.held_oldest_first() {
            if sd.is_set() {
                break;
            }
            match self.deliver(&path, sd).await {
                Outcome::Settled => {}
                stop => return stop,
            }
        }
        Outcome::Settled
    }

    async fn park(&self, path: &Path, status: Option<u16>) {
        if tokio::fs::create_dir_all(&self.failed).await.is_err() {
            return;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            return;
        };
        let mut parked = ParkedName::parse(name);
        parked.attempt = parked.attempt.saturating_add(1);
        parked.client_status = status.filter(|c| !retryable_status(*c));
        if !status.is_some_and(retryable_status) {
            parked.client_attempts = parked.client_attempts.saturating_add(1);
        }
        parked.poison = !status.is_some_and(retryable_status) && parked.client_attempts >= 3;
        let target = self.failed.join(parked.render());
        if tokio::fs::rename(path, target).await.is_ok() {
            let _ = File::open(&self.failed).and_then(|f| f.sync_all());
        }
    }
}

fn retryable_status(code: u16) -> bool {
    matches!(code, 408 | 429 | 500..=599)
}

fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    let value = headers.get("retry-after")?.to_str().ok()?;
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    Some(
        httpdate::parse_http_date(value)
            .ok()?
            .duration_since(SystemTime::now())
            .unwrap_or_default(),
    )
}

fn varint(bytes: &[u8], cursor: &mut usize) -> Option<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let byte = *bytes.get(*cursor)?;
        *cursor += 1;
        value |= u64::from(byte & 127) << shift;
        if byte & 128 == 0 {
            return Some(value);
        }
    }
    None
}

/// Export response field 1 is partial_success; its field 1 is rejected count.
/// Only response metadata is read — payload translation belongs to Cloud.
fn rejected_count(bytes: &[u8], content_type: &str) -> u64 {
    if content_type.contains("json") || bytes.first() == Some(&b'{') {
        let Ok(value) = serde_json::from_slice::<serde_json::Value>(bytes) else {
            return 0;
        };
        let partial = value
            .get("partialSuccess")
            .or_else(|| value.get("partial_success"));
        return partial
            .and_then(|p| {
                [
                    "rejectedSpans",
                    "rejectedLogRecords",
                    "rejectedDataPoints",
                    "rejected_spans",
                    "rejected_log_records",
                    "rejected_data_points",
                ]
                .iter()
                .find_map(|key| {
                    p.get(key)
                        .and_then(|n| n.as_u64().or_else(|| n.as_str()?.parse().ok()))
                })
            })
            .unwrap_or(0);
    }
    let mut cursor = 0;
    if varint(bytes, &mut cursor) != Some(10) {
        return 0;
    }
    let Some(length) = varint(bytes, &mut cursor) else {
        return 0;
    };
    let Some(end) = cursor.checked_add(length as usize) else {
        return 0;
    };
    let Some(partial) = bytes.get(cursor..end) else {
        return 0;
    };
    cursor = 0;
    if varint(partial, &mut cursor) != Some(8) {
        return 0;
    }
    varint(partial, &mut cursor).unwrap_or(0)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("missing directory"))?;
    fs::create_dir_all(dir)?;
    let temp = dir.join(format!(".{}.tmp", new_request_id()));
    let result = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        File::open(dir)?.sync_all()
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub fn spool_request(spool: &Path, metadata: &Metadata, body: &[u8]) -> io::Result<PathBuf> {
    if !PATHS.contains(&metadata.path.as_str()) || body.len() > MAX_BODY_BYTES {
        return Err(io::Error::other("invalid OTLP path or body size"));
    }
    let mut bytes = serde_json::to_vec(metadata)?;
    bytes.push(b'\n');
    bytes.extend_from_slice(body);
    let path = spool.join(format!("otlp-{}.jsonl", new_request_id()));
    atomic_write(&path, &bytes)?;
    Ok(path)
}

async fn receive(State(relay): State<Arc<Relay>>, request: Request) -> Response {
    let Ok(_permit) = relay.receiving.try_acquire() else {
        return Response::builder().status(503).body(Body::empty()).unwrap();
    };
    let path = request.uri().path().to_string();
    let content_type = request
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("application/x-protobuf")
        .to_string();
    if !matches!(
        content_type.split(';').next(),
        Some("application/json" | "application/x-protobuf" | "application/protobuf")
    ) {
        return Response::builder().status(415).body(Body::empty()).unwrap();
    }
    let encoding = request
        .headers()
        .get("content-encoding")
        .and_then(|h| h.to_str().ok())
        .map(str::to_string);
    let is_json = content_type.contains("json");
    let body = match tokio::time::timeout(
        Duration::from_secs(30),
        to_bytes(request.into_body(), MAX_BODY_BYTES),
    )
    .await
    {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => {
            return Response::builder()
                .status(StatusCode::PAYLOAD_TOO_LARGE)
                .body(Body::empty())
                .unwrap();
        }
        Err(_) => {
            return Response::builder()
                .status(StatusCode::REQUEST_TIMEOUT)
                .body(Body::empty())
                .unwrap();
        }
    };
    let spool = relay.spool.clone();
    let metadata = Metadata {
        path,
        content_type,
        encoding,
    };
    match tokio::task::spawn_blocking(move || spool_request(&spool, &metadata, &body)).await {
        Ok(Ok(_)) => Response::builder()
            .status(200)
            .header(
                "Content-Type",
                if is_json {
                    "application/json"
                } else {
                    "application/x-protobuf"
                },
            )
            .body(Body::from(if is_json {
                b"{}".as_slice()
            } else {
                b"".as_slice()
            }))
            .unwrap(),
        _ => Response::builder().status(503).body(Body::empty()).unwrap(),
    }
}

async fn listen(relay: Arc<Relay>, port: u16, sd: Shutdown) -> Result<(), TaskError> {
    // Binding an IPv4 address, never a configurable host, makes loopback-only
    // structural: no config or environment variable can expose the listener.
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let listener = match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(err) => {
            tracing::warn!(port, %err, "OTLP relay off: loopback port unavailable; daemon continues");
            relay.report(Some("port_busy"), None);
            return Ok(()); // Clean exit: supervisor does not restart/log repeatedly.
        }
    };
    relay.report(Some("listening"), None);
    let app = Router::new()
        .route("/v1/traces", post(receive))
        .route("/v1/logs", post(receive))
        .route("/v1/metrics", post(receive))
        .with_state(relay.clone());
    let result = axum::serve(listener, app)
        .with_graceful_shutdown(async move { while sd.sleep(Duration::from_millis(100)).await {} })
        .await;
    relay.report(Some("off"), None);
    result.map_err(|e| TaskError(e.to_string()))
}

async fn deliver_loop(
    relay: Arc<Relay>,
    sd: Shutdown,
    flush_now: Arc<AtomicBool>,
) -> Result<(), TaskError> {
    let mut last_failed = tokio::time::Instant::now();
    let mut next_held = tokio::time::Instant::now();
    let mut offline: Option<Duration> = None;
    while !sd.is_set() {
        let mut unreachable = false;
        'scan: for directory in [&relay.spool, &relay.failed] {
            if directory == &relay.failed && last_failed.elapsed() < Duration::from_secs(3600) {
                continue;
            }
            if directory == &relay.failed {
                last_failed = tokio::time::Instant::now();
            }
            let Ok(mut entries) = tokio::fs::read_dir(directory).await else {
                continue;
            };
            let mut delivered = 0;
            while let Ok(Some(entry)) = entries.next_entry().await {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.starts_with("otlp-")
                    || !name.ends_with(".jsonl")
                    || !ParkedName::parse(&name).is_auto_retryable()
                {
                    continue;
                }
                if entry.file_type().await.is_ok_and(|t| t.is_file()) {
                    if relay.deliver(&entry.path(), &sd).await == Outcome::Unreachable {
                        // Every other batch would fail the same way; stop
                        // and back off rather than burn through the queue.
                        unreachable = true;
                        break 'scan;
                    }
                    delivered += 1;
                    if delivered >= 32 || sd.is_set() {
                        break;
                    }
                }
            }
        }
        if flush_now.swap(false, Ordering::SeqCst) {
            next_held = tokio::time::Instant::now();
        }
        if !unreachable && tokio::time::Instant::now() >= next_held {
            let outcome = relay.drain_held(&sd).await;
            unreachable = outcome == Outcome::Unreachable;
            next_held = tokio::time::Instant::now() + outcome.next_held_pass();
        }
        offline = unreachable
            .then(|| offline.map_or(OFFLINE_BACKOFF_START, |d| (d * 2).min(OFFLINE_BACKOFF_MAX)));
        let pause = offline.unwrap_or(Duration::from_millis(250));
        if !sd.sleep(pause).await {
            break;
        }
    }
    Ok(())
}

/// `flush_now` asks about held requests at once: `failproofai flush`.
pub fn tasks(
    home: PathBuf,
    ingest: Ingest,
    settings: &OtlpSettings,
    flush_now: Arc<AtomicBool>,
) -> Vec<TaskSpec> {
    let relay = match Relay::new(&home, &ingest) {
        Ok(relay) => Arc::new(relay),
        Err(err) => {
            tracing::warn!(%err, "OTLP relay disabled");
            return Vec::new();
        }
    };
    let delivery = relay.clone();
    let port = settings.port;
    // SDK exporters opt in by publishing raw OTLP batches. Delivery needs no
    // TCP listener; an untouched machine has no batches and sends nothing.
    let mut tasks = vec![TaskSpec::new("otlp-delivery", move |sd| {
        deliver_loop(delivery.clone(), sd, flush_now.clone())
    })];
    if settings.enabled {
        tasks.push(TaskSpec::new("otlp-relay", move |sd| {
            listen(relay.clone(), port, sd)
        }));
    }
    tasks
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{header, method, path},
    };

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fpai-otlp-{}", new_request_id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn shutdown() -> Shutdown {
        Shutdown::for_test(Arc::new(AtomicBool::new(false)))
    }
    fn batch(relay: &Relay, body: &[u8]) -> PathBuf {
        spool_request(
            &relay.spool,
            &Metadata {
                path: "/v1/logs".into(),
                content_type: "application/json".into(),
                encoding: Some("gzip".into()),
            },
            body,
        )
        .unwrap()
    }

    #[tokio::test]
    async fn every_signal_gets_exactly_one_cloud_prefix() {
        let server = MockServer::start().await;
        let home = temp();
        // Saved credentials may name the event endpoint or the OTLP base.
        // Neither path is carried into the upstream URL a second time.
        for suffix in ["", "/v1/events", "/otel", "/otel/v1/logs"] {
            let relay = Relay::new(
                &home,
                &Ingest {
                    url: format!("{}{suffix}", server.uri()),
                    key: "test".into(),
                },
            )
            .unwrap();
            for signal in PATHS {
                Mock::given(method("POST"))
                    .and(path(format!("/otel{signal}")))
                    .and(header("authorization", "Bearer test"))
                    .respond_with(ResponseTemplate::new(200))
                    .expect(1)
                    .mount(&server)
                    .await;
                let file = spool_request(
                    &relay.spool,
                    &Metadata {
                        path: signal.into(),
                        content_type: "application/json".into(),
                        encoding: None,
                    },
                    b"{}",
                )
                .unwrap();
                relay.deliver(&file, &shutdown()).await;
                assert!(!file.exists());
                server.verify().await;
                server.reset().await;
            }
        }
        fs::remove_dir_all(home).unwrap();
    }

    #[tokio::test]
    async fn durable_opaque_forward_and_partial_success() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/otel/v1/logs"))
            .and(header("authorization", "Bearer test"))
            .and(header("content-type", "application/json"))
            .and(header("content-encoding", "gzip"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(
                    serde_json::json!({"partialSuccess":{"rejectedLogRecords":"2"}}),
                ),
            )
            .expect(1)
            .mount(&server)
            .await;
        let home = temp();
        let relay = Relay::new(
            &home,
            &Ingest {
                url: format!("{}/v1/events", server.uri()),
                key: "test".into(),
            },
        )
        .unwrap();
        let body = b"\x1f\x8b\x00opaque-gzip";
        let file = batch(&relay, body);
        let stored = fs::read(&file).unwrap();
        assert!(stored.ends_with(body));
        relay.deliver(&file, &shutdown()).await;
        assert!(!file.exists());
        assert_eq!(server.received_requests().await.unwrap()[0].body, body);
        assert!(
            fs::read_to_string(&relay.health_file)
                .unwrap()
                .contains("rejected=2")
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[tokio::test]
    async fn retries_503_retry_after_then_delivers() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(503).insert_header("Retry-After", "1"))
            .up_to_n_times(1)
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let home = temp();
        let relay = Relay::new(
            &home,
            &Ingest {
                url: server.uri(),
                key: "test".into(),
            },
        )
        .unwrap();
        let file = batch(&relay, b"{}");
        let start = tokio::time::Instant::now();
        relay.deliver(&file, &shutdown()).await;
        assert!(start.elapsed() >= Duration::from_secs(1));
        assert!(!file.exists());
        fs::remove_dir_all(home).unwrap();
    }

    #[tokio::test]
    async fn parks_400_and_404_without_retry_or_loss() {
        for code in [400, 404] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(code))
                .expect(1)
                .mount(&server)
                .await;
            let home = temp();
            let relay = Relay::new(
                &home,
                &Ingest {
                    url: server.uri(),
                    key: "test".into(),
                },
            )
            .unwrap();
            let file = batch(&relay, b"unchanged");
            let original = fs::read(&file).unwrap();
            relay.deliver(&file, &shutdown()).await;
            assert!(!file.exists());
            let parked = fs::read_dir(&relay.failed)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            assert!(
                parked
                    .to_str()
                    .unwrap()
                    .contains(&format!(".a1.r1.c{code}.jsonl"))
            );
            assert_eq!(fs::read(&parked).unwrap(), original);
            assert!(
                !ParkedName::parse(parked.file_name().unwrap().to_str().unwrap())
                    .is_auto_retryable()
            );
            fs::remove_dir_all(home).unwrap();
        }
    }

    #[tokio::test]
    async fn temporary_http_failures_remain_retryable_after_four_parks() {
        for status in [429, 500, 503] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(status))
                .expect(20)
                .mount(&server)
                .await;
            let home = temp();
            let mut relay = Relay::new(
                &home,
                &Ingest {
                    url: server.uri(),
                    key: "test".into(),
                },
            )
            .unwrap();
            relay.retry_base = Duration::from_millis(1);
            let mut file = batch(&relay, b"kept");
            let original = fs::read(&file).unwrap();
            for _ in 0..4 {
                relay.deliver(&file, &shutdown()).await;
                file = fs::read_dir(&relay.failed)
                    .unwrap()
                    .next()
                    .unwrap()
                    .unwrap()
                    .path();
                assert!(
                    ParkedName::parse(file.file_name().unwrap().to_str().unwrap())
                        .is_auto_retryable()
                );
                assert_eq!(fs::read(&file).unwrap(), original);
            }
            server.verify().await;
            server.reset().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(401))
                .expect(1)
                .mount(&server)
                .await;
            relay.deliver(&file, &shutdown()).await;
            file = fs::read_dir(&relay.failed)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            let state = ParkedName::parse(file.file_name().unwrap().to_str().unwrap());
            assert_eq!(state.client_status, Some(401));
            assert!(!state.poison);
            assert!(!state.is_auto_retryable());
            assert_eq!(fs::read(&file).unwrap(), original);
            server.verify().await;
            server.reset().await;
            Mock::given(method("POST"))
                .and(header("authorization", "Bearer replacement"))
                .respond_with(ResponseTemplate::new(200))
                .expect(1)
                .mount(&server)
                .await;
            // Follow the documented manual requeue after fixing same-org credentials.
            relay.key = "replacement".into();
            let requeued = relay.spool.join(format!("otlp-{}.jsonl", new_request_id()));
            fs::rename(&file, &requeued).unwrap();
            assert_eq!(fs::read(&requeued).unwrap(), original);
            assert!(
                ParkedName::parse(requeued.file_name().unwrap().to_str().unwrap())
                    .is_auto_retryable()
            );
            file = requeued;
            relay.deliver(&file, &shutdown()).await;
            assert!(!file.exists());
            server.verify().await;
            fs::remove_dir_all(home).unwrap();
        }
    }

    #[tokio::test]
    async fn interrupted_success_response_keeps_the_spool_batch() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            assert!(stream.read(&mut request).await.unwrap() > 0);
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{").await.unwrap();
        });
        let home = temp();
        let relay = Relay::new(
            &home,
            &Ingest {
                url,
                key: "key".into(),
            },
        )
        .unwrap();
        let file = batch(&relay, b"kept");
        let original = fs::read(&file).unwrap();
        assert!(matches!(
            relay.deliver(&file, &shutdown()).await,
            Outcome::Unreachable
        ));
        assert_eq!(fs::read(&file).unwrap(), original);
        server.await.unwrap();
        fs::remove_dir_all(home).unwrap();
    }

    #[tokio::test]
    async fn transport_failures_never_poison_and_the_batch_delivers_once_reachable() {
        let reserved = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let dead = format!("http://{}", reserved.local_addr().unwrap());
        drop(reserved);
        let home = temp();
        let mut offline = Relay::new(
            &home,
            &Ingest {
                url: dead,
                key: "test".into(),
            },
        )
        .unwrap();
        offline.retry_base = Duration::from_millis(1);
        let file = batch(&offline, b"kept");
        let original = fs::read(&file).unwrap();
        // Well past the old poison threshold of three parked attempts.
        for _ in 0..6 {
            assert_eq!(
                offline.deliver(&file, &shutdown()).await,
                Outcome::Unreachable
            );
            assert_eq!(fs::read(&file).unwrap(), original);
        }
        assert!(
            fs::read_dir(&offline.failed)
                .map(|entries| entries.count() == 0)
                .unwrap_or(true),
            "a transport failure parked or poisoned the batch"
        );
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let online = Relay::new(
            &home,
            &Ingest {
                url: server.uri(),
                key: "test".into(),
            },
        )
        .unwrap();
        assert_eq!(online.deliver(&file, &shutdown()).await, Outcome::Settled);
        assert!(!file.exists());
        assert_eq!(server.received_requests().await.unwrap()[0].body, b"kept");
        fs::remove_dir_all(home).unwrap();
    }

    #[tokio::test]
    async fn busy_port_exits_cleanly_without_supervisor_failure() {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let home = temp();
        let relay = Arc::new(
            Relay::new(
                &home,
                &Ingest {
                    url: "http://127.0.0.1:1".into(),
                    key: "test".into(),
                },
            )
            .unwrap(),
        );
        assert!(listen(relay.clone(), port, shutdown()).await.is_ok());
        assert!(
            fs::read_to_string(&relay.health_file)
                .unwrap()
                .contains("port_busy")
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[tokio::test]
    async fn loopback_receiver_limits_and_acknowledges_only_durable_batches() {
        let home = temp();
        let relay = Arc::new(
            Relay::new(
                &home,
                &Ingest {
                    url: "http://127.0.0.1:1".into(),
                    key: "test".into(),
                },
            )
            .unwrap(),
        );
        let reserved = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = reserved.local_addr().unwrap().port();
        drop(reserved);
        let flag = Arc::new(AtomicBool::new(false));
        let task = tokio::spawn(listen(
            relay.clone(),
            port,
            Shutdown::for_test(flag.clone()),
        ));
        let client = reqwest::Client::new();
        let url = format!("http://127.0.0.1:{port}/v1/traces");
        let mut response = None;
        for _ in 0..30 {
            match client
                .post(&url)
                .header("Content-Type", "application/x-protobuf")
                .body(vec![0, 255, 1])
                .send()
                .await
            {
                Ok(r) => {
                    response = Some(r);
                    break;
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(10)).await,
            }
        }
        assert_eq!(response.unwrap().status(), 200);
        let stored = fs::read_dir(&relay.spool)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert!(fs::read(stored).unwrap().ends_with(&[0, 255, 1]));
        assert_eq!(
            client
                .post(url)
                .body(vec![0; MAX_BODY_BYTES + 1])
                .send()
                .await
                .unwrap()
                .status(),
            413
        );
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
        task.await.unwrap().unwrap();
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn protobuf_partial_success_and_retry_dates() {
        assert_eq!(rejected_count(&[10, 2, 8, 3], "application/x-protobuf"), 3);
        assert_eq!(rejected_count(&[], "application/x-protobuf"), 0);
        let mut headers = HeaderMap::new();
        headers.insert(
            "retry-after",
            httpdate::fmt_http_date(SystemTime::now() + Duration::from_secs(10))
                .parse()
                .unwrap(),
        );
        assert!(retry_after(&headers).unwrap() >= Duration::from_secs(8));
    }

    #[test]
    fn per_agent_overrides_and_relay_are_opt_in() {
        let settings: crate::config::Settings = serde_json::from_value(serde_json::json!({
            "sessions": true, "agents": { "claude": { "sessions": false }, "codex": {} }
        }))
        .unwrap();
        assert!(!settings.sessions_for("claude"));
        assert!(!settings.sessions_for("claude-subagent"));
        assert!(settings.sessions_for("codex"));
        assert!(!settings.otlp.enabled);
        assert_eq!(settings.otlp.port, 4318);
    }

    /// The relay forwards with the ingest key to the ingest origin, so it
    /// refuses the plain-http URLs the uploader does (FailproofAI/agenteye#1799).
    #[test]
    fn a_plain_http_ingest_url_to_another_host_starts_no_relay() {
        let home = temp();
        let ingest = |url: &str| Ingest {
            url: url.into(),
            key: "secret-ingest-key".into(),
        };
        let refused = Relay::new(&home, &ingest("http://10.0.0.5:8080/v1/events"));
        let reason = refused.err().expect("plain http to another host").0;
        assert!(reason.contains("plain http"), "{reason}");
        assert!(!reason.contains("secret-ingest-key"), "{reason}");
        assert!(
            tasks(
                home.clone(),
                ingest("http://ingest.example"),
                &OtlpSettings::default(),
                Arc::default(),
            )
            .is_empty()
        );
        assert!(Relay::new(&home, &ingest("http://127.0.0.1:9/v1/events")).is_ok());
        assert!(Relay::new(&home, &ingest("https://ingest.example/v1/events")).is_ok());
        fs::remove_dir_all(home).unwrap();
    }

    /// A full disk must not turn a refused request into four a second.
    #[tokio::test]
    async fn a_request_that_cannot_be_held_stays_queued_and_backs_off() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(429)
                    .set_body_json(serde_json::json!({"error": "plan_session_limit"})),
            )
            .mount(&server)
            .await;
        let home = temp();
        let ingest = Ingest {
            url: server.uri(),
            key: "test".into(),
        };
        let relay = Relay::new(&home, &ingest).unwrap();
        // A file where the directory goes, so nothing can be moved into it.
        fs::create_dir_all(relay.held.parent().unwrap()).unwrap();
        fs::write(&relay.held, b"").unwrap();
        let file = batch(&relay, b"body");
        assert_eq!(
            relay.deliver(&file, &shutdown()).await,
            Outcome::Unreachable
        );
        assert!(file.exists());
        fs::remove_dir_all(home).unwrap();
    }

    /// A request with a session over the plan limit waits whole, is asked about
    /// oldest first, stops at the first refusal and goes when there is room.
    #[tokio::test]
    async fn a_request_over_the_plan_limit_is_held_until_there_is_room() {
        let server = MockServer::start().await;
        let refusal = ResponseTemplate::new(429)
            .insert_header("Retry-After", "0")
            .set_body_json(serde_json::json!({"error": "plan_session_limit"}));
        Mock::given(method("POST"))
            .respond_with(refusal)
            .expect(3)
            .mount(&server)
            .await;
        let home = temp();
        let mut relay = Relay::new(
            &home,
            &Ingest {
                url: server.uri(),
                key: "test".into(),
            },
        )
        .unwrap();
        for body in [b"first", b"other"] {
            let file = batch(&relay, body);
            assert_eq!(relay.deliver(&file, &shutdown()).await, Outcome::Held);
            assert!(!file.exists());
            std::thread::sleep(Duration::from_millis(20));
        }
        // One request, though two are waiting.
        let refused = relay.drain_held(&shutdown()).await;
        assert_eq!(refused, Outcome::Held);
        assert_eq!(refused.next_held_pass(), held::ASK_EVERY);
        server.verify().await;
        assert!(!relay.failed.exists(), "nothing failed");

        // A revoked key or a server in trouble leaves them where they are.
        for code in [401, 404, 503] {
            server.reset().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(code))
                .expect(1)
                .mount(&server)
                .await;
            let unanswered = relay.drain_held(&shutdown()).await;
            assert_eq!(unanswered, Outcome::Unanswered);
            assert_eq!(unanswered.next_held_pass(), held::ASK_AGAIN_AFTER_FAILURE);
            assert_eq!(relay.held_oldest_first().len(), 2);
            server.verify().await;
        }

        // A third request does not fit: the oldest makes way for it.
        let held = relay.held_oldest_first();
        relay.held_max_bytes = held.iter().map(|(size, _)| size).sum();
        let third = batch(&relay, b"third");
        relay.hold(&third).unwrap();
        let left = relay.held_oldest_first();
        assert_eq!(left.len(), 2);
        assert_eq!(left[0].1, held[1].1);

        server.reset().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200))
            .expect(2)
            .mount(&server)
            .await;
        assert_eq!(relay.drain_held(&shutdown()).await, Outcome::Settled);
        assert!(relay.held_oldest_first().is_empty());
        server.verify().await;

        // Refused again, then an upgrade: a flush does not wait out the hour.
        server.reset().await;
        let room = Arc::new(AtomicBool::new(false));
        let answer = room.clone();
        Mock::given(method("POST"))
            .respond_with(move |_: &wiremock::Request| {
                if answer.load(Ordering::SeqCst) {
                    return ResponseTemplate::new(200);
                }
                ResponseTemplate::new(429).set_body_json(serde_json::json!({
                    "error": "plan_session_limit",
                    "refused": [{ "session_id": "s", "expires_at": "2099-01-01T00:00:00Z" }],
                }))
            })
            .mount(&server)
            .await;
        batch(&relay, b"again");
        let relay = Arc::new(relay);
        let stop = Arc::new(AtomicBool::new(false));
        let flush_now = Arc::new(AtomicBool::new(false));
        let looping = tokio::spawn(deliver_loop(
            relay.clone(),
            Shutdown::for_test(stop.clone()),
            flush_now.clone(),
        ));
        let until = async |held: usize| {
            for _ in 0..200 {
                if relay.held_oldest_first().len() == held {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            panic!("never {held} held");
        };
        until(1).await;
        room.store(true, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(relay.held_oldest_first().len(), 1, "it asks once an hour");
        flush_now.store(true, Ordering::SeqCst);
        until(0).await;
        stop.store(true, Ordering::SeqCst);
        looping.await.unwrap().unwrap();
        fs::remove_dir_all(home).unwrap();
    }
}
