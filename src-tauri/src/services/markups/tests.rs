use super::*;
use serde_json::json;

fn ink(x: f64) -> Value {
    json!({"kind": "ink", "color": "red", "width": 2, "points": [[x, 10, 0.5], [x + 5.0, 20, 0.5]]})
}

fn page(marks: Vec<Value>) -> Option<PageChange> {
    Some(PageChange { size: [600.0, 800.0], marks })
}

fn pages(entries: Vec<(u32, Option<PageChange>)>) -> MarkupChange {
    MarkupChange { pages: entries.into_iter().collect(), ..MarkupChange::default() }
}

fn paper() -> FileRef {
    FileRef::Files("docs/paper.pdf".into())
}

fn round(id: &str, state: RoundState) -> Round {
    Round {
        id: id.into(),
        at: now(),
        target: Some("t1".into()),
        origin: Origin::Desktop,
        mode: markup::Mode::List,
        undo: None,
        no_undo: None,
        marked: None,
        listing: "- p1 m1: red pen mark".into(),
        state,
        owner: Some(Owner::Desktop { project: "p".into() }),
    }
}

#[test]
fn the_first_save_makes_the_object_and_later_saves_find_it() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    assert!(find(s, "p", &paper()).unwrap().is_none());
    // Nothing to keep: no object.
    let none = save(s, "p", &paper(), None, MarkupChange::default()).unwrap();
    assert_eq!((none.id.as_str(), none.ended), ("", true));
    assert!(list(s, "p").unwrap().is_empty());
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(10.0)]))])).unwrap();
    assert!(valid_handle(&saved.id), "{}", saved.id);
    assert_eq!((saved.rev, saved.ended, saved.empty), (1, false, false));
    let object = find(s, "p", &paper()).unwrap().unwrap();
    assert_eq!((object.id.as_str(), object.kind, object.pages[&1].rev), (saved.id.as_str(), Kind::Pdf, 1));
    assert_eq!(get(s, "p", &saved.id).unwrap().unwrap(), object);
    // A second first save of the same file lands in the same object.
    let again = save(s, "p", &paper(), None, pages(vec![(2, page(vec![ink(30.0)]))])).unwrap();
    assert_eq!((again.id.as_str(), again.rev), (saved.id.as_str(), 2));
    assert_eq!(list(s, "p").unwrap().len(), 1);
    // Another project, another store.
    assert!(find(s, "q", &paper()).unwrap().is_none());
    // On disk under the state dir's sessions, owner-only.
    let file = s.join("sessions").join("p").join("markups").join(format!("{}.json", saved.id));
    assert!(file.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[test]
fn writes_are_compared_page_by_page() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let first = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(10.0)])), (2, page(vec![ink(10.0)]))])).unwrap();
    // Two writers saw rev 1: one writes page 1, the other page 3 — both go in.
    let a = save(s, "p", &paper(), Some(1), pages(vec![(1, page(vec![ink(10.0), ink(40.0)]))])).unwrap();
    let b = save(s, "p", &paper(), Some(1), pages(vec![(3, page(vec![ink(50.0)]))])).unwrap();
    assert_eq!((first.rev, a.rev, b.rev), (1, 2, 3));
    // A third that also saw rev 1 and writes page 1: conflict, nothing changes.
    let before = find(s, "p", &paper()).unwrap().unwrap();
    assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(1, page(vec![]))])), Err(MarkupsError::Conflict));
    assert_eq!(find(s, "p", &paper()).unwrap().unwrap(), before);
    // Seen at rev 2 it goes in; a null page removes it.
    let c = save(s, "p", &paper(), Some(2), pages(vec![(1, None)])).unwrap();
    let after = find(s, "p", &paper()).unwrap().unwrap();
    assert!(!after.pages.contains_key(&1));
    assert_eq!((c.rev, after.pages[&2].rev, after.pages[&3].rev), (4, 1, 3));
    // The message and the log are pieces of their own.
    let m = MarkupChange { message: Some("hi".into()), ..MarkupChange::default() };
    save(s, "p", &paper(), Some(4), m.clone()).unwrap();
    assert_eq!(save(s, "p", &paper(), Some(4), m), Err(MarkupsError::Conflict));
    let log = MarkupChange { sent_rounds: Some(1), log: Some(vec![]), ..MarkupChange::default() };
    save(s, "p", &paper(), Some(4), log.clone()).unwrap();
    assert_eq!(save(s, "p", &paper(), Some(5), log), Err(MarkupsError::Conflict));
    // A base on an object that is gone is a conflict too.
    assert_eq!(save(s, "p", &FileRef::Files("docs/other.pdf".into()), Some(3), pages(vec![(1, page(vec![ink(1.0)]))])), Err(MarkupsError::Conflict));
}

