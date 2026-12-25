# Threat recheck — the code of 2026-12-17 to 2026-12-22

> **Status (2026-12-22):** REFERENCE (evidence for gaps 184–188). Nothing is
> fixed. A source review with synthetic checks; nothing was run live: no app
> window, no browser, no phone, no Mac.

## Result and scope

**Five new gaps: one medium and four low. No fixes implemented. No commit in
the range closes an earlier gap.** One reviewer (the main session) read the
range against `docs/threat_model.md`. There was no second reviewer and no
second pass, so every finding stands on one reading plus the check named with
it.

This is not a claim that no further bug exists: section "Coverage limits"
lists what was not read.

- Baseline `307dbca31` (cutoff of the 2026-12-17 recheck). Cutoff
  `9899bd44a`, `develop`. 336 non-merge commits, 953 changed files, 557 of
  them not tests. A large part only moves tests into sibling files.
- Line numbers are those of the cutoff and will drift.
- The checkout held another session's uncommitted work (editing a sent chat
  message). It is outside the range; files it touches were read from the
  cutoff commit.
- Scripts and copies: the ignored `tmp/threat_recheck_2026_12_22/`.

| Gap | Severity | Finding | Evidence strength |
|---|---|---|---|
| 184 | Low | An HTML file opened as a page on the phone can send what it learns out, also "without network", and shows under the phone host's address. With network allowed, every `https:` host is allowed, not only those the sheet names | policy and sheet read; not run in a browser |
| 185 | Low | The scan that names those hosts is quadratic: one tap on a hostile `.html` freezes the phone app | the real patterns timed in node |
| 186 | **Medium** | "Show full output" in the desktop Chat reads the agent's transcript from its start with no size limit and no file-type check. A transcript with a huge hole fills the computer's memory on one click | the read loop run on sparse files up to 1 GiB |
| 187 | Low | The Diffs view's new "did the command name this file" test is quadratic; the Chat runs it by itself. 182's class, a third and worse case | the committed function timed |
| 188 | Low | Three deck parsers of project files are quadratic or allocate slides × pages, on the window's own thread. 155's class | the committed functions timed |

## Findings

### 184 — an HTML page on the phone can send data out, and looks like the phone app's own address (low)

- **You do:** tap an `.html` file in the phone's outbox or project files, then
  Open in browser.
- **Attacker:** whoever wrote the file: an agent, or the project's author.
- **Evidence:**
  - `mobile_control/host.rs:8141` `PAGE_CSP` ("without network") has
    `default-src 'none'` and `connect-src 'none'`, but the sandbox allows
    scripts and popups. No directive in it limits navigation: script can set
    `location` or open a popup to an outside address with data in the URL.
  - `host.rs:8144` `PAGE_CSP_NET` allows `https:` as a whole for scripts,
    images, media and `connect-src`. `HtmlOpenSheet.tsx` lists the hosts
    `outsideHosts` found in the text, so the approval reads narrower than it
    is. An address built in script is not found either.
  - The page is served from the phone host's origin, so the address bar shows
    the address the user trusts for the app.
- **Impact:** the page can imitate the app's PIN or sign-in prompt and send
  out what is typed.
- **Limits:** the sandbox gives an opaque origin: no session cookie, no
  readable API answer, and changing routes refuse `Origin: null`. The ticket
  opens that one file, for 5 minutes, and a page cannot turn its `page=1`
  ticket into `page=net` (the target must match exactly).
- **Proposed correction:** put only the approved hosts into the policy, and
  say on the sheet that a page can still open addresses. Serving pages from
  an address of their own would remove the imitation.

### 185 — naming a page's outside hosts freezes the phone app (low; 155's class)

- **You do:** tap Open in browser on a hostile `.html`.
- **Evidence:** `mobile-web/src/htmlPage.ts:24–29`, called by `outsideHosts`
  (`:48`) on up to 1 MiB of text (`INLINE_LIMIT`), or 8 MiB after "whole".
  Timed in node with the committed patterns:

  | Input | 64 KiB | 128 KiB | 256 KiB |
  |---|---|---|---|
  | `<a<a<a…` (`TAG`) | 0.77 s | 3.1 s | 12.5 s |
  | `<script>` repeated (`SCRIPT_BLOCK`) | 0.07 s | 0.26 s | 1.0 s |
  | `url(` and spaces (`CSS_OR_IMPORT`) | 2.3 s | 9.2 s | 36.8 s |

- **Impact:** the phone app stops until the browser kills it. Nothing is lost
  on the computer.
- **Proposed correction:** a linear scan, or a cap on the scanned text with
  "could not be checked" above it.

### 186 — "Show full output" loads an agent's transcript with no limit (medium)

- **You do:** click "Show full output" under a cut tool result in the desktop
  Chat of a Claude or Codex tab.
