use super::*;

fn input(id: &str, message: &str) -> ProjectAgentPromptInput {
    ProjectAgentPromptInput {
        id: id.into(),
        message: message.into(),
        tags: None,
        target: None,
        phone_device: None,
    }
}

fn aimed(id: &str, message: &str, target: &str) -> ProjectAgentPromptInput {
    ProjectAgentPromptInput {
        target: Some(target.into()),
        ..input(id, message)
    }
}

fn tagged(id: &str, message: &str, tags: &[&str]) -> ProjectAgentPromptInput {
    ProjectAgentPromptInput {
        tags: Some(tags.iter().map(|t| t.to_string()).collect()),
        ..input(id, message)
    }
}

fn link(id: &str, from: &str, to: &str, kind: &str) -> PromptLinkInput {
    PromptLinkInput {
        id: id.into(),
        from: from.into(),
        to: to.into(),
        kind: kind.into(),
        target: Some("target-1".into()),
        preface: Vec::new(),
        paused: false,
    }
}

fn head(commit: &str, branch: Option<&str>) -> RepoHead {
    RepoHead {
        commit: commit.into(),
        branch: branch.map(str::to_string),
    }
}

#[test]
fn tags_are_normalized_deduped_and_capped() {
    let tags = validate_tags(&[
        " #Refactor ".into(),
        "unit tests".into(),
        "refactor".into(),
        "".into(),
        "#".into(),
    ])
    .unwrap();
    assert_eq!(tags, vec!["refactor", "unit-tests"]);
    assert!(validate_tags(&["x".repeat(MAX_TAG_BYTES + 1)]).is_err());
    let many: Vec<String> = (0..MAX_TAGS_PER_PROMPT + 1)
        .map(|i| format!("t{i}"))
        .collect();
    assert!(validate_tags(&many).is_err());
    assert!(validate_tags(&many[..MAX_TAGS_PER_PROMPT]).is_ok());
}

#[test]
fn upsert_keeps_tags_unless_the_editor_names_them() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", tagged("a", "one", &["paper", "tex"]), "t1").unwrap();
    // The phone edits the text and says nothing about tags: they stay.
    let prompts = apply_upsert(&mut file, "p", input("a", "two"), "t2").unwrap();
    assert_eq!(prompts[0].tags, vec!["paper", "tex"]);
    // An editor that names an empty list clears them.
    let prompts = apply_upsert(&mut file, "p", tagged("a", "two", &[]), "t3").unwrap();
    assert!(prompts[0].tags.is_empty());
    // A new prompt without tags starts untagged.
    let prompts = apply_upsert(&mut file, "p", input("b", "x"), "t4").unwrap();
    assert!(prompts[1].tags.is_empty());
}

#[test]
fn upsert_keeps_target_unless_the_editor_names_it() {
    let mut file = AgentPromptsFile::default();
    let aimed_at = validate_input(aimed("a", "one", "tab-1")).unwrap();
    let prompts = apply_upsert(&mut file, "p", aimed_at, "t1").unwrap();
    assert_eq!(prompts[0].target.as_deref(), Some("tab-1"));
    // The phone edits the text and says nothing about the target: it stays.
    let prompts = apply_upsert(&mut file, "p", input("a", "two"), "t2").unwrap();
    assert_eq!(prompts[0].target.as_deref(), Some("tab-1"));
    // An editor that names an empty target clears it, and the cleared row
    // serializes without the key so older builds read it as before.
    let cleared = validate_input(aimed("a", "two", " ")).unwrap();
    assert_eq!(cleared.target.as_deref(), Some(""));
    let prompts = apply_upsert(&mut file, "p", cleared, "t3").unwrap();
    assert_eq!(prompts[0].target, None);
    assert!(!serde_json::to_string(&prompts[0]).unwrap().contains("target"));
    // A new prompt aimed with an empty target starts unaimed, and a target
    // that is not an id is refused before it reaches the file.
    let prompts = apply_upsert(&mut file, "p", aimed("b", "x", ""), "t4").unwrap();
    assert_eq!(prompts[1].target, None);
    assert!(validate_input(aimed("c", "x", "bad\u{1}id")).is_err());
}

