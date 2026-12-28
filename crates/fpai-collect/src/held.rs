//! Sessions Cloud refused because the organization is over its plan's session
//! limit, kept on this machine until there is room or their time runs out.
//!
//! Cloud answers `429 plan_session_limit`, naming the sessions it refused and
//! when each expires. Everything else in the batch was stored. The refused
//! lines move here, out of the spool and out of `failed/`, because neither fits:
//! nothing went wrong, and re-sending every file on a timer would be a stream of
//! requests that all get the same answer.
//!
//! - New events of a held session join it here without being sent.
//! - Once an hour, one event of the session closest to expiry goes out as a
//!   probe ([`crate::Uploader::probe_held`]). A probe that gets no answer goes
//!   again after five minutes. Let in, its files move to the spool and
//!   are delivered like any other batch.
//! - **Cloud owns the clock.** Only its `expired` answer ends a session, so a
//!   laptop that slept for a week, or whose clock is wrong, still gets one last
//!   try. The copy here is then deleted and the session is never sent again.
//!   The agent's own transcript is never touched.
//!
//! # On disk
//!
//! `held/<expires, unix>-<hash of the session id>/NNNNNN.jsonl`, and
//! `held/expired`, one hash per line. As with parked batches the names are the
//! only metadata: the session id is read back from the first event. Raw OTLP
//! requests wait in `held/otlp/`, which `otlp.rs` owns; they are opaque, so they
//! cannot be split by session. They get up to half of the same size limit.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Deserialize;

use crate::uploader::new_request_id;

/// Between two questions to Cloud about what waits here, once it has answered.
/// One small request each, but every machine of an organization over its limit
/// asks, and nearly every answer is no.
pub(crate) const ASK_EVERY: Duration = Duration::from_secs(60 * 60);
/// The same, when the last question got no answer: an outage, a proxy or a bad
/// key must not cost these sessions another whole hour.
pub(crate) const ASK_AGAIN_AFTER_FAILURE: Duration = Duration::from_secs(5 * 60);

/// The `error` code that tells this 429 from a busy server's.
const PLAN_LIMIT_ERROR: &str = "plan_session_limit";
/// A held file rolls over at this size: it is read whole when it is sent.
const SEGMENT_BYTES: u64 = 8 * 1024 * 1024;
/// How long a session is kept when Cloud's date cannot be read.
const FALLBACK_HOLD_SECS: u64 = 7 * 24 * 60 * 60;

/// Where held sessions live, under the collector's state directory.
pub fn held_dir(state: &Path) -> PathBuf {
    state.join("held")
}

/// Raw OTLP requests that hold a refused session.
pub fn otlp_dir(state: &Path) -> PathBuf {
    held_dir(state).join("otlp")
}

/// The body of a `429 plan_session_limit`.
#[derive(Debug, Deserialize)]
pub struct PlanLimit {
    error: String,
    /// Events of this batch that were stored.
    #[serde(default)]
    pub accepted: u64,
    #[serde(default)]
    refused: Vec<Refused>,
    #[serde(default)]
    pub expired: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct Refused {
    session_id: String,
    #[serde(default)]
    expires_at: String,
}

impl PlanLimit {
    /// `None` for any other 429, which means "try again shortly".
    pub fn parse(body: &[u8]) -> Option<Self> {
        serde_json::from_slice::<Self>(body)
            .ok()
            .filter(|l| l.error == PLAN_LIMIT_ERROR)
    }
}

struct Session {
    dir: PathBuf,
    /// Unix seconds.
    expires_at: u64,
    bytes: u64,
    segment: u32,
}

#[derive(Default)]
struct State {
    sessions: HashMap<String, Session>,
    /// [`key`]s of sessions that are over for good.
    expired: HashSet<String>,
}

impl State {
    /// The session closest to expiry; the id breaks a tie.
    fn oldest(&self) -> Option<String> {
        self.sessions
            .iter()
            .min_by_key(|(id, s)| (s.expires_at, *id))
            .map(|(id, _)| id.clone())
    }

