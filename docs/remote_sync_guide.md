# Remote projects: how syncing works

The working guide to keeping a remote (SSH) project's **local mirror** and its
**host tree** in step. `docs/context/git_sync.md` records *why* the design is
what it is; this document says *what happens*, in what order, and what to do
when the UI goes amber, orange or red. Code: `src-tauri/src/services/remote/
{remote_sync,sync_auto,sync_pool,sync_task,sync_op,sync_take_newer,worker_sync}.rs`,
`services/git/git_peer.rs`, `services/local_loss.rs` and
`src-tauri/src/commands/{sync,git_peer}.rs`; UI: `src/stores/remote/sync.ts`,
`src/components/files/{FileTree,ProjectFilesView,ProjectFilesPane}.tsx`,
`src/components/files/GitHistory.tsx` (the Lockstep bar).

## 1. The two trees and the two transports

This is the **Remote** kind. A **Remote-only** project has no mirror and runs neither engine (git, files and tabs live on the host); a Remote project becomes one with the pill's *Stop keeping a local copy…* and back with *Keep a local copy…* (`commands/remote_unpair.rs`); a Local project with *Make remote only…*.

A remote project has two real working trees:

| Side | Where | Who writes it |
|---|---|---|
| **Mirror** (local) | `~/tabtivity/projects-ssh/<name>/` by default; `extra["mirror"]` in `projects.json` overrides it; legacy fallback `<state_dir>/remote-projects/<id>/mirror/` | local agent tabs, local shells, your editor, and both transports below |
| **Host** (remote) | `host:remote_path` from the project's `RemoteSpec` | remote tabs (`ssh -tt`), anything else on the host, and both transports |

Two independent engines keep them in step. They **split the tree by git**:

| | Git lockstep (`git_peer`) | Byte-sync (`sync_auto` + `commands::sync`) |
|---|---|---|
| Owns | every **git-tracked** file (`git ls-files` in the mirror, i.e. the index) | everything else: untracked and gitignored files |
| Moves | **commits and refs**, via `git bundle` over the pooled SFTP session, then `git merge --ff-only` / `checkout` on each side | **raw bytes**, per file over SFTP, a few at once (rsync as a fast path for folder pulls) |
| Scope | the whole repo, once enabled | an explicit per-path manifest (`sync.json`) — nothing crosses unless marked |
| Reads `.gitignore`? | yes (it is git) | **no** |
| Trigger | mirror `.git` watcher (800 ms debounce) + a 12 s host poll | mirror watcher (1.5 s debounce) + a 25 s host re-stat, for auto-marked paths only |
| Conflict policy | fast-forward only; a real divergence is reported, never auto-resolved | safe direction only; a file changed on both sides is skipped and painted orange |
| Deletes locally? | yes — a fast-forward/checkout/reset drops the tracked files the incoming commit no longer has; each is logged (`local_loss.json`) and raised by the *Files changed on your local copy* dialog | never in the background; a manual pull over a locally edited or never-synced file is confirmed first and then logged |

The one rule that makes the two safe together: `sync_auto::drop_tracked` and
`commands::sync::drop_lockstep_tracked` subtract the tracked set from every
byte-sync candidate list whenever lockstep is enabled. Consequences you will
notice:

- With lockstep on, **saving a tracked file does not reach the other side until
  you commit.** Byte-sync will not carry it, and lockstep only carries commits.
- A gitignored folder (`data/`, `checkpoints/`, `.venv/`) is invisible to
  lockstep and crosses **only** if you mark it for byte-sync. That is what keeps
  host-side experiment output on the host by default.
- Turning lockstep **off** hands the tracked files back to byte-sync, with
  whatever bases the manifest recorded for them.

Both engines run only while the project's pooled SSH session is up
(`remote_connect` starts them, `remote_disconnect` stops them). A host tagged
**HPC** gets no background byte-sync and no lockstep poll: lockstep passes run on
connect and after each commit in the mirror, and the manual actions still work.

