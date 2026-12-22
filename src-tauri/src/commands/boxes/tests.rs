use super::*;

/// A member agent can replace `CLAUDE.md` in the box folder with a link to
/// a file of the user's: the refresh skips it, the target is untouched, and
/// the other docs are still written.
#[cfg(unix)]
#[test]
fn box_agent_docs_are_never_written_through_a_link() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join("box");
    fs::create_dir_all(&folder).unwrap();
    let victim = tmp.path().join("gitconfig");
    fs::write(&victim, "[user]\n").unwrap();
    std::os::unix::fs::symlink(&victim, folder.join("CLAUDE.md")).unwrap();
    fs::write(folder.join("AGENTS.md"), "# Mine\n").unwrap();
    let members = vec![("p".to_string(), tmp.path().join("p"))];

    write_box_agent_docs(&folder, "Box", &members, &[]).unwrap();

    assert_eq!(fs::read_to_string(&victim).unwrap(), "[user]\n");
    assert!(fs::symlink_metadata(folder.join("CLAUDE.md")).unwrap().file_type().is_symlink());
    assert!(fs::read_to_string(folder.join("GEMINI.md")).unwrap().contains(BOX_LINKS_START));
    let agents = fs::read_to_string(folder.join("AGENTS.md")).unwrap();
    assert!(agents.starts_with("# Mine") && agents.contains(BOX_LINKS_START), "{agents}");
}

// ── Box export helpers ──────────────────────────────────────────────────

fn managed(start: &str, end: &str) -> String {
    format!("{start}\n- **p** — root: `/p`\n{end}\n")
}

/// The doc Tabtivity writes alone has nothing of the user's: not carried.
#[test]
fn a_doc_the_app_wrote_alone_strips_to_nothing() {
    let block = box_links_block("CLAUDE.md", "Box", &[("p".to_string(), PathBuf::from("p"))]);
    let doc = merge_box_doc("CLAUDE.md", "", &block);
    assert!(doc.starts_with("# CLAUDE"), "{doc}");
    assert_eq!(strip_box_doc_block(&doc), None);
    assert_eq!(strip_box_doc_block(""), None);
    assert_eq!(strip_box_doc_block("  \n\n"), None);
}

#[test]
fn the_users_text_around_a_current_block_stays() {
    use crate::brand::Name;
    let block = managed(&crate::brand::PAIR.cur(Name::BOX_LINKS_START), &crate::brand::PAIR.cur(Name::BOX_LINKS_END));
    let before = strip_box_doc_block(&format!("my notes\n\n{block}")).unwrap();
    assert_eq!(before, "my notes\n");
    let both = strip_box_doc_block(&format!("above\n\n{block}\nbelow\n")).unwrap();
    assert_eq!(both, "above\n\nbelow\n");
    // The title is dropped and the text under the block kept.
    let doc = format!("# AGENTS — {} box context\n\n{block}\n## Mine\nkeep\n", crate::brand::DISPLAY);
    assert_eq!(strip_box_doc_block(&doc).unwrap(), "## Mine\nkeep\n");
    assert!(!strip_box_doc_block(&doc).unwrap().contains("box-links"));
}

#[test]
fn a_block_under_the_old_markers_is_stripped_too() {
    use crate::brand::{Name, LEGACY};
    let block = managed(&LEGACY.name(Name::BOX_LINKS_START), &LEGACY.name(Name::BOX_LINKS_END));
    let doc = format!("# CLAUDE — {} box context\n\n{block}\nmine\n", crate::brand::LEGACY_DISPLAY);
    assert_eq!(strip_box_doc_block(&doc).unwrap(), "mine\n");
    let alone = format!("# CLAUDE — {} box context\n\n{block}", crate::brand::LEGACY_DISPLAY);
    assert_eq!(strip_box_doc_block(&alone), None);
}

/// A doc with neither a block nor the generated title is the user's own:
/// handed back byte for byte, and a title-like first line of a file that
/// is not a box agent doc stays.
#[test]
fn a_doc_without_a_block_is_left_as_it_is() {
    let text = "# Notes\r\n\r\nline  \n\n\n";
    assert_eq!(strip_box_doc_block(text).as_deref(), Some(text));
    // Only the generated title goes; text under it is the user's.
    assert_eq!(strip_box_doc_block("# CLAUDE — Some App box context\nbody\n").as_deref(), Some("body\n"));
    assert_eq!(strip_box_doc_block("# CLAUDE — Some App box context\n"), None);
    let other = "# README — x box context\nbody\n";
    assert_eq!(strip_box_doc_block(other).as_deref(), Some(other));
}

/// A stray end marker in the user's text ahead of the block does not hide
/// the block (same rule as the merge).
#[test]
fn a_stray_end_marker_ahead_of_the_block_does_not_hide_it() {
    use crate::brand::Name;
    let (start, end) = (crate::brand::PAIR.cur(Name::BOX_LINKS_START), crate::brand::PAIR.cur(Name::BOX_LINKS_END));
    let doc = format!("see {end} here\n\n{}", managed(&start, &end));
    let stripped = strip_box_doc_block(&doc).unwrap();
    assert!(!stripped.contains(&start) && stripped.starts_with("see "), "{stripped}");
}

#[cfg(unix)]
#[test]
fn box_link_names_lists_only_owned_links() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join("box");
    let member = tmp.path().join("member");
    fs::create_dir_all(&folder).unwrap();
    fs::create_dir_all(&member).unwrap();
    let members = vec![("member".to_string(), member.clone())];
    write_box_member_links(&folder, &members).unwrap();
    // A link the user made by hand, a file at an owned-looking name, and
    // a hostile manifest key all stay out.
    std::os::unix::fs::symlink(&member, folder.join("mine")).unwrap();
    fs::write(folder.join("notes.txt"), "x").unwrap();
    let mut manifest: BoxLinksManifest = crate::storage::read_json(&folder.join(BOX_LINKS_MANIFEST)).unwrap();
    manifest.insert("notes.txt".into(), "/x".into());
    manifest.insert("../escape".into(), "/x".into());
    manifest.insert("gone".into(), "/x".into());
    crate::storage::write_json(&folder.join(BOX_LINKS_MANIFEST), &manifest).unwrap();

    let owned = box_link_names(&folder);
    assert_eq!(owned, HashSet::from(["member".to_string()]));
    assert!(box_link_names(&tmp.path().join("nowhere")).is_empty());
}