    /// Every session, closest to expiry first.
    fn by_expiry(&self) -> Vec<String> {
        let mut ids: Vec<_> = self.sessions.keys().cloned().collect();
        ids.sort_by(|a, b| {
            let at = |id: &String| self.sessions[id].expires_at;
            at(a).cmp(&at(b)).then_with(|| a.cmp(b))
        });
        ids
    }
}

pub struct HeldPool {
    dir: PathBuf,
    otlp: PathBuf,
    spool: PathBuf,
    max_bytes: AtomicU64,
    /// Held across the file work, so a session cannot gain a line while its
    /// files are being moved out or deleted. Always taken off the async runtime.
    state: Mutex<State>,
}

impl HeldPool {
    /// Load what an earlier run held. Creates nothing.
    pub fn open(state_dir: &Path) -> Self {
        let dir = held_dir(state_dir);
        let spool = state_dir.join("spool");
        let mut state = State {
            expired: fs::read_to_string(dir.join("expired"))
                .unwrap_or_default()
                .lines()
                .map(str::to_string)
                .collect(),
            ..State::default()
        };
        let otlp = otlp_dir(state_dir);
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path == otlp || !path.is_dir() {
                continue;
            }
            match load(&path) {
                Ok(Some((id, _))) if state.expired.contains(&key(&id)) => {
                    // Stopped between recording the expiry and deleting.
                    let _ = fs::remove_dir_all(&path);
                }
                Ok(Some((id, session))) => {
                    state.sessions.insert(id, session);
                }
                Ok(None) => {
                    let _ = fs::remove_dir(&path);
                }
                Err(err) => {
                    // Not ours to throw away: the normal path sends or parks it.
                    tracing::warn!(dir = %path.display(), %err, "unreadable held session; sending it instead");
                    if let Err(err) = move_out(&path, &spool) {
                        tracing::warn!(dir = %path.display(), %err, "could not move a held session");
                    }
                }
            }
        }
        HeldPool {
            dir,
            otlp,
            spool,
            max_bytes: AtomicU64::new(crate::config::DEFAULT_HELD_MAX_MB * 1024 * 1024),
            state: Mutex::new(state),
        }
    }

    pub fn set_max_bytes(&self, bytes: u64) {
        self.max_bytes.store(bytes, Ordering::Relaxed);
    }

    /// Nothing held and nothing expired: no line needs looking at.
    pub fn is_idle(&self) -> bool {
        let state = self.lock();
        state.sessions.is_empty() && state.expired.is_empty()
    }

    /// Take the lines of held and expired sessions out of `bytes` and return
    /// the rest. Held ones are on disk when this returns.
    pub fn divert(&self, bytes: &[u8]) -> io::Result<Vec<u8>> {
        self.take(&mut self.lock(), bytes, &HashMap::new())
    }

    /// Apply Cloud's refusal to the batch it answered. Returns the lines it did
    /// not name, which it stored.
    pub fn absorb(&self, bytes: &[u8], limit: &PlanLimit) -> io::Result<Vec<u8>> {
        let mut state = self.lock();
        for id in &limit.expired {
            self.end(&mut state, id)?;
        }
        let refused = limit
            .refused
            .iter()
            .map(|r| (r.session_id.as_str(), unix(&r.expires_at)))
            .collect();
        self.take(&mut state, bytes, &refused)
    }

    /// Cloud says these sessions are over.
    pub fn expire(&self, ids: &[String]) -> io::Result<()> {
        let mut state = self.lock();
        ids.iter().try_for_each(|id| self.end(&mut state, id))
    }

    /// The session closest to expiry, with one of its events. One that cannot be
    /// read never keeps the others from being asked about.
    pub fn oldest(&self) -> io::Result<Option<(String, Vec<u8>)>> {
        let mut state = self.lock();
        self.enforce_limit(&mut state);
        for id in state.by_expiry() {
            match first_line(&state.sessions[&id].dir) {
                Ok(Some(line)) => return Ok(Some((id, line))),
                Err(err) if err.kind() != io::ErrorKind::NotFound => {
                    tracing::warn!(session = %id, %err, "could not read a held session");
                }
                _ => {
                    tracing::warn!(session = %id, "a held session's files are gone from this machine");
                    state.sessions.remove(&id);
                }
            }
        }
        Ok(None)
    }

