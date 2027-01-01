mod agent_roster;
mod agents;
mod audit_lane;
mod backfill;
mod cloud_client;
pub mod cloud_policies;
mod hook_watch;
mod lock;
mod logfile;
mod logship;
mod paths;
mod self_report;
mod server;
mod telemetry;
#[cfg(test)]
mod test_env;
mod worker;

use std::collections::BTreeMap;
use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const USAGE: &str = "\
failproofaid — the failproofai background daemon

Usage: failproofaid [options]

Options:
  -h, --help       Print this help and exit.
  -v, --version    Print the version and exit.

Takes no positional arguments. With no options it runs in the foreground; the
installed service unit is what supervises it in normal use. Configuration is
read from ~/.failproofai (override with FAILPROOFAI_HOME).
";

/// What the command line asked for.
///
/// Extracted from `main` so the fall-through below is testable. It is the whole
/// point of this enum: an unrecognised argument used to reach `run()`, which
/// takes the singleton lock and binds two sockets, so `failproofaid --help`
/// started a daemon and printed nothing. In a terminal that reads as a hang; in
/// a script it blocks forever.
///
/// The same hole stayed open for POSITIONAL arguments after that fix, because
/// the fall-through only inspected args beginning with `-`. `failproofaid typo`
/// therefore ran the daemon — verified live, it bound the socket and logged
/// "listening" — while USAGE says "Takes no positional arguments".
#[derive(Debug, PartialEq, Eq)]
enum Invocation {
    Run,
    Version,
    Help,
    /// An option this binary does not accept. Carries it so the error can name it.
    Unknown(String),
}

