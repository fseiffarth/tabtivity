use super::*;
use crate::services::root_mcp::{self, test_session_bound};

/// A project folder with `docs/draft.pdf`, `docs/other.pdf` and an outbox
/// copy of the draft, and a state dir for its markups.
struct World { _state: tempfile::TempDir, _root: tempfile::TempDir, state: PathBuf, root: PathBuf }

fn world() -> World {
    let state = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::write(root.join("docs").join("draft.pdf"), b"%PDF-1.4\n").unwrap();
    std::fs::write(root.join("docs").join("other.pdf"), b"%PDF-1.4\n").unwrap();
    let ob = root.join(outbox::OUTBOX_DIR);
    std::fs::create_dir_all(&ob).unwrap();
    std::fs::write(ob.join("20261004-120000-draft.pdf"), b"%PDF-1.4\n").unwrap();
    std::fs::write(ob.join(".20261004-120000-draft.pdf.src"), "docs/draft.pdf").unwrap();
    World { state: state.path().to_path_buf(), _state: state, _root: dir, root }
}

fn with_ctx<T>(w: &World, enabled: bool, run: impl FnOnce(&Context) -> T) -> T {
    let root = w.root.clone();
    let find = move || Some(root.clone());
    run(&Context { enabled, root: &find, state_dir: &w.state })
}

fn call(session: &Session, name: &str, args: Value, ctx: &Context) -> Value {
    let msg = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}});
    let reply = handle_with(session, &msg, ctx).unwrap();
    assert_eq!(reply["result"]["isError"], false, "{reply}");
    reply["result"]["structuredContent"].clone()
}

fn q(question: &str, labels: &[&str]) -> Value {
    json!({"question": question, "options": labels.iter().map(|l| json!({"label": l})).collect::<Vec<_>>()})
}

fn ask_on(file: &str, questions: Vec<Value>) -> Value { json!({"file": file, "questions": questions}) }

/// A fresh tab bound to (project, target), unique per test.
fn tab(name: &str) -> (Session, String, String) {
    let project = format!("p-{name}");
    let target = format!("t-{name}");
    let (_, s) = test_session_bound(Caller::Marker, &format!("{project}:{name}"), &project, &target);
    (s, project, target)
}

/// Another tab of the same project.
fn sibling(project: &str, name: &str) -> (Session, String) {
    let target = format!("t-{name}");
    let (_, s) = test_session_bound(Caller::Marker, &format!("{project}:{name}"), project, &target);
    (s, target)
}

fn one(i: usize) -> Vec<Answer> { vec![Answer { options: vec![i], other: None }] }

#[test]
fn validation_bounds_are_enforced_before_anything_is_stored() {
    let w = world();
    let (s, project, _) = tab("bounds");
    with_ctx(&w, true, |ctx| {
        let long = |n: usize| "é".repeat(n);
        let refusals = [
            json!({"questions": []}),
            json!({"questions": [q("a?", &["x", "y"]), q("b?", &["x", "y"]), q("c?", &["x", "y"]), q("d?", &["x", "y"]), q("e?", &["x", "y"])]}),
            json!({"questions": [q("a?", &["x"])]}),
            json!({"questions": [q("a?", &["1", "2", "3", "4", "5", "6", "7"])]}),
            json!({"questions": [q(&long(MAX_QUESTION_CHARS + 1), &["x", "y"])]}),
            json!({"questions": [q("   ", &["x", "y"])]}),
            json!({"questions": [q("\u{200b}\u{202e}", &["x", "y"])]}),
            json!({"questions": [q("a?", &["x", &long(MAX_LABEL_CHARS + 1)])]}),
            json!({"questions": [q("a?", &["same", " same "])]}),
            json!({"questions": [{"question": "a?", "header": long(MAX_HEADER_CHARS + 1), "options": [{"label":"x"},{"label":"y"}]}]}),
            json!({"questions": [{"question": "a?", "quote": long(MAX_QUOTE_CHARS + 1), "options": [{"label":"x"},{"label":"y"}]}]}),
            json!({"questions": [{"question": "a?", "page": 0, "options": [{"label":"x"},{"label":"y"}]}]}),
            json!({"questions": [{"question": "a?", "options": [{"label":"x","description": long(MAX_DESCRIPTION_CHARS + 1)},{"label":"y"}]}]}),
            json!({"questions": [{"question": "a?", "options": [{"label":"x"},{"label":"y"}], "extra": 1}]}),
            json!({"questions": [q("a?", &["x", "y"])], "path": "/etc"}),
            json!({"file": "x".repeat(MAX_FILE_BYTES + 1), "questions": [q("a?", &["x", "y"])]}),
            json!({"markup": "mk-../../x", "questions": [q("a?", &["x", "y"])]}),
        ];
        for args in refusals {
            let out = call(&s, TOOL_ASK, args.clone(), ctx);
            assert_eq!((out["status"].as_str(), out["category"].as_str()), (Some("refused"), Some(INVALID)), "{args}: {out}");
        }
        assert!(list_project(&project).is_empty());
        assert!(markups::list(&w.state, &project).unwrap().is_empty(), "nothing made either");
        // At the bounds, multibyte text counts characters, not bytes.
        let ok = json!({"file": "docs/draft.pdf", "questions": [{"question": long(MAX_QUESTION_CHARS), "header": long(MAX_HEADER_CHARS), "page": MAX_PAGE,
            "quote": long(MAX_QUOTE_CHARS), "multiSelect": true,
            "options": (0..MAX_OPTIONS).map(|i| json!({"label": format!("{i}{}", long(MAX_LABEL_CHARS - 1)), "description": long(MAX_DESCRIPTION_CHARS)})).collect::<Vec<_>>()}]});
        assert_eq!(call(&s, TOOL_ASK, ok, ctx)["status"], "shown");
    });
    root_mcp::revoke_tab(&s.identity.tab);
}

