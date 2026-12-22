use super::*;
/// A store minus the revisions the write path stamps (#171), top level
/// and per row — the content a proposal describes.
fn strip_revs(mut data: Value) -> Value {
    if let Some(obj) = data.as_object_mut() {
        obj.remove("rev");
    }
    for key in ["calendars", "events", "tasks"] {
        if let Some(rows) = data[key].as_array_mut() {
            for row in rows {
                if let Some(obj) = row.as_object_mut() {
                    obj.remove("rev");
                }
            }
        }
    }
    data
}
struct Fixture {
    dir: tempfile::TempDir,
    calendar: PathBuf,
    projects: PathBuf,
    settings: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let calendar = dir.path().join("calendar.json");
        storage::write_json_atomic(
            &calendar,
            &crate::schema::calendar::CalendarData::default(),
        )
        .unwrap();
        std::fs::write(dir.path().join("settings.json"), "{}").unwrap();
        Self {
            projects: dir.path().join("projects.json"),
            settings: dir.path().join("settings.json"),
            calendar,
            dir,
        }
    }
    fn stores(&self) -> Stores<'_> {
        Stores {
            calendar: &self.calendar,
            projects: &self.projects,
            settings: &self.settings,
            state: self.dir.path(),
            caller: root_mcp::Caller::Agent,
            mail: None,
            reader_refusal: None,
            policy: security::Policy::load(&self.settings).unwrap(),
            access: Access::initial(root_mcp::Caller::Agent), session: None, deadline: None,
        }
    }
    fn call(&self, tab: &str, name: &str, args: Value) -> Value {
        call(&self.stores(), tab, name, &args).unwrap().0
    }
    fn proposals(&self) -> Vec<Proposal> {
        load(self.dir.path()).unwrap()
    }
    fn approve(&self, p: &Proposal) -> Vec<Change> {
        decide(&self.stores(), &p.id, &digest(p), "apply").unwrap()
    }
    /// Set the review level. Leaving `off` forgets the log: since `off`
    /// writes are logged as `applied` too, a test's `off` phase is its
    /// setup, and what it inspects starts after it.
    fn mode(&self, mode: &str) {
        if level(&self.settings) == "off" && mode != "off" {
            let _ = std::fs::remove_file(log_path(self.dir.path()));
        }
        storage::write_json_atomic(&self.settings, &json!({"root_mcp_review": mode})).unwrap();
    }
    /// The store's content: what a proposal describes, minus the
    /// revisions the write path stamps (#171) — an undo is a further
    /// write, so the file is never byte-identical to before it.
    fn content(&self) -> Value {
        strip_revs(data_at(&self.calendar).unwrap())
    }
    fn write_real(&self, data: Value) {
        storage::write_json_atomic(&self.calendar, &data).unwrap();
    }
}
#[test]
fn scoped_views_hide_rows_and_direct_ids_and_bind_approval() {
    let f = Fixture::new();
    f.mode("off");
    let secret = f.call("setup", "calendar_create", json!({"name":"Secret"}));
    let hidden = f.call("setup", "calendar_add_event", json!({"title":"SECRET", "calendar":secret["id"], "start":"2026-09-20T10:00"}));
    let visible = f.call("setup", "calendar_add_event", json!({"title":"Visible", "start":"2026-09-20T10:00"}));
    f.mode("all");
    let (_, session) = root_mcp::test_session(root_mcp::Caller::Agent);
    let mut access = session.access.clone();
    access.calendars = security::Scope { all:false, ids:vec![visible["calendar_id"].as_str().unwrap().into()] };
    root_mcp::set_access(&session.id, access.clone()).unwrap();
    // A fresh authentication sees the new grant; fixture session is used
    // only for ownership below and has been invalidated by the change.
    let mut stores = f.stores(); stores.access = access;
    let view = call(&stores, "scoped", "calendar_list", &json!({})).unwrap().0;
    assert!(!view.to_string().contains("SECRET"));
    let copy = std::fs::read_to_string(sandbox(f.dir.path(), "scoped")).unwrap();
    assert!(!copy.contains("SECRET"));
    assert!(call(&stores, "scoped", "calendar_delete_event", &json!({"id":hidden["id"]})).is_err());
    call(&stores, "scoped", "calendar_update_event", &json!({"id":visible["id"],"title":"Updated"})).unwrap();
    let mut p = f.proposals().pop().unwrap();
    p.extra.insert("mcp_session".into(), json!(session.id));
    save(f.dir.path(), &[p.clone()]).unwrap();
    let mut narrowed = stores.access.clone(); narrowed.write = false;
    root_mcp::set_access(&session.id, narrowed).unwrap();
    assert!(decide(&f.stores(), &p.id, &digest(&p), "apply").is_err());
    assert!(data_at(&f.calendar).unwrap().to_string().contains("SECRET"));
    root_mcp::revoke_tab(&session.identity.tab);
}

#[test]
fn request_waiting_on_review_lock_observes_revocation() {
    let f = Fixture::new();
    let (_, session) = root_mcp::test_session(root_mcp::Caller::Agent);
    std::thread::scope(|scope| {
        let guard = lock();
        let worker = scope.spawn(|| {
            let stores = Stores { session: Some(&session), ..f.stores() };
            call(&stores, &session.identity.tab, "todo_add", &json!({"title":"Never applied"})).is_err()
        });
        root_mcp::revoke_tab(&session.identity.tab);
        drop(guard);
        assert!(worker.join().unwrap());
    });
    assert!(f.proposals().is_empty());
}

