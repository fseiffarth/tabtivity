# Export a whole box — handoff

Plan: `docs/box_export_plan.md`. Each agent appends its section: branch, shas,
choices made, gotchas, gate results (with test counts), "Flagged for user".

## A — contract + export backend

Branch `box-export-a` (from `develop` 921bd6700). Code commit `4cd77f925`, then
one handoff-only commit on top. Worktree
`.claude/worktrees/agent-a8e029249210a0f71`. Step A as planned; the whole pinned wire
contract is in, B and C build on these names unchanged.

**Where things are**
- `src-tauri/src/commands/project_transfer/box_section.rs`: the wire types
  (`BoxManifest`, `BoxMemberRecord`, `BoxContents`, `BoxExportPreview`,
  `ImportBoxRequest`, `ImportedBoxMember`, `ImportBoxResult`), the writer
  `write_box_section`, `preview_box_export_blocking`, and the stub
  `import_box_from_set_blocking` (`Err("not implemented yet")`, B replaces it).
- `set.rs`: `SetBoxRecord`, `SetManifest.box_entry` (json `box`),
  `ExportSetRequest.box_id`, `ExportSetReport.box_report` (json `box`),
  `ExportBoxOutcome`, `SetInfo.box_info` (json `box`, always `None` until B) and
  `SetBoxInfo`. `BOX_DIR` is `pub(super)`. The box entry is written after the
  members and before `project-set.json`, stored, as `box/box.<ext>`.
- `project_transfer.rs`: commands `preview_box_export`, `import_box_from_set`
  (both async over the `*_blocking` body), `pub mod box_section;`.
- Registered in `lib.rs`, `command_class` (`Core`), `commandClasses.ts`
  regenerated, and `core_dispatch` confine row `import_box_from_set` /
  `req.bundlePath` (`UserPath`, like `import_project_export`).
- `boxes.rs`: `strip_box_doc_block`, `box_link_names`, `box_links_manifest_names`
  (both manifest names, current and legacy); `BOX_AGENT_DOCS`,
  `BOX_LINKS_MANIFEST` (lost its `#[cfg(test)]`) and `MAX_BOX_DOC_BYTES` are
  `pub(crate)`. The span finding of `merge_box_doc_for` moved into
  `managed_block_span`, shared with the strip; behaviour of the merge is
  unchanged.
- TS: `src/types/index.ts` has `ExportBoxOutcome`, `BoxExportPreview`,
  `BoxContents`, `SetBoxInfo`, `ImportBoxRequest`, `ImportedBoxMember`,
  `ImportBoxResult`, `box?:` on `ExportSetReport` and `SetInfo`. There is no TS
  request type for `export_project_set`, so the dialog passes `boxId` inline.

**Choices a later step should know**
- `InspectedBundle::Set { set: Box<SetInfo> }`: `SetInfo` grew past clippy's
  `large_enum_variant`. Boxed; the JSON is the same. B constructs
  `Box::new(SetInfo { .. })` (already done in `inspect_project_bundle_blocking`).
- Not-nullable-on-the-wire: `ExportBoxOutcome.error`, `ImportBoxResult.folder`,
  `SetBoxInfo.color/existingBoxId/error` serialize as `null` when absent (no
  `skip_serializing_if`), so the TS types say `string | null`, not `?:`.
