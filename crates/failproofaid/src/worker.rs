//! Spawns and supervises the warm Node/Bun worker process, and relays
//! `Hook` requests to it.
//!
//! The worker speaks a SEPARATE, simpler internal protocol on its own
//! socket (no `protocolVersion` — this process always spawns a
//! version-matched worker, so there's nothing to negotiate) — this module
//! is the only thing that talks to it, and it's the one place that
//! translates between that internal protocol and the client-facing
//! [`fpai_ipc::ServerMessage`] envelope (which DOES carry `protocolVersion`,
//! since that one crosses a real compatibility boundary against whatever
//! `failproofai` CLI version happens to be installed).

use fpai_ipc::framing::{FramingError, read_message, write_message};
use serde::Deserialize;
use serde_json::json;
use std::io;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[derive(Debug)]
pub enum WorkerError {
    Io(io::Error),
    /// The worker never created its socket within the startup deadline.
    StartupTimedOut,
    /// A response arrived but wasn't a well-formed hookResult/error.
    BadResponse(String),
}

impl std::fmt::Display for WorkerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WorkerError::Io(e) => write!(f, "worker io error: {e}"),
            WorkerError::StartupTimedOut => write!(f, "worker did not start in time"),
            WorkerError::BadResponse(s) => write!(f, "unexpected worker response: {s}"),
        }
    }
}

impl std::error::Error for WorkerError {}

#[derive(Debug)]
pub struct HookOutcome {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub evaluation: Option<PolicyEvaluation>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyEvaluation {
    pub decision: String,
    pub policy_name: Option<String>,
    #[serde(default)]
    pub policy_names: Vec<String>,
    pub reason: Option<String>,
    #[serde(default)]
    pub matched_policies: Vec<String>,
    pub duration_ms: u64,
    pub tool_name: Option<String>,
}

/// How to launch the worker process. `FAILPROOFAI_WORKER_CMD` (dev/test
/// override — a full shell command string, run via `sh -c`) always takes
/// precedence; otherwise falls back to `node <script>` for a production
/// install where `dist/worker.mjs` sits next to this binary.
///
/// Resolved explicitly by the caller (`from_env`, called once from
/// `main.rs`) rather than read from the environment inside `Worker` itself
/// — `std::env::var` is process-global, and Rust's test harness runs tests
/// in parallel by default, so multiple tests setting
/// `FAILPROOFAI_WORKER_CMD` to different values would race. Tests instead
/// construct a `WorkerCommand` directly via `shell`/`node`.
/// What an early exit status means when it has one obvious cause. 127 is the
/// shell's "command not found": the runtime or package saved in the service
/// definition is gone, typically after a Node upgrade, and only rewriting the
/// definition brings the worker back.
fn early_exit_hint(code: Option<i32>) -> &'static str {
    match code {
        Some(127) => {
            "; a command it runs was not found: if this is the installed service, the Node.js \
             or failproofai path saved at install may be gone (run `failproofai update`); \
             otherwise check FAILPROOFAI_WORKER_CMD"
        }
        _ => "",
    }
}

pub enum WorkerCommand {
    Shell(String),
    Node { script: PathBuf },
}

impl WorkerCommand {
    pub fn from_env() -> Self {
        if let Ok(cmd) = std::env::var("FAILPROOFAI_WORKER_CMD") {
            return WorkerCommand::shell(cmd);
        }
        // Published packages place dist/worker.mjs at this relative path; the
        // installed service normally supplies an absolute command via env.
        WorkerCommand::Node {
            script: PathBuf::from("dist/worker.mjs"),
        }
    }

    pub fn shell(cmd: impl Into<String>) -> Self {
        WorkerCommand::Shell(cmd.into())
    }

