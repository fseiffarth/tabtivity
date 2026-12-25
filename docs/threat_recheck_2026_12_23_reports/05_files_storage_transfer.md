# 05 File commands, registry, persisted state, project transfer — full threat reanalysis 2026-12-23

Source review at `cdc8abfad`. Nothing was run live; no build, test or gate was run. Paths are relative to `src-tauri/src/` unless they start with `src/`.

## Coverage

**Read whole (non-test code):**
- Commands: `commands/fs.rs`, `fs_watch.rs`, `search.rs`, `dropped_files.rs`, `inbox_download.rs`, `tab_archive.rs`, `projects.rs`, `project_transfer.rs`, `project_transfer/box_section.rs`, `project_transfer/set.rs`, `boxes.rs`, `settings.rs`, `workspace.rs`, `persist_lane.rs`, `brand_migration.rs`, `crash.rs`, `debug.rs`
- Services: `fs_confine.rs`, `pick_grants.rs`, `tree_copy.rs`, `private_file.rs`, `home_io.rs`, `project_registry.rs`, `box_store.rs`, `restore_service.rs`, `state_gc.rs`, `workspace.rs`, `pty_log.rs`, `agent/agent_relocate.rs`, `remote/remote_import.rs`, `brand_migration/{mod,host,docker,keyring,persisted,project,state_dir,hits}.rs`
- `storage.rs`, `schema/{projects,boxes,session}.rs`, `src/lib/persist.ts`, `src/lib/brandMigration.ts`, `brandMigrationBoot.ts`, `src/components/files/importDrop.tsx`, `src/lib/viewers/deck/create.ts`

**Read in part:** `paths.rs` (to l.1300), `commands/share.rs` (the share service belongs to another area), `services/tab_archive.rs`, `services/window_state.rs`, `services/fd_limit.rs`, `crash_log.rs` (to l.357; the rest formats lines), `services/dev_todo.rs`, `services/agent/agent_history.rs` (to l.920), `services/remote/sftp.rs` (create, write, remove), `brand_migration/{agent_homes,compat}.rs` (code, not all tests), `mobile_control/host.rs` (archived tabs only), `FileTree.tsx`, `FileBrowser.tsx`, `RenameDialog.tsx`, the project dialogs.

**Not read in the first pass** (see "Second pass" at the end for what was read since): `schema/project.rs` and `schema/settings.rs` (only grepped for the catch-all maps), `mobile_control::files::ProjectDir` itself, test modules, `services/dev_build.rs` beyond its function list (dev builds only).

**Synthetic checks** (Python, all input built in the work folder), in `work/05/`:
- `dot_id_and_race.py`: what `<root>/.` does under mkdir, rename and recursive delete; a check by path followed by a delete, with the parent swapped in between; the same check and use against a real racing exchange. In 5 s, 33,267 of 49,782 passed checks then used the outside folder. That is a tight loop on one machine and measures only the check-then-use pair, not the app's own command.
- `linked_project_json.py`: a linked `project.json` passes `is_file()` and is read through.

## New findings

### F05-1 A bundle's project id "." makes the archive hand out attacker-written manifests and wipe itself — severity: medium — tier 4 — confidence: confirmed (code reading; the path behaviour reproduced synthetically, no app run) — platforms: all
- Someone sends you a project export whose id is a single dot. You import it and later archive it. Restoring it, or deleting it from the archive, then removes every other archived project. A file the sender put in the project's top folder is also read as the app's own archive record.
- Path: `commands/project_transfer.rs:2782-2793` keeps the bundle's id when it is free. `id_imitates_box_scope(".")` is false (`services/box_store.rs:81`), and `validate_project_id` (`commands/projects.rs:720-728`) refuses only empty ids, separators, `..` and reserved scopes. The local import names the folder from the project's name, so nothing looks odd.
  - Archive: `projects.rs:1141` joins the raw id, so `dest` is the archive root itself. The project moves to `<archive>/dir` (`:1171`).
  - List: `list_archived_projects` (`:1282-1306`) reads `<archive>/*/entry.json`, so it finds `<archive>/dir/entry.json`, which the bundle's author wrote, and trusts its id, name and date.
  - Delete or Clear archive: `:1536-1540` and `:1603-1612` call `remove_dir_all(<archive>/.)`. Restore ends in the same call (`:1373`). The children go; only the last `rmdir` fails with `EINVAL`.
  - Planted record with id `dir`: `restore_archived_project_blocking` (`:1315-1371`) registers the whole entry from the planted file.
- Why the defences do not stop it: gap 74's allowlist runs at import only. The archive's record is taken as the app's own. The delete popup compares the record's id with the folder it opened, but Settings' Delete, Clear archive and Restore do not.
- Impact: silent loss of all archived projects. Through the planted record, a trusted `projects.json` entry with fields that gap 74's fix drops: an unattended connect with key login, a container spec, interpreter, push levels, any folder.
- Preconditions: at least one project was archived before (on a missing archive root the create fails with `ENOENT`), and you archive the imported project.
- Related, same root cause: on a file system that ignores case, an id that differs from an existing one only in case counts as free (`:2782` compares exactly) but shares that project's session and agent-home folders.
- Suggested fix: `validate_project_id` accepts one plain component only (`storage::plain_component(id) == id`, and not `.`). `list_archived_projects` skips a record whose id is not its folder's name. The import compares ids without case.