- `BoxManifest.folder` is the box's export-time folder whenever the box has
  one, even with the folder switch off; `contents.folder` says whether files
  travel. B can therefore still re-point tab/conversation paths from the old
  folder to the new one when only tabs travel (and must decide whether a
  box with `contents.folder == false` gets a folder; the plan says none until
  first open, which means the tabs' folder prefix has nothing to map to).
- `contents.agent_history`, `agentHome` and `agentLocalHome` are set only when at
  least one conversation file was written, not merely when the switch was on.
  `contents.session` is true only when a `terminals.json` existed.
- `contents.files` / `bytes` count folder and conversation files, the manifest
  itself is not counted. Those left out because import rebuilds them (member
  links, the links manifest, a doc that is only the generated block) are not
  "skipped" and not reported; a link the user made themselves travels as a
  link. A top-level link whose target is a member root is dropped whoever made it.
- A doc with the app's title above the user's text drops the title; text the
  user put *above* the title leaves the title in the middle (it is the user's
  text then; harmless, the merge on import just appends a block).
- Progress: the box is one more step. `export_project_set` reports
  `count = projects + 1` when `boxId` is set, and the box emits `index =
  projects.len()` with `projectId = "box:<id>"`, phase `file`. The frontend may
  ignore events whose id is not a ticked project.
- The members recorded are the box's members that actually made it into the
  set (not merely ticked), in box order; relations need both ends in that list.
  The name for a failed box outcome is read back from `boxes.json`.
- The box scope is read by `read_boxes()` lookup, so a made-up `boxId` errors in
  `box.error` (members still export; no `box` manifest key).
- The box zip is staged as `.project-set-*/box.part` beside the destination and
  copied stored into the set, like a member; it is excluded from every walk.

**Gates** (`scripts/gates-job.sh`, one run after the last edit of src, 13 files
changed against 921bd6700): brand, whitespace, lint-fe, clippy (workspace
variant `-p tabtivity -p app-serverd --all-targets`), clippy-dlib, clippy-dmn,
build, vitest (7786 passed), `cargo test -p tabtivity -p app-serverd`, and the
daemon build test all PASS. The first run failed clippy `large_enum_variant`
on `InspectedBundle` (fixed by boxing `SetInfo`, see above). Run on a very loaded
machine (load 40): ~40 minutes. Not run live.

**Flagged for user**: nothing needing a decision. For B: `SetInfo` is now boxed in
`InspectedBundle::Set`; the tab-path prefix question under "folder" above.

**Tests added**
- `boxes.rs`: doc strip (generated-only, current block, legacy markers,
  user doc untouched, stray end marker) and `box_link_names` (unix).
- `box_section.rs`: scope id, colour check, manifest forward compatibility,
  request defaults.
- `tests/projects_commands.rs`: `a_set_exported_from_a_box_carries_the_box_section`
  (full write: folder files, user doc text kept, generated docs absent, links and
  manifest absent, user link carried (unix), relations filtered, members in box
  order, tabs raw in the manifest, conversation carried, switches off, unknown box
  id) and `a_set_without_a_box_has_no_box_key_or_entry`.


## B — import backend

Branch `box-export-b` (from `box-export-a` b06ec2533). Code commit `ba93c2ead`, then one
handoff-only commit. Worktree
`.claude/worktrees/agent-a79b65ff9d0dbdb39`. Step B as planned; no wire type changed.

**Where things are**
- `set.rs`: `stored_window` (the in-place stored/unencrypted/in-bounds check,
  now shared by `member_window`), `box_name_ok` (exactly `box/box.<ext>`),
  `box_window` (only the entry the manifest's `box` record lists), and the
  inspect fills `SetInfo.box_info` through `box_section::inspect_box_info`.
- `box_section.rs`: `open_box` (inner zip in place, `box-export.json` read capped
  at 16 MiB, newer `BOX_FORMAT` refused), `inspect_box_info`,
  `import_box_from_set_blocking`, and small pure helpers (`path_rewrites`,
  `rewrite_paths_once`, `box_named`, `join_named_box`).
- `boxes.rs`: `claim_new_box_folder(box_id) -> (ProjectBox, PathBuf)`, the only
  writer of `folder` besides `ensure_box_folder` (documented there, in
  `box_store::box_folder_root` and in `project_boxes.md`). `join_boxes_by_name`'s
  doc comment now says a box *set* may create a box, with consent.
- Docs: `project_transfer.md` ("A whole box" section; the old "never creates a
  box" line now says single-project import), `project_boxes.md` (two spots),
  `filemap_backend.md` row.

**Choices**
- Notes tokens `import_box_from_set` can emit (for `transfer.boxNote.*`):
  `boxStateNotApplied` (joined an existing box), `memberUnknown` (a requested
  id is not a registered project; dropped), `folderNotRestored` (claim, unpack
  or refresh of the folder failed), `sessionUnreadable` (tabs would not parse),
  `sessionNotRestored` (storing them failed), `sessionSanitized` (the sanitizer
  downgraded >= 1 tab; also `tabsDowngraded`), `agentHistoryNotRestored`.
  Only a box section that cannot be read at all returns `Err`, before anything
  is written (also: a name `clean_box_name` refuses).
- Existing box by name: found and extended in one `update_boxes` call; if two
  windows race and `create_box` loses on the name, the join is retried once.
- **Claimed folder for tabs-only boxes (deviation from the plan's "no folder
  section, no folder")**: when the folder files are not carried but tabs or
  conversations are (and the manifest recorded a folder), an empty folder is
  still claimed, so their paths have somewhere to be re-pointed to (answers A's
  open question). A box with nothing path-bearing still gets no folder until
  first open.
- **`fresh_destination` is replaced by `fresh_box_folder`**: `claim_new_box_folder`
  creates the folder (exclusive `create_dir`), so `fresh_destination` would
  always refuse it; the check before unpacking is "a real folder, empty".
- Any links manifest the file carried (current or legacy name) is deleted right
  after unpacking; `ensure_box_folder` writes its own. Relations are rebuilt
  with only source/target/kind/hint (labels clipped to 200 chars, at most 1000),
  never the file's extra keys. A colour that is not `#rrggbb` is dropped, not an
  error.
- Re-pointing is one pass (`rewrite_paths_once`, via a placeholder), so a member
  landing where another one used to be is not rewritten twice. Longest old
  prefix first. The agent-history rewrites are the same list plus the two home
  prefixes, as a project import does.
- A set whose box section is unreadable still lists the box in the dialog
  (`box.error`, name from the set's record, `existingBoxId` from that name).

**Gotchas**
- `import_box_from_set` maps members through the *set manifest's* member records
  (informational, as the plan says). A lying manifest can only change which
  imported project goes into the box.
- A hostile top-level link in the box folder named like a member (`box-alpha`) is
  an ordinary user link as far as `extract_section` is concerned;
  `write_box_member_links` then leaves it alone (never clobbers a user file),
  so that member simply gets no link. See "Flagged".
- Run on a loaded machine: the full gate run took ~25 minutes; first run failed
  clippy `cloned_ref_to_slice_refs` in a new test (fixed).

**Gates** (`scripts/gates-job.sh`, one run after the last edit; no frontend
change so lint-fe/build/vitest skipped): brand, whitespace, clippy
(`-p tabtivity -p app-serverd --all-targets`), clippy-dlib, clippy-dmn, `cargo
test -p tabtivity -p app-serverd`, the daemon-build test all PASS. Beforehand,
targeted: `--lib project_transfer` 47 passed (incl. the 5 new unit tests),
`--test projects_commands box` 9 passed (5 new). Not run live.

**Tests added**
- `box_section.rs`: path-rewrite helper (blanks, no-ops, longest first), the
  rewrite-once case, `open_box` refusals (wrong listed names, listed vs stored
  name, deflated, not a zip, no manifest, newer format), an unreadable section
  inspects as `error` with the name kept.
- `tests/projects_commands.rs`: `a_box_set_imports_as_a_new_box_with_its_state`
  (full round trip through A's writer: remapped members and relations, colour,
  new folder, files, user doc text plus fresh block, GEMINI.md remade, member
  link and user link (unix), tabs re-pointed and the odd command downgraded,
  conversation in the new home, then the same file again joins and applies
  nothing), `a_box_set_joins_a_box_named_the_same_in_another_case_and_drops_unknown_ids`,
  `a_hostile_box_section_stays_inside_the_new_folder` (`..` and backslash
  names, absolute entry, file through a link, link under a link, planted links
  manifests), `a_box_section_that_is_not_what_the_set_lists_makes_no_box`.

**Flagged for user**
- A box folder is an agent working directory that arrives from a file: files in
  it (for example a `.claude/` settings file) are as trusted as those in an
  imported project folder, no more. Nothing from it is executed or adopted as
  intent by this code.
- A hostile top-level link named like a member leaves that member unlinked
  (see Gotchas). Harmless to the app (agents are fenced); a reviewer may want
  the import to drop top-level links that shadow member names.
- The empty-folder claim for tabs-only boxes (above) departs from the plan text.

## C — frontend

Branch `box-export-c` (from `box-export-a` tip `b06ec2533`). Worktree
`.claude/worktrees/agent-a332282890c18fb64`. Code commit: see `git log` (one
`feat(boxes)` commit, then this handoff). Step C as planned (C.1–C.5); no change
to `src/types`, no Rust, no `docs/context/`.

**Where things are**
- `BoxScopeChip.tsx`: optional prop `onExport(boxId)`; the **Export box…** entry
  (`UntestedTag transfer.exportBox`) sits above Dissolve in the pill menu and is
  rendered only when the caller passes `onExport` (so other chip hosts and tests
  are unchanged). `ProjectSwitcher.tsx` keeps `exportBoxId` state beside `dialog`
  and mounts `ProjectSetExportDialog boxId=…` (lazy, like `exportSet`).
- `ProjectSetExportDialog.tsx`: `boxId?`. Preticked = the box's members in the
  boxes store's order that are still registered. `preview_box_export` runs once;
  the section's three rows (`BoxPartRow`) are dimmed (opacity .5) while
  `includeFiles` / `includeSession` / `includeAgentHistory` is off. Exported
  `boxPartBytes` adds folder bytes (follows files) + conversation bytes to the
  estimate. `boxId` is added to the request only in box mode. Progress events
  whose `projectId` starts with `box:` use `transfer.box.progress`. The report
  gets a box row from `report.box`.
- `ProjectSetImportDialog.tsx`: row for `set.box`. Ticked by default; with
  `existingBoxId` it is a disabled checked checkbox worded as "Add these projects
  to the existing box" plus the not-applied help, driven by the dialog's existing
  **Join the same boxes** switch; with `error` it is disabled and shows the error.
  After the member loop it calls `import_box_from_set` with the members that
  landed (not the failed ones), `restoreSession`, `restoreAgentHistory`, then
  `useBoxesStore.getState().load()`. Outcome lines: created/joined, folder files,
  tabs restored/downgraded, agent files, notes.
- The restore-agent-conversations switch is now also shown when only the box
  carries conversations.

**Choices**
- The set import dialog never showed a member's `boxesMissing`, so there was no
  "box missing" note to suppress; nothing was added for it (a test pins that it
  does not appear).
- Existing-box case follows the **Join the same boxes** switch rather than always
  calling `import_box_from_set`; with that switch off the box is left alone.
- No call is made when no member landed.
- Phone, `src/types`, command classes untouched.

**Note tokens (reconcile at merge with B)**: worded under `transfer.boxNote.*`
for `boxStateNotApplied`, `folderNotRestored`, `sessionUnreadable`,
`sessionSanitized`, `agentHistoryNotRestored`, `memberUnknown`. Any other token is
shown raw. If B defines other tokens, add keys (en + de/es/fr/it) for them.

**i18n / untested / docs**: new keys `boxPill.exportBox`, `boxPill.exportBoxTitle`,
`transfer.box.*` (25) and `transfer.boxNote.*` (6), in en, de, es, fr, it.
Untested ids `transfer.exportBox`, `transfer.importBox`. Help: a "Carry a whole
box" section in `docs/help/project-transfer.md`, one clause in
`docs/help/containers-boxes.md`; two `docs/filemap_frontend.md` rows extended.

**Tests**: `src/__tests__/projects/BoxExport.test.tsx` (8): menu entry above
Dissolve opens box mode, members ticked in box order, `boxId` and ids sent, report
box line; dimming and `boxPartBytes`; plain dialog sends no `boxId`; import calls
`import_box_from_set` after the members with landed ids only, skips when
unticked, existing-box wording and note, unreadable section disabled, failed box
import named. `ProjectSetTransfer.test.tsx` passes untouched.

**Gates**: one run after the last code edit (14 files vs `b06ec2533`): brand, whitespace,
lint-fe (no new warnings), clippy (`-p tabtivity -p app-serverd --all-targets`),
build and vitest (`--changed`; the new file's 8 tests plus the touched dialogs'
suites) PASS. `clippy-dlib` died at 150 s with no diagnostic (rc 255, log ends
mid-compile, machine loaded), which skipped clippy-dmn and the Rust tests; run
alone afterwards it PASSES. No Rust file was touched by C, so clippy-dmn, `cargo
test` and the daemon test were not re-run here (A's green run covers that code).
`ProjectSetTransfer.test.tsx` also run directly, untouched and green. Not run live.

**Flagged for user**: nothing needing a decision. The box row in the import
dialog is the only place the box is created; there is no box-only export when
no member is ticked (the export button needs at least one exportable project).
Not run live.

## D — independent review

Branch `box-export-review` (from `box-export` f3ccd2ef8). Read the whole range
`921bd6700..box-export` without relying on the A/B/C notes. **No confirmed bug
found, so no code was changed**; this commit is the handoff only.

**Checked, found sound**
- Entry allowlist: `box_window` takes only the entry the set manifest's `box`
  record lists, only if it is exactly `box/box.<ext>`, stored, unencrypted and
  inside the file; read in place; manifest read capped at 16 MiB; newer
  `BOX_FORMAT` refused. All covered by `open_box` unit tests.
- Folder unpack: `claim_new_box_folder` makes the folder with an exclusive
  `create_dir` under `update_boxes`; `fresh_box_folder` re-checks real+empty;
  `extract_section` (enclosed names, links last, no link under a link,
  create-new files) is the project importer's own. The file's links manifest
  (both names) is removed before `ensure_box_folder`. The agent docs are
  written no-follow and a link/non-regular doc is skipped, so a planted
  `CLAUDE.md -> elsewhere` link is never written through.
- `folder` writers: only `ensure_box_folder` and `claim_new_box_folder`
  (grep of `.folder =`); every boxes-file write goes through `update_boxes`,
  `create_box` or `update_box` (all under the lock); the join-then-create race
  is retried once.
- Name, colour, relations from the manifest: name through `clean_box_name`
  (an invalid one fails the call before anything is written), colour only
  `#rrggbb`, relations rebuilt from source/target/kind/hint on landed ids,
  clipped and capped. Manifest paths (`folder`, member `directory`/`mirror`,
  agent homes) are only ever the "old" side of a re-pointing whose "new" side is
  a local path; a hostile value can only re-point the file's own tabs.
- Tabs: raw `terminals.json` -> `TerminalSession` -> `adopt_untrusted_session`
  for `box:<id>` (same sanitizer and `open_apps` drop as a project); re-pointing
  is one pass, so nothing is rewritten twice. Conversations go through
  `import_agent_history` (allowlist, no links, no logins/config).
- Export: folder walk never follows links (`walk_tree`), member links, the links
  manifest and generated doc blocks are left out, docs keep only the user's text,
  a set without `boxId` serializes as before (no `box` key), a box-part error is
  an `ExportBoxOutcome.error` with the members already in the set.
- Frontend: export dialog without `boxId` unchanged; box mode preticks members
  in box order and sends `boxId`; the import dialog calls `import_box_from_set`
  after the members with the ids they landed under. All seven note tokens the
  Rust emits (`memberUnknown`, `boxStateNotApplied`, `folderNotRestored`,
  `sessionNotRestored`, `sessionUnreadable`, `sessionSanitized`,
  `agentHistoryNotRestored`) have `transfer.boxNote.*` keys in en/de/es/fr/it. `UntestedTag` ids
  `transfer.exportBox`, `transfer.importBox` have register rows. No hardcoded
  display text, no bare `listen()`, no new `any`. `scripts/brand-check.sh` and
  `git diff --check` pass; filemap rows present.

**Rejected**
- "A link in an imported box folder can point anywhere": same as a project
  bundle, and a fenced agent can already plant links in a box folder, so host
  confinement must not follow links regardless. Nothing new.
- "`.git`/`.claude/` in the imported folder": as trusted as an imported
  project folder, not executed by this code (B's flag, agreed).

**Gates** (`scripts/gates-job.sh start --all`, tree = `box-export` unchanged,
~34 min on a loaded machine): brand, whitespace, lint-fe, clippy (workspace),
clippy-dlib, clippy-dmn, build, vitest, `cargo test --workspace`, and the
daemon-build test all PASS. Not run live.

### Flagged for user (from D)
- `import_box_from_set` maps members through the request's `projectId`s and only
  checks that each is a registered project. It cannot know the set imported it,
  so a client calling the command directly could put any registered project in
  the new box. The dialog sends only the ids that landed. A stricter check would
  need the import to record which ids it created.
- B's gotcha says a planted top-level link named like a member leaves that member
  unlinked; by `write_box_member_links` / `plan_member_links` the member instead
  gets a `-1`-suffixed link name. Harmless either way.
- Box tab entries that carry a project id in an extra key (if any do) are not
  re-mapped, only paths are. Not verified against a live box; worth a click-through.
- `preview_box_export` fails whole when the box's conversation tally errors (the
  dialog then shows an error and no box section) rather than showing the part
  that worked.
- Existing-box row in the import dialog is a disabled, checked checkbox driven
  by the other "Join the same boxes" switch; a user may expect to untick it.
- `core_dispatch::USER_CONFINED` has `import_box_from_set` after
  `import_external_file` (not alphabetical; no test requires it).
- Empty-folder claim for tabs-only boxes departs from the plan text (B's flag).

## Flagged for user

Nothing needs a decision before merging. The reviewer's list is under D; the
first item (member ids trusted from the request) is the one to weigh.
