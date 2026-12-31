//! An open terminal follows the switches: over the bridge's own loop, onto a
//! session of the fake session host (its stream, on every OS).

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::extract::ws::Message;
use futures_util::{sink, stream};
use serde_json::json;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

use super::{look_due, INPUT_LOOK};
use crate::services::mobile_control::{
    auth::AuthStore,
    discovery::{live_on, CatalogCache},
    protocol::TerminalEvent,
    pty_bridge::{attach_with, AttachTarget, TerminalRegistry, Viewer},
};
use crate::services::session_host::{client::Client, fake_pty, route::HostFailure, server::Host};
use crate::services::session_mux::{ClientCmd, Key, MuxError, MuxKind, MuxStream, PaneInfo, SessionInfo, SessionMux};
use crate::terminal::{host_pty, PtyOptions};

const TMUX: &str = concat!(crate::app_slug!(), "-p-1--shell-123456789");

/// One live session, on the fake host; Send now finds its hint on the screen.
struct OneSession {
    host: Host,
    cwd: PathBuf,
    pressed: Arc<Mutex<usize>>,
}

impl SessionMux for OneSession {
    fn kind(&self) -> MuxKind {
        MuxKind::WinHost
    }
    fn available(&self) -> bool {
        true
    }
    fn wrap(&self, _: &mut PtyOptions) {}
    fn spawn_detached(&self, _: &PtyOptions) -> Result<(), MuxError> {
        Ok(())
    }
    fn attach_client(&self, _: &str, _: bool) -> Result<ClientCmd, MuxError> {
        Err(MuxError::NotFound)
    }
    fn attach_stream(&self, name: &str, cols: u16, rows: u16, _: usize) -> Result<MuxStream, MuxError> {
        let (io, name) = (fake_pty::connect_pair(&self.host), name.to_string());
        let opened = host_pty::open(
            move || async move {
                let fail = |e: crate::services::session_host::client::ClientError| HostFailure::Silent(e.to_string());
                let mut client = Client::handshake(io, fake_pty::TOKEN, "t").await.map_err(fail)?;
                let created = client.spawn(fake_pty::spawn_req(&name, false)).await.map_err(fail)?;
                Ok((client.attach(&name, cols, rows, 0).await.map_err(fail)?, created))
            },
            Duration::from_secs(10),
        );
        opened.map(MuxStream::new).map_err(|_| MuxError::NotFound)
    }
    fn list(&self) -> Result<Vec<SessionInfo>, MuxError> {
        let cwd = self.cwd.to_string_lossy().into_owned();
        Ok(vec![SessionInfo { name: TMUX.into(), created: 0, activity: 0, attached: false, cwd, cmd: String::new() }])
    }
    fn has(&self, _: &str) -> Result<bool, MuxError> {
        Ok(true)
    }
    fn pane(&self, _: &str) -> Result<PaneInfo, MuxError> {
        Err(MuxError::NotFound)
    }
    fn screen(&self, _: &str) -> Result<String, MuxError> {
        Ok("❯ Press up to edit queued messages".into())
    }
    fn scrollback(&self, _: &str, _: usize) -> Result<Vec<u8>, MuxError> {
        Ok(Vec::new())
    }
    fn send_keys(&self, _: &str, _: &[Key]) -> Result<(), MuxError> {
        *self.pressed.lock().unwrap() += 1;
        Ok(())
    }
    fn paste(&self, _: &str, _: &str, _: bool) -> Result<(), MuxError> {
        Ok(())
    }
    fn env_text(&self, _: &str) -> Option<String> {
        None
    }
    fn kill(&self, _: &str) -> Result<(), MuxError> {
        Ok(())
    }
    fn rename(&self, _: &str, _: &str) -> Result<(), MuxError> {
        Ok(())
    }
}

/// The project's record: its switch, and the phones on its list.
fn project(state: &Path, on: bool, devices: &[&str]) {
    let root = state.join("p");
    std::fs::write(
        state.join("projects.json"),
        json!([{
            "id": "p-1", "name": "P", "status": "active", "directory": root.to_string_lossy(),
            crate::brand::MOBILE_ACCESS_KEY: on, crate::brand::MOBILE_DEVICES_KEY: devices,
        }])
        .to_string(),
    )
    .unwrap();
}

