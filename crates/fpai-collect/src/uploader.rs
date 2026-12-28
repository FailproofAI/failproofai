//! Ships spooled batches to the ingest endpoint.
//!
//! Four properties here are load-bearing. Each one exists because its absence
//! loses data rather than merely slowing things down.
//!
//! **The timeout is per-read, not per-request.** A whole-request timeout also
//! bounds streaming the body, and the body is re-sent in full on every retry —
//! so a large batch on an ordinary uplink can never finish, and burns its
//! entire retry budget failing the same way each time. A per-read timeout
//! bounds progress instead of total size. On its own it bounds nothing,
//! though: a server trickling one byte inside every window would hold the
//! request open forever, so a deliberately generous total cap stays as a
//! backstop. It is a large multiple of the read timeout so it only ever
//! catches a genuinely stuck request, never a merely slow one.
//!
//! **A 2xx is not automatically a success.** Ingest answers
//! `{"accepted":N,"skipped":M}` and silently skips any line it cannot parse —
//! a missing `session_id`, an unparseable timestamp, a comma in
//! `environment`. Without reading that body, a batch the server discarded
//! entirely is indistinguishable from a perfect upload.
//!
//! **`failed/` is a retry queue, not a graveyard.** A batch there is data the
//! server does not have, and it is the last copy. Batches are retried in place
//! with the attempt count encoded in the filename. Temporary failures never
//! exhaust into `.poison`; rejected batches are retained, never deleted.
//!
//! **Over the plan limit is not a failure.** Ingest then answers
//! `429 plan_session_limit`, naming the sessions it refused; the rest of the
//! batch is stored. The refused sessions wait in [`crate::held`], not here.
//!
//! **Every attempt says who it is.** Three headers go with each POST so a
//! failure can be found in the server's logs: `x-request-id` (new per attempt,
//! so the one that 503'd is distinguishable from the one that landed),
//! `x-failproofai-batch-id` (the same for every attempt of one batch, across
//! retries and the `failed/` re-drive) and `x-failproofai-machine-id`. All are
//! headers, never payload fields, for the same reason as the version header:
//! the server's dedup key hashes the payload.
//!
//! **Oversized batches are split in memory.** Writing the chunks to disk
//! beside the original would create files the watcher had never seen, so it
//! would pick them up and post them concurrently with this function — the same
//! payload delivered twice.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::config::Redact;
use crate::held::{HeldPool, PlanLimit};

/// Suffix marking a batch that exhausted its retry budget. Deliberately NOT
/// `.jsonl`, so every directory scan and the watcher skip it for free rather
/// than each needing its own filter.
pub const POISON_SUFFIX: &str = ".poison";

/// Largest body sent in one request. Bigger spool files are split.
pub const DEFAULT_MAX_UPLOAD_BYTES: u64 = 8 * 1024 * 1024;
/// Total attempts per batch, including the first.
pub const DEFAULT_MAX_RETRIES: u32 = 5;
/// Base for the exponential backoff.
pub const DEFAULT_RETRY_BASE: Duration = Duration::from_millis(1000);
/// Per-read timeout. Bounds progress, not total transfer size.
pub const DEFAULT_READ_TIMEOUT: Duration = Duration::from_secs(120);
/// Separate budgets for skipped acknowledgements and definitive client rejections.
pub const DEFAULT_FAILED_RETRIES_MAX: u32 = 3;
/// Header names. The server validates the request id as a W3C trace id (32
/// lowercase hex) and mints its own when it is not one.
pub const REQUEST_ID_HEADER: &str = "x-request-id";
pub const BATCH_ID_HEADER: &str = "x-failproofai-batch-id";
pub const MACHINE_ID_HEADER: &str = "x-failproofai-machine-id";
/// Sent when `collector.machine_id` is unset or not header-safe. Deliberately
/// NOT the telemetry id: that one identifies a person to analytics, and has no
/// business in a customer's server logs.
pub const UNKNOWN_MACHINE_ID: &str = "unknown";
const MAX_MACHINE_ID_LEN: usize = 128;
/// Ceiling applied to a server-supplied `Retry-After`, so a misconfigured
/// header cannot park the uploader for hours.
const MAX_RETRY_AFTER: Duration = Duration::from_secs(300);

#[derive(Debug)]
pub enum UploadError {
    /// A definitive client error. Not retried — the cause is a rotated key or
    /// a wrong URL, and retrying burns the budget of every other batch.
    Client {
        status: u16,
    },
    Server {
        status: u16,
        attempts: u32,
    },
    Network {
        attempts: u32,
        detail: String,
    },
    /// A 2xx whose ack says the server stored NONE of the batch. Not a
    /// success: the events are not on the server and this file is their last
    /// copy, so it is parked rather than deleted.
    StoredNothing {
        skipped: u64,
    },
    /// A 2xx whose ack says the server stored SOME of the batch and refused the
    /// rest. Also not a success, for the same reason: this file is the last
    /// copy of the refused events, and deleting it destroyed them silently.
    ///
    /// Parked rather than deleted, and safe to retry — `upload_file` above
    /// already relies on the server deduping a byte-identical resend, so the
    /// events it DID accept are not double-counted when the batch goes again.
    PartiallySkipped {
        accepted: u64,
        skipped: u64,
    },
    Io(std::io::Error),
    /// Refused with a key the machine has since replaced. Not parked: the
    /// batch stays where it is for the uploader built with the new key, and
    /// this one sends nothing more.
    KeySuperseded,
    /// 413 on a body that can still be halved. Internal: the caller splits it.
    TooLarge,
}

impl std::fmt::Display for UploadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UploadError::Client { status } => write!(f, "client error {status}: not retried"),
            UploadError::Server { status, attempts } => {
                write!(f, "server error {status} after {attempts} attempt(s)")
            }
            UploadError::StoredNothing { skipped } => {
                write!(
                    f,
                    "the server stored none of this batch ({skipped} skipped)"
                )
            }
            UploadError::PartiallySkipped { accepted, skipped } => {
                write!(
                    f,
                    "the server refused {skipped} of this batch ({accepted} accepted); \
                     parked so the refused events are not lost"
                )
            }
            UploadError::Network { attempts, detail } => {
                write!(f, "network error after {attempts} attempt(s): {detail}")
            }
            UploadError::Io(e) => write!(f, "io error: {e}"),
            UploadError::KeySuperseded => write!(
                f,
                "refused with a key this machine has since replaced; left for the new key"
            ),
            UploadError::TooLarge => write!(f, "too large for the server; split and re-sent"),
        }
    }
}

impl std::error::Error for UploadError {}

impl From<std::io::Error> for UploadError {
    fn from(e: std::io::Error) -> Self {
        UploadError::Io(e)
    }
}

/// What ingest reports it did with a batch. `skipped` counts lines it refused
/// to store; those are gone, and nothing retries them.
#[derive(Debug, Default, Deserialize)]
struct IngestAck {
    // REQUIRED — no serde default. This is what proves the 2xx came from the
    // ingest endpoint and not a login page, a proxy or a static host that
    // happens to answer 200. An adversarial red-team pointed a live daemon at a
    // dashboard-lookalike (POST /events -> 307 -> /login -> 200 text/html); the
    // old `resp.json().unwrap_or_default()` turned that HTML into a default ack,
    // reported the batch delivered, and DELETED the spool file — silent, total
    // data loss. A body without a numeric `accepted` now fails to parse and the
    // batch is parked instead.
    accepted: u64,
    #[serde(default)]
    skipped: u64,
    /// Sessions refused over the plan limit whose time to wait is up. Their
    /// events were not stored and never will be.
    #[serde(default)]
    expired: Vec<String>,
}

