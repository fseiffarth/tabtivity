# Boxes on the phone — parity plan (TODO 31aa follow-ups, 31av, 31aw)

> **Status (2026-12-01):** steps 1-6 built in the working tree (uncommitted),
> gates and tests per the report of the run; **never live-tested**, nothing run
> in the app; the phone QA of 31aa is still open. Planned against develop at
> 98a5cb1c5. Supersedes the 2026-09-20 plan (screened 2026-11-22). The shipped
> half, 31aa, still has no phone QA. Request: "Add boxes also to phone" = project
> boxes (several projects as one workspace), not the markup box tool.

## Fixed decisions

1. A box stays one scope, `box:<id>`, behind its own `tabtivity_mobile_access`
   switch and its own per-phone list. No new switch.
2. Raw project ids, paths, commands and tmux targets never cross the browser
   API. Everything the phone names is an opaque id minted by the sidecar
   (`key_id`) and scope-bound; the sidecar resolves it and the desktop re-checks.
3. **A tab can only start inside the box's own roots**, checked three times:
   the sidecar (the place must be in this scope's resolved list, for this
   phone), the bridge (`boxMembersOfScope`, live stores), and the spawn gate
   (`box_store::box_allowed_roots`, unchanged, fails closed).
4. The phone starts a tab only where the desktop's "Start in…" would
   (`boxMembersOfScope`): not in a Local-models-only member, not in a host-only
   one (remote-only, VM). It never falls back to another place: an unknown or
   unstartable place is refused (`place_not_found`), never turned into "the box
   folder".
5. Member kinds (one table, the same in sidecar and bridge):

   | Member | Root for listing tabs | Place to start in |
   |---|---|---|
   | local | its directory | yes |
   | remote with a local copy | the mirror (own `mirror` key, else the default one), only if it exists on disk | yes, marked `copy` ("local copy of a remote project"); box tabs are local tabs, as on the desktop |
   | remote-only (`host_pinned`) | none | no |
   | VM (pinned) | none (was: its opted-in mirror; the desktop never roots it) | no |
   | container | its directory (a desktop-made tab there still lists) | **no, by default** (a box tab runs on this computer, not in the container; the desktop says so in the box sheet, the phone has no such moment). Decision 2 |
   | Local models only | none (was: its directory, which the desktop refuses) | no |

   Members that are not places are only **counted** (`places_hidden`), never
   named. Nothing runs on the host in place of another boundary silently.
6. Agent fence, `exec_trust`, `agent_privacy`, Tauri command conventions: no new
   Tauri command, no new `command_class` row. Every new string via `useT()`,
   all five dictionaries. New UI carries `UntestedTag`/`isUntested` ids.
7. New phone UI copies siblings: the member chip is the model tag's treatment
   (`TabCard.tsx:173`), the picker is the `SheetSelect` of "Agents start in"
   and "Runs on" (`NewTabSheet.tsx`). No variant of either.

## What exists (verified 2026-12-01)

Shipped by 31aa and still true:
- Box record slice and switch: `discovery.rs:96` (`BoxRecord`),
  `commands/boxes.rs:869` (`set_box_mobile_access`, resolves the folder,
  checks tmux/persistent sessions only when switching on).
- Scope: `discovery.rs:1797-1840` (box branch of `scope_sources`: `roots` =
  box folder + `mobile_root` of each member, no member switch consulted,
  `host: Local`, `create: All`), `ScopeKind::Box` `:224`, tabs from
  `sessions/box_<id>/` filtered by `canonical_below_any` `:1221`/`:2219`.
- Home: the `boxes` layout folds a box's member rows (`Home.tsx:327-334`,
  `:557-580`); `PublicProject.members` (`discovery.rs:287`) is the list of the
  members' project row ids, narrowed per phone to rows that phone may list
  (`host.rs:1208-1235`), absent from the detail (`host.rs:1483`). Row tile is
  `⬡` (`Home.tsx:84`), not the `▣` the old plan and 31aa say.
