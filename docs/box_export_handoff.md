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

_pending_

## C — frontend

_pending_

## D — independent review

_pending_

## Flagged for user

_none yet_
