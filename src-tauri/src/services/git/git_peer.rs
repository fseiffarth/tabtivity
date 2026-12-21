//! Git-aware local↔remote lockstep sync for SSH remote projects (TODO #28n, Phase 1).
//!
//! A remote project has **two real git working trees**: the local mirror
//! ([`remote_sync::mirror_dir`]) and the host tree at `spec.remote_path` (git run
//! over the shared ControlMaster via [`ssh_exec::run_git_remote`]). The selective/
//! auto file-sync (`services::sync_auto`) mirrors *bytes* and has no concept of git
//! branches, so a branch switch on either side rewrites many tracked files and would
//! be misread as edits and pushed. This module keeps the two repos in step
//! **semantically**: it transfers commits/refs with `git bundle` (which carries only
//! objects + the named refs — never `config`/hooks/reflogs/index/remotes/stashes/
//! worktree metadata) moved over the pooled SFTP session, then runs `git checkout`
//! on each side so each git materializes its own working tree.
//!
//! Phase 1 scope (this file): opt-in per project; bidirectional **fast-forward-only**
//! ref/commit transfer + missing-ref creation; coordinated checkout that pauses file
//! auto-sync and re-stamps its bases so checkout writes don't become false conflicts;
//! and **detection + display** of a desynchronized state (diverged history / dirty
//! peer). Full Use-local/Use-remote resolution with `refs/tabtivity/backup/*` and messy
//! initial-pairing authority are deferred to Phase 2/3.
//!
//! **Hardening (#28p).** Byte-sync (`sync_auto`) and this module are two transports
//! over the same two trees, and they used to be blind to each other. The invariant
//! that removes the whole bug class: **lockstep owns the git-tracked tree, byte-sync
//! owns everything else** ([`tracked_paths`], subtracted from the auto-sync candidate
//! set in `sync_auto::reconcile_pass`). Everything else here follows from two git
//! behaviours worth stating, because they are load-bearing and non-obvious:
//!
//! 1. `git merge --ff-only <sha>` **refuses** to overwrite an untracked working-tree
//!    file — *even when its bytes are identical* to the incoming blob (D1/D2).
//! 2. `git reset --hard <sha>` **silently clobbers** that same file (D3).
//!
//! (1) is why a file byte-synced ahead of its commit wedges the fast-forward that
//! would have delivered it — recovered by [`retry_ff_clearing_identical`], which only
//! ever deletes a file whose content is provably already in the incoming commit. (2)
//! is why initial pairing pre-checks for colliding, *differing* files
//! ([`pairing_collisions`]) instead of trusting `reset --hard` to be safe.
//!
//! **Every one of those writes can still make a local file disappear** — legitimately:
//! a fast-forward, a `reset --hard` and a checkout all delete the tracked files their
//! target commit doesn't carry, and the ff retry deletes untracked ones outright. That
//! is ordinary git, and (bar a failed retry) recoverable from git — but it happens in
//! the mirror, during background passes nobody asked for, and it used to happen in
//! silence. [`audit_local_head_move`] and its call sites file each one as a warning the
//! UI raises (`services::local_loss`, #28q).

/// Section separator for the batched probe script (ASCII RS — never in git output).
const RS: char = '\x1e';

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Output;
use std::sync::Arc;
use std::time::Duration;

use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use app_core::CoreCtx;
use tokio::sync::{mpsc, Notify};
use tokio::time::MissedTickBehavior;

use crate::schema::net_usage;
use crate::schema::project::RemoteSpec;
use crate::services::local_loss;
use crate::services::remote::{remote_target_for, RemotePoolState};
use crate::services::remote_sync::{self, mirror_dir, mirror_local_path, SyncManifestState};
use crate::services::sftp;
use crate::services::ssh_exec;
use crate::services::sync_auto::AutoSyncState;

/// Host re-probe cadence while connected (the local side is caught near-instantly by
/// the `.git` watcher). A remote CLI checkout is picked up within this window.
const GIT_POLL_INTERVAL: Duration = Duration::from_secs(12);
/// Coalesce a burst of `.git` writes (a checkout touches HEAD + refs) into one pass.
const GIT_DEBOUNCE: Duration = Duration::from_millis(800);
/// On a host tagged HPC, the least time between two passes a ref move in the local
/// copy starts (gap 161, the user's decision): an agent that commits every few
/// seconds must not turn into a pass a second on the login node. Moves inside the
/// window are not lost: one pass runs when it ends.
const HPC_WATCH_GAP: Duration = Duration::from_secs(5 * 60);
/// How long a commit made through the window's own Commit action
/// ([`note_user_commit`]) lets the burst it causes skip [`HPC_WATCH_GAP`].
const USER_COMMIT_GRACE: Duration = Duration::from_secs(30);

// ── Types ───────────────────────────────────────────────────────────────────

/// A peer's HEAD: on a named branch, on a detached commit, or unborn (fresh repo).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HeadRef {
    Branch { name: String, sha: String },
    Detached { sha: String },
    Unborn,
}

/// A `refs/heads/*` or `refs/tags/*` entry: short name + object sha.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefEntry {
    pub name: String,
    pub sha: String,
}

/// A snapshot of one peer's git state (the inputs to `plan`/`decide`).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerSnapshot {
    pub is_repo: bool,
    pub head: Option<HeadRef>,
    pub branches: Vec<RefEntry>,
    pub tags: Vec<RefEntry>,
    /// True only for staged/unstaged **tracked** changes (blocks a clean checkout);
    /// untracked/ignored files never count (they remain file-sync's domain).
    pub dirty_tracked: bool,
    /// True when the peer could not be *read* — the repo check could not run over an
    /// existing tree (git missing, spawn failure, ssh's exit 255, any exit but git's
    /// explicit not-a-repo), or a later query a repo always answers failed — as
    /// opposed to a clean "not a repo" answer (#10).
    /// A side with `probe_error` must never be treated as an empty pairing dest —
    /// a transient failure must not license a `reset --hard` that wipes a real repo.
    pub probe_error: bool,
    /// Subject line of the commit at HEAD (#28p D8: shown in the desync bar so a
    /// Use-local/Use-remote choice is informed rather than blind).
    pub head_subject: Option<String>,
    /// Every branch this peer has checked out in **any** worktree, linked ones
    /// included (#23 D1).
    ///
    /// `head` alone answers only for the *main* worktree, so a branch checked out
    /// in a linked worktree looked to lockstep like an ordinary unattached ref —
    /// and every ref move for it went down the `update-ref` arm. `update-ref`,
    /// unlike `git branch -f`, does **not** refuse (verified: exit 0, no message),
    /// so the worktree's HEAD moved under it and its index was left claiming a
    /// staged modification that reverts the incoming change. Silent, and the
    /// commit UI's `git add -A` then commits the revert.
    ///
    /// Empty for a peer whose git is too old to have been asked, which reads as
    /// "no linked worktrees" — the pre-#23 behaviour, not a new failure mode.
    #[serde(default)]
    pub checked_out: Vec<String>,
}

/// Overall lockstep status for a project.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncStatus {
    Synchronized,
    Syncing,
    Desynchronized,
    /// The SSH pool is cold: nothing is known about the host, so nothing is claimed.
    /// #28p D4 — a dropped connection used to surface as `Ok(nonzero)` from every
    /// remote git command, which read as a *clean, legitimately empty host* and
    /// computed to `Synchronized`. Green pill, nothing done, and the same misread
    /// would route a misprobing host into a doomed pairing.
    Disconnected,
    /// No pass has seen both sides on a commit yet: a fresh project, a moved root, or
    /// one side still without a repo. Green used to be what a state nothing had
    /// computed read as. Derived ([`GitPeerState::honest`]), never stored: on disk it
    /// is the `synchronized` every build knows.
    NeverSynced,
}

/// The files initial pairing refused to overwrite (#28p D3): paths that exist on the
/// would-be-`git init`ed dest and **differ** from the source's tracked content. Held
/// in the state so the UI can name them and offer an explicit confirmation, rather
/// than `reset --hard` destroying them with no backup and no prompt.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingConflict {
    /// True when the repo side (the authority) is the local mirror, i.e. the files at
    /// risk are the **host's**.
    pub source_is_local: bool,
    pub paths: Vec<String>,
}

/// The untracked files that stopped a needed fast-forward and could not be proven
/// disposable (`FfRetry::Refused`): typically an early draft byte-synced while the
/// file was still untracked, then edited and committed (case #12 when the draft was
/// never committed). Held in the state so the UI can name them and offer **Back up
/// and replace** ([`replace_untracked`]), which stashes them on that side and retries.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UntrackedBlock {
    /// True when the files are on the host (the fast-forward ran mirror → host).
    pub on_host: bool,
    /// The branch whose fast-forward they block.
    pub branch: String,
    pub paths: Vec<String>,
}

/// Persisted per-project lockstep state (`git_peer.json`).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPeerState {
    /// Opt-in toggle; when false the watcher/poll tasks never run.
    pub enabled: bool,
    /// Opt-in "Local is authoritative": commits travel mirror → host only. A host
    /// commit is never pulled back — a branch the host moved on its own is backed up
    /// to `refs/tabtivity/backup/*` and reset to the mirror's tip (refused while the
    /// host has uncommitted tracked edits), and a host branch switch is undone by
    /// checking the mirror's branch out there.
    #[serde(default)]
    pub local_authoritative: bool,
    pub status: SyncStatus,
    /// Human-readable reason when `status == Desynchronized`.
    pub detail: Option<String>,
    pub local_head: Option<HeadRef>,
    pub remote_head: Option<HeadRef>,
    pub last_sync_ts: Option<u64>,
    /// Subject lines of the two HEADs (#28p D8).
    #[serde(default)]
    pub local_subject: Option<String>,
    #[serde(default)]
    pub remote_subject: Option<String>,
    /// Set when pairing was refused because the empty side holds differing files
    /// (#28p D3). Cleared by any pass that pairs or finds no conflict.
    #[serde(default)]
    pub pairing_conflict: Option<PairingConflict>,
    /// Set when untracked files on one side blocked a fast-forward and were not
    /// provably disposable. Only kept on a `Desynchronized` pass.
    #[serde(default)]
    pub untracked_block: Option<UntrackedBlock>,
    /// Ref-set signatures of the last *completed* pass, per side (#28p D5 early-out):
    /// when neither side's refs (nor its tracked-dirty bit) moved and we were green,
    /// the whole bundle/transfer round trip is skipped and the cached status re-emitted.
    /// This is what stops a `git add` — which trips the `.git` watcher without moving
    /// HEAD — from costing a full network pass.
    #[serde(default)]
    pub local_sig: Option<String>,
    #[serde(default)]
    pub remote_sig: Option<String>,
}

impl Default for GitPeerState {
    fn default() -> Self {
        GitPeerState {
            enabled: false,
            local_authoritative: false,
            status: SyncStatus::NeverSynced,
            detail: None,
            local_head: None,
            remote_head: None,
            last_sync_ts: None,
            local_subject: None,
            remote_subject: None,
            pairing_conflict: None,
            untracked_block: None,
            local_sig: None,
            remote_sig: None,
        }
    }
}

impl GitPeerState {
    /// The state as it may be shown: green needs a finished pass that saw a commit
    /// checked out on both sides. Anything less claims nothing. Pure.
    fn honest(mut self) -> Self {
        let born = |h: &Option<HeadRef>| {
            matches!(h, Some(HeadRef::Branch { .. } | HeadRef::Detached { .. }))
        };
        if matches!(self.status, SyncStatus::Synchronized | SyncStatus::NeverSynced) {
            let seen = self.last_sync_ts.is_some() && born(&self.local_head) && born(&self.remote_head);
            self.status = if seen { SyncStatus::Synchronized } else { SyncStatus::NeverSynced };
        }
        self
    }
}

/// The fast-forward classification for one branch that both peers know.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefAction {
    /// Same sha on both sides.
    InSync,
    /// Dest lacks the branch entirely → create it (a trivial fast-forward).
    CreateOnDest,
    /// Dest's sha is an ancestor of the source's → dest can fast-forward.
    FastForwardDest,
    /// Source's sha is an ancestor of dest's → dest is ahead (the other direction handles it).
    DestAhead,
    /// Neither is an ancestor of the other → real divergence; never auto-applied.
    Diverged,
}

/// A tracked file changed by a checkout (`git diff --name-status <old> <new>`),
/// used to re-stamp the file-sync bases so the rewrite isn't seen as a conflict.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackedChange {
    pub path: String,
    pub deleted: bool,
}

/// Which peer a git command runs against.
// `Remote` is ~224 bytes wider than `Local`, and clippy suggests boxing it. It
// stays unboxed: a `Peer` is built a handful of times per sync pass and passed
// by reference thereafter, so the allocation and the extra indirection would
// cost more than the stack bytes they save.
#[allow(clippy::large_enum_variant)]
pub enum Peer {
    Local(PathBuf),
    Remote(RemoteSpec),
}

impl Peer {
    /// Run `git <args>` against this peer, returning the captured output (parsed
    /// byte-identically for both, exactly like `services::git_hardened::run_git`).
    pub fn run(&self, args: &[&str]) -> Result<Output, String> {
        match self {
            // Hardened, hooks off: lockstep runs `status`/`checkout`/`merge`/
            // `commit` in the background, in a tree a fenced agent can write — its
            // `.git/config` and `.git/hooks/` included.
            // Bounded (#2349): a FIFO the agent planted must not hang lockstep.
            Peer::Local(dir) => crate::services::git_bounded::output(local_git_command(dir, args)),
            // The same hardening on the host: these are the same background verbs,
            // in a host tree whatever runs there can write. Hooks off, as above.
            Peer::Remote(spec) => ssh_exec::run_git_remote_c_locale(spec, &remote_git_args(args)),
        }
    }

    /// What `git <args>` printed, when git ran and exited 0.
    fn stdout(&self, args: &[&str]) -> Option<Vec<u8>> {
        self.run(args).ok().filter(|o| o.status.success()).map(|o| o.stdout)
    }

    /// [`Self::stdout`] as trimmed text; `None` also when git printed nothing.
    pub(crate) fn answer(&self, args: &[&str]) -> Option<String> {
        self.stdout(args)
            .map(|out| String::from_utf8_lossy(&out).trim().to_string())
            .filter(|s| !s.is_empty())
    }
}

/// The hardened, hooks-off `git <args>` in `dir` with git's messages pinned to English
/// (`LC_ALL=C`, no `LANGUAGE`): lockstep reads what git *says* (the paths a blocked
/// `merge --ff-only` names, "not possible to fast-forward"), and a translated message
/// parses as nothing, which silently disables the absorb and the untracked clearing. The
/// host's git gets the same through `ssh_exec::run_git_remote_c_locale`.
fn local_git_command(dir: &Path, args: &[&str]) -> std::process::Command {
    let mut cmd = crate::services::git_hardened::hookless_git_command_in(dir, args);
    cmd.env("LC_ALL", "C").env_remove("LANGUAGE");
    cmd
}

/// The paths of a NUL-separated git listing (`-z`), `/`-separated.
fn nul_paths(listing: &[u8]) -> impl Iterator<Item = String> + '_ {
    listing
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).replace('\\', "/"))
}

/// The argument list [`Peer::run`] hands `git` on the host:
/// `git_hardened::hardened_git_args` (hooks off, no fsmonitor/ext protocol, pinned
/// output config), the twin of the local arm's `hookless_git_command_in`. The `-c`
/// pairs only precede the verb, so the output every parser here reads is unchanged.
/// Pure.
fn remote_git_args(args: &[&str]) -> Vec<String> {
    crate::services::git_hardened::hardened_git_args(args)
}

/// `script` for [`ssh_exec::run_remote_script`] with every bare `git` in it hardened
/// like [`remote_git_args`]: a leading shell function `git` that runs the real one
/// (`command git`) with the same `-c` pairs first and, when the script's first word
/// after `git` is a `git_hardened::DIFF_DRIVER_CMDS` verb, `--no-ext-diff
/// --no-textconv` straight after it (a script must name the verb first, as every
/// one here does). The batched probe runs `git status` on the host every poll, and
/// without this a host repo's `core.fsmonitor` program or its `post-index-change`
/// hook would run on every one. The pairs are constants, each `shell_quote`d.
///
/// `GIT_OPTIONAL_LOCKS=0` goes first, as the local arm sets it
/// (`git_hardened::git_command`): the probe's `git status` would otherwise take
/// the host's `index.lock` to refresh the index on every poll, and a `git add`
/// or `commit` the user runs on the host in that moment fails on the lock. A
/// variable, not `--no-optional-locks`: a git too old for it ignores the
/// variable and rejects the flag. Mandatory locks are taken regardless.
///
/// Not covered, as for every host git call (`git_hardened::run_git`'s doc): a
/// host repo's own `filter.<driver>.*` keys, which no fixed `-c` can name. The
/// host's `.git/config` is the host's business. Pure.
pub(crate) fn hardened_remote_script(script: &str) -> String {
    let pairs: Vec<String> = crate::services::git_hardened::hardened_git_args::<&str>(&[])
        .iter()
        .map(|a| ssh_exec::shell_quote(a))
        .collect();
    let pairs = pairs.join(" ");
    let diff_verbs = crate::services::git_hardened::DIFF_DRIVER_CMDS.join("|");
    format!(
        "GIT_OPTIONAL_LOCKS=0; export GIT_OPTIONAL_LOCKS; \
         git() {{ case $1 in {diff_verbs}) __git_verb=$1; shift; \
         command git {pairs} \"$__git_verb\" --no-ext-diff --no-textconv \"$@\";; \
         *) command git {pairs} \"$@\";; esac; }}; {script}"
    )
}

/// The subset of `shas` that `peer` actually has, in one round trip: `git rev-list
/// --no-walk --ignore-missing` echoes back every sha it can resolve and quietly drops
/// the rest. Any failure yields none of them — a full bundle is always correct, merely
/// larger, so this fails toward "exclude nothing".
///
/// An annotated tag's object sha resolves to the commit it points at rather than being
/// echoed verbatim, so it drops out of the result. That only forfeits a delta hint (a
/// bigger bundle), never correctness — which is the safe direction for the caller.
///
/// Only object names are asked about: a host printed these, and `rev-list` would
/// read anything else as an option (`--output=<path>` truncates a file here).
pub(crate) fn known_shas(peer: &Peer, shas: &[String]) -> Vec<String> {
    let mut args = vec!["rev-list", "--no-walk", "--ignore-missing"];
    let verb = args.len();
    args.extend(shas.iter().map(String::as_str).filter(|s| is_hex_sha(s)));
    if args.len() == verb {
        return Vec::new();
    }
    let Ok(out) = peer.run(&args) else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let have: HashSet<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    shas.iter().filter(|s| is_hex_sha(s) && have.contains(*s)).cloned().collect()
}

// ── Pure parsers (unit-tested; zero I/O) ────────────────────────────────────

/// Parse `git for-each-ref --format='%(objectname) %(refname:short)'` output into
/// `(short-name, sha)` entries. Blank/short lines are skipped, and so is a line whose
/// first word is not an object name: the host prints it, and a sha becomes an argument
/// of local git (gap 123). Names are not screened: they only ever follow a `refs/…/`
/// prefix, and one dropped here would go missing from the unpair preview's tips.
pub fn parse_refs(stdout: &str) -> Vec<RefEntry> {
    stdout
        .lines()
        .filter_map(|line| {
            let (sha, name) = line.split_once(' ')?;
            let name = name.trim();
            if !is_hex_sha(sha) || name.is_empty() {
                return None;
            }
            Some(RefEntry {
                name: name.to_string(),
                sha: sha.to_string(),
            })
        })
        .collect()
}

/// Combine `git symbolic-ref --quiet --short HEAD` (branch, empty when detached)
/// and `git rev-parse --verify --quiet HEAD` (sha, empty on an unborn HEAD) into a
/// [`HeadRef`].
///
/// The sha must be a real object name or the head is [`HeadRef::Unborn`] — "not
/// empty" is NOT enough. A plain `git rev-parse HEAD` on an unborn repo prints the
/// literal string `HEAD` to **stdout** (and fails only via its exit status), so a
/// caller that forgets to check that status hands us `("master", "HEAD")`. Trusting
/// it built `Branch { name: "master", sha: "HEAD" }` — a branch that exists nowhere,
/// at a sha that is not a sha — which read as a legitimately-checked-out peer and so
/// masked the one state that actually needed repairing: a `git init`ed host that was
/// never checked out. Whatever the probe does, an unborn HEAD parses as unborn.
pub fn parse_head(symbolic: &str, rev: &str) -> HeadRef {
    let branch = symbolic.trim();
    let sha = rev.trim();
    if !is_hex_sha(sha) {
        HeadRef::Unborn
    } else if branch.is_empty() {
        HeadRef::Detached {
            sha: sha.to_string(),
        }
    } else {
        HeadRef::Branch {
            name: branch.to_string(),
            sha: sha.to_string(),
        }
    }
}

/// Whether `git status --porcelain` reports any **tracked** change. Untracked
/// entries (`??`) are ignored — they never block a checkout and belong to the
/// selective/auto file-sync engine.
pub fn is_dirty_tracked(porcelain: &str) -> bool {
    porcelain.lines().any(|line| {
        let line = line.trim_end_matches(['\r', '\n']);
        if line.len() < 2 {
            return false;
        }
        !line.starts_with("??")
    })
}

/// Classify how `dest` should move toward `source` for one branch, given the two
/// `merge-base --is-ancestor` bits computed on the side that has both commits.
/// `dest_sha == None` means the dest lacks the branch entirely.
pub fn decide(
    dest_sha: Option<&str>,
    source_sha: &str,
    dest_is_ancestor_of_source: bool,
    source_is_ancestor_of_dest: bool,
) -> RefAction {
    match dest_sha {
        None => RefAction::CreateOnDest,
        Some(d) if d == source_sha => RefAction::InSync,
        Some(_) => {
            if dest_is_ancestor_of_source {
                RefAction::FastForwardDest
            } else if source_is_ancestor_of_dest {
                RefAction::DestAhead
            } else {
                RefAction::Diverged
            }
        }
    }
}

/// Build `git bundle create <path> <positives...> [--not <excludes...>]`.
///
/// `positives` are the refs/shas to include (`--branches`/`--tags`/an explicit sha).
/// `excludes` are shas the receiver already has, making a thin delta bundle. We
/// **never** pass `--all` (which could rope in odd refs); the shape is asserted in
/// tests, and a bundle inherently carries only objects + the named refs — so
/// `config`/hooks/reflogs/remotes/stashes never travel. An exclude that is not an
/// object name is dropped: `--not --reflog` would put them back in.
pub fn bundle_create_args(path: &str, positives: &[&str], excludes: &[String]) -> Vec<String> {
    let mut v = vec!["bundle".to_string(), "create".to_string(), path.to_string()];
    v.extend(positives.iter().map(|s| s.to_string()));
    let excludes: Vec<String> = excludes.iter().filter(|s| is_hex_sha(s)).cloned().collect();
    if !excludes.is_empty() {
        v.push("--not".to_string());
        v.extend(excludes);
    }
    v
}

/// Whether a failed `git bundle create` failed only because there was nothing to
/// send — git's own "Refusing to create empty bundle" refusal — as opposed to a
/// genuine I/O failure (disk full, bad path, permission denied, ...). Load-bearing
/// for #28p D11: only the empty-bundle case may still let ref application proceed,
/// since only then does the dest already hold every object being pointed at. Pure.
fn is_empty_bundle_error(stderr: &str) -> bool {
    stderr.contains("Refusing to create empty bundle")
}

/// The two refspecs that import a bundle's refs into the receiver's isolated
/// `refs/tabtivity/incoming/*` namespace — never touching real `refs/heads`/`refs/tags`.
/// Forced (`+`): the namespace is lockstep's own scratch space, and a leftover ref
/// from an interrupted pass must not fail the fetch as a non-fast-forward.
pub fn incoming_fetch_refspecs() -> [String; 2] {
    [
        format!("+refs/heads/*:{}/heads/*", crate::brand::GIT_REF_INCOMING),
        format!("+refs/tags/*:{}/tags/*", crate::brand::GIT_REF_INCOMING),
    ]
}

/// Parse `git diff --name-status <old> <new>` into per-file [`TrackedChange`]s.
/// Handles rename lines (`R100\told\tnew`) by taking the new path.
pub fn changed_tracked_paths(name_status: &str) -> Vec<TrackedChange> {
    name_status
        .lines()
        .filter_map(|line| {
            let mut cols = line.split('\t');
            let status = cols.next()?.trim();
            if status.is_empty() {
                return None;
            }
            let code = status.chars().next().unwrap_or(' ');
            // Renames/copies carry two paths; the last column is the current path.
            let path = cols.next_back()?.trim();
            if path.is_empty() {
                return None;
            }
            Some(TrackedChange {
                path: path.to_string(),
                deleted: code == 'D',
            })
        })
        .collect()
}

/// The distinct tracked files a set of applied branch moves changed on `dest`,
/// unioned across moves. Each move is `(old_tip, new_tip)`; a `None` old tip is
/// a fresh branch create, whose *whole* tree (`ls-tree -r`) is new. This feeds
/// the "files synced" metric (`net_usage`) so a lockstep transfer is counted
/// like a byte-sync one — without it the metric only ever reflected byte-sync
/// and read 0 after a lockstep seed (e.g. extend-to-remote). Tags are excluded
/// by the caller: their file content is already counted via the branch that
/// carries the commit. Best-effort — a git failure for one move contributes
/// nothing rather than aborting the count.
fn files_changed_by_moves(dest: &Peer, moves: &[(Option<String>, String)]) -> usize {
    let mut paths: HashSet<String> = HashSet::new();
    for (old, new) in moves {
        let out = match old {
            Some(old) => dest.run(&["diff", "--name-only", old, new]),
            None => dest.run(&["ls-tree", "-r", "--name-only", new]),
        };
        if let Ok(o) = out {
            if o.status.success() {
                for line in String::from_utf8_lossy(&o.stdout).lines() {
                    let p = line.trim();
                    if !p.is_empty() {
                        paths.insert(p.to_string());
                    }
                }
            }
        }
    }
    paths.len()
}