A state no pass has computed yet reads **not synced yet** (`NeverSynced`, derived:
`GitPeerState::honest`), never green; on disk it stays the older `synchronized`.

## 2. Byte-sync, step by step

### 2.1 The manifest

`<state_dir>/remote-projects/<id>/sync.json` maps a project-relative path to a
`SyncEntry`. The fields that matter:

| Field | Meaning |
|---|---|
| `selected` | the path is tracked by byte-sync (set by any pull/push, or *Sync to local*) |
| `is_dir` | a folder marker; its flags apply to the whole subtree |
| `host_size` / `host_mtime` | the **host base**: the host's stat at the last transfer |
| `local_size` / `local_mtime` | the **local base**: the mirror's stat right after that transfer |
| `last_pull_ts` / `last_push_ts` | whether (and when) bytes ever crossed; both `None` = never synced |
| `auto_sync` | the background engine keeps this path (or subtree) in step |
| `auto_off` | carve-out: overrides an ancestor's (or the project-wide) `auto_sync` |
| `excluded` | out of byte-sync entirely — skipped by auto-sync **and** by *Sync all* / *Push all* |

A transfer moves up to four files at once (`sync_pool::run_ordered`): the
remote round trips overlap, while the recording, progress and failure report
still take each file in order. Files in flight may hold at most 128 MiB (two
files of the 64 MiB cap) by their listed sizes, so small files run four wide and
a file over that runs alone. The host walk lists up to eight folders ahead at
once and still returns files depth-first in listing order (`sync_pool::walk_listed`).

A transfer records each file in the in-memory manifest as it lands and writes
`sync.json` in batches (`remote_sync::RecordBatch`: every 64 files or 2 s, and
once more before it reports), so a folder transfer does not rewrite the whole
file per file. A transfer cut off before its last write leaves at most that
batch unsaved, which reads as moved, never as clean.