#[test]
fn marks_are_checked_and_unknown_fields_survive() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let mut newer = ink(10.0);
    newer["group"] = json!(7);
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![newer.clone()]))])).unwrap();
    assert_eq!(get(s, "p", &saved.id).unwrap().unwrap().pages[&1].marks[0], newer, "a field a newer view adds rides along");
    let bad = [
        json!({"kind": "laser", "color": "red"}),
        json!({"kind": "ink", "color": "teal", "width": 2, "points": [[1, 1, 0.5]]}),
        json!({"kind": "ink", "color": "red", "width": 2, "points": [[900, 1, 0.5]]}),
        json!({"kind": "box", "color": "red", "rect": [1, 1, 2, 2], "comment": "x".repeat(markup::MAX_COMMENT + 1)}),
        json!({"kind": "text", "color": "red", "at": [1, 1], "size": 12, "text": "x".repeat(markup::MAX_PAGE_TEXT + 1)}),
        json!("not a mark"),
    ];
    for mark in bad {
        assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(2, page(vec![mark.clone()]))])), Err(MarkupsError::Invalid), "{mark}");
    }
    assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(0, page(vec![ink(1.0)]))])), Err(MarkupsError::Invalid));
    let huge = PageChange { size: [0.0, 800.0], marks: vec![ink(1.0)] };
    assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(2, Some(huge))])), Err(MarkupsError::Invalid));
    // Too many unsent marks in all; the sent side takes four times as many.
    let many: Vec<Value> = (0..1001).map(|i| ink(f64::from(i % 500))).collect();
    let five = (1..=5).map(|n| (n, page(many.clone()))).collect::<BTreeMap<_, _>>();
    assert_eq!(save(s, "p", &paper(), Some(1), MarkupChange { pages: five.clone(), ..MarkupChange::default() }), Err(MarkupsError::Invalid));
    save(s, "p", &paper(), Some(1), MarkupChange { sent_pages: five, ..MarkupChange::default() }).unwrap();
    let control = MarkupChange { message: Some("a\u{7}b".into()), ..MarkupChange::default() };
    assert_eq!(save(s, "p", &paper(), Some(9), control), Err(MarkupsError::Invalid));
    let log = MarkupChange { log: Some(vec![WireRound { id: "R1".into(), pages: BTreeMap::new(), words: None }]), ..MarkupChange::default() };
    assert_eq!(save(s, "p", &paper(), Some(9), log), Err(MarkupsError::Invalid));
}

fn bracket() -> FileRef {
    FileRef::Files("models/Bracket.STL".into())
}

fn view() -> ModelView {
    ModelView {
        v: 1,
        position: [30.0, 20.0, 25.0],
        target: [0.0, 0.0, 0.0],
        up: ViewUp::Z,
        mode: ViewMode::Smooth,
        cut: Some(ViewCut { axis: ViewAxis::X, at: 0.5, flip: false }),
    }
}

fn model_change(view: Option<ModelView>, marks: Vec<Value>) -> MarkupChange {
    MarkupChange { kind: Some(Kind::Model), view, pages: [(1, page(marks))].into_iter().collect(), ..MarkupChange::default() }
}

#[test]
fn a_file_is_a_model_by_its_extension_in_any_case() {
    for name in ["a.stl", "A.STL", "dir/part.Obj", "x.ply", "scan.GLB", "plate.3MF"] {
        assert_eq!(FileRef::Files(name.into()).kind(), Kind::Model, "{name}");
    }
    for name in ["a.pdf", "a.png", "stl", ".stl", "a.stlx", "a.gltf"] {
        assert_ne!(FileRef::Files(name.into()).kind(), Kind::Model, "{name}");
    }
    // An outbox copy is named by its leaf without the send stamps.
    assert_eq!(FileRef::Outbox("20261216-120000-bracket.stl".into()).kind(), Kind::Model);
    assert_eq!(bracket().kind(), Kind::Model);
}