/// A timestamped safety-ref name for a to-be-overwritten branch (Phase 2 uses it to
/// back up the losing side before a reset; Phase 1 only names it).
pub fn backup_ref_name(branch_short: &str, now_secs: u64) -> String {
    format!("{}/{now_secs}/{branch_short}", crate::brand::GIT_REF_BACKUP)
}

/// The ref a diverged branch's *peer* tip is parked at on this side (#28p D8), so the
/// user can `git merge`/`rebase` it by hand in a terminal instead of being limited to
/// pick-a-winner. The objects are already local (the bundle brought them), so keeping
/// the ref is free.
pub fn peer_ref_name(branch_short: &str) -> String {
    format!("{}/{branch_short}", crate::brand::GIT_REF_PEER)
}

/// What to do with a branch's `refs/tabtivity/peer/*` ref after classifying it (#28p D8):
/// park the peer tip only while the branch is genuinely diverged and unresolved;
/// otherwise clear a stale one so the ref never outlives the divergence it documents.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PeerRefOp {
    Set,
    Delete,
}

/// See [`PeerRefOp`]. A forced pass (Use-local/Use-remote) *resolves* the divergence,
/// so it clears the peer ref rather than parking one.
pub fn peer_ref_op(action: RefAction, force: bool) -> PeerRefOp {
    match action {
        RefAction::Diverged if !force => PeerRefOp::Set,
        _ => PeerRefOp::Delete,
    }
}

/// Whether applying `action` would write the dest's ref at all — the gate for the
/// linked-worktree block (#23 D1). A create or fast-forward always writes; a divergence
/// or a dest-ahead branch is only written under a forced resolution — otherwise the
/// first is reported and the second is the *other* leg's fast-forward. Pure.
pub fn would_move_ref(action: RefAction, force: bool) -> bool {
    match action {
        RefAction::InSync => false,
        RefAction::CreateOnDest | RefAction::FastForwardDest => true,
        RefAction::DestAhead | RefAction::Diverged => force,
    }
}

/// Undo git's C-style path quoting (`core.quotePath`): a path containing non-ASCII,
/// a quote, or a control char is printed wrapped in `"` with `\`-escapes. Plain paths
/// (including ones with spaces) are printed bare and pass through unchanged.
pub fn unquote_git_path(raw: &str) -> String {
    let inner = match raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        Some(i) => i,
        None => return raw.to_string(),
    };
    let mut out: Vec<u8> = Vec::with_capacity(inner.len());
    let bytes = inner.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'\\' || i + 1 >= bytes.len() {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        let c = bytes[i + 1];
        match c {
            b'n' => {
                out.push(b'\n');
                i += 2;
            }
            b't' => {
                out.push(b'\t');
                i += 2;
            }
            b'r' => {
                out.push(b'\r');
                i += 2;
            }
            b'0'..=b'7' => {
                // Octal escape (\303\251 → the two UTF-8 bytes of "é").
                let end = (i + 4).min(bytes.len());
                match u8::from_str_radix(&inner[i + 1..end], 8) {
                    Ok(b) => {
                        out.push(b);
                        i = end;
                    }
                    Err(_) => {
                        out.push(bytes[i]);
                        i += 1;
                    }
                }
            }
            // `\"`, `\\`, and anything else: the escaped byte stands for itself.
            _ => {
                out.push(c);
                i += 2;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

/// The indented path lists git prints under every message containing `marker`
/// (TAB-indented, ended by the first non-indented line — git's "Please …" footer).
/// A stderr can carry several blocks (tracked and untracked collisions together);
/// all of the matching ones are read. Pure.
fn overwrite_list(stderr: &str, marker: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_list = false;
    for line in stderr.lines() {
        if line.contains(marker) {
            in_list = true;
            continue;
        }
        if !in_list {
            continue;
        }
        // The list is the run of indented lines; anything else ends it.
        let trimmed = line.trim_start_matches(['\t', ' ']);
        if trimmed.len() == line.len() || trimmed.is_empty() {
            in_list = false;
            continue;
        }
        out.push(unquote_git_path(trimmed.trim_end()));
    }
    out
}

/// The paths git names in
/// `error: The following untracked working tree files would be overwritten by merge:`
/// — the real cause of most blocked fast-forwards (#28p D1/D2), and the input to the
/// identical-content retry. The list is TAB-indented and terminated by git's
/// "Please move or remove them…" line. Pure.
pub fn parse_untracked_overwrite_paths(stderr: &str) -> Vec<String> {
    overwrite_list(stderr, "untracked working tree files would be overwritten")
}

/// The paths git names in
/// `error: Your local changes to the following files would be overwritten by merge:`
/// — tracked files that differ from HEAD (staged or not) and that the incoming commit
/// also changes. The same TAB-indented list as the untracked block, ended by "Please
/// commit your changes or stash them…"; git prints both blocks in one stderr when both
/// kinds collide. Pure.
pub fn parse_tracked_overwrite_paths(stderr: &str) -> Vec<String> {
    overwrite_list(
        stderr,
        "local changes to the following files would be overwritten",
    )
}

/// A path's `<mode, blob>` as git lists it in a tree or in the index.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitBlob {
    pub mode: String,
    pub sha: String,
}

/// Parse `git ls-tree -r -z`: NUL-terminated `<mode> SP <type> SP <sha> TAB <path>`.
/// Blobs and gitlinks are kept (a gitlink's mode can never match a file's, so it reads as
/// different, never as absent). Pure.
pub fn parse_ls_tree_blobs(stdout: &[u8]) -> HashMap<String, GitBlob> {
    let mut out = HashMap::new();
    for rec in stdout.split(|&b| b == 0).filter(|r| !r.is_empty()) {
        let rec = String::from_utf8_lossy(rec);
        let Some((meta, path)) = rec.split_once('\t') else {
            continue;
        };
        let cols: Vec<&str> = meta.split(' ').collect();
        if cols.len() != 3 || !matches!(cols[1], "blob" | "commit") {
            continue;
        }
        out.insert(
            path.to_string(),
            GitBlob {
                mode: cols[0].to_string(),
                sha: cols[2].to_string(),
            },
        );
    }
    out
}

/// Parse `git ls-files -s -z`: NUL-terminated `<mode> SP <sha> SP <stage> TAB <path>`.
/// A path in a merge conflict (any stage but 0, or listed twice) maps to `None`: its
/// index content is not one blob, so nothing can be proven about it. Pure.
pub fn parse_ls_files_stage(stdout: &[u8]) -> HashMap<String, Option<GitBlob>> {
    let mut out: HashMap<String, Option<GitBlob>> = HashMap::new();
    for rec in stdout.split(|&b| b == 0).filter(|r| !r.is_empty()) {
        let rec = String::from_utf8_lossy(rec);
        let Some((meta, path)) = rec.split_once('\t') else {
            continue;
        };
        let cols: Vec<&str> = meta.split(' ').collect();
        if cols.len() != 3 {
            continue;
        }
        let entry = (cols[2] == "0").then(|| GitBlob {
            mode: cols[0].to_string(),
            sha: cols[1].to_string(),
        });
        match out.get(path) {
            Some(_) => out.insert(path.to_string(), None),
            None => out.insert(path.to_string(), entry),
        };
    }
    out
}

/// Which of a blocked fast-forward's tracked paths hold nothing the fast-forward
/// would lose (#28r), split by [`classify_tracked_dirt`].
#[derive(Debug, Default, PartialEq, Eq)]
pub struct DirtVerdict {
    /// Provably identical to the incoming commit (and nothing staged is at risk).
    pub identical: Vec<String>,
    /// Anything else, including everything that could not be proven.
    pub differing: Vec<String>,
    /// The identical paths whose index entry is not yet the incoming blob: staging
    /// them is what lets git's two-way merge accept the path.
    pub to_stage: Vec<String>,
}

/// The identity predicate behind absorbing tracked dirt losslessly. A path is
/// **identical** only when all of these are proven:
///
/// * the working file is the incoming commit's blob (`worktree` holds its
///   `hash-object` name), or it is deleted (`deleted`) and the incoming commit does
///   not carry it either;
/// * the index holds nothing that would be lost: its entry is HEAD's or the incoming
///   commit's (mode and blob), never a third staged version, a conflict or a staged
///   deletion of a path the target keeps.
///
/// Everything else — an unreadable hash, a gitlink, a missing fact — is *differing*:
/// the safe direction, as in `reset_collisions`. The file mode is checked on the
/// index after staging ([`stage_identical`]), where git has computed it. Pure.
pub fn classify_tracked_dirt(
    paths: &[String],
    target: &HashMap<String, GitBlob>,
    head: &HashMap<String, GitBlob>,
    index: &HashMap<String, Option<GitBlob>>,
    deleted: &HashSet<String>,
    worktree: &HashMap<String, String>,
) -> DirtVerdict {
    let mut verdict = DirtVerdict::default();
    for p in paths {
        let staged = match index.get(p) {
            Some(None) => {
                verdict.differing.push(p.clone());
                continue;
            }
            Some(Some(b)) => Some(b),
            None => None,
        };
        let (want, have) = (target.get(p), head.get(p));
        let index_ok = staged == have || staged == want;
        let worktree_ok = match want {
            Some(t) => {
                t.mode != "160000"
                    && !deleted.contains(p)
                    && worktree.get(p).is_some_and(|h| *h == t.sha)
            }
            None => deleted.contains(p),
        };
        if index_ok && worktree_ok {
            if want.is_some() && staged != want {
                verdict.to_stage.push(p.clone());
            }
            verdict.identical.push(p.clone());
        } else {
            verdict.differing.push(p.clone());
        }
    }
    verdict
}

/// The `Desynchronized` detail for a fast-forward blocked by tracked edits that differ
/// from the incoming commit: names only those, never the identical ones the pass
/// would have absorbed. Pure.
pub fn blocked_detail_tracked(branch: &str, differing: &[String]) -> String {
    format!(
        "'{branch}' can't fast-forward: {} tracked file(s) on the peer have uncommitted changes that differ from the incoming commit{}",
        differing.len(),
        name_list(differing, 3, ": "),
    )
}

/// The `Desynchronized` detail for a fast-forward git refused to perform (#28p D2).
/// The old message always read "A peer has uncommitted changes" — but the cause is
/// usually *untracked* collisions, and the stderr naming the files was thrown away,
/// sending users hunting for uncommitted changes that do not exist. Pure.
pub fn blocked_detail(branch: &str, stderr: &str) -> String {
    let untracked = parse_untracked_overwrite_paths(stderr);
    if !untracked.is_empty() {
        let shown: Vec<&str> = untracked.iter().take(3).map(String::as_str).collect();
        let more = untracked.len() - shown.len();
        let extra = if more > 0 {
            format!(" (+{more} more)")
        } else {
            String::new()
        };
        return format!(
            "'{branch}' can't fast-forward: untracked file(s) on the peer differ from the incoming commit: {}{extra}",
            shown.join(", ")
        );
    }
    let first = stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("the peer has uncommitted changes");
    format!("'{branch}' can't fast-forward: {first}")
}

/// Run `git <args>` on `peer` and turn a non-zero exit into an error naming `what`
/// and git's first stderr line. For the writes lockstep must not assume landed — a
/// silently failed fetch or reset used to read as success and be recomputed into a
/// misleading "Diverged".
fn run_checked(peer: &Peer, args: &[&str], what: &str) -> Result<Output, String> {
    let out = peer.run(args).map_err(|e| format!("{what} failed: {e}"))?;
    if out.status.success() {
        return Ok(out);
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    let first = stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("git exited without a message");
    Err(format!("{what} failed: {first}"))
}

// ── Batched probe (#28p D5) ─────────────────────────────────────────────────

/// A POSIX `sh` fragment that leaves `g` empty only when neither the current folder
/// nor any folder above it (the physical path, `pwd -P`, as git walks it) holds a
/// `.git` entry — a dir, a pointer file, a link, even a dangling one. git looks for a
/// repo upward, so a folder inside a repo it refuses fails exactly like one holding
/// it. Fails toward `g=1`: a `pwd` that cannot answer is an entry not ruled out. No
/// `!` and no single quote, so [`no_git_entry_command`] can hand it to `sh -c '…'`
/// from any login shell (csh expands `!` even inside single quotes).
macro_rules! git_entry_up_sh {
    () => {
        "g=1; d=$(pwd -P) && case $d in /*) g=; while :; do \
if [ -e \"$d/.git\" ] || [ -L \"$d/.git\" ]; then g=1; break; fi; \
if [ -z \"$d\" ]; then break; fi; d=${d%/*}; done;; esac"
    };
}

/// One `sh` script emitting every field [`probe`] needs, as `\x1e`-separated sections
/// — replacing **7 SSH round trips with 1**. Sections, in order: the literal `repo`
/// marker, `symbolic-ref HEAD`, `rev-parse HEAD`, branches, tags, `status --porcelain`,
/// HEAD's subject, `worktree list --porcelain`. A non-repo emits the single token
/// `norepo`.
///
/// The worktree section is the whole of the #23 D1 fix and costs nothing extra here:
/// `symbolic-ref HEAD` answers only for the **main** worktree, so without it a branch
/// checked out in a *linked* worktree is invisible and every ref move for it takes the
/// `update-ref` arm, which does not refuse.
///
/// Contains no interpolation: it is a constant, so there is nothing here to inject
/// into (the only variable — the project's remote path — is `shell_quote`d by
/// [`ssh_exec::run_remote_script`], which `cd`s to it).
/// The batched host probe. Its **output** is its answer; its **exit status** means only
/// "the probe ran" — hence the trailing `|| true`, which must stay on whatever command
/// ends up last. An unborn repo makes `git log HEAD` exit 128, and letting that escape
/// would make a legitimately-empty side indistinguishable from a probe that could not run
/// at all — the one confusion that must never happen here, since "could not run" is what
/// withholds a `reset --hard`.
///
/// Every `rev-parse` inside must likewise report an unborn HEAD by *printing nothing*
/// (`--verify --quiet`), not by exiting non-zero: a bare `git rev-parse HEAD` prints the
/// literal `HEAD` to stdout and fails only in its status, which this script discards.
///
/// "No repo here" needs an explicit no: `rev-parse`'s not-a-repo exit (128) **and** no
/// `.git` entry in the folder or any folder above it (`git_entry_up_sh!`). git also
/// exits 128 for a real repo it refuses (another owner's — `safe.directory`) or cannot
/// read (a damaged `.git`) — the folder's own, or an enclosing one it found walking up —
/// and its message for that may be localized; read as empty, pairing would `git init` +
/// `reset --hard` over it. Every other outcome (a `.git` it refused, no `git` on the
/// host's PATH) prints [`PROBE_UNREADABLE`], a `probe_error`.
const PROBE_SCRIPT: &str = concat!("\
git rev-parse --is-inside-work-tree >/dev/null 2>&1; r=$?; ", git_entry_up_sh!(), "; \
if [ \"$r\" -eq 0 ]; then \
printf 'repo\\036'; \
git symbolic-ref --quiet --short HEAD 2>/dev/null; printf '\\036'; \
git rev-parse --verify --quiet HEAD 2>/dev/null; printf '\\036'; \
git for-each-ref --format='%(objectname) %(refname:short)' refs/heads 2>/dev/null; printf '\\036'; \
git for-each-ref --format='%(objectname) %(refname:short)' refs/tags 2>/dev/null; printf '\\036'; \
git status --porcelain --untracked-files=no 2>/dev/null; printf '\\036'; \
git log -1 --format=%s HEAD 2>/dev/null; printf '\\036'; \
git worktree list --porcelain 2>/dev/null || true; \
elif [ \"$r\" -eq 128 ] && [ -z \"$g\" ]; then printf 'norepo'; \
else printf 'unreadable'; fi");

/// What [`PROBE_SCRIPT`] prints when the folder holds a `.git` git would not read, or
/// git did not run at all: never an empty side.
const PROBE_UNREADABLE: &str = "unreadable";

/// Parse [`PROBE_SCRIPT`]'s output into a snapshot. `None` means the output was not
/// recognizable (a host with no POSIX `sh`, or a link that died mid-script), which
/// makes the caller fall back to the per-command probe. Pure.
pub fn parse_probe_block(stdout: &str) -> Option<PeerSnapshot> {
    if stdout.trim_start().starts_with("norepo") {
        return Some(PeerSnapshot::default());
    }
    if stdout.trim_start().starts_with(PROBE_UNREADABLE) {
        return Some(probe_error_snapshot());
    }
    let rest = stdout.trim_start().strip_prefix("repo")?.strip_prefix(RS)?;
    let parts: Vec<&str> = rest.split(RS).collect();
    // Tolerate a truncated tail (an older git printing nothing for a section still
    // emits its separator; a missing trailing section is not fatal).
    if parts.len() < 5 {
        return None;
    }
    Some(PeerSnapshot {
        is_repo: true,
        head: Some(parse_head(parts[0], parts[1])),
        branches: parse_refs(parts[2]),
        tags: parse_refs(parts[3]),
        dirty_tracked: is_dirty_tracked(parts[4]),
        probe_error: false,
        head_subject: parts
            .get(5)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        // Absent on a git too old to list worktrees → an empty set, i.e. "nothing
        // linked", which is the pre-#23 reading and never a false *block*.
        checked_out: parts
            .get(6)
            .map(|s| checked_out_branches(s))
            .unwrap_or_default(),
    })
}

/// The branches a peer has checked out in a **linked** worktree — i.e. everything
/// in `checked_out` that is not the main worktree's own HEAD (#23 D1).
///
/// This is the set no ref move may touch. The main worktree's branch is excluded
/// because it is already handled, and handled *correctly*: it takes the
/// `merge --ff-only` / `reset --hard` arm, which moves the working tree with the
/// ref and refuses on a dirty tree. It is every *other* checkout that fell
/// through to bare `update-ref`, which moves the ref and leaves the tree behind.
/// Pure.
pub fn linked_checkout_branches(snap: &PeerSnapshot) -> std::collections::HashSet<&str> {
    let head = match &snap.head {
        Some(HeadRef::Branch { name, .. }) => Some(name.as_str()),
        _ => None,
    };
    snap.checked_out
        .iter()
        .map(String::as_str)
        .filter(|b| head != Some(*b))
        .collect()
}

/// The branches checked out across a peer's worktrees, from `git worktree list
/// --porcelain`. Reuses `services::git_worktrees`' parser so the two readings of the same
/// output cannot drift. Pure.
pub fn checked_out_branches(porcelain: &str) -> Vec<String> {
    crate::services::git_worktrees::parse_worktree_porcelain(porcelain)
        .into_iter()
        .filter(|w| !w.branch.is_empty())
        .map(|w| w.branch)
        .collect()
}

/// Whether a string is a plain hex object name — the guard in front of every sha a host
/// printed, before it is an argument of local git or part of [`ancestry_script`].
fn is_hex_sha(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// One script running every branch's two `merge-base --is-ancestor` checks (#28p D5),
/// collapsing `2·N` round trips into 1. Emits one `01`/`10`/`00`/`11` line per pair, in
/// order: `<dest is ancestor of source><source is ancestor of dest>`. Callers must pass
/// hex shas only ([`is_hex_sha`]); nothing else is ever interpolated. Pure.
pub fn ancestry_script(pairs: &[(String, String)]) -> String {
    let mut s = String::new();
    for (dst, src) in pairs {
        s.push_str(&format!(
            "if git merge-base --is-ancestor {dst} {src} 2>/dev/null; then printf 1; else printf 0; fi; \
             if git merge-base --is-ancestor {src} {dst} 2>/dev/null; then printf '1\\n'; else printf '0\\n'; fi; "
        ));
    }
    s
}

/// Parse [`ancestry_script`]'s output into `(dest_is_ancestor_of_source,
/// source_is_ancestor_of_dest)` per pair. `None` when the line count doesn't match the
/// pairs asked about — the caller then falls back to per-branch checks rather than
/// trusting a misaligned answer (a wrong bit here would misclassify a divergence). Pure.
pub fn parse_ancestry_block(stdout: &str, expected: usize) -> Option<Vec<(bool, bool)>> {
    let v: Vec<(bool, bool)> = stdout
        .lines()
        .map(str::trim)
        .filter(|l| l.len() == 2 && l.chars().all(|c| c == '0' || c == '1'))
        .map(|l| (l.starts_with('1'), l.ends_with('1')))
        .collect();
    (v.len() == expected).then_some(v)
}

/// A compact signature of everything about a peer that can make a pass necessary: its
/// refs, its HEAD, and whether its tracked tree is dirty (a dirty→clean transition can
/// unblock a fast-forward, so it must not be invisible). Pure.
pub fn refs_signature(snap: &PeerSnapshot) -> String {
    if !snap.is_repo {
        return String::new();
    }
    let mut refs: Vec<String> = snap
        .branches
        .iter()
        .map(|r| format!("h{}={}", r.name, r.sha))
        .chain(snap.tags.iter().map(|r| format!("t{}={}", r.name, r.sha)))
        .collect();
    refs.sort();
    format!(
        "{}|{}|{}",
        refs.join(";"),
        match &snap.head {
            Some(HeadRef::Branch { name, sha }) => format!("b:{name}:{sha}"),
            Some(HeadRef::Detached { sha }) => format!("d:{sha}"),
            _ => "u".to_string(),
        },
        snap.dirty_tracked as u8
    )
}

/// The two peers' refs all match, but their HEADs point somewhere different — same
/// history, different working state. Lockstep's promise is that both sides sit on the
/// *same* commit, so this is not green. Pure; `None` means "in step".
///
/// `reconcile_with` otherwise compares only **refs**, and refs are identical in exactly
/// the situations this catches:
///   * a coordinated checkout that only half-landed — the peer's guarded checkout was
///     refused because its tree was dirty (case 19) — and the user then clears the dirt
///     and hits Retry. No ref moved, so nothing looked wrong, and the peer was left on
///     the old branch under a green pill.
///   * any peer HEAD move the event-driven detection missed.
///
/// Deliberately *reports* rather than auto-checking-out: with no observed move there is
/// no principled way to say which side should follow the other, and lockstep never
/// rewrites a worktree it wasn't asked to. The Checkout action is one click away.
pub fn head_mismatch(local: &PeerSnapshot, remote: &PeerSnapshot) -> Option<String> {
    let describe = |h: &HeadRef| match h {
        HeadRef::Branch { name, .. } => format!("'{name}'"),
        HeadRef::Detached { sha } => {
            format!("detached at {}", sha.chars().take(8).collect::<String>())
        }
        HeadRef::Unborn => "an unborn branch".to_string(),
    };
    match (&local.head, &remote.head) {
        (Some(l), Some(r)) if l != r => Some(format!(
            "Out of step: the mirror is on {}, the host is on {}",
            describe(l),
            describe(r)
        )),
        _ => None,
    }
}

/// Whether a side is **seeded**: a repo whose HEAD is *born* — some commit is actually
/// checked out. A bare `git init` is a repo but is NOT seeded: nothing has ever been
/// written to its working tree.
///
/// This, not [`PeerSnapshot::is_repo`], is what initial pairing keys on, because
/// `git init` is pairing's own *first step*. A seed that dies after it (a link that
/// drops mid-bundle) leaves a dest that is a repo, holds no commit, and has an empty
/// working tree. Under an `is_repo` gate that state is unrepairable: "exactly one side
/// is a repo" never fires again, and the steady-state path only ever moves refs
/// (`update-ref`) — it never positions HEAD or checks anything out, since that is
/// [`init_pairing`]'s exclusive job. Refs and objects land, the tree stays empty, and
/// the pill reports an eternal head mismatch against a branch nobody has. Keying on
/// "has a commit checked out" makes a half-seeded side simply *unpaired*, so the next
/// pass finishes what the dropped one started. Pure.
pub fn is_seeded(snap: &PeerSnapshot) -> bool {
    snap.is_repo
        && matches!(
            snap.head,
            Some(HeadRef::Branch { .. }) | Some(HeadRef::Detached { .. })
        )
}

/// What a pass should do with the two sides — the gate `reconcile` runs on. Pure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PairPlan {
    /// Both sides seeded → the ordinary bidirectional transfer.
    Sync,
    /// Exactly one side seeded → initialize the other from it. `source_is_local` names
    /// the authority; the *other* side is the one `git init` + `reset --hard` touches.
    Pair { source_is_local: bool },
    /// Neither side holds a commit → there is nothing to move in either direction.
    Nothing,
}

/// Decide the pass from the two snapshots. Pure.
pub fn pair_plan(local: &PeerSnapshot, remote: &PeerSnapshot) -> PairPlan {
    match (is_seeded(local), is_seeded(remote)) {
        (true, true) => PairPlan::Sync,
        (true, false) => PairPlan::Pair {
            source_is_local: true,
        },
        (false, true) => PairPlan::Pair {
            source_is_local: false,
        },
        (false, false) => PairPlan::Nothing,
    }
}

/// Whether a pass may be skipped entirely (#28p D5). Deliberately narrow: only a
/// **green** project whose two ref signatures are both unchanged early-outs. Any
/// non-green state re-runs in full, so a manual Retry after the user clears a blocker
/// (deleting an untracked collision moves no ref) is never answered from cache. Pure.
///
/// `both_seeded` — not "both are repos": a half-seeded side must never be able to
/// early-out of the pass that would repair it.
pub fn can_early_out(
    prior: &GitPeerState,
    local_sig: &str,
    remote_sig: &str,
    both_seeded: bool,
    forced: bool,
) -> bool {
    !forced
        && both_seeded
        && prior.status == SyncStatus::Synchronized
        && prior.local_sig.as_deref() == Some(local_sig)
        && prior.remote_sig.as_deref() == Some(remote_sig)
}

// ── Pairing-collision detection (#28p D3) ───────────────────────────────────

/// A file's identity on one side: its size, plus a git blob sha when one could be
/// computed. `hash: None` means "not proven equal to anything" — treated as a
/// difference, because pairing's `reset --hard` is destructive and unproven-equal is
/// not a safe basis for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fingerprint {
    pub size: u64,
    pub hash: Option<String>,
}

/// Parse `git ls-tree -r -l -z HEAD`: NUL-terminated records of
/// `<mode> SP blob SP <sha> SP<pad> <size> TAB <path>`. `-z` is what makes this
/// unambiguous — an unquoted path may contain anything but NUL. Pure.
pub fn parse_ls_tree_long(stdout: &[u8]) -> HashMap<String, Fingerprint> {
    let mut out = HashMap::new();
    for rec in stdout.split(|&b| b == 0) {
        if rec.is_empty() {
            continue;
        }
        let rec = String::from_utf8_lossy(rec);
        let Some((meta, path)) = rec.split_once('\t') else {
            continue;
        };
        let cols: Vec<&str> = meta.split_whitespace().collect();
        // <mode> <type> <sha> <size>; skip submodules/trees (only blobs have bytes).
        if cols.len() != 4 || cols[1] != "blob" {
            continue;
        }
        let Ok(size) = cols[3].parse::<u64>() else {
            continue;
        };
        out.insert(
            path.replace('\\', "/"),
            Fingerprint {
                size,
                hash: Some(cols[2].to_string()),
            },
        );
    }
    out
}

/// The paths that make an initial pairing unsafe: present on **both** sides and not
/// provably identical (#28p D3). Only these are at risk — `reset --hard` would destroy
/// them with no backup — so a non-empty result must refuse the pairing rather than
/// proceed. Everything else (dest-only files, and byte-identical collisions, which is
/// the *expected* case when file-sync already mirrored the tree) pairs cleanly.
///
/// Conservative by construction: an equal size with an unknown hash counts as a
/// difference. Refusing a pairing costs a click; guessing wrong costs the user's files.
/// Pure.
pub fn pairing_collisions(
    source: &HashMap<String, Fingerprint>,
    dest: &HashMap<String, Fingerprint>,
) -> Vec<String> {
    let mut out: Vec<String> = source
        .iter()
        .filter_map(|(path, s)| {
            let d = dest.get(path)?;
            if s.size != d.size {
                return Some(path.clone());
            }
            match (&s.hash, &d.hash) {
                (Some(a), Some(b)) if a == b => None,
                _ => Some(path.clone()),
            }
        })
        .collect();
    out.sort();
    out
}

// ── Backup refs (#28p D6) ───────────────────────────────────────────────────

/// One `refs/tabtivity/backup/<ts>/<branch>` safety ref, as listed for the Backups UI.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRef {
    /// `"local"` or `"remote"` — which peer holds it.
    pub peer: String,
    pub refname: String,
    pub ts: u64,
    pub branch: String,
    pub sha: String,
    pub subject: String,
}

/// Inverse of [`backup_ref_name`]. Pure.
pub fn parse_backup_ref_name(refname: &str) -> Option<(u64, String)> {
    let rest = refname.strip_prefix(crate::brand::GIT_REF_BACKUP)?.strip_prefix('/')?;
    let (ts, branch) = rest.split_once('/')?;
    if branch.is_empty() {
        return None;
    }
    Some((ts.parse().ok()?, branch.to_string()))
}

/// Parse `for-each-ref --format='%(objectname)%09%(refname)%09%(contents:subject)'`
/// over `refs/tabtivity/backup`. Pure.
pub fn parse_backup_refs(peer: &str, stdout: &str) -> Vec<BackupRef> {
    let mut out: Vec<BackupRef> = stdout
        .lines()
        .filter_map(|line| {
            let mut cols = line.split('\t');
            let sha = cols.next()?.trim();
            let refname = cols.next()?.trim();
            let subject = cols.next().unwrap_or("").trim();
            let (ts, branch) = parse_backup_ref_name(refname)?;
            (!sha.is_empty()).then(|| BackupRef {
                peer: peer.to_string(),
                refname: refname.to_string(),
                ts,
                branch,
                sha: sha.to_string(),
                subject: subject.to_string(),
            })
        })
        .collect();
    out.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.branch.cmp(&b.branch)));
    out
}