    fn spawn(&self, worker_socket: &Path) -> io::Result<Child> {
        let mut command = match self {
            WorkerCommand::Shell(shell_cmd) => {
                let mut c = Command::new("sh");
                c.arg("-c").arg(shell_cmd);
                c
            }
            WorkerCommand::Node { script } => {
                let mut c = Command::new("node");
                c.arg(script);
                c
            }
        };
        command
            .env("FAILPROOFAI_WORKER_SOCKET", worker_socket)
            .stdin(Stdio::null())
            // Piped, not inherited: an inherited stdout/stderr hands the
            // worker its own copy of this process's fds, and if this
            // process's own stdout is itself part of a pipeline (a test
            // harness, `cargo test | tail`, a shell capturing output), that
            // pipe never sees EOF as long as the worker — however it exits
            // — still holds a copy open. Piped fds belong to this process
            // alone and close cleanly when the worker does. Both pipes are
            // drained below: the worker outlives the daemon's whole
            // lifetime running real policy code, so any `console.log` from
            // a user's custom policy accumulates, and an undrained pipe
            // would eventually fill its OS buffer and block the worker
            // mid-write — every later hook call would then fail closed
            // until the daemon restarted.
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // New session + process group leader: `sh -c "<cmd>"` is not
            // guaranteed to exec(2) into `<cmd>` in place (some shells fork
            // instead), so killing only the tracked PID can leave a real
            // grandchild worker process running, reparented and orphaned.
            // Killing the whole group (see `kill_process_group`) reaches it
            // either way.
            .process_group(0);
        let mut child = command.spawn()?;
        // Both drainers must start, or the worker does not run at all.
        //
        // `Builder::spawn` rather than `std::thread::spawn` because the plain
        // function panics when the OS refuses a thread — and this runs while
        // `ensure_started` holds the `child` mutex, so that panic POISONED the
        // lock. The daemon itself survived (the unwind is confined to a
        // per-connection handler thread), which is what made it so bad: it kept
        // answering `Ping` and looking healthy while every `Hook` request
        // panicked on the poisoned lock forever after, and `shutdown()` — which
        // takes the same lock — silently stopped killing the worker.
        //
        // The failure is deliberately fatal to the SPAWN rather than logged and
        // ignored. An undrained pipe fills its OS buffer and blocks the worker
        // mid-write (see the `Stdio::piped()` note above), so continuing without
        // a drainer trades a rare refused thread for a worker that wedges later,
        // at a time and for a reason nothing connects back to this moment.
        // Returning the error costs one denied hook call, is logged, and
        // self-heals: `ensure_started` retries the spawn on the very next
        // request, by which time a transient EAGAIN has usually passed.
        let drainers = spawn_forwarder("stdout", child.stdout.take())
            .and_then(|()| spawn_forwarder("stderr", child.stderr.take()));
        if let Err(err) = drainers {
            kill_process_group(&mut child);
            return Err(io::Error::other(format!(
                "could not start the worker output drainers: {err}"
            )));
        }
        Ok(child)
    }
}

/// Starts the drainer thread for one of the worker's output pipes, or reports
/// why it could not. `None` means the pipe was already taken, which is not a
/// failure. See the call site for why a refusal here is fatal to the spawn.
fn spawn_forwarder(
    label: &'static str,
    pipe: Option<impl io::Read + Send + 'static>,
) -> io::Result<()> {
    let Some(pipe) = pipe else { return Ok(()) };
    std::thread::Builder::new()
        .name(format!("fpai-worker-{label}"))
        .spawn(move || forward_worker_output(label, pipe))
        .map(|_| ())
}

/// Drains one of the worker's output pipes for its whole life, relaying it
/// to the daemon's own stderr (which systemd/launchd already capture into
/// the service log). Ends on EOF when the worker exits.
fn forward_worker_output(label: &'static str, pipe: impl io::Read) {
    use std::io::BufRead;
    for line in io::BufReader::new(pipe).lines().map_while(Result::ok) {
        tracing::info!("worker {label}: {line}");
    }
}

/// Buffer one worker-lifecycle event.
///
/// Called from `ensure_started`, which is ON the hook path — so this must stay
/// a bounded in-memory push and nothing else. `telemetry::record` is exactly
/// that (no I/O, no allocation the caller waits on, no panic), and it is a
/// no-op when the machine has opted out or before the lane exists.
///
/// `startup_ms` is the number worth having: the client's fail-closed budget
/// assumes a WARM worker, so a cold start creeping upward is what turns a
/// healthy daemon into intermittent denials, and nothing else measures it.
fn report_spawn(reason: &'static str, outcome: &'static str, began: Instant) {
    crate::telemetry::record(
        "daemon_worker_spawned",
        serde_json::json!({
            "reason": reason,
            "outcome": outcome,
            "startup_ms": began.elapsed().as_millis() as u64,
        }),
    );
}

