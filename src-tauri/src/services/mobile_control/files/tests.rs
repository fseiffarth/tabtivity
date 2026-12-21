use super::*;

const KEY: &[u8] = b"host-key-for-tests-0123456789abcdef";

/// The desktop's hidden endings fold the same rows on the phone: any case,
/// blank endings dropped, a shown path kept out, matched per folder.
#[test]
fn hidden_endings_pick_the_rows_the_side_panel_folds() {
    let strings = |items: &[&str]| items.iter().map(|item| item.to_string()).collect::<Vec<_>>();
    let endings = strings(&[".KiCad_PRL", " ", "-backups"]);
    let names = ["board.kicad_prl", "board.kicad_pcb", "board-backups", "keep.kicad_prl"];
    assert_eq!(hidden_by_ending(&endings, &[], "", names), ["board.kicad_prl", "board-backups", "keep.kicad_prl"]);
    assert_eq!(hidden_by_ending(&endings, &strings(&["/Panel/keep.kicad_prl/"]), "panel", names), ["board.kicad_prl", "board-backups"]);
    assert_eq!(hidden_by_ending(&endings, &strings(&["keep.kicad_prl"]), "panel", names).len(), 3);
    assert!(hidden_by_ending(&strings(&["", "  "]), &[], "", names).is_empty());
}

/// A token sealed by an older build's host still opens after a rename
/// (and is counted); one sealed now opens without a second try; a token
/// for another project opens under neither salt.
#[test]
fn a_token_sealed_under_the_old_salt_still_opens() {
    use crate::brand::Name;
    use crate::services::brand_migration::{hits, testing::RENAMED};
    let _ = hits::taken();
    let old = seal_with(&crate::brand::LEGACY.name(Name::MOBILE_FILES_SALT), KEY, "p1", "docs/a.pdf").unwrap();
    assert_eq!(unseal_for(&RENAMED, KEY, "p1", &old).as_deref(), Some("docs/a.pdf"));
    assert_eq!(hits::taken(), ["mobile-files-salt"]);
    let new = seal_with(&RENAMED.cur(Name::MOBILE_FILES_SALT), KEY, "p1", "docs/a.pdf").unwrap();
    assert_eq!(unseal_for(&RENAMED, KEY, "p1", &new).as_deref(), Some("docs/a.pdf"));
    assert_eq!(unseal_for(&RENAMED, KEY, "p2", &old), None);
    assert!(hits::taken().is_empty());
    // The production pair: what `seal` writes, `unseal` reads.
    assert_eq!(unseal(KEY, "p1", &seal(KEY, "p1", "x/y.txt").unwrap()).as_deref(), Some("x/y.txt"));
}
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR-body";

fn tree() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("src/deep")).unwrap();
    fs::create_dir_all(root.join(".git")).unwrap();
    fs::create_dir_all(root.join(concat!(".", crate::app_slug!(), "/outbox"))).unwrap();
    fs::write(root.join("README.md"), "# Hello\n").unwrap();
    fs::write(root.join("b.txt"), "b").unwrap();
    fs::write(root.join("plot.png"), PNG).unwrap();
    fs::write(root.join(".env.local"), "HIDDEN=1").unwrap();
    fs::write(root.join(".gitignore"), "target\n").unwrap();
    fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
    fs::write(root.join("src/deep/notes.txt"), "deep").unwrap();
    dir
}

fn names(listing: &Listing) -> Vec<&str> {
    listing.entries.iter().map(|e| e.name.as_str()).collect()
}

fn rel_of(entry: &Entry, raw_id: &str) -> String {
    unseal(KEY, raw_id, &entry.token).expect("a listed token opens")
}

#[test]
fn lookup_rows_one_file_or_folder_as_the_listing_does() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("docs/deep")).unwrap();
    std::fs::write(dir.path().join("docs/a.txt"), "hello").unwrap();
    std::fs::write(dir.path().join("docs/.env.local"), "x").unwrap();
    let listed = list(dir.path(), "docs", KEY, "p1").unwrap();
    for row in &listed.entries {
        let found = lookup(dir.path(), &child("docs", &row.name), KEY, "p1").unwrap();
        assert_eq!((&found.token, &found.name, found.kind, found.size), (&row.token, &row.name, row.kind, row.size));
    }
    assert_eq!(lookup(dir.path(), "docs/.env.local", KEY, "p1"), None, "hidden");
    assert_eq!(lookup(dir.path(), "docs/gone.txt", KEY, "p1"), None);
    assert_eq!(lookup(dir.path(), "", KEY, "p1"), None, "the root has no row");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.path().join("docs/a.txt"), dir.path().join("docs/link.txt")).unwrap();
        assert_eq!(lookup(dir.path(), "docs/link.txt", KEY, "p1"), None, "never through a link");
    }
}