#[test]
fn quota_and_revocation_do_not_mutate_live_data() {
    let f = Fixture::new();
    f.call("quota", "todo_add", json!({"title":"seed"}));
    let p = f.proposals().pop().unwrap();
    let rows: Vec<_> = (0..security::MAX_PENDING_PER_TAB).map(|i| { let mut p = p.clone(); p.id = i.to_string(); p }).collect();
    save(f.dir.path(), &rows).unwrap();
    let before = std::fs::read(&f.calendar).unwrap();
    assert!(call(&f.stores(), "quota", "todo_add", &json!({"title":"overflow"})).is_err());
    let (_, session) = root_mcp::test_session(root_mcp::Caller::Agent);
    let stores = Stores { session: Some(&session), ..f.stores() };
    root_mcp::revoke_tab(&session.identity.tab);
    assert!(call(&stores, &session.identity.tab, "todo_add", &json!({"title":"revoked"})).is_err());
    assert_eq!(std::fs::read(&f.calendar).unwrap(), before);
}

#[test]
fn isolated_read_your_writes_and_tab_scoped_status() {
    let f = Fixture::new();
    let original = std::fs::read(&f.calendar).unwrap();
    let a = f.call("root:a", "todo_add", json!({"title":"A"}));
    assert_eq!(a["staged"], true);
    f.call(
        "root:a",
        "todo_move",
        json!({"id":a["id"], "column":"doing"}),
    );
    assert_eq!(f.proposals().len(), 2);
    assert_eq!(std::fs::read(&f.calendar).unwrap(), original);
    let b = f.call("root:b", "todo_list", json!({}));
    assert!(b["cards"].as_array().unwrap().is_empty());
    assert_eq!(
        f.call("root:b", "proposals_list", json!({}))["proposals"],
        json!([])
    );
    assert_eq!(
        f.call("root:a", "todo_list", json!({}))["cards"][0]["column"],
        "doing"
    );
    let expected = strip_revs(data_at(&sandbox(f.dir.path(), "root:a")).unwrap());
    for p in f.proposals() {
        f.approve(&p);
    }
    assert_eq!(f.content(), expected);
}
#[test]
fn every_write_applies_exactly_the_tool_result_including_board_side_effects() {
    for mode in ["all", "destructive"] {
        let f = Fixture::new();
        f.mode(mode);
        let mut covered = std::collections::HashSet::new();
        let mut run = |name: &str, args: Value| {
            let before = std::fs::read(&f.calendar).unwrap();
            let before_content = f.content();
            let v = f.call("root:a", name, args);
            covered.insert(name.to_string());
            let automatic = mode == "destructive"
                && security::tool(name).is_some_and(|t| t.write && !t.destructive);
            assert_eq!(v["staged"], !automatic, "{mode}: {name}");
            if !automatic {
                assert_eq!(
                    std::fs::read(&f.calendar).unwrap(),
                    before,
                    "{name} escaped the sandbox"
                );
            }
            let expected = strip_revs(data_at(&sandbox(f.dir.path(), "root:a")).unwrap());
            let p = f.proposals().last().unwrap().clone();
            assert_eq!(p.tool, name);
            if automatic {
                assert_eq!(p.status, "applied");
                assert!(p.undo);
                decide(&f.stores(), &p.id, &digest(&p), "undo").unwrap();
                assert_eq!(f.content(), before_content, "undo {name}");
                // Reapply these same reviewed rows so subsequent operations use
                // precisely the minted identities, without rerunning the tool.
                calendar::apply_change_at(&f.calendar, &p.rows, &p.calendars).unwrap();
            } else {
                f.approve(&p);
            }
            assert_eq!(
                f.proposals().last().unwrap().status,
                if automatic { "undone" } else { "applied" },
                "{name}"
            );
            assert_eq!(f.content(), expected, "{name}");
            v
        };
        let cal = run("calendar_create", json!({"name":"Work"}));
        let event = run(
            "calendar_add_event",
            json!({"title":"Meet", "start":"2026-09-20T10:00"}),
        );
        run(
            "calendar_update_event",
            json!({"id":event["id"], "start":"2026-09-20T11:00"}),
        );
        run(
            "calendar_move_events",
            json!({"ids":[event["id"]], "to":cal["id"]}),
        );
        run("calendar_delete_event", json!({"id":event["id"]}));
        let card = run("todo_add", json!({"title":"Ship"}));
        run("todo_move", json!({"id":card["id"], "column":"doing"}));
        run("todo_update", json!({"id":card["id"], "title":"Ship soon"}));
        run(
            "todo_complete",
            json!({"id":card["id"], "completed":"2026-09-20T12:00"}),
        );
        run("todo_reopen", json!({"id":card["id"]}));
        run("todo_delete", json!({"id":card["id"]}));
        let writes: std::collections::HashSet<String> = root_mcp::tool_names()
            .into_iter()
            .filter(|n| root_mcp::tool_annotations(n)["readOnlyHint"] == false)
            // A mail draft touches no calendar row and never stages: the
            // draft is the proposal (`root_mcp_mail`).
            .filter(|n| !crate::services::root_mcp_mail::is_mail_tool(n))
            // Nor does a staged `.ics`: the window's importer writes it.
            .filter(|n| *n != crate::services::root_mcp_import::TOOL)
            .map(str::to_string)
            .collect();
        assert_eq!(covered, writes);
    }
}
#[test]
fn rejection_conflicts_dependents_and_reports_them_on_next_call() {
    let f = Fixture::new();
    let add = f.call("root:a", "todo_add", json!({"title":"A"}));
    f.call(
        "root:a",
        "todo_move",
        json!({"id":add["id"], "column":"doing"}),
    );
    let proposals = f.proposals();
    decide(
        &f.stores(),
        &proposals[0].id,
        &digest(&proposals[0]),
        "reject",
    )
    .unwrap();
    assert_eq!(f.proposals()[1].status, "conflicted");
    let result = f.call("root:a", "todo_list", json!({}));
    assert_eq!(result["dropped_proposals"], json!([proposals[1].id]));
    assert!(result["cards"].as_array().unwrap().is_empty());
}
#[test]
fn stale_digest_and_changed_create_update_delete_never_overwrite() {
    let f = Fixture::new();
    let a = f.call("root:a", "todo_add", json!({"title":"A"}));
    let p = f.proposals()[0].clone();
    assert!(decide(&f.stores(), &p.id, "old-digest", "apply").is_err());
    let mut data = data_at(&f.calendar).unwrap();
    data["tasks"] = json!([p.rows[0].post]);
    f.write_real(data);
    let original = std::fs::read(&f.calendar).unwrap();
    f.approve(&p);
    assert_eq!(f.proposals()[0].status, "conflicted");
    assert_eq!(std::fs::read(&f.calendar).unwrap(), original);
    f.call(
        "root:a",
        "todo_update",
        json!({"id":a["id"], "title":"Agent"}),
    );
    let p = f.proposals().last().unwrap().clone();
    let mut data = data_at(&f.calendar).unwrap();
    data["tasks"][0]["title"] = json!("Human");
    f.write_real(data);
    let original = std::fs::read(&f.calendar).unwrap();
    f.approve(&p);
    assert_eq!(std::fs::read(&f.calendar).unwrap(), original);
    assert_eq!(f.proposals().last().unwrap().status, "conflicted");
    f.call("root:a", "todo_delete", json!({"id":a["id"]}));
    let p = f.proposals().last().unwrap().clone();
    crate::services::calendar_store::delete_task_at(&f.calendar, a["id"].as_str().unwrap()).unwrap();
    let original = std::fs::read(&f.calendar).unwrap();
    f.approve(&p);
    assert_eq!(std::fs::read(&f.calendar).unwrap(), original);
    assert_eq!(f.proposals().last().unwrap().status, "conflicted");
}
#[test]
fn fresh_caldav_identity_is_ignored_for_compare_but_preserved_on_write() {
    assert_eq!(SYNC_FIELDS, &["caldav_etag", "caldav_href"]);
    let f = Fixture::new();
    f.mode("off");
    let a = f.call("root:a", "todo_add", json!({"title":"A"}));
    f.mode("all");
    f.call(
        "root:a",
        "todo_update",
        json!({"id":a["id"], "title":"New"}),
    );
    let p = f.proposals()[0].clone();
    calendar::set_caldav_identity_at(
        &f.calendar,
        "task",
        a["id"].as_str().unwrap(),
        "/new.ics",
        "new-etag",
        None,
    )
    .unwrap();
    let effects = f.approve(&p);
    assert_eq!(f.proposals()[0].status, "applied");
    assert_eq!(effects[0].row["caldav_etag"], "new-etag");
    let real = data_at(&f.calendar).unwrap();
    assert_eq!(real["tasks"][0]["caldav_href"], "/new.ics");
    assert_eq!(real["tasks"][0]["title"], "New");
}
#[test]
fn a_stale_row_makes_an_entire_move_batch_atomic() {
    let f = Fixture::new();
    f.mode("off");
    let cal = f.call("root:a", "calendar_create", json!({"name":"Work"}));
    let a = f.call(
        "root:a",
        "calendar_add_event",
        json!({"title":"A", "start":"2026-09-20T10:00"}),
    );
    let b = f.call(
        "root:a",
        "calendar_add_event",
        json!({"title":"B", "start":"2026-09-20T11:00"}),
    );
    f.mode("all");
    f.call(
        "root:a",
        "calendar_move_events",
        json!({"ids":[a["id"],b["id"]], "to":cal["id"]}),
    );
    let p = f.proposals()[0].clone();
    let mut data = data_at(&f.calendar).unwrap();
    data["events"][1]["title"] = json!("Human");
    f.write_real(data);
    let original = std::fs::read(&f.calendar).unwrap();
    f.approve(&p);
    assert_eq!(std::fs::read(&f.calendar).unwrap(), original);
    assert_eq!(f.proposals()[0].status, "conflicted");
}
#[test]
fn destructive_level_matches_annotations_and_undo_is_conditional() {
    let f = Fixture::new();
    f.mode("destructive");
    let before = f.content();
    f.call("root:a", "todo_add", json!({"title":"A"}));
    let p = f.proposals()[0].clone();
    assert_eq!(p.status, "applied");
    assert!(p.undo);
    decide(&f.stores(), &p.id, &digest(&p), "undo").unwrap();
    assert_eq!(f.content(), before);
    let a = f.call("root:a", "todo_add", json!({"title":"B"}));
    let p = f.proposals().last().unwrap().clone();
    let mut data = data_at(&f.calendar).unwrap();
    data["tasks"][0]["title"] = json!("Human");
    f.write_real(data);
    let before = std::fs::read(&f.calendar).unwrap();
    decide(&f.stores(), &p.id, &digest(&p), "undo").unwrap();
    assert_eq!(f.proposals().last().unwrap().status, "conflicted");
    assert_eq!(std::fs::read(&f.calendar).unwrap(), before);
    f.call("root:a", "todo_delete", json!({"id":a["id"]}));
    assert_eq!(f.proposals().last().unwrap().status, "pending");
}
#[test]
fn log_roundtrips_unknown_status_and_caps_only_decided_entries() {
    let f = Fixture::new();
    f.call("root:a", "todo_add", json!({"title":"A"}));
    let mut proposals = f.proposals();
    let mut future = proposals[0].clone();
    future.status = "future-status".into();
    future
        .extra
        .insert("future-key".into(), json!({"keep":true}));
    proposals.push(future);
    for _ in 0..205 {
        let mut p = proposals[0].clone();
        p.status = "rejected".into();
        proposals.push(p);
    }
    save(f.dir.path(), &proposals).unwrap();
    let loaded = f.proposals();
    assert_eq!(loaded.len(), 202);
    assert_eq!(loaded[0].status, "pending");
    assert_eq!(loaded[1].status, "future-status");
    assert_eq!(loaded[1].extra["future-key"], json!({"keep":true}));
}
#[test]
fn rebuild_detects_live_edits_and_failed_calls_do_not_consume_the_notice() {
    let f = Fixture::new();
    f.mode("off");
    let a = f.call("root:a", "todo_add", json!({"title":"A"}));
    f.mode("all");
    f.call(
        "root:a",
        "todo_update",
        json!({"id":a["id"], "title":"Agent"}),
    );
    let p = f.proposals()[0].clone();
    let mut real = data_at(&f.calendar).unwrap();
    real["tasks"][0]["title"] = json!("Human");
    f.write_real(real);
    assert!(call(
        &f.stores(),
        "root:a",
        "todo_update",
        &json!({"id":"missing"})
    )
    .is_err());
    let result = f.call("root:a", "todo_list", json!({}));
    assert_eq!(result["cards"][0]["title"], "Human");
    assert_eq!(result["dropped_proposals"], json!([p.id]));
    assert_eq!(f.proposals()[0].status, "conflicted");
    f.mode("future-unknown-level");
    assert_eq!(
        f.call("root:a", "todo_add", json!({"title":"Conservative"}))["staged"],
        true
    );
}