    /// Cloud let this session in: hand its files to the spool.
    pub fn release(&self, id: &str) -> io::Result<()> {
        let mut state = self.lock();
        if let Some(session) = state.sessions.get(id) {
            move_out(&session.dir, &self.spool)?;
            state.sessions.remove(id);
        }
        Ok(())
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn take(
        &self,
        state: &mut State,
        bytes: &[u8],
        refused: &HashMap<&str, u64>,
    ) -> io::Result<Vec<u8>> {
        let mut rest = Vec::with_capacity(bytes.len());
        let mut held: BTreeMap<String, (u64, Vec<u8>)> = BTreeMap::new();
        for line in bytes.split_inclusive(|b| *b == b'\n') {
            let Some(id) = session_id(line) else {
                rest.extend_from_slice(line);
                continue;
            };
            if !state.expired.is_empty() && state.expired.contains(&key(&id)) {
                continue;
            }
            let expires_at = match state.sessions.get(&id) {
                Some(session) => Some(session.expires_at),
                None => refused.get(id.as_str()).copied(),
            };
            let Some(expires_at) = expires_at else {
                rest.extend_from_slice(line);
                continue;
            };
            let lines = &mut held.entry(id).or_insert((expires_at, Vec::new())).1;
            lines.extend_from_slice(line);
            if !line.ends_with(b"\n") {
                lines.push(b'\n');
            }
        }
        let result = held
            .iter()
            .try_for_each(|(id, (expires_at, lines))| self.append(state, id, *expires_at, lines));
        self.enforce_limit(state);
        result.map(|()| rest)
    }

    /// Durable before returning: the caller deletes the batch these came from,
    /// and Cloud does not have them, so this is the only copy.
    fn append(&self, state: &mut State, id: &str, expires_at: u64, lines: &[u8]) -> io::Result<()> {
        if !state.sessions.contains_key(id) {
            let dir = self.dir.join(format!("{expires_at}-{}", key(id)));
            fs::create_dir_all(&dir)?;
            sync_dir(&self.dir)?;
            if let Some(parent) = self.dir.parent() {
                sync_dir(parent)?;
            }
            state.sessions.insert(
                id.to_string(),
                Session {
                    dir,
                    expires_at,
                    bytes: 0,
                    segment: 1,
                },
            );
        }
        let Some(session) = state.sessions.get_mut(id) else {
            return Ok(());
        };
        let result = write_lines(session, lines);
        if result.is_ok() {
            session.bytes += lines.len() as u64;
        } else if session.bytes == 0 {
            // Nothing was kept, so there is no session to probe with.
            let _ = fs::remove_dir_all(&session.dir);
            state.sessions.remove(id);
        }
        result
    }

    /// Record that a session is over, then delete what was held of it. In that
    /// order: a stop in between is finished by [`HeldPool::open`].
    fn end(&self, state: &mut State, id: &str) -> io::Result<()> {
        let key = key(id);
        if !state.expired.contains(&key) {
            fs::create_dir_all(&self.dir)?;
            let mut file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.dir.join("expired"))?;
            file.write_all(format!("{key}\n").as_bytes())?;
            file.sync_all()?;
            state.expired.insert(key);
        }
        if let Some(session) = state.sessions.get(id) {
            fs::remove_dir_all(&session.dir)?;
            state.sessions.remove(id);
        }
        Ok(())
    }

    /// Over the size limit, drop whole sessions, closest to expiry first. Whole,
    /// because a session that lost its first events never shows up in Cloud, so
    /// the rest of it would be space spent on nothing.
    ///
    /// Raw OTLP requests get at most half (`otlp.rs` sees to it), so neither can
    /// push the other out.
    fn enforce_limit(&self, state: &mut State) {
        let max = self.max_bytes.load(Ordering::Relaxed);
        let max = max - tree_bytes(&self.otlp).min(max / 2);
        while total(state) > max {
            let Some(id) = state.oldest() else { return };
            let bytes = state.sessions[&id].bytes;
            if let Err(err) = self.end(state, &id) {
                tracing::warn!(%err, "could not drop a held session over the size limit");
                return;
            }
            tracing::warn!(
                session = %id,
                bytes,
                max,
                "dropped a session held over the plan limit: collector.held_max_mb is full"
            );
        }
    }
}

fn total(state: &State) -> u64 {
    state.sessions.values().map(|s| s.bytes).sum()
}

/// Bytes of every file under `dir`; zero when there is none.
pub(crate) fn tree_bytes(dir: &Path) -> u64 {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| match entry.metadata() {
            Ok(meta) if meta.is_dir() => tree_bytes(&entry.path()),
            Ok(meta) => meta.len(),
            Err(_) => 0,
        })
        .sum()
}