/// Which backup refs to drop: everything that is neither among the newest `keep_n` nor
/// younger than `max_age_secs` (#28p D6 — they pin objects forever otherwise). The
/// newest ref is **never** pruned, whatever the policy says: the most recent safety net
/// is the one a user is most likely to still need. Pure.
pub fn select_prunable(
    refs: &[BackupRef],
    now: u64,
    keep_n: usize,
    max_age_secs: u64,
) -> Vec<String> {
    let mut sorted: Vec<&BackupRef> = refs.iter().collect();
    sorted.sort_by_key(|r| std::cmp::Reverse(r.ts));
    sorted
        .iter()
        .enumerate()
        .filter(|(i, r)| *i > 0 && *i >= keep_n && now.saturating_sub(r.ts) > max_age_secs)
        .map(|(_, r)| r.refname.clone())
        .collect()
}

/// The `origin` URL a freshly-paired dest should inherit from the source (#28p D7):
/// the mirror is `git init`ed from a bundle, and bundles carry no `config`/remotes, so
/// `git push` from a local agent tab used to just fail. Only the **URL** propagates —
/// never credentials, never other config keys — and never over a dest that already has
/// its own origin. Pure.
pub fn should_propagate_origin(source: Option<&str>, dest: Option<&str>) -> Option<String> {
    let src = source.map(str::trim).filter(|s| !s.is_empty())?;
    match dest.map(str::trim).filter(|s| !s.is_empty()) {
        Some(_) => None,
        None => Some(src.to_string()),
    }
}

use crate::clock::now_secs;

// ── State persistence ───────────────────────────────────────────────────────

/// `<state_dir>/remote-projects/<id>/git_peer.json` (sibling of `sync.json`).
pub fn state_path(project_id: &str) -> PathBuf {
    state_path_in(&crate::storage::state_dir(), project_id)
}

/// [`state_path`] under an explicit state dir — see `local_loss::log_path_in`.
pub fn state_path_in(state_dir: &Path, project_id: &str) -> PathBuf {
    crate::storage::remote_project_dir_in(state_dir, project_id).join("git_peer.json")
}

/// Load a project's persisted lockstep state (default/disabled if absent).
pub fn load_state(project_id: &str) -> GitPeerState {
    crate::storage::read_json::<GitPeerState>(&state_path(project_id)).unwrap_or_default().honest()
}

/// Persist a project's lockstep state. A file that does not parse (corrupt, or a
/// newer build's) is left as it is: [`load_state`] read it as the default, so
/// the state saved over it would drop the user's `enabled` and
/// `local_authoritative` choices.
pub fn save_state(project_id: &str, state: &GitPeerState) -> Result<(), String> {
    save_state_at(&state_path(project_id), state)
}

fn save_state_at(path: &Path, state: &GitPeerState) -> Result<(), String> {
    crate::storage::patch_private_json(path, GitPeerState::default(), |stored| {
        *stored = state.clone();
        // A build from before `NeverSynced` could not read the file back, and would
        // run on as if lockstep were off.
        if stored.status == SyncStatus::NeverSynced {
            stored.status = SyncStatus::Synchronized;
        }
        Ok(())
    })
}

// ── Probing ─────────────────────────────────────────────────────────────────

/// Read a peer's git state (HEAD, branches, tags, tracked-dirty). A non-repo or any
/// probe failure yields `is_repo == false` so the caller degrades gracefully.
///
/// A **remote** peer is probed with one batched script ([`PROBE_SCRIPT`]) instead of
/// six SSH round trips (#28p D5); anything the script's output can't answer for falls
/// back to the per-command path below, so a host without a POSIX `sh` still works.
pub fn probe(peer: &Peer) -> PeerSnapshot {
    if let Peer::Remote(spec) = peer {
        // Bounded like every per-command host read: a stalled master answers
        // `probe_error` (which withholds every destructive move) instead of
        // holding the lockstep pass.
        let script = hardened_remote_script(PROBE_SCRIPT);
        match ssh_exec::run_remote_script_within(spec, &script, crate::services::git_bounded::READ_TIMEOUT) {
            Ok(out) => match classify_batched_probe(
                out.status.code(),
                &String::from_utf8_lossy(&out.stdout),
            ) {
                BatchedProbe::Answer(snap) => return snap,
                BatchedProbe::Error => return probe_error_snapshot(),
                // Unrecognizable output → fall through to the per-command probe, which
                // classifies `probe_error` itself.
                BatchedProbe::Fallback => {}
            },
            Err(_) => return probe_error_snapshot(),
        }
    }
    probe_per_command(peer)
}

/// A peer that could not be read: never an empty side (#28p D3.4, #10).
fn probe_error_snapshot() -> PeerSnapshot {
    PeerSnapshot {
        probe_error: true,
        ..Default::default()
    }
}

/// What the batched remote probe's outcome means (#10).
#[derive(Debug)]
enum BatchedProbe {
    Answer(PeerSnapshot),
    /// The link failed: no reading at all, and no point re-dialling it.
    Error,
    /// Something else went wrong: ask again, one command at a time.
    Fallback,
}

/// Classify [`PROBE_SCRIPT`]'s run by its exit status and output. The script always
/// exits 0 once it ran (`|| true`, `printf` last), so only a 0 exit carries its answer;
/// ssh's own exit 255 (link refused or dropped — output possibly truncated mid-section)
/// or death by a signal is a [`BatchedProbe::Error`], never "an empty host". Any other
/// exit (a failed `cd`, a shell that could not run the script) falls back to the
/// per-command probe, which classifies the exact cause. Pure.
fn classify_batched_probe(code: Option<i32>, stdout: &str) -> BatchedProbe {
    match code {
        Some(0) => parse_probe_block(stdout).map_or(BatchedProbe::Fallback, BatchedProbe::Answer),
        Some(SSH_FAILED) | None => BatchedProbe::Error,
        Some(_) => BatchedProbe::Fallback,
    }
}

/// ssh's own exit status for a failure of ssh itself (connect, auth, a dropped link),
/// as opposed to the remote command's status, which it passes through.
const SSH_FAILED: i32 = 255;

/// Whether a `rev-parse --is-inside-work-tree` that did **not** succeed means the peer
/// could not be read (`true`) rather than that there is cleanly no repo (#10). `exit` is
/// `None` when it could not be spawned, `Some(None)` when killed by a signal.
/// `git_entry` is asked only for a 128: whether the folder holds a `.git` entry.
///
/// "Empty" needs an explicit answer: git's not-a-repo exit (128) over a folder with no
/// `.git`, or — remote only, where it runs as `cd <path> && git …` — a failed `cd` (exit
/// 1 in bash, 2 in dash), the missing dir pairing may create. git exits 128 too for a
/// repo it refuses (another owner's, `safe.directory`) or cannot read (a damaged
/// `.git`), in a message that may be localized — so a `.git` beside a 128 is an error.
/// ssh's 255 and every other status (a missing `git`'s 127, a signal) is a probe error:
/// reading it as empty would let pairing `reset --hard` over a real repo. A missing local
/// dir is never an error — there is no repo there to destroy. Pure but for `git_entry`.
fn failed_repo_check_is_probe_error(
    remote: bool,
    local_dir_exists: bool,
    exit: Option<Option<i32>>,
    git_entry: impl FnOnce() -> bool,
) -> bool {
    if !remote && !local_dir_exists {
        return false;
    }
    match exit {
        None | Some(None) => true,
        Some(Some(128)) => git_entry(),
        Some(Some(1 | 2)) => !remote,
        Some(Some(_)) => true,
    }
}

/// Whether `peer`'s folder, or any folder above it, holds a `.git` entry — a dir, a
/// pointer file, a link (even a dangling one). git looks for a repo upward, so a
/// folder inside a repo it refuses answers 128 just like one holding it. Fails toward
/// `true`: an entry we could not rule out is one pairing must not overwrite.
fn git_entry_present(peer: &Peer) -> bool {
    match peer {
        Peer::Local(dir) => local_git_entry_up(dir),
        Peer::Remote(spec) => {
            if crate::services::ssh_common::validate_arg("remote path", &spec.remote_path).is_err() {
                return true;
            }
            ssh_exec::run_remote_shell(spec, &no_git_entry_command(&spec.remote_path))
                .map_or(true, |o| !o.status.success())
        }
    }
}

/// The local half of [`git_entry_present`]: the folder's physical path (as git walks
/// it) and every folder above it, checked for a `.git` entry. A path that cannot be
/// resolved, or an entry whose lookup fails other than "not found", counts as one.
fn local_git_entry_up(dir: &Path) -> bool {
    let Ok(real) = std::fs::canonicalize(dir) else {
        return true;
    };
    real.ancestors().any(|folder| match std::fs::symlink_metadata(folder.join(".git")) {
        Ok(_) => true,
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    })
}

/// The remote command that exits 0 only when neither `remote_path` nor any folder
/// above it holds a `.git` entry. The walk (`git_entry_up_sh!`) runs in `sh -c`, and
/// the line around it is a plain `cd` and `&&` (no `{ }`), so a host whose login shell
/// could not run [`PROBE_SCRIPT`] — the reason the per-command probe runs at all —
/// runs it too; a host without `sh` fails it, which reads as an entry.
fn no_git_entry_command(remote_path: &str) -> String {
    format!(
        "cd {} && sh -c '{}; [ -z \"$g\" ]'",
        ssh_exec::shell_quote(remote_path),
        git_entry_up_sh!()
    )
}

/// The original one-command-per-field probe. Still the path for the local mirror (six
/// local `git` spawns cost nothing) and the fallback for a remote host whose shell
/// couldn't run the batched script.
fn probe_per_command(peer: &Peer) -> PeerSnapshot {
    let res = peer.run(&["rev-parse", "--is-inside-work-tree"]);
    let is_repo = res.as_ref().map(|o| o.status.success()).unwrap_or(false);
    if !is_repo {
        // Distinguish a clean "not a repo" (git ran, said no — a legitimately empty
        // side we may safely initialize) from a probe that could not run at all. An
        // execution failure over an existing tree must NOT read as "empty" — that
        // would let a `reset --hard` wipe a real repo on a transient git hiccup. A
        // dropped ssh link is an `Ok` with exit 255, so the exit status decides.
        let (remote, local_dir_exists) = match peer {
            Peer::Local(dir) => (false, dir.exists()),
            Peer::Remote(_) => (true, true),
        };
        let exit = res.as_ref().ok().map(|o| o.status.code());
        return PeerSnapshot {
            probe_error: failed_repo_check_is_probe_error(remote, local_dir_exists, exit, || {
                git_entry_present(peer)
            }),
            ..Default::default()
        };
    }

    let symbolic = peer
        .run(&["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    // `--verify --quiet` so an unborn HEAD yields *empty stdout* rather than the
    // literal `HEAD` that a bare `rev-parse HEAD` prints — the two probes must agree
    // on what unborn looks like, whichever one a peer happens to take.
    let rev = peer
        .stdout(&["rev-parse", "--verify", "--quiet", "HEAD"])
        .map(|out| String::from_utf8_lossy(&out).to_string())
        .unwrap_or_default();
    let head = Some(parse_head(&symbolic, &rev));

    // These three must answer: a failed one (a link that dropped mid-probe) would
    // read as "no branches" / "clean tree", and a tree read as clean is one a
    // `reset --hard` may overwrite. Unlike `symbolic-ref` / `rev-parse --verify`
    // (which fail on a detached / unborn HEAD), they succeed in every repo.
    let answered =
        |args: &[&str]| -> Option<String> { peer.stdout(args).map(|out| String::from_utf8_lossy(&out).into_owned()) };
    let (Some(heads), Some(tag_refs), Some(status)) = (
        answered(&[
            "for-each-ref",
            "--format=%(objectname) %(refname:short)",
            "refs/heads",
        ]),
        answered(&[
            "for-each-ref",
            "--format=%(objectname) %(refname:short)",
            "refs/tags",
        ]),
        // Only the tracked-dirty bit is read (`is_dirty_tracked`): git need not
        // scan the untracked tree for it.
        answered(&["status", "--porcelain", "--untracked-files=no"]),
    ) else {
        return probe_error_snapshot();
    };
    let branches = parse_refs(&heads);
    let tags = parse_refs(&tag_refs);
    let dirty_tracked = is_dirty_tracked(&status);
    let head_subject = peer.answer(&["log", "-1", "--format=%s", "HEAD"]);
    // #23 D1: the branches checked out in LINKED worktrees, which `symbolic-ref`
    // above cannot see. The batched probe asks for the same thing in its own
    // section; both must, or a peer that fell back to per-command probing would
    // silently lose the protection.
    let checked_out = peer
        .stdout(&["worktree", "list", "--porcelain"])
        .map(|out| checked_out_branches(&String::from_utf8_lossy(&out)))
        .unwrap_or_default();

    PeerSnapshot {
        is_repo: true,
        head,
        branches,
        tags,
        dirty_tracked,
        probe_error: false,
        head_subject,
        checked_out,
    }
}

/// The mirror's git-tracked path set (`git ls-files -z`), normalized to `/` separators.
///
/// **The load-bearing boundary of #28p D1.** `sync_auto` subtracts this from its
/// candidate set whenever lockstep is on, which is what makes the two transports stop
/// racing: lockstep owns every tracked file (it delivers them as commits), byte-sync
/// owns everything else. Without it, a file lockstep was about to deliver as a commit
/// could first be shipped as loose bytes, land on the peer *untracked*, and then block
/// the very fast-forward that would have delivered it properly.
///
/// NUL-delimited so paths with spaces/quotes survive verbatim (no `core.quotePath`
/// escaping). `.git` is never listed by `ls-files`; a gitignored `.tabtivity` won't be
/// either — both stay out of byte-sync, as elsewhere. `Err` when git could not
/// answer: an empty set there used to read as "lockstep owns nothing", which let
/// byte-sync write the very files lockstep owns, so a caller with lockstep on defers
/// instead (`sync_auto::drop_tracked`). `Ok` of an empty set is a real answer (an
/// unborn repo).
pub fn tracked_paths(project_id: &str) -> Result<HashSet<String>, String> {
    let local = Peer::Local(mirror_dir(project_id));
    let out = run_checked(&local, &["ls-files", "-z"], "listing the git-tracked files")?.stdout;
    Ok(nul_paths(&out).collect())
}

/// Whether lockstep is on for the project, and the tracked set it then owns
/// ([`tracked_paths`]; empty with lockstep off, where byte-sync owns every
/// file). The ownership question every byte-sync candidate list asks. Runs git
/// when lockstep is on: call it off the runtime thread.
pub fn lockstep_tracked(project_id: &str) -> (bool, Result<HashSet<String>, String>) {
    if load_state(project_id).enabled {
        (true, tracked_paths(project_id))
    } else {
        (false, Ok(HashSet::new()))
    }
}

/// Every non-gitignored file in the mirror — tracked AND untracked — as git sees
/// it (`ls-files -co --exclude-standard`), or `None` when the mirror is not a
/// repo (or git failed). Backs `sync_status`'s new-local-file pass: for a
/// git-backed mirror, .gitignore is the honest noise filter — the caches, venvs
/// and result trees a raw walk would report as thousands of "new" files are
/// exactly what the user chose not to version. `None` (unlike `tracked_paths`'
/// empty set) is a distinct answer on purpose: it tells the caller to fall back
/// to a raw mirror walk rather than to conclude the mirror is empty.
pub fn non_ignored_paths(project_id: &str) -> Option<HashSet<String>> {
    let local = Peer::Local(mirror_dir(project_id));
    let out = local.stdout(&["ls-files", "-z", "-co", "--exclude-standard"])?;
    Some(nul_paths(&out).collect())
}

// ── Transport + apply ───────────────────────────────────────────────────────

/// Transient bundle file paths (inside `.git`, so file-sync/status never see them).
fn local_bundle_path(project_id: &str) -> PathBuf {
    mirror_dir(project_id)
        .join(".git")
        .join(crate::brand::LOCKSTEP_BUNDLE)
}
fn remote_bundle_path(spec: &RemoteSpec) -> String {
    remote_sync::join_remote(&spec.remote_path, &format!(".git/{}", crate::brand::LOCKSTEP_BUNDLE))
}

fn sha_of<'a>(snap: &'a PeerSnapshot, kind: RefKind, name: &str) -> Option<&'a str> {
    let list = match kind {
        RefKind::Head => &snap.branches,
        RefKind::Tag => &snap.tags,
    };
    list.iter().find(|r| r.name == name).map(|r| r.sha.as_str())
}

#[derive(Clone, Copy)]
enum RefKind {
    Head,
    Tag,
}

/// One direction of a reconcile: bundle `source`'s heads+tags (delta-excluding what
/// `dest` already has), move the bundle to the dest's fs, `git fetch` it, then apply
/// the safe (create / fast-forward) updates on `dest`. Returns branch names that
/// diverged (never auto-applied) and whether a needed fast-forward was blocked by a
/// dirty dest. Objects only — `.git` internals never cross (see [`bundle_create_args`]).
///
/// When `force` is set (the Use-local/Use-remote resolution, #28n Phase 2), `source`
/// is the user-chosen authority: a diverged branch or one where `dest` is *ahead* is
/// reset to `source`'s sha after saving the overwritten tip to a timestamped
/// `refs/tabtivity/backup/*` safety ref (a checked-out loser branch is `reset --hard`,
/// moving ref + working tree). Tags conflicting on sha are likewise force-moved with
/// a backup. `force` never widens what history *transfers*, only how `dest` applies it.
/// `Err` when either side of a transfer is a `probe_error` snapshot (#10). Pure.
fn unread_transfer_side(to_remote: bool, source: &PeerSnapshot, dest: &PeerSnapshot) -> Result<(), String> {
    let (src_side, dst_side) = if to_remote { ("local mirror", "remote host") } else { ("remote host", "local mirror") };
    for (snap, side) in [(source, src_side), (dest, dst_side)] {
        if snap.probe_error {
            return Err(format!("the {side}'s repository could not be read; nothing was transferred"));
        }
    }
    Ok(())
}