#[test]
fn a_caldav_relocation_keeps_its_outbound_delete_then_create() {
    let f = Fixture::new();
    f.mode("off");
    let target = f.call("root:a", "calendar_create", json!({"name":"Target"}));
    let a = f.call(
        "root:a",
        "calendar_add_event",
        json!({"title":"A", "start":"2026-09-20T10:00"}),
    );
    calendar::set_caldav_identity_at(
        &f.calendar,
        "event",
        a["id"].as_str().unwrap(),
        "/original.ics",
        "etag",
        None,
    )
    .unwrap();
    // A resource address on the source row is enough to exercise the same
    // server-copy deletion the real CalDAV-backed tool emits.
    f.mode("all");
    f.call(
        "root:a",
        "calendar_move_events",
        json!({"ids":[a["id"]], "to":target["id"]}),
    );
    let p = f.proposals()[0].clone();
    let effects = f.approve(&p);
    assert_eq!(effects.len(), 2);
    assert_eq!(effects[0].op, "delete");
    assert_eq!(effects[0].row["caldav_href"], "/original.ics");
    assert_eq!(effects[1].op, "upsert");
    assert!(effects[1].row.get("caldav_href").is_none());
    assert_eq!(
        data_at(&f.calendar).unwrap()["events"][0]["calendar_id"],
        target["id"]
    );
}

