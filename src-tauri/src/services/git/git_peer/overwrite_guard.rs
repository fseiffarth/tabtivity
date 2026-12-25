//! Files git tracks nowhere, in the way of a move lockstep makes in the background.
//!
//! A `merge --ff-only` and a `checkout` refuse to write over an *untracked* file, but
//! treat an **ignored** one as expendable: it is replaced, or its whole folder removed,
//! with exit 0 and nothing printed. Any untracked file can become an ignored one: a
//! commit from the other side adds the ignore rule, the next one the file. So both
//! verbs run here with `--no-overwrite-ignore`, which turns that into the refusal git
//! already gives for an untracked file, and one handling covers both: identical files
//! are adopted, anything else is named and offered for **Back up and replace**.
//!
//! `reset --hard` has no such flag. [`reset_collisions`] and the pairing checks look
//! for the files themselves before it runs, folder/file clashes included.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::process::Output;

use super::{
    git_over_paths, hash_objects, literal_pathspecs, name_list, nul_paths, overwrite_list,
    parent_dirs, parse_ls_tree_blobs, parse_ls_tree_long, parse_tracked_overwrite_paths,
    stage_identical, target_of, unstage, Fingerprint, GitPeerState, Peer, PeerSnapshot,
    UntrackedBlock,
};
use crate::services::local_loss;

// ── The two verbs ───────────────────────────────────────────────────────────

/// Fast-forward `peer`'s checked-out branch to `sha`, or git's refusal.
pub(super) fn fast_forward(peer: &Peer, sha: &str) -> Result<Output, String> {
    peer.run(&["merge", "--ff-only", "--no-overwrite-ignore", sha])
}

/// `git checkout <target>` on `peer`, never over a file git does not track. Files in
/// the way that already hold exactly what `target` writes are adopted (staged, their
/// bytes untouched) and the checkout runs again; any other refusal is returned as git
/// gave it, with nothing changed.
///
/// `--` ends the revisions: without it a target that is no branch there is read as a
/// *path*, and git replaces that file's uncommitted edits from the index.
pub(super) fn guarded_checkout(peer: &Peer, target: &str) -> Result<Output, String> {
    crate::services::git_hardened::check_rev(target)?;
    let checkout = || peer.run(&["checkout", "--no-overwrite-ignore", target, "--"]);
    let refused = checkout()?;
    if refused.status.success() {
        return Ok(refused);
    }
    let stderr = String::from_utf8_lossy(&refused.stderr).to_string();
    let paths = parse_untracked_overwrite_paths(&stderr);
    if paths.is_empty() || !parse_tracked_overwrite_paths(&stderr).is_empty() {
        return Ok(refused);
    }
    // A branch wins over a tag of the same name, as it does for `checkout`.
    let branch = format!("refs/heads/{target}");
    let Some(sha) = [branch.as_str(), target]
        .iter()
        .find_map(|r| peer.answer(&["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")]))
    else {
        return Ok(refused);
    };
    if !all_identical(peer, &sha, &paths) || stage_identical(peer, &sha, &paths).is_err() {
        return Ok(refused);
    }
    let out = checkout();
    if !out.as_ref().is_ok_and(|o| o.status.success()) {
        unstage(peer, &paths);
    }
    out
}

/// Whether every one of `paths` holds the bytes `sha` would write there. A folder, or
/// a path git could not read, is not.
fn all_identical(peer: &Peer, sha: &str, paths: &[String]) -> bool {
    let Some(listed) = git_over_paths(peer, &["ls-tree", "-r", "-z", sha], paths, false) else {
        return false;
    };
    let incoming = parse_ls_tree_blobs(&listed);
    let here = hash_objects(peer, paths);
    paths
        .iter()
        .all(|p| matches!((incoming.get(p), here.get(p)), (Some(a), Some(b)) if a.sha == *b))
}

// ── What git refused over ───────────────────────────────────────────────────

/// The paths git names when files it does not track are in the way of a merge or a
/// checkout: the TAB-indented list under
/// `error: The following untracked working tree files would be overwritten by merge:`
/// (or `… removed by …`), ended by "Please move or remove them…" — the real cause of
/// most blocked fast-forwards (#28p D1/D2), and the input to the identical-content
/// retry. A folder that has to go for a file of the same name is listed under
/// `error: Updating the following directories would lose untracked files in them:`; it
/// comes back with a trailing `/`. Each path once: git repeats a file that stands where
/// several incoming ones need a folder. Pure.
pub fn parse_untracked_overwrite_paths(stderr: &str) -> Vec<String> {
    let files = overwrite_list(stderr, "untracked working tree files would be ");
    let folders = overwrite_list(stderr, "directories would lose untracked files in them")
        .into_iter()
        .map(|p| format!("{}/", p.trim_end_matches('/')));
    let mut seen = HashSet::new();
    files.into_iter().chain(folders).filter(|p| seen.insert(p.clone())).collect()
}