async fn transfer_and_apply(
    pool: &RemotePoolState,
    manifest: &SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    to_remote: bool,
    source: &PeerSnapshot,
    dest: &PeerSnapshot,
    force: bool,
) -> Result<TransferResult, String> {
    // #10: a side we could not read has no branches in its snapshot — every source
    // ref would then be a `CreateOnDest` that `update-ref`s over the dest's real tips
    // (no backup, no ancestry check), and an unread source would report a clean no-op.
    // Never transfer against a side we could not see.
    unread_transfer_side(to_remote, source, dest)?;
    let mut result = TransferResult::default();
    if !source.is_repo {
        return Ok(result);
    }

    // Delta-exclude every sha the dest already has (thin bundle). A brand-new dest
    // has no shas → full bundle.
    let mut excludes: Vec<String> = dest
        .branches
        .iter()
        .chain(dest.tags.iter())
        .map(|r| r.sha.clone())
        .collect();
    excludes.sort();
    excludes.dedup();

    let (src_peer, dst_peer) = if to_remote {
        (
            Peer::Local(mirror_dir(project_id)),
            Peer::Remote(spec.clone()),
        )
    } else {
        (
            Peer::Remote(spec.clone()),
            Peer::Local(mirror_dir(project_id)),
        )
    };

    // #28q: when the dest is the LOCAL mirror, the apply below can move its checked-out
    // branch — by fast-forward, or by `reset --hard` under `force` — and either one
    // deletes the tracked files the incoming commit dropped. Snapshot the tip now so the
    // audit at the end can name them. `None` for a remote dest (nothing local at risk) or
    // an unborn local one (nothing there to lose).
    let local_head_before = if to_remote {
        None
    } else {
        local_head_sha(project_id)
    };

    // …but only the ones the source actually has. An exclude the source has never seen
    // is not a delta hint to git, it is a fatal argument: `bundle create --not <unknown>`
    // aborts the entire bundle. And "the dest's tip is a commit this side has never seen"
    // is *precisely* what a divergence looks like from the source — so leaving them in
    // aborted BOTH transfer legs on every genuine divergence, and the empty-bundle no-op
    // below then reported it as Synchronized. A green pill over two histories silently
    // drifting apart, with the desync bar (and Use local / Use remote) never offered.
    // Excludes are only a bundle-size optimization, so dropping one costs bytes, never
    // correctness.
    let excludes = known_shas(&src_peer, &excludes);

    // 1. Create the bundle on the source's own fs.
    let (src_bundle, dst_bundle) = if to_remote {
        (
            local_bundle_path(project_id).to_string_lossy().to_string(),
            remote_bundle_path(spec),
        )
    } else {
        (
            remote_bundle_path(spec),
            local_bundle_path(project_id).to_string_lossy().to_string(),
        )
    };
    let create = bundle_create_args(&src_bundle, &["--branches", "--tags"], &excludes);
    let create_ref: Vec<&str> = create.iter().map(|s| s.as_str()).collect();
    let out = src_peer.run(&create_ref)?;
    // git refuses to create an *empty* bundle, which is how it reports "the dest already
    // has every object I would have sent". That is a no-op **transfer** — it is emphatically
    // not a no-op **apply**: the dest's refs still have to move onto those objects. Returning
    // here (as this used to) silently skipped step 4 whenever the objects happened to be
    // there already, which is the normal case for a Use-local/Use-remote resolve, and for any
    // branch whose commits reached the peer via a descendant branch. Observed live: a resolve
    // that transferred nothing, moved nothing, and reported the divergence it had just been
    // asked to end.
    if out.status.success() {
        // 2. Move the bundle across via the pooled SFTP session.
        move_bundle(pool, project_id, to_remote, &src_bundle, &dst_bundle).await?;

        // 3. Import objects into the dest's isolated incoming namespace.
        let specs = incoming_fetch_refspecs();
        let fetch: Vec<&str> = vec!["fetch", &dst_bundle, &specs[0], &specs[1]];
        // A failed fetch must stop the pass. Without the source's objects every
        // ancestry check below fails, `decide` reads that as Diverged, and a forced
        // reset onto an unknown sha fails — all of which used to be reported as a
        // divergence (or a resolve that "worked") rather than as the fetch error.
        if let Err(e) = run_checked(&dst_peer, &fetch, "bundle fetch") {
            cleanup_incoming(&dst_peer);
            cleanup_bundles(pool, project_id, spec).await;
            return Err(e);
        }
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if !is_empty_bundle_error(&stderr) {
            // #28p D11: a GENUINE creation failure (disk full, bad path, permission
            // denied, ...) — as opposed to the empty-bundle refusal handled above —
            // means no objects moved anywhere. Step 4 must not run: applying a ref
            // update now would move dest's refs onto shas it was never actually given,
            // a dangling pointer no object backs, reported as `applied` and computed
            // to Synchronized — the same false-green shape the empty-bundle fix above
            // exists to avoid, in the one case that fix must not paper over.
            return Err(format!("bundle create failed: {}", stderr.trim()));
        }
    }

    // 4. Apply safe updates per branch. One shared timestamp so every safety ref this
    //    forced pass creates sorts under the same `refs/tabtivity/backup/<ts>/` batch.
    let head_branch = match &dest.head {
        Some(HeadRef::Branch { name, .. }) => Some(name.clone()),
        _ => None,
    };
    let linked_checkouts = linked_checkout_branches(dest);
    let ts = now_secs();

    // Every branch's two ancestry bits in ONE round trip on the dest (#28p D5); the
    // bundle already put every object there, so all the checks can run together.
    let known: Vec<(String, String, String)> = source
        .branches
        .iter()
        .filter_map(|r| {
            sha_of(dest, RefKind::Head, &r.name)
                // Equal tips are in sync whatever their ancestry (`decide`).
                .filter(|d| *d != r.sha)
                .map(|d| (r.name.clone(), d.to_string(), r.sha.clone()))
        })
        .collect();
    let flags = ancestry_map(
        &dst_peer,
        &known
            .iter()
            .map(|(_, d, s)| (d.clone(), s.clone()))
            .collect::<Vec<_>>(),
    );
    let ancestry: HashMap<&str, (bool, bool)> = known
        .iter()
        .map(|(b, _, _)| b.as_str())
        .zip(flags)
        .collect();

    // The peer refs the dest holds now: clearing one per branch cost a round trip
    // each for refs that almost never exist. Unlisted → clear every branch's.
    let parked: Option<HashSet<String>> = dst_peer
        .stdout(&["for-each-ref", "--format=%(refname)", crate::brand::GIT_REF_PEER])
        .map(|out| String::from_utf8_lossy(&out).lines().map(|l| l.trim().to_string()).collect());

    // Every branch tip that actually moved on the dest this pass, as
    // `(old_tip, new_tip)` — unioned into a "files synced" count at the end so a
    // lockstep transfer registers in `net_usage` like a byte-sync one.
    let mut applied_moves: Vec<(Option<String>, String)> = Vec::new();
    for src_ref in &source.branches {
        let dst_sha = sha_of(dest, RefKind::Head, &src_ref.name);
        let applied_before = result.applied;
        let (fwd, back) = ancestry
            .get(src_ref.name.as_str())
            .copied()
            .unwrap_or((false, false));
        let is_head = head_branch.as_deref() == Some(src_ref.name.as_str());
        let action = decide(dst_sha, &src_ref.sha, fwd, back);
        // #23 D1. Reported like the dirty-tree case rather than forced: a sync engine
        // that quietly rewrites a checkout it cannot see is the failure mode, and
        // `--force` here would be the same write with a nicer name. The user's escape
        // is the one git gives — remove the worktree, or commit and move it there.
        //
        // Only a move that would actually *write* the ref counts. `DestAhead` under a
        // plain reconcile touches nothing (the other leg fast-forwards the *source*),
        // so blocking it reported a red "left alone" over a branch that was never
        // going to be moved — a false Desynchronized for every linked worktree that
        // was merely ahead of its peer.
        let blocked_by_worktree = would_move_ref(action, force)
            && linked_checkouts.contains(src_ref.name.as_str());
        if blocked_by_worktree {
            result.blocked = Some(format!(
                "'{}' is checked out in a linked worktree on the {} side — its ref was left alone \
                 (moving it would leave that worktree's index reverting this change)",
                src_ref.name,
                if to_remote { "remote" } else { "local" },
            ));
        }
        match action {
            _ if blocked_by_worktree => {}
            RefAction::InSync => {}
            // Under a resolution the authority wins, also where the dest is ahead:
            // discard the dest's own commits (backed up) and reset to source.
            RefAction::DestAhead | RefAction::Diverged if force => result.note(force_reset_branch(
                &dst_peer,
                &src_ref.name,
                &src_ref.sha,
                dst_sha.unwrap(),
                is_head,
                ts,
            )),
            RefAction::DestAhead => result.dest_ahead.push(src_ref.name.clone()),
            RefAction::Diverged => result.diverged.push(src_ref.name.clone()),
            RefAction::CreateOnDest => result.note(create_branch(&dst_peer, &src_ref.name, &src_ref.sha)),
            RefAction::FastForwardDest => {
                if is_head {
                    // Checked-out branch: move ref + working tree, refusing on a dirty tree.
                    match dst_peer.run(&["merge", "--ff-only", &src_ref.sha]) {
                        Ok(o) if o.status.success() => result.applied += 1,
                        Ok(o) => {
                            // Usually NOT "uncommitted changes": git also refuses when an
                            // untracked file would be overwritten — even a byte-identical
                            // one, which is exactly what a byte-sync that outran the commit
                            // leaves behind. Clear those (only when provably identical, or
                            // provably our own stale byte-sync residue — case #12) and
                            // retry; otherwise report what git actually said (#28p D1/D2).
                            let stderr = String::from_utf8_lossy(&o.stderr).to_string();
                            let colliding = parse_untracked_overwrite_paths(&stderr);
                            let residue = stale_byte_sync_residue(
                                manifest, project_id, &dst_peer, &colliding,
                            )
                            .await;
                            match retry_ff_clearing_identical(
                                &dst_peer,
                                &src_ref.sha,
                                &stderr,
                                &residue,
                            ) {
                                FfRetry::Cleared(cleared) => {
                                    // #28q: the identical files came back byte-for-byte (the ff
                                    // wrote the same blob), so only the residue ones lost
                                    // anything — their older byte-synced copy, replaced by the
                                    // committed content. Report those, and only when the mirror
                                    // is the side that was cleaned.
                                    if !to_remote {
                                        let replaced: Vec<String> = cleared
                                            .iter()
                                            .filter(|p| residue.contains(*p))
                                            .cloned()
                                            .collect();
                                        local_loss::record_paths(
                                            project_id,
                                            local_loss::LossSource::Git,
                                            local_loss::LossKind::Overwritten,
                                            "fast-forward from the host (replaced a stale \
                                             byte-synced copy)",
                                            replaced,
                                            Some(
                                                "The file now holds the host's committed content. \
                                                 The copy that was replaced was an older \
                                                 byte-synced version of the same file and was \
                                                 never committed anywhere."
                                                    .to_string(),
                                            ),
                                        );
                                    }
                                    forget_synced_paths(manifest, project_id, &colliding).await;
                                    // #28r: tracked edits byte-identical to the incoming
                                    // commit were staged and absorbed. Nothing was lost
                                    // (the bytes on disk never changed), so no local_loss.
                                    result.absorbed += parse_tracked_overwrite_paths(&stderr).len();
                                    result.applied += 1;
                                }
                                FfRetry::ClearedButFailed(cleared) => {
                                    // The files were removed to clear the way and the ff then
                                    // failed anyway: the mirror is now short every one of them,
                                    // with nothing having rewritten them. Loudest case we have.
                                    if !to_remote {
                                        local_loss::record_paths(
                                            project_id,
                                            local_loss::LossSource::Git,
                                            local_loss::LossKind::Deleted,
                                            "fast-forward from the host (cleared blocking \
                                             untracked files, then failed)",
                                            cleared,
                                            Some(format!(
                                                "The content is in git on the mirror — restore a \
                                                 file with:  git -C {} show {}:<path> > <path>",
                                                mirror_dir(project_id).display(),
                                                &src_ref.sha[..src_ref.sha.len().min(12)]
                                            )),
                                        );
                                    }
                                    result.blocked = Some(blocked_detail(&src_ref.name, &stderr));
                                }
                                FfRetry::Refused => {
                                    let paths = parse_untracked_overwrite_paths(&stderr);
                                    if !paths.is_empty() {
                                        result.untracked_block = Some(UntrackedBlock {
                                            on_host: to_remote,
                                            branch: src_ref.name.clone(),
                                            paths,
                                        });
                                    }
                                    result.blocked = Some(blocked_detail(&src_ref.name, &stderr));
                                }
                                FfRetry::Differing(differing) => {
                                    result.blocked =
                                        Some(blocked_detail_tracked(&src_ref.name, &differing));
                                }
                                FfRetry::AbsorbFailed(retry_stderr) => {
                                    result.blocked =
                                        Some(blocked_detail(&src_ref.name, &retry_stderr));
                                }
                            }
                        }
                        Err(e) => {
                            result.blocked = Some(format!("'{}' merge failed: {e}", src_ref.name))
                        }
                    }
                } else {
                    result.note(fast_forward_branch_ref(&dst_peer, &src_ref.name, &src_ref.sha, dst_sha.unwrap()));
                }
            }
        }
        // If any arm above moved this branch's tip on the dest (`result.applied`
        // rose), record the move so its file delta is counted below. `dst_sha`
        // is `None` for a fresh create — its whole tree is the delta.
        if result.applied > applied_before {
            applied_moves.push((dst_sha.map(str::to_string), src_ref.sha.clone()));
        }

        // Park (or clear) the peer's tip so a divergence can be resolved with plain git
        // in a terminal rather than only by picking a winner (#28p D8).
        let peer_ref = peer_ref_name(&src_ref.name);
        match peer_ref_op(action, force) {
            PeerRefOp::Set => {
                // Resolve-in-terminal depends on this ref; say so when it can't be set.
                if let Err(e) = run_checked(
                    &dst_peer,
                    &["update-ref", &peer_ref, &src_ref.sha],
                    &format!("parking the peer's '{}' at {peer_ref}", src_ref.name),
                ) {
                    result.blocked = result.blocked.or(Some(e));
                }
            }
            PeerRefOp::Delete => {
                if parked.as_ref().is_none_or(|refs| refs.contains(&peer_ref)) {
                    let _ = dst_peer.run(&["update-ref", "-d", &peer_ref]);
                }
            }
        }
    }

    // Tags: create missing ones; a same-name/different-sha tag is a conflict we
    // surface (and, under a resolution, force-move after a backup — never otherwise).
    for src_tag in &source.tags {
        match sha_of(dest, RefKind::Tag, &src_tag.name) {
            None => result.note(create_tag(&dst_peer, &src_tag.name, &src_tag.sha)),
            Some(d) if d != src_tag.sha => {
                if force {
                    result.note(force_move_tag(&dst_peer, &src_tag.name, &src_tag.sha, d, ts));
                } else {
                    result.diverged.push(format!("tag:{}", src_tag.name));
                }
            }
            Some(_) => {}
        }
    }

    if result.absorbed > 0 {
        eprintln!(
            "lockstep: {}: fast-forward absorbed {} byte-identical tracked path(s)",
            project_id, result.absorbed
        );
    }

    // 5. #28q: if the mirror's HEAD moved above, say what that cost the working tree.
    //    Scoped to this apply, so a caller that runs a checkout of its own around it
    //    (`checkout_lockstep`) audits that separately and neither reports the other's.
    if let Some(before) = &local_head_before {
        audit_local_head_move(
            project_id,
            before,
            if force {
                "Use-remote resolve (reset --hard on the mirror)"
            } else {
                "fast-forward from the host"
            },
        );
    }

    // 6. Cleanup: drop the incoming namespace + bundle files on both ends.
    cleanup_incoming(&dst_peer);
    cleanup_bundles(pool, project_id, spec).await;

    // 7. Count the tracked files these applied moves carried into the "files
    //    synced" metric. Lockstep moves the whole tracked tree as one bundle, so
    //    without this the metric only reflected byte-sync and read 0 after a
    //    lockstep seed (e.g. extend-to-remote). Direction follows the transfer:
    //    `to_remote` is an upload, a pull is a download. Runs on the dest (the
    //    side whose refs just moved), after apply, so the diffs resolve.
    if !applied_moves.is_empty() {
        let files = files_changed_by_moves(&dst_peer, &applied_moves) as u64;
        if files > 0 {
            if to_remote {
                net_usage::record_files(project_id, 0, files);
            } else {
                net_usage::record_files(project_id, files, 0);
            }
        }
    }

    Ok(result)
}

impl TransferResult {
    /// Count a ref write that landed; keep the first refusal of one that did not.
    fn note(&mut self, written: Result<(), String>) {
        match written {
            Ok(()) => self.applied += 1,
            Err(e) => {
                self.blocked.get_or_insert(e);
            }
        }
    }
}

#[derive(Default)]
struct TransferResult {
    applied: usize,
    /// Tracked paths with uncommitted edits byte-identical to the incoming commit that
    /// a fast-forward absorbed (#28r) — lossless, so nothing is filed as lost.
    absorbed: usize,
    diverged: Vec<String>,
    /// Branches where the dest is ahead and a non-forced pass left it alone (the
    /// other leg's fast-forward) — what a local-authoritative pass must reset.
    dest_ahead: Vec<String>,
    /// What git said when it refused a needed fast-forward, already composed into a
    /// user-facing sentence (#28p D2 — this used to be a bare `bool` that always
    /// rendered as "a peer has uncommitted changes", which was usually a lie).
    blocked: Option<String>,
    /// The untracked files behind a refused fast-forward, for Back up and replace.
    untracked_block: Option<UntrackedBlock>,
}

/// `git merge-base --is-ancestor <a> <b>` → true iff exit 0 (a is an ancestor of b).
fn is_ancestor(peer: &Peer, a: &str, b: &str) -> bool {
    peer.run(&["merge-base", "--is-ancestor", a, b])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// The `(dest_is_ancestor_of_source, source_is_ancestor_of_dest)` bits for every
/// `(dest_sha, source_sha)` pair, in one SSH round trip when the dest is remote
/// (#28p D5 — this was `2·N` round trips, per direction, every 12 s). Falls back to
/// per-pair `merge-base` calls for a local dest, for non-hex input, or whenever the
/// batched output doesn't line up with what we asked — a misaligned bit would
/// misclassify a divergence, so an unverifiable answer is never used.
fn ancestry_map(peer: &Peer, pairs: &[(String, String)]) -> Vec<(bool, bool)> {
    if pairs.is_empty() {
        return Vec::new();
    }
    if let Peer::Remote(spec) = peer {
        let all_hex = pairs.iter().all(|(a, b)| is_hex_sha(a) && is_hex_sha(b));
        if all_hex {
            let script = hardened_remote_script(&ancestry_script(pairs));
            if let Ok(out) = ssh_exec::run_remote_script_within(spec, &script, crate::services::git_bounded::READ_TIMEOUT) {
                if let Some(v) =
                    parse_ancestry_block(&String::from_utf8_lossy(&out.stdout), pairs.len())
                {
                    return v;
                }
            }
        }
    }
    pairs
        .iter()
        .map(|(d, s)| (is_ancestor(peer, d, s), is_ancestor(peer, s, d)))
        .collect()
}

/// Recover the fast-forward git just refused, when — and only when — every untracked
/// file in its way is either **byte-identical to the blob the incoming commit would
/// write**, or provably disposable **stale byte-sync residue** (#28p D1 layer 2, and
/// case #12 in `docs/git_lockstep_case_matrix.md`).
///
/// The identical case is a byte-sync that outran its commit: the content is already on
/// the peer, just untracked, so `merge --ff-only` balks (it refuses even for identical
/// content) while the commit that owns those bytes never crosses. It is also what a
/// project that byte-synced *before* lockstep was ever enabled looks like on its first
/// reconcile.
///
/// The residue case is #12: a file byte-synced while still untracked, then edited and
/// committed — `drop_tracked` (D1) stops byte-sync from ever delivering the newer
/// content once the path becomes tracked, so the peer is stuck holding the *older*
/// byte-synced copy, which now differs from the incoming commit. `stale_residue` names
/// exactly the paths proven (by the caller, against the sync manifest) to be that old
/// copy and nothing else.
///
/// Identity is established with git itself, on the dest: `hash-object` of the working
/// file vs `rev-parse <sha>:<path>` of the incoming blob. All-or-nothing — one file that
/// is neither provably identical nor provably stale residue, and nothing is touched,
/// because it is real unsynced work.
fn retry_ff_clearing_identical(
    dst_peer: &Peer,
    src_sha: &str,
    stderr: &str,
    stale_residue: &HashSet<String>,
) -> FfRetry {
    let paths = parse_untracked_overwrite_paths(stderr);
    let tracked = parse_tracked_overwrite_paths(stderr);
    if paths.is_empty() && tracked.is_empty() {
        return FfRetry::Refused;
    }
    if !paths
        .iter()
        .all(|p| blob_matches_worktree(dst_peer, src_sha, p) || stale_residue.contains(p))
    {
        return FfRetry::Refused;
    }
    // #28r: tracked edits a byte-sync that outran the commit left behind. Proven by
    // reads alone first, so a path that differs leaves the index and the tree exactly
    // as found.
    let mut staged: Vec<String> = Vec::new();
    if !tracked.is_empty() {
        let verdict = read_dirt_verdict(dst_peer, dst_peer, src_sha, &tracked, false);
        if !verdict.differing.is_empty() {
            return FfRetry::Differing(verdict.differing);
        }
        if let Err(bad) = stage_identical(dst_peer, src_sha, &verdict.to_stage) {
            return FfRetry::Differing(bad);
        }
        staged = verdict.to_stage;
    }
    for p in &paths {
        // `:(literal)` so a path with glob metacharacters (`*`, `[`, `?`) is matched as
        // itself and can never widen into a pathspec that removes more than it names.
        let _ = dst_peer.run(&["clean", "-f", "-x", "--", &format!(":(literal){p}")]);
    }
    match dst_peer.run(&["merge", "--ff-only", src_sha]) {
        Ok(o) if o.status.success() => FfRetry::Cleared(paths),
        other => {
            // Nothing the tracked pass staged is wanted without the fast-forward: put
            // the index back to HEAD's entries (the bytes were never touched).
            unstage(dst_peer, &staged);
            if paths.is_empty() {
                let why = match other {
                    Ok(o) => String::from_utf8_lossy(&o.stderr).to_string(),
                    Err(e) => e,
                };
                FfRetry::AbsorbFailed(why)
            } else {
                FfRetry::ClearedButFailed(paths)
            }
        }
    }
}

/// What a cleared-fast-forward retry actually did. The two cleared variants used to be
/// one `false`/`true` bool, which is precisely the distinction #28q needs: the retry
/// *deletes untracked files* to get the fast-forward through, and whether those files
/// come back depends on whether the fast-forward then landed.
enum FfRetry {
    /// A colliding file was neither provably identical nor provably stale residue, so
    /// nothing was touched — it is real unsynced work and the ff stays blocked.
    Refused,
    /// The named paths were cleaned and the fast-forward landed, so git rewrote each one
    /// with the incoming commit's blob. For an identical file that is byte-for-byte what
    /// was there; for stale byte-sync residue it is the newer, committed content — the
    /// older copy is gone.
    Cleared(Vec<String>),
    /// The named paths were cleaned and the fast-forward *still* failed: they are gone
    /// and nothing rewrote them. The one path here that leaves the mirror short a file.
    ClearedButFailed(Vec<String>),
    /// #28r: tracked edits were in the way and at least one differs from the incoming
    /// commit (or could not be proven equal). The names are the differing paths only;
    /// nothing was touched.
    Differing(Vec<String>),
    /// #28r: only tracked, byte-identical edits were in the way; they were staged, the
    /// fast-forward still failed, and the index was put back. Holds git's stderr.
    AbsorbFailed(String),
}

/// Whether the dest's on-disk `path` already holds exactly the bytes `<sha>:<path>`
/// would write. Compared as git object names so nothing has to be read over the wire:
/// `hash-object` applies the same filters (CRLF/clean) git would, so this is the blob
/// the file *would* become — an equal name means checkout is a no-op for that file.
fn blob_matches_worktree(peer: &Peer, sha: &str, path: &str) -> bool {
    let Some(incoming) = peer.answer(&["rev-parse", "--verify", "--quiet", &format!("{sha}:{path}")]) else {
        return false;
    };
    peer.answer(&["hash-object", "--", path]) == Some(incoming)
}

/// Paths per call when reading or staging a long list: the host is reached over SSH,
/// so a read costs a round trip per chunk, not per path, while an argument list stays
/// far below any `ARG_MAX`.
const DIRT_CHUNK: usize = 200;

/// `<head…> -- <paths>` over `paths` in chunks; the concatenated stdout, or `None` when
/// any chunk failed (an unanswered read proves nothing). `literal` prefixes every path
/// with `:(literal)` for the commands that read pathspecs (never for `ls-tree`).
fn git_over_paths(peer: &Peer, head: &[&str], paths: &[String], literal: bool) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    for chunk in paths.chunks(DIRT_CHUNK) {
        let mut args: Vec<String> = head.iter().map(|a| a.to_string()).collect();
        args.push("--".to_string());
        args.extend(chunk.iter().map(|p| {
            if literal {
                format!(":(literal){p}")
            } else {
                p.clone()
            }
        }));
        let argv: Vec<&str> = args.iter().map(String::as_str).collect();
        out.extend(peer.stdout(&argv)?);
    }
    Some(out)
}

/// Decide, for tracked `paths` on `wt_peer`, which hold nothing a move of the checked-out
/// branch to `target_sha` would lose (#28r; see [`classify_tracked_dirt`]). The incoming
/// tree is read on `target_peer` (the dest once the objects arrived, the source before
/// they have); everything about the working tree and the index on `wt_peer`. A read that
/// fails makes every path *differing*. A handful of batched calls, never one per path.
///
/// `rewrites_worktree` is for a caller whose next move *writes* the identical paths
/// (`reset --hard`): `hash-object` follows a symlink and cannot see the exec bit, so each
/// identical path's working-tree mode must also equal the incoming entry's, or the reset
/// would replace a symlink / drop an exec bit the user set. A fast-forward never writes
/// the working tree (it stages, and [`stage_identical`] checks the mode), so it passes
/// `false`.
fn read_dirt_verdict(
    target_peer: &Peer,
    wt_peer: &Peer,
    target_sha: &str,
    paths: &[String],
    rewrites_worktree: bool,
) -> DirtVerdict {
    let (Some(target), Some(head), Some(index), Some(deleted)) = (
        git_over_paths(target_peer, &["ls-tree", "-r", "-z", target_sha], paths, false),
        git_over_paths(wt_peer, &["ls-tree", "-r", "-z", "HEAD"], paths, false),
        git_over_paths(wt_peer, &["ls-files", "-s", "-z"], paths, true),
        git_over_paths(wt_peer, &["ls-files", "-d", "-z"], paths, true),
    ) else {
        return DirtVerdict {
            differing: paths.to_vec(),
            ..DirtVerdict::default()
        };
    };
    let deleted: HashSet<String> = deleted
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).to_string())
        .collect();
    // `hash-object` of a missing file fails its whole chunk, so only present files go in.
    let present: Vec<String> = paths.iter().filter(|p| !deleted.contains(*p)).cloned().collect();
    // A reset rewrites the file with what checkout would write, so only the bytes on disk
    // may decide it (a clean filter or eol rule can make a different file hash equal);
    // a fast-forward writes nothing, and `git add` stores what it hashes.
    let worktree = if rewrites_worktree {
        hash_objects_raw(wt_peer, &present)
    } else {
        hash_objects(wt_peer, &present)
    };
    let (target, index) = (parse_ls_tree_blobs(&target), parse_ls_files_stage(&index));
    let mut verdict = classify_tracked_dirt(
        paths,
        &target,
        &parse_ls_tree_blobs(&head),
        &index,
        &deleted,
        &worktree,
    );
    if rewrites_worktree && !verdict.identical.is_empty() {
        let kept = verdict.identical.clone();
        let mut bad = worktree_mode_mismatches(wt_peer, &kept, &target, &index);
        // Only a path the incoming commit carries is written by the reset.
        let written: Vec<String> = kept.iter().filter(|p| target.contains_key(*p)).cloned().collect();
        for p in checkout_may_convert(wt_peer, &written) {
            if !bad.contains(&p) {
                bad.push(p);
            }
        }
        if !bad.is_empty() {
            verdict.identical.retain(|p| !bad.contains(p));
            verdict.to_stage.retain(|p| !bad.contains(p));
            verdict.differing.extend(bad);
        }
    }
    verdict
}

/// The `paths` a checkout might write other than as the blob's own bytes: any of the
/// attributes `filter`, `ident`, `working-tree-encoding`, `eol` is set, `text` is set to
/// anything but unspecified/unset, or `core.autocrlf` is on. With none of those git writes
/// the blob verbatim, so equal raw bytes are what the reset would leave. Everything is
/// refused when the attributes or the setting cannot be read. (Attributes the *incoming*
/// commit changes are not known here; see the handoff.)
fn checkout_may_convert(peer: &Peer, paths: &[String]) -> Vec<String> {
    let all = || paths.to_vec();
    let autocrlf_off = match peer.run(&["config", "--get", "core.autocrlf"]) {
        Ok(o) if o.status.code() == Some(1) => true,
        Ok(o) if o.status.success() => matches!(
            String::from_utf8_lossy(&o.stdout).trim().to_ascii_lowercase().as_str(),
            "" | "false" | "no" | "off" | "0" | "input"
        ),
        _ => false,
    };
    if !autocrlf_off {
        return all();
    }
    let Some(raw) = git_over_paths(
        peer,
        &["check-attr", "-z", "filter", "ident", "working-tree-encoding", "eol", "text"],
        paths,
        false,
    ) else {
        return all();
    };
    // `<path> NUL <attr> NUL <value> NUL` triples.
    let mut bad: HashSet<String> = HashSet::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut fields = raw.split(|&b| b == 0);
    while let (Some(path), Some(attr), Some(value)) = (fields.next(), fields.next(), fields.next()) {
        let (path, attr, value) = (
            String::from_utf8_lossy(path).to_string(),
            String::from_utf8_lossy(attr),
            String::from_utf8_lossy(value),
        );
        seen.insert(path.clone());
        let plain = value == "unspecified" || (attr == "text" && value == "unset");
        if !plain {
            bad.insert(path);
        }
    }
    // A path git did not answer for proves nothing.
    paths.iter().filter(|p| bad.contains(*p) || !seen.contains(*p)).cloned().collect()
}