#[test]
fn a_model_object_round_trips_with_its_view_in_camel_case_json() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let saved = save(s, "p", &bracket(), None, model_change(Some(view()), vec![ink(1.0)])).unwrap();
    let object = get(s, "p", &saved.id).unwrap().unwrap();
    assert_eq!((object.kind, object.view), (Kind::Model, Some(view())));
    let json = client_view(&object);
    assert_eq!(json["kind"], "model");
    assert_eq!(json["view"]["up"], "z");
    assert_eq!(json["view"]["cut"]["axis"], "x");
    assert_eq!(json["view"]["position"], json!([30.0, 20.0, 25.0]));
    let back: MarkupObject = serde_json::from_value(json).unwrap();
    assert_eq!(back.view, Some(view()));
    // A picture's object holds none, and a stored object from before has no `view` key.
    let plain = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    let plain = get(s, "p", &plain.id).unwrap().unwrap();
    assert!(plain.view.is_none() && client_view(&plain).get("view").is_none());
    assert_eq!(summary(&object, None, 0).kind, Kind::Model);
}

#[test]
fn a_view_is_validated_like_the_views_parser() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let bad = vec![
        ModelView { v: 2, ..view() },
        ModelView { position: [f64::NAN, 0.0, 1.0], ..view() },
        ModelView { position: [2e9, 0.0, 1.0], ..view() },
        ModelView { target: [0.0, f64::INFINITY, 0.0], ..view() },
        ModelView { position: [1.0, 2.0, 3.0], target: [1.0, 2.0, 3.0], ..view() },
        ModelView { cut: Some(ViewCut { axis: ViewAxis::Y, at: 1.5, flip: false }), ..view() },
        ModelView { cut: Some(ViewCut { axis: ViewAxis::Y, at: -0.1, flip: true }), ..view() },
    ];
    for view in bad {
        assert_eq!(save(s, "p", &bracket(), None, model_change(Some(view), vec![ink(1.0)])), Err(MarkupsError::Invalid), "{view:?}");
    }
    assert!(find(s, "p", &bracket()).unwrap().is_none(), "a refused first write leaves nothing");
    // The enums are checked by the wire shape.
    let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "x", "mode": "smooth", "cut": null});
    assert!(serde_json::from_value::<ModelView>(wire).is_err());
    let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "y", "mode": "shaded", "cut": null});
    assert!(serde_json::from_value::<ModelView>(wire).is_err());
    let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "y", "mode": "flat", "cut": {"axis": "w", "at": 0.5, "flip": false}});
    assert!(serde_json::from_value::<ModelView>(wire).is_err());
    let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "y", "mode": "wireframe"});
    assert_eq!(serde_json::from_value::<ModelView>(wire).unwrap().cut, None);
}

#[test]
fn a_view_is_refused_on_an_object_that_is_not_a_model() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let on_pdf = MarkupChange { view: Some(view()), ..pages(vec![(1, page(vec![ink(1.0)]))]) };
    assert_eq!(save(s, "p", &paper(), None, on_pdf.clone()), Err(MarkupsError::Invalid));
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    assert_eq!(save(s, "p", &paper(), Some(saved.rev), on_pdf), Err(MarkupsError::Invalid));
    let on_image = MarkupChange { kind: Some(Kind::Image), view: Some(view()), ..pages(vec![(1, page(vec![ink(1.0)]))]) };
    assert_eq!(save(s, "p", &FileRef::Files("a.png".into()), None, on_image), Err(MarkupsError::Invalid));
    // Not even through a Submit's round record.
    let bump = record_round(s, "p", &saved.id, round("r1", RoundState::Out), Some((Some(saved.rev), MarkupChange { view: Some(view()), ..MarkupChange::default() }))).unwrap();
    assert!(!bump.saved);
    assert!(get(s, "p", &saved.id).unwrap().unwrap().view.is_none());
}