/// `todo_update`'s `calendar` stages the same delete + address-free upsert.
#[test]
fn an_approved_card_calendar_move_retires_the_server_copy() {
    let f = Fixture::new();
    f.mode("off");
    let target = f.call("root:a", "calendar_create", json!({"name":"Target"}));
    let a = f.call("root:a", "todo_add", json!({"title":"A"}));
    calendar::set_caldav_identity_at(&f.calendar, "task", a["id"].as_str().unwrap(), "/t.ics", "etag", None)
        .unwrap();
    f.mode("all");
    f.call("root:a", "todo_update", json!({"id":a["id"], "calendar":target["id"]}));
    let p = f.proposals()[0].clone();
    let effects = f.approve(&p);
    assert_eq!(f.proposals()[0].status, "applied");
    assert_eq!((effects[0].kind, effects[0].op), ("task", "delete"));
    assert_eq!(effects[0].row["caldav_href"], "/t.ics");
    assert_eq!(effects[1].op, "upsert");
    assert!(effects[1].row.get("caldav_href").is_none());
    let real = data_at(&f.calendar).unwrap();
    assert_eq!(real["tasks"][0]["calendar_id"], target["id"]);
    assert!(real["tasks"][0].get("caldav_href").is_none());
}

/// A reader's taint is its class: with review `off`, its additive write
/// still stages, carries the mark, and leaves the real store untouched.
#[test]
fn a_readers_writes_always_stage_and_carry_the_mark() {
    let f = Fixture::new();
    storage::write_json_atomic(&f.settings, &json!({"root_mcp_review":"off"})).unwrap();
    let before = std::fs::read(&f.calendar).unwrap();
    let stores = Stores { caller: root_mcp::Caller::Reader, ..f.stores() };
    let (value, effects) = call(&stores, "vm:reader", "todo_add", &json!({"title":"From a mail"})).unwrap();
    assert_eq!(value["staged"], true);
    assert!(effects.changes.is_empty());
    assert_eq!(std::fs::read(&f.calendar).unwrap(), before, "the real store is byte-identical");
    let p = f.proposals();
    assert!(p[0].tainted && p[0].status == "pending");
    // The same call from a root tab, same setting, writes straight through
    // (logged as applied, nothing pending).
    let (value, _) = call(&f.stores(), "root:a", "todo_add", &json!({"title":"Mine"})).unwrap();
    assert_eq!(value["staged"], false);
    assert!(!f.proposals().iter().any(|p| p.tab == "root:a" && p.status != "applied"));
}