#[test]
fn an_ask_on_a_file_without_a_markup_makes_one_held_open_by_the_ask() {
    let w = world();
    let (s, project, target) = tab("ask-makes");
    with_ctx(&w, true, |ctx| {
        // Nothing to resolve: no markup, no file.
        let out = call(&s, TOOL_ASK, json!({"questions": [q("a?", &["x", "y"])]}), ctx);
        assert_eq!(out["category"], MARKUP_NOT_FOUND, "{out}");
        assert_eq!(call(&s, TOOL_ASK, ask_on("docs/nope.pdf", vec![q("a?", &["x", "y"])]), ctx)["category"], FILE_NOT_FOUND);
        let shown = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("  Move\nthe \u{202e}figure\u{200b}?\t ", &["x", "y"])]), ctx);
        let handle = shown["markup"].as_str().unwrap().to_string();
        assert!(markups::valid_handle(&handle));
        let asks = list(&project, &handle);
        assert_eq!(asks.len(), 1);
        assert_eq!(asks[0].questions[0].question, "Move the figure?");
        assert_eq!((asks[0].file.as_deref(), asks[0].file_name.as_deref()), (Some("docs/draft.pdf"), Some("draft.pdf")));
        assert_eq!(asks[0].asker.schedule_target_id, target);
        // The outbox copy names the same markup; later calls need no file.
        let again = call(&s, TOOL_ASK, ask_on(&format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR), vec![q("b?", &["x", "y"])]), ctx);
        assert_eq!(again["markup"], handle.as_str());
        assert_eq!(again["replaced"], shown["id"]);
        let third = call(&s, TOOL_ASK, json!({"questions": [q("c?", &["x", "y"])]}), ctx);
        assert_eq!(third["markup"], handle.as_str(), "this tab's last markup");
        // Dismissed, the empty markup ends with its ask.
        dismiss(&project, third["id"].as_str().unwrap()).unwrap();
        assert!(markups::get(&w.state, &project, &handle).unwrap().is_none());
    });
    root_mcp::revoke_tab(&s.identity.tab);
}

#[test]
fn asks_hang_on_the_markup_and_supersede_per_asking_tab() {
    let w = world();
    let (s, project, target) = tab("supersede");
    let (other, other_target) = sibling(&project, "supersede-other");
    with_ctx(&w, true, |ctx| {
        let first = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx);
        let handle = first["markup"].as_str().unwrap().to_string();
        let theirs = call(&other, TOOL_ASK, json!({"markup": handle, "questions": [q("b?", &["x", "y"])]}), ctx);
        assert!(theirs.get("replaced").is_none(), "another tab's ask stands beside it");
        let second = call(&s, TOOL_ASK, ask_on("docs/other.pdf", vec![q("c?", &["x", "y"])]), ctx);
        assert_eq!(second["replaced"], first["id"], "one open ask per tab, whatever the markup");
        let on_draft = list(&project, &handle);
        assert_eq!(on_draft.iter().map(|a| a.asker.schedule_target_id.as_str()).collect::<Vec<_>>(), [other_target.as_str()]);
        assert_eq!(list_project(&project).len(), 2);
        assert_eq!(answer(&project, first["id"].as_str().unwrap(), &one(0)), Err(AnswerError::Superseded));
        // Another tab cannot withdraw it.
        assert_eq!(call(&other, TOOL_WITHDRAW, json!({"id": second["id"]}), ctx)["status"], "not_open");
        assert_eq!(call(&s, TOOL_WITHDRAW, json!({"id": second["id"]}), ctx)["status"], "withdrawn");
        assert_eq!(call(&s, TOOL_WITHDRAW, json!({"id": second["id"]}), ctx)["status"], "not_open");
        // The tab-scoped adapter: one tab's asks, per file.
        assert_eq!(list_asker(&project, &other_target, Shown::File("docs/draft.pdf")).len(), 1);
        assert_eq!(list_asker(&project, &other_target, Shown::File(&format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR))).len(), 1);
        assert!(list_asker(&project, &other_target, Shown::File("docs/other.pdf")).is_empty());
        assert!(list_asker(&project, &other_target, Shown::Elsewhere).is_empty());
        assert!(list_asker(&project, &target, Shown::All).is_empty());
    });
    root_mcp::revoke_tab(&s.identity.tab);
    root_mcp::revoke_tab(&other.identity.tab);
}