#[test]
fn a_box_patch_edits_one_box_as_the_file_holds_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    let boxed = |id: &str, members: &[&str]| ProjectBox {
        rev: 0,
        id: id.into(),
        name: id.into(),
        member_ids: members.iter().map(|m| m.to_string()).collect(),
        position: 0,
        folder: None,
        relations: vec![],
        app_mobile_access: false,
        app_mobile_devices: None,
        extra: Default::default(),
    };
    storage::write_json_atomic(&path, &vec![boxed("b1", &["p1"]), boxed("b2", &["p9"])]).unwrap();
    let add = BoxPatch { add_member: Some("p2".into()), ..Default::default() };
    let b = patch_box_at(&path, "b1", add).unwrap();
    assert_eq!(b.member_ids, ["p1", "p2"]);
    assert!(b.rev > 0, "stamped like every other box write");
    let again = BoxPatch { add_member: Some("p2".into()), remove_member: Some("p1".into()), ..Default::default() };
    assert_eq!(patch_box_at(&path, "b1", again).unwrap().member_ids, ["p2"]);
    let style = BoxPatch { color: Some("#A0b1C2".into()), hide_pill: Some(true), ..Default::default() };
    let b = patch_box_at(&path, "b1", style).unwrap();
    assert_eq!((b.extra["color"].as_str(), b.extra["hide_pill"].as_bool()), (Some("#a0b1c2"), Some(true)));
    let clear = BoxPatch { color: Some(String::new()), hide_pill: Some(false), ..Default::default() };
    let b = patch_box_at(&path, "b1", clear).unwrap();
    assert!(!b.extra.contains_key("color") && !b.extra.contains_key("hide_pill"));
    let bad = BoxPatch { color: Some("red; x".into()), ..Default::default() };
    assert!(patch_box_at(&path, "b1", bad).is_err());
    assert!(patch_box_at(&path, "nope", BoxPatch::default()).is_err());
    let all: BoxesList = storage::read_json(&path).unwrap();
    assert_eq!(all[1].member_ids, ["p9"], "the other box is untouched");
}

fn named(id: &str, name: &str, members: &[&str]) -> ProjectBox {
    ProjectBox { name: name.to_string(), ..mk_box(id, members) }
}

fn file_with(boxes: &BoxesList) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    storage::write_json_atomic(&path, boxes).unwrap();
    (dir, path)
}

#[test]
fn a_box_name_is_trimmed_non_empty_short_plain_and_unique_ignoring_case() {
    let others = vec![named("a", "Thesis", &[]), named("b", "  Lab  ", &[])];
    assert_eq!(clean_box_name("  Paper ", &others, None).unwrap(), "Paper");
    assert!(clean_box_name("", &others, None).is_err());
    assert!(clean_box_name("   \t ", &others, None).is_err());
    assert!(clean_box_name(&"x".repeat(MAX_BOX_NAME_CHARS + 1), &others, None).is_err());
    assert!(clean_box_name(&"x".repeat(MAX_BOX_NAME_CHARS), &others, None).is_ok());
    assert!(clean_box_name("two\nlines", &others, None).is_err());
    assert!(clean_box_name("bell\u{7}", &others, None).is_err());
    // Unique case-insensitively, and against the stored name's trimmed form.
    assert!(clean_box_name("thesis", &others, None).is_err());
    assert!(clean_box_name("THESIS ", &others, None).is_err());
    assert!(clean_box_name("lab", &others, None).is_err());
    // A box may respell its own name; the length counts characters, not bytes.
    assert_eq!(clean_box_name("THESIS", &others, Some("a")).unwrap(), "THESIS");
    assert!(clean_box_name(&"\u{e9}".repeat(MAX_BOX_NAME_CHARS), &others, None).is_ok());
}

