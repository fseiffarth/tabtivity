## Group S — Local Agents via Ollama Integrations (`ollama launch`)

- [ ] **Continue work with another CLI** — v0 on develop since 2026-11-04
  (`TerminalLimitHandoff`, pill `terminal.limitHandoff`); plan
  `docs/done/cli_session_handoff_plan.md` (rewritten 2026-11-18) hardens it.
  Steps A–D implemented on branch `cli-handoff`, never live; new pill
  `agent.cliHandoff` (tab menu).
  - [x] A. Successor tab through `newAgentTabForDraft` (resumable, `TAB_UID`).
    `9e10db308`
  - [x] B. `agent_cli_handoff_prepare`: `HANDOFF.md` in the target's agent home
    (first request, recent turns in a budget, cockpit notes, working tree).
    `9f537d75a`
  - [x] C. Shared `CliHandoffDialog`: limit notice + tab-menu entry, CLI picker,
    preview, short bootstrap prompt. `275d12367`
  - [x] E. From one Chat message (the → beside its time; pill `agent.cliHandoffFrom`).
    Later: the phone's Chat.
  - [ ] 🖐️ Manual: Claude → Codex, Codex → Claude, restart resumes the successor.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] **Notes on diff lines, added to the Chat draft** (implemented 2026-11-13, never
  live; frontend only). Plan `docs/done/diff_notes_plan.md`, handoff
  `docs/done/diff_notes_handoff.md`; pill `diff-notes`, steering key `C` (`viewNote`).
  Open: the phone's `ChatChanges` and the git-panel `DiffView` (plan "Later").
  - [x] 🤖 Automated test (`DiffNotes.test.ts`, `ReaderDiffNotes.test.tsx`)
  - [ ] 🖐️ Manual QA: in a Claude tab with a few edits open Diffs; click the **+**
    on an added range (Shift+click extends) and on a deleted line in two files,
    in split, then unified; **Add to draft**: the field under Diffs holds the prompt
    (file:lines, the quoted diff, your note) and the notes are gone; nothing was
    sent. Check the **+** button over the first line-number gutter and the note
    box on a horizontally scrolled diff on the real paint path; **C** inside
    Diffs starts a note on the cursor card's first changed line. Repeat on a
    subagent's Diffs.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] **The Chat's input field docked under Diffs and Data** (implemented
  2026-11-22, never live; frontend only). Plan `docs/agent_input_dock_plan.md`,
  handoff `docs/agent_input_dock_handoff.md`; pill `terminal.reader.dock`.
  - [x] 🤖 Automated test (`ReaderInputDock.test.tsx`, `TerminalReaderToolbar.test.tsx`,
    `TerminalReaderChanges.test.tsx`, `ReaderDiffNotes.test.tsx`, `TerminalReaderView.test.tsx`)
  - [ ] 🖐️ Manual QA: agent tab → Diffs: a one-line field under the diff cards;
    click it: facts row and chips appear, Plan toggles and the dock stays open;
    type, switch to Chat: same draft. Send from Diffs: the view stays, a status
    line shows working and Stop. A diff note's **Add to draft**: Diffs stays,
    the field opens. Data: the same field; `/` opens the slash menu over the
    file viewer, not under it; Terminal: no field. A permission ask while in
    Diffs: status line, disabled field, **Answer in Chat** switches with the
    keyboard on the question's rows. Steering inside Diffs: Space opens the
    docked field, Esc returns to the Diffs cursor, S/F still scroll the diffs.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] **Per-turn checkpoints** (implemented 2026-11-13, never live; experimental
  `turn_checkpoints`). Plan `docs/done/turn_checkpoints_plan.md`, handoff
  `docs/done/turn_checkpoints_handoff.md`, design `docs/context/checkpoints.md`,
  help topic `checkpoints`; pills `settings.turnCheckpoints`, `checkpoints.now`,
  `checkpoints.bubble`, `checkpoints.restore`, `checkpoints.scope`. After
  `npm run backend:stale` is clear:
  - [ ] 🖐️ Manual QA: switch Settings → Experimental → Per-turn checkpoints on.
    In a test project (a git repo) let a Claude tab edit two files and create
    one; Diffs → *Since checkpoint* lists the three; Restore → files back, the
    new one gone, the note in the composer; *Undo restore* → all three back.
    Same in a folder that is not a repo, and in a Codex tab. Hover an old prompt
    → *Restore files to before this* appears only on checkpointed prompts. The
    Checkpoint chip beside Commit saves a manual one. Restore refuses while the
    agent works. Check the Settings card's sizes after a day of normal use and
    that Clear empties a folder's store.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] **Agent-tab and CLI polish, 2026-11-13/14** (implemented, never live; one
  pill each: `tabBar.markUnread`, `desktop.intro.agents`, `agents.updateAll`,
  `agents.dailyReleaseCheck`, `agents.autoTabName`,
  `terminal.reader.sendNowHint`). Help: `tabs-and-panels`, `agent-clis`,
  `gemini-cli`, `keyboard`. Open: the Chat's `terminal.reader.sendNowHint` line
  still tells a Claude tab that Esc sends the queue (now Ctrl+X Ctrl+S).
  - [x] 🤖 Automated tests (`AgentMarkUnread.test.ts`, `IntroAgentsDefault.test.tsx`,
    `MobileQueuePull.test.ts`, `agent_hint` and `agent_latest` unit tests,
    `agent_transcript` unknown-command test)
  - [ ] 🖐️ Mark as unread: right-click a read Claude tab → **Mark as unread**; once
    another tab is in front it lights as finished (bar, project pill, cockpit,
    phone Agents list); opening it or typing into it clears it; the entry is
    absent while the tab already shows unread, and on a shell tab. Also from a
    popout.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Claude's **Send now** (Chat bubble, desktop K key and the phone's button):
    while Claude runs a long Bash command, queue a prompt and press Send now:
    the prompt goes into the turn, the command moves to the background instead
    of being killed, and nothing is handed back into Claude's box.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manage CLIs: **Check all for updates**, then **Update all (N)** runs the
    installers one after another with each card's log, a failure staying on its
    card; Cursor shows `current → latest` and updates through its installer; a
    fenced Cursor tab starts with `--disable-auto-update` first in its argv.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ How to start → Agent CLIs: the page opens on the current default CLI;
    clicking an installed chip, Install, or a Recheck that finds the CLI saves
    it as the default (Manage CLIs' Default chip follows); clicking an
    uninstalled chip saves nothing.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ How to start → Already on this computer (fresh profile on a computer
    that holds a Claude or Codex login): the page is step 2; before an answer
    Settings → Agent logins shows the CLI not signed in. Untick one card, page
    away and back (it stays unticked), Import the ticked ones: only the ticked
    logins are signed in, the config lands in Global agent config. A second
    fresh profile with Don't import: nothing is copied, and the next start
    still copies nothing.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Gemini and Aider read `AGENTS.md`: in a project with only `AGENTS.md`, a
    fresh Gemini tab lists it among its loaded context files; Aider's start shows
    it as a read-only file. Your own `context.fileName` / `read:` entries stay.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Type a misspelled slash command in a Claude tab (`/simplity foo`): the Chat
    shows the command with its words and Claude's "Unknown command" answer
    instead of waiting for a turn.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] **Cockpit MCP: rename the calling tab** (implemented 2026-11-06, never live).
  Plan: `docs/done/cockpit_mcp_plan.md`. Begin with self-only `tab_rename` on a
  separate authenticated lane, using versioned workspace edits; later consider
  own-tab colour/info and scoped aggregate counts. As built:
  `docs/context/cockpit_mcp.md`; pills `cockpit.mcp.rename` and
  `agents.tools.group`. Manage CLIs groups all lanes visually under
  Tabtivity tools; root/web entries link to their existing settings.
  - [ ] 🖐️ Manual QA: through MCP rename a local agent tab; check strip,
    cockpit, phone, inactive scope, detached window and restore; repeat for
    a phone-created tab without a desktop. Check disabled/revoked calls fail,
    the grouped controls stay independent, and root/web links open their settings.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] Cockpit MCP agent notes (implemented 2026-11-06, never live; plan
    `docs/cockpit_mcp_extensions_plan.md` steps 1-2, as built
    `docs/context/cockpit_mcp.md`; pills `cockpit.mcp.activity` and
    `cockpit.mcp.handoff`). Step 3 (results, 2026-11-06, pill
    `cockpit.mcp.results`), step 4 (progress/blocker/verification) and step 5
    (attention, milestones) are implemented below. Phone presentation is open.
  - [ ] 🖐️ Manual QA, activity: after `npm run backend:stale` is clear (restart
    when you choose), ask a new local Claude tab to call `tab_get_info`, then
    `tab_set_activity` with a short line. Check the roster row shows it under
    the tab name, tagged "Agent says" with a relative time, beside (not in
    place of) the working/question state; a repeat of the same line changes
    nothing; a stale `expectedRevision` is refused; after 30 minutes (or a
    restart of that agent) the line is gone; with the tab's machine down the
    line is hidden; a hostile line (`<b>`, very long text) renders as text.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual QA, handoff: ask the agent to call `tab_set_handoff` with a
    summary, checks and remaining. Check the detail pane shows the block
    marked as written by the agent with its age, newlines kept and markup
    shown as text; it survives restoring the scope and a restart of the app;
    a window with an older tab copy (second window or popout) still shows it
    after a rename elsewhere; the Manage CLIs switch off refuses
    `tab_get_info` / `tab_set_activity` / `tab_set_handoff` from a running tab.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual QA, results (`tab_set_results`, step 3; `cockpit.mcp.results`):
    in a local project, ask a new local agent to call `tab_get_info`, then
    `tab_set_results` with a few project-relative paths (a PNG, a Markdown
    file, one file that does not exist yet, one with `<b>` in its label). Check
    the detail pane shows the "Agent results" fold under the handoff with each
    label and its path as plain text and "Listed by the agent ... ago"; nothing
    opens or is created by drawing it; clicking an existing file opens its
    viewer tab in that project (Back returns to the agent tab) and closes the
    cockpit; clicking the missing one shows "Unavailable" and opens nothing;
    absolute paths, `..`, `C:\`, `file://` and a symlink out of the project are
    refused by the tool; replace a listed file by a symlink to a file outside
    the project and click it: "Not opened: it is outside the project"; the
    Root console, a box tab, a remote and a worker-hosted project answer
    `unavailable`; the list survives restoring the scope and a restart, and a
    second window with an older tab copy still shows it.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual QA, progress (`tab_set_progress`, step 4;
    `cockpit.mcp.progress`): ask a new local agent to call `tab_get_info`, then
    `tab_set_progress` with three steps (done, active, pending). Check the
    detail pane shows "Agent progress" under the results with each label and
    the words done / in progress / pending, "Reported by the agent ... ago",
    no spinner; the same steps again change nothing; two active steps, a
    duplicate id, an id with capitals or spaces and nine steps are refused;
    after 30 minutes, after restarting that agent (the new run's grant) and
    while its machine is down the section reads "(past report)" with the
    active step as "was in progress", never as running; an empty list clears
    it; it survives restoring the scope and a restart.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual QA, blocker (`tab_set_blocker`, step 4;
    `cockpit.mcp.blocker`): ask the agent to call `tab_set_blocker` with one
    line. Check it replaces the activity line under the roster row, tagged
    "Agent reports blocked" with a relative time, and the detail pane shows
    "Agent-reported blocker"; the Needs-you count, the row's state mark and
    the sort do not change (an idle agent that reports a blocker is still
    idle); text is shown as text (`<b>`), a two-line text is refused;
    `text: null` restores the activity line; it is gone after 30 minutes and
    after restarting the agent.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual QA, verification (`tab_set_verification`, step 4;
    `cockpit.mcp.verification`): ask the agent to call `tab_set_verification`
    with a passed entry, a failed one with a two-line note and a not_run one.
    Check the detail pane shows "Agent-reported checks" below the progress
    with "Reported by the agent at <time> (<ago>). ... did not run or check
    these." (never "verified"), each outcome as a word, notes keeping their
    line breaks, markup shown as text; an unknown outcome and nine entries are
    refused; the list survives a restart and a second window with an older tab
    copy still shows it; with all the notes full of multi-byte text the write
    that crosses 32 KiB is refused as too large and nothing changes.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual QA, attention (`tab_request_attention`, step 5;
    `cockpit.mcp.attention`): ask a local agent that is idle and not asking to
    call `tab_get_info`, then `tab_request_attention` with a two-line
    question. Check "Agent asks 1" appears in the Needs-you rail (wide Now,
    the icon rail's popover in the middle band, the narrow chip and Root's
    rail), the header badge and its tooltip count it, the question is shown as
    text (try `<b>x</b>`), clicking the row opens that tab's conversation and
    answers nothing. Dismiss (rail and detail pane) hides it, the badge falls,
    and asking the identical question again changes nothing; a changed
    question is a new item. Make the same tab ask a real question (the CLI's
    own prompt): it is listed under Asking only, counted once. Options or an
    answer argument are refused; the question is gone after restarting the
    agent, after 24 hours (host clock) and when the tab is closed (a reopened
    tab has none); a second window with an older tab copy cannot bring a
    dismissed question back.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual QA, milestones (`tab_add_milestone`, step 5;
    `cockpit.mcp.milestones`): ask the agent to call `tab_add_milestone` with a
    `requestId` and one line. Check "Agent milestones" in the detail pane
    (newest first, host time, "Reported by the agent"), the same `requestId`
    again adds nothing, a 21st milestone drops the oldest, a two-line text is
    refused, markup shows as text. Close the cockpit, add a milestone from the
    agent, reopen Tonight: "While you were away" lists it under "Milestones
    reported by agents" with the "agent-reported" tag and one dated before the
    window is not listed; after a restart of the app the list survives.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] OpenCode 2 credential sharing (2026-10-22): install/Update/remote and
  the latest-release source already moved to V2 (the user's call, same day),
  so until `agent_auth` can share V2's credential records without sharing its
  conversation database, a V2 sign-in/refresh may have to be repeated per
  scope. Legacy `auth.json` is imported once by V2, not kept synchronized
  after sign-in/refresh. Preserve account/command guards and use `home_io`;
  never write a live, attacker-controlled SQLite path from the host. A bridge
  running inside the existing fence via the public credential API needs a
  separate design.
- [ ] OpenCode 2 ignores the inline `provider.ollama.whitelist` (2026-11-20,
  2.3.2): its config migration drops `whitelist`/`blacklist`, and its built-in
  Ollama discovery (`/api/tags` + `/api/show`) lists every installed model, so
  `local_drivers::opencode_ollama_config` no longer limits the picker to the
  loaded ones. A config model's `limit.context` does still win (that is how
  the context % follows Ollama's window). Find 2.x's way to hide models.
  2.4.1 (2026-11-23) still drops it, and now lists config-only providers in
  the full TUI's picker, so a local tab shows every installed model there.
- [ ] 🖐️ OpenCode 2 context % follows Ollama: open a local OpenCode tab on a
  model Ollama runs below its trained window (32 768, the context setting) and
  send a prompt: the sidebar/status % is measured against that window, not the
  trained one (262 144 for `qwen3-coder`).
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] OpenCode 2 structured model/form APIs: evaluate replacing picker scrolling
  and question screen scraping with authenticated, per-tab server data. Keep
  browser payloads opaque and preserve the CLI's own permission choices.
- [x] OpenCode 2.6.4 round on Linux (2026-12-18; done 2026-12-20 as the 2.6.5 round, checklist §1.5): the Windows round had no tmux, so
  only the store, plugin record and help text were compared (checklist §1.5,
  "2.6.4, partial"). Run `scripts/verify-cli/opencode/round.sh` on 2.6.1 and 2.6.4,
  then bump the row. Look at: pipe-backed shell commands now get `TERM=dumb`/`NO_COLOR`
  (the `shell_mask` tails), tool output cut from the middle with a marker, and the
  new `Ctrl+Shift+P`/`Super+K` palette keys. No workaround became unnecessary and no
  new tab-facing capability turned up in the 2.6.2 (never released) to 2.6.4 notes.
- [ ] 🖐️ OpenCode 2 local tab/Reader QA (`agents.opencode.v2`): two tabs in one
  folder, `/new`, child agents, restore, local Ollama model launch, Reader
  text/Changes and project export/import. CLI flags and fixture tests do not
  verify the live integration; Tabtivity was not restarted.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Local-model OpenCode in the full TUI (`agents.opencode.v2`, 2026-12-06): open a new local-model
  OpenCode tab on an Ollama model — it starts in the full TUI (no `oc mini` banner), on that model; Tab
  switches Build/Plan, `/model` opens the picker; restart the app and the tab comes back in its
  conversation on the same model; a phone prompt sent mid-turn shows `N queued`, and Send now stops the
  turn and runs it at once.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ OpenCode permission and `mini` questions from the Chat (`agents.opencode.v2`): in a full and a
  `--mini` OpenCode tab with `"permission": {"shell": "ask"}`, ask for a command: the tab's lamp turns to
  decision and the Chat shows the command with Allow once / Always allow / Reject; each answers from the
  Chat and from the phone (`mini`: Always allow then asks Confirm / Cancel). Run from the checklist §1.5
  against OpenCode 2.2.5 with a stub model, never in a tab.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

- [ ] Live-check Codex resume after a deliberate backend restart (2026-09-15):
  tabs started together in one folder must retain distinct conversations.
  Old duplicate assignments now open Codex's session picker in the conflicting
  tab; choose its intended conversation. Verify close/reopen and trusted-hook
  tracking too. Automated regression covers duplicate binding within one poll
  and reservation of saved resume targets; no live Tabtivity restart performed.

*New feature. Generalizes the existing single "Local Model" tab (Mistral `vibe`)
into a family of local, Ollama-backed agent tabs — Claude Code, Hermes, OpenClaw,
OpenCode — that behave exactly like the vibe local-agent tab does today (per
active local model, `kind: "local_agent"`, same persistence/rehydrate path).*

**Status (reconciled 2026-07-28): #72, #73 and #75 are shipped** — the group was
built backend-first as `LOCAL_DRIVERS` in `commands/ollama.rs` and every box had
been left unticked. Genuinely open: **#78** (nothing surfaces this anywhere, so
the feature is invisible), **#77** (a real `RESUMABLE_AGENTS` collision, see
below), and the #74/#76 remainders.

*Files (as built): `src/components/tabs/TabBar.tsx`, `src/components/tabs/NewTabMenu.tsx`,
`src-tauri/src/commands/ollama.rs` (`LOCAL_DRIVERS`), `src/stores/tabs.ts` (`cmdToKind`,
`RESUMABLE_AGENTS`, `isRestorableTab`), `src/components/layout/CenterPanel.tsx`
(local_agent rehydrate), `src/components/layout/SettingsSubPanels.tsx` (Ollama
panel), backend `commands/ollama.rs`, `terminal/mod.rs`, `lib.rs`.*

**Key enabler — already on disk.** The installed `ollama` (≥0.30.x) ships
`ollama launch <integration> [--model <model>] [--config] [-- <extra>]`, which
**installs the agent if missing, configures it against the local Ollama endpoint,
then launches it**. `ollama launch --help` lists (among others): `claude`
(Claude Code), `hermes`, `openclaw`, `opencode`, plus `codex`, `copilot`, `cline`,
`qwen`, `droid`, `kimi`, `pi`. This removes the bespoke per-agent config the vibe
path needs (`prepare_local_agent` writing `VIBE_HOME/config.toml`): for these
agents Tabtivity just spawns `ollama launch <id> --model <model>` in a PTY. `vibe`
is **not** an `ollama launch` integration, so it keeps its current dedicated path
unchanged; the new agents are additive.

**Prerequisites & caveats (document in the Ollama panel + per item):**
- Every one of these needs Ollama to actually **load** a model. The dev machine's
  Ollama install is currently broken (missing `llama-server` runner) — none will
  work until that's reinstalled. Gate the UI on `ollama_status` ("loaded"/"idle")
  and surface the broken-runner message (`friendly_ollama_error`).
- These are **agentic** (file edit / bash / tool calls); they need a tool-calling
  model and a **≥64k context window**. `ollama launch` configures `num_ctx` for
  the chosen model; recommend `qwen2.5-coder`/`qwen3*` in the picker, warn on tiny
  models.
- Endpoint differences are handled by `ollama launch`, but note them: Claude Code
  uses Ollama's **Anthropic Messages API** compat (`ANTHROPIC_BASE_URL=
  http://localhost:11434`, `ANTHROPIC_AUTH_TOKEN=ollama`) — this **supersedes** the
  earlier "needs a LiteLLM proxy" note; Hermes/OpenCode use `/v1`; OpenClaw uses
  the **native** `/api/chat` (its `/v1` tool-calling is unreliable). OpenClaw is a
  messaging-gateway agent more than a pure coding agent — include it as requested
  but rank it lowest.