#[test]
fn a_token_opens_only_for_its_own_project_and_host() {
    let token = seal(KEY, "p1", "src/main.rs").unwrap();
    assert_eq!(unseal(KEY, "p1", &token).as_deref(), Some("src/main.rs"));
    assert_eq!(unseal(KEY, "p2", &token), None, "replayed against another project");
    assert_eq!(unseal(b"another-host-key", "p1", &token), None);
    assert!(!token.contains("main"), "the path is not readable in the token");
    assert_eq!(seal(KEY, "p1", "src/main.rs").unwrap(), token, "the same path seals to the same token");
    assert_ne!(seal(KEY, "p1", "src/main.r").unwrap(), token, "another path, another token");
    assert_ne!(seal(KEY, "p2", "src/main.rs").unwrap(), token, "another project, another token");
    assert_ne!(seal(b"another-host-key", "p1", "src/main.rs").unwrap(), token, "another host, another token");
    // The length prefix keeps (raw_id, rel) pairs apart that would run together.
    let salt = crate::brand::MOBILE_FILES_SALT;
    assert_ne!(synthetic_nonce(salt, KEY, "p1", "2/a"), synthetic_nonce(salt, KEY, "p12", "/a"));
    let mut forged = Base64UrlUnpadded::decode_vec(&token).unwrap();
    *forged.last_mut().unwrap() ^= 1;
    assert_eq!(unseal(KEY, "p1", &Base64UrlUnpadded::encode_string(&forged)), None);
    assert_eq!(unseal(KEY, "p1", "not a token"), None);
    assert_eq!(unseal(KEY, "p1", ""), None);
    // A sealed path the browser would not resolve does not open either.
    for bad in ["../etc", "a/../b", "/abs", ".git/config", "src/.env", "a//b"] {
        assert_eq!(unseal(KEY, "p1", &seal(KEY, "p1", bad).unwrap()), None, "{bad}");
    }
    assert_eq!(unseal(KEY, "p1", &seal(KEY, "p1", "").unwrap()).as_deref(), Some(""));
}

#[test]
fn the_root_lists_folders_first_and_hides_the_courtesy_names() {
    let dir = tree();
    let listing = list(dir.path(), "", KEY, "p1").unwrap();
    assert_eq!(names(&listing), ["src", ".gitignore", "b.txt", "plot.png", "README.md"]);
    assert!(!listing.truncated);
    let src = &listing.entries[0];
    assert_eq!((src.kind, src.size), ("dir", 0));
    assert_eq!(rel_of(src, "p1"), "src");
    let png = listing.entries.iter().find(|e| e.name == "plot.png").unwrap();
    assert_eq!((png.kind, png.size), ("image/png", PNG.len() as u64));
    let readme = listing.entries.iter().find(|e| e.name == "README.md").unwrap();
    assert_eq!(readme.kind, "text/plain; charset=utf-8");

    let nested = list(dir.path(), "src", KEY, "p1").unwrap();
    assert_eq!(names(&nested), ["deep", "main.rs"]);
    assert_eq!(rel_of(&nested.entries[1], "p1"), "src/main.rs");
    assert_eq!(names(&list(dir.path(), "src/deep", KEY, "p1").unwrap()), ["notes.txt"]);
}

#[test]
fn reads_answer_listed_files_and_nothing_else() {
    let dir = tree();
    assert_eq!(read(dir.path(), "src/main.rs").unwrap(), (b"fn main() {}\n".to_vec(), "text/plain; charset=utf-8"));
    assert_eq!(read(dir.path(), "plot.png").unwrap().1, "image/png");
    for refused in ["", "src", "missing.txt", ".env.local", ".git", concat!(".", crate::app_slug!(), "/outbox"), "../x", "src/../b.txt"] {
        assert!(read(dir.path(), refused).is_err(), "{refused}");
    }
    assert_eq!(list(dir.path(), "README.md", KEY, "p1"), Err(FilesError::NotFound));
    assert_eq!(list(dir.path(), ".git", KEY, "p1"), Err(FilesError::NotFound));
    assert_eq!(list(&dir.path().join("gone"), "", KEY, "p1"), Err(FilesError::Unavailable));
}