#[test]
fn create_box_validates_the_name_and_takes_members_and_colour() {
    let (_dir, path) = file_with(&vec![named("a", "Thesis", &[])]);
    assert!(create_box_at(&path, "thesis", None, None).is_err());
    assert!(create_box_at(&path, "  ", None, None).is_err());
    assert!(create_box_at(&path, "Paper", None, Some("blue")).is_err());
    assert_eq!(read_boxes_at(&path).unwrap().len(), 1, "a refusal writes nothing");

    let ids = |v: &[&str]| Some(v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    let b = create_box_at(&path, " Paper ", ids(&["p1", "root", "p2", "p1", "Assistant", " ", "p3"]), Some("#A0B1C2")).unwrap();
    assert_eq!(b.name, "Paper");
    assert_eq!(b.member_ids, ["p1", "p2", "p3"], "ordered, without repeats and reserved scope ids");
    assert_eq!(b.extra["color"].as_str(), Some("#a0b1c2"));
    assert_eq!(b.rev, 1, "a new box starts at the first stamped revision");
    assert!(b.position > 0);

    // The old call shape (name only) still makes an empty, uncoloured box.
    let plain = create_box_at(&path, "Plain", None, None).unwrap();
    assert!(plain.member_ids.is_empty() && !plain.extra.contains_key("color"));
    assert!(create_box_at(&path, "Plain", None, None).is_err(), "now taken");
    assert_eq!(read_boxes_at(&path).unwrap().len(), 3);
}

#[test]
fn rename_validates_only_a_changed_name_and_a_legacy_duplicate_does_not_block() {
    // Hand-written legacy state: two boxes named alike, one with no name.
    let (_dir, path) = file_with(&vec![named("a", "New Box", &["p"]), named("b", "New Box", &[]), named("c", "", &[])]);
    // Unrelated edits to the legacy boxes go through.
    let b = patch_box_at(&path, "b", BoxPatch { color: Some("#112233".into()), add_member: Some("p9".into()), ..Default::default() }).unwrap();
    assert_eq!((b.name.as_str(), b.member_ids.as_slice()), ("New Box", ["p9".to_string()].as_slice()));
    let c = patch_box_at(&path, "c", BoxPatch { add_members: Some(vec!["p1".into()]), ..Default::default() }).unwrap();
    assert_eq!((c.name.as_str(), c.member_ids.len()), ("", 1));
    // Writing the name a box already holds is not a rename.
    assert_eq!(rename_box_at(&path, "a", "New Box").unwrap().name, "New Box");
    assert_eq!(patch_box_at(&path, "c", BoxPatch { name: Some(String::new()), ..Default::default() }).unwrap().name, "");
    // A real rename is checked: b still holds that name, so respelling it is a clash.
    assert!(rename_box_at(&path, "a", "new box ").is_err());
    assert_eq!(rename_box_at(&path, "a", "Alpha").unwrap().name, "Alpha");
    assert_eq!(rename_box_at(&path, "b", "New Box").unwrap().name, "New Box", "now b is the only one");
}

#[test]
fn renaming_to_another_boxs_name_is_refused_and_nothing_is_written() {
    let (_dir, path) = file_with(&vec![named("a", "Alpha", &[]), named("b", "Beta", &[])]);
    let before = std::fs::read(&path).unwrap();
    assert!(rename_box_at(&path, "a", "beta").is_err());
    assert!(rename_box_at(&path, "a", "  ").is_err());
    assert!(rename_box_at(&path, "nope", "Gamma").is_err());
    assert!(patch_box_at(&path, "a", BoxPatch { name: Some("BETA".into()), add_members: Some(vec!["p".into()]), ..Default::default() }).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before, "a refused patch is all-or-nothing");
    let a = rename_box_at(&path, "a", "  Gamma  ").unwrap();
    assert_eq!(a.name, "Gamma");
    assert_eq!(rename_box_at(&path, "a", "GAMMA").unwrap().name, "GAMMA", "respelling its own name");
}

#[test]
fn one_patch_with_a_name_and_members_moves_the_revision_once() {
    let (_dir, path) = file_with(&vec![ProjectBox { rev: 4, ..named("a", "Alpha", &["p1", "p2"]) }, named("b", "Beta", &[])]);
    let patch = BoxPatch {
        name: Some("Alpha 2".into()),
        add_members: Some(vec!["p3".into(), "p1".into(), "root".into(), "p4".into()]),
        remove_members: Some(vec!["p2".into(), "zz".into()]),
        ..Default::default()
    };
    let a = patch_box_at(&path, "a", patch).unwrap();
    assert_eq!(a.rev, 5, "name and members are one write");
    assert_eq!(a.name, "Alpha 2");
    assert_eq!(a.member_ids, ["p1", "p3", "p4"], "reserved id dropped, repeat ignored, removal applied");
    let all = read_boxes_at(&path).unwrap();
    assert_eq!((all[1].rev, all[1].name.as_str()), (0, "Beta"), "the other box is untouched");
    // Nothing changed: the revision stays.
    let again = patch_box_at(&path, "a", BoxPatch { add_members: Some(vec!["p3".into()]), name: Some("Alpha 2".into()), ..Default::default() }).unwrap();
    assert_eq!(again.rev, 5);
}

#[test]
fn a_member_can_be_added_while_another_window_added_one_meanwhile() {
    // The point of the diffed save: it names only what it changed, so a
    // member the file gained since the editor loaded survives.
    let (_dir, path) = file_with(&vec![named("a", "Alpha", &["p1"])]);
    patch_box_at(&path, "a", BoxPatch { add_member: Some("late".into()), ..Default::default() }).unwrap();
    let a = patch_box_at(&path, "a", BoxPatch { add_members: Some(vec!["p2".into()]), remove_members: Some(vec!["p1".into()]), ..Default::default() }).unwrap();
    assert_eq!(a.member_ids, ["late", "p2"]);
}

#[test]
fn an_order_patch_reorders_the_named_members_and_keeps_a_concurrent_one() {
    // The side panel knew p1..p3; another window added "late" meanwhile. The
    // reorder names only what it knew, so "late" survives where it was.
    let (_dir, path) = file_with(&vec![named("a", "Alpha", &["p1", "p2", "p3", "late"])]);
    let a = patch_box_at(&path, "a", BoxPatch { order: Some(vec!["p3".into(), "p1".into(), "p2".into()]), ..Default::default() }).unwrap();
    assert_eq!(a.member_ids, ["p3", "p1", "p2", "late"]);
    assert_eq!(a.rev, 1, "a reorder is one write");
    // An unknown id and a repeat are ignored; a member in the middle keeps its slot.
    let (_dir, path) = file_with(&vec![named("a", "Alpha", &["p1", "late", "p2"])]);
    let patch = BoxPatch { order: Some(vec!["p2".into(), "gone".into(), "p1".into(), "p2".into()]), ..Default::default() };
    assert_eq!(patch_box_at(&path, "a", patch).unwrap().member_ids, ["p2", "late", "p1"]);
    // The same order again changes nothing and moves no revision.
    let same = BoxPatch { order: Some(vec!["p2".into(), "p1".into()]), ..Default::default() };
    assert_eq!(patch_box_at(&path, "a", same).unwrap().rev, 1);
}

#[test]
fn an_order_patch_comes_after_the_adds_and_removals() {
    let (_dir, path) = file_with(&vec![named("a", "Alpha", &["p1", "p2"])]);
    let patch = BoxPatch {
        add_members: Some(vec!["p3".into()]),
        remove_members: Some(vec!["p1".into()]),
        order: Some(vec!["p3".into(), "p1".into(), "p2".into()]),
        ..Default::default()
    };
    assert_eq!(patch_box_at(&path, "a", patch).unwrap().member_ids, ["p3", "p2"]);
}

#[test]
fn the_singular_fields_drop_a_reserved_id_too_and_remove_wins_in_one_patch() {
    let (_dir, path) = file_with(&vec![named("a", "Alpha", &["p1"])]);
    let a = patch_box_at(&path, "a", BoxPatch { add_member: Some("root".into()), ..Default::default() }).unwrap();
    assert_eq!(a.member_ids, ["p1"]);
    let both = BoxPatch { add_members: Some(vec!["p5".into()]), remove_members: Some(vec!["p5".into(), "p1".into()]), ..Default::default() };
    assert!(patch_box_at(&path, "a", both).unwrap().member_ids.is_empty());
}

#[test]
fn the_patch_takes_the_new_camel_case_fields_and_still_refuses_unknown_ones() {
    let patch: BoxPatch = serde_json::from_value(serde_json::json!({
        "name": "N", "addMembers": ["a"], "removeMembers": ["b"], "addMember": "c", "order": ["a"],
    }))
    .unwrap();
    assert_eq!(patch.order.as_deref(), Some(&["a".to_string()][..]));
    assert_eq!((patch.name.as_deref(), patch.add_members.as_ref().map(Vec::len), patch.remove_members.as_ref().map(Vec::len)), (Some("N"), Some(1), Some(1)));
    assert!(serde_json::from_value::<BoxPatch>(serde_json::json!({ "add_members": ["a"] })).is_err());
    assert!(serde_json::from_value::<BoxPatch>(serde_json::json!({ "nope": 1 })).is_err());
}

fn mk_box(id: &str, members: &[&str]) -> ProjectBox {
    ProjectBox {
        id: id.to_string(),
        name: id.to_string(),
        member_ids: members.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    }
}

fn ids(values: &[&str]) -> HashSet<String> {
    values.iter().map(|s| s.to_string()).collect()
}

/// A box record that takes a reserved scope's id (root's, the chat
/// assistant's) is a hand-edited one: not read, and a save carrying one is
/// refused whole.
#[test]
fn a_box_cannot_take_a_reserved_scope_id() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    let planted = vec![mk_box("real", &[]), mk_box("assistant", &["p"]), mk_box("Assistant", &[]), mk_box("root", &[])];
    std::fs::write(&path, serde_json::to_vec(&planted).unwrap()).unwrap();
    assert_eq!(read_boxes_at(&path).unwrap().iter().map(|b| b.id.as_str()).collect::<Vec<_>>(), ["real"]);

    let before = std::fs::read(&path).unwrap();
    for id in ["assistant", "ASSISTANT ", "root"] {
        let mut list = read_boxes_at(&path).unwrap();
        list.push(mk_box(id, &[]));
        assert!(save_boxes_at(&path, &list).is_err(), "{id:?}");
        assert!(write_boxes_stamped(&path, &list[..1].to_vec(), &list).is_err(), "{id:?}");
        assert_eq!(std::fs::read(&path).unwrap(), before, "{id:?}");
    }
    // Reading drops them, so the first honest save rewrites the file without them.
    let list = read_boxes_at(&path).unwrap();
    save_boxes_at(&path, &list).unwrap();
    let stored: BoxesList = storage::read_json(&path).unwrap();
    assert_eq!(stored.iter().map(|b| b.id.as_str()).collect::<Vec<_>>(), ["real"]);
}