/// 32 hex characters of the id's SHA-256: an id may hold a `/`, or 512 characters.
fn key(id: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(id.as_bytes())
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn session_id(line: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Event {
        session_id: String,
    }
    serde_json::from_slice::<Event>(line)
        .ok()
        .map(|e| e.session_id)
}

fn unix(rfc3339: &str) -> u64 {
    time::OffsetDateTime::parse(rfc3339, &time::format_description::well_known::Rfc3339)
        .ok()
        .and_then(|t| u64::try_from(t.unix_timestamp()).ok())
        .unwrap_or_else(|| crate::health::now_secs() + FALLBACK_HOLD_SECS)
}

fn segment_path(dir: &Path, segment: u32) -> PathBuf {
    dir.join(format!("{segment:06}.jsonl"))
}

fn write_lines(session: &mut Session, lines: &[u8]) -> io::Result<()> {
    let open = |segment| {
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(segment_path(&session.dir, segment))
    };
    let mut segment = session.segment;
    let mut file = open(segment)?;
    let mut before = file.metadata()?.len();
    if before > 0 && before + lines.len() as u64 > SEGMENT_BYTES {
        segment += 1;
        file = open(segment)?;
        before = file.metadata()?.len();
    }
    let written = file
        .write_all(lines)
        .and_then(|()| file.sync_all())
        .and_then(|()| match before {
            0 => sync_dir(&session.dir),
            _ => Ok(()),
        });
    if written.is_err() {
        // Half a line here would spoil the next one. The batch is still in the
        // spool, so nothing is lost by taking it back.
        let _ = file.set_len(before);
    }
    session.segment = segment;
    written
}

fn segments(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        files.push(entry?.path());
    }
    files.sort();
    Ok(files)
}

fn first_line(dir: &Path) -> io::Result<Option<Vec<u8>>> {
    let Some(first) = segments(dir)?.into_iter().next() else {
        return Ok(None);
    };
    let mut line = Vec::new();
    BufReader::new(File::open(first)?).read_until(b'\n', &mut line)?;
    Ok((!line.is_empty()).then_some(line))
}

/// Read one session's directory back. `Ok(None)` when it holds no event.
fn load(dir: &Path) -> io::Result<Option<(String, Session)>> {
    let files = segments(dir)?;
    let Some(last) = files.last() else {
        return Ok(None);
    };
    // A write cut short by a power loss: its batch was never deleted, so it is
    // sent again, and the half line would only spoil what is appended next.
    let tail = fs::read(last)?;
    let whole = tail
        .iter()
        .rposition(|b| *b == b'\n')
        .map_or(0, |at| at + 1);
    if whole < tail.len() {
        OpenOptions::new()
            .write(true)
            .open(last)?
            .set_len(whole as u64)?;
    }
    let bytes = tree_bytes(dir);
    if bytes == 0 {
        fs::remove_file(last)?;
        return Ok(None);
    }
    let bad = |what: &str| io::Error::new(io::ErrorKind::InvalidData, what.to_string());
    let expires_at = dir
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.split_once('-'))
        .and_then(|(at, _)| at.parse().ok())
        .ok_or_else(|| bad("its name holds no expiry"))?;
    let segment = last
        .file_stem()
        .and_then(|n| n.to_str())
        .and_then(|n| n.parse().ok())
        .ok_or_else(|| bad("it holds a file of another name"))?;
    let id = first_line(dir)?
        .as_deref()
        .and_then(session_id)
        .ok_or_else(|| bad("its first event names no session"))?;
    let session = Session {
        dir: dir.to_path_buf(),
        expires_at,
        bytes,
        segment,
    };
    Ok(Some((id, session)))
}

/// A file [`move_out`] put in the spool.
pub(crate) fn is_released(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with(RELEASED))
}

const RELEASED: &str = "held-";

