# Tabby ready: faster to open, friendlier — plan

Goal (user, 2026-12-06): make Tabby more user-friendly and faster to reach,
"i.e. already load in background". Design record: `docs/context/assistant.md`
(read "Lazy spawn" and "On the desktop: a side-panel view" first).

## Why opening Tabby is slow today

Opening the side panel on the Tabby view (`components/assistant/AssistantView`)
runs, in series, on every first open of a window:

1. `ensureAssistantScopeHydrated()`: reads `sessions/assistant/` from disk.
   `hydrated` starts `false`, so the view shows "Loading…" for at least one
   round trip even when the scope was hydrated earlier.
2. `useAssistantOptions(true)`: `assistant_options` (agent logins + an Ollama
   probe with a 3 s cap). Its state starts `null` on every mount, so each
   reopen shows "Loading…" again until the read lands.
3. `startAssistantChat(key)`: only now does `CenterPanel` mount the PTY owner
   pane, so the CLI (Claude, Codex, OpenCode) cold-starts while the user
   watches: several seconds before the first prompt can be sent. With no chat
   saved, `assistant_new_chat` runs first.
4. For a Claude chat, `assistantModelRows` → `assistant_claude_models` runs the
   `/model` probe the first time after each Claude update (several seconds,
   a second fenced Claude in tmux).

The only ways in are the side panel's edge-rail icon / switcher and a jump to a
chat. No keyboard shortcut, no palette entry.

## Verified against the code (reviewer, 2026-12-06)

- **A chat started while the panel is closed does spawn.** `CenterPanel`'s
  pane layer mounts a `PaneSlot` for every key in `assistantStartedKeys`
  (`allTabs` filter); for the Tabby scope `visible` is always false
  (`isCurrentScope` excludes it), so the owner pane is `display:none` in every
  case, today included. `TerminalView` does not gate the spawn on visibility:
  `setupAndSpawn` runs from a microtask on mount and `pty_spawn` goes out at
  xterm's default 80×24 ("A pane not shown yet has no terminal"). Tabby chats
  are always tmux-wrapped on Unix (`PaneSlot` stamps `ASSISTANT_SCOPE` true).
  When the view later opens, `AttachedAgentPane` marks the key shown
  (`assistantShownKeys` → `drawnElsewhere`), its attach-only `TerminalView`
  reads `pty_scrollback`, fits and sends `pty_resize` (the TUI repaints). This
  is exactly today's "close the panel, reopen it" path; warming only widens the
  gap between spawn and first attach.
- While hidden and not drawn elsewhere the owner pane is sleepable
  (`isSleepableTerminalTab`, `sleep_tabs_after_min`): the xterm goes, the PTY
  keeps running, the attach wakes it. The spawn holds the pane awake until
  `pty_spawn` returns. The agent-tab stop sweep never stops a reserved scope
  (`stopPlaceOf` → `reservedScope`), so a warmed chat runs for the window's
  life; local tmux sessions are reaped at `RunEvent::Exit` like any chat's.
- **Setting round trip holds.** Rust `AssistantSettings` has
  `#[serde(flatten)] extra` (round-trip test `assistant_settings_round_trip_…`
  in `schema/settings.rs`). The frontend writes through `updateSettings` →
  `patch_settings`, a shallow merge that replaces `assistant_settings` whole
  with what `AssistantSettings.write` sends (`{ ...stored, ...patch }`), and
  `write` deletes only falsy `default_cli`/`default_model`. A `preload` key is
  kept; no backend change.
- **Decision 8 is already true.** `ChatView` mounts with `inside = true` and
  passes `focused={inside && !rootConsoleOpen}` → `AttachedAgentPane` →
  `TerminalView` → `ReaderComposer`, whose effect focuses the box when
  `focused && visible && !inputBlocked` (and again when the box unlocks). The
  warm-up never mounts `ChatView`, so it cannot take focus.
- **Ctrl+Shift+Y is free**: no default in `SHORTCUT_DEFS` (`editorRedo` is
  plain Ctrl+Y), no other hard-coded Ctrl+Shift+Y. The viewers' redo handlers
  (`DeckView`, `ImageView`, `PdfViewer`) match `mod && y` without checking
  Shift, but the capture handler's `swallow()` stops it before them. Terminal:
  readline's yank is plain Ctrl+Y. macOS: ⇧⌘Y is the system "New Sticky Note"
  service (only with text selected); acceptable, rebindable.
- **The palette row comes for free**: `CommandPalette` lists every
  `SHORTCUT_DEFS` row of groups navigation/tabs/newTab/view and runs it through
  `runShortcutAction` (a synthetic keydown). It has no per-row gate today
  (`HIDDEN_ACTIONS` is a static regex).

## Fixed decisions

