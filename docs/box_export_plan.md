# Export a whole box — plan

Status: plan, implementation by subagents (2026-12-18). Handoff:
`docs/box_export_handoff.md`.

## Why

A box can only be moved today by ticking its members in "＋ → Export
Projects…". The file carries each member's box *names*, but import only joins
a box that already exists, so on the new computer the box itself is gone: its
name, member order, relations, folder files, tabs and agent conversations.
The user asked for "the option to export a whole box".

## Fixed decisions (user, 2026-12-18 — reviewers may not undo these)

1. **Box + members.** A box export is a project set whose manifest also records
   the box. Import shows a ticked row *Create box "X" with these projects*; the
   box is created only while that row stays ticked. If a box of that name
   already exists here (case-insensitive, like `clean_box_name`), the projects
   join it instead and none of the box's own state is applied to it.
2. **The box's own state travels**, each part behind the set dialog's existing
   switch:
   - the box folder's files: everything the user put there, plus their own text
     in the agent docs *outside* the generated link block. Member links, the
     link manifest and the generated blocks are left out, since import rebuilds
     them (`ensure_box_folder`). Follows **Project files** (`includeFiles`).
   - the box scope's tabs (`box:<id>` layout), adopted through
     `terminal_service::adopt_untrusted_session`. Follows **Tabs and layout**
     (`includeSession`).
   - the conversations in the box's two agent homes (`agent_homes("box:<id>")`),
     through the same `services::agent_history` allowlist and re-pointing a
     project uses. Follows the opt-in **Agent conversations** switch. Logins and
     config never travel.

## Decided here (routine; the reviewer may question, not silently change)

- **No new file type.** The set keeps its extension and `SET_FORMAT = 1`; the box
  is an optional `box` key in `project-set.json`. An older build reads the
  key into `extra` and imports the members only. That degrades gracefully, so
  the format number does not go up.
- **The box's state is one stored inner zip** in the set, `box/box.<ext>`,
  with its own manifest `box-export.json` and the sections `folder/…` and
  `agents/home|local/…`. It is read in place through a `FileWindow`, like a
  member. That way `extract_section` and `import_agent_history` work on it unchanged.
- **Import order: members first, box last.** The set dialog imports the ticked
  members as today and then calls `import_box_from_set` with the ids they
  landed under, so relations and member order map onto fresh ids.
- **The box folder lands only in a new folder** (`resolve_box_folder`, then
  `fresh_destination`), never in an existing one. Afterwards `ensure_box_folder`
  merges the generated block back into the imported docs and remakes the links.
- **A failure after the box record was written** is reported in
  `notes`, and nothing is deleted. The record goes first, so a half import still
  leaves a usable box.
- **Entry points:** **Export box…** in the box ⋯ menu (`BoxScopeChip.tsx`, the
  same menu as Dissolve). It opens `ProjectSetExportDialog` in box mode, with the
  box's members ticked and a box section. No phone UI (out of scope).
- **Members unticked in the export dialog** are not in the box record; the
  box's relations keep only pairs whose ends are both exported.

## Wire contract (pinned; step A lands it, B and C build on it)

Rust lives in a new `src-tauri/src/commands/project_transfer/box_section.rs`
(`pub mod box_section;` in `project_transfer.rs`). The two new **commands sit in
`project_transfer.rs` itself**, because dispatcher wrappers are generated only
from top-level command files (same as `export_project_set`). Serde
`rename_all = "camelCase"` throughout.