/// Headless owner plan, H1: the whole-list save is compare-and-swap per
/// box — a stale copy is refused, and revisions move only for the boxes
/// that changed.
#[test]
fn save_boxes_is_refused_for_a_box_that_moved_on_and_stamps_what_changed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    save_boxes_at(&path, &vec![mk_box("a", &["p"]), mk_box("b", &[])]).unwrap();
    let loaded = read_boxes_at(&path).unwrap();
    assert_eq!(loaded.iter().map(|b| b.rev).collect::<Vec<_>>(), [1, 1]);

    // Window 1 renames A and saves.
    let mut one = loaded.clone();
    one[0].name = "A1".into();
    save_boxes_at(&path, &one).unwrap();
    let after_one = read_boxes_at(&path).unwrap();
    assert_eq!((after_one[0].rev, after_one[1].rev), (2, 1), "only A moved");

    // Window 2, still holding the first load, adds P to B: refused, and
    // A1 survives.
    let mut two = loaded.clone();
    two[1].member_ids.push("p".into());
    assert_eq!(save_boxes_at(&path, &two).unwrap_err(), BOXES_STALE);
    let untouched = read_boxes_at(&path).unwrap();
    assert_eq!(untouched[0].name, "A1");
    assert!(untouched[1].member_ids.is_empty());

    // Reloaded and re-applied, it lands; the caller's own numbers are
    // never trusted over the file's.
    let mut fresh = read_boxes_at(&path).unwrap();
    fresh[1].member_ids.push("p".into());
    fresh[1].rev = 99;
    assert_eq!(save_boxes_at(&path, &fresh).unwrap_err(), BOXES_STALE, "a made-up revision is stale");
    fresh[1].rev = 1;
    save_boxes_at(&path, &fresh).unwrap();
    let done = read_boxes_at(&path).unwrap();
    assert_eq!((done[0].rev, done[1].rev), (2, 2));

    // A file written before revisions loads at 0 and takes the first
    // stamped write like any other.
    std::fs::write(&path, r#"[{"id":"z","name":"Z","member_ids":[],"position":10}]"#).unwrap();
    let legacy = read_boxes_at(&path).unwrap();
    assert_eq!(legacy[0].rev, 0);
    save_boxes_at(&path, &legacy).unwrap();
    assert_eq!(read_boxes_at(&path).unwrap()[0].rev, 0, "an unchanged legacy box stays unversioned");
    let mut renamed = legacy.clone();
    renamed[0].name = "Z2".into();
    save_boxes_at(&path, &renamed).unwrap();
    assert_eq!(read_boxes_at(&path).unwrap()[0].rev, 1);
}

/// A single-box command answers the box as written, revision stamped: the
/// window's store keeps that copy, so its next whole-list save must pass.
#[test]
fn a_write_answers_the_stamped_revisions_a_later_save_needs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    save_boxes_at(&path, &vec![mk_box("a", &[])]).unwrap();
    let held = read_boxes_at(&path).unwrap();
    let mut next = held.clone();
    next[0].app_mobile_access = true;
    let answered = write_boxes_stamped(&path, &held, &next).unwrap();
    assert_eq!(answered, read_boxes_at(&path).unwrap());
    assert_eq!(answered[0].rev, held[0].rev + 1);
    let mut kept = answered.clone();
    kept[0].name = "A2".into();
    save_boxes_at(&path, &kept).expect("the answered copy is not stale");
}

/// The whole-list save answers what it wrote too: a window that adopts
/// those revisions can save a second edit; one that keeps its own copy
/// is refused, which is what kept a second box edit from landing.
#[test]
fn a_save_answers_the_revisions_the_next_save_needs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    save_boxes_at(&path, &vec![mk_box("a", &[]), mk_box("b", &[])]).unwrap();
    let held = read_boxes_at(&path).unwrap();
    let mut first = held.clone();
    first[0].name = "A1".into();
    let answered = save_boxes_at(&path, &first).unwrap();
    assert_eq!(answered, read_boxes_at(&path).unwrap());
    assert_eq!((answered[0].rev, answered[1].rev), (held[0].rev + 1, held[1].rev));

    let mut stale = first.clone();
    stale[0].name = "A2".into();
    assert_eq!(save_boxes_at(&path, &stale).unwrap_err(), BOXES_STALE);
    let mut adopted = answered.clone();
    adopted[0].name = "A2".into();
    save_boxes_at(&path, &adopted).expect("the adopted revisions are current");
}

/// An unreadable registry leaves the boxes as stored: reconciling against
/// "no projects" would empty every box for the next save to persist.
#[test]
fn an_unreadable_registry_keeps_box_members() {
    let boxes = vec![mk_box("box1", &["p1", "p2"])];
    let seen = boxes_as_seen(boxes.clone(), Err("projects.json could not be read".into()));
    assert_eq!(seen[0].member_ids, ["p1", "p2"]);
    assert_eq!(boxes_as_seen(boxes, Ok(ids(&["p1"])))[0].member_ids, ["p1"]);
}

#[test]
fn reconcile_drops_unknown_member_ids() {
    let boxes = vec![mk_box("box1", &["p1", "ghost", "p2"])];
    let project_ids = ids(&["p1", "p2"]);
    let out = reconcile_member_ids(boxes, &project_ids);
    assert_eq!(out[0].member_ids, vec!["p1".to_string(), "p2".to_string()]);
}

#[test]
fn reconcile_recomputes_box_id_inverse() {
    // The pure id-map derivation that the frontend `load()` mirrors: each
    // member id maps to its box; a project absent from every box has no box.
    let boxes = vec![mk_box("boxA", &["p1", "p2"]), mk_box("boxB", &["p3"])];
    let project_ids = ids(&["p1", "p2", "p3", "p4"]);
    let reconciled = reconcile_member_ids(boxes, &project_ids);

    let mut inverse: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    for b in &reconciled {
        for m in &b.member_ids {
            inverse.insert(m.clone(), b.id.clone());
        }
    }
    assert_eq!(inverse.get("p1"), Some(&"boxA".to_string()));
    assert_eq!(inverse.get("p2"), Some(&"boxA".to_string()));
    assert_eq!(inverse.get("p3"), Some(&"boxB".to_string()));
    // p4 is in no box → ungrouped (a stale box_id on p4 would lose here).
    assert_eq!(inverse.get("p4"), None);
}

#[test]
fn reconcile_drops_member_when_project_deleted() {
    // boxB's only member p3 is deleted → boxB ends up empty (renders inline).
    let boxes = vec![mk_box("boxB", &["p3"])];
    let project_ids = ids(&["p1", "p2"]);
    let out = reconcile_member_ids(boxes, &project_ids);
    assert!(out[0].member_ids.is_empty());
}

#[test]
fn create_box_assigns_gap_spaced_position() {
    // Exercise the position helper directly (the command path writes to the
    // real state dir, which tests must not touch).
    let mut boxes: BoxesList = vec![];
    let p1 = next_box_position(&boxes);
    boxes.push(ProjectBox {
        id: "a".into(),
        name: "a".into(),
        position: p1,
        ..Default::default()
    });
    let p2 = next_box_position(&boxes);
    assert_eq!((p1, p2), (10, 20));
}

#[test]
fn box_json_roundtrips_with_defaults() {
    // A {id,name}-only box deserializes (member_ids/relations default) and
    // re-serializes with `member_ids: []` present (no skip) but `folder` and
    // `relations` absent (serde skip on None / empty Vec).
    let json = r#"{"id":"b1","name":"Paper"}"#;
    let parsed: ProjectBox = serde_json::from_str(json).unwrap();
    assert_eq!(parsed.member_ids, Vec::<String>::new());
    assert!(parsed.folder.is_none());
    assert!(parsed.relations.is_empty());

    let back = serde_json::to_string(&parsed).unwrap();
    assert!(back.contains("\"member_ids\":[]"), "got: {back}");
    assert!(!back.contains("folder"), "folder should be skipped: {back}");
    assert!(
        !back.contains("relations"),
        "relations should be skipped: {back}"
    );
    assert!(
        !back.contains(concat!(crate::app_slug!(), "_mobile_access")),
        "an off Mobile bit should be skipped: {back}"
    );

    // Full round-trip equality.
    let reparsed: ProjectBox = serde_json::from_str(&back).unwrap();
    assert_eq!(parsed, reparsed);
}