/// #2348: a phone's create or edit names the phone (it takes a desktop
/// prompt over); a desktop edit names none and keeps it.
#[test]
fn a_phone_edit_takes_a_prompt_over_and_a_desktop_edit_keeps_it() {
    let by = |id: &str, message: &str, phone: &str| ProjectAgentPromptInput {
        phone_device: Some(phone.into()),
        ..input(id, message)
    };
    let mut file = AgentPromptsFile::default();
    let prompts = apply_upsert(&mut file, "p", input("desk", "one"), "t1").unwrap();
    assert_eq!(prompts[0].phone_device, None);
    assert!(!serde_json::to_string(&prompts[0]).unwrap().contains("phone_device"));
    let prompts = apply_upsert(&mut file, "p", by("desk", "two", "phone-a"), "t2").unwrap();
    assert_eq!(prompts[0].phone_device.as_deref(), Some("phone-a"));
    let prompts = apply_upsert(&mut file, "p", input("desk", "three"), "t3").unwrap();
    assert_eq!(prompts[0].phone_device.as_deref(), Some("phone-a"), "the desktop's edit keeps it");
    let prompts = apply_upsert(&mut file, "p", by("desk", "four", "phone-b"), "t4").unwrap();
    assert_eq!(prompts[0].phone_device.as_deref(), Some("phone-b"));
    let prompts = apply_upsert(&mut file, "p", by("new", "x", "phone-a"), "t5").unwrap();
    assert_eq!(prompts[1].phone_device.as_deref(), Some("phone-a"));
    assert!(validate_input(by("c", "x", "bad\u{1}id")).is_err());
    // An older build's row (no field) reads back as desktop-made.
    let old: ProjectAgentPrompt = serde_json::from_str(
        r#"{"id":"o","message":"m","created_at":"t","updated_at":"t"}"#,
    )
    .unwrap();
    assert_eq!(old.phone_device, None);
}

#[test]
fn prompt_links_validate_upsert_and_prune_with_endpoints() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", input("a", "one"), "t1").unwrap();
    apply_upsert(&mut file, "p", input("b", "two"), "t1").unwrap();
    let stored = apply_link_upsert(
        &mut file,
        "p",
        validate_link(link("l", "a", "b", "after")).unwrap(),
    )
    .unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].target.as_deref(), Some("target-1"));
    assert!(validate_link(link("x", "a", "a", "related")).is_err());
    assert!(validate_link(link("x", "a", "b", "unknown")).is_err());
    apply_delete(&mut file, "p", "b");
    assert!(!file.links.contains_key("p"));
}

#[test]
fn an_after_link_carries_commands_and_a_related_one_cannot() {
    let with = |kind: &str, preface: &[&str]| PromptLinkInput {
        preface: preface.iter().map(|c| c.to_string()).collect(),
        ..link("l", "a", "b", kind)
    };
    let stored = validate_link(with("after", &[" /clear "])).unwrap();
    assert_eq!(stored.preface, vec!["/clear"]);
    assert!(serde_json::to_string(&stored).unwrap().contains("\"preface\""));
    // No commands: the key is omitted, so an older build reads the edge as before.
    let plain = validate_link(link("l", "a", "b", "after")).unwrap();
    assert!(!serde_json::to_string(&plain).unwrap().contains("preface"));
    assert!(validate_link(with("related", &["/clear"])).is_err());
    assert!(validate_link(with("after", &["clear"])).is_err());
    let many: Vec<&str> = vec!["/clear"; agent_tasks::MAX_PREFACE_COMMANDS + 1];
    assert!(validate_link(with("after", &many)).is_err());
}

#[test]
fn a_paused_flag_is_kept_on_an_after_edge_only_and_round_trips() {
    let paused = |kind: &str| PromptLinkInput { paused: true, ..link("l", "a", "b", kind) };
    let stored = validate_link(paused("after")).unwrap();
    assert!(stored.paused);
    let json = serde_json::to_string(&stored).unwrap();
    assert!(json.contains("\"paused\":true"));
    assert_eq!(serde_json::from_str::<PromptLink>(&json).unwrap(), stored);
    // On a related edge the flag means nothing and is dropped.
    assert!(!validate_link(paused("related")).unwrap().paused);
    // Not paused: the key is never written, so an older build reads the edge as before.
    let plain = validate_link(link("l", "a", "b", "after")).unwrap();
    assert!(!plain.paused);
    assert!(!serde_json::to_string(&plain).unwrap().contains("paused"));
}