- **Attacker:** the fenced agent of that tab. Its transcript lies in its own
  home, which it may write.
- **Evidence:**
  - `agent_transcript/steps.rs:543` `step_output` opens the file with a plain
    `File::open` (`:548`) and reads it from the start with `lines()`, which
    holds a whole line in memory. No cap on the file or on a line.
  - The conversation on screen comes from the last 6 MiB only. A file that is
    a huge hole, one line break and then valid records therefore shows a
    normal chat with a normal "Show full output" button; nothing has to be
    swapped at the right moment.
  - The hole costs no disk space, and the fence sets no file-size limit
    (`RLIMIT_FSIZE` is not used).
  - The loop run on such files: 64 MiB, 256 MiB and 1 GiB of hole (4 KiB on
    disk each) gave a peak of 65, 258 and 1,026 MiB of memory, the last in
    0.4 s.
  - Gap 29's fix made every such read go through `home_io::open_regular`;
    this one does not. A link at the name is followed, and a FIFO there holds
    one background thread for good per click.
- **Impact:** a hole larger than the computer's memory ends the app, or the
  whole session, and every tab in it. A followed link shows the user text
  from a file the agent chose, only lines that parse as a record of that
  call; the agent gets nothing back.
- **Limits:** one click is needed. The phone never gets the call id
  (`mask_steps` drops it).
- **Not run:** in the app. What the system does when memory runs out was not
  tried.
- **Proposed correction:** `open_regular`; read back from the end within a
  fixed budget; skip a line over a cap instead of holding it. The remote copy
  goes through the same function.

### 187 — the Diffs view's file-name test is quadratic (low; 182's class)

- **You do:** open the Chat of a Claude tab. It checks by itself whether the
  Diffs tab has anything to show.
- **Attacker:** that tab's agent, through its transcript.
- **Evidence:**
  - `agent_changes.rs:617` `names_file` walks back to the start of the word
    for every place the file's name occurs in the command. For the command
    `ba.ba.ba…` and a file named `a` each walk covers everything before it:
    16, 32, 64 and 128 KiB took 0.04, 0.12, 0.50 and 2.0 s in the committed
    function. The read takes up to 6 MiB, and nothing caps the command. By
    that growth 1 MiB is about two minutes and 6 MiB over an hour
    (calculated, not run), once per changed file listed.
  - `claude_command_of` (`:596`) searches every earlier line for each shell
    result: 16,000 small results (1.6 MiB) took 0.97 s.
  - Older than the range, found while reading: `google_chat.rs:396–426` looks
    a Gemini message up by scanning all messages, on a file of up to 64 MiB
    (a node port: 40,000 messages in 547 KiB, 1.9 s).
- **Impact:** one processor core stays busy per open view, and switching away
  and back starts another. The window itself does not stop. The Diffs tab of
  that chat never fills.
- **Proposed correction:** cap the command at a few KiB before the test, find
  the word's start once, and index calls and messages by id.

### 188 — three deck parsers stop the window on hostile project files (low; 155's class)

- **You do:** open a deck, open a slide's TeX, or import the notes from the
  `.tex`. The deck presenter experiment must be on.