### F05-2 Deleting an archived project wipes the conversations and time log of a live project with the same id — severity: medium — tier 4 — confidence: confirmed (code reading) — platforms: all
- You export a project, archive it, and import the export again. The import takes the old id back, so the archive and the live project share it. "Delete permanently" on the archived one then deletes the live one's agent homes, with all conversations, and its time history. No attacker is needed.
- Path: `project_transfer.rs:2782` checks the registry only, not the archive. `delete_archived_project_blocking` (`projects.rs:1536-1545`) calls `agent_home::delete_scope_home(id)` (`services/agent/agent_home.rs:1134-1142`) and `purge_project_time(id)` with no check that the id is registered. `clear_archive` (`:1603-1612`) does so for every entry.
- Why the defences do not stop it: the 30-day popup's `delete_due_archived_project_blocking` (`:1554-1571`) has exactly this check; its two siblings do not.
- Impact: silent, permanent loss of a working project's conversations and time log. Restore has a twin: `list.retain(|p| p.id != entry.id)` (`:1368`) drops the live project's registry entry without saying so.
- Suggested fix: move the popup's registry check into `delete_archived_project_blocking` (delete the folder, keep the home and time log when the id is registered). Restore refuses or takes a new id. The import treats an archived id as in use.

### F05-3 Export follows a linked `project.json` and puts the file it points to into the bundle — severity: medium — tier 4 — confidence: confirmed (code reading; the read reproduced synthetically) — platforms: Linux, macOS; Windows where links can be made
- An agent in the fence replaces the project's `project.json` with a link to a JSON file it cannot read itself, for example the app's settings file or a CLI's login file. When you export the project, the unfenced app reads that file and writes its whole content into the bundle.
- Path: `project_transfer.rs:1635-1637`: `project_file.is_file()` then `storage::read_json`, which is a plain `fs::read_to_string` (`storage.rs:10-16`). Both follow links. `strip_session_fields` (`:1967-1981`) removes six layout keys, and the rest goes into the manifest (`:1660-1667`, written at `:1832-1834`).
- Why the defences do not stop it: every other reader of this file goes through `storage::read_tree_json` (`storage.rs:28-50`), which refuses links, FIFOs and oversized files. The export's tree walk stores a link as a link, so only this one read leaks. Nothing in the dialog shows it.
- Impact: credentials or private app state in a file that is made to be sent to someone. If the bundle is saved inside the project, which the export supports, the agent reads it itself. A bundle import keeps only allowlisted keys, so importing does not spread it further.
- Second call site: `commands/git_publish.rs:244` reads the same file the same way. Only typed fields are used there and the deciding ones are replaced from the registry, so little leaks, but a FIFO parks the worker.
- Suggested fix: `storage::read_tree_json` in both places.

### F05-4 "New file" and "New presentation" empty an existing file of that name — severity: medium — tier 4 — confidence: confirmed (code reading) — platforms: all, local and remote projects
- You choose New file and type a name that already exists. The file is emptied, with no question. New presentation offers "talk" as its name, so a second deck made with the default name replaces the first.
- Path: `src/components/files/FileTree.tsx:2104-2128` (the same in `FileBrowser.tsx`) and `src/lib/viewers/deck/create.ts:44` → `create_file` → `create_file_local` (`commands/fs.rs:1109-1116`) → `write_confined(.., &[])`, which opens with `create(true).truncate(true)` (`fs.rs:2456-2472`). Remote: `create_file_on` (`services/remote/sftp.rs:882-886`) writes an empty file.
- Why the defences do not stop it: the frontend expects the backend to refuse a collision (its comment says a refused name keeps the typed one on screen), and the backend never does. No undo, no trash; a checkpoint helps only where one was taken.
- Impact: silent data loss by a slip.
- Suggested fix: `create_new(true)` for `create_file_local`, an exclusive open on SFTP.

### F05-5 "Replace" on a dropped file deletes the old copy before the new one exists — severity: medium — tier 4 — confidence: confirmed (code reading) — platforms: all (drop or file picker), local and remote projects
- You drop a file onto the tree and answer Replace. The app deletes the file in the project first and copies afterwards. If the dropped file is that same file, or lies inside the folder being replaced, the only copy is gone. If the copy fails (disk full, unreadable source), the old version is gone too.
- Path: `src/components/files/importDrop.tsx:182` → `import_external_file_blocking` (`commands/fs.rs:1459-1509`): the removal is at about `:1491-1499`, the copy after it. The checks refuse a target inside the source, not source equal to target or source inside target. Remote twin: `services/remote/remote_import.rs` `upload_on` removes the host's copy, then sends; a failed upload leaves neither.
- Why the defences do not stop it: `local_loss` is not involved, and the frontend only logs the error.
- Impact: silent loss of the file or folder.
- Suggested fix: refuse when the source is the target or below it; copy to a temporary sibling, then swap.

### F05-6 Export and Duplicate project walk the tree by path while an agent can swap folders — severity: medium — tier 4 — confidence: plausible (race; only the generic pair was measured) — platforms: Linux, macOS
- A fenced agent keeps exchanging a project folder with a link to a folder outside. If the exchange falls between the app's look at the entry and its listing, the outside folder's files are copied into the bundle, or into the duplicate.
- Path: `project_transfer.rs:636-715` lists by path (`fs::read_dir(dir)`, `:645`) after `file_type` in the parent, and recurses by path (`:709`). `projects.rs:899-937` `copy_dir_core` does the same for Duplicate, archive and the move-outs. `home_io::open_regular` guards the last component only.
- Why the defences do not stop it: gap 47's fix moved the file tree's copy to handles (`services/tree_copy.rs`); these two walks were not moved. Gap 83 added type and byte checks, not handles.
- Impact: files the fence hides end up in a bundle or in a folder an agent can read.
- Suggested fix: walk through `home_io::HomeDir::open_subdir`, as `tree_copy` and `remote_import` do. Sibling of open gap 130.