#[test]
fn a_view_cannot_change_while_the_object_holds_marks_or_a_round_is_out() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let first = save(s, "p", &bracket(), None, model_change(Some(view()), vec![ink(1.0)])).unwrap();
    let turned = ModelView { position: [5.0, 5.0, 5.0], ..view() };
    let only_view = MarkupChange { view: Some(turned), ..MarkupChange::default() };
    // Unsent marks lock it.
    assert_eq!(save(s, "p", &bracket(), Some(first.rev), only_view.clone()), Err(MarkupsError::Conflict));
    // The same view again is not a change.
    let same = MarkupChange { view: Some(view()), ..MarkupChange::default() };
    assert!(save(s, "p", &bracket(), Some(first.rev), same).is_ok());
    // Sent marks lock it.
    let sent = MarkupChange { sent_pages: [(1, page(vec![ink(1.0)]))].into_iter().collect(), pages: [(1, None)].into_iter().collect(), ..MarkupChange::default() };
    let after = save(s, "p", &bracket(), Some(first.rev), sent).unwrap();
    assert_eq!(save(s, "p", &bracket(), Some(after.rev), only_view.clone()), Err(MarkupsError::Conflict));
    // With every mark gone but a round out, still locked.
    let object = get(s, "p", &first.id).unwrap().unwrap();
    let clear = MarkupChange { sent_pages: [(1, None)].into_iter().collect(), ..MarkupChange::default() };
    let cleared = save(s, "p", &bracket(), Some(object.rev), clear).unwrap();
    assert!(cleared.empty);
    record_round(s, "p", &first.id, round("r1", RoundState::Out), None).unwrap();
    let rev = get(s, "p", &first.id).unwrap().unwrap().rev;
    assert_eq!(save(s, "p", &bracket(), Some(rev), only_view.clone()), Err(MarkupsError::Conflict));
    // The round done and no marks: the view may change, and the next marks sit on it.
    set_round_state(s, "p", &first.id, "r1", RoundState::Done).unwrap();
    let rev = get(s, "p", &first.id).unwrap().unwrap().rev;
    let moved = save(s, "p", &bracket(), Some(rev), only_view).unwrap();
    assert_eq!(get(s, "p", &first.id).unwrap().unwrap().view, Some(turned));
    assert!(moved.rev > rev);
    // A view written with the first marks of an object that has none.
    let again = ModelView { mode: ViewMode::Wireframe, ..turned };
    save(s, "p", &bracket(), Some(moved.rev), model_change(Some(again), vec![ink(2.0)])).unwrap();
    assert_eq!(get(s, "p", &first.id).unwrap().unwrap().view, Some(again));
}

#[test]
fn the_view_for_a_submit_is_the_change_s_own_else_the_object_s() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let saved = save(s, "p", &bracket(), None, model_change(Some(view()), vec![ink(1.0)])).unwrap();
    let turned = ModelView { position: [5.0, 5.0, 5.0], ..view() };
    assert_eq!(view_for_submit(s, "p", Some(&saved.id), None), Some(view()));
    assert_eq!(view_for_submit(s, "p", Some(&saved.id), Some(turned)), Some(turned));
    assert_eq!(view_for_submit(s, "p", None, None), None);
    assert_eq!(view_for_submit(s, "p", Some("mk-00000000"), None), None);
    assert_eq!(view_for_submit(s, "p", Some(&saved.id), Some(ModelView { v: 9, ..turned })), Some(view()));
}

#[test]
fn a_view_reads_in_plain_words() {
    let words = view().words();
    assert!(words.contains("camera at (30, 20, 25) looking at (0, 0, 0)"), "{words}");
    assert!(words.contains("Z axis up") && words.contains("smooth shading"), "{words}");
    assert!(words.contains("cut by a plane across the X axis at 50% of the model's extent (the high side kept)"), "{words}");
    let plain = ModelView { cut: None, mode: ViewMode::Wireframe, up: ViewUp::Y, position: [0.12345, -1.0, 2.0], ..view() };
    let words = plain.words();
    assert!(words.contains("(0.123, -1, 2)") && words.contains("Y axis up") && words.contains("wireframe") && !words.contains("cut"), "{words}");
}

#[test]
fn the_size_cap_refuses_a_write_and_keeps_the_object() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    // Big newer-view fields ride along unchecked, but not past the cap.
    let mut fat = ink(2.0);
    fat["extra"] = json!("x".repeat(MAX_OBJECT_BYTES));
    assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(2, page(vec![fat]))])), Err(MarkupsError::Invalid));
    assert_eq!(get(s, "p", &saved.id).unwrap().unwrap().rev, 1);
}