#[test]
fn a_link_file_written_before_the_flag_loads_unpaused() {
    let old = r#"{"id":"l","from":"a","to":"b","kind":"after","target":"t1","preface":["/clear"]}"#;
    let link: PromptLink = serde_json::from_str(old).unwrap();
    assert!(!link.paused);
    assert_eq!(serde_json::to_string(&link).unwrap(), old);
    // The input the frontend sends for an ordinary link carries no such key.
    let input: PromptLinkInput = serde_json::from_str(r#"{"id":"l","from":"a","to":"b","kind":"after"}"#).unwrap();
    assert!(!input.paused);
}

#[test]
fn re_saving_an_edge_without_the_flag_resumes_it() {
    let mut file = AgentPromptsFile::default();
    for id in ["a", "b"] {
        apply_upsert(&mut file, "p", input(id, id), "t1").unwrap();
    }
    let held = PromptLinkInput { paused: true, ..link("ab", "a", "b", "after") };
    let links = apply_link_upsert(&mut file, "p", validate_link(held).unwrap()).unwrap();
    assert!(links[0].paused);
    let links = apply_link_upsert(&mut file, "p", validate_link(link("ab", "a", "b", "after")).unwrap()).unwrap();
    assert!(!links[0].paused);
}

#[test]
fn an_after_link_that_closes_a_loop_or_joins_is_refused() {
    let mut file = AgentPromptsFile::default();
    for id in ["a", "b", "c", "d"] {
        apply_upsert(&mut file, "p", input(id, id), "t1").unwrap();
    }
    let put = |file: &mut AgentPromptsFile, id: &str, from: &str, to: &str, kind: &str| {
        apply_link_upsert(file, "p", validate_link(link(id, from, to, kind)).unwrap())
    };
    put(&mut file, "ab", "a", "b", "after").unwrap();
    assert_eq!(put(&mut file, "ba", "b", "a", "after"), Err(LINK_CYCLE_ERROR.to_string()));
    put(&mut file, "bc", "b", "c", "after").unwrap();
    assert_eq!(put(&mut file, "ca", "c", "a", "after"), Err(LINK_CYCLE_ERROR.to_string()));
    assert_eq!(put(&mut file, "dc", "d", "c", "after"), Err(LINK_JOIN_ERROR.to_string()));
    // A related edge is no sequence, and re-saving an edge is not a join with itself.
    put(&mut file, "dc", "d", "c", "related").unwrap();
    put(&mut file, "ca", "c", "a", "related").unwrap();
    put(&mut file, "bc", "b", "c", "after").unwrap();
    // Moving an existing edge onto a prompt that already waits is a join.
    assert_eq!(put(&mut file, "ab", "a", "c", "after"), Err(LINK_JOIN_ERROR.to_string()));
    assert_eq!(file.links["p"].len(), 4);
}

#[test]
fn an_edge_of_a_join_written_before_the_check_can_still_be_edited() {
    let mut file = AgentPromptsFile::default();
    for id in ["a", "b", "c", "d"] {
        apply_upsert(&mut file, "p", input(id, id), "t1").unwrap();
    }
    // Stored before joins were refused: a and b both lead into c.
    let joined = ["ac", "bc"].map(|id| validate_link(link(id, &id[..1], "c", "after")).unwrap());
    file.links.insert("p".into(), joined.to_vec());
    let preface = PromptLinkInput {
        preface: vec!["/clear".into()],
        ..link("bc", "b", "c", "after")
    };
    let stored = apply_link_upsert(&mut file, "p", validate_link(preface).unwrap()).unwrap();
    let bc = stored.iter().find(|edge| edge.id == "bc").unwrap();
    assert_eq!(bc.preface, vec!["/clear".to_string()]);
    // Only an unchanged edge is exempt: a new edge or a changed end still joins.
    let put = |file: &mut AgentPromptsFile, id: &str, from: &str| {
        apply_link_upsert(file, "p", validate_link(link(id, from, "c", "after")).unwrap())
    };
    assert_eq!(put(&mut file, "dc", "d"), Err(LINK_JOIN_ERROR.to_string()));
    assert_eq!(put(&mut file, "bc", "d"), Err(LINK_JOIN_ERROR.to_string()));
    assert_eq!(file.links["p"].len(), 2);
}

#[test]
fn a_session_roll_draws_its_edge_beside_a_manual_after_edge() {
    let mut file = AgentPromptsFile::default();
    let on = |id: &str, session: &str, sent_at: &str| RecordedAgentPromptInput {
        sent: SentAgentPromptInput {
            session_id: Some(session.into()),
            tab_id: Some("launch".into()),
            sent_at: Some(sent_at.into()),
            ..sent("Claude")
        },
        ..recorded(id, id, "delivered")
    };
    let a = on("a", "launch", "2026-09-15T08:00:00Z");
    apply_record(&mut file, "p", &a, &a.sent, None, Some("startup"), "t");
    let b = on("b", "launch", "2026-09-15T08:05:00Z");
    apply_record(&mut file, "p", &b, &b.sent, None, Some("startup"), "t");
    let c = on("c", "cleared", "2026-09-15T08:10:00Z");
    apply_record(&mut file, "p", &c, &c.sent, None, None, "t");
    // The user already made `c` wait on `a`…
    apply_link_upsert(&mut file, "p", validate_link(link("manual", "a", "c", "after")).unwrap()).unwrap();
    // …and the hook then says the session rolled by `/clear`: the history's
    // own edge into `c` is still drawn, though it counts as a second incoming one.
    apply_record(&mut file, "p", &c, &c.sent, None, Some("clear"), "t");
    let roll = file.links["p"].iter().find(|edge| edge.id == "roll:c").unwrap();
    assert_eq!((roll.from.as_str(), roll.kind.as_str()), ("b", "after"));
    assert!(file.links["p"].iter().any(|edge| edge.id == "manual"));
}

#[test]
fn archive_keeps_a_link_when_the_endpoint_moves_to_history() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", input("a", "one"), "t1").unwrap();
    apply_upsert(&mut file, "p", input("b", "two"), "t1").unwrap();
    apply_link_upsert(
        &mut file,
        "p",
        validate_link(link("l", "a", "b", "after")).unwrap(),
    )
    .unwrap();
    apply_archive(&mut file, "p", "a", &sent("Claude"), None, None, "t2").unwrap();
    assert_eq!(file.links["p"].len(), 1);
}

