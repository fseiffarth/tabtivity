---
id: sync
title: Syncing remote projects (Git sync and file sync)
keywords: [sync, Git sync, file sync, lockstep, byte-sync, mirror, remote, git, commit, conflict, orange, diverged, push, pull, auto-sync, exclude]
related: [remote-projects, git]
---

A remote project has two working trees: the **mirror** on this machine and the
**host** folder on the remote machine. Two engines keep them in step, and they
split the files by git.

## The two engines

| | Git sync | File sync |
|---|---|---|
| Owns | git-tracked files | everything else (untracked, gitignored) |
| Moves | commits and branches | raw file bytes |
| Scope | the whole repo, once enabled | only paths you mark |
| Reads `.gitignore` | yes | no |
| Conflicts | fast-forward only; a divergence is reported, never auto-resolved | a file changed on both sides is skipped and shown orange (unless *Take the newer copy automatically* is on) |

Both run only while the project is connected. On a host tagged HPC nothing runs
on a timer: Git sync runs when you connect and after each commit you make here,
file sync only when you ask for it. The Git view says **not synced yet** until a
first sync has seen both sides, and on an HPC host **N commits not on the host**
when commits made here have not crossed.
A remote-only project (Keep a local copy off) and a VM project have no mirror,
so neither engine runs and there is nothing to sync; see `remote-projects`.

## The rule to remember

With Git sync on (the default for a new git-backed remote project), **a saved
edit to a tracked file reaches the other side only after you commit it.**
File sync will not carry tracked files. This is by design.

## Git sync

(Earlier versions called this *lockstep*.)

- Toggle it with **⇄ Git sync** in the file panel's Git view.
- On first pass it pairs the two sides: the side with commits becomes the
  authority. If the empty side already holds differing files, pairing stops
  and names them; **Overwrite** is the explicit consent.
- Branch checkouts replay on the other side.
- When both sides committed (**Diverged**): choose **Use local**, **Use
  remote**, or **Resolve in terminal** (the other side's tip is at
  `refs/tabtivity/peer/<branch>`, so `git merge` or a rebase works). Overwritten
  tips are backed up under `refs/tabtivity/backup/…` and can be restored from
  **Backups**.
- When a fast-forward is blocked because the other side holds untracked files
  that differ from the commit about to arrive, Git sync stops and names them.
  **Back up and replace** moves those untracked copies into a git stash on that
  side (nothing is deleted) and lets the commit write its version.

## File sync

(Earlier versions called this *byte-sync*.)

Right-click a file or folder in the remote tree:

- **Sync to local** / **Push to host** — transfer now.
- **Auto-sync this file/folder** — keep it in step in the background.
- **Exclude from sync** — skip it everywhere, including "Sync all".
- **Stop syncing** — forget the path; local bytes stay.

The view header has **Auto-sync all** and **Large folders…** (a census that
lets you exclude big trees). Auto-syncing a folder that would pull more than
200 files or 100 MB asks first. Every manual transfer shows a confirmation with
direction, file count, size and which files would be overwritten. On a pull, a
local file never synced before that is over 1 MB and as big as the host's is
listed as not compared: it may be identical or not. A push says
how many files changed on the host and will be left alone: pushing from the file
tree then asks about each one, the other buttons skip them and say how many.
When you answer **Keep local** or **Take host**, the copy about to be replaced is
looked at once more: if it changed since the push, the file is left as it is and
counted as skipped, and one that cannot be checked is not touched. The copy you
chose is taken as it is by then, so a log that keeps growing on the host can be
taken.
Transfers run a few files at a time, so a big folder moves faster than one file
after another; progress and results still list the files in order.

**Take the newer copy automatically** is a switch at the top of the **± diverged**
list, off by default and per project. With it on, auto-sync resolves a file that
both sides changed by keeping the copy with the newer modification time. It
saves the other copy first (kept 30 days) and lists it in the "Files changed on
your local copy" report as *overwritten locally* or *overwritten on the host*.
It only touches files auto-sync covers; a file deleted on one side or two equal
times stay in the diverged list. It trusts both machines' clocks, so check
them before relying on it.