#[test]
fn rows_git_ignores_are_marked_and_tracked_ones_are_not() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git").args(args).current_dir(root).output().unwrap().status;
        assert!(status.success(), "git {args:?}");
    };
    git(&["init", "-q"]);
    fs::write(root.join(".gitignore"), "target/\n*.log\n").unwrap();
    fs::create_dir_all(root.join("target/debug")).unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("run.log"), "x").unwrap();
    fs::write(root.join("kept.log"), "x").unwrap();
    // A name git would read as pathspec magic; `:` is no Windows name.
    #[cfg(unix)]
    fs::write(root.join(":(top)odd.log"), "x").unwrap();
    fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
    fs::write(root.join("src/trace.log"), "x").unwrap();
    git(&["add", "-f", "kept.log"]);
    let ignored = |listing: &Listing| -> Vec<String> {
        listing.entries.iter().filter(|e| e.ignored).map(|e| e.name.clone()).collect()
    };
    let top = list(root, "", KEY, "p1").unwrap();
    let expected: &[&str] = if cfg!(unix) { &["target", ":(top)odd.log", "run.log"] } else { &["target", "run.log"] };
    assert_eq!(ignored(&top), expected, "a tracked match is not ignored");
    // `src` holds an ignored file but is not ignored itself.
    assert!(!top.entries.iter().find(|e| e.name == "src").unwrap().ignored);
    assert_eq!(ignored(&list(root, "src", KEY, "p1").unwrap()), ["trace.log"]);
    let json = serde_json::to_value(top.entries.iter().find(|e| e.name == "target").unwrap()).unwrap();
    assert_eq!(json["ignored"], true);
    let plain = top.entries.iter().find(|e| e.name == "src").unwrap();
    assert!(serde_json::to_value(plain).unwrap().get("ignored").is_none(), "false is left out");
}

#[test]
fn outside_a_repo_nothing_is_ignored() {
    let dir = tree();
    let listing = list(dir.path(), "", KEY, "p1").unwrap();
    assert!(listing.entries.iter().all(|e| !e.ignored));
    assert!(!listing.git_unread, "no repo is an answer, not a failed read");
    assert!(serde_json::to_value(&listing).unwrap().get("git_unread").is_none(), "false is left out");
}

/// A repo git cannot read says so instead of listing nothing as ignored.
#[test]
fn a_repo_git_cannot_read_is_flagged_not_listed_as_clean() {
    if !crate::services::git_hardened::git_available_blocking() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    crate::test_util::init_repo(root);
    fs::write(root.join(".gitignore"), "*.log\n").unwrap();
    fs::write(root.join("run.log"), "x").unwrap();
    fs::write(root.join(".git").join("index"), b"not an index").unwrap();
    let listing = list(root, "", KEY, "p1").unwrap();
    assert!(listing.git_unread);
    assert_eq!(serde_json::to_value(&listing).unwrap()["git_unread"], true);
}

#[test]
fn a_long_folder_is_capped_and_says_so() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..(MAX_ENTRIES + 3) {
        fs::write(dir.path().join(format!("f{i:04}.txt")), "x").unwrap();
    }
    let listing = list(dir.path(), "", KEY, "p1").unwrap();
    assert_eq!(listing.entries.len(), MAX_ENTRIES);
    assert!(listing.truncated);
    assert_eq!(listing.entries[0].name, "f0000.txt");
}

fn items_of(listing: &Listing, name: &str) -> Option<u32> {
    listing.entries.iter().find(|e| e.name == name).unwrap_or_else(|| panic!("{name} listed")).items
}

#[test]
fn folder_rows_count_what_their_own_listing_would_row() {
    let dir = tree();
    let root = dir.path();
    let boxed = root.join("box");
    fs::create_dir_all(boxed.join("inner")).unwrap();
    fs::create_dir_all(boxed.join(".git")).unwrap();
    fs::write(boxed.join("a.txt"), "a").unwrap();
    fs::write(boxed.join(".env"), "HIDDEN=1").unwrap();
    fs::create_dir_all(root.join("empty")).unwrap();

    let listing = list(root, "", KEY, "p1").unwrap();
    assert_eq!(items_of(&listing, "src"), Some(2), "deep and main.rs");
    assert_eq!(items_of(&listing, "box"), Some(2), "hidden names are not counted");
    assert_eq!(items_of(&listing, "empty"), Some(0));
    assert_eq!(items_of(&listing, "box"), Some(list(root, "box", KEY, "p1").unwrap().entries.len() as u32));
    assert!(listing.entries.iter().filter(|e| e.kind != "dir").all(|e| e.items.is_none()), "files carry no count");
    let json = |name: &str| serde_json::to_value(listing.entries.iter().find(|e| e.name == name).unwrap()).unwrap();
    assert_eq!(json("src")["items"], 2);
    assert_eq!(json("empty")["items"], 0, "an empty folder says 0");
    assert!(json("b.txt").get("items").is_none(), "None is left out");

    // Only a listing counts: a search hit and a single entry do not.
    let found = search(root, "deep", KEY, "p1").unwrap();
    assert_eq!(found.hits[0].entry.kind, "dir");
    assert_eq!(found.hits[0].entry.items, None);
    assert_eq!(entry(root, "src/main.rs", KEY, "p1").unwrap().items, None);
}