/// The status line for a checkout `peer_name` refused.
pub(super) fn checkout_refusal(peer_name: &str, target: &str, stderr: &str) -> String {
    let paths = parse_untracked_overwrite_paths(stderr);
    if paths.is_empty() || !parse_tracked_overwrite_paths(stderr).is_empty() {
        return format!("Peer ({peer_name}) checkout blocked (uncommitted changes?): {}", stderr.trim());
    }
    format!(
        "Peer ({peer_name}) checkout of '{target}' blocked: untracked file(s) there differ from the incoming commit{}",
        name_list(&paths, 3, ": "),
    )
}

/// The [`UntrackedBlock`] for a checkout of `target` refused with `stderr`, so it gets
/// the same Back up and replace as a fast-forward.
pub(super) fn checkout_block(on_host: bool, target: &str, stderr: &str) -> Option<UntrackedBlock> {
    let paths = parse_untracked_overwrite_paths(stderr);
    (!paths.is_empty()).then(|| UntrackedBlock { on_host, branch: target.to_string(), paths })
}

/// The side whose checkout `block` still waits to follow (`checkout_lockstep`'s
/// `initiating_side`): the other side has the block's branch checked out, the blocked
/// one does not. `None` for a blocked fast-forward (that branch *is* checked out
/// there), once the checkout happened, or when the mirror is authoritative and would
/// be the one to follow. Pure.
pub(super) fn pending_checkout(
    block: &UntrackedBlock,
    local_wins: bool,
    local: &PeerSnapshot,
    remote: &PeerSnapshot,
) -> Option<&'static str> {
    let (blocked, other, side) = if block.on_host { (remote, local, "local") } else { (local, remote, "remote") };
    let on_branch = |s: &PeerSnapshot| target_of(&s.head).as_deref() == Some(block.branch.as_str());
    (on_branch(other) && !on_branch(blocked) && (block.on_host || !local_wins)).then_some(side)
}

/// The block a pass reports: its own, else the one a refused checkout left, for as long
/// as that checkout is still due. Only the pass that saw the switch replays it, so
/// without this the next poll dropped the files' names and the way out. Pure.
pub(super) fn kept_block(
    found: Option<UntrackedBlock>,
    prior: &GitPeerState,
    local: &PeerSnapshot,
    remote: &PeerSnapshot,
) -> Option<UntrackedBlock> {
    found.or_else(|| {
        let left = prior.untracked_block.as_ref()?;
        pending_checkout(left, prior.local_authoritative, local, remote).map(|_| left.clone())
    })
}

// ── Back up and replace ─────────────────────────────────────────────────────

/// The folders `path` lies in, nearest first. Pure.
fn ancestors(path: &str) -> impl Iterator<Item = &str> {
    let parent = |p: &str| p.rfind('/');
    std::iter::successors(parent(path).map(|at| &path[..at]), move |p| parent(p).map(|at| &p[..at]))
}