### F05-7 A project bundle is read and unpacked with no size limit — severity: low — tier 4 (picking the file is enough for the manifest half) — confidence: confirmed (code reading) — platforms: all
- A small crafted export fills memory as soon as you pick it, or fills the disk when you import it.
- Path: `project_transfer.rs:2348` and `project_transfer/set.rs:316` parse the manifests with an unbounded `from_reader`. `extract_section` (`:2522-2603`) copies every entry with `std::io::copy` (`:2576`) and reads link targets with `read_to_string` (`:2558`), with no entry, byte or free-space budget. A failed import leaves what was already unpacked.
- Why the defences do not stop it: the archive extractor has all three budgets (gap 125) and the box section caps its manifest at 16 MiB (`box_section.rs:658-687`); the older path has neither.
- Impact: the app is killed, or the disk is full.
- Suggested fix: the extractor's budget from `commands/fs.rs`, and `take(cap)` for manifests and link targets.

### F05-8 Rename replaces an existing file without asking — severity: low — tier 4 — confidence: confirmed (code reading) — platforms: all
- Renaming `a.txt` to the name of a file that exists destroys that file.
- Path: `src/components/files/RenameDialog.tsx` checks separators only → `rename_path_local` (`commands/fs.rs:1017-1030`) → `fs::rename`, with no look at the target. Move and copy do check (`resolve_transfer`, `:1742`).
- Impact: silent loss of one file.
- Suggested fix: refuse an existing target, with a no-replace rename where the OS has one.

### F05-9 On Windows, a file dropped on the tree overwrites one of the same name — severity: low — tier 4 — confidence: plausible (which drop path runs on Windows was not checked live) — platforms: Windows, and any drop that falls through to the page
- Path: `src/components/files/FileTree.tsx:2590-2612` `handleDrop` → `write_project_file_bytes` (`commands/fs.rs:1164-1174`) → truncate and write. The keep-both or replace question lives only in `importDrop.tsx`.
- Impact: silent loss of the file in the project.
- Suggested fix: route this drop through the same question, or give the command a create-only mode.

### F05-10 Project search returns matching lines whole — severity: low — tier 4 — confidence: confirmed (code reading), effect not measured — platforms: all, local projects
- A project with many files that each hold one very long line makes a content search send gigabytes to the window.
- Path: `commands/search.rs:43` allows 8 MiB per file, `:141-146` keeps `raw_line.to_string()`, and up to 500 results go over IPC and are drawn (`src/components/files/FileTreeSearch.tsx:190`, `:348`). The bound is about 4 GB.
- Why the defences do not stop it: the search on a host cuts its lines (`host_search::truncate_line`); the local one does not.
- Impact: the window or the app runs out of memory.
- Suggested fix: the same `truncate_line`, applied around the match.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 13 | Fixed | Holds | `services/git/git_guard.rs:262-300`; `brand_migration/project.rs:187-223`, `:253-291` |
| 22 | Fixed | Holds for viewers | `services/fs_confine.rs:491-610` |
| 29 | Fixed | Holds in this area, except F05-3's two reads | `services/home_io.rs:998-1042` |
| 47 | Fixed | Holds below the top level for file-tree copy; the top-level source is still opened by path after the check, and two other walks never moved (F05-6) | `services/tree_copy.rs:84-110`; `fs.rs:1278-1289` |
| 60 | Fixed | Not re-checked | — |
| 74 | Fixed | The allowlist holds at import; an archived record gets around it (F05-1) | `project_transfer.rs:2046-2076`, `:2183-2229`, `:2926-2938`; `projects.rs:1315-1371` |
| 83 | Fixed | Holds | `projects.rs:881-1074` |
| 86, export half | Fixed | Holds | `project_transfer.rs:1216`, `:1392-1502` |
| 118, 119 | Fixed | Hold | `services/mobile_control/host.rs:1715-1735`, `:2250-2290` |
| 125 | Fixed | Holds; the sibling path lacks the budget (F05-7) | `fs.rs:1565-1702` |
| 130 | Medium, open | **Still open, and wider than its row.** Also: the source of copy and paste, the target of an import (`fs.rs:1459-1509`), and `write_confined` opens without `O_NONBLOCK`, so a FIFO at the name parks a worker. | `fs.rs:1017-1030`, `:1048-1057`, `:1080-1092`, `:1306-1343`, `:2456-2472` |
| 133 | Fixed | Holds | `fs_watch.rs:121-209`, `:359-371` |
| 139 | Low, open | Still open (drop onto the tree has no size check) | `importDrop.tsx`; `fs.rs:1459` |
| 146, project search | Low, open | Still open: size asked by path, then `fs::read` by path | `search.rs:118-130`; `home_io.rs:575-581` |
| 147 | Low, open | Not re-checked | — |

## Threat-model rows that are stale, false or missing

- **Export / import (l.732):** the text about the allowlist and confinement holds. Missing: no size limit on import (F05-7), the bundle's id is kept (F05-1, F05-2), the export reads `project.json` through a link (F05-3). Its status cell still shows "86 pull half" open while row 86 says fixed; the pull half was not checked here.
- **Tab archive (l.647):** reads as if gaps 118 and 119 were open. Both are fixed and hold.
- **Delete archived projects after 30 days (l.750):** true for the popup. Settings' Delete and Clear archive do not check that the project is unregistered (F05-2).
- **Gap 130's row:** widen as in the table above.
- **Missing rows:** Archive, Restore and Clear archive as actions; New file, Rename and Replace as data-loss actions; the rename migration, whose launch sweep runs git in every known project (mentioned only in the background git row).

## Invariants checked