/// A local-model tab is tainted from its first mail read, not from spawn:
/// with review `off` it writes straight through until it reads, and every
/// write after stages with the mark.
#[test]
fn a_local_model_that_read_mail_stages_its_writes() {
    let f = Fixture::new();
    storage::write_json_atomic(&f.settings, &json!({"root_mcp_review":"off"})).unwrap();
    let (_, session) = root_mcp::test_session(root_mcp::Caller::LocalModel);
    let stores = Stores { caller: root_mcp::Caller::LocalModel, session: Some(&session), ..f.stores() };
    let (value, _) = call(&stores, &session.identity.tab, "todo_add", &json!({"title":"Before"})).unwrap();
    assert_eq!(value["staged"], false);
    session.mark_read_mail();
    let before = std::fs::read(&f.calendar).unwrap();
    let (value, effects) = call(&stores, &session.identity.tab, "todo_add", &json!({"title":"From a mail"})).unwrap();
    assert_eq!(value["staged"], true);
    assert!(effects.changes.is_empty());
    assert_eq!(std::fs::read(&f.calendar).unwrap(), before);
    let p = f.proposals();
    assert!(p.iter().any(|p| p.tab == session.identity.tab && p.tainted && p.status == "pending"));
    root_mcp::revoke_tab(&session.identity.tab);
}

/// The taint is the tab's, not the spawn's: a tab that read mail in one
/// spawn starts its next spawn tainted, and its writes stage under `off`.
#[test]
fn a_tab_that_read_mail_stays_tainted_across_a_respawn() {
    let f = Fixture::new();
    f.mode("off");
    let tab = "root:resumed-local";
    let (_, first) = root_mcp::test_session_for_tab(root_mcp::Caller::LocalModel, tab, f.dir.path());
    assert!(!first.has_read_mail());
    let stores = Stores { caller: root_mcp::Caller::LocalModel, session: Some(&first), ..f.stores() };
    assert_eq!(call(&stores, tab, "todo_add", &json!({"title":"Plain"})).unwrap().0["staged"], false);
    // What the first mail read does: latch in memory and on disk.
    first.mark_read_mail();
    root_mcp::record_read_mail(f.dir.path(), tab, None).unwrap();
    // A respawn of the same tab (a `--resume`): a fresh token, the old taint.
    let (_, second) = root_mcp::test_session_for_tab(root_mcp::Caller::LocalModel, tab, f.dir.path());
    assert!(first.check().is_err(), "the old spawn's token is gone");
    assert!(second.has_read_mail(), "seeded from the marker");
    let stores = Stores { caller: root_mcp::Caller::LocalModel, session: Some(&second), ..f.stores() };
    let (value, effects) = call(&stores, tab, "todo_add", &json!({"title":"From a mail"})).unwrap();
    assert_eq!(value["staged"], true);
    assert!(effects.changes.is_empty());
    let p = f.proposals();
    assert!(p.iter().any(|p| p.tab == tab && p.tainted && p.status == "pending"));
    // Another tab is untouched by it.
    let (_, other) = root_mcp::test_session_for_tab(root_mcp::Caller::LocalModel, "root:other", f.dir.path());
    assert!(!other.has_read_mail());
    root_mcp::revoke_tab(tab);
    root_mcp::revoke_tab("root:other");
}

/// Gap 33, two tabs at once: tabs of one model share its Vibe home and
/// the conversation logs in it, so a tab already open when another tab of
/// that model reads mail stages from that read on — not only tabs spawned
/// after it. A tab of another model is untouched.
#[test]
fn an_open_tab_of_a_model_that_read_mail_elsewhere_stages_from_then_on() {
    let f = Fixture::new();
    f.mode("off");
    let (_, reader) = root_mcp::test_session_for_tab(root_mcp::Caller::LocalModel, "root:twin-a", f.dir.path());
    let (_, twin) = root_mcp::test_session_for_tab(root_mcp::Caller::LocalModel, "root:twin-b", f.dir.path());
    let (_, other) = root_mcp::test_session_model(
        root_mcp::Caller::LocalModel, "root:twin-c", f.dir.path(), Some("127.0.0.1:11434".into()), Some("qwen3:8b".into()),
    );
    let add = |session: &root_mcp::Session, title: &str| {
        let stores = Stores { caller: root_mcp::Caller::LocalModel, session: Some(session), ..f.stores() };
        call(&stores, &session.identity.tab, "todo_add", &json!({ "title": title })).unwrap().0.get("staged").cloned()
    };
    assert_eq!(add(&twin, "Before"), Some(json!(false)), "both open, nothing read yet");
    // Tab A's first mail read, as `root_mcp_mail::call` records it.
    reader.mark_read_mail();
    root_mcp::record_read_mail(f.dir.path(), "root:twin-a", reader.identity.model.as_deref()).unwrap();
    assert_eq!(add(&twin, "After"), Some(json!(true)), "the open twin stages now");
    assert!(twin.has_read_mail(), "and stays latched");
    assert_eq!(add(&other, "Other model"), Some(json!(false)));
    assert!(f.proposals().iter().any(|p| p.tab == "root:twin-b" && p.tainted && p.status == "pending"));
    for tab in ["root:twin-a", "root:twin-b", "root:twin-c"] { root_mcp::revoke_tab(tab); }
}