/// The identical `paths` whose working-tree entry is not of the incoming entry's mode
/// (exec bit, symlink vs file) — or whose mode cannot be read (the safe direction).
/// The worktree mode is what `git diff-files` reports as the new mode, else the index
/// entry's (a path `diff-files` does not list matches its index entry). A path the
/// incoming commit does not carry has no file to rewrite and is never listed.
fn worktree_mode_mismatches(
    peer: &Peer,
    paths: &[String],
    target: &HashMap<String, GitBlob>,
    index: &HashMap<String, Option<GitBlob>>,
) -> Vec<String> {
    let Some(raw) = git_over_paths(peer, &["diff-files", "--raw", "-z", "--no-renames"], paths, true) else {
        return paths.iter().filter(|p| target.contains_key(*p)).cloned().collect();
    };
    // `:<old mode> SP <new mode> SP <old sha> SP <new sha> SP <status>` NUL `<path>` NUL
    let mut changed: HashMap<String, String> = HashMap::new();
    let mut fields = raw.split(|&b| b == 0).filter(|r| !r.is_empty());
    while let (Some(meta), Some(path)) = (fields.next(), fields.next()) {
        let meta = String::from_utf8_lossy(meta);
        let cols: Vec<&str> = meta.trim_start_matches(':').split(' ').collect();
        if cols.len() >= 2 {
            changed.insert(String::from_utf8_lossy(path).to_string(), cols[1].to_string());
        }
    }
    paths
        .iter()
        .filter(|p| {
            let Some(want) = target.get(*p) else { return false };
            let have = changed
                .get(*p)
                .cloned()
                .or_else(|| index.get(*p).and_then(Option::as_ref).map(|b| b.mode.clone()));
            have.as_deref() != Some(want.mode.as_str())
        })
        .cloned()
        .collect()
}

/// Put the index entries of `paths` back to HEAD's (a path-limited reset, which never
/// writes the working tree). Best effort: a failed restore is only a staged copy of
/// bytes that are already on disk.
fn unstage(peer: &Peer, paths: &[String]) {
    for chunk in paths.chunks(DIRT_CHUNK) {
        let mut args: Vec<String> = ["reset", "-q", "--"].iter().map(|a| a.to_string()).collect();
        args.extend(chunk.iter().map(|p| format!(":(literal){p}")));
        let argv: Vec<&str> = args.iter().map(String::as_str).collect();
        let _ = peer.run(&argv);
    }
}

/// Stage `paths` (`add`, through the peer's hardened runner) so the fast-forward's
/// two-way merge finds each index entry equal to the incoming tree. Then verify what git
/// recorded — mode included, which `hash-object` cannot see — equals the incoming entry;
/// anything else is unstaged again and returned (the file mode differs, or the add
/// itself failed). The working-tree bytes are never written by this.
fn stage_identical(peer: &Peer, target_sha: &str, paths: &[String]) -> Result<(), Vec<String>> {
    if paths.is_empty() {
        return Ok(());
    }
    if git_over_paths(peer, &["add"], paths, true).is_none() {
        unstage(peer, paths);
        return Err(paths.to_vec());
    }
    let want = git_over_paths(peer, &["ls-tree", "-r", "-z", target_sha], paths, false)
        .map(|o| parse_ls_tree_blobs(&o));
    let have = git_over_paths(peer, &["ls-files", "-s", "-z"], paths, true)
        .map(|o| parse_ls_files_stage(&o));
    let bad: Vec<String> = match (want, have) {
        (Some(want), Some(have)) => paths
            .iter()
            .filter(|p| have.get(*p).and_then(Option::as_ref) != want.get(*p))
            .cloned()
            .collect(),
        _ => paths.to_vec(),
    };
    if bad.is_empty() {
        Ok(())
    } else {
        unstage(peer, paths);
        Err(bad)
    }
}

/// Which of a blocked ff's colliding untracked paths are provably disposable
/// **stale byte-sync residue** rather than real, independent work on the dest (case
/// #12: `docs/git_lockstep_case_matrix.md`). A path qualifies when the sync manifest
/// holds a base for it (byte-sync touched it before it became tracked — the scope
/// this is meant to cover, kept as a cheap pre-filter) AND its current content is
/// already a git object `dst_peer`'s own store knows about (#28p D10:
/// [`object_already_known`]) — proof by content, not by a stat heuristic.
///
/// The previous check instead compared the dest's current size+mtime against the
/// manifest's recorded base, on the theory that an unchanged stat means nothing has
/// written to the path since byte-sync last put its content there. But a same-size,
/// same-mtime *different* file (clock skew, a tool that preserves mtimes on copy)
/// satisfies that heuristic despite differing content — and the caller **deletes**
/// the file on this verdict, with no backup possible for something that was never a
/// git object. Proving the content is already a git-known blob removes that gap:
/// real independent work was never committed or fetched anywhere, so it can never
/// pass this check by accident.
async fn stale_byte_sync_residue(
    manifest: &SyncManifestState,
    project_id: &str,
    dst_peer: &Peer,
    paths: &[String],
) -> HashSet<String> {
    let mut out = HashSet::new();
    if paths.is_empty() {
        return out;
    }
    let candidates: Vec<String> = {
        let mut g = manifest.lock().await;
        let m = remote_sync::ensure_loaded(&mut g, project_id);
        paths
            .iter()
            .filter(|p| m.contains_key(p.as_str()))
            .cloned()
            .collect()
    };
    for p in candidates {
        if object_already_known(dst_peer, &p) {
            out.insert(p);
        }
    }
    out
}