#[test]
fn archive_carries_tags_and_stamps_the_head() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", tagged("a", "one", &["paper"]), "t1").unwrap();
    let moved = apply_archive(
        &mut file,
        "p",
        "a",
        &sent("Claude"),
        Some(&head("abcdef0123456789", Some("develop"))),
        None,
        "t2",
    )
    .unwrap();
    assert_eq!(moved.tags, vec!["paper"]);
    assert_eq!(moved.commit.as_deref(), Some("abcdef0123456789"));
    assert_eq!(moved.branch.as_deref(), Some("develop"));
    assert!(moved.files.is_empty());
    // Without a repo there is no blame, and no fake one either.
    apply_upsert(&mut file, "p", input("b", "two"), "t3").unwrap();
    let plain = apply_archive(&mut file, "p", "b", &sent("Claude"), None, None, "t4").unwrap();
    assert!(plain.commit.is_none() && plain.branch.is_none());
}

#[test]
fn a_delivery_keeps_the_send_row_tags_and_takes_the_fresher_head() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", tagged("a", "one", &["paper"]), "t1").unwrap();
    apply_archive(
        &mut file,
        "p",
        "a",
        &sent("Claude"),
        Some(&head("1111111", Some("main"))),
        None,
        "t2",
    )
    .unwrap();
    let entry = recorded("a", "one", "delivered");
    // Delivered from a later commit: that is the one the agent started from.
    let row = apply_record(
        &mut file,
        "p",
        &entry,
        &entry.sent,
        Some(&head("2222222", None)),
        None,
        "t3",
    );
    assert_eq!(row.tags, vec!["paper"]);
    assert_eq!(row.commit.as_deref(), Some("2222222"));
    assert!(row.branch.is_none());
    // A delivery that could not read HEAD keeps what the send stamped.
    let row = apply_record(&mut file, "p", &entry, &entry.sent, None, None, "t4");
    assert_eq!(row.commit.as_deref(), Some("2222222"));
    // The blame lands on the row and survives a later re-record.
    let blamed = apply_blame(
        &mut file,
        "p",
        "a",
        vec!["src/a.rs".into()],
        Some("claude-opus-4-1-20250805".into()),
        "t5",
    )
    .unwrap();
    assert_eq!(blamed.files, vec!["src/a.rs"]);
    assert_eq!(blamed.files_at.as_deref(), Some("t5"));
    assert_eq!(blamed.model.as_deref(), Some("claude-opus-4-1-20250805"));
    let row = apply_record(&mut file, "p", &entry, &entry.sent, None, None, "t6");
    assert_eq!(row.files, vec!["src/a.rs"]);
    assert_eq!(row.model.as_deref(), Some("claude-opus-4-1-20250805"));
    // A blame whose transcript names no model keeps the one recorded.
    let blamed = apply_blame(&mut file, "p", "a", vec![], None, "t6").unwrap();
    assert_eq!(blamed.model.as_deref(), Some("claude-opus-4-1-20250805"));
    // A row that is gone records nothing.
    assert!(apply_blame(&mut file, "p", "missing", vec![], None, "t7").is_none());
    assert_eq!(file.history["p"].len(), 1, "still one prompt, one row");
}

