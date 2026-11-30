//! The real daemon binary serves the Self Reports MCP endpoint without any
//! ingest credential (an OSS machine), and a busy port never costs the
//! enforcement socket.
use std::io::BufRead;
use std::net::TcpListener;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use fpai_ipc::{ClientMessage, PROTOCOL_VERSION, ServerMessage, read_message, write_message};

struct Daemon {
    child: Child,
    home: PathBuf,
    log: Arc<Mutex<String>>,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

fn spawn(port: u16) -> Daemon {
    let home = std::env::temp_dir().join(format!(
        "fpai-self-report-daemon-{}",
        fpai_collect::uploader::new_request_id()
    ));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(
        home.join("config.json"),
        r#"{"telemetry":{"enabled":false},"audit":{"auto":false}}"#,
    )
    .unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_failproofaid"))
        .env("HOME", &home)
        .env("FAILPROOFAI_HOME", &home)
        .env(
            "FAILPROOFAI_DAEMON_SOCKET",
            home.join("run/failproofaid.sock"),
        )
        .env("FAILPROOFAI_TELEMETRY_DISABLED", "1")
        .env("FAILPROOFAI_SELF_REPORT_PORT", port.to_string())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let log = Arc::new(Mutex::new(String::new()));
    let sink = log.clone();
    let pipe = child.stderr.take().unwrap();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(pipe).lines().map_while(Result::ok) {
            let mut log = sink.lock().unwrap();
            log.push_str(&line);
            log.push('\n');
        }
    });
    Daemon { child, home, log }
}