```rust
// set.rs — SetManifest gains (old sets: None):
#[serde(default, rename = "box", skip_serializing_if = "Option::is_none")]
pub box_entry: Option<SetBoxRecord>,

pub struct SetBoxRecord {
    pub file: String,        // always "box/box.<ext>"; import refuses anything else
    pub box_id: String,      // the exporting machine's id (informational)
    pub name: String,
    pub bytes: u64,
}

// ExportSetRequest gains:
#[serde(default)] pub box_id: Option<String>,
// ExportSetReport gains:
#[serde(rename = "box", skip_serializing_if = "Option::is_none")]
pub box_report: Option<ExportBoxOutcome>,
pub struct ExportBoxOutcome { pub name: String, pub files: u64, pub skipped_count: u64,
    pub skipped: Vec<SkippedEntry>, pub error: Option<String> }

// box_section.rs — inside box/box.<ext>:
pub const BOX_MANIFEST: &str = "box-export.json";   // not brand-named: new, no legacy
pub const BOX_FORMAT: u32 = 1;
pub struct BoxManifest {
    pub format: u32, pub app_version: String, pub exported_at: String,
    pub box_id: String, pub name: String,
    pub color: Option<String>,                 // the box's extra["color"], #rrggbb
    pub members: Vec<BoxMemberRecord>,         // box order, exported members only
    pub relations: Vec<crate::schema::boxes::BoxRelation>, // both ends exported
    pub folder: Option<String>,                // export-time box folder
    pub session: Option<Value>,                // raw terminals.json, sanitized on import only
    pub agent_home: Option<String>, pub agent_local_home: Option<String>,
    pub contents: BoxContents,
    #[serde(flatten)] pub extra: HashMap<String, Value>,
}
pub struct BoxMemberRecord { pub project_id: String, pub name: String,
    pub directory: Option<String>, pub mirror: Option<String> }
pub struct BoxContents { pub folder: bool, pub session: bool, pub agent_history: bool,
    pub files: u64, pub bytes: u64, pub skipped: u64 }

// Command: preview_box_export(box_id) -> BoxExportPreview   (async over *_blocking)
pub struct BoxExportPreview { pub box_id: String, pub name: String,
    pub member_ids: Vec<String>, pub has_folder: bool,
    pub folder_files: u64, pub folder_bytes: u64, pub tabs: usize,
    pub agent_history_files: u64, pub agent_history_bytes: u64 }

// set.rs — SetInfo (inspect) gains:
#[serde(rename = "box", skip_serializing_if = "Option::is_none")]
pub box_info: Option<SetBoxInfo>,
pub struct SetBoxInfo { pub name: String, pub color: Option<String>,
    pub members: Vec<String>,          // member entry names ("projects/…") in box order
    pub contents: BoxContents, pub tabs: usize,
    pub existing_box_id: Option<String>, // a box here with that name (case-insensitive)
    pub error: Option<String> }        // box section unreadable; members still import

// Command: import_box_from_set(req) -> ImportBoxResult        (async over *_blocking)
pub struct ImportBoxRequest { pub bundle_path: String,
    pub members: Vec<ImportedBoxMember>,
    #[serde(default = "yes")] pub restore_session: bool,
    #[serde(default = "yes")] pub restore_agent_history: bool }
pub struct ImportedBoxMember { pub member: String /* "projects/…" */, pub project_id: String /* id it landed under */ }
pub struct ImportBoxResult { #[serde(rename = "box")] pub project_box: ProjectBox,
    pub joined_existing: bool, pub folder: Option<String>, pub files: u64,
    pub tabs_restored: usize, pub tabs_downgraded: usize, pub agent_files: u64,
    pub notes: Vec<String> }  // machine tokens, worded by the frontend (transfer.boxNote.*)
```

TS mirrors go in `src/types` beside `ExportSetReport`/`SetInfo` (`box?:` keys).
Both commands get a `services::command_class` row, `Core` like
`export_project_set`. Then regenerate `src/lib/transport/commandClasses.ts`.

## Steps

### A — contract + export backend (implementer 1)

1. `box_section.rs`: the types above, `BoxExportPreview`, and
   `preview_box_export_blocking`. A stub `import_box_from_set_blocking` returns
   `Err("not implemented yet")`. Register both commands in `project_transfer.rs`,
   then do the `command_class` rows, the generated TS and the TS types.