1. **Warm start, on by default — cloud CLIs only.** A host in the main window
   warms Tabby once the window has settled: hydrate the scope, read the options
   into the shared cache, then start the chat the view would show (the
   selected one, else the newest) **only when its CLI is a cloud one
   (`!cli.local`) and unblocked (`cliBlock(...) === null`)**. **With no chat
   saved, the warm-up makes none** (main agent, 2026-12-06, answering the
   review's open question): a user who never opened Tabby pays no process; the
   first open is cold as today, and every window start after it is warm. A
   local CLI (OpenCode, Claude via Ollama) is never spawned by the warm-up —
   see Review notes. No card, no toast, no focus change: a background warm-up
   is silent. A refusal (AI off, flag off, sign-in missing) leaves things
   exactly as today. Because the warm-up never calls `assistant_new_chat`, no
   in-flight new-chat guard is needed; but a chat the view's auto launch
   creates while the warm-up is mid-flight must not be started twice or
   replaced (`startAssistantChat` is idempotent; the warm-up re-reads the
   scope after its awaits).
2. **Gates** (all must hold, re-checked when they change): the `assistant`
   experimental flag on (`useExperimental("assistant")`), the AI switch not off
   (`aiOffIn(settings)`), not a detached/popout window (`isDetachedWindow()`),
   not a browser client (`isServerClient()`, `lib/transport/linkState`), and
   the new setting `assistant_settings.preload !== false`.
3. **When:** once per window life, a fixed delay after settings are loaded
   (`useSettingsStore` `loaded`; ≈8 s, plus `requestIdleCallback` where
   available, `setTimeout` fallback for WebKitGTK), so startup work (projects,
   terminals, sync) goes first. A gate that turns on later (flag on, AI back
   on, setting on) triggers the warm-up then; an `ai_off_until` that merely
   expires is no settings change and needs no timer (the next open starts the
   chat as today). Turning a gate off never stops a running chat (nothing
   un-starts a chat today; keep it so).
4. **The setting:** `Settings.assistant_settings.preload` (boolean; absent =
   on). Frontend-only (verified above). Add the field to the TS
   `AssistantSettings` type (`src/types/index.ts`) with a doc comment saying the
   backend keeps it in `extra`. Write `false` when off and delete the key when
   on. UI: a toggle row "Start {assistant} in the background" at the top of
   `AssistantSettings`' card, help text saying it keeps the chat's CLI running
   so Tabby opens at once, that it uses the memory of one CLI process, and that
   local-model chats are not started early. Add the label key to the
   `assistant` page of `components/layout/settingsIndex.ts` (Settings search).
5. **Options cache:** `useAssistantOptions` keeps the last good
   `AssistantOptions` in a module-level cache and starts from it (state
   initialiser), still polling as today. The warm-up seeds the cache. The view's
   `hydrated` state initialises from a synchronous `isAssistantScopeHydrated()`
   (false in a popout, like the async one), so a reopen draws the chat on the
   first frame.
6. **Claude model rows warm-up:** when the warmed chat's CLI id is `claude`
   (not `claude_local`), the warm-up also calls `assistantModelRows` once
   (after the chat started, never in parallel with its spawn) so the head's
   model dropdown is ready; the backend caches per Claude build, so this costs
   a probe only after an update. Local and Codex rows need no warm-up.
7. **Faster access:**
   - A new rebindable shortcut **`openAssistant`** (ids say `assistant`, the
     display name is `{assistant}`: `lib/brand.ts`), in `SHORTCUT_DEFS`
     (`lib/shortcuts/shortcuts.ts`), group `navigation`, default
     **Ctrl+Shift+Y** (verified free above), label key
     `shortcut.openAssistant` = "Open {assistant}", `untested:
     "shortcut.openAssistant"`. Handled in the capture-phase handler of
     `src/hooks/useSteering.ts`, right after `rootConsole`/`projectShell`, with
     the same `!popout && !modalUp` guard plus the flag; when any guard fails
     the key passes on (not swallowed). If the root console is open, close it
     first (the new-tab chords do the same; `ChatView` withholds focus while it
     is up). Toggle: the handler cannot see the panel's state, so it dispatches
     a window event (e.g. `app:toggle-assistant`) that `AppShell` answers with
     `onRailActivate("assistant")` — the rail icon's own toggle (shown on that
     view → close, else open on it). Listed in the cheat sheet and Settings →
     Shortcuts like the others.
   - The command palette row needs no new code path: it comes from the
     `SHORTCUT_DEFS` loop. Add a gate so `openAssistant` is left out while the
     flag is off (a small predicate beside `HIDDEN_ACTIONS`).
   - With no panel target (no project and no root folder) the action does
     nothing the rail would not do; do not add a new surface.
8. **Typing at once:** already the case (verified above): change nothing in
   the focus path; add a test that opening the view with a started chat gives
   the composer focus, and that the warm-up does not move focus.
9. **No backend change, no new Tauri command.** Everything above is renderer
   work over existing commands. If a step turns out to need one, stop and flag
   it in the handoff instead.