/// Delivery counters. Live on the long-lived `Uploader` so a supervised task
/// restart never resets them to zero — a counter that silently rewinds is
/// worse than no counter, because it reads as "nothing has gone wrong".
#[derive(Debug, Default)]
pub struct UploadMetrics {
    pub accepted_total: AtomicU64,
    pub skipped_total: AtomicU64,
    /// Batches the server answered 200 for while storing NONE of their events.
    pub batches_fully_skipped: AtomicU64,
    /// Unix seconds of the last upload the server accepted.
    pub last_ok_ts: AtomicU64,
}

pub struct Uploader {
    client: reqwest::Client,
    url: String,
    key: String,
    failed_dir: PathBuf,
    max_upload_bytes: u64,
    max_retries: u32,
    retry_base: Duration,
    failed_retries_max: u32,
    redact: Redact,
    machine_id: String,
    metrics: Arc<UploadMetrics>,
    held: Arc<HeldPool>,
    since_ms: Option<u64>,
    /// Set when `failed/` may hold batches refused for a credential (401/403):
    /// at construction (a new collector is a new or reconfigured key, and the
    /// batches an earlier key had refused are waiting for it) and whenever
    /// this uploader parks one. Taken by `Delivery` after a delivery the
    /// server accepted, which proves the key in use now works.
    credential_refusals: std::sync::atomic::AtomicBool,
    /// Where the key it was built with came from. A credential refusal is
    /// checked against it: a key replaced since (a reconnect) means the
    /// refusal is about the old key, not the batch.
    key_source: Option<PathBuf>,
    /// Set once a refusal proved the key replaced. From then on this uploader
    /// sends nothing: the collector built with the new key delivers instead.
    superseded: std::sync::atomic::AtomicBool,
}

/// Credential-refusal policy. Both variants preserve the entire source batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnCredentialRefusal {
    /// Park it as a definitive refusal (`.c401`). A fresh batch.
    Park,
    /// Legacy redrive policy, retained for caller compatibility. Like `Park`,
    /// reparks the original: a refusal of one chunk says nothing about chunks
    /// not yet sent, even when the key accepted a different batch.
    Drop,
}

/// Whether a client status is a credential refusal.
pub fn is_credential_status(status: u16) -> bool {
    status == 401 || status == 403
}

/// Why `url` must not be sent the ingest key, or `None` when it may.
///
/// Every request to it carries the key as a bearer token, and the body is the
/// user's prompts and command text. Plain http to another machine hands both to
/// anyone on the network path, so only https is accepted, plus plain http to a
/// loopback host, which has no path to read. That is the rule `failproofai otel`
/// (`otel-cli.ts`), `failproofai config` (`validateCloudUrl`) and the policy
/// client (`cloud_client.rs`) already apply. Nothing applied it here, and
/// `FAILPROOFAI_INGEST_URL` takes precedence over the credentials file, so an
/// `http://` value reached the wire unchecked on every batch.
pub fn cleartext_refusal(url: &str) -> Option<String> {
    let parsed = match reqwest::Url::parse(url) {
        Ok(parsed) => parsed,
        Err(err) => return Some(format!("the ingest URL is not a valid URL ({err})")),
    };
    match parsed.scheme() {
        "https" => None,
        "http" if host_is_loopback(&parsed) => None,
        "http" => Some(format!(
            "refusing to send the ingest key to {} over plain http. \
             Use https, or http only for localhost during development.",
            parsed.origin().ascii_serialization()
        )),
        other => Some(format!("the ingest URL must use https, not {other}:")),
    }
}