/// Kills the entire process group `child` leads (see `.process_group(0)` in
/// `WorkerCommand::spawn`), not just the single tracked PID — reaches a
/// `sh -c "<cmd>"` grandchild even when `sh` forked rather than exec'd.
fn kill_process_group(child: &mut Child) {
    let pgid = child.id() as libc::pid_t;
    unsafe {
        libc::kill(-pgid, libc::SIGKILL);
    }
    let _ = child.wait();
}

pub struct Worker {
    socket_path: PathBuf,
    cmd: WorkerCommand,
    child: Mutex<Option<Child>>,
    /// Set once shutdown begins, so no thread can spawn a worker after the
    /// process has decided to stop. See [`Worker::shutdown`].
    stopping: AtomicBool,
    /// How long one request may wait on the worker before it counts as wedged.
    request_timeout: Duration,
}

impl Worker {
    pub fn new(socket_path: PathBuf, cmd: WorkerCommand) -> Self {
        Worker {
            socket_path,
            cmd,
            child: Mutex::new(None),
            stopping: AtomicBool::new(false),
            request_timeout: Duration::from_secs(30),
        }
    }

    /// Stop the worker, and make sure nothing starts another one.
    ///
    /// Exists because `Drop` was not enough. `main.rs` pre-warms the worker on
    /// a detached thread that holds its own `Arc<Worker>`, so a SIGTERM landing
    /// while that thread is still inside `ensure_started()` — a cold start is
    /// hundreds of milliseconds, and the accept loop returns in tens — left the
    /// refcount above zero when `run()` dropped its own reference. `Worker::drop`
    /// never ran, the worker's process group was never killed, and the daemon
    /// exited leaving it orphaned. Reproduced by this crate's own
    /// `daemon_e2e.rs` (spawn, then terminate immediately) and by every fast
    /// `systemctl restart`.
    ///
    /// The flag is what makes the ordering safe: killing the child first and
    /// then joining the warm-up thread would let a warm-up that was mid-spawn
    /// install a NEW child afterwards. `ensure_started` checks this under the
    /// same lock, so once shutdown has it, no spawn can follow.
    pub fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        // Poison-tolerant, deliberately. `if let Ok(guard)` silently skipped the
        // kill on a poisoned lock, so the one situation where a worker most
        // needs reaping — a thread panicked while holding this lock — was
        // exactly the one where the daemon exited and left it orphaned. The
        // guarded state is a `Option<Child>` handle, not an invariant a panic
        // can leave half-built, so there is nothing here to protect by refusing.
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut child) = guard.take() {
            kill_process_group(&mut child);
            let _ = std::fs::remove_file(&self.socket_path);
        }
    }

    /// Spawns the worker if it isn't already running (or has died since the
    /// last check), then waits for it to actually accept connections —
    /// failing fast (rather than waiting out the full startup deadline) if
    /// the process exits before ever getting there, e.g. a broken
    /// FAILPROOFAI_WORKER_CMD.
    ///
    /// Readiness is a real `connect()`, not `socket_path.exists()`: a Unix
    /// socket file outlives the process that bound it, so a dead worker
    /// always leaves one behind. `exists()` would see the *previous*
    /// worker's leftover file the instant this one is spawned, break out of
    /// the wait immediately, and hand `call()` a socket nothing is
    /// listening on — `ECONNREFUSED` on every request until the daemon
    /// restarted, which is exactly the crash-recovery path this loop is
    /// here to provide. The stale file is removed first for the same
    /// reason.
    fn ensure_started(&self) -> Result<(), WorkerError> {
        // Poison-tolerant for the same reason as `shutdown()`: an `unwrap()` here
        // turned one panic under this lock into a daemon that answered `Ping`
        // normally and denied every `Hook` request for the rest of its life,
        // because the panic reached only a per-connection handler thread and so
        // never restarted the process that would have cleared it.
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        // Checked under the lock, so a warm-up racing shutdown cannot spawn a
        // worker the shutdown has already finished killing.
        if self.stopping.load(Ordering::SeqCst) {
            return Err(WorkerError::Io(io::Error::other("daemon is shutting down")));
        }
        // "Was there a child, and is it gone?" is the whole crash signal. A
        // `Some` that no longer runs is a worker that died between requests —
        // the case that matters, because from the outside it is indistinguishable
        // from a healthy daemon right up until it stops coming back.
        let previous_child = guard.is_some();
        let needs_spawn = match guard.as_mut() {
            Some(child) => !matches!(child.try_wait(), Ok(None)), // Ok(None) == still running
            None => true,
        };
        if needs_spawn {
            // The child we tracked may be gone while its group lives on: the
            // `sh -c` wrapper dead, the `node` it forked still running (and,
            // after a stuck policy, still spinning). Reap the group first.
            if let Some(mut old) = guard.take() {
                kill_process_group(&mut old);
            }
            let reason = if previous_child { "restart" } else { "initial" };
            let began = Instant::now();
            let _ = std::fs::remove_file(&self.socket_path);
            let mut child = match self.cmd.spawn(&self.socket_path) {
                Ok(child) => child,
                Err(err) => {
                    // The error itself is deliberately NOT reported: an
                    // `io::Error` from a spawn renders the command, which is a
                    // path (and under `FAILPROOFAI_WORKER_CMD` an arbitrary
                    // shell string). It stays in the service log; the outcome
                    // enum is what travels.
                    report_spawn(reason, "spawn_failed", began);
                    return Err(WorkerError::Io(err));
                }
            };
            let deadline = began + Duration::from_secs(5);
            loop {
                if UnixStream::connect(&self.socket_path).is_ok() {
                    break;
                }
                if let Ok(Some(status)) = child.try_wait() {
                    report_spawn(reason, "exited_early", began);
                    return Err(WorkerError::Io(io::Error::other(format!(
                        "worker process exited before creating its socket (status: {status}){}",
                        early_exit_hint(status.code())
                    ))));
                }
                if Instant::now() >= deadline {
                    kill_process_group(&mut child);
                    let _ = std::fs::remove_file(&self.socket_path);
                    report_spawn(reason, "startup_timeout", began);
                    return Err(WorkerError::StartupTimedOut);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            report_spawn(reason, "ready", began);
            *guard = Some(child);
        }
        Ok(())
    }

    /// Spawns the worker eagerly and blocks until it's ready, without
    /// running a hook through it. Called once from `main.rs` right after
    /// startup so the worker's ~hundreds-of-ms cold start (process spawn +
    /// module load) happens before any real request arrives, not on the
    /// critical path of the first one. The client's fail-closed budget
    /// (`DAEMON_ATTEMPT_TIMEOUT_MS` in `daemon-client.ts`) is deliberately
    /// tight for a *healthy warm* daemon and is not meant to also cover a
    /// cold worker spawn — without this, the very first hook call after
    /// every daemon (re)start would fail closed even though the daemon
    /// itself is up, which defeats the point of keeping evaluation warm.
    /// Errors are logged, not propagated: a failed warm-up isn't fatal to
    /// the daemon itself, since `call()` retries `ensure_started` on the
    /// next real request anyway.
    pub fn warm(&self) {
        if let Err(err) = self.ensure_started() {
            tracing::warn!("worker warm-up failed (will retry on first request): {err}");
        }
    }

    /// Relays one hook evaluation to the worker and returns its verdict.
    /// `ensure_started` is called first so a worker that crashed since the
    /// last request gets one restart attempt before this request fails —
    /// but a request already in flight is never retried mid-call; a
    /// failure here surfaces as `WorkerError` and the caller (server.rs)
    /// turns that into a client-facing `Error` response.
    pub fn call(
        &self,
        hook_event: &str,
        cli: &str,
        stdin: &str,
        cwd: Option<&str>,
        agent_settings_path: Option<&str>,
    ) -> Result<HookOutcome, WorkerError> {
        self.ensure_started()?;

        let mut stream = match UnixStream::connect(&self.socket_path) {
            Ok(stream) => stream,
            // The process is alive (`ensure_started` just checked) but its
            // socket is gone or dead: it was asked to shut down and is lingering
            // on an open connection. Replace it once, rather than denying every
            // hook until that connection closes.
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) =>
            {
                tracing::warn!("worker socket is unreachable ({err}); replacing the worker");
                self.replace_unreachable_worker();
                self.ensure_started()?;
                UnixStream::connect(&self.socket_path).map_err(WorkerError::Io)?
            }
            Err(err) => return Err(WorkerError::Io(err)),
        };
        stream
            .set_read_timeout(Some(self.request_timeout))
            .map_err(WorkerError::Io)?;
        // Symmetric with the read timeout, and not optional. `write_message`
        // does a blocking `write_all`: if the worker's single-threaded event
        // loop stalls — a custom policy running synchronous CPU-bound code — it
        // stops draining this socket, and once the kernel send buffer fills, a
        // large enough request blocks the writer with nothing to interrupt it.
        // Nothing reclaims a connection thread in that state, so
        // `MAX_INFLIGHT_CONNECTIONS` fills within 64 requests and the daemon
        // stops answering entirely — the opposite of the fail-fast behaviour
        // the rest of this file is built around.
        stream
            .set_write_timeout(Some(self.request_timeout))
            .map_err(WorkerError::Io)?;

        let request = json!({
            "type": "hook",
            "hookEvent": hook_event,
            "cli": cli,
            "stdin": stdin,
            "cwd": cwd,
            "agentSettingsPath": agent_settings_path,
        });
        write_message(&mut stream, &request).map_err(|e| self.after_io_failure(e))?;

        let response: serde_json::Value =
            read_message(&mut stream).map_err(|e| self.after_io_failure(e))?;

        match response.get("type").and_then(|t| t.as_str()) {
            Some("hookResult") => {
                let exit_code = response
                    .get("exitCode")
                    .and_then(|v| v.as_i64())
                    .ok_or_else(|| WorkerError::BadResponse("missing exitCode".to_string()))?
                    as i32;
                let stdout = response
                    .get("stdout")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let stderr = response
                    .get("stderr")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let evaluation = response
                    .get("evaluation")
                    .cloned()
                    .map(serde_json::from_value::<PolicyEvaluation>)
                    .transpose()
                    .map_err(|err| {
                        WorkerError::BadResponse(format!("invalid evaluation metadata: {err}"))
                    })?;
                Ok(HookOutcome {
                    exit_code,
                    stdout,
                    stderr,
                    evaluation,
                })
            }
            Some("error") => {
                let message = response
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("worker reported an error")
                    .to_string();
                Err(WorkerError::BadResponse(message))
            }
            _ => Err(WorkerError::BadResponse(response.to_string())),
        }
    }
}

