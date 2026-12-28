//! Sessions Cloud refuses over the plan limit, against a stand-in Cloud that
//! answers as the real one does.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use fpai_collect::{Delivery, Shutdown, UploadError, Uploader, delivery};
use serde_json::{Value, json};
use wiremock::matchers::method;
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

/// An organization with room for `room` more sessions.
#[derive(Default)]
struct Org {
    room: usize,
    admitted: BTreeSet<String>,
    expired: BTreeSet<String>,
    stored: Vec<String>,
    requests: usize,
}

#[derive(Clone, Default)]
struct Cloud(Arc<Mutex<Org>>);

impl Cloud {
    fn with_room(room: usize) -> Self {
        let cloud = Cloud::default();
        cloud.0.lock().unwrap().room = room;
        cloud
    }
    fn set<T>(&self, change: impl FnOnce(&mut Org) -> T) -> T {
        change(&mut self.0.lock().unwrap())
    }
    /// What it stored, each event once: the real one drops a byte-identical repeat.
    fn stored(&self) -> BTreeSet<String> {
        self.set(|org| org.stored.iter().cloned().collect())
    }
    fn requests(&self) -> usize {
        self.set(|org| org.requests)
    }
}

impl Respond for Cloud {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let mut org = self.0.lock().unwrap();
        org.requests += 1;
        let (mut accepted, mut skipped) = (0, 0);
        let (mut refused, mut expired) = (BTreeSet::new(), BTreeSet::new());
        for line in std::str::from_utf8(&request.body).unwrap().lines() {
            let id = serde_json::from_str::<Value>(line)
                .ok()
                .and_then(|e| Some(e["session_id"].as_str()?.to_string()));
            let Some(id) = id else {
                skipped += 1;
                continue;
            };
            if org.expired.contains(&id) {
                expired.insert(id);
                continue;
            }
            if !org.admitted.contains(&id) {
                if org.room == 0 {
                    refused.insert(id);
                    continue;
                }
                org.room -= 1;
                org.admitted.insert(id);
            }
            org.stored.push(line.to_string());
            accepted += 1;
        }
        let mut body = json!({ "accepted": accepted, "skipped": skipped });
        if !expired.is_empty() {
            body["expired"] = json!(expired);
        }
        if refused.is_empty() {
            return ResponseTemplate::new(200).set_body_json(body);
        }
        body["error"] = json!("plan_session_limit");
        // "a" expires first, "b" next: the order the pool asks in.
        body["refused"] = refused
            .iter()
            .map(|id| {
                let day = 1 + id.bytes().next().unwrap_or(b'a') % 26;
                json!({ "session_id": id, "expires_at": format!("2099-01-{day:02}T00:00:00Z") })
            })
            .collect();
        ResponseTemplate::new(429)
            .insert_header("Retry-After", "0")
            .set_body_json(body)
    }
}

struct Machine {
    state: PathBuf,
    server: MockServer,
}

impl Machine {
    async fn new(answer: impl Respond + 'static) -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let state = std::env::temp_dir().join(format!(
            "fpai-held-e2e-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::remove_dir_all(&state).ok();
        fs::create_dir_all(state.join("spool")).unwrap();
        let machine = Machine {
            state,
            server: MockServer::start().await,
        };
        machine.answer(answer).await;
        machine
    }
    async fn answer(&self, answer: impl Respond + 'static) {
        self.server.reset().await;
        Mock::given(method("POST"))
            .respond_with(answer)
            .mount(&self.server)
            .await;
    }
    fn uploader(&self) -> Uploader {
        Uploader::new(self.server.uri(), "k".into(), self.state.join("failed"))
            .unwrap()
            .with_retry_base(Duration::from_millis(1))
    }
    fn spool(&self, name: &str, lines: &[String]) -> PathBuf {
        let path = self.state.join("spool").join(name);
        fs::write(&path, lines.concat()).unwrap();
        path
    }
    fn files(&self, dir: &str) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.state.join(dir))
            .into_iter()
            .flatten()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
}