2. `boxes.rs` helpers (`pub(crate)`, pure where possible, unit-tested):
   `strip_box_doc_block(text) -> Option<String>` removes the current *or* legacy
   managed block (reuse `merge_box_doc_for`'s span finding) and the bare
   auto-written title, and answers `None` when nothing of the user's is left.
   `box_link_names(folder) -> HashSet<String>` lists the manifest-owned names
   that are still links. Export `BOX_AGENT_DOCS` and `BOX_LINKS_MANIFEST` as needed.
3. Writing the box: `write_box_section(box_id, member_ids, opts, exclude, progress)`
   writes the inner zip into the set's work dir. It is called from
   `export_project_set_blocking` after the members when `req.box_id` is set.
   - Folder walk with `walk_tree`: never follow links. At top level, skip
     `box_link_names`, any link pointing at a member root, and the link manifest.
     Agent docs go through `strip_box_doc_block`. Other user links are carried
     as links, as a project bundle carries them. Every skip is named.
   - The session comes from `storage::project_session_dir("box:<id>")/terminals.json`,
     stored raw. Agent history comes from `walk_agent_history` over
     `agent_homes("box:<id>")`.
   - Errors land in `ExportBoxOutcome.error`; the members are already in the
     set and stay there.
4. Tests: a round-trip *write* test (manifest fields, folder files present,
   links/manifest/generated block absent, user doc text present, relations
   filtered), doc-strip cases (current markers, legacy markers, title-only →
   None), a set without `box_id` byte-compatible with today's. Cross-OS:
   `Path::join` and links behind `#[cfg(unix)]` where needed.

### B — import backend (implementer 2, after A)

1. Inspect: `inspect_project_bundle` on a set reads `box_entry`. It opens
   the inner zip through `member_window`-style in-place reading (allow exactly
   `box/box.<ext>`, stored, listed in the manifest) and fills `SetInfo.box`.
   An unreadable box section fills `error` and members still list.
2. `import_box_from_set_blocking`:
   - Map the members: manifest member file → exported `project_id` → the
     requested landed id. A requested `project_id` must be a registered project
     (`validate_project_id` + registry lookup); unknown ones are dropped and noted.
   - Existing box by name (case-insensitive) → add the members in box order under
     `update_boxes`. `joined_existing = true`, note `boxStateNotApplied`, done.
   - Else `create_box_at`: name, colour, members. Then relations remapped
     through `patch_box`/`update_boxes`.
   - Folder, if `contents.folder`: a new `boxes.rs` helper
     `claim_new_box_folder(box_id)` does what `ensure_box_folder`'s first-open
     branch does (resolve a unique folder, create it, persist `folder` under the
     lock). It must stay the only other writer of `folder`, and its comment
     must say so. Then `fresh_destination`, `extract_section(…, "folder", …)`,
     then `ensure_box_folder(box_id)` (merges the block and makes the links).
     No folder section means no folder until the first open, as with a new box.
   - Session, if `restore_session`: `rewrite_path_prefix` with export folder →
     new folder, and each member's export `directory`/`mirror` → the landed
     entry's. Then `adopt_untrusted_session("box:<id>", …)` (check that
     `state_session_path` takes a box scope) and count downgrades like the
     project import does.
   - Agents, if `restore_agent_history && contents.agent_history`:
     `import_agent_history(&mut inner, "box:<id>", rewrites)` with the same
     rewrites, plus the home prefixes.
3. Tests: full round trip through A's writer on a temp state dir: a new box with
   remapped members and relations, folder files, a user doc keeping its text
   plus a fresh block, links remade (unix), session cwd re-pointed and
   sanitized. Also: joining an existing box applies no state, a hostile inner
   zip (zip-slip, absolute link, wrong entry name, deflated inner) is refused or
   confined, an unknown landed id is dropped.
4. Docs: `docs/context/project_transfer.md` gets a "A whole box" subsection.
   In `docs/context/project_boxes.md`, the import paragraph now says a box set
   *may* create a box, with consent. Add rows to `docs/filemap_backend.md`.

### C — frontend (implementer 3, after A; parallel with B)

1. `BoxScopeChip.tsx` ⋯ menu: **Export box…** above Dissolve. It opens
   `ProjectSetExportDialog` with `boxId` (wire it through `ProjectSwitcher`'s
   dialog state, as `exportSet` is).