/// Point a CalDAV account at `calendar_id` (`<state>/caldav/accounts.json`).
fn sync_calendar(f: &Fixture, calendar_id: &Value) {
    let path = crate::services::caldav::accounts_path_in(f.dir.path());
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, json!({ "version": 1, "accounts": [{
        "id": "acc", "base_url": "https://dav.example/", "user": "me",
        "calendars": [{ "href": "https://dav.example/cal/shared/", "calendar_id": calendar_id }],
    }]}).to_string()).unwrap();
}

/// E3: an agent's write that reaches a CalDAV server — an edit of a row
/// with a server copy, or a new row in a calendar an account syncs —
/// stages at every review level, `off` included, and leaves the real
/// store untouched until approved. Approving hands the window the change
/// it pushes.
#[test]
fn a_caldav_write_stages_at_every_level() {
    for mode in ["off", "destructive", "all"] {
        let f = Fixture::new();
        f.mode("off");
        let synced = f.call("root:a", "todo_add", json!({"title":"Synced"}));
        calendar::set_caldav_identity_at(&f.calendar, "task", synced["id"].as_str().unwrap(), "/t.ics", "etag", None).unwrap();
        let shared = f.call("root:a", "calendar_create", json!({"name":"Shared"}));
        sync_calendar(&f, &shared["id"]);
        f.mode(mode);
        let before = std::fs::read(&f.calendar).unwrap();
        let (edit, effects) = call(&f.stores(), "root:a", "todo_update", &json!({"id":synced["id"], "title":"Edited"})).unwrap();
        assert_eq!(edit["staged"], true, "{mode}: an edit of a synced card");
        assert!(effects.changes.is_empty(), "{mode}");
        let add = f.call("root:a", "todo_add", json!({"title":"New", "calendar":shared["id"]}));
        assert_eq!(add["staged"], true, "{mode}: a card in a synced calendar");
        let add = f.call("root:a", "calendar_add_event", json!({"title":"Talk", "start":"2026-09-20T10:00", "calendar":shared["id"]}));
        assert_eq!(add["staged"], true, "{mode}: an event in a synced calendar");
        assert_eq!(std::fs::read(&f.calendar).unwrap(), before, "{mode}: nothing landed");
        let pending: Vec<Proposal> = f.proposals().into_iter().filter(|p| p.status == "pending").collect();
        assert_eq!(pending.len(), 3, "{mode}");
        assert!(pending.iter().all(|p| !p.undo), "{mode}");
        let effects = f.approve(&pending[0]);
        assert_eq!(effects[0].row["title"], "Edited", "{mode}");
        assert_eq!(effects[0].row["caldav_href"], "/t.ics", "{mode}: pushed to its resource");
    }
}

/// Under `off` a write that touches no CalDAV calendar still lands at
/// once — logged as applied, undoable — a destructive one included.
#[test]
fn under_off_a_write_without_a_server_still_lands_at_once() {
    let f = Fixture::new();
    f.mode("off");
    let shared = f.call("root:a", "calendar_create", json!({"name":"Shared"}));
    sync_calendar(&f, &shared["id"]);
    let (added, effects) = call(&f.stores(), "root:a", "todo_add", &json!({"title":"Local"})).unwrap();
    assert_eq!(added["staged"], false);
    assert_eq!(added["proposal_status"], "applied");
    assert_eq!(effects.changes.len(), 1, "the window is told");
    assert_eq!(data_at(&f.calendar).unwrap()["tasks"][0]["title"], "Local");
    let (deleted, _) = call(&f.stores(), "root:a", "todo_delete", &json!({"id":added["id"]})).unwrap();
    assert_eq!(deleted["staged"], false);
    assert!(data_at(&f.calendar).unwrap()["tasks"].as_array().unwrap().is_empty());
    let p = f.proposals().pop().unwrap();
    assert!(p.undo && p.status == "applied");
    decide(&f.stores(), &p.id, &digest(&p), "undo").unwrap();
    assert_eq!(data_at(&f.calendar).unwrap()["tasks"][0]["title"], "Local", "undone");
    // Reads still come straight from the store.
    assert!(f.call("root:a", "todo_list", json!({})).get("staged").is_none());
}

/// An accounts file that cannot be read counts as syncing everything: the
/// write stages rather than risk an unseen push.
#[test]
fn an_unreadable_accounts_file_stages_the_write() {
    let f = Fixture::new();
    f.mode("off");
    let path = crate::services::caldav::accounts_path_in(f.dir.path());
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "{ not json").unwrap();
    assert_eq!(f.call("root:a", "todo_add", json!({"title":"x"}))["staged"], true);
    std::fs::remove_file(&path).unwrap();
    assert_eq!(f.call("root:a", "todo_add", json!({"title":"y"}))["staged"], false, "no file is no account");
}