- **Attacker:** whoever wrote the project's `.tex`, deck file and PDF.
- **Evidence** (committed functions in node; all run on the window's thread):
  - `beamerNotes.ts:119` `latexToPlain`: `\item[` repeated inside one
    `\note{…}` took 0.5, 1.5 and 6.0 s at 64, 128 and 256 KiB. The file may
    be 8 MiB.
  - `slideTex.ts:33` `lineAt` counts lines from the top for every frame:
    512 KiB of empty frames took 5.0 s.
  - `sidecar.ts:1098` `alignLines` allocates four tables of slides × pages
    when a deck is matched to a changed PDF: 4,000 × 4,000 took 0.8 s and
    about 370 MiB. Neither count is capped, so larger files run the window
    out of memory. This one needs only the deck to be opened.
- **Proposed correction:** character-class patterns that cannot cross the
  next `\item[`; a line index built once; a cap on the table, with matching
  by order above it.

## Suspected and refuted

- **A container tab's helper running outside the container:** the container
  is forced from `projects.json`, the helper binding refuses a container
  spawn, and the helper is given up on after 120 s. It does not work there; it
  does not escape.
- **An agent posing as the user to reset the message round limit or end the
  user's Stop:** the terminal's automatic replies are filtered before typing
  is noted.
- **Faking the new "Auto mode can't check actions" card** (177's class): the
  committed reader was fed an answer holding the screen's exact words above
  the input box, with and without a "Press enter to…" line. No card. The box
  hides it.
- **The shell history's Python and heredoc patterns:** quadratic, but a
  command is capped at 8,000 characters before it gets there.
- **A box import writing outside its new folder:** the folder is created by
  the call and checked empty; the extractor creates files only, never through
  a link.

## Earlier gaps

- **175, 176, 178–183:** open and unchanged. The functions behind 178, 181,
  182 and the file drag of 160 are identical at both ends of the range; the
  files behind 175, 176, 138 and 183 are untouched apart from the version
  number.
- **177, 140:** unchanged. One new screen is read as a question (Claude's
  auto-mode check); see "Suspected and refuted".
- **29:** one read outside its fix: 186.
- **182:** wider: 187.
- **155:** wider: 185 and 188.
- **121:** its "packaging counts a skipped test job as passed" still holds.
  Packages are now built on `main` pushes only.
- Not re-read this time: 58, 70, 79, 112, 141, 142, 158, 159, 167–174.

## Threat-model claims found false or stale

- **Row 29:** "Now every one goes through `home_io::open_regular`" (186).
- **"Tab messages":** "never … a container … tab" is no longer true on Linux.
  A container tab has a route of its own, and messages now survive a restart.
  The row did not know claims, the changed-files read, the board and helpers.
- **"Calendar, to-do, help docs, deck assets":** a deck now also plays video.
- **"Export / import":** a set can now carry a box.
- **`cargo audit` line, RUSTSEC-2023-0071:** an imported RSA private key does
  reach the leaky decryption. The code's own notes used to say it could not;
  the range corrects them and the import now warns.
- New rows: 3D model files, HTML pages on the phone, the phone's Board and
  deck clicker, helper subagents, a container tab's route to tab messages,
  deleting saved agent sessions.

## Hardening notes (not gaps)

- **Helpers:** with "start without asking" on, an agent can start tabs on
  other CLIs, so other providers and other costs, with no card (4 per tab,
  6 per project, 8 requests an hour).
- **Container route:** the container tabs of one project can read each
  other's token. The plan accepts this.
- **Decks from the phone:** `deck::save` has a short window between its last
  check and the write.
- **Deck videos:** a clip is read whole into memory, for the playing clip and
  its neighbours, and decoded by the system's media libraries, as in the
  media viewer.
- **Deleting saved sessions:** only the pane refuses while a tab of that CLI
  is open; the command (`disk_usage_clear_agent_sessions`) does not check.
- **Stale text:** the comment in `TabMessagesHost.tsx` says six wakes an hour
  and the code allows 12; `docs/tab_coordination_plan.md` §8 calls the
  container's socket mount read-write and it is read-only.

## Open questions

- Does a phone browser let a sandboxed page navigate itself to another site
  with no prompt? 184 assumes it does, as the standards say.
- What does the desktop do when 186 fills the memory: does only the app go, or
  the session with it?

## Coverage limits

- **Read in full or as full diffs:** the tab messages lane with helpers,
  claims and the container socket; the phone's Board, deck and HTML routes;
  the box section of project sets; saved-session sizes and deletion; the new
  tool-step readers; `agent_changes.rs`; the lane skills; the presenter
  windows; `beamerNotes.ts`, `slideTex.ts`; `ci-cd.yml`, `ci-skip.sh`.
- **Read in part:** 3D models (limits, header checks, worker, and the 3MF
  reader's limits only), `google_chat.rs`, `cursor_session.rs`,
  `muse_session.rs`, `sidecar.ts`, `deckAssets.ts`, `selectPrompt.ts` (the
  change only), `shellTrace.ts`, `tabs_mcp/store.rs`.
- **Not read:** the body of `threemf.ts`, `stage.ts`, `loaders.ts`,
  `rebuild.ts`; `DeckView.tsx`, `DeckPresenter.tsx`, `DeckStage.tsx` and the
  other deck components; `ImageAnnotator.tsx`; the Reader's file groups;
  `MobileBridgeHost.tsx`, `terminalMirror.ts`, `screenCache.ts`; most phone
  screens; `agent_versions.rs`; `size-budget.mjs`; `scripts/verify-cli/**`.
- The `three` 0.187.0 dependency was noted, not audited.

## Fixed afterwards (2026-12-22)

Three subagents wrote the fixes, the main session read each diff and combined
them: 175, 176 (Mac ssh folder and the relay's socket), 182, 186, 187 (agent
transcripts), 128, 133, 138 and most of 129 (TeX sources, file watcher,
Markdown). The rows in `threat_model.md` say what each fix does and what it
leaves. None was run live and none on a Mac or Windows.

- Row 133 overstated its effect: `watch_dir` already ran off the main thread.
- `copilot_changes` was quadratic like 187 and is fixed with it.
- The new Rust tests of 128 and 133 were not run against the old code.
- Row 175 needs a green macOS CI run before a release: if macOS refuses the
  `file-link` rule, no fenced agent starts there. Then drop that one line; the
  macOS test shows whether `file-write*` alone refuses `ln`.