impl Worker {
    /// Kills a worker whose process still runs but whose socket does not accept
    /// connections, so the next `ensure_started` spawns a fresh one.
    ///
    /// Probes again under the lock first: when several requests fail together,
    /// the first one replaces the worker and the rest must not kill the new one.
    fn replace_unreachable_worker(&self) {
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if UnixStream::connect(&self.socket_path).is_ok() {
            return;
        }
        if let Some(mut child) = guard.take() {
            kill_process_group(&mut child);
        }
    }

    /// A worker that let a request time out is wedged (a policy stuck in a
    /// loop blocks its single event loop): its own 10 s per-policy limit could
    /// not fire. Left in place it timed out every later request too, so every
    /// tool call on the machine waited 30 s and was then denied, for good.
    /// Kill its group so the next request starts a fresh worker. This request
    /// still fails (and the caller fails closed).
    fn after_io_failure(&self, err: FramingError) -> WorkerError {
        let timed_out = matches!(
            &err,
            FramingError::Io(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut)
        );
        if timed_out {
            tracing::warn!(
                "worker did not answer within {}s; restarting it",
                self.request_timeout.as_secs()
            );
            let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(mut child) = guard.take() {
                kill_process_group(&mut child);
            }
        }
        WorkerError::Io(io::Error::other(err))
    }
}