#[test]
fn an_object_ends_when_emptied_or_finished_and_leaves_a_tombstone() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    // Erasing the last mark leaves it empty; an open ask keeps it.
    let emptied = save(s, "p", &paper(), Some(1), pages(vec![(1, None)])).unwrap();
    assert!(emptied.empty && !emptied.ended);
    assert!(!end_if_empty(s, "p", &saved.id, true).unwrap(), "an ask holds it open");
    assert!(get(s, "p", &saved.id).unwrap().is_some());
    assert!(end_if_empty(s, "p", &saved.id, false).unwrap());
    assert!(get(s, "p", &saved.id).unwrap().is_none() && find(s, "p", &paper()).unwrap().is_none());
    assert!(list(s, "p").unwrap().is_empty());
    // A writer still holding the handle cannot bring it back.
    assert_eq!(record_round(s, "p", &saved.id, round("r1", RoundState::Out), None), Err(MarkupsError::NotFound));
    assert_eq!(add_ticks(s, "p", &saved.id, "r1", &[(1, 1)], "t1"), Err(MarkupsError::NotFound));
    // The file's next first mark makes a new object.
    let next = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    assert_ne!(next.id, saved.id);
    // A round out keeps an object that has no marks.
    record_round(s, "p", &next.id, round("r1", RoundState::Out), None).unwrap();
    save(s, "p", &paper(), Some(2), pages(vec![(1, None)])).unwrap();
    assert!(!end_if_empty(s, "p", &next.id, false).unwrap(), "a round is out");
    let done = set_round_state(s, "p", &next.id, "r1", RoundState::Done).unwrap();
    assert!(done.empty);
    assert!(end_if_empty(s, "p", &next.id, false).unwrap());
    // Finish ends one whatever it holds; finishing it again is not found.
    let full = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    finish(s, "p", &full.id).unwrap();
    assert!(find(s, "p", &paper()).unwrap().is_none());
    assert_eq!(finish(s, "p", &full.id), Err(MarkupsError::NotFound));
    assert_eq!(finish(s, "p", "mk-nothere"), Err(MarkupsError::NotFound));
    // The tombstone stays a while, then a listing takes it away.
    let tomb = s.join("sessions").join("p").join("markups").join(format!("{}.json", full.id));
    assert!(tomb.exists());
    crate::storage::patch_json(&tomb, None::<MarkupObject>, |o| {
        o.as_mut().unwrap().updated = "2020-01-01T00:00:00+00:00".into();
        Ok(())
    })
    .unwrap();
    list(s, "p").unwrap();
    assert!(!tomb.exists());
}

#[test]
fn rounds_are_capped_and_undo_ids_find_their_owner() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    let mut held = round("rout", RoundState::Out);
    held.undo = Some("u-1".into());
    record_round(s, "p", &saved.id, held, None).unwrap();
    for n in 0..MAX_ROUNDS + 3 {
        record_round(s, "p", &saved.id, round(&format!("r{n}"), RoundState::Done), None).unwrap();
    }
    let object = get(s, "p", &saved.id).unwrap().unwrap();
    assert_eq!(object.rounds.len(), MAX_ROUNDS);
    assert_eq!(object.rounds[0].id, "rout", "a round still out is kept");
    assert_eq!(object.rounds.last().unwrap().id, format!("r{}", MAX_ROUNDS + 2));
    let (id, found) = round_by_undo(s, "p", "u-1").unwrap();
    assert_eq!((id.as_str(), found.owner), (saved.id.as_str(), Some(Owner::Desktop { project: "p".into() })));
    assert!(round_by_undo(s, "p", "u-2").is_none());
    // The owner never reaches a client.
    let view = client_view(&object);
    assert!(view["rounds"].as_array().unwrap().iter().all(|r| r.get("owner").is_none()));
    assert_eq!(view["rounds"][0]["state"], "out");
    assert!(view.get("ended").is_none());
}

#[test]
fn a_round_with_a_conflicting_change_is_still_recorded() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    save(s, "p", &paper(), Some(1), pages(vec![(1, page(vec![ink(1.0), ink(9.0)]))])).unwrap();
    let moved = MarkupChange { pages: [(1, None)].into_iter().collect(), sent_pages: [(1, page(vec![ink(1.0)]))].into_iter().collect(), ..MarkupChange::default() };
    let late = record_round(s, "p", &saved.id, round("r1", RoundState::Out), Some((Some(1), moved.clone()))).unwrap();
    assert!(!late.saved);
    let object = get(s, "p", &saved.id).unwrap().unwrap();
    assert_eq!((object.rounds.len(), object.pages[&1].marks.len(), object.rev), (1, 2, late.rev));
    let ok = record_round(s, "p", &saved.id, round("r2", RoundState::Out), Some((Some(late.rev), moved))).unwrap();
    assert!(ok.saved);
    let object = get(s, "p", &saved.id).unwrap().unwrap();
    assert!(object.pages.is_empty() && object.sent.pages[&1].marks.len() == 1);
}