#[test]
fn a_huge_folder_counts_to_one_past_the_listing_cap() {
    let dir = tempfile::tempdir().unwrap();
    let many = dir.path().join("many");
    fs::create_dir(&many).unwrap();
    for i in 0..(MAX_ENTRIES + 5) {
        fs::write(many.join(format!("f{i:04}.txt")), "x").unwrap();
    }
    let listing = list(dir.path(), "", KEY, "p1").unwrap();
    assert_eq!(items_of(&listing, "many"), Some(MAX_ENTRIES as u32 + 1), "the phone's \"500+\"");
}

#[test]
fn a_spent_scan_budget_leaves_the_rest_uncounted() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for (folder, files) in [("a", 3), ("b", 20), ("c", 1)] {
        fs::create_dir(root.join(folder)).unwrap();
        for i in 0..files {
            fs::write(root.join(folder).join(format!("{i}.txt")), "x").unwrap();
        }
    }
    // Ten names: `a` fits (with `.` and `..` where the OS lists them),
    // `b` runs it out mid-count, and nothing is left for `c`.
    let listing = list_with_budget(root, "", KEY, "p1", 10).unwrap();
    assert_eq!(names(&listing), ["a", "b", "c"]);
    assert_eq!(items_of(&listing, "a"), Some(3));
    assert_eq!(items_of(&listing, "b"), None, "a count the budget cut is not shown");
    assert_eq!(items_of(&listing, "c"), None);
    let none = list_with_budget(root, "", KEY, "p1", 0).unwrap();
    assert!(none.entries.iter().all(|e| e.items.is_none()));
    assert_eq!(none.entries.len(), 3, "an uncounted folder is still listed");
    assert!(list(root, "", KEY, "p1").unwrap().entries.iter().all(|e| e.items.is_some()));
}

#[test]
fn a_huge_text_answers_its_head_and_a_huge_binary_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let text = dir.path().join("big.log");
    fs::write(&text, "line\n".repeat(2_000)).unwrap();
    fs::File::options().write(true).open(&text).unwrap().set_len(MAX_OUTBOX_FILE + 10).unwrap();
    // The sparse tail is NULs, but the kind is read from the (text) head.
    let (bytes, kind) = read(dir.path(), "big.log").unwrap();
    assert_eq!((bytes.len() as u64, kind), (MAX_OUTBOX_FILE, "text/plain; charset=utf-8"));

    let png = dir.path().join("huge.png");
    fs::write(&png, PNG).unwrap();
    fs::File::options().write(true).open(&png).unwrap().set_len(MAX_OUTBOX_FILE + 1).unwrap();
    assert_eq!(read(dir.path(), "huge.png"), Err(FilesError::TooLarge));
}

#[cfg(unix)]
#[test]
fn links_are_not_listed_and_a_path_through_one_does_not_resolve() {
    let dir = tree();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.txt"), "private").unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret.txt"), dir.path().join("leak.txt")).unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("away")).unwrap();
    std::os::unix::fs::symlink(dir.path().join("src"), dir.path().join("alias")).unwrap();

    let listing = list(dir.path(), "", KEY, "p1").unwrap();
    for link in ["leak.txt", "away", "alias"] {
        assert!(!names(&listing).contains(&link), "{link} listed");
    }
    assert_eq!(read(dir.path(), "leak.txt"), Err(FilesError::NotFound));
    assert_eq!(read(dir.path(), "away/secret.txt"), Err(FilesError::NotFound));
    // Inside the project is no better: the path must be the real one.
    assert_eq!(read(dir.path(), "alias/main.rs"), Err(FilesError::NotFound));
    assert_eq!(list(dir.path(), "away", KEY, "p1"), Err(FilesError::NotFound));

    // Links inside a folder are not counted among its items either.
    std::os::unix::fs::symlink(outside.path(), dir.path().join("src").join("away")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret.txt"), dir.path().join("src").join("leak.txt")).unwrap();
    assert_eq!(items_of(&list(dir.path(), "", KEY, "p1").unwrap(), "src"), Some(2));

    // A folder the phone listed, swapped for a link afterwards.
    let src_token = listing.entries.iter().find(|e| e.name == "src").unwrap();
    let rel = rel_of(src_token, "p1");
    fs::rename(dir.path().join("src"), dir.path().join("src-moved")).unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("src")).unwrap();
    assert_eq!(list(dir.path(), &rel, KEY, "p1"), Err(FilesError::NotFound));
}