impl Machine {
    /// Sessions waiting on this machine.
    fn held(&self) -> usize {
        let names = self.files("held");
        names.iter().filter(|n| n.contains('-')).count()
    }
}

impl Drop for Machine {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.state).ok();
    }
}

fn event(id: &str, n: u32) -> String {
    format!("{{\"session_id\":\"{id}\",\"type\":\"tool_use\",\"n\":{n}}}\n")
}
fn trimmed(lines: &[String]) -> BTreeSet<String> {
    lines.iter().map(|l| l.trim_end().to_string()).collect()
}

/// Run the real sweeper as `failproofai flush` does, until `done`.
async fn flush_until(up: Uploader, machine: &Path, done: impl Fn() -> bool) {
    let stop = Arc::new(AtomicBool::new(false));
    let sweeper = tokio::spawn(delivery::sweep(
        Arc::new(Delivery::new(Arc::new(up))),
        vec![machine.join("spool")],
        machine.join("failed"),
        Shutdown::for_test(stop.clone()),
        Arc::new(AtomicBool::new(true)),
    ));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    stop.store(true, Ordering::SeqCst);
    tokio::time::timeout(Duration::from_secs(10), sweeper)
        .await
        .expect("the sweeper stops")
        .unwrap()
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_session_waits_here_and_the_rest_of_its_batch_is_delivered() {
    let cloud = Cloud::with_room(1);
    let machine = Machine::new(cloud.clone()).await;
    let up = machine.uploader();

    let batch = machine.spool(
        "hooks-1.jsonl",
        &[event("ok", 1), event("a", 1), event("ok", 2)],
    );
    up.upload_file(&batch).await.unwrap();
    assert!(!batch.exists());
    assert_eq!(cloud.stored(), trimmed(&[event("ok", 1), event("ok", 2)]));
    assert_eq!(
        cloud.requests(),
        1,
        "nothing is re-sent when the counts agree"
    );
    assert_eq!(
        machine.files("failed"),
        [""; 0],
        "being over the limit is no failure"
    );
    assert_eq!(
        (
            machine.held(),
            up.metrics().accepted_total.load(Ordering::Relaxed)
        ),
        (1, 2)
    );

    // Its next events join it without a request; others are sent as ever.
    let alone = machine.spool("claude-2.jsonl", &[event("a", 2)]);
    assert!(
        !up.upload_file(&alone).await.unwrap(),
        "Cloud said nothing about this key"
    );
    assert!(!alone.exists());
    assert_eq!(cloud.requests(), 1);
    let mixed = machine.spool("claude-3.jsonl", &[event("a", 3), event("ok", 3)]);
    up.upload_file(&mixed).await.unwrap();
    assert_eq!(cloud.requests(), 2);
    assert!(cloud.stored().contains(event("ok", 3).trim_end()));

    // Still no room: one question, one event, and it goes on waiting.
    assert!(!up.probe_held().await.unwrap());
    let asked = machine.server.received_requests().await.unwrap();
    assert_eq!(asked.last().unwrap().body, event("a", 1).as_bytes());
    assert_eq!(machine.held(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn when_there_is_room_every_held_event_arrives_and_only_as_many_sessions_as_fit() {
    let cloud = Cloud::with_room(0);
    let machine = Machine::new(cloud.clone()).await;
    let sent: Vec<String> = ["a", "b", "c"]
        .iter()
        .flat_map(|id| (0..20).map(move |n| event(id, n)))
        .collect();
    {
        let up = machine.uploader();
        for (n, lines) in sent.chunks(7).enumerate() {
            up.upload_file(&machine.spool(&format!("s-{n}.jsonl"), lines))
                .await
                .unwrap();
        }
        assert_eq!(machine.held(), 3);
        assert!(cloud.stored().is_empty());
    }

    // The daemon restarts, and the organization gets room for two sessions.
    cloud.set(|org| org.room = 2);
    let up = machine.uploader();
    let expected = trimmed(&sent[..40]);
    flush_until(up, &machine.state, || cloud.stored() == expected).await;
    assert_eq!(
        cloud.stored(),
        expected,
        "a and b, whole, closest to expiry first"
    );
    assert_eq!(machine.held(), 1);
    assert_eq!(machine.files("spool"), [""; 0]);
    assert_eq!(machine.files("failed"), [""; 0]);
}

/// Cloud scores a session on what it has when its end arrives, so a session held
/// in several files goes in order, whoever sends them: the watcher or a flush.
#[tokio::test]
async fn a_released_session_arrives_in_the_order_it_was_written() {
    let cloud = Cloud::with_room(1);
    let answer = cloud.clone();
    let slow = move |r: &Request| answer.respond(r).set_delay(Duration::from_millis(40));
    let machine = Machine::new(slow).await;
    let dir = machine
        .state
        .join(format!("held/4070908800-{}", "a".repeat(32)));
    fs::create_dir_all(&dir).unwrap();
    let old = std::time::SystemTime::now() - Duration::from_secs(3600);
    for n in 1..=6 {
        let path = dir.join(format!("{n:06}.jsonl"));
        fs::write(&path, event("long", n)).unwrap();
        let file = fs::File::options().append(true).open(&path).unwrap();
        file.set_modified(old + Duration::from_secs(60 * u64::from(n)))
            .unwrap();
    }

    let stop = Arc::new(AtomicBool::new(false));
    let delivery = Arc::new(Delivery::new(Arc::new(machine.uploader())));
    let spool = vec![machine.state.join("spool")];
    let watcher = tokio::spawn(delivery::watch(
        delivery.clone(),
        spool.clone(),
        Shutdown::for_test(stop.clone()),
    ));
    tokio::time::sleep(Duration::from_millis(300)).await;
    let sweeper = tokio::spawn(delivery::sweep(
        delivery,
        spool,
        machine.state.join("failed"),
        Shutdown::for_test(stop.clone()),
        Arc::new(AtomicBool::new(true)),
    ));
    let deadline = Instant::now() + Duration::from_secs(20);
    while cloud.stored().len() < 6 && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    stop.store(true, Ordering::SeqCst);
    watcher.await.unwrap().unwrap();
    sweeper.await.unwrap().unwrap();

    let mut arrived = cloud.set(|org| org.stored.clone());
    // The question that let it in was its first event, which then comes again.
    arrived.dedup();
    let written: Vec<String> = (1..=6)
        .map(|n| event("long", n).trim_end().into())
        .collect();
    assert_eq!(arrived, written);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_expired_session_is_deleted_here_and_never_sent_again() {
    let cloud = Cloud::with_room(0);
    let machine = Machine::new(cloud.clone()).await;
    let up = machine.uploader();
    up.upload_file(&machine.spool("s-1.jsonl", &[event("a", 1), event("b", 1)]))
        .await
        .unwrap();

    // "a" ran out of time. The probe learns it, then asks about "b".
    cloud.set(|org| org.expired.insert("a".into()));
    assert!(up.probe_held().await.unwrap());
    assert!(!up.probe_held().await.unwrap());
    assert_eq!(machine.held(), 1);

    // An upgrade does not bring it back, nor does a restart.
    cloud.set(|org| org.room = 9);
    let up = machine.uploader();
    let before = cloud.requests();
    let batch = machine.spool("s-2.jsonl", &[event("a", 2)]);
    up.upload_file(&batch).await.unwrap();
    assert!(!batch.exists());
    assert_eq!(cloud.requests(), before);

    // Cloud can also say so in the answer to an ordinary batch.
    cloud.set(|org| org.expired.insert("z".into()));
    up.upload_file(&machine.spool("s-3.jsonl", &[event("z", 1), event("ok", 1)]))
        .await
        .unwrap();
    let before = cloud.requests();
    up.upload_file(&machine.spool("s-4.jsonl", &[event("z", 2)]))
        .await
        .unwrap();
    assert_eq!(cloud.requests(), before);
    assert_eq!(cloud.stored(), trimmed(&[event("ok", 1)]));
    assert_eq!(machine.files("failed"), [""; 0]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_line_cloud_skipped_beside_a_refusal_is_parked_not_lost() {
    let machine = Machine::new(Cloud::with_room(1)).await;
    let up = machine.uploader();
    let batch = machine.spool(
        "s-1.jsonl",
        &[event("ok", 1), "not json\n".into(), event("a", 1)],
    );
    let result = up.upload_file(&batch).await;
    assert!(matches!(
        result,
        Err(UploadError::PartiallySkipped {
            accepted: 1,
            skipped: 1
        })
    ));
    assert_eq!(machine.files("failed"), ["s-1.a1.s1.jsonl"]);
    assert_eq!(machine.held(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn any_other_429_is_still_retried_and_parked() {
    for body in [
        json!({ "error": "ingest_busy" }),
        // Names no session of ours, so it is no answer to this batch.
        json!({ "error": "plan_session_limit", "accepted": 0, "refused": [
            { "session_id": "someone-else", "expires_at": "2099-01-01T00:00:00Z" }
        ]}),
    ] {
        let machine = Machine::new(
            ResponseTemplate::new(429)
                .insert_header("Retry-After", "0")
                .set_body_json(body),
        )
        .await;
        let up = machine.uploader();
        let batch = machine.spool("s-1.jsonl", &[event("a", 1)]);
        assert!(matches!(
            up.upload_file(&batch).await,
            Err(UploadError::Server {
                status: 429,
                attempts: 5
            })
        ));
        assert_eq!(machine.files("failed"), ["s-1.a1.jsonl"]);
        assert_eq!(machine.held(), 0);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_probe_with_no_verdict_changes_nothing() {
    let machine = Machine::new(Cloud::with_room(0)).await;
    let up = machine.uploader();
    up.upload_file(&machine.spool("s-1.jsonl", &[event("a", 1)]))
        .await
        .unwrap();
    for answer in [
        // A login page or a proxy that says yes to everything.
        ResponseTemplate::new(200).set_body_string("<html>"),
        ResponseTemplate::new(307).insert_header("Location", "/login"),
        ResponseTemplate::new(401),
        // A proxy while Cloud is being deployed.
        ResponseTemplate::new(404),
        ResponseTemplate::new(503),
        ResponseTemplate::new(429).set_body_json(json!({ "error": "ingest_busy" })),
    ] {
        machine.answer(answer).await;
        assert!(up.probe_held().await.is_err());
        assert_eq!((machine.held(), machine.files("spool").len()), (1, 0));
    }
}

/// Held lines leave the batch they came in, so an outage's retries of it do not
/// hold them again. What is left keeps its bytes and its time.
#[tokio::test(flavor = "multi_thread")]
async fn a_batch_retried_through_an_outage_holds_its_lines_once() {
    let cloud = Cloud::with_room(1);
    let machine = Machine::new(cloud.clone()).await;
    let up = machine.uploader();
    up.upload_file(&machine.spool("s-1.jsonl", &[event("ok", 1), event("a", 1)]))
        .await
        .unwrap();

    machine.answer(ResponseTemplate::new(503)).await;
    let secret = "{\"session_id\":\"ok\",\"type\":\"x\",\"env\":\"API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwx\"}\n";
    let batch = machine.spool("s-2.jsonl", &[event("a", 2), secret.into(), event("a", 3)]);
    let written = fs::metadata(&batch).unwrap().modified().unwrap();
    assert!(up.upload_file(&batch).await.is_err());
    let parked = machine
        .state
        .join("failed")
        .join(&machine.files("failed")[0]);
    assert_eq!(fs::read_to_string(&parked).unwrap(), secret);
    assert_eq!(fs::metadata(&parked).unwrap().modified().unwrap(), written);
    assert!(up.upload_file(&parked).await.is_err());

    cloud.set(|org| org.room = 1);
    machine.answer(cloud.clone()).await;
    assert!(up.probe_held().await.unwrap());
    let sent = fs::read_to_string(machine.state.join("spool").join(&machine.files("spool")[0]));
    assert_eq!(
        sent.unwrap(),
        [event("a", 1), event("a", 2), event("a", 3)].concat()
    );
}