#[test]
fn ticks_are_kept_once_capped_and_counted_against_the_log() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let file = paper();
    let legacy = [SubmittedPage { n: 2, size: [600.0, 800.0], marks: vec![known_mark(&ink(1.0)).unwrap(), known_mark(&ink(30.0)).unwrap()] }];
    let rec = record_legacy_submit(s, "p", &file, &legacy, round("r1", RoundState::Out)).unwrap();
    assert_eq!(add_ticks(s, "p", &rec.id, "r1", &[(2, 1), (2, 2), (2, 1)], "t1").unwrap(), 2);
    assert_eq!(add_ticks(s, "p", &rec.id, "r1", &[(2, 1)], "t1").unwrap(), 0, "a tick already there");
    add_ticks(s, "p", &rec.id, "r9", &[(1, 1)], "t2").unwrap();
    add_ticks(s, "p", &rec.id, "r1", &[(2, 3)], "t2").unwrap();
    let object = get(s, "p", &rec.id).unwrap().unwrap();
    assert_eq!((object.ticks.len(), object.ticked()), (4, 2), "only ticks of a logged round's marks count");
    let marks: Vec<(u32, u32)> = (1..=MAX_TICKS as u32 + 5).map(|m| (1, m)).collect();
    add_ticks(s, "p", &rec.id, "r2", &marks, "t1").unwrap();
    let object = get(s, "p", &rec.id).unwrap().unwrap();
    assert_eq!(object.ticks.len(), MAX_TICKS);
    assert_eq!((object.ticks[0].round.as_str(), object.ticks[0].mark), ("r2", 6), "the oldest went");
    let row = summary(&object, None, 3);
    assert_eq!((row.sent, row.unsent, row.asks, row.missing, row.file_name.as_str()), (2, 0, 3, false, "paper.pdf"));
}

#[test]
fn an_old_submit_moves_its_marks_to_the_sent_side_and_logs_them() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let file = paper();
    let saved = save(s, "p", &file, None, pages(vec![(1, page(vec![ink(1.0), ink(40.0)]))])).unwrap();
    let sent = [SubmittedPage { n: 1, size: [600.0, 800.0], marks: vec![known_mark(&ink(1.0)).unwrap()] }];
    let rec = record_legacy_submit(s, "p", &file, &sent, round("r1", RoundState::Out)).unwrap();
    assert_eq!(rec.id, saved.id);
    let object = get(s, "p", &saved.id).unwrap().unwrap();
    assert_eq!(object.pages[&1].marks, vec![ink(40.0)]);
    assert_eq!(object.sent.pages[&1].marks.len(), 1);
    assert_eq!(object.sent.rounds, 1);
    assert_eq!(object.sent.log[0].pages[&1], vec![json!({"at": 0})]);
    assert_eq!(object.rounds[0].id, "r1");
}

#[test]
fn an_unreadable_object_is_an_error_and_never_overwritten() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    let path = s.join("sessions").join("p").join("markups").join(format!("{}.json", saved.id));
    std::fs::write(&path, b"{ not json").unwrap();
    assert!(matches!(get(s, "p", &saved.id), Err(MarkupsError::Io(_))));
    assert!(matches!(save(s, "p", &paper(), Some(1), pages(vec![(2, page(vec![ink(1.0)]))])), Err(MarkupsError::Io(_))));
    assert!(matches!(finish(s, "p", &saved.id), Err(MarkupsError::Io(_))));
    assert_eq!(std::fs::read(&path).unwrap(), b"{ not json");
    assert!(list(s, "p").unwrap().is_empty(), "left out of the list, left alone");
    assert!(path.exists());
}

#[test]
fn reserved_scopes_and_bad_handles_are_refused() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    for project in ["root", "assistant", " Assistant", ""] {
        assert_eq!(save(s, project, &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])), Err(MarkupsError::Project), "{project:?}");
        assert_eq!(list(s, project), Err(MarkupsError::Project));
    }
    for bad in ["mk-1234567", "mk-123456789", "mk-ABCDEF12", "mk-../../x", "../mk-12345678", "12345678"] {
        assert!(!valid_handle(bad), "{bad}");
        assert_eq!(get(s, "p", bad), Ok(None));
    }
    assert!(valid_handle(&mint_handle()));
}

