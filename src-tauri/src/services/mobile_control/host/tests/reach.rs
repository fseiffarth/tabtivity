//! What a phone reaches follows the switches at once: a scope switched off, or
//! a phone taken off its list, is closed at the phone's next request on every
//! route (the catalog's `discovery::stamp`), with no window to ask again.

use super::server::on_server;
use super::*;

/// Write the fixture project's record: its switch, and the phones on its list
/// (`None`: every phone).
fn open_to(host: &Fixture, on: bool, devices: Option<&[&str]>) {
    let path = host.state.config.state_dir.join("projects.json");
    let mut record = json!({ "id": RAW_PROJECT, "name": "Aurora", "status": "active", "directory": host.root.to_string_lossy() });
    record[crate::brand::MOBILE_ACCESS_KEY] = json!(on);
    if let Some(devices) = devices {
        record[crate::brand::MOBILE_DEVICES_KEY] = json!(devices);
    }
    std::fs::write(path, json!([record]).to_string()).expect("write projects");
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

/// Neither a torn registry nor a missing one is answered from the snapshot
/// taken before it: which phones it names is not known then.
#[tokio::test]
async fn a_registry_that_cannot_be_read_opens_nothing() {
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
        assert_eq!(asks(&host, &cookie, &tab).await, unknown(), "{what}");
        assert_eq!(waiting(&host), held, "{what}: nothing more is held");
    }
    open_to(&host, true, None);
    assert_eq!(asks(&host, &cookie, &tab).await, reached(), "readable again");
}