10. **Docs:** `docs/context/assistant.md` "Lazy spawn" gets a "Warm start"
    paragraph (what starts, gates, setting, why not local CLIs);
    `docs/help/assistant.md` mentions the shortcut and the setting;
    `docs/help/keyboard.md` gets a Ctrl+Shift+Y row beside Ctrl+Shift+R; the
    filemap rows (`docs/filemap_frontend.md`: the `AttachedAgentPane` +
    `AssistantScopeHost` row, `assistant/`, `stores/assistantScope.ts` +
    `assistantView.ts`, `hooks/useSteering.ts`) get one line each where they
    change.

## Steps

1. **Options cache + instant redraw** (decision 5). `useAssistantOptions.ts`,
   `AssistantView.tsx`, `stores/assistantScope.ts` (export a sync
   `isAssistantScopeHydrated()`). Tests (`src/__tests__/assistant/`): a second
   mount of the hook starts with the cached options; the view with a hydrated
   scope draws no "Loading…".
2. **Warm-up** (decisions 1–4, 6). New `src/lib/assistantWarm.ts` (pure-ish:
   `warmAssistant(deps)` with injected getters so it is unit-testable: gates,
   hydrate, options read, start/new chat, model rows) and a hook in the
   existing `AssistantScopeHost` (no new mount; it is rendered once in
   `AppShell`). Setting toggle in
   `AssistantSettings.tsx`, TS type, `settingsIndex.ts` label, i18n in all five
   dictionaries (`en`, `de`, `es`, `fr`, `it`; the key-parity test over
   `lib/i18n/all.ts` fails otherwise; strings use `{assistant}`, never a
   literal name), `UntestedTag` + a `src/lib/untested.ts` row
   (`"assistant.warmStart": { area: "agents", what: "…" }`). Tests: each gate
   blocks (popout and browser client included); a saved cloud chat is started,
   not replaced; a saved local chat is not started; no chat saved → no
   `assistant_new_chat` and nothing started; a blocked saved chat → nothing;
   a chat appearing mid-warm-up is not started twice; runs once; a
   gate turning on later runs it.
3. **Shortcut + palette** (decisions 7–8). `shortcuts.ts` (`ShortcutAction`
   union + def), `hooks/useSteering.ts`, `AppShell.tsx` (event → 
   `onRailActivate`), `CommandPalette.tsx` (flag gate), i18n (five
   dictionaries), untested row `"shortcut.openAssistant": { area: "lib", … }`.
   Tests: `src/__tests__/shell/Shortcuts.test.ts` ("finds no conflicts in the
   pristine default table") must still pass with the new default; add a
   handler test (flag off / popout / modal → key passes; root console open →
   closed first; toggle twice → panel closed); composer focus test (decision 8).
4. **Docs** (decision 10).

## Organisation

Bound: three Opus subagents (the user's number). Small, coupled, renderer-only
change in hot shared files (i18n, `untested.ts`, `AssistantView`), so no
parallel implementers.

| Agent | Role | Runs |
|---|---|---|
| A | Plan reviewer: reads this plan against the code and AGENTS.md, edits the plan (wrong paths, missing steps, design flaws). May not undo fixed decisions; blocking issues go to "Open questions". | first, read-only except this file |
| B | Implementer: steps 1–4 in one worktree reset to `develop`, one commit per step, gates, handoff `docs/tabby_ready_handoff.md`. | after A |
| C | Reviewer: the whole range, bugs only, each fix with a regression test, gates again; design objections → handoff "Flagged for user". | after B |

Main agent: briefs, reads reports, lands the range onto `develop` (private
index, the shared tree holds other sessions' uncommitted i18n edits), runs
`backend:stale` (expect "nothing stale": no backend change), reports.

## Open questions

None. The review's non-blocking question (a process at every start for
users who never open Tabby) is answered in decision 1: the warm-up only
resumes a saved chat.

## Review notes

- **Decision 1 narrowed to cloud CLIs (safety).** A local chat runs
  `ollama launch claude --model <m> -- …` or OpenCode with an inline `ollama`
  provider (`services::agent::assistant::launch_line`); both talk to Ollama
  directly, so nothing in the renderer can promise a start makes no model
  request (Claude Code may send start-up requests through its base URL). Any
  such request would load a multi-GiB model at every window start and bypasses
  the unload hold (`ollama_client::is_held` gates only the app's own calls), the
  case the user already reported as a bug. "Warm only when the chat exists"
  would still load it at every start, so local CLIs are not warmed at all;
  hydrate and the options read (an `/api/tags`-style probe, no model load)
  still are.
- **Decision 2 gained `!isServerClient()`.** A browser client is a window
  that comes and goes; warming there would spawn server-side CLIs per visit.
- **Decision 7 renamed `openTabby` → `openAssistant`** (ids say `assistant`,
  `lib/brand.ts`), moved the handler to `hooks/useSteering.ts` (where
  `rootConsole` actually lives), made the toggle go through `AppShell`'s
  `onRailActivate`, and replaced the separate palette entry with a flag gate on
  the row the palette already derives.
- **Decision 8:** already holds; reduced to a test.