fn settings(state: &Path, shells: bool) {
    let host = json!({ "enabled": true, "shell_tabs": shells });
    std::fs::write(state.join("settings.json"), json!({ "assistant": false, crate::brand::MOBILE_HOST_KEY: host }).to_string()).unwrap();
}

/// The phone `d1`, attached to the project's shell tab.
struct Attached {
    _dir: tempfile::TempDir,
    state: PathBuf,
    auth: Arc<Mutex<AuthStore>>,
    catalog: Arc<Mutex<CatalogCache>>,
    pane: fake_pty::FakeChild,
    pressed: Arc<Mutex<usize>>,
    to_bridge: UnboundedSender<Message>,
    phone: UnboundedReceiver<Message>,
    bridge: tokio::task::JoinHandle<Result<(), String>>,
}

async fn attached() -> Attached {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().to_path_buf();
    let root = state.join("p");
    std::fs::create_dir_all(&root).unwrap();
    let sessions = state.join("sessions").join("p-1");
    std::fs::create_dir_all(&sessions).unwrap();
    let tab = json!({ "label": "Shell", "cmd": "bash", "cwd": root.to_string_lossy(), "kind": "shell", "tmuxSession": TMUX });
    std::fs::write(sessions.join("terminals.json"), json!({ "tabLayout": [tab] }).to_string()).unwrap();
    project(&state, true, &["d1"]);
    settings(&state, true);

    let (host, spawned, _clock) = fake_pty::test_host();
    let pressed = Arc::new(Mutex::new(0));
    let mux: Arc<dyn SessionMux> = Arc::new(OneSession { host, cwd: root, pressed: pressed.clone() });
    let mut auth = AuthStore::open(&state.join("mobile-control"), "https://desk.example.ts.net".into()).unwrap();
    auth.insert_test_session("tok", "d1");
    let mut cache = CatalogCache::with_live(live_on(&*mux).unwrap());
    let catalog = cache.load(&state, auth.host_key()).unwrap();
    let tab_id = catalog.projects[0].tabs[0].public.id.clone();
    assert!(catalog.grants(&tab_id, TMUX), "the tab is live");
    let (auth, catalog) = (Arc::new(Mutex::new(auth)), Arc::new(Mutex::new(cache)));

    let (to_bridge, from_phone) = unbounded_channel::<Message>();
    let (to_phone, phone) = unbounded_channel::<Message>();
    let rx = Box::pin(stream::unfold(from_phone, |mut rx| async move { rx.recv().await.map(|m| (Ok::<_, std::convert::Infallible>(m), rx)) }));
    let tx = Box::pin(sink::unfold(to_phone, |tx, m: Message| async move {
        tx.send(m).map_err(|_| ())?;
        Ok::<_, ()>(tx)
    }));
    let bridge = tokio::spawn(attach_with(
        tx,
        rx,
        AttachTarget::Local { name: TMUX.into() },
        mux,
        Viewer { device_id: "d1".into(), project_id: "p-1".into() },
        TerminalRegistry::default(),
        auth.clone(),
        "tok".into(),
        state.clone(),
        tab_id,
        catalog.clone(),
        false,
        false,
        false,
        false,
        |_| {},
        || {},
    ));
    fake_pty::eventually(|| spawned.count() == 1).await;
    let mut attached = Attached { _dir: dir, state, auth, catalog, pane: spawned.last(), pressed, to_bridge, phone, bridge };
    attached.types("a").await;
    attached
}

impl Attached {
    fn send(&self, text: &str) {
        let _ = self.to_bridge.send(Message::Binary(text.as_bytes().to_vec().into()));
    }

    /// Types `text` and sees it reach the pane.
    async fn types(&mut self, text: &str) {
        let mut want = self.pane.input();
        want.extend_from_slice(text.as_bytes());
        self.send(text);
        fake_pty::eventually(|| self.pane.input() == want).await;
    }

    /// The bridge ended by itself, for this reason, and said so to the phone.
    async fn closed(&mut self, what: &str) -> String {
        let ended = tokio::time::timeout(Duration::from_secs(20), &mut self.bridge).await.unwrap_or_else(|_| panic!("{what}: still open"));
        let reason = ended.unwrap().expect_err(what);
        let mut told = None;
        while let Ok(message) = self.phone.try_recv() {
            if let Message::Text(text) = message {
                if let Ok(TerminalEvent::Closing { reason, .. }) = serde_json::from_str(text.as_str()) {
                    told = Some(reason);
                }
            }
        }
        assert_eq!(told.as_ref(), Some(&reason), "{what}: the phone is told");
        reason
    }
}