impl Drop for Worker {
    /// Backstop for the paths that do not call [`Worker::shutdown`] explicitly
    /// (tests, and any early return). Idempotent: `take()` yields `None` once
    /// shutdown has already run.
    fn drop(&mut self) {
        // Poison-tolerant, like `shutdown()`. This is the LAST backstop against
        // an orphaned worker process, so declining to run on a poisoned lock
        // gave up precisely when the guarantee mattered most.
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut child) = guard.take() {
            kill_process_group(&mut child);
            // The worker's socket file survives the process that bound it,
            // so a clean shutdown has to clear it too — otherwise the next
            // daemon inherits debris that looks, to anything checking the
            // filesystem, like a live worker.
            let _ = std::fs::remove_file(&self.socket_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;
    use std::sync::Arc;

    fn temp_socket_path(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "failproofaid-worker-test-{}-{}-{}",
            std::process::id(),
            name,
            nanos
        ))
    }

    /// The restart-on-crash path: a worker that died left its socket file
    /// behind, and the supervisor must not read that file's mere existence
    /// as "a worker is listening". Before the readiness probe became a real
    /// `connect()`, this returned `Ok(())` immediately and every later
    /// request hit `ECONNREFUSED` on a dead socket.
    /// A Node upgrade deletes the runtime the service names; the shell then
    /// exits 127 and the error says what fixes it instead of only the status.
    #[test]
    fn a_worker_command_that_is_gone_names_the_fix() {
        let socket_path = temp_socket_path("gone");
        let worker = Worker::new(
            socket_path.clone(),
            WorkerCommand::shell("'/nonexistent/fpai-test/node' '/nonexistent/worker.mjs'"),
        );
        let err = worker
            .call("PreToolUse", "claude", "{}", None, None)
            .expect_err("a missing runtime cannot start a worker");
        assert!(err.to_string().contains("failproofai update"), "got: {err}");
        std::fs::remove_file(&socket_path).ok();
    }

