# Storage clean-up plan

Status (2026-12-28): phases 1 and 2 are built, not checked live
(`services/agent/install_cache.rs`, `agent_cache.rs`), and so are the first
table of section C and "delete for good". The rest is a plan.

## Goal

A user reported that Tabtivity filled their Mac's disk. Stop the unbounded
growth, and show what takes space with a safe way to free it. The boundary
between scopes stays: an agent in one project must not be able to plant
something another project later runs
([agent_authority.md](context/agent_authority.md)).

Out of scope (fixed separately): VM as the import default, leftovers of failed
VM creation, Docker image rebuild and removal.

Related: [install_fence_plan.md](install_fence_plan.md),
[vm_projects.md](context/vm_projects.md),
[checkpoints.md](context/checkpoints.md),
[project_transfer.md](context/project_transfer.md). No earlier storage plan was
found in `docs/` or `todo/`.

## What takes space today

Measured with `du` on one Linux development machine, one project's agent home
and the shared install folder. Not measured on a Mac.

| What | Size seen | Bounded? | Source |
| --- | --- | --- | --- |
| Agent home `~/.npm` (nearly all `_cacache`, growing since September) | 14 GB | no | agent home |
| Installer caches: `agents/install/.npm` 7 GB, `.cache/uv` 4 GB (of 16 GB) | 11 GB | no | state dir |
| Transcripts `~/.claude` (2.3 GB of it conversations) | 2.9 GB | no cap from Tabtivity | agent home |
| Agent-installed or self-updated tools, e.g. three `cursor-agent` versions | 1.1 GB | no | agent home |
| `~/.rustup`, `~/.cargo` | 3.2 + 0.9 GB | the user's own | host folders, mounted read-only; **not** per project |
| Checkpoints | not measured | 300 rows, 14 days, 2 GB per folder | `services/checkpoints/mod.rs` |
| Logs, webview cache | not measured | yes (4 MB, 2 MB, 512 MB) | `services/state_gc.rs`, `services/pty_log.rs` |
| Archive (`~/tabtivity/archive`), with agent homes of archived projects | not measured | due after 30 days, user is asked | `commands/projects.rs:695` |
| VM overlays and base images (`<state>/vm/`) | not measured | no | `services/vm.rs:236-296` |
| Docker images and build cache; voice and local models | not measured | no | `services/sandbox.rs:109`, `services/voice/models.rs:114` |

Where caches live:

- **Linux:** `~/.cache` in an agent's home is a tmpfs
  (`agent_fence.rs:1575`): it costs RAM and vanishes with the tab (uv, pip,
  Playwright, Go build cache). `~/.npm` is not under it and persists.
- **macOS:** there is no such mount. Seatbelt allows the whole agent home
  (`agent_fence.rs:2590`), so `~/.cache`, `~/Library/Caches` (pip, Playwright,
  Homebrew downloads) and `~/.npm` all persist per home. Read from the code,
  not checked on a Mac.
- **Windows:** `APPDATA` and `LOCALAPPDATA` point into the home
  (`agent_home.rs` `scope_home_env`), so caches persist per home.

Other growth found while reading:

- A scope can have two homes (`<scope>` and `<scope>.local`), each with caches.
- Removing a project while keeping its folder already deletes its agent home
  (`forget_project_state`, `commands/projects.rs`), but not its
  `<scope>.local` home. Whether deleting a box removes the box's home is not
  verified.

## A. Agent home caches

### Could a shared writable cache be poisoned?

A shared cache is safe only if every read is checked against a hash that comes
from somewhere the writer cannot change.

