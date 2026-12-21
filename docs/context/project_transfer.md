# Full project export / import

Moving one Tabtivity project to another computer. Backend:
`src-tauri/src/commands/project_transfer.rs`. UI:
`src/components/projects/ProjectExportDialog.tsx` (pill menu → "Export
project…") and `src/components/projects/ProjectImportBundleDialog.tsx`
(＋ menu → "Import Project File").

## Why it exists

A project is not a folder. Copying the folder to a second machine and importing
it there gives you the files and **nothing else** — every question Tabtivity ever
asked about that project has to be answered again, because the answers live in
four other places, all keyed by project id:

| What | Where it lives |
|------|----------------|
| git label, remote spec, compute hosts, container spec, interpreter, run host, categories, panel prefs | `projects.json` entry |
| description, created-at, default apps, everything else descriptive | `<dir>/project.json` |
| tab layout, active tab, agent session ids | `<state_dir>/sessions/<key>/terminals.json` |
| time tracking | `<state_dir>/time_summary.json` |
| box membership | `<state_dir>/boxes.json` |

Export packs all five; import puts them back and re-points every path. On
request it also packs a sixth: the project's agent conversations (below).

## The bundle

A `.tabtivityproj` file is a zip (the `zip` crate was already in the tree for
`commands::fs`'s dropped-archive extraction):

```
tabtivity-export.json   the manifest — everything that is not a file
dir/…                a local project's folder
state/…              a remote project's local state dir (project.json only)
mirror/…             a remote project's local mirror tree
agents/home/…        the conversations in the project's agent home (opt-in)
agents/local/…       the same from its local-model home
```

The extension is distinct from `.zip` on purpose: a bundle that lands inside a
project tree must not be double-clicked into `extract_archive`.

`format` in the manifest is checked on import and a **newer** bundle is refused
rather than read partially. Dropping a section an older build does not know
about is exactly how a "full" export quietly stops being full. A bundle is
written in the oldest format that holds what it carries (`format_for`): format
2 added `agents/`, so only a bundle that carries conversations is 2, and every
other export stays readable by the builds before it.

## The trust split — the one design decision here

The manifest is written by Tabtivity. But a bundle is a *file*: it can be mailed,
dropped in a shared folder, fetched from anywhere. So "written by Tabtivity" is a
claim, and import treats the whole file as untrusted:

- the tab layout goes through the same sanitizer a cloned repository's does
  (`terminal_service::adopt_untrusted_session` → `sanitize_tab_layout`): a tab
  naming a command this installation does not know keeps its label, kind and
  cwd but loses its `cmd`, `resumeArgs`, `env`, `location` and `sessionId`;
  every tab, known command or not, loses its `env` and `embedExec`
  (`sanitize_untrusted_layout`, gap 17) — the window rebuilds `TAB_UID` from
  `sessionId` and a custom agent gets its `settings.json` env back;
- `open_apps` — a list of host commands launched on every activation — is
  dropped outright, upholding the invariant that it is never adopted from
  anywhere outside the state dir;
- the same session fields are stripped from the imported `project.json`, so a
  later `adopt_folder_tab_layout` cannot smuggle back what import refused;
- `project.json` is **rewritten from the manifest**, not adopted from the
  unpacked tree — it is read back for the container spec and the interpreter,
  and the tree half of a bundle is attacker-controlled like any project folder;
- zip entries are confined with `enclosed_name`, and symlink entries are created
  only **after** every directory and file, so a link in the archive can never
  become the path a later file is written through.

What import adopts from the registry entry is an **allowlist of descriptive
keys** (`project_transfer::ADOPTED_KEYS`, applied by `adopt_imported_entry` to
the entry and to the `project.json` twin alike): the address of the project
(`directory`, `mirror`, `remote`, `compute_hosts`), `git_type`/`git_provider`/
`git_profile_url`, `description`, `categories`, `color`, `icon`, `favorite`,
`weight` and the time/stat fields. An unknown key — one a later build adds
included — does not travel. This replaced a drop-list (gap 74): the old
reasoning "none of those fields is executed by importing" was wrong, because the
registry entry is the record Tabtivity trusts for what runs and where. Reset,
with a note in the import result (`ImportBundleResult.notes`, words in
`transfer.note.*`, shown by both import dialogs, only when something was reset):

- `auto_connect` and `key_auth` on the primary and every worker (`connectReset`;
  the OpenVPN block and its `auto_connect` still go with `vpnDropped`). Together
  they make the app dial the author's host at launch with `BatchMode` and
  `accept-new`; the user turns them on again here.
- `sandbox` comes in `enabled: false` with `dockerfile`, `image` and
  `spec_source_hash` cleared (`sandboxReset`), keeping the resource caps and a
  `network` of `bridge` or `none`. The `scope` goes back to the default (every
  tab) and any other network name back to the default bridge
  (`sandboxPolicyReset`): both are how far the author wanted this machine's
  container to reach, not descriptive. A matching hash would answer the O#143
  "docker build runs RUN as root" confirm in advance.
- Every `compute_hosts` entry's `sync_code` is written `false` (`syncCodeReset`;
  absent reads as on): a connected worker with it on gets the project's tracked
  code pushed to the author's host.
- `git_push_mcp` (level and protected list, `pushReset`) and `schedule_mcp`
  (`scheduleReset`) are removed, i.e. the default level. The *export* still
  keeps the push level (a bundle moved between one user's machines) and drops
  only the confirmations.
- `python_interpreter` (`interpreterReset`: Run executes it, and the path
  rewrite would point it into the unpacked tree), `default_apps`, `agent_fence`,
  `remote_control`, `hpc` and `run_host` are dropped without a note.

The remote spec's host is kept (it is what the project is); the connect flag is
the part that needed the user. Everything that remains is still not executed by
importing: the user has to switch to the project and press something.

## What deliberately does not travel

- **Phone access** (`MOBILE_ACCESS_KEY`, its per-phone list
  `MOBILE_DEVICES_KEY`, and the access key's old-brand spelling). Mobile
  access is consent given on one machine to the phones paired with it, and a
  per-phone list names device ids that mean nothing elsewhere. Export strips
  them from the manifest's entry and import drops them from the entry and the
  rewritten `project.json` (`project_transfer::mobile_keys`) — before this,
  import adopted the entry's extras wholesale, so a bundle exported with
  Mobile on opened the project to every phone here without being asked.
- **Passwords and access tokens.** They live in the OS keychain keyed by host
  (`services::remote_credentials`), never in a file Tabtivity writes. The remote
  spec travels; the secret is re-entered on the far side. The export dialog says
  so before the file is written.
- **Host-bound sync state** (`sync.json`, `git_peer.json`). Both describe a
  relationship between *this* machine's mirror and a host. Carrying them to a
  different mirror produces the false-green failure
  `commands::projects::clear_host_bound_state` documents: `push_decision` sees
  `ever_synced = true` against a file that is not there, refuses to push, and
  the file tree paints it green. A remote import therefore starts with no sync
  history at all. The remote state dir is packed by **allowlist**
  (`REMOTE_STATE_FILES`), not skip list, so a file dropped beside them later
  does not start travelling because nobody remembered to exclude it.
- **`host_bound/` markers**, which pin a tab to a machine that is not the
  destination. They live under the session dir and are not packed.
- **A project VM's overlay disk.** So a VM project is refused up front
  (`export_blocker`) rather than exported into something that cannot boot.

## Agent conversations

A project's agents keep their conversations in its agent home
(`<state_dir>/agent-homes/<key>`, `services::agent_home`), not in the tree.
Without them the tab layout carries session ids that resume nothing on the far
side. The "Agent conversations" switch is **off by default**: a transcript holds
whatever the agents read or printed, secrets included.

What travels is an allowlist, `services::agent_history::ROOTS`: per CLI, the
folders and files that hold conversations — Claude's `projects/` (transcripts
and the per-folder `memory/`), Codex's rollouts, `session_index.jsonl` and
thread store (`state_<n>.sqlite`), Copilot's `session-state/`,
`session-store.db` and prompt history, OpenCode's `opencode.db`, the
`blobs/` folder its media rows name (one file per sha256), old JSON `storage/`
and prompt history, Gemini's and Qwen's `tmp/<project>/chats` and
logs (never `tmp/bin`, which holds a downloaded ripgrep), Antigravity's
conversations, Cursor's `chats/`, Droid's `sessions/` (minus each session's
`.settings.json`, which holds its autonomy level), and the session folders of
Pi, CodeBuddy, Kimi, Cline, Continue, Goose, Vibe and Auggie. Everything else
in a home — logins, settings, hooks, MCP servers, skills — is what an agent
tab runs or signs in with and never travels, in either direction; the
allowlist is checked again on import against the bundle's own entry names.
A root a home does not have contributes nothing. Layouts checked against a
live home (2026-10-12): Claude, Codex, Copilot, OpenCode, Antigravity; the
rest follow each CLI's docs and are tagged untested (`transfer.agentHistory`).

**Databases are never copied byte for byte.** A CLI writes its store while an
export runs, with the newest pages in a `-wal` beside it. The file and its WAL
are copied through `home_io` handles into a private scratch dir under the
state dir (copied again if they change meanwhile), opened there, emptied of
every table not listed as conversation (`agent_history::DATABASES`: OpenCode's
`account`, `credential`, `control_account`, `session_share` and `permission`
rows and its `job` table, Codex's remote-control enrollments, Copilot's skill proposals), and
written out with `VACUUM INTO` — one consistent file, no sidecar, no freed
page still holding a deleted token. Import strips again (a crafted bundle must
not plant an account the user's agent would then sign in with) and blanks
OpenCode's per-session permission grants. Every connection to such a file has
triggers off, the defensive flag on and the schema untrusted, so re-pointing a
row never runs the file's own SQL. Codex's `thread_history_<n>.sqlite` is left
behind on purpose: it indexes the rollouts by byte offset, re-pointing a
rollout moves those offsets, and Codex rebuilds it.

Export reads the home through `home_io` handles (an agent may be rewriting it;
a link swapped in is refused, and links are never carried). Import writes only
regular files the allowlist names, through the same handles, never over a file
already there, and caps one file at 1 GiB.

Paths are re-pointed — project folder, mirror, both homes — in three places:
inside each file (`.jsonl` line by line, a line naming none of them staying
byte-identical; `.json` whole, object keys included; `.yaml` as text), inside
every text cell of a database, and in the name of the folder a CLI files a
project's sessions under (`agent_history::repoint_rel`): a slug of the path
(Claude, CodeBuddy, Droid — a `-` matches any non-alphanumeric character,
which covers older Claude encodings), Pi's `--path--`, or a hash of it
(SHA-256: Gemini, Qwen; MD5: Cursor, Kimi). A path is replaced only where it
stands whole, so `/a/proj` never rewrites `/a/project`. Binary formats
(Antigravity's protobufs, Cursor's blobs) travel as they are. The memory in
`memory/` is instructions in the same trust class as a `CLAUDE.md` in the tree
itself, which a bundle carries anyway.

Not carried: `.claude.json` (folder trust must be re-granted here), Claude's
`file-history/` (rewind snapshots), OpenCode's `snapshot/` git store, Codex's
memories and logs, and the stores of CLIs whose layout is not known here
(Kilo, Grok, Junie, Amp, OpenClaw, Muse, Plandex, SWE-agent). Aider, Crush and
mini-SWE-agent keep theirs inside the project folder, which travels anyway.

## The host's copy

A remote project has two copies of its tree: this machine's mirror (what has
been synced down) and the host's. The dialog's "Pack the files from" picks
which one becomes `mirror/`; import treats both alike, and the manifest
records `mirrorFromHost`. The host's copy is offered only while the project is
connected — an SSH command against a dead session can hang the dialog — and is
measured only once picked (`preview_host_export`, one `run_remote_script` of
`du`/`find`: apparent bytes with GNU `du -b`, 1 KiB blocks on BSD/macOS).

Export streams it: one `tar -cf - .` over SSH, read by `services::tar_stream`
(ustar, GNU long names, pax headers, base-256 sizes; every header's checksum
checked) straight into the zip, with nothing landing on this machine's disk but
the bundle. A connection that breaks mid-archive fails the export rather than
packing a shorter tree; what the host's `tar` says it could not read lands in
the skip report; a hard link is copied from the member already in the bundle.
The host is asked to leave out `./.git` and the always-rebuildable names, and
the same filter runs again on the stream for nested ones. Folders whose
rebuildability needs a proof (`build`, `dist`, `target`, venvs) travel from
the host: an archive arrives in no order that could show the tool beside them.
Both calls are user gestures (`ssh_common::user_dial`). The stream is the
host's to shape, so `pack_tar` bounds it (`PACK_LIMITS`, gap 86): every header
counts against 200 000 entries and every file byte (a hard link copied from the
bundle included, since the zip stores a full copy) against 32 GiB — the
`tree_copy` limits. The `links`, `carried` and `skipped` collections
hold one item per entry, so the entry bound bounds them. The pruned folders sit
in a component trie (`PrunedDirs`), so a lookup costs the length of the path,
not a rescan of every pruned folder per entry. A hit fails the export
and the staged bundle is dropped, like any other export error.

The user's own copies (`projects::copy_tree_core`: archive, move the mirror,
Duplicate, the Remote -> Remote-only move-out) do not use these caps. They copy
regular files only through no-follow handles, skip pipes and sockets, create a
destination file `O_EXCL | O_NOFOLLOW` (refusing a link or FIFO there), fail on
an unreadable file and never remove the source after a failed copy, but have no
entry or byte cap (the user's decision, 2026-11-05: a `target/` or `node_modules/`
passes 200 000 entries); the depth cap stays, as it bounds recursion.

## Nothing left out without a word

The walk visits every entry it cannot carry as `TreeItem::Skipped` — an
unreadable folder or file, a FIFO/socket/device (reading a FIFO would hang the
export), a folder past `MAX_DEPTH`, a link inside an agent home. The preview
counts them, the export report names them (`skipped`, capped at 200, plus
`skippedCount`), and the manifest records the count so the import dialog says
the bundle is short. Files are opened with `home_io::open_regular` (no link at
the last component, no blocking open) and streamed into the zip, never read
whole into memory; a read that fails partway takes its entry back out
(`abort_file`) and is reported.

## Sizes, and why the dialog has toggles

"Export the project" has no single right answer. A tree with a 3 GB
`node_modules` and a 900 MB `.git` is mostly things the far side can rebuild or
re-clone. So `preview_project_export` walks the tree once and classifies every
file as plain / git / rebuildable (`Class`, sticky on the way down — a
`node_modules` inside a `.git` is still history), and each switch in the dialog
shows what it costs. The estimate updates live; nothing is written until the
save dialog returns a path.

`REBUILDABLE_DIRS` is a near-twin of `commands::search`'s and `commands::fs`'s
skip lists and deliberately not shared with them: those two also skip `.git` and
`.tabtivity` unconditionally, and both of those must be exportable.

The skip is on by default, so a name alone is not enough: `build`, `dist`,
`target`, `.cache` and `venv` are often the user's own work (a paper's build
output, a release). Each entry carries a `Proof` — the tool's manifest beside
the folder (`package.json`, `Cargo.toml`, `pyproject.toml`, …) or its marker
inside (`pyvenv.cfg`); only unambiguous names (`node_modules`, `__pycache__`, …)
match by name. The preview lists every matched folder with its size
(`rebuildable_dirs`), and the dialog lets the user untick one to carry it
(`keep_rebuildable`).