    /// A fake worker that binds the socket, takes requests and never answers:
    /// a policy stuck in a loop, from the daemon's side. It writes its pid.
    fn wedged_worker_script(pid_file: &Path) -> String {
        format!(
            "import os, socket, time\n\
             s = socket.socket(socket.AF_UNIX)\n\
             s.bind(os.environ['FAILPROOFAI_WORKER_SOCKET'])\n\
             s.listen(8)\n\
             open('{}', 'w').write(str(os.getpid()))\n\
             held = []\n\
             while True:\n    c, _ = s.accept()\n    held.append(c)\n",
            pid_file.display()
        )
    }

    fn alive(pid: i32) -> bool {
        // Signal 0 checks existence; a zombie still counts, so reap-or-gone is
        // what the kill must achieve within the wait below.
        let exists = unsafe { libc::kill(pid, 0) == 0 };
        exists
            && !std::fs::read_to_string(format!("/proc/{pid}/stat"))
                .map(|s| s.contains(") Z "))
                .unwrap_or(true)
    }

    fn read_pid(path: &Path) -> i32 {
        for _ in 0..100 {
            if let Ok(s) = std::fs::read_to_string(path)
                && let Ok(pid) = s.trim().parse()
            {
                return pid;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("the fake worker never wrote its pid");
    }

    /// The regression, found driving a real machine: a Cloud policy stuck in a
    /// loop wedged the worker, and every later tool call on the machine waited
    /// out the read timeout and was denied, until someone restarted the daemon.
    #[test]
    fn a_worker_that_times_out_is_replaced_for_the_next_request() {
        let socket_path = temp_socket_path("wedged");
        let pid_file = temp_socket_path("wedged-pid");
        let script = temp_socket_path("wedged-py");
        std::fs::write(&script, wedged_worker_script(&pid_file)).unwrap();
        let mut worker = Worker::new(
            socket_path.clone(),
            WorkerCommand::shell(format!("python3 {}", script.display())),
        );
        worker.request_timeout = Duration::from_millis(500);

        worker
            .call("PreToolUse", "claude", "{}", None, None)
            .expect_err("a worker that never answers fails this request");
        let first = read_pid(&pid_file);
        std::fs::remove_file(&pid_file).ok();
        let deadline = Instant::now() + Duration::from_secs(5);
        while alive(first) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            !alive(first),
            "the wedged worker must be killed, not left holding every request"
        );

        // The next request gets a fresh worker rather than the wedged one.
        worker.call("PreToolUse", "claude", "{}", None, None).ok();
        let second = read_pid(&pid_file);
        assert_ne!(first, second, "a new worker serves the next request");

        drop(worker);
        for p in [&pid_file, &script] {
            std::fs::remove_file(p).ok();
        }
    }

    /// A fake worker that is alive but unreachable. Its first run answers the
    /// readiness probe, then removes its socket file and keeps one connection
    /// open, as a worker does after it accepted `shutdown`. Later runs answer
    /// every request with an empty `hookResult`.
    fn lingering_worker_script(pid_file: &Path, marker: &Path) -> String {
        format!(
            "import json, os, socket, struct, time\n\
             path = os.environ['FAILPROOFAI_WORKER_SOCKET']\n\
             first = not os.path.exists('{marker}')\n\
             open('{marker}', 'w').write('x')\n\
             s = socket.socket(socket.AF_UNIX)\n\
             s.bind(path)\n\
             s.listen(8)\n\
             open('{pid}', 'w').write(str(os.getpid()))\n\
             if first:\n    held, _ = s.accept()\n    os.unlink(path)\n    time.sleep(600)\n\
             while True:\n    c, _ = s.accept()\n    head = c.recv(4)\n    \
             if len(head) == 4:\n        c.recv(struct.unpack('>I', head)[0])\n        \
             body = json.dumps({{'type': 'hookResult', 'exitCode': 0, 'stdout': '', 'stderr': ''}}).encode()\n        \
             c.sendall(struct.pack('>I', len(body)) + body)\n    c.close()\n",
            marker = marker.display(),
            pid = pid_file.display()
        )
    }

    /// A worker that is alive but has lost its socket must be replaced, not
    /// waited on. Before, every hook was denied with "No such file or
    /// directory" until the process happened to exit.
    #[test]
    fn a_worker_that_lost_its_socket_is_replaced_within_the_same_request() {
        let socket_path = temp_socket_path("lingering");
        let pid_file = temp_socket_path("lingering-pid");
        let marker = temp_socket_path("lingering-marker");
        let script = temp_socket_path("lingering-py");
        std::fs::write(&script, lingering_worker_script(&pid_file, &marker)).unwrap();
        let worker = Worker::new(
            socket_path.clone(),
            WorkerCommand::shell(format!("python3 {}", script.display())),
        );
        worker.ensure_started().expect("the fake worker starts");
        let first = read_pid(&pid_file);
        std::fs::remove_file(&pid_file).ok();
        let deadline = Instant::now() + Duration::from_secs(5);
        while socket_path.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!socket_path.exists(), "premise: the worker lost its socket");

        let outcome = worker
            .call("PreToolUse", "claude", "{}", None, None)
            .expect("the request is served by a replacement worker");
        assert_eq!(outcome.exit_code, 0);
        let second = read_pid(&pid_file);
        assert_ne!(first, second, "a new worker serves the request");
        let deadline = Instant::now() + Duration::from_secs(5);
        while alive(first) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!alive(first), "the unreachable worker must be killed");