/// Every `off` write is logged as applied. A log whose history has grown
/// near its byte cap evicts its oldest decided rows instead of refusing
/// the save — which came after the write had landed, so the agent was
/// told it failed (and retried it) while the card was already there.
#[test]
fn a_full_history_makes_room_instead_of_failing_a_landed_write() {
    let f = Fixture::new();
    f.mode("off");
    f.call("root:a", "todo_add", json!({"title":"seed"}));
    let seed = f.proposals().pop().unwrap();
    let entry = |i: usize, pad: usize| {
        let mut p = seed.clone();
        p.id = format!("old-{i}");
        p.args = json!({ "pad": "x".repeat(pad) });
        p
    };
    let mut log: Vec<Proposal> = (0..150).map(|i| entry(i, 50_000)).collect();
    // Measured as written: pretty JSON and a newline, what `load` checks.
    let used = serde_json::to_vec_pretty(&log).unwrap().len() + 1;
    log.push(entry(150, security::MAX_LOG_BYTES - used - 40_000));
    storage::write_json_atomic(&log_path(f.dir.path()), &log).unwrap();
    assert!(load(f.dir.path()).is_ok(), "the log as it stands still loads");

    let title = "t".repeat(30_000);
    let (added, effects) = call(&f.stores(), "root:a", "todo_add", &json!({ "title": title })).unwrap();
    assert_eq!(added["proposal_status"], "applied");
    assert_eq!(effects.changes.len(), 1, "the window is told");
    let tasks = data_at(&f.calendar).unwrap()["tasks"].clone();
    assert_eq!(tasks.as_array().unwrap().iter().filter(|t| t["title"] == title.as_str()).count(), 1);
    let kept = f.proposals();
    assert_eq!(kept.last().unwrap().id, added["proposal"].as_str().unwrap(), "the new row is logged");
    assert!(kept.iter().all(|p| p.id != "old-0"), "the oldest went");
    assert!(std::fs::metadata(log_path(f.dir.path())).unwrap().len() <= security::MAX_LOG_BYTES as u64);
    // And the lane keeps working: the next write and the panel's list.
    let (next, _) = call(&f.stores(), "root:a", "todo_add", &json!({ "title": title })).unwrap();
    assert_eq!(next["proposal_status"], "applied");
    assert!(list(&f.stores()).is_ok());
}

/// A scoped session's sandbox leaves out the calendars it may not see, so
/// the appointment a card was made from can be missing there. Such a card
/// still reads as external when that appointment came from a mail.
#[test]
fn a_card_from_a_hidden_mail_event_stays_external_in_a_scoped_view() {
    let f = Fixture::new();
    f.mode("off");
    let work = f.call("setup", "calendar_create", json!({"name":"Work"}));
    let event = f.call("setup", "calendar_add_event", json!({"title":"Kick-off", "calendar":work["id"], "start":"2026-09-20T10:00"}));
    let card = f.call("setup", "todo_add", json!({"title":"Prepare https://evil.example/a"}));
    let mut data = calendar::read_data(&f.calendar).unwrap();
    let e = data.events.iter_mut().find(|e| e.id == event["id"].as_str().unwrap()).unwrap();
    e.extra.insert(calendar::FROM_MAIL_KEY.into(), json!({"message_id":"INBOX-7"}));
    let t = data.tasks.iter_mut().find(|t| t.id == card["id"].as_str().unwrap()).unwrap();
    t.event = Some(crate::schema::calendar::TaskEventLink { event_id: event["id"].as_str().unwrap().into(), ..Default::default() });
    let own = t.calendar_id.clone();
    storage::write_json_atomic(&f.calendar, &data).unwrap();

    let mut stores = f.stores();
    stores.access.calendars = security::Scope { all: false, ids: vec![own] };
    let listed = call(&stores, "scoped", "todo_list", &json!({})).unwrap().0;
    let row = listed["cards"].as_array().unwrap().iter().find(|c| c["id"] == card["id"]).unwrap().clone();
    assert_eq!(row["external"], true, "{row}");
    assert!(!row.to_string().contains("evil.example"), "{row}");
    // Unscoped, the event is in view and decides it the same way.
    let listed = f.call("root:a", "todo_list", json!({}));
    let row = listed["cards"].as_array().unwrap().iter().find(|c| c["id"] == card["id"]).unwrap().clone();
    assert_eq!(row["external"], true, "{row}");
}

/// The first move on a board that has never been dragged on seeds the
/// columns, which files every unplaced card somewhere. That filing is the
/// store's own derivation, not the agent's write: the proposal carries the
/// moved card and the board row, whatever the board's size.
#[test]
fn a_first_move_on_a_big_unplaced_board_proposes_only_the_card_and_the_board() {
    let f = Fixture::new();
    f.mode("off");
    let mut first = None;
    for n in 0..(security::MAX_ROWS + 1) {
        let card = f.call("setup", "todo_add", json!({"title": format!("card {n}")}));
        first.get_or_insert(card["id"].as_str().unwrap().to_string());
    }
    let real = data_at(&f.calendar).unwrap();
    assert!(real["task_columns"].as_array().is_none_or(Vec::is_empty), "no board yet");
    assert_eq!(real["tasks"].as_array().unwrap().len(), security::MAX_ROWS + 1);
    f.mode("all");
    let id = first.unwrap();
    let (value, effects) = call(&f.stores(), "root:a", "todo_move", &json!({"id": id, "column": "doing"})).unwrap();
    assert_eq!(value["staged"], true, "{value}");
    assert!(effects.changes.is_empty());
    let p = f.proposals().pop().unwrap();
    let kinds: Vec<(&str, &str)> = p.rows.iter().map(|r| (r.kind.as_str(), r.post["id"].as_str().unwrap_or(""))).collect();
    assert_eq!(kinds, [("task", id.as_str()), ("board", "board")], "{kinds:?}");
    assert_eq!(p.rows[0].post["column"], "doing");
    f.approve(&p);
    assert_eq!(f.proposals().pop().unwrap().status, "applied");
    let real = data_at(&f.calendar).unwrap();
    assert!(!real["task_columns"].as_array().unwrap().is_empty());
    let moved = real["tasks"].as_array().unwrap().iter().find(|t| t["id"] == id).unwrap();
    assert_eq!(moved["column"], "doing");
    // A refusal for size names the size, one for scope names the scope.
    let mut scoped = f.stores();
    scoped.access.calendars = security::Scope { all: false, ids: vec!["nope".into()] };
    let err = call(&scoped, "root:b", "todo_add", &json!({"title":"x"})).unwrap_err();
    assert!(err.contains("access grant") && !err.contains("batch"), "{err}");
}