fn parse_args(args: &[String]) -> Invocation {
    // --help and --version win over an unknown option that follows them, matching
    // what every other CLI does: `--help --nonsense` prints help.
    for a in args.iter().skip(1) {
        if a == "--help" || a == "-h" {
            return Invocation::Help;
        }
        if a == "--version" || a == "-v" {
            return Invocation::Version;
        }
    }
    // EVERY unrecognised argument, not just the ones starting with `-`. This
    // only looked at flags, so `failproofaid typo` fell through to `Run`: it
    // took the singleton lock, bound the socket and blocked forever, while
    // USAGE two screens up promises "Takes no positional arguments". A typo in
    // a unit file or a shell wrapper therefore started a daemon instead of
    // failing, and the operator's next real invocation lost the lock race
    // against it.
    match args.get(1) {
        Some(bad) => Invocation::Unknown(bad.clone()),
        None => Invocation::Run,
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match parse_args(&args) {
        Invocation::Version => {
            println!("failproofaid {}", env!("CARGO_PKG_VERSION"));
            return;
        }
        Invocation::Help => {
            print!("{USAGE}");
            return;
        }
        Invocation::Unknown(bad) => {
            eprintln!("[failproofaid] unrecognised argument: {bad}");
            eprint!("{USAGE}");
            std::process::exit(2);
        }
        Invocation::Run => {}
    }

    if let Err(err) = run() {
        eprintln!("[failproofaid] {err}");
        std::process::exit(1);
    }
}

/// Install a log subscriber, or the collector's diagnostics go nowhere.
///
/// `tracing` drops every event when no subscriber is registered, silently. The
/// uploader reports "the server accepted the request but stored NONE of its
/// events" through it — the single most important signal that a transform is
/// systematically malformed — so without this that failure is invisible.
///
/// Writes to stderr, which is where the daemon's existing `eprintln!` output
/// already goes and what systemd/launchd capture. `RUST_LOG` overrides the
/// default level.
///
/// Also to `~/.failproofai/logs/daemon.log` (see `logfile.rs`). On macOS that
/// file then carries everything and stderr only WARN and above: launchd's
/// `failproofaid.err.log` is a file nothing rotates during uptime, and a copy
/// of every INFO line grew it without bound.
fn init_logging() {
    use tracing_subscriber::EnvFilter;
    use tracing_subscriber::fmt::writer::MakeWriterExt;
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let file = paths::failproofai_home().ok().and_then(|home| {
        logfile::RotatingFile::open(
            home.join("logs").join("daemon.log"),
            logfile::MAX_BYTES,
            logfile::KEEP,
        )
    });
    let builder = tracing_subscriber::fmt().with_env_filter(filter);
    // Only under launchd (which sets XPC_SERVICE_NAME): a hand-run daemon or a
    // test reading stderr keeps every line.
    #[cfg(target_os = "macos")]
    let stderr = std::io::stderr.with_max_level(
        if file.is_some() && std::env::var_os("XPC_SERVICE_NAME").is_some() {
            tracing::Level::WARN
        } else {
            tracing::Level::TRACE
        },
    );
    #[cfg(not(target_os = "macos"))]
    let stderr = std::io::stderr;
    // `logship::Capture` keeps a bounded in-memory copy for the upload that
    // happens only when something goes wrong (see logship.rs).
    let _ = match file {
        Some(file) => builder
            .with_writer(stderr.and(file).and(logship::Capture))
            .try_init(),
        None => builder.with_writer(stderr.and(logship::Capture)).try_init(),
    };
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let logs_dir = paths::failproofai_home().ok().map(|home| home.join("logs"));
    // Where the previous run's lines end, read before this run appends any.
    let prior_log_len = logs_dir
        .as_deref()
        .and_then(|dir| logship::log_len_before_start(&dir.join("daemon.log")));
    init_logging();
    refuse_foreign_layout()?;
    let lock_path = paths::lock_path()?;
    paths::ensure_run_dir()?;
    let _singleton = lock::acquire(&lock_path)?;
    // After the lock: the run marker belongs to the daemon that owns the machine.
    if let Some(dir) = logs_dir.as_deref().filter(|dir| dir.is_dir()) {
        logship::init(dir, prior_log_len);
    }
    // Only the instance holding the lock may rotate the log launchd gives the
    // running service: a second invocation copying and truncating it could
    // cut out lines the live daemon appended in between.
    // Off the startup path: copying a log that grew large must not delay the
    // socket bind, before which every hook call on the machine is denied.
    #[cfg(target_os = "macos")]
    if let Ok(home) = paths::failproofai_home() {
        let _ = std::thread::Builder::new()
            .name("fpai-log-bound".to_string())
            .spawn(move || {
                logfile::bound_inherited_log(
                    &home.join("logs").join("failproofaid.err.log"),
                    logfile::MAX_BYTES,
                    logfile::KEEP,
                )
            });
    }

    // The shutdown flag and its signal handler are installed BEFORE anything
    // long-running starts, so every lane below observes the same flag the socket
    // server does. One SIGTERM then stops all of them; a second signal path
    // would be one more thing to get wrong during shutdown.
    let shutdown = Arc::new(AtomicBool::new(false));
    install_signal_handler(shutdown.clone());

    // Telemetry first, and deliberately ahead of the worker: the warm-up below
    // is the earliest thing that reports, and a lane installed after it would
    // drop the very event that says whether the worker came up. `spawn` only
    // resolves the opt-out and installs an in-memory buffer — every request it
    // ever makes happens on its own thread, never here and never on the hook
    // path (see the module header; this daemon fails closed).
    let mut telemetry_lane = telemetry::spawn(shutdown.clone());
    let started_at = telemetry::record_started();

    let socket_path = paths::socket_path()?;
    let worker_socket_path = paths::worker_socket_path()?;
    let worker = Arc::new(worker::Worker::new(
        worker_socket_path,
        worker::WorkerCommand::from_env(),
    ));
    // Pre-warm off the startup path: the socket must be accepting
    // connections promptly (a service manager / health check shouldn't wait
    // on a Node cold start), but a request that arrives before warm-up
    // finishes still gets a correct, just slightly slower, answer — `call()`
    // -> `ensure_started()` shares the same lock and simply waits for
    // whichever spawn (this one or its own) is already in flight.
    // The handle is KEPT. Discarding it left the warm-up thread holding its own
    // `Arc<Worker>` with nobody to join it: a SIGTERM arriving while it was
    // still inside `ensure_started()` (a cold start is hundreds of
    // milliseconds; the accept loop returns in tens) meant `run()` dropped its
    // reference, the refcount stayed above zero, `Worker::drop` never ran, and
    // the process exited leaving the worker orphaned. See `Worker::shutdown`.
    let warm_handle = {
        let warm_worker = worker.clone();
        std::thread::spawn(move || warm_worker.warm())
    };

    // Cloud policy integrity is a maintenance-lane responsibility, never a
    // hook-path operation. The monitor is useful before cloud transport lands:
    // it keeps the active deployment and content-addressed artifact cache in
    // agreement and reports when both verified copies have been lost.
    let cloud_policy_store = cloud_policies::PolicyStore::new(paths::cloud_managed_policy_dir()?);
    // One lane, resolving enrolment per tick rather than once at startup.
    // `failproofai config --connect` writes its credential file without root,
    // and this is a SYSTEM unit — so noticing it only on restart would put
    // `sudo systemctl restart` back into a flow built to avoid it. The lane
    // also does integrity repair whether or not the machine is enrolled.
    let cloud_monitor = cloud_client::spawn_maintenance(
        cloud_policy_store,
        shutdown.clone(),
        cloud_client::poll_interval_from_env(),
        cloud_policy_reconcile_interval(),
    );

    // Log/hook collection. Runs on its own thread with its own Tokio runtime
    // so it can never share fate with the accept loop — this daemon fails
    // closed, so a collector fault would otherwise deny every tool call on the
    // machine (see fpai_collect::supervisor). It observes the same `shutdown`
    // flag the server and the cloud monitor do, so one SIGTERM stops all three.
    //
    // INERT until ingest is configured. But the config is not necessarily
    // ready at startup: `failproofai config` installs the daemon and THEN
    // connects, so the very first daemon start usually sees no ingest yet. A
    // manager thread waits for the config to become enabled and starts the
    // collector once it is — the collector's analogue of the cloud lane
    // re-resolving enrolment per tick, so enabling collection takes effect
    // within one interval with no restart and no root (see
    // `spawn_collector_manager`). The manager owns the collector's lifecycle,
    // including draining it on shutdown.
    let mut collector_mgr = spawn_collector_manager(shutdown.clone());

    // The scheduled local audit. Another lane on the same pattern — its own
    // thread, the same shutdown flag, every error swallowed — but it never
    // evaluates anything in-process: it spawns `failproofai audit --scheduled`
    // as a separate short-lived process, because a ~104-second scan on the warm
    // worker's single serialized chain would exceed worker.rs's 30s cap and turn
    // into a DENY on every tool call across all 12 CLIs (see audit_lane's header).
    //
    // Started unconditionally although the feature is OFF by default: like the
    // collector manager and the cloud lane, it re-reads config.toml every tick,
    // so switching it on with `failproofai config` — which writes that file
    // WITHOUT root, against a system unit — takes effect without a restart.
    let mut audit_lane = audit_lane::spawn(shutdown.clone());

    // Self Reports: the `report` tool's MCP server on 127.0.0.1. Its own
    // thread and runtime rather than a collector task, because the collector
    // runs only with an ingest credential and an OSS machine needs this too.
    // Always listening; `tools/list` is empty while Self Reports is off. On by
    // default: a missing `self-report.json` reads as on unless this machine is
    // Cloud enrolled, and the server asks the same enrolment check the policy
    // poll uses. A busy port logs a warning and the daemon carries on.
    fpai_collect::self_report::set_enrolment_check(std::sync::Arc::new(
        cloud_client::self_report_enrolled,
    ));
    let (self_report_listening, self_report_ready) = std::sync::mpsc::channel();
    let mut self_report_mcp = paths::failproofai_home().ok().and_then(|home| {
        fpai_collect::self_report::spawn(
            home,
            self_report::port(),
            shutdown.clone(),
            self_report_listening,
        )
    });

    // Handled rather than `?`-ed, because a bare `?` here returns past every
    // join below — including the telemetry flush — so a daemon that cannot bind
    // its socket would buffer `daemon_started` and then take it to the grave.
    // That is the single most interesting failure this daemon has: on a
    // `daemonConfigured` machine it is every tool call across all 12 CLIs denied
    // against a socket nothing is listening on, in a `Restart=on-failure` loop,
    // and it is precisely the case nobody can see from outside the machine.
    // (Every other `?` between the lane starting and here can only fail when
    // HOME is unset, in which case the lane has already stopped and buffered
    // nothing.)
    let srv = match server::Server::bind(&socket_path, worker.clone()) {
        Ok(srv) => srv,
        Err(err) => {
            shutdown.store(true, Ordering::Relaxed);
            join_lane(&mut telemetry_lane);
            telemetry::record_stopped("bind_failed", started_at);
            telemetry::shutdown_flush();
            return Err(err.into());
        }
    };
    tracing::info!("listening on {}", socket_path.display());
    // Self Reports: once the MCP server is listening and this socket is bound,
    // re-run the agent sync so agents registered over stdio while the daemon
    // was down move to its HTTP server (the sync's live check pings this
    // socket and the MCP port). Only when Self Reports is on.
    self_report::spawn_startup_sync(self_report_ready, shutdown.clone());

    let run_result = srv.run_until(shutdown);

    // Stop the worker explicitly, then join the thread that may have been
    // starting it. In this order: the flag `shutdown()` sets is checked under
    // the same lock `ensure_started` takes, so a warm-up that had not yet
    // spawned now refuses and returns promptly, and one that had already
    // spawned has just had its process group killed. The reverse order would
    // let a mid-spawn warm-up install a fresh worker after the kill.
    worker.shutdown();
    let _ = warm_handle.join();

    // Join the manager, which drains the collector within its flush budget
    // before returning. Done before `?` so a server error still gives the
    // collector a chance to flush instead of dropping buffered events.
    join_lane(&mut collector_mgr);
    let _ = cloud_monitor.join();
    // Returns promptly even mid-scan: the lane watches the same flag while it
    // waits on its child and kills the process group rather than waiting the
    // scan out, so a `systemctl stop` is never held up by an audit.
    join_lane(&mut audit_lane);
    join_lane(&mut self_report_mcp);

    // Joined BEFORE the stop event is recorded, so nothing contends with the
    // final send. `run_result` is what distinguishes the two ways this daemon
    // ends: a signal (the ordinary stop, and every upgrade) from a socket server
    // that gave up, which on a fail-closed machine is every tool call denied
    // until systemd restarts it.
    join_lane(&mut telemetry_lane);
    telemetry::record_stopped(
        if run_result.is_ok() {
            "signal"
        } else {
            "server_error"
        },
        started_at,
    );
    telemetry::shutdown_flush();

    // A signal is a clean stop; a server error leaves the marker, so the next
    // start reports this run's last lines (logship.rs).
    if run_result.is_ok()
        && let Some(dir) = logs_dir.as_deref()
    {
        logship::mark_clean_shutdown(dir);
    }
    run_result?;
    Ok(())
}

/// Refuse to run against a home written by a layout this binary does not speak.
///
/// Every path in `paths.rs` is correct for exactly one layout, and this binary
/// never read the marker that says which one is on disk — so a daemon whose
/// version had drifted from the CLI's happily read and wrote LAYOUT-3 paths in a
/// layout-4 home. That is the failure `fp-home.ts` was created to end: the daemon
/// writes where nothing reads, silently, because an absent directory is
/// indistinguishable from an idle one. The skew is ordinary rather than exotic —
/// `npm i -g` replaces the CLI while the binary under
/// `~/.failproofai/bin/failproofaid-<version>` stays exactly where it was, which
/// is why `daemonVersionSkew()` exists on the CLI side at all.
///
/// Refusing is the fail-closed-consistent answer and it mirrors what the CLI
/// already does for a `future` layout: stop, name the version, and say what fixes
/// it. A machine that fails closed then denies tool calls until the daemon is
/// updated — loud, immediate, and pointing at the remedy — which is the outcome
/// this codebase picks every other time it has this choice.
///
/// An ABSENT marker starts normally. A fresh home has none until the first CLI
/// command stamps one, and refusing there would break the install itself.
fn refuse_foreign_layout() -> Result<(), Box<dyn std::error::Error>> {
    let home = paths::failproofai_home()?;
    let Some(found) = paths::read_layout(&home) else {
        return Ok(());
    };
    if found == paths::LAYOUT_VERSION {
        return Ok(());
    }
    // Both directions refuse, and the message differs because the remedy does.
    // An OLDER home is one the CLI is about to migrate; a NEWER one means this
    // binary is the stale half.
    let remedy = if found < paths::LAYOUT_VERSION {
        "run any `failproofai` command to migrate it, then restart this service"
    } else {
        "run `failproofai update` to bring this daemon up to the CLI's version"
    };
    Err(io::Error::other(format!(
        "{} was written by layout {found}, and this failproofaid speaks layout {}. \
         Refusing to start rather than read and write paths that moved — {remedy}.",
        home.display(),
        paths::LAYOUT_VERSION,
    ))
    .into())
}

/// The collector tasks to supervise for this process.
///
/// Returns an empty list — and therefore starts no thread and no runtime —
/// unless an ingest credential is configured AND at least one stream is
/// enabled. That is the normal state, so an install that has not opted in
/// pays nothing for this code path existing.
///
/// A configuration error is logged and treated as "off" rather than being
/// propagated: collection failing to start must never stop the daemon from
/// serving the socket, because the CLI fails closed and a daemon that refused
/// to boot over a malformed `ingest.json` would deny every tool call on the
/// machine. The error is loud so it is fixable, not silent.
/// Own the collector's lifecycle on a dedicated thread.
///
/// The collector config is not necessarily complete when the daemon starts:
/// `failproofai config` installs the service, so the daemon comes up, and only
/// THEN runs the connect step that writes `ingest.json` and the collector
/// block. Resolving the config once at startup therefore left a freshly-set-up
/// machine shipping nothing until the next manual restart — the exact confusion
/// a user hit while testing.
///
/// This mirrors what the cloud-policy lane already does: it re-resolves its
/// config every tick precisely so `--connect` needs no root (restarting a
/// system unit does). The collector follows the same rule — it waits for the
/// config to become enabled, then starts once. Enabling collection thus takes
/// effect within one poll interval, no restart, no sudo.
///
/// It also CYCLES the collector whenever that config changes, which is the
/// difference between a setting being written and a setting taking effect.
///
/// The collector resolves its ingest credential once, when it starts, and the
/// uploader caches the bearer key at construction. So rotating a key used to
/// leave the file correct and the process wrong: `--connect` verified the NEW
/// key and reported success, the service stayed healthy, the file held a key
/// that worked when curled — and every batch 401'd and parked. Observed live, a
/// key revoked at 13:05:37 and replaced 37 seconds later was still producing
/// 401s twenty minutes on, with 26 parked batches and a CLI saying "connected".
/// The only symptom was data that never arrived.
///
/// Doing it HERE rather than in the CLI is what makes it unconditional.
/// `config.toml` says "Safe to edit by hand" and means it; a fleet tool, an
/// editor or a `sed` are all legitimate ways to change this file, and none of
/// them run our code. A daemon that only learns about changes its own CLI made
/// is not reloading configuration, it is being told.
///
/// The CYCLE is the collector, not the daemon. A daemon restart is a window in
/// which a `daemonConfigured` machine denies every tool call, and nothing about
/// re-reading a credential justifies that. Cycling the collector leaves the
/// enforcement socket serving throughout.
fn spawn_collector_manager(
    daemon_shutdown: Arc<AtomicBool>,
) -> Option<std::thread::JoinHandle<()>> {
    let interval = collector_config_poll_interval();
    std::thread::Builder::new()
        .name("fpai-collect-mgr".to_string())
        .spawn(move || {
        // Held OUTSIDE the supervised body, like the cloud lane's state: a
        // panic unwinds the body, not these, so a restart still owns the
        // deployments the last run started and stops them before anything new
        // runs over the same queues and cursors. Dropped by the unwind, a
        // handle mid-upload outlived its flush budget, detached, and kept
        // running beside its replacement.
        let mut collector_slot: Option<fpai_collect::CollectorHandle> = None;
        let mut draining_slot: Option<fpai_collect::CollectorHandle> = None;
        supervised("the collector manager", &daemon_shutdown, || {
            let collector = &mut collector_slot;
            let draining = &mut draining_slot;
            let stop_budget = collector_stop_budget();
            // What a run before a panic left running. Waited for, however long
            // its in-flight upload takes: nothing starts beside it.
            if !stop_inherited_collectors(collector, draining, stop_budget, &daemon_shutdown) {
                return;
            }
            // Wait until collection is enabled. A cheap config read each tick,
            // not the full task build, so an incomplete config waits quietly
            // rather than logging on every interval.
            loop {
                if daemon_shutdown.load(Ordering::Relaxed) {
                    return;
                }
                if collector_is_enabled() {
                    break;
                }
                let deadline = std::time::Instant::now() + interval;
                while std::time::Instant::now() < deadline {
                    if daemon_shutdown.load(Ordering::Relaxed) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
            }

            // A request already on disk is applied BEFORE the first deployment
            // starts, not on the first tick after it. A reconnect is exactly when
            // `failproofai config` leaves an `added` request for the agents it
            // re-added, and a collector started first would resume their stale
            // cursors for a whole tick — shipping what was written while they were
            // not traced, which is what the request exists to prevent. A `user`
            // request left for a stopped daemon is honoured here too.
            while !prepare_collector_boundary() {
                if daemon_shutdown.load(Ordering::Relaxed) { return; }
                std::thread::sleep(Duration::from_millis(200));
            }
            if let Some(request) = take_backfill_request() {
                apply_backfill(request);
            }

            // Enabled — build and start. `collector_tasks()` logs "collector
            // enabled" once; `spawn_supervised` returns None only if the config
            // flipped back to disabled between the check and the build, or the
            // runtime failed to start.
            let mut running_cfg = current_collector_config();
            let Some(first) =
                fpai_collect::spawn_supervised(collector_tasks(running_cfg.clone()), daemon_shutdown.clone())
            else {
                return;
            };

            // Publish the counters the collector already keeps for its health
            // record, so the telemetry lane can POLL them. A pull, not a push:
            // no telemetry code enters `fpai-collect`, and a task quietly
            // restarting in a loop stops being invisible from outside the
            // machine.
            telemetry::set_collector_metrics(first.metrics());
            // `Option` because `join_with_flush` CONSUMES the handle: the loop
            // has to be able to give a deployment away and hold nothing until it
            // has a replacement.
            *collector = Some(first);
            // The config this deployment was built from. Comparing the whole
            // `CollectorConfig` rather than just the credential is deliberate:
            // it also covers a stream being switched off, a verbosity change and
            // a redaction change, all of which are baked into the tasks at build
            // time and none of which took effect before.

            // A deployment asked to stop that has not finished yet (it can be
            // mid-upload of a large backfill). Held, never abandoned: nothing
            // new starts over its queues, and no cursor is rewound under it,
            // until it has stopped. Giving up here used to end this thread and
            // with it all collection until the daemon restarted.
            // A backfill request already taken off disk while a deployment was
            // still draining. Applied once it has stopped, never dropped.
            let mut pending_backfill: Option<backfill::Request> = None;

            loop {
                if daemon_shutdown.load(Ordering::Relaxed) {
                    break;
                }
                let deadline = std::time::Instant::now() + interval;
                while std::time::Instant::now() < deadline {
                    if daemon_shutdown.load(Ordering::Relaxed) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
                if daemon_shutdown.load(Ordering::Relaxed) {
                    break;
                }

                if let Some(old) = draining.take() {
                    match old.stop_within(Duration::from_millis(200)) {
                        Ok(()) => tracing::info!("previous collector stopped; starting its replacement"),
                        Err(still) => {
                            *draining = Some(still);
                            continue;
                        }
                    }
                }

                // A backfill rewinds cursors, which the RUNNING collector holds
                // in memory and would write straight back over. So it is
                // handled here, where the collector can be stopped first — and
                // it deliberately runs before the config compare, so a backfill
                // and a config change arriving together produce one cycle
                // rather than two.
                if let Some(request) = pending_backfill.take().or_else(take_backfill_request) {
                    if let Some(running) = collector.take()
                        && let Err(still) = running.stop_within(stop_budget)
                    {
                        tracing::warn!("previous collector is still draining; the new one starts once it stops");
                        *draining = Some(still);
                        pending_backfill = Some(request);
                        continue;
                    }
                    if !prepare_collector_boundary() {
                        pending_backfill = Some(request);
                        continue;
                    }
                    apply_backfill(request);
                    // Read BEFORE the build, and recorded as what is running. A
                    // read after the spawn records an edit that landed in between
                    // as already running, so it is never applied: `failproofai
                    // config` writes its `added` request and then the selection
                    // that ticks those agents, and the agents stayed off until
                    // some unrelated edit. An edit landing between this read and
                    // the build only costs one extra cycle on the next tick.
                    let built_from = current_collector_config();
                    match fpai_collect::spawn_supervised(collector_tasks(built_from.clone()), daemon_shutdown.clone())
                    {
                        Some(next_collector) => {
                            telemetry::set_collector_metrics(next_collector.metrics());
                            *collector = Some(next_collector);
                        }
                        None => tracing::warn!(
                            "backfill rewound cursors but the collector could not be restarted"
                        ),
                    }
                    running_cfg = built_from;
                    continue;
                }

                let next = current_collector_config();

                // Cheap by comparison with a backfill: nothing is rewound and
                // the collector keeps running. Just tell the sweeper to stop
                // waiting out its interval. Only a collector built from the
                // config on disk may honour it: a key rotation writes the new
                // credential and then asks for a flush of the batches the old
                // key had refused. Flushed by the OLD deployment they 401 again
                // and are re-parked as definitive. Otherwise the request stays
                // on disk for the replacement's first tick.
                if flush_may_run(next.as_ref(), running_cfg.as_ref(), collector.is_some())
                    && take_flush_request()
                {
                    flush_flag().store(true, Ordering::SeqCst);
                    tracing::info!("flush requested; delivering spooled batches now");
                }

                // `None` means unreadable, not "disabled". A half-written file
                // caught mid-save would otherwise tear down a healthy collector
                // and, on the next tick, build a new one from the same bytes.
                // Waiting costs one interval and is always recoverable.
                let Some(next_cfg) = next else {
                    continue;
                };
                if collector.is_some() && running_cfg.as_ref() == Some(&next_cfg) {
                    continue;
                }

                // Drain what the old deployment already spooled BEFORE starting
                // the new one. Two collectors sharing a spool directory would
                // both claim the same batch files.
                tracing::info!("collector configuration changed; cycling the collector");
                if let Some(running) = collector.take()
                    && let Err(still) = running.stop_within(stop_budget)
                {
                    // Next ticks keep waiting for it; once it stops, the
                    // compare above sees no collector and starts this config.
                    tracing::warn!("previous collector is still draining; the new one starts once it stops");
                    *draining = Some(still);
                    continue;
                }

                if !next_cfg.is_enabled() {
                    // Disconnected. Nothing to run, but keep watching: a later
                    // `--connect` must start collecting again without a restart,
                    // which is the whole point of this loop.
                    tracing::info!("collector is no longer enabled; stopping until it is");
                    loop {
                        if daemon_shutdown.load(Ordering::Relaxed) {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(200));
                        if collector_is_enabled() {
                            break;
                        }
                    }
                    // Control falls through to the spawn below. `next_cfg` is
                    // refreshed to whatever re-enabled collection, because THAT
                    // is what the new deployment will be built from.
                }
                // Apply a pending request before anything runs, on both paths.
                // Re-enabled is a first start, for the reason given above the
                // manager's first spawn. Still enabled, a request can land after
                // this tick's take: `failproofai config` writes its `added`
                // request a few ms before the selection that brought us here,
                // and without this the re-added agent would resume its stale
                // cursors for one tick before the next one rewound them.
                if let Some(request) = take_backfill_request() {
                    apply_backfill(request);
                }
                let next_cfg = current_collector_config().unwrap_or(next_cfg);
                if !prepare_collector_boundary() { continue; }

                let Some(next_collector) =
                    fpai_collect::spawn_supervised(collector_tasks(Some(next_cfg.clone())), daemon_shutdown.clone())
                else {
                    // Nothing to supervise for this config. Keep the loop alive
                    // so the next edit is still seen; returning here would make
                    // one bad config permanent until the next daemon restart.
                    running_cfg = Some(next_cfg);
                    continue;
                };
                // Replaces the previous deployment's counters. The registry is a
                // RwLock rather than a OnceLock for exactly this — a set-once
                // slot left telemetry polling a collector that had been joined,
                // reporting a dead deployment's totals as current.
                telemetry::set_collector_metrics(next_collector.metrics());
                *collector = Some(next_collector);
                // What was BUILT FROM, not a fresh read. Re-reading here loses
                // any edit that landed between the spawn and this line: it would
                // be recorded as the running config and therefore never seen as
                // a change again. Caught by the repeat-rotation test, which
                // rotates twice in quick succession and saw only the first.
                running_cfg = Some(next_cfg);
            }

            if let Some(running) = collector.take() {
                running.join_with_flush(fpai_collect::DEFAULT_FLUSH_BUDGET);
            }
            if let Some(old) = draining.take() {
                old.join_with_flush(fpai_collect::DEFAULT_FLUSH_BUDGET);
            }
        });
        // Shut down while waiting on an inherited deployment: give it the same
        // flush budget the normal exit path gives a running one.
        for handle in [collector_slot.take(), draining_slot.take()].into_iter().flatten() {
            handle.join_with_flush(fpai_collect::DEFAULT_FLUSH_BUDGET);
        }
        })
        .inspect_err(|err| {
            tracing::warn!("could not start the collector manager: {err}; nothing is collected this run");
        })
        .ok()
}

/// Stop the deployments a collector-manager run left behind when it panicked,
/// and wait until they HAVE stopped: a replacement started beside one that is
/// still uploading would claim the same spooled batches and rewrite the same
/// cursors. `false` when shutdown came first; the handle stays in `draining`
/// for the exit path to flush.
fn stop_inherited_collectors(
    collector: &mut Option<fpai_collect::CollectorHandle>,
    draining: &mut Option<fpai_collect::CollectorHandle>,
    budget: Duration,
    shutdown: &AtomicBool,
) -> bool {
    while let Some(old) = collector.take().or_else(|| draining.take()) {
        match old.stop_within(budget) {
            Ok(()) => tracing::info!("the collector a restarted manager inherited has stopped"),
            Err(still) => {
                *draining = Some(still);
                if shutdown.load(Ordering::Relaxed) {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(200));
            }
        }
    }
    true
}

/// Run a long-lived lane's body until it returns, starting it again after a
/// panic.
///
/// A panic on a plain thread ends that thread and nothing else: the daemon kept
/// answering hooks while collection or cloud policy sync had silently stopped,
/// and nothing short of a daemon restart brought it back. The panic message
/// itself is still printed by the default hook.
pub(crate) fn supervised(name: &str, shutdown: &AtomicBool, body: impl FnMut()) {
    supervised_with_backoff(name, shutdown, Duration::from_secs(5), body);
}

fn supervised_with_backoff(
    name: &str,
    shutdown: &AtomicBool,
    backoff: Duration,
    mut body: impl FnMut(),
) {
    loop {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(&mut body)) {
            Ok(()) => return,
            Err(_) => {
                // Not `eprintln!`, which panics when stderr cannot be written,
                // outside the catch: that ended the very loop meant to survive.
                tracing::error!(
                    "{name} panicked; starting it again in {}s",
                    backoff.as_secs()
                );
                let deadline = std::time::Instant::now() + backoff;
                while std::time::Instant::now() < deadline {
                    if shutdown.load(Ordering::Relaxed) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(20).min(backoff));
                }
                // A shutdown during the last sleep must not start the lane again.
                if shutdown.load(Ordering::Relaxed) {
                    return;
                }
            }
        }
    }
}

/// Join a lane that may never have started.
///
/// Every lane is optional by construction: when the OS refuses a thread the
/// daemon runs WITHOUT that feature rather than not at all, because this daemon
/// fails closed and a process that will not start denies every tool call on the
/// machine. Taking the handle also makes a second join a no-op, which the
/// telemetry lane needs — the bind-failure path and the normal path both join
/// it, and only one of them ever runs.
fn join_lane(handle: &mut Option<std::thread::JoinHandle<()>>) {
    if let Some(h) = handle.take() {
        let _ = h.join();
    }
}

/// Set by the maintenance tick when a `failproofai flush` request lands, and
/// swapped back to false by the spool sweeper when it has done the pass.
///
/// A flag rather than a channel because the sweeper is rebuilt whenever the
/// collector cycles (a config change, a backfill) and a channel receiver would
/// go with it — dropping a request that had already been taken off disk.
static FLUSH_NOW: std::sync::OnceLock<Arc<std::sync::atomic::AtomicBool>> =
    std::sync::OnceLock::new();

fn flush_flag() -> Arc<std::sync::atomic::AtomicBool> {
    FLUSH_NOW
        .get_or_init(|| Arc::new(std::sync::atomic::AtomicBool::new(false)))
        .clone()
}

/// Whether the running collector may serve a flush request: it is running and
/// was built from exactly the config now on disk. `None` (unreadable, likely
/// mid-save) defers too — it may be the very credential change the flush is
/// meant to follow.
fn flush_may_run(
    on_disk: Option<&fpai_collect::CollectorConfig>,
    running: Option<&fpai_collect::CollectorConfig>,
    has_collector: bool,
) -> bool {
    has_collector && on_disk.is_some() && on_disk == running
}

/// True when a flush was requested. Removed before acting, like the backfill
/// request, so a panic mid-pass cannot re-trigger it forever.
fn take_flush_request() -> bool {
    let Ok(path) = paths::flush_request_path() else {
        return false;
    };
    if !path.exists() {
        return false;
    }
    let _ = std::fs::remove_file(&path);
    true
}

/// A pending backfill request, if one is on disk and still actionable.
///
/// The file is removed whatever it holds — see `backfill::take` — and an `added`
/// request older than `backfill::ADDED_REQUEST_MAX_AGE` is dropped with a
/// journal line rather than replayed.
fn take_backfill_request() -> Option<backfill::Request> {
    let path = paths::backfill_request_path().ok()?;
    backfill::take(&path, std::time::SystemTime::now())
}

/// Carry out a backfill request: rewind the cursors it reaches and set the
/// first-sight window of the agents it names.
///
/// Must be called with NO collector running. The running collector holds its
/// cursors in memory and would write them straight back over the rewind.
///
/// Both halves are needed. Rewinding alone is not enough: a forgotten cursor's
/// file is a first discovery again, and a file older than the window is refused
/// without a cursor — so a backfill that asked for 30 days and quietly delivered
/// 7 would be worse than none, because the gap it leaves is invisible.
fn apply_backfill(request: backfill::Request) {
    let now = std::time::SystemTime::now();
    let cfg = current_collector_config();
    if cfg.is_none() && request.agents.is_none() {
        // Mid-save, almost always. The request names no agents, so it means
        // "the selected ones", and the selection is in the file that just failed
        // to read: apply it as a daemon from before the selection would have.
        tracing::warn!(
            "config.json could not be read; applying the backfill request to every agent"
        );
    }
    let selection = cfg.as_ref().map(|c| c.agents.clone()).unwrap_or_default();
    let scope = backfill::scope(&request, &selection);
    if !scope.unknown.is_empty() {
        tracing::warn!(
            names = %scope.unknown.join(", "),
            known = %agents::known_agents().join(", "),
            "the backfill request names agents with no collector source; ignoring them"
        );
    }
    let hermes_extras = cfg
        .as_ref()
        .map(|c| hermes_extra_labels(&c.settings))
        .unwrap_or_default();
    let boundary = cfg
        .as_ref()
        .and_then(|c| c.boundary.as_ref())
        .map(|b| std::time::UNIX_EPOCH + Duration::from_millis(b.since));
    let kind = match (request.kind, boundary) {
        (backfill::Kind::User { since }, Some(boundary)) => backfill::Kind::User {
            since: since.max(boundary),
        },
        (kind, _) => kind,
    };
    let rewound = match paths::cursors_dir() {
        Ok(root) => backfill::rewind_with_boundary(&root, kind, &scope, &hermes_extras, boundary),
        Err(_) => backfill::Rewound::default(),
    };
    let window_days = backfill::record_window(kind, &scope.agents, now);
    tracing::info!(
        kind = request.kind.label(),
        agents = %scope.agents.join(","),
        cursors_forgotten = rewound.cursors,
        stores_rewound = rewound.stores,
        window_days,
        "backfill requested; re-reading those sessions from the start"
    );
}

/// The collector's current on-disk configuration, or `None` when it cannot be
/// read.
///
/// `None` is deliberately NOT "disabled": an unreadable file is usually one
/// caught mid-save, and treating that as a configuration change would tear down
/// a healthy collector and rebuild it from the same bytes a tick later.
fn current_collector_config() -> Option<fpai_collect::CollectorConfig> {
    let home = paths::failproofai_home().ok()?;
    let mut cfg = fpai_collect::config::load(&home).ok()?;
    cfg.discovered_extra_paths = discovered_extra_paths(&home);
    Some(cfg)
}

/// Claude Code profiles with our hooks installed, as labelled extra paths.
///
/// The daemon is started by systemd/launchd and never sees the terminal's
/// `CLAUDE_CONFIG_DIR`, and one variable can only name one profile. The agent
/// roster already tracks every profile whose hooks are installed, so the
/// collector reads that (plus the conventional `~/.claude-<name>` siblings)
/// and adds each profile's `projects` folder beside the default root.
fn discovered_extra_paths(
    failproofai_home: &std::path::Path,
) -> BTreeMap<String, Vec<fpai_collect::ExtraPath>> {
    let mut out = BTreeMap::new();
    let Some(os_home) = std::env::var_os("HOME").map(std::path::PathBuf::from) else {
        return out;
    };
    let roster = failproofai_home.join("agents").join("roster.json");
    let profiles = agent_roster::hooked_claude_profiles(&os_home, &roster);
    if profiles.is_empty() {
        return out;
    }
    out.insert(
        "claude".to_string(),
        profiles
            .into_iter()
            .map(|profile| fpai_collect::ExtraPath {
                label: profile.label,
                path: profile.projects_dir,
            })
            .collect(),
    );
    out
}

/// Called only with no collector running. Failure keeps delivery off: starting
/// under a new key with an unquarantined queue is not a recoverable shortcut.
fn prepare_collector_boundary() -> bool {
    let Some(cfg) = current_collector_config() else {
        return false;
    };
    match fpai_collect::org_boundary::prepare(&cfg) {
        Ok(count) => {
            if count > 0 {
                tracing::info!(
                    batches = count,
                    "retained previous-org batches outside delivery"
                );
            }
            true
        }
        Err(err) => {
            tracing::error!(%err, "collector disabled until previous-org queues can be isolated");
            false
        }
    }
}

/// Cheap "should the collector be running?" check — reads the two small config
/// files. Any error resolves to `false`; the full `collector_tasks()` build
/// logs the reason when it acts on an enabled config.
fn collector_is_enabled() -> bool {
    let Ok(home) = paths::failproofai_home() else {
        return false;
    };
    fpai_collect::config::load(&home)
        .map(|cfg| cfg.is_enabled())
        .unwrap_or(false)
}

/// How often to re-check whether the collector config has become enabled.
/// Short by default — it is two small JSON reads — so enabling collection after
/// a fresh setup is prompt. `FAILPROOFAI_COLLECTOR_CONFIG_POLL_MS` overrides it.
/// How long one tick waits for a stopping collector before it holds the handle
/// and checks again on later ticks. `FAILPROOFAI_COLLECTOR_STOP_BUDGET_MS`
/// exists so tests can make an ordinary collector "slow to stop".
fn collector_stop_budget() -> Duration {
    std::env::var("FAILPROOFAI_COLLECTOR_STOP_BUDGET_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(Duration::from_millis)
        .unwrap_or(fpai_collect::DEFAULT_FLUSH_BUDGET)
}

fn collector_config_poll_interval() -> Duration {
    const DEFAULT_MS: u64 = 5_000;
    const MINIMUM_MS: u64 = 500;
    let ms = std::env::var("FAILPROOFAI_COLLECTOR_CONFIG_POLL_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(DEFAULT_MS);
    Duration::from_millis(ms.max(MINIMUM_MS))
}

/// Harness keys accepted under `[collector.sources.<key>]` in `config.toml`.
///
/// Twelve keys for thirteen sources: `claude` covers both the main and the
/// subagent format, which share a root. Anything else configured is reported at
/// startup rather than ignored — a typo'd table parses cleanly, captures
/// nothing, and is mentioned nowhere else in the pipeline.
///
/// Kept beside the registrations below rather than derived from them because
/// `claude-subagent` is a source and not a harness, so the two lists are
/// genuinely different and deriving one from the other would reintroduce the
/// key nobody should configure.
const HARNESS_KEYS: &[&str] = &[
    "claude",
    "codex",
    "copilot",
    "openclaw",
    "pi",
    "factory",
    "antigravity",
    "cursor",
    "goose",
    "opencode",
    "devin",
    "hermes",
];

/// What `agents.selected` and the backfill windows say about one SOURCE.
///
/// Both answers go through `agents::SOURCES`, the table the backfill rewind also
/// reads, so the collector and the rewind cannot disagree about whose a source is.
struct SourceGate<'a> {
    selection: &'a fpai_collect::AgentSelection,
    /// A copy taken when this deployment is built; see `backfill::Windows`.
    windows: backfill::Windows,
}

impl SourceGate<'_> {
    /// Whether the source's tasks start in this deployment.
    fn traced(&self, source: &str) -> bool {
        match agents::owner_of(source) {
            Some(agents::Owner::Agent(agent)) => self.selection.traces(agent),
            Some(agents::Owner::Shared) => true,
            // Unreachable for anything registered here — a test asserts every
            // task has a row in the table — but should one slip through, a
            // selection must not widen to a source it cannot place.
            None => !self.selection.is_selective(),
        }
    }

    /// The first-sight window of the source's agent.
    fn since_days(&self, source: &str) -> Option<u64> {
        Some(match agents::owner_of(source) {
            Some(agents::Owner::Agent(agent)) => self.windows.days_for(agent),
            _ => backfill::DEFAULT_WINDOW_DAYS,
        })
    }
}

/// The journal line for an `agents` value that selects nothing it should, if any.
///
/// At most one: an unusable value has no names to be unknown.
fn selection_warning(selection: &fpai_collect::AgentSelection) -> Option<String> {
    let known = agents::known_agents();
    if selection.unusable {
        return Some(format!(
            "[failproofaid] config.json's \"agents\" value cannot be read (agents.selected must \
             be a list of agent ids), so it is ignored and every agent is collected. Known: {}",
            known.join(", ")
        ));
    }
    let unknown = selection.unknown(&known);
    if unknown.is_empty() {
        return None;
    }
    let (verb, pronoun) = if unknown.len() == 1 {
        ("has", "it")
    } else {
        ("have", "them")
    };
    Some(format!(
        "[failproofaid] agents.selected names {}, which {verb} no collector source; nothing is \
         collected for {pronoun}. Known: {}",
        unknown.join(", "),
        known.join(", ")
    ))
}

/// One line naming what a selection collects, so an agent that stops arriving
/// after it was unticked is explained in the journal rather than merely absent.
fn selection_summary(selection: &fpai_collect::AgentSelection) -> Option<String> {
    if !selection.is_selective() {
        return None;
    }
    let (traced, untraced): (Vec<&str>, Vec<&str>) = agents::known_agents()
        .into_iter()
        .partition(|agent| selection.traces(agent));
    let traced = if traced.is_empty() {
        "no agent".to_string()
    } else {
        traced.join(", ")
    };
    let mut line = format!("[failproofaid] agents.selected: collecting sessions from {traced}");
    if !untraced.is_empty() {
        line.push_str(&format!("; not traced: {}", untraced.join(", ")));
    }
    Some(line)
}

/// The journal line for an untraced harness that still has extra capture paths
/// configured — paths `failproofai harness list` keeps listing, and that would
/// otherwise go quiet with no word anywhere.
fn idle_extra_paths_line(harness: &str, configured: usize) -> Option<String> {
    match configured {
        0 => None,
        1 => Some(format!(
            "[failproofaid] {harness} is not traced; its 1 extra capture path is idle"
        )),
        n => Some(format!(
            "[failproofaid] {harness} is not traced; its {n} extra capture paths are idle"
        )),
    }
}

fn collector_tasks(config: Option<fpai_collect::CollectorConfig>) -> Vec<fpai_collect::TaskSpec> {
    let home = match paths::failproofai_home() {
        Ok(home) => home,
        Err(err) => {
            tracing::warn!("collector disabled: {err}");
            return Vec::new();
        }
    };

    let cfg = match config {
        Some(cfg) => cfg,
        None => {
            tracing::warn!("collector disabled: unreadable configuration");
            return Vec::new();
        }
    };

    if !cfg.is_enabled() {
        return Vec::new();
    }

    // The customers `collector.sources.<harness>.customer` and
    // `.agent_customers` name, stamped by every writer this cycle builds. A
    // changed config cycles the collector, which re-installs them here.
    let customers = fpai_collect::customers::Customers::from_settings(&cfg.settings, HARNESS_KEYS);
    for line in customers.describe() {
        tracing::info!("{line}");
    }
    fpai_collect::customers::install(customers);

    // Use the exact configuration the tasks below are built from. A CLI edit
    // between the manager's prepare and this read must not pair a new key with
    // a queue the manager prepared for the previous boundary.
    if let Err(err) = fpai_collect::org_boundary::prepare(&cfg) {
        tracing::warn!("collector disabled: previous-org queues could not be isolated: {err}");
        return Vec::new();
    }

    // `is_enabled()` already established there is one.
    let Some(ingest) = cfg.ingest.clone() else {
        return Vec::new();
    };

    let uploader = match fpai_collect::Uploader::new(
        ingest.url.clone(),
        ingest.key.clone(),
        cfg.failed_dir.clone(),
    )
    .map(|u| {
        u.with_redact(cfg.settings.redact)
            .with_boundary(cfg.boundary.as_ref().map(|b| b.since))
            .with_machine_id(cfg.settings.machine_id.as_deref())
            .with_key_source(home.clone())
    }) {
        Ok(u) => std::sync::Arc::new(u),
        Err(err) => {
            tracing::warn!("collector disabled: {err}");
            return Vec::new();
        }
    };

    // Initialize the additive lane before announcing this deployment. TLS
    // client construction can be slow; doing it after the startup milestone
    // widens the config-snapshot race for a credential rotated at startup.
    let otlp_tasks = fpai_collect::otlp::tasks(home.clone(), ingest.clone(), &cfg.settings.otlp);

    tracing::info!(
        "collector enabled: sessions={} hooks={} ({:?}) -> {}",
        cfg.settings.sessions,
        cfg.settings.hooks,
        cfg.settings.hooks_verbosity,
        ingest.url,
    );

    // Said on every build, and OUTSIDE the `sessions` block: the selection also
    // scopes every backfill, so a misspelt id matters on a decisions-only
    // machine too, and each of these is otherwise mentioned nowhere.
    if let Some(line) = selection_warning(&cfg.agents) {
        tracing::warn!("{line}");
    }

    // One `Delivery` shared by both tasks, so they share an upload semaphore
    // and an in-flight set. Separate ones would let the watcher and a
    // concurrent sweep POST the same batch twice.
    // Grabbed before the uploader moves into `Delivery`. The counters live on
    // the `Uploader` itself so a supervised task restart never rewinds them.
    let upload_metrics = uploader.metrics();
    let delivery = std::sync::Arc::new(fpai_collect::Delivery::new(uploader));

    let watch_delivery = delivery.clone();
    let watch_dirs = cfg.spool_dirs.clone();
    let sweep_delivery = delivery;
    let sweep_dirs = cfg.spool_dirs.clone();
    let failed_dir = cfg.failed_dir.clone();

    let mut tasks = Vec::new();

    // Install the process health registry BEFORE any source starts, so no poll
    // reports into a registry that does not exist yet. The writer publishes it
    // on an interval and deletes it on clean shutdown — absence means "no
    // daemon", where a stale file makes a stopped daemon look like a running
    // one whose sources all went quiet.
    let health = std::sync::Arc::new(
        fpai_collect::Health::new().with_config_generation(cfg.settings.config_generation.clone()),
    );
    // Before `install`, so the first snapshot already carries delivery. The
    // source map alone cannot say whether anything is ARRIVING — a source's job
    // ends at the spool — and the SDK's batches have no source entry at all, so
    // a machine shipping only SDK events reported an empty, healthy-looking file
    // whether ingest was storing every event or discarding all of them.
    health.attach_delivery(upload_metrics);
    fpai_collect::health::install(health.clone());
    let health_for_watch = health.clone();
    let health_file = fpai_collect::health_path(&home);
    tasks.push(fpai_collect::TaskSpec::new("health", move |sd| {
        fpai_collect::health::writer_task(
            health.clone(),
            health_file.clone(),
            fpai_collect::health::WRITE_INTERVAL,
            sd,
        )
    }));

    let cursors_root = paths::cursors_dir().unwrap_or_else(|_| home.join("cursors"));

    // The OS user this daemon runs as — the profile half of the (machine_id,
    // user) identity. Resolved once and stamped onto every event by every source
    // below, so two profiles on one machine stay distinct in the fleet views.
    let os_user = current_os_user();
    // `collector.redact`, threaded to every source below. It parsed correctly
    // and reached nothing: no source carried the field, so every real
    // `SpoolWriter` kept the hardcoded `Redact::Minimal` and setting
    // `redact = "off"` had no observable effect at all.
    let redact = cfg.settings.redact;

    if cfg.settings.hooks {
        // Hook activity: one source covering every CLI failproofai is
        // installed in, because the store is CLI-agnostic — each row names its
        // own integration. Reads the same store the dashboard's activity tab
        // does, and never writes to it.
        // Layout 2: promoted out of cache/ (see paths.rs).
        let store_dir = paths::hook_activity_dir().unwrap_or_else(|_| home.join("hook-activity"));
        let state_dir = cursors_root.join("hooks");
        let spool_dir = cfg.own_spool_dir.clone();
        let verbosity = cfg.settings.hooks_verbosity;
        let environment = cfg.settings.environment.clone();
        let machine_id = cfg.settings.machine_id.clone();
        let hooks_user = os_user.clone();
        let hooks_redact = cfg.settings.redact;
        tasks.push(fpai_collect::TaskSpec::new("hook-activity", move |sd| {
            fpai_collect::sources::hooks::run(
                store_dir.clone(),
                state_dir.clone(),
                spool_dir.clone(),
                verbosity,
                environment.clone(),
                machine_id.clone(),
                hooks_user.clone(),
                hooks_redact,
                sd,
            )
        }));
        // Says so in daemon.log when hook data stops reaching Cloud while the
        // rest of the collector works (hook_watch.rs). Not when verbosity is
        // off: the source then produces nothing on purpose.
        let watch = cfg.settings.hooks_verbosity != fpai_collect::config::HooksVerbosity::Off;
        let watch_health = health_for_watch.clone();
        let watch_spool = cfg.own_spool_dir.clone();
        let watch_failed = cfg.failed_dir.clone();
        if watch {
            tasks.push(fpai_collect::TaskSpec::new("hook-watch", move |sd| {
                hook_watch::run(
                    watch_health.clone(),
                    watch_spool.clone(),
                    watch_failed.clone(),
                    sd,
                )
            }));
        }
    }

    if cfg.settings.sessions
        || cfg
            .settings
            .agents
            .values()
            .any(|a| a.sessions == Some(true))
    {
        // Session transcripts, gated on the `sessions` opt-in because — unlike
        // hook activity — these carry prompts, file contents and whatever was
        // pasted into a terminal.
        //
        // Every source is registered the same way regardless of which engine it
        // uses, so adding one is a row here plus its own module.
        let spool = cfg.own_spool_dir.clone();
        let env = cfg.settings.environment.clone();
        let machine = cfg.settings.machine_id.clone();
        let cursors = cursors_root.clone();

        // `~` in a configured path expands against this, not against whatever
        // HOME the service unit happened to inherit at spawn time — a
        // system-scope unit's environment carries essentially nothing (see
        // `resolveWorkerCommand` in daemon-service.ts for the same hazard).
        let home_dir = std::env::var_os("HOME").map(std::path::PathBuf::from);
        let settings = &cfg.settings;

        // A configured table naming no real source captures nothing and is
        // mentioned nowhere else in the pipeline, so say so once at startup.
        for unknown in settings.unknown_sources(HARNESS_KEYS) {
            tracing::warn!(
                "config.toml has [collector.sources.{unknown}], which is not a \
                 known harness; nothing will be captured from it. Known: {}",
                HARNESS_KEYS.join(", ")
            );
        }

        // `agents.selected`, resolved per SOURCE through the one table the
        // backfill rewind also reads, so `claude-subagent` follows `claude` and
        // `openclaw-sqlite` follows `openclaw` here exactly as it does there.
        let gate = SourceGate {
            selection: &cfg.agents,
            windows: backfill::current_windows(),
        };
        if let Some(line) = selection_summary(&cfg.agents) {
            tracing::info!("{line}");
        }
        // Gated off BEFORE its extra paths are resolved, so the journal never
        // says "also capturing" for a task that does not start — and so the
        // paths do not disappear from it silently either.
        for harness in HARNESS_KEYS {
            if cfg.agents.traces(harness) {
                continue;
            }
            let configured = settings
                .extra_paths_for(harness)
                .iter()
                .filter(|entry| !entry.trim().is_empty())
                .count();
            if let Some(line) = idle_extra_paths_line(harness, configured) {
                tracing::info!("{line}");
            }
        }

        // Resolve one harness's configured extra paths against the roots it
        // already watches, logging every rejection — each one is a path the
        // operator asked for and is not getting.
        // `reserved` are labels the source's own DEFAULT tasks already occupy.
        // Empty for every source but Hermes, whose default labels are DERIVED per
        // profile database — so an extra could be given one of them, and the two
        // pollers would then share a cursor directory and a health key.
        let extras_reserving = |harness: &str,
                                defaults: &[std::path::PathBuf],
                                reserved: &[String]|
         -> Vec<fpai_collect::ExtraPath> {
            let entries = settings.extra_paths_for(harness);
            let discovered = cfg
                .discovered_extra_paths
                .get(harness)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            if entries.is_empty() && discovered.is_empty() {
                return Vec::new();
            }
            let resolved = if discovered.is_empty() {
                fpai_collect::extra_paths::resolve_reserving(
                    &entries,
                    defaults,
                    reserved,
                    home_dir.as_deref(),
                )
            } else {
                fpai_collect::extra_paths::resolve_with_discovered(
                    &entries,
                    discovered,
                    defaults,
                    reserved,
                    home_dir.as_deref(),
                )
            };
            for bad in &resolved.rejected {
                tracing::warn!(
                    "ignoring extra path {:?} for {harness}: {}",
                    bad.entry,
                    bad.reason
                );
            }
            for ok in &resolved.accepted {
                tracing::info!(
                    "{harness}: also capturing {} as {:?} (agent ids namespaced {}-*)",
                    ok.path.display(),
                    ok.label,
                    ok.label
                );
            }
            resolved.accepted
        };
        // The common case: no default task derives a label, so nothing is reserved.
        let extras = |harness: &str, defaults: &[std::path::PathBuf]| {
            extras_reserving(harness, defaults, &[])
        };

        use fpai_collect::sources::{
            antigravity, claude, codex, copilot, cursor, factory, openclaw, pi,
        };

        // Claude's two formats share one root and therefore one harness key:
        // an extra path holding Claude transcripts holds their subagents too,
        // and asking the operator to configure `claude` and `claude-subagent`
        // separately would mean a natural-looking config that silently drops
        // every subagent under the added path.
        let claude_on = gate.traced("claude");
        let claude_subagent_on = gate.traced("claude-subagent");
        if claude_on || claude_subagent_on {
            let claude_roots = vec![claude_projects_root()];
            let claude_extra = extras("claude", &claude_roots);
            if claude_on {
                file_source(
                    &mut tasks,
                    "claude",
                    claude::FORMAT,
                    claude_roots.clone(),
                    &claude_extra,
                    claude::DEFAULT_AGENT_ID,
                    &spool,
                    &cursors,
                    &env,
                    machine.as_deref(),
                    os_user.as_deref(),
                    redact,
                    gate.since_days("claude"),
                    None,
                );
            }
            // Subagent transcripts live under the SAME root, claimed by a second
            // format. A separate source, not a second predicate: `is_source_file`
            // is a bare fn, and each source needs its own cursor store — one store
            // writes its whole map atomically, so two sharing a file would clobber
            // each other and the loser would re-ship from zero after every restart.
            if claude_subagent_on {
                file_source(
                    &mut tasks,
                    "claude-subagent",
                    claude::SUBAGENT_FORMAT,
                    claude_roots,
                    &claude_extra,
                    claude::SUBAGENT_DEFAULT_AGENT_ID,
                    &spool,
                    &cursors,
                    &env,
                    machine.as_deref(),
                    os_user.as_deref(),
                    redact,
                    gate.since_days("claude-subagent"),
                    None,
                );
            }
        }

        if gate.traced("codex") {
            let codex_roots = vec![codex_sessions_root()];
            file_source(
                &mut tasks,
                "codex",
                codex::FORMAT,
                codex_roots.clone(),
                &extras("codex", &codex_roots),
                codex::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
                gate.since_days("codex"),
                cfg.settings
                    .agents
                    .get("codex")
                    .and_then(|a| a.sessions_resume_after),
            );
        }

        if gate.traced("copilot") {
            let copilot_roots = vec![copilot::session_state_root()];
            file_source(
                &mut tasks,
                "copilot",
                copilot::FORMAT,
                copilot_roots.clone(),
                &extras("copilot", &copilot_roots),
                copilot::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
                gate.since_days("copilot"),
                None,
            );
        }

        // Two sources, one harness key: the legacy JSONL tailer and the SQLite
        // store OpenClaw 2026.9.2+ writes. Both are OpenClaw's, so both follow
        // its selection — gating the tailer alone would leave the store current
        // versions actually use running for an agent nobody selected.
        let openclaw_on = gate.traced("openclaw");
        let openclaw_sqlite_on = gate.traced("openclaw-sqlite");
        if openclaw_on || openclaw_sqlite_on {
            let openclaw_roots = openclaw::default_roots();
            let openclaw_extra = extras("openclaw", &openclaw_roots);
            if openclaw_on {
                file_source(
                    &mut tasks,
                    "openclaw",
                    openclaw::FORMAT,
                    openclaw_roots.clone(),
                    &openclaw_extra,
                    openclaw::DEFAULT_AGENT_ID,
                    &spool,
                    &cursors,
                    &env,
                    machine.as_deref(),
                    os_user.as_deref(),
                    redact,
                    gate.since_days("openclaw"),
                    None,
                );
            }
            if openclaw_sqlite_on {
                openclaw_sqlite_harness(
                    &mut tasks,
                    openclaw_roots,
                    &openclaw_extra,
                    &spool,
                    &cursors,
                    &env,
                    machine.as_deref(),
                    os_user.as_deref(),
                    redact,
                    gate.since_days("openclaw-sqlite"),
                );
            }
        }

        if gate.traced("pi") {
            let pi_roots = vec![pi::sessions_root()];
            file_source(
                &mut tasks,
                "pi",
                pi::FORMAT,
                pi_roots.clone(),
                &extras("pi", &pi_roots),
                pi::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
                gate.since_days("pi"),
                None,
            );
        }

        if gate.traced("factory") {
            let factory_roots = vec![factory_sessions_root()];
            file_source(
                &mut tasks,
                "factory",
                factory::FORMAT,
                factory_roots.clone(),
                &extras("factory", &factory_roots),
                factory::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
                gate.since_days("factory"),
                None,
            );
        }

        if gate.traced("antigravity") {
            let antigravity_roots = vec![antigravity_brain_root()];
            file_source(
                &mut tasks,
                "antigravity",
                antigravity::FORMAT,
                antigravity_roots.clone(),
                &extras("antigravity", &antigravity_roots),
                antigravity::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
                gate.since_days("antigravity"),
                None,
            );
        }

        if gate.traced("cursor") {
            let cursor_roots = vec![cursor_projects_root()];
            file_source(
                &mut tasks,
                "cursor",
                cursor::FORMAT,
                cursor_roots.clone(),
                &extras("cursor", &cursor_roots),
                cursor::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
                gate.since_days("cursor"),
                None,
            );
        }

        // The SQLite pollers take no first-sight window: a source with no
        // cursor starts at watermark 0, the whole database.
        use fpai_collect::sources::{devin, goose, hermes, opencode};
        if gate.traced("goose") {
            sqlite_harness(
                &mut tasks,
                "goose",
                goose::FORMAT,
                goose::db_path(),
                &extras("goose", &[goose::db_path()]),
                goose::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
            );
        }
        if gate.traced("opencode") {
            sqlite_harness(
                &mut tasks,
                "opencode",
                opencode::FORMAT,
                opencode::default_db_path(),
                &extras("opencode", &[opencode::default_db_path()]),
                opencode::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
            );
        }
        if gate.traced("devin") {
            sqlite_harness(
                &mut tasks,
                "devin",
                devin::FORMAT,
                devin::db_path(),
                &extras("devin", &[devin::db_path()]),
                devin::DEFAULT_AGENT_ID,
                &spool,
                &cursors,
                &env,
                machine.as_deref(),
                os_user.as_deref(),
                redact,
            );
        }

        // Hermes profiles are SEPARATE databases, and the SQLite poller keys its
        // cursor on a fixed synthetic id — so two profiles sharing one state
        // directory would clobber each other's watermark and each would re-read
        // from zero after every restart. Each database gets its own.
        //
        // This is the shape every other source now takes for its extra paths;
        // Hermes reached it first, by having several default databases rather
        // than several configured ones.
        //
        // Every profile and every extra follows the one `hermes` selection: a
        // profile is a database of the same agent, not an agent of its own.
        if gate.traced("hermes") {
            let hermes_dbs = hermes::default_db_paths();
            for (i, db) in hermes_dbs.iter().enumerate() {
                let profile = profile_dir_name(db, i);
                let state = cursors.join("hermes").join(&profile);
                // Bound outside the call: the id is borrowed for the whole
                // `sqlite_source` invocation, and a temporary would be dropped at
                // the end of the argument expression.
                let hermes_agent_id = hermes::agent_id_for(
                    hermes::DEFAULT_AGENT_ID,
                    hermes::profile_of(db).as_deref(),
                );
                // ...and its own health key, for the same reason it gets its own
                // cursor directory. Every profile reporting under the bare string
                // "hermes" made two profiles overwrite each other's record five
                // times a second: with one database missing, `root_present`
                // alternated true/false forever, which is precisely the "absent
                // root versus merely idle" distinction this record exists to draw.
                sqlite_source(
                    &mut tasks,
                    "hermes",
                    hermes::FORMAT,
                    db.clone(),
                    // The DATABASE's id, not a bare constant. Every profile used to
                    // pass `hermes` and let the transform re-derive a name from each
                    // session's own mutable columns — which is what split one
                    // session across two agent ids. `agent_id_for` keys on the path:
                    // the root keeps the bare `hermes` every deployment already
                    // ships under, and `profiles/<name>/state.db` becomes
                    // `hermes-<name>`, matching the standalone collector so a
                    // machine migrating off it is not renamed.
                    &hermes_agent_id,
                    &spool,
                    state,
                    &env,
                    machine.as_deref(),
                    os_user.as_deref(),
                    redact,
                    Some(format!("hermes:{profile}")),
                    // No label: a default profile is not an extra path, and
                    // namespacing it would rename every agent id on every machine
                    // that already has one.
                    None,
                );
            }
            // Configured extras are resolved against EVERY default profile
            // database, so pointing one at a profile Hermes already exposes is
            // rejected rather than collected twice under two ids.
            // Reserved: the labels the default profile tasks above just claimed.
            // Without this, `add-path hermes prod=<other>.db` on a machine with a
            // `prod` profile is accepted, and the two pollers share
            // `cursors/hermes/prod` and the health key `hermes:prod` — the exact
            // clobbering the comment above says each profile gets its own
            // directory to avoid.
            let hermes_reserved = hermes_profile_dirs(&hermes_dbs);
            for ep in extras_reserving("hermes", &hermes_dbs, &hermes_reserved) {
                sqlite_source(
                    &mut tasks,
                    "hermes",
                    hermes::FORMAT,
                    ep.path.clone(),
                    hermes::DEFAULT_AGENT_ID,
                    &spool,
                    cursors.join("hermes").join(&ep.label),
                    &env,
                    machine.as_deref(),
                    os_user.as_deref(),
                    redact,
                    Some(format!("hermes:{}", ep.label)),
                    Some(ep.label.clone()),
                );
            }
        }
    }

    // Filter only transcript tasks; hook activity and delivery are untouched.
    tasks.retain(|task| {
        let source = task.name.split(':').next().unwrap_or(&task.name);
        !HARNESS_KEYS.contains(&source) && source != "claude-subagent"
            || cfg.settings.sessions_for(source)
    });
    tasks.extend(otlp_tasks);

    tasks.extend([
        // Latency: delivers a batch within milliseconds of it being published.
        fpai_collect::TaskSpec::new("spool-watcher", move |sd| {
            fpai_collect::delivery::watch(watch_delivery.clone(), watch_dirs.clone(), sd)
        }),
        // Guarantee: delivers anything the watcher never saw — published while
        // the daemon was stopped, or on a filesystem with no event support —
        // and retries parked batches on a much slower cadence.
        fpai_collect::TaskSpec::new("spool-sweeper", move |sd| {
            fpai_collect::delivery::sweep(
                sweep_delivery.clone(),
                sweep_dirs.clone(),
                failed_dir.clone(),
                sd,
                flush_flag(),
            )
        }),
    ]);

    tasks
}

/// Where Claude Code keeps its transcripts.
///
/// `CLAUDE_PROJECTS_PATH` overrides it, matching the env var the TypeScript
/// side already honours, so a machine that has moved the directory is captured
/// by both halves rather than one. Otherwise `CLAUDE_CONFIG_DIR/projects` when
/// the daemon's own environment sets it, else `~/.claude/projects`. The
/// daemon's service environment normally carries no `CLAUDE_CONFIG_DIR`; the
/// other profiles are discovered from the agent roster instead.
fn claude_projects_root() -> std::path::PathBuf {
    if let Some(p) = std::env::var_os("CLAUDE_PROJECTS_PATH") {
        return std::path::PathBuf::from(p);
    }
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR") {
        let dir = dir.to_string_lossy();
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return std::path::PathBuf::from(trimmed).join("projects");
        }
    }
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    home.join(".claude").join("projects")
}

