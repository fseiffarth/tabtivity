# `/resume` in the Chat modes

Two agents, 2026-12-09: A owns the desktop Reader's Chat and the backend, B
the phone's Chat. Each edits only its own section (small hunks).

## Backend contract

- `agent_tab_chats` / `agent_tab_resume_chat`: **unchanged** (arguments and
  result shapes as before). No new command.
- New pure module `shared/resumeCommand.ts` (no Tauri import, safe for the
  phone bundle): `resumeCommandOf(agent, line)` says whether a composer line
  is the CLI's resume command for `agent` (the tab's `cmd`: `claude`, `codex`,
  `opencode`, `agy`, `copilot`, `muse`, `cursor-agent`) and returns its
  argument (`""` for a bare one); `matchChats(chats, query)` picks the
  earlier chats a `/resume <query>` names (exact id, then a unique id prefix
  of 8+ characters, then every word in the first/last prompt — the Resume
  menu's filter). B may import both; A will not reshape them.

## Desktop + backend (agent A)

### Gaps found

1. **Typed `/resume` in the Chat composer goes to the CLI** (confirmed). Its
   picker (Claude, Codex, Cursor, Copilot, OpenCode's `/sessions`) draws only
   in the terminal, and a relaunching CLI's in-CLI pick reaches the Reader
   only at the next prompt. → fixed: intercepted.
2. **Chat after an in-CLI resume** (Terminal view): Claude (`SessionStart`
   source `resume`), Codex (`SessionStart`, or `codex_bind` off the rollout)
   and Copilot (`sessionStart`) move the tab's record at once — but the
   Reader's watch was only on the old chat's file, so a Chat on show (the
   side panel) followed only at the 15 s backstop. → fixed: the record is
   watched too (A8). OpenCode (plugin
   `chat.message`), Antigravity (`PreInvocation`), Muse and Cursor (their
   per-prompt hooks) follow from the first prompt in the resumed chat; until
   then the Chat shows the chat the tab was in. No hook of theirs fires on a
   resume, so nothing earlier is readable without screen-scraping the picker.
   → left; the Chat's own `/resume` (gap 1) bypasses it by writing the record
   before the relaunch.
3. **CLIs outside the Resume menu.** Vibe, Gemini, Qwen: no Chat view at all
   (`READER_AGENTS`), so no Chat to integrate with. Local-model Claude /
   OpenCode tabs: their stores live in the scope's local-model home, while the
   listing and every `chat_file`/`is_folder_chat` check read the cloud home;
   a `localModel` flag would have to be threaded through listing, the chat
   read (`agent_transcript`, `agent_changes`) and the resume check. Remote-host
   tabs (`HOST_READER_AGENTS`): the store is on the host; a resume would need
   a host-side record write and a host-side id check. → left, proposals below.
4. **The Chat after a resume** (confirmed): a resume that did not come from
   the read-only view (a row's Resume, Ctrl+Enter, or now `/resume <name>`)
   left the Reader on its old read until the 15 s backstop or the next write,
   watching the old chat's file. → fixed: a resume resets the Chat and
   re-reads it at once and again shortly after (Claude's record moves only
   when its `SessionStart` hook has run).

### Fixed decisions

- A1. Only for tabs `chatsOffered` (the seven CLIs, local tabs with a launch
  id, not a Tabby chat). Anything else sends `/resume` to the CLI as before.
- A2. The commands taken over: `/resume` for all seven; `/sessions` for
  OpenCode too (its TUI's sessions list, from its docs, not probed). Only the
  line's head counts; a unique `/resu` prefix completes first, as for every
  command.
- A3. Bare `/resume`: opens the Resume menu (the strip's, focused, filter
  empty) and empties the composer. Nothing reaches the CLI. Without the
  strip's menu mounted (the Reader is pinned on): an inline note.
- A4. `/resume <words>`: one match (`matchChats` over up to 4 pages) → resumed
  through `agent_tab_resume_chat` (same rules as the menu: refused while the
  agent works, never the tab's own chat); several → the menu opens filtered by
  the words; none → an inline note naming the words. An id-shaped argument not
  found in those pages is still tried by id (the backend checks it is the
  folder's). Never a silent send.
- A5. The `/` menu offers `/resume` with its own description ("Pick an earlier
  chat of this folder") for every chats tab, also where the CLI's catalog has
  no `/resume` (OpenCode, Copilot, Antigravity, Muse). The shared catalog in
  `slashCommands.ts` is not changed.
- A6. Every resume (menu, footer, `/resume`) bumps a per-pane counter in
  `useReaderChatsStore`; the Reader resets its read on it and re-reads at
  1.5 s, 4 s and 10 s.
- A7. No new command, no result-shape change; the id check stays
  `agent_chats::is_folder_chat` → `chat_file`.
- A8. Claude, Codex and Copilot: the Reader's watch on the tab's own chat
  also takes the tab's live-session record (`<uid>` in `live_sessions/` and
  the project's slice, exact name; `agent_transcript::record_targets`), so a
  record moved by a resume — in-CLI or typed by the Resume menu — re-reads
  at once.
- Untested ids: `terminal.reader.slashResume`.

### Proposals (not done)

- Local-model Claude tabs in the menu: list from the local-model home's slug
  folder only (`claude_transcript_roots` minus the cloud root) behind a
  `localModel` argument on `agent_tab_chats` / `agent_tab_resume_chat` and the
  `chat` reads; `/resume <id>` is then typed as for Claude.
- Remote-host Claude tabs: `/resume <id>` typed is safe once the id is checked
  against the host copy (`remote_transcript`); listing needs a host-side scan.

## Phone (agent B)

### Gaps found

1. **A `/resume` typed in the phone's Chat goes to the CLI** (confirmed:
   `useComposer.submitText` sends every slash line as keys). The CLI's picker
   draws only on the terminal, the phone's Chat cannot work it, and a
   relaunching CLI's in-CLI pick reaches the Chat only at the next prompt
   (A's gap 2). → fixed: intercepted for the seven CLIs, as on the desktop.
2. **No way to list or resume a folder's earlier chats from the phone** (no
   bridge kind, no route). → fixed: `tab_chats` / `resume_chat`.
3. **The Chat after a resume** would keep the old chat's turns and the
   bubbles still pending in it until the record moved. → fixed: reset and
   re-read; reads still answering the old chat's version are held back.
4. **The `/` menu**: `/resume` is listed only for Claude, Codex and Cursor,
   as "Resume an earlier conversation". → fixed: every chats CLI, with the
   description A uses.
5. **No window** (headless sidecar): the listing and the id check are the
   window's (`chatsOffered`, the pane's folder), and a relaunch per CLI
   (`--session`, `--conversation`, `resume <id>`, `--session-id`) is not what
   `headless::apply_undo_plan`'s relaunch arm rebuilds. → left:
   `503 desktop_unavailable`, the sheet says so.

### Fixed decisions

- B1. Two bridge kinds, both `phoneTabs`/`mobileScope`-gated like
  `tab_worktrees`: `tab_chats { offset }` (a read) and `resume_chat { chat |
  query }` (a mutation, queue `tabs`, refused while the agent works or waits
  on a question: `tab_busy`). Routes `GET /api/v1/tabs/{id}/chats?offset=`
  and `POST /api/v1/tabs/{id}/resume-chat`, mutation-guarded and AI-switch
  gated for the resume. No new Tauri command.
- B2. Chat ids never cross: each row carries an opaque id
  (`mobile_opaque_id`, new domain `chat`, over the tab's launch id and the
  chat id, so a token names one chat of one tab). The window keeps the
  tokens it minted (bounded) and, on a miss, re-reads up to four pages. The
  sidecar drops any row whose id is not token-shaped. Paths never cross.
- B3. Bare `/resume` (and OpenCode's `/sessions`, `resumeCommandOf`) opens a
  phone sheet (`OptionSheet`): the folder's chats newest first, first prompt
  with the last and the time under it, a filter (`chatHasWords`), Show older
  chats (paged), the tab's own chat marked and not pickable. A tap resumes.
- B4. `/resume <words>`: the window resolves the words with A's
  `findResumeTarget` (id, unique id prefix, words; four pages): one → resumed
  at once; several or none → the sheet opens filtered by the words (none:
  with the note A's menu gives). Never sent to the CLI.
- B5. As A1: host (`on_host`), local-model, cloud and Tabby tabs are not
  intercepted (the phone knows these from the catalog) and `/resume` goes to
  the CLI as before. A tab the window still refuses (a remote project's
  host-located tab, no launch id yet: `remote_tab`/`chats_unsupported`) or
  no window: the sheet says why and offers "Send `/resume` to <CLI>
  instead" — the only way the line then reaches the CLI, by the reader's tap.
- B6. After a resume: pending bubbles, the clear mark and Undo dropped, the
  transcript emptied and re-read at once and at 2/5/10 s; a read whose
  version is still the old chat's is not shown for 12 s.
- B7. Untested id: `mobile.resume.title` (the sheet's subtitle). The `/`
  menu's row uses A's wording (`terminal.chats.slashRow`), and the sheet A's
  `slashCurrent`/`slashNoMatch` and the Resume menu's strings.
- B8. No read-only preview on the phone: the transcript route takes no
  `chat` and a picked chat's first/last prompt are on its row.

### Requests to A

- None blocking. `findResumeTarget` and `resumeAgentChat` are called as they
  are; the bridge passes `tab.cwd || scope.cwd` as the folder.
- Done (lead, 2026-12-09): `withResumeRow` lives in
  `shared/resumeCommand.ts`; `lib/agents/agentChats.ts` and
  `mobile-web/src/terminal/resumeChats.ts` re-export it, no copy left.