/// `localhost`, or an address that is loopback by definition (all of
/// 127.0.0.0/8, and `::1`). Judged by what the address is, the same as
/// `cloud_client.rs`'s copy: no other name is trusted to resolve to loopback.
fn host_is_loopback(url: &reqwest::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    // `host_str` keeps the brackets on an IPv6 literal (`[::1]`), which
    // `IpAddr::from_str` will not accept.
    let bare = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    bare.parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

impl Uploader {
    ///
    /// Sessions held over the plan limit live beside `failed_dir`, in `held/`,
    /// and go back to `spool/` there once Cloud lets them in.
    pub fn new(url: String, key: String, failed_dir: PathBuf) -> Result<Self, String> {
        if let Some(reason) = cleartext_refusal(&url) {
            return Err(reason);
        }
        let client = reqwest::Client::builder()
            .user_agent(concat!("failproofaid/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(DEFAULT_READ_TIMEOUT)
            // Backstop only — see the module docs. Large multiple of the read
            // timeout so it catches a stuck request, never a slow one.
            .timeout(DEFAULT_READ_TIMEOUT.saturating_mul(10))
            // NEVER follow a redirect. reqwest follows by default, and a
            // misconfigured or hostile ingest URL that 307s to another host
            // then re-POSTs the batch there — verified live, an attacker server
            // received full event payloads (prompts, command text) while the
            // spool file was deleted as "delivered". With no following, a 3xx
            // surfaces as a status that post_batch parks as a client error.
            // reqwest already strips the bearer token across hosts; this stops
            // the body from leaving too.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("could not build the HTTP client: {}", error_chain(&e)))?;

        let held = HeldPool::open(failed_dir.parent().unwrap_or(&failed_dir));

        Ok(Uploader {
            client,
            url,
            key,
            failed_dir,
            max_upload_bytes: DEFAULT_MAX_UPLOAD_BYTES,
            max_retries: DEFAULT_MAX_RETRIES,
            retry_base: DEFAULT_RETRY_BASE,
            failed_retries_max: DEFAULT_FAILED_RETRIES_MAX,
            redact: Redact::default(),
            machine_id: UNKNOWN_MACHINE_ID.to_string(),
            metrics: Arc::new(UploadMetrics::default()),
            held: Arc::new(held),
            since_ms: None,
            credential_refusals: std::sync::atomic::AtomicBool::new(true),
            key_source: None,
            superseded: std::sync::atomic::AtomicBool::new(false),
        })
    }

    /// The failproofai home this uploader's key was read from.
    pub fn with_key_source(mut self, home: PathBuf) -> Self {
        self.key_source = Some(home);
        self
    }

    /// Whether the key on disk is no longer the one this uploader sends.
    fn key_replaced(&self) -> bool {
        self.key_source
            .as_deref()
            .and_then(crate::config::current_ingest_key)
            .is_some_and(|current| current != self.key)
    }

    pub fn with_boundary(mut self, since_ms: Option<u64>) -> Self {
        self.since_ms = since_ms;
        self
    }

    pub fn with_redact(mut self, redact: Redact) -> Self {
        self.redact = redact;
        self
    }

    /// `collector.machine_id`, sent on every upload. Unset, empty or not safe
    /// to put in a header (see `header_safe_machine_id`) becomes `unknown`.
    pub fn with_machine_id(mut self, machine_id: Option<&str>) -> Self {
        self.machine_id = header_safe_machine_id(machine_id);
        self
    }

    /// `collector.held_max_mb`.
    pub fn with_held_max_mb(self, mb: u64) -> Self {
        self.held.set_max_bytes(mb.saturating_mul(1024 * 1024));
        self
    }

    /// Shorten every delay. Tests only — without it each retry test would wait
    /// out a real multi-second backoff.
    #[doc(hidden)]
    pub fn with_retry_base(mut self, base: Duration) -> Self {
        self.retry_base = base;
        self
    }

    #[doc(hidden)]
    pub fn with_max_upload_bytes(mut self, bytes: u64) -> Self {
        self.max_upload_bytes = bytes;
        self
    }

    pub fn metrics(&self) -> Arc<UploadMetrics> {
        self.metrics.clone()
    }

    /// The directory batches are parked in.
    pub fn failed_dir(&self) -> &Path {
        &self.failed_dir
    }

    /// Whether `failed/` may hold credential refusals to re-send, clearing the
    /// flag. See the field.
    pub fn take_credential_refusals(&self) -> bool {
        self.credential_refusals.swap(false, Ordering::SeqCst)
    }

    /// Ask for another re-send pass after the next accepted delivery: one
    /// re-send could not reach a verdict, or a bounded pass left a remainder.
    pub fn note_credential_refusals(&self) {
        self.credential_refusals.store(true, Ordering::SeqCst);
    }

    /// Upload one batch file, deleting it once every chunk has landed.
    ///
    /// A `NotFound` on read is `Ok`: another task already handled this file.
    /// The delete happens only after all chunks succeed, so a crash part-way
    /// leaves the original intact and the worst case is re-sending chunks the
    /// server already has — byte-identical, so it dedups them.
    ///
    /// True when Cloud took a request of it. False when there was nothing to
    /// send, which says nothing about the key or the connection.
    pub async fn upload_file(&self, path: &Path) -> Result<bool, UploadError> {
        self.upload_file_with(path, OnCredentialRefusal::Park).await
    }

    /// [`Self::upload_file`], accepting the legacy credential-refusal policy.
    pub async fn upload_file_with(
        &self,
        path: &Path,
        _on_refusal: OnCredentialRefusal,
    ) -> Result<bool, UploadError> {
        let bytes = match tokio::fs::read(path).await {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(UploadError::Io(e)),
        };

        // SDK batches bypass SpoolWriter. Filter them at delivery as well,
        // preserving the exact retained bytes for server-side deduplication.
        let kept = filter_boundary(&bytes, self.since_ms, crate::org_boundary::mtime_ms(path));
        let mut bytes = redact_batch(&kept, self.redact);
        // After redaction, so what is held is what would have been sent.
        if !self.held.is_idle() {
            let redacted = bytes.clone();
            bytes = self.in_pool(move |held| held.divert(&bytes)).await?;
            if bytes.is_empty() {
                // All of it waits here, or is over: nothing to ask Cloud.
                return remove_batch(path).await.map(|()| false);
            }
            // The lines now held leave the file too, or every retry of it
            // would hold them again.
            let left = lines_left(&kept, &redacted, &bytes);
            if left.len() < kept.len()
                && let Err(err) = replace_batch(path, &left).await
            {
                tracing::warn!(file = %path.display(), %err, "could not take held events out of a batch");
            }
        }
        // A file holding one event parks itself on a 413, exactly as before;
        // in any other file only the refused event is set aside.
        let sole_event = bytes.split_inclusive(|b| *b == b'\n').count() <= 1;
        for chunk in split_lines(&bytes, self.max_upload_bytes) {
            self.post_splitting(path, chunk, sole_event).await?;
        }
        remove_batch(path).await.map(|()| true)
    }

    /// Run `work` on the held pool, off the async runtime: it writes and syncs.
    async fn in_pool<T: Send + 'static>(
        &self,
        work: impl FnOnce(&HeldPool) -> std::io::Result<T> + Send + 'static,
    ) -> std::io::Result<T> {
        let held = self.held.clone();
        tokio::task::spawn_blocking(move || work(&held))
            .await
            .map_err(std::io::Error::other)?
    }

    /// Ask Cloud whether there is room again, with ONE event of the held session
    /// closest to expiry. True when that session left the pool, let in or
    /// expired, so the next one is worth asking about. Every session counts the
    /// same against the limit, so one refusal answers for all of them.
    pub async fn probe_held(&self) -> bool {
        match self.probe_held_inner().await {
            Ok(left) => left,
            Err(err) => {
                tracing::warn!(%err, "could not ask about a session held over the plan limit");
                false
            }
        }
    }

    async fn probe_held_inner(&self) -> Result<bool, UploadError> {
        let Some((id, event)) = self.in_pool(|held| held.oldest()).await? else {
            return Ok(false);
        };
        // As the spool's path will send it, so the two are one event in Cloud.
        let event = redact_batch(&event, self.redact);
        let resp = match self.request(event, &new_request_id(), "held").send().await {
            Ok(resp) => resp,
            Err(err) => {
                return Err(UploadError::Network {
                    attempts: 1,
                    detail: error_chain(&err),
                });
            }
        };
        let status = resp.status();
        let code = status.as_u16();
        let body = resp.bytes().await.unwrap_or_default();
        let expired = if status.is_success() {
            // Not an ack is a login page or a proxy, which let nobody in.
            let Ok(ack) = serde_json::from_slice::<IngestAck>(&body) else {
                return Err(UploadError::Client { status: code });
            };
            ack.expired
        } else if let Some(limit) = (code == 429).then(|| PlanLimit::parse(&body)).flatten() {
            if !limit.expired.contains(&id) {
                return Ok(false);
            }
            limit.expired
        } else if status.is_server_error() || code == 408 || code == 429 {
            return Err(UploadError::Server {
                status: code,
                attempts: 1,
            });
        } else if matches!(code, 400 | 413 | 422) {
            // Refused for what it is, not for the limit: the spool's own path
            // splits it, sets it aside or parks it.
            Vec::new()
        } else {
            // A bad key, or a proxy's 404 during a deploy: no answer about this
            // session, and every other one would get the same.
            return Err(UploadError::Client { status: code });
        };
        if expired.contains(&id) {
            tracing::warn!(
                session = %id,
                "a session waited its full time over the plan limit; its copy here is deleted"
            );
            self.in_pool(move |held| held.expire(&[id])).await?;
        } else {
            tracing::info!(session = %id, "there is room again; sending a held session");
            self.in_pool(move |held| held.release(&id)).await?;
        }
        Ok(true)
    }

    fn request(&self, bytes: Vec<u8>, request_id: &str, batch_id: &str) -> reqwest::RequestBuilder {
        self.client
            .post(&self.url)
            .header("Authorization", format!("Bearer {}", self.key))
            .header("Content-Type", "application/x-ndjson")
            // A HEADER, not a payload field, so it stays OUT of the
            // server's content-hash dedup key — otherwise every upgrade
            // would make previously-shipped events look new.
            .header("X-Failproofai-Collector-Version", env!("CARGO_PKG_VERSION"))
            .header(REQUEST_ID_HEADER, request_id)
            .header(BATCH_ID_HEADER, batch_id)
            .header(MACHINE_ID_HEADER, &self.machine_id)
            .body(bytes)
    }

    /// POST one chunk, halving it on a 413 until each piece fits or is a
    /// single line. A server whose body limit is below ours otherwise refused
    /// the batch for good, though every event in it was within its limit.
    /// Pieces go in their original order; a later failure leaves the whole
    /// batch for a byte-identical resend, which the server dedups.
    ///
    /// A single event the server still refuses is parked on its own (`.c413`)
    /// and the rest of the batch carries on: parking the whole file there left
    /// every event after it unsent, though each fit.
    async fn post_splitting(
        &self,
        path: &Path,
        chunk: Vec<u8>,
        sole_event: bool,
    ) -> Result<(), UploadError> {
        let mut pending = vec![chunk];
        while let Some(piece) = pending.pop() {
            let lines = piece.split_inclusive(|b| *b == b'\n').count();
            match self
                .post_batch(path, piece.clone(), !sole_event || lines > 1)
                .await
            {
                Err(UploadError::TooLarge) if lines > 1 => {
                    let (first, second) = halve_lines(&piece);
                    pending.push(second);
                    pending.push(first);
                }
                Err(UploadError::TooLarge) => {
                    self.park_event(path, &piece).await?;
                }
                other => other?,
            }
        }
        Ok(())
    }

    /// Set one event the server refused as too large aside in `failed/`, as
    /// its own definitive `.c413` file, so the batch it came from can finish.
    async fn park_event(&self, path: &Path, event: &[u8]) -> Result<(), UploadError> {
        tokio::fs::create_dir_all(&self.failed_dir).await?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("batch.jsonl");
        let mut parked = ParkedName::parse(name);
        parked.base = format!("{}-oversize", parked.base);
        parked.attempt = 1;
        parked.client_attempts = 1;
        parked.client_status = Some(413);
        let dest = unique_destination(&self.failed_dir, &parked.render()).await;
        // Written under a dotfile and renamed, so no sweep sees half of it, and
        // durable before returning: the caller then deletes the source batch,
        // and the server has already refused this event, so this file is its
        // only copy.
        let tmp = self
            .failed_dir
            .join(format!(".{}.partial", new_request_id()));
        {
            use tokio::io::AsyncWriteExt;
            let mut file = tokio::fs::File::create(&tmp).await?;
            file.write_all(event).await?;
            file.sync_all().await?;
        }
        tokio::fs::rename(&tmp, &dest).await?;
        sync_dir(&self.failed_dir).await?;
        tracing::warn!(
            file = %path.display(),
            dest = %dest.display(),
            bytes = event.len(),
            "the server refused one event as too large; parked it alone"
        );
        Ok(())
    }

    /// POST one body, retrying per policy. `path` is used only for parking and
    /// log context — this never deletes it. `can_split` answers a 413 with
    /// [`UploadError::TooLarge`] instead of parking.
    async fn post_batch(
        &self,
        path: &Path,
        mut bytes: Vec<u8>,
        can_split: bool,
    ) -> Result<(), UploadError> {
        let mut attempt: u32 = 0;
        let batch_id = batch_id(path);

        loop {
            // Before EVERY attempt, not once: a retry waiting out a 429 must
            // not wake and send on a key another upload found replaced. Re-read
            // rather than latched, so a key that changes back resumes.
            if self.superseded.load(Ordering::SeqCst) {
                if self.key_replaced() {
                    return Err(UploadError::KeySuperseded);
                }
                self.superseded.store(false, Ordering::SeqCst);
            }
            // New per attempt: one attempt is one server request.
            let request_id = new_request_id();
            let result = self
                .request(bytes.clone(), &request_id, &batch_id)
                .send()
                .await;

            attempt += 1;

            match result {
                Ok(resp) => {
                    let status = resp.status();
                    // The server's id for this request: its logs are keyed on
                    // it. Normally ours echoed back; ours if it sent none.
                    let request_id = response_request_id(&resp).unwrap_or(request_id);
                    if status.is_success() {
                        // A 2xx is necessary but NOT sufficient. Require the body
                        // to actually be an ingest ack (a numeric `accepted`);
                        // otherwise this "success" is a login page or a proxy,
                        // and returning Ok here deletes the spool file behind it.
                        // Park instead, non-retryable — it will parse-fail
                        // identically until the URL is fixed.
                        let ack_bytes = match resp.bytes().await {
                            Ok(bytes) => bytes,
                            Err(error) => {
                                self.park(path, None, &request_id, true).await;
                                return Err(UploadError::Network {
                                    attempts: attempt,
                                    detail: error_chain(&error),
                                });
                            }
                        };
                        match serde_json::from_slice::<IngestAck>(&ack_bytes) {
                            Ok(mut ack) => {
                                let expired = std::mem::take(&mut ack.expired);
                                if !expired.is_empty() {
                                    self.in_pool(move |held| held.expire(&expired)).await?;
                                }
                                // `record_ack`'s own contract: "A 200 that stored
                                // nothing is an error, not a success." It said so
                                // and then returned Ok anyway, so `upload_file`
                                // deleted the file — the module's stated invariant
                                // is that `failed/` is a retry queue and a batch
                                // the server does not have is "never deleted", and
                                // this was the one path that broke it.
                                //
                                // Parked retryable (client_status None), not
                                // poison-on-sight: the observed cause was an
                                // intermediary mangling an oversized body, which a
                                // retry can survive. `park_inner` bounds that —
                                // attempt is encoded in the filename and becomes
                                // `.poison` at `failed_retries_max`, after which it
                                // is kept forever and never retried again.
                                if self.record_ack(path, &ack, attempt, &request_id) {
                                    self.park(path, None, &request_id, false).await;
                                    return Err(if ack.accepted == 0 {
                                        UploadError::StoredNothing {
                                            skipped: ack.skipped,
                                        }
                                    } else {
                                        UploadError::PartiallySkipped {
                                            accepted: ack.accepted,
                                            skipped: ack.skipped,
                                        }
                                    });
                                }
                                return Ok(());
                            }
                            Err(_) => {
                                let code = status.as_u16();
                                self.park(path, Some(code), &request_id, false).await;
                                return Err(UploadError::Client { status: code });
                            }
                        }
                    }

                    let code = status.as_u16();
                    // 408 and 429 are the two 4xx that mean "try again" rather
                    // than "you are wrong". Treating them as definitive would
                    // park a batch the server explicitly asked us to resend.
                    let retryable = status.is_server_error() || code == 408 || code == 429;
                    if code == 413 && can_split {
                        return Err(UploadError::TooLarge);
                    }
                    if !retryable && is_credential_status(code) && self.key_replaced() {
                        // The machine reconnected with a new key while this
                        // uploader was still running on the old one. Parking it
                        // read as "the cloud is refusing this machine's key"
                        // right after a successful connect.
                        self.superseded.store(true, Ordering::SeqCst);
                        tracing::info!(
                            file = %path.display(),
                            request_id = %request_id,
                            batch_id = %batch_id,
                            "refused with a replaced key; leaving the batch for the new one"
                        );
                        return Err(UploadError::KeySuperseded);
                    }
                    if !retryable {
                        if is_credential_status(code) {
                            self.credential_refusals.store(true, Ordering::SeqCst);
                        }
                        self.park(path, Some(code), &request_id, false).await;
                        return Err(UploadError::Client { status: code });
                    }
                    let wait = retry_after(&resp).unwrap_or_else(|| self.backoff(attempt));
                    if code == 429
                        && let Some(limit) =
                            PlanLimit::parse(&resp.bytes().await.unwrap_or_default())
                    {
                        let accepted = limit.accepted;
                        let batch = bytes.clone();
                        let rest = self
                            .in_pool(move |held| held.absorb(&batch, &limit))
                            .await?;
                        if rest.len() < bytes.len() {
                            tracing::info!(
                                file = %path.display(),
                                request_id = %request_id,
                                batch_id = %batch_id,
                                accepted,
                                "over the plan's session limit; the refused sessions wait on this machine"
                            );
                            if event_count(&rest) == accepted {
                                self.metrics
                                    .accepted_total
                                    .fetch_add(accepted, Ordering::Relaxed);
                                return Ok(());
                            }
                            // Cloud skipped some of the rest, or counts another
                            // way. Deleting the batch would lose them, so they go
                            // on their own and get an ordinary answer.
                            bytes = rest;
                        }
                        // It named nothing we sent: an ordinary 429.
                    }
                    if attempt >= self.max_retries {
                        self.park(path, None, &request_id, true).await;
                        return Err(UploadError::Server {
                            status: code,
                            attempts: attempt,
                        });
                    }
                    // WARN, not DEBUG: each attempt has its own request id, and
                    // this line is the only place that ties it to the batch.
                    // At DEBUG a customer's log showed the last attempt (on the
                    // park line) and none of the ones before it.
                    tracing::warn!(
                        file = %path.display(),
                        request_id = %request_id,
                        batch_id = %batch_id,
                        attempt,
                        status = code,
                        "upload attempt failed; retrying"
                    );
                    tokio::time::sleep(wait).await;
                }
                Err(err) => {
                    if attempt >= self.max_retries {
                        self.park(path, None, &request_id, true).await;
                        return Err(UploadError::Network {
                            attempts: attempt,
                            detail: error_chain(&err),
                        });
                    }
                    tracing::warn!(
                        file = %path.display(),
                        request_id = %request_id,
                        batch_id = %batch_id,
                        attempt,
                        error = %error_chain(&err),
                        "upload attempt failed; retrying"
                    );
                    tokio::time::sleep(self.backoff(attempt)).await;
                }
            }
        }
    }

    /// Interpret the ack body. Returns true when the batch must be PARKED.
    ///
    /// Any `skipped > 0` qualifies, not just `accepted == 0`. A partially
    /// accepted ack — `{"accepted":3,"skipped":1}` — was treated as a plain
    /// success, so `upload_file` deleted the spool file and the one refused
    /// event was destroyed: this file was its last local copy, the server never
    /// had it, and nothing anywhere recorded which event it was. That is the
    /// same permanent, silent loss the fully-skipped branch was added to close,
    /// reached through an ack that merely looks healthier.
    fn record_ack(&self, path: &Path, ack: &IngestAck, attempt: u32, request_id: &str) -> bool {
        let stored_nothing = ack.accepted == 0 && ack.skipped > 0;

        self.metrics
            .accepted_total
            .fetch_add(ack.accepted, Ordering::Relaxed);

        // Count the loss ONCE per batch. A fully-skipped batch is parked and
        // retried now (it used to be deleted), and every retry runs this
        // function again — so one 5-event batch reported `skipped: 15` and
        // `batches_fully_skipped: 3` after two retry passes. Both are published
        // to operators as counts of EVENTS and BATCHES, so an operator sizing
        // the incident from `health.json` tripled it, by a multiplier that
        // depends on how many retry passes happened rather than on anything
        // about the data.
        //
        // Keyed on the FILE NAME, not the retry counter: `upload_file`'s own
        // `attempt` restarts at 1 for every call, including each call made from
        // `retry_parked`. The parked name is where the batch's history actually
        // lives (`.sN`); outage attempts must not hide the first skipped ack.
        let first_attempt = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| ParkedName::parse(n).skipped_attempts == 0)
            .unwrap_or(true);
        if first_attempt {
            self.metrics
                .skipped_total
                .fetch_add(ack.skipped, Ordering::Relaxed);
        }

        // Only a batch that actually stored something advances `last_ok_ts`.
        // This ran unconditionally, before the check below, so on a machine
        // where ingest rejects 100% of lines — the systematic-malformation case
        // `DeliveryHealth` exists to expose — the timestamp was refreshed on
        // every upload and every retry of every parked batch. `health.rs`
        // documents this field as "the last upload the server ACCEPTED … the
        // loudest thing in this file", and it was permanently green while
        // nothing had ever been stored.
        if !stored_nothing {
            self.metrics
                .last_ok_ts
                .store(unix_now_secs(), Ordering::Relaxed);
        }

        if stored_nothing {
            if first_attempt {
                self.metrics
                    .batches_fully_skipped
                    .fetch_add(1, Ordering::Relaxed);
            }
            tracing::error!(
                file = %path.display(),
                skipped = ack.skipped,
                attempt,
                request_id,
                "the server accepted the request but stored NONE of its events; \
                 every line was rejected as malformed"
            );
        } else if ack.skipped > 0 {
            tracing::warn!(
                file = %path.display(),
                accepted = ack.accepted,
                skipped = ack.skipped,
                request_id,
                "the server skipped some events in this batch"
            );
        }

        ack.skipped > 0
    }

    /// `base * 2^(attempt-1)` plus jitter.
    ///
    /// The jitter matters more than the curve: without it every collector that
    /// went down during the same outage retries in lockstep afterwards and
    /// re-creates the outage. Derived from the clock rather than a PRNG so this
    /// crate needs no `rand` dependency — jitter needs to be *spread*, not
    /// unpredictable.
    fn backoff(&self, attempt: u32) -> Duration {
        let base = self.retry_base.as_millis() as u64;
        let exp = base.saturating_mul(1u64 << attempt.saturating_sub(1).min(16));
        let jitter = if base == 0 {
            0
        } else {
            (nanos_now() % base as u128) as u64
        };
        Duration::from_millis(exp.saturating_add(jitter))
    }

    /// Move a batch into `failed/`, encoding its retry state in the filename.
    ///
    /// Never deletes and never overwrites: a collision gets a numeric suffix,
    /// because the file being moved is the only copy of data the server does
    /// not have.
    ///
    /// `request_id` is the last attempt's — the server's echo when it answered —
    /// and goes on the park line, so a `.poison` file on a customer laptop can
    /// be matched to the exact server log lines that refused it. It is logged,
    /// not written beside the batch: the filename is this module's only
    /// metadata store (see `ParkedName`), and a sidecar is exactly what that
    /// design rejects.
    async fn park(
        &self,
        path: &Path,
        client_status: Option<u16>,
        request_id: &str,
        retryable: bool,
    ) {
        if let Err(err) = self
            .park_inner(path, client_status, request_id, retryable)
            .await
        {
            tracing::error!(
                file = %path.display(),
                request_id,
                %err,
                "could not park a failed batch; it stays in the spool and will be retried"
            );
        }
    }

    async fn park_inner(
        &self,
        path: &Path,
        client_status: Option<u16>,
        request_id: &str,
        retryable: bool,
    ) -> Result<(), std::io::Error> {
        tokio::fs::create_dir_all(&self.failed_dir).await?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("batch.jsonl");

        let mut parked = ParkedName::parse(name);
        parked.attempt = parked.attempt.saturating_add(1);
        parked.client_status = client_status;
        if !retryable && client_status.is_none() {
            parked.skipped_attempts = parked.skipped_attempts.saturating_add(1);
        }
        if !retryable && client_status.is_some() {
            parked.client_attempts = parked.client_attempts.saturating_add(1);
        }
        // Outages spend neither rejection budget; repeated credential refusals stay bounded.
        let rejections = if client_status.is_some() {
            parked.client_attempts
        } else {
            parked.skipped_attempts
        };
        parked.poison = !retryable && rejections >= self.failed_retries_max.max(1);

        let dest = unique_destination(&self.failed_dir, &parked.render()).await;
        tracing::warn!(
            file = %path.display(),
            dest = %dest.display(),
            attempt = parked.attempt,
            poison = parked.poison,
            request_id,
            batch_id = %batch_id(path),
            "parking an undelivered batch"
        );
        move_file(path, &dest).await
    }
}

/// The lines of `raw` whose redacted form is still in `rest`, which is what is
/// left of `redacted` with some sessions' lines taken out, in order.
fn lines_left(raw: &[u8], redacted: &[u8], rest: &[u8]) -> Vec<u8> {
    let mut rest = rest.split_inclusive(|b| *b == b'\n').peekable();
    raw.split_inclusive(|b| *b == b'\n')
        .zip(redacted.split_inclusive(|b| *b == b'\n'))
        .filter(|(_, sent)| rest.next_if_eq(sent).is_some())
        .flat_map(|(line, _)| line)
        .copied()
        .collect()
}

/// Replace a batch's bytes in one step, keeping its time: the sweeper goes by
/// it, and an event with no time of its own is dated by it.
async fn replace_batch(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let written = tokio::fs::metadata(path).await?.modified()?;
    let tmp = path.with_extension("jsonl.tmp");
    let mut file = tokio::fs::File::create(&tmp).await?;
    tokio::io::AsyncWriteExt::write_all(&mut file, bytes).await?;
    file.sync_all().await?;
    file.into_std().await.set_modified(written)?;
    tokio::fs::rename(&tmp, path).await
}

/// Delete a delivered batch. Already gone is fine: another task handled it.
async fn remove_batch(path: &Path) -> Result<(), UploadError> {
    match tokio::fs::remove_file(path).await {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(UploadError::Io(e)),
    }
}

fn event_count(bytes: &[u8]) -> u64 {
    bytes
        .split(|b| *b == b'\n')
        .filter(|line| !line.trim_ascii().is_empty())
        .count() as u64
}

fn filter_boundary(bytes: &[u8], since: Option<u64>, fallback: Option<i64>) -> Vec<u8> {
    if since.is_none() {
        return bytes.to_vec();
    }
    bytes
        .split_inclusive(|b| *b == b'\n')
        .filter(|line| {
            serde_json::from_slice::<serde_json::Value>(line)
                .ok()
                .is_some_and(|event| crate::org_boundary::allowed(&event, since, fallback))
        })
        .flatten()
        .copied()
        .collect()
}

/// `rename`, or copy-then-remove when the two paths are on different
/// filesystems — an SDK spool on its own Docker volume, say. A plain rename
/// fails there with EXDEV, parking failed, and a batch the server rejected
/// (401, poison) stayed in the spool to be re-sent on every sweep.
async fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    match tokio::fs::rename(from, to).await {
        Err(err) if err.kind() == std::io::ErrorKind::CrossesDevices => {
            copy_then_remove(from, to).await
        }
        other => other,
    }
}