/// Move the untracked files `paths` on `peer` aside into a `git stash` entry (they are
/// then a git object there: `git show <stash>^3:<path>` brings one back), so the move
/// they block can write the committed version. Ignored files count (`--all`): with
/// `--no-overwrite-ignore` they block like any other. A path naming a folder stands for
/// the untracked files in it. Only what git still lists as untracked is touched, and
/// only under `paths`. `Ok(None)`: none is left.
/// `Ok(Some((stash_sha, stashed)))` on success; `Err` names what git said, and then
/// nothing was moved — `stash push` removes the files only after it has saved them.
pub(super) fn stash_untracked_blockers(
    peer: &Peer,
    branch: &str,
    paths: &[String],
) -> Result<Option<(String, Vec<String>)>, String> {
    if paths.is_empty() {
        return Ok(None);
    }
    let specs = literal_pathspecs(paths);
    let mut ls: Vec<&str> = vec!["ls-files", "--others", "-z", "--"];
    ls.extend(specs.iter().map(String::as_str));
    let listed = peer
        .stdout(&ls)
        .ok_or("git could not list the untracked files there. Nothing was moved; retry.")?;
    let wanted: HashMap<&str, &String> = paths.iter().map(|p| (p.trim_end_matches('/'), p)).collect();
    let mut still: Vec<String> = Vec::new();
    // The blockers that still hold something, and whether one of them is a folder.
    let mut named: BTreeSet<&String> = BTreeSet::new();
    let mut in_folder = false;
    for entry in nul_paths(&listed) {
        // git names a repository of its own as one entry and does not look inside; a
        // stash would keep only its commit id.
        if entry.ends_with('/') {
            return Err(format!(
                "'{entry}' is a git repository of its own, which a stash cannot hold. \
                 Nothing was moved; move it aside by hand, then retry."
            ));
        }
        if let Some(p) = wanted.get(entry.as_str()) {
            named.insert(p);
        } else if let Some(p) = ancestors(&entry).find_map(|dir| wanted.get(dir)) {
            named.insert(p);
            in_folder = true;
        } else {
            continue;
        }
        still.push(entry);
    }
    if still.is_empty() {
        return Ok(None);
    }
    still.sort();
    still.dedup();

    let named: Vec<String> = named.into_iter().cloned().collect();
    let still_specs = literal_pathspecs(&named);
    if in_folder {
        // The folder itself is the pathspec (its files may be too many for one command
        // line), so edits to tracked files in it would be swept into the stash too.
        let mut status: Vec<&str> = vec!["status", "--porcelain", "--untracked-files=no", "-z", "--"];
        status.extend(still_specs.iter().map(String::as_str));
        let edited = peer
            .stdout(&status)
            .ok_or("git could not read the state of the folder there. Nothing was moved; retry.")?;
        if !edited.is_empty() {
            return Err(format!(
                "Tracked files with uncommitted changes lie in the way too{}. Nothing was moved; \
                 commit them there, then retry.",
                name_list(&named, 3, ", in: "),
            ));
        }
    }

    let before = peer.answer(&["rev-parse", "-q", "--verify", "refs/stash"]);
    let message = format!("{}: untracked files moved aside for the incoming '{branch}'", crate::app_name!());
    let mut push: Vec<&str> = vec!["stash", "push", "--all", "-m", &message, "--"];
    push.extend(still_specs.iter().map(String::as_str));
    let out = peer.run(&push).map_err(|e| format!("git stash failed: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let first = stderr
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("no message");
        return Err(format!("git stash refused, nothing was moved: {first}"));
    }
    match peer.answer(&["rev-parse", "-q", "--verify", "refs/stash"]) {
        Some(after) if Some(&after) != before.as_ref() => Ok(Some((after, still))),
        _ => Err("git stash reported success but made no stash entry; check the files by hand.".to_string()),
    }
}

// ── What a move cost, for the local-loss log ────────────────────────────────

/// The kind a replaced file is filed under, by the side it was on.
fn overwritten_kind(on_host: bool) -> local_loss::LossKind {
    if on_host {
        local_loss::LossKind::OverwrittenOnHost
    } else {
        local_loss::LossKind::Overwritten
    }
}

/// File what Back up and replace moved into `stash`, with the way back.
pub(super) fn record_moved_aside(project_id: &str, on_host: bool, stash: &str, moved: Vec<String>) {
    let short = &stash[..stash.len().min(12)];
    let where_ = if on_host { "on the host" } else { "in the local copy" };
    local_loss::record_paths(
        project_id,
        local_loss::LossSource::Git,
        overwritten_kind(on_host),
        "Back up and replace (untracked files blocking git sync)",
        moved,
        Some(format!(
            "Nothing was deleted: the old files are in git stash {short} {where_}. \
             Get one back with:  git show {short}^3:<path>"
        )),
    );
}

/// File the stale byte-synced copies a fast-forward replaced (#28q). The identical
/// files it cleared came back byte for byte, so they are not named.
pub(super) fn record_replaced_residue(project_id: &str, on_host: bool, replaced: Vec<String>) {
    let (op, side) = if on_host {
        ("fast-forward from the local copy (replaced a stale byte-synced copy on the host)", "local copy")
    } else {
        ("fast-forward from the host (replaced a stale byte-synced copy)", "host")
    };
    local_loss::record_paths(
        project_id,
        local_loss::LossSource::Git,
        overwritten_kind(on_host),
        op,
        replaced,
        Some(format!(
            "The file now holds the {side}'s committed content. The copy that was replaced was \
             an older byte-synced version of the same file and was never committed anywhere."
        )),
    );
}

/// File the files that were removed to clear the way for a fast-forward that then
/// failed anyway: that side is now short every one of them, with nothing having
/// rewritten them. `root` is where the side's repository is, for the way back.
pub(super) fn record_cleared_for_nothing(
    project_id: &str,
    on_host: bool,
    root: &str,
    sha: &str,
    cleared: Vec<String>,
) {
    let (kind, op, side) = if on_host {
        (
            local_loss::LossKind::OverwrittenOnHost,
            "fast-forward from the local copy (cleared blocking untracked files on the host, then failed)",
            "host",
        )
    } else {
        (
            local_loss::LossKind::Deleted,
            "fast-forward from the host (cleared blocking untracked files, then failed)",
            "mirror",
        )
    };
    local_loss::record_paths(
        project_id,
        local_loss::LossSource::Git,
        kind,
        op,
        cleared,
        Some(format!(
            "The content is in git on the {side} — restore a file with:  git -C {root} show {}:<path> > <path>",
            &sha[..sha.len().min(12)]
        )),
    );
}

// ── Before a `reset --hard` ─────────────────────────────────────────────────

/// The submodule paths in a `git ls-tree -r -l -z` listing. Pure.
fn gitlinks(listing: &[u8]) -> HashSet<String> {
    listing
        .split(|&b| b == 0)
        .filter(|rec| rec.starts_with(b"160000 "))
        .filter_map(|rec| String::from_utf8_lossy(rec).split_once('\t').map(|(_, p)| p.replace('\\', "/")))
        .collect()
}

/// The untracked files on `dest_peer` a force-reset of its checked-out branch to
/// `target_sha` would silently clobber (#28p D9): a file that stands at a path
/// `target_sha`'s tree holds and differs in content, one that stands where the tree
/// needs a folder, and a folder of them where the tree has a file (named by the
/// folder). Ignored files count, and so does a nested repository the tree writes into.
///
/// This is the same `reset --hard` clobber behaviour (see the module doc comment)
/// `init_pairing` was hardened against for a not-yet-a-repo dest (D3) — but
/// `resolve`'s and `restore_backup`'s force-reset of an *existing* repo's checked-out
/// branch had no equivalent guard. A path git never tracked is invisible to the
/// `refs/tabtivity/backup/*` safety net (that only saves refs), so without this check it
/// is destroyed with no way back. Conservative like `pairing_collisions`: an
/// unprovable hash counts as a difference. Reuses `hash_objects`, so it costs no new
/// primitive. `Err`: git could not list one of the two, so nothing is known to be safe.
pub(super) fn reset_collisions(source_peer: &Peer, dest_peer: &Peer, target_sha: &str) -> Result<Vec<String>, String> {
    let unlisted = "Refusing: git could not list which untracked files the reset would overwrite. Nothing was changed; retry.";
    let listing = source_peer
        .stdout(&["ls-tree", "-r", "-l", "-z", target_sha])
        .ok_or(unlisted)?;
    let (target, links) = (parse_ls_tree_long(&listing), gitlinks(&listing));
    if target.is_empty() && links.is_empty() {
        return Ok(Vec::new());
    }
    let folders = parent_dirs(target.keys().chain(&links));

    let listed = dest_peer.stdout(&["ls-files", "--others", "-z"]).ok_or(unlisted)?;
    let mut out: BTreeSet<String> = BTreeSet::new();
    let mut same_path: Vec<String> = Vec::new();
    for entry in nul_paths(&listed) {
        // A nested repository is one entry, `<dir>/`.
        let path = entry.trim_end_matches('/');
        let nested = path.len() != entry.len();
        if target.contains_key(path) && !nested {
            same_path.push(path.to_string());
        } else if target.contains_key(path) || folders.contains(path) || (links.contains(path) && !nested) {
            out.insert(path.to_string());
        } else if let Some(file) = ancestors(path).find(|dir| target.contains_key(*dir)) {
            out.insert(file.to_string());
        }
    }
    if !same_path.is_empty() {
        let hashes = hash_objects(dest_peer, &same_path);
        out.extend(same_path.into_iter().filter(|p| {
            match (target[p].hash.as_deref(), hashes.get(p).map(String::as_str)) {
                (Some(a), Some(b)) => a != b,
                _ => true, // unprovable → treat as a difference, the safe direction
            }
        }));
    }
    Ok(out.into_iter().collect())
}

/// Why pairing stops at a folder of files where the commit has a file. Not a conflict
/// to confirm: "overwrite" would remove everything in it.
pub(super) fn folder_in_the_way(rel: &str) -> String {
    format!("'{rel}' is a folder with content where the commit has a file. Move it aside, then retry.")
}

/// Why pairing stops at a file where the commit needs a folder.
pub(super) fn file_in_the_way(rel: &str) -> String {
    format!("'{rel}' is a file where the commit has a folder. Move it aside, then retry.")
}

/// Refuse to pair into a mirror that holds a file where one of `source`'s paths needs a
/// folder. Windows reports the path below such a file as merely missing.
pub(super) fn refuse_files_as_folders(source: &HashMap<String, Fingerprint>, mirror: &Path) -> Result<(), String> {
    for dir in parent_dirs(source.keys()) {
        let path = mirror.join(crate::services::remote_sync::lexically_confined_rel(dir));
        if std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
            return Err(file_in_the_way(dir));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