        drop(worker);
        for p in [&pid_file, &marker, &script] {
            std::fs::remove_file(p).ok();
        }
    }

    /// The worker runs under `sh -c`. With the shell gone but its `node` child
    /// alive (still spinning), a respawn left that child running, orphaned.
    #[test]
    fn a_respawn_reaps_what_the_dead_worker_left_in_its_group() {
        let socket_path = temp_socket_path("orphan");
        let pid_file = temp_socket_path("orphan-pid");
        let script = temp_socket_path("orphan-py");
        std::fs::write(&script, wedged_worker_script(&pid_file)).unwrap();
        // `& wait` keeps the shell as the tracked child and python as its child.
        let worker = Worker::new(
            socket_path.clone(),
            WorkerCommand::shell(format!("python3 {} & wait", script.display())),
        );
        worker.ensure_started().expect("the fake worker starts");
        let grandchild = read_pid(&pid_file);
        std::fs::remove_file(&pid_file).ok();
        {
            // Kill only the shell, as a stray `kill <pid>` would.
            let mut guard = worker.child.lock().unwrap();
            let child = guard.as_mut().unwrap();
            child.kill().unwrap();
            child.wait().unwrap();
        }
        assert!(alive(grandchild), "premise: the shell's child outlives it");

        worker.ensure_started().expect("a new worker starts");
        let deadline = Instant::now() + Duration::from_secs(5);
        while alive(grandchild) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            !alive(grandchild),
            "the old group's leftover must be reaped on respawn"
        );

        drop(worker);
        for p in [&pid_file, &script] {
            std::fs::remove_file(p).ok();
        }
    }

    #[test]
    fn a_stale_socket_file_is_not_mistaken_for_a_live_worker() {
        let socket_path = temp_socket_path("stale");
        // Exactly the debris a dead worker leaves: std does not unlink the
        // path when the listener is dropped.
        let listener = UnixListener::bind(&socket_path).unwrap();
        drop(listener);
        assert!(
            socket_path.exists(),
            "premise: a bound-then-dropped socket file outlives its listener"
        );

        // A "worker" that exits without ever binding. The stale file is the
        // only thing on disk that could be mistaken for readiness.
        let worker = Worker::new(socket_path.clone(), WorkerCommand::shell("exit 0"));
        let err = worker
            .call("PreToolUse", "claude", "{}", None, None)
            .expect_err("a worker that never bound must not report ready");
        assert!(
            err.to_string()
                .contains("exited before creating its socket"),
            "got: {err}"
        );

        std::fs::remove_file(&socket_path).ok();
    }

    /// Readiness against the real worker, over a socket path that already
    /// holds a stale file — the exact shape of a restart after an unclean
    /// exit. `ensure_started` must clear the debris, wait for the new
    /// worker to genuinely accept connections, and `Drop` must leave the
    /// path clean again so the next daemon starts from a blank slate.
    #[test]
    fn restarts_over_a_stale_socket_file_and_cleans_up_on_drop() {
        let repo_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("crates/failproofaid should be two levels under the repo root")
            .to_path_buf();
        let worker_script = repo_root.join("bin").join("failproofai-worker.mjs");

        let socket_path = temp_socket_path("restart-over-stale");
        let listener = UnixListener::bind(&socket_path).unwrap();
        drop(listener);

        let worker = Worker::new(
            socket_path.clone(),
            WorkerCommand::shell(format!("bun {}", worker_script.display())),
        );
        worker
            .ensure_started()
            .expect("the worker should start over the stale file");
        // Ready means *connectable*, not merely "a file is there".
        UnixStream::connect(&socket_path).expect("a ready worker accepts connections");

        drop(worker);
        assert!(
            !socket_path.exists(),
            "Drop should remove the worker socket file"
        );
    }

    /// A worker started by the warm-up path must not survive the daemon.
    ///
    /// The regression: `main.rs` pre-warms on a detached thread holding its own
    /// `Arc<Worker>`, and a SIGTERM landing mid-`ensure_started()` left that
    /// reference alive when `run()` dropped its own — so the refcount never hit
    /// zero, `Drop` never ran, and the process exited with the worker orphaned.
    /// Exercised by `daemon_e2e.rs`'s spawn-then-terminate, and by every fast
    /// `systemctl restart`.
    #[test]
    fn shutdown_kills_the_worker_and_refuses_to_start_another() {
        let socket_path = temp_socket_path("shutdown-race");
        // Long-lived, so a surviving process would be plainly visible.
        let worker = Worker::new(
            socket_path.clone(),
            WorkerCommand::shell(format!(
                "sleep 60 & nc -lU {} >/dev/null 2>&1 || sleep 60",
                socket_path.display()
            )),
        );

        worker.shutdown();

        // The whole point of the flag: after shutdown nothing may spawn,
        // however late it arrives. Without it, a warm-up still inside
        // `ensure_started` would install a fresh child AFTER the kill.
        let err = worker
            .ensure_started()
            .expect_err("no worker may start once shutdown has begun");
        assert!(
            err.to_string().contains("shutting down"),
            "expected a shutdown refusal, got {err}"
        );
        assert!(worker.child.lock().unwrap().is_none());

        // Idempotent — `Drop` runs it again as a backstop.
        worker.shutdown();
    }

    /// A panic under the `child` lock must not permanently disable the worker.
    ///
    /// `WorkerCommand::spawn` used bare `std::thread::spawn` for the two output
    /// drainers, and `ensure_started` calls it while holding this lock — so an
    /// OS refusal to create a thread panicked mid-guard and POISONED it. The
    /// daemon did not crash (the unwind stops at the per-connection handler
    /// thread), so it kept answering `Ping` and looking healthy while every
    /// `Hook` request panicked on `lock().unwrap()` for the rest of the
    /// process's life, and `shutdown()`/`Drop` silently stopped reaping the
    /// worker. Both halves are fixed: the spawn cannot panic, and the lock is
    /// no longer treated as unusable when it is merely poisoned.
    #[test]
    fn a_poisoned_child_lock_does_not_wedge_the_worker() {
        let socket_path = temp_socket_path("poisoned");
        let worker = Arc::new(Worker::new(socket_path, WorkerCommand::shell("true")));

        // Poison it exactly as a panic under the guard would.
        let poisoner = Arc::clone(&worker);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.child.lock().unwrap();
            panic!("poisoning the child lock");
        })
        .join();
        assert!(
            worker.child.lock().is_err(),
            "test precondition: the lock should now be poisoned"
        );

        // The real assertion: still reachable. `ensure_started` must return a
        // normal error (this command exits immediately and never binds a
        // socket) rather than panicking on the poison.
        let err = worker
            .ensure_started()
            .expect_err("`true` exits without ever creating a worker socket");
        assert!(
            !err.to_string().is_empty(),
            "expected a reported failure, not a panic"
        );

        // And the reaping paths still run rather than silently skipping.
        worker.shutdown();
        assert!(
            worker
                .child
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_none()
        );
    }
}
