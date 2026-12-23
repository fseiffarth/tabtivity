//! What a phone reaches follows the switches at once: a scope switched off, or
//! a phone taken off its list, is closed at the phone's next request on every
//! route (the catalog's `discovery::stamp`), with no window to ask again.

use super::server::on_server;
use super::*;

/// Write the fixture project's record: its switch, and the phones on its list
/// (`None`: every phone).
fn open_to(host: &Fixture, on: bool, devices: Option<&[&str]>) {
    let (path, bytes) = registry(host, on, devices);
    std::fs::write(path, bytes).expect("write projects");
}

fn registry(host: &Fixture, on: bool, devices: Option<&[&str]>) -> (PathBuf, String) {
    let mut record = json!({ "id": RAW_PROJECT, "name": "Aurora", "status": "active", "directory": host.root.to_string_lossy() });
    record[crate::brand::MOBILE_ACCESS_KEY] = json!(on);
    if let Some(devices) = devices {
        record[crate::brand::MOBILE_DEVICES_KEY] = json!(devices);
    }
    (host.state.config.state_dir.join("projects.json"), json!([record]).to_string())
}

/// One request of each kind, as the phone of `cookie`: the project list, a
/// read, a held prompt and a change to the tab. Each with its status and what
/// it said (the refusal's code, or whether the project was listed).
async fn asks(host: &Fixture, cookie: &str, tab: &str) -> Vec<(&'static str, u16, String)> {
    let (status, _, body) = host.send(get_as("/api/v1/projects", cookie)).await;
    let listed = json(&body)["projects"].as_array().map(|rows| format!("{} listed", rows.len()));
    let mut seen = vec![("list", status.as_u16(), listed.unwrap_or_else(|| said(&body)))];
    for (kind, method, uri, sent) in [
        ("read", "GET", format!("/api/v1/tabs/{tab}/schedules"), None),
        ("held", "POST", format!("/api/v1/tabs/{tab}/held"), Some(json!({ "message": "also update the docs" }))),
        ("colour", "PUT", format!("/api/v1/tabs/{tab}/color"), Some(json!({ "color": null }))),
    ] {
        let (status, _, body) = host.send(request_as(method, &uri, cookie, sent)).await;
        seen.push((kind, status.as_u16(), said(&body)));
    }
    seen
}

fn said(body: &str) -> String {
    json(body)["error"].as_str().unwrap_or("ok").to_string()
}