A transfer whose record cannot be saved (`sync.json` unwritable, or rewritten
by the app's other process meanwhile) never leaves a base that reads clean:
`remote_sync::save_manifest_or_mark_stale` forgets the moved files' bases, in
the cache and, where it can, in the file, so they read as moved on both sides
(amber; auto-sync skips them; a push asks) until a status pass verifies their
bytes or they are transferred again. A manual pull, push or delete reports the
failure; the background engines log it.

Divergence is always judged **side against its own base**, never host mtime
against local mtime (clocks differ). For one file:

- host stat ≠ host base → *host moved*
- mirror stat ≠ local base → *local moved* (a missing mirror file that was once
  synced also counts)

### 2.2 What the colours mean

| Row state | Meaning | Where |
|---|---|---|
| green | selected, neither side moved from its base | tree badge |
| amber / **orange** | selected, host and/or mirror moved | tree badge, the *± diverged* list |
| none | not selected (or excluded) | no badge |
| `localnew` (⬆) | exists in the mirror, never synced, not tracked by git, not excluded — an upload offer | tree badge, the *new local* list |
| green, no host stat | **lockstep-owned** tracked file; in step as of the last commit | tree badge |

Status is refreshed by the `sync_status` command (on view, every 15 s while the
tree is visible, after every transfer, and after every auto-sync pass). The
store runs one pass per project at a time: asks that arrive during a pass share
the one that follows it, and a batch of transfers refreshes once, at its end. A
metadata-only amber — same bytes, drifted mtime, ≤ 1 MiB — is read on both
sides and healed to green by re-recording the base. A same-size pair read and
found different is remembered by its stats (`remote_sync::KnownDifferent`, in
memory) and not read from the host again until one side's stat moves.

### 2.3 Marking scope

Right-click a file or folder in the **Remote** tree:

| Action | Command | Effect |
|---|---|---|
| *Sync to local* / *Sync folder to local* | `sync_pull` | pull into the mirror now; marks selected and records bases |
| *Push to host* / *Push folder to host* | `sync_push` | push from the mirror now (see 2.5) |
| *Stop syncing* | `sync_mark_selected(false)` | forget the path; mirror bytes stay |
| *Auto-sync this file/folder* | `sync_set_auto(true)` | background engine keeps it in step; folder markers cover the subtree; also lifts the path's own exclusion |
| the same item again | `sync_set_auto(false)` | writes an `auto_off` carve-out (an ancestor's auto no longer applies) |
| *Exclude from sync* / *Include in sync* | `sync_set_excluded` | the strong marker: skipped by auto-sync **and** by whole-project transfers |
| *Download folder (stays excluded)* (Remote tree, and Local tree for an excluded folder) | `sync_pull` | one-off pull of an excluded folder — or one inside an excluded tree, e.g. the data an agent needs; the exclusion stays, so auto-sync and *Sync all* keep skipping it |
| *Auto-sync all* (view header) | `sync_set_auto("")` | the project-wide root marker |
| *Large folders…* (view header) | `sync_big_folders` | census of both sides; ticked folders become `excluded` |

Nearest marker wins, walking from the path's own entry up through ancestor
**folder** markers to the root `""`. So a project-wide auto-sync with `data/`
excluded and `data/configs/` auto-synced does exactly what it says.
A transfer you start on a path waives the exclusion markers **on and above**
that path (`remote_sync::is_excluded`'s `under`), never the ones below it: pulling
`data/raw` out of an excluded `data/` works, and `data/raw/cache/` excluded on
its own still stays on the host.

Auto-syncing a folder that would pull more than 200 files or 100 MB asks first
(`sync_auto_preview`); byte-sync ignores `.gitignore`, so this is the click that
could otherwise haul a checkpoint tree into the mirror. A new remote project
gets the *Large folders* census once at setup for the same reason.

### 2.4 The background pass (`sync_auto::reconcile_pass`)

Runs every 25 s and ~1.5 s after a write inside the mirror (writes under
`.git/` and `.tabtivity/` do not count — those are lockstep's and the runtime's).
Writes that never pause (a log appended every second) hold the pass off for at
most one interval, not for as long as they last.
Per pass:

1. Candidates = auto-marked files ∪ host walk of each auto folder ∪ mirror walk
   of each auto folder. Symlinks, nested repositories, `.git`, `.tabtivity` are
   never walked, and neither is a folder no auto file can be under (an excluded
   `data/`, a carved-out `.venv`: `remote_sync::auto_walk_skip`).
2. Drop anything whose effective auto is off, then drop the git-tracked set if
   lockstep is on.
3. For each candidate, stat both sides and pick the **safe direction**:

| host moved | local moved | action |
|---|---|---|
| no | no | nothing |
| yes | no | pull host → mirror |
| no | yes | push mirror → host, but only if the host still matches its base (`push_decision == Safe`) |
| yes | yes | skip; the row stays orange for you (the *take the newer copy* switch, 2.6, decides it by mtime instead) |

A file that exists on **both** sides but was never synced counts as "both
moved" (no base to compare against) and is skipped every pass. Pull or push it
once by hand to adopt it; after that it has a base and auto-sync takes over.

Files are judged and moved a few at a time (2.1). Once the loop is stopping or a
manual pull/push/delete waits for the lock, no further file starts; the files in
flight finish and are recorded, never cut off mid-file. A both-sides-changed file
the *take the newer copy* switch resolves waits until the other files are done
and is resolved one at a time, with the same checks before each; one whose
marker was turned off or excluded in the meantime is left alone.

Deletions are not propagated in the background: a file deleted on one side
sits orange until you finish the deletion from the diverged list (its
*Delete* button) or restore it from the other side.

### 2.5 Manual transfers and the confirmation

Every manual pull or push is priced first (`sync_transfer_preview`) and asks
(`SyncConfirmDialog`) with direction, scope, file count, size, how many files
land on an existing one, and **by name** the receiving-side files whose content
exists nowhere else. For a pull those are the mirror files edited since their
base, and the ones never synced that differ from the host's copy (the mirror
gained a file of the same name on its own). With no base to judge by, a
never-synced file is compared as the status pass compares (2.2): the same size
and at most 1 MiB is read on both sides, and identical bytes are not listed; a
larger file of the same size is listed unread, apart from the others, as one that
could not be compared (`notCompared`, in the preview and in the `local_loss`
record): it may be identical. "Not now" is always available.
A file an unforced push would leave alone (the host's copy changed or appeared)
is counted as left alone, never as replaced, and where the preview cannot tell a
blocked file from one deleted on the host the dialog says "up to" how many are
replaced; only the tree's push says it will ask about each, since *Push all* and
the diverged list's uploads skip and report
(`asksPerFile`, `newFiles` in `stores/remote/syncConfirm.ts`; `replacedFiles` in
`lib/remote/divergedRows.ts`, which the phone's question uses too).

**Pull** (`sync_pull`, *Sync all* in the Remote tree): host bytes over the
mirror's. For a folder, rsync is used when both ends run rsync 3.0 or later
(it needs `--protect-args`; `rsync --version` is asked once per process
locally and once per host, `remote_sync::rsync_fast_path`), fed the exact file
list the host walker produced; otherwise per-file SFTP — macOS's
`/usr/bin/rsync` (2.6.9 or openrsync) always takes SFTP. rsync lands only
what SFTP would: `-t -c --no-links --no-devices --no-specials
--max-size=<largest listed file>`, no `-a` and no recursion past the list
(`remote_sync::rsync_pull_flags`), and only a regular file no larger than the
walk listed it recorded afterwards. Any rsync error (an old
or foreign rsync refusing a flag included) falls back to SFTP. The SFTP path
gives each mirror copy the host file's permission bits through the umask (what
rsync gives a new file), so a host `0755` script stays executable; with no host
mode it keeps the mirror copy's own. Never a setuid/setgid/sticky bit, from
either side. The local
files the preview names as lost are logged. A manual pull takes files of any size: SFTP
reads one within the 64 MiB RAM cap whole and streams a larger one in 256 KiB
chunks into the staged mirror file (`remote_sync::pull_file_any_size`), refused
if it grows past its listed size or the host sends nothing for 120 s. They used
to stay on the host, so a 9 GB folder of checkpoints landed as 4 GB. Auto-sync
keeps the cap (its per-file timeout is sized for it), as does every push.

**Pull logs** (`hpc_ws_pull_logs`, the Jobs view of a project with an HPC
anchor) is not byte-sync: it copies the host's job logs over `<mirror>/logs/`
unasked, up to 64 MiB a file and 256 MiB a pull. A local log the host's one
starts with (it grew, or is the same) is replaced silently. Any other (edited
here, rotated or cut short on the host) is logged in `local_loss` as a pull's
overwrite before it is replaced.

**Push** (`sync_push`, *Push all* in the Local tree): for each file the host is
re-stat'd; a host that moved since the base **blocks** that file and returns it
as a conflict. A file whose transfer stalls for 120 s fails, and no further file
starts after it; the ones already in flight finish under their own 120 s and are
reported, and the rest are not attempted. The tree then asks per file — *keep local* (force push), *take
host* (pull), *skip* — and *skip all* drops the queue, leaving the files orange.
After *keep local* or *take host* the copy about to be written over is looked at
again (`useFileTreePushConflicts`): by the same rule (2.6) against the status as the
push left it, or, for a file the status does not compare (never synced, not
selected), by its size and time (`sync_file_meta`) against those read when the
question came up; a host copy missing there counts as gone only if the push
preview's stat confirms it. If it moved the file is left alone, if it cannot be
read the file is not touched, and both are reported in the tree's error line. The
copy taken instead may have moved on: nothing is lost by taking a log as it is by now. The
push names its conflicts without their stats, so a change to the host's copy
between the push's own check and that first read (one status pass; for a file the
status does not compare, until its question comes up) counts as how it stood.

A targeted pull or push whose every candidate was withheld (tracked by git under
lockstep, or excluded) **errors with the reason** instead of reporting success.
Whole-project transfers (`""`) may legitimately move nothing.

### 2.6 Resolving an orange file

From the *± diverged* list or the row's context menu:

- **Merge viewer** (`SyncMergeView`): mirror ⇄ merged ⇄ host, per block. On
  open it byte-compares both sides and self-resolves an identical pair.
- **Take host** for one or all: a confirmed pull.
- **Keep local** for one or all: a confirmed force push.
- **Upload** for one or all *new local* files: a confirmed push without force. A
  file that has appeared on the host since the last status is left alone and
  counted as skipped; the others transfer.
- **Delete** when one side is gone: propagates the deletion, after
  re-verifying live that the side is positively absent. For all files at once it
  asks once, up front, naming the files on each side; then the host copies go,
  then the mirror's, and a failure on one side does not stop the other.

Every take-a-side and delete above, one row's as well as "for all", is held to
what its confirmation described (an upload never forces, so it needs no second
look): after the yes, and again before the second half of a two-sided one, the
status is read anew (`readStatus`) and only rows that still stand are touched
(`splitByStanding` in `lib/remote/divergedRows.ts`). What must be unchanged is what
the act ends (`rowStamp`, which the phone's preview receipt and the tree's push
prompt use too): for a take-a-side the time and verdict of the copy **written
over**, the mirror's for *take host*, the host's for *keep local*. The copy taken may
have moved on, so a log the host keeps writing can be taken; it only has to be
there, and to have been there when asked: a confirmation with nothing to take named
nothing it replaces. A delete needs the row whole: state, both times, both verdicts. A row that
moved is skipped and counted; a read that fails, does not reach the host or is out for two minutes
touches nothing in that half and is reported.

A **file only the host holds** (*Find remote-only files*, `sync_scan_host_new`)
has no status row, so its download and delete are held to the scan instead: after
the yes the same scan runs again (the HPC question included) and only a file it
finds is touched (`splitHostOnlyByStanding`). One it does not find is gone,
tracked or in the mirror by now, so a download never lands on a local copy that
appeared before the scan. A delete also needs the size and time the list had; a
download does not, since it writes over nothing, so a log still being written can
be downloaded but not deleted. Times are whole seconds: a file replaced within the
same second by one of the same size reads as unchanged. A scan that fails, is
declined, or is out for ten minutes touches nothing; a file beyond a scan cut short
is reported as not checked. The list holds 2,000 files at most, and says so when that
or the walk's 50,000 cut it (`truncated`). The new scan replaces the list.

**Take the newer copy automatically** (checkbox at the top of the diverged
list; `sync_take_newer_get` / `sync_set_take_newer`, stored per project in
`<state_dir>/remote-projects/<id>/sync_settings.json`, off by default). With it
on, the auto pass (2.4) no longer skips a both-sides-changed file on an auto
path: the copy with the newer mtime wins, after the loser is saved under
`conflict-backups/<unix secs>/<rel>` (pruned after 30 days) and logged in
`local_loss` (*overwritten locally* / *overwritten on the host*). A deletion on
either side, a tie, a missing mtime or a copy over the 64 MiB cap is left
orange; a failed backup leaves the file untouched, and the same failed state is
not retried until a side moves. It is the one place byte-sync compares the two
machines' clocks.

## 3. Git lockstep, step by step

### 3.1 Enabling and pairing

Lockstep is **on by default** for a new git-backed remote project
(`create_project`, `extend_project_to_remote`) and toggled from the *⇄ Git sync*
button in the Git panel (`git_peer_set_enabled`). State lives in
`<state_dir>/remote-projects/<id>/git_peer.json`.

The first pass looks at both sides and picks a plan (`pair_plan`):

| Mirror | Host | Plan |
|---|---|---|
| has a commit checked out | has a commit checked out | ordinary sync (3.2) |
| has a commit | not a repo / bare `git init` | **pair**: the mirror is the authority |
| not a repo / bare `git init` | has a commit | **pair**: the host is the authority |
| neither | neither | nothing to do |

Pairing (`init_pairing`) `git init`s the empty side, ships the whole history as
one bundle, points HEAD at the authority's branch and `reset --hard`s to it,
propagates the authority's `origin` URL, and seeds the byte-sync manifest for
every tracked file so the tree reads green. Before any of that,
`pairing_conflicts` compares every file the reset would write against what is
already there: a **differing** file on the empty side **refuses the pairing**
and names the files; the *Overwrite* button (`git_peer_pair_confirm`) is the
explicit consent; what it then overwrites is logged to `local_loss` on either
side (*overwritten locally* / *overwritten on the host*), with no backup.
Identical files pair cleanly — that is the normal case when
byte-sync mirrored the tree first.

A side whose git probe could not run is never treated as empty, and a check that
could not list the files a reset would overwrite (a failed host listing, a failed
`git ls-tree`) refuses the pairing, the resolve or the restore instead of passing it.

### 3.2 A normal pass (`reconcile_with`)

Every pass is one of: the 12 s poll, a `.git` write on the mirror, *Sync now* /
*Retry*, or the pass a coordinated checkout runs. The poll's batched host probe
runs with `GIT_OPTIONAL_LOCKS=0`, like every local read: its `git status` never
takes the host's `index.lock`, so a `git add` typed on the host cannot trip on
it. (The per-command fallback for a host without a POSIX `sh`, and the status
that names the dirty files of a refusal, still run plain.) Steps:

1. **Connected?** If the pool is cold: status *disconnected*, nothing claimed,
   nothing written.
2. **Probe** both sides in one round trip each: HEAD, branches, tags, tracked
   dirty bit (`git status --untracked-files=no`: the untracked tree is not
   scanned for it), HEAD subject, and the branches checked out in linked
   worktrees. The pass reuses the snapshots its checkout detection just took.
3. **Early-out** when the last pass was green and neither side's ref signature
   (refs + HEAD + dirty bit) changed. `Sync now` bypasses it.
4. **Transfer mirror → host, then host → mirror.** Each leg: thin bundle of the
   source's branches and tags, minus the shas the dest already has and the
   source knows; SFTP it across; `git fetch` it into `refs/tabtivity/incoming/*`;
   classify each branch (`decide`) and apply:

| Classification | Applied as |
|---|---|
| in sync | nothing |
| missing on dest | `update-ref` (create) |
| dest can fast-forward, branch checked out there | `git merge --ff-only` (refuses on a dirty tree or an untracked collision, unless the edits are byte-identical to the incoming commit) |
| dest can fast-forward, branch not checked out | `update-ref` with old-value guard |
| dest is ahead | nothing (the other leg carries it) |
| diverged | reported; the peer's tip is parked at `refs/tabtivity/peer/<branch>` so you can merge by hand |

   A branch checked out in a **linked worktree** on the dest is left alone and
   reported, but only when the pass would actually have written it.
5. **Status**: pairing refused → red with the file list; any branch diverged →
   red "Diverged: …"; a refused fast-forward → red with git's own message; refs
   all equal but the two HEADs on different targets → red "Out of step" (no
   side is guessed); otherwise green.

The tracked files a fast-forward changed on the *mirror* are re-stamped in the
manifest (`restamp_after_checkout`) and, if any were deleted, logged.

### 3.3 The blocked fast-forward and what clears it

`git merge --ff-only` refuses to overwrite an **untracked** file even when the
bytes are identical. That is exactly what a byte-synced copy that got ahead of
its commit looks like, so the pass retries after removing only files that are
provably harmless: byte-identical to the incoming blob (`hash-object` vs
`rev-parse <sha>:<path>`), or a stale byte-synced copy whose content git already
holds as an object. One file that is neither, and nothing is touched — the
status names it. Your options: commit it, move it, or delete it, then *Retry*.

The same goes for **tracked** files with uncommitted edits git also refuses over:
when every one is byte-identical to the incoming commit (and nothing else is staged
there), the pass stages them and fast-forwards; if one differs, the status names it.

### 3.4 Checkouts

A branch switch on either side is replayed on the other
(`detect_and_sync` → `checkout_lockstep`): byte-sync is paused, refs are
reconciled so the peer has the commit, the peer runs a **guarded**
`git checkout <target>` (never `-f`), tracked-file bases are re-stamped, and
byte-sync resumes. What counts as a switch is the **target** changing — another
branch, a detach, a re-attach, or another commit while detached. A commit on the
same branch is a fast-forward, not a checkout, and never moves the peer's HEAD
to a different branch. If **both** sides switched since the last look, nothing
is replayed; the pass reports "Out of step" and the Git panel's checkout does
the move you choose.

A peer with uncommitted tracked changes refuses the checkout; the status
carries git's message. Commit or stash there, then *Retry*.

### 3.5 Divergence: Use local / Use remote / by hand

When both sides committed on the same branch:

- **Use local** / **Use remote** (`git_peer_resolve`): the chosen side wins;
  every diverged branch, and every branch where the loser is ahead, is reset
  to the winner's commit after the overwritten tip is saved to
  `refs/tabtivity/backup/<ts>/<branch>`. A checked-out loser branch is
  `reset --hard` (the mirror side logs what that deleted). The reset is refused
  if the loser has **uncommitted changes to tracked files**, or if an
  **untracked** file on the loser differs from the incoming tree — neither was
  ever a git object, so no backup could cover them. A backup, reset or fetch
  that fails is reported with git's message; it is never counted as applied.
- **Local wins** (opt-in per project, beside the Git sync toggle): commits travel
  mirror → host only. Each pass fast-forwards the host; a branch the host moved
  on its own is handled like *Use local* (backed up, reset, same refusals), and
  a branch switch on the host is undone by checking the mirror's branch out
  there. Host commits never come back to the mirror.
- **Resolve in terminal**: opens a shell in the mirror; the host's tip is at
  `refs/tabtivity/peer/<branch>`, so `git merge refs/tabtivity/peer/main` or a rebase
  works as usual, and the next pass fast-forwards the host.
- **Backups**: lists both sides' safety refs and restores one; a restore backs
  up the current tip first and deliberately leaves the sides diverged for you
  to resolve with the authority you meant. Backups are pruned to the newest 20
  or 30 days, never the newest one.

### 3.6 Self-triggering, and why the pill sometimes flickers

Each pass writes inside the mirror's `.git` (bundle, incoming refs, fetched
objects), which is the same directory the watcher observes. A burst that leaves
the mirror's ref signature exactly as the previous pass left it is treated as
the pass's own tail and skipped; the 12 s poll still covers anything real that
arrives in that window. Byte-sync's watcher ignores `.git` and `.tabtivity`
altogether.

## 4. Workers (multi-host)

Extra compute hosts receive the **mirror's** current HEAD one way
(`worker_sync`): bundle → SFTP → `git fetch` → `reset --hard FETCH_HEAD`,
never `git clean`. The worker's git runs hardened like lockstep's host git
(`git_peer::hardened_remote_script`): the worker repo's hooks and
`core.fsmonitor` program do not run on a code sync. Before reset, a collision check refuses incoming paths that
would overwrite untracked outputs, including ignored files and file/directory
replacements; it guards every apply, the full-bundle fallback included. The
check and reset are separate operations; pause output writers while syncing to
avoid a new collision after the check. An incremental bundle excludes the
worker's last synced commit; when that comes out empty although the mirror's
HEAD is a different commit (the mirror was reset backwards), the full bundle is
sent, so the worker moves back with it and its record stays true. Triggered on
worker connect, on every commit the lockstep watcher sees (so it needs lockstep
enabled), and by *Sync code now*; a fan-out pushes to all its workers at once
(each has its own session, bundle and record). The manual action sends a full bundle even at
an unchanged source HEAD to repair tracked worker drift. A removed repository is
rebuilt only when existing files do not collide with incoming code. A
shared-filesystem worker gets nothing —
it already sees the primary's folder. *Pull outputs* is the only worker → local
byte path, into `<state_dir>/remote-projects/<id>/outputs/<label>/`, never
into the mirror.

## 5. Where things live

| Path | What |
|---|---|
| `<state_dir>/remote-projects/<id>/sync.json` | byte-sync manifest |
| `<state_dir>/remote-projects/<id>/git_peer.json` | lockstep state (enabled, status, last observed heads, early-out signatures) |
| `<state_dir>/remote-projects/<id>/sync_settings.json`, `conflict-backups/<secs>/` | the *take the newer copy* switch; the copies it replaced (30 days) |
| `<state_dir>/remote-projects/<id>/local_loss.json` | what lockstep/sync destroyed on the mirror or overwrote on the host, until acknowledged |
| `<state_dir>/remote-projects/<id>/workers/<host>.json` | each worker's last pushed head |
| `<mirror>/.git/tabtivity-lockstep.bundle`, `<host>/.git/tabtivity-lockstep.bundle` | transient bundle files, removed after each pass |
| `refs/tabtivity/incoming/*` | transient fetch namespace on the receiving side |
| `refs/tabtivity/peer/<branch>` | the other side's tip while a branch is diverged |
| `refs/tabtivity/backup/<ts>/<branch>` | tips overwritten by a resolve, pairing or restore |

## 6. Symptom → cause → fix

| You see | Usual cause | Do |
|---|---|---|
| a saved edit is not on the host | the file is git-tracked and lockstep is on | commit it |
| a host-side output folder appeared in the mirror | it is (or is under) an auto-synced folder; byte-sync ignores `.gitignore` | *Exclude from sync* on it |
| orange row, both sides changed | real conflict | merge viewer, or take one side |
| orange row for a file you deleted | one-sided deletion is never propagated automatically | *apply delete* or restore |
| ⬆ "new local" on a file the host already has | never synced on either side, so no base | push it once (accept the conflict prompt) or pull it once |
| lockstep red: *untracked file(s) on the peer differ* | a file byte-synced or created before its commit, with different content | commit, move or delete it on that side, *Retry* |
| lockstep red: *Diverged* | both sides committed | Use local / Use remote / merge in terminal |
| lockstep red: *Diverged: … — Sync … failed: bundle fetch failed* | the transfer itself broke, so ancestry couldn't be checked | fix what git names; Use local cannot help until the fetch works |
| *Refusing: the host has uncommitted changes to N tracked file(s)* | Use local / Local wins would `reset --hard` over them | commit or stash them on the host, then Retry |
| lockstep red: *Out of step* | the two sides sit on different branches and no side is authoritative | pick a branch in the Git panel; that checkout replays on the peer |
| lockstep red: *Pairing would overwrite N file(s)* | the empty side already holds differing files | inspect, then *Overwrite* if they are disposable |
| lockstep *disconnected* | the pool is cold | reconnect; nothing was claimed or written |
| *Files changed on your local copy* dialog | a fast-forward, checkout, reset, or confirmed pull removed or overwrote mirror files | read the entry; git-side losses name the restore command |
| pull/push of one file "did nothing" | it is lockstep-owned or excluded — the command now says which | commit it / include it |
| an auto-synced big file stays orange | auto-sync moves at most 64 MiB per file | pull it by hand (no cap) |

## 7. Verifying a change

Unit tests cover the pure decision functions (`cargo test git_peer`,
`sync_auto`, `remote_sync`, `commands::sync`). The I/O orchestration is only
proven live: `src-tauri/examples/lockstep_drv.rs` drives the same service
entry points the commands call against a real host —

```bash
TABTIVITY_PROJECT=<project-id> cargo run --example lockstep_drv -- <script>
```

— and `docs/git_lockstep_case_matrix.md` is the case list it walks. Point it at
a scratch project; it mutates both trees.