#[cfg(unix)]
#[test]
fn a_folder_swapped_for_a_link_mid_walk_never_hands_out_the_links_target() {
    let dir = tree();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("main.rs"), "private").unwrap();
    fs::write(outside.path().join("leak.txt"), "private").unwrap();

    // The walk has reached `src` when it is swapped for a link: the rest of
    // the request goes on from the folder it holds, not from the path.
    let held = ProjectDir::open(dir.path(), "src").unwrap();
    fs::rename(dir.path().join("src"), dir.path().join("src-moved")).unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("src")).unwrap();

    let (mut file, _) = held.open_file("main.rs").unwrap();
    let mut text = String::new();
    file.read_to_string(&mut text).unwrap();
    assert_eq!(text, "fn main() {}\n");
    let names: Vec<String> = held.entries().unwrap().into_iter().map(|(name, _)| name).collect();
    assert!(names.contains(&"deep".to_string()) && !names.contains(&"leak.txt".to_string()));
    assert!(held.child_dir_meta("deep").is_some());
    // And a fresh request stops at the link.
    assert_eq!(read(dir.path(), "src/main.rs"), Err(FilesError::NotFound));
}

// Junctions need neither Administrator rights nor Developer Mode. These
// tests run on Windows CI and must fail if creating the fixture fails.
#[cfg(windows)]
fn junction(target: &Path, link: &Path) {
    use std::os::windows::process::CommandExt;
    let output = std::process::Command::new("cmd")
        .raw_arg(format!("/D /C mklink /J \"{}\" \"{}\"", link.display(), target.display()))
        .output()
        .unwrap();
    assert!(output.status.success(), "mklink: {}", String::from_utf8_lossy(&output.stderr));
}

#[cfg(windows)]
#[test]
fn junctions_are_not_listed_or_traversed_even_when_they_point_inside() {
    let dir = tree();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.txt"), "private").unwrap();
    junction(outside.path(), &dir.path().join("away"));
    junction(&dir.path().join("src"), &dir.path().join("alias"));
    junction(outside.path(), &dir.path().join("src/deep/escape"));

    let listing = list(dir.path(), "", KEY, "p1").unwrap();
    assert!(!names(&listing).contains(&"away"));
    assert!(!names(&listing).contains(&"alias"));
    assert!(!names(&list(dir.path(), "src/deep", KEY, "p1").unwrap()).contains(&"escape"));
    assert_eq!(items_of(&listing, "src"), Some(2), "a junction inside is not counted");
    assert_eq!(items_of(&list(dir.path(), "src", KEY, "p1").unwrap(), "deep"), Some(1));
    for path in ["away/secret.txt", "alias/main.rs", "src/deep/escape/secret.txt", "away"] {
        assert_eq!(read(dir.path(), path), Err(FilesError::NotFound), "{path}");
    }
    assert_eq!(list(dir.path(), "away", KEY, "p1"), Err(FilesError::NotFound));
    assert_eq!(list(dir.path(), "alias", KEY, "p1"), Err(FilesError::NotFound));
}

#[cfg(windows)]
#[test]
fn handle_enumeration_continues_across_batches_and_restarts() {
    let dir = tempfile::tempdir().unwrap();
    // These native directory records total more than the 64 KiB buffer.
    let count = 800;
    for i in 0..count {
        fs::write(dir.path().join(format!("entry-{i:04}-{}", "x".repeat(100))), "ok").unwrap();
    }
    let held = ProjectDir::open(dir.path(), "").unwrap();
    for _ in 0..2 {
        let entries = held.entries().unwrap();
        assert_eq!(entries.len(), count);
        assert_eq!(entries.iter().map(|(name, _)| name).collect::<std::collections::HashSet<_>>().len(), count);
    }
}