**Take the newer copy for all** (a button on the **± diverged** list) settles every
diverged file in one go: the remote copy where the host is newer, the local one
where the mirror is; a file deleted on one side is skipped.

**Delete for all** (the bin above the **± diverged** list) finishes every
one-sided deletion: a file you deleted locally goes from the host too, and one
deleted on the host goes from the mirror. It asks once, before anything is
deleted, and names the files on each side; **Cancel** deletes nothing.

**Files that change while you decide.** After you confirm one of these buttons,
**Host** or **Local**, or one file's own arrow or bin, the files are checked once
more. A file whose copy about to be replaced or deleted changed since the list was
read is left as it is and counted as skipped; look at its row and decide again. The
copy you chose is taken as it is by then, so **Host** works on a log that a job
keeps writing. A deletion needs both sides as they were. If the host cannot be
checked, nothing is transferred or deleted, and the list says so.

**Files only on the host.** **Find remote-only files** (the magnifier in the
**± diverged** list) scans the host once and lists the files the local mirror has
never had, to download or delete. After you confirm, the host is scanned once
more, and the list then shows the host as it is now. A download takes each file
as it is by then, so a log that is still being written comes down too (one over
64 MB only if it does not grow while it is copied); a file that vanished or
reached the mirror since is left as it is and counted as skipped. A
delete also skips every file that changed since the list was read, so a log that
is still being written can only be deleted once it is quiet. If the scan fails,
nothing is downloaded or deleted. On a host tagged HPC the second scan asks
again, like the first.

**Which side is newer.** The merge viewer for a diverged file shows each side's
modification time (or, for a tracked change, its commit or save time) and marks
the newer side, saying whether that is because only that side changed since the
last sync or because it was modified later. The two machines' clocks may differ a
little.

**Hand a conflict to an agent.** **Hand to an agent** (one file in the viewer,
or **Hand N to an agent** for the list) exports both versions of each
conflicting file, and a `CONFLICTS.md` that says which is which and which side is
newer, into a folder in the project's agent home, outside the project; the
project and the host are not touched. Then pick an open local agent tab to
receive the prompt, open a new agent tab with it (choose its agent), or **Copy
prompt**; **Show folder** opens the export. The agent writes each merged file to
`resolved/` there. Back in the viewer, **Load resolved** puts the agent's
version into the Result column for you to review; nothing is saved or synced
until you press **Resolve**. If the copies changed since the hand-over, the
viewer says so.

Git-tracked files are Git sync's job: when a transfer would only have tracked
files, the sync dialog says they reach the other side as commits (committed
ones with the next Git sync, local edits once you commit them) and offers
**Sync Git now**.

## Colours in the file tree

- **green** — in step.
- **amber / orange** — one or both sides changed. Orange files appear in the
  **± diverged** list: open the merge viewer, or take the host's or keep the
  local version.
- **⬆ new local** — exists only in the mirror and was never synced; an upload
  offer.

## Common situations

| You see | Do |
|---|---|
| A saved edit is not on the host | commit it (the file is tracked) |
| A host output folder appeared locally | **Exclude from sync** on it |
| Orange row, both sides changed | merge viewer, or take one side |
| Orange row for a file you deleted | apply the delete, or restore it |
| Git sync red: *Diverged* | Use local / Use remote / resolve in terminal |
| Git sync red: *Out of step* | pick a branch in the Git view |
| "Files changed on your local copy" dialog | a sync step removed or overwrote mirror files; read the entry — git-side losses name the restore command |

## Workers

Extra compute machines with a synced copy receive the mirror's current commit,
one way, tracked files only; their untracked outputs survive. **Pull
outputs…** is the only way back. Shared-folder workers need no sync. See
`remote-projects`.