2. `ProjectSetExportDialog` `boxId?` prop:
   - Title *Export box "X"*, the box's members preticked.
   - A box section from `preview_box_export`: folder files/size, tabs,
     conversations, each greyed while its switch is off. The estimate includes it.
   - Pass `boxId` to `export_project_set`.
   - The report shows the box line (`report.box`) with its skips and error.
   - Without `boxId` it behaves exactly as today.
3. `ProjectSetImportDialog`: when `set.box` is present, show a row with a
   checkbox *Create box "X" with these projects*, ticked by default. With
   `existingBoxId` the row says the projects join the existing box and its
   folder, tabs and conversations are not applied. With `error` the row is
   disabled and shows the error.
   - After the member loop, call `import_box_from_set` with the members that
     landed (`result.entry.id`), then `useBoxesStore.getState().load()`.
   - Hide the member results' "box missing" note for the box being created.
   - Word `notes` via `transfer.boxNote.*`.
4. i18n keys in `en.ts`, plus the other dictionaries if siblings have them.
   `UntestedTag` rows `transfer.exportBox` and `transfer.importBox` in
   `src/lib/untested.ts`, with pills on the menu entry, the export box section
   and the import row. A `docs/help/project-transfer.md` paragraph, plus one line
   in `docs/help/containers-boxes.md`. Rows in `docs/filemap_frontend.md`.
5. Tests (vitest): the menu entry opens the dialog in box mode with members
   ticked and `boxId` sent. The import dialog calls `import_box_from_set` after
   members with the landed ids, skips it when unticked, and shows the
   existing-box wording.

### D — independent review (reviewer, after B and C are merged)

A reviewer with no shared context reads the whole range. It fixes confirmed bugs
only, each with a regression test, and then runs `scripts/gates.sh` over the
range. It checks especially:
- the untrusted inner zip (confinement, links last, entry allowlist);
- that `folder` is written only by the two helpers;
- that nothing from the box folder is executed or adopted as intent;
- the `adopt_untrusted_session` path for a box scope;
- that a set without a box is unchanged;
- i18n keys, untested rows, filemap rows, and the brand and privacy checks.

Design objections go under "Flagged for user" in the handoff.

## Organisation

Contract first, then two in parallel, then one reviewer. That is 4 subagents,
at most 2 at once.

| Agent | Steps | Files (main) | Depends on |
| --- | --- | --- | --- |
| 1 implementer | A | `project_transfer/box_section.rs` (new), `project_transfer/set.rs`, `project_transfer.rs` (commands), `boxes.rs` helpers, `command_class.rs`, `commandClasses.ts`, `src/types` | — |
| 2 implementer | B | `box_section.rs`, `set.rs` (inspect), `boxes.rs` (`claim_new_box_folder`), docs/context, filemap_backend | A |
| 3 implementer | C | `BoxScopeChip.tsx`, `ProjectSwitcher.tsx`, `ProjectSetExportDialog.tsx`, `ProjectSetImportDialog.tsx`, i18n, `untested.ts`, help, filemap_frontend, tests | A |
| 4 reviewer | D | whole range | B, C merged |

Why: B and C touch disjoint subsystems once A has pinned the wire types, and the
hot shared files (`command_class`, `commandClasses.ts`, `src/types`) are all
edited in A. B owns the backend docs and C the frontend ones, so no file is edited
by both. Each agent works in its own worktree reset to `develop` plus A's
commits. It commits green and records its shas, choices, gate results and
"Flagged for user" in the handoff. The main agent merges in order A → B → C.

## Verification

- Gates: `scripts/gates.sh` over each range (cargo test/clippy all variants,
  `npm run build`, `npm test`, lint, brand-check). `npm run backend:stale` after landing.
- Not run live. Click-through for the user:
  1. Box ⋯ → **Export box…**. Members are ticked and the box section shows
     folder/tabs. Save the file.
  2. Dissolve the box (or use a second profile).
  3. ＋ → **Import Project File**, pick the file. The *Create box* row is ticked.
     Import.
  4. The box pill is back with its members in order. Its folder holds your files,
     the agent docs keep your text and carry a fresh link block, and the box tabs
     reopen on first entry.