#[cfg(windows)]
#[test]
fn a_concurrent_parent_junction_replacement_cannot_redirect_a_held_walk() {
    let dir = tree();
    let outside = tempfile::tempdir().unwrap();
    fs::create_dir(outside.path().join("deep")).unwrap();
    fs::write(outside.path().join("main.rs"), "private").unwrap();
    fs::write(outside.path().join("leak.txt"), "private").unwrap();
    fs::write(outside.path().join("deep/notes.txt"), "private").unwrap();

    // Precisely schedule the attacker between acquiring the parent and
    // opening/listing its children: the original path implementation
    // would leak both the file bytes and the outside listing here.
    let held = ProjectDir::open(dir.path(), "src").unwrap();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            fs::rename(dir.path().join("src"), dir.path().join("src-moved")).unwrap();
            junction(outside.path(), &dir.path().join("src"));
        }).join().unwrap();

        let (mut file, _) = held.open_file("main.rs").unwrap();
        let mut text = String::new();
        file.read_to_string(&mut text).unwrap();
        assert_eq!(text, "fn main() {}\n");
        let entries = held.entries().unwrap();
        assert!(entries.iter().any(|(name, _)| name == "deep"));
        assert!(!entries.iter().any(|(name, _)| name == "leak.txt"));
        assert!(held.child_dir_meta("deep").is_some());
        // A second step of a walk also uses the held parent handle.
        let deep = held.child_dir("deep").unwrap();
        let (mut file, _) = deep.open_file("notes.txt").unwrap();
        text.clear();
        file.read_to_string(&mut text).unwrap();
        assert_eq!(text, "deep");
    });
    assert_eq!(read(dir.path(), "src/main.rs"), Err(FilesError::NotFound));
    assert_eq!(list(dir.path(), "src", KEY, "p1"), Err(FilesError::NotFound));
}

/// Decision D1 is about links: only name-surrogate tags count as one.
/// OneDrive placeholders, deduplicated and WOF-compressed files carry
/// other tags and must stay readable and saveable.
#[cfg(windows)]
#[test]
fn only_name_surrogate_reparse_tags_count_as_links() {
    use super::windows::is_name_surrogate;
    for (tag, link) in [
        (0xA000_000C_u32, true), // IO_REPARSE_TAG_SYMLINK
        (0xA000_0003, true),     // IO_REPARSE_TAG_MOUNT_POINT (junction)
        (0xA000_001D, true),     // IO_REPARSE_TAG_LX_SYMLINK (WSL)
        (0x9000_001A, false),    // IO_REPARSE_TAG_CLOUD (OneDrive)
        (0x9000_601A, false),    // IO_REPARSE_TAG_CLOUD_6
        (0x8000_0013, false),    // IO_REPARSE_TAG_DEDUP
        (0x8000_0017, false),    // IO_REPARSE_TAG_WOF
        (0x8000_001B, false),    // IO_REPARSE_TAG_APPEXECLINK
    ] {
        assert_eq!(is_name_surrogate(tag), link, "{tag:#010x}");
    }
}

/// A plain handle is kept without a second open, a junction is refused
/// without one; the identity a placeholder's second open is checked
/// against tells two files apart and one file opened twice not.
#[cfg(windows)]
#[test]
fn unlinked_keeps_plain_handles_refuses_links_and_tells_files_apart() {
    use super::windows::{identity, unlinked, Unlinked};
    use std::os::windows::fs::OpenOptionsExt;
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let dir = tree();
    let outside = tempfile::tempdir().unwrap();
    junction(outside.path(), &dir.path().join("away"));
    let raw = |path: &Path| {
        fs::OpenOptions::new()
            .read(true)
            .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
            .open(path)
            .unwrap()
    };
    let never = || -> std::io::Result<fs::File> { panic!("a second open was not needed") };
    assert!(unlinked(raw(&dir.path().join("src/main.rs")), never).is_ok());
    assert!(unlinked(raw(&dir.path().join("src")), never).is_ok());
    assert!(matches!(unlinked(raw(&dir.path().join("away")), never), Err(Unlinked::Link)));
    let main = dir.path().join("src/main.rs");
    assert_eq!(identity(&raw(&main)).unwrap(), identity(&fs::File::open(&main).unwrap()).unwrap());
    assert_ne!(identity(&raw(&main)).unwrap(), identity(&raw(&dir.path().join("src"))).unwrap());
    // And the walk built on it still refuses the junction, keeps the rest.
    let held = ProjectDir::open_root(dir.path()).unwrap();
    assert!(held.lookup_dir("away").is_err());
    assert!(held.lookup_dir("src").unwrap().is_some());
    assert!(matches!(held.open_existing_for_write("away"), Err(WriteRefusal::NotFile | WriteRefusal::Link)));
}