- **`open_apps` and session state never adopted from a project folder:** holds. `load_project` blanks them; the restore gate is an allowlist (`restore_service.rs`).
- **`projects.json` decides what runs and where:** holds, except through a planted archive record (F05-1).
- **Reserved ids through `is_reserved_scope`:** holds; no literal comparison found outside tests.
- **`.gitignore`, `project.json`, `info/exclude` through guarded helpers only:** **two violations**, `project_transfer.rs:1637` and `git_publish.rs:244` (F05-3).
- **No `read_json(..).unwrap_or_default()` paired with a write of the same file:** **two violations**. `schema/net_usage.rs:306-350` and `services/net_usage.rs:280-285` load with the default and save, without a lock: a file that does not parse resets the usage history, and two writers lose counts. `brand_migration/mod.rs:190`, `:198-210` does the same with its record: a damaged one forgets which steps ran, which is harmless as they are idempotent, and the "upgraded" mark. `remote/worker_sync.rs:137` does it on purpose and says why. Every other hit is read-only or writes through `patch_json`.
- **Sync commands never do `remove_dir_all`, `.output()` or `.status()`:** holds. A script over `commands/` found one sync command that lists a folder (`list_archived_projects`).
- **Persisted JSON round-trips old shapes:** holds for projects, boxes and sessions (catch-all maps, the legacy key alias); settings and project schemas only grepped.
- **State files private and atomic:** holds (`write_json`, `patch_private_json`, `write_private_atomic_mode`; state dir 0700).
- **Nothing written under the old name:** holds, apart from the deliberate link at the old state path and the old-named send command on upgraded installs. No step follows a link in a project folder or an agent home, and neither place can steer the migration beyond itself.
- **Logs:** `pty.log` keeps the program's name and session id, never the command line. `crash.log` holds panic and frontend error text, clipped, so project paths can appear; it stays in the private state dir.
- **Debug commands in release builds:** the dev-build and todo commands refuse without a source root compiled in; the resource commands read this app's own processes only.

## Hardening notes (not vulnerabilities)

- A bundle joins boxes by name by default (`ProjectImportBundleDialog.tsx:51`). A sender who guesses a box name puts the folder in front of that box's agents. Consider off by default for a single bundle.
- `HomeDir::entry_names` (`home_io.rs:269-284`) turns a listing error into an empty folder; a move across disks then deletes the source (`fs.rs:1327-1342`). Return the error instead.
- `tree_copy` goes 128 folders deep, `remove_tree_in` 64 (`home_io.rs:336`): a copied tree may not be removable.
- An in-folder `project.json` is rewritten in place; a crash mid-write loses its time log.
- `brand_migration/project.rs:299-337` runs about four git processes per old-named ref with no cap; a project that plants many refs keeps the launch sweep busy.
- `projects.rs:2022-2039` reads `.git/worktrees/*/gitdir` with a plain read (FIFO, no cap).
- `agent_history` holds up to 1 GiB per conversation file in memory on import (`agent_history.rs:216`), with no total.
- Comments in `restore_service.rs` still say `open_apps` lives in `project.json`.

## Second pass

Read whole now (non-test code): `schema/project.rs`, `schema/settings.rs`, `ProjectDir` in `services/mobile_control/files.rs` and most of its Windows twin `files_windows.rs` (l.60-330), `paths.rs`, `commands/share.rs`, `services/agent/agent_history.rs`, `crash_log.rs`, `services/desktop_images.rs`. Same rules: nothing run live, no build, no gate. Paths are relative to `src-tauri/src/` unless they start with `src/`.

### Corrections to the first pass

- **F05-1, path narrowed.** "Delete" and "Clear archive" only act on rows the list shows. A project archived under the id `.` is not listed by itself, because its record lies in the archive root and the list reads only the subfolders. The wipe needs the planted `entry.json`. The sender controls that file, so the finding stands, but "Clear archive" does not reach it alone. The easiest trigger is **Restore**: one click, no typed name. Full path below.
- **F05-1, end state.** The wipe ends in an error (`EINVAL` on Linux), so the command stops there. The agent homes and the time log of the id are not touched in that case.
- **F05-2, more is lost.** Restoring a *remote* archived project whose id is live again also copies the archived state over the live project's state folder, and over a live VM's disk folder (below).
- **F05-8 also holds for remote projects.** The SFTP library sends the overwriting rename whenever the host offers it (`openssh-sftp-client` 0.15.10, `fs/mod.rs:216-237`), and the common SSH server does. `remote_rename` (`commands/fs.rs:873`) asks nothing first.
- **Gap 147 is worse than recorded**: see F05-11.

### New findings

#### F05-11 The agent-home marker empties any file the user can write — severity: medium — tier 3 (tier 1 with a scheduled prompt) — confidence: confirmed (code reading; the sequence reproduced synthetically, no app run) — platforms: Linux, macOS
- An agent in the fence can make the unfenced app truncate a file of its choice outside the fence to zero bytes: an SSH key file, a shell profile, the app's own registry. It happens when the next agent tab of the same project starts.
- Path: `services/agent/agent_home.rs:437` asks `home.join(SEEDED_MARKER).is_file()`. If not, `seed_home` runs (`:441`), then `std::fs::write(home.join(SEEDED_MARKER), b"")` (`:442`). That write follows links and truncates. The home is mounted writable in the fence, and the code itself says an agent can delete the marker (`:667-669`).
  1. The agent deletes the marker and its copies under `.claude/projects`.
  2. It waits for a new entry there, the first visible sign of seeding. Copying the transcripts back takes time, so the window is wide.
  3. It places a link named like the marker, pointing at the victim. The final write empties the victim.
