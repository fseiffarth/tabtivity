# OpenCode local Chat — one work block per turn

Status (2026-12-09): implemented on develop, never live. Step 0 probed the stored
parts of this machine's own and the verify-cli OpenCode 2.x stores (no new probe
script); the shapes are fixtured in `opencode_store` tests. Departures: the turns
stay flat and the block is grouped at render time (`workSteps.workBlocks`), so
links, search and read-aloud still see each answer; one shared
`mobile-web/src/components/WorkBlockCard.tsx` replaces the planned
`ReaderWorkBlock.tsx` + phone copy; the `+ N earlier calls` row has no Show (the
read no longer holds them); the turn's thinking-only stretches keep the old
Thinking line.

Design canvas (private): https://claude.ai/artifact/5g8xeo49Ey5db4ZjoxDosQ
(desktop at work, interactive · desktop done/folded · phone).

## Why

A local-model OpenCode tab's Chat (`docs/context/agent_reader.md`, "Local-model
steps" and "Local-model thinking") currently draws each unbroken run of tool
calls as one muted `<details>` line, `N tool calls · <newest>`. Every
`thinking` entry or in-between answer ends the run, so one turn becomes a stack
of `Thinking ▸ / 3 tool calls ▸ / Thinking ▸ …`. The opened list is a flat
`tool subject` (raw tool names such as `glob`, `todowrite`), with no icon, no
per-row running state and no result. Nothing in it can be clicked. A run is cut
to its newest 40 calls (`MAX_STEPS_RUN`) and the dropped ones leave no trace.
`step_entry` (`opencode_store.rs`) keeps only the tool name, one subject,
`running` and `error`.

## Fixed decisions (user, 2026-12-09)

1. **Grouping: one work block per turn.** Everything between a prompt and that
   turn's final answer goes into one card, in order: thinking, tool calls and
   in-between answer text. Its header sums it up: `Working|Worked <time> · N
   calls · K files edited +a −d · F failed`. While folded, the header also
   names the live call. The final answer stays an ordinary bubble below the
   card.
2. **Rows: summary plus expandable detail.**
   - Each row has an icon for its kind (read, search, shell, edit, web, to-do,
     thinking, running) and a readable verb (`Read`, `Searched`, `Ran`,
     `Edited`, `Edit failed`, `Editing…`).
   - After the verb comes the subject, then result meta on the right: `+a −d`,
     match count, `exit N · 3.2s`, line range.
   - Back-to-back calls of the same kind fold into one row (`Read 3 files`).
   - `▸` opens the row's detail: the shell command and an output tail, the
     error text, search matches, or the files of a folded group.
   - Past the cap, a `+ N earlier calls` row (with Show) replaces the silent
     drop.
3. **Navigation: all four.**
   - A path opens the file in **Data**; an edit's `Diff ↗` opens **Diffs** at
     that file.
   - **Expand all / Collapse all** on the block header.
   - The dock's working chip opens the block and scrolls to the live row.
   - j/k/Enter/Esc work inside a focused block, never as a global handler.
4. **Fold state.** The block is open while its turn works and folds when the
   answer lands. A block the user opened or closed by hand keeps that choice
   (per turn key, in memory).
5. **Phone: full parity via `shell_mask`.** The phone gets the same block,
   detail included. Shell commands and output tails go through
   `shell_mask::mask_command`, paths through `mask_path`, URLs through
   `mask_url`, the way `mask_shell_commands` / `mask_waiting_tools` already do
   in `mobile_control/host.rs`. **This widens the AGENTS.md
   `mobile_control` exception** (today only command lines cross masked) to
   cover tool output and error text. Update that invariant line in the same
   change.

## Steps

0. **Probe the real part shapes.** Use OpenCode 2.4.x with a local model and
   `scripts/verify-cli/opencode/` (add a `tool_parts.py`). Record a stored
   `bash`, `read`, `grep`/`glob`, `edit`, `write`, `webfetch`, `todowrite` and
   a failed call, then save them as fixtures. Read `state.output`, the
   `metadata` keys (exit code, diff/filediff counts, match count), `time.start`
   and `time.end`, and `error`. Do not guess the field names. The existing
   fixtures show `metadata.diff`, `content[]` and `error.message` shapes.