/// What takes the terminal away from the phone, and the reason it closes for.
type Loss = (&'static str, fn(&Attached), &'static str);

const LOSSES: [Loss; 5] = [
    ("the project's switch", |a| project(&a.state, false, &["d1"]), "access_revoked"),
    ("the phone's place on the list", |a| project(&a.state, true, &["d2"]), "access_revoked"),
    ("the host's shell switch", |a| settings(&a.state, false), "access_revoked"),
    ("the phone's shell switch", |a| a.auth.lock().unwrap().set_shell_tabs("d1", false).unwrap(), "access_revoked"),
    ("the pairing", |a| a.auth.lock().unwrap().revoke("d1").unwrap(), "session_expired"),
];

/// Typed a moment after the loss ([`INPUT_LOOK`]), input is not forwarded, and
/// the bridge closes; a settings change that takes nothing away loses nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn input_after_a_switch_off_is_not_forwarded_and_the_terminal_closes() {
    for (what, lose, reason) in LOSSES {
        let mut a = attached().await;
        std::fs::write(a.state.join("boxes.json"), "[]").unwrap();
        tokio::time::sleep(INPUT_LOOK + Duration::from_millis(50)).await;
        a.types("b").await;
        lose(&a);
        tokio::time::sleep(INPUT_LOOK + Duration::from_millis(50)).await;
        a.send("rm -rf x\r");
        assert_eq!(a.closed(what).await, reason, "{what}");
        assert_eq!(a.pane.input(), b"ab", "{what}: nothing more reached the pane");
    }
}

/// A registry torn for a moment is not noticed in an open terminal; one that
/// stays so ends it once the snapshot is as old as the catalog lets it get, by
/// the next input or, with nothing typed, the next tick.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_registry_that_stays_unreadable_ends_the_terminal_once_the_snapshot_is_old() {
    for typed in [true, false] {
        let mut a = attached().await;
        std::fs::write(a.state.join("projects.json"), "[").unwrap();
        tokio::time::sleep(INPUT_LOOK + Duration::from_millis(50)).await;
        a.types("b").await;
        a.catalog.lock().unwrap().age(Duration::from_secs(3));
        let old = Instant::now();
        if typed {
            tokio::time::sleep(INPUT_LOOK + Duration::from_millis(50)).await;
            a.send("c");
        }
        assert_eq!(a.closed("torn").await, "catalog_unavailable");
        assert!(old.elapsed() < Duration::from_secs(2), "{:?}", old.elapsed());
        assert_eq!(a.pane.input(), b"ab");
    }
}

/// Send now presses keys into the pane: input like the rest.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn send_now_after_a_switch_off_presses_nothing() {
    let mut a = attached().await;
    let send_now = || Message::Text(r#"{"type":"send_now","family":"claude"}"#.into());
    a.to_bridge.send(send_now()).unwrap();
    fake_pty::eventually(|| *a.pressed.lock().unwrap() > 0).await;
    let before = *a.pressed.lock().unwrap();
    project(&a.state, false, &["d1"]);
    tokio::time::sleep(INPUT_LOOK + Duration::from_millis(50)).await;
    let _ = a.to_bridge.send(send_now());
    assert_eq!(a.closed("send now").await, "access_revoked");
    assert_eq!(*a.pressed.lock().unwrap(), before);
}

/// With nothing typed, the tick closes it: every second, not every fifth.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_terminal_only_watched_closes_at_the_next_tick() {
    let mut a = attached().await;
    project(&a.state, false, &["d1"]);
    let off = Instant::now();
    assert_eq!(a.closed("watched").await, "access_revoked");
    assert!(off.elapsed() < Duration::from_secs(3), "{:?}", off.elapsed());
}

/// A burst of keys is one look.
#[test]
fn input_is_looked_at_once_per_bound() {
    let now = Instant::now();
    assert!(look_due(None, now));
    assert!(!look_due(Some(now), now));
    assert!(!look_due(Some(now), now + INPUT_LOOK - Duration::from_millis(1)));
    assert!(look_due(Some(now), now + INPUT_LOOK));
}