/// Whether the on-disk bytes at `path` (as `git hash-object` would name them) are
/// already an object `peer`'s own store has — i.e. some commit it has ever held, or
/// the incoming fetch just deposited, wrote exactly this content at some point
/// (#28p D10). `git cat-file -e` checks object *existence*, not reachability from any
/// ref, so this is true for an object the bundle fetch just brought into
/// `refs/tabtivity/incoming/*` even before any ref points at it.
fn object_already_known(peer: &Peer, path: &str) -> bool {
    let Some(hash) = peer.answer(&["hash-object", "--", path]) else {
        return false;
    };
    peer.run(&["cat-file", "-e", &hash])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Drop the sync-manifest bases for paths a cleared ff retry just handed to lockstep
/// (they are now git-tracked, `drop_tracked` excludes them from byte-sync going
/// forward, so a lingering base would otherwise sit inert until the path were ever
/// untracked again). Best-effort, mirrors the removal `restamp_after_checkout` does
/// for a checkout-deleted tracked file.
async fn forget_synced_paths(manifest: &SyncManifestState, project_id: &str, paths: &[String]) {
    if paths.is_empty() {
        return;
    }
    let mut g = manifest.lock().await;
    let m = remote_sync::ensure_loaded(&mut g, project_id);
    for p in paths {
        m.remove(p);
    }
    // A removal that never landed leaves an inert base (`drop_tracked` keeps the
    // path off byte-sync while lockstep owns it): logged, nothing to forget.
    if let Err(e) = remote_sync::save_manifest_or_mark_stale(project_id, m, &[]) {
        eprintln!("lockstep: could not drop the sync bases of {} path(s): {e}", paths.len());
    }
}

// ── Back up and replace (untracked blockers) ────────────────────────────────

/// `:(literal)<path>` for each path, so a name with glob metacharacters is matched as
/// itself and never widens into a pathspec naming more than it says. Pure.
fn literal_pathspecs(paths: &[String]) -> Vec<String> {
    paths.iter().map(|p| format!(":(literal){p}")).collect()
}

/// Move the untracked files `paths` on `peer` aside into a `git stash` entry (they are
/// then a git object there: `git show <stash>^3:<path>` brings one back), so the
/// fast-forward they block can write the committed version. Only paths git still
/// lists as untracked and not ignored are touched (an ignored file never blocks a
/// merge, and a stash pathspec matching nothing fails). `Ok(None)`: none is left.
/// `Ok(Some((stash_sha, stashed)))` on success; `Err` names what git said, and then
/// nothing was moved — `stash push` removes the files only after it has saved them.
fn stash_untracked_blockers(
    peer: &Peer,
    branch: &str,
    paths: &[String],
) -> Result<Option<(String, Vec<String>)>, String> {
    if paths.is_empty() {
        return Ok(None);
    }
    let specs = literal_pathspecs(paths);
    let mut ls: Vec<&str> = vec!["ls-files", "--others", "--exclude-standard", "-z", "--"];
    ls.extend(specs.iter().map(String::as_str));
    let listed = peer
        .stdout(&ls)
        .ok_or("git could not list the untracked files there. Nothing was moved; retry.")?;
    let wanted: HashSet<&str> = paths.iter().map(String::as_str).collect();
    let mut still: Vec<String> = nul_paths(&listed).filter(|p| wanted.contains(p.as_str())).collect();
    if still.is_empty() {
        return Ok(None);
    }
    still.sort();
    still.dedup();

    let before = peer.answer(&["rev-parse", "-q", "--verify", "refs/stash"]);
    let message = format!(
        "{}: untracked files moved aside so '{branch}' could fast-forward",
        crate::app_name!()
    );
    let still_specs = literal_pathspecs(&still);
    let mut push: Vec<&str> = vec!["stash", "push", "--include-untracked", "-m", &message, "--"];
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

/// **Back up and replace**: stash the untracked files the state's [`UntrackedBlock`]
/// names on the side that holds them ([`stash_untracked_blockers`]), then run a forced
/// pass so the blocked fast-forward lands. Only reachable from that state, whose files
/// the UI has named; the stash keeps every byte, and the move is filed in
/// `local_loss` with the command that restores a file. `Err` when nothing was moved.
pub async fn replace_untracked(
    op: crate::services::sync_op::SyncOp,
    pool: &RemotePoolState,
    manifest: &SyncManifestState,
    auto: &AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
) -> Result<GitPeerState, String> {
    let (pool, manifest, auto) = (pool.clone(), manifest.clone(), auto.clone());
    let (id, spec) = (project_id.to_owned(), spec.clone());
    off_worker(Some(op), async move {
        if !connected(&pool, &id).await {
            return Err("Not connected to the remote host".to_string());
        }
        let Some(block) = load_state(&id).untracked_block else {
            return Err("No untracked files are blocking git sync any more.".to_string());
        };
        let _paused = crate::services::sync_auto::pause(&auto, &id).await;
        let peer = if block.on_host {
            Peer::Remote(spec.clone())
        } else {
            Peer::Local(mirror_dir(&id))
        };
        if let Some((stash, moved)) = stash_untracked_blockers(&peer, &block.branch, &block.paths)? {
            let short = &stash[..stash.len().min(12)];
            let (kind, where_) = if block.on_host {
                (local_loss::LossKind::OverwrittenOnHost, "on the host")
            } else {
                (local_loss::LossKind::Overwritten, "in the local copy")
            };
            local_loss::record_paths(
                &id,
                local_loss::LossSource::Git,
                kind,
                "Back up and replace (untracked files blocking git sync)",
                moved.clone(),
                Some(format!(
                    "Nothing was deleted: the old files are in git stash {short} {where_}. \
                     Get one back with:  git show {short}^3:<path>"
                )),
            );
            // Tracked from here on: byte-sync no longer owns them (`drop_tracked`).
            forget_synced_paths(&manifest, &id, &moved).await;
        }
        Ok(reconcile_with(
            &pool,
            &manifest,
            &id,
            &spec,
            ReconcileOpts {
                forced: true,
                ..Default::default()
            },
        )
        .await)
    })
    .await?
}

// ── Local-loss audit (#28q) ─────────────────────────────────────────────────
//
// Every lockstep write that moves the LOCAL mirror's HEAD materializes in its working
// tree, and a tracked file the incoming commit no longer carries is *deleted* there —
// by a fast-forward, by a `reset --hard`, by a checkout. That is ordinary git, it is
// recoverable from git, and it is also exactly how a file the user was looking at
// vanishes from the mirror during a background pass they never triggered. The audit
// below is what makes it say so (`services::local_loss`).
//
// Each auditor is scoped to ONE mutation and reads the mirror's HEAD itself, before and
// after. Two consequences worth stating, because they are what keep the audit honest:
// an op that failed never moved HEAD, so it records nothing (the audit observes, it
// does not predict); and a nested call that has already moved HEAD sees `from == to`,
// so an outer op and the reconcile it runs can never both report the same deletion.

/// The mirror's current HEAD sha, or `None` when it is unborn / not a repo.
fn local_head_sha(project_id: &str) -> Option<String> {
    Peer::Local(mirror_dir(project_id)).answer(&["rev-parse", "--verify", "--quiet", "HEAD"])
}

/// The tracked paths present at `from` and gone at `to` — i.e. what checking `to` out
/// over `from` deletes from the working tree.
fn deleted_between(peer: &Peer, from: &str, to: &str) -> Vec<String> {
    peer.run(&["diff", "--name-only", "--diff-filter=D", from, to])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Record the tracked files that a lockstep op — which has just moved the mirror's HEAD
/// away from `from_sha` — deleted from the local working tree. A no-op when HEAD did not
/// actually move (the op failed, or was a ref-only update on a branch that isn't checked
/// out) or when it dropped no file.
fn audit_local_head_move(project_id: &str, from_sha: &str, op: &str) {
    if from_sha.is_empty() {
        return;
    }
    let Some(to_sha) = local_head_sha(project_id) else {
        return;
    };
    if to_sha == from_sha {
        return;
    }
    let local = Peer::Local(mirror_dir(project_id));
    let gone = deleted_between(&local, from_sha, &to_sha);
    let mirror = mirror_dir(project_id);
    local_loss::record_paths(
        project_id,
        local_loss::LossSource::Git,
        local_loss::LossKind::Deleted,
        op,
        gone,
        Some(format!(
            "Still in git — restore a file with:  git -C {} checkout {} -- <path>",
            mirror.display(),
            &from_sha[..from_sha.len().min(12)]
        )),
    );
}

/// Force-move `dest`'s `branch` from `dst_sha` to the authority's `src_sha` during a
/// resolution, after saving the overwritten tip to a timestamped `refs/tabtivity/backup/*`
/// safety ref so nothing is lost. When the branch is the dest's checked-out HEAD, a
/// `reset --hard` moves the ref *and* the working tree; otherwise the ref is force-set
/// with `update-ref`'s old-value guard. No move without its backup: a failed backup
/// stops before the reset, and a failed reset is an error, never a counted apply.
fn force_reset_branch(
    dst_peer: &Peer,
    branch: &str,
    src_sha: &str,
    dst_sha: &str,
    is_head: bool,
    ts: u64,
) -> Result<(), String> {
    let backup = backup_ref_name(branch, ts);
    run_checked(
        dst_peer,
        &["update-ref", &backup, dst_sha],
        &format!("backing up '{branch}'"),
    )?;
    if is_head {
        run_checked(
            dst_peer,
            &["reset", "--hard", src_sha],
            &format!("resetting '{branch}'"),
        )?;
    } else {
        run_checked(
            dst_peer,
            &["update-ref", &format!("refs/heads/{branch}"), src_sha, dst_sha],
            &format!("moving '{branch}'"),
        )?;
    }
    Ok(())
}

/// Force-move `dest`'s tag `tag` from `dst_sha` to the authority's `src_sha` during a
/// resolution — [`force_reset_branch`] for a tag: no move without its backup ref.
fn force_move_tag(dst_peer: &Peer, tag: &str, src_sha: &str, dst_sha: &str, ts: u64) -> Result<(), String> {
    let backup = backup_ref_name(&format!("tags/{tag}"), ts);
    run_checked(dst_peer, &["update-ref", &backup, dst_sha], &format!("backing up tag '{tag}'"))?;
    run_checked(
        dst_peer,
        &["update-ref", &format!("refs/tags/{tag}"), src_sha, dst_sha],
        &format!("moving tag '{tag}'"),
    )?;
    Ok(())
}

/// Create `dest`'s branch `branch` at `sha`, which the probe saw missing there.
/// Only a create (`""` as the old value), like [`create_tag`]: a branch made on the
/// dest since the probe is never overwritten — the next pass classifies it. A
/// refused or failed write is an error, never a counted apply.
fn create_branch(dst_peer: &Peer, branch: &str, sha: &str) -> Result<(), String> {
    run_checked(
        dst_peer,
        &["update-ref", &format!("refs/heads/{branch}"), sha, ""],
        &format!("creating '{branch}'"),
    )?;
    Ok(())
}

/// Fast-forward `dest`'s branch `branch`, not checked out there, from `dst_sha` (its
/// tip at the probe) to `src_sha`, with `update-ref`'s old-value guard: a branch that
/// moved since the probe stays where it is. A refused or failed write is an error,
/// never a counted apply (it used to be ignored and counted, so a pass reported green
/// over a branch it never moved).
fn fast_forward_branch_ref(dst_peer: &Peer, branch: &str, src_sha: &str, dst_sha: &str) -> Result<(), String> {
    run_checked(
        dst_peer,
        &["update-ref", &format!("refs/heads/{branch}"), src_sha, dst_sha],
        &format!("fast-forwarding '{branch}'"),
    )?;
    Ok(())
}

/// Create `dest`'s tag `tag` at `sha`, which the probe saw missing there. Only a
/// create: a tag that appeared since the probe is never overwritten (it has no
/// backup ref, and tags keep no reflog) — the next pass classifies it.
fn create_tag(dst_peer: &Peer, tag: &str, sha: &str) -> Result<(), String> {
    run_checked(
        dst_peer,
        &["update-ref", &format!("refs/tags/{tag}"), sha, ""],
        &format!("creating tag '{tag}'"),
    )?;
    Ok(())
}

/// Save every branch tip of a dest that should have been empty to the `ts`
/// backup batch, so the pairing that follows can never lose one. A backup that
/// did not land is an error: the pairing must stop before `git init`.
fn back_up_branches(dest_peer: &Peer, branches: &[RefEntry], ts: u64) -> Result<(), String> {
    for b in branches {
        let backup = backup_ref_name(&b.name, ts);
        run_checked(dest_peer, &["update-ref", &backup, &b.sha], &format!("backing up '{}'", b.name))?;
    }
    Ok(())
}

/// Copy the bundle file between the two machines over the pooled SFTP session.
/// Streamed in bounded chunks (#28n Phase 3) so an initial-pairing bundle carrying
/// a project's whole history never has to fit in memory on either end.
async fn move_bundle(
    pool: &RemotePoolState,
    project_id: &str,
    to_remote: bool,
    src_bundle: &str,
    dst_bundle: &str,
) -> Result<(), String> {
    let sftp = crate::services::remote::pooled_sftp(pool, project_id)
        .await
        .ok_or("remote not connected")?;
    if to_remote {
        sftp::upload_file_streaming_on(&sftp, Path::new(src_bundle), dst_bundle).await
    } else {
        sftp::download_file_streaming_on(&sftp, src_bundle, Path::new(dst_bundle)).await
    }
}

/// Delete the `refs/tabtivity/incoming/*` tracking refs on a peer after applying.
fn cleanup_incoming(peer: &Peer) {
    // `for-each-ref` then delete each; best-effort.
    if let Ok(out) = peer.run(&[
        "for-each-ref",
        "--format=%(refname)",
        crate::brand::GIT_REF_INCOMING,
    ]) {
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let r = line.trim();
            if !r.is_empty() {
                let _ = peer.run(&["update-ref", "-d", r]);
            }
        }
    }
}

async fn cleanup_bundles(pool: &RemotePoolState, project_id: &str, spec: &RemoteSpec) {
    let _ = std::fs::remove_file(local_bundle_path(project_id));
    // What an interrupted transfer of an older build left under the old name.
    if let Some(old) = crate::brand::PAIR.legacy(crate::brand::Name::LOCKSTEP_BUNDLE) {
        let _ = std::fs::remove_file(mirror_dir(project_id).join(".git").join(old));
    }
    if let Some(sftp) = crate::services::remote::pooled_sftp(pool, project_id).await {
        let _ = sftp::remove_file_on(&sftp, &remote_bundle_path(spec)).await;
    }
}

// ── Initial pairing ─────────────────────────────────────────────────────────

/// Bring an unpaired side up: `git init` the empty peer, transfer every ref from the
/// `source` (authority) peer, then position the new HEAD + working tree to match the
/// source (#28n Phase 3). `source_is_local` picks the direction — the empty side is
/// always the peer that is *not* the source. Files already physically present on the
/// empty side (selective/auto file-sync mirrored them) become the tracked tree; a
/// `reset --hard`/detached checkout materializes any that git manages but are missing,
/// and untracked files are left untouched (they stay file-sync's domain).
///
/// `Ok(Some(why))` when the pairing completed but a ref the transfer had to create
/// was refused (see [`pairing_left_behind`]): the caller reports it rather than
/// a green pairing.
async fn init_pairing(
    pool: &RemotePoolState,
    manifest: &SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    source_is_local: bool,
    source: &PeerSnapshot,
) -> Result<Option<String>, String> {
    let (dest_peer, to_remote) = if source_is_local {
        (Peer::Remote(spec.clone()), true)
    } else {
        (Peer::Local(mirror_dir(project_id)), false)
    };
    let dest_label = if source_is_local {
        "remote host"
    } else {
        "local mirror"
    };
    if let Peer::Local(dir) = &dest_peer {
        let _ = std::fs::create_dir_all(dir);
    }

    // Defense-in-depth: init_pairing's contract is that `dest` is the *empty* side.
    // If a misprobe/race routed us here with a dest that actually already holds
    // commits, back every existing branch tip up to `refs/tabtivity/backup/*` BEFORE the
    // `reset --hard` below can move them — so an unexpected non-empty dest is always
    // recoverable rather than silently wiped — and a tip that cannot be backed up
    // stops the pairing here. Truly-empty dests probe clean and skip.
    let pre = probe(&dest_peer);
    // #10: the caller saw an empty dest, but that was a probe ago. A dest that cannot be
    // read now can neither be backed up nor shown empty — stop before `git init`.
    if pre.probe_error {
        return Err(format!("the {dest_label}'s repository could not be read; refusing to initialize it"));
    }
    back_up_branches(&dest_peer, &pre.branches, now_secs())?;

    // The host root must exist before any remote git can run: every remote command is
    // `cd '<remote_path>' && git …`, so a missing directory fails ALL of them — including
    // the `git init` below. Tabtivity only `mkdir -p`s the root at create/extend time, which
    // leaves a host whose directory is later removed (or whose creation was refused back
    // then — it is best-effort there) permanently unpairable. Idempotent, so re-pairing an
    // existing host costs one cheap round trip.
    if source_is_local {
        crate::services::ssh_exec::remote_mkdir_p(spec)
            .map_err(|e| format!("could not create '{}' on the host: {e}", spec.remote_path))?;
    }

    // `git init` the empty side. Idempotent, and deliberately so: the dest may already be
    // a repo here — a bare, never-checked-out one left behind by an earlier seed that died
    // after this very step. Re-running init on it is a no-op and the pairing carries on.
    let out = dest_peer.run(&["init"])?;
    if !out.status.success() {
        return Err(format!(
            "git init on {dest_label} failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }

    // Transfer every ref from the authority into the freshly-init'd (empty) dest;
    // with no dest shas this is a full bundle and every branch/tag is a create.
    //
    // A failure here is fatal to the pairing and must NOT fall through to the checkout
    // below: `reset --hard` would be aimed at a sha whose objects never arrived, and the
    // `git init` above has *already run* — so swallowing this (as `let _ =` used to) left
    // a dest that is a repo, holds no commit, and has an empty working tree, while
    // reporting `Ok`. That is precisely the half-seeded state `is_seeded` now exists to
    // recognize; reporting it means the user sees why, and the next pass retries the seed
    // instead of settling into a permanent head mismatch.
    let dest = probe(&dest_peer);
    let left_behind = pairing_left_behind(
        transfer_and_apply(pool, manifest, project_id, spec, to_remote, source, &dest, false).await?,
    );

    // Position HEAD + populate the working tree to match the source's HEAD. The
    // `reset --hard` here is only reached once `pairing_conflicts` has confirmed that
    // nothing it would clobber differs from what it is about to write (#28p D3).
    //
    // This is the ONLY place lockstep writes a dest's working tree at pairing time, so a
    // silent failure here is the difference between a seeded peer and an empty directory
    // with a `.git` in it. Checked, not swallowed.
    let checked = |what: &str, out: Output| -> Result<(), String> {
        if out.status.success() {
            return Ok(());
        }
        Err(format!(
            "{what} on the {dest_label} failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    };
    match &source.head {
        Some(HeadRef::Branch { name, sha }) => {
            checked(
                &format!("pointing HEAD at '{name}'"),
                dest_peer.run(&["symbolic-ref", "HEAD", &format!("refs/heads/{name}")])?,
            )?;
            checked(
                &format!("checking out '{name}'"),
                dest_peer.run(&["reset", "--hard", sha])?,
            )?;
        }
        Some(HeadRef::Detached { sha }) => {
            checked(
                "checking out the detached HEAD",
                dest_peer.run(&["checkout", sha])?,
            )?;
        }
        // Unborn/None source → nothing committed yet; leave the empty repo unborn too.
        // Unreachable via `pair_plan` (an unseeded side is never the source), kept as a
        // total match rather than a panic.
        _ => {}
    }

    // Give the fresh dest the source's `origin` URL (#28p D7). A bundle carries no
    // remotes, so without this a `git push` from a local agent tab in the mirror fails
    // with "no configured push destination" — a bad surprise in the one place agents
    // actually work.
    let source_peer = if source_is_local {
        Peer::Local(mirror_dir(project_id))
    } else {
        Peer::Remote(spec.clone())
    };
    let origin_url = |p: &Peer| -> Option<String> {
        p.answer(&["config", "--get", "remote.origin.url"])
    };
    let src_url = origin_url(&source_peer);
    let dst_url = origin_url(&dest_peer);
    if let Some(url) = should_propagate_origin(src_url.as_deref(), dst_url.as_deref()) {
        let _ = dest_peer.run(&["remote", "add", "--", "origin", &url]);
    }
    Ok(left_behind)
}

/// What an initial pairing's transfer left unapplied: a branch or tag create the
/// fresh dest refused (a case-folding name clash on the mirror's file system, a
/// ref that appeared there since the probe). The pairing still positions HEAD,
/// so the dest is seeded and the next pass retries the ref as a plain sync —
/// but it is reported, never a green pairing over a ref that never arrived
/// (it used to be discarded, as the transfer's own unchecked creates once were).
fn pairing_left_behind(result: TransferResult) -> Option<String> {
    result
        .blocked
        .map(|why| format!("Initial pairing could not apply every ref: {why}"))
}

/// How a confirmed initial pairing's overwrite is logged (#28q): the dest is the
/// host when the mirror is the source, else the mirror.
fn pair_overwrite_loss_kind(source_is_local: bool) -> local_loss::LossKind {
    if source_is_local {
        local_loss::LossKind::OverwrittenOnHost
    } else {
        local_loss::LossKind::Overwritten
    }
}

/// The files an initial pairing would destroy (#28p D3): paths that exist on the
/// not-yet-a-repo dest **and differ** from the source's tracked content at HEAD.
///
/// Why this exists: extend-local runs `git init` + `reset --hard` on the host, and
/// `reset --hard` silently clobbers colliding untracked files. The pre-backup in
/// `init_pairing` saves *refs* — but a host that isn't a repo yet has none, which is
/// precisely the situation. So the check has to happen on *files*, before any of it.
///
/// The common case is deliberately allowed: when file-sync already mirrored the tree,
/// every collision is byte-identical and this returns empty — that is the intended
/// "adopt the mirrored files as the tracked tree" path.
///
/// `Err`: the check could not be made. That is not "no conflicts" — the caller must
/// not pair on it.
async fn pairing_conflicts(
    pool: &RemotePoolState,
    project_id: &str,
    spec: &RemoteSpec,
    source_is_local: bool,
) -> Result<Vec<String>, String> {
    let (source_peer, dest_peer) = if source_is_local {
        (
            Peer::Local(mirror_dir(project_id)),
            Peer::Remote(spec.clone()),
        )
    } else {
        (
            Peer::Remote(spec.clone()),
            Peer::Local(mirror_dir(project_id)),
        )
    };

    // What the source would write: every tracked blob at HEAD, with its size + sha.
    let source = source_peer
        .stdout(&["ls-tree", "-r", "-l", "-z", "HEAD"])
        .map(|out| parse_ls_tree_long(&out))
        .ok_or("git could not list the files it would write")?;

    // What is already on the dest, restricted to paths the source would touch.
    let mut dest = if source_is_local {
        let sftp = crate::services::remote::pooled_sftp(pool, project_id)
            .await
            .ok_or("not connected to the remote host")?;
        // A root that is not there yet holds nothing; pairing makes it. `NoSuchFile`
        // alone says so.
        if sftp::is_dir_opt_on(&sftp, &spec.remote_path).await?.is_none() {
            return Ok(Vec::new());
        }
        let (sftp, root) = (&sftp, spec.remote_path.as_str());
        host_pairing_dest(&source, move |dir| async move {
            sftp::list_dir_raw_on(sftp, &remote_sync::join_remote(root, &dir)).await
        })
        .await?
    } else {
        mirror_pairing_dest(&source, &mirror_dir(project_id))?
    };

    // Only same-size collisions can possibly be identical, so only those are hashed.
    let to_hash: Vec<String> = dest
        .iter()
        .filter(|(p, d)| source.get(*p).map(|s| s.size == d.size).unwrap_or(false))
        .map(|(p, _)| p.clone())
        .collect();
    for (path, hash) in hash_objects(&dest_peer, &to_hash) {
        if let Some(e) = dest.get_mut(&path) {
            e.hash = Some(hash);
        }
    }

    Ok(pairing_collisions(&source, &dest))
}

/// The host's files at paths `source` would write, `list` naming a folder's entries.
/// Only folders a tracked file lives in are listed: the pass may run by itself on
/// connect, and whatever else the host folder holds (a dataset) is not its business.
async fn host_pairing_dest<L, Fut>(
    source: &HashMap<String, Fingerprint>,
    list: L,
) -> Result<HashMap<String, Fingerprint>, String>
where
    L: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<sftp::RawEntry>, String>>,
{
    use crate::services::remote::sync_pool;
    let wanted = parent_dirs(source.keys());
    let skip = |dir: &str| !wanted.contains(dir);
    let (files, _) = sync_pool::walk_listed(list, "", &skip, usize::MAX, sync_pool::LIST_CONCURRENCY).await?;
    Ok(files
        .into_iter()
        .filter(|f| source.contains_key(&f.rel))
        .map(|f| (f.rel, Fingerprint { size: f.size, hash: None }))
        .collect())
}

/// [`host_pairing_dest`] for the mirror: each path asked for by name.
fn mirror_pairing_dest(
    source: &HashMap<String, Fingerprint>,
    mirror: &Path,
) -> Result<HashMap<String, Fingerprint>, String> {
    let mut dest = HashMap::new();
    for rel in source.keys() {
        match std::fs::symlink_metadata(mirror.join(remote_sync::lexically_confined_rel(rel))) {
            Ok(m) if m.is_file() => {
                dest.insert(rel.clone(), Fingerprint { size: m.len(), hash: None });
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("'{rel}': {e}")),
        }
    }
    Ok(dest)
}

/// Every folder (project-relative) on the way to one of `paths`. Pure.
fn parent_dirs<'a>(paths: impl Iterator<Item = &'a String>) -> HashSet<&'a str> {
    let mut out = HashSet::new();
    for path in paths {
        let mut dir = path.as_str();
        while let Some((parent, _)) = dir.rsplit_once('/') {
            if !out.insert(parent) {
                break;
            }
            dir = parent;
        }
    }
    out
}

/// Git blob names of files on a peer, batched (`git hash-object` works outside a repo,
/// which is what lets this run on the not-yet-`init`ed pairing dest). A chunk whose
/// output doesn't line up one-to-one with its input is dropped rather than
/// mis-assigned: the missing hashes then read as "not provably identical", which
/// [`pairing_collisions`] treats as a conflict — the safe direction.
fn hash_objects(peer: &Peer, paths: &[String]) -> HashMap<String, String> {
    hash_objects_with(peer, paths, false)
}

/// [`hash_objects`] over the bytes on disk, no clean filter / eol / ident conversion
/// (`--no-filters`): the name of the file as it is, not of what `git add` would store.
fn hash_objects_raw(peer: &Peer, paths: &[String]) -> HashMap<String, String> {
    hash_objects_with(peer, paths, true)
}

fn hash_objects_with(peer: &Peer, paths: &[String], raw: bool) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for chunk in paths.chunks(100) {
        let mut args: Vec<String> = vec!["hash-object".to_string()];
        if raw {
            args.push("--no-filters".to_string());
        }
        args.push("--".to_string());
        args.extend(chunk.iter().cloned());
        let argv: Vec<&str> = args.iter().map(String::as_str).collect();
        let Ok(o) = peer.run(&argv) else { continue };
        if !o.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&o.stdout);
        let lines: Vec<&str> = text
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        if lines.len() != chunk.len() {
            continue;
        }
        for (p, h) in chunk.iter().zip(lines) {
            out.insert(p.clone(), h.to_string());
        }
    }
    out
}

// ── Force-reset collisions (#28p D9) ────────────────────────────────────────

/// The untracked files on `dest_peer` a force-reset of its checked-out branch to
/// `target_sha` would silently clobber: paths `target_sha`'s tree holds that also
/// exist, untracked, on `dest_peer` and differ in content.
///
/// This is the same `reset --hard` clobber behaviour (see the module doc comment)
/// `init_pairing` was hardened against for a not-yet-a-repo dest (D3) — but
/// `resolve`'s and `restore_backup`'s force-reset of an *existing* repo's checked-out
/// branch had no equivalent guard. A path git never tracked is invisible to the
/// `refs/tabtivity/backup/*` safety net (that only saves refs), so without this check it
/// is destroyed with no way back. Conservative like `pairing_collisions`: an
/// unprovable hash counts as a difference. Reuses `hash_objects`, so it costs no new
/// primitive. `Err`: git could not list one of the two, so nothing is known to be safe.
fn reset_collisions(source_peer: &Peer, dest_peer: &Peer, target_sha: &str) -> Result<Vec<String>, String> {
    let unlisted = "Refusing: git could not list which untracked files the reset would overwrite. Nothing was changed; retry.";
    let target = source_peer
        .stdout(&["ls-tree", "-r", "-l", "-z", target_sha])
        .map(|out| parse_ls_tree_long(&out))
        .ok_or(unlisted)?;
    if target.is_empty() {
        return Ok(Vec::new());
    }

    let listed = dest_peer.stdout(&["ls-files", "--others", "-z"]).ok_or(unlisted)?;
    let candidates: Vec<String> = nul_paths(&listed).filter(|p| target.contains_key(p)).collect();
    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    let hashes = hash_objects(dest_peer, &candidates);
    let mut out: Vec<String> = candidates
        .into_iter()
        .filter(
            |p| match (target[p].hash.as_deref(), hashes.get(p).map(String::as_str)) {
                (Some(a), Some(b)) => a != b,
                _ => true, // unprovable → treat as a difference, the safe direction
            },
        )
        .collect();
    out.sort();
    Ok(out)
}

// ── Off the async workers ───────────────────────────────────────────────────

/// Run one lockstep operation on the runtime's blocking pool and wait for it.
///
/// An operation is a chain of blocking calls — local `git` children
/// ([`Peer::run`]), `ssh` round trips, the batched [`probe`], tree walks — with a
/// few SFTP and manifest awaits between them. Run on a tokio worker, each of those
/// parked the worker for as long as git or the host took, stalling every task
/// queued behind it (code screen B2). The whole operation moves, in one
/// `spawn_blocking` batch like `remote.rs`'s keychain read: its awaits are driven
/// by `Handle::block_on` on the blocking thread, so the git steps run in exactly
/// the order written and nothing between them changes. A panic resumes on the
/// caller, as it did when the operation ran inline; `Err` only when the runtime
/// is shutting down and never started it.
///
/// `held` is the caller's project mutation lock ([`sync_op`](crate::services::sync_op)),
/// moved onto the blocking thread and released only when the operation ends. Once
/// started, the operation runs to the end even when its caller is dropped (a
/// runtime shutting down drops every task, blocking ones excepted): a lock still
/// owned by the dropped caller would be released while the operation kept
/// writing, letting the next pass or the other process (window or sidecar) run
/// beside it.
async fn off_worker<T: Send + 'static>(
    held: Option<crate::services::sync_op::SyncOp>,
    op: impl std::future::Future<Output = T> + Send + 'static,
) -> Result<T, String> {
    let handle = tokio::runtime::Handle::current();
    let run = move || {
        let _held = held;
        handle.block_on(op)
    };
    match tokio::task::spawn_blocking(run).await {
        Ok(value) => Ok(value),
        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
        Err(e) => Err(format!("lockstep task did not run: {e}")),
    }
}

/// [`refs_signature`] of the mirror, read off the async workers (a local `git`
/// probe), as [`probe`] would read an unreadable mirror when the task never ran.
async fn local_signature_off_worker(project_id: &str) -> String {
    let id = project_id.to_owned();
    off_worker(None, async move { local_signature(&id) })
        .await
        .unwrap_or_else(|_| refs_signature(&probe_error_snapshot()))
}

// ── Reconcile + status ──────────────────────────────────────────────────────

/// Probe both peers, transfer + fast-forward in both directions, and compute the new
/// [`GitPeerState`]. Diverged branches / a dirty peer blocking a needed fast-forward
/// → `Desynchronized` (surfaced for Use-local/Use-remote resolution). Persists +
/// returns the state. `enabled` is preserved from the prior persisted state.
///
/// When exactly one side is a git repo, this performs **initial pairing** (#28n
/// Phase 3): the repo side is the authority and the empty side is `git init`-ed and
/// populated from it (remote import → mirror from remote; extend-local → remote from
/// local). If *both* already exist and diverge, no side is guessed — that is the
/// normal diverged→`Desynchronized` path, resolved by the explicit authority choice.
///
/// `op` is the caller's project mutation lock, held until the operation ends
/// (see `off_worker`).
pub async fn reconcile(
    op: crate::services::sync_op::SyncOp,
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
) -> GitPeerState {
    let (pool, manifest, id, spec2) = (pool.clone(), manifest.clone(), project_id.to_owned(), spec.clone());
    off_worker(Some(op), async move { reconcile_with(&pool, &manifest, &id, &spec2, ReconcileOpts::default()).await })
        .await
        .unwrap_or_else(|_| load_state(project_id))
}

/// Knobs the two user-driven entry points need; a background pass uses the defaults.
#[derive(Clone, Copy, Debug, Default)]
pub struct ReconcileOpts {
    /// Skip the D5 early-out. A manual "Sync now"/Retry means "actually look", and a
    /// user usually clicks it *after* clearing a blocker — which moves no ref, so a
    /// signature-based cache would answer from a stale red state.
    pub forced: bool,
    /// The user has seen the conflicting files named and confirmed the overwrite
    /// (#28p D3). Only ever set by `git_peer_pair_confirm`.
    pub allow_pair_overwrite: bool,
    /// A coordinated checkout is *in flight*: it reconciles refs first and only then
    /// checks the peer out, so the two HEADs are expected to disagree for the duration.
    /// Suppresses the [`head_mismatch`] rule, which otherwise fires on that entirely
    /// normal intermediate state and leaves its stale red behind on the finished
    /// checkout. Only `checkout_lockstep`'s own reconcile sets it.
    pub mid_checkout: bool,
}

async fn reconcile_with(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    opts: ReconcileOpts,
) -> GitPeerState {
    // #28p D4: with no pooled SSH session, every remote git command would exit non-zero
    // — which `probe` used to read as "the host is a clean, empty side" (it is a
    // `probe_error` since #10, but an unreachable host still must not), which pairs into it,
    // which fails, which computes to Synchronized. A green pill for a host we cannot
    // see. So: no connection, no claim, no writes.
    if !connected(pool, project_id).await {
        return persist(project_id, disconnected_state(&load_state(project_id)));
    }

    let local = probe(&Peer::Local(mirror_dir(project_id)));
    let remote = probe(&Peer::Remote(spec.clone()));
    reconcile_probed(pool, manifest, project_id, spec, opts, local, remote).await
}

/// [`reconcile_with`] from the snapshots of both sides its caller just took, with
/// the session up and nothing run on either side since: an idle poll then probes
/// each side once, not twice.
async fn reconcile_probed(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    opts: ReconcileOpts,
    local: PeerSnapshot,
    remote: PeerSnapshot,
) -> GitPeerState {
    let prior = load_state(project_id);
    let (local_sig, remote_sig) = (refs_signature(&local), refs_signature(&remote));
    let plan = pair_plan(&local, &remote);

    // #28p D5: nothing moved on either side and we were green → re-emit, skipping the
    // bundle round trip entirely. This is what stops a bare `git add` (which trips the
    // `.git` watcher without moving a ref) from costing a full network pass.
    if can_early_out(
        &prior,
        &local_sig,
        &remote_sig,
        matches!(plan, PairPlan::Sync),
        opts.forced,
    ) {
        return persist(
            project_id,
            GitPeerState {
                last_sync_ts: Some(now_secs()),
                ..prior
            },
        );
    }

    let mut diverged: Vec<String> = Vec::new();
    let mut blocked: Option<String> = None;
    // Set when we deliberately refuse to auto-pair because the side that would be
    // `git init`+`reset --hard`ed couldn't be read — forces a Desynchronized state
    // instead of a wipe (checked first in the status decision).
    let mut pairing_blocked: Option<String> = None;
    let mut pairing_conflict: Option<PairingConflict> = None;
    let mut untracked_block: Option<UntrackedBlock> = None;

    if matches!(plan, PairPlan::Sync) && prior.local_authoritative {
        // One leg only: the mirror is the source of truth and nothing comes back.
        // A plain pass first (creates and fast-forwards); only when the host moved a
        // branch on its own does a forced one follow, through the same refusals as
        // Use local.
        match transfer_and_apply(
            pool, manifest, project_id, spec, true, &local, &remote, false,
        )
        .await
        {
            Ok(r) => {
                blocked = r.blocked;
                untracked_block = r.untracked_block;
                if blocked.is_none() && (!r.diverged.is_empty() || !r.dest_ahead.is_empty()) {
                    let remote2 = probe(&Peer::Remote(spec.clone()));
                    if let Err(e) =
                        force_apply(pool, manifest, project_id, spec, true, &local, &remote2)
                            .await
                    {
                        blocked = Some(format!(
                            "The host has commits of its own and could not be reset to the \
                             local copy: {e}"
                        ));
                    }
                }
            }
            Err(e) => blocked = Some(format!("Sync to the host failed: {e}")),
        }
    } else if matches!(plan, PairPlan::Sync) {
        // Local → remote, then remote → local (each catches the side that is ahead).
        // A leg that *errors* (bundle unreadable, SFTP transfer died) must not be
        // discarded: dropping it leaves `diverged`/`blocked` empty, which computes to
        // Synchronized — claiming green about work we never managed to do, the same
        // misreport D4 fixed for a cold pool.
        match transfer_and_apply(
            pool, manifest, project_id, spec, true, &local, &remote, false,
        )
        .await
        {
            Ok(r) => {
                diverged.extend(r.diverged);
                blocked = blocked.or(r.blocked);
                untracked_block = untracked_block.or(r.untracked_block);
            }
            Err(e) => blocked = blocked.or(Some(format!("Sync to the host failed: {e}"))),
        }
        // Re-probe the remote so the reverse pass sees any ref we just moved.
        let remote2 = probe(&Peer::Remote(spec.clone()));
        match transfer_and_apply(
            pool, manifest, project_id, spec, false, &remote2, &local, false,
        )
        .await
        {
            Ok(r) => {
                for d in r.diverged {
                    if !diverged.contains(&d) {
                        diverged.push(d);
                    }
                }
                blocked = blocked.or(r.blocked);
                untracked_block = untracked_block.or(r.untracked_block);
            }
            Err(e) => blocked = blocked.or(Some(format!("Sync from the host failed: {e}"))),
        }
    } else if let PairPlan::Pair { source_is_local } = plan {
        // Exactly one side holds a commit → initialize the other from it (initial
        // pairing). NB "holds a commit", not "is a repo": a host left as a bare
        // `git init` by a seed that died mid-way is an unpaired dest, not a peer, and
        // this is the branch that finishes it (see `is_seeded`).
        // The dest is the side we would `git init` + `reset --hard`. If *its* probe
        // errored (the tree is there, but git couldn't confirm what it is), refuse: a
        // transient git/network failure must never license a wipe of a real repo. This
        // guard used to protect only the local side — while the remote one, reached
        // over a flaky link, is by far the likelier to misprobe (#28p D3.4).
        let dest_probe_error = pairing_dest_probe_error(source_is_local, &local, &remote);
        if dest_probe_error {
            let side = if source_is_local {
                "Remote host"
            } else {
                "Local mirror"
            };
            pairing_blocked = Some(format!(
                "{side} repository could not be read; refusing to auto-initialize it. \
                 Retry once git is reachable there."
            ));
        } else {
            let conflicts = if opts.allow_pair_overwrite {
                // The user confirmed the overwrite (`pair_confirm`), so this no longer
                // blocks — but it is still the exact list of files pairing is about to
                // destroy: the user's LOCAL files when the dest is the mirror, their
                // files on the host when it is the host. Compute it anyway, purely to
                // record what went (#28q), then proceed. Only runs on the explicit
                // confirm, never on the hot path. A check that fails still blocks, as
                // it does unconfirmed: the confirm covered the files it listed then.
                pairing_conflicts(pool, project_id, spec, source_is_local).await.map(|paths| {
                    local_loss::record_paths(
                        project_id,
                        local_loss::LossSource::Git,
                        pair_overwrite_loss_kind(source_is_local),
                        "initial pairing with the host (you confirmed the overwrite)",
                        paths,
                        // Untracked files on either side: never a git object, nothing
                        // to restore from.
                        None,
                    );
                    Vec::new()
                })
            } else {
                pairing_conflicts(pool, project_id, spec, source_is_local).await
            };
            match conflicts {
                // Unchecked files are not unharmed ones: `reset --hard` has no backup
                // to offer for what nobody listed.
                Err(e) => {
                    let side = if source_is_local { "host" } else { "local copy" };
                    pairing_blocked = Some(format!(
                        "Could not check which files on the {side} pairing would overwrite, so \
                         nothing was changed: {e}"
                    ));
                }
                // #28p D3: the empty side holds files that differ from what pairing
                // would write over them. Name them and stop — `reset --hard` would
                // destroy them with no backup and no prompt.
                Ok(paths) if !paths.is_empty() => {
                    pairing_conflict = Some(PairingConflict { source_is_local, paths });
                }
                Ok(_) => {
                    let source = if source_is_local { &local } else { &remote };
                    match init_pairing(pool, manifest, project_id, spec, source_is_local, source).await {
                        Ok(left_behind) => {
                            // A ref the fresh dest refused is said, not settled as green.
                            blocked = blocked.or(left_behind);
                            // Pairing just materialized both sides to the same HEAD, so every
                            // tracked file is byte-identical across host and mirror. Seed the
                            // selective-sync manifest for them so the file tree shows them green
                            // (in sync) rather than red (untracked by SFTP sync) — there is
                            // nothing to transfer. This branch only fires at the pairing moment
                            // (exactly one side seeded), so it runs once and never re-selects a
                            // file the user later deselects.
                            seed_manifest_after_pairing(pool, manifest, project_id, spec).await;
                        }
                        // A seed that failed part-way leaves the dest a bare, unseeded repo.
                        // Say so: it used to report `Ok` and settle into a permanent, baffling
                        // head mismatch. The dest stays unseeded, so the next pass retries.
                        Err(e) => pairing_blocked = Some(format!("Initial pairing failed: {e}")),
                    }
                }
            }
        }
    }

    let final_local = probe(&Peer::Local(mirror_dir(project_id)));
    let final_remote = probe(&Peer::Remote(spec.clone()));

    let (status, detail) = if let Some(msg) = pairing_blocked {
        // We refused to auto-initialize an unreadable side — report it (must be checked
        // before the "one side has no repo" branch, which would mask it).
        (SyncStatus::Desynchronized, Some(msg))
    } else if let Some(c) = &pairing_conflict {
        let where_ = if c.source_is_local { "host" } else { "mirror" };
        let names = name_list(&c.paths, 3, "");
        (
            SyncStatus::Desynchronized,
            Some(format!(
                "Pairing would overwrite {} file(s) on the {where_} that differ: {names}",
                c.paths.len(),
            )),
        )
    } else if !final_local.is_repo || !final_remote.is_repo {
        // Still one side without a repo (source was unborn, or init failed) — nothing
        // to lock-step yet, and nothing to call in step either.
        (SyncStatus::NeverSynced, None)
    } else if !diverged.is_empty() {
        // A leg that failed outright is said too: hidden behind "Diverged", a broken
        // transfer looked like a divergence that Use local should end — and didn't.
        let mut msg = format!("Diverged: {}", diverged.join(", "));
        if let Some(b) = &blocked {
            msg.push_str(" — ");
            msg.push_str(b);
        }
        (SyncStatus::Desynchronized, Some(msg))
    } else if let Some(msg) = blocked {
        (SyncStatus::Desynchronized, Some(msg))
    } else if let Some(msg) = (!opts.mid_checkout)
        .then(|| head_mismatch(&final_local, &final_remote))
        .flatten()
    {
        // Refs agree but the two sides sit on different commits — a half-landed
        // checkout. Checked last: a real divergence or block is the better story.
        (SyncStatus::Desynchronized, Some(msg))
    } else {
        (SyncStatus::Synchronized, None)
    };

    // Only a completed, green pass may seed the early-out signatures — otherwise the
    // next pass could skip the work this one failed to do.
    let green = status == SyncStatus::Synchronized;
    let local_sig = green.then(|| refs_signature(&final_local));
    let remote_sig = green.then(|| refs_signature(&final_remote));
    persist(
        project_id,
        GitPeerState {
            enabled: prior.enabled,
            local_authoritative: prior.local_authoritative,
            status,
            detail,
            local_subject: final_local.head_subject,
            remote_subject: final_remote.head_subject,
            local_head: final_local.head,
            remote_head: final_remote.head,
            last_sync_ts: Some(now_secs()),
            pairing_conflict,
            // Only while red: the button it feeds has nothing to do on a green pass.
            untracked_block: untracked_block.filter(|_| status == SyncStatus::Desynchronized),
            local_sig,
            remote_sig,
        },
    )
}

/// Whether the project's pooled SSH/SFTP session is up. The single gate every writing
/// path checks before it believes anything about the host (#28p D4).
pub async fn connected(pool: &RemotePoolState, project_id: &str) -> bool {
    crate::services::remote::is_connected(pool, project_id).await
}

/// The state to report when the pool is cold (#28p D4). Keeps the last-known heads —
/// they are the last thing we actually observed — and drops the early-out signatures so
/// the first pass after reconnecting is a real one. Pure.
pub fn disconnected_state(prior: &GitPeerState) -> GitPeerState {
    GitPeerState {
        status: SyncStatus::Disconnected,
        detail: Some("Not connected to the remote host".to_string()),
        local_sig: None,
        remote_sig: None,
        ..prior.clone()
    }
}

/// Which side an initial pairing would `git init` + `reset --hard`, and whether *its*
/// probe failed. A dest we could not read is never treated as empty: a transient git or
/// network failure must not license a wipe (#28p D3.4). This used to guard only the
/// local mirror — while the remote host, reached over a flaky link, is the far likelier
/// side to misprobe. Pure.
pub fn pairing_dest_probe_error(
    source_is_local: bool,
    local: &PeerSnapshot,
    remote: &PeerSnapshot,
) -> bool {
    if source_is_local {
        remote.probe_error
    } else {
        local.probe_error
    }
}

/// Persist and return a state (every reconcile path ends here).
fn persist(project_id: &str, state: GitPeerState) -> GitPeerState {
    let state = state.honest();
    let _ = save_state(project_id, &state);
    state
}

/// What this machine's copy holds that the host's last seen checkout does not
/// ([`local_pending`]).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPending {
    pub enabled: bool,
    pub status: SyncStatus,
    pub detail: Option<String>,
    /// Commits of the mirror's HEAD the host's last seen HEAD lacks. `None`: not
    /// known (nothing seen yet, or the host's commit is not here).
    pub ahead: Option<u32>,
    /// Tracked files changed here and not committed. `None`: git would not say.
    pub uncommitted: Option<u32>,
    /// Whether git tracks the file that was asked about. `None`: none was, or git
    /// would not say.
    pub tracked: Option<bool>,
}

/// [`LocalPending`] of a project, for `rel` (project-relative) when given. Blocking;
/// local git only: "the host" is what the last pass recorded, never a call to it.
pub fn local_pending(project_id: &str, rel: Option<&str>) -> LocalPending {
    let state = load_state(project_id);
    pending_of(&Peer::Local(mirror_dir(project_id)), state, rel)
}

fn pending_of(mirror: &Peer, state: GitPeerState, rel: Option<&str>) -> LocalPending {
    let host_sha = match &state.remote_head {
        Some(HeadRef::Branch { sha, .. } | HeadRef::Detached { sha }) if is_hex_sha(sha) => Some(sha),
        _ => None,
    };
    let ahead = host_sha.and_then(|sha| {
        mirror.answer(&["rev-list", "--count", &format!("{sha}..HEAD"), "--"])?.parse().ok()
    });
    let uncommitted = mirror
        .stdout(&["status", "--porcelain", "--untracked-files=no", "--ignore-submodules", "-z"])
        .map(|out| porcelain_z_entries(&out));
    let tracked = rel.and_then(|rel| {
        let spec = format!(":(literal){rel}");
        mirror.stdout(&["ls-files", "-z", "--", &spec]).map(|out| !out.is_empty())
    });
    LocalPending { enabled: state.enabled, status: state.status, detail: state.detail, ahead, uncommitted, tracked }
}

/// How many entries `git status --porcelain -z` printed; a rename's second path is
/// part of its entry. Pure.
fn porcelain_z_entries(out: &[u8]) -> u32 {
    let mut fields = out.split(|&b| b == 0).filter(|f| !f.is_empty());
    let mut count = 0;
    while let Some(field) = fields.next() {
        count += 1;
        if field.iter().take(2).any(|c| matches!(c, b'R' | b'C')) {
            fields.next();
        }
    }
    count
}

/// The head sha of a peer, if any (branch or detached).
fn head_sha(snap: &PeerSnapshot) -> Option<String> {
    match &snap.head {
        Some(HeadRef::Branch { sha, .. }) | Some(HeadRef::Detached { sha }) => Some(sha.clone()),
        _ => None,
    }
}

/// Re-stamp the file-sync manifest bases for the tracked files a checkout rewrote
/// (between `old_sha` and the current HEAD on the local mirror), so the resumed auto
/// file-sync reads them green instead of as false local edits. Deleted tracked files
/// drop their manifest entry. Best-effort; needs the pooled SFTP for host stats.
async fn restamp_after_checkout(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    old_sha: &str,
) {
    let local = Peer::Local(mirror_dir(project_id));
    let new_sha = match head_sha(&probe(&local)) {
        Some(s) => s,
        None => return,
    };
    if old_sha == new_sha {
        return;
    }
    let changes = local
        .run(&["diff", "--name-status", old_sha, &new_sha])
        .map(|o| changed_tracked_paths(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default();
    if changes.is_empty() {
        return;
    }
    let (gone, changed): (Vec<_>, Vec<_>) = changes.into_iter().partition(|ch| ch.deleted);
    let paths = |changes: Vec<TrackedChange>| changes.into_iter().map(|ch| ch.path).collect::<Vec<String>>();
    let what = "re-stamp the sync bases after a checkout";
    restamp_bases(pool, manifest, project_id, spec, paths(changed), &paths(gone), what).await;
}

/// Max host stats in flight while re-stamping (the status refresh's bound).
const RESTAMP_STAT_CONCURRENCY: usize = 16;

/// Stamp the byte-sync bases of the tracked files `paths` from both sides as they
/// are now (so they read green, not as edits), and drop the entries of `gone`.
/// Best-effort; `what` names the attempt in the log.
async fn restamp_bases(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    paths: Vec<String>,
    gone: &[String],
    what: &str,
) {
    use futures_util::StreamExt;
    let sftp = crate::services::remote::pooled_sftp(pool, project_id).await;
    // Stat both sides first, then take the manifest lock once to record: the lock is
    // the one every byte-sync pass and transfer waits on, and holding it across one
    // SFTP round trip per path stalled all of them for the whole walk (code screen
    // B2; `sync_auto::reconcile_pass` stats before it locks too). The stats ride the
    // pooled channel together: this runs under the project's mutation lock, and a
    // pairing stats every tracked file.
    let stamps: Vec<_> = futures_util::stream::iter(0..paths.len())
        .map(|i| stat_both_sides(sftp.as_ref(), project_id, spec, &paths[i]))
        .buffered(RESTAMP_STAT_CONCURRENCY)
        .collect()
        .await;
    let mut g = manifest.lock().await;
    let m = remote_sync::ensure_loaded(&mut g, project_id);
    for path in gone {
        m.remove(path);
    }
    for (path, (local, host)) in paths.iter().zip(stamps) {
        remote_sync::record_pull(m, path, host, local);
    }
    if let Err(e) = remote_sync::save_manifest_or_mark_stale(project_id, m, &paths) {
        eprintln!("lockstep: could not {what}: {e}");
    }
}

/// The mirror's and the host's `(size, mtime)` for `rel`, the bases a re-stamp
/// records. The host side falls back to the mirror's when it cannot be stat'd (no
/// pooled session, or the stat failed), as both re-stampers always did.
async fn stat_both_sides(
    sftp: Option<&Arc<openssh_sftp_client::Sftp>>,
    project_id: &str,
    spec: &RemoteSpec,
    rel: &str,
) -> (remote_sync::Stat, remote_sync::Stat) {
    let local = remote_sync::local_size_mtime(std::fs::metadata(mirror_local_path(project_id, rel)).ok());
    let host = match sftp {
        Some(s) => sftp::metadata_on(s, &remote_sync::join_remote(&spec.remote_path, rel))
            .await
            .unwrap_or(local),
        None => local,
    };
    (local, host)
}

/// Seed the file-sync manifest for every git-tracked file right after an INITIAL
/// PAIRING materialized both peers to the same HEAD (so each tracked path is now
/// byte-identical across host and mirror). Marks each path selected and stamps its
/// host + local bases, so `compute_state` reads them green (in sync) instead of the
/// red "not tracked by selective sync" a freshly-extended/imported project would
/// otherwise show — there is nothing to transfer. This mirrors what
/// `restamp_after_checkout` does for a checkout, applied to the pairing moment.
/// Best-effort; needs the pooled SFTP for host stats (falls back to the local base
/// when the host can't be stat'd, matching `restamp_after_checkout`).
async fn seed_manifest_after_pairing(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
) {
    // Best-effort, as before: a failed listing seeds nothing.
    let paths: Vec<String> = tracked_paths(project_id).unwrap_or_default().into_iter().collect();
    if paths.is_empty() {
        return;
    }
    restamp_bases(pool, manifest, project_id, spec, paths, &[], "seed the sync bases after pairing").await;
}

/// Coordinated checkout: pause file auto-sync, check the target out on the initiating
/// side (unless already done), reconcile so the peer has the commits, check the same
/// target out on the peer (a **guarded** checkout — never `-f`), re-stamp file-sync
/// bases, and resume. `initiating_side` is `"local"` or `"remote"`.
///
/// `op` is the caller's project mutation lock, held until the operation ends
/// (see `off_worker`).
pub async fn checkout_lockstep(
    op: crate::services::sync_op::SyncOp,
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    auto: &crate::services::sync_auto::AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    target: &str,
    initiating_side: &str,
    already_checked_out: bool,
) -> Result<GitPeerState, String> {
    let (pool, manifest, auto) = (pool.clone(), manifest.clone(), auto.clone());
    let (id, spec, target, side) = (project_id.to_owned(), spec.clone(), target.to_owned(), initiating_side.to_owned());
    off_worker(Some(op), async move {
        checkout_lockstep_on(&pool, &manifest, &auto, &id, &spec, &target, &side, already_checked_out).await
    })
    .await?
}

/// [`checkout_lockstep`]'s body, on the thread that already left the workers.
async fn checkout_lockstep_on(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    auto: &crate::services::sync_auto::AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    target: &str,
    initiating_side: &str,
    already_checked_out: bool,
) -> Result<GitPeerState, String> {
    // `target` is a branch name that came out of the repo (either side's
    // `git branch` listing), and `git checkout <target>` has no `--` boundary — a
    // refname beginning with `-` would be parsed as an option on BOTH peers, one of
    // which runs over ssh. Validate once, here, before either `run` sees it.
    crate::services::git_hardened::check_rev(target)?;
    // #28p D4: a checkout writes to both trees; never start one against a host we
    // cannot reach (the remote half would fail command by command).
    if !connected(pool, project_id).await {
        return Err("Not connected to the remote host".to_string());
    }
    // Resumes when dropped, on every return path.
    let _paused = crate::services::sync_auto::pause(auto, project_id).await;
    checkout_lockstep_inner(
        pool,
        manifest,
        project_id,
        spec,
        target,
        initiating_side,
        already_checked_out,
    )
    .await
}

async fn checkout_lockstep_inner(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    target: &str,
    initiating_side: &str,
    already_checked_out: bool,
) -> Result<GitPeerState, String> {
    let local = Peer::Local(mirror_dir(project_id));
    let remote = Peer::Remote(spec.clone());

    // Old local HEAD (for the post-checkout restamp diff).
    let old_local_sha = head_sha(&probe(&local)).unwrap_or_default();

    // 1. Check out on the initiating side if the caller hasn't already.
    if !already_checked_out {
        let initiating_local = initiating_side != "remote";
        let init_peer = if initiating_local { &local } else { &remote };
        let out = init_peer.run(&["checkout", target])?;
        if !out.status.success() {
            return Ok(desync_state(
                project_id,
                spec,
                &format!(
                    "Checkout on {initiating_side} failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ),
            ));
        }
        // #28q: a checkout deletes the tracked files the target commit doesn't carry.
        // Audited only when Tabtivity ran it — `already_checked_out` means the user ran
        // `git checkout` themselves in a terminal, where git already said so.
        if initiating_local {
            audit_local_head_move(project_id, &old_local_sha, &format!("checkout '{target}'"));
        }
    }

    // 2. Bring commits/refs into step so the peer has the target commit. The peer's HEAD
    //    is still on the old target until step 3, so the head-mismatch rule must not fire
    //    on this deliberately-transient state.
    let mut state = reconcile_with(
        pool,
        manifest,
        project_id,
        spec,
        ReconcileOpts {
            mid_checkout: true,
            ..Default::default()
        },
    )
    .await;

    // 3. Guarded checkout on the peer (the side that did NOT initiate). When the peer is
    //    the mirror, this is the checkout that follows a branch switch made on the host —
    //    the one the user is least expecting to rewrite their local tree, so #28q audits
    //    it from the tip as it stands *now* (step 2's fast-forward, if any, already
    //    reported its own deletions).
    let peer_is_local = initiating_side == "remote";
    let peer = if peer_is_local { &local } else { &remote };
    let peer_name = if peer_is_local { "local" } else { "remote" };
    let pre_peer_checkout = peer_is_local.then(|| local_head_sha(project_id)).flatten();
    let out = peer.run(&["checkout", target])?;
    if let Some(before) = &pre_peer_checkout {
        audit_local_head_move(
            project_id,
            before,
            &format!("checkout '{target}' (following the host)"),
        );
    }
    if !out.status.success() {
        state = desync_state(
            project_id,
            spec,
            &format!(
                "Peer ({peer_name}) checkout blocked (uncommitted changes?): {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ),
        );
    }

    // 4. Re-stamp file-sync bases for what the checkout rewrote in the mirror
    //    (both directions ultimately rewrite the local mirror tree).
    restamp_after_checkout(pool, manifest, project_id, spec, &old_local_sha).await;

    // 5. Re-observe both sides. `state` was computed at step 2 — *before* step 3 moved
    //    the peer's HEAD — so returning it as-is persisted a peer head one checkout out
    //    of date. That is not merely a wrong pill: `detect_and_sync` decides "did the
    //    peer's HEAD move?" by comparing a fresh probe against this stored value, so a
    //    stale one **masks the peer's very next checkout**, and permanently — the stale
    //    state matches the probe, so no later pass sees a move either. Observed live: a
    //    local checkout, then a checkout on the host, and the mirror never followed while
    //    the pass reported green with the two sides on different branches.
    Ok(refresh_heads(project_id, spec, state))
}

/// Re-probe both peers and refresh a state's observed heads (and, when it is green, its
/// early-out signatures) before persisting it. Used by any path that *changes* a HEAD
/// after its status was computed.
fn refresh_heads(project_id: &str, spec: &RemoteSpec, mut state: GitPeerState) -> GitPeerState {
    let local = probe(&Peer::Local(mirror_dir(project_id)));
    let remote = probe(&Peer::Remote(spec.clone()));
    let green = state.status == SyncStatus::Synchronized;
    // Only a green pass may seed the early-out, exactly as in `reconcile_with`.
    state.local_sig = green.then(|| refs_signature(&local));
    state.remote_sig = green.then(|| refs_signature(&remote));
    state.local_subject = local.head_subject;
    state.remote_subject = remote.head_subject;
    state.local_head = local.head;
    state.remote_head = remote.head;
    persist(project_id, state)
}

/// Normalize a resolution authority string to whether the **local** side wins
/// (anything but `"remote"` is treated as local — the safer default of "keep my
/// working copy" for an unexpected value).
pub fn winner_is_local(authority: &str) -> bool {
    authority != "remote"
}

/// Explicit **Use local / Use remote** divergence resolution (#28n Phase 2). The
/// chosen `authority` (`"local"` or `"remote"`) becomes the source of truth: every
/// diverged branch — and every branch where the *losing* side is ahead — is reset to
/// the winner's commit, after the overwritten tip is saved to a timestamped
/// `refs/tabtivity/backup/*` safety ref so nothing is discarded irrecoverably. Conflicting
/// tags are force-moved the same way. File auto-sync is paused for the duration and its
/// tracked-file bases are re-stamped afterward (a losing local branch is `reset --hard`,
/// rewriting the mirror tree), then a normal reconcile recomputes the (now
/// `Synchronized`) status. A no-op reconcile is returned if either side lacks a repo.
///
/// `op` is the caller's project mutation lock, held until the operation ends
/// (see `off_worker`).
pub async fn resolve(
    op: crate::services::sync_op::SyncOp,
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    auto: &crate::services::sync_auto::AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    authority: &str,
) -> Result<GitPeerState, String> {
    let (pool, manifest, auto) = (pool.clone(), manifest.clone(), auto.clone());
    let (id, spec, authority) = (project_id.to_owned(), spec.clone(), authority.to_owned());
    off_worker(Some(op), async move {
        if !connected(&pool, &id).await {
            return Err("Not connected to the remote host".to_string());
        }
        let _paused = crate::services::sync_auto::pause(&auto, &id).await;
        resolve_inner(&pool, &manifest, &id, &spec, &authority).await
    })
    .await?
}

async fn resolve_inner(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    authority: &str,
) -> Result<GitPeerState, String> {
    let local = probe(&Peer::Local(mirror_dir(project_id)));
    let remote = probe(&Peer::Remote(spec.clone()));
    if !local.is_repo || !remote.is_repo {
        // Nothing paired to resolve; a plain reconcile may still initial-pair.
        return Ok(reconcile_with(pool, manifest, project_id, spec, ReconcileOpts::default()).await);
    }

    let old_local_sha = head_sha(&local).unwrap_or_default();
    let winner_local = winner_is_local(authority);
    let (source, dest) = if winner_local {
        (&local, &remote)
    } else {
        (&remote, &local)
    };
    let applied = force_apply(pool, manifest, project_id, spec, winner_local, source, dest).await;

    // A losing local branch was `reset --hard`, rewriting mirror tracked files — refresh
    // the file-sync bases so the resumed auto-sync reads them green (no-op when the
    // remote was the loser, since the mirror tree is unchanged). Runs even after a
    // partial failure: whatever did move must not read as a false local edit.
    restamp_after_checkout(pool, manifest, project_id, spec, &old_local_sha).await;

    // A resolution is where backup refs are born, so it is also where they are pruned
    // (#28p D6) — keeping the cost off the hot reconcile path, which creates none.
    prune_backups(project_id, spec);

    // A resolve that did not apply says why. It used to recompute the same "Diverged"
    // it was asked to end and return it as success, which read as a button that did
    // nothing.
    applied?;

    // Recompute status; the forced side is now in sync, so this should read Synchronized.
    Ok(reconcile_with(pool, manifest, project_id, spec, ReconcileOpts::default()).await)
}

/// The forced winner → loser apply behind Use local / Use remote and a
/// local-authoritative pass: refuse what no backup ref can cover, then transfer with
/// `force` so every diverged or loser-ahead branch is backed up and reset to the
/// winner's tip. `Err` names the first thing that stopped it.
async fn force_apply(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    project_id: &str,
    spec: &RemoteSpec,
    winner_local: bool,
    source: &PeerSnapshot,
    dest: &PeerSnapshot,
) -> Result<(), String> {
    // Force in the winner→loser direction: winner local ⇒ push to the remote loser.
    let to_remote = winner_local;

    // A force-reset of dest's checked-out branch runs `reset --hard`. Two things it
    // destroys are outside what the backup ref saves, because neither was ever a
    // commit: uncommitted edits to tracked files, and (#28p D9) untracked files the
    // incoming tree would overwrite. Refuse and name them — the same "blocked, user
    // clears it, retries" UX a blocked fast-forward already gets (D1/D2).
    if let Some(HeadRef::Branch {
        name,
        sha: dest_sha,
    }) = &dest.head
    {
        if let Some(target) = source.branches.iter().find(|r| &r.name == name) {
            if &target.sha != dest_sha {
                let (source_peer, dest_peer) = if to_remote {
                    (
                        Peer::Local(mirror_dir(project_id)),
                        Peer::Remote(spec.clone()),
                    )
                } else {
                    (
                        Peer::Remote(spec.clone()),
                        Peer::Local(mirror_dir(project_id)),
                    )
                };
                let where_ = if to_remote { "host" } else { "mirror" };
                if dest.dirty_tracked {
                    // #28r: an edit byte-identical to the target's version loses nothing
                    // under the reset, so only the ones that differ refuse it. A dirty
                    // tree git cannot list (`None`) stays a refusal, as before.
                    let listed = dirty_tracked_paths(&dest_peer);
                    let differing = (!listed.is_empty()).then(|| {
                        read_dirt_verdict(&source_peer, &dest_peer, &target.sha, &listed, true).differing
                    });
                    if differing.as_ref().is_none_or(|d| !d.is_empty()) {
                        let dirty = differing.unwrap_or_default();
                        return Err(format!(
                            "Refusing: the {where_} has uncommitted changes to {} tracked file(s) \
                             on '{name}'{}. Resetting would discard them, and no backup can hold \
                             them. Commit or stash them there, then retry.",
                            dirty.len(),
                            name_list(&dirty, 5, ": "),
                        ));
                    }
                }
                let collisions = reset_collisions(&source_peer, &dest_peer, &target.sha)?;
                if !collisions.is_empty() {
                    return Err(format!(
                        "Refusing: {} untracked file(s) on the {where_} differ from '{name}' \
                         and are not in git{}. Move or remove them, then retry.",
                        collisions.len(),
                        name_list(&collisions, 5, ": "),
                    ));
                }
            }
        }
    }

    let result = transfer_and_apply(
        pool, manifest, project_id, spec, to_remote, source, dest, true,
    )
    .await?;
    match result.blocked {
        Some(msg) => Err(msg),
        None => Ok(()),
    }
}

/// `<sep>a, b, c (+N more)` for the first `cap` of `paths`; empty for none. Pure.
pub fn name_list(paths: &[String], cap: usize, sep: &str) -> String {
    if paths.is_empty() {
        return String::new();
    }
    let shown: Vec<&str> = paths.iter().take(cap).map(String::as_str).collect();
    let more = paths.len() - shown.len();
    let extra = if more > 0 {
        format!(" (+{more} more)")
    } else {
        String::new()
    };
    format!("{sep}{}{extra}", shown.join(", "))
}

/// The tracked files with staged or unstaged changes on `peer`, from
/// `status --porcelain --untracked-files=no`. Empty when git can't answer — the
/// caller's `dirty_tracked` bit already decided to refuse; this only names them.
fn dirty_tracked_paths(peer: &Peer) -> Vec<String> {
    peer.run(&["status", "--porcelain", "--untracked-files=no"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter(|l| l.len() > 3)
                .map(|l| unquote_git_path(l[3..].trim()))
                .collect()
        })
        .unwrap_or_default()
}

// ── Backup refs: list / restore / prune (#28p D6) ────────────────────────────

/// Keep at least this many backups per peer, whatever their age…
const BACKUP_KEEP_N: usize = 20;
/// …and keep anything younger than this regardless of the count.
const BACKUP_MAX_AGE: u64 = 30 * 24 * 60 * 60;

/// Every `refs/tabtivity/backup/*` safety ref on one peer, newest first.
fn backups_on(peer: &Peer, label: &str) -> Vec<BackupRef> {
    peer.run(&[
        "for-each-ref",
        "--format=%(objectname)%09%(refname)%09%(contents:subject)",
        crate::brand::GIT_REF_BACKUP,
    ])
    .ok()
    .filter(|o| o.status.success())
    .map(|o| parse_backup_refs(label, &String::from_utf8_lossy(&o.stdout)))
    .unwrap_or_default()
}

/// Both peers' safety refs, newest first (#28p D6). Until this existed the backups
/// `resolve`/`init_pairing` create were write-only: they pinned objects forever and no
/// UI could list, restore from, or prune them — which also hollowed out the "it's
/// recoverable" defence of Use-local/Use-remote.
pub fn list_backups(project_id: &str, spec: &RemoteSpec) -> Vec<BackupRef> {
    let mut all = backups_on(&Peer::Local(mirror_dir(project_id)), "local");
    all.extend(backups_on(&Peer::Remote(spec.clone()), "remote"));
    all.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.branch.cmp(&b.branch)));
    all
}

/// Move a branch back onto a backed-up tip. The branch's *current* tip is itself backed
/// up first — a restore must be as undoable as the thing it undoes.
///
/// This deliberately leaves the peers diverged (one side moved, the other didn't); the
/// next reconcile reports that, and the user resolves it with the authority they meant.
///
/// `op` is the caller's project mutation lock, held until the operation ends
/// (see `off_worker`).
pub async fn restore_backup(
    op: crate::services::sync_op::SyncOp,
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    auto: &crate::services::sync_auto::AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    peer_label: &str,
    refname: &str,
) -> Result<GitPeerState, String> {
    let (pool, manifest, auto) = (pool.clone(), manifest.clone(), auto.clone());
    let (id, spec, label, refname) = (project_id.to_owned(), spec.clone(), peer_label.to_owned(), refname.to_owned());
    off_worker(Some(op), async move { restore_backup_on(&pool, &manifest, &auto, &id, &spec, &label, &refname).await })
        .await?
}

/// [`restore_backup`]'s body, on the thread that already left the workers.
async fn restore_backup_on(
    pool: &RemotePoolState,
    manifest: &remote_sync::SyncManifestState,
    auto: &crate::services::sync_auto::AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    peer_label: &str,
    refname: &str,
) -> Result<GitPeerState, String> {
    if !connected(pool, project_id).await {
        return Err("Not connected to the remote host".to_string());
    }
    let (_, branch) = parse_backup_ref_name(refname).ok_or(concat!("Not a ", crate::app_name!(), " backup ref"))?;
    let peer = if peer_label == "remote" {
        Peer::Remote(spec.clone())
    } else {
        Peer::Local(mirror_dir(project_id))
    };

    let sha = peer
        .answer(&["rev-parse", "--verify", "--quiet", refname])
        .ok_or_else(|| format!("Backup ref {refname} no longer resolves"))?;

    // Resumes when dropped, on every return path below.
    let _paused = crate::services::sync_auto::pause(auto, project_id).await;
    let old_local_sha = head_sha(&probe(&Peer::Local(mirror_dir(project_id)))).unwrap_or_default();

    let snap = probe(&peer);
    let is_head = matches!(&snap.head, Some(HeadRef::Branch { name, .. }) if *name == branch);

    // #23 D1 applies here too: `force_reset_branch` falls through to `update-ref` for
    // any branch that is not the MAIN worktree's HEAD, and `update-ref` does not refuse
    // a branch a linked worktree has checked out.
    if !is_head && snap.checked_out.contains(&branch) {
        return Err(format!(
            "'{branch}' is checked out in a linked worktree on the {peer_label} side. Moving it \
             would leave that worktree's index reverting the restore — remove the worktree (or \
             restore from inside it) and retry."
        ));
    }

    // #28p D9: same clobber risk as `resolve` — check before `force_reset_branch`'s
    // `reset --hard` on the checked-out branch.
    if is_head {
        let collisions = reset_collisions(&peer, &peer, &sha)?;
        if !collisions.is_empty() {
            let names = name_list(&collisions, 5, "");
            return Err(format!(
                "Refusing to restore: {} untracked file(s) on the {peer_label} differ from \
                 the backup and are not in git: {names}. Move or remove them, then retry.",
                collisions.len(),
            ));
        }
    }

    let moved = match sha_of(&snap, RefKind::Head, &branch) {
        // force_reset_branch backs the current tip up before moving it, so the state we
        // are restoring *away from* stays reachable too.
        Some(cur) => force_reset_branch(&peer, &branch, &sha, cur, is_head, now_secs()),
        // The branch is gone entirely (a resolve deleted it) — recreate it.
        None => run_checked(
            &peer,
            &["update-ref", &format!("refs/heads/{branch}"), &sha],
            &format!("recreating '{branch}'"),
        )
        .map(|_| ()),
    };
    if let Err(e) = moved {
        return Err(format!("Restore did not apply: {e}"));
    }

    // #28q: restoring a backup onto the mirror's checked-out branch is a `reset --hard`
    // like any other — it deletes the tracked files the older tip didn't have. (A no-op
    // when the restore was on the host: the mirror's HEAD never moved.)
    audit_local_head_move(
        project_id,
        &old_local_sha,
        &format!("restore backup '{branch}' (reset --hard on the mirror)"),
    );

    restamp_after_checkout(pool, manifest, project_id, spec, &old_local_sha).await;
    drop(_paused);

    prune_backups(project_id, spec);
    Ok(reconcile_with(pool, manifest, project_id, spec, ReconcileOpts::default()).await)
}

/// Drop the backup refs that are neither recent nor among the newest N, per peer, so the
/// namespace stops pinning objects forever. Never drops a peer's newest. Best-effort.
fn prune_backups(project_id: &str, spec: &RemoteSpec) {
    let now = now_secs();
    for (peer, label) in [
        (Peer::Local(mirror_dir(project_id)), "local"),
        (Peer::Remote(spec.clone()), "remote"),
    ] {
        let refs = backups_on(&peer, label);
        for refname in select_prunable(&refs, now, BACKUP_KEEP_N, BACKUP_MAX_AGE) {
            let _ = peer.run(&["update-ref", "-d", &refname]);
        }
    }
}

/// Build + persist a `Desynchronized` state with a message (probes current heads).
fn desync_state(project_id: &str, spec: &RemoteSpec, detail: &str) -> GitPeerState {
    let prior = load_state(project_id);
    let local = probe(&Peer::Local(mirror_dir(project_id)));
    let remote = probe(&Peer::Remote(spec.clone()));
    persist(
        project_id,
        GitPeerState {
            enabled: prior.enabled,
            local_authoritative: prior.local_authoritative,
            status: SyncStatus::Desynchronized,
            detail: Some(detail.to_string()),
            local_subject: local.head_subject,
            remote_subject: remote.head_subject,
            local_head: local.head,
            remote_head: remote.head,
            last_sync_ts: Some(now_secs()),
            pairing_conflict: None,
            untracked_block: None,
            // Not green → never seed the early-out (it must not skip the retry).
            local_sig: None,
            remote_sig: None,
        },
    )
}

// ── Detection loop + registry ───────────────────────────────────────────────

/// One running git-peer lockstep task (`sync_task::Task`, `sync_auto`'s twin).
pub type GitPeerTask = crate::services::sync_task::Task;

/// Tauri-managed registry of per-project lockstep tasks, keyed by project id.
pub type GitPeerRegistry = crate::services::sync_task::Tasks;

/// Build a fresh, empty registry for `tauri::Builder::manage`.
pub fn new_registry() -> GitPeerRegistry {
    crate::services::sync_task::new_tasks()
}

/// Attach the mirror's `.git` watcher once the repository exists. Initial
/// pairing may create `.git` after the task starts, so every interval tick
/// retries this cheap one-time attachment.
fn ensure_git_watcher(
    slot: &mut Option<notify::RecommendedWatcher>,
    gitdir: &Path,
    tx: &mpsc::UnboundedSender<()>,
) {
    if slot.is_some() || !gitdir.exists() {
        return;
    }
    let tx = tx.clone();
    let Ok(mut watcher) = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if res.is_ok() {
            let _ = tx.send(());
        }
    }) else {
        return;
    };
    if watcher.watch(gitdir, RecursiveMode::Recursive).is_ok() {
        *slot = Some(watcher);
    }
}

/// The `git-peer-status` event payload (camelCase).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusEvent {
    project_id: String,
    state: ShownState,
}

/// The lockstep state as the UI is shown it: the saved [`GitPeerState`] plus what
/// lives only while the loop runs.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownState {
    #[serde(flatten)]
    pub state: GitPeerState,
    /// When a pass held back on a host tagged HPC will run (unix seconds): a ref
    /// moved in the local copy within [`HPC_WATCH_GAP`] of the last such pass.
    pub pass_waiting_until: Option<u64>,
}