#[test]
fn answers_are_checked_and_name_the_asking_tab() {
    let w = world();
    let (s, project, target) = tab("answers");
    with_ctx(&w, true, |ctx| {
        let multi = json!({"question": "Which?", "multiSelect": true, "options": [{"label":"A"},{"label":"B"},{"label":"C"}]});
        let shown = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("One?", &["x", "y"]), multi]), ctx);
        let id = shown["id"].as_str().unwrap();
        let a = |options: Vec<usize>, other: Option<&str>| Answer { options, other: other.map(str::to_string) };
        let bad = [
            vec![a(vec![0], None)],
            vec![a(vec![2], None), a(vec![0], None)],
            vec![a(vec![0, 1], None), a(vec![0], None)],
            vec![a(vec![0], Some("also")), a(vec![0], None)],
            vec![a(vec![], None), a(vec![0], None)],
            vec![a(vec![0], None), a(vec![1, 1], None)],
            vec![a(vec![0], None), a(vec![], Some(" \u{200b} "))],
            vec![a(vec![0], None), a(vec![], Some(&"x".repeat(MAX_OTHER_CHARS + 1)))],
        ];
        for answers in bad {
            assert_eq!(answer(&project, id, &answers), Err(AnswerError::Invalid), "{answers:?}");
        }
        assert_eq!(list_project(&project).len(), 1, "a refused answer changes nothing");
        assert_eq!(answer("p-elsewhere", id, &[a(vec![1], None), a(vec![2, 0], Some("D"))]), Err(AnswerError::Gone));
        let taken = answer(&project, id, &[a(vec![1], None), a(vec![2, 0], Some("  D\nplease "))]).unwrap();
        assert_eq!(taken.prompt, "My answers to your markup questions on `docs/draft.pdf`:\n1. One? → y\n2. Which? → A; C; Other: D please");
        assert_eq!(taken.target, target);
        assert_eq!(answer(&project, id, &[a(vec![1], None), a(vec![0], None)]), Err(AnswerError::Answered));
        assert!(list_project(&project).is_empty());
        assert!(markups::get(&w.state, &project, shown["markup"].as_str().unwrap()).unwrap().is_some(), "an answer does not end the markup");
    });
    root_mcp::revoke_tab(&s.identity.tab);
}

#[test]
fn the_answer_prompt_is_golden_and_capped() {
    let lines = vec![
        ("Does the arrow on p. 3 move the paragraph or the figure?".to_string(), "The figure".to_string()),
        ("Which spelling?".to_string(), "Other: \"colour\", British throughout".to_string()),
    ];
    assert_eq!(answer_prompt(Some("docs/paper/draft.pdf"), &lines),
        "My answers to your markup questions on `docs/paper/draft.pdf`:\n1. Does the arrow on p. 3 move the paragraph or the figure? → The figure\n2. Which spelling? → Other: \"colour\", British throughout");
    let wide = |n: usize| "𝔸".repeat(n);
    let answer: String = (0..MAX_OPTIONS).map(|_| wide(MAX_LABEL_CHARS)).chain([format!("Other: {}", wide(MAX_OTHER_CHARS))]).collect::<Vec<_>>().join("; ");
    let lines: Vec<_> = (0..MAX_QUESTIONS).map(|_| (wide(MAX_QUESTION_CHARS), answer.clone())).collect();
    let file = "d/".repeat(MAX_FILE_BYTES / 2 - 4) + "x.pdf";
    let prompt = answer_prompt(Some(&file), &lines);
    assert!(prompt.len() <= markup::MAX_PROMPT_BYTES, "{} bytes", prompt.len());
    assert!(prompt.starts_with("My answers") && prompt.lines().count() == 1 + MAX_QUESTIONS);
    assert!(prompt.lines().skip(1).all(|l| l.contains(" → ") && l.ends_with('…')), "every answer kept in part");
}