/// Step 3 review (0c): a save asks write access only on the second open.
/// The first opens the name for its attributes only, so a cloud filter
/// that refuses a write open of a raw placeholder cannot fail the save;
/// a plain file is opened again on the name itself (a link swapped in
/// is opened as itself and fails the identity check), a link is refused
/// before any second open, and a different file on the second open is
/// refused.
#[cfg(windows)]
#[test]
fn a_save_probes_with_attribute_access_and_writes_through_the_second_open() {
    use super::windows::{reopened, Unlinked};
    use std::os::windows::fs::OpenOptionsExt;
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const READ_ATTRIBUTES: u32 = 0x80;
    let dir = tree();
    let outside = tempfile::tempdir().unwrap();
    junction(outside.path(), &dir.path().join("away"));
    let probe = |path: &Path| {
        fs::OpenOptions::new()
            .access_mode(READ_ATTRIBUTES)
            .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
            .open(path)
            .unwrap()
    };
    let main = dir.path().join("src").join("main.rs");
    let mut asked = None;
    let kept = reopened(probe(&main), |plain| {
        asked = Some(plain);
        fs::OpenOptions::new().write(true).custom_flags(OPEN_REPARSE_POINT).open(&main)
    });
    assert!(kept.is_ok());
    assert_eq!(asked, Some(true), "a plain file is reopened on the name itself");
    let never = |_: bool| -> std::io::Result<fs::File> { panic!("a link needs no second open") };
    assert!(matches!(reopened(probe(&dir.path().join("away")), never), Err(Unlinked::Link)));
    let other = dir.path().join("README.md");
    let swapped = reopened(probe(&main), |_| fs::OpenOptions::new().write(true).open(&other));
    assert!(matches!(swapped, Err(Unlinked::Link)));
    // And the save built on it still writes a plain file in place.
    let held = ProjectDir::open_root(dir.path()).unwrap().lookup_dir("src").unwrap().unwrap();
    let mut file = held.open_existing_for_write("main.rs").unwrap().unwrap();
    std::io::Write::write_all(&mut file, b"saved").unwrap();
    drop(file);
    assert_eq!(fs::read(&main).unwrap(), b"saved");
}

fn hit_paths(found: &Found) -> Vec<String> {
    found.hits.iter().map(|hit| rel_of(&hit.entry, "p1")).collect()
}

#[test]
fn a_search_outside_a_repo_walks_and_ranks_the_closest_names_first() {
    let dir = tree();
    fs::write(dir.path().join("src/deep/main_notes.md"), "x").unwrap();
    let found = search(dir.path(), "MAIN", KEY, "p1").unwrap();
    assert_eq!(hit_paths(&found), ["src/main.rs", "src/deep/main_notes.md"], "the stem match first");
    assert!(!found.truncated);
    let main = &found.hits[0];
    assert_eq!((main.entry.name.as_str(), main.entry.kind), ("main.rs", "text/plain; charset=utf-8"));
    let trail: Vec<(&str, String)> = main.trail.iter().map(|crumb| (crumb.name.as_str(), unseal(KEY, "p1", &crumb.token).unwrap())).collect();
    assert_eq!(trail, [("src", "src".to_string())]);
    let deep = search(dir.path(), "notes deep", KEY, "p1").unwrap();
    assert!(deep.hits.is_empty(), "every word must be in the name itself");
    let folder = search(dir.path(), "dee", KEY, "p1").unwrap();
    assert_eq!(hit_paths(&folder), ["src/deep"]);
    assert_eq!(folder.hits[0].entry.kind, "dir");
    assert_eq!(folder.hits[0].trail.iter().map(|crumb| crumb.name.as_str()).collect::<Vec<_>>(), ["src"]);
    for hidden in ["env", "outbox", "config"] {
        assert!(search(dir.path(), hidden, KEY, "p1").unwrap().hits.is_empty(), "{hidden}");
    }
    assert!(search(dir.path(), "  ", KEY, "p1").unwrap().hits.is_empty());
    assert_eq!(search(&dir.path().join("gone"), "x", KEY, "p1"), Err(FilesError::Unavailable));
}