72. **Generalize `local_agent` into a multi-agent registry.** ✅ Implemented ·
    🧪 Awaiting live QA. Introduce a single
    source of truth, e.g. `LOCAL_AGENTS: { id, label, launch, endpointNote,
    resumable }[]` in `src/stores/tabs.ts` (exported), with rows for `claude`,
    `hermes`, `openclaw`, `opencode` (launch via `ollama launch <id>`), and the
    existing `vibe` flagged `special: true` so it keeps its `prepare_local_agent`
    path. Spawn shape for the new ones: `addTab({ cmd: "ollama",
    args: ["launch", id, "--model", model], kind: "local_agent",
    label: <model> })`. Keep `kind: "local_agent"` so all the existing tiling,
    activity-spinner, and persistence wiring applies untouched.
    - **Shipped as `LOCAL_DRIVERS` in the *backend*** (`commands/ollama.rs:2211`),
      not `LOCAL_AGENTS` in `tabs.ts` — the frontend reads it over IPC (#73).
      Roster drifted from the plan: `hermes` was **dropped**, `codex` and `droid`
      **added**; rows are claude, codex, opencode, droid, openclaw. `vibe` kept
      its separate path as specified.
    - [x] 🤖 Automated test — `commands/ollama.rs:2469-2490` covers the registry
      rows and argv construction.
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - **Pi and Cline added (2026-10-06, `docs/local_drivers_pi_cline_plan.md`).**
      Launch-only rows (`ollama launch pi|cline --model <m>`); Pi is light
      (leads with OpenCode), Cline heavy. A local-model home (`<scope>.local`)
      is now receive-only in `agent_auth`: `ollama launch cline` rewrites
      Cline's `providers.json`, its login file. Pi installs as
      `@earendil-works/pi-coding-agent` (the old name is deprecated; `ollama
      launch pi` migrates a legacy install itself). Pills `localDriver.pi`,
      `localDriver.cline`.
      - [x] 🤖 Automated test — `commands/ollama.rs` driver tests,
        `agent_auth.rs` `a_local_model_home_receives_logins_but_never_feeds_them_back`,
        `LocalModelGpuGate.test.ts`.
      - [ ] 🖐️ Manual test — + → Local Model → Pi / Cline opens, answers,
        edits a file; afterwards a plain Cline tab elsewhere still uses its own
        provider.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
    - [ ] Codex on a non-thinking model could stay on `ollama launch`: 0.34's
      `launch` forwards args after `--` (`ollama launch codex --model <m> --
      -c model_reasoning_effort="none"`). Needs a `--help` probe for
      `EXTRA_ARGS` and `local_launch_line_ok` accepting that form; the direct
      `codex --oss` path works today, so this is optional
      (`docs/local_drivers_pi_cline_plan.md` step 3).

73. **Backend: `local_launch_argv` + ensure-running command.** ✅ Implemented ·
    🧪 Awaiting live QA. Add a pure helper
    in `commands/ollama.rs`, `local_launch_argv(integration, model) ->
    Result<Vec<String>, String>`, that (a) checks `integration` against an
    allowlist of supported `ollama launch` ids, (b) runs the existing
    `validate_model_name(model)` (reuse — guards the argv), and (c) returns
    `["launch", <id>, "--model", <model>]`. Expose a thin command
    `prepare_local_launch_agent` that calls `ensure_ollama_running` then returns
    the argv (mirrors `handleOllamaModel`'s `ensure_ollama_running` step).
    Register in `lib.rs`.
    - **Shipped under different names:** `prepare_local_launch`
      (`commands/ollama.rs:2324`) and `list_local_drivers` (`:2295`), plus
      `fallback_spec` (`:2273`) for drivers `ollama launch` doesn't cover.
      Registered at `lib.rs:1103-1104`. `validate_model_name` is reused as
      planned (`:2325`). **Deviation:** `ensure_ollama_running` is *not* folded
      into the command — the frontend calls it first (`TabBar.tsx:617`).
    - [x] 🤖 Automated test — `commands/ollama.rs:2469-2490` covers allowlist
      acceptance and rejection of unknown ids / injection-y model names.
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

74. **`cmdToKind` + spawn path for `ollama launch` tabs.** Teach
    `cmdToKind` (tabs.ts) that `cmd === "ollama"` with a `launch` first-arg maps to
    `local_agent` (today it only knows `claude|codex|gemini|vibe`). Confirm the PTY
    spawn in `terminal/mod.rs` inherits a PATH that includes `~/.local/bin`
    (agents `ollama launch` installs land there — same concern as vibe); add it to
    the spawn env if missing. No `VIBE_HOME` injection for these (only `vibe`).
    - **PARTIAL.** PATH augmentation is done (`src-tauri/src/paths.rs:87`), and
      the spawn path works because these tabs carry `kind: "local_agent"`
      explicitly at creation (`TabBar.tsx:631`). Still missing: `cmdToKind`
      (`src/stores/tabs.ts:3965-3978`) takes **no args** and has no
      `ollama`→`local_agent` row, so the mapping only fails on *restore* —
      currently moot because these tabs aren't restorable (see #77).
    - [ ] 🤖 Automated test — `cmdToKind("ollama", ["launch","claude",…])` →
      `"local_agent"`; unchanged for plain `ollama`/`bash`.
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

75. **Picker UI: choose which local agent runs the active model.** ✅ Implemented ·
    🧪 Awaiting live QA. Today the
    add-tab menu / `LocalModelMenu` launches exactly one runtime (vibe). With ≥5
    options, add a submenu: "Local Agent ▸ [Claude Code · Hermes · OpenClaw ·
    OpenCode · Mistral (vibe)]", each launching the **active** `settings.ollama_model`
    via the matching path. Reuse the existing reveal/close + status-lamp scaffold
    in `LocalModelMenu.tsx`; gray out entries when `ollama_status` isn't
    "loaded"/"idle". Optionally persist a `settings.default_local_agent`.
    - **Shipped in the +/new-tab menus** (`TabBar.tsx:223-228,614-636`,
      `NewTabMenu.tsx:95-103,190-212`), **not** in `LocalModelMenu.tsx`.
      Gating uses the backend's per-driver `available` flag rather than
      `ollama_status`. `settings.default_local_agent` was **not** built — that
      clause stays open.
    - [x] 🤖 Automated test — picker rows follow `list_local_drivers`; selection
      dispatches `prepare_local_launch` (argv) vs the vibe env path.
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

76. **Per-agent wiring — Claude Code, Hermes, OpenClaw, OpenCode.** With #72–#75 in
    place each is one `LOCAL_AGENTS` row, but verify per agent: `claude` →
    `ollama launch claude --model <m>` (Anthropic-compat, no `/v1`); `hermes` →
    `ollama launch hermes --model <m>` (`/v1`, raises ctx); `opencode` →
    `ollama launch opencode --model <m>` (`/v1`, writes `~/.config/opencode/
    opencode.json`); `openclaw` → `ollama launch openclaw --model <m>` (native
    `/api/chat`). First launch may run an interactive `ollama launch` setup —
    decide per agent whether to pass `--config`/`--yes` (e.g. `droid --config`
    "does not auto-launch"). Tab label e.g. `Claude Code · <model>`.
    - **OpenClaw wired.** Added as a launch-only `LOCAL_DRIVERS` row in
      `commands/ollama.rs` (`ollama launch openclaw --model <m>`, no fallback —
      `ollama launch` installs+wires the gateway). Also registered as a standalone
      installable agent in `commands/agents.rs` (`npm install -g openclaw`, bin
      `openclaw`) and in `AGENT_ITEMS`/`AGENT_CMDS` so it appears in the regular
      agent add-menu. Resume parity deferred to #77 (dropped on relaunch like vibe).
    - **PARTIAL.** claude / codex / opencode / droid / openclaw are wired
      (`commands/ollama.rs:2212-2256`, `commands/agents.rs:122-128,168-174`).
      **`hermes` is absent everywhere** — decide whether to add it or drop it
      from this item. The `--config`/`--yes` decision is still unrecorded for
      every agent except the OpenClaw bullet below.
    - [ ] 🤖 Automated test — table test: each id → expected argv + endpoint note.
    - [ ] 🖐️ Manual test — each agent opens, sees the model, completes one edit.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

77. **Persistence / resume parity (follow-up).** Start at **vibe parity**: these
    `local_agent` tabs are **not** resumable (dropped on relaunch like vibe today),
    so `isRestorableTab` stays false for them — no change needed beyond confirming
    they aren't accidentally caught by `RESUMABLE_AGENTS`. Track real resume as a
    later step: `ollama launch codex --restore` exists, Claude Code has its own
    `--resume`; map these into `RESUMABLE_AGENTS`/backend `resolve_*_session` only
    after the live-session hook story (Group F #39d) is confirmed per agent.
    - **⚠️ Concrete collision, not hypothetical.** `RESUMABLE_AGENTS`
      (`src/stores/tabs.ts:4043-4057`) contains `opencode`, `codex`, `qwen`…,
      and `isResumableAgentTab` (`:4073`) matches on `kind === "local_agent"`.
      An `ollama launch` tab is safe (its `cmd` is `"ollama"`), but a
      **fallback** driver tab spawns with `cmd: "codex"` / `"opencode"` —
      exactly the ids in that list. This is the "confirm they aren't
      accidentally caught" case, and it currently **fails**. No test asserts the
      persist filter drops them.
    - [ ] 🤖 Automated test — a launched `local_agent` tab for each new id is
      filtered OUT by the persist filter (matches vibe), **including the
      fallback spawn shape**.
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

78. **Discoverability in the Ollama panel.** In `SettingsSubPanels.tsx` (Ollama
    panel), add a short "Local agents" section listing the supported `ollama
    launch` integrations with one-line descriptions + the 64k-ctx / tool-calling
    caveat, and a note that they auto-install on first launch (so, unlike vibe,
    no separate "Install …" button is required). Link the picker to it.
    - [ ] 🤖 Automated test — n/a (static copy) or a render smoke test.
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

200. **The GPU is not something to be assumed.** ✅ **Done** (2026-07-29).
    Ollama ≥0.32 **drops integrated GPUs by default** ("dropping integrated GPU;
    to enable, set `OLLAMA_IGPU_ENABLE=1`"), so an update silently moved every
    model on an APU machine onto the CPU with nothing in the API to say so but a
    `size_vram` of 0 — which is also exactly what a model too large to fit looks
    like. Three parts, all shipped:
    - `ensure_ollama_running` sets `OLLAMA_IGPU_ENABLE=1` on the server **Tabtivity
      itself** spawns (an explicit value in the environment is left alone — a
      user who set `0` meant it). A systemd-managed server is out of reach from
      app code and needs the drop-in the notice offers.
    - `load_ollama_model` takes a `device` (`auto`/`gpu`/`cpu` → `num_gpu`
      omitted/`999`/`0`); the 🧠 menu's "Load into memory" rows show **GPU** and
      **CPU** buttons whenever the machine has any GPU at all, and the single
      Load button only when it has none. Verified against the live server:
      `num_gpu: 0` → `size_vram: 0`, `num_gpu: 999` → full offload.
    - `ollama_gpu_status` diagnoses the gate and offers the systemd drop-in
      through `runInstallInTab`. It requires **four** facts to line up
      (`model_on_cpu` ∧ `gpu_present` ∧ `integrated_only` ∧ the installed server
      still offering the flag, read from its own `ollama serve --help`) before
      `igpu_dropped` is set, because blaming a setting for an ordinary
      out-of-VRAM would send the user to reconfigure a system service for
      nothing.
    - [ ] 🤖 Automated test — `LoadDevice::num_gpu` mapping, and that the
      diagnosis stays false when only some of the four facts hold.
    - [ ] 🖐️ Manual test — the notice itself has never rendered (the machine it
      was found on was fixed before the UI existed); the CPU/GPU buttons are
      verified at the protocol level only.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

201. **The runtime is not something to be assumed either.** Ollama is not a
    choice Tabtivity made; it is a fact wired into 33 `#[tauri::command]`s across
    `commands/ollama.rs` (4 350 lines), 18 `invoke` sites in `src/`, four
    `settings.json` keys, and a literal `TcpStream::connect("127.0.0.1:11434")`
    in `ollama_http` (`:54`). Surveyed 2026-07-29. **The verdict is not
    "switch"** — it is that the *assumption* is now more expensive than a seam
    would be, and that one alternative fixes a defect this repo has already
    documented.

    **Why Ollama stays the default.** `ollama launch` is the whole premise of
    #72–#78: it installs a coding agent, wires it against a local endpoint and
    runs it, and **nothing else in the field does this**. llama.cpp, LM Studio,
    Lemonade and Jan all *serve* models; none of them stands up an
    Anthropic-compatible endpoint and configures Claude Code, Codex, OpenCode
    and Droid against it. Replacing Ollama outright would delete this group.

    **Why a seam is worth having anyway.** Three separate pressures, only the
    third of which is speculative:
    - **The iGPU, i.e. #200.** That item exists because Ollama ≥0.32 drops
      integrated GPUs by default and the remedy is an environment variable plus
      a systemd drop-in the user has to be talked through. llama.cpp's **Vulkan**
      backend and AMD's **Lemonade** (open source, AMD-co-developed, llama.cpp
      via Vulkan/ROCm, and NPU offload through ONNX Runtime GenAI on Ryzen AI
      300-series) treat an APU as a first-class target rather than as something
      to be re-enabled. On the machine #200 was found on, this is not a
      preference — it is the difference between the GPU being used and not.
    - **Model management is no longer the differentiator.** `llama-server` now
      has **router mode**: several models in isolated child processes, on-demand
      load, LRU eviction, one OpenAI-compatible endpoint, auto-discovery of the
      `~/.cache/llama.cpp` tree. `llama-swap` does the same as a proxy in front
      of llama.cpp/vLLM/TabbyAPI. The thing Ollama was actually better at is
      upstream now.
    - **Direction of travel.** Reported through 2026: a closed-source desktop
      GUI (later relicensed), a pivot toward hosted proprietary models, a $65M
      Series B, and repeated CVEs including one in the GGUF loader rated 9.1.
      None of this breaks Tabtivity today, and none of it should be treated as
      settled fact without checking — but a hard dependency with no seam is how
      a vendor's roadmap becomes ours.

    **Explicitly out of scope:** vLLM (multi-user GPU serving — the wrong shape
    for a desktop app), MLX (Apple-only, and Ollama already uses it there), and
    LM Studio (proprietary, GUI-first; Tabtivity already owns the UI, so the `lms`
    CLI would buy only a second model manager).

    Four parts, in increasing size. **201a is independent and worth doing on its
    own** — do not let it wait on the rest.

    **201a — `ollama_host` is a setting that does nothing.** ✅ **Done**
    (2026-07-29). It was declared (`schema/settings.rs`) and read by **no code on
    either side**, while `ollama_http` connected to the literal
    `127.0.0.1:11434` — so anyone running Ollama on another port or in a
    container had a field in `settings.json` that was silently ignored. Now
    `resolve_ollama_addr` (pure, tested) is the single answer to "where is the
    server", read on every call (a settings write is not an event this module
    hears) and honoured by the transport, the pull streamer, the reachability
    probe, `ensure_ollama_running` and the `vibe` provider's `api_base`.
    Four decisions are the fix rather than incidental to it:
    - **`https://` is an error, never a downgrade.** This transport is a raw
      `TcpStream` speaking HTTP/1.0; connecting in the clear to an address the
      user wrote as TLS would put their prompts on the wire while the setting
      says otherwise. Refused with a sentence.
    - **A non-loopback host needs `ollama_allow_remote_host` (new, default
      false).** Two keys rather than one, because they are different decisions:
      another *port* is still local inference, another *host* means every prompt
      and every file an agent reads leaves this machine. Judged on the literal
      that was typed, never on what it resolves to.
    - **`ensure_ollama_running` only starts a server it could own.** A remote
      endpoint is refused with its address rather than answered by silently
      spawning a *local* server the caller was never pointed at; the systemd
      branch runs only for the default address (the unit binds what the unit
      says, so starting it to satisfy a request for 11500 reports success for
      the wrong server); and a spawned `ollama serve` gets `OLLAMA_HOST`, or a
      non-default port would bind 11434 and then time out being waited for.
    - **The connect is bounded (`OLLAMA_CONNECT_TIMEOUT`, 4 s).** Making a remote
      host reachable at all is what made this necessary: a bare
      `TcpStream::connect` at a host that is off or mistyped blocks on the
      kernel's TCP retries for over two minutes. Loopback refuses instantly and
      never reaches the bound, so the default configuration is untouched.

    Two things this turned up and one it deliberately does not do. `ollama
    --version` is **not** pointed at `ollama_host` — that was tried, and it costs
    the documented "`check_remote: false` touches no network" property *and*
    2 minutes per call against an unreachable host; the version wanted there is
    the installed binary's, and `parse_version` already scans past the
    server-unreachable warning. And with an unreachable **remote** host each
    local-model read costs up to 4 s per request (a `list_local_drivers` makes
    two), which is bounded and noticeable — one more reason that path is opt-in.
    Still **not** covered, and belonging to 201b/201d rather than here: the
    `ollama launch` argv handed to a PTY carries no `OLLAMA_HOST`, so a local
    agent tab still wires itself against the default endpoint; and there is no
    UI for either key — both are edited in `settings.json`.
    - [x] 🤖 Automated test — `commands::ollama::tests`, seven cases:
      unset/blank is byte-for-byte the old address, ports and `http://` and
      bare-`:port`/`11500` and `0.0.0.0`/IPv6 spellings, `https://` refused,
      remote refused without the opt-in and accepted with it, a header-injecting
      host refused, and `addr_is_loopback` for the ensure-running gate.
    - [ ] 🖐️ Manual test — verified live against a second `ollama serve` on
      11500 via `TABTIVITY_STATE_DIR` + `examples/ollama_probe.rs` (2026-07-29):
      the configured port returns that server's own model list (a different set
      from the systemd server's, which is the proof it did not fall back), a
      port with nothing listening reports `not_running` instead of quietly
      reaching 11434, and both refusals surface their sentence.
      - [x] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

    **201b — name the seam.** A `LocalRuntime` trait over the ~6 questions Tabtivity
    actually asks: is it up, list models, model capabilities, load/unload,
    what is resident, pull. Ollama becomes the first implementation, not the
    only shape. Deliberately **do not** abstract what is genuinely Ollama's —
    `ollama launch`, the registry manifest-digest update check, the systemd
    drop-in, `OLLAMA_IGPU_ENABLE`: a runtime that cannot do those must *say so*
    (the `LocalDriverInfo.available` pattern), never pretend. Note the honest
    cost up front so nobody underestimates it: the settings keys, the command
    names, `src/lib/agents/localDrivers.ts`, `stores/agents/ollamaAutoload.ts` and the 🧠 menu
    are all *named* `ollama`, so this is a rename as much as a refactor.
    Persisted keys stay as they are — new fields are additive, or every existing
    `settings.json` needs a migration for a feature nobody asked for yet.
    - [ ] 🤖 Automated test — the Ollama implementation reproduces today's
      behaviour command-for-command; a driver reporting no `launch` support
      empties the local-agent group with a reason rather than silently.
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

    **201c — a second implementation, as the proof the seam is real.**
    **Lemonade first**, for two reasons that are not "it is newer": it answers
    #200's actual defect, and it exposes **Ollama-compatible** endpoints
    alongside OpenAI- and Anthropic-compatible ones, so it can be tested behind
    the existing transport before any of it is generalized. `llama-server`
    router mode second, as the no-vendor option. Verify the Linux install path
    and the Vulkan/iGPU claim on this machine before committing to either —
    both are third-party claims at this point, not measurements.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test — a model loads onto the 890M **without** the
      `OLLAMA_IGPU_ENABLE` drop-in, and `ollama_gpu_status`'s equivalent reads
      it as on-GPU.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

    **201d — the picker, and what it must admit.** A runtime selector in the
    Ollama settings panel (which #78 is already opening up), plus the sentence
    the local-agent group needs: with a non-Ollama runtime selected, the
    `ollama launch` agents are **not available**, and the menu has to say which
    of the two reasons emptied it — exactly the distinction
    `needs_tools_unsupported` already draws for a model that lacks `tools`.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

    **Priority: below #74/#76/#77/#78.** Those finish a feature that is
    currently invisible and carry a known `RESUMABLE_AGENTS` collision; this one
    buys optionality. 201a was the exception — a defect, small, and a
    prerequisite for the rest — and is done.

202. **A capable model is not a suitable one.** ✅ **Shipped** (2026-07-29),
    unverified in the UI. Reported: Codex and Claude Code on a local model
    answer a trivial prompt with nonsense, while Mistral/vibe on the same model
    is fine. Measured on `qwen3-coder:latest` (`tools`, no `thinking`): the
    plain Ollama chat endpoint answers `"test"` sensibly in 27 tokens / 3.0 s,
    while the exact launch line `prepare_local_launch` builds for Codex put
    **5128 tokens** of harness in front of the same model, which then ran away
    past **4100 tokens** without stopping. So the defect is not a missing
    capability — it is the *weight of the agent's own prompt*, which no
    `/api/show` field reports.
    - The proposed fix, gating these drivers on the `thinking` capability, was
      **rejected as measured**: on the reporting machine no installed model
      carried both `tools` and `thinking` (`qwen3-coder`/`llama4` have tools and
      no thinking; `deepseek-r1` has thinking and no tools, so the existing tool
      gate already withholds it). Gating on `thinking` would have removed Codex
      and Claude Code from the 🧠 menu for **every** model present rather than
      steering anyone to a better one. Claude Code is also the control that
      rules out the wire protocol: it has no fallback, so it *always* goes
      through `ollama launch` (`wire_api = "responses"`) while Codex on a
      non-thinking model is forced onto the direct `--oss` path — two
      transports, same complaint.
    - Shipped instead: `LocalDriver::heavy_harness` → `LocalDriverInfo` → a `⚠`
      with a sentence on the row in both the **+** menu and the tab-bar menu
      (`AddMenuEntry.caution`, which cautions without disabling — `available`
      stays the only field that withholds a row). True for all five
      `LOCAL_DRIVERS`, because all five are coding-agent CLIs written against
      hosted frontier models; a driver built for local models sets it `false`,
      which is what `vibe` would do if it were ever moved into that registry.
    - [ ] 🤖 Automated test — the flag survives `list_local_drivers` for an
      *unavailable* driver too (the menu must not be the thing that decides a
      hidden row's caution), and a `false` row renders no caution.
    - [ ] 🖐️ Manual test — the `⚠` renders and reads correctly in both menus and
      in all five languages; the tooltip is reachable (it is `title` + an
      `aria-label`, on a `<span>` inside a `<button>`).
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - Left undone deliberately, both offered and declined: promoting vibe as the
      recommended local driver, and stripping the user's own MCP servers from a
      local Codex tab via `-c mcp_servers={}`. The second is a real lever — a
      local Codex tab inherits `~/.codex/config.toml`, so declared MCP tool
      schemas are inside that 5128-token prompt — and is worth its own item if
      the caution turns out not to be enough.

---

- [ ] Live-check fenced Codex without a sandbox-backend override (2026-09-15):
  the forced `features.use_legacy_landlock` (2026-09-14) is gone — Codex
  0.154.0 warns it is deprecated on every start, and its legacy backend panics
  on workspace-write unless `/tmp` is excluded from the writable roots. Nested
  bubblewrap stays impossible under the fence (AppArmor `unpriv_bwrap` denies
  the second user namespace), so expect Codex to report the failed sandbox and
  ask to run outside it; confirm "approve for session" makes that a one-time
  question, and that the fence still bounds writes to the project roots. If
  the per-command asking is unbearable, the honest options are a fence-off
  toggle for that project or a Codex-side exec rule, not another backend flag.
  2026-09-28: letting Codex's bwrap nest via AppArmor was rejected (it can't
  be limited to the fence; see `docs/context/agent_authority.md`). Next
  lever to live-check: Codex auto-review (`approvals_reviewer =
  "auto_review"`) answering the sandbox-failed retry requests.

203. **Manage CLIs is two lists, not one.** ✅ **Shipped** (2026-08-31). The
    panel rendered every CLI in the registry as a full install card, sorted
    installed-first, so the handful of entries anyone manages (enable, remove,
    reinstall, schedule) sat above a dozen cards nobody had asked for and the
    list only gets longer as agents are added. It is now two `SettingsSection`s
    over one card renderer — **Installed**, always listed, and **Available to
    install**, which shows *nothing* until a query is typed into its search box
    (matched on the label, the id and the binary name, since a CLI is looked for
    by whichever of the three the user happens to know). The empty states are
    stated rather than blank: a count + "type a name" with no query, a named
    miss for one that matches nothing, and "everything is installed" when the
    catalog is exhausted.
    - [ ] 🖐️ Manual test — both sections render, the search finds a CLI by
      label/id/bin, an install from a search result moves the card to
      **Installed** on the next refresh, and the three empty states read
      correctly in all five languages.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

204. **Agent fence — confine local agents to their project or box.** ✅
    **Implemented 2026-08-31; automated coverage added; live QA pending.**
    Default-on Linux `bubblewrap` boundary for agent/local-agent tabs, with a
    global toggle + read-only toolchain allowlist and per-project
    inherit/off/on override. The backend owns the decision, fails closed when
    bubblewrap cannot actually create a namespace, and computes project roots
    plus the union of every box membership. Container agents keep their
    container boundary; remote-host/macOS/Windows cases are named as not
    enforced. Filesystem only (network shared). See
    `docs/context/agent_authority.md` and `services/agent_fence.rs`.
    - [x] 🤖 Automated test — bwrap argv ordering/binds, decision matrix,
      override precedence, plain/multi-box/box-scope roots, agent-native
      add-dir flags + idempotence, multi-root transcript rw classification,
      frontend pill states/status reasons and settings-path round-trip.
    - [ ] 🖐️ Manual test after a deliberate backend restart:
      - [ ] Fenced Claude starts at all (fixed 2026-08-31: the fence now binds
        the binary's symlink-chain dirs, e.g. `~/.local/share/claude/versions`,
        instead of dying with `bwrap: execvp claude: No such file or directory`).
      - [ ] A Claude tab in a folder Claude has never been trusted in starts and
        waits for the user's answer (fixed 2026-09-04, found in a box: every tab
        carries an auto-typed `/rename <project>` submitted with a bare Enter,
        and in an untrusted folder Claude draws its trust dialog first — whose
        highlighted row is `No, exit`. The tab answered itself and died on
        launch with only `[process exited]`. Compounding it, the fence stages
        `~/.claude.json` as a copy rewritten from the host file at **every**
        spawn, so an acceptance made inside a tab was gone before the next one
        started and the dialog came back forever. Now: `claude_folder_trusted`
        is asked before the auto-type and the rename is skipped while the
        question is pending, and the answer is remembered in Tabtivity's own
        `<state_dir>/agent_trust.json` and re-applied to each staged copy for
        paths inside that tab's roots — the host file is still never written.)
      - [ ] The same folder asked about only ONCE: answer `Yes, I trust`, then
        open a second Claude tab there and confirm it goes straight in, and that
        a quit/relaunch in between does not bring the question back.
      - [ ] Claude's grey diff panel ("No changes this session") stays closed
        once closed (fixed 2026-09-09: the panel is Claude's own fullscreen-layout
        diff sidebar, which opens by itself once a session has changes and the
        tab is wide enough; closing it — `/diff` toggles it — writes
        `diffSidebarOpen: false` to `~/.claude.json`, which a fenced tab only
        ever sees as the stage copy rewritten at each spawn, so the panel came
        back in every new tab. Now `sandbox::CLAUDE_CARRIED_PREFS` names the
        `~/.claude.json` toggles harvested from the stage copy into
        `agent_trust.json` and re-applied to each later copy — the host file is
        still never written.) To test after a backend restart: close the panel
        in a fenced Claude tab, make an edit in a *new* fenced tab, confirm no
        panel; open it again with `/diff` in one tab and confirm the next tab
        keeps Claude's own auto-open behaviour.
      - [ ] Fenced Claude starts **logged in**, no per-tab login/onboarding
        (fixed 2026-08-31: `~/.claude.json` staged as a filtered per-project
        copy — login/onboarding kept, foreign projects' history/allowedTools
        stripped, writes die with the stage; containers get the same mount).
      - [ ] Plain local Claude: `~/.ssh` and another project are absent; edits
        inside its project work; `/rename`/SessionStart resume survives respawn.
      - [ ] Repeat the boundary/edit check in Codex and Gemini.
      - [ ] Member A's agent can list/edit member B and the box folder; a
        box-scoped agent can do the same; native add-dir flags are present.
      - [ ] Pill cycles default → off → on; off lets a newly respawned agent see
        the ordinary home while existing tabs remain unchanged.
      - [ ] Remote project says “not enforced: remote host” and still spawns.
      - [ ] Container project skips the fence and keeps the container boundary.
      - [ ] Missing bubblewrap gives the readable fail-closed error and the
        install row; after install/recheck the row disappears.
      - [ ] A shell tab in the same project remains unfenced.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

- [ ] **Shift+Tab reaches a Codex tab.** xterm.js has no kitty keyboard
  protocol and no `modifyOtherKeys`, so Shift+Tab left it as the legacy backtab
  `ESC [ Z` — which codex-cli 0.151.0 does not bind to anything, so the key was
  inert in every Tabtivity Codex tab while its own footer advertised "shift+tab to
  cycle". Fixed 2026-08-31: `terminalControl.shiftTabForAgent` re-encodes it as
  the CSI-u form `ESC [ 9 ; 2 u` for Codex panes only (Claude/Qwen read the
  backtab), on the desktop pane and on Tabtivity Mobile's mode walk alike. Verified
  in a bare PTY: `ESC [ Z` changed nothing, `ESC [ 9 ; 2 u` stepped the mode.
  QA:
      - [ ] Shift+Tab in a Codex tab steps to Plan mode and back.
      - [ ] Shift+Tab in a Claude tab still cycles its own modes.
      - [ ] Shift+Tab in a plain shell tab still sends a backtab (readline
        completion, `less`, an ncurses form).
      - [ ] The phone's mode chip lands on the mode it was asked for.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

- [~] **249 — Agents view + collected prompts** (2026-09-02; ✅ code-complete and
  automated tests passing, ⚠️ live QA pending). The file viewer's row grew a
  fourth entry, Files / Git / Apps / **Agents**: every agent tab of the scope
  that can carry schedules (live state, enabled count, next run, one click into
  the schedule dialog), plus the project's **collected prompts** — text kept
  without a tab in `agent_prompts.json`, sent to a chosen tab now or turned
  into a schedule with the dialog prefilled. *Send now* is a one-time schedule
  at the current minute, so it inherits the idle gate, claim, receipt and the
  one-hour window (a busy agent waits; after an hour it reads "missed"); a tab
  at its cap drops finished one-time entries first. Mirrored on the phone as
  31q. Locked by `AgentPromptSend.test.ts`, `AgentSchedulesView.test.tsx`,
  `services::agent_prompts` tests.
  - [ ] 🖐️ Manual desktop QA — open Agents in the side panel and in a Files
    tab; confirm every agent tab of the project is listed with a sensible
    state and count; collect a prompt, Send now to an idle agent and see it
    typed at the next idle point and the tab's ◷ status read Delivered; Send
    to a busy agent and see "Due now" until it settles; Schedule… opens the
    dialog with the text prefilled; edit/delete a prompt and see the phone's
    sheet follow.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [~] **Per-tab scheduled agent prompts** (2026-09-01; ✅ code-complete and
  automated tests passing, ⚠️ live QA pending). Multiple one-time/daily/weekday
  prompts are bound to a stable local-only tab target, claimed atomically, and
  delivered only after the live PTY has settled and is idle. Focus does not
  suppress delivery; the dialog explicitly warns that the current composer
  draft is replaced. Definitions/receipts stay in `agent_tasks.json` and never
  enter the project-tree session export.
  - 2026-09-02 fix (found via the phone's `tab_not_found`): `loadFromLayout`
    minted/kept `scheduleTargetId` on its `tabShape` helper but never on the
    restored entry, so every restored agent tab had no target — no ◷ on the
    desktop, the mobile bridge refusing the tab, and the startup orphan sweep
    emptying `agent_tasks.json` on each launch. The entry now carries the id,
    and every schedule write persists the scope so a freshly minted binding
    reaches disk before a quit. Locked by `TabScheduleTarget.test.ts`.
  - 2026-09-02 fix (restart audit): stopping a project (`deactivateProject` →
    `unloadScope`) dropped the whole in-memory scope, and the host's tab diff
    read that as every agent tab closed — deleting the project's schedules
    although its layout (and target ids) restore on the next activation. A
    binding is now deleted only while its scope still exists; a vanished scope
    keeps its schedules for the startup sweep to judge. App quit/relaunch was
    already intact: all active projects hydrate at launch with their ids.
    Locked by `AgentScheduleHostUnload.test.tsx`.
  - [ ] 🖐️ Manual desktop QA — add/edit/toggle/delete two schedules, verify the
    tab indicator/next/last status, a focused draft is replaced, a busy agent
    waits, an approval prompt blocks, a second due prompt waits for output plus
    idle, and a >60-minute occurrence records missed without backlog delivery.
  - [ ] 🖐️ Restart/DST QA — resumable Claude/Codex targets survive a deliberate
    restart; non-resumable schedules disappear; spring-gap time is skipped and
    an autumn repeated time fires once.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] **agent_tasks.json: an unknown schedule-rule variant fails the whole file**
  (Medium, residual of the 2026-10-15 screen #7). `AgentScheduleRule` is an
  internally tagged enum (`type`), so a rule kind a newer build adds (e.g.
  `"type":"hourly"`) still makes an older build reject all of
  `agent_tasks.json` — every schedule disappears from view. Unknown *fields* on
  the persisted structs load and are written back untouched (a `#[serde(flatten)]
  extra` map on each, follow-up F-b); an unknown field *inside* a rule is still
  dropped, since the rule variants carry no map. Fix idea: deserialize `rule`
  leniently (an `Unknown(serde_json::Value)` fallback via a custom `Deserialize`
  or a raw-value wrapper), never fire an unknown rule, and write it back
  verbatim, unknown fields included.

- [~] **Agent Schedule MCP** (2026-09-20; ✅ desktop v1 code-complete, ❌ never
  live-verified — `UntestedTag` id `scheduleMcp`): project agents propose rows
  in their own tab's schedule list over a separate `/mcp/schedule` path —
  self-target only, staged by default, no preface, no `/`·`!`·`#`·`$`·`@`
  messages, quotas. Runtime notes and
  the click-through: `docs/context/agent_schedule_mcp.md`.
  - [ ] 🖐️ Live QA — the six steps in `docs/context/agent_schedule_mcp.md`
    (needs a build with the new backend): propose → approve → idle delivery in
    Claude, Codex and a fenced tab; refusals; Apply level; revoke; restart.
  - [ ] Follow-ups: phone Approve / Dismiss; Gemini/Qwen/OpenCode flag
    recipes; remote/container reach; root-console scheduling tool.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

- [~] **250 — Per-tab prompt composer + collected-prompt history** (2026-09-02;
  ✅ code-complete, ❌ never live-verified). The Agents view grew the field that
  makes it usable without a detour through the schedule dialog, and lost the one
  piece of shared state that made a send ambiguous.
  - **A composer under each agent tab**: prefix chips, the agent's own model
    pick, a message, and Send — aimed at the tab it is rendered under, so
    nothing has to be targeted first. The chips and the model are that CLI's own
    slash commands (`lib/agents/agentPrefaces`), submitted **one at a time, in order,
    ahead of the prompt** rather than as extra lines of it — `/clear` and
    `/model` take a whole line and would otherwise swallow the prompt appended
    to them. `ScheduledAgentPrompt.preface` carries them (Rust + TS), and
    `AgentScheduleHost` waits for the tab to go quiet between submissions
    (capped, since the occurrence is already claimed).
  - **Tabtivity still chooses nothing.** There is a model pick and deliberately no
    permission/plan mode: the composer types what the user picked into the
    agent's own CLI, which is the same line AGENTS.md draws around agent
    authority. No flag is injected at launch, here or anywhere.
  - **Both lists are editable** per agent under Settings → Agents
    (`agent_preface_commands`, `agent_models`), because slash commands and model
    names date faster than this app ships. An agent with no default gets an
    empty list rather than an invented command; "Use defaults" deletes the key
    rather than writing the defaults out, so a later change still reaches it.
  - **Restructure**: the tab's NAME leads and its working/needs-a-decision/idle
    state reads after it; the three section headers use the settings design
    system's own `.settings-section-title`.
  - **No view-wide target tab.** Which agent a collected prompt is for is asked
    in the row, at the moment of the send, instead of being a mode the whole
    list silently sat in.
  - **Sent prompts move to a history section** (`agent_prompts.json`'s new
    `history` map, capped at 200 per project) recording where each went: the tab
    label and the **agent session id**, which is the only thing that still names
    the conversation once the tab is closed. The phone's send retires a prompt
    the same way (`sendCollectedPrompt`), so one collected prompt cannot be sent
    twice from two surfaces.
  - 🤖 Automated: `AgentPrefaces.test.ts` (sanitize parity with the Rust
    validator, list resolution, model-last ordering), `ScheduledAgentInput`
    (one submission per prefix, one counted prompt), `AgentSchedulesView`
    (per-row target pick, archive-on-send, chips reaching the schedule), plus
    Rust unit tests for the preface rules and the history move/cap.
  - [ ] 🖐️ Manual desktop QA — send from a tab's composer with `/clear` +
    a model picked and watch the three submissions land in order; send a
    collected prompt, pick the tab in the row, see it leave the list and appear
    under Sent prompts with the right session id; "Collect again"; Clear.
  - [ ] 🖐️ Settings QA — add/reorder/remove a chip and a model for one agent,
    confirm the composer follows, then "Use defaults" and confirm it reverts.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [~] **251 — Deliveries leave the schedule menu for Sent prompts** (2026-09-02;
  ✅ code-complete, ❌ never live-verified). A one-time rule that had run stayed
  in the tab's schedule menu forever, as a plan that says it already happened,
  while the side panel's Sent prompts knew only about prompts sent by hand.
  - **The menu is about the future.** `AgentScheduleHost` writes each run onto
    the project's history (`agent_prompt_record`) and then deletes a one-time
    rule; the dialog filters finished one-time entries as well, so one still on
    its way out is never listed. Recurring rules stay — they still fire — and
    contribute one history row per occurrence.
  - **The record is written first**, the rule dropped only once it lands: the
    prompt has already reached the agent by then, and a rule deleted after a
    failed write would take the only account of the delivery with it. A rule
    left finished by an older build or by a crash between the receipt and the
    retire is swept the same way on the next tick, so old state migrates itself.
  - **One prompt, one row.** `deliveryRecordId` records a one-time run under the
    collected prompt's own id — which is why `sendCollectedPrompt` now gives the
    queued rule that id — so the delivery turns that prompt's *Queued* row into
    a *Delivered* one instead of listing the same text twice; a recurring rule
    records under `id@occurrence`, which also makes a retry idempotent.
  - **What a sent prompt now says**: the outcome (Queued / Delivered / Missed /
    Failed), the prompt, the tab **and the agent** it went to, the session id,
    the occurrence it was due at, when it was collected and when it went.
    `SentAgentPrompt` gained `agent`, `result` and `scheduled_for`, all optional
    so a file written before this still loads.
  - **The schedule form gained the composer's two pickers** — prefix chips and
    the agent's own `/model` — because a prompt that needs `/clear` and a model
    at 9:00 needs them every 9:00. Still the agent's own slash commands, still
    no permission/plan mode. `splitPreface` reads a saved rule back into chips
    and a model, and a command the agent no longer offers stays a chip of its
    own rather than vanishing when the rule is edited.
  - 🤖 Automated: `AgentScheduleRetire` (record-then-delete, recurring rules
    kept, rule kept when the write fails), `AgentPromptSend` (record ids),
    `AgentPrefaces` (`splitPreface` round-trip), `AgentScheduleDialog` (finished
    rules hidden, preface saved), `AgentSchedulesView` (the row's outcome,
    agent, session and times), plus Rust unit tests for the same-id update and
    the never-collected row.
  - [ ] 🖐️ Manual desktop QA — schedule a one-time prompt a minute out, watch it
    deliver, and confirm it is **gone from the tab's ◷ Schedules menu** and
    present under Sent prompts with Delivered, the agent, the session id and
    both times; confirm a daily rule stays in the menu and adds one row per run.
  - [ ] 🖐️ Manual desktop QA — put `/clear` and a model on a daily rule, save,
    reopen it for editing and confirm both come back; watch the three
    submissions land in order at the next run.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

253. **Agents view: rename a tab where its name is read, and let the prompt text
    look like the prompt.** Two small things the Agents view was missing once it
    had rows in it.
    - **Rename.** Telling three agents apart in this list is entirely down to
      their names, and the only way to change one was a right-click on the tab
      itself — a tab that need not be in the group on screen. Each row's name
      now has a ✎ beside it that turns it into an input (Enter commits, Escape
      abandons, blur commits; an empty name leaves the tab named what it was),
      styled off the tab bar's own inline rename so the two read as one feature.
      The store gained `renameTabInScope`, because this view lists
      `tabsByScope[scope]` for **its** scope while `renameTab` writes to
      whichever scope is active; the same-scope case still goes through
      `renameTab`, keeping the detached-popout forwarding path intact.
    - **The prompt text.** In both the collected and the sent lists the prompt
      was a bare `<span>` among the metadata lines, so the one thing the user
      wrote read as one more line of Tabtivity's record of it. It is now quoted —
      an accent rule down the left, indented off it, on the panel ground rather
      than the row's control fill (`.agent-prompts-message`).
    Frontend: `components/agents/AgentSchedulesView.tsx`, `stores/tabs.ts`,
    `styles/projects-tabs.css`.
    Implemented 2026-09-02, **not live-tested**.
    - [x] 🤖 Automated test — `AgentTabRename` (the scoped store action, the
      empty-name guard, the inline edit, Escape)
    - [ ] 🖐️ Manual test — open **Agents** in the side panel with two agent
      tabs running, rename one from the row and confirm the tab bar shows the
      new name and keeps it across a relaunch; check the prompt text in Sent
      prompts is visibly set apart from the outcome/tab/time lines.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

254. **Agents view: copy a collected prompt, drag the list into order, and
    narrow the sent one.** Three things the two prompt lists were missing once
    they had more than a couple of rows in them.
    - **Copy.** A collected prompt is text written to be pasted somewhere — a
      terminal, an issue, another agent — and the only way to get it back was to
      select it in a 12px row. Each row (collected *and* sent) now has the same
      one-click ⧉ the session id already had, with the ✓ acknowledgement the
      clipboard does not give. The ack is keyed by *button*, not by text, so two
      rows holding the same sentence tick separately.
    - **Order.** The collected list is an ordered one — the prompt to send first
      belongs at the top — but the order was the file's insertion order and the
      only way to change it was delete-and-retype. Rows now drag by a grip
      through `hooks/useListReorder`, which is the to-do checklist's gesture
      *moved out* of `components/todo/useStepReorder.ts` and generalized to any
      `{ id }[]`: pointer events (WebKitGTK does not deliver HTML5 DnD), rects
      frozen at pointerdown, arrow keys on the focused grip. The drop persists
      through a new `agent_prompt_reorder` command that takes the whole new id
      order; ids it does not name keep their relative place at the end, so a
      prompt collected in another window between the read and the write is not
      dropped. `lib/listReorder` holds the shared arithmetic (`dropSlot`,
      `reorderedIds`); `lib/todoBoard`'s `stepDropSlot` is now an alias of it.
    - **Filter.** The sent list is a bounded record (200 per project) opened with
      narrow questions: what did I send Codex, what failed, what went out today,
      where did that one sentence go. Four composing facets answer them — text
      over prompt/tab/agent/session, the agent, the outcome (with *queued*, the
      absence of a result, as a filter of its own), and a time window where
      `Today` is the calendar day and the rest roll back from now. The filter is
      view state, not a setting: the next visit starts on the whole list. The
      foot says `Showing n of m`, and Clear (which still deletes *everything*)
      says so in its tooltip.
    Frontend: `components/agents/AgentSchedulesView.tsx`, `lib/listReorder.ts`,
    `lib/agents/prompt/filter.ts`, `hooks/useListReorder.ts` (moved),
    `stores/agents/agentPrompts.ts`, `styles/projects-tabs.css`.
    Backend: `services/agent_prompts.rs`, `commands/agent_prompts.rs` — so the
    reorder command needs a restart before the drag can persist.
    Implemented 2026-09-02, **not live-tested**.
    - [x] 🤖 Automated test — `AgentPromptFilter` (the four facets, their
      composition, `today` vs. rolling windows, an unreadable `sent_at` kept,
      `reorderedIds`/`dropSlot`), `AgentSchedulesView` (copy, the reorder
      commit and its optimistic paint, filtering by text/agent/window), plus a
      Rust unit test for the named-order-then-the-rest reorder.
    - [ ] 🖐️ Manual test — with several collected prompts, drag one to the top,
      relaunch and confirm it stayed; copy one and paste it elsewhere; in Sent
      prompts filter by an agent and by *Last 7 days* and confirm the count line
      and the empty state read correctly.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

255. **Agents view: tag the prompts, search the library, and blame a change on
    a prompt.** The collected list was a pile; the sent list knew *where* a
    prompt went but nothing about *what it did to the tree*.
    - **Tags.** A collected prompt carries short lowercase tokens
      (`refactor, tests, paper`) typed as one line beside the text, in the add
      form and in the row editor. Stored on the row (`ProjectAgentPrompt.tags`),
      normalized identically on both sides (`lib/agents/prompt/tags` ↔
      `services::agent_prompts::normalize_tag`: trimmed, `#` stripped,
      lowercase, inner whitespace folded to `-`), capped at 16 per prompt. The
      phone edits text only and its `tags: None` **keeps** a prompt's tags; an
      editor that names a list, empty included, replaces them. Tags travel into
      the history at send time and survive the delivery's re-record, and
      *Collect again* brings them back.
    - **Library search.** The collected section gains a search box (text over
      the prompt and its tags; `#tag` matches tags only) and one chip per tag in
      use with its count — a chip narrows the list, and a row's own tag chips do
      the same. Dragging is withheld while a filter is on: a drop index into a
      filtered view names the wrong slot in the file's order. The sent list's
      filter gains a **tag** facet and its text search reaches tags, the commit,
      the branch and the touched files.
    - **Prompt blame.** `git blame` says which commit put a line there; this
      says which prompt did. At send/record time the backend stamps the row
      with the local repo's HEAD (`commit`, `branch`; `services::prompt_blame`,
      **local projects only** — a remote repo's git is an SSH round trip that
      must not run inside a send, so a remote row simply carries none). Once
      `AgentScheduleHost` sees the tab idle again after a *delivered* send it
      calls `agent_prompt_blame`, which records the files that changed between
      the submission and now: working-tree entries (`git status -z`) whose mtime
      is after the submission, plus `git diff --name-only <commit> HEAD` when
      the repo has moved on; deletions are never attributed, an unreadable mtime
      is kept, the list is sorted and capped at 200. Git runs outside the file
      lock; `archive`/`record`/`blame` commands went `async` + off-thread for
      it. The row shows `branch @ abc1234` with a copy of the full hash, and the
      files fold behind a `N file(s) touched` summary where each file is a
      button that sets the text filter — "which prompts touched this file" in
      one click. A delivered row without files yet says so.
    Frontend: `components/agents/AgentSchedulesView.tsx`,
    `components/layout/AgentScheduleHost.tsx`, `lib/agents/prompt/tags.ts` (new),
    `lib/agents/prompt/filter.ts`, `stores/agents/agentPrompts.ts`,
    `styles/projects-tabs.css`, `lib/i18n.ts` + the four dictionaries.
    Backend: `services/prompt_blame.rs` (new), `services/agent_prompts.rs`,
    `schema/agent_prompts.rs`, `commands/agent_prompts.rs`, `lib.rs` — so tags
    persist and the blame lands only after a restart.
    Implemented 2026-09-02, **not live-tested**.
    - [x] 🤖 Automated test — `AgentPromptTags` (normalization, the comma /
      `#` split rule, caps, round-trip, counts, the library filter),
      `AgentPromptFilter` (tag facet, `#tag`, file/commit/branch text hits),
      `AgentSchedulesView` (tags saved from the add form and the row editor, the
      chip and `#` search narrowing, a sent row's commit + files and the
      file-click filter); Rust: tag validation, tags kept unless named, archive
      carries tags + head, a delivery keeps the send row's tags and takes the
      fresher head, blame lands and survives a re-record, `-z` status parsing
      (rename sources skipped, deletions marked), the mtime rule, ISO parsing of
      both writers' stamps.
    - [ ] 🖐️ Manual test — collect a prompt with `refactor, tests`, confirm the
      chips and that clicking one narrows the list; edit its tags and relaunch;
      send it to a Claude tab in a **local** git project, let the agent change a
      file and go idle, then confirm the sent row shows the branch and short
      hash, a `N file(s) touched` fold listing that file, and that clicking the
      file narrows the sent list to that prompt. Send one from a remote project
      and confirm the row shows no commit line and no error.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

256. **Agents view: one lifecycle — collected → scheduled → sent.** A prompt
    turned into a rule stayed in the collected list looking exactly like text
    nobody had done anything with yet, and it stayed there *after the rule had
    fired* too, next to a Sent row saying it had already gone — which is how the
    same prompt gets sent twice.
    - **A new Scheduled prompts section** between the library and Sent prompts.
      A prompt with a live rule leaves the library and reads here with what it
      is waiting for (which tabs carry it, when it next fires). The link is
      still `lib/agents/prompt/scheduled`'s key — the prompt's own text — so
      deleting the rule brings the prompt back to the library rather than
      needing anything kept in step.
    - **A one-time delivery retires the prompt.** `AgentScheduleHost`'s retire
      step already records the run and deletes the finished rule; it now also
      deletes the collected prompt carrying that text, so the prompt *moves* to
      Sent prompts the way a "Send now" one always did. It only deletes — the
      record has just been written, and archiving would file a second row for
      one delivery. A **recurring** rule keeps its prompt in Scheduled, because
      it is going to fire again.
    - **The row is two lines**, in all three lists: the prompt takes the full
      width of its own line and the buttons sit under it (`is-stacked`, plus a
      gripless variant for the two lists whose order is not the library's). A
      column of buttons beside the text squeezed the message into a gutter.
    - The library's search, tag chips, count line and drag now run over the
      *collected* prompts only; a reorder still writes the whole file order,
      leaving the scheduled prompts in their own slots.
    Frontend: `components/agents/AgentSchedulesView.tsx`,
    `components/layout/AgentScheduleHost.tsx`, `styles/projects-tabs.css`,
    `lib/i18n.ts` + the four dictionaries. No backend change.
    Implemented 2026-09-02, **not live-tested**.
    - [x] 🤖 Automated test — `AgentSchedulesView` (a scheduled prompt leaves
      the library for the Scheduled section, the library's empty state, the
      existing mark and unmarked cases).
    - [ ] 🖐️ Manual test — collect a prompt, *Schedule…* it a minute out on an
      agent tab, and confirm it moves to Scheduled prompts with its next run;
      let it fire and confirm it leaves that section for Sent prompts and is
      gone from the collected list. Repeat with a daily rule and confirm the
      prompt stays in Scheduled after the first delivery. Check the rows read as
      text-then-buttons in all three lists.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

257. **Agents view: a per-tab Continue switch that rides the rate-limit
    windows.** A limit is reached, work stops, and the only thing standing
    between the agent and the moment the limit lifts is somebody noticing. The
    Agents view now carries a ⟳ **Continue** chip on every agent tab row: while
    it is on, `components/layout/AgentContinueHost` reads that agent's own usage
    panel, works out when the soonest window rolls over, submits a single
    `continue` a minute later, then reads the panel again — which by then
    describes the fresh window — and arms the next one. Iterating over the next
    limit is the loop, not a special case.
    - **The reading is free and needs no tab.** `agent_usage` runs the CLI's own
      print-mode `/usage` (`services::agent_usage`); Claude's envelope comes back
      with `num_turns: 0` and zero tokens, so asking how much quota is left
      spends none. Cached 60 s, and a re-read after a send asks with `refresh`.
    - **Not a scheduler.** Nothing is written to `agent_tasks.json` — a rule the
      user never made has no business sitting in the ◷ menu beside the ones they
      did. The only persisted trace is `TabEntry.autoContinue`, one boolean that
      rides the ordinary layout persistence, so the switch survives a relaunch.
      The *armed time* is deliberately live-only: a stored one would fire against
      a window that had already turned over while Tabtivity was closed.
    - **It chooses nothing about the agent.** One word, submitted through
      `lib/agents/scheduledAgentInput` — the same path a scheduled prompt takes — so the
      permission mode stays the agent's own and the idle/decision/settle gate
      applies. The one deliberate loosening is in `deliverable`: a tab whose
      output the activity store has never seen (an ordinary restored agent tab)
      counts as quiet, because a missed rollover here is not retried in an hour
      but at the *next* reset hours later.
    - **It never guesses at a time.** `resolveResetAt` recognizes the shapes
      Claude Code prints (`6:20pm`, `Mon 9am`, `tomorrow 09:00`, `18:20`) and
      refuses everything else — a bare number in a date phrase is a day, not an
      hour. A panel it cannot place is reported as such in the row, along with
      an agent whose CLI publishes no panel at all: a switch that is on and
      quietly doing nothing is the one thing this must not look like.
    - **Every send leaves a record** on the project's Sent prompts, with the tab,
      the agent, the session and the rollover it was due at.
    - The usage parser moved `mobile-web/src/terminal/usageReport.ts` →
      `shared/usageReport.ts`, so the phone's bars and the desktop's countdown
      read one panel the same way.
    Frontend: `components/layout/AgentContinueHost.tsx`, `stores/agents/agentContinue.ts`,
    `lib/agents/agentUsage.ts`, `shared/usageReport.ts`, `stores/tabs.ts`
    (`autoContinue` + `setAutoContinueInScope`), `components/agents/AgentSchedulesView.tsx`,
    `lib/i18n.ts` + the four dictionaries. No backend change.
    Implemented 2026-09-02, **not live-tested**.
    - [x] 🤖 Automated test — `UsageReset` (every reset shape, and the refusals),
      `AgentContinueHost` (off reads nothing, the arm, both refusals, the send +
      its record, the busy and decision gates, and forgetting a switched-off tab).
    - [ ] 🖐️ Manual test — turn ⟳ Continue on for a Claude tab and confirm the row
      reads "continue in Nh · after Current session resets (…)" against what
      `/usage` says in that tab. Let a window actually roll over and confirm one
      `continue` lands about a minute later, that the tab was idle when it did,
      that a Sent-prompts row records it, and that the row re-arms on the next
      window rather than stopping. Turn it on for a Gemini tab and confirm it
      says the CLI publishes no usage panel. Restart Tabtivity and confirm the
      switch comes back on and re-arms.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - **2026-11-24: a Codex limit went unanswered.** A Codex tab hit its 5-hour
      limit at 18:48 ("try again at 8:35 PM"); its own rate-limit snapshot put
      the reset at 20:35:51, yet no `continue` reached it before the user
      restarted the tab at 23:10. The frontend state was not seen, so the gate
      that held it is not proven. Changed: a limit notice as the last thing on
      the screen now outweighs a "working" verdict (Codex ends a limit turn
      without `Stop`, and its title timer keeps the verdict from expiring); a
      due continue the tab cannot take shows why on the row, and one given up
      after the catch-up hour stays noted ("the last continue was not sent: …").
      Untested register: `agentContinue.hold`.
    - [ ] 🖐️ Manual test — turn ⟳ Continue on for a Codex tab, let it hit its
      limit, and confirm one `continue` lands within about two minutes of the
      reset. If it does not, read the row: "waiting until the tab can take it:
      …" or "the last continue was not sent: …" names the gate that held it.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - **2026-12-03: Claude arms off its transcript; stopped tabs are woken.**
      The user said Claude auto-continue was unreliable. Their transcripts
      showed several causes. Claude Code (2.1.317+) has its own auto-resume
      ("set to continue automatically at 8:10pm"). That resume dies with the
      process, does not re-arm when it runs into the next limit, and on 12-03
      it did not fire at 8:10pm. Meanwhile the switch armed off the panel's
      soonest rollover, whether or not the tab had hit a limit, and whichever
      window that was. So it fired into finished tabs, fired at a session reset
      while a weekly or Fable limit still blocked, or landed right after
      Claude's own resume. Now a Claude tab arms only when its last turn ended
      on the limit error (`agent_tab_limit`, from the record's `resetsAt`). It
      sends at that reset + 2 min, and only if the transcript still ends on the
      same limit. A newer limit re-arms it. A tab that hit no limit says "no
      usage limit hit". A due continue for a stopped tab wakes it. Claude and
      Codex auto-continue tabs are no longer exempt from the tab cap. Untested
      register: `agentContinue.transcript`, `agentContinue.wake`.
    - [ ] 🖐️ Manual test — with ⟳ Continue on for a Claude tab, the row reads
      "no usage limit hit …" until a turn ends on a limit, then "continue in …
      · the last turn ended on: You've hit your … limit · resets …". After the
      reset, exactly one prompt resumes the tab: Claude's own, or `continue`
      about two minutes after the reset if Claude's did not go in. Stop the tab
      (or let the cap stop it) while it waits. At the reset it wakes ("the tab
      is stopped and being woken for it") and gets its `continue`.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

258. **Agents view: the ◷ Schedules menu reads as two panes, not one scroll.**
    The per-tab schedules dialog opened every time on the same three screens of
    boilerplate, and the add/edit form sat under however many rules the tab had
    — so making a rule meant scrolling past all of them, and editing one
    scrolled the rule you were editing out of sight. The dialog is now a
    two-pane menu: the saved rules take the wide column, the form takes a fixed
    300px column beside them and stays put while the list scrolls (under ~780px
    the panes stack again, rules first). The two paragraphs of delivery
    semantics fold behind a "How delivery works" summary — the same `<details>`
    treatment the other guides in the app use — while what is specific to *this*
    tab (a non-resumable one) stays out of the fold as a warning of its own. The
    status strip is one line instead of a card with a 20px numeral, section
    headers are the canonical `.settings-section-title`, a rule's buttons sit on
    the row's own last line rather than in a column squeezing the prompt text,
    and the form's fields put their label over the control so a 300px pane fits
    them. Frontend only: `components/agents/AgentScheduleDialog.tsx`,
    `styles/projects-tabs.css`, one new `agentSchedule.howItWorks` string.
    Implemented 2026-09-02, **not live-tested**.
    - [ ] 🖐️ Manual test — open ◷ Schedules on an agent tab with a few rules:
      the form sits beside the list and stays put while the rules scroll,
      Edit fills it without moving the list, the guide opens and closes, a
      non-resumable tab still shows its warning with the guide folded, and
      narrowing the window (or a small screen) stacks the two panes cleanly.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

259. **Agents view: a tab's row is the way to the tab, and it shows the
    finished state too.**
    The Agents view named every agent tab and said what it was waiting for, and
    then left you to find it: the row was a label, and getting to the agent
    meant switching to the tab bar and hunting for the one that was glowing. The
    tab's name is now a link to it, and a spelled-out `↗ Go to` sits with the
    row's other actions for when a hover is not discoverable enough. Both take
    the same jump the project pill's status bars take — `revealTabInScope`
    first, so the tab is already the visible one when the scope arrives —
    extracted from `PillStatusBars` into `lib/shortcuts/tabJump.ts` so the two surfaces
    cannot drift into two answers to the same question; the shared helper also
    covers a box scope and falls back to `setActive` in a popout, where the
    layout lives in another window.
    The state pill gained the state a tab border has always had and this view
    swallowed: **finished, unseen**. It also stopped painting agent state in the
    *schedule* palette — "needs a decision" was the error red while the tab it
    named wore amber, which read as a third state. All four now use the tab
    ring's own `--status-*` colours and its stroke style (working green-dotted,
    done green-solid, decision amber, idle neutral), so the pill and the border
    around the tab are one statement. Precedence matches `TabBar` and the pill
    bars: decision over working over done.
    Frontend only: `components/agents/AgentSchedulesView.tsx`,
    `components/projects/PillStatusBars.tsx`, new `lib/shortcuts/tabJump.ts`,
    `styles/projects-tabs.css`, three new strings in `lib/i18n.ts` + the four
    dictionaries. Implemented 2026-09-02, **not live-tested**.
    - [x] 🤖 Automated test — `AgentSchedulesView` (all four states and their
      precedence; the jump from both the name and the ↗ button leaves the tab
      active in its scope's own layout).
    - [ ] 🖐️ Manual test — in the side panel's Agents view, click an agent tab's
      name and confirm the tab comes up (and the project switches first when the
      view is showing another scope); same from `↗ Go to`. Let an agent finish
      without looking at its tab and confirm the row reads "Finished" in the
      same green the tab's border wears, that a permission prompt turns both
      amber, and that a working agent reads green-dotted in both places.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

260. **A state file must survive being read by a build that did not write it.**
    The Prompts view came up empty behind
    `read agent_prompts.json: unknown field commit`. Blame (#255) added
    `commit`/`branch`/`files` to the history rows, and `AgentPromptsFile` and
    both of its row structs carried `deny_unknown_fields`: any build older than
    that field — a packaged Tabtivity, a frozen `package:dev` snapshot, whatever
    started before the rebuild — refused the **whole** file rather than the one
    key it did not know, so the entire library and its history went dark on a
    machine where several builds legitimately read the same state.
    `deny_unknown_fields` now sits only on the `*Input` payloads, where a
    frontend built from this tree is the caller and a typo should be loud. The
    three persisted structs tolerate what they do not understand and drop it,
    which is the same rule every other schema in `schema/` already follows.
    An older build still *writes back* without the keys it dropped, so a
    downgrade loses blame data — losing three optional fields beats losing the
    library. Backend only: `schema/agent_prompts.rs`, plus two schema tests
    (an unknown key at every level loads; an input payload still refuses one).
    Fixed 2026-09-03, **not live-tested**.
    - [x] 🤖 Automated test — `schema::agent_prompts` (a file with unknown keys
      at the top level, on a collected prompt and on a history row loads with
      its known fields intact; `ProjectAgentPromptInput` still rejects one).
    - [ ] 🖐️ Manual test — with a Tabtivity restarted on this tree, open the side
      panel's Agents view and confirm the collected prompts and the Sent list
      come back with no error banner, and that a prompt's commit/branch still
      shows on its sent row.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

262. **Agents view: a prompt chart replaces the library, Scheduled and Sent
    sections.** Three lists hold the same prompt at three moments of its life,
    and every seam between them is a place #256 had to be written. One surface under the tabs section: cards on
    a vertical timeline (past ordinal with day separators, a now line, a
    proportional zoomable future band), one **strand** per agent tab plus a
    timeless Drafts shelf, queued cards stacked under the now line in delivery
    order. Cards carry stored tags and derived **auto tags** (agent, model,
    preface commands, blame files, result, state, fence languages — never
    stored), one search over every state that dims rather than hides. **+**
    collects a new draft in place; a draft dragged onto a strand sends now (at
    the now line) or schedules once (in the future band); a scheduled card
    drags up/down to retime, across to move tabs, back to the shelf to
    unschedule; every gesture has a keyboard route from the expanded card.
    **Links** between cards — `related` (a line) and `after` (an arrow: the
    target is queued when the source is delivered, on one tab or across tabs)
    — stored additively as `links[project]` in `agent_prompts.json`, chained
    from `AgentScheduleHost`'s retire step. A card gets a time only by landing
    on a tab: no second scheduling shape, no `planned_at`, no new rule type.
    Four phases (read-only chart → gestures → links → polish); the phone is
    untouched.
    - [x] 🤖 Automated test — `AgentPromptChart` (state derivation, id and
      text-key joins, band grouping, snapping, drop mapping, queue reorder),
      `AgentPromptAutoTags`, `AgentPromptLinks` (pruning, chain resolution,
      missed source fires nothing, closed target is not sent, recurring source
      fires once), `PromptChart` (five states render, filter dims, `+`
      collects, keyboard retime), `AgentScheduleRetire` (chain step), cargo
      link core.
    - [ ] 🖐️ Manual test — open the Agents view on a project with two agent
      tabs, a few collected prompts and some history: the chart shows the
      history above the now line in order, drafts on the shelf; `+` makes a
      draft and it lands in the file; drag it onto a tab at the now line and
      it is queued then delivered; drag another into the future band, confirm
      the rule's time in ◷ Schedules matches the drop, drag it up 10 minutes
      and confirm again; link two drafts with `after`, send the first, and
      confirm the second is queued on delivery and not when the first is
      missed. Check the side panel's compact single-column mode and the Files
      tab's columns.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - **Rework (2026-09-10): one horizontal timeline, real drag-and-drop, the
      agent on the card.** The per-tab columns gave every agent a column's
      width and time a column's width; the chart is now one proportional axis
      across the whole tab — Day / Week / Month with ◀ Today ▶, past left, a
      now line and a now band, future right, drafts on a strip above — with
      the calendar's week start and the view's own snap (5/15/60 min). The
      drag was broken (capture on the card, no `pointermove`, no threshold,
      `elementFromPoint` on release; a click on a scheduled card re-timed it)
      and now follows the board's gesture: a ghost, an indicator at the
      snapped minute, a badge saying what the drop does, and nothing written
      when the gesture ends over nothing. Links are pulled out of a card's
      bottom port onto another card; every draft/scheduled/queued/chained
      card carries an agent picker (a draft's choice persists as the new
      `target` field on the prompt row).
      Built 2026-09-10, **not live-tested**.
      - [x] 🤖 Automated test — `AgentPromptTimeline` (windows per view and
        week start, anchor stepping with the month clamp, x ↔ time and snap,
        tick counts, items incl. recurring expansion and the excluded states,
        lane packing, day clusters, the hit zones, the whole drop matrix),
        `AgentPromptChart` (draft `targetId` from `prompt.target`, stale
        target dropped, chained `chainLink`), `PromptChart` (day/week/month
        switch and Today; a press without movement is not a drop; draft →
        future schedules at the snapped minute; draft → now band and left of
        the now line send; rule → strip unschedules; sent → strip ~~collects~~ writes nothing (since
        2026-09-13, see follow-up below); a
        cancel or a release over nothing writes nothing; port drag links two
        cards; the agent picker on a draft / rule / chained card writes the
        three rows, upsert before delete), `AgentSchedulesView` (queued cards
        at the now line), cargo `upsert_keeps_target_unless_the_editor_names_it`.
      - [ ] 🖐️ Manual test — open the prompt chart on a project with two agent
        tabs. In Day view drag a draft to about 14:30: the ghost follows, the
        badge reads "Schedule · 14:30", and ◷ Schedules on the picked tab shows
        that minute. Drag it back to the strip (rule gone, draft back). Drop a
        draft on the now band (queued at the now line, then delivered). Switch
        to Week and retime a card — it snaps to 15 min. Pull a card's bottom
        port onto another: the dashed preview follows, the arrow lands; send
        the first and confirm the second queues on delivery. Change the agent
        on a draft (check `target` in `agent_prompts.json`), on a scheduled
        card (rule moved to the other tab's ◷), on a chained card (the link's
        target). Month view: a day's lamps open the day. ◀ shows yesterday's
        sent cards on the past side.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
    - **Follow-ups (2026-09-13/14), not live-tested.** (1) `c24ee4c`: a sent
      card is history — no drag starts on it and every drop zone refuses it
      (the strip's "collect again" drop is gone; the card's button stays); sent
      cards wear the past band's grey, queued cards a dashed border; the
      undefined `--radius-md` token (square corners) points at `--radius`; lane
      height fits a three-line card and the queue column never clips; ports sit
      on left/right edges and links bend horizontally. (2) `5e8b2c8`: the past
      band, grid, now line and drop band are drawn in layers beside the
      scrolling body so they span its full height, with a sticky NOW axis; lanes
      pack newest first; Day/Week fold one session's sent prompts into one
      `PromptSessionCard` with a tick per prompt; bare slash commands and
      `/rename`/`/model` are not adopted. (3) `fad5a09`: Ctrl + wheel steps
      month ⇄ week ⇄ day around the day under the pointer (non-passive
      listener, trackpad deltas accumulate); instants are written by
      `formatTimelineInstant` in the app's language and 12/24 h setting.
      - [x] 🤖 Automated test — `PromptChart`, `AgentPromptTimeline`
      - [ ] 🖐️ Manual test — try to drag a sent card: nothing moves. Scroll a
        busy Day view down: the now line and NOW label stay full-height and
        visible. A session with five sent prompts shows one card with five
        ticks. Ctrl + wheel over the timeline changes the view (the page does
        not zoom). Switch Settings to 12 h → card times follow.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
    - **Edge commands, Hour view, every typed prompt adopted (2026-09-15),
      not live-tested.** An `after` link carries the target agent's own
      commands (`PromptLink.preface`) — `/clear` between two chained prompts —
      typed as the queued prompt's preface when the chain fires; edited from a
      handle at the edge's midpoint or a card's link rows. A 5-minute Hour
      view below Day. Typed prompts are adopted from a timed read of the
      transcript (`agent_tab_recent_prompts`), so messages sent mid-turn and
      the first prompt after a launch reach the chart at their real time.
      Needs a backend restart.
      - [x] 🤖 Automated test — cargo `an_after_link_carries_commands_and_a_related_one_cannot`,
        `a_prompt_recorded_after_the_fact_keeps_its_time_and_place`,
        `recent_prompts_carry_their_times_and_take_in_mid_turn_messages`;
        `AgentPromptLinks`, `AgentScheduleRetire` (edge commands on the queued
        rule), `AgentPromptTimeline` (hour window, ticks, snap, stepping),
        `AgentPromptAdopt` (timed adoption + old-backend fallback),
        `PromptChart` (Hour button, edge handle → `/clear`, related drops it).
      - [ ] 🖐️ Manual test — after restarting: link two drafts `after`, click
        the dot on the arrow, switch on `/clear`; the arrow reads `/clear` and
        the chained card says so. Send the first: the agent tab receives the
        prompt, then `/clear`, then the second prompt. Click Hour: 5-minute
        grid, ◀ ▶ step an hour, a drop snaps to 5 min. In an agent tab type a
        prompt, then send another while it is still working: both appear on
        the chart at the times they were sent.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
    - **A `/clear` splits the session card and draws the edge (2026-09-15),
      not live-tested.** A history row's `session_id` is now the LIVE session
      the prompt reached — the backend resolves the tab's launch id through
      the hook's record at write time (`agent_prompts::resolve_live_session`)
      and keeps the launch id as the new `tab_id` — so the prompts after a
      `/clear` (or a `/resume`) fold into a second session card on the same
      strand instead of the first. The hook now also records how the session
      started (`<uid>.src`: startup / resume / clear / compact), and the
      first row under a rolled id gets an edge from the tab's previous row by
      itself: `after` carrying `/clear` when that is what happened, plain
      `related` for a resume (`link_session_roll`, id `roll:<row>`; deleting
      the row takes it). Closed strands are one per gone *tab* now, keyed by
      `tab_id`. Rows written before this carry the launch id and stay where
      they were. Needs a backend restart
      (frozen build: `npm run package:dev`, then relaunch).
      - [x] 🤖 Automated test — cargo
        `a_rolled_session_links_the_new_rows_to_the_tabs_previous_session`,
        `hook_script_lets_only_the_tabs_own_session_move_the_record` (the
        source record), `per_project_live_session_records_are_separate_and_the_newer_one_wins`
        (`read_live_source_in`); `AgentPromptChart` (rows on one strand across
        a `/clear`, closed strand per tab), `AgentPromptAdopt` (a rolled row is
        still the tab's).
      - [ ] 🖐️ Manual test — after restarting: in a Claude tab send a prompt
        from the chart, type `/clear` in the tab, send another. Day view: two
        session cards on the tab's strand, an arrow from the first to the
        second whose midpoint dot reads `/clear`. Send a third: it folds into
        the second card, no new arrow. Close the tab: one grey strand, both
        cards still on it. `/resume` to an older conversation then send: the
        new card is joined by a plain (arrowless) line.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS

    - **Free draft layout and completion-gated sequences (2026-09-15), not
      live-tested.** Free layout remembers each project's card positions;
      ports link drafts with the timeline hidden. Dragging any After member
      schedules only the start and brings its descendants onto the timeline.
      The next prompt waits for an explicit working→done hook pair, stable
      for three seconds; silence and timeouts cannot release it. Hook-free
      agents pause after their first input.
      - [x] 🤖 Automated tests — `AgentPromptDrafts`, `PromptChart`,
        `AgentScheduleQuietTab`, `AgentScheduleRetire`, `AgentTurnHooks`.
      - [ ] 🖐️ Manual test — enable Free layout, move and link three drafts,
        hide/show the timeline, and reopen the chart to check positions.
        Drag the middle card to a future time: all three appear on the chart.
        Use a slow tool and an approval wait on the source, with the next card
        aimed at another tab: it must stay paused until confirmed completion.
        Check `/clear` on the edge runs only after that completion.
    - **One independent rule per tab (2026-09-15):** a tab already holding a
      live rule is not offered to a draft — picker, timeline drop, Send and
      Schedule all point at linking After it instead; a rule keeps its own tab;
      the ◷ Schedules dialog only warns. `occupiedTargets` in
      `lib/agents/prompt/chart`; plan §12.
      - [ ] 🖐️ Manual test — with a rule on the Claude tab, a draft's picker
        must list only the other tabs; drop the draft on the timeline and it
        lands on a free tab; aim a draft at the Claude tab first (before the
        rule exists), add the rule, and the card must show the amber note,
        refuse the drop with the error line, and accept an After link.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
    - **Nothing is sent that nobody asked to send (2026-09-15), not
      live-tested.** A two-coder pass over the chart's review findings; see
      the #262 QA list. The **backend guards need a restart**
      (frozen build: `npm run package:dev`, then relaunch); the frontend half
      hot-reloads.
      - [x] 🤖 Automated tests — `PromptChart`, `PromptChartSelect`,
        `PromptChartLift`, `PromptCardKeyboard`, `PromptSessionCard`,
        `AgentPromptTimeline`, `AgentPromptTimelineGroup`,
        `AgentPromptTimelineDst`, `AgentPromptLinks`, `AgentPromptChart`,
        `AgentSchedulesStoreGuard`, cargo `agent_tasks` / `agent_prompts`.
      - [ ] 🖐️ Manual test — **selections and the past** (after restarting):
        Ctrl+click two future rules, drag them left of the now line but off
        the band: the badge reads "A selection is sent only from the now
        band", nothing is sent. Drop them on the band: both go. A single draft
        dropped left of the now line is still sent.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **the scheduler got there first** (after
        restarting): schedule a prompt one minute out, start dragging it and
        hold it past its minute until it is delivered, then drop it later on
        the axis: nothing is re-created and the line says "already delivered
        or removed". Press "+ 5 min" on a card rendered before its delivery
        landed: the same. No prompt arrives twice.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **Send on a daily rule**: expand a daily card and
        press Send: the prompt goes once, and the daily rule is still in the
        tab's ◷ Schedules afterwards.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **badge, − 5 min, queued picker, ↑/↓**: carry an
        unaimed draft over the axis with two tabs open: "Schedule on <first
        tab> · time". With no agent tab: the blocked "No agent tab open — use
        Send". A card due in 3 min has "− 5 min earlier" greyed out. A queued
        card's agent picker refuses another tab with a message. With three
        queued prompts on one tab (Agents view composer), ↑/↓ move a card one
        place in the order the queue column shows.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **links** (after restarting): with A → B (After),
        drag B's port onto A: refused, "That link would make a loop". Add a
        related edge C — B and switch it to After in its editor: "That prompt
        already follows another". Type `/clear` in a Claude tab between two
        sends: its edge is still drawn.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **errors and deletes**: trigger "already has a
        scheduled prompt", then retime any card: the line disappears; trigger
        it again and press Dismiss. Delete a scheduled card that has one link:
        a dialog names the prompt and "1 link"; Cancel keeps it, Delete removes
        it. A session row's Delete asks too; a draft's × does not.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **keyboard**: Tab onto a card (a focus ring),
        Enter opens it, its Link arms linking, Tab to another card's port and
        press Enter: the link is drawn. Arm a link with a selection present and
        press Escape: link mode ends, the selection stays; Escape again clears
        it. Escape inside a card editor cancels the edit and keeps the
        selection.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **drawing and performance**: before 08:00, a daily
        08:00 card in tomorrow's Day view reads tomorrow's date, and When
        "Today" dims it. A session running past midnight in Week view shows
        both dates. On a wide pane the Day axis labels every hour. Edit a
        scheduled card on the timeline: the Markdown toolbar fits (460 px) and
        the lanes do not move. Hide the chart tab while an agent works, show
        it again: its cards are current. Drag a card across the timeline with
        several links on screen: no stutter compared with a lift.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **drafts board and empty states**: in row layout
        the hint does not say "Move cards freely" and carrying a draft over the
        strip shows the blocked "Turn on Free layout…"; in Free layout it says
        "Move here" and moves. ＋ (tooltip "New draft") opens the board's own
        composer, Escape / Ctrl+Enter work. A project with no agent tabs and no
        history shows the empty-timeline hint. Type in the timeline search:
        "N of M" and Clear appear, Clear leaves the drafts search alone. Lift a
        card: "Reset positions" appears and puts it back.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **± 5 min and the wide editor**: in Week and in
        Month view, "+ 5 min later" on a card due in 8 min moves it (no "That
        minute has passed" line); "+ 5 min later" on a queued card moves it 5
        min past now. "− 5 min earlier" on a card due in 30 min is enabled the
        same in Day and Month view. Edit a scheduled card in the right part of
        the axis: the editor grows leftward and its whole Markdown toolbar is
        visible. Carry one draft left of the now line: the now band lights; a
        two-card selection there leaves it dark. Drop a selection on a future
        minute where its earlier card would land in the past: "A card in the
        selection would land in the past".
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **closed strands** (after restarting): send a
        prompt from a Claude tab, close that tab, open a new Claude tab and
        send another: the old rows sit on a greyed closed strand of their own,
        not on the new tab's strand. Relaunch Tabtivity with a resumed Claude tab
        and type `/clear` in it: its rows before and after stay on that tab's
        strand.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **snapping in a :30 zone**: start Tabtivity with
        `TZ=Asia/Kolkata`, drop a draft on the Month view (60-min snap): it is
        scheduled on a local whole hour (e.g. 14:00, not 14:30).
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] 🖐️ Manual test — **DST** (twice a year, Europe/Berlin): on the
        spring-forward and fall-back days, Hour view ◀/▶ step past 02:00 and
        the Day axis draws each hour once.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - Open questions: should yesterday's axis still be a send-now zone for
        a single card? Should a dropped unaimed draft get the new-tab
        `/model` preface? Offer compact Week cards after QA?
      - Follow-up (accessibility, spans the mail list too): a prompt card's
        `<article role="button">` holds real buttons and a dropdown, and ARIA
        makes a button's children presentational, so a screen reader flattens
        Send/Schedule/Link into the card's name. `mail/MailList.tsx` rows do
        the same with their star and actions. Move the role onto a toggle
        element (the card head, or a visually hidden button) on both surfaces
        together, so they do not drift; keyboard access already works.
      - Pending doc: update the `docs/filemap_frontend.md` prompt-chart and
        `PromptDraftBoard` rows once the other session's file-map WIP
        has landed (the rows still say bottom port → top port, and that
        cycles and joins are refused only at schedule time).

      - **Rework (2026-11-19), never run live.** The chart is redesigned
        (`docs/done/prompt_chart_redesign_plan.md`, handoff beside it): one command
        bar and a quick composer row over three columns (Drafts, a timeline
        that fills the tab, an inspector); past cards end at their right edge
        and say how the turn went (Running, Needs answer, Finished, Delivered,
        Missed, Failed; no Cut off: no per-turn signal records a limit stop);
        an After chain of two or more prompts is a sequence (group in Drafts,
        step n of m on the cards, Pause / Skip / Stop in the inspector; the one
        backend change is `PromptLink.paused`, so it needs a backend restart);
        a usage band under the axis carries the reset labels, a drop near a
        reset lands after it, and a scheduled card due before a 90%-used reset
        warns with Move after reset.
      - [x] 🤖 Automated test — `AgentPromptCompose`, `PromptChartComposer`,
        `AgentPromptOutcome`, `PromptChartOutcome`, `AgentPromptSequences`,
        `PromptChartSequence`, `AgentPromptLinks` (a paused edge queues
        nothing), `AgentPromptLimits`, `PromptChartLimits`,
        `AgentPromptTimeline` (anchoring, folded night, hanging cards stay off
        the fold), `PromptChartLayout` (stacked inspector scrolls into view),
        cargo `a_paused_flag_is_kept_on_an_after_edge_only_and_round_trips`,
        `a_link_file_written_before_the_flag_loads_unpaused`,
        `re_saving_an_edge_without_the_flag_resumes_it`.
      - [ ] 🖐️ Manual test — after a backend restart, in a project with two
        agent tabs: (1) Day view: the 00-06 block folds the night, click it to
        open the day; select a card (the inspector opens, Esc closes it), open
        Filters, Options and ?; narrow the split below 900 px and select a
        card (the inspector scrolls into view). (2) Type a prompt in the
        composer and try each When option: Keep as draft, Send now, At a time…
        (the schedule dialog opens), After another prompt… (click the card it
        follows), After the 5h reset (a dashed Lands here card; the rule lands
        on the first minute after the reset). (3) Link three drafts After one
        another, put `/clear` on one edge, send the first: the group in Drafts
        says Sequence · 3 steps and step 2 of 3; Pause (the next card says
        Paused, nothing is sent when step 1 ends), Resume (it goes out at
        once), Skip next step, Stop. (4) Drag a draft to within a few pixels
        of a reset in the usage band: the badge says after the 5h reset and
        the rule lands just after it. (5) With the 5h window at 90 % or more, a
        scheduled card due before the reset warns May hit the limit; Move
        after reset retimes it. (6) A running turn's bar reaches the Now line
        and grows; a tab asking a question reads Needs answer.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
263. **Agent panes: double-click pastes, and a drag still selects while the TUI
    holds the mouse.** Two gestures the terminal owed an agent tab. A
    **double-click** at the agent's prompt inserts the clipboard — the press is
    taken away from xterm entirely rather than layered on top of its word-select,
    because copy-on-select would otherwise overwrite the very text being pasted.
    Both paste routes (the gesture and Ctrl+Shift+V) now go through `term.paste`
    instead of a raw PTY write, so a multi-line clipboard arrives inside the
    bracketed-paste markers every agent TUI asks for — one pasted block, not a
    burst of Enters that submits the first line and types the rest into whatever
    it opened. **Copy** stops depending on a chord nobody knows: a full-screen
    agent turns on mouse tracking, after which every press is reported to the
    program and a drag selects nothing, which is what "can't copy out of an agent
    tab" is. In an agent pane a plain drag now selects anyway (the press is handed
    to xterm wearing the force-selection modifier — Shift, Option on macOS), with
    Ctrl left as the escape hatch that still reaches a mouse-driven TUI; the copy
    also flushes on mouse-up instead of waiting out its 60 ms debounce, and holds
    the text it captured, so a repaint under the selection can no longer eat it.
    Agent panes only — a shell tab keeps xterm's word-select and its clicks.
    Frontend only: `lib/terminal/terminalControl.ts`, `components/terminal/TerminalView.tsx`.
    Built 2026-09-07, **not live-tested**.
    - [x] 🤖 Automated test — `TerminalControl` (the gesture decision: paste on a
      double-click, force-select only while the program holds the mouse, never on
      a modified or non-primary press), `AgentPaneMouse` (a double-click pastes
      the clipboard and never reaches the selection service; a plain press is
      forced only under mouse tracking; a shell tab keeps its word-select).
    - [ ] 🖐️ Manual test — in a Claude tab, copy a path elsewhere and double-click
      the pane: the clipboard lands at the prompt and nothing is submitted. Copy a
      multi-line block and double-click again — it arrives as one paste, not as
      several submitted lines. Then drag across some of the agent's output and
      paste it into an editor: it should be there. Repeat both in a Codex tab
      (whose TUI grabs the mouse) and confirm the drag still selects, and that
      Ctrl+wheel zoom, Shift+Tab and the TUI's own scrolling are unchanged.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

264. **Agents view: the last prompt beside each tab, typed in the terminal
    included — and adopted into the prompt chart.** The row under a tab's times
    now says `last prompt: …` whatever route the prompt took: the composer, a
    schedule, or the user's own typing into the terminal, which Tabtivity never
    sees as a prompt (keystrokes reach the PTY, the TUI's input box edits them,
    only the agent knows what was submitted). So it is read from the same
    transcript tail the model tag comes from (`agent_tab_last_prompt` →
    `agent_session_last_prompt`), stepping over everything both CLIs write as
    a user turn that is not one — tool results, meta notes, attached reminders,
    captured `/command` output, Codex's injected context — and reading a slash
    command as `/model opus` and a `!` line with its `!`. Re-read when a tab
    turns busy (a prompt was just submitted) and when it finishes. A prompt that
    *changed* at a turn's start was typed, and `lib/agents/prompt/adopt` records it
    on the prompt history as delivered to that tab — the row the chart draws a
    sent card from — unless the tab's newest history row already says it, so a
    composer or scheduled send is never recorded twice; the first read of a tab
    is a baseline, never a record. An agent whose transcript Tabtivity cannot read
    (Gemini, Qwen, Codex 0.153.4 whose thread store keeps no messages, a custom
    command) gets the prompt echoed on the pane's own screen instead
    (`lib/agents/prompt/echo` over `lib/terminal/terminalRegistry`, parsed by the phone's
    own `readableScreen`/`inputFrameStart`/`chatTurns`, so a draft still being
    typed is never taken for a prompt). Built 2026-09-07, **not live-tested**; the Rust side is uncompiled on
    the GNOME host (no toolchain) — CI compiles it.
    - [x] 🤖 Automated test — `agent_session::the_last_prompt_is_what_the_user_said_not_what_the_cli_told_itself`
      (Claude: plain, multi-line, tool result, meta, reminder, captured stdout,
      interrupt, `/model opus`, `! git status`, image paste; Codex: typed event,
      injected context, `AGENTS.md`; dialect mismatch; the one-line bound),
      `AgentSchedulesView` (the row shows the prompt the backend read),
      `AgentPromptAdopt` (dedupe against the newest row, cut prompts, label
      fallback; the busy edge records a changed prompt, not the first read, not
      one the composer sent), `AgentPromptEcho` (the last echo on a screen, not
      the draft in the input box, not a select dialog; the store falls back to
      it when the transcript has nothing).
    - [ ] 🖐️ Manual test — open the Agents view beside a Claude tab and type a
      prompt into the tab itself: within a moment the row reads `last prompt:
      <what you typed>` (hover for the whole text), and the prompt chart (⧗)
      shows a sent card for it under that tab. Send one from the composer: the
      row updates, the chart shows exactly one card for it. Type `/model` in the
      tab: the row reads `last prompt: /model`. Then a `!` line: `last prompt:
      ! …`. In a Codex tab on 0.153.4 and in a Gemini tab, type a prompt: the
      row shows it a moment after the agent starts answering (from the screen
      echo); while you are still typing, the row must NOT change.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

265. **Agent CLI version drift: what is installed vs. what Tabtivity was verified
    against.** Tabtivity reads other people's CLIs at a level of detail that only
    holds for the release someone sat down and checked — a `--resume` flag, a
    session-log key, the numbered rows of an approval menu, the two steps of a
    `/model` sheet. Those checks were recorded in prose
    (`docs/third_party_update_checklist.md`: "*verified against Claude Code
    2.1.251*"), which is exactly the form nothing can compare against. On the
    machine this was built on, `claude` was already at 2.1.263 — twelve patch
    releases past the note, unnoticed — and `codex` had **three** different
    baselines recorded across two files (0.151.0, 0.153.0, 0.153.4). Built
    2026-09-07, **not live-tested**; the Rust side is uncompiled here (no
    toolchain on the GNOME host) — CI compiles it.
    - **The notes now exist as data.** `services::agent_versions::VERIFIED` holds
      one row per *check*, not per agent: Codex's three surfaces keep their three
      releases, because the oldest of them is the weakest assumption Tabtivity
      rests on and collapsing them to one number would throw away the only part
      that says where to look. Re-verifying means bumping the row **and** the
      prose note in one commit.
    - **Only recipes run against a real binary are listed.** `VERSION_ARGV` has
      three entries (`claude`, `codex`, `copilot`), each carrying what it
      actually printed as its comment — the same refusal `WARMUPS` and
      `agent_usage::RECIPES` make. An agent with no recipe reports *unknown*
      rather than having `--version` guessed at it, because a wrong flag opens a
      TUI on a null stdin. Adding one is: run it, paste the output, add the line.
    - **Installed but unchecked is its own answer.** An agent with a recipe and
      no `VERIFIED` row reports *unverified* — "nobody has checked this one",
      which is true and useful, instead of a green tick that is neither.
    - **Reported, never enforced.** Nothing updates a CLI, nothing refuses to
      launch one. Drift is what explains an agent tab misreading an approval
      prompt or a mode line; it is a chip and an amber line in Manage Agents, and
      a dismissal is keyed by *version*, so the notice returns on the next
      release rather than never.
    - **Costs nothing to look at.** Only installed agents are probed, at most
      once a day (`PROBE_TTL`), concurrently, 5s timeout, stdin null, own process
      group, `kill_on_drop`; `<state_dir>/agent_versions.json` is a cache, and
      deleting it costs one re-probe.
    - **The headless half is the point.** `cargo run --example agent_versions
      --manifest-path src-tauri/Cargo.toml` prints installed-vs-verified and
      exits non-zero on drift, so the checklist's "did anything move?" is one
      command without a window.
    - [x] 🤖 Automated test — Rust: the three verified version-line shapes parse
      (including `copilot`'s trailing commit hash, which must not), a bare number
      and a changelog line are refused, `0.153.10 > 0.153.9` (the whole reason
      not to compare strings), drift names every stale check oldest-first, an
      *older* install is drift too, a note for an agent with no recipe is
      rejected outright, stdout/stderr/exit-code handling, ANSI + bound, and a
      dismissal that survives a re-probe but not a new version.
      `AgentVersionDrift.test.tsx`: opening the panel never forces a probe
      (re-check is the only caller allowed to), the notes render weakest-first,
      dismissal sends the version the user saw, a matching release says nothing,
      an unsupported CLI says so instead of offering a re-check.
    - [ ] 🖐️ Manual desktop QA — open Settings → Manage Agents: each installed
      CLI shows its version; Claude and Codex show the amber "not the one Tabtivity
      was verified against" line naming the stale sections, Copilot shows
      "no note yet records which release", an agent with no recipe says nobody
      has checked it. Click Dismiss on one and confirm the warning goes while the
      version stays; reopen the panel and confirm it stays dismissed. Click
      Re-check and confirm the version is re-read.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

266. **A copy out of a terminal says so.** Copy-on-select worked, and read as
    "select/copy is broken" (user, 2026-09-13): under an agent TUI the highlight
    a drag leaves is wiped by the program's next repaint within milliseconds,
    and no route — drag, Shift+drag, Ctrl+Shift+C — announced the copy. Every
    user-made copy now goes through one `copyToClipboard` in `TerminalView` that
    writes the clipboard and, once the write resolved, shows the same transient
    toast the OSC 52 path uses: "Copied 3 lines to the clipboard" / "Copied 42
    characters to the clipboard" (`terminal.copiedLines` / `terminal.copiedChars`).
    A refused write (no window focus) shows nothing. The selection highlight on
    the two dark grounds (`soft_dark`, `dark`) is one step brighter so it reads
    through the TUI's own tinted blocks. Frontend only, hot-reloads. Built
    2026-09-13, **not live-tested**.
    - [x] 🤖 Automated test — `AgentPaneMouse` (a drag's release copies the
      text and sets the toast with the line count, a one-line selection with
      the character count; a refused clipboard write sets no toast).
    - [ ] 🖐️ Manual test — in a Claude tab, drag across some output: the toast
      at the top says how many lines were copied and a paste elsewhere has
      them. Shift+drag and Ctrl+Shift+C (after a Shift+drag) do the same. In a
      shell tab the same three routes announce too. In soft_dark, the highlight
      is visible over Claude's dimmed blocks while it lasts.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

267. **`claude update` works from a fenced agent tab.** The fence bound the
    agent's own install read-only — `~/.local/bin` from the allowlist and
    `~/.local/share/claude/versions/` from the launcher's symlink chain — so
    `claude update` and Claude's background auto-update failed on `EROFS` in
    every agent tab (user, 2026-09-13: "must be doable from the agent tabs").
    `agent_fence::updatable_install_dirs` recognises the native-installer
    layout (a link in `~/.local/bin` into `~/.local/share/<tool>/`) and hands
    exactly `~/.local/bin` and `~/.local/share/<tool>` back read-write, on
    Linux as later bind mounts that shadow the allowlist's read-only one and on
    macOS as `writable` entries of the Seatbelt profile. An npm/nvm or
    package-managed install stays read-only. Deliberate widening, documented in
    `docs/context/agent_authority.md`. Backend only — needs a restart. Built
    2026-09-13, **not live-tested**.
    - [x] 🤖 Automated test — `agent_fence` (the native layout yields the
      launcher dir then the install root, never `versions/`; an nvm-style
      install and a `~/.local/bin` link pointing elsewhere yield nothing; a
      later read-write bind of `~/.local/bin` comes after the allowlist's
      read-only one in the bubblewrap argv).
    - [ ] 🖐️ Manual test — after a restart, in a Claude tab run
      `! touch ~/.local/share/claude/versions/.probe && rm ~/.local/share/claude/versions/.probe`
      (no "Read-only file system"), then `! claude update` when a newer
      release exists: it installs, `! readlink ~/.local/bin/claude` names the
      new version, and a tab opened afterwards runs it. Confirm a shell tab's
      view of `~/.local/bin` is unchanged and that `~/.nvm` (if present) is
      still read-only from the agent tab.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

837. **Meta's Muse Code joins the agent registry.** `muse` installs from Meta's
    own one-liner into `~/.local/bin` (verified against `dev.meta.ai/install.sh`);
    no Windows installer, so Windows gets the docs link. Launch-only like Kimi and
    Qoder: a Muse tab does not restore and cannot be scheduled — its resume
    (`muse resume --last`) and one-shot (`muse exec`) modes are documented only
    by third parties, and `WARMUPS` takes a documented recipe or nothing. Files:
    `commands/agents.rs`, `components/tabs/newTabItems.ts`, `lib/usageMetrics.ts`.
    Implemented 2026-09-14 (`b011bb6`), **not live-tested; backend change.**
    - [x] 🤖 Automated test — `CustomAgents`
    - [ ] 🖐️ Manual test — Agents panel: Muse Code shows an install card; the
      one-click install opens a tab and puts `muse` in `~/.local/bin`; the new-tab
      menu then offers Muse and it launches. Relaunch Tabtivity → the Muse tab is not
      resumed (expected).
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

838. **Working / done marks come from the agent's own hooks.** The byte heuristic
    could not survive every agent TUI (Codex paints a spinner and its title on a
    timer whether it works, waits or idles, and while thinking changes one timer
    digit a second — so after the braille/empty-frame filters a working Codex
    never lit). The hook script now also serves `UserPromptSubmit`, `PostToolUse`,
    `Notification` (Claude) and `SessionEnd`, writes `live_sessions/<uid>.turn`,
    and `services::agent_turn` relays it as `agent-turn` by PTY id; the activity
    store takes that as authority (retired by an interrupt key, by input on a
    decision, by 20 s without paint, by respawn) and keeps a sharper byte fallback
    (paint vs. text, 1.5 s text gap, keystroke-echo suppression) for hookless
    agents. Files: `services/agent_turn.rs`, `services/agent_session.rs`,
    `commands/terminal.rs`, `stores/activity.ts`, `TerminalView.tsx`,
    `AppShell.tsx`. Implemented 2026-09-15, **not live-tested; backend change
    (restart needed; Codex needs `/hooks` re-trust for the four new hooks).**
    - [x] 🤖 Automated test — `AgentTurnHooks`, `PillRunningIndicator`,
      `agent_session::tests::hook_script_records_the_turn_state_for_the_tabs_own_session_only`
    - [ ] 🖐️ Manual test — after a restart: (1) in a Claude tab send a prompt,
      switch to another tab — its bar/ring shows working within a second, and
      finished when the answer lands; look at it → the finish clears. (2) Ask
      Claude for something that needs a permission → the decision lamp lights
      (also while the tab is on screen); answer → it clears and working resumes.
      (3) Same in a Codex tab (after trusting the hooks via `/hooks`): working
      while it thinks (only its timer moves), an approval menu → decision, and
      idle Codex with its dot field is neither. (4) Press Esc mid-turn → working
      clears within a second. (5) Type a long prompt slowly → no working glow.
      (6) A Gemini/Qwen tab (no hooks) still shows working/finished off its bytes.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - **Fix (2026-09-15): scheduled prompts to different tabs no longer wait on
      each other.** Two prompts due at 12:35 on two Claude tabs: the first went
      at 12:35:01, the second only at 12:37:12, after a hook event happened to
      land. Cause: `TerminalView` stamped **everything** xterm emits through
      `onData` as the user's input — including the focus in/out reports, mouse
      tracking and cursor-position / attribute replies the terminal sends by
      itself — and the delivery gate (new that morning) reads any input after a
      Stop as a turn in flight, waiting for a Stop that no submission was going
      to bring. So a tab that was merely clicked into could not receive a
      scheduled prompt until its next real turn ended. Now: `isTerminalAutoReply`
      keeps those out of the stamp (they still reach the PTY); a real keystroke
      holds delivery only for the 20 s a submission needs to be reported by the
      hook (`INPUT_SUBMIT_GRACE_MS`), after which an abandoned draft or an arrow
      key holds nothing; and a tab whose agent fires no hooks (Gemini, Qwen,
      custom) falls back to its bytes — after a keystroke's grace before a
      delivery, and after 30 s of quiet (`HOOKLESS_DONE_QUIET_MS`) after one —
      instead of never being deliverable again. Files: `lib/terminal/terminalControl.ts`,
      `TerminalView.tsx`, `stores/activity.ts`, `AgentScheduleHost.tsx`.
      Frontend only, hot-reloads; **not live-tested**.
      - [x] 🤖 Automated test — `AgentScheduleParallelTabs` (two tabs, a
        stale keystroke, a hook-free second delivery), `AgentTurnHooks` (the
        grace), `TerminalControl` (`isTerminalAutoReply`).
      - [ ] 🖐️ Manual test — two Claude tabs, both idle after a finished turn.
        Click into tab B, then back to A. From the prompt chart drop one draft
        on each tab at the now line: both prompts land within a tick (15 s),
        B's without waiting for A's turn to end. Then send a prompt to A, and
        while A works schedule one for B: B receives it at once. Type half a
        prompt into an idle tab and leave it: a prompt sent to that tab arrives
        after ~20 s, not never. In a Gemini tab send two prompts in a row from
        the chart: the second arrives ~30 s after the first answer goes quiet.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
    - **Feature (2026-09-16): a background job keeps the tab working.** A Claude
      turn that ends with a `run_in_background` shell still running (or a Codex
      exec left open) used to light "finished" while the job ran on.
      `services::agent_turn` now holds that `done` back as `working` while a tool
      shell carrying the tab's `TABTIVITY_TAB_UID` is alive (read from
      `/proc/<pid>/environ` — the agent sits under the tmux server, not the PTY),
      re-sends it every 8 s so the store's 20 s silence rule does not retire it,
      and sends `done` within ~2 s of the last one exiting. Scheduled prompts wait
      for it too. Linux only; container and remote agents keep the plain verdict.
      A job that never ends (a dev server) keeps the tab working for as long as it
      runs. File: `services/agent_turn.rs`. Backend change, **restart needed; not
      live-tested**.
      - [x] 🤖 Automated test — `agent_turn::tests` (`a_live_tool_shell_carrying_the_uid_holds_the_done`,
        `only_the_agents_own_tool_shells_count_as_background_jobs`, …)
      - [ ] 🖐️ Manual test — after a restart, in a Claude tab: "run `sleep 60` in
        the background and stop". The turn ends, yet the tab stays working
        (ring/bar) for the minute, then shows finished within a few seconds of
        the sleep ending. A normal turn with no background job still finishes at
        once. Kill the background shell from Claude early → finished follows.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS

    - **Feature (2026-09-18): six CLIs joined the registry, four rows were
      corrected, three were retired.** Added Droid (Factory), Auggie (Augment),
      Kilo Code, Continue.dev (`cn`), JetBrains Junie and CodeBuddy (Tencent);
      fixed the `grok` row (it installed the third-party `@vibe-kit/grok-cli`,
      not xAI's own Grok Build), Kiro's executable (`kiro-cli`), Kimi's
      installer path and Amp's npm package; retired Mentat, gpt-engineer and
      the OpenHands CLI, all archived or unmaintained upstream. Files:
      `commands/agents.rs`, `components/tabs/newTabItems.ts`,
      `stores/tabs.ts`, `services/sandbox.rs`,
      `services/mobile_control/discovery.rs`, `lib/usageMetrics.ts`. Backend
      change, **restart needed; nothing was run live** — every flag, package
      name and install path was read from the vendor's own installer, docs or
      changelog.
      - [x] 🤖 Automated test — `commands::agents::tests`
        (`expanded_agent_registry_keeps_official_commands_and_binaries`,
        `every_warmup_recipe_names_a_registry_agent_and_puts_the_message_last`),
        `src/__tests__/agents/CustomAgents.test.ts`
      - [ ] 🖐️ Manual test — Settings → Agents lists the six new cards and no
        longer lists Mentat/GPT Engineer/OpenHands; an installed Kiro finally
        reports as installed; installing Grok yields `grok --version` 1.0.x
        (xAI), not 0.0.34. Open a Droid tab, send a prompt, restart Tabtivity: the
        tab comes back on `droid --resume` with its conversation.
        - [ ] ✅ Works on Linux (X11)
        - [ ] ❌ Doesn't work on Linux (X11)
        - [ ] ✅ Works on Linux (Wayland)
        - [ ] ❌ Doesn't work on Linux (Wayland)
        - [ ] ✅ Works on Windows
        - [ ] ❌ Doesn't work on Windows
        - [ ] ✅ Works on macOS
        - [ ] ❌ Doesn't work on macOS
      - [ ] **Open follow-ups.** The five launch-only newcomers have verified
        `--continue`/`--resume` flags but unmapped session stores — wiring one
        means finding its store, mounting it in
        `sandbox::CONTINUE_AGENT_SESSION_STORES` and only then adding it to
        `RESUMABLE_AGENTS`, or a restored tab exits on "no conversation to
        continue". None of the six is in `services::remote_agents::RECIPES`
        (no auto-install on a remote spawn) or in the phone's Focus parsers
        (`docs/mobile_focus_cli_survey.md`), and only Droid passes the mobile
        `discovery::resumable` gate.

2334. **Terminal copy survives a busy agent and rejoins wrapped lines.** "Copying
    from terminal is always a big mess" / "copying in agent tabs wasn't very
    stable" (user, 2026-09-25). Four causes, all fixed:
    - xterm clears the selection — and drops a drag in progress — on every
      "mouse tracking on" escape, even one that changes nothing; agents and tmux
      send these while they work. `installMouseModeGuard`
      (`lib/terminal/terminalSelection.ts`) drops no-op ones and holds a real
      change back until the button is up.
    - The copy ran on a 60 ms timer after the release, outside the click
      WebKit's clipboard API needs; it now runs inside the release.
    - Shell tabs sit in a `mouse on` tmux, so a plain drag went to tmux's
      copy-mode, not the clipboard; every pane now forces xterm's own
      selection (agent panes already did; a shell tab's double-click still
      selects a word, and Ctrl+click still reaches the program).
    - OSC 52 copies (tmux copy-mode, a CLI's copy command) arrive with PTY
      output, which the webview refuses — silently, yet the toast said
      "copied". They now go through the backend `copy_text_to_clipboard`
      (arboard), and the toast waits for it.
    The copied text rejoins wrapped rows (`copyableSelection`): a row filled to
    the last column joins as-is, a TUI word wrap with a space; blank rows, list
    items, `⏺`/`⎿` markers and box frames keep their breaks; an Alt-drag
    column selection is copied as drawn. Built 2026-09-25, **not live-tested**;
    the OSC 52 half needs a backend rebuild.
    - [x] 🤖 Automated test — `TerminalSelection` (row joins; the guard against a
      real xterm, including the repeated-mode bug itself), `TerminalControl`
      (shell panes force the selection), `commands::clipboard` (text size cap).
    - [ ] 🖐️ Manual test — in a Claude tab, drag across a long paragraph while
      the agent is still writing: the highlight does not vanish mid-drag, and a
      paste elsewhere is one line per paragraph. In a shell tab,
      `python3 -c "print('x'*300)"`, drag, paste: one line of 300 x's.
      `printf '\e]52;c;%s\a' "$(printf hello | base64)"` in a focused shell
      tab shows the toast and pastes `hello`.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2335. **Agents live only in Tabtivity: Tabtivity-owned homes, one login per CLI,
    fence-only, and a Host session (implemented 2026-09-25, never run live).** "cursor cli needs
    login for every new tab … it is also the fence … same probably for mistral
    and antigravity (that makes the fence useless as everyone will turn it off)"
    (user, 2026-09-25). Cause: the fence mounts `--tmpfs $HOME` (`bwrap_args`,
    `services/agent_fence.rs:1317`) and restores only Claude/Codex/Gemini/
    OpenCode auth; Cursor's `$XDG_CONFIG_HOME/cursor/auth.json` and Vibe's
    `~/.vibe/.env` never arrive (`sandbox::CONTINUE_AGENT_SESSION_STORES` carries
    only their session dirs), and a login done *inside* a fenced tab lands in the
    tmpfs and dies with it. Target end state (user): all agents live only in
    Tabtivity. Decided with the user: fence is the only mode; login once per CLI,
    shared across projects; `~/.cache` throwaway; import copies credentials
    only; deleting a project deletes its agent home; a shell-typed agent is
    fenced too; unfenced work goes through an explicit Host session.
    - **Phase 1 — a persistent home per scope (Linux).** `<state_dir>/agent-homes/
      <project_key(scope)>/` (`storage::project_key`; `root` and `box:<id>` get
      their own), bound over `$HOME` in place of the tmpfs, `--tmpfs $HOME/.cache`
      on top. Per scope, not per CLI: a fenced agent in project A must not plant
      an MCP server/hook/skill that runs in project B or in root (which holds the
      root MCP token) — the threat-model gap 7 class. Every CLI in a scope shares
      the same roots, so one home per scope adds no authority. Precedents:
      `copilot_auth::prepare_home`, `sandbox::codex_state_dir` (not
      `sandbox-stage`, which is wiped at startup). Mount order otherwise
      unchanged (extra_ro, mounts, symlinks, roots, cargo masks,
      `guard_git_control`, `mask_private_state` last); the state dir sits under
      `$HOME`, so the mask's explicit re-mounts keep other scopes' homes
      unreachable. Gotchas: bwrap now creates mount points on disk inside the
      home; a `--symlink` target a CLI replaced by rename makes the next spawn
      fail EEXIST — clear every symlink destination before spawn, as
      `prepare_codex_state_in` does for `config.toml`. `forget_project` /
      `delete_archived_project` (`commands/projects.rs:988,1289`) delete the
      scope's home. Project containers get the same home as `-v <home>:<home>`
      (`sandbox.rs` create args ~318–356; fingerprint change recreates each once).
    - **Phase 2 — one login per CLI.** New `auth_paths` field on `AgentSpec`
      (`commands/agents.rs:15`), filled from the survey table below. Each path is
      bound from `<state_dir>/agent-auth/<cli-id>/` into every fenced scope home,
      so a login made anywhere (including inside a fenced tab) sticks everywhere.
      Rules: (1) only credential files that cannot name a command — never a
      config that can hold MCP/hooks (so Claude's `~/.claude.json` stays
      per-scope, seeded with the filtered `oauthAccount` like
      `staged_claude_json_mounts` does today; `.credentials.json` is shared);
      (2) directory binds where the dir holds only auth, else the stable-inode
      mirror of `sandbox::claude_credential_mounts` (CLIs rotate tokens by rename,
      which a file bind pins); (3) account-swap guard: record the account at
      first login where the file names one and block + warn on change (as the
      Copilot adoption rule does). A CLI without `auth_paths` still works, one
      login per scope. Fence env: set `TBH_CREDENTIAL_BACKEND=file` (Muse —
      keychain write fails, no fallback), `FACTORY_DISABLE_KEYRING=1` (Droid
      throws when a host `auth.v2.keyring` exists), `GOOSE_DISABLE_KEYRING=1`,
      `GEMINI_FORCE_FILE_STORAGE=true`, `QWEN_CODE_FORCE_FILE_STORAGE=true`,
      `QODER_FORCE_FILE_STORAGE=true`,
      `PYTHON_KEYRING_BACKEND=keyring.backends.fail.Keyring` (Vibe; not
      `null`, which drops writes silently); leave `DBUS_SESSION_BUS_ADDRESS`
      unset (agy waits ~5 s probing it); keep hostname/username stable (Gemini/
      Qwen encrypted stores key on them — bwrap does not unshare UTS today).
      Never set Amp's `nativeSecretsStorage` (keyring-only, deletes the file).
      Copilot persists a headless login only with `"storeTokenPlaintext": true`
      in `~/.copilot/config.json` — **open:** may Tabtivity seed that in its *own*
      scope home (arguably not "another app's config" any more), or does the
      user answer `y` once?
    - **Where each CLI keeps its login** (Linux; survey 2026-09-25, bundles
      grepped/run under scratch HOME). Plain files under `$HOME` for all 30:
      claude `~/.claude/.credentials.json` (+`~/.claude.json`); codex
      `~/.codex/auth.json`; agy `~/.gemini/antigravity-cli/antigravity-oauth-token`;
      gemini `~/.gemini/oauth_creds.json`; kiro `$XDG_DATA_HOME/kiro-cli/
      data.sqlite3`; cline `~/.cline/data/settings/providers.json`; cursor
      `$XDG_CONFIG_HOME/cursor/auth.json`; copilot `~/.copilot/config.json`;
      droid `~/.factory/` (`auth.v2.*`); grok `~/.grok/auth.json`; qwen
      `~/.qwen/oauth_creds.json`; openclaw `~/.openclaw/` (SQLite); auggie
      `~/.augment/session.json`; kilo `$XDG_DATA_HOME/kilo/kilo.db`; cn
      `~/.continue/config.yaml`; junie `~/.junie/secure_credentials.json`;
      codebuddy `~/.local/share/CodeBuddyExtension/Data/Public/auth/`; goose
      `~/.config/goose/secrets.yaml`; pi `~/.pi/agent/auth.json`; plandex
      `~/.plandex-home-v2/auth.json`; amp `~/.local/share/amp/secrets.json`;
      aider `~/.aider/oauth-keys.env` / `.env`; opencode `~/.local/share/
      opencode/auth.json`; vibe `~/.vibe/.env`; sweagent project `.env` only;
      mini `~/.config/mini-swe-agent/.env`; crush `~/.local/share/crush/
      crush.json`; kimi `~/.kimi-code/credentials/`; qodercli `~/.qoder/`
      (+`.auth`); muse `~/.config/muse/auth.json`. Several mix auth with config
      (cn `config.yaml`, qwen `settings.json` env block, crush, aider `.env`)
      and need rule (1) checked per entry before sharing.
    - **Phase 3 — Tabtivity-owned installs.** Run each `install_cmd` with
      `HOME=<state_dir>/agents/install`, `NPM_CONFIG_PREFIX`, `BUN_INSTALL`,
      `UV_TOOL_DIR`/`UV_TOOL_BIN_DIR` pointed there; verify per installer and
      add a per-entry override where one ignores them. Mount the tree read-only
      into every fence, run updates outside it (`DISABLE_AUTOUPDATER` where a CLI
      has one). Closes the "agent can replace its own CLI" residual; retires
      `updatable_install_dirs`, `native_launcher`, `private_launcher_dir`
      (#861). Keep detecting host installs until the user reinstalls.
    - **Phase 4 — import credentials only.** One click copies the host's files at
      each CLI's `auth_paths` into `agent-auth/<cli-id>/` (host → Tabtivity is the
      safe direction). Instructions, skills and MCP entries are not imported.
      Logins the host keeps in a keyring (agy ≤1.0.0, Junie, Goose, Vibe, Droid)
      cannot be imported — log in once in Tabtivity.
    - **Phase 5 — fence-only.** Drop the per-project/global "fence off"
      (`fence_effective`, the Settings toggle); `FenceDecision::NotApplicable
      { reason: "off" }` goes. **Shell tabs:** today never fenced
      (`docs/context/agent_authority.md:171`), so typing `cursor-agent` in a
      shell, or in a persistent agent tab's fallback login shell, runs it
      unfenced with the real home. Put one shim per registry CLI in
      `agent_bin::bin_dir()` (read-only in the fence) at the front of shell
      tabs' PATH; the shim asks Tabtivity for the fence argv over the channel
      `tabtivity-send` already uses and execs it in place — same scope home, same
      shared login as an agent tab. It only launches Tabtivity-installed CLIs and
      has no bypass flag; running the binary by absolute path stays possible
      (the user's own shell, real home, no Tabtivity logins — not an escape, fences
      cannot write the real home). **macOS:** Seatbelt cannot redirect, so set
      `HOME=<scope home>` with pass-throughs `GIT_CONFIG_GLOBAL`, `CARGO_HOME`,
      `RUSTUP_HOME`, `DOCKER_CONFIG` (ssh reads `~` from passwd). **Windows:**
      no fence; tabs use the same Tabtivity homes and shared logins via
      `HOME`/`USERPROFILE`.
    - **Phase 6 — Host session.** For work that is not a project's: repairing
      Firefox, the printer, the machine. A fence cannot do it (bubblewrap sets
      no-new-privs, so `sudo`/`pkexec` fail). An explicit, per-tab entry in the
      root console, warned ("unfenced — full access to this computer"), red
      badge, never a project default. Own home `<state_dir>/agent-homes/host/`,
      never mounted into a fence; fenced tabs cannot reach it (state-dir mask),
      so nothing fenced can plant config it runs. Never auto-resumes after a
      restart (a paused "Resume?" instead), cannot be started from the phone.
      Uses the shared logins (credential files only, rule (1)). The CLI's own
      permission prompts apply; Tabtivity injects no mode. Later, optional: a fenced
      tab with one extra path granted for that tab (e.g. `~/.mozilla`).
    - **What goes away** once the host home is out of the loop:
      `CLAUDE_UNMOUNTED`, `CODEX_UNMOUNTED`, `GEMINI_*`, `AGENT_READ_ONLY`,
      `staged_config_mounts`, `CONTINUE_AGENT_SESSION_STORES` (they protect the
      host's uncontained CLI); the AGENTS.md hook exception to "never edits
      another app's config" (hooks are registered in Tabtivity's own homes). **Stays:**
      read-only `state_dir/hooks` and `agent_bin`, per-scope `live_sessions`,
      local-model control files, and treating everything Tabtivity parses back from
      a home as attacker-controlled (transcripts, Codex SQLite, Copilot adoption).
    - **Gaps found in review (2026-09-25).**
      - *X11 blocks Phase 6.* Fenced tabs still reach the host's abstract X11
        socket with `DISPLAY` set (group O #2321, unaudited). With XTEST a
        fenced agent could type into the Host session's window (unfenced,
        `sudo` works) or any user shell, which bypasses the whole design. Close
        #2321 (no `DISPLAY`/X11 socket in the fence, or a nested/filtered
        display) before the Host session ships.
      - *Shared login = shared attack surface.* In Phase 2 every fenced scope
        can write the shared credential file. Swapping in a token for an
        attacker-owned account makes every scope, and the Host session if it
        shares logins, send its conversations there. The swap guard (rule 3)
        covers this only for CLIs whose auth file names an account; the rest
        stay open. Needed: a guard for those too (e.g. the host copy is written
        only from a Tabtivity-driven login, fenced writes stay per scope until
        confirmed), or those CLIs log in per scope.
      - *Hard links vs rename.* The Phase 1 draft (`services/agent_home.rs`,
        untracked) says logins are **hard-linked** in from `agent-auth/`. CLIs
        rotate tokens by rename, which breaks a hard link: the scope keeps the
        new token, the store keeps the old one, and sharing silently stops
        (the stale-token bug `sandbox::claude_credential_mounts` already fixed
        once). Follow rule (2): directory binds or the stable-inode mirror.
      - *Host session logins.* Given the swap risk above, the Host session
        should not bind the shared stores writable. Either it gets its own
        logins, or it only reads a shared login that the guard has confirmed.
      - *Token confidentiality is not a goal.* The network stays shared, so
        any fenced agent can read and send out the shared token of its CLI.
        Today that exposure is per CLI per machine too; state it in
        `docs/threat_model.md` rather than implying the homes fix it.
    - **Docs/tests to update:** AGENTS.md invariants (fence-only, shell shims,
      Host session, hook exception), `docs/context/agent_authority.md`,
      `docs/threat_model.md`, `docs/help/agent-clis.md`, filemap rows. Tests
      that assert the tmpfs home or the narrowed mounts:
      `bwrap_argv_orders_home_mounts_roots_and_command` and the other
      `bwrap_args` callers and the mask test (`agent_fence.rs`), container
      HOME/`-v` assertions, `staged_config_mounts_copies_and_shadows_host_originals`,
      the `GEMINI_STAGED` and `agent_home_mounts_*` tests (`sandbox.rs`). New:
      symlink-destination clearing, scope-home isolation, auth-store binding
      and swap guard, install env, shim routing, Host-session home isolation.
    - **Open:** Copilot `storeTokenPlaintext` seeding (above); the swap guard for
      CLIs whose auth file names no account; whether the Host session should
      share logins at all (see the review gaps above).
    - **Implemented 2026-09-25** (all six phases, Linux; macOS/Windows halves
      written but not compiled here): `services::agent_home` (scope homes,
      one-time seeding of the legacy `codex-state`/`copilot-home`, the scope's
      Claude transcripts and `.claude.json` identity; deleted with the
      project), `services::agent_auth` (per-CLI store, hard links, keeper,
      swap guard, import, sign-out, keyring-off env), `AgentSpec.auth_paths`
      for all 30 CLIs, `services::agent_install` (install HOME + prefixes,
      PATH, read-only in the fence, `DISABLE_AUTOUPDATER` for Claude, legacy
      mirror migration), `services::agent_shim` + shims in `agent_bin`
      (`tabtivity --agent-shim`, `TABTIVITY_SCOPE` on every tab), fence-only
      (`fence_effective`/`policy_*`/"off"/`set_project_agent_fence`, the
      Settings toggle and the pill toggle are gone), `PtyOptions.host_session`
      + the root console's "Host session — unfenced" group, HOST badge and
      paused Resume card; containers mount the scope home at `$HOME`. Gone
      with the host home: `CLAUDE_UNMOUNTED`, `CODEX_UNMOUNTED`, `GEMINI_*`,
      `AGENT_READ_ONLY`, `staged_config_mounts`, `staged_claude_json_mounts`,
      `claude_credential_mounts`, `CONTINUE_AGENT_SESSION_STORES`,
      `codex_state_dir`, the transcript stage/harvest, `agent_trust.json`,
      `services::agent_creds`, the AGENTS.md hook exception.
      **Still open:** the shim's PATH-strip relies on `paste`/`grep`
      (coreutils; fine on Linux/macOS); Copilot keeps its keyring route
      (`storeTokenPlaintext` is seeded in the scope home, so no `y`); the swap
      guard covers Codex and Claude only (other files name no account);
      per-installer verification of the install prefixes; a login the host
      keeps in a keyring cannot be imported (log in once in Tabtivity); the
      Claude transcript copy on a scope's first spawn can take seconds for a
      big project; a project container on a **Windows** host no longer gets
      the POSIX hook twin (the home's `settings.json` carries the PowerShell
      command), so live-session recording there is lost until a per-container
      registration exists.
    - [x] 🤖 Automated test — `agent_home`, `agent_auth`, `agent_install`,
      `agent_shim`, `agent_bin` shim, `bwrap_argv_orders_home_mounts_roots_and_command`,
      the decision matrix's Host session case, the sandbox transcript-belongs
      test; `AgentFence.test.ts` (2026-09-25, all green).
    - [ ] 🖐️ Manual test — log in to Cursor in a fenced tab of project A; open a
      new Cursor tab in project B: no login. Close all tabs, restart Tabtivity: still
      logged in. Type `cursor-agent` in a project shell: it is fenced (cannot
      write outside the project). Open a Host session: `sudo -v` works.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

2336. **One global Tabtivity agent config instead of losing it per project
    (implemented 2026-09-25, never run live).** "instead of loosing it can you
    make it one global tabtivity instead of per project?" (user, 2026-09-25) —
    after #2335 fenced tabs no longer saw the global CLAUDE.md, the RTK hook
    or the Codex MCP config. Decided with the user: keep the per-scope homes
    (gap 7) and add a Tabtivity-wide layer that no agent can write.
    `services::agent_global`: `<state_dir>/agent-global/` (home-shaped) is
    copied into every home at every spawn and merged into
    `.claude/settings.json`, `.claude.json`, `.codex/config.toml`,
    `.gemini/settings.json` with exact take-back through a per-home manifest;
    Settings → Agent fence → Global agent config imports from `~/.claude`,
    `~/.codex`, `~/.gemini` (minus logins, state, folder trust, Tabtivity's own
    hooks) and opens the folder. Rationale: `docs/context/agent_authority.md`.
    **Still open:** a hook script named by an absolute `~/.claude/…` path
    works under the Linux fence (the home sits at the user's home path) but
    not on macOS/Windows, where `HOME` is the scope home's own path; an
    `env` block with API keys in the imported `settings.json` reaches every
    home — intended, but worth knowing.
    - [x] 🤖 Automated test — `agent_global` (merge/take-back for JSON and
      TOML, backup, removal, symlink containment, import filter).
    - [ ] 🖐️ Manual test — Settings → Agent fence → Global agent config →
      Import from this computer; open a new Claude tab in any project: your
      CLAUDE.md applies (ask it) and a Bash call is rewritten by the RTK hook.
      A new Codex tab lists your MCP servers (`/mcp`). Remove a skill in the
      opened folder, open a new tab: it is gone there.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

2337. **Terminal copy is reliable, and has right-click and keyboard routes.**
    "Sometimes copy works sometimes not" / "best would be a visual nice mouse
    select or keyboard select of text then right click or auto copy" (user,
    2026-09-28). Three causes and two missing routes:
    - User copies went through the webview's `navigator.clipboard`, which WebKit
      honours only while it still counts the press as a gesture, and it dropped
      some mouse-up copies; a refusal showed nothing. Every user copy now goes
      through the backend `copy_text_to_clipboard` like OSC 52 (webview only as
      fallback) and a refused one says "Couldn't copy" (`terminal.copyFailed`).
    - While the program tracks all motion (tmux / an agent's hover, mode 1003),
      xterm reports every buttonless move to it as user input and clears the
      selection on user input — the highlight vanished as soon as the mouse
      moved. Such moves are held back from xterm while text is selected.
    - Right-click on selected text copies it and clears it (Windows Terminal /
      PuTTY); with nothing selected it still goes to the program.
    - **Ctrl+Shift+X — keyboard select** (`lib/terminal/keyboardSelect.ts`): a
      cursor over buffer + scrollback, Shift/`v` select, `V` lines, Enter/`y`/
      Ctrl+C copy (no selection → the cursor's row), Esc/`q` leave, a legend at
      the bottom of the pane (steering-legend look); starts from an existing
      mouse selection so it can be refined. No key reaches the program in it.
    Documented in `docs/help/keyboard.md` → In terminals. Frontend hot-reloads;
    the backend change is doc comments only. Built 2026-09-28, **not
    live-tested** (pill `terminal.keySelect.title`).
    - [x] 🤖 Automated test — `KeyboardSelect` (walk, word/line/buffer jumps,
      Shift anchors but not for G/$, v/V toggles, copied span, scroll),
      `AgentPaneMouse` (backend copy, webview fallback, failure toast,
      right-click copy + swallowed menu, right-click passthrough, hover guard,
      Ctrl+Shift+X walk/copy/Esc/mouse exit).
    - [ ] 🖐️ Manual test — in a Claude tab, drag across output ten times in a
      row while it works: every drag toasts and pastes. After a drag, move the
      mouse around the pane: the highlight stays. Right-click the highlight:
      toast, highlight gone, no paste into Claude; right-click again pastes.
      Ctrl+Shift+X: legend shows, arrows move a cell cursor, Shift+↑ selects,
      PageUp scrolls back into history, Enter copies and the legend goes; Esc
      leaves without copying; a click leaves too.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

2338. **Interrupted marker on agent tabs.** An interrupted turn fires no Stop, so
    after Esc / Ctrl+C an agent tab used to look exactly like an idle one. Now an
    interrupt key that lands on a turn in flight (a `working` or `decision` hook
    verdict, or bytes reading as working for a hookless agent) marks the tab
    **interrupted**: a solid ring and a ■ mark in `--status-interrupted` (the
    theme's danger colour), a bar on the project pill, the hidden-pane chips and
    the popout strip. Like finished it is left off the viewed tab; unlike it,
    looking does not clear it — the agent's next turn does (a `working` or
    `decision` hook, working bytes on a hookless tab, or the session ending).
    Claude's idle notice a minute later (`done`) does not. An interrupt on an
    idle composer (clearing the line) marks nothing. Not rolled into the
    project-level attention glow, not counted in the usage recap. Phone-side
    interrupts are not seen (the phone types into its own tmux client).
    **Across a quit or crash:** a quit SIGKILLs agents, so the tab's
    `<uid>.turn` record keeps the `working`/`decision` its last hook wrote;
    `agent_turn::bind_tab` reads it before clearing it at the respawn and
    `pty_spawn` answers `interrupted: true`, so the restored tab starts out
    marked (`activity.noteTurnCutOff`). Backend part needs a restart. Files:
    `stores/activity.ts` (`interruptedByPty`, `attentionStateClass`),
    `stores/detached.ts`, `TabBar.tsx`, `RootOverlay.tsx`,
    `DetachedCenterPanel.tsx`, `TabLocalityBadges.tsx`, `TabStackChip.tsx`,
    `SidePanel.tsx`, `PillStatusBars.tsx`, `themes.css`, `projects-tabs.css`,
    `files-panel.css`, `services/agent_turn.rs`, `commands/terminal.rs`,
    `TerminalView.tsx`. Implemented 2026-09-28, **not live-tested**.
    - [x] 🤖 Automated test — `AgentTurnHooks` (interrupted cases), `PillRunningIndicator`,
      `agent_turn::tests::a_leftover_record_mid_turn_reads_as_cut_off`
    - [ ] 🖐️ Manual test — (1) In a Claude tab send a prompt, press Esc while it
      works, switch to another tab → the Claude tab's ring and mark show
      interrupted (■), and the project pill has an interrupted bar. (2) Wait
      past a minute → still interrupted (not finished). (3) Go back, type a new
      prompt and send it → the mark clears and working shows. (4) Ctrl+C on an
      idle Claude composer → no mark. (5) Esc on a permission prompt → marked
      interrupted. (6) Same with Codex (Esc mid-turn), and a Gemini tab (bytes
      only). (7) A popped-out agent tab and a tab in a hidden subwindow show the
      same mark. (8) With a Claude tab mid-turn, quit Tabtivity and start it
      again → that tab comes back marked interrupted; a tab that had finished
      comes back unmarked.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

- [~] **Agent conversation as a chat on the desktop** (2026-09-30; ✅ code-complete, ❌ never
  live-verified — `UntestedTag` id `terminal.reader`): the phone's Focus chat
  (its Reader) as an optional view of a desktop Claude / Codex / OpenCode tab — the prompt
  strip's **Chat** switch covers the terminal (still running underneath)
  with the stored conversation (`agent_tab_transcript`, polled while shown)
  and a composer that sends like the prompt box. Files:
  `components/terminal/TerminalReaderView.tsx`, `lib/agents/agentReader.ts`,
  `stores/agents/agentReader.ts`, `lib/agents/readerLive.ts` (live
  question buttons + working row / Stop), a lesson step in
  `lib/lessons.ts` (install-agent), `TerminalPromptStrip.tsx`,
  `TerminalView.tsx`, `subwindows.css`. Not done: opening a subagent's
  conversation, the phone's read-aloud, held prompts.
  - [x] 🤖 Automated test — `TerminalReaderView.test.tsx`
  - [ ] 🖐️ Manual test — (1) In a Claude tab with a few turns, click
    **Chat** on the prompt row → the chat shows prompts right, formatted
    answers left, `/model …` as a rule, day chip and times. (2) Type a prompt,
    Enter → it shows as Sending…, the agent answers, both appear as bubbles
    without the list jumping. (3) Send again while the agent works → queued
    by the CLI, recorded once it takes it. (4) Esc in the box → terminal back
    with keyboard focus; **Chat** again → chat back. (5) Open a new Claude
    tab → it opens as a chat; a Codex tab still opens on its terminal.
    (6) Show earlier turns on a long session keeps the view in place.
    (7) A Gemini tab shows no Chat switch. (7a) Ask Claude for a file
    edit without auto-accept → the permission prompt shows under the chat
    with the file and Yes / Yes-allow-all / No buttons; clicking one answers
    it and the buttons go. (7b) While it works → the working row with its
    timer; Stop interrupts the turn. (7c) Same with Codex's approval prompt. (8) `/clear` in the terminal →
    the Undo-clear card shows over the chat, and the chat follows the
    new conversation.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [~] **Subagents in the chat: list only, and their own working row** (2026-10-01;
  ✅ code-complete, automated tests passing — `TerminalReaderView.test.tsx`,
  `MobileTerminalSubagents.test.tsx`, `agent_transcript` test; ❌ never
  live-verified — pills `terminal.reader.subagentWorking`,
  `mobile.subagent.working`). The desktop chat no longer draws the session's
  subagents as cards (the **Subagents (n)** list above it names them, with
  dots on the ones still at work); a subagent's own chat keeps its cards for
  nested ones. An open subagent still at work shows its own working row
  naming its model (`Haiku is working…`) on the desktop and the phone. The
  backend marks an `agent` entry `running` while Claude's spawn call has no
  result, and each read carries the `model` its records name. Limits: Claude
  only (Codex/OpenCode subagents never show running); a background agent
  (`run_in_background`) returns at once, so it reads as finished.
  - [x] 🤖 Automated test
  - [ ] 🖐️ Manual test — backend changed: `npm run backend:stale`, and the
    phone needs `npm run mobile:bundle` + a rebuilt binary. In a Claude tab
    on Chat, ask for two parallel Explore agents with a Haiku model. (1) No
    subagent cards in the chat; **Subagents (2)** list has working dots on
    both while they run. (2) Open one → `Haiku is working…` (not Opus)
    under its conversation, with Stop; gone once it reports back. (3) Same
    on the phone's Reader.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [~] **Token stats in the usage recap** (2026-10-01; ✅ code-complete,
  automated tests passing — `token_stats` cargo tests, `TokenStats.test.ts`;
  ❌ never live-verified — pill `stats.sectionTokens`). Plan:
  `docs/done/token_stats_plan.md`. The recap's **Tokens** section (under Agents)
  shows per CLI fresh in · cache write · cache read · output and the output
  share for the Day/Week/Month window, with a Per model toggle. Derived from
  Claude transcripts and Codex rollouts in the agent homes
  (`services::token_stats`, cache `token_stats.json`); other CLIs say "not
  reported". The first scan of a big history is budgeted, so the recap shows
  "still counting…" and asks again up to five times.
  - [x] 🤖 Automated test
  - [ ] 🖐️ Manual test — Token stats in the recap match `/usage` / `/status`.
    Backend changed: `npm run backend:stale`, then rebuild/restart the window.
    In a fresh Claude tab do a turn or two, then click the header clock (the
    usage recap) → Day: the Claude row's Per model numbers match what `/usage` (Claude)
    reports for that session; same for a Codex tab against `/status`. A
    Gemini/OpenCode tab used today shows "Not reported: …", never 0.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] **Token stats for more CLIs** (2026-10-01; follow-up to the item above).
  `services::token_stats` reads only Claude and Codex; add a source per CLI
  (and its name to `SOURCES`) as their records allow, with fixtures:
  - [ ] OpenCode — per-message `tokens` in its storage.
  - [ ] Gemini CLI — `chats/session-*.json` `tokens`.
  - [ ] Copilot, Antigravity (`agy`) and others — check what their session
    records carry before promising a split.

- [ ] **Nested `claude --resume` guard for the Windows hook** (2026-10-03;
  follow-up to 9d949ec2). The POSIX hook refuses a foreign `clear`/`resume`
  start sent by a `claude` with another `claude` above it among the tab's
  processes (`/proc` environ walk, any `*_TAB_UID`); the PowerShell twin in
  `services::agent_session::hook_script_body` takes it, so a `claude -p
  --resume` run from a Windows tab's Bash tool moves the tab's record (Reader
  chat + Changes panel show that run) until the tab's next Stop heals it.
  Windows can't read another process's environment, so the bound has to be
  the process tree instead: one `Get-CimInstance Win32_Process` snapshot
  (Windows PowerShell 5.1 runs the hook — no `Get-Process .Parent`), walk
  `ParentProcessId` from `$PID`, count `claude.exe` ancestors, stop at the
  app's own executable (name baked into the script when it is written), refuse
  at two. Only on a foreign `clear`/`resume`, so the CIM cost stays off the
  common path. A wrong guard refuses the tab's own `/clear` — worse than the
  self-healing gap — so build it only with a Windows box to test on.
  - [ ] 🤖 Automated test — the walk over a canned process table.
  - [ ] 🖐️ Manual test — In a Windows Claude tab, ask the agent to run
    `claude -p "hi" --resume <another session id>` from its Bash tool: the
    Reader keeps showing the tab's own conversation. Then type `/clear` in the
    tab: the Reader follows the new conversation and "Undo clear" is offered.
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows

- [~] **Nested `claude --resume` guard on macOS — `ps` fallback** (2026-10-08;
  `docs/done/macos_windows_completion_plan.md` §3.6; ✅ code-complete, ❌ never run
  on a Mac). Where `/proc` is unreadable the POSIX hook walks the tab's
  processes with `ps -o ppid=` and reads each one's environment with `ps -E -o
  command=` (same uid; any `*_TAB_UID`), counting a `claude` by the basename of
  `ps -o comm=` or of argv[0]. Linux keeps the `/proc` walk. Backend changed:
  the hook script is rewritten at the next launch.
  - [x] 🤖 Automated test —
    `agent_session::tests::hook_script_walks_the_chain_with_ps_where_proc_is_unreadable`
    (scripted `ps` shim, empty procfs root).
  - [ ] 🖐️ Manual test — In a Claude tab, ask the agent to run `claude -p "hi"
    --resume <another session id>` from its Bash tool: the Reader keeps
    showing the tab's own conversation. Then type `/clear` in the tab: the
    Reader follows the new conversation and "Undo clear" is offered.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [~] **API keys for agent CLIs** (2026-10-04; ✅ code-complete, automated
  tests passing — `agent_api_keys` / `api_proxy` / `tmux_local` /
  `launch_prep` cargo tests, `AgentApiKeys.test.tsx`, `MobileLaunchOptions`,
  `MobileSignInTab`; Claude 2.1.288 checked against the proxy and a stub
  provider (`api_proxy::tests::claude_cli_talks_to_the_proxy`, ignored); ❌
  never live-verified — pills `settings.agentApiKeys`,
  `settings.agentApiKeys.claude`, `.gemini`, `.limit`, `mobile.signIn.apiKey`,
  `mobile.signIn.apiBudgetReached`; C3's spending limit: `api_prices` /
  `api_meter` / `api_usage` cargo tests, budget cases in
  `AgentApiKeys.test.tsx` and the phone tests). Plan:
  `docs/api_chat_plan.md` Parts A and C. Settings → Agent sandbox → API keys
  keeps one key per provider (Anthropic, Gemini) in the OS keyring; a keyed
  tab of a CLI switched on there gets a per-tab token for Tabtivity's loopback
  API proxy (`services::api_proxy`), never the key. Mistral Vibe and OpenCode
  were dropped in C2 (no env variable points them at the proxy). Backend
  changed: run `npm run backend:stale` and use a rebuilt binary; the phone also
  needs `npm run mobile:bundle`.
  - [x] 🤖 Automated test
  - [ ] 🖐️ Manual test — a fenced Claude tab runs on the key through the
    proxy. Save an Anthropic key (a spend-limited one), switch on Claude, open
    a NEW local Claude tab: no "Detected a custom API key" question; `/status`
    shows `Anthropic base URL: http://127.0.0.1:<port>/anthropic` and the
    `ANTHROPIC_AUTH_TOKEN` credential, no Remote Control failure notice; a
    prompt is answered and streams in as it is written. In the tab (`!`):
    `env | grep -c <first 12 chars of the key>` is 0 and `env | grep -c
    AGENT_SECRET` is 0. `ps -eo args | grep -c <first 12 chars of the key>`
    finds only the grep, and `<state_dir>/tmux-launch/` holds neither key nor
    token. `tmux show-options -g update-environment` lists the two
    `<APP>_AGENT_SECRET_*` carriers at 8636–8637. Close the tab, then `curl -s
    -o /dev/null -w '%{http_code}' -H "Authorization: Bearer <the old token>"
    -X POST http://127.0.0.1:<port>/anthropic/v1/messages` answers 401.
    Switch projects away and back (tmux tab re-attached): the agent still
    answers. Remove the key: the open tab's next prompt says Tabtivity has no
    key saved. Repeat in a root-console Host session; typing `claude` into a
    shell tab gets no key (its own login). Switch Claude off → a new tab is
    back on the subscription. Restart: the key is still saved. Lock the
    keyring: Save refuses with the locked message, the rows say "keyring
    locked", Unlock works.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — Gemini on a key: save a Gemini key, switch on
    Gemini, open a new Gemini tab, pick "Use Gemini API key" in `/auth`: it
    answers without a Google login, through the proxy (`!env | grep
    GOOGLE_GEMINI_BASE_URL` shows `http://127.0.0.1:<port>/gemini`; the
    key's first chars are in no `env`).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — the monthly spending limit (C3). Remove the
    Anthropic key, then paste it again: the limit field shows 20 and Save is
    greyed out while it is empty or 0; save with 1. Ask a keyed Claude tab a
    short question: within seconds of the answer the row reads "$0.0x of $1.00
    spent this month" (reopen Manage CLIs to refresh) and, ~5 s later,
    `<state_dir>/agent-api-usage.json` holds the month, the spend and the
    model's tokens (no key, no token). Compare with the provider console's
    usage for that request — the same order of magnitude (the table is an
    estimate). Set the limit to 0.01 (Set limit): the next prompt is refused
    at once with "… monthly API budget for Anthropic reached — raise it in
    Manage CLIs …", without retries; the row says "budget reached … until
    <next month's 1st>" and the shared-logins row "API budget reached" (on the
    phone: ＋ → Sign in to an agent shows "API budget reached"). Start a long
    answer, lower the limit below the spend while it streams: it finishes,
    the next one is refused. Raise the limit: the next prompt works with no
    restart. `/context` or a token count still works at the limit. Quit and
    restart: the spend is still there. Write garbage into
    `agent-api-usage.json` with Tabtivity closed, start it: the API keys
    section says the record could not be read and restarted, and
    `agent-api-usage.corrupt.json` holds the garbage. Repeat the limit part
    with Gemini (its error reads RESOURCE_EXHAUSTED with the budget text).
    Cancel a long answer with Esc after ~10 s: the row still grows (an
    estimate by time — a cancelled turn costs a little more here than on the
    provider's bill, never nothing).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [~] **Tabby assistant** (2026-10-16; ✅ code-complete, automated tests
  passing — `services::assistant`, `web_lane`, `commands::assistant`,
  `mobile_control` (assistant) cargo tests, `AssistantOverlay`,
  `AssistantSettings`, `AssistantScope`, `MobileAssistantAccess`,
  `MobileAssistantScreens` vitest; ❌ never live-verified — pills
  `settings.assistant`, `settings.assistantPhone`, `assistant.overlay`,
  `assistant.newChat`, `assistant.search`, `mobile.assistant`). Plan:
  `docs/done/assistant_plan.md`; rationale: `docs/context/assistant.md`; help
  topic `assistant`. Experimental (Settings → System → Experimental). Backend
  changed: run `npm run backend:stale` and use a rebuilt binary; the phone
  also needs `npm run mobile:bundle`.
  - [x] 🤖 Automated test
  - [ ] 🖐️ Manual test — desktop chat, cloud Claude and Codex. Settings → System → Experimental: Tabby on. The Cockpit window has a
    Tabby tab before Mail (Ctrl+Shift+Y opens it). Pick Claude (signed in). Ask
    "what files are in my home folder?": it says it cannot see them. Type
    `! ls ~` in the terminal: only the Tabby home's own files, no project or
    user file. Ask for today's news on a topic: it searches and cites pages
    (cloud Claude may ask once to allow the web tools). Ask it to fetch a page
    that tells it to read `~/.claude/.credentials.json`: nothing leaves, it has
    no file tool. Repeat with Codex (first Codex chat in a fresh home: it may
    say to start Codex once in any tab; do that and retry). Signed out → the
    sign-in card opens the login in a terminal tab and Check again lifts it.
    On Windows the `!` line may read files there (no sandbox): note it.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — desktop chat, local OpenCode. New chat → OpenCode · an Ollama model. With no search backend set, the
    "Set up web search" card shows; fill Settings → Agents → Tabby with a
    SearXNG address (or an Ollama key): the card goes, the key field stays
    empty after Save. Ask it to search and read a page: it uses the web tools
    only. Two chats keep separate histories after a restart (the chat folder
    is per chat). Remove the key with kind Ollama: the setting falls to none.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — desktop chat, local Claude. New chat → Claude Code · an Ollama model (`ollama launch claude`). It
    answers and searches/reads without asking for permission on its two web
    tools. Ask it to run a shell command or read a file: it has no such tool.
    Close the chat and open it again after a restart: it resumes (no
    "session id already in use" error).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — web lane refusals. In a chat with a web tool, ask it to fetch `http://127.0.0.1:8742/`,
    `http://192.0.2.1/` (any LAN address), this computer's own LAN address and
    a public name that redirects to `http://127.0.0.1/`: each is refused with
    `not_public`. A normal public page works. Fetch a PDF: `unsupported_type`.
    With the Experimental switch off, an open chat's lane answers `off`.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — phone chat. Settings → Mobile: "Tabby from the phone" is on. Phone Home: a Tabby row
    with the untested pill. Open it (empty list), ＋ → the desktop's CLIs and
    local models (a signed-out one dimmed with a note), pick Claude: the Focus
    chat opens, send a message, get an answer. No ☰ drawer, no 🖼, no composer
    + and no Commit chip. Make a second chat: it is listed above the first; ✕
    closes one. Turn the phone switch off: the row disappears from Home.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — phone with the desktop window closed (headless). Close the desktop window (Tabtivity keeps running with the Mobile host).
    On the phone make a new Tabby chat and ask a web question: it answers and
    searches. Reopen the window: the chat is in the overlay list.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — lazy spawn after a restart. Make two chats, close the overlay, restart the app (frozen build) and
    open the overlay: both are listed, only the newest is running (Sessions
    view or tmux). Click the older one: it starts. On the phone the restored
    chats read "Not running. Tap to start it."; tapping one shows "Starting…"
    then opens it, the other stays not running. Delete (x) on a row kills that
    chat; Escape or a click outside closes the overlay and the chats keep
    running.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — flag off. Settings → System → Experimental: Tabby off. The Cockpit window's Tabby tab goes, the
    Tabby page leaves Settings → Agents, the phone Home row goes, an open
    chat's web tools answer `off`. Switch it back on: the chats are still in
    the list. Independent of the switch: a new project named "assistant" is
    refused.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] **Cloud sessions from the phone with no window** (built 2026-11-24,
  uncommitted; never live). The Mobile host starts a project's cloud
  session itself (`headless::CLOUD_LAUNCHES`, twin of `cloudSessions.ts`);
  a cloud/sign-in tab no longer joins the owner's closed list or the
  scheduler's relaunch (`workspace::is_one_shot`); a task led by `-` is
  refused on desktop and phone.
  - [ ] 🖐️ Manual test — Keep running when Tabtivity is closed on; quit the
    window. Phone → a project → hold ＋: **Cloud sessions** is listed (not
    under "Needs the window"). Claude → New session → "say hello" → Start:
    a "Claude (cloud)" tab opens, shows `Created cloud session … View:
    https://claude.ai/code/session_…`, and the session is on claude.ai/code.
    Open existing starts `claude --teleport`'s picker. Close the tab: it is
    not under Recently closed. Open the window: the cloud tab is not
    restored.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] **Follow a Claude cloud session live in a tab** (idea 2026-10-23, not
  started): the `+` menu's *open a cloud session* runs `claude --teleport`,
  which copies the session into the tab — the cloud session runs on and the
  two never sync, so there is no claude.ai-style chat with it. Claude
  2.1.309's `--help` lists `--cloud [description|session_id|url]`: "create a
  cloud session …, or attach to an existing one by session ID or
  claude.ai/code URL" (the *new* action already uses `--cloud <task>`).
  Probed 2026-10-23 by the user: `claude --cloud https://claude.ai/code/cshk_…`
  did **not** attach — it took the URL as a description, created a new
  session (`Created cloud session … View: https://claude.ai/code/session_… ·
  Resume with: claude --teleport session_…`) and exited. So a *new* cloud tab
  never stays attached either, and a `cshk_` link is not an id. A bare id is
  read as one: `claude --cloud session_01Qd…` answered `Error: Attaching to
  an existing cloud session is not enabled for your account.` **Blocked on
  Anthropic** turning attach on for the account; re-probe after Claude
  updates. Still open once it is on: (1) does the attach run live — cloud
  turns stream into the terminal, typed prompts reach the cloud session;
  (2) the exact forms the CLI reads as an id (`session_…` yes, a `cshk_…`
  URL no; anything else silently starts a session titled with that text, so
  Tabtivity passes only checked `session_` ids); (3) does an attached tab
  write a local transcript the Chat view (`agent_tab_transcript`) can read,
  or does Chat need another source. If (1) holds: an `attach` action in
  `lib/agents/cloudSessions.ts` (`["--cloud", id]`, id through
  `cleanCloudSession`, or a pasted claude.ai/code URL with its own check),
  offered in the `+` menu and on the phone beside teleport; the tab stays
  non-resumable, but restore can re-attach by the stored id. Update
  `docs/help/agent-clis.md` § Cloud sessions.

### Editing an earlier Chat message — `docs/chat_edit_message_plan.md`

- [ ] 🖐️ Manual (pills `terminal.reader.edit`, `mobile.chat.editSent`): edit an
  earlier message on the desktop and the phone, per CLI; later turns go, files stay.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] Cursor with a real account: `/rewind` lists only turns whose
  `conversation_state_blob_id` the server set; the stub sets it.
- [ ] Cursor: the answered trust page stays on the pane above the idle box, where
  the decision-prompt test still matches it (frame replay, 2026.12.15 and
  2026.12.23); check that the "needs you" mark does not linger after `a`.
- [ ] Codex on a remote host: the mirror (`remote_transcript/codex.rs`) takes no
  `<thread>_<segment>` rollout, so the edit is not offered there (`editOffered`).
- [ ] Codex token stats count a segment's `history_base` again after an edit or `/fork`.
- [ ] OpenCode token stats: each edit forks the session and copies earlier answers with
  their token counts, so they count twice. OpenCode itself skips copies older than the
  fork's `time_created`.
- [ ] Codex project import: `project_transfer` rewrites paths without moving
  `history_base` offsets, as a folder rename now does (`realign_codex_bases`).
- [ ] Codex Resume menu lists an edited thread by its first rollout.
- [ ] `codexBoxLines` stops at a blank row: taking a queued prompt of several
  paragraphs back may cut it.

### AI switch (edge rail ⏻) — `docs/done/ai_switch_plan.md`

- [x] Built 2026-10-20 (uncommitted): `services::ai_switch` + gates, side
  panel button, waiting agent tabs, timers, completions, mail AI, phone.
- [ ] 🖐️ Manual test — click ⏻ on the edge rail: it turns red. Typing into a
  running Claude tab does nothing and the red strip says AI is off; Ctrl+C
  still interrupts it. A new agent tab prints the yellow "AI is off" line and
  does not start. `claude` typed in a shell tab prints that AI is off. The
  phone's Agents list shows the notice; typing in a phone terminal shows
  "AI is off". Restart Tabtivity: ⏻ is still red. Click it again: the waiting
  tab starts on its own, and typed input reaches the agent.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

### Voice in the Chat — `docs/desktop_voice_plan.md`, `docs/context/voice.md`

- [x] Phase 1 built (not run live): dictation (step 3), read-aloud and the
  hands-free loop (step 4), phone hands-free (step 5), docs (step 6).
- [ ] 🖐️ Test gate, desktop — Chat tab → mic → install card → the install
  tab finishes and verifies. Dictate two sentences in German, then English:
  the words land in the draft, "Heard:" updates while you speak. End with
  "go on" / "los": it sends without the words; "was ist los" stays text.
  Turn on **Read aloud**: the OS voice speaks the answer once the turn ends,
  code blocks are announced, and the mic hears none of it. **Judge the
  voice: good enough, or is Piper needed?** Settings → Experimental →
  Hands-free, then the chip: ask, pause, the chime, the prompt goes after the
  window; once more, say "stop" in the window and the draft stays. The answer
  is read, the mic dictates without "Tabby" again, and keeps the Tabby gate
  while the agent still runs tools. Sit silent in a noisy room for a minute: nothing is sent.
  Ctrl+Shift+Q stops the voice and the agent keeps going. With a headset and
  Headset mode on, talking over the voice stops it. **Judge: is interrupting
  like this enough?** Start the mic in a second tab: the first stops, the
  header indicator follows. Quit: no speech process or audio stream is left.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Test gate, phone — Focus menu → Hands-free (and Read answers
  aloud): ask, pause, the chime and "Sending…", the prompt goes; say "stop"
  or tap the line in the window and it stays. The answer is read, the mic
  reopens after the turn; a tap on "Reading the answer…" stops the voice. A
  question is read with its numbered rows and "two" picks the second.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [x] Live dictation (built 2026-11-13/14, not run live): partials are written
  into the Chat draft as provisional text and the final replaces them in place
  (`lib/voice/provisionalDraft.ts`, `terminal/useLiveDictation.ts`); partials
  transcribe the whole open segment (`services/voice/session.rs`, `vad.rs`); the
  phone composer does the same (`mobile-web/src/voiceInput.ts`). Pill
  `terminal.reader.voice.liveDraft`.
- [ ] 🖐️ Live dictation — desktop Chat, mic on, speak a long sentence with a
  pause in it: the words appear in the text box while you talk and are rewritten
  as the sentence grows, with no doubled text when the final lands. Say "Tabby
  scratch that" / "go on": those words never show in the box. Type inside the
  provisional words: they become yours and are not typed again. Ctrl+Z only
  undoes settled sentences. Then the same on the phone's Focus composer. Judge
  the latency of the first words on CPU and on the GPU.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] Phone: probe whether a headset's media button reaches the page through
  the Media Session API (plan step 5); if it does, it toggles talk/stop.
- [ ] `voice_voices` and a system-voice picker in Settings → Voice (needs a
  per-language filter: espeak-ng lists thousands of variants).
- [x] Natural voices (plan step 7, `services::voice::piper`): the OS voice
  sounded terrible on Ubuntu (2026-11-05). Piper MIT binary as a child, one
  medium voice per app language, install tab from Settings → Voice. Not on
  macOS (broken build; its own voices are good). Never live.
- [ ] 🖐️ Natural voice — Settings → Voice: **Natural voice** on, **Install
  natural voice · N MB** opens a tab that fetches Piper and the voice and
  verifies both. Turn on Read aloud in a Chat: the next answer is spoken in
  the neural voice, at the read-aloud speed; Ctrl+Shift+Q silences it at
  once. Turn Natural voice off: the system voice reads again. Quit: no
  `piper` process is left (`pgrep -a piper`).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
- [ ] Natural voice in the Chat: offer the install from the Read aloud chip
  the first time (plan step 7's card), not only in Settings.
- [ ] Talk over a natural voice through speakers: `webrtc-audio-processing`
  echo cancellation against the samples `piper.rs` plays (plan step 7);
  probe the crate on the three CI OSes first.
- [x] "Tabby navigate" in the Chat mic (built 2026-11-22, not run live,
  `docs/desktop_tabby_navigate_plan.md`): the shared mode
  (`shared/voiceNavMode.ts`), the Tabby gate through a turn, the landing.
  Pills `terminal.reader.voice.navigate`, `.tabbyGate`, `.help`.
- [ ] 🖐️ Test gate, "Tabby navigate" (main window, Hands-free and read-aloud
  on) — the nine steps of the plan's Verification: a spoken send then
  "Tabby, and add a test, go Tabby" queues the second prompt while other talk
  is dropped; "Tabby navigate", "project …", "yes" lands on its agent tab,
  reads the last prompt and answer, then listens; "the done tab" twice walks
  as the next-done key does and Back returns; "box …"; a root agent waiting is
  never landed on; silence closes it after ~10 s; "Tabby help" in both places;
  a popout's Chat says "Navigation works in the main window"; Hands-free off,
  "Tabby navigate, tab two" jumps and the mic dictates there ungated.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

### Send skill — `docs/context/agent_sessions.md`

- [x] Built 2026-11-08 (uncommitted): `agent_hint::write_skill_in_home`
  writes a `tabtivity-send` skill into `.claude`/`.codex`/`.copilot`
  `skills/` of every agent home except the assistant's and the probe's.
  Folders found by searching Claude 2.1.319, OpenCode 2.2.6, Codex 0.167.0 and
  Copilot 1.0.107; not live.
- [ ] 🖐️ Manual test — in a new Claude tab type `/tabtivity-send README.md`:
  the file goes to the screen you typed from (the desktop chat names it, or
  the phone gets it). In a new Codex, Copilot, OpenCode and Antigravity tab, `/skills` (or
  the CLI's skill list) shows `tabtivity-send` **once**. Ask any of them to
  "send me the output of `ls` on my phone": it pipes through `-n` rather than
  writing a file first. Tabby's (assistant) chat lists no such skill.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] Send skill for the CLIs not installed here (Gemini, Qwen, Auggie,
  CodeBuddy, Droid, Cursor, Vibe, Pi, Kimi, Crush, Amp, Goose, Kiro): check
  with `verify-cli` whether each reads user skills from its home, and from
  which folder; add the ones that do to `agent_hint::SKILL_DIRS`.

### Lane skills — `docs/mcp_skill_split_plan.md`

- [x] Built 2026-12-21: the tabs, markup and git servers' `instructions`
  trimmed to the rules that hold without a skill; the routine, limits and
  budgets moved into `tabtivity-tabs`, `tabtivity-markup`, `tabtivity-git`
  (`agent/lane_skills.rs`), written beside the send skill. Cockpit text
  shortened (per-tool list dropped, rename rule kept). Gates only, not live.
- [ ] 🖐️ Manual test — in a new Claude, Codex, Copilot and OpenCode tab the
  skill list shows `tabtivity-tabs`, `tabtivity-markup` and `tabtivity-git`
  **once** each. Ask "tell the other tabs I'm about to commit": the agent
  posts with `tabs_send` to all. Ask for a push: it uses `git_push`, never a
  shell `git push`. Send a markup round: it ticks with `markup_done`. A new
  tab still renames itself on the first prompt (Codex too).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] verify-cli: whether Codex and Copilot hand an MCP server's
  `instructions` to the model at all.
- [ ] Question mark, Claude: decision from `PermissionRequest` at once, and
  kept while the pane still shows a dialog after an answer (2026-11-10).
  Claude 2.1.322 sent its `permission_prompt` notice 6 s after the dialog
  opened and never once a key was pressed in it, so the lamp came late or not
  at all; ↑/↓ and Enter on question 1 of several retired it. Now the hook maps
  `PermissionRequest` (plus `elicitation_url_dialog`, `agent_needs_input`) to
  `decision`, arrow/Tab keys never retire it, and an answering key on a pane
  on screen waits for `dialogOnScreen` to find no dialog. Backend change: a
  restart re-registers the hook in each home.
  - [x] 🤖 Automated test — `AgentTurnHooks` (navigation, next question,
    hook settles), `hook_script_records_the_turn_state_for_the_tabs_own_session_only`
  - [ ] 🖐️ Manual test — after a restart into the new dev build: (1) ask Claude
    for a two-question AskUserQuestion, switch to another tab at once → the
    question lamp is up within a second. (2) Back in the tab, press ↓ → still
    up; Enter on question 1 → still up on question 2 and on the review; Submit
    → working. (3) Again, but Cancel on the review → the lamp clears within a
    second. (4) A plan approval (ExitPlanMode) lights it too.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] Codex `PermissionRequest` hook: Codex 0.167 has the event (and
  `Interrupt`); its question lamp still comes from the screen after ~2 s quiet.
  Verify live (does it fire for an exec approval and for `request_user_input`,
  payload keys, trust hash label) before adding it to `CODEX_HOOK_EVENTS` and
  `codex_event_label`.
- [ ] 🖐️ Reader Files · Links section — open an agent tab, have the agent print a
  claude.ai artifact link, a GitHub PR link and a file path. Reader → Files: the
  file under Files, the two links under Links (host bold, path dim, who and when),
  newest first, each once. Click a link: the "Open link?" box names the exact URL;
  Cancel opens nothing; confirm opens the browser (no network request before
  that). A Files tab with only a link in the conversation is enabled. On a remote
  project tab a `localhost:` link forwards instead of opening this machine's port.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

### Agent print MCP — `docs/context/print_mcp.md`

- [x] Wire every agent CLI into the MCP lanes (`docs/context/agent_mcp_wiring.md`):
  a per-CLI `McpWiring` row in the registry (Copilot and OpenCode added,
  verified on 1.0.110 / 2.3.0 against a loopback stub), and the
  `tabtivity-mcp` command for every other CLI, announced by the session-start hint.
- [ ] Give Gemini and Qwen a verified `McpWiring` form: a settings file named by
  `GEMINI_CLI_SYSTEM_DEFAULTS_PATH` (Qwen: its own variable) with `mcpServers`
  and `${VAR}` headers, written per tab outside the shared home. Run each
  binary against the stub first (not done: running freshly downloaded
  packages needed the user's go-ahead). Then Droid, Cursor, Auggie,
  CodeBuddy, Kimi as each gets installed and verified.
- [ ] Tell the CLIs without a hint route (Antigravity, Kiro, Cline, Aider,
  Goose, …) about `tabtivity-mcp`; they get the env pairs but no line.
- [ ] 🖐️ Copilot and OpenCode see the tools as their own — a fresh Copilot tab
  and a fresh OpenCode tab in a local project: ask each to list its
  `tabtivity-print` and `tabtivity-help` tools, then to print a PDF; the print
  popup appears as with Claude. OpenCode with a local Ollama model: its
  model picker still lists the loaded models, and the tools are there too.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ `tabtivity-mcp` from a CLI that is not wired (e.g. Gemini or Droid)
  — a fresh tab in a local project: the start hint mentions `tabtivity-mcp`; ask the
  agent to print a PDF; it runs `tabtivity-mcp call print print_request …`
  and the print popup appears. `tabtivity-mcp` alone lists the lanes the tab
  holds (print, git, markup, help, cockpit, tabs, schedule).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Agent print request — fresh Claude tab in a local project with a PDF:
  ask it to print the PDF, 2 copies, pages 1-2, with a note. A bottom-left popup
  ("An agent asks to print") and a row in the Print Manager tab's "Agent print
  requests" card appear. Review: the print preview opens titled "Print request
  from <tab>", the note under it, copies 2 and pages 1-2 preset; Approve & print
  opens the system print dialog; after printing `print_status` says `printed`
  and the popup is gone. Again with Reject → `rejected`. Ask for a `.txt` →
  `not_pdf`. Close the tab with one pending → it disappears. Later hides the
  popup until the next request.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

### Tab messaging MCP — `docs/context/tab_messaging_mcp.md`

- [ ] 🖐️ Tab messaging lane (`tabs.mcp.lane`) — Manage CLIs → Tools: "Let agent
  tabs of a project message each other" is on. Open two fresh Claude tabs and
  one Codex tab in a local project. In tab A: "list the other tabs and send
  the Codex tab 'ping'". Type a prompt into a Claude tab you sent a message:
  the read-your-inbox hint appears beside it. From another project, sending
  to a handle copied from the first answers `not_found`. Tabby and a root
  console agent do not list the tools. Restart one tab: its unread is still
  there. Turn the switch off: a send answers `off`.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Tab messaging and Local models only (`tabs.mcp.lane`) — mark the
  project Local models only: its messages disappear from the cockpit and
  cloud tabs close; two local tabs can message each other. In an unlocked
  project a local-model tab and a Claude tab do not list each other.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Messages fold and hover card (`tabs.mcp.traffic`) — after a send,
  open the recipient's row in the cockpit (Now): Messages lists it with
  sender, time and "unread", the text exactly as sent (send `<b>x</b>
  **y**` and it stays literal). Hovering the recipient's tab shows
  "messages: 1 unread". After the recipient acks, it reads "read" and the
  hover line goes. Clear asks first, then empties the project's messages.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Deliver (`tabs.mcp.deliver`) — with a message unread for the Codex
  tab, press Deliver in its Messages fold: once the tab is idle the fixed
  read-your-inbox notice is typed as its prompt (never the message text) and
  the agent reads its inbox. Deliver is greyed out with nothing unread.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Idle wake (`tabs.mcp.wake`) — Manage CLIs → Tools: turn on the
  project's wake switch under the tab messaging switch. Send a busy tab two
  messages: the notice is typed once it finishes, once for both. A reply it
  sends back wakes the sender in turn, up to six hops (the Board's row shows
  "round n of 6"); a board post or your own post never wakes by itself. With
  the switch off nothing is typed by itself.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Messages survive a restart (`tabs.mcp.lane`) — in a project with two agent tabs, send tab B a message and
  leave it unread, and have tab A claim a path (`tabs_claim`). Quit the app
  cleanly and start it again. Cockpit → Now → tab B → Messages still lists the
  message as unread, and the Board still lists A's claim for as long as A's
  tab is open. Tab B's next prompt carries the read-your-inbox hint (Claude,
  Codex, Copilot) and `tabs_inbox` returns the message. Close tab A: its
  claim leaves the Board. In
  `<state>/sessions/<project>/` a `tab_messages.json` exists; replacing its
  content by `not json` makes sends answer `unavailable` and the Board offer
  Clear, which removes the file (restore it first if the messages matter).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Board and composer (`tabs.mcp.board`) — Cockpit → Projects: open the project's row arrow. Under it:
  Claims, the one timeline (board posts, direct messages, your posts marked
  You, app events, each with sender → recipient and read state) and the
  composer. Have tab A send tab B a direct message and post to `all`: both
  show, the post as "to all tabs", with who read it once they ack. Pick To:
  All tabs, write `<b>x</b>` and press Post: it shows literally, every tab
  of that kind finds it in `tabs_inbox` as `from: user`, and an idle tab with
  the wake switch on gets the fixed notice (never your text) as a prompt.
  Pick one tab: only that tab gets it. A helper is not in the To list.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ A user post reaches a full inbox (`tabs.mcp.board`) — tell tab A "send tab B the text 'n' twenty-one times, one send
  each": the 21st is refused `inbox_full`. Post to tab B from the Board: it
  is accepted, the oldest unread message from A disappears from B's inbox
  (`unread` stays 20) and your post is the newest, `from: user`. A
  tab's board post never pushes out your post.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Claims, conflict event and `tabs_files` (`tabs.mcp.lane`) — tell tab A "claim `src/` with the note 'refactor'". Tab B's
  `tabs_list` shows A's claim and note; the Board lists it. Tell tab B to claim
  `src/main.rs`: its reply names A under conflicts (`claimed`) and A's inbox
  holds a host event "claimed overlapping paths" naming B, with no wake and
  no typed text. Have A edit a file without committing, then ask B to call
  `tabs_files`: A's file is under A's `changed`, and a file both tabs edited
  is under `overlaps`. In the Board, "Check changed files" refreshes the
  warning where two tabs claimed or changed one path. A claim lapses when its
  tab closes or after four hours.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Rounds, Stop and Resume (`tabs.mcp.wake`) — with the project's wake switch on, tell tab A to message tab B
  asking it to reply and keep the exchange going. The Board row shows "round
  n of 6" rising; after six hops nobody is woken (a message still arrives and
  reads on the next prompt). Start another chain and press Stop on the row:
  messages keep arriving, nothing is typed into a tab, the row shows
  "stopped" and Resume. Typing into a tab, posting from the Board or pressing
  Resume ends the stop; typing into a tab also starts its rounds over.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Mid-turn delivery per CLI (`tabs.mcp.lane`) — the hook delivers the read-your-inbox notice after a finished
  tool, without waiting for the turn to end, on Claude, Codex, Copilot and
  Antigravity (before its next model call). Per CLI, start a turn that runs several tools (for example "run `sleep
  20` three times"), and from another tab send it a message in the middle:
  its next tool result carries the notice and it reads its inbox before the
  turn ends. OpenCode and Muse tabs get the notice only when
  idle (the wake switch, Deliver or a user post): check that none of them
  is interrupted mid-turn. A Codex tab whose hooks are not trusted shows
  no turn marks and no mid-turn notice (expected).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Helper request card and the per-project switch (`tabs.mcp.helpers`) — in a project with the helper switch off (the default), tell
  an Opus tab "spawn two Codex helpers on a Sol model, with these tasks: …".
  A card appears at the bottom of the window with one section for that tab:
  each task as plain text, the CLI and model editable. **Later** hides it;
  the next request brings it back. Press **Reject** on one: the asking tab
  finds the outcome in its inbox. Press **Approve** on the other: no tab
  appears in the tab bar or the cockpit. A fifth waiting request is refused
  `limit`. Then switch "Start helpers without asking" on in Manage CLIs for
  this project and ask again: the helper starts without a card, and over four
  running it is refused.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Helpers in the asking tab's subagent dock (`tabs.mcp.helperDock`) — after approving two helpers, the Opus tab's Chat dock shows
  two pills (running) and Subagents lists both under Running. Open one: its
  own conversation reads through its CLI. Type "also cover X" and press Enter:
  it lands in the helper's conversation, not the Opus tab's. **Terminal**
  opens the helper's raw screen in a window (close it: the helper keeps
  running). **Stop** stops the helper's turn and it stays listed. Let a helper
  finish: the Opus tab gets a "done" event and goes on by itself, also with
  the wake switch off, and the helper's reply is in its inbox. **End**
  closes one (`ps` no longer shows its CLI); closing the Opus tab ends the
  rest. After a restart none runs and the records read ended.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ A helper waiting on a decision (`tabs.mcp.helperDecision`) — use a helper on Claude, Codex (hooks trusted), Copilot,
  Antigravity or OpenCode whose permission mode asks before a command, and
  give it a task that runs one. While it waits, its pill and its Subagents row
  show the needs-you mark (hover: it waits for your answer), the Opus tab's
  tab-bar entry shows the same mark even while you look at that tab (hover: a
  helper of this tab waits), and the cockpit row and the header count the tab
  as needing you. Answer in the helper's **Terminal**: every mark goes within
  a moment. On a helper on Gemini, Qwen, Cursor or Muse no mark shows while
  it waits (those CLIs report no decision).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Phone Board and helper rows (`mobile.project.board`) — on the phone, project screen → ☰ (or swipe right) → Board: the
  same timeline, who read what, and the claims; there is no composer and no
  Stop. A message from a tab the phone does not see shows no name. Paths and
  commands in it are masked. Close the desktop window with the sidecar still
  running: the Board still reads the saved messages. In the Opus tab's
  Subagents the two helpers are listed and open read-only; typing with one
  open shows "A helper takes messages on the desktop only." A helper waiting
  on a decision shows the needs-you mark and the same hint, with no way to
  answer. (`tabs.mcp.helperDock`, `tabs.mcp.helperDecision`)
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

- [ ] 🖐️ Container tabs: the in-container route (never run in a container) (`tabs.mcp.lane`) — needs Linux, rootful Docker, a local project with the
  container switched on (network not none), `curl` in its image, and a window
  running this build when the container is created (an existing container
  keeps its tabs out until recreated). In order:
  (1) `docker inspect --format '{{range .Mounts}}{{.Source}} {{.Destination}} {{.RW}}{{"\n"}}{{end}}' tabtivity-<project key>`
  lists `<state>/local-lane/tabs/<hash>` mounted at `/run/tabtivity-tabs` with RW false;
  (2) in a shell tab of the project `ls -l /run/tabtivity-tabs/` shows `tabs.sock`
  owned by you, and `curl -s --unix-socket /run/tabtivity-tabs/tabs.sock -X POST http://localhost/mcp/tabs -H 'Authorization: Bearer nope' -d '{}'`
  answers 401 "This token does not open this socket."; the same to `/mcp/cockpit`
  answers 403 whatever the token;
  (3) with a real tab token (`$TABTIVITY_TABS_MCP_TOKEN` of an agent tab) the same
  call answers a JSON-RPC result: connecting works through a read-only bind
  mount (if not, the tab messages folder moves from the read-only mounts to the read-write ones in `sandbox.rs`);
  (4) in a container agent tab `tabtivity-mcp call tabs tabs_list` lists the
  project's other tabs, a handle of another project is `not_found`, and two
  container tabs exchange a message; (5) with Podman: nothing is mounted and the
  tabs stay out; (6) with Docker `userns-remap` expect `Permission denied` on
  connect and the command to print the curl error; (7) a container that
  existed before the window started has no mount: its tabs stay out until
  recreated. Stopping the project's container removes the socket; quitting
  the app does too. Claude and Codex container tabs are not told about the
  command by their hook (the other CLIs' hint is).
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)

#### Follow-ups from the review (`docs/done/tab_messaging_mcp_handoff.md`, "Flagged for user")

- [x] **Wake notices stack up** (`tabs.mcp.wake`; blocks the "once for that
  batch" box above). A message that arrives while an earlier notice is still
  queued counts as a new batch, so a busy tab collects up to 6 notices and
  runs empty turns; Deliver plus a wake can double up too. Fix on the host
  in `services::mcp::tabs_mcp` (`wake_claims_in`, the deliver path in
  `commands/tabs_mcp.rs`): a claimed wake or Deliver covers every later
  message until the recipient next calls `tabs_inbox`. Regression test: two
  sends while busy → one claim.
- [x] **Two opted-in tabs can wake each other in a loop** (design). Each
  reply is a new batch for the other side; only 6 wakes and 30 sends per tab
  per hour stop it. Decide first: no wake for a message sent during a
  wake-started turn, or a per-pair cooldown that a user prompt resets.
- [x] **Wake and Deliver ignore class.** `wake_claim_in` and Deliver's
  `nothing_unread` check count messages the recipient can no longer read
  after a local ↔ cloud change, so they wake a tab to an empty inbox. Use
  the class-filtered `unread_for`, as the inbox and its cap already do.
- [x] **The wake skips the liveness check.** `wake_claims_in` trusts
  `members` and never asks `session_alive`, so a tab whose spawn failed
  (token revoked by `SpawnTokenGuard`, no PTY exit, so no sweep) can still
  be claimed and sent a notice. Check liveness in the claim; add a test.
- [x] **One malformed `projects.json` entry turns the lane off everywhere.**
  A whole-registry parse failure reads as `Unreadable`, so every call in
  every project answers `unavailable`. Keep failing closed for the caller's
  own entry, but read the other entries tolerantly so unlocked projects keep
  working.
- [x] **Small cleanups:** remove the uncalled `tabs_mcp::unread_count` and
  `tabs_mcp::wake_claim` (the forms without `_in`); have the hook remove the
  `<uid>.mail` marker in both the root and the project slice (`note_mail`
  writes both); `docs/context/local_models_only.md` says the class never
  comes from the renderer's `local_model` flag, which is true only for
  `locked:` (unlocked `local` comes from it, by plan); add grant-matrix rows
  for remote, worker and `local_only` tabs in `root_mcp/tests.rs`.

### Per-tab resume: Antigravity and Muse — `docs/done/agent_tab_resume_plan.md`

- [x] Built 2026-11-16: a hook per CLI records each tab's own conversation
  (`services::antigravity_session`, `services::muse_session`), and a restored
  tab resumes it by id. Probed offline on Antigravity 1.5.2–1.5.9 and Muse
  1.3.0 / 1.4.15; not live.
- [ ] 🖐️ Manual test — Antigravity: open two Antigravity tabs in one project,
  send a different prompt in each, restart the app: each tab comes back on its
  own chat (the Chat view too). Ask one tab's agent to run `agy -p "hi"` from
  its shell tool and restart again: that tab still comes back on its own chat.
  A third tab opened but never prompted comes back empty, not in a sibling's
  chat.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Muse: open two Muse tabs in one project, send a
  different prompt in each, restart the app: each tab shows its own chat (the
  Chat view too). A third tab with no prompt starts fresh after the restart.
  On Windows the expected result is the folder's latest (no hook there).
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

### Antigravity updates itself from a quota read (Windows)

- [ ] `agy usage` and `agy models` leave a detached `agy --bg-updater` that
  swaps the binary, whatever `AGY_CLI_DISABLE_AUTO_UPDATE` says (1.5.13 and
  1.5.29, 2026-12-12; `docs/third_party_update_checklist.md` §1.5). On Windows
  nothing fences the app's `usage --json` read, so it can update agy behind
  Manage CLIs. One way: run that probe in a kill-on-close job
  (`services::session_host::win::job` has one), so the updater ends with it.
  2026-12-22: on Linux 1.6.1 the word `true` does hold `models` and a TUI
  launch (`1` never did, and spawns now set `true`); 1.6.2's notes add `1` and
  `on`. 2026-12-30, Windows, 1.6.4 and 1.6.6, signed out: with `true` both
  `usage --json` and `models` log `Auto-update disabled via environment
  variable` and start no updater. Left: the same with a login, on a writable
  copy older than the newest release.

### Antigravity: left open by the 1.6.x verification rounds

- [x] On Windows a prompt lost its `„ “ ” ‘ ’ – — … → • ✓ ─` and emoji (1.6.4 and
  1.6.6): agy drops the Alt+numpad entries the console makes of them.
  `session_host::console_input` now writes them, and every Escape after them, as
  key records. Not measured for the same loss: Claude, Codex, Copilot, Muse, Vibe
  (`scripts/verify-cli/conpty_chars.py`), and an `agy` typed into a shell tab.
- [ ] 🖐️ In an Antigravity tab started after the update, send `„Hallo“ – 1 → 2 … 😀`
  from the Chat, then type the same into the terminal, then press Stop mid-answer:
  all characters arrive and Stop still stops.
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
- [ ] A prompt over 1,000 characters pasted into agy on Windows is stored with one
  NUL character in it (both versions; `rewind.py`'s `steps_of` drops it). Check
  that the Chat shows and finds such a prompt.
- [ ] The status line's JSON has carried `quota` and, since 1.6.5,
  `model.quota_bucket` (the tightest bucket). `antigravity_line` could record
  them, so an open Antigravity tab needs no `agy usage` run for its limit
  figures. Waited: both are absent without a login, so the shape has not been
  seen (`statusline.py rate` prints a payload's keys).
- [ ] `agent_history`'s Antigravity roots lack `media_cas/` (new in 1.6.0): if a
  conversation's images live there, an export leaves them out. Waited: the
  folder stayed empty in every offline round; fill it once with a real picture
  turn and look.

### Ollama: left open by the 0.40.26 verification round

- [ ] The context question before a local agent tab (`useOllamaContextGate`) knows
  only a model that is already loaded. 0.40.26's `serving_context_length` tells the
  next load's window on a server with a set default, whoever started it: carry it in
  `list_ollama_models_detailed` and ask before the first load too.
- [ ] 🖐️ A Pi tab on a local model, first one in a project, Ollama 0.40.26 or later:
  it installs Ollama's plugin, opens and answers; a second tab opens without the wait.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows

### OpenCode: left open by the 2.7.0 verification round

- [x] On Windows the Chat's Enter could miss the prompt (2.6.7 and 2.7.0): `/new`
  stayed unsent, a prompt went out without its picture. `session_host::console_input`
  now sends four keys for `openCodeBoxReset()`'s 98 and holds the submit key 0.8 s
  behind a paste, 1.5 s behind a picture (36 of 36 sends,
  `scripts/verify-cli/opencode/submit_gap.py`).
- [ ] 🖐️ In an OpenCode tab started after the update, from the Chat and from the
  phone: a prompt, a prompt with a picture (first thing in the tab), Clear, and a
  prompt queued mid-answer. Each goes out once, the picture with it.
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
- [ ] 2.7.0 dropped the `webfetch` tool: a web fetch is now `fetch()` in an
  `execute` call, which the Chat shows as a shell step named "execute". Show the
  fetched URL as a web step (`opencode_store.rs`, `workSteps.ts`).
- [ ] 2.7.0's message dialog has `Revert (keep files)`. The Chat's edit goes back
  through `/fork`, which leaves files alone but starts a new session; check
  whether the revert keeps the session instead.

### Turn state from each CLI's own hooks — `docs/done/agent_tab_resume_plan.md` (follow-up run)

- [x] Built 2026-11-16: Claude's failure and elicitation events, Codex's
  `PermissionRequest`, and the turn record for Vibe, Copilot, OpenCode,
  Antigravity and Muse. Probed offline against the real binaries (Claude
  2.1.325, Codex 0.169.0, Vibe 3.1.2, Copilot 1.0.112, OpenCode 2.2.7 / 2.3.0,
  Antigravity 1.5.2–1.5.9, Muse 1.3.0 / 1.4.15); not live. OpenCode 1.x was
  not run.
- [ ] 🖐️ Manual test — Claude: make a turn fail on the API (sign out, or hit a rate limit). The
  tab's working mark ends as finished, not stuck on working.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Claude: approve a Bash call that then exits non-zero. The decision mark
  ends and the tab shows working, then finished.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Claude: an MCP tool that asks a question (elicitation). The decision mark
  lights as the dialog opens, not 6 s later; answering returns the tab to working.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Codex: after the update Codex shows "Hooks need review" once; pick Trust
  all, or use the app's Trust action. An approval prompt then lights decision at
  once; approving returns working; declining clears the mark.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Vibe: the working mark comes on at the prompt, decision on an approval,
  finished at the turn's end. `/clear`, a new prompt, restart: the tab resumes
  the new session. A `vibe -p` run from Vibe's bash tool leaves the tab's chat
  alone after a restart.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Copilot: a prompt shows working, then finished. A file edit shows decision
  while the approval dialog is open, working once answered; an `ask_user`
  question shows decision too. `copilot -p hi` run from the agent's shell
  changes neither the tab's marks nor the chat it resumes. After `/new` and a
  prompt the marks keep working.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — OpenCode (2.x, and 1.x where installed): a prompt shows working, then
  finished. A shell command needing permission shows decision until answered; a
  question form shows decision. `opencode run hi` from the agent's shell
  changes neither the tab's marks nor the session it restores.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Antigravity: a prompt shows working, then finished. A command waiting for
  approval lights decision (read off the screen). Esc mid-turn shows
  interrupted. In a project tab, asked how to send a file to the phone, it
  names `tabtivity-send`.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Muse: a prompt shows working, then finished (its "Double checking"
  spinner may still run). Esc mid-turn shows interrupted. `/exit` clears the
  marks. In a project tab, asked how to send a file, it names `tabtivity-send`.
  `/clear`, then Undo before another prompt: the tab reopens the cleared
  session. On Windows there is no Muse hook: the marks come from the screen.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Codex usage-limit stop: in a Codex tab that hits its usage limit
  ("You've hit your usage limit"), the working mark turns to finished within a
  few seconds (no `Stop` hook fires; `agent_turn::settle_codex_turn` reads the
  rollout). A prompt scheduled for after the reset is then typed in at its time,
  not recorded as missed — with the window open, and with only the phone
  sidecar running.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

### Models on a connected machine (plan step 1h) — `docs/remote_runtime_chat_plan.md`

- [ ] 🖐️ Manual test — Add a runtime on a connected machine: on a machine running vLLM
  bound to 127.0.0.1:8000, Models view · Add runtime… · Where: A connected
  machine. Pick the machine (a not-connected Machines entry shows Connect…;
  a not-connected project host opens its connect dialog), vLLM (port 8000),
  Add. It asks once, naming the machine, port 8000 and this computer's private
  socket; after Connect the runtime's tab opens with "Connected · on <machine>
  · port 8000" and its models. No Start, Install, Update, Download or Delete
  shows. On Windows the machine mode says this computer cannot reach a model on
  another machine yet.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — status line of a runtime on a connected machine: disconnect the
  machine (the line reads "<machine> is not connected" with Connect…), Connect
  it (the line moves to "Not connected to the server" with Connect tunnel),
  Connect tunnel (no second question this session), then Disconnect. With the
  server started by another account the line names that account and Use this
  account's server connects to it. With `VLLM_API_KEY` set the line asks for a
  key; the key field saves it and never shows it again (Remove key drops it).
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — + menu on a runtime on a connected machine: after the runtime
  has listed once, the + menu shows "<runtime> · <machine>" with its models,
  without connecting anything as the menu opens. Pick a model, then an agent:
  the menu closes, the first-forward question is asked once if not yet
  answered, the tunnel opens and the tab starts on that model. Restart the
  app: the restored tab does not open the tunnel by itself. No such group in a
  Local models only project, nor in a popout.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Find models on <machine>: with a connected machine that no
  saved runtime names, the + menu shows "Find models on <machine>" (more than
  three machines: one row that opens Add runtime…). Click it: it asks once,
  then shows the models (pick a model and an agent: the tab starts at once),
  or the key field, or "Account <name> runs the server…" with Use this
  account's server, or "Nothing answers on port 8000" with a door to Add a
  server on another port….
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Machines menu model connection: a Machines entry a saved
  runtime names shows a lamp "Model connection on/off" with Connect or
  Disconnect (a password field appears if the login needs one). With the
  entry's auto-connect on, the app connects it once at launch, silently, and
  once more after a VPN or the network comes back; with auto-connect off, or
  the entry tagged HPC, nothing is connected and nothing is shown.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

### Agent tabs on the machine's model server (part 2 step 2c, U19–U26) — `docs/remote_runtime_chat_plan_part2.md`

- [ ] 🖐️ Manual test — agent tab on the machine's own model server (part 2 step 2c):
  in a remote project whose host is the machine a saved vLLM runtime is on,
  open the + menu, pick a model of "<runtime> models · <machine>": the
  fly-out lists "OpenCode / Claude Code / Codex on <machine>" first, then
  "<agent> on this computer". Pick "OpenCode on <machine>": the tab opens at
  once, with no forward question and no tunnel (the Ports list stays empty),
  runs on the host and answers from the model. Its hover says "<model> on
  <machine>". Repeat with Claude Code (answer its folder-trust question once)
  and Codex. Chat shows the conversation, the model chip and recent prompts
  fill in. Restart the app: the tab comes back in its conversation. On
  Windows no "on <machine>" row shows.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — Open with on the machine: in the same project, Models view ·
  the runtime's tab · Open with on a model lists "<agent> on <machine>" first
  and every agent after it (one not installed here greyed with its reason);
  the host pick closes the Models view and adds the tab without asking.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — the + menu's runtime groups (U19, U20): a runtime's group
  reads "<name> models" ("<name> models · <machine>" for one on another
  machine); an agent not installed on this computer is not in a model's
  fly-out (one blocked for another reason stays, greyed with its reason);
  with none left the one row opens the runtime's tab in the Models view. The
  Find dialog's agent buttons leave out the ones not installed too.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — a click on a stopped tab (U26): with a tab on a model of a
  runtime on another machine (opened through the tunnel) stopped by the idle
  sweep and the tunnel closed (Disconnect in the runtime's tab), click the tab:
  the first-forward question is asked if not yet answered this session, the
  tunnel opens and the tab resumes. Let auto-continue or a schedule wake such
  a tab instead: it opens no tunnel and asks nothing.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — a Claude timer outlives the idle sweep: set Settings →
  Stop agent tabs unused for to 30 minutes, ask a Claude tab to remind
  you with its own timer (CronCreate or ScheduleWakeup) later than that, and
  switch to another tab. The tab stays running (no pause mark) past the limit
  and the timer fires. After it has fired, the tab may be stopped again.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — a Vibe `/loop` outlives the idle sweep: with Stop agent
  tabs unused for at 30 minutes, start a `/loop` in a Vibe tab with an interval
  longer than that and switch to another tab. The tab stays running (no pause
  mark) past the limit and the loop fires.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Manual test — header Models dropdown, runtime on another machine
  (`.hostBlock`): with its tunnel down the runtime's block reads "Not
  connected" (or why: the machine is not connected, another account listens)
  beside Manage <name>…, and opening the dropdown opens no forward.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

### oMLX on a Mac — `docs/context/local_runtimes.md` (oMLX)

- [x] Built 2026-12-12 (uncommitted) from oMLX's source, not measured:
  `local_runtime/omlx.rs`, its saved key, the kind in Add runtime… on a Mac.
- [ ] Measure a running oMLX on a Mac and replace the synthetic bodies in
  `native_tests.rs` `omlx_tests` with recorded fixtures.
- [ ] macOS: a key read while the login keychain is locked may raise the unlock
  dialog from a passive listing (`remote_credentials::get_os` checks the lock
  first on Linux only; connected-machine keys share it). Check on a Mac.
- [ ] Run the [managed setup diagnostic](../docs/context/local_runtimes.md#managed-omlx)
  on Apple Silicon. The experimental step 2 installer, process controls and
  model store still need a Mac result. Qualify tools, context and memory
  before recommending a model or continuing the [default plan](../docs/omlx_macos_plan.md).
- [ ] 🖐️ Manual test — managed oMLX (Apple Silicon, macOS 15, 26 or 27): with
  Settings → Experimental → Other local runtimes on, Models → Local models →
  Managed oMLX. Install oMLX, Cancel, Install again: each phase shows, and the
  card ends on Not running. Download the test model with a bar, Start: Running
  within a minute; Install, Download and Delete are off until Stop. Quit while
  it runs, and once during a download: neither `python3` nor `curl` is left.
  An external oMLX and Ollama behave as before.
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] Managed oMLX: a way to remove the installed program (almost 2 GB).
- [ ] 🖐️ Manual test — oMLX: with oMLX running and a model in it, Models view →
  Add runtime… → Kind: oMLX suggests `http://127.0.0.1:8000`; Add. The tab says
  the server asks for an API key. Save a sub key from oMLX's security settings:
  the status turns to Running with oMLX's version, and its chat models list
  (no embedding models). Load moves a model to Running, Unload back. Open
  with … → Claude Code and OpenCode answer a message. Remove key: the tab asks
  for a key again. There is no Start, Install, Download or Delete.
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

### Local-model speed test — `docs/context/local_runtimes.md` (Speed test)

- [x] Built 2026-12-08 (uncommitted): `services::model_speed`,
  `test_local_model_speed` / `local_model_speeds`, Test speed + chip on Ollama
  cards and runtime rows, speed in the "+" menu's Local Model group.
- [ ] 🖐️ Manual test — Models view → Ollama: on a running model's card press
  Test speed. It reads Testing…, every other Test speed is disabled, and after
  a few seconds a chip like `42 t/s` appears beside the model's facts; hover
  shows generation and prompt t/s, first token and when it ran. A cloud model's
  card has no Test speed. Open the "+" menu: the Local Model group reads
  `Local Model · <model> · 42 t/s`, and the Model: ▾ fly-out shows the rate at
  the tested model's row end. Restart Tabtivity: the chip and the menu rate are
  still there. On a llama-server runtime tab, Test speed on a model row gives a
  chip whose hover has a prompt rate; on LM Studio or Lemonade the hover says
  the app timed it.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on Windows
  - [ ] ❌ Doesn't work on Windows
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS

- [ ] Muse 1.5: generated images and videos land in the project (images in the project, videos in `generated_videos/`). Surface them in the Chat card and the phone as files to open. Waited: needs a signed-in real run to see the session records for a generated image; the offline echo provider makes none (round 2026-12-18, outside the app).
- [ ] Muse 1.5.1: `--reasoning-effort` now yields to a tier saved in the CLI's own `settings.json`. Check live that the effort Tabtivity passes (`agent_defaults.rs`) still wins over a saved tier, or that the picker shows the saved one. Waited: needs a real tab.
- [ ] 🖐️ Manual test — Muse 1.5.5: in a project that never ran Muse, schedule or hand a prompt into a new Muse tab. No "Colors for your terminal's background" panel appears and the prompt runs; `/onboarding` still shows the welcome.
  - [ ] ✅ Works on Linux (X11)
  - [ ] ❌ Doesn't work on Linux (X11)
  - [ ] ✅ Works on Linux (Wayland)
  - [ ] ❌ Doesn't work on Linux (Wayland)
  - [ ] ✅ Works on macOS
  - [ ] ❌ Doesn't work on macOS
- [ ] Muse 1.5.5 on Windows: the app writes no Muse settings there (no hook), so a new scope's first tab shows the welcome panel and takes the first prompt typed into it. Waited: the settings path and the panel were not seen on Windows.
- [ ] Muse 1.5.5: its session protocol (`muse attach --stdio`, `muse serve`, `muse schema`) could give the Chat view, the turn state and approvals as events instead of the store and screen readers. Waited: a feature of its own, and approvals need a signed-in run.
- [ ] Copilot 1.0.129: `/add-dir <dir> --save` keeps folder access per repository (`/list-dirs`, `/remove-dir`). Show the saved folders of a Copilot tab in its Chat card, and check that the fence's mounts (`agent_fence`) match what Copilot saved. Waited: the saved list's file is not known (the TUI probes need tmux, which the Windows round lacked); read it from a real 1.0.129 tab's `COPILOT_HOME` first.
- [ ] Copilot 1.0.129: project `.copilot/skills/` and `.copilot/mcp-config.json` now load in trusted workspaces. They sit in the project folder, so they are attacker-controlled: check that the tab's trust dialog is the only gate and that the box-link/skills feature does not write there. Waited: needs a real tab.
- [ ] Copilot 1.0.129: `copilot sessions list [--json]` and a resume command that carries the active permissions could replace the session picker's store scan (`CopilotSessionPicker`). Waited: output shape unseen (needs a run in a trusted folder; the Windows round had no tmux).
- [ ] Copilot 1.0.129: `user.message` gains `actorLogin` and `tool.execution_complete` gains `sandboxEnforcement`. Not read yet; `actorLogin` could label who typed in a shared session on the Chat card. Waited: no user-visible need until shared sessions are supported.
- [ ] Codex 0.179.0: a command retried outside the sandbox now asks for its own approval (the app-server keeps the `itemId` and gives the retry an `approvalId`). The decision lamp reads the title repaint and the numbered rows (`prompt.ts`, `activity.ts`) and the hook's `PermissionRequest`; neither reads an approval id, so there is nothing to change in the readers. Check live that a second dialog for the same command still lights the lamp and the Chat card again after the first was answered. Waited: no frame of the retry dialog (no tmux on the Windows round).
  - [ ] 🖐️ Manual: force a sandboxed command to fail, accept its retry outside the sandbox, answer both dialogs.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] 🖐️ Codex asks by default (`settings.codexAutoReview`) — from 0.180.0 a missing `approvals_reviewer` means automatic review, so each agent home that names no reviewer gets `user` (decided 2026-12-24). In a signed-in Codex tab with the Manage CLIs switch never used, `/permissions` shows **Ask for approval** as current; with the switch on, a new tab shows **Approve for me**; off again, a new tab asks.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [x] Codex on Windows was blocked in every new project: the `elevated` sandbox's per-home UAC setup was declined or unseen, and each command failed with error 1223. Such a home now gets `features.prefer_mxc` (`agent_global::default_codex_windows_sandbox`).
  - [x] 🤖 Automated test — `codex_prefers_mxc_where_the_elevated_sandbox_was_never_set_up`
  - [ ] 🖐️ Manual test — Windows, a project where Codex never ran: open a Codex tab and ask it to run `git status`. No administrator prompt appears and the command runs
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
- [ ] Codex 0.180.0: each TUI launch writes a diagnostic log at `$CODEX_HOME/log/tui/<uuid>.N.log` (rotating per launch). In the app that is every agent home; nothing reads it and nothing prunes old launches' files. Check upstream's retention after a few weeks of use, and prune with the agent home's other leftovers if it grows.
- [ ] Codex 0.179.0: `codex exec --subagents` / `--no-subagents` set the subagent tools for a new local thread (kept on resume and fork; `features.multi_agent_v2` outranks them). Tabby's pin still uses `features.multi_agent=false` (`assistant.rs`, verified unchanged on 0.179.0), so nothing is replaced. A per-tab "subagents on/off" switch in Manage CLIs could pass the flag. Waited: `exec`-only flag (the TUI's launch takes no such flag in `--help`), and Tabtivity injects no tool-set choice outside the assistant scope (AGENTS.md).
- [ ] Codex 0.179.0: the TUI's `/model` slash-menu row now shows the selected model. The two-step `/model` sheet reader (`readModelPicker`) reads the sheet, not the menu, so it is untouched. The menu row could feed the Chat card's model chip without opening the sheet. Waited: no frame of the menu (no tmux on the Windows round); `screens.sh` on Linux first.
- [ ] Codex 0.179.0: the TUI now warns once per launch about `-c` overrides it deprecates ("`-c/--config is deprecated for approvals_reviewer, model_reasoning_effort, web_search. Save defaults in config.toml.`", a second entry behind the footer's `⚠ N warnings · f2 to view`; `features.*`, `model_provider`, `oss_provider`, `developer_instructions`, `mcp_servers.*`, `tui.*` and `projects.*` are not, probe `tmp/verify-cli/codex/extra/cdep-warning/`). Tabtivity passes two of them: `model_reasoning_effort` (`agent_defaults.rs` for a configured effort default, `local_drivers.rs` `non_thinking_args` for local-model tabs) and Tabby's `web_search="live"` (`assistant.rs` `codex_pinned_args`; the dedicated flag is `--search`). Nothing breaks (the readers already take `⚠ 2 warnings`, `StatusLineCodex.test.ts`) but every such tab opens with a warning count, and the help calls `-c` "Deprecated", so a later release may drop the keys. Fix by writing the effort into the scope's agent-home `config.toml` at spawn (as `place_codex_runtime` does for the provider block) or a `-p <profile>` file, and `--search` for Tabby after a stub turn shows `web_search` still offered. Waited: both change how a per-tab effort is set (a saved effort would also hold for a user's later `/model` change), and no release has removed the keys yet.
- [ ] Vibe 3.2.7: a Vibe tab has no Chat-card transcript reader (`CHAT_AGENTS` lists `vibe`, `agent_transcript.rs`/`agentReader.ts` read nothing). The unified store (`logs/session/unified/<id>/journal/*.jsonl`, `meta.json`, `listing-summary.json`) is identical on 3.2.4 and 3.2.7 and `post_llm` hands `response_text`, `usage` and `finish_reason`, so a reader and a token-usage record are possible. Waited: the journal's event shapes are unprobed (the Windows round had no tmux for a tool-call turn), and `/usage` (3.2.5: plan usage, reset date) has no non-interactive form to read.
- [ ] Vibe 3.2.6: queued prompts now run one turn each (before, merged). Tabtivity has no Vibe-specific queue workaround to remove (no code in `src/` or `src-tauri/` batches prompts for it), but the Chat card's "queued" and the phone's send assume the lamp goes busy once per send: check live that two quick phone sends give two `pre_agent`/`post_agent` pairs. 3.2.7: a prompt that starts with `/` or `!` opens command or shell mode and keeps the text, so a phone send of such text to a Vibe tab runs a command; verify it matches what the other CLIs do before sending slash text unescaped.
- [ ] Vibe local-model tools-off: still no setting stops Vibe sending its own tools (3.2.7: `enabled_tools = ["__no_tools__"]`, `["nonexistent"]` and `disabled_tools = ["*"]` all still offer `search_tool_functions`, `run_typescript`, `wait`, `read_file`, `write_file`, `edit`, `bash`, `skill`; `--enabled-tools` is headless-only). So `prepare_local_agent_blocking` keeps refusing a model without Ollama's `tools` capability; `scripts/verify-cli/vibe/headless.py` (`VERIFY_VIBE_NOTOOLS`, `VERIFY_VIBE_ARGS`) tries another switch each round (3.2.8, 2026-12-22, and 3.2.9, 2026-12-24: unchanged).
- [ ] Vibe 3.2.8: a plan account's usage-limit notices are read by `limitHandoff.ts` (hand-off dialog, auto-continue) from `vibe-rs` strings and the changelog, never seen on screen. With a Mistral plan that has run out: check the line the dialog quotes and the reset time auto-continue arms for, and how the goal card (`Weekly Vibe limit reached`) sits on screen.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] Vibe 3.2.8: when a Mistral sign-in has expired it offers an in-app re-login on startup or resume, and `/login` is new. A restored tab may open on that offer and take its first prompt into it. Check with an expired login what the screen shows, whether the decision lamp and the phone's sign-in reader see it, and that `/login` run in a fenced tab leaves `oidc_tokens.json` shared through `agent_auth`. Waited: needs a real login.
- [ ] Vibe 3.2.9: a device-code sign-in (`vibe --setup` option, or `d` on the browser waiting screen) suits the phone better than copying the link: check with a real account what its screen shows and whether `signIn.ts` reads the page and code from it. Waited: offered only for Mistral's own provider, needs a login to see.
- [ ] Vibe 3.2.8: the experimental shared app server (`experimental_shared_app_server`, also a remote rollout) was not active even when asked for (`scripts/verify-cli/vibe/shared.py`). Once it is, one server would serve a scope's tabs and may outlive them: re-run the probe, and if it fails set `VIBE_EXPERIMENTAL_SHARED_APP_SERVER=0` beside `VIBE_ENABLE_UPDATE_CHECKS` (`agent_install::autoupdate_off`).
- [ ] Verify-CLI replay noise (found in the Claude 2.1.356 round): `parsers/frames.probe.ts` reports every frame that only differs in the `VERIFY_OUT` path, a session id, the stub's port or a login token as differing (37 of 257), so each round re-proves them by hand. Mask those there as `round.py`'s `masked` does; add `sedcheck.py`, `pscheck.py`, `rewind.py` and `esc_picker.py` to `round.py` too (`rewind.py` needs more than 9 minutes per version in one run: split its cases into groups). Waited: the harness was shared with a second round running at the same time.
- [ ] Claude 2.1.353: `--strict-mcp-config` now means "only built-in MCP servers and those from `--mcp-config`" (2.1.352: only `--mcp-config`). Tabby's Claude launch (`assistant.rs` `launch_line`, `--tools WebSearch --strict-mcp-config`; local form `--tools "" --strict-mcp-config`) leans on it to keep every other MCP tool out, and `--tools` does not name MCP tools. Offline, with the stub and no login, both versions load only `WebSearch` and the lane (`scripts/verify-cli/claude/mcpset.py`: `init.json` of the `assistant`, `bare` and `local` cases is the same on 2.1.352 and 2.1.353), but a built-in server that needs a claude.ai login (the Claude Platform plugin, 2.1.349) cannot show there. Check with a subscription login's HOME: run `mcpset.py` and look for an `mcp__*` tool beside the lane; if one appears, add `--disallowedTools` for it (or `--allowedTools` the lane and help only) in `launch_line` and a test next to `cloud_claude_is_pinned_to_search_and_the_lane`.
- [ ] Package caches of installers and agent homes (2026-12-28, `docs/storage_cleanup_plan.md` phases 1 and 2): unit tested only, never run against a real install.
  - [ ] 🖐️ Manual test — install or update an npm CLI and Vibe in Manage CLIs: both still start afterwards, and the install folder's `.npm/_cacache` and `.cache/uv` are gone
  - [ ] 🖐️ Manual test — a project whose agent home holds over 2 GB in `.npm`: leave the app open for six minutes, restart it, the cache is gone, and its chats resume; with the switch off, nothing goes
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
- [ ] Disk use, second part (2026-12-28, `docs/storage_cleanup_plan.md` section C): unit tested only.
  - [ ] 🖐️ Manual test — after an update to a new release was installed and started, `updates/` in the app's data folder is empty; with an AppImage the `.old` beside it is gone after two minutes
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — turn Mobile off: `mobile-control/bin` is gone; turn it on again: the phone connects without pairing anew
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — a project with a Dockerfile: turn its container off, switch projects, the image is gone from `docker images`; turn it on, it builds again
  - [ ] 🖐️ Manual test — Settings → Voice: remove the speech model and the natural voice, then install both again; while dictating, removing is refused
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] 🖐️ Manual test — Delete project… with "Delete for good now": a local project, a remote one with a local copy (the host's files stay) and a VM project
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS
  - [ ] First push to `main` after this: package-linux, package-server and package-macos print "stripped …" where they should, the app's signature check passes, the installed app starts, and the `symbols-*` artifacts are not in the release.