#[test]
fn budgets_are_per_tool_and_off_refuses() {
    let w = world();
    let (s, project, _) = tab("budget");
    with_ctx(&w, false, |off| {
        for (tool, args) in [(TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])])), (TOOL_LIST, json!({})), (TOOL_READ, json!({})),
            (TOOL_DONE, json!({"file": "docs/draft.pdf", "round": "r1", "marks": [{"page": 1, "mark": 1}]}))] {
            assert_eq!(call(&s, tool, args, off)["category"], OFF, "{tool}");
        }
    });
    with_ctx(&w, true, |ctx| {
        for _ in 0..3 { assert_eq!(call(&s, TOOL_ASK, json!({"questions": []}), ctx)["category"], INVALID); }
        for _ in 0..ASKS_PER_HOUR { assert_eq!(call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx)["status"], "shown"); }
        let out = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx);
        assert_eq!((out["category"].as_str(), out["retryAfterSecs"].as_u64()), (Some(BUDGET), Some(3600)));
        assert_eq!(list_project(&project).len(), 1, "one open ask per tab");
        let reply = json!({"result": {"isError": false, "structuredContent": out}});
        assert_eq!(refusal_reason(&reply), Some(BUDGET));
        // Reads have their own budget, apart from the asks'.
        for _ in 0..READS_PER_HOUR / 2 {
            assert_eq!(call(&s, TOOL_LIST, json!({}), ctx)["status"], "ok");
            assert_eq!(call(&s, TOOL_READ, json!({}), ctx)["status"], "ok");
        }
        assert_eq!(call(&s, TOOL_LIST, json!({}), ctx)["category"], BUDGET);
        // markup_done's sixty are its own too.
        for n in 0..TICK_CALLS_PER_HOUR as u32 {
            assert_eq!(call(&s, TOOL_DONE, json!({"round": "r1", "marks": [{"page": 1, "mark": n + 1}]}), ctx)["status"], "ticked");
        }
        assert_eq!(call(&s, TOOL_DONE, json!({"round": "r1", "marks": [{"page": 2, "mark": 1}]}), ctx)["category"], BUDGET);
    });
    root_mcp::revoke_tab(&s.identity.tab);
}

#[test]
fn files_resolve_strictly_under_the_project() {
    let w = world();
    let root = &w.root;
    assert_eq!(resolve_file(root, "docs/draft.pdf", true).unwrap(), "docs/draft.pdf");
    assert_eq!(resolve_file(root, "./docs/draft.pdf", true).unwrap(), "docs/draft.pdf");
    assert_eq!(resolve_file(root, &agent_path(root, "docs/draft.pdf"), true).unwrap(), "docs/draft.pdf");
    let outboxed = format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR);
    assert_eq!(resolve_file(root, &outboxed, true).unwrap(), outboxed);
    std::fs::write(root.join(".env"), b"secret").unwrap();
    for bad in ["docs/missing.pdf", "../x.pdf", "docs/../docs/draft.pdf", "/etc/passwd", ".env", ".git/config",
        "docs\\draft.pdf", "docs/`x`.pdf", "docs/a\nb.pdf", ""] {
        assert!(resolve_file(root, bad, true).is_err(), "{bad}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("docs").join("draft.pdf"), root.join("docs").join("link.pdf")).unwrap();
        assert!(resolve_file(root, "docs/link.pdf", true).is_err(), "no link at the leaf");
    }
    assert_eq!(resolve_file(root, "docs/missing.pdf", false).unwrap(), "docs/missing.pdf", "a view's path need not exist");
    assert_eq!(file_ref(root, &outboxed).unwrap(), FileRef::Files("docs/draft.pdf".into()), "the copy is its file's");
}

#[test]
fn same_file_matches_outbox_copies_by_leaf_only() {
    let ob = |leaf: &str| format!("{}/{leaf}", outbox::OUTBOX_DIR);
    assert!(same_file("a/b.pdf", "a/b.pdf"));
    assert!(!same_file("a/b.pdf", "c/b.pdf"), "two project files never match by leaf");
    assert!(same_file("a/b.pdf", &ob("20261003-120000-b.pdf")));
    assert!(same_file(&ob("20261003-120000-20261003-120001-b.pdf"), "x/b.pdf"));
    assert!(!same_file(&ob("b.pdf"), "a/c.pdf"));
}

#[test]
fn a_gone_session_takes_its_ask_and_receipts_undo_only_their_answer() {
    let w = world();
    let (s, project, _) = tab("reopen");
    with_ctx(&w, true, |ctx| {
        let id = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx)["id"].as_str().unwrap().to_string();
        for bad in ["", "short", "has/slash0123", &"a".repeat(65)] {
            assert_eq!(answer_as(&project, &id, &one(1), Some(bad)), Err(AnswerError::Invalid), "{bad:?}");
        }
        assert_eq!(reopen(&project, &id, "nope"), Ok(()), "an open ask: nothing to undo");
        let mine = mint_receipt();
        let first = answer_as(&project, &id, &one(0), Some(&mine)).unwrap();
        assert_eq!(first.receipt, mine);
        assert_eq!(reopen(&project, &id, "not-the-receipt"), Err(AnswerError::Answered));
        assert_eq!(reopen("p-elsewhere", &id, &first.receipt), Err(AnswerError::Gone));
        assert_eq!(reopen(&project, &id, &first.receipt), Ok(()));
        assert_eq!(list_project(&project).len(), 1);
        let second = answer(&project, &id, &one(0)).unwrap();
        assert_eq!(reopen(&project, &id, &first.receipt), Err(AnswerError::Answered), "a spent receipt");
        let newer = call(&s, TOOL_ASK, json!({"questions": [q("b?", &["x", "y"])]}), ctx);
        assert!(newer.get("replaced").is_none(), "an answered ask is not replaced");
        assert_eq!(reopen(&project, &id, &second.receipt), Err(AnswerError::Superseded));
        // Withdrawn while its answer was on the way: a failed delivery does
        // not bring it back.
        let last = newer["id"].as_str().unwrap().to_string();
        let taken = answer(&project, &last, &one(0)).unwrap();
        assert_eq!(call(&s, TOOL_WITHDRAW, json!({"id": last}), ctx)["status"], "not_open");
        assert_eq!(reopen(&project, &last, &taken.receipt), Err(AnswerError::Answered));
        // The tab closes: its open ask goes, and the empty markup with it.
        let open = call(&s, TOOL_ASK, json!({"questions": [q("c?", &["x", "y"])]}), ctx);
        let handle = open["markup"].as_str().unwrap().to_string();
        root_mcp::revoke_tab(&s.identity.tab);
        sweep();
        assert!(list_project(&project).is_empty());
        assert!(markups::get(&w.state, &project, &handle).unwrap().is_none(), "nothing held it any more");
    });
}