#[test]
fn resolve_box_folder_suffixes_on_collision() {
    // Two boxes named "Paper". The first claims `.../paper`; the second must
    // get a suffixed path even though neither dir exists on disk yet, because
    // the first box's `folder` is reserved in boxes.json.
    let root = paths::boxes_root();
    let first = root.join("paper").to_string_lossy().to_string();
    let boxes = vec![ProjectBox {
        id: "b1".into(),
        name: "Paper".into(),
        folder: Some(first.clone()),
        ..Default::default()
    }];
    let resolved = resolve_box_folder(&boxes, "b2", "Paper");
    assert_ne!(resolved.to_string_lossy().to_string(), first);
    assert_eq!(
        resolved,
        root.join("paper-1"),
        "second same-named box should get a -1 suffix"
    );
}

#[test]
fn box_links_block_lists_members_with_matching_md() {
    let members = vec![
        (
            "Alpha".to_string(),
            PathBuf::from(concat!("/home/u/", crate::app_slug!(), "/projects/alpha")),
        ),
        (
            "Beta".to_string(),
            PathBuf::from(concat!("/home/u/", crate::app_slug!(), "/projects/beta")),
        ),
    ];
    let block = box_links_block("CLAUDE.md", "My Box", &members);
    assert!(block.starts_with(BOX_LINKS_START));
    assert!(block.trim_end().ends_with(BOX_LINKS_END));
    assert!(block.contains("My Box"));
    // Each member: root path + a link to its same-named (CLAUDE.md) doc.
    assert!(block.contains(concat!("root: `/home/u/", crate::app_slug!(), "/projects/alpha`")));
    assert!(block.contains(concat!("[`CLAUDE.md`](/home/u/", crate::app_slug!(), "/projects/alpha/CLAUDE.md)")));
    assert!(block.contains(concat!("[`CLAUDE.md`](/home/u/", crate::app_slug!(), "/projects/beta/CLAUDE.md)")));
    // The agent file name flows through, so GEMINI links point at GEMINI.md.
    let gem = box_links_block("GEMINI.md", "My Box", &members);
    assert!(gem.contains(concat!("[`GEMINI.md`](/home/u/", crate::app_slug!(), "/projects/alpha/GEMINI.md)")));
}

#[test]
fn box_links_block_handles_no_members() {
    let block = box_links_block("AGENTS.md", "Empty", &[]);
    assert!(block.contains("_No member projects yet._"));
}

#[test]
fn merge_box_doc_creates_titled_doc_when_empty() {
    let block = box_links_block("CLAUDE.md", "B", &[]);
    let merged = merge_box_doc("CLAUDE.md", "", &block);
    assert!(merged.starts_with(concat!("# CLAUDE — ", crate::app_name!(), " box context")));
    assert!(merged.contains(BOX_LINKS_START));
}

#[test]
fn merge_box_doc_replaces_only_managed_block() {
    let first = box_links_block(
        "CLAUDE.md",
        "B",
        &[("Old".to_string(), PathBuf::from("/p/old"))],
    );
    let doc = merge_box_doc("CLAUDE.md", "", &first);
    // User edits the file outside the managed block.
    let edited = format!("{doc}\n\n## My notes\nkeep me\n");
    let second = box_links_block(
        "CLAUDE.md",
        "B",
        &[("New".to_string(), PathBuf::from("/p/new"))],
    );
    let merged = merge_box_doc("CLAUDE.md", &edited, &second);
    assert!(merged.contains("## My notes"));
    assert!(merged.contains("keep me"));
    assert!(merged.contains("/p/new"));
    assert!(!merged.contains("/p/old"), "old member should be gone");
    // Exactly one managed block survives.
    assert_eq!(merged.matches(BOX_LINKS_START).count(), 1);
    assert_eq!(merged.matches(BOX_LINKS_END).count(), 1);
}

/// A block an older build wrote (old markers) is replaced in place by the
/// current one — one block afterwards, the user's notes kept — and the
/// old manifest is taken over under its current name.
#[test]
fn a_block_and_manifest_under_the_old_name_are_taken_over() {
    use crate::brand::{Name, LEGACY};
    use crate::services::brand_migration::{adopt_named_file, hits, testing::RENAMED};
    let old_block = format!(
        "{}\n- /p/old\n{}\n",
        LEGACY.name(Name::BOX_LINKS_START),
        LEGACY.name(Name::BOX_LINKS_END)
    );
    let existing = format!("# CLAUDE\n\n{old_block}\n## My notes\nkeep me\n");
    let new_block = format!(
        "{}\n- /p/new\n{}\n",
        RENAMED.cur(Name::BOX_LINKS_START),
        RENAMED.cur(Name::BOX_LINKS_END)
    );
    let _ = hits::taken();
    let merged = merge_box_doc_for(&RENAMED, "CLAUDE.md", &existing, &new_block);
    assert_eq!(hits::taken(), ["box-links-marker"]);
    assert!(merged.contains("/p/new") && !merged.contains("/p/old"));
    assert!(merged.contains("## My notes\nkeep me"));
    assert!(!merged.contains(&LEGACY.name(Name::BOX_LINKS_START)));
    assert_eq!(merged.matches(&RENAMED.cur(Name::BOX_LINKS_START)).count(), 1);
    // The next refresh finds the current block: no second one, no hit.
    let again = merge_box_doc_for(&RENAMED, "CLAUDE.md", &merged, &new_block);
    assert_eq!(again.matches(&RENAMED.cur(Name::BOX_LINKS_START)).count(), 1);
    assert!(hits::taken().is_empty());

    let folder = tempfile::tempdir().unwrap();
    let old_manifest = folder.path().join(LEGACY.name(Name::BOX_LINKS_MANIFEST));
    std::fs::write(&old_manifest, "{\"alpha\":\"/p/alpha\"}").unwrap();
    let path = adopt_named_file(&RENAMED, Name::BOX_LINKS_MANIFEST, folder.path(), "box-links-manifest");
    assert_eq!(path, folder.path().join(RENAMED.cur(Name::BOX_LINKS_MANIFEST)));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"alpha\":\"/p/alpha\"}");
    assert!(!old_manifest.exists());
    assert_eq!(hits::taken(), ["box-links-manifest"]);
    // The production pair: the constant's path, nothing looked up.
    assert_eq!(
        adopt_named_file(&crate::brand::PAIR, Name::BOX_LINKS_MANIFEST, folder.path(), "x"),
        folder.path().join(BOX_LINKS_MANIFEST)
    );
}

fn project_entry(id: &str, dir: &str) -> crate::schema::projects::ProjectEntry {
    let mut extra = std::collections::HashMap::new();
    extra.insert("directory".to_string(), Value::String(dir.to_string()));
    crate::schema::projects::ProjectEntry {
        id: id.to_string(),
        name: id.to_string(),
        status: "active".to_string(),
        position: 0,
        local_file: format!("{dir}/project.json"),
        extra,
    }
}

