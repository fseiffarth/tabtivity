use super::*;

/// The working copy is process-wide and one test moves its boot clock.
fn serial() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: Mutex<()> = Mutex::new(());
    SERIAL.lock_ok()
}

fn state() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}

fn req(parent: &str) -> Request {
    Request {
        parent_tab: parent.into(),
        parent_uid: "00000000-0000-4000-8000-000000000001".into(),
        cli: "codex".into(),
        model: Some("gpt-sol".into()),
        label: "tests".into(),
        task: "write the tests".into(),
        cwd: "/proj".into(),
    }
}

fn deps_all() -> Deps<'static> {
    Deps { installed: &|_| true, discovered: &|_| Vec::new() }
}

fn ask(state: &Path, parent: &str, auto: bool) -> Result<Taken, Refusal> {
    request(state, "p", req(parent), auto, crate::clock::now_ms())
}

fn approve() -> Decision {
    Decision { approve: true, ..Decision::default() }
}

fn file_text(state: &Path) -> String {
    std::fs::read_to_string(path_of(state, "p").unwrap()).unwrap_or_default()
}

#[test]
fn a_request_is_pending_in_helpers_json_and_the_view_carries_no_launch_data() {
    let _s = serial();
    let st = state();
    let taken = ask(st.path(), "tab-a", false).unwrap();
    assert!(is_helper_id(&taken.id) && !taken.approved);
    let text = file_text(st.path());
    let file: File = serde_json::from_str(&text).unwrap();
    assert_eq!(file.helpers.len(), 1);
    let h = &file.helpers[0];
    assert_eq!((h.state, h.parent.tab.as_str(), h.cli.as_str()), (State::Pending, "tab-a", "codex"));
    assert_eq!(h.args, vec!["--model", "gpt-sol"], "the model flag is the host's, not the renderer's");
    assert!(crate::services::agent_session::is_uuid_shaped(&h.uid));
    assert_eq!(h.cwd, "/proj");
    // The window's view is the card's data and nothing that launches it.
    let views = list(st.path(), None, 1).unwrap();
    let json = serde_json::to_value(&views[0]).unwrap();
    for hidden in ["args", "cwd", "uid", "parent"] {
        assert!(json.get(hidden).is_none(), "{hidden} in {json}");
    }
    assert_eq!(json["parentTab"], "tab-a");
    assert_eq!(json["state"], "pending");
    // Beside tab_messages.json, never in the layout file.
    assert!(!st.path().join("sessions").join(crate::storage::project_key("p")).join("terminals.json").exists());
}

#[test]
fn four_waiting_per_parent_and_the_limit_is_per_parent() {
    let _s = serial();
    let st = state();
    for _ in 0..MAX_PENDING_PER_PARENT {
        ask(st.path(), "tab-a", false).unwrap();
    }
    assert_eq!(ask(st.path(), "tab-a", false), Err(Refusal::Limit));
    assert!(ask(st.path(), "tab-b", false).is_ok(), "another asker is not held by it");
}

#[test]
fn running_limits_bind_an_auto_request_and_an_approval() {
    let _s = serial();
    let st = state();
    // Auto: four live for one parent, then refused (not queued for a card).
    for _ in 0..MAX_LIVE_PER_PARENT {
        assert!(ask(st.path(), "tab-a", true).unwrap().approved);
    }
    assert_eq!(ask(st.path(), "tab-a", true), Err(Refusal::Limit));
    assert_eq!(list(st.path(), Some("p"), 1).unwrap().len(), MAX_LIVE_PER_PARENT, "nothing queued");
    // A card request is allowed, but its approval meets the running limit.
    let waiting = ask(st.path(), "tab-a", false).unwrap();
    assert_eq!(decide(st.path(), &waiting.id, &approve(), &deps_all(), 5), Err("limit"));
    // Six live in the project: a third asker's auto request is refused too.
    for _ in 0..2 {
        ask(st.path(), "tab-b", true).unwrap();
    }
    assert_eq!(ask(st.path(), "tab-c", true), Err(Refusal::Limit), "six live in the project");
}

#[test]
fn the_auto_switch_is_a_json_true_in_the_registry_only() {
    let _s = serial();
    let st = state();
    let write = |v: Value| crate::storage::write_json(&st.path().join("projects.json"), &v).unwrap();
    assert!(!auto_enabled(st.path(), "p"), "no registry");
    write(json!([{"id": "p", "name": "p", "status": "active", "position": 0, "local_file": ""}]));
    assert!(!auto_enabled(st.path(), "p"), "absent is off");
    write(json!([{"id": "p", "name": "p", "status": "active", "position": 0, "local_file": "", "tab_helpers_auto": "true"}]));
    assert!(!auto_enabled(st.path(), "p"), "a string is off");
    write(json!([{"id": "p", "name": "p", "status": "active", "position": 0, "local_file": "", "tab_helpers_auto": true},
        {"id": "q", "name": "q", "status": "active", "position": 1, "local_file": ""}]));
    assert!(auto_enabled(st.path(), "p"));
    assert!(!auto_enabled(st.path(), "q"), "per project");
    // The project folder's own file cannot turn it on.
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("project.json"), r#"{"tab_helpers_auto": true}"#).unwrap();
    write(json!([{"id": "p", "name": "p", "status": "active", "position": 0,
        "local_file": folder.path().join("project.json").to_string_lossy()}]));
    assert!(!auto_enabled(st.path(), "p"));
    std::fs::write(st.path().join("projects.json"), b"{broken").unwrap();
    assert!(!auto_enabled(st.path(), "p"), "an unreadable registry is off");
}