#[test]
fn asks_expire_after_a_day() {
    let w = world();
    let (s, project, _) = tab("expiry");
    with_ctx(&w, true, |ctx| { call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx); });
    {
        let mut asks = store().lock().unwrap();
        for a in asks.iter_mut().filter(|a| a.project == project) {
            a.created = Instant::now().checked_sub(RETENTION + Duration::from_secs(1)).unwrap();
        }
    }
    assert!(list_project(&project).is_empty());
    root_mcp::revoke_tab(&s.identity.tab);
}

/// A markup of `docs/draft.pdf` with a round `r1` sent to `target` (two
/// marks on page 1 logged and listed), an unsent note on page 2.
fn sent_markup(w: &World, project: &str, target: &str) -> String {
    let file = FileRef::Files("docs/draft.pdf".into());
    let ink = markup::Mark::Ink { color: markup::Color::Red, width: 2.0, points: vec![[10.0, 10.0, 0.5], [20.0, 20.0, 0.5]], style: markup::PenStyle::Pen, comment: Some("tighten".into()) };
    let pages = [markups::SubmittedPage { n: 1, size: [600.0, 800.0], marks: vec![ink.clone(), ink] }];
    let round = markups::Round {
        id: "r1".into(), at: "2026-12-16T10:00:00+01:00".into(), target: Some(target.into()), origin: markups::Origin::Desktop,
        mode: markup::Mode::List, undo: None, no_undo: None, marked: Some("inbox/x-marked.pdf".into()),
        listing: "- p1 m1: red pen mark — comment: \"tighten\"\n- p1 m2: red pen mark".into(), state: RoundState::Out, owner: None,
    };
    let rec = markups::record_legacy_submit(&w.state, project, &file, &pages, round).unwrap();
    let note = json!({"kind": "text", "color": "blue", "at": [500, 700], "size": 12, "text": "use the\n2024 numbers"});
    let change = markups::MarkupChange { pages: [(2, Some(markups::PageChange { size: [600.0, 800.0], marks: vec![note] }))].into_iter().collect(), ..Default::default() };
    markups::save(&w.state, project, &file, Some(rec.rev), change).unwrap();
    rec.id
}