#[test]
fn a_search_in_a_repo_skips_what_git_ignores_and_finds_untracked_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git").args(args).current_dir(root).output().unwrap().status;
        assert!(status.success(), "git {args:?}");
    };
    git(&["init", "-q"]);
    fs::write(root.join(".gitignore"), "target/\n").unwrap();
    fs::create_dir_all(root.join("target/report")).unwrap();
    fs::create_dir_all(root.join("docs/report")).unwrap();
    fs::write(root.join("target/report/report.txt"), "x").unwrap();
    fs::write(root.join("docs/report/report.txt"), "x").unwrap();
    fs::write(root.join("report.md"), "x").unwrap();
    git(&["add", "report.md"]);
    let found = search(root, "report", KEY, "p1").unwrap();
    assert_eq!(hit_paths(&found), ["report.md", "docs/report", "docs/report/report.txt"], "target/ is ignored");
    // A project folder below the repo's top searches only itself.
    let docs = search(&root.join("docs"), "report", KEY, "p1").unwrap();
    assert_eq!(hit_paths(&docs), ["report", "report/report.txt"]);
}

#[test]
fn a_search_keeps_inside_a_folder_and_takes_what_git_ignores_on_request() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git").args(args).current_dir(root).output().unwrap().status;
        assert!(status.success(), "git {args:?}");
    };
    git(&["init", "-q"]);
    fs::write(root.join(".gitignore"), "build/\nnode_modules/\n").unwrap();
    for folder in ["build", "docs/old", "node_modules/pkg"] {
        fs::create_dir_all(root.join(folder)).unwrap();
        fs::write(root.join(folder).join("paper.pdf"), "x").unwrap();
    }
    fs::write(root.join("paper.md"), "x").unwrap();
    let scoped = |under: &str, ignored: bool| {
        hit_paths(&search_in(root, "paper", KEY, "p1", &SearchScope { under: under.into(), ignored }).unwrap())
    };
    assert_eq!(scoped("", false), ["paper.md", "docs/old/paper.pdf"], "git's listing: build/ and node_modules/ ignored");
    assert_eq!(scoped("", true), ["paper.md", "build/paper.pdf", "docs/old/paper.pdf"], "the walk: build/ in, node_modules/ never walked");
    assert_eq!(scoped("docs", false), ["docs/old/paper.pdf"]);
    assert_eq!(scoped("build", true), ["build/paper.pdf"]);
    assert!(scoped("build", false).is_empty(), "git lists nothing ignored");
    // The folder itself is no hit, and a scope that is no project path finds nothing.
    let docs = search_in(root, "docs", KEY, "p1", &SearchScope { under: "docs".into(), ignored: false }).unwrap();
    assert!(docs.hits.is_empty());
    assert!(scoped("../x", true).is_empty());
}

#[test]
fn a_search_answers_at_most_max_hits_and_says_so() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..(MAX_HITS + 2) {
        fs::write(dir.path().join(format!("hit{i:04}.txt")), "x").unwrap();
    }
    let found = search(dir.path(), "hit", KEY, "p1").unwrap();
    assert_eq!(found.hits.len(), MAX_HITS);
    assert!(found.truncated);
    assert_eq!(found.hits[0].entry.name, "hit0000.txt");
}

#[cfg(unix)]
#[test]
fn a_search_never_answers_through_a_link() {
    let dir = tree();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.txt"), "private").unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("away")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret.txt"), dir.path().join("secret-link.txt")).unwrap();
    assert!(search(dir.path(), "secret", KEY, "p1").unwrap().hits.is_empty());
    assert!(search(dir.path(), "away", KEY, "p1").unwrap().hits.is_empty());
    // Nor when git names the link: it tracks a link as a path of its own.
    let git = |args: &[&str]| std::process::Command::new("git").args(args).current_dir(dir.path()).output().unwrap();
    git(&["init", "-q"]);
    git(&["add", "-A"]);
    assert!(search(dir.path(), "secret", KEY, "p1").unwrap().hits.is_empty());
    assert!(search(dir.path(), "away", KEY, "p1").unwrap().hits.is_empty());
}

#[test]
fn the_switch_is_off_unless_the_settings_turn_it_on() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!files_open(dir.path()));
    let write = |value: Value| fs::write(dir.path().join("settings.json"), value.to_string()).unwrap();
    write(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): { "enabled": true } }));
    assert!(!files_open(dir.path()));
    write(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): { "enabled": true, "project_files": true } }));
    assert!(files_open(dir.path()));
    fs::write(dir.path().join("settings.json"), "{ not json").unwrap();
    assert!(!files_open(dir.path()));
}