/// The cross-filesystem move. The copy is written under a hidden name and
/// renamed into place, so the retry sweep (which skips dotfiles) never sees a
/// half-written batch; the source goes only after that, so a crash midway
/// leaves a duplicate at worst — never a loss, and the server dedups events.
///
/// "Only after that" has to mean after the rename is on disk, not just done:
/// the new directory entry is made durable (the directory is fsynced) before
/// the source is deleted. Otherwise a power cut can keep the deletion and lose
/// the entry, and the source was the last copy of the batch.
async fn copy_then_remove(from: &Path, to: &Path) -> std::io::Result<()> {
    let name = to.file_name().and_then(|n| n.to_str()).unwrap_or("batch");
    let tmp = to.with_file_name(format!(".{name}.partial"));
    let copied = async {
        tokio::fs::copy(from, &tmp).await?;
        tokio::fs::OpenOptions::new()
            .write(true)
            .open(&tmp)
            .await?
            .sync_all()
            .await
    }
    .await;
    if let Err(err) = copied {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(err);
    }
    tokio::fs::rename(&tmp, to).await?;
    if let Some(dir) = to.parent() {
        sync_dir(dir).await?;
    }
    tokio::fs::remove_file(from).await
}

/// fsync a directory, so the entries just created in it survive a crash.
/// Unix only: Windows cannot open a directory for flushing, and NTFS journals
/// the rename itself.
async fn sync_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        tokio::fs::File::open(dir).await?.sync_all().await?;
    }
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