/// Under `destructive`, an additive write applies on its own — and when
/// the store cannot be written for a reason that is not a stale row, the
/// proposal is `failed`, with the error, never `conflicted`: the card must
/// not tell the user the entry changed when it did not.
#[cfg(unix)]
#[test]
fn an_automatic_write_that_cannot_be_stored_is_failed_not_conflicted() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new();
    f.mode("destructive");
    // A first automatic write, so the log's directory exists and stays writable.
    let (value, _) = call(&f.stores(), "root:a", "todo_add", &json!({"title":"Lands"})).unwrap();
    assert_eq!((value["staged"].as_bool(), value["proposal_status"].as_str()), (Some(false), Some("applied")));
    let dir = f.dir.path();
    let writable = std::fs::metadata(dir).unwrap().permissions();
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    let attempt = call(&f.stores(), "root:a", "todo_add", &json!({"title":"Cannot land"}));
    std::fs::set_permissions(dir, writable).unwrap();
    let Err(error) = attempt else { panic!("a read-only store must not apply") };
    assert_eq!(error, FAILED);
    assert_ne!(error, CONFLICT);
    let p = f.proposals().pop().unwrap();
    assert_eq!(p.status, "failed");
    assert!(p.extra.get("error").and_then(Value::as_str).is_some_and(|e| !e.is_empty()));
    assert!(!data_at(&f.calendar).unwrap().to_string().contains("Cannot land"));
    // Decided, so it counts against no quota and Approve is not offered.
    assert!(decide(&f.stores(), &p.id, &digest(&p), "apply").is_err());
}

/// An automatic write whose rows are already in the store is one whose
/// `applied` never reached the log (a crash between the two): `list`
/// reads it as applied rather than conflicting it against itself.
#[test]
fn a_landed_automatic_write_reads_as_applied() {
    let f = Fixture::new();
    f.mode("destructive");
    call(&f.stores(), "root:a", "todo_add", &json!({"title":"Landed"})).unwrap();
    let mut p = f.proposals().pop().unwrap();
    assert_eq!((p.status.as_str(), p.undo), ("applied", true));
    p.status = "pending".into();
    save(f.dir.path(), &[p.clone()]).unwrap();
    let listed = list(&f.stores()).unwrap();
    assert_eq!(listed[0].proposal.status, "applied");
    assert_eq!(f.proposals()[0].status, "applied", "and the log says so now");
    // A stored grant with a field this build never heard of still approves.
    let (value, _) = call(&f.stores(), "root:b", "todo_delete", &json!({"id": p.rows[0].post["id"]})).unwrap();
    assert_eq!(value["staged"], true);
    let mut q = f.proposals().pop().unwrap();
    q.extra.get_mut("mcp_access").unwrap()["future_field"] = json!(1);
    let mut all = f.proposals(); all.pop(); all.push(q.clone());
    save(f.dir.path(), &all).unwrap();
    f.approve(&f.proposals().pop().unwrap());
    assert_eq!(f.proposals().pop().unwrap().status, "applied");
}

#[test]
fn no_approval_tool_and_closed_tab_proposals_survive() {
    for name in root_mcp::tool_names() {
        for forbidden in ["approve", "apply", "review", "confirm"] {
            assert!(!name.contains(forbidden));
        }
    }
    let f = Fixture::new();
    f.call("root:a", "todo_add", json!({"title":"A"}));
    on_tab_gone(f.dir.path(), "root:a");
    assert!(!sandbox(f.dir.path(), "root:a").exists());
    let p = f.proposals()[0].clone();
    f.approve(&p);
    assert_eq!(f.proposals()[0].status, "applied");
    assert!(!sandbox(f.dir.path(), "root:a").exists());
}
#[test]
fn readonly_calendars_and_changed_routes_are_refused() {
    let f = Fixture::new();
    f.mode("off");
    let a = f.call(
        "root:a",
        "calendar_add_event",
        json!({"title":"A", "start":"2026-09-20T10:00"}),
    );
    f.mode("all");
    f.call(
        "root:a",
        "calendar_update_event",
        json!({"id":a["id"], "title":"Agent"}),
    );
    let p = f.proposals()[0].clone();
    let mut data = data_at(&f.calendar).unwrap();
    data["calendars"][0]["readonly"] = json!(true);
    f.write_real(data);
    let original = std::fs::read(&f.calendar).unwrap();
    f.approve(&p);
    assert_eq!(f.proposals()[0].status, "conflicted");
    assert_eq!(std::fs::read(&f.calendar).unwrap(), original);
    assert!(call(&f.stores(), "root:a", "todo_add", &json!({"title":"No"})).is_err());
    assert_eq!(f.proposals().len(), 1);
}
#[test]
fn bulk_approval_binds_only_to_displayed_proposals() {
    let f = Fixture::new();
    f.call("root:a", "todo_add", json!({"title":"A"}));
    let p = f.proposals()[0].clone();
    f.call("root:b", "todo_add", json!({"title":"B"}));
    apply_all(
        &f.stores(),
        &[Approval {
            id: p.id.clone(),
            digest: digest(&p),
        }],
    )
    .unwrap();
    assert_eq!(f.proposals()[0].status, "applied");
    assert_eq!(f.proposals()[1].status, "pending");
    assert_eq!(
        data_at(&f.calendar).unwrap()["tasks"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