- Bridge: `mobileScope` resolves `box:<id>` through the box's switch
  (`MobileBridgeHost.tsx:549-558`); `create` uses `scope.cwd` = box folder
  (`:886`); `enterScope` = `openBox` (`:1408`); `phoneMayCreate` is `all` for a box.
- The folder-shaped routes work for a box (`has_folder`, `host.rs:5064`):
  project inbox/outbox, uploads, desktop images, markup with an outbox source.
  `tabtivity-send` writes the box folder's outbox for every box tab
  (`launch_prep::scope_root_for` prefers the box folder), which is where the
  phone reads it (`outbox_root`, `host.rs:7338`).
- Chat changes/uncommitted already read every box root (`host.rs:5552`, `:5614`).
- Phone files surface exists now (the old non-goal "the phone has no files
  surface" is false) but is project-only: `is_git_project` (`host.rs:5122`)
  gates the 📁 drawer, named files in chat (`:8341`), Git and worktrees; Mark up
  with a files source answers `files_unavailable` for a box (`:7874`, `:8102`).
- Mail is account-wide and print is not on the phone: nothing box-specific.

Not there: `PublicTab` has no member (`discovery.rs:342`), `CreateTabRequest`
has no place (`protocol.rs:80-147`), `ResolvedTab` has no root (`:495`), no
test creates in a box (`MobileBoxAccess.test.tsx`: catalog, activity, refusal,
activate, settings rows only).

The stale docs said a container, VM or remote member "contributes no root".
Code: remote gives its mirror, container its directory, VM its opted-in mirror
(`discovery.rs:1274-1281`; test `discovery/tests.rs:1124` asserts the mirror).
Corrected in step 6.

### Bugs found in the shipped 31aa path (fixed first, step 1)

- **B1 (data change, race).** The phone's `create` calls `enterScope` then
  `hydrateThenCreateInScope` (`MobileBridgeHost.tsx:1015`, `stores/tabs.ts:4008`),
  which hydrates a not-yet-hydrated box scope with
  `hydrateScopeFromDisk(scope, cwd, { createEmptyScope: true })`: no
  `agentRoots`, no `cwdMoves`. The box's own restore (`restoreBoxScope`,
  `stores/boxes.ts:143`, run by `CenterPanel.tsx:322` after `openBox`'s
  `setScope`) passes both. Whichever read finishes first hydrates; if the
  phone's wins, `restoredAgentCwd` (`lib/agents/agentWorktrees.ts:83`) resets
  every saved member-rooted agent tab to the box folder and
  `persistScopeStrict` writes that back, and a remote member's tab keeps its
  state-folder cwd. Silent, persisted, intermittent.