#[test]
fn list_and_read_show_the_projects_markups_as_text() {
    let w = world();
    let (s, project, target) = tab("read");
    let (other, _) = sibling(&project, "read-other");
    let handle = sent_markup(&w, &project, &target);
    with_ctx(&w, true, |ctx| {
        let listed = call(&other, TOOL_LIST, json!({}), ctx);
        let row = &listed["markups"][0];
        assert_eq!((row["markup"].as_str(), row["file"].as_str(), row["unsent"].as_u64(), row["sent"].as_u64()), (Some(handle.as_str()), Some("docs/draft.pdf"), Some(1), Some(2)));
        assert_eq!((row["rounds"][0]["round"].as_str(), row["rounds"][0]["tab"].as_str()), (Some("r1"), Some("another tab")));
        // The tab the round went to reads it without naming it.
        let read = call(&s, TOOL_READ, json!({}), ctx);
        assert_eq!(read["markup"], handle.as_str());
        let text = read["text"].as_str().unwrap();
        assert!(text.starts_with(&format!("Markup `{handle}` of `docs/draft.pdf` (PDF).")), "{text}");
        assert!(text.contains("Round `r1` (sent to this tab 2026-12-16T10:00:00+01:00, with the agent):"), "{text}");
        assert!(text.contains("Marked copy: `inbox/x-marked.pdf`"));
        assert!(text.contains("Draft — not sent yet, do not act on these unless the user asks:\n- p2 blue note \"use the / 2024 numbers\", bottom right"), "{text}");
        // Ticks show as ✓ on their lines; the other tab ticks by handle.
        assert_eq!(call(&other, TOOL_DONE, json!({"markup": handle, "round": "r1", "marks": [{"page": 1, "mark": 2}]}), ctx)["count"], 1);
        let text = call(&s, TOOL_READ, json!({"round": "r1"}), ctx)["text"].as_str().unwrap().to_string();
        assert!(text.contains("- p1 m2: red pen mark ✓") && text.contains("comment: \"tighten\"\n"), "{text}");
        assert!(!text.contains("Draft"), "a round alone");
        assert!(call(&s, TOOL_READ, json!({"round": "r9"}), ctx)["text"].as_str().unwrap().contains("no such round"));
        // Without a handle, a tab with no round of its own and several markups is told which there are.
        call(&s, TOOL_ASK, ask_on("docs/other.pdf", vec![q("a?", &["x", "y"])]), ctx);
        let (third, _) = sibling(&project, "read-third");
        let out = call(&third, TOOL_READ, json!({}), ctx);
        root_mcp::revoke_tab(&third.identity.tab);
        assert_eq!(out["category"], MARKUP_NOT_FOUND, "{out}");
        assert_eq!(out["open"].as_array().unwrap().len(), 2);
        assert_eq!(call(&s, TOOL_READ, json!({"markup": "mk-00000000"}), ctx)["category"], MARKUP_NOT_FOUND);
        // Ticks are in the object, for every view.
        let object = markups::get(&w.state, &project, &handle).unwrap().unwrap();
        assert_eq!((object.ticks.len(), object.ticks[0].by.as_str(), object.ticked()), (1, "t-read-other", 1));
    });
    root_mcp::revoke_tab(&s.identity.tab);
    root_mcp::revoke_tab(&other.identity.tab);
}

#[test]
fn markup_read_treats_a_model_like_a_picture_and_adds_the_view_line() {
    let view: markups::ModelView = serde_json::from_value(json!({
        "v": 1, "position": [10, 12.5, -3], "target": [0, 0, 0], "up": "y", "mode": "smooth", "cut": null,
    }))
    .unwrap();
    let object = MarkupObject {
        v: 1, id: "mk-0000000b".into(), kind: markups::Kind::Model, file: FileRef::Files("models/part.stl".into()), created: String::new(), updated: String::new(),
        rev: 1, fingerprint: None, view: Some(view), pages: BTreeMap::new(), sent: markups::Sent::default(), message: String::new(), message_rev: 0,
        rounds: vec![markups::Round {
            id: "r1".into(), at: String::new(), target: None, origin: markups::Origin::Phone, mode: markup::Mode::List, undo: None, no_undo: None,
            marked: Some("inbox/part-marked.png".into()), state: RoundState::Out, owner: None,
            listing: format!("{}\n- m1: red pen mark\n- m2: box", markup::model_view_line(Some(&view))),
        }],
        ticks: vec![markups::Tick { round: "r1".into(), page: 1, mark: 2, by: "t".into(), at: String::new() }], ended: false,
    };
    let text = read_text(&object, None, "t");
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[0], "Markup `mk-0000000b` of `models/part.stl` (3D model view, a picture).");
    assert!(lines[1].starts_with("The picture is a rendered view of the 3D model") && lines[1].contains("camera at (10, 12.5, -3) looking at (0, 0, 0)"), "{text}");
    assert_eq!(text.matches("rendered view of the 3D model").count(), 1, "the round's copy of the line is not repeated: {text}");
    assert!(text.contains("- m1: red pen mark\n") && text.contains("- m2: box ✓"), "{text}");
    // An unsent note on a model is named by mark alone, as a picture's is.
    let mut draft = object.clone();
    draft.rounds.clear();
    draft.pages.insert(1, markups::Page { rev: 1, size: [1200.0, 1553.0], marks: vec![json!({"kind": "text", "color": "blue", "at": [500, 700], "size": 12, "text": "thicker"})] });
    let text = read_text(&draft, None, "t");
    assert!(text.contains("- blue note") && !text.contains("- p1 "), "{text}");
}

#[test]
fn read_is_capped_and_listing_lines_parse() {
    assert_eq!(line_marks("- p3 m4–m9: red pen mark"), Some((3, 4..=9)));
    assert_eq!(line_marks("- m2: arrow"), Some((1, 2..=2)));
    assert_eq!(line_marks("- p1: note"), None);
    assert_eq!(line_marks("note"), None);
    let mut object = MarkupObject {
        v: 1, id: "mk-0000000a".into(), kind: markups::Kind::Pdf, file: FileRef::Files("a.pdf".into()), created: String::new(), updated: String::new(),
        rev: 1, fingerprint: None, view: None, pages: BTreeMap::new(), sent: markups::Sent::default(), message: String::new(), message_rev: 0,
        rounds: Vec::new(), ticks: Vec::new(), ended: false,
    };
    let listing = (1..=3000).map(|m| format!("- p1 m{m}: red pen mark {}", "x".repeat(40))).collect::<Vec<_>>().join("\n");
    object.rounds.push(markups::Round { id: "r1".into(), at: String::new(), target: None, origin: markups::Origin::Phone, mode: markup::Mode::List,
        undo: None, no_undo: None, marked: None, listing, state: RoundState::Done, owner: None });
    object.ticks.push(markups::Tick { round: "r1".into(), page: 1, mark: 1, by: "t".into(), at: String::new() });
    let text = read_text(&object, None, "t");
    assert!(text.len() <= MAX_READ_BYTES, "{}", text.len());
    assert!(text.contains("- p1 m1: red pen mark") && text.lines().nth(2).unwrap().ends_with(" ✓"));
    assert!(text.ends_with(&format!("ask the user to look at the markup in {}.)", crate::app_name!())), "the omission note");
}