#[test]
fn model_names_are_checked_like_the_settings_form_and_codex_against_its_catalog() {
    let _s = serial();
    assert_eq!(check_model("claude", "", &[]), Ok(()), "no model is fine");
    assert_eq!(check_model("claude", "opus", &[]), Ok(()));
    assert_eq!(check_model("claude", "-bad", &[]), Err("invalid"), "a leading dash would be a flag");
    assert_eq!(check_model("claude", "a\nb", &[]), Err("invalid"));
    assert_eq!(check_model("claude", &"x".repeat(257), &[]), Err("invalid"));
    assert_eq!(check_model("no-such-cli", "m", &[]), Err("invalid"), "a CLI with no model flag");
    let catalog = vec!["gpt-sol".to_string()];
    assert_eq!(check_model("codex", "gpt-sol", &catalog), Ok(()));
    assert_eq!(check_model("codex", "gpt-other", &catalog), Err("invalid"));
    assert_eq!(check_model("codex", "gpt-other", &[]), Ok(()), "no cached catalog: the card shows it, the CLI says");
    assert_eq!(check_model("claude", "anything", &catalog), Ok(()), "only Codex has a backend list");
    assert_eq!(launch_args("codex", Some("m")), vec!["--model", "m"]);
    assert!(launch_args("codex", None).is_empty() && launch_args("no-such-cli", Some("m")).is_empty());
    assert!(valid_cli_name("cursor-agent") && !valid_cli_name("-x") && !valid_cli_name("a b") && !valid_cli_name(""));
}

#[test]
fn a_failed_write_changes_nothing_and_an_unreadable_file_is_left_alone() {
    let _s = serial();
    let st = state();
    fail_writes(true);
    assert_eq!(ask(st.path(), "tab-a", false), Err(Refusal::Unavailable));
    fail_writes(false);
    assert!(list(st.path(), Some("p"), 1).unwrap().is_empty(), "memory was not touched");
    assert!(!path_of(st.path(), "p").unwrap().exists());
    // An unparsable file: unavailable, and not replaced.
    let st2 = state();
    let path = path_of(st2.path(), "p").unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, b"{not json").unwrap();
    assert_eq!(ask(st2.path(), "tab-a", false), Err(Refusal::Unavailable));
    assert_eq!(list(st2.path(), Some("p"), 1), Err("unavailable"));
    assert_eq!(std::fs::read(&path).unwrap(), b"{not json");
}

#[test]
fn a_restart_reads_what_was_pending_or_live_as_ended() {
    let _s = serial();
    let st = state();
    let waiting = ask(st.path(), "tab-a", false).unwrap();
    let running = ask(st.path(), "tab-a", true).unwrap();
    forget_state(st.path());
    // The next process begins after both were asked.
    set_boot_ms(crate::clock::now_ms() + 10_000);
    let after = list(st.path(), Some("p"), crate::clock::now_ms() + 20_000).unwrap();
    set_boot_ms(0);
    assert_eq!(after.len(), 2, "the conversation stays readable");
    assert!(after.iter().all(|h| h.state == State::Ended && h.ended_at.is_some()), "{after:?}");
    assert!(after.iter().any(|h| h.id == waiting.id) && after.iter().any(|h| h.id == running.id));
    let on_disk: File = serde_json::from_str(&file_text(st.path())).unwrap();
    assert!(on_disk.helpers.iter().all(|h| h.state == State::Ended), "the file says so too");
    // A new request after a restart starts a new helper, and the ended ones do not count.
    set_boot_ms(0);
    assert!(ask(st.path(), "tab-a", true).is_ok());
}

#[test]
fn rejecting_drops_the_request_and_approving_makes_it_live() {
    let _s = serial();
    let st = state();
    let a = ask(st.path(), "tab-a", false).unwrap();
    let b = ask(st.path(), "tab-a", false).unwrap();
    assert_eq!(decide(st.path(), &a.id, &Decision::default(), &deps_all(), 5).unwrap().id, a.id);
    assert_eq!(decide(st.path(), &a.id, &approve(), &deps_all(), 5), Err("not_found"), "decided once");
    let live = decide(st.path(), &b.id, &approve(), &deps_all(), 6).unwrap();
    assert_eq!(live.state, State::Live);
    assert_eq!(decide(st.path(), &b.id, &approve(), &deps_all(), 7), Err("not_found"), "already live");
    let on_disk: File = serde_json::from_str(&file_text(st.path())).unwrap();
    assert_eq!(on_disk.helpers.iter().map(|h| (h.id.as_str(), h.state)).collect::<Vec<_>>(), vec![(b.id.as_str(), State::Live)]);
    assert_eq!(decide(st.path(), "h_0000000000000000", &approve(), &deps_all(), 5), Err("not_found"));
}