fn wait(what: &str, predicate: impl Fn() -> bool) {
    let start = Instant::now();
    while !predicate() {
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "timed out: {what}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn ping(daemon: &Daemon) -> ServerMessage {
    let mut stream = UnixStream::connect(daemon.home.join("run/failproofaid.sock")).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    write_message(
        &mut stream,
        &ClientMessage::Ping {
            protocol_version: PROTOCOL_VERSION,
        },
    )
    .unwrap();
    let response: ServerMessage = read_message(&mut stream).unwrap();
    assert!(matches!(response, ServerMessage::Pong { .. }));
    response
}

fn pong_self_report(daemon: &Daemon) -> Option<fpai_ipc::SelfReportServer> {
    match ping(daemon) {
        ServerMessage::Pong { self_report, .. } => self_report,
        other => panic!("{other:?}"),
    }
}

fn initialize(port: u16) -> Option<serde_json::Value> {
    reqwest::blocking::Client::new()
        .post(format!("http://127.0.0.1:{port}/mcp"))
        .header("Content-Type", "application/json")
        .body(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#)
        .send()
        .ok()
        .and_then(|r| r.json::<serde_json::Value>().ok())
}

fn free_port() -> u16 {
    TcpListener::bind(("127.0.0.1", 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[test]
fn an_oss_daemon_serves_the_report_tool() {
    let port = free_port();
    let daemon = spawn(port);
    fpai_collect::self_report::write_settings(
        &daemon.home.join("self-report.json"),
        &fpai_collect::self_report::Settings {
            version: 1,
            enabled: true,
            source: "local".into(),
            categories: fpai_collect::self_report::default_categories(),
            guidance: None,
            mcp: fpai_collect::self_report::McpEndpoint::on_port(port),
            updated_at: "2026-11-25T10:00:00Z".into(),
            enrolment: None,
        },
    )
    .unwrap();
    let client = reqwest::blocking::Client::new();
    let url = format!("http://127.0.0.1:{port}/mcp");
    let list = || {
        client
            .post(&url)
            .header("Content-Type", "application/json")
            .body(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
            .send()
            .ok()
            .and_then(|r| r.json::<serde_json::Value>().ok())
    };
    wait("the MCP endpoint", || list().is_some());
    let reply = list().unwrap();
    assert_eq!(reply["result"]["tools"][0]["name"], "report");
    let call = client
        .post(&url)
        .body(r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"report","arguments":{"category":"looping","detail":"d"}}}"#)
        .send()
        .unwrap()
        .json::<serde_json::Value>()
        .unwrap();
    assert_eq!(call["result"]["content"][0]["text"], "Recorded.");
    ping(&daemon);
    // OSS: the daemon never writes the settings file itself.
    let written =
        fpai_collect::self_report::read_settings(&daemon.home.join("self-report.json")).unwrap();
    assert_eq!(written.source, "local");
}

#[test]
fn a_busy_self_report_port_never_costs_the_enforcement_socket() {
    let holder = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = holder.local_addr().unwrap().port();
    let mut daemon = spawn(port);
    wait("the busy-port warning", || {
        daemon
            .log
            .lock()
            .unwrap()
            .contains("Self Reports MCP server off")
    });
    wait("the socket", || {
        daemon.home.join("run/failproofaid.sock").exists()
    });
    ping(&daemon);
    std::thread::sleep(Duration::from_millis(300));
    assert!(daemon.child.try_wait().unwrap().is_none(), "still running");
    assert_eq!(
        daemon
            .log
            .lock()
            .unwrap()
            .matches("Self Reports MCP server off")
            .count(),
        1,
        "logged once, not restarted in a loop"
    );
    drop(holder);
}

/// Two daemons with separate homes and one port: the second's bind fails. Its
/// pong must say it serves no MCP endpoint, and the first's pong must name the
/// instance that answers the port, so a client of the second never takes the
/// first's endpoint for its own.
#[test]
fn the_pong_names_the_daemon_that_holds_the_mcp_port() {
    let port = free_port();
    let first = spawn(port);
    wait("the first daemon's MCP endpoint", || {
        initialize(port).is_some()
    });
    wait("the first daemon's socket", || {
        first.home.join("run/failproofaid.sock").exists()
    });
    let served = initialize(port).unwrap();
    let id = served["result"]["serverInfo"]["instanceId"]
        .as_str()
        .expect("an instanceId")
        .to_string();
    let mine = pong_self_report(&first).expect("the first daemon serves MCP");
    assert_eq!(mine.instance_id, id);
    assert_eq!(mine.port, port);

    let second = spawn(port);
    wait("the second daemon's busy-port warning", || {
        second
            .log
            .lock()
            .unwrap()
            .contains("Self Reports MCP server off")
    });
    wait("the second daemon's socket", || {
        second.home.join("run/failproofaid.sock").exists()
    });
    assert_eq!(pong_self_report(&second), None);
    // The port still answers, as the first daemon.
    assert_eq!(
        initialize(port).unwrap()["result"]["serverInfo"]["instanceId"],
        id.as_str()
    );
}

/// Every Self Reports MCP event lands in the daemon's log: the HTTP server's
/// own, and a stdio server's sent over the socket (`selfReportLog`, one-way:
/// no reply). The preview is scrubbed of secrets and cut short; nothing else
/// of the detail is logged.
#[test]
fn self_report_mcp_events_reach_the_daemon_log() {
    let port = free_port();
    let daemon = spawn(port);
    fpai_collect::self_report::write_settings(
        &daemon.home.join("self-report.json"),
        &fpai_collect::self_report::Settings {
            version: 1,
            enabled: true,
            source: "local".into(),
            categories: fpai_collect::self_report::default_categories(),
            guidance: None,
            mcp: fpai_collect::self_report::McpEndpoint::on_port(port),
            updated_at: "2026-11-25T10:00:00Z".into(),
            enrolment: None,
        },
    )
    .unwrap();
    wait("the MCP endpoint", || initialize(port).is_some());
    wait("the socket", || {
        daemon.home.join("run/failproofaid.sock").exists()
    });
    let secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH";
    let detail =
        format!("the key {secret} was rejected with a 401 and everything after this point is long");
    let call = serde_json::json!({
        "jsonrpc": "2.0", "id": 3, "method": "tools/call",
        "params": {"name": "report", "arguments": {"category": "not_a_category", "detail": detail}}
    });
    let client = reqwest::blocking::Client::new();
    let url = format!("http://127.0.0.1:{port}/mcp?agent=copilot");
    for body in [
        serde_json::json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
        call,
    ] {
        let reply = client
            .post(&url)
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .unwrap();
        assert!(reply.status().is_success());
    }
    wait("the HTTP tools/call line", || {
        daemon
            .log
            .lock()
            .unwrap()
            .contains("Self Reports MCP tools/call over http agent=copilot outcome=recorded")
    });

    // A stdio server's event, over the socket.
    let mut stream = UnixStream::connect(daemon.home.join("run/failproofaid.sock")).unwrap();
    write_message(
        &mut stream,
        &ClientMessage::SelfReportLog {
            protocol_version: PROTOCOL_VERSION,
            event: fpai_ipc::SelfReportLogEvent {
                event: "tools/call".into(),
                agent: Some("hermes".into()),
                transport: Some("stdio".into()),
                outcome: Some("recorded".into()),
                category: Some("looping".into()),
                known_category: Some(true),
                session: Some("sess-42".into()),
                preview: Some(detail.clone()),
                ..Default::default()
            },
        },
    )
    .unwrap();
    // No reply: the daemon closes the connection.
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut buf = [0u8; 1];
    assert_eq!(std::io::Read::read(&mut stream, &mut buf).unwrap(), 0);
    wait("the stdio tools/call line", || {
        daemon
            .log
            .lock()
            .unwrap()
            .contains("Self Reports MCP tools/call over stdio agent=hermes outcome=recorded")
    });
    // The socket still answers after it.
    ping(&daemon);

    let log = daemon.log.lock().unwrap().clone();
    assert!(
        log.contains("Self Reports MCP tools/list over http agent=copilot"),
        "{log}"
    );
    assert!(log.contains("session=sess-42"), "{log}");
    // An unlisted category is a warning; a listed one is not.
    let http_line = log
        .lines()
        .find(|l| l.contains("over http agent=copilot outcome=recorded"))
        .unwrap();
    assert!(http_line.contains("WARN"), "{http_line}");
    // Recorded under the category it resolves to (the 401), naming what was sent.
    assert!(
        http_line.contains("category=\"invalid_tool_or_credential\" inferred_category=true raw_category=\"not_a_category\""),
        "{http_line}"
    );
    let stdio_line = log
        .lines()
        .find(|l| l.contains("over stdio agent=hermes"))
        .unwrap();
    assert!(stdio_line.contains("INFO"), "{stdio_line}");
    assert!(!log.contains(secret), "the key reached the log:\n{log}");
    assert!(!log.contains("everything after this point"), "{log}");
}

/// F18 round 2: a JWT that starts inside the 40-character preview and runs
/// past the 2,000-character report cut is scrubbed from the daemon log over
/// both transports (HTTP: the daemon's own server; stdio: the frame the stdio
/// server now sends with the detail as sent).
#[test]
fn a_jwt_straddling_the_report_cut_never_reaches_the_daemon_log() {
    let port = free_port();
    let daemon = spawn(port);
    fpai_collect::self_report::write_settings(
        &daemon.home.join("self-report.json"),
        &fpai_collect::self_report::Settings {
            version: 1,
            enabled: true,
            source: "local".into(),
            categories: fpai_collect::self_report::default_categories(),
            guidance: None,
            mcp: fpai_collect::self_report::McpEndpoint::on_port(port),
            updated_at: "2026-11-25T10:00:00Z".into(),
            enrolment: None,
        },
    )
    .unwrap();
    wait("the MCP endpoint", || initialize(port).is_some());
    wait("the socket", || {
        daemon.home.join("run/failproofaid.sock").exists()
    });
    let jwt = format!(
        "eyJhbGciOiJIUzI1NiJ9.eyJ{}.{}",
        "a".repeat(2500),
        "b".repeat(43)
    );
    let detail = format!("token {jwt} rejected");
    let call = serde_json::json!({
        "jsonrpc": "2.0", "id": 3, "method": "tools/call",
        "params": {"name": "report", "arguments": {"category": "looping", "detail": detail}}
    });
    let reply = reqwest::blocking::Client::new()
        .post(format!("http://127.0.0.1:{port}/mcp?agent=copilot"))
        .header("Content-Type", "application/json")
        .body(call.to_string())
        .send()
        .unwrap();
    assert!(reply.status().is_success());
    wait("the HTTP tools/call line", || {
        daemon
            .log
            .lock()
            .unwrap()
            .contains("Self Reports MCP tools/call over http agent=copilot outcome=recorded")
    });
    let mut stream = UnixStream::connect(daemon.home.join("run/failproofaid.sock")).unwrap();
    write_message(
        &mut stream,
        &ClientMessage::SelfReportLog {
            protocol_version: PROTOCOL_VERSION,
            event: fpai_ipc::SelfReportLogEvent {
                event: "tools/call".into(),
                agent: Some("claude".into()),
                transport: Some("stdio".into()),
                outcome: Some("recorded".into()),
                category: Some("looping".into()),
                known_category: Some(true),
                preview: Some(detail.clone()),
                ..Default::default()
            },
        },
    )
    .unwrap();
    wait("the stdio tools/call line", || {
        daemon
            .log
            .lock()
            .unwrap()
            .contains("Self Reports MCP tools/call over stdio agent=claude outcome=recorded")
    });
    let log = daemon.log.lock().unwrap().clone();
    assert!(
        !log.contains("eyJhbGci"),
        "a JWT prefix reached the log:\n{log}"
    );
    assert!(log.matches("[redacted:").count() >= 2, "{log}");
}