/// Publish every file of a held session into the spool, where the watcher and
/// the sweeper deliver it. Stopped half way, the rest is still held and the next
/// probe finishes it.
///
/// Dated so that the first is the newest: the sweeper goes newest first, and
/// Cloud scores a session on what it has when the session's end arrives.
fn move_out(dir: &Path, spool: &Path) -> io::Result<()> {
    fs::create_dir_all(spool)?;
    let files = segments(dir)?;
    let newest = files
        .last()
        .and_then(|f| fs::metadata(f).ok()?.modified().ok());
    for (file, back) in files.iter().zip(0..) {
        if let Some(date) = newest.and_then(|t| t.checked_sub(Duration::from_secs(back))) {
            // Only the order depends on it.
            let _ = File::options()
                .append(true)
                .open(file)
                .and_then(|f| f.set_modified(date));
        }
        fs::rename(
            file,
            spool.join(format!("{RELEASED}{}.jsonl", new_request_id())),
        )?;
    }
    fs::remove_dir(dir)
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fpai-held-{}", new_request_id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn open(state: &Path) -> HeldPool {
        HeldPool::open(state)
    }
    fn line(id: &str, n: u32) -> String {
        format!("{{\"session_id\":\"{id}\",\"type\":\"tool_use\",\"n\":{n}}}\n")
    }
    fn refusal(refused: &[(&str, &str)], expired: &[&str]) -> PlanLimit {
        PlanLimit::parse(
            &serde_json::to_vec(&serde_json::json!({
                "error": "plan_session_limit",
                "accepted": 0,
                "refused": refused.iter().map(|(id, at)| serde_json::json!({
                    "session_id": id, "expires_at": at
                })).collect::<Vec<_>>(),
                "expired": expired,
            }))
            .unwrap(),
        )
        .unwrap()
    }
    fn spooled(state: &Path) -> String {
        segments(&state.join("spool"))
            .unwrap_or_default()
            .iter()
            .map(|f| fs::read_to_string(f).unwrap())
            .collect()
    }
    const SOON: &str = "2027-01-01T00:00:00Z";
    const LATER: &str = "2027-01-05T00:00:00Z";

    #[test]
    fn only_the_plan_limit_answer_is_read_as_one() {
        assert!(PlanLimit::parse(br#"{"error":"ingest_busy","message":"x"}"#).is_none());
        assert!(PlanLimit::parse(b"<html>").is_none());
        assert!(PlanLimit::parse(b"").is_none());
    }

    #[test]
    fn a_refused_session_is_held_with_its_later_events_and_survives_a_restart() {
        let state = state_dir();
        let pool = open(&state);
        let batch = [
            line("a", 1),
            line("ok", 1),
            line("b/../x", 1),
            "junk\n".into(),
        ]
        .concat();
        let rest = pool
            .absorb(
                batch.as_bytes(),
                &refusal(&[("a", LATER), ("b/../x", SOON)], &[]),
            )
            .unwrap();
        assert_eq!(rest, [line("ok", 1), "junk\n".into()].concat().as_bytes());

        // Held from now on without asking; the last line may lack its newline.
        let more = [line("ok", 2), line("a", 2)].concat();
        let rest = pool.divert(more.trim_end().as_bytes()).unwrap();
        assert_eq!(rest, line("ok", 2).as_bytes());

        let pool = open(&state);
        assert_eq!(pool.lock().sessions.len(), 2);
        // The one closest to expiry is asked about first.
        let (id, probe) = pool.oldest().unwrap().unwrap();
        assert_eq!((id.as_str(), probe), ("b/../x", line("b/../x", 1).into()));

        pool.release("a").unwrap();
        assert_eq!(spooled(&state), [line("a", 1), line("a", 2)].concat());
        // Let in, so its next events are sent.
        assert_eq!(
            pool.divert(line("a", 3).as_bytes()).unwrap(),
            line("a", 3).as_bytes()
        );
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn an_expired_session_is_deleted_and_never_kept_or_sent_again() {
        let state = state_dir();
        let pool = open(&state);
        pool.absorb(line("a", 1).as_bytes(), &refusal(&[("a", SOON)], &[]))
            .unwrap();
        pool.expire(&["a".to_string()]).unwrap();
        for pool in [&pool, &open(&state)] {
            assert!(pool.oldest().unwrap().is_none());
            assert!(pool.divert(line("a", 2).as_bytes()).unwrap().is_empty());
            assert!(!pool.is_idle());
        }
        assert_eq!(spooled(&state), "");
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn a_stop_between_recording_an_expiry_and_deleting_is_finished_at_start() {
        let state = state_dir();
        let pool = open(&state);
        pool.absorb(line("a", 1).as_bytes(), &refusal(&[("a", SOON)], &[]))
            .unwrap();
        fs::write(held_dir(&state).join("expired"), format!("{}\n", key("a"))).unwrap();
        let pool = open(&state);
        assert!(pool.oldest().unwrap().is_none());
        assert_eq!(tree_bytes(&held_dir(&state)), 33);
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn a_half_written_line_is_cut_and_the_rest_is_kept() {
        let state = state_dir();
        let pool = open(&state);
        pool.absorb(line("a", 1).as_bytes(), &refusal(&[("a", SOON)], &[]))
            .unwrap();
        let dir = pool.lock().sessions["a"].dir.clone();
        let mut file = OpenOptions::new()
            .append(true)
            .open(segment_path(&dir, 1))
            .unwrap();
        file.write_all(b"{\"session_id\":\"a\",\"ty").unwrap();
        let pool = open(&state);
        pool.divert(line("a", 2).as_bytes()).unwrap();
        pool.release("a").unwrap();
        assert_eq!(spooled(&state), [line("a", 1), line("a", 2)].concat());
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn a_full_pool_drops_whole_sessions_closest_to_expiry_first() {
        let state = state_dir();
        let pool = open(&state);
        let size = line("a", 1).len() as u64;
        // OTLP requests share the limit.
        fs::create_dir_all(otlp_dir(&state)).unwrap();
        fs::write(
            otlp_dir(&state).join("otlp-1.jsonl"),
            vec![0; size as usize],
        )
        .unwrap();
        pool.set_max_bytes(size * 4);
        let batch = [line("a", 1), line("b", 1), line("b", 2)].concat();
        pool.absorb(
            batch.as_bytes(),
            &refusal(&[("a", LATER), ("b", SOON)], &[]),
        )
        .unwrap();
        assert_eq!(pool.lock().sessions.len(), 2);
        pool.divert(line("a", 2).as_bytes()).unwrap();
        assert_eq!(pool.oldest().unwrap().unwrap().0, "a");
        assert_eq!(total(&pool.lock()), size * 2);
        // Gone for good, as if it had expired.
        assert!(pool.divert(line("b", 3).as_bytes()).unwrap().is_empty());
        fs::remove_dir_all(state).unwrap();
    }

    /// OTLP requests share the disk but cannot push the sessions out of it.
    #[test]
    fn otlp_requests_take_half_of_the_pool_at_most() {
        let state = state_dir();
        let pool = open(&state);
        let limit = refusal(&[("a", "2026-12-01T00:00:00Z")], &[]);
        pool.absorb(line("a", 1).as_bytes(), &limit).unwrap();
        fs::create_dir_all(otlp_dir(&state)).unwrap();
        fs::write(otlp_dir(&state).join("otlp-1.jsonl"), vec![b'x'; 4096]).unwrap();
        pool.set_max_bytes(line("a", 1).len() as u64 * 4);
        pool.divert(line("a", 2).as_bytes()).unwrap();
        assert_eq!(pool.oldest().unwrap().unwrap().0, "a");
        fs::remove_dir_all(state).unwrap();
    }

    /// Someone freed disk by hand: the next session is asked about, not this one.
    #[test]
    fn a_session_whose_files_are_gone_does_not_block_the_others() {
        let state = state_dir();
        let pool = open(&state);
        let limit = refusal(
            &[("a", "2026-12-01T00:00:00Z"), ("b", "2026-12-02T00:00:00Z")],
            &[],
        );
        let batch = [line("a", 1), line("b", 1)].concat();
        pool.absorb(batch.as_bytes(), &limit).unwrap();
        fs::remove_dir_all(&pool.lock().sessions["a"].dir).unwrap();
        assert_eq!(pool.oldest().unwrap().unwrap().0, "b");
        // Its next events go the normal way, and Cloud answers for them.
        assert_eq!(
            pool.divert(line("a", 2).as_bytes()).unwrap(),
            line("a", 2).as_bytes()
        );
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn a_long_session_is_split_into_files_small_enough_to_send() {
        let state = state_dir();
        let pool = open(&state);
        let big = format!(
            "{{\"session_id\":\"a\",\"x\":\"{}\"}}\n",
            "y".repeat(5 * 1024 * 1024)
        );
        pool.absorb(big.as_bytes(), &refusal(&[("a", SOON)], &[]))
            .unwrap();
        pool.divert(big.as_bytes()).unwrap();
        let pool = open(&state);
        pool.divert(line("a", 1).as_bytes()).unwrap();
        let dir = pool.lock().sessions["a"].dir.clone();
        let sizes: Vec<u64> = segments(&dir)
            .unwrap()
            .iter()
            .map(|f| fs::metadata(f).unwrap().len())
            .collect();
        let big = big.len() as u64;
        assert_eq!(sizes, [big, big + line("a", 1).len() as u64]);
        fs::remove_dir_all(state).unwrap();
    }
}