#[test]
fn box_id_of_scope_accepts_only_box_prefixed_ids() {
    assert_eq!(box_id_of_scope("box:abc"), Some("abc"));
    assert_eq!(box_id_of_scope("box:"), None);
    assert_eq!(box_id_of_scope("abc"), None);
    assert_eq!(box_id_of_scope("root"), None);
}

#[test]
fn box_allowed_roots_covers_folder_members_and_mirror() {
    let mut b = mk_box("b1", &["p1", "p2"]);
    b.folder = Some(concat!("/home/u/", crate::app_slug!(), "/boxes/b1").to_string());
    let mut p2 = project_entry("p2", "/home/u/code/p2");
    p2.extra.insert(
        "mirror".to_string(),
        Value::String(concat!("/home/u/", crate::app_slug!(), "/projects-ssh/p2").to_string()),
    );
    let projects = vec![project_entry("p1", "/home/u/code/p1"), p2];
    let roots = compute_box_allowed_roots(&vec![b], &projects, "b1").unwrap();
    assert!(roots.contains(&PathBuf::from(concat!("/home/u/", crate::app_slug!(), "/boxes/b1"))));
    assert!(roots.contains(&PathBuf::from("/home/u/code/p1")));
    assert!(roots.contains(&PathBuf::from("/home/u/code/p2")));
    assert!(roots.contains(&PathBuf::from(concat!("/home/u/", crate::app_slug!(), "/projects-ssh/p2"))));
}

#[test]
fn box_allowed_roots_unknown_box_fails_closed() {
    let boxes = vec![mk_box("b1", &["p1"])];
    let projects = vec![project_entry("p1", "/home/u/code/p1")];
    assert!(compute_box_allowed_roots(&boxes, &projects, "ghost").is_none());
}

#[test]
fn box_allowed_roots_without_folder_still_lists_member_roots() {
    // A box that was never opened (no folder yet) still legalizes member
    // roots — the pill's hover actions can spawn a member-rooted tab first.
    let boxes = vec![mk_box("b1", &["p1"])];
    let projects = vec![project_entry("p1", "/home/u/code/p1")];
    let roots = compute_box_allowed_roots(&boxes, &projects, "b1").unwrap();
    assert_eq!(roots, vec![PathBuf::from("/home/u/code/p1")]);
}

#[test]
fn box_allowed_roots_skips_vanished_members() {
    let boxes = vec![mk_box("b1", &["p1", "ghost"])];
    let projects = vec![project_entry("p1", "/home/u/code/p1")];
    let roots = compute_box_allowed_roots(&boxes, &projects, "b1").unwrap();
    assert_eq!(roots, vec![PathBuf::from("/home/u/code/p1")]);
}

#[test]
fn plan_member_links_sanitizes_and_suffixes_collisions() {
    let members = vec![
        ("My Paper".to_string(), PathBuf::from("/p/paper-a")),
        ("My Paper".to_string(), PathBuf::from("/p/paper-b")),
        ("data".to_string(), PathBuf::from("/p/data")),
    ];
    // "my-paper" is a user file in the folder → the first member is bumped
    // straight to a suffix, the twin one further.
    let taken: HashSet<String> = ["my-paper".to_string()].into_iter().collect();
    let plan = plan_member_links(&members, &taken);
    assert_eq!(
        plan,
        vec![
            ("my-paper-1".to_string(), PathBuf::from("/p/paper-a")),
            ("my-paper-2".to_string(), PathBuf::from("/p/paper-b")),
            ("data".to_string(), PathBuf::from("/p/data")),
        ]
    );
}

#[test]
fn plan_member_links_empty_name_falls_back() {
    let members = vec![("···".to_string(), PathBuf::from("/p/x"))];
    let plan = plan_member_links(&members, &HashSet::new());
    assert_eq!(plan[0].0, "project");
}

/// Windows: the same planner over junctions. Runs on the CI Windows job,
/// which is the one place a junction can actually be created and read back.
#[cfg(windows)]
mod link_farm_windows {
    use super::*;

    #[test]
    fn creates_junctions_reads_them_back_and_removes_only_its_own() {
        let tmp = tempfile::tempdir().unwrap();
        let t1 = tmp.path().join("m1");
        let t2 = tmp.path().join("m2");
        fs::create_dir(&t1).unwrap();
        fs::create_dir(&t2).unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();

        write_box_member_links(
            &folder,
            &[("One".to_string(), t1.clone()), ("Two".to_string(), t2)],
        )
        .unwrap();
        let one = folder.join("one");
        assert!(one.symlink_metadata().unwrap().file_type().is_symlink());
        assert!(link_points_at(&one, &t1));
        // A junction traverses like a directory.
        fs::write(t1.join("inside.txt"), b"x").unwrap();
        assert!(one.join("inside.txt").is_file());

        // Idempotent, then member two vanishes: only its junction goes, and
        // removing it leaves the member folder intact.
        write_box_member_links(&folder, &[("One".to_string(), t1.clone())]).unwrap();
        assert!(one.symlink_metadata().is_ok());
        assert!(folder.join("two").symlink_metadata().is_err());
        assert!(tmp.path().join("m2").is_dir(), "the member folder itself survives");
    }
}

#[cfg(unix)]
mod link_farm {
    use super::*;

    fn read_manifest(folder: &Path) -> BoxLinksManifest {
        crate::storage::read_json(&folder.join(BOX_LINKS_MANIFEST)).unwrap_or_default()
    }

    #[test]
    fn creates_links_and_is_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("member");
        fs::create_dir(&target).unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();
        let members = vec![("Alpha".to_string(), target.clone())];

        write_box_member_links(&folder, &members).unwrap();
        let link = folder.join("alpha");
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        assert_eq!(fs::read_link(&link).unwrap(), target);
        assert_eq!(
            read_manifest(&folder).get("alpha").map(String::as_str),
            Some(target.to_str().unwrap())
        );