/// Register one file-tailing source: its default roots, plus one further
/// instance per configured extra path.
///
/// Each extra path is a SEPARATE task rather than another entry in `roots`, and
/// that is the whole design. `roots` is walked by one task with one cursor store
/// and one `Params`, so a second root added there would be captured under the
/// same agent id as the default — and two copies of one project derive the same
/// id (from the `cwd` inside the transcript, identical in both copies). The
/// label that separates them lives in `Params`, so a distinct label demands a
/// distinct task, which then also needs its own cursor directory and its own
/// health key for the reasons documented on each.
///
/// `since_days` is the agent's first-sight window, resolved by the caller when
/// the deployment is built. Every instance of the source — an extra path's
/// included — gets the same one, because a window belongs to an agent.
#[allow(clippy::too_many_arguments)]
fn file_source(
    tasks: &mut Vec<fpai_collect::TaskSpec>,
    name: &'static str,
    format: fpai_collect::filetail::Format,
    roots: Vec<std::path::PathBuf>,
    extra: &[fpai_collect::ExtraPath],
    default_agent_id: &str,
    spool_dir: &std::path::Path,
    cursor_root: &std::path::Path,
    environment: &str,
    machine_id: Option<&str>,
    user: Option<&str>,
    redact: fpai_collect::Redact,
    since_days: Option<u64>,
    sessions_resume_after: Option<u64>,
) {
    // The default instance: every root the source ships with, no label.
    file_source_instance(
        tasks,
        name,
        format,
        roots,
        None,
        cursor_root.join(name),
        None,
        default_agent_id,
        spool_dir,
        environment,
        machine_id,
        user,
        redact,
        since_days,
        sessions_resume_after,
    );

    for ep in extra {
        file_source_instance(
            tasks,
            name,
            format,
            vec![ep.path.clone()],
            Some(ep.label.clone()),
            // Its own cursor store. The store writes its whole map atomically,
            // so sharing one with the default instance would have them clobber
            // each other's watermarks and both re-read from zero after every
            // restart.
            cursor_root.join(name).join(&ep.label),
            // ...and its own health key, or the instances overwrite each other's
            // record and `root_present` alternates as they take turns.
            Some(format!("{name}:{}", ep.label)),
            default_agent_id,
            spool_dir,
            environment,
            machine_id,
            user,
            redact,
            since_days,
            sessions_resume_after,
        );
    }
}