fn rows(rows: [(&'static str, u16, &str); 4]) -> Vec<(&'static str, u16, String)> {
    rows.map(|(kind, status, said)| (kind, status, said.to_string())).to_vec()
}

fn reached() -> Vec<(&'static str, u16, String)> {
    rows([("list", 200, "1 listed"), ("read", 200, "ok"), ("held", 201, "ok"), ("colour", 200, "ok")])
}

/// As for a project the phone was never given.
fn closed() -> Vec<(&'static str, u16, String)> {
    rows([("list", 200, "0 listed"), ("read", 404, "tab_not_found"), ("held", 404, "tab_not_found"), ("colour", 404, "tab_not_found")])
}

/// A registry that cannot be read.
fn unknown() -> Vec<(&'static str, u16, String)> {
    let refused = "catalog_unavailable";
    rows([("list", 503, refused), ("read", 503, refused), ("held", 503, refused), ("colour", 503, refused)])
}

/// The prompts waiting for the fixture's tab.
fn waiting(host: &Fixture) -> usize {
    crate::services::agent_tasks::list_at(&host.state.config.state_dir, RAW_PROJECT, "tgt-1").expect("rules").len()
}

/// The host's scheduler, once: types what waits into the (idle) tab. How many
/// prompts it has typed so far.
async fn typed(host: &Fixture) -> usize {
    *host.runner.probe.lock().unwrap() = Some(scheduler::SessionProbe { created: 1, activity: 1 });
    let ctx = scheduler::Context::new(host.state.config.state_dir.clone(), host.runner.clone(), host.state.spawner.launch.clone())
        .with_holds(host.state.holds.clone());
    scheduler::tick(&ctx, chrono::Local::now()).await;
    host.runner.delivered.lock().unwrap().len()
}

async fn close(host: &Fixture, cookie: &str, tab: &str) -> (u16, String) {
    let (status, _, body) = host.send(request_as("DELETE", &format!("/api/v1/tabs/{tab}"), cookie, None)).await;
    (status.as_u16(), said(&body))
}

/// The two hosts that act with no window: a desktop's, and a server daemon's.
fn hosts() -> [(&'static str, Fixture); 2] {
    [("desktop", Fixture::with_project()), ("server", on_server(Fixture::with_project()))].map(|(name, host)| {
        bind_schedule_target(&host);
        (name, host)
    })
}

#[tokio::test]
async fn a_project_switched_off_is_closed_at_the_phones_next_request() {
    for (name, host) in hosts() {
        let cookie = host.pair_device(&signing_key(81)).await.0;
        let (_, tab) = project_and_tab(&host, &cookie).await;
        assert_eq!(asks(&host, &cookie, &tab).await, reached(), "{name}: on");
        assert_eq!(typed(&host).await, 1, "{name}: the prompt goes in");

        open_to(&host, false, None);
        assert_eq!(close(&host, &cookie, &tab).await, (404, "tab_not_found".into()), "{name}: off");
        assert_eq!(asks(&host, &cookie, &tab).await, closed(), "{name}: off");
        assert_eq!(waiting(&host), 0, "{name}: nothing is held");
        assert!(host.runner.killed.lock().unwrap().is_empty(), "{name}: the session runs on");
        assert_eq!(typed(&host).await, 1, "{name}: nothing more is typed");

        open_to(&host, true, None);
        assert_eq!(asks(&host, &cookie, &tab).await, reached(), "{name}: on again");
        assert_eq!(close(&host, &cookie, &tab).await, (200, "ok".into()), "{name}");
        assert_eq!(host.runner.killed.lock().unwrap().len(), 1, "{name}");
    }
}

#[tokio::test]
async fn a_phone_taken_off_the_list_is_out_at_its_next_request_and_the_other_stays() {
    for (name, host) in hosts() {
        let (cookie, phone) = host.pair_device(&signing_key(82)).await;
        let (others, other) = host.pair_device(&signing_key(83)).await;
        open_to(&host, true, Some(&[&phone, &other]));
        let (_, tab) = project_and_tab(&host, &cookie).await;
        assert_eq!(asks(&host, &cookie, &tab).await, reached(), "{name}: on the list");
        assert_eq!(typed(&host).await, 1, "{name}");

        open_to(&host, true, Some(&[&other]));
        assert_eq!(close(&host, &cookie, &tab).await, (404, "tab_not_found".into()), "{name}: off the list");
        assert_eq!(asks(&host, &cookie, &tab).await, closed(), "{name}: off the list");
        assert_eq!(waiting(&host), 0, "{name}: nothing is held");
        assert!(host.runner.killed.lock().unwrap().is_empty(), "{name}: the session runs on");
        assert_eq!(asks(&host, &others, &tab).await, reached(), "{name}: the other phone");

        open_to(&host, true, Some(&[&phone, &other]));
        assert_eq!(asks(&host, &cookie, &tab).await, reached(), "{name}: listed again");
    }
}

/// A torn registry, or a missing one, is answered from the snapshot taken
/// before it for as long as that is younger than the catalog's TTL, and then
/// opens nothing: which phones it names is not known. The checks that read the
/// registry themselves refuse from the start.
#[tokio::test]
async fn a_registry_that_cannot_be_read_opens_nothing_once_the_snapshot_is_old() {
    let host = Fixture::with_project();
    bind_schedule_target(&host);
    let registry = host.state.config.state_dir.join("projects.json");
    let cookie = host.pair_device(&signing_key(84)).await.0;
    let (_, tab) = project_and_tab(&host, &cookie).await;
    for (what, broken) in [("torn", Some("[")), ("missing", None)] {
        open_to(&host, true, None);
        assert_eq!(asks(&host, &cookie, &tab).await, reached(), "before {what}");
        let held = waiting(&host);
        match broken {
            Some(bytes) => std::fs::write(&registry, bytes).expect("tear"),
            None => std::fs::remove_file(&registry).expect("remove"),
        }
        assert_eq!(asks(&host, &cookie, &tab).await, reached(), "{what}: a moment");
        assert_eq!(waiting(&host), held + 1, "{what}: a moment");
        assert!(markup_objects::still_open(&host.state, RAW_PROJECT).await.is_err(), "{what}: a check of its own");
        let held = waiting(&host);
        host.state.catalog.lock().unwrap().age(Duration::from_secs(3));
        for _ in 0..2 {
            assert_eq!(asks(&host, &cookie, &tab).await, unknown(), "{what}");
        }
        assert_eq!(waiting(&host), held, "{what}: nothing more is held");
    }
    open_to(&host, true, None);
    assert_eq!(asks(&host, &cookie, &tab).await, reached(), "readable again");
}

/// A window that takes a request and never answers it. `during` runs once it
/// has the first one, and from there the clock is stopped (it runs ahead to
/// the next deadline), so the wait costs no time; `tokio::time::resume` after.
#[cfg(unix)]
fn silent_window(host: &Fixture, during: impl FnOnce() + Send + 'static) {
    let listener = tokio::net::UnixListener::bind(host.state.config.control_dir.join("desktop-control.sock")).expect("bind");
    tokio::spawn(async move {
        let mut during = Some(during);
        let mut held = Vec::new();
        while let Ok((mut stream, _)) = listener.accept().await {
            let _ = admin::read_frame::<DesktopRequest>(&mut stream).await;
            held.push(stream);
            if let Some(during) = during.take() {
                during();
                tokio::time::pause();
            }
        }
    });
}

/// Everything a fallback leaves behind: the files it writes, the sessions it
/// ends, how many it starts.
#[cfg(unix)]
fn traces(host: &Fixture, started: &Mutex<usize>) -> (Vec<Option<Vec<u8>>>, Value, usize, usize) {
    let state_dir = &host.state.config.state_dir;
    let session = state_dir.join("sessions").join(RAW_PROJECT).join("terminals.json");
    let files = [session, state_dir.join("agent_tasks.json"), state_dir.join("agent_prompts.json"), state_dir.join("calendar.json")];
    let status = json(&std::fs::read_to_string(state_dir.join("projects.json")).unwrap())[0]["status"].clone();
    (files.map(|file| std::fs::read(file).ok()).to_vec(), status, host.runner.killed.lock().unwrap().len(), *started.lock().unwrap())
}

/// A project with two agent tabs, and what a phone of it asks: a host whose
/// spawns are counted.
#[cfg(unix)]
struct Waited {
    host: Fixture,
    started: Arc<Mutex<usize>>,
    cookie: String,
    device: String,
    project: String,
    tabs: [String; 2],
    agent: String,
}

#[cfg(unix)]
async fn waited(key: u8) -> Waited {
    let started = Arc::new(Mutex::new(0));
    let count = started.clone();
    let host = headless_host(Arc::new(move |_: PtyOptions| {
        *count.lock().unwrap() += 1;
        Box::pin(async { Ok(()) })
    }));
    let tab = |n: u8| {
        json!({ "label": format!("Claude {n}"), "cmd": "claude", "cwd": host.root.to_string_lossy(), "kind": "agent", "sessionId": format!("9d0f-session-{n}"),
            "scheduleTargetId": format!("tgt-{n}"), "tmuxSession": format!("{SLUG}-{RAW_PROJECT}--agent-abcdef12{n}") })
    };
    let session = host.state.config.state_dir.join("sessions").join(RAW_PROJECT).join("terminals.json");
    std::fs::write(session, json!({ "tabLayout": [tab(1), tab(2)] }).to_string()).expect("session");
    let (cookie, device) = host.pair_device(&signing_key(key)).await;
    let (project, _) = project_and_tab(&host, &cookie).await;
    let (_, _, body) = host.send(get_as(&format!("/api/v1/projects/{project}"), &cookie)).await;
    let detail = json(&body);
    let id = |value: &Value| value["id"].as_str().expect("id").to_string();
    let tabs = [id(&detail["tabs"][0]), id(&detail["tabs"][1])];
    let agent = id(detail["agents"].as_array().unwrap().iter().find(|a| a["label"] == "Claude").expect("Claude"));
    Waited { host, started, cookie, device, project, tabs, agent }
}

/// The window took the request and hung; the switch went off while the host
/// waited for it. Nothing is then done in the window's place, and the phone is
/// told what it would have been told had it asked after the switch-off. With
/// the switch left on, the host does it.
#[cfg(unix)]
#[tokio::test]
async fn a_switch_off_during_the_wait_for_the_window_stops_what_the_host_does_instead() {
    let daily = json!({ "enabled": true, "message": "Morning plan", "rule": { "type": "daily", "time": "08:00" } });
    // Each route, what it is asked, whether it acts, and its refusal.
    let routes: [(&str, &str, Option<Value>, bool, &str); 14] = [
        ("DELETE", "tabs/{t}", None, true, "tab_not_found"),
        ("PUT", "tabs/{t}", Some(json!({ "label": "Review" })), true, "tab_not_found"),
        ("PUT", "tabs/{t}/color", Some(json!({ "color": "teal" })), true, "tab_not_found"),
        ("PUT", "tabs/{t}/order", Some(json!({ "anchor": "{u}", "place": "after" })), true, "tab_not_found"),
        ("POST", "tabs/{t}/held", Some(json!({ "message": "also update the docs" })), true, "tab_not_found"),
        ("POST", "tabs/{t}/schedules", Some(daily), true, "tab_not_found"),
        ("POST", "projects/{p}/prompts", Some(json!({ "message": "Write the intro" })), true, "project_not_found"),
        ("POST", "projects/{p}/tabs", Some(json!({ "project_id": "{p}", "kind": "agent", "agent_id": "{a}", "idempotency_key": "reach-0123456789abcdef" })), true, "project_not_found"),
        ("POST", "projects/{p}/tabs/reopen", None, true, "project_not_found"),
        ("POST", "projects/{p}/activate", None, true, "project_not_found"),
        ("GET", "tabs/{t}/schedules", None, false, "tab_not_found"),
        ("GET", "tabs/{t}/transcript", None, false, "tab_not_found"),
        ("GET", "projects/{p}/prompts", None, false, "project_not_found"),
        ("GET", "projects/{p}", None, false, "project_not_found"),
    ];
    let mut wrong = Vec::new();
    for (method, uri, body, acts, refusal) in routes {
        for on in [false, true] {
            let w = waited(85).await;
            let fill = |text: &str| {
                text.replace("{t}", &w.tabs[0]).replace("{u}", &w.tabs[1]).replace("{p}", &w.project).replace("{a}", &w.agent)
            };
            if uri.ends_with("reopen") {
                assert_eq!(close(&w.host, &w.cookie, &w.tabs[1]).await.0, 200, "something to reopen");
            }
            let stopped = |on| {
                let (path, bytes) = registry(&w.host, on, None);
                (path, if uri.ends_with("activate") { bytes.replace("\"active\"", "\"inactive\"") } else { bytes })
            };
            let (path, bytes) = stopped(true);
            std::fs::write(path, bytes).unwrap();
            let before = traces(&w.host, &w.started);
            let (path, bytes) = stopped(on);
            silent_window(&w.host, move || std::fs::write(path, bytes).expect("switch"));
            let sent = body.as_ref().map(|body| json(&fill(&body.to_string())));
            let (status, _, answer) = w.host.send(request_as(method, &format!("/api/v1/{}", fill(uri)), &w.cookie, sent)).await;
            tokio::time::resume();
            let done = traces(&w.host, &w.started) != before;
            let right = if on { status.is_success() && done == acts } else { status == StatusCode::NOT_FOUND && said(&answer) == refusal && !done };
            if !right {
                wrong.push(format!("{method} {uri}, switch {}: {status} {}, done: {done}", if on { "on" } else { "off" }, said(&answer)));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// The same wait for what belongs to no project, and for a phone unpaired
/// while its request waited.
#[cfg(unix)]
#[tokio::test]
async fn a_phone_that_lost_its_section_or_its_pairing_during_the_wait_changes_nothing() {
    let event = json!({ "calendar_id": "{c}", "start": "2026-07-15T10:00", "end": "2026-07-15T11:00", "all_day": false,
        "title": "Defense", "location": "", "notes": "", "conference": "", "category": "", "status": "" });
    let asks: [(&str, Option<&str>, Value); 3] = [
        ("todo", Some("todo"), json!({ "type": "column_create", "name": "Later" })),
        ("calendar?month=2026-07", Some("calendar"), json!({ "type": "create_event", "event": event })),
        ("tabs/{t}/held", None, json!({ "message": "also update the docs" })),
    ];
    for (uri, section, body) in asks {
        for lost in [true, false] {
            let w = waited(86).await;
            let (_, _, board) = w.host.send(get_as("/api/v1/todo", &w.cookie)).await;
            let calendar = json(&board)["board"]["calendars"][0]["id"].as_str().expect("calendar").to_string();
            let before = traces(&w.host, &w.started);
            let (auth, device) = (w.host.state.auth.clone(), w.device.clone());
            silent_window(&w.host, move || match section {
                _ if !lost => {}
                Some(section) => auth.lock().unwrap().set_hidden_sections(&device, &[section.to_string()]).expect("hide"),
                None => auth.lock().unwrap().revoke(&device).expect("unpair"),
            });
            let (uri, body) = (uri.replace("{t}", &w.tabs[0]), json(&body.to_string().replace("{c}", &calendar)));
            let (status, _, answer) = w.host.send(request_as("POST", &format!("/api/v1/{uri}"), &w.cookie, Some(body))).await;
            tokio::time::resume();
            let done = traces(&w.host, &w.started) != before;
            if lost {
                let refusal = if section.is_some() { (403, "section_hidden") } else { (401, "authentication_required") };
                assert_eq!((status.as_u16(), said(&answer).as_str()), refusal, "{uri}: {answer}");
            } else {
                assert!(status.is_success(), "{uri}: {answer}");
            }
            assert_eq!(done, !lost, "{uri}");
        }
    }
}

/// The switches a route asks for itself count after the wait too: a shell is
/// not started, nor a desktop picture copied, once theirs is off.
#[cfg(unix)]
#[tokio::test]
async fn a_routes_own_switch_turned_off_during_the_wait_counts() {
    let shell = json!({ "project_id": "{p}", "kind": "shell", "idempotency_key": "reach-0123456789abcdef" });
    let asks = [("projects/{p}/tabs", shell, "shells_off"), ("tabs/{t}/desktop-images", json!({ "image_id": "{i}" }), "desktop_images_off")];
    for (uri, body, refusal) in asks {
        for on in [false, true] {
            let w = waited(87).await;
            let state_dir = w.host.state.config.state_dir.clone();
            let settings = |on: bool| {
                let host = json!({ "enabled": true, "shell_tabs": on, "desktop_images": on });
                json!({ "assistant": false, crate::brand::MOBILE_HOST_KEY: host }).to_string()
            };
            std::fs::write(state_dir.join("settings.json"), settings(true)).unwrap();
            let shots = state_dir.join("screenshots-pending");
            std::fs::create_dir_all(&shots).unwrap();
            std::fs::write(shots.join("shot.png"), b"\x89PNG\r\n\x1a\nnot really").unwrap();
            let (_, _, images) = w.host.send(get_as(&format!("/api/v1/tabs/{}/desktop-images", w.tabs[0]), &w.cookie)).await;
            let images = json(&images)["images"].as_array().expect("images").clone();
            let image = images.iter().find(|image| image["name"] == "shot.png").expect("listed")["id"].as_str().unwrap().to_string();
            let fill = |text: &str| text.replace("{t}", &w.tabs[0]).replace("{p}", &w.project).replace("{i}", &image);
            let (path, bytes) = (state_dir.join("settings.json"), settings(on));
            silent_window(&w.host, move || std::fs::write(path, bytes).expect("switch"));
            let (status, _, answer) = w.host.send(request_as("POST", &format!("/api/v1/{}", fill(uri)), &w.cookie, Some(json(&fill(&body.to_string()))))).await;
            tokio::time::resume();
            // Stored under a name of its own (the time, then the picture's).
            let inbox = std::fs::read_dir(w.host.root.join(concat!(".", crate::app_slug!())).join("inbox"));
            let copied = inbox.is_ok_and(|rows| rows.flatten().any(|row| row.file_name().to_string_lossy().ends_with("shot.png")));
            let done = *w.started.lock().unwrap() > 0 || copied;
            let expected = if on { (201, "ok", true) } else { (403, refusal, false) };
            assert_eq!((status.as_u16(), said(&answer).as_str(), done), expected, "{uri}: {answer}");
        }
    }
}