#[test]
fn upsert_keeps_created_at_and_moves_updated_at() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", input("a", "one"), "t1").unwrap();
    let prompts = apply_upsert(&mut file, "p", input("a", "two"), "t2").unwrap();
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0].message, "two");
    assert_eq!(prompts[0].created_at, "t1");
    assert_eq!(prompts[0].updated_at, "t2");
}

#[test]
fn projects_are_isolated_and_capped() {
    let mut file = AgentPromptsFile::default();
    for index in 0..MAX_PROMPTS_PER_PROJECT {
        apply_upsert(&mut file, "p", input(&format!("id-{index}"), "x"), "t").unwrap();
    }
    assert!(apply_upsert(&mut file, "p", input("overflow", "x"), "t").is_err());
    // Another project starts at zero.
    assert_eq!(
        apply_upsert(&mut file, "q", input("first", "x"), "t")
            .unwrap()
            .len(),
        1
    );
    apply_delete(&mut file, "q", "first");
    assert!(!file.projects.contains_key("q"));
    assert_eq!(file.projects["p"].len(), MAX_PROMPTS_PER_PROJECT);
}

#[test]
fn reorder_follows_the_named_order_and_keeps_the_rest() {
    let mut file = AgentPromptsFile::default();
    for id in ["a", "b", "c"] {
        apply_upsert(&mut file, "p", input(id, id), "t").unwrap();
    }
    // A drag that moved `c` to the top, named against the list as read.
    let prompts = apply_reorder(&mut file, "p", &["c".into(), "a".into(), "b".into()]);
    assert_eq!(
        prompts.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["c", "a", "b"]
    );
    // An unknown id is ignored, and a prompt the caller never saw — one
    // collected between its read and this write — survives at the end.
    apply_upsert(&mut file, "p", input("d", "d"), "t").unwrap();
    let prompts = apply_reorder(&mut file, "p", &["b".into(), "gone".into(), "b".into()]);
    assert_eq!(
        prompts.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["b", "c", "a", "d"]
    );
    // Another project is untouched, and an unknown one is not created.
    assert!(apply_reorder(&mut file, "q", &["a".into()]).is_empty());
    assert!(!file.projects.contains_key("q"));
}

/// A phone's send-now is archived naming the phone; the scheduler's
/// delivery of it, from a rule that predates the field, must not wipe
/// that, while a delivery that names a phone is the one that counts.
#[test]
fn a_delivery_keeps_the_phone_its_send_named() {
    let mut file = AgentPromptsFile::default();
    let from_phone = SentAgentPromptInput { phone_device: Some("phone-a".into()), phone_name: Some("Pixel".into()), ..sent("Claude") };
    let entry = RecordedAgentPromptInput { sent: from_phone.clone(), ..recorded("q", "go", "delivered") };
    apply_record(&mut file, "p", &entry, &from_phone, None, None, "t1");
    let silent = sent("Claude");
    let row = apply_record(&mut file, "p", &entry, &silent, None, None, "t2");
    assert_eq!((row.phone_device.as_deref(), row.phone_name.as_deref()), (Some("phone-a"), Some("Pixel")));
    let other = SentAgentPromptInput { phone_device: Some("phone-b".into()), ..sent("Claude") };
    let row = apply_record(&mut file, "p", &entry, &other, None, None, "t3");
    assert_eq!((row.phone_device.as_deref(), row.phone_name.as_deref()), (Some("phone-b"), None));
    assert!(validate_sent(SentAgentPromptInput { phone_device: Some(String::new()), ..sent("Claude") }).is_err());
}