#[test]
fn the_card_may_change_cli_and_model_and_they_are_checked_as_a_request_is() {
    let _s = serial();
    let st = state();
    let t = ask(st.path(), "tab-a", false).unwrap();
    let not_installed = Deps { installed: &|_| false, discovered: &|_| Vec::new() };
    let other = Decision { approve: true, cli: Some("claude".into()), model: Some("opus".into()) };
    assert_eq!(decide(st.path(), &t.id, &other, &not_installed, 5), Err("invalid"), "a CLI that is not installed");
    let unknown = Decision { approve: true, cli: Some("not-a-registry-cli".into()), model: None };
    assert_eq!(decide(st.path(), &t.id, &unknown, &deps_all(), 5), Err("invalid"));
    let bad_model = Decision { approve: true, cli: None, model: Some("-x".into()) };
    assert_eq!(decide(st.path(), &t.id, &bad_model, &deps_all(), 5), Err("invalid"));
    assert_eq!(list(st.path(), Some("p"), 1).unwrap()[0].state, State::Pending, "refused edits leave it waiting");
    let view = decide(st.path(), &t.id, &other, &deps_all(), 6).unwrap();
    assert_eq!((view.cli.as_str(), view.model.as_deref()), ("claude", Some("opus")));
    let on_disk: File = serde_json::from_str(&file_text(st.path())).unwrap();
    assert_eq!(on_disk.helpers[0].args, vec!["--model", "opus"], "the arguments follow the edit");
}

#[test]
fn ending_a_helper_and_closing_its_parent() {
    let _s = serial();
    let st = state();
    let live = ask(st.path(), "tab-a", true).unwrap();
    let waiting = ask(st.path(), "tab-a", false).unwrap();
    let other = ask(st.path(), "tab-b", true).unwrap();
    assert_eq!(end(st.path(), &waiting.id, 5), Err("not_found"), "only a live helper ends");
    assert_eq!(end(st.path(), &live.id, 5).unwrap().state, State::Ended);
    parent_closed(st.path(), "p", "tab-a", 9);
    let left = list(st.path(), Some("p"), 9).unwrap();
    assert_eq!(left.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), vec![other.id.as_str()], "its waiting and ended records go; the other tab's stay");
    let running = ask(st.path(), "tab-c", true).unwrap();
    parent_closed(st.path(), "p", "tab-c", 10);
    let ended = list(st.path(), Some("p"), 10).unwrap().into_iter().find(|h| h.id == running.id).unwrap();
    assert_eq!(ended.state, State::Ended, "a running helper ends so its session is closed");
}

#[test]
fn ended_records_are_capped_per_parent() {
    let _s = serial();
    let st = state();
    for _ in 0..(MAX_ENDED_PER_PARENT + 5) {
        let t = ask(st.path(), "tab-a", true).unwrap();
        end(st.path(), &t.id, 5).unwrap();
    }
    ask(st.path(), "tab-a", false).unwrap();
    let all = list(st.path(), Some("p"), 5).unwrap();
    assert!(all.iter().filter(|h| h.state == State::Ended).count() < MAX_ENDED_PER_PARENT, "{}", all.len());
}

#[test]
fn only_a_live_helper_whose_hook_said_decision_is_listed_waiting() {
    let _s = serial();
    let st = state();
    let live = ask(st.path(), "tab-a", true).unwrap();
    let quiet = ask(st.path(), "tab-a", true).unwrap();
    let pending = ask(st.path(), "tab-b", false).unwrap();
    let over = ask(st.path(), "tab-a", true).unwrap();
    end(st.path(), &over.id, crate::clock::now_ms()).unwrap();
    let file: File = serde_json::from_str(&file_text(st.path())).unwrap();
    let uid = |id: &str| file.helpers.iter().find(|h| h.id == id).unwrap().uid.clone();
    // Every uid "waits" except the quiet helper's, which has no reading: no mark.
    let quiet_uid = uid(&quiet.id);
    let waits = |u: &str| u != quiet_uid;
    let views = list_with(st.path(), Some("p"), 1, &waits).unwrap();
    let waiting = |id: &str| views.iter().find(|v| v.id == id).unwrap().waiting;
    assert!(waiting(&live.id), "a live helper whose turn waits on the user");
    assert!(!waiting(&quiet.id), "no reading is no mark");
    assert!(!waiting(&pending.id) && !waiting(&over.id), "a request and an ended helper never wait");
    // The wire shape: the field is absent unless it is true.
    let json = |id: &str| serde_json::to_value(views.iter().find(|v| v.id == id).unwrap()).unwrap();
    assert_eq!(json(&live.id)["waiting"], true);
    assert!(json(&quiet.id).get("waiting").is_none());
    // Nothing has spoken for a uid no hook reported: the real reading is absent.
    assert!(!waits_on_user("no-hook-has-spoken-for-this-uid"));
    forget_state(st.path());
}