/// A fresh request id: 32 lowercase hex, i.e. a W3C trace id — the shape the
/// server accepts as-is. Falls back to a clock-derived id if the OS RNG is
/// unavailable: an id only has to be distinct, and failing an upload over one
/// would trade data for a log label.
pub fn new_request_id() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        bytes = nanos_now().to_le_bytes();
    }
    // Version-4 / variant bits, so it is also a valid UUID without dashes.
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    lower_hex(&bytes)
}

/// The batch id for a spool or parked file: SHA-256 of its base name, as 32
/// hex chars.
///
/// The BASE name, not the file name: parking renames `x.jsonl` to
/// `x.a1.jsonl`, `x.a2.c503.jsonl`, `x.a3.jsonl.poison` (see `ParkedName`), and
/// the id must stay the same across all of them so "this batch was tried 7
/// times over 3 hours" is one query. Hashed rather than sent raw because the
/// name carries a session tag. Chunks of one oversized file share the id —
/// they are one batch.
pub fn batch_id(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("batch.jsonl");
    let base = ParkedName::parse(name).base;
    let digest = Sha256::digest(base.as_bytes());
    lower_hex(&digest[..16])
}

/// `collector.machine_id` if it is safe to send as a header value, else
/// `unknown`: visible ASCII only (no spaces, controls or non-ASCII) and at most
/// 128 chars. An unsendable header would fail every upload, so it is replaced,
/// never rejected.
pub fn header_safe_machine_id(machine_id: Option<&str>) -> String {
    match machine_id.map(str::trim) {
        Some(id)
            if !id.is_empty()
                && id.len() <= MAX_MACHINE_ID_LEN
                && id.bytes().all(|b| b.is_ascii_graphic()) =>
        {
            id.to_string()
        }
        _ => UNKNOWN_MACHINE_ID.to_string(),
    }
}