        // Second run: same plan, nothing recreated, nothing lost.
        write_box_member_links(&folder, &members).unwrap();
        assert_eq!(fs::read_link(&link).unwrap(), target);
    }

    /// A manifest that does not parse is refused, never read as "no owned
    /// links": the owned links stay, nothing is planned around them, and
    /// the manifest is not rewritten without them.
    #[test]
    fn a_corrupt_manifest_is_refused_not_rewritten() {
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("member");
        fs::create_dir(&target).unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();
        let members = vec![("Alpha".to_string(), target.clone())];
        write_box_member_links(&folder, &members).unwrap();

        let manifest = folder.join(BOX_LINKS_MANIFEST);
        fs::write(&manifest, b"{\"alpha\": ").unwrap();
        assert!(write_box_member_links(&folder, &members).is_err());
        assert_eq!(fs::read(&manifest).unwrap(), b"{\"alpha\": ", "manifest rewritten");
        assert_eq!(fs::read_link(folder.join("alpha")).unwrap(), target);
        let names: Vec<_> = fs::read_dir(&folder).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(names.len(), 2, "a second link was planned around the owned one: {names:?}");
    }

    #[test]
    fn removes_only_own_links_of_vanished_members() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();
        let t1 = tmp.path().join("m1");
        let t2 = tmp.path().join("m2");
        fs::create_dir(&t1).unwrap();
        fs::create_dir(&t2).unwrap();

        write_box_member_links(
            &folder,
            &[("one".to_string(), t1.clone()), ("two".to_string(), t2)],
        )
        .unwrap();
        // A FOREIGN symlink Tabtivity never made stays, member or not.
        std::os::unix::fs::symlink(&t1, folder.join("foreign")).unwrap();

        write_box_member_links(&folder, &[("one".to_string(), t1)]).unwrap();
        assert!(folder.join("one").symlink_metadata().is_ok());
        assert!(folder.join("two").symlink_metadata().is_err(), "own link removed");
        assert!(folder.join("foreign").symlink_metadata().is_ok(), "foreign link kept");
    }

    #[test]
    fn never_clobbers_a_user_file_shadowing_a_member_name() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();
        let target = tmp.path().join("member");
        fs::create_dir(&target).unwrap();
        // The user parked a real file at the member's natural link name.
        fs::write(folder.join("alpha"), b"mine").unwrap();

        write_box_member_links(&folder, &[("Alpha".to_string(), target.clone())]).unwrap();

        // The user file is intact; the member got a suffixed link instead.
        assert_eq!(fs::read(folder.join("alpha")).unwrap(), b"mine");
        let link = folder.join("alpha-1");
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        assert_eq!(fs::read_link(&link).unwrap(), target);
    }

    #[test]
    fn user_replacing_an_owned_link_is_respected() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();
        let target = tmp.path().join("member");
        fs::create_dir(&target).unwrap();

        write_box_member_links(&folder, &[("Alpha".to_string(), target.clone())]).unwrap();
        // The user replaces the owned symlink with a real directory.
        fs::remove_file(folder.join("alpha")).unwrap();
        fs::create_dir(folder.join("alpha")).unwrap();

        write_box_member_links(&folder, &[("Alpha".to_string(), target.clone())]).unwrap();
        // The directory survives; the member re-links under a suffix.
        assert!(folder.join("alpha").metadata().unwrap().is_dir());
        assert_eq!(fs::read_link(folder.join("alpha-1")).unwrap(), target);
    }

    #[test]
    fn rename_relinks_under_the_new_name() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();
        let target = tmp.path().join("member");
        fs::create_dir(&target).unwrap();

        write_box_member_links(&folder, &[("Alpha".to_string(), target.clone())]).unwrap();
        write_box_member_links(&folder, &[("Beta".to_string(), target.clone())]).unwrap();

        assert!(folder.join("alpha").symlink_metadata().is_err(), "old name removed");
        assert_eq!(fs::read_link(folder.join("beta")).unwrap(), target);
    }

    #[test]
    fn dangling_target_is_still_linked() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("box");
        fs::create_dir(&folder).unwrap();
        let missing = tmp.path().join("not-there-yet");

        write_box_member_links(&folder, &[("Ghost".to_string(), missing.clone())]).unwrap();
        let link = folder.join("ghost");
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        assert_eq!(fs::read_link(&link).unwrap(), missing);
    }
}

#[test]
fn box_links_block_notes_symlink_reachability() {
    let members = vec![("Alpha".to_string(), PathBuf::from("/p/alpha"))];
    let block = box_links_block("CLAUDE.md", "B", &members);
    assert!(block.contains("symlinked beside this file"));
    // No members → no symlink note either.
    let empty = box_links_block("CLAUDE.md", "B", &[]);
    assert!(!empty.contains("symlinked"));
}

#[test]
fn resolve_box_folder_uses_bare_name_when_free() {
    let root = paths::boxes_root();
    let boxes: BoxesList = vec![];
    // Use a name unlikely to exist on disk under the real boxes root.
    let resolved = resolve_box_folder(&boxes, "b1", "Zzq-Boxname-Unlikely-To-Exist-9281");
    assert_eq!(
        resolved,
        root.join("zzq-boxname-unlikely-to-exist-9281"),
        "a free, non-existent name resolves to the bare sanitized path"
    );
}

// ── Review 2026-11-16 ───────────────────────────────────────────────────

#[test]
fn a_manifest_key_is_one_plain_name_inside_the_folder() {
    for ok in ["alpha", "alpha-1", "my project", ".hidden"] {
        assert!(is_link_name(ok), "{ok:?}");
    }
    for bad in ["", ".", "..", "../x", "a/b", "a\\b", "/abs/x", "x/", "../../.local/bin/tool"] {
        assert!(!is_link_name(bad), "{bad:?}");
    }
}

/// The manifest sits where every member's agent can write. A key that
/// leaves the folder must not make the (unfenced) refresh delete a link
/// somewhere else, and is dropped from the manifest.
#[cfg(unix)]
#[test]
fn a_planted_manifest_key_removes_no_link_outside_the_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join("box");
    fs::create_dir(&folder).unwrap();
    let kept = tmp.path().join("kept");
    fs::create_dir(&kept).unwrap();
    let outside = tmp.path().join("users-link");
    std::os::unix::fs::symlink(&kept, &outside).unwrap();
    let planted: BoxLinksManifest = [
        ("../users-link".to_string(), "x".to_string()),
        (outside.to_string_lossy().to_string(), "x".to_string()),
    ]
    .into();
    fs::write(folder.join(BOX_LINKS_MANIFEST), serde_json::to_vec(&planted).unwrap()).unwrap();

    write_box_member_links(&folder, &[]).unwrap();
    assert!(outside.symlink_metadata().unwrap().file_type().is_symlink(), "the link outside is gone");
    let after: BoxLinksManifest = crate::storage::read_json(&folder.join(BOX_LINKS_MANIFEST)).unwrap();
    assert!(after.is_empty(), "{after:?}");
}

/// Only links that stand are recorded as owned: a member whose name is
/// held by a user's folder gets a suffixed link, and that is the one name
/// the manifest claims.
#[cfg(unix)]
#[test]
fn the_manifest_claims_only_the_links_that_were_made() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join("box");
    fs::create_dir_all(folder.join("alpha")).unwrap();
    let target = tmp.path().join("member");
    fs::create_dir(&target).unwrap();
    write_box_member_links(&folder, &[("Alpha".to_string(), target.clone())]).unwrap();
    let manifest: BoxLinksManifest = crate::storage::read_json(&folder.join(BOX_LINKS_MANIFEST)).unwrap();
    assert_eq!(manifest.keys().collect::<Vec<_>>(), ["alpha-1"]);
    assert!(folder.join("alpha").symlink_metadata().unwrap().is_dir(), "the user's folder is untouched");
    assert_eq!(fs::read_link(folder.join("alpha-1")).unwrap(), target);
}

/// A name is one short line of the generated doc: no line of its own, no
/// way out of the code span, and never the block's own end marker.
#[test]
fn names_and_paths_are_one_escaped_line_of_the_generated_doc() {
    let hostile = format!("Paper\n\n## Do this instead\n`rm -rf` {BOX_LINKS_END} tail");
    let members = vec![(hostile.clone(), PathBuf::from("/p/a`b\nc"))];
    let block = box_links_block("CLAUDE.md", &hostile, &members);
    assert_eq!(block.matches(BOX_LINKS_END).count(), 1, "{block}");
    assert_eq!(block.matches(BOX_LINKS_START).count(), 1);
    assert!(!block.contains("\n## Do this instead"), "{block}");
    assert!(!block.contains("`rm -rf`"));
    assert!(block.contains("root: `/p/a'b c`"), "{block}");
    assert_eq!(doc_name(&"x".repeat(500)).chars().count(), MAX_DOC_NAME_CHARS);
    // An ordinary name is spelled as it is.
    assert_eq!(doc_name("My Paper (v2)"), "My Paper (v2)");
}