- Why the defences do not stop it: everything else in the seeding goes through directory handles (`HomeDir`/`HomeFile`); this write does not. Gap 147 records "an empty file wherever the user can write", which is the case without the wait. With the wait, an existing file is lost.
- Synthetic check: `work/05/seeded_marker_truncate.py`: victim 900 bytes before, 0 after. A link planted *before* the check is harmless when its target exists (it counts as seeded).
- Impact: silent data loss outside the fence, no content control. Emptying `<state>/projects.json` or another strict store blocks the app; emptying `<state>/shares.json` on a server switches gates off (F05-12).
- Would refute it: a fence rule that makes the marker read-only (none found in `agent_state_mounts`, `agent_fence.rs:1240`).
- Suggested fix: write the marker through `HomeFile::write`. Raise gap 147's rating.

#### F05-12 An unreadable share map counts as "nothing is shared", and the next share makes that permanent — severity: low — tier 1 — confidence: confirmed for the code path, plausible for the trigger — platforms: server version only
- `services/server/share.rs:109-111` turns any read or parse error of `shares.json` into an empty map. Every gate that depends on it then opens or falls back:
  - `is_shared_dir` (`:131`) is false: git hooks fall back to the ordinary trust prompt and config cleaning no longer fails closed (`services/git/git_hardened.rs:837-845`).
  - `spawn_gate_in` (`:996`) lets agents start on instructions from other members that nobody reviewed, although its comment says it fails closed.
  - `fence_args` (`:1030`) stays safe: with no links it hides every hub.
- `set_link` (`:136-138`) then writes the map back with only the new link. Every older shared project is an ordinary project from then on, and nothing says so.
- Trigger: a disk or descriptor error, a file from another build, or F05-11 pointed at it.
- Suggested fix: load returns an error. The gates refuse on it; `set_link` does not write.

#### F05-13 Stores that read "error" as "empty" and then write — severity: low — tier 0 — confidence: confirmed (code reading) — platforms: all
- The invariant in `AGENTS.md` forbids the pair "read or default, then write". These sites still have it. One failed read is enough for the next write to replace the whole file. The table marks what is lost.
- The one that matters most is `services/local_loss.rs:119` with `:128`: the list of files that sync destroyed is the user's only notice of that loss, and a bad read wipes it at the next loss.

| Site (read / write) | File | Lost on a bad read |
|---|---|---|
| `services/local_loss.rs:119` / `:128` (`record` `:134`; "Got it" finds nothing to change on a bad read and writes nothing) | `remote-projects/<id>/local_loss.json` | the record of destroyed files |
| `services/server/share.rs:110` / `:114` (`set_link`) | `shares.json` | all share links, see F05-12 |
| `services/server/shared_calendar.rs:129` / `:133` (`:336`, `:365`, `:460`) | `shared-calendars.json` | mail and file links kept for shared tasks, hidden flags |
| `schema/net_usage.rs:309` / `:321` (`record`, `record_files`), `services/net_usage.rs:280-285` | `net_usage.json` | traffic history. Also no lock: two writers lose updates |
| `services/token_stats.rs:304-311` / `:1675` | `token_stats.json` | totals of removed transcripts; the rest is rebuilt |
| `services/agent/claude_otel.rs:326-329` / `:340` | `claude_otel_tokens.json` | token history from spans; also on a version change |
| `services/calendar/calendar_alarms.rs:127` / `:158` | `calendar-alarms-fired.json` | nothing; reminders can fire twice |
| `services/brand_migration/mod.rs:190` / `:205` | `migrations.json` | step record; steps can run again |
| `services/agent/opencode_models.rs:81` / `:272`, `:298`, `:315` | `opencode-models.json` | cache only |
| `services/remote/worker_sync.rs:137` / `:148` | `remote-projects/<id>/workers/*.json` | hint only, documented as such |
| `commands/mail.rs:974` (`parse_filters`) / `:997` | mail filter list | all mail rules. Documented as deliberate; a file that cannot be *read* does error, only bad content is dropped |
| `services/agent/agent_session.rs:3892-3896` (Claude `settings.json` in an agent home) | agent home | that home's own settings and permission rules. The sibling `agent_hint::merge_json` (`agent_hint.rs:605-619`) leaves such a file alone |
| `services/agent/agent_global.rs:147-151` (its manifest in a home) | agent home | only which files are the app's; originals are backed up |

- Checked and **not** a pair: `boxes.json`, `projects.json`, `settings.json`, `calendar.json`, `usage_stats.json` (`load_strict`), `time_summary.json`, `agent_tasks.json`, `agent_prompts.json`, `sync.json`, `git_peer.json`, `exec_trust.json`, `agent_versions.json`, `agent_latest.json`, model speeds, tab archive, SSH address and path lists, pending pulls, mail accounts and contacts, CalDAV accounts, tab messages, MCP proposals, the phone's device and push stores, the server's key wraps. Each writer reads strictly or patches under `patch_json`. The API usage ledger moves a bad file aside first.
- `commands/git_publish.rs:244` and `commands/project_transfer.rs:1637` read with a default too, but write other files (F05-3).
- Suggested fix: `patch_json` in the first five and in `agent_session.rs`. A source scan like the existing one in `commands/projects/tests.rs` could hold the rule.

#### F05-14 "Remove git" also deletes `.gitignore`, which the dialog denies — severity: low — tier 4 — confidence: confirmed (code reading) — platforms: all, local projects
- The dialog names only the `.git` folder and says "your working files are left untouched" (`src/lib/i18n/en.ts:6205-6208`, shown at `src/components/projects/ProjectPill.tsx:655-657`). The command also removes the project's `.gitignore` (`commands/projects.rs:3106-3113`).
- The history is gone at that point, so a hand-written `.gitignore` cannot be recovered. Turning git on again writes the default one.
- Suggested fix: keep the file, or remove it only when it equals the generated default.

### F05-1: full path