## Identity on the far side

The exported project **id is reused** when it is free. That is what makes a
moved project the same project: its agent session directories, its time history
and any box that still lists it all key off the id. When the id is already
registered here (importing a copy beside the original) a fresh one is minted and
the dialog says so.

Paths are re-pointed with `storage::rewrite_path_prefix` — the same function the
folder rename uses — over the registry entry, the `project.json` and the session
layout, so a tab's cwd follows the folder instead of naming a directory that
exists only on the other machine. An absolute path *outside* the project folder
(a pinned conda interpreter, a data mount) cannot be re-pointed and does not
survive the move; relative ones do.

Box membership travels as **names**, not ids — an id means nothing elsewhere.
A single project's import joins boxes that already exist here and reports the
names that matched nothing. It never creates a box: a box is a meta-project with
its own folder and agent docs, and a file should not be able to add entries to
the strip. Only a project set exported *from a box* may create one, with the
user's tick (next section but one: "A whole box").

Time is merged, not added: a day is raised to the imported figure and a day this
machine already recorded more on keeps its own number, so re-importing the same
bundle twice cannot double a total.

## Several projects at once: project sets

"＋ → Export Projects…" (`ProjectSetExportDialog`) writes a **project set**
(`commands/project_transfer/set.rs`): a zip of whole bundles, one per
project, plus `project-set.json` naming them. Each member is exactly what
"Export project…" writes; the set adds no layout of its own, so every
guarantee above holds per member without being restated.