/// Passes held back per project (unix seconds they run at), and commits made
/// through the window's own Commit action, per project.
static WAITING: std::sync::Mutex<Option<HashMap<String, u64>>> = std::sync::Mutex::new(None);
static USER_COMMITS: std::sync::Mutex<Option<HashMap<String, std::time::Instant>>> = std::sync::Mutex::new(None);

fn set_waiting(project_id: &str, until: Option<u64>) {
    let mut slot = WAITING.lock().unwrap_or_else(|p| p.into_inner());
    let map = slot.get_or_insert_with(HashMap::new);
    match until {
        Some(at) => map.insert(project_id.to_string(), at),
        None => map.remove(project_id),
    };
}

/// `state` with what the running loop adds ([`ShownState`]).
pub fn shown(project_id: &str, state: GitPeerState) -> ShownState {
    let pass_waiting_until = WAITING.lock().unwrap_or_else(|p| p.into_inner()).as_ref().and_then(|m| m.get(project_id).copied());
    ShownState { state, pass_waiting_until }
}

/// The user committed in the project's local copy through the window's Commit
/// action: the `.git` burst that follows is their own act and syncs at once, even
/// on a host tagged HPC whose [`HPC_WATCH_GAP`] is running (gap 161).
pub fn note_user_commit(project_id: &str) {
    let mut slot = USER_COMMITS.lock().unwrap_or_else(|p| p.into_inner());
    slot.get_or_insert_with(HashMap::new).insert(project_id.to_string(), std::time::Instant::now());
}