fn sent(label: &str) -> SentAgentPromptInput {
    SentAgentPromptInput {
        schedule_origin: None,
        tab_label: label.into(),
        session_id: Some("session-1".into()),
        tab_id: None,
        preface: vec!["/clear".into()],
        agent: Some("claude".into()),
        result: None,
        scheduled_for: None,
        sent_at: None,
        phone_device: None,
        phone_name: None,
    }
}

#[test]
fn a_prompt_recorded_after_the_fact_keeps_its_time_and_place() {
    let mut file = AgentPromptsFile::default();
    let at = |id: &str, sent_at: Option<&str>| RecordedAgentPromptInput {
        sent: SentAgentPromptInput {
            result: Some("delivered".into()),
            sent_at: sent_at.map(str::to_string),
            ..sent("Claude")
        },
        ..recorded(id, id, "delivered")
    };
    let input = at("late", None);
    apply_record(&mut file, "p", &input, &input.sent, None, None, "2026-09-15T08:30:00+00:00");
    let input = at("early", Some("2026-09-15T08:21:48.991Z"));
    apply_record(&mut file, "p", &input, &input.sent, None, None, "2026-09-15T08:31:00+00:00");
    let history = &file.history["p"];
    assert_eq!(history.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), ["early", "late"]);
    assert_eq!(history[0].sent_at, "2026-09-15T08:21:48.991Z");
    assert!(validate_sent(SentAgentPromptInput { sent_at: Some("yesterday".into()), ..sent("Claude") }).is_err());
}

#[test]
fn a_rolled_session_links_the_new_rows_to_the_tabs_previous_session() {
    let mut file = AgentPromptsFile::default();
    let on = |id: &str, session: &str, sent_at: &str| RecordedAgentPromptInput {
        sent: SentAgentPromptInput {
            session_id: Some(session.into()),
            tab_id: Some("launch".into()),
            sent_at: Some(sent_at.into()),
            ..sent("Claude")
        },
        ..recorded(id, id, "delivered")
    };
    let links = |file: &AgentPromptsFile| file.links.get("p").cloned().unwrap_or_default();
    // The tab's first session: nothing to join.
    let a = on("a", "launch", "2026-09-15T08:00:00Z");
    apply_record(&mut file, "p", &a, &a.sent, None, Some("startup"), "t");
    let b = on("b", "launch", "2026-09-15T08:05:00Z");
    apply_record(&mut file, "p", &b, &b.sent, None, Some("startup"), "t");
    assert!(links(&file).is_empty());
    // `/clear` rolled the id: the first row under the new one is joined to
    // the tab's newest earlier row by an `after` edge carrying `/clear`.
    let c = on("c", "cleared", "2026-09-15T08:10:00Z");
    apply_record(&mut file, "p", &c, &c.sent, None, Some("clear"), "t");
    let drawn = links(&file);
    assert_eq!(drawn.len(), 1);
    assert_eq!((drawn[0].from.as_str(), drawn[0].to.as_str(), drawn[0].kind.as_str()), ("b", "c", "after"));
    assert_eq!(drawn[0].preface, vec!["/clear".to_string()]);
    // The rest of the session fold into the same card: no second edge, and
    // a re-record of the first row updates its edge rather than doubling it.
    let d = on("d", "cleared", "2026-09-15T08:15:00Z");
    apply_record(&mut file, "p", &d, &d.sent, None, Some("clear"), "t");
    apply_record(&mut file, "p", &c, &c.sent, None, Some("clear"), "t");
    assert_eq!(links(&file).len(), 1);
    // A `/resume` (or a hook that did not say) joins with a plain edge.
    let e = on("e", "resumed", "2026-09-15T08:20:00Z");
    apply_record(&mut file, "p", &e, &e.sent, None, Some("resume"), "t");
    let drawn = links(&file);
    assert_eq!(drawn.len(), 2);
    assert_eq!((drawn[1].from.as_str(), drawn[1].to.as_str(), drawn[1].kind.as_str()), ("d", "e", "related"));
    assert!(drawn[1].preface.is_empty());
    // Another tab's session is not this tab's: no edge across tabs, and a
    // row without a tab id draws nothing.
    let other = RecordedAgentPromptInput {
        sent: SentAgentPromptInput {
            session_id: Some("elsewhere".into()),
            tab_id: Some("other-launch".into()),
            ..sent("Codex")
        },
        ..recorded("f", "f", "delivered")
    };
    apply_record(&mut file, "p", &other, &other.sent, None, Some("clear"), "t");
    let untagged = on("g", "fresh", "2026-09-15T08:30:00Z");
    let untagged = RecordedAgentPromptInput {
        sent: SentAgentPromptInput { tab_id: None, ..untagged.sent },
        ..untagged
    };
    apply_record(&mut file, "p", &untagged, &untagged.sent, None, Some("clear"), "t");
    assert_eq!(links(&file).len(), 2);
    // The edge lives on the history: a row that is gone takes its edge.
    file.history.get_mut("p").unwrap().retain(|row| row.id != "e");
    prune_links(&mut file, "p");
    assert_eq!(links(&file).len(), 1);
}

