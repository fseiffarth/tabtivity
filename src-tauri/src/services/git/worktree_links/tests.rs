use super::*;
use crate::test_util::git;
use std::fs;

/// A temp folder by its real path (macOS' `/var` link), as git records it.
fn temp() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = crate::paths::without_verbatim_prefix(tmp.path().canonicalize().unwrap());
    (tmp, root)
}

/// A repository with one commit at `at`.
fn repo(at: &Path) {
    fs::create_dir_all(at).unwrap();
    git(at, &["init", "-q", "-b", "main"]);
    fs::write(at.join("a.txt"), b"a\n").unwrap();
    git(at, &["add", "a.txt"]);
    git(at, &["commit", "-q", "-m", "first"]);
}

fn worktree(repo: &Path, at: &Path, branch: &str) {
    git(repo, &["worktree", "add", "-q", "-b", branch, &at.to_string_lossy()]);
}

/// The entry an unpacked project would bring along: valid but for the
/// folder it names.
fn plant(repo: &Path, id: &str, names: &Path) {
    let entry = repo.join(".git").join("worktrees").join(id);
    fs::create_dir_all(&entry).unwrap();
    fs::write(entry.join("gitdir"), format!("{}\n", names.join(".git").display())).unwrap();
    fs::write(entry.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::write(entry.join("commondir"), "../..\n").unwrap();
}

fn relink(old: &Path, new: &Path) -> Relinked {
    relink_moved(&git_common_dir(new).expect("a repository"), old, new)
}

fn assert_works(repo: &Path, worktree: &Path, branch: &str) {
    assert_eq!(git(worktree, &["rev-parse", "--abbrev-ref", "HEAD"]), branch);
    assert_eq!(git(worktree, &["status", "--porcelain"]), "");
    let listed = git(repo, &["worktree", "list", "--porcelain"]).replace('\\', "/");
    assert!(listed.contains(&worktree.to_string_lossy().replace('\\', "/")), "{listed}");
}

/// Threat gap 193: `git worktree repair` wrote `.git` into every folder a
/// `gitdir` file named. A moved repository re-points its own worktrees, in
/// the folder and outside it, and nothing appears or changes in a folder
/// that is not one.
#[test]
fn only_a_worktree_that_points_back_is_relinked_after_a_move() {
    let (_tmp, root) = temp();
    let (old, new) = (root.join("before"), root.join("after"));
    repo(&old);
    let inside = Path::new("wt").join("feature");
    worktree(&old, &old.join(&inside), "feature");
    let outside = root.join("outside");
    worktree(&old, &outside, "side");

    let bare_folder = root.join("home");
    fs::create_dir_all(&bare_folder).unwrap();
    plant(&old, "home", &bare_folder);
    let other = root.join("other");
    repo(&other);
    let others = root.join("others-worktree");
    worktree(&other, &others, "theirs");
    plant(&old, "theirs", &others);
    plant(&old, "folder", &other);
    // An entry that names this repository's own worktree under another id.
    plant(&old, "twin", &outside);
    let theirs = fs::read(others.join(".git")).unwrap();

    fs::rename(&old, &new).unwrap();
    let done = relink(&old, &new);

    assert_eq!(done.repaired, 2, "{done:?}");
    assert_works(&new, &new.join(&inside), "feature");
    assert_works(&new, &outside, "side");
    assert_eq!(fs::read_dir(&bare_folder).unwrap().count(), 0, "nothing written into the folder");
    assert_eq!(fs::read(others.join(".git")).unwrap(), theirs);
    assert_works(&other, &others, "theirs");
    assert!(other.join(".git").is_dir());
    assert_eq!(done.left.len(), 4, "{done:?}");
    for id in ["home", "theirs", "folder", "twin"] {
        assert!(done.left.iter().any(|left| left.contains(&format!("{id:?}"))), "{id}: {done:?}");
    }
    // A second run has nothing to do.
    assert_eq!(relink(&old, &new).repaired, 0);
}

/// The worktree in the moved folder may claim to be another repository's:
/// that repository's entry keeps the path it has.
#[test]
fn a_planted_pointer_does_not_redirect_another_repository() {
    let (_tmp, root) = temp();
    let (other, others) = (root.join("other"), root.join("others-worktree"));
    repo(&other);
    worktree(&other, &others, "theirs");
    let entry = other.join(".git").join("worktrees").join("others-worktree");
    let before = fs::read(entry.join("gitdir")).unwrap();

    let (old, new) = (root.join("before"), root.join("after"));
    repo(&old);
    let trap = old.join("wt");
    fs::create_dir_all(&trap).unwrap();
    fs::write(trap.join(".git"), format!("gitdir: {}\n", entry.display())).unwrap();
    plant(&old, "others-worktree", &trap);
    fs::rename(&old, &new).unwrap();

    let done = relink(&old, &new);
    assert_eq!((done.repaired, done.left.len()), (0, 1), "{done:?}");
    assert_eq!(fs::read(entry.join("gitdir")).unwrap(), before);
    assert_works(&other, &others, "theirs");
}

/// Only a folder inside the repository moved: an entry that names a folder
/// elsewhere is neither read nor reported.
#[test]
fn a_moved_subfolder_leaves_other_entries_unread() {
    let (_tmp, root) = temp();
    let project = root.join("project");
    repo(&project);
    worktree(&project, &project.join("old").join("feature"), "feature");
    let outside = root.join("outside");
    worktree(&project, &outside, "side");
    let bare_folder = root.join("home");
    fs::create_dir_all(&bare_folder).unwrap();
    plant(&project, "home", &bare_folder);
    let pointer = fs::read(outside.join(".git")).unwrap();

    fs::rename(project.join("old"), project.join("new")).unwrap();
    let done = relink_moved(&project.join(".git"), &project.join("old"), &project.join("new"));
    assert_eq!(done, Relinked { repaired: 1, left: vec![] });
    assert_works(&project, &project.join("new").join("feature"), "feature");
    assert_works(&project, &outside, "side");
    assert_eq!(fs::read(outside.join(".git")).unwrap(), pointer);
    assert_eq!(fs::read_dir(&bare_folder).unwrap().count(), 0);
}

/// git writes `/` on every OS, while a Windows folder from `projects.json`
/// uses `\`: both name the same worktree, and `/` is written back.
#[test]
fn moved_linked_worktrees_matches_gits_slashes() {
    let (_tmp, root) = temp();
    let (old, new) = (root.join("before"), root.join("after"));
    let slashes = |path: &Path| path.to_string_lossy().replace('\\', "/");
    let entry = new.join(".git").join("worktrees").join("feature");
    let moved = new.join("wt").join("feature");
    fs::create_dir_all(&entry).unwrap();
    fs::create_dir_all(&moved).unwrap();
    fs::write(entry.join("gitdir"), format!("{}/wt/feature/.git\n", slashes(&old))).unwrap();
    fs::write(moved.join(".git"), format!("gitdir: {}/.git/worktrees/feature\n", slashes(&old))).unwrap();

    let done = relink_moved(&new.join(".git"), &old, &new);
    assert_eq!(done, Relinked { repaired: 1, left: vec![] });
    assert_eq!(fs::read_to_string(entry.join("gitdir")).unwrap(), format!("{}/wt/feature/.git\n", slashes(&new)));
    assert_eq!(
        fs::read_to_string(moved.join(".git")).unwrap(),
        format!("gitdir: {}/.git/worktrees/feature\n", slashes(&new))
    );
}

/// Links written with `worktree.useRelativePaths` stay relative, and one the
/// move did not break stays as it is.
#[test]
fn relative_links_stay_relative() {
    let (_tmp, root) = temp();
    let (old, new) = (root.join("before"), root.join("after"));
    let entries = new.join(".git").join("worktrees");
    let (inside, outside) = (new.join("in"), root.join("out"));
    for (id, folder, gitdir, pointer) in [
        ("in", &inside, "../../../in/.git\n", "gitdir: ../.git/worktrees/in\n"),
        ("out", &outside, "../../../../out/.git\n", "gitdir: ../before/.git/worktrees/out\n"),
    ] {
        fs::create_dir_all(entries.join(id)).unwrap();
        fs::create_dir_all(folder).unwrap();
        fs::write(entries.join(id).join("gitdir"), gitdir).unwrap();
        fs::write(folder.join(".git"), pointer).unwrap();
    }
    let done = relink_moved(&new.join(".git"), &old, &new);
    assert_eq!(done, Relinked { repaired: 1, left: vec![] });
    assert_eq!(fs::read_to_string(inside.join(".git")).unwrap(), "gitdir: ../.git/worktrees/in\n");
    assert_eq!(fs::read_to_string(outside.join(".git")).unwrap(), "gitdir: ../after/.git/worktrees/out\n");
    let gitdir = fs::read_to_string(entries.join("out").join("gitdir")).unwrap();
    assert_eq!(gitdir, "../../../../out/.git\n");
}

/// A link, a FIFO or an oversized file at either end is refused, never
/// followed, waited on or read whole.
#[cfg(unix)]
#[test]
fn odd_files_at_either_end_are_refused() {
    use std::os::unix::fs::symlink;
    let (_tmp, root) = temp();
    let (old, new) = (root.join("before"), root.join("after"));
    repo(&old);
    for name in ["linked-pointer", "fifo-pointer", "linked-gitdir", "huge-gitdir", "linked-entry"] {
        worktree(&old, &root.join(name), name);
    }
    let entries = old.join(".git").join("worktrees");
    let aside = root.join("aside");
    fs::create_dir_all(&aside).unwrap();
    let swap = |file: PathBuf, name: &str| {
        fs::rename(&file, aside.join(name)).unwrap();
        symlink(aside.join(name), &file).unwrap();
    };
    swap(root.join("linked-pointer").join(".git"), "pointer");
    swap(entries.join("linked-gitdir").join("gitdir"), "gitdir");
    swap(entries.join("linked-entry"), "entry");
    fs::remove_file(root.join("fifo-pointer").join(".git")).unwrap();
    crate::services::home_io::mkfifo(&root.join("fifo-pointer").join(".git"));
    let huge = format!("{}{}", root.join("huge-gitdir").join(".git").display(), "\n".repeat(MAX_LINK_BYTES as usize));
    fs::write(entries.join("huge-gitdir").join("gitdir"), huge).unwrap();
    let kept = |name: &str| fs::read(aside.join(name)).unwrap();
    let (pointer, gitdir) = (kept("pointer"), kept("gitdir"));

    fs::rename(&old, &new).unwrap();
    let (from, to) = (old.clone(), new.clone());
    let done = crate::services::home_io::within_deadline(move || relink_moved(&to.join(".git"), &from, &to));
    assert_eq!((done.repaired, done.left.len()), (0, 5), "{done:?}");
    assert_eq!((kept("pointer"), kept("gitdir")), (pointer, gitdir));
}

/// git records real paths; the app may know the folder through a link.
#[cfg(unix)]
#[test]
fn a_folder_known_through_a_link_is_recognised() {
    let (_tmp, root) = temp();
    let real = root.join("real");
    fs::create_dir_all(&real).unwrap();
    let alias = root.join("alias");
    std::os::unix::fs::symlink(&real, &alias).unwrap();
    let (old, new) = (alias.join("before"), alias.join("after"));
    repo(&old);
    worktree(&old, &old.join("wt"), "feature");
    fs::rename(&old, &new).unwrap();
    assert_eq!(relink(&old, &new), Relinked { repaired: 1, left: vec![] });
    assert_works(&new, &real.join("after").join("wt"), "feature");
}