/// Whether the user committed through the window within [`USER_COMMIT_GRACE`];
/// takes the mark.
fn take_user_commit(project_id: &str) -> bool {
    let mut slot = USER_COMMITS.lock().unwrap_or_else(|p| p.into_inner());
    slot.as_mut()
        .and_then(|m| m.remove(project_id))
        .is_some_and(|at| at.elapsed() < USER_COMMIT_GRACE)
}

/// Emit the current lockstep state to the frontend.
pub fn emit_status(ctx: &CoreCtx, project_id: &str, state: &GitPeerState) {
    ctx.emit(
        "git-peer-status",
        StatusEvent {
            project_id: project_id.to_string(),
            state: shown(project_id, state.clone()),
        },
    );
}

/// Why lockstep cannot run for a remote project, or `None` when it can: a
/// remote-only project ([`RemoteSpec::is_remote_only`], VM projects included) has no
/// local mirror to pair with the host. The `{UPPER}_REMOTE_ONLY` refusal every
/// mirror-touching lockstep command answers with, and the no-op gate of [`start`].
/// Pure.
pub fn lockstep_refusal(spec: &RemoteSpec) -> Option<String> {
    spec.is_remote_only().then(|| {
        crate::services::remote::remote_only_refusal("git lockstep needs a local copy of the project")
    })
}

/// Start the per-project lockstep task (idempotent; no-op for a local project, a
/// remote-only one ([`lockstep_refusal`]), or a project whose lockstep toggle is off). Attaches a narrowly-scoped `.git` watcher
/// on the local mirror and spawns the host-poll loop. Runs one reconcile immediately.
pub async fn start(
    ctx: CoreCtx,
    pool: RemotePoolState,
    manifest: SyncManifestState,
    auto: AutoSyncState,
    reg: &GitPeerRegistry,
    worker_sync: crate::services::worker_sync::WorkerSyncState,
    project_id: &str,
) {
    // A stopped loop still finishing its last pass keeps the project: start this
    // one once it has ended, never beside it (and only if still connected then).
    if let Some(ended) = crate::services::sync_task::behind_stopping(reg, project_id).await {
        let reg = reg.clone();
        let project_id = project_id.to_string();
        tokio::spawn(async move {
            if ended.await && connected(&pool, &project_id).await {
                start_now(ctx, pool, manifest, auto, &reg, worker_sync, &project_id).await;
            }
        });
        return;
    }
    start_now(ctx, pool, manifest, auto, reg, worker_sync, project_id).await;
}

async fn start_now(
    ctx: CoreCtx,
    pool: RemotePoolState,
    manifest: SyncManifestState,
    auto: AutoSyncState,
    reg: &GitPeerRegistry,
    worker_sync: crate::services::worker_sync::WorkerSyncState,
    project_id: &str,
) {
    let Some(target) = remote_target_for(project_id) else {
        return;
    };
    // A remote-only project has no mirror to keep in step (whatever a stale
    // `git_peer.json` says): no watcher, no poll, nothing minted.
    if lockstep_refusal(&target.spec).is_some() || !load_state(project_id).enabled {
        return;
    }
    // A host tagged HPC gets the same task without its timer (`lockstep_loop`): a
    // pass on connect, and one when a ref moves here, at most one per
    // `HPC_WATCH_GAP` unless the window's own Commit action moved it.
    // One lockstep loop per mirror across the window and its desktop sidecar.
    let key = crate::services::process_lease::git_peer_key(project_id);
    let busy = format!("git_peer: {project_id}: another process of this app runs its lockstep");
    crate::services::sync_task::spawn(reg, project_id, &key, &busy, |stop| {
        let (tx, rx) = mpsc::unbounded_channel::<()>();
        let run = poll_loop(
            ctx,
            pool,
            manifest,
            auto,
            worker_sync,
            target.spec,
            project_id.to_string(),
            tx,
            rx,
            stop.cancel,
            stop.stopping,
        );
        (run, ())
    })
    .await;
}

/// Stop the project's lockstep task (no-op if none). Waits a bounded time for it
/// to end; one still mid-pass after that stays registered as stopping and keeps
/// its lease until it actually ends (`start` defers behind it), so a slow pass is
/// never detached while the project reads as free.
pub async fn stop(reg: &GitPeerRegistry, project_id: &str) {
    use crate::services::sync_task;
    if !sync_task::stop(reg, project_id, sync_task::STOP_WAIT).await {
        eprintln!("git_peer: {project_id}: lockstep still finishing a pass; it keeps the project until it ends");
    }
}

/// Stop every lockstep task (app exit).
pub async fn stop_all(reg: &GitPeerRegistry) {
    crate::services::sync_task::stop_all(reg).await;
}

#[allow(clippy::too_many_arguments)]
async fn poll_loop(
    ctx: CoreCtx,
    pool: RemotePoolState,
    manifest: SyncManifestState,
    auto: AutoSyncState,
    worker_sync: crate::services::worker_sync::WorkerSyncState,
    spec: RemoteSpec,
    project_id: String,
    tx: mpsc::UnboundedSender<()>,
    mut rx: mpsc::UnboundedReceiver<()>,
    cancel: Arc<Notify>,
    stopping: Arc<std::sync::atomic::AtomicBool>,
) {
    // Watch only `.git` (HEAD/refs/packed-refs live here) so ordinary file edits
    // remain the byte-sync watcher's concern. The watcher lives with this future.
    let gitdir = mirror_dir(&project_id).join(".git");
    let mut watcher: Option<notify::RecommendedWatcher> = None;
    lockstep_loop(
        LoopTimes { poll: GIT_POLL_INTERVAL, debounce: GIT_DEBOUNCE, hpc_gap: HPC_WATCH_GAP },
        &mut rx,
        &cancel,
        // Re-read every time rather than trusting what `start()` saw: tagging a login
        // node is normally a reaction to noticing this very poll.
        || crate::services::hpc_mode::is_hpc_spec(&spec),
        || take_user_commit(&project_id),
        // A held-back pass is said in the status (`ShownState::pass_waiting_until`).
        |left: Option<Duration>| {
            set_waiting(&project_id, left.map(|l| now_secs() + l.as_secs().max(1)));
            emit_status(&ctx, &project_id, &load_state(&project_id));
        },
        || ensure_git_watcher(&mut watcher, &gitdir, &tx),
        || local_signature_off_worker(&project_id),
        // The first pass is forced: there is no prior pass in this session to
        // early-out against, and a stale green signature from the last run must not
        // skip it.
        |forced| {
            let (ctx, pool, manifest, auto) = (&ctx, &pool, &manifest, &auto);
            let (project_id, spec, stopping) = (&project_id, &spec, &stopping);
            let opts = ReconcileOpts { forced, ..Default::default() };
            async move { guarded_pass(ctx, pool, manifest, auto, project_id, spec, stopping, opts).await }
        },
        // The primary now holds the current committed code; push it to any connected
        // worker (multi-host, `docs/multi_host_remote_plan.md` §2). Cheap when they are
        // already at HEAD (a mirror-head read, no network).
        || crate::services::worker_sync::fan_out(&ctx, &pool, &worker_sync, &project_id, false),
    )
    .await;
    set_waiting(&project_id, None);
}

struct LoopTimes {
    poll: Duration,
    debounce: Duration,
    /// [`HPC_WATCH_GAP`]; shorter in tests.
    hpc_gap: Duration,
}

/// The lockstep task: one pass on start, one per `.git` change of the mirror (`rx`),
/// and one per poll. Effects come in as closures so the schedule is testable alone.
///
/// While `tagged` (the host is HPC) the poll does nothing but keep the watcher
/// attached: every pass runs `git` in the host tree, which on a cluster sits on the
/// parallel filesystem, and asking it every 12 s for as long as the project is open
/// is the standing load a login node's rules ask you not to put there. What is left
/// are the user's own acts, so a pass that fails waits for the next one. Tagging and
/// untagging mid-session both take effect at the next event.
///
/// A ref that moved in the local copy is not always the user's act: an agent that
/// commits often moves one every few seconds (gap 161). So while `tagged`, a pass a
/// ref move starts runs at most once per `times.hpc_gap`; moves inside the window
/// are held, `waiting(Some(left))` says so, and one pass runs when it ends. The
/// connect pass and a commit through the window's own Commit action (`user_commit`,
/// which takes its mark) run at once.
///
/// `sig` is the mirror's [`refs_signature`]; `pass(forced)` is `false` when the task
/// has to end.
#[allow(clippy::too_many_arguments)]
async fn lockstep_loop<SF, PF, FF>(
    times: LoopTimes,
    rx: &mut mpsc::UnboundedReceiver<()>,
    cancel: &Notify,
    tagged: impl Fn() -> bool,
    user_commit: impl Fn() -> bool,
    waiting: impl Fn(Option<Duration>),
    mut attach: impl FnMut(),
    sig: impl Fn() -> SF,
    pass: impl Fn(bool) -> PF,
    fan_out: impl Fn() -> FF,
) where
    SF: std::future::Future<Output = String>,
    PF: std::future::Future<Output = bool>,
    FF: std::future::Future<Output = ()>,
{
    attach();
    // Initial reconcile so both sides start in step.
    if !pass(true).await {
        return;
    }
    // Pairing may just have made the mirror's `.git`.
    attach();
    fan_out().await;

    // The mirror's signature as this task last left it — what tells a watcher burst
    // caused by *our own* `.git` writes apart from one caused by the user. Every pass
    // writes inside `.git` (the bundle file, `refs/tabtivity/*`, the objects a fetch
    // deposits, `index`/`ORIG_HEAD` from a merge), and each of those trips the very
    // watcher that queues the next pass. While green the D5 early-out absorbed that;
    // while red — diverged, blocked, a pairing refusal — nothing did, and the loop
    // re-ran the full SSH pass every debounce window for as long as the state stayed
    // red. The signature covers everything a pass *acts* on (heads, tags, HEAD, the
    // tracked-dirty bit), so a burst that leaves it unchanged is either ours or a
    // no-op write, and the poll still covers anything that slips through.
    let mut own_sig = sig().await;
    // Events our pass just caused are already queued by the time it returns; drop
    // them rather than debounce into a pass that would only re-derive the same state.
    drain_events(rx);

    let mut interval = tokio::time::interval(times.poll);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // Tagged host: when the last ref-move pass ran, and the held one's timer.
    let mut last_watch_pass: Option<tokio::time::Instant> = None;
    let mut held = false;
    let hold = tokio::time::sleep(Duration::ZERO);
    tokio::pin!(hold);
    loop {
        tokio::select! {
            _ = cancel.notified() => break,
            _ = interval.tick() => {
                attach();
                if tagged() { continue; }
                if !pass(false).await { break; }
                own_sig = sig().await;
                drain_events(rx);
                if std::mem::take(&mut held) {
                    waiting(None);
                }
            }
            _ = &mut hold, if held => {
                held = false;
                waiting(None);
                // The window ended: one pass for every move it held, unless they
                // came to nothing (moved back, or a pass already carried them).
                if watcher_burst_is_own(&own_sig, &sig().await, tagged()) {
                    continue;
                }
                if !pass(false).await { break; }
                last_watch_pass = Some(tokio::time::Instant::now());
                own_sig = sig().await;
                drain_events(rx);
                fan_out().await;
            }
            res = rx.recv() => {
                if res.is_none() { break; }
                if !crate::services::sync_auto::absorb_burst(rx, cancel, times.debounce, times.poll).await {
                    return;
                }
                // Nothing a pass acts on changed since we last left the mirror: this
                // burst is our own tail (or a stat-cache refresh). Skip the pass; the
                // interval still re-checks the host on its own schedule.
                if watcher_burst_is_own(&own_sig, &sig().await, tagged()) {
                    continue;
                }
                let by_user = user_commit();
                if tagged() && !by_user {
                    let ready = last_watch_pass.map(|at| at + times.hpc_gap);
                    if let Some(ready) = ready.filter(|r| *r > tokio::time::Instant::now()) {
                        if !held {
                            held = true;
                            hold.as_mut().reset(ready);
                            waiting(Some(ready.saturating_duration_since(tokio::time::Instant::now())));
                        }
                        continue;
                    }
                }
                if !pass(false).await { break; }
                last_watch_pass = Some(tokio::time::Instant::now());
                own_sig = sig().await;
                drain_events(rx);
                if std::mem::take(&mut held) {
                    waiting(None);
                }
                // A `.git` change on the mirror = a new commit/ref move; fan the
                // committed code out to every connected worker (plan §2 trigger).
                fan_out().await;
            }
        }
    }
}

/// One background lockstep pass under the project's mutation lock
/// (`services::sync_op`) and, on the host, only over the session the user connected
/// ([`connected`]); a lock that could not be taken skips the pass. `false`
/// when the loop was stopped while it waited for the lock, or the project
/// turned remote-only meanwhile (`remote::is_remote_only_now`, read under the
/// lock the conversion writes under): no pass ran, and the loop ends.
#[allow(clippy::too_many_arguments)]
async fn guarded_pass(
    ctx: &CoreCtx,
    pool: &RemotePoolState,
    manifest: &SyncManifestState,
    auto: &AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    stopping: &std::sync::atomic::AtomicBool,
    opts: ReconcileOpts,
) -> bool {
    match crate::services::sync_op::acquire(project_id).await {
        Ok(op) => {
            if stopping.load(std::sync::atomic::Ordering::SeqCst)
                || crate::services::remote::is_remote_only_now(project_id)
            {
                return false;
            }
            let s = detect_and_sync(op, pool, manifest, auto, project_id, spec, opts).await;
            emit_status(ctx, project_id, &s);
        }
        Err(e) => eprintln!("git_peer: {project_id}: {e}"),
    }
    true
}

/// The mirror's current [`refs_signature`] — local git only, no network.
fn local_signature(project_id: &str) -> String {
    refs_signature(&probe(&Peer::Local(mirror_dir(project_id))))
}

/// Discard every watcher event already queued. Called right after a pass, whose own
/// `.git` writes are exactly what is sitting in the channel by then.
fn drain_events(rx: &mut mpsc::UnboundedReceiver<()>) {
    while rx.try_recv().is_ok() {}
}

/// Whether a debounced `.git` watcher burst changed nothing a pass acts on: the
/// mirror's signature (heads, tags, HEAD, tracked-dirty) still reads exactly as the
/// previous pass left it. True for the tail of our own writes and for git's
/// stat-cache refreshes; false for a commit, a checkout, a `git add`, a branch
/// create — anything the loop exists to notice.
///
/// `refs_only` (a host tagged HPC) leaves the tracked-dirty bit out: it flips with
/// every edit and every `git status` that notices one, and only a ref that moved is
/// worth a login node's while. Pure.
pub fn watcher_burst_is_own(sig_after_last_pass: &str, sig_now: &str, refs_only: bool) -> bool {
    let refs = |sig: &str| sig.rsplit_once('|').map(|(refs, _dirty)| refs.to_string()).unwrap_or_default();
    if refs_only {
        refs(sig_after_last_pass) == refs(sig_now)
    } else {
        sig_after_last_pass == sig_now
    }
}

/// Whether a peer's checkout *target* changed between two observations — a different
/// branch, a detach, a re-attach, or (while detached) a different commit. The one
/// thing that is deliberately **not** a move: the same branch at a newer sha, which is
/// what a commit looks like. `detect_and_sync` used to compare whole `HeadRef`s, so
/// every commit on the mirror replayed as a `git checkout <branch>` on the host —
/// harmless while both sides sat on that branch, and a silent branch switch on the
/// host (under its running jobs) whenever they did not. `None` prior → nothing to
/// compare against, never a move. Pure.
pub fn head_target_moved(prior: &Option<HeadRef>, now: &Option<HeadRef>) -> bool {
    if prior.is_none() {
        return false;
    }
    target_of(prior) != target_of(now)
}

/// The target (branch name or detached sha) a HEAD points at, if any.
fn target_of(head: &Option<HeadRef>) -> Option<String> {
    match head {
        Some(HeadRef::Branch { name, .. }) => Some(name.clone()),
        Some(HeadRef::Detached { sha }) => Some(sha.clone()),
        _ => None,
    }
}

/// One detection pass: if either side's HEAD moved since the last observed state,
/// treat it as a checkout on that side and lock the peer to the same target;
/// otherwise just fast-forward-reconcile refs. Persists + returns the new state.
///
/// `op` is the caller's project mutation lock, held until the operation ends
/// (see `off_worker`).
pub async fn detect_and_sync(
    op: crate::services::sync_op::SyncOp,
    pool: &RemotePoolState,
    manifest: &SyncManifestState,
    auto: &AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    opts: ReconcileOpts,
) -> GitPeerState {
    let (pool, manifest, auto) = (pool.clone(), manifest.clone(), auto.clone());
    let (id, spec) = (project_id.to_owned(), spec.clone());
    off_worker(Some(op), async move { detect_and_sync_on(&pool, &manifest, &auto, &id, &spec, opts).await })
        .await
        .unwrap_or_else(|_| load_state(project_id))
}

/// [`detect_and_sync`]'s body, on the thread that already left the workers.
async fn detect_and_sync_on(
    pool: &RemotePoolState,
    manifest: &SyncManifestState,
    auto: &AutoSyncState,
    project_id: &str,
    spec: &RemoteSpec,
    opts: ReconcileOpts,
) -> GitPeerState {
    // #28p D4: probing a disconnected host is six dead round trips whose failures read
    // as "the host is empty" — bail before any of that.
    if !connected(pool, project_id).await {
        return persist(project_id, disconnected_state(&load_state(project_id)));
    }
    let prior = load_state(project_id);
    let local = probe(&Peer::Local(mirror_dir(project_id)));
    let remote = probe(&Peer::Remote(spec.clone()));

    // A HEAD move is only actionable once we have a prior observation to compare to
    // (the first pass just records heads via reconcile). "Moved" means the checkout
    // *target* changed — see [`head_target_moved`] — not merely the sha: a commit
    // advances the sha of the same branch and is a fast-forward for `reconcile_with`,
    // not a checkout to replay on the peer.
    let local_moved = head_target_moved(&prior.local_head, &local.head);
    let remote_moved = head_target_moved(&prior.remote_head, &remote.head);

    // The checkout to replay on the other side, and which side made it.
    let follow: Option<(String, &str)> = if prior.local_authoritative {
        // Local is authoritative: whatever either side switched to, the host follows
        // the mirror's checkout — never the other way round. Keyed on the two targets
        // differing, not on a move, so it also settles an "Out of step" left from
        // before the switch was turned on.
        let host_target = target_of(&remote.head);
        target_of(&local.head)
            .filter(|t| Some(t) != host_target.as_ref())
            .map(|t| (t, "local"))
    } else if local_moved && remote_moved {
        // Both sides changed what they have checked out since the last look (a long
        // disconnect, two people, or two windows). There is no principled way to say
        // which side follows the other, and picking the mirror silently switched the
        // host's branch under whatever was running there. Reconcile refs only; if the
        // two targets differ, `head_mismatch` reports it and the Checkout action is
        // one click away.
        None
    } else if local_moved {
        target_of(&local.head).map(|t| (t, "local"))
    } else if remote_moved {
        target_of(&remote.head).map(|t| (t, "remote"))
    } else {
        None
    };
    let Some((target, side)) = follow else {
        return reconcile_probed(pool, manifest, project_id, spec, opts, local, remote).await;
    };
    match checkout_lockstep_on(pool, manifest, auto, project_id, spec, &target, side, true).await {
        Ok(state) => state,
        // The refused checkout may have moved either side: look again.
        Err(_) => reconcile_with(pool, manifest, project_id, spec, opts).await,
    }
}

#[cfg(test)]
mod tests;