- **Id values.** The bundle's `entry.id` is `"."`. The project's top folder holds a file `entry.json` in the shape of `ArchiveManifest`, whose own `entry.id` is `"."` (wipe) or `"dir"` (attacker-written registry entry).
- **Import.** `src/components/projects/ProjectImportBundleDialog.tsx:99` → `import_project_export_blocking` (`commands/project_transfer.rs:2762`), id kept at `:2782-2793`; `validate_project_id` (`commands/projects.rs:720-728`) accepts it. The dialog shows the name, never the id.
- **Archive.** Pill menu, simple confirm (`ProjectPill.tsx:2537-2544`) → `src/stores/projects.ts:1944` → `archive_project_blocking`: `projects.rs:1141` gives `<archive>/.`, `:1155` succeeds only if the archive folder exists, `:1171` moves the tree to `<archive>/dir`, the record goes to `<archive>/entry.json`.
- **List.** `src/components/layout/SettingsPanel.tsx:992` → `projects.rs:1282-1306`. It finds `<archive>/dir/entry.json`, the planted one, and returns the planted id, name and date.
- **Restore** (no typed name): button `SettingsPanel.tsx:1132`, call `:1029` → `projects.rs:1322` reads the app's own record at `<archive>/./entry.json`, the project moves back and is registered, then `remove_dir_all(<archive>/.)`.
- **Delete permanently** (the shown name must be typed, `:1123`): `:1047` → `projects.rs:1538-1540`, the same call.
- **Removed:** every other `<archive>/<id>/` with its `dir`, `mirror`, `state` and `vm` folders. For a remote-only VM project that is the only copy of its disk.
- **What would refute it:** an id check before `projects.rs:1141` that I missed (I found none in the dialog, the import or `patch_projects_list_at`, `services/project_registry.rs:34-48`); an archive folder that did not exist before; or Rust's `remove_dir_all` refusing a path ending in `/.` before it deletes the children. The last was reproduced with Python's recursive delete only. A small Rust test on a temp folder would settle it. Windows drops the trailing dot itself and was not checked.

### F05-2: full path

- **Id values.** One ordinary UUID, twice: in the archive and in `projects.json`. Steps: export A, archive A, import A's bundle. The registry no longer holds the id, so `project_transfer.rs:2782` calls it free and keeps it.
- **Delete.** Settings → Archived projects → type the name (`SettingsPanel.tsx:1123`) → `:1047` → `delete_archived_project_blocking` (`projects.rs:1536`).
- **Clear archive.** Type "delete" (`:1167`) → `:1061` → `projects.rs:1603-1612`, the same function for every row.
- **Removed**, besides the archived tree itself (`:1540`): the live project's `agent-homes/<id>` and `agent-homes/<id>` with the local-model suffix (`services/agent/agent_home.rs:1134-1142`): conversations, per-project CLI settings, and its login copies; and all its days in the time log (`projects.rs:1099-1118`). The live project's folder and its open-tab layout stay.
- **Restore.** `projects.rs:1368` drops the live entry from the registry; its folder stays on disk but no longer appears. For a remote project `:1331` merges the archived `state` folder over the live `remote-projects/<id>`, and `:1352` the archived VM folder over the live one. `move_tree` falls back to a merging copy when the target exists (`:767-784`).
- **What would refute it:** a registry check in the delete path (only `delete_due_archived_project_blocking`, `:1565`, has it), or the import treating archived ids as taken (`:2782` looks at the registry list only).

### Inventory 1: commands that take a path or a name