#[test]
fn done_validates_before_anything_is_stored() {
    let w = world();
    let (s, project, target) = tab("done-bounds");
    let handle = sent_markup(&w, &project, &target);
    with_ctx(&w, true, |ctx| {
        let done = |marks: &[(u32, u32)], round: &str| json!({"round": round, "marks": marks.iter().map(|(p, m)| json!({"page": p, "mark": m})).collect::<Vec<_>>()});
        let many: Vec<(u32, u32)> = (1..=MAX_TICK_MARKS as u32 + 1).map(|m| (1, m)).collect();
        let refusals = [
            json!({}),
            json!({"marks": [{"page": 1, "mark": 1}]}),
            json!({"round": "r1"}),
            done(&[(1, 1)], ""), done(&[(1, 1)], "R1"), done(&[(1, 1)], "r-1"),
            done(&[(1, 1)], &"r".repeat(markup::MAX_ROUND_CHARS + 1)),
            done(&[], "r1"), done(&many, "r1"), done(&[(0, 1)], "r1"), done(&[(MAX_PAGE + 1, 1)], "r1"),
            done(&[(1, 0)], "r1"), done(&[(1, MAX_MARK + 1)], "r1"),
            json!({"round": "r1", "marks": [{"page": 1, "mark": 1, "note": "x"}]}),
            json!({"round": "r1", "marks": [{"page": 1, "mark": 1}], "extra": true}),
            json!({"markup": "nope", "round": "r1", "marks": [{"page": 1, "mark": 1}]}),
        ];
        for args in refusals {
            let out = call(&s, TOOL_DONE, args.clone(), ctx);
            assert_eq!((out["status"].as_str(), out["category"].as_str()), (Some("refused"), Some(INVALID)), "{args}: {out}");
        }
        assert!(markups::get(&w.state, &project, &handle).unwrap().unwrap().ticks.is_empty());
        for bad in ["docs/missing.pdf", "../draft.pdf", ".env", "/etc/passwd"] {
            let out = call(&s, TOOL_DONE, json!({"file": bad, "round": "r1", "marks": [{"page": 1, "mark": 1}]}), ctx);
            assert_eq!(out["category"], FILE_NOT_FOUND, "{bad}");
        }
        assert_eq!(call(&s, TOOL_DONE, json!({"file": "docs/other.pdf", "round": "r1", "marks": [{"page": 1, "mark": 1}]}), ctx)["category"], MARKUP_NOT_FOUND,
            "markup_done never makes a markup");
        let out = call(&s, TOOL_DONE, json!({"file": "./docs/draft.pdf", "round": "r1", "marks": [{"page": 1, "mark": 2}, {"page": 1, "mark": 1}, {"page": 1, "mark": 2}]}), ctx);
        assert_eq!((out["status"].as_str(), out["count"].as_u64()), (Some("ticked"), Some(2)));
        let outboxed = format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR);
        assert_eq!(call(&s, TOOL_DONE, json!({"file": outboxed, "round": "r1", "marks": [{"page": 1, "mark": 1}]}), ctx)["count"], 0, "the outbox copy is the same markup");
    });
    root_mcp::revoke_tab(&s.identity.tab);
}

#[test]
fn rpc_serves_only_a_bound_marker() {
    let w = world();
    with_ctx(&w, true, |ctx| {
        let msg = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":TOOL_LIST,"arguments":{}}});
        for caller in [Caller::Agent, Caller::LocalModel, Caller::Reader, Caller::Scheduler, Caller::Pusher, Caller::Helper] {
            let (_, s) = test_session_bound(caller, "p-rpc:other", "p-rpc", "t-rpc");
            assert_eq!(handle_with(&s, &msg, ctx).unwrap()["error"]["message"], "access refused", "{caller:?}");
            root_mcp::revoke_tab(&s.identity.tab);
        }
        let (_, unbound) = root_mcp::test_session(Caller::Marker);
        assert_eq!(handle_with(&unbound, &msg, ctx).unwrap()["error"]["message"], "access refused");
        root_mcp::revoke_tab(&unbound.identity.tab);
        let (s, ..) = tab("rpc");
        let tools = handle_with(&s, &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}), ctx).unwrap();
        let names: Vec<_> = tools["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, TOOLS);
        let init = handle_with(&s, &json!({"jsonrpc":"2.0","id":1,"method":"initialize"}), ctx).unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], SERVER_NAME);
        let root_tool = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"projects_list","arguments":{}}});
        assert_eq!(handle_with(&s, &root_tool, ctx).unwrap()["result"]["isError"], true);
        assert!(handle_with(&s, &json!({"jsonrpc":"2.0","method":"notifications/initialized"}), ctx).is_none());
        root_mcp::revoke_tab(&s.identity.tab);
        assert_eq!(handle_with(&s, &msg, ctx).unwrap()["error"]["message"], "access refused", "a closed tab");
    });
}