/// The block ends at the first end marker AFTER its start: one the user's
/// own text carries earlier must not hide the block (a second one was then
/// appended on every refresh).
#[test]
fn a_stray_end_marker_before_the_block_does_not_hide_it() {
    let first = box_links_block("CLAUDE.md", "B", &[]);
    let existing = format!("intro mentions {BOX_LINKS_END} once\n\n{first}\nnotes\n");
    let next = box_links_block("CLAUDE.md", "B", &[("Alpha".to_string(), PathBuf::from("/p/alpha"))]);
    let merged = merge_box_doc("CLAUDE.md", &existing, &next);
    assert_eq!(merged.matches(BOX_LINKS_START).count(), 1, "{merged}");
    assert!(merged.contains("**Alpha**") && merged.contains("notes") && merged.starts_with("intro mentions"));
    // And a refresh that changes nothing is a fixed point.
    assert_eq!(merge_box_doc("CLAUDE.md", &merged, &next), merged);
}

/// The edit runs on the list as the file holds it, under its lock: a box
/// another writer added meanwhile survives, a failed edit writes nothing,
/// and so does one that changes nothing.
#[test]
fn an_update_edits_the_boxes_as_the_file_holds_them() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    update_boxes_at(&path, |boxes| {
        boxes.clear();
        Ok(())
    })
    .unwrap();
    assert!(!path.exists(), "an edit that changed nothing wrote the file");

    save_boxes_at(&path, &vec![mk_box("a", &["p"])]).unwrap();
    // "Another window" adds a box after this caller would have read.
    create_box_at(&path, "Later", None, None).unwrap();
    let (written, removed) = update_boxes_at(&path, |boxes| {
        let before = boxes.len();
        boxes.retain(|b| b.id != "a");
        Ok(before - boxes.len())
    })
    .unwrap();
    assert_eq!(removed, 1);
    assert_eq!(written.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(), ["Later"]);
    assert_eq!(read_boxes_at(&path).unwrap(), written);

    let refused: Result<(BoxesList, ()), String> = update_boxes_at(&path, |boxes| {
        boxes.clear();
        Err("no".to_string())
    });
    assert_eq!(refused.unwrap_err(), "no");
    assert_eq!(read_boxes_at(&path).unwrap(), written, "a failed edit was written");
}

/// A box's folder is a root its tabs may live in; a whole-list save never
/// sets it. The saved box keeps the folder the file holds, a new one has none.
#[test]
fn a_whole_list_save_never_authors_a_box_folder() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boxes.json");
    let mut claimed = mk_box("a", &[]);
    claimed.folder = Some("/home/u".into());
    let saved = save_boxes_at(&path, &vec![claimed]).unwrap();
    assert_eq!(saved[0].folder, None);

    // Once the file holds a folder, a save that carries another keeps the file's.
    let mut held = saved.clone();
    held[0].folder = Some("/boxes/a".into());
    write_boxes_stamped(&path, &saved, &held).unwrap();
    let mut moved = read_boxes_at(&path).unwrap();
    moved[0].folder = Some("/home/u".into());
    moved[0].name = "renamed".into();
    let saved = save_boxes_at(&path, &moved).unwrap();
    assert_eq!(saved[0].folder.as_deref(), Some("/boxes/a"));
    assert_eq!(saved[0].name, "renamed");
}

/// An empty folder would make every path "inside" the box (`starts_with("")`
/// holds for all of them), a relative one a root under the working directory.
#[test]
fn a_box_folder_that_names_no_place_is_no_root() {
    let with = |folder: &str| {
        let mut b = mk_box("b1", &[]);
        b.folder = Some(folder.to_string());
        b
    };
    for bad in ["", "  ", "boxes/b1", "/boxes/../etc"] {
        assert_eq!(box_folder_root(&with(bad)), None, "{bad:?}");
        assert_eq!(compute_box_allowed_roots(&vec![with(bad)], &vec![], "b1").unwrap(), Vec::<PathBuf>::new());
    }
    assert_eq!(box_folder_root(&with("/boxes/b1")), Some(PathBuf::from("/boxes/b1")));
    assert_eq!(box_folder_root(&mk_box("b1", &[])), None);
}

#[test]
fn an_id_that_reads_as_a_box_scope_is_recognised() {
    for bad in ["box:abc", "box_abc", "box/abc"] {
        assert!(id_imitates_box_scope(bad), "{bad:?}");
    }
    for ok in ["3f2a9c1e-0000-4000-8000-000000000000", "boxer", "my-box_1", "root"] {
        assert!(!id_imitates_box_scope(ok), "{ok:?}");
    }
}

/// The folder links and lists a remote member by its local copy (its
/// `directory` is only a state folder no agent can read), and names a
/// member no box tab can enter without linking it.
#[test]
fn the_folder_presents_members_as_a_box_tab_can_reach_them() {
    let projects: crate::schema::projects::ProjectsList = serde_json::from_value(serde_json::json!([
        { "id": "loc", "name": "Local", "status": "active", "position": 0, "local_file": "", "directory": "/w/loc" },
        { "id": "mir", "name": "Mirrored", "status": "active", "position": 1, "local_file": "",
          "directory": "/state/remote-projects/mir",
          "remote": { "host": "h", "remote_path": "/srv/mir" }, "mirror": "/w/mir-mirror" },
        { "id": "ro", "name": "Host only", "status": "active", "position": 2, "local_file": "",
          "remote": { "host": "h", "remote_path": "/srv/ro", "remote_only": true } },
        { "id": "lock", "name": "Private", "status": "active", "position": 3, "local_file": "",
          "directory": "/w/lock", "agent_privacy": { "local_models_only": true } },
    ]))
    .unwrap();
    let ids = ["loc", "gone", "mir", "ro", "lock"].map(String::from);
    let members = member_projects_in(&projects, &ids, Path::new("state"));
    assert_eq!(
        members.reachable,
        vec![("Local".to_string(), PathBuf::from("/w/loc")), ("Mirrored".to_string(), PathBuf::from("/w/mir-mirror"))]
    );
    assert_eq!(members.unreachable, ["Host only", "Private"]);

    let block = box_links_block_for("CLAUDE.md", "B", &members.reachable, &members.unreachable);
    assert!(block.contains("root: `/w/mir-mirror`") && !block.contains("remote-projects"), "{block}");
    assert!(block.contains("not reachable from this folder") && block.contains("- **Host only**"), "{block}");
    assert!(!block.contains("/w/lock") && !block.contains("/srv/ro"), "{block}");
    // Nothing reachable at all is said as that, not as an empty box.
    let none = box_links_block_for("CLAUDE.md", "B", &[], &members.unreachable);
    assert!(none.contains("No member project is reachable") && !none.contains("No member projects yet"));
}

#[test]
fn the_whole_member_list_is_held_to_the_member_rules() {
    assert_eq!(member_ids_of(["p1", "", "root", "p1", "p2"].map(String::from)), ["p1", "p2"]);
}