- **B2 (box tabs blind until the desktop enters the box).**
  `restoreScope` does nothing for a box (`:581-586`, "tabs restore when it is
  opened"), nothing opens a box on the phone's behalf (a box row is always
  `"active"`, so the phone's Activate button never shows), and boot restores
  active projects only (`stores/projects.ts:1396-1410`). After a desktop start,
  until the box is entered once, `phoneTabs("box:<id>")` is empty: close,
  archive, colour and reorder answer `tab_not_found` (`:1553`, `:1627`,
  `:1711`, `:1738`), agent states and push edges (`agentTurnSnapshot`) are
  missing. Read from code, not reproduced.
- **B3 (inbox of a member-rooted tab).** `drop_box` returns `project.root`
  (`host.rs:5091`) = the box folder, but the desktop's own drop goes to the
  tab's cwd (`launch_prep.rs:1520`, `DropTarget::Local(opts.cwd)`), and the
  reference the phone returns is project-relative (`inbox.rs` header), resolved
  by the agent from its cwd. For a tab the desktop started in a member root,
  `@.tabtivity/inbox/<file>` does not resolve. Same for desktop-image attach
  and Mark up's marked copy (`host.rs:7866`). The outbox is fine. A tab in a
  linked worktree of a project may have the same shape: not checked, out of scope.
- **B4 (roots differ from the desktop's).** The sidecar roots admit a
  Local-models-only member and a VM member's mirror, and take `folder` raw;
  `box_store::compute_box_allowed_roots` (`box_store.rs:316`) and
  `box_folder_root` (`:90`) drop them and refuse an empty, relative or
  `..`-climbing folder. A tab can never legitimately sit there (the spawn gate
  refuses), so this only widens listing; it must match before a picker is built
  on the same list.

## Steps (one implementer, in this order)

### 1. Fix B1, B2, B4 — no wire change
- `MobileBridgeHost.tsx`: `restoreScope` for a `box:` scope calls
  `restoreBoxScope(scope.id)` (hydrates with `agentRoots`/`cwdMoves`; it seeds
  a shell only when the scope is the current one, so a background call seeds
  nothing). `create` (and its siblings `createOnHost`/`createAssistantChat` need
  not) awaits `restoreScope(scope)` between `enterScope` and the first
  `hydrateThenCreateInScope`, for a box. Close, archive, colour and reorder
  await `restoreScope` too when the box is not hydrated.
  **No background hydration of boxes** (review, 2026-12-01): hydrating a scope
  mounts its tabs and spawns every saved PTY (`restoreActiveProjectScopes`'
  comment; `CenterPanel` renders every `tabsByScope` entry), so doing it at
  mount would launch every opted-in box's agents on each start. A box is
  hydrated only by a request that names it. Agent states and pushes of a box
  nobody has touched since the desktop started stay missing: documented, not
  fixed. `restoreBoxScope` swallows a read error and seeds a shell when its
  scope is current; a create must not then write over the unread file, so check
  what `hydrateThenCreateInScope` does on that path and test it.
- `discovery.rs` `scope_sources` box branch: folder through the rule of
  `box_store::box_folder_root` (copy the rule, do not call `box_store`: the
  sidecar reads files, not the global state dir), a member contributes a root
  only if not Local-models-only (`agent_privacy::privacy_of_value`) and not
  `host_pinned`. Same filter in `drop_box_roots` for the folder.
- Tests: `MobileBoxAccess.test.tsx` — a create into a never-hydrated box with a
  saved member-rooted agent tab (mock `load_tab_session`) keeps that tab's
  cwd and the persisted layout holds it; a `close`/`color` on an unentered box
  finds its tab. `discovery/tests.rs` — extend the box case: locked member,
  VM-with-mirror member and a relative/`..` folder contribute nothing.
- Privacy/security: narrows. No phone-visible change except fewer listed tabs
  in places that could not hold one.

### 2. Sidecar: which member a tab runs in, and the places
Files: `discovery.rs`, `protocol.rs` (none), `host.rs` (detail/list shaping).
- `ScopeSource.roots` stays; add `members: Vec<MemberSource>` (raw project id,
  name, root, `container`, `copy`) built in the box branch, in the box's order,
  deduplicated. A member dropped by the table above bumps `hidden`.
- `ResolvedProject` gains `members: Vec<ResolvedMember>` (raw id, name ≤ 120
  chars, canonical root, opaque `id = key_id(host_key, "member",
  &[raw_scope_id, raw_member_id])`, `startable` = not container and the
  canonical root exists, `copy`) and `places_hidden: usize`. `ResolvedTab`
  gains `home: PathBuf` (the canonical root its canonical cwd sits in; the
  **deepest** root wins, the box folder wins ties, as `memberOfCwd` does) and
  `member: Option<usize>`. No new `valid_opaque_control_domain` entry: the
  sidecar mints these (the allow-list is the bridge's `mobile_opaque_id`).
- Wire (exact names):
  - `PublicTab.member?: string` — the member's display name, absent for a tab
    in the box folder and on every project scope.
  - `PublicProject.places?: { id: string; name: string; copy?: true }[]` and
    `places_hidden?: number` (omitted at 0) — **detail response only, box rows
    only**; the list response strips both (as it keeps `members`, the detail
    strips it, `host.rs:1483`). `places` holds startable members only.
  - Per-phone limits: both are shaped from the box's own record, so they follow
    the box's `tabtivity_mobile_devices` list and nothing else; a member's own
    list is not consulted (decision 1).
- Divergence to document, not fix: a tab in `<box folder>/<member link>/…`
  canonicalizes into the member's root and gets the member chip; the desktop
  chip, reading the raw cwd, says "whole box".
- Tests (`discovery/tests.rs`): a member-root tab reports the member's name; a
  box-folder tab none; a project scope none; two boxes holding one member get
  different place ids; ids and the body contain no raw box/member id or path; a
  nested member root picks the deepest; container member lists tabs but is not
  a place and is counted; remote member with a default mirror that exists is a
  `copy` place, one whose mirror is missing is only counted. `host/tests.rs`
  (beside `a_box_row_lists_only_the_members_the_phone_may_see`): list has no
  `places`, detail has them; a phone outside the box's list sees neither.

### 3. Inbox-side routes use the tab's own root (B3)
- `host.rs` `drop_box` takes the tab: for a box scope it returns `tab.home`
  (still re-opened by `ProjectDir::open_root`, no link followed), else
  `project.root` as now. Callers: `inbox_upload`, `inbox_root` (read-back),
  desktop-image attach, and Mark up's marked-copy root (`:7866`). The outbox
  and the project-level routes (no tab) keep the box folder. `drop_sweep` needs
  nothing (it already sweeps each member project's root and each box folder).
- Tests (`host/tests.rs`): an upload for a member-rooted tab lands in
  `<member>/.tabtivity/inbox/`, one for a box-folder tab in the box folder, the
  read-back finds each, a path in the answer is project-relative, and no raw
  path appears.

### 4. Create in a place
Files: `protocol.rs`, `host.rs`, `headless.rs`, `MobileBridgeHost.tsx`.
- `CreateTabRequest.place?: String` (`#[serde(default, skip_serializing_if =
  "Option::is_none")]`). From the phone: the opaque place id. The sidecar looks
  it up in this scope's `places` for this phone only, else `404 place_not_found`;
  `place` on a non-box scope → `400 invalid_request`. Then it **rewrites it to
  the raw member project id** before `DesktopRequest::Create`, as it rewrites
  `project_id` (`host.rs:1795`). `launch_shape_ok`: `place` is allowed with
  shell, plain agent, `local`, `api_key`; refused (false) with `worktree`,
  `cloud`, `sign_in`, `like_tab`, `teleport`, `host`, `assistant`, `task`.
- Bridge: `CreateRequest.place?: string`. In a box scope the bridge finds
  `boxMembersOfScope(scope.id, boxes, projects)` entry whose `id` equals it,
  uses its `dir` as `cwd` (everything else in `create` is unchanged: every
  spec builder takes `cwd`), else `{ status: "error", code: "place_not_found" }`.
  A `place` outside a box scope is `invalid_request`. Idempotency is by key, so
  the phone's per-action key must include the place.
- Headless (no window): `create_headless` passes the resolved canonical root of
  the place to `headless::create_tab` (`tab_record(.., &root, ..)`, replacing
  `&project.root` at `headless.rs:1158` for a box); an unknown place is
  `UnknownAgent`'s sibling `CreateRefusal::PlaceNotFound`. The spawn gate still
  decides.
- Hardening: after the desktop answers `Created`, the sidecar checks that the
  new tab's canonical cwd is the requested place's canonical root (the path, not
  the member index: two members can share or nest roots) and otherwise answers
  `502 wrong_place` (a bridge that ignored `place` would have started it in the
  box folder; the tab stays, visibly chipped).
- Tests: `protocol/tests.rs` shape cases; `host/tests.rs` — create naming a
  place forwards the raw member id and lists the tab with `member` (fake
  desktop socket as the sibling create tests), another box's place id, an
  unstartable member's id and an unknown id are 404, `place` on a project scope
  and with `host`/`sign_in` is 400; headless create lands in the member root;
  `MobileBoxAccess.test.tsx` — the bridge builds the spec with the member's
  dir under the `box:<id>` key, refuses a locked/pinned member, a place not in
  the box, and a place outside a box scope. Parity fixture
  `src/__tests__/mobile/boxPlaces.fixture.json` (records with a `{state}`
  placeholder, no absolute literals) read by both vitest (`boxMembersOfScope`)
  and cargo (`scope_sources`): the two must list the same startable members and
  roots for local, remote with and without `mirror`, container, VM, locked.
- Privacy/security: a place id is a keyed hash of scope+member, useless in
  another box or on another host; the phone cannot name a path. The new tab's
  agent is fenced with every root of the box, as any box tab.

### 5. Phone UI
Files: `mobile-web/src/api.ts` (`TabRow.member?`, `ProjectRow.places?`,
`places_hidden?`, `PlaceRow`), `TabCard.tsx`, `NewTabSheet.tsx`, `Project.tsx`,
`newTabDefault.ts`, `style.css`, `ChatTabsRail.tsx` (optional), the five
dictionaries, `src/lib/untested.ts`.
- Chip: `TabCard` prints `tab.member` beside the title when present, same
  element class as the model tag (text only; no colour dot, since the desktop's
  hue comes from the raw id the phone never has). Title/aria
  `mobile.project.inMember` "Runs in {name}". Id `mobile.box.memberChip`.
- Picker: `NewTabSheet` gets `places` (from `detail.project.places`, no extra
  request) and `places_hidden`. A box with places gets a `SheetSelect` "Start
  in" in the existing `sheet-fields` block: "Whole box" first, then each place
  (`copy` ones with the sub-line `mobile.newTab.startInCopy`). The pick rides as
  `NewTabLaunch.place`; `Project.tsx` `create` sends it as `place` and adds it to
  the `action` idempotency string. With `places_hidden > 0` a `sheet-note` says
  `mobile.newTab.placesHidden` ("{count} more members start only from the
  desktop"; plural keys the way the dictionaries already do). Worktree/cloud/
  sign-in rows are not offered with a place (the sheet already has no worktrees
  or cloud for a box). Id `mobile.box.startIn`.
- One-tap ＋: `quickTarget` starts in the place last picked **for this box on
  this phone** (stored beside the starred agent in `newTabDefault.ts`'s prefs,
  falls back to the whole box when the id is gone; added to
  `forgetDeviceData`). The ＋ title/aria names it (`mobile.project.fabQuickIn`
  "Start {agent} in {place}"). See Decisions.
- `mobile.boxAccessHelp` (en/de/es/fr/it) now says the phone also sees the
  names of the members it can start a tab in.
- Tests (vitest, beside `MobileProjectAccess`/`MobileHome`): chip renders for a
  member tab, not for a box-folder or project tab; sheet shows the picker only
  with places, lists copy sub-line and hidden note, sends `place` and a
  different idempotency key per place; remembered place falls back; an agent
  tab pick with a place omits worktree/cloud.

### 6. Docs, todos, rows (same change as the code)
- `docs/help/mobile.md`: a short "Boxes" paragraph (what a box row is, the chip,
  Start in, which members are left to the desktop and why, container note) next
  to the existing box lines (`:52`, `:679`); correct "covers projects only, not
  boxes" lines only where this change makes them wrong (it does not touch them).
- `docs/context/project_boxes.md`: section "On the phone" (member table above,
  the disclosure decision, B1–B4, why a place id is scope-bound, canonical vs
  raw chip divergence). `docs/context/mobile_access.md` (the box-switch
  paragraph at `:79-85`: members' names), `docs/context/mobile_sidecar.md`
  (discovery line: `members`, `home`, `places`). `docs/box_redesign_plan.md`
  status line and step 14 row. This file's status line.
- Filemap rows: `docs/filemap_backend.md` `mobile_control/discovery.rs`;
  `docs/filemap_frontend.md` rows of `MobileBridgeHost.tsx`, `screens/Home.tsx`
  neighbours (`NewTabSheet`, `TabCard`) and `newTabDefault.ts`. Grep, one line each.
- `todo/group-h-crossplatform.md`: fix 31aa's text (remote/container do
  contribute a root; `⬡`), rewrite 31av/31aw to point here and mark them done
  when built, add the B1–B4 items under 31aa, and a 🖐️ manual QA item with
  ✅/❌ children for Linux (X11), Linux (Wayland), Windows, macOS (box with a
  local, a remote-copy, a container and a Local-models-only member; chip;
  Start in; attach file in a member tab; restart the desktop and touch a box
  tab before entering the box).
- `src/lib/untested.ts`: ids `mobile.box.memberChip`, `mobile.box.startIn`.

### Gates and landing
`scripts/gates-job.sh start` once, after the last edit (touches Rust, TS,
mobile-web: all but cargo clippy daemon variants run). Then `npm run
backend:stale` and report it; `npm run mobile:bundle` for the embedded PWA.
Report plainly that nothing was run live. Cargo tests cross-OS: `Path::join`,
no absolute literals (use the `{state}` fixture placeholder), serde key
`concat!(crate::app_slug!(), "_mobile_access")` as the sibling tests do.

## Non-goals (kept, and what changed)

- **Editing a box from the phone** (membership, rename, Dissolve) — kept, same reason.
- **Listing a box's members as projects.** Kept: a member still needs its own
  switch to be a project row. A place is a name and a start folder, not a scope.
- **A per-member status column / grouping tabs by member.** Kept: the chip does it.
- **Box-folder file browsing — changed.** The old reason ("the phone has no
  files surface") no longer holds. It stays out of this plan for a different
  reason: the surface is project-only and a box needs multi-root tokens. See
  decision 3 and the sketch below.
- **"Files — ⟨member⟩" row.** Same: depends on decision 3.
- **Starting in a container member, or on a remote host, from a box.** Kept out
  (decision 2); the remote host is never a box place (box tabs are local).
- No new Tauri command, no change to `agent_fence`, `exec_trust`, spawn authority.

### Sketch for decision 3 (not part of the steps)
Each place is its own files root: `files::list/entry/search` already take `root`
and the sealing id separately (`files.rs:741`, `:230`), so a box's drawer could
list "Box folder" and each place, and seal under `"<box raw id>\u{1f}<member raw
id>"`; the routes gain `?place=<opaque>` and `is_git_project` gives way to a
files-scope test. Gains: chat file links, Changes files, Mark up from a member's
PDF in a box. About ten route touch points plus tests; do it after phone QA.

## Organisation

One implementer, in the working tree (not a worktree): the backend gates and the
other sessions' state live there, and a worktree would start at origin/main
without their pending hunks. Order: step 1, then 2 → 3 → 4 (Rust, one
`backend:stale`), then 5, then 6; **no commits** (the user
has not asked for one); everything stays in the working tree.

Files shared with other sessions' uncommitted edits — add **only own hunks, with
`Edit` at a distinct anchor, never rewrite or reformat the file** (never `git add`, stash, checkout, reset):
- `src/lib/i18n/{en,de,es,fr,it}.ts`: new `mobile.newTab.startIn*`,
  `mobile.newTab.placesHidden*`, `mobile.project.inMember`,
  `mobile.project.fabQuickIn` beside the other `mobile.newTab.*` keys; edit the
  one `mobile.boxAccessHelp` line. Markup sessions work in other `mobile.*` keys.
- `src/lib/untested.ts`: two new rows next to `mobile.newTab.machine` (`:1089`).
- `mobile-web/src/style.css`: only if the chip needs a rule the model tag's class
  lacks; append in a block of its own, away from the markup rules.
- `docs/help/mobile.md`, `docs/filemap_frontend.md`: one paragraph / one row each.
- `src-tauri/src/services/mobile_control/scheduler.rs` is dirty but not needed;
  leave it. Struct-literal sites that gain fields: `discovery.rs:1998`,
  `headless.rs:2223/2474/2689/2703`, `host.rs:4654/4724` — none are in dirty files.
- A gate failure in a file you did not touch is another session's; report it.

## Decisions (2026-12-01)

By the user:
1. Member names follow the box's own switch and phone list; a member's own
   switch and list are not consulted. Say so in `mobile.boxAccessHelp` and
   `project_boxes.md`.
2. Container members are not places: counted only.
3. Files in a box are a follow-up after phone QA (sketch above); add the todo.

By the main session, as recommended (not asked): the one-tap ＋ remembers the
last place per box and names it.