#[test]
fn the_audit_keeps_tool_calls_and_refusals_but_not_the_handshake() {
    let w = world();
    let (s, ..) = tab("audit");
    with_ctx(&w, true, |ctx| {
        let audit = |message: Value| {
            let reply = handle_with(&s, &message, ctx);
            audited(&message, reply.as_ref().and_then(refusal_reason))
        };
        for method in ["initialize", "tools/list", "ping"] {
            assert!(!audit(json!({"jsonrpc":"2.0","id":1,"method":method})), "{method}");
        }
        assert!(audit(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":TOOL_LIST,"arguments":{}}})));
        assert!(audit(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":TOOL_ASK,"arguments":{"questions":[]}}})), "a refused call");
        assert!(audit(json!({"jsonrpc":"2.0","id":5,"method":"resources/list"})), "an unknown method");
        let refusal = json!({"result": {"isError": false, "structuredContent": {"status": "refused", "category": MARKUP_NOT_FOUND}}});
        assert_eq!(refusal_reason(&refusal), Some(MARKUP_NOT_FOUND));
    });
    root_mcp::revoke_tab(&s.identity.tab);
}

#[test]
fn registry_keeps_markup_to_its_own_class() {
    for name in TOOLS {
        let policy = crate::services::root_mcp_security::tool(name).unwrap();
        assert!(policy.serves(Caller::Marker), "{name}");
        for other in [Caller::Agent, Caller::LocalModel, Caller::Reader, Caller::Scheduler, Caller::Pusher, Caller::Helper] {
            assert!(!policy.serves(other), "{name} {other:?}");
        }
    }
    for name in root_mcp::tool_names().iter().copied().chain(super::super::help_mcp::TOOLS.iter().copied()) {
        assert!(!crate::services::root_mcp_security::tool(name).unwrap().serves(Caller::Marker), "{name}");
    }
}

fn view_of(id: &str, target: &str, at: &str) -> AskView {
    AskView { id: id.into(), markup: "mk-00000001".into(), file: None, file_name: None, created_at: at.into(), questions: Vec::new(),
        asker: Asker { schedule_target_id: target.into() } }
}

#[test]
fn two_processes_asks_merge_to_the_newest_per_asking_tab() {
    let old = view_of("ask-old", "t1", "2026-11-05T10:00:00+01:00");
    let new = view_of("ask-new", "t1", "2026-11-05T09:30:00+00:00"); // 10:30 in +01:00
    let other = view_of("ask-other", "t2", "2026-11-05T08:00:00+00:00");
    assert_eq!(merge_asks(vec![old.clone()], vec![new.clone()]), vec![new.clone()], "the peer's is newer");
    assert_eq!(merge_asks(vec![new.clone()], vec![old.clone()]), vec![new.clone()]);
    assert_eq!(merge_asks(vec![old.clone()], vec![old.clone()]), vec![old.clone()], "one ask seen twice is one");
    assert_eq!(merge_asks(vec![old.clone()], vec![other.clone()]), vec![other.clone(), old.clone()], "two tabs' asks, oldest first");
    let unreadable = view_of("ask-x", "t1", "yesterday");
    assert_eq!(merge_asks(vec![unreadable], vec![old.clone()]), vec![old.clone()]);
    let tie = view_of("ask-tie", "t1", &old.created_at);
    assert_eq!(merge_asks(vec![old.clone()], vec![tie]), vec![old], "a tie keeps this process's ask");
}

#[test]
fn the_second_process_holds_its_own_asks() {
    let w = world();
    let (s, project, _) = tab("as-host");
    let handle = as_host::run(|| with_ctx(&w, true, |ctx| call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx)))["markup"].as_str().unwrap().to_string();
    assert!(list(&project, &handle).is_empty(), "the other process's store never saw it");
    assert_eq!(as_host::run(|| list(&project, &handle)).len(), 1);
    assert!(markups::get(&w.state, &project, &handle).unwrap().is_some(), "the markup itself is shared, on disk");
    root_mcp::revoke_tab(&s.identity.tab);
}

/// An absolute path as an agent writes it.
fn agent_path(root: &Path, rel: &str) -> String {
    format!("{}/{rel}", crate::paths::display_path(root).replace('\\', "/"))
}