1. **Backend, `opencode_store::step_entry`.** Add optional fields to
   `TranscriptEntry` for step entries: `ms` (duration), `added`/`removed`,
   `matches`, `exit`, `detail` (output tail or error text, capped, for
   example 20 lines / 2 KB), and `command` (the shell's own command line).
   Keep `text` as it is (the subject). Replace the silent cap in
   `keep_last_steps` with a `dropped` count on the first kept step. Only the
   `thinking` read carries steps, so the handoff, next-prompt and export paths
   stay untouched. Add tests in `opencode_store` tests from step 0's fixtures.
2. **Phone API masking, `mobile_control/host.rs`.** Add a `mask_steps` beside
   `mask_shell_commands`:
   - `command` and `detail` go through `mask_command`, then get phone caps.
   - A path subject goes through `mask_path`, a URL through `mask_url`.
   - `headless::transcript` gets the same treatment.

   Add tests mirroring the existing mask tests: a host path cut to its leaf,
   a token hidden.
3. **Turn model, `mobile-web/src/terminal/transcriptTurns.ts`.** Replace
   `stepRun` with a `work` turn. It gathers every `step`, `thinking` and
   in-between `answer` after a prompt up to the turn's last answer; the last
   answer is the one followed by the next prompt or the end while the agent
   is idle. The turn key is the first entry's, so the block never moves.
   - Each item carries the existing `TurnStep` plus the new fields.
   - The derived summary (time, calls, files edited with +/−, failed) is
     computed here, so both surfaces share it.
   - Same-kind folding and the verb/icon kind table go in a new
     `mobile-web/src/terminal/workSteps.ts`, which both surfaces use.

   Tests: grouping across thinking, the final-answer cut, folding, the summary
   and the dropped count.
4. **Desktop.** Add `src/components/terminal/ReaderWorkBlock.tsx`, which
   replaces the `step` and `thinking` branches in `TerminalReaderView.tsx`:
   - header, timeline, detail, Expand all
   - roving focus with j/k/Enter/Esc on the block's own `onKeyDown`
   - path → `onShowFiles` (Data), `Diff ↗` → the Diffs panel at that file
   - fold state: open while `workingStep` belongs to it, then the user's
     choice per key

   The working chip (`terminal-reader-working-step`) becomes a button that
   opens the block and scrolls to the live row. Its CSS goes in
   `subwindows.css`: a static shadow only, and the spinner stops under
   `[data-software-paint]`.
5. **Phone.** Make the same block in `mobile-web/src/screens/Terminal.tsx`
   (`transcript-steps` → a `WorkBlock` component), with 44 px rows, detail by
   tap and no keyboard. A path opens the phone's project file view where
   "Project files on the phone" is on.
6. **i18n.** Add the verbs, summary, Expand/Collapse all, `+ N earlier calls`
   and failed/exit words to `en.ts` and the other dictionaries. Retire
   `terminal.reader.steps`.
7. **Untested register.** Add `terminal.reader.workBlock` and
   `mobile.transcript.workBlock` rows in `src/lib/untested.ts`, and put the
   pills on the block headers. Drop the old `terminal.reader.steps` /
   `mobile.transcript.steps` pills.
8. **Docs.** Rewrite the "Local-model steps" paragraph in
   `docs/context/agent_reader.md`, update the AGENTS.md `mobile_control` line
   (decision 5), and add one-line file-map rows for `ReaderWorkBlock.tsx` and
   `workSteps.ts`.

## Verification

- `scripts/gates.sh` (npm build/test, cargo test, clippy, lint, brand-check).
- Live, on a local-model OpenCode tab:
  1. Send a prompt that reads, greps, edits and runs a failing test. The block
     stays open and the live row spins; the chip jumps to it.
  2. When the turn ends, the block folds; its header shows the time, calls,
     +/− and the failure.
  3. Expand all, then j/k/Enter: the detail shows the shell output. A path
     opens Data; `Diff ↗` opens Diffs at that file.
  4. Open the same tab on the phone. A shell detail with a host path outside
     the project shows only its leaf, and a token shows as `•••`.