#[test]
fn archive_moves_the_prompt_and_keeps_its_created_at() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", input("a", "one"), "t1").unwrap();
    let moved = apply_archive(&mut file, "p", "a", &sent("Claude"), None, None, "t2").unwrap();
    assert_eq!(moved.created_at, "t1");
    assert_eq!(moved.sent_at, "t2");
    assert_eq!(moved.tab_label, "Claude");
    assert_eq!(moved.session_id.as_deref(), Some("session-1"));
    assert!(!file.projects.contains_key("p"));
    assert_eq!(file.history["p"].len(), 1);
    // A prompt that is already gone records nothing and does not panic.
    assert!(apply_archive(&mut file, "p", "a", &sent("Claude"), None, None, "t3").is_none());
}

#[test]
fn history_is_capped_oldest_first() {
    let mut file = AgentPromptsFile::default();
    for index in 0..MAX_HISTORY_PER_PROJECT + 3 {
        let id = format!("id-{index}");
        apply_upsert(&mut file, "p", input(&id, "x"), "t").unwrap();
        apply_archive(&mut file, "p", &id, &sent("Claude"), None, None, "t").unwrap();
    }
    let history = &file.history["p"];
    assert_eq!(history.len(), MAX_HISTORY_PER_PROJECT);
    assert_eq!(history[0].id, "id-3");
    assert_eq!(
        history[history.len() - 1].id,
        format!("id-{}", MAX_HISTORY_PER_PROJECT + 2)
    );
}

fn recorded(id: &str, message: &str, result: &str) -> RecordedAgentPromptInput {
    RecordedAgentPromptInput {
        id: id.into(),
        message: message.into(),
        created_at: None,
        sent: SentAgentPromptInput {
            result: Some(result.into()),
            scheduled_for: Some("2026-09-02T09:00".into()),
            ..sent("Claude")
        },
    }
}

#[test]
fn a_delivery_updates_the_entry_its_send_already_wrote() {
    let mut file = AgentPromptsFile::default();
    apply_upsert(&mut file, "p", input("a", "one"), "t1").unwrap();
    apply_archive(&mut file, "p", "a", &sent("Claude"), None, None, "t2").unwrap();
    // Queued: on the history, with no outcome yet.
    assert_eq!(file.history["p"].len(), 1);
    assert!(file.history["p"][0].result.is_none());

    let entry = recorded("a", "one", "delivered");
    let recorded = apply_record(&mut file, "p", &entry, &entry.sent, None, None, "t3");
    assert_eq!(file.history["p"].len(), 1, "one prompt, one row");
    assert_eq!(recorded.result.as_deref(), Some("delivered"));
    assert_eq!(recorded.sent_at, "t3");
    // The collection time survives the update; the send time moves.
    assert_eq!(recorded.created_at, "t1");
    assert_eq!(recorded.scheduled_for.as_deref(), Some("2026-09-02T09:00"));
    assert_eq!(recorded.agent.as_deref(), Some("claude"));
}