/// The server's `x-request-id`, when it sent a sane one.
fn response_request_id(resp: &reqwest::Response) -> Option<String> {
    let raw = resp.headers().get(REQUEST_ID_HEADER)?.to_str().ok()?.trim();
    (!raw.is_empty()
        && raw.len() <= 64
        && raw.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
    .then(|| raw.to_string())
}

fn lower_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn redact_batch(bytes: &[u8], mode: Redact) -> Vec<u8> {
    if mode == Redact::Off {
        return bytes.to_vec();
    }

    let mut out = Vec::with_capacity(bytes.len());
    for line in bytes.split_inclusive(|byte| *byte == b'\n') {
        let (body, newline) = line
            .strip_suffix(b"\n")
            .map_or((line, false), |body| (body, true));
        match serde_json::from_slice::<serde_json::Value>(body) {
            Ok(mut event) => {
                if crate::redact::scrub_value(&mut event, mode) > 0 {
                    event
                        .serialize(&mut serde_json::Serializer::new(&mut out))
                        .expect("serializing JSON into Vec cannot fail");
                } else {
                    out.extend_from_slice(body);
                }
            }
            Err(_) => out.extend_from_slice(body),
        }
        if newline {
            out.push(b'\n');
        }
    }
    out
}

/// An error and every `source()` beneath it, joined with ": ".
///
/// reqwest's own message is "error sending request for url (...)" whatever
/// went wrong; the cause (connection refused, DNS, `UnknownIssuer`) is only in
/// the source chain, and logging the top alone made a private-CA failure look
/// like an outage.
pub fn error_chain(err: &dyn std::error::Error) -> String {
    let mut out = err.to_string();
    let mut source = err.source();
    while let Some(cause) = source {
        out.push_str(": ");
        out.push_str(&cause.to_string());
        source = cause.source();
    }
    out
}

/// Retry state carried in a parked batch's filename:
/// `<base>.a<N>[.s<SKIPPED_ACKS>][.r<CLIENT_REJECTIONS>][.c<STATUS>].jsonl[.poison]`.
///
/// The filename IS the database. A sidecar would need its own atomicity story
/// and could desynchronise from the batch it describes; a rename cannot.
#[derive(Debug, PartialEq, Eq)]
pub struct ParkedName {
    pub base: String,
    pub attempt: u32,
    pub skipped_attempts: u32,
    pub client_attempts: u32,
    pub client_status: Option<u16>,
    pub poison: bool,
}

impl ParkedName {
    pub fn parse(name: &str) -> Self {
        let (name, poison) = match name.strip_suffix(POISON_SUFFIX) {
            Some(rest) => (rest, true),
            None => (name, false),
        };
        let stem = name.strip_suffix(".jsonl").unwrap_or(name);

        let mut base = stem.to_string();
        let mut attempt = 0;
        let mut skipped_attempts = 0;
        let mut client_attempts = 0;
        let mut client_status = None;

        // Suffixes are stripped right to left: `.cNNN`, `.rN`, `.sN`, `.aN`. Parsing
        // rather than merely matching the prefix is what keeps a real spool
        // name safe — `claude-...-0` has no `.c`/`.a` to find, and anything
        // that does but is not numeric is left as part of the base.
        if let Some(idx) = base.rfind(".c")
            && let Ok(code) = base[idx + 2..].parse::<u16>()
        {
            client_status = Some(code);
            base.truncate(idx);
        }
        if let Some(idx) = base.rfind(".r")
            && let Ok(n) = base[idx + 2..].parse::<u32>()
        {
            client_attempts = n;
            base.truncate(idx);
        }
        if let Some(idx) = base.rfind(".s")
            && let Ok(n) = base[idx + 2..].parse::<u32>()
        {
            skipped_attempts = n;
            base.truncate(idx);
        }
        if let Some(idx) = base.rfind(".a")
            && let Ok(n) = base[idx + 2..].parse::<u32>()
        {
            attempt = n;
            base.truncate(idx);
        }

        ParkedName {
            base,
            attempt,
            skipped_attempts,
            client_attempts,
            client_status,
            poison,
        }
    }

    pub fn render(&self) -> String {
        let mut s = format!("{}.a{}", self.base, self.attempt);
        if self.skipped_attempts > 0 {
            s.push_str(&format!(".s{}", self.skipped_attempts));
        }
        if self.client_attempts > 0 {
            s.push_str(&format!(".r{}", self.client_attempts));
        }
        if let Some(code) = self.client_status {
            s.push_str(&format!(".c{code}"));
        }
        s.push_str(".jsonl");
        if self.poison {
            s.push_str(POISON_SUFFIX);
        }
        s
    }

    /// Whether an automatic retry pass should pick this up. A batch the server
    /// definitively rejected will fail identically until the cause is fixed,
    /// so retrying it just burns the budget of batches that could succeed.
    pub fn is_auto_retryable(&self) -> bool {
        !self.poison && self.client_status.is_none()
    }
}

/// Split a body on line boundaries so no chunk exceeds `max`.
///
/// A single line longer than `max` is emitted alone rather than dropped: the
/// spool writer already guarantees no such line exists, so reaching this means
/// the cap was lowered after the batch was written, and the server refusing it
/// is more useful than this function silently discarding it.
fn split_lines(bytes: &[u8], max: u64) -> Vec<Vec<u8>> {
    if bytes.len() as u64 <= max {
        return vec![bytes.to_vec()];
    }
    let mut out = Vec::new();
    let mut cur: Vec<u8> = Vec::new();
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        if !cur.is_empty() && (cur.len() + line.len()) as u64 > max {
            out.push(std::mem::take(&mut cur));
        }
        cur.extend_from_slice(line);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Two halves of a body, split on the line boundary nearest its middle line.
/// Called only on a body with more than one line, so neither half is empty.
fn halve_lines(bytes: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let lines: Vec<&[u8]> = bytes.split_inclusive(|b| *b == b'\n').collect();
    let mid = lines.len().div_ceil(2);
    (lines[..mid].concat(), lines[mid..].concat())
}

/// A `Retry-After` in seconds, capped so a bad header cannot stall delivery.
fn retry_after(resp: &reqwest::Response) -> Option<Duration> {
    let raw = resp.headers().get(reqwest::header::RETRY_AFTER)?;
    let secs: u64 = raw.to_str().ok()?.trim().parse().ok()?;
    Some(Duration::from_secs(secs).min(MAX_RETRY_AFTER))
}

/// `<dir>/<name>`, or `<name>.1`, `.2`, … if taken. A collision must never
/// destroy an undelivered batch.
async fn unique_destination(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if tokio::fs::metadata(&first).await.is_err() {
        return first;
    }
    for n in 1..1000 {
        let candidate = dir.join(format!("{name}.{n}"));
        if tokio::fs::metadata(&candidate).await.is_err() {
            return candidate;
        }
    }
    dir.join(format!("{name}.{}", nanos_now()))
}

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn nanos_now() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parked_names_round_trip() {
        let p = ParkedName {
            base: "hooks-s1-123-0".into(),
            attempt: 2,
            skipped_attempts: 0,
            client_attempts: 0,
            client_status: Some(404),
            poison: false,
        };
        assert_eq!(p.render(), "hooks-s1-123-0.a2.c404.jsonl");
        assert_eq!(ParkedName::parse(&p.render()), p);
    }

    #[test]
    fn a_poison_name_round_trips_and_is_not_jsonl() {
        let p = ParkedName {
            base: "claude-s-1-0".into(),
            attempt: 3,
            skipped_attempts: 0,
            client_attempts: 0,
            client_status: None,
            poison: true,
        };
        let rendered = p.render();
        assert_eq!(rendered, "claude-s-1-0.a3.jsonl.poison");
        // The whole point of the suffix ordering: a poison file is not a
        // `.jsonl`, so every scan skips it without a dedicated filter.
        assert!(!crate::spool::is_batch_file(Path::new(&rendered)));
        assert_eq!(ParkedName::parse(&rendered), p);
    }

    #[test]
    fn a_fresh_batch_carries_no_retry_state() {
        // Spool filenames are `<prefix>-<tag>-<run>-<seq>.jsonl` and the tag is
        // sanitised to alphanumerics and `-`, so a real name can never parse as
        // one that has already been retried.
        let p = ParkedName::parse("claude-3ee9c788-1785741108180149712-0.jsonl");
        assert_eq!(p.attempt, 0);
        assert_eq!(p.skipped_attempts, 0);
        assert_eq!(p.client_status, None);
        assert!(!p.poison);
        assert_eq!(p.base, "claude-3ee9c788-1785741108180149712-0");
    }

    #[test]
    fn skipped_ack_state_survives_renames_and_old_names_start_with_no_skips() {
        let old = ParkedName::parse("batch.a99.jsonl");
        assert_eq!(old.skipped_attempts, 0);
        let mixed = ParkedName::parse("batch.a99.s2.c422.jsonl");
        assert_eq!(mixed.base, "batch");
        assert_eq!((mixed.attempt, mixed.skipped_attempts), (99, 2));
        assert_eq!(mixed.render(), "batch.a99.s2.c422.jsonl");
    }

    #[test]
    fn only_batches_with_no_definitive_rejection_are_auto_retried() {
        let park = |n: &str| ParkedName::parse(n);
        assert!(park("a.a1.jsonl").is_auto_retryable());
        // A 4xx will fail identically until the key or URL is fixed.
        assert!(!park("a.a1.c401.jsonl").is_auto_retryable());
        assert!(!park("a.a3.jsonl.poison").is_auto_retryable());
    }

    #[test]
    fn splitting_respects_line_boundaries_and_the_cap() {
        let body = b"aaaa\nbbbb\ncccc\ndddd\n";
        let chunks = split_lines(body, 10);
        assert!(chunks.len() > 1);
        for c in &chunks {
            assert!(c.len() <= 10, "chunk of {} bytes exceeds cap", c.len());
            assert!(c.ends_with(b"\n"), "a chunk must not split a line");
        }
        let rejoined: Vec<u8> = chunks.concat();
        assert_eq!(rejoined, body, "splitting must lose nothing");
    }

    #[test]
    fn request_ids_are_distinct_trace_ids() {
        let a = new_request_id();
        let b = new_request_id();
        assert_ne!(a, b);
        for id in [&a, &b] {
            assert_eq!(id.len(), 32);
            assert!(
                id.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')),
                "{id}"
            );
        }
    }

    #[test]
    fn the_batch_id_survives_every_rename_parking_makes() {
        let id = batch_id(Path::new(
            "/spool/claude-3ee9c788-1785741108180149712-0.jsonl",
        ));
        assert_eq!(id.len(), 32);
        for parked in [
            "/failed/claude-3ee9c788-1785741108180149712-0.a1.jsonl",
            "/failed/claude-3ee9c788-1785741108180149712-0.a2.c503.jsonl",
            "/failed/claude-3ee9c788-1785741108180149712-0.a3.jsonl.poison",
        ] {
            assert_eq!(batch_id(Path::new(parked)), id, "{parked}");
        }
        assert_ne!(
            batch_id(Path::new(
                "/spool/claude-3ee9c788-1785741108180149712-1.jsonl"
            )),
            id,
            "the next batch of the same run is a different batch"
        );
        // The raw name carries a session tag; the id must not.
        assert!(!id.contains("3ee9c788"));
    }

    #[test]
    fn an_unsendable_machine_id_becomes_unknown() {
        assert_eq!(header_safe_machine_id(Some("m-123")), "m-123");
        assert_eq!(header_safe_machine_id(Some("  m-123 ")), "m-123");
        for bad in [
            None,
            Some(""),
            Some("   "),
            Some("has space"),
            Some("new\nline"),
            Some("naïve"),
        ] {
            assert_eq!(header_safe_machine_id(bad), UNKNOWN_MACHINE_ID, "{bad:?}");
        }
        assert_eq!(
            header_safe_machine_id(Some(&"m".repeat(129))),
            UNKNOWN_MACHINE_ID
        );
        assert_eq!(
            header_safe_machine_id(Some(&"m".repeat(128))),
            "m".repeat(128)
        );
    }

    #[test]
    fn a_body_under_the_cap_is_one_chunk() {
        let body = b"one\ntwo\n";
        assert_eq!(split_lines(body, 1024).len(), 1);
    }

    #[test]
    fn an_oversized_single_line_is_emitted_rather_than_dropped() {
        let body = b"aaaaaaaaaaaaaaaaaaaaaaaa\n";
        let chunks = split_lines(body, 4);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0], body);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_directory_can_be_flushed_and_a_missing_one_is_an_error() {
        let dir = std::env::temp_dir().join(format!("fpai-sync-{}", new_request_id()));
        std::fs::create_dir_all(&dir).unwrap();
        sync_dir(&dir).await.unwrap();
        std::fs::remove_dir_all(&dir).ok();
        // The source is only deleted after this succeeds, so a failure here
        // must surface, not be swallowed.
        assert!(sync_dir(&dir).await.is_err());
    }

    #[tokio::test]
    async fn a_cross_filesystem_park_copies_then_removes_and_leaves_no_partial() {
        let root = std::env::temp_dir().join(format!("fpai-park-{}", new_request_id()));
        let (spool, failed) = (root.join("spool"), root.join("failed"));
        std::fs::create_dir_all(&spool).unwrap();
        std::fs::create_dir_all(&failed).unwrap();
        let from = spool.join("hooks-a-1-0.jsonl");
        std::fs::write(&from, "{\"a\":1}\n{\"b\":2}\n").unwrap();
        let to = failed.join("hooks-a-1-0.a1.c401.jsonl");

        // The EXDEV branch, driven directly: a test cannot count on two mounts.
        copy_then_remove(&from, &to).await.unwrap();

        assert!(
            !from.exists(),
            "the spool copy must go once the park is in place"
        );
        assert_eq!(
            std::fs::read_to_string(&to).unwrap(),
            "{\"a\":1}\n{\"b\":2}\n"
        );
        let left: Vec<_> = std::fs::read_dir(&failed)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(
            left,
            vec![to.file_name().unwrap().to_owned()],
            "no .partial may remain"
        );
        std::fs::remove_dir_all(&root).ok();
    }
    #[test]
    fn sdk_delivery_filters_old_events_without_changing_retained_bytes() {
        let bytes = b"{\"timestamp\":1791935999999,\"type\":\"old\"}\n{ \"timestamp\":1791936000000,\"type\":\"new\" }\n";
        assert_eq!(
            filter_boundary(bytes, Some(1_791_936_000_000), None),
            b"{ \"timestamp\":1791936000000,\"type\":\"new\" }\n"
        );
        assert_eq!(
            filter_boundary(b"{\"type\":\"unknown\"}\n", Some(100), Some(99)),
            b""
        );
        assert_eq!(
            filter_boundary(b"{\"type\":\"unknown\"}\n", Some(100), Some(100)),
            b"{\"type\":\"unknown\"}\n"
        );
    }

    /// `FAILPROOFAI_INGEST_URL` (or a hand-edited credentials file) could name
    /// any `http://` host, and every batch then crossed the network in clear
    /// with the key in its `Authorization` header (FailproofAI/agenteye#1799).
    #[test]
    fn plain_http_to_another_host_is_refused_before_any_request() {
        for url in [
            "http://10.0.0.5:8080/v1/events",
            "http://ingest.example/v1/events",
            "http://localhost.example.com/v1/events",
            "http://[2001:db8::1]/v1/events",
            "http://0.0.0.0:8080/v1/events",
        ] {
            let refused = Uploader::new(
                url.into(),
                "secret-ingest-key".into(),
                PathBuf::from("/nonexistent"),
            );
            let reason = refused
                .err()
                .unwrap_or_else(|| panic!("{url} was accepted"));
            assert!(reason.contains("plain http"), "{url}: {reason}");
            assert!(!reason.contains("secret-ingest-key"), "{reason}");
        }
        for url in ["ftp://ingest.example/v1/events", "not a url"] {
            assert!(
                Uploader::new(url.into(), "k".into(), PathBuf::from("/nonexistent")).is_err(),
                "{url} was accepted"
            );
        }
    }

    #[test]
    fn https_and_loopback_http_are_accepted() {
        for url in [
            "https://app.befailproof.ai/v1/events",
            "https://10.0.0.5:8443/v1/events",
            "http://localhost:8080/v1/events",
            "http://LOCALHOST:8080/v1/events",
            "http://127.0.0.1:8080/v1/events",
            "http://127.0.0.2:8080/v1/events",
            "http://[::1]:8080/v1/events",
        ] {
            assert!(
                Uploader::new(url.into(), "k".into(), PathBuf::from("/nonexistent")).is_ok(),
                "{url} was refused"
            );
        }
    }
}