- Members are **stored**, not deflated again (a bundle is already a zip), so
  each one's bytes sit contiguous in the set. Import reads a member in place
  through `set::FileWindow` (a seekable byte range of the set file); nothing
  is unpacked to a temp file. `member_window` refuses any member that is not
  stored plainly, not listed in the set manifest, or not one level under
  `projects/`.
- Export writes each member into a temp dir beside the destination, copies it
  into the staged set and deletes it: one member's worth of extra disk at a
  time. The destination, that temp dir and the staged set are all excluded
  from every walk (`export_project_excluding`), because a set saved inside
  one of its projects would otherwise pack itself. (The same rule now covers
  the single export's own staged file.)
- One project failing (an unknown id, a VM, an unreadable root) is reported in
  `ExportSetReport.members` and the others still go in; only a set that ends
  up empty is an error.
- The switches are shared. A mirrored remote project packs its local mirror,
  a remote-only one its host's copy while connected (`host_copy`) and only its
  settings otherwise; single rebuildable folders and a mirrored project's host
  copy stay choices of the single export.
- The set uses the bundle's extension, so the one "Import Project File" picker
  opens both: `inspect_project_bundle` answers `{kind: "project"}` or
  `{kind: "set"}`, and a set hands over to `ProjectSetImportDialog`, which runs
  the single `import_project_export` once per ticked member (`member` in the
  request), in turn. Local members land in one parent folder, remote working
  copies in another; a failure is named and the rest still land.
- The set manifest's member list is informational: what import trusts about a
  member comes from that member's own bundle manifest.

## A whole box

"Export box…" (box ⋯ menu) is a project set whose manifest also records the box
(`box` key in `project-set.json`; the format number stays 1, an older build
imports the members only). The box's own state is one more **stored** entry,
`box/box.<ext>`, an inner zip with `box-export.json`, `folder/…` and
`agents/home|local/…` (`project_transfer/box_section.rs`), read in place through
a `FileWindow` like a member. Plan and decisions: `docs/box_export_plan.md`.

- **What travels**, each part behind the set dialog's own switch: the box
  folder's files (minus the member links, their manifest and the generated agent
  doc block, which import rebuilds; a doc keeps only the user's text), the box's
  tabs (the raw `terminals.json`, sanitized on import only) and its conversations
  (same allowlist and re-pointing as a project's). Logins and config never do.
- **Import is two calls**: the members first, one `import_project_export` each,
  then `import_box_from_set` with the ids they landed under, so relations and
  member order map onto fresh ids. The dialog's box row is ticked by default
  and nothing box-shaped is made while it is not.
- **A box of that name here** (case-insensitive, like `clean_box_name`) takes the
  projects and nothing else: no folder, tabs or conversations are applied to a
  box that already has its own (`joinedExisting`, note `boxStateNotApplied`).
- **A new box** is created first (record, colour, members in order, relations on
  the landed ids), so anything after it that fails leaves a usable box and is a
  machine token in `notes`, never an error and never a deletion.
- **The folder lands only in a folder the import made**: `claim_new_box_folder`
  resolves a unique name, creates it exclusively and persists `folder` under the
  boxes file's lock (with `ensure_box_folder`, the only writer of `folder`). It
  is checked empty and not a link, unpacked through `extract_section` (zip-slip
  confinement, links last, no link under a link), any links manifest the file
  carried is deleted (the app's to write), and `ensure_box_folder` then merges
  the generated block into the imported docs and remakes the member links. A
  box that carries tabs or conversations but no folder files still gets an
  empty claimed folder, so their paths have somewhere to point.
- **Paths are re-pointed in one pass** (`rewrite_paths_once`): export folder to
  the new one, each member's exported `directory`/`mirror` to the landed
  entry's, and the old agent-home paths to the new box's, so a path that lands
  where another used to be is not rewritten twice. Tabs then go through
  `adopt_untrusted_session("box:<id>")`, the same sanitizer as a project's.
- **Notes** the frontend words (`transfer.boxNote.*`): `boxStateNotApplied`,
  `memberUnknown`, `folderNotRestored`, `sessionUnreadable`,
  `sessionNotRestored`, `sessionSanitized`, `agentHistoryNotRestored`.
- A box section that cannot be read (entry not exactly the stored
  `box/box.<ext>` the manifest lists, no manifest, newer `BOX_FORMAT`) shows as
  an error on the dialog's box row and fails `import_box_from_set` before
  anything is written; the members still import.

## Known gaps

- Export is refused for VM projects (above). Carrying a qcow2 overlay is a
  separate feature if it is ever wanted.
- The host's copy of a remote project carries `build`/`dist`/`target`/venv
  folders even with the skip on (no proof is possible on a stream), and its
  progress denominator comes from a `find` that ran a moment earlier.
- A remote project's agents run on the host, in the host's own `$HOME`; their
  conversations are not in a Tabtivity agent home and do not travel.
- Progress is emitted per 64 files (`project-export` event); there is no cancel.
- A file name that is not valid UTF-8 travels under its lossy spelling (the
  zip stores names as text).
- A project set has no per-project switches and no cancel; a remote-only
  member is not measured before export.