#[test]
fn a_schedule_that_was_never_collected_records_a_new_row() {
    let mut file = AgentPromptsFile::default();
    let first = recorded("s1@2026-09-02T09:00", "daily standup", "delivered");
    apply_record(&mut file, "p", &first, &first.sent, None, None, "t1");
    let second = recorded("s1@2026-09-03T09:00", "daily standup", "missed");
    apply_record(&mut file, "p", &second, &second.sent, None, None, "t2");
    let history = &file.history["p"];
    assert_eq!(history.len(), 2, "each occurrence is its own row");
    assert_eq!(history[1].result.as_deref(), Some("missed"));
    assert!(file.projects.is_empty(), "nothing was collected");
}

#[test]
fn send_facts_are_validated() {
    assert!(validate_sent(SentAgentPromptInput {
        tab_label: "   ".into(),
        ..sent("x")
    })
    .is_err());
    assert!(validate_sent(SentAgentPromptInput {
        tab_label: "Claude".into(),
        preface: vec!["clear".into()],
        ..sent("x")
    })
    .is_err());
    // A result the UI has no pill for is refused rather than stored.
    assert!(validate_sent(SentAgentPromptInput {
        result: Some("queued".into()),
        ..sent("Claude")
    })
    .is_err());
    assert!(validate_sent(SentAgentPromptInput {
        result: Some("delivered".into()),
        ..sent("Claude")
    })
    .is_ok());
    let clean = validate_sent(SentAgentPromptInput {
        tab_label: "Claude\u{1b}[31m".into(),
        session_id: None,
        preface: vec!["  /clear ".into()],
        ..sent("x")
    })
    .unwrap();
    assert_eq!(clean.tab_label, "Claude[31m");
    assert_eq!(clean.preface, vec!["/clear".to_string()]);

    // A caller's schedule origin carries no unknown field into the
    // history: `ScheduleOrigin`'s flattened map is the file's, never the
    // caller's (screen 2026-10-15 follow-up F-b).
    let planted: SentAgentPromptInput = serde_json::from_value(serde_json::json!({
        "schedule_origin": { "by": "agent", "session": "s", "at": "a", "planted": true },
        "tab_label": "Claude",
    }))
    .unwrap();
    assert_eq!(planted.schedule_origin.as_ref().unwrap().extra.len(), 1);
    let clean = validate_sent(planted).unwrap();
    let origin = clean.schedule_origin.expect("the origin itself stays");
    assert_eq!(origin.session, "s");
    assert!(origin.extra.is_empty(), "{:?}", origin.extra);
}

#[test]
fn validation_sanitizes_and_rejects_empty_or_oversized() {
    assert!(validate_input(input("a", "  \r\n ")).is_err());
    assert!(validate_input(input("", "hello")).is_err());
    assert!(validate_input(input("a", &"x".repeat(MAX_MESSAGE_BYTES + 1))).is_err());
    let clean = validate_input(input("a", "one\r\ntwo\u{1b}[31m  ")).unwrap();
    assert_eq!(clean.message, "one\ntwo[31m");
}
#[test]
fn the_assistant_scope_keeps_no_prompt_history() {
    let dir = tempfile::tempdir().unwrap();
    let wrote = record_at(dir.path(), crate::storage::ASSISTANT_SCOPE, recorded("a", "what is a monad", "delivered")).unwrap();
    assert!(wrote.is_empty());
    assert!(!file_path(dir.path()).exists(), "nothing was written for the chat assistant");
    // Another scope still records.
    let kept = record_at(dir.path(), "p1", recorded("b", "hello", "delivered")).unwrap();
    assert_eq!(kept.len(), 1);
    assert!(list_at(dir.path(), crate::storage::ASSISTANT_SCOPE).unwrap().is_empty());
    // Any spelling of the id is the same folder on a case-folding filesystem.
    for id in ["Assistant", " assistant", "ASSISTANT"] {
        let wrote = record_at(dir.path(), id, recorded("c", "what is a monad", "delivered")).unwrap();
        assert!(wrote.is_empty(), "{id:?}");
    }
    assert!(list_at(dir.path(), "Assistant").unwrap().is_empty());
    assert!(records_nothing_for("Assistant") && !records_nothing_for("p1"));
}