"Root" is what the target must lie in. "By path" means checked, then used by path (gap 130's race). "By handle" means a walk that no swapped folder can redirect.

| Command (`commands/…`) | Root and check | Links | Overwrites or deletes | Asked first |
|---|---|---|---|---|
| `create_file` | project, `fs.rs:1114`, by path | link at the name refused | **empties an existing file** (`:1115`) | no (F05-4) |
| `create_dir` | project, `fs.rs:1257`, by path | followed inside the project | no | no |
| `rename_path` | project, `fs.rs:1022`, `:1027`; bare name `:1018` | the entry is resolved first | **replaces an existing file** (`:1029`); remote too | no (F05-8) |
| `delete_file`, `delete_dir` | project, `fs.rs:1051`, `:1083` | a link's target inside the project is deleted, not the link (gap 130) | deletes for good (`:1056`, `:1091`) | yes: `FileTree.tsx:4049-4067`, `FileBrowser.tsx:326-334`; no trash |
| `copy_path` | both projects, `fs.rs:1732`, `:1740` | kept as links | refuses an existing target (`:1742`) | not needed |
| `move_path` | as `copy_path` | as above | refuses an existing target; across disks removes the source only after a full copy (`:1337-1341`) | not needed |
| `import_external_file` | destination in project, `fs.rs:1476`, `:1488`; source free | top link followed, below kept | with `replace` **deletes first** (`:1491-1499`), else a free name | yes for replace: `importDrop.tsx` (F05-5) |
| its remote twin `upload_on` | host project, `remote_join_confined` `fs.rs:779` | a link is replaced as a link | with `replace` **deletes first** (`services/remote/remote_import.rs:199-206`) | yes, same prompt |
| `extract_archive` | project, `fs.rs:1568` | by handle | new folder, new files only | not needed |
| `write_project_file`, `…_bytes` | project, `fs.rs:1143`, `:1172` | link at the name refused | **overwrites in place** (`:1144`, `:1173`) | the drop (F05-9) does not ask; a pasted picture in the browser client asks first (`src/lib/transport/clientAdapters.ts:50`); the project dialog writes its own prompt files (`ProjectDialog.tsx:847`, `:870`) |
| `write_file_text`, `write_file_bytes` | allowed roots of the scope, by handle (`fs.rs:1916`, `:2049`) | link at the name refused | in-place save, not atomic | it is a save |
| `read_file_*`, `file_mtime`, `file_size` | allowed roots, by handle | a link inside the root is read | no | — |
| `project_search` | project | not followed | no | F05-10 |
| `update_gitignore_rule` | project, `fs.rs:1202` | guarded helpers | adds or removes one rule | no |
| `save_clipboard_image` | project, `clipboard.rs:111` | not followed, create-new (`:122`) | never | not needed |
| `archive_project` | archive root, `projects.rs:1141`, raw id | — | moves the project | simple confirm |
| `restore_archived_project` | archive root, `:1322` | — | ends in a recursive delete; drops a live entry | **no** (F05-1, F05-2) |
| `delete_archived_project`, `clear_archive` | archive root, `:1538` | — | deletes archive, homes, time | typed name; typed "delete" (F05-1, F05-2) |
| `delete_due_archived_project` | same, with id, age and registry checks | — | as above | popup |
| `forget_project` | state dir, keyed (`:1250-1265`) | — | deletes sessions, home, time; keeps the folder | confirm names it |
| `rename_project_dir` | user's folder; no-replace rename (`:1845`) | — | refuses an existing target | dialog |
| `import_project` copy/move | projects folder, sanitized name | links kept | refuses an existing target | dialog plus confirmation flag |
| `set_project_git_disabled` | project folder from the registry | the link itself is removed | deletes `.git` **and `.gitignore`** | typed name, but see F05-14 |
| `set_remote_mirror_dir`, `move_remote_mirror` | folder the user picks | — | creates; moves to a free name | dialog |
| `export_project`, `export_project_set` | path from the save dialog | source walk by path (F05-6) | replaces the picked file, staged (`project_transfer.rs:1839`) | save dialog |
| `import_project_export` | new folder beside a taken name (`:2459`, `:2500`) | by handle, create-new (`:2491`, `:2568`) | never | dialog |
| `global_machines_export` | any path the window sends (`global_machines.rs:326`) | followed | overwrites in place | save dialog |
| `tab_archive_*` | state dir, keyed scope; id checked (`services/tab_archive.rs:65`, `:82`) | — | deletes named entries | in the panel |
| `spell_install_language`, `spell_remove_language` | dictionary folder; `valid_code` (`services/spell.rs:454`) | — | own pair only | button |
| `delete_box` | state dir, keyed | — | sessions and homes; the box folder stays | dialog |
| `share_add` | projects folder, new clone | — | removes only its own fresh clone on failure (`share.rs:159`, `:167`) | button |

**Silent overwrites, together:** `create_file` local and remote; `rename_path` local and remote; the Windows drop path (F05-9) through `write_project_file_bytes`; New presentation through both. `write_json` on a project's own `project.json` and `write_project_file` are in-place saves by design.

**Delete before copy, together:** `import_external_file` with replace; `upload_on` with replace.

**Delete through a second identity, together:** `delete_archived_project`, `clear_archive`, `restore_archived_project`.

One rule covers the first two groups: write to a new name beside the target, then swap, and refuse an existing name unless the caller says replace.

### Inventory 2: store files under the state dir

The state dir itself is `0700`. `patch_json`, `patch_private_json`, `write_json` (inside the state dir), `write_json_atomic` and `write_private_atomic` all stage a sibling file with `0600` and rename it (`storage.rs:66-330`). "Strict" means a file that cannot be read stops the write.

| File | Writer | Mode | Atomic | Read error becomes a wipe |
|---|---|---|---|---|
| `settings.json`, `default_apps.json` | `commands/settings.rs`, `commands/default_apps.rs:26` | 0600 | yes | no, strict |
| `projects.json` | `services/project_registry.rs:34` | 0600 | yes | no, strict |
| `boxes.json` | `services/box_store.rs:106` | 0600 | yes | no, strict and revisions |
| `sessions/<key>/terminals.json` | `services/workspace.rs:453`, `terminal_service.rs:157`, `:285` | 0600 | yes | no, strict |
| `sessions/<key>/` tab archive | `services/tab_archive.rs` | 0600 | yes | no; the *list* shows empty |
| `remote-projects/<id>/project.json` | `projects.rs`, mirror write `project_registry.rs:110` | 0600 | yes | no, strict |
| `remote-projects/<id>/` `sync.json`, `git_peer.json` | `services/remote/remote_sync.rs:534`, `services/git/git_peer.rs` | 0600 | yes | no; bad manifest is remembered and saves refuse |
| `remote-projects/<id>/local_loss.json` | `services/local_loss.rs:128` | 0600 | yes | **yes** |
| `remote-projects/<id>/workers/*.json` | `services/remote/worker_sync.rs:148` | 0600 | yes | yes, by design |
| `calendar.json` | `services/calendar/calendar_store.rs:69` | 0600 | yes | no, strict and revisions |
| `calendar-alarms-fired.json` | `calendar_alarms.rs:158` | 0600 | yes | **yes**, harmless |
| `agent_tasks.json`, `agent_prompts.json` | `services/agent/agent_tasks.rs:77`, `agent_prompts.rs:89` | 0600 | yes | no, strict |
| `time_summary.json`, `usage_stats.json` | `schema/time_log.rs:188`, `schema/usage_stats.rs:329` | 0600 | yes | no, strict |
| `net_usage.json` | `schema/net_usage.rs:321` | 0600 | yes, no lock | **yes** |
| `token_stats.json`, `claude_otel_tokens.json` | see F05-13 | 0600 | yes | **yes** |
| `agent_versions`, `agent_latest`, model speeds, pending pulls, SSH lists, `global_machines.json`, `exec_trust.json` | `patch_json` or its private twin | 0600 | yes | no, strict |
| `opencode-models.json`, `migrations.json` | see F05-13 | 0600 | yes | **yes**, cache or repeatable |
| API usage ledger | `services/api/api_usage.rs:468` | 0600 | yes | no, moved aside |
| mail accounts, filters, contacts | `commands/mail.rs:878`, `:997`, `:1102` | 0600 | yes | filters **yes** (bad content); others no |
| CalDAV accounts | `commands/caldav.rs:89` | 0600 | yes | no, strict |
| MCP proposals, tab messages | `services/root_mcp/root_mcp_review.rs:161`, `services/mcp/tabs_mcp/persist.rs` | 0600 (proposals) | yes (proposals) | no, strict |
| `mobile-control/` devices, push, invite | `services/mobile_control/auth.rs:445`, `push.rs:355` | 0600 | yes | no, strict |
| `mobile-control/` upload log | `services/mobile_control/uploads.rs` | 0600 | append | no: a missing or bad line is skipped |
| `shares.json`, `shared-calendars.json`, `secrets/` | `services/server/*` | 0600 | yes | first two **yes**; `secrets/` no |
| checkpoint stores | `services/checkpoints/store.rs` | meta 0600; log by umask | meta yes, log append | no |
| `crash.log`, `pty.log` | `crash_log.rs`, `services/pty_log.rs` | umask | append | — |
| markers (`.panel_prefs_migrated`, import and layout markers, seen stamps) | plain `fs::write` | umask | no | empty or one number |
| hook scripts, launch notes | plain `fs::write` | umask, some 0755 | no | rewritten at each start; the fence mounts them read-only or not at all |

Outside the state dir: the archive's `entry.json` is written with `write_json` in place (`projects.rs:1180`), so not atomically and by umask; the project is unregistered only after it. A crash between the two leaves a project whose folder already moved, still registered. Running archive again then says it "already exists" if the record is complete. A record cut short passes that check too (`exists()`), and the list skips it, so the tree stays in the archive with no row for it.

### What an in-folder `project.json` can set, and who trusts it

`Project` has fields for almost everything the app runs: `open_apps`, `tab_layout`, `sandbox`, `vm`, `remote`, `compute_hosts`, `default_apps`, `python_interpreter`, `run_host`, `agent_tasks`, `git_profile_url`, `agent_fence`, plus a catch-all. I traced each reader of the file. **None of these is trusted from the folder:**
- `load_project` (`projects.rs:3146`) blanks the four layout fields, and no window code calls it any more. It takes any path from the window; it could be removed.
- `default_apps` and `python_interpreter` come from the registry entry (`commands/apps.rs:1446-1456`, `commands/python.rs:500`). Remote, container, VM and run-host settings do too.
- Import by folder strips seven fields (`projects.rs:5053-5061`) and builds the registry entry from the request, not the file (`:5198`). `vm`, `run_host`, `compute_hosts` and `agent_tasks` are *not* stripped. They stay in the file, but nothing reads them there. Worth adding to the list, so that a future reader does not inherit them.
- `migrate_panel_prefs_once` (`:460`) copies display settings from the folder, once per installation.
- "Adopt the folder's layout" reads the tree on the user's click and goes through the layout cleaner.
- The two unguarded reads remain F05-3's.

### Settings that become a path, a program or a URL

Only the window, its paired browser client and named phone switches write `settings.json`; no project content does.

| Setting | Becomes | Checked at |
|---|---|---|
| `global_apps`, `ide_launchers` | program | user's own choice; used as given |
| `agent_fence_paths` | read-only mounts in the fence | `services/agent/agent_fence.rs:621` |
| `ollama_models_path`, `download_sources` | folder | `services/ollama_client.rs:46`; `services/fs_confine.rs:615` (becomes a readable root) |
| `local_runtimes`, `agent_api_custom_endpoints` | URL that gets prompts or keys | re-checked at each use |
| `searxng_url` | URL | `validate_searxng_url`, `services/mcp/web_lane.rs:376` |
| `linked_desktops`, `serve_origin` | origin | `services/mobile_control/linked.rs:74`, `config.rs:484` |
| `default_agent_cmd` | registry id or program | `services/mobile_control/headless.rs:422` |
| `vpn_auto_connect`, `browser_home_url`, `spell_language` | config path, URL, file stem | not read by the backend; the commands that take them check on their own |

No finding here. I did not re-read the checks of the endpoint and runtime URLs; another area owns them.

### Gaps 60 and 147

- **Gap 60 holds.** `services/desktop_images.rs`: the scan uses `symlink_metadata` and skips links; the copy goes through `home_io::open_regular`, with size and picture bytes checked on the opened file. An id only names a file the list would show.
- **Gap 147 is open, both halves.** The marker half is F05-11 and should be rated medium. A FIFO at the marker's name hangs the spawn while it holds that home's lock, so every later agent tab of the project waits too. The gate half is unchanged: `scripts/gates.sh:193` and `:425` read and write `<git dir>/gates.last` by path.

### `ProjectDir`

Sound on both systems: one checked name per step, no link followed, no wait on a FIFO, truncation only after the opened file proved regular. One note, not a finding: `open_root` resolves the root and then opens it by path. The Windows twin refuses a link swapped in between; the Unix one (`files.rs:340-347`) does not. It matters only for a project registered inside another project's folder.

### Hardening notes from this pass

- `forget_project` removes the project's home but not its local-model home (`projects.rs:1250-1265`; `agent_home::delete_scope_home` removes both). Those conversations stay on disk with nothing pointing at them.
- `validate_project_id` should take one plain component. It also accepts names Windows folds together, such as a trailing dot or space.
- The archive's `entry.json` should be written atomically, and before a tree is offered for deletion its id should match its folder.

### Still not covered

Test modules; the rest of `files_windows.rs`; `services/dev_build.rs`; the share service itself (`services/server/share.rs`) beyond its map; the endpoint URL checks.