/// One live instance of a file-tailing source.
#[allow(clippy::too_many_arguments)]
fn file_source_instance(
    tasks: &mut Vec<fpai_collect::TaskSpec>,
    name: &'static str,
    format: fpai_collect::filetail::Format,
    roots: Vec<std::path::PathBuf>,
    label: Option<String>,
    state_dir: std::path::PathBuf,
    health_key: Option<String>,
    default_agent_id: &str,
    spool_dir: &std::path::Path,
    environment: &str,
    machine_id: Option<&str>,
    user: Option<&str>,
    redact: fpai_collect::Redact,
    since_days: Option<u64>,
    sessions_resume_after: Option<u64>,
) {
    let spool_dir = spool_dir.to_path_buf();
    let environment = environment.to_string();
    let machine_id = machine_id.map(str::to_string);
    let user = user.map(str::to_string);
    // Owned before the task closure captures it. This was `&'static str` while
    // every caller passed a literal; a per-database id is computed at startup,
    // so it has to be cloned here rather than borrowed into a closure that
    // outlives this frame.
    let default_agent_id = default_agent_id.to_string();
    // The task name carries the label so `/workflows`-style task listings and
    // the supervisor's own logs name the instance, not just the source.
    let task_name: String = match &label {
        Some(l) => format!("{name}:{l}"),
        None => name.to_string(),
    };
    tasks.push(fpai_collect::TaskSpec::new(task_name, move |sd| {
        fpai_collect::filetail::run(
            fpai_collect::filetail::Spec {
                format,
                roots: roots.clone(),
                spool_dir: spool_dir.clone(),
                state_dir: state_dir.clone(),
                poll_interval: std::time::Duration::from_secs(2),
                health_key: health_key.clone(),
                params: fpai_collect::filetail::Params {
                    agent_id: default_agent_id.to_string(),
                    environment: environment.clone(),
                    machine_id: machine_id.clone(),
                    user: user.clone(),
                    label: label.clone(),
                    end_idle_mins: 10,
                    redact,
                    max_read_bytes: 32 * 1024 * 1024,
                    max_batch_bytes: fpai_collect::spool::DEFAULT_MAX_BATCH_BYTES,
                    // Never the whole history by default. A normal machine holds
                    // hundreds of megabytes of transcripts, and shipping all of
                    // it on first start is not a reasonable default. A backfill
                    // widens this for the agents it names — see
                    // `backfill::Windows`, without which rewinding cursors
                    // delivers only 7 days no matter what was asked for.
                    //
                    // CAPTURED, not looked up: the value moved into this closure
                    // when the deployment was built, so a supervised restart of
                    // this task keeps the window it was built with rather than
                    // whatever a later request set for some other deployment.
                    //
                    // A newly added extra path needs no special case: it has no
                    // cursor, so every file under it is a first discovery and is
                    // read from the start of this same window.
                    since_days,
                    sessions_resume_after,
                },
            },
            sd,
        )
    }));
}