| Tool | Checked on read? | Shared writable cache |
| --- | --- | --- |
| npm | [Docs](https://docs.npmjs.com/cli/v11/commands/npm-cache): "fully verified for integrity on both insertion and extraction". The expected hash comes from a lockfile or from the cache's own index | Unsafe without a lockfile: the writer controls the index too (our inference). `_npx` holds installed trees that are run directly |
| uv | No read check documented. [Docs](https://docs.astral.sh/uv/concepts/cache/): "never safe to modify the cache directly" | Unsafe: files may be hardlinked into other projects' venvs |
| pip | [Docs](https://pip.pypa.io/en/stable/topics/caching/) describe no check; the cache holds locally built wheels | Unsafe |
| cargo | [Docs](https://doc.rust-lang.org/cargo/guide/cargo-home.html) describe no check of unpacked `registry/src` | Unsafe; `bin/` holds programs |
| rustup | No check of installed toolchains documented | Unsafe: it is the compiler |
| Playwright | [Docs](https://playwright.dev/docs/browsers) describe no check of installed browsers | Unsafe: they are programs |
| Homebrew | [Docs](https://docs.brew.sh/FAQ): one owning account; download checks not covered there | Unsafe; agents cannot write the prefix anyway |
| go | [Docs](https://go.dev/ref/mod): zip hashes checked against `go.sum`; unpacked files are only rechecked by `go mod verify` | Unsafe: a changed source file is compiled |

"No check documented" is not proof there is none; it is enough to not rely on it.

### Options

| Option | Boundary | Disk | Works on | Verdict |
| --- | --- | --- | --- | --- |
| Cap and trim each home | unchanged | bounded per scope, still duplicated | all | **take** |
| Throwaway cache | unchanged | none kept | Linux tmpfs costs RAM (14 GB npm will not fit); macOS needs env variables, not mounts | only for small caches |
| Shared writable cache | **broken** | deduplicated | all | reject |
| Shared read-only layer + private writes | holds if only Tabtivity fills it | partly deduplicated | Linux would need overlayfs in bubblewrap (availability not checked); Seatbelt cannot redirect; few tools read a second cache | reject for now |

### Recommendation

Keep private caches and let Tabtivity bound them.

1. **Installer caches first.** They serve only installs. Remove
   `agents/install/.npm/_cacache` and `agents/install/.cache` (and the local
   runtimes' equivalents) after a successful install or update, and once at
   startup for existing data. Before shipping, check that no installed tool
   links into them (none seen on the measured machine).
2. **Trim agent homes** from a fixed list of pure caches: `.npm/_cacache`,
   `.npm/_npx`, `.npm/_logs`, `.cache`, `Library/Caches`,
   `AppData/Local/npm-cache`, `AppData/Local/uv/cache`,
   `AppData/Local/pip/Cache`, `go/pkg/mod`. Trim a home when its total passes
   2 GB or nothing in it was used for 30 days. Remove whole cache folders, never
   single files.
3. **Delete orphaned homes** only from a button, listing each one.

Trimming rules:

- **Only when nothing of that scope runs**, in either of its homes: no agent
  tab, tmux-kept session, chat, phone or scheduled run, in this window or
  another process. Deleting under a running install can break it.
- **As built:** a running app only measures (5 minutes after start, then every
  6 hours) and notes which homes are due; the next start renames their caches
  away before a tab can open and deletes them on a thread. Not after the last
  tab closes: a project whose tabs come back at every start would never be free,
  and "nothing runs" is hard to prove mid-run. So a home is trimmed at the
  second start at the earliest. A home another process holds (`process_lease`)
  or a surviving session works in waits for a later start.
- The home is agent-writable: walk and delete through `services::home_io`
  handles and never follow a link, as `agent_storage.rs` does.
- `Library/Caches` is trimmed by named child (`pip`, `ms-playwright`,
  `Homebrew`, `go-build`, `uv`), not whole: apps keep other things there.

**Never deleted automatically:** transcripts and session stores, Claude's
`projects/*/memory`, logins, settings, hooks, skills, plugins, MCP entries,
prompt history, anything under `.local` (installed tools), npm global prefixes,
virtualenvs, `.cursor`/`.codex` packages, and any folder not on the list.

A shared verified store (Tabtivity downloads, agents only read) can be revisited
if users still report duplication. It is a package mirror, a project of its own.

Other leak to note, not fixed here: on macOS every fenced agent can write
`/private/tmp` and the per-user `…/C` cache folder
(`agent_fence.rs:2398`, `2667`). Both are shared between scopes (clang's module
cache lives in `…/C`). This deserves its own security item.

## B. Settings → Storage

### What exists to reuse

- `duscan.rs` / `commands/disk_usage.rs`: cancellable walk with progress
  events, off the UI thread, links not followed, hard links counted once. It
  reports **apparent** size (`duscan.rs:255`).
- `services/agent/agent_storage.rs` + `AgentSessionSizes.tsx`: conversation
  size and delete per CLI in the disk-usage pane.
- `ArchivedProjectsPanel` (`SettingsPanel.tsx:974`): delete one, clear all,
  unsynced-mirror warning.
- `checkpoint_clear`, `Store::size` (`checkpoints/store.rs:458`).
- `vm_rebuild` (`commands/vm.rs:84`; removes overlay and seed, refuses while
  running).
- Project transfer's `REBUILDABLE_DIRS` with its proof rules
  (`commands/project_transfer.rs:164`).

### Design

A new sub-panel `storage` under the Workspace group, beside Archive, with its
`SETTINGS_GROUPS` and `SEARCH_INDEX` entries (`settingsIndex.ts`). Rows follow
the existing Settings layout and confirmations the shared dialog frame (the
add-menu skill).

Backend: `services/storage_report.rs` (no `AppHandle`, unit tested) returns
categories, each split per project where possible.

- **Cost:** run only when the page opens or Refresh is pressed. Off the UI
  thread, cancellable, one category at a time so rows fill in. Cache the last
  result with its time in the state dir and show it first.
- **Sizes:** allocated bytes (`blocks * 512` on Unix, the compressed-size call
  on Windows), so a sparse qcow2 is not shown at its virtual size. APFS clones
  may be counted twice (not verified); say sizes are estimates.
- **Docker:** ask Docker (`docker system df -v`), never walk `Docker.raw`.
  Show `Docker.raw`'s allocated size as one information line. Removing images
  may not shrink it at once (not verified).

| Category | Button | Confirmation says | Never |
| --- | --- | --- | --- |
| Agent caches (per project) | Clear | "Downloaded packages. Tools fetch them again." | while the scope runs |
| Conversations (per project, per CLI) | Delete | "These conversations cannot be resumed. Memory and logins stay." | bulk "delete all" |
| Tools in agent homes | none (size only) | | any delete |
| Installer caches | Clear | "Updates download again." | installed tools |
| Orphaned homes | Delete, listed | names each home, includes its conversations | reserved scopes |
| VM disks | Rebuild (existing) | project name typed; "This disk is the only copy of this project's files. Everything not pushed or pulled is lost." | bulk action; automatic |
| VM base images | Delete unused | "The next VM downloads or builds it again." | an image any overlay backs onto: that would break the VM |
| Docker images made by Tabtivity | per the separate Docker work | | user's images, volumes, `system prune` |
| Docker build cache | none; size labelled "all of Docker" | | prune: it cannot be attributed to Tabtivity without its own builder or labels |
| Archive | existing delete / clear | existing text, plus size | |
| Checkpoints | Clear (existing) | "Undo history for agent turns is lost." | |
| Voice and local models Tabtivity downloaded | link to their panels | | the user's own Ollama store |
| Logs | none (already capped) | | |
| Project folders | Open in Disk Usage; show rebuildable size | | deleting project files |

- **Remote projects:** only local data (mirror, state, agent homes, VM). No
  host scan from this page; the disk-usage pane keeps that, with its HPC guard.
- **Hosted server:** not shown in the first version. Later, the user's own
  scope only; anything Docker or VM wide is `Admin`
  (`services/command_class.rs`).
- **Phone:** not shown in the first version.

## C. Wider review (2026-12-28)

Three read-only reviews of the whole app; evidence is code unless marked.
Sizes: Linux development machine and the public v0.2.180 packages.

**Built 2026-12-28, unit tested, not checked live.** Deletes nothing a user made:

| What | Size | Fix |
| --- | --- | --- |
| Downloaded app updates in `<state>/updates` are never deleted (`services/app_update.rs`) | 44–138 MB per update | keep only a staged file newer than the running build, at start |
| The AppImage keeps the previous version as `.old` until the next update | 138 MB | delete after the new version's first good start |
| Turning Mobile off leaves its full copy of the app (`commands/mobile_control.rs`) | about 221 MB on Linux, 311 MB on a Mac (inferred) | remove `bin/` on disable, not under a running host |
| Release binaries keep their symbol tables (no `[profile.release]`) | 48 MB on Linux, 72 MB on a Mac | strip in CI's package jobs, keep the symbols as an artifact |
| Mail writes the raw message of large mails and never reads it (`raw_blob`, `commands/mail.rs`) | up to 50 MB per opened mail | stop writing it, clear old rows and files |
| Built container images stay when a project is archived or its container turned off | up to GBs per project (inferred) | remove on both; the next use builds again |
| Voice models have no Remove | 60–574 MB each | a button per model |
| "Delete project" archives it, VM disk and `node_modules` included, and asks only after 30 days | GBs per project (inferred) | the dialog shows the size and offers to delete for good, always behind the typed name |

As built: `app_update/cleanup.rs`; `remove_host_copies` (also at start for
those who turned Mobile off earlier); `scripts/strip-release.sh` plus a
`symbols-<sha>-<os>` artifact, Linux, macOS and server only (Windows keeps its
symbols in a `.pdb`); `mail_store/raw_copies.rs`; `release_project_image`;
`voice/remove.rs`; `commands/projects/forever.rs` and `DeleteProjectDialog.tsx`.
The strip step has only run on a throwaway program, first for real on the next
push to `main`. The engine's own build cache still stays.

**Needs care or a decision:**

| What | Size | Fix |
| --- | --- | --- |
| Old agent CLI versions stay in `agents/install` (Claude, Codex, `agy.*.old`) | 1.5 GB | keep the current and one previous version, only while no tab runs the CLI |
| Every Mac gets both CPU builds | about 150 MB | a package per CPU; old clients must still find the universal one |
| VM disks grow and are never compacted | up to the disk size | trim before shutdown, "Compact disk" on a stopped VM; APFS behaviour unchecked |
| The shared VM toolchain image cannot be baked from the app, so each VM installs its own tools | 1–2 GB per VM (inferred) | one-click bake |
| Claude Code's `.claude/skills/.trash` in agent homes | 553 MB in one home | add entries older than some days to the trim, once its use is understood |
| Markup undo snapshots go only when a new round starts, and stay after project removal | not measured, bounded per round | sweep at start and on project removal |
| Import with Copy also copies rebuildable folders | the project's size again | offer to skip them |

To check on a Mac: whether the 512 MB webview cache cap finds the cache there
(`state_gc.rs` looks for the Linux engine's folder name).

## Phases

Each ships alone, with i18n strings (`en.ts`), a `docs/help/` paragraph,
`UntestedTag` plus register row, and file-map rows.

| # | Ships | Files | Tests |
| --- | --- | --- | --- |
| 1 (built) | Installer caches cleared | `services/agent/agent_install.rs`, `install_fence.rs`, `local_runtime/install/`, `state_gc.rs` | only the listed folders go; a planted link is not followed; not during an install |
| 2 (built) | Automatic cache trim | new `services/agent/agent_cache.rs`, hooks at startup and tab close, `home_io.rs` if needed | thresholds; keep-list survives; running scope skipped; link and socket cases; per-OS paths built with `Path::join` |
| 3 | Storage page, read only | new `services/storage_report.rs`, `commands/storage.rs`, `command_class.rs`, `commandClasses.ts`, new `settings/StorageSettings.tsx`, `SettingsPanel.tsx`, `settingsIndex.ts`, `duscan.rs` (allocated mode) | sparse file, hard link, cancel, unreadable folder, cached result; `SettingsSearchCoverage.test.ts` |
| 4 | Clean-up of caches, conversations, checkpoints, archive | the page plus existing commands | refused while running; confirmation text; reuse of the delete commands |
| 5 | Orphaned homes | `agent_cache.rs`, the page | archived, boxed, root, host, assistant, probe and `.local` homes are never orphans; unreadable `projects.json` lists nothing |
| 6 | VM rows | `services/vm.rs` (backing-file check), the page | base in use is refused; running VM refused |
| 7 | Docker rows, after the separate Docker work lands | `services/sandbox.rs`, the page | only Tabtivity images listed; no daemon is a normal row |

Phases 1 and 2 are what the report needs and can ship before the page.
Live checks on macOS and Windows are manual boxes for the matching `todo/`
group.

## Risks

- Deleting while something runs breaks an install; "nothing runs" must include
  tmux sessions, headless runs and a second process.
- A wrong path on the list destroys user data. The list stays short and tested.
- A changed or hostile home (links, huge trees) must not steer or hang the scan:
  `home_io`, depth limits, cancel.
- Offline users lose the ability to reinstall from cache after a trim.
- An installed tool might link into a cache (uv link mode). Check per OS before
  phase 1 deletes `.cache/uv`.
- `_npx` may hold a running MCP server: covered only by the "nothing runs" rule.

## Open decisions

1. Trim automatically, or only offer it? **Recommend automatic** for the listed
   caches, with one setting to turn it off; an offer alone does not stop disks
   filling.
2. Limits? **Recommend** 2 GB per home or 30 days unused.
3. Shared read-only package store? **Recommend not now.**
4. Old transcripts: auto-delete by age? **Recommend never**; show size only.
5. Removing a project but keeping its folder deletes its agent home, with the
   conversations in it, today. Also delete the `<scope>.local` home, which is
   left behind? **Recommend yes**, and say in that dialog that conversations go.
6. Delete rebuildable folders (`node_modules`, `target`) in projects from the
   page? **Recommend no** at first; show size and open Disk Usage.
7. Phone and hosted server? **Recommend later.**
8. Open a separate security item for the macOS shared temp and cache folders?
   **Recommend yes.**