#[test]
fn the_open_cap_refuses_a_new_object() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let dir = open_dir(s, "p").unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    let mut index = Index { v: 1, open: BTreeMap::new() };
    for n in 0..MAX_OPEN {
        index.open.insert(format!("files:f{n}.pdf"), format!("mk-{n:08x}"));
    }
    std::fs::write(dir.join(INDEX_FILE), serde_json::to_vec(&index).unwrap()).unwrap();
    assert_eq!(save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])), Err(MarkupsError::Full));
    assert_eq!(MarkupsError::Full.code(), "markups_full");
}

#[test]
fn an_outbox_copy_with_a_recorded_source_is_its_files_object() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::write(root.join("docs").join("paper.pdf"), b"%PDF-1.4\n").unwrap();
    let ob = root.join(outbox::OUTBOX_DIR);
    std::fs::create_dir_all(&ob).unwrap();
    std::fs::write(ob.join("20261216-120000-paper.pdf"), b"%PDF-1.4\n").unwrap();
    std::fs::write(ob.join(".20261216-120000-paper.pdf.src"), "docs/paper.pdf\n").unwrap();
    std::fs::write(ob.join("20261216-120001-gone.pdf"), b"%PDF-1.4\n").unwrap();
    std::fs::write(ob.join(".20261216-120001-gone.pdf.src"), "docs/gone.pdf\n").unwrap();
    std::fs::write(ob.join("20261216-120002-plain.png"), b"\x89PNG").unwrap();
    let copy = ResolvedSource::Outbox("20261216-120000-paper.pdf".into());
    assert_eq!(identity(root, &copy), paper());
    let gone = ResolvedSource::Outbox("20261216-120001-gone.pdf".into());
    assert_eq!(identity(root, &gone), FileRef::Outbox("20261216-120001-gone.pdf".into()), "its file is gone");
    let plain = ResolvedSource::Outbox("20261216-120002-plain.png".into());
    assert_eq!(identity(root, &plain), FileRef::Outbox("20261216-120002-plain.png".into()));
    assert_eq!(identity(root, &ResolvedSource::Files("docs/paper.pdf".into())), paper());
    // One object for the copy and the file.
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let a = save(s, "p", &identity(root, &copy), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
    assert_eq!(find(s, "p", &paper()).unwrap().unwrap().id, a.id);
    let outboxed = FileRef::Outbox("20261216-120002-plain.png".into());
    assert_eq!((outboxed.rel(), outboxed.file_name(), outboxed.kind()), (format!("{}/20261216-120002-plain.png", outbox::OUTBOX_DIR), "plain.png".into(), Kind::Image));
    let row = summary(&find(s, "p", &paper()).unwrap().unwrap(), Some(root), 0);
    assert!(!row.missing);
    std::fs::remove_file(root.join("docs").join("paper.pdf")).unwrap();
    assert!(summary(&find(s, "p", &paper()).unwrap().unwrap(), Some(root), 0).missing, "a missing file is listed as such");
}

#[test]
fn ensure_makes_an_empty_object_once() {
    let state = tempfile::tempdir().unwrap();
    let s = state.path();
    let id = ensure(s, "p", &paper(), None).unwrap();
    assert_eq!(ensure(s, "p", &paper(), None).unwrap(), id);
    let object = get(s, "p", &id).unwrap().unwrap();
    assert!(object.is_empty() && object.rev == 0);
    // Its first saved mark goes into it.
    assert_eq!(save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap().id, id);
    assert_eq!(serde_json::to_value(&object.file).unwrap(), json!({"files": "docs/paper.pdf"}));
}

#[test]
fn a_text_document_keeps_its_kind_through_the_store() {
    let dir = tempfile::tempdir().unwrap();
    let s = dir.path();
    let file = FileRef::Files("docs/notes.md".into());
    assert_eq!((file.kind(), FileRef::Files("web/index.HTML".into()).kind()), (Kind::Text, Kind::Text));
    assert_eq!(FileRef::Files("a.txt".into()).kind(), Kind::Image, "as before");
    let saved = save(s, "p", &file, None, pages(vec![(2, page(vec![ink(1.0)]))])).unwrap();
    let object = get(s, "p", &saved.id).unwrap().unwrap();
    assert_eq!((object.kind, serde_json::to_value(object.kind).unwrap()), (Kind::Text, json!("text")));
    assert_eq!(summary(&object, None, 0).kind, Kind::Text);
}