/// Register OpenClaw's 2026.9.2+ SQLite transcript store alongside the legacy
/// JSONL tailer. Each configured root gets an independent cursor store because
/// the stores are atomically rewritten whole and must never have two writers.
#[allow(clippy::too_many_arguments)]
fn openclaw_sqlite_harness(
    tasks: &mut Vec<fpai_collect::TaskSpec>,
    roots: Vec<std::path::PathBuf>,
    extra: &[fpai_collect::ExtraPath],
    spool_dir: &std::path::Path,
    cursor_root: &std::path::Path,
    environment: &str,
    machine_id: Option<&str>,
    user: Option<&str>,
    redact: fpai_collect::Redact,
    since_days: Option<u64>,
) {
    openclaw_sqlite_source(
        tasks,
        roots,
        None,
        cursor_root.join("openclaw-sqlite"),
        None,
        spool_dir,
        environment,
        machine_id,
        user,
        redact,
        since_days,
    );
    for ep in extra {
        openclaw_sqlite_source(
            tasks,
            vec![ep.path.clone()],
            Some(ep.label.clone()),
            cursor_root.join("openclaw-sqlite").join(&ep.label),
            Some(format!("openclaw-sqlite:{}", ep.label)),
            spool_dir,
            environment,
            machine_id,
            user,
            redact,
            since_days,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn openclaw_sqlite_source(
    tasks: &mut Vec<fpai_collect::TaskSpec>,
    roots: Vec<std::path::PathBuf>,
    label: Option<String>,
    state_dir: std::path::PathBuf,
    health_key: Option<String>,
    spool_dir: &std::path::Path,
    environment: &str,
    machine_id: Option<&str>,
    user: Option<&str>,
    redact: fpai_collect::Redact,
    since_days: Option<u64>,
) {
    let task_name = match &label {
        Some(label) => format!("openclaw-sqlite:{label}"),
        None => "openclaw-sqlite".to_string(),
    };
    let spool_dir = spool_dir.to_path_buf();
    let environment = environment.to_string();
    let machine_id = machine_id.map(str::to_string);
    let user = user.map(str::to_string);
    tasks.push(fpai_collect::TaskSpec::new(task_name, move |sd| {
        fpai_collect::sources::openclaw::sqlite::run(
            fpai_collect::sources::openclaw::sqlite::Spec {
                roots: roots.clone(),
                spool_dir: spool_dir.clone(),
                state_dir: state_dir.clone(),
                poll_interval: std::time::Duration::from_secs(2),
                health_key: health_key.clone(),
                params: fpai_collect::sources::openclaw::sqlite::Params {
                    environment: environment.clone(),
                    redact,
                    machine_id: machine_id.clone(),
                    user: user.clone(),
                    label: label.clone(),
                    max_rows_per_session: 2_000,
                    max_batch_bytes: fpai_collect::spool::DEFAULT_MAX_BATCH_BYTES,
                    // Captured at build time, like the file tailers' window.
                    since_days,
                },
            },
            sd,
        )
    }));
}

/// Register one SQLite-polling source: its default database, plus one further
/// instance per configured extra path.
///
/// The file-tailing counterpart of this is `file_source`; both expand a harness
/// into `1 + N` tasks for the same reason, and give each instance its own
/// cursor directory and health key. Hermes does not use this wrapper because it
/// already has several DEFAULT databases (one per profile) and so drives the
/// per-instance registration itself.
#[allow(clippy::too_many_arguments)]
fn sqlite_harness(
    tasks: &mut Vec<fpai_collect::TaskSpec>,
    name: &'static str,
    format: fpai_collect::sqlitepoll::SqliteFormat,
    db_path: std::path::PathBuf,
    extra: &[fpai_collect::ExtraPath],
    default_agent_id: &str,
    spool_dir: &std::path::Path,
    cursor_root: &std::path::Path,
    environment: &str,
    machine_id: Option<&str>,
    user: Option<&str>,
    redact: fpai_collect::Redact,
) {
    sqlite_source(
        tasks,
        name,
        format,
        db_path,
        default_agent_id,
        spool_dir,
        cursor_root.join(name),
        environment,
        machine_id,
        user,
        redact,
        None,
        None,
    );
    for ep in extra {
        sqlite_source(
            tasks,
            name,
            format,
            ep.path.clone(),
            default_agent_id,
            spool_dir,
            cursor_root.join(name).join(&ep.label),
            environment,
            machine_id,
            user,
            redact,
            Some(format!("{name}:{}", ep.label)),
            Some(ep.label.clone()),
        );
    }
}

/// Register one SQLite-polling source.
#[allow(clippy::too_many_arguments)]
fn sqlite_source(
    tasks: &mut Vec<fpai_collect::TaskSpec>,
    name: &'static str,
    format: fpai_collect::sqlitepoll::SqliteFormat,
    db_path: std::path::PathBuf,
    default_agent_id: &str,
    spool_dir: &std::path::Path,
    state_dir: std::path::PathBuf,
    environment: &str,
    machine_id: Option<&str>,
    user: Option<&str>,
    redact: fpai_collect::Redact,
    // Distinct health key when one format has several live instances (Hermes,
    // one database per profile; and now any source with an extra path
    // configured). `None` reports under the format's own kind.
    health_key: Option<String>,
    // Agent-id namespace for an extra database. `None` for the default one.
    label: Option<String>,
) {
    let spool_dir = spool_dir.to_path_buf();
    let environment = environment.to_string();
    let machine_id = machine_id.map(str::to_string);
    let user = user.map(str::to_string);
    // Owned before the task closure captures it. This was `&'static str` while
    // every caller passed a literal; a per-database id is computed at startup,
    // so it has to be cloned here rather than borrowed into a closure that
    // outlives this frame.
    let default_agent_id = default_agent_id.to_string();
    let task_name: String = match &label {
        Some(l) => format!("{name}:{l}"),
        None => name.to_string(),
    };
    tasks.push(fpai_collect::TaskSpec::new(task_name, move |sd| {
        fpai_collect::sqlitepoll::run(
            fpai_collect::sqlitepoll::Spec {
                format,
                db_path: db_path.clone(),
                spool_dir: spool_dir.clone(),
                state_dir: state_dir.clone(),
                poll_interval: std::time::Duration::from_secs(5),
                params: fpai_collect::sqlitepoll::Params {
                    agent_id: default_agent_id.to_string(),
                    environment: environment.clone(),
                    machine_id: machine_id.clone(),
                    user: user.clone(),
                    label: label.clone(),
                    redact,
                    max_rows_per_poll: 2000,
                    max_batch_bytes: fpai_collect::spool::DEFAULT_MAX_BATCH_BYTES,
                    max_drain_passes: 20,
                },
                health_key: health_key.clone(),
            },
            sd,
        )
    }));
}

/// The OS user this daemon runs as, for stamping onto collected events.
///
/// Resolved from the real uid via the password database, not `$USER`: a
/// system-scope service unit runs with a minimal environment where `$USER` may
/// be unset or stale, whereas the uid is always authoritative. Returns `None`
/// when the uid has no passwd entry (or the name is empty/non-UTF-8), in which
/// case events simply carry no user — the same "never invent an identity"
/// stance `machine_id` takes.
fn current_os_user() -> Option<String> {
    // SAFETY: getuid reads this process's credentials and cannot fail.
    let uid = unsafe { libc::getuid() };
    // The reentrant getpwuid_r fills a caller-owned buffer, so nothing here
    // races on the shared static that the plain getpwuid returns.
    let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
    let mut buf = vec![0 as libc::c_char; 1024];
    let mut result: *mut libc::passwd = std::ptr::null_mut();
    loop {
        // SAFETY: `pwd`, `buf` and `result` all outlive the call; `result`
        // receives either `&mut pwd` or null.
        let rc =
            unsafe { libc::getpwuid_r(uid, &mut pwd, buf.as_mut_ptr(), buf.len(), &mut result) };
        if rc == libc::ERANGE {
            // Buffer too small — grow and retry, capped so a broken libc cannot
            // spin us into unbounded allocation.
            if buf.len() >= 64 * 1024 {
                return None;
            }
            buf.resize(buf.len() * 2, 0);
            continue;
        }
        if rc != 0 || result.is_null() {
            return None;
        }
        break;
    }
    // SAFETY: `pw_name` points into `buf`, valid until `buf` is dropped; the
    // string is copied out before that happens.
    let name = unsafe { std::ffi::CStr::from_ptr(pwd.pw_name) };
    name.to_str()
        .ok()
        .map(str::to_string)
        .filter(|s| !s.is_empty())
}

/// A stable, filesystem-safe directory name for one Hermes profile database.
///
/// Derived from the profile directory rather than an index alone, so adding a
/// profile cannot renumber an existing one and silently reset its watermark.
fn profile_dir_name(db: &std::path::Path, index: usize) -> String {
    let name = db
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("default");
    let safe: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .take(32)
        .collect();
    if safe.trim_matches('-').is_empty() {
        format!("profile-{index}")
    } else {
        safe
    }
}

/// The cursor-directory name of every Hermes default profile database, in the
/// order `default_db_paths` returns them — which are also the labels a Hermes
/// extra path may not take.
fn hermes_profile_dirs(dbs: &[std::path::PathBuf]) -> Vec<String> {
    dbs.iter()
        .enumerate()
        .map(|(i, db)| profile_dir_name(db, i))
        .collect()
}

/// The labels of the Hermes extra paths the collector would run now: the
/// nested `cursors/hermes/<label>/` stores that are extra paths and not profile
/// databases.
///
/// Resolved with the very inputs `collector_tasks` uses, rejections included,
/// so the rewind classifies a store exactly as the collector named it. Anything
/// else under `cursors/hermes/` is treated as a profile, which a user backfill
/// leaves alone: positively identifying the extras, rather than the profiles,
/// is the direction where a mistake costs nothing instead of a whole database.
fn hermes_extra_labels(settings: &fpai_collect::Settings) -> std::collections::BTreeSet<String> {
    let dbs = fpai_collect::sources::hermes::default_db_paths();
    let home_dir = std::env::var_os("HOME").map(std::path::PathBuf::from);
    fpai_collect::extra_paths::resolve_reserving(
        &settings.extra_paths_for("hermes"),
        &dbs,
        &hermes_profile_dirs(&dbs),
        home_dir.as_deref(),
    )
    .accepted
    .into_iter()
    .map(|extra| extra.label)
    .collect()
}

/// Where OpenAI Codex keeps its rollout logs.
fn codex_sessions_root() -> std::path::PathBuf {
    if let Some(p) = std::env::var_os("CODEX_HOME") {
        return std::path::PathBuf::from(p).join("sessions");
    }
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    home.join(".codex").join("sessions")
}

/// `~/.factory/sessions`, honouring the `FACTORY_HOME` override the audit
/// adapter uses so tests can point at a fixture tree.
fn factory_sessions_root() -> std::path::PathBuf {
    if let Some(p) = std::env::var_os("FACTORY_HOME") {
        return std::path::PathBuf::from(p).join("sessions");
    }
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    home.join(".factory").join("sessions")
}

/// `~/.gemini/antigravity-cli/brain`, honouring the `ANTIGRAVITY_HOME` override
/// (which points at the `antigravity-cli` dir) the audit adapter uses.
fn antigravity_brain_root() -> std::path::PathBuf {
    if let Some(p) = std::env::var_os("ANTIGRAVITY_HOME") {
        return std::path::PathBuf::from(p).join("brain");
    }
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    home.join(".gemini").join("antigravity-cli").join("brain")
}

/// `~/.cursor/projects`, honouring the `CURSOR_HOME` override the audit adapter
/// uses so tests can point at a fixture tree.
fn cursor_projects_root() -> std::path::PathBuf {
    if let Some(p) = std::env::var_os("CURSOR_HOME") {
        return std::path::PathBuf::from(p).join("projects");
    }
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    home.join(".cursor").join("projects")
}

fn cloud_policy_reconcile_interval() -> Duration {
    const DEFAULT_MS: u64 = 30_000;
    const MINIMUM_MS: u64 = 100;
    let configured = std::env::var("FAILPROOFAI_CLOUD_POLICY_RECONCILE_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(DEFAULT_MS);
    Duration::from_millis(configured.max(MINIMUM_MS))
}

/// Requests a clean shutdown (socket file removal, lock release via Drop)
/// on SIGTERM/SIGINT instead of dying mid-accept-loop — this is how a
/// systemd `stop`/launchd unload is expected to end the process.
fn install_signal_handler(shutdown: Arc<AtomicBool>) {
    static SHUTDOWN_REQUESTED: AtomicBool = AtomicBool::new(false);

    extern "C" fn handle_signal(_sig: libc::c_int) {
        SHUTDOWN_REQUESTED.store(true, Ordering::Relaxed);
    }

    unsafe {
        libc::signal(
            libc::SIGTERM,
            handle_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGINT,
            handle_signal as *const () as libc::sighandler_t,
        );
    }

    std::thread::spawn(move || {
        loop {
            if SHUTDOWN_REQUESTED.load(Ordering::Relaxed) {
                shutdown.store(true, Ordering::Relaxed);
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{Invocation, parse_args};

    mod supervision {
        use super::super::supervised_with_backoff;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::time::Duration;

        #[test]
        fn a_lane_that_panics_is_started_again() {
            let shutdown = AtomicBool::new(false);
            let mut runs = 0;
            supervised_with_backoff("test lane", &shutdown, Duration::from_millis(1), || {
                runs += 1;
                if runs < 3 {
                    panic!("lane bug");
                }
            });
            assert_eq!(runs, 3, "ran until it returned normally");
        }

        #[test]
        fn shutdown_during_the_backoff_ends_it() {
            let shutdown = AtomicBool::new(false);
            let mut runs = 0;
            supervised_with_backoff("test lane", &shutdown, Duration::from_secs(60), || {
                runs += 1;
                shutdown.store(true, Ordering::Relaxed);
                panic!("lane bug");
            });
            assert_eq!(runs, 1);
        }

        /// F2: a manager that panics while its collector is mid-upload. The
        /// handle lives outside the supervised body, so the restart owns it
        /// and starts nothing until the old collector has really stopped.
        #[test]
        fn a_restart_waits_for_the_collector_a_panicked_run_left_uploading() {
            use super::super::stop_inherited_collectors;
            use fpai_collect::{CollectorHandle, TaskSpec, spawn_supervised};
            use std::sync::Arc;

            let daemon_shutdown = Arc::new(AtomicBool::new(false));
            let finished = Arc::new(AtomicBool::new(false));
            let mut collector: Option<CollectorHandle> = None;
            let mut draining: Option<CollectorHandle> = None;
            let mut runs = 0;
            let mut old_was_done_at_restart = None;
            supervised_with_backoff(
                "collector manager",
                &daemon_shutdown,
                Duration::from_millis(1),
                || {
                    runs += 1;
                    if runs == 1 {
                        let done = finished.clone();
                        collector = spawn_supervised(
                            vec![TaskSpec::new("uploading", move |sd| {
                                let done = done.clone();
                                async move {
                                    while !sd.is_set() {
                                        sd.sleep(Duration::from_millis(10)).await;
                                    }
                                    // An upload in flight outlasts the stop budget.
                                    tokio::time::sleep(Duration::from_millis(600)).await;
                                    done.store(true, Ordering::SeqCst);
                                    Ok(())
                                }
                            })],
                            daemon_shutdown.clone(),
                        );
                        assert!(collector.is_some());
                        std::thread::sleep(Duration::from_millis(50));
                        panic!("manager bug after the collector started");
                    }
                    assert!(stop_inherited_collectors(
                        &mut collector,
                        &mut draining,
                        Duration::from_millis(50),
                        &daemon_shutdown,
                    ));
                    old_was_done_at_restart = Some(finished.load(Ordering::SeqCst));
                    assert!(collector.is_none() && draining.is_none());
                },
            );
            assert_eq!(runs, 2);
            assert_eq!(
                old_was_done_at_restart,
                Some(true),
                "the replacement may start only once the old collector has stopped"
            );
        }
    }

    fn argv(rest: &[&str]) -> Vec<String> {
        std::iter::once("failproofaid".to_string())
            .chain(rest.iter().map(|s| s.to_string()))
            .collect()
    }

    #[test]
    fn a_flush_waits_for_the_collector_built_from_the_config_on_disk() {
        let home = std::env::temp_dir().join(format!(
            "failproofaid-flush-gate-{}",
            fpai_collect::uploader::new_request_id()
        ));
        std::fs::create_dir_all(&home).unwrap();
        let load = |key: &str| {
            std::fs::write(
                home.join("credentials.json"),
                format!(
                    r#"{{"ingest":{{"url":"https://ingest.example/v1/events","key":"{key}"}}}}"#
                ),
            )
            .unwrap();
            fpai_collect::config::load(&home).unwrap()
        };
        let old = load("old");
        let rotated = load("new");
        assert!(super::flush_may_run(Some(&old), Some(&old), true));
        // A rotation and its flush landing in one tick: the old deployment
        // would retry the recovered batches with the refused key.
        assert!(!super::flush_may_run(Some(&rotated), Some(&old), true));
        assert!(!super::flush_may_run(None, Some(&old), true));
        assert!(!super::flush_may_run(Some(&old), Some(&old), false));
        assert!(!super::flush_may_run(Some(&old), None, true));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn bare_invocation_runs_the_daemon() {
        assert_eq!(parse_args(&argv(&[])), Invocation::Run);
    }

    #[test]
    fn version_flags_are_recognised() {
        assert_eq!(parse_args(&argv(&["--version"])), Invocation::Version);
        assert_eq!(parse_args(&argv(&["-v"])), Invocation::Version);
    }

    #[test]
    fn help_flags_are_recognised() {
        // The regression this file exists for: --help used to fall through to
        // run(), so it started the daemon, took the lock and printed nothing.
        assert_eq!(parse_args(&argv(&["--help"])), Invocation::Help);
        assert_eq!(parse_args(&argv(&["-h"])), Invocation::Help);
    }

    #[test]
    fn a_positional_argument_is_rejected_rather_than_starting_the_daemon() {
        // USAGE says "Takes no positional arguments". The fall-through only
        // inspected args beginning with `-`, so this reached `Invocation::Run`,
        // took the singleton lock and bound the socket — verified live before
        // the fix. A typo in a unit file or a wrapper script started a daemon
        // instead of failing, and the operator's next real invocation then lost
        // the lock race against it.
        assert_eq!(
            parse_args(&argv(&["typo"])),
            Invocation::Unknown("typo".to_string())
        );
        assert_eq!(
            parse_args(&argv(&["run"])),
            Invocation::Unknown("run".to_string())
        );
        // A flag that is not recognised is still rejected, as before.
        assert_eq!(
            parse_args(&argv(&["--nonsense"])),
            Invocation::Unknown("--nonsense".to_string())
        );
        // ...and --help/--version still win over anything that follows them.
        assert_eq!(parse_args(&argv(&["--help", "typo"])), Invocation::Help);
        assert_eq!(
            parse_args(&argv(&["--version", "typo"])),
            Invocation::Version
        );
    }

    #[test]
    fn an_unknown_option_never_starts_the_daemon() {
        assert_eq!(
            parse_args(&argv(&["--collect"])),
            Invocation::Unknown("--collect".to_string())
        );
    }

    #[test]
    fn help_wins_over_a_later_unknown_option() {
        assert_eq!(
            parse_args(&argv(&["--help", "--nonsense"])),
            Invocation::Help
        );
    }

    use super::*;

    #[test]
    fn current_os_user_resolves_the_running_user() {
        // Guards the unsafe getpwuid_r plumbing: whoever runs the tests has a
        // passwd entry, so the lookup must yield a non-empty name.
        let name = current_os_user().expect("the running uid should resolve to a passwd entry");
        assert!(!name.is_empty());
        // It reads the process uid, not the environment, so it is stable across
        // calls within one process.
        assert_eq!(current_os_user().as_deref(), Some(name.as_str()));
    }

    /// The reserved-label guard passes these names to `resolve_reserving`
    /// VERBATIM, and that is only correct because this function is NOT
    /// `sanitize_label`. It maps each non-alphanumeric one-for-one, does not
    /// lowercase, and does not trim — so the root database's directory keeps its
    /// leading dash. Pinned here because the guard is silently wrong the moment
    /// the two normalisers agree by accident: sanitising `-hermes` yields
    /// `hermes`, a name no task owns, which reserves the wrong string on EVERY
    /// machine (index 0 is always the root db).
    #[test]
    fn profile_dir_name_is_not_sanitize_label() {
        let root = std::path::Path::new("/home/u/.hermes/state.db");
        assert_eq!(
            profile_dir_name(root, 0),
            "-hermes",
            "the leading dot becomes a dash and is NOT trimmed"
        );

        // A named profile's directory is already in canonical form, which is the
        // case the guard actually protects: an extra labelled `prod` sanitises to
        // `prod` and would collide with this task's cursor dir.
        let named = std::path::Path::new("/home/u/.hermes/profiles/prod/state.db");
        assert_eq!(profile_dir_name(named, 1), "prod");

        // Neither lowercased nor dash-collapsed, unlike `sanitize_label`.
        let odd = std::path::Path::new("/home/u/.hermes/profiles/Prod A/state.db");
        assert_eq!(profile_dir_name(odd, 2), "Prod-A");

        // Only an all-dashes result falls back to the index.
        let dots = std::path::Path::new("/home/u/.hermes/profiles/.../state.db");
        assert_eq!(profile_dir_name(dots, 3), "profile-3");
    }

    // ── agents.selected ─────────────────────────────────────────────────────

    /// Process-wide environment set for one test and restored after it, so a
    /// developer's own `HERMES_HOME` or extra-path overrides cannot change what
    /// the collector builds — and the test cannot leave them changed either.
    struct EnvGuard(Vec<(String, Option<std::ffi::OsString>)>);

    impl EnvGuard {
        fn new(set: &[(&str, &std::path::Path)], remove: &[String]) -> Self {
            let mut saved = Vec::new();
            for (key, value) in set {
                saved.push((key.to_string(), std::env::var_os(key)));
                // SAFETY: serialised by `test_env::lock_env`, held by the caller.
                unsafe { std::env::set_var(key, value) };
            }
            for key in remove {
                saved.push((key.clone(), std::env::var_os(key)));
                unsafe { std::env::remove_var(key) };
            }
            EnvGuard(saved)
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            // In reverse, so a key named twice ends at its original value.
            for (key, value) in self.0.iter().rev() {
                unsafe {
                    match value {
                        Some(v) => std::env::set_var(key, v),
                        None => std::env::remove_var(key),
                    }
                }
            }
        }
    }

    /// The task names `collector_tasks` builds for `config` (the body of
    /// config.json), in a scratch home whose Hermes root holds `profiles`.
    fn task_names(config: &str, profiles: &[&str]) -> Vec<String> {
        task_names_with_home(config, profiles, |_| {})
    }

    /// As `task_names`, with a callback that populates the scratch user home
    /// before the collector is built.
    fn task_names_with_home(
        config: &str,
        profiles: &[&str],
        setup_home: impl FnOnce(&std::path::Path),
    ) -> Vec<String> {
        let _env = crate::test_env::lock_env();
        let base = std::env::temp_dir().join(format!(
            "failproofaid-tasks-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let fp = base.join("fp");
        let home = base.join("home");
        let hermes = home.join(".hermes");
        std::fs::create_dir_all(&fp).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        for profile in profiles {
            std::fs::create_dir_all(hermes.join("profiles").join(profile)).unwrap();
        }
        setup_home(&home);
        let creds = fp.join("credentials.json");
        std::fs::write(
            &creds,
            r#"{"ingest":{"url":"http://127.0.0.1:9/v1/events","key":"k"}}"#,
        )
        .unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&creds, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        std::fs::write(fp.join("config.json"), config).unwrap();

        let mut cleared: Vec<String> = HARNESS_KEYS
            .iter()
            .map(|h| format!("FAILPROOFAI_{}_EXTRA_PATHS", h.to_ascii_uppercase()))
            .collect();
        cleared.push("FAILPROOFAI_INGEST_KEY".into());
        cleared.push("FAILPROOFAI_INGEST_URL".into());
        cleared.push("CLAUDE_CONFIG_DIR".into());
        cleared.push("CLAUDE_PROJECTS_PATH".into());
        let names = {
            let _vars = EnvGuard::new(
                &[
                    ("FAILPROOFAI_HOME", fp.as_path()),
                    ("HOME", home.as_path()),
                    ("HERMES_HOME", hermes.as_path()),
                ],
                &cleared,
            );
            collector_tasks(current_collector_config())
                .into_iter()
                .map(|task| task.name)
                .collect()
        };
        std::fs::remove_dir_all(&base).ok();
        names
    }

    fn write_hooked_claude_profile(home: &std::path::Path, dir: &str) {
        let profile = home.join(dir);
        std::fs::create_dir_all(&profile).unwrap();
        std::fs::write(
            profile.join("settings.json"),
            r#"{"hooks":{"PreToolUse":[{"hooks":[{"command":"failproofai --hook PreToolUse"}]}]}}"#,
        )
        .unwrap();
    }

    /// `config.json` with session capture on, an extra path for each of
    /// claude, openclaw, codex and hermes, and `agents` as given (`None` omits
    /// the key altogether).
    fn config_with_agents(agents: Option<&str>) -> String {
        let agents = agents
            .map(|a| format!(r#""agents":{a},"#))
            .unwrap_or_default();
        format!(
            r#"{{{agents}"collector":{{"sessions":true,"hooks":true,"sources":{{
                "claude":{{"extra_paths":["work=/srv/work"]}},
                "openclaw":{{"extra_paths":["lab=/srv/lab"]}},
                "codex":{{"extra_paths":["box=/srv/box"]}},
                "hermes":{{"extra_paths":["team=/srv/team.db"]}}
            }}}}}}"#
        )
    }

    fn count(names: &[String], name: &str) -> usize {
        names.iter().filter(|n| *n == name).count()
    }

    #[test]
    fn with_no_agents_key_every_source_and_extra_path_starts() {
        // The regression this whole feature must not cause: every config
        // written before `agents` existed collects exactly what it did.
        let names = task_names(&config_with_agents(None), &["prod"]);
        let mut expected: Vec<String> = [
            "health",
            "hook-activity",
            "hook-watch",
            "claude",
            "claude:work",
            "claude-subagent",
            "claude-subagent:work",
            "codex",
            "codex:box",
            "copilot",
            "openclaw",
            "openclaw:lab",
            "openclaw-sqlite",
            "openclaw-sqlite:lab",
            "pi",
            "factory",
            "antigravity",
            "cursor",
            "goose",
            "opencode",
            "devin",
            // One per profile database (the root and `prod`), then the extra.
            "hermes",
            "hermes",
            "hermes:team",
            "spool-watcher",
            "spool-sweeper",
            // SDK OTEL batches drain even when the TCP relay is off.
            "otlp-delivery",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let mut got = names.clone();
        expected.sort();
        got.sort();
        assert_eq!(got, expected);

        // A cleared or `seen`-only object means the same as no key at all.
        for agents in [r#"null"#, r#"{"seen":["claude"]}"#, r#"{"selected":null}"#] {
            let mut again = task_names(&config_with_agents(Some(agents)), &["prod"]);
            again.sort();
            assert_eq!(again, expected, "agents = {agents}");
        }
    }

    #[test]
    fn a_hooked_claude_profile_is_collected_as_a_labelled_extra_path() {
        let names = task_names_with_home(&config_with_agents(None), &[], |home| {
            write_hooked_claude_profile(home, ".claude-work");
        });
        assert_eq!(count(&names, "claude:claude-work"), 1, "{names:?}");
        assert_eq!(
            count(&names, "claude-subagent:claude-work"),
            1,
            "subagent transcripts share the profile's root: {names:?}"
        );
    }

    #[test]
    fn a_claude_profile_already_added_with_add_path_is_not_collected_twice() {
        let config = config_with_agents(None).replace(
            r#""claude":{"extra_paths":["work=/srv/work"]}"#,
            r#""claude":{"extra_paths":["work=~/.claude-work/projects"]}"#,
        );
        let names = task_names_with_home(&config, &[], |home| {
            write_hooked_claude_profile(home, ".claude-work");
        });
        assert_eq!(count(&names, "claude:work"), 1, "{names:?}");
        assert_eq!(count(&names, "claude-subagent:work"), 1, "{names:?}");
        assert_eq!(
            count(&names, "claude:claude-work"),
            0,
            "the discovered profile overlaps the configured path: {names:?}"
        );
        assert_eq!(count(&names, "claude-subagent:claude-work"), 0);
    }

    #[test]
    fn a_hooked_claude_profile_respects_collection_off() {
        let setup = |home: &std::path::Path| write_hooked_claude_profile(home, ".claude-work");
        let global_off =
            config_with_agents(None).replace(r#""sessions":true"#, r#""sessions":false"#);
        let names = task_names_with_home(&global_off, &[], setup);
        assert_eq!(count(&names, "claude"), 0, "{names:?}");
        assert_eq!(count(&names, "claude:claude-work"), 0, "{names:?}");
        assert_eq!(count(&names, "claude-subagent:claude-work"), 0, "{names:?}");

        let per_agent_off = config_with_agents(None).replace(
            r#""sessions":true"#,
            r#""sessions":true,"agents":{"claude":{"sessions":false}}"#,
        );
        let names = task_names_with_home(&per_agent_off, &[], setup);
        assert_eq!(count(&names, "claude"), 0, "{names:?}");
        assert_eq!(count(&names, "claude:claude-work"), 0, "{names:?}");
        assert_eq!(count(&names, "claude-subagent:claude-work"), 0, "{names:?}");

        let unselected = config_with_agents(Some(r#"{"selected":["codex"]}"#));
        let names = task_names_with_home(&unselected, &[], setup);
        assert_eq!(count(&names, "claude"), 0, "{names:?}");
        assert_eq!(count(&names, "claude:claude-work"), 0, "{names:?}");
        assert_eq!(count(&names, "claude-subagent:claude-work"), 0, "{names:?}");
    }

    #[test]
    fn claude_projects_root_honours_claude_config_dir_and_projects_path() {
        let _env = crate::test_env::lock_env();
        let base = std::env::temp_dir().join(format!(
            "failproofaid-claude-root-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let home = base.join("home");
        let work = base.join("work");
        let custom = base.join("custom");
        {
            let _vars = EnvGuard::new(
                &[
                    ("HOME", home.as_path()),
                    ("CLAUDE_CONFIG_DIR", work.as_path()),
                ],
                &["CLAUDE_PROJECTS_PATH".to_string()],
            );
            assert_eq!(claude_projects_root(), work.join("projects"));
        }
        {
            let _vars = EnvGuard::new(
                &[
                    ("HOME", home.as_path()),
                    ("CLAUDE_CONFIG_DIR", std::path::Path::new("   ")),
                ],
                &["CLAUDE_PROJECTS_PATH".to_string()],
            );
            assert_eq!(
                claude_projects_root(),
                home.join(".claude").join("projects")
            );
        }
        {
            let _vars = EnvGuard::new(
                &[
                    ("HOME", home.as_path()),
                    ("CLAUDE_CONFIG_DIR", work.as_path()),
                    ("CLAUDE_PROJECTS_PATH", custom.as_path()),
                ],
                &[],
            );
            assert_eq!(claude_projects_root(), custom);
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn an_unselected_agents_tasks_do_not_start_including_its_extra_paths_and_profiles() {
        let names = task_names(
            &config_with_agents(Some(r#"{"selected":["codex"],"seen":["codex","claude"]}"#)),
            &["prod"],
        );
        let mut got = names.clone();
        got.sort();
        assert_eq!(
            got,
            [
                "codex",
                "codex:box",
                "health",
                "hook-activity",
                "hook-watch",
                "otlp-delivery",
                "spool-sweeper",
                "spool-watcher",
            ],
            "only codex, its extra path, and what belongs to no agent"
        );
        // Spelled out, because each is a separate way to get this wrong.
        assert_eq!(
            count(&names, "claude:work"),
            0,
            "an extra path of an untraced agent"
        );
        assert_eq!(
            count(&names, "openclaw-sqlite"),
            0,
            "the SQLite half of OpenClaw"
        );
        assert_eq!(count(&names, "hermes"), 0, "every Hermes profile");
        assert_eq!(count(&names, "hermes:team"), 0);
    }

    #[test]
    fn a_selected_agent_brings_every_source_the_table_gives_it() {
        let names = task_names(
            &config_with_agents(Some(r#"{"selected":["claude","openclaw","hermes"]}"#)),
            &["prod"],
        );
        for name in [
            "claude",
            "claude:work",
            "claude-subagent",
            "claude-subagent:work",
            "openclaw",
            "openclaw:lab",
            "openclaw-sqlite",
            "openclaw-sqlite:lab",
            "hermes:team",
        ] {
            assert_eq!(count(&names, name), 1, "{name} did not start: {names:?}");
        }
        assert_eq!(count(&names, "hermes"), 2, "both Hermes profile databases");
        for name in ["codex", "codex:box", "goose", "copilot"] {
            assert_eq!(count(&names, name), 0, "{name} started: {names:?}");
        }
    }

    #[test]
    fn an_empty_selection_still_collects_what_belongs_to_no_agent() {
        // Hook decisions are one CLI-agnostic store, and the SDK spool is the
        // user's own agents; neither is anybody's to untick.
        let mut names = task_names(&config_with_agents(Some(r#"{"selected":[]}"#)), &[]);
        names.sort();
        assert_eq!(
            names,
            [
                "health",
                "hook-activity",
                "hook-watch",
                "otlp-delivery",
                "spool-sweeper",
                "spool-watcher"
            ]
        );
    }

    #[test]
    fn an_unusable_selection_collects_everything_as_the_cli_reads_it() {
        // `readAgents` in fp-config.ts reads a garbage value as absent — "a
        // broken file can never quietly switch tracing off" — and the two halves
        // must agree about what one file means.
        let everything = task_names(&config_with_agents(None), &[]).len();
        for agents in [r#""claude""#, r#"["claude"]"#, r#"{"selected":"claude"}"#] {
            let names = task_names(&config_with_agents(Some(agents)), &[]);
            assert_eq!(names.len(), everything, "agents = {agents}");
        }
    }

    #[test]
    fn every_task_the_collector_builds_has_a_row_in_the_agent_table() {
        // A source missing from the table would be started on every machine
        // with no selection and on none with one — silently either way.
        let infrastructure = [
            "health",
            "hook-activity",
            "hook-watch",
            "spool-watcher",
            "spool-sweeper",
            "otlp-delivery",
            "otlp-relay",
        ];
        for name in task_names(&config_with_agents(None), &["prod"]) {
            let source = name.split(':').next().unwrap();
            assert!(
                infrastructure.contains(&source) || agents::owner_of(source).is_some(),
                "task {name:?} has no row in agents::SOURCES"
            );
        }
        // hook-activity's cursor directory is `hooks`, the table's shared row.
        assert_eq!(agents::owner_of("hooks"), Some(agents::Owner::Shared));
    }

    #[test]
    fn the_agent_table_names_exactly_the_harness_keys() {
        // HARNESS_KEYS is what `harness add-path` accepts and what the TS side
        // mirrors; the table is what the selection and the rewind resolve
        // through. An agent in one and not the other is a selection that
        // silently selects nothing.
        let mut keys: Vec<&str> = HARNESS_KEYS.to_vec();
        let mut table = agents::known_agents();
        keys.sort_unstable();
        table.sort_unstable();
        assert_eq!(keys, table);
    }

    #[test]
    fn the_rewind_classifies_hermes_stores_the_way_the_collector_names_them() {
        let _env = crate::test_env::lock_env();
        let base = std::env::temp_dir().join(format!(
            "failproofaid-hermes-labels-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let home = base.join("home");
        let hermes = home.join(".hermes");
        std::fs::create_dir_all(hermes.join("profiles").join("prod")).unwrap();
        let labels = {
            let _vars = EnvGuard::new(
                &[("HOME", home.as_path()), ("HERMES_HOME", hermes.as_path())],
                &["FAILPROOFAI_HERMES_EXTRA_PATHS".to_string()],
            );
            let settings: fpai_collect::Settings = serde_json::from_str(
                r#"{"sources":{"hermes":{"extra_paths":[
                    "team=/srv/team.db", "prod=/srv/other.db", "/srv/.hermes-2/state.db"
                ]}}}"#,
            )
            .unwrap();
            hermes_extra_labels(&settings)
        };
        // `prod` is refused because a profile owns that directory — so the
        // `hermes/prod` store is a profile's, and a user backfill must leave it.
        assert_eq!(
            labels,
            std::collections::BTreeSet::from(["team".to_string(), "state-db".to_string()])
        );
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn the_selection_journal_lines_say_what_is_and_is_not_collected() {
        let selection = |ids: &[&str]| fpai_collect::AgentSelection {
            selected: Some(ids.iter().map(|s| s.to_string()).collect()),
            unusable: false,
        };

        assert_eq!(
            selection_warning(&fpai_collect::AgentSelection::default()),
            None
        );
        assert_eq!(selection_warning(&selection(&["claude"])), None);
        let one = selection_warning(&selection(&["claude", "claud"])).unwrap();
        assert!(
            one.starts_with(
                "[failproofaid] agents.selected names claud, which has no collector source"
            ),
            "{one}"
        );
        assert!(one.contains("Known: claude, codex, copilot"), "{one}");
        let two = selection_warning(&selection(&["claud", "codx"])).unwrap();
        assert!(two.contains("names claud, codx, which have no"), "{two}");
        let garbage = fpai_collect::AgentSelection {
            selected: None,
            unusable: true,
        };
        assert!(
            selection_warning(&garbage)
                .unwrap()
                .contains("ignored and every agent is collected")
        );

        assert_eq!(
            selection_summary(&fpai_collect::AgentSelection::default()),
            None
        );
        assert_eq!(
            selection_summary(&selection(&["hermes", "claude"])).unwrap(),
            "[failproofaid] agents.selected: collecting sessions from claude, hermes; not \
             traced: codex, copilot, openclaw, pi, factory, antigravity, cursor, goose, \
             opencode, devin"
        );
        assert_eq!(
            selection_summary(&selection(&[])).unwrap(),
            "[failproofaid] agents.selected: collecting sessions from no agent; not traced: \
             claude, codex, copilot, openclaw, pi, factory, antigravity, cursor, goose, \
             opencode, devin, hermes"
        );

        assert_eq!(idle_extra_paths_line("codex", 0), None);
        assert_eq!(
            idle_extra_paths_line("codex", 1).unwrap(),
            "[failproofaid] codex is not traced; its 1 extra capture path is idle"
        );
        assert_eq!(
            idle_extra_paths_line("hermes", 3).unwrap(),
            "[failproofaid] hermes is not traced; its 3 extra capture paths are idle"
        );
    }

    #[test]
    fn the_source_gate_resolves_windows_per_agent() {
        let selection = fpai_collect::AgentSelection {
            selected: Some(vec!["claude".into(), "openclaw".into()]),
            unusable: false,
        };
        let mut windows = backfill::Windows::new();
        let now = std::time::SystemTime::now();
        windows.apply(
            backfill::Kind::User {
                since: now - Duration::from_secs(30 * 86_400),
            },
            &["claude"],
            now,
        );
        let gate = SourceGate {
            selection: &selection,
            windows,
        };
        assert!(gate.traced("claude-subagent"));
        assert!(gate.traced("openclaw-sqlite"));
        assert!(!gate.traced("codex"));
        assert!(gate.traced("hooks"), "the shared store is never gated");
        // The subagent source shares claude's window; nobody else gets it.
        assert_eq!(gate.since_days("claude"), Some(31));
        assert_eq!(gate.since_days("claude-subagent"), Some(31));
        assert_eq!(gate.since_days("openclaw-sqlite"), Some(7));
        assert_eq!(gate.since_days("codex"), Some(7));
    }
}
