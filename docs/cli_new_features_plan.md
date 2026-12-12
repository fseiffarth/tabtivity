# Using what the 2026-12-11 CLI releases added — plan

Status: built 2026-12-12, one implementer per feature and one review over the
whole range. Never run in a live window.

The CLI round of 2026-12-11 (`docs/third_party_update_checklist.md`) found new
figures and flags the app does not use yet. This plan says what to build with
them. The facts below were probed offline on 2026-12-12 with the binaries under
`tmp/verify-cli/<cli>/bin-<version>/` in the main checkout.

| # | Feature | CLI, oldest version |
|---|---|---|
| F1 | Context left and the model per turn for Claude | Claude 2.1.345 |
| F2 | Sign in to Antigravity from the phone, and a real signed-in check | agy 1.5.28 |
| F3 | Antigravity's status-line JSON: context, approval, title | agy 1.5.29 |
| F4 | Antigravity's quota in the usage views | agy 1.5.29 |
| F5 | A Vibe tab pins its own session from the first launch | Vibe 3.2.3 |
| F6 | The Codex warm-up says "not signed in" at once | Codex 0.176.0 |

## Fixed decisions

The reviewer does not undo these.

1. **An older or unknown CLI version keeps today's behaviour.** Gate on the
   version store (`agent_registry::host_agent_version_says`, a predicate in
   `agent_versions` beside `claude_takes_name_flag`). Never pass a new flag on a
   guess. A container or a remote host is not the host's version: no new flag.
2. **What the screen shows wins.** A figure from a hook or a record only fills a
   gap the CLI's own line leaves (`status?.context ?? usage.contextLeft`).
3. **A missing figure is omitted, never drawn as zero.**
4. **Records under `live_sessions/` are agent-writable.** Read them through the
   bounded guarded readers (`home_io::read_record*`), validate every field
   (length, charset, range), and only ever display them. No path or command
   comes from one.
5. **The user's own CLI settings win.** A key the user set is left alone.
6. No mode flag is injected, no new network endpoint, no new setting unless a
   feature below names one.
7. F3 does not show quota: F4 owns it.
8. The signed-in output of `agy usage --json` could not be seen. F4 parses it
   tolerantly and says in the checklist that it is unverified.

## F1 — Claude: context left and the model per turn

**Probed.** Since 2.1.345's range the tool, permission, `Stop`, `StopFailure`,
`SubagentStop` and `Interrupt` payloads carry, next to each other and before
`hook_event_name`:
`"model":"claude-sonnet-5-5","context_window":{"context_window_size":1000000}`.
The **size only**: no used tokens. The used tokens are already read from the
transcript (`agent_transcript::PromptCache::context_tokens`).

**Build.**
- Hook script (`services::agent_session`, POSIX and PowerShell bodies): read the
  two fields with **one** pattern that needs them adjacent. A lone
  greedy `"model"` match would take the `model` inside an `Agent` call's
  `tool_input`. Write `<size> <model>` to `<uid>.window` after the script's own
  nested-CLI guard, Claude tabs only, and not for a payload with an `agent_id`
  (a subagent's, which may run another model). Write only when it changed.
- `agent_transcript`: for Claude, `context_left` = the share of that window the
  newest main-conversation answer leaves free. No record, no answer yet, or a
  compaction newer than the newest answer: omit it. A local-model tab's window
  is whatever its record says; a size of 0 is no record.
- Both surfaces already fall back to `usage.contextLeft`. Draw the figure as a
  small meter beside the text on the desktop facts row
  (`TerminalReaderFacts.tsx`) and the phone's (`Terminal.tsx`), reusing the
  effort gauge/limit-bar styles. No new colour meaning beyond the existing
  "high" style.
- Model per turn: the transcript's answers name their model. Put a quiet chip
  on a turn's final answer **only when its model differs from the previous
  turn's** (a `/model` switch, a fallback), on both surfaces. Check first how the
  existing `/model` divider is drawn (`claude_model_switch_label`) and do not
  say the same switch twice.
- The hook's model shows on the model chip only where the screen and transcript
  name none (a first turn still running).

**Tests.** Script tests for both bodies (an `Agent` call with its own `model`;
a subagent payload; an older payload without the fields; a nested CLI), the
percentage, the compaction case, both surfaces. `scripts/verify-cli/claude/sedcheck.py`
must still find no mismatch; add the new field to it.

## F2 — Antigravity: sign in from the phone, and a signed-in check

**Probed.** `agy login --status` prints `Error: not signed in; …` and exits 1
signed out; the help says 0 when signed in. `agy login --no-browser` prints
`Open this URL in a browser to sign in with Google:`, the URL on one line, then
`Paste the authorization code (or full callback URL) and press Enter:`, and exits
with `Error: login cancelled: …` on an empty answer. 1.5.27 has no `login`.

**Build.**
- `src/lib/agents/signInLaunch.ts`: `agy` → `login --no-browser`, `exits: true`,
  only for a host `agy` ≥ 1.5.28; else the plain launch as today. Every caller
  (phone `signIn.ts`, `NewTabSheet`, the desktop sign-in tab) must agree on which
  of the two it is, so pass the decision along instead of guessing it twice.
  `launch_prep.rs` (~2189) recognises login argv: check `agy login` passes.
- `mobile-web/src/terminal/signIn.ts` reads this output (wrapped at 42 and 80
  columns) as the `code` flow. Either the code or the pasted callback URL is
  typed into the session. The in-session sign-in menu keeps working.
- Signed-in check: for a stored Antigravity login run `agy login --status`
  through `into_probe_fence`, with a timeout, cached like the usage read. Exit 0 =
  signed in, 1 = not, anything else = unknown, which keeps today's file-based
  answer. Never run it when the store holds no login. It refines `signed_in`
  for Antigravity in Manage CLIs and the CLIs overview, so an expired login
  reads "Signed out", and it runs again when an agy sign-in tab ends.
- Put it in the table the source-scan test
  `usage_version_warmup_models_and_doctor_spawns_use_the_probe_fence` checks.

**Tests.** Reader frames at both widths from the real output with a made-up URL
and client id, version gate both ways, exit-code mapping, no spawn without a
login. A probe `scripts/verify-cli/antigravity/login.py` prints both outputs.

## F3 — Antigravity: the status-line JSON

**Probed** (1.5.29, stub). `settings.json` `"statusLine": {"type":"command",
"command":…, "stack_with_default": true}` runs the command with JSON on stdin at
each redraw. With `stack_with_default` and a command that prints **nothing**, the
footer and every row are exactly as without it. Keys seen: `conversation_id`,
`conversation_title`, `model {id, display_name, effort}`, `context_window
{context_window_size, used_percentage, remaining_percentage}`, `agent_state`
(`authenticating`, `initializing`, `working`, `idle`), `version`. From the
changelog and the binary: `tool_confirmation_pending` (true for a child's
approval too), `subagents[]`, `quota`.

**Build.**
- `services::antigravity_session`: a second script beside the hook's, in
  `<state_dir>/hooks/` (read-only in the fence), POSIX and PowerShell, printing
  nothing and always exiting 0. Register it in the scope home's
  `.gemini/antigravity-cli/settings.json` at spawn when the file has no
  `statusLine` of the user's. Replace only our own entry. A file that is not
  plain JSON is left untouched. Merge through the guarded helpers, as the hook
  registration does; a second spawn changes nothing.
- The script records only for a tab (`TAB_UID`) and only for that tab's own
  conversation, by the hook script's rule. It writes `<uid>.agyline`: the context
  left, the model and effort, and the title. Write by rename, only on a change.
- **Approval.** `tool_confirmation_pending: true` writes the turn word
  `decision`; when it clears, a record still reading `decision` goes back to
  `working`, or to `done` if `agent_state` is `idle`. It never overwrites
  `done` or `idle` written by the hook. Probe an approval with the stub
  (`steps.py`) and record which events arrive in which order before relying on it.
- Context left goes into the existing `TranscriptUsage.context_left`, so both
  facts rows show it with no new UI. F1 draws the meter.
- The title feeds the automatic tab name the way another CLI's own title does
  (`lib/agents/autoTabName.ts`; `docs/context/agent_sessions.md`). It is model
  output: one line, bounded, control and bidi characters removed. It never
  replaces a name the user gave.
- Cost: count the runs in one streaming turn; if it is more than about two a
  second, keep the script to one `sed` and no second process.

**Tests.** Registration (no entry, ours, the user's, broken file), the script's
record and turn words for each state, a foreign conversation, a hostile title.
The frames of `usage.py`/`steps.py` read the same with the script registered.

## F4 — Antigravity: quota in the usage views

**Probed.** `agy usage --json` exits 1 signed out with `Error: Please sign in to
view account usage. …`. Signed in: not seen. Field names in the binary and the
changelog: buckets with `display_name`, `remaining_fraction`, `remaining_amount`
(both omitted when unknown), `reset_time`, possibly under `groups`, plus a tier.

**Build.**
- `src-core/src/services/agent_usage.rs`: a third recipe, `antigravity` →
  `usage --json`, refused as `no_usage_readout` below 1.5.29. Run it only when a
  login is stored. A signed-out answer is a fixed code, never the raw text.
- Turn the JSON into the panel text `shared/usageReport.ts` already reads (as
  `codex_panel` does): `<bucket>: N% used · resets <time>`. Walk the document for
  bucket-shaped objects instead of assuming one layout; cap how many. A bucket
  without `remaining_fraction` becomes a note ("no figure"), never 0 % or 100 %.
  Nothing recognised: the `unparsed` path.
- Show it where Claude's panel shows: the CLIs overview (`cli_overview`,
  `agent_overview`), the phone's status sheet. `agent_overview` today fills only
  Claude: make that a list, still read only when signed in, both reads at once.
- The warm-up's reset mode treats an agent with a usage readout as chainable.
  Antigravity has no warm-up recipe; make sure it is not offered one now.
- Fix the "Tabtivity reads neither" line of the checklist.

**Tests.** Flat and grouped buckets, a missing fraction, garbage, an oversized
answer, signed out, the version gate, no spawn without a login. The test
`usage_recipes_do_not_start_a_model_turn` covers the new recipe.

## F5 — Vibe: a tab pins its own session at once

**Probed.** 3.2.3 `--session-id <UUID>`: "Start the new session under this ID …
Refused when a saved session already has it" (`session/start failed: [conflict]
Session already exists`). The hook then records that id.
`scripts/verify-cli/vibe/resume.py` has the case.

**Today.** `resolve_vibe_session_impl` resumes the hook's record; with none the
tab keeps the folder-wide `--continue`, so a tab closed before its first prompt
comes back in another tab's conversation.

**Build.** In `resolve_vibe_session_impl`, local tabs on a host Vibe ≥ 3.2.3:

1. A live record whose session exists → `--resume <id>` (unchanged).
2. Else the tab's own uid is a saved session → `--resume <uid>`.
3. Else the tab was pinned by us, or this is its first launch (plain args) →
   `--session-id <uid>`, and a host-only note `<uid>.vibe` that says so (as
   Antigravity's launch note does).
4. Else (an old tab restored on `--continue`, no note) → unchanged.

Probe first what a tab closed **before its first prompt** leaves on disk, so that
2 and 3 never meet the refusal. Args with anything else in them (`--remote
<task>`, a user's flags) are left alone. Applies to a local-model Vibe home too
(`VIBE_HOME`). Check the sites that know Vibe's resume: `agent_resume_pinned`,
`agentTabStop.ts`, `agent_privacy.rs` (~565, argv allow-list), the fence's
`note_vibe_home`, a duplicated tab (its own uid, never the source's), a
moved/relocated tab, and Continue/Resume menus.

**Tests.** Each of the four rows, the version gate, a non-UUID key, extra args,
two tabs of one folder. Extend `resume.py` with the closed-before-prompt case.

## F6 — Codex warm-up: "not signed in" at once

**Probed.** Signed out, `codex exec --skip-git-repo-check Test` on 0.177.1
prints ``Error: Not logged in. Run `codex login` or set CODEX_API_KEY.`` and exits
1 after 0.3 s. 0.175.0 retried for 15 s and ended on a 401.

**Today.** `agent_warmup` sends all output to null and reports only "started".

**Build.**
- `commands::agents::agent_warmup`: for a CLI in a small table of signed-out
  messages (Codex only), pipe stderr, keep draining it for the whole run (a full
  pipe would stall the CLI) with only a bounded tail kept, and wait up to 3 s for
  an early exit. Non-zero exit and the message → `Err` with a fixed
  `signed_out` wording. Still running → "started", as today. Nothing from stderr
  leaves the function or is logged.
- `lib/agents/agentCronRun.ts`: a `signed_out` outcome.
  `stores/agentCronReset.ts` (or the cron's sibling state) remembers it per agent;
  the agent's row in `AgentCronSection.tsx` says "Not signed in" with a Sign in
  button that opens the CLI's existing sign-in tab. A later successful start, or a
  stored login, clears it.
- Reset mode: a signed-out agent is not sent again every 30 min; look again once
  it is signed in. A fixed time still tries.

**Tests.** The message match against both versions' real stderr, a run that stays
alive, a chatty stderr, the row, the clearing, reset mode's step.

## Every implementer

- Start: `git reset --hard cli-features` in the worktree you are given (it starts
  at `origin/main`, the wrong base). Then `cp -al` the main checkout's
  `node_modules` into the worktree; never symlink it. If that is refused, `npm ci`.
- Read `AGENTS.md` and grep the file maps for the files you touch. Verify
  this plan's claims about the code before building on them.
- Work only on your feature. Commit on your worktree's branch, in one to
  three commits with normal messages and the attribution trailer. Never commit to
  `develop`, never push, never touch the main checkout's files.
- Probes: the binaries stay where they are (read only); output under
  `tmp/verify-cli/` or your scratchpad. Unset `TABTIVITY_TAB_UID` and
  `ELDRUN_TAB_UID`. Never use or copy the user's real logins, never make a paid
  turn, never run the app.
- Done includes: tests, i18n in all five dictionaries (keys beside their
  siblings, not at the file's end), an `UntestedTag` row in
  `src/lib/untested.ts` with its pill, the `docs/help/` paragraph, the
  `docs/context/` line, changed file-map rows, and the checklist entry of the
  CLI ("read by nothing yet" becomes what reads it).
- Run `scripts/gates-job.sh start` once after the last edit, then
  `scripts/gates-job.sh wait <dir>` until it ends (exit 3 = still running).
- Report: commit shas, what you built, where you left the plan and why, what the
  probes showed, gate result with test counts, and what is unverified.

## Organisation

Mostly separate subsystems, so parallel worktrees and one review at the end.

| Wave | Features | Why together |
|---|---|---|
| 1 | F1, F4, F5 | no shared files beyond docs and dictionaries |
| 2 | F2, F3, F6 | start as wave-1 agents finish; F2 and F4 share `cli_overview` |

- Six Sonnet implementers, at most three building at once.
- The main session merges each branch onto `cli-features`, in the order F5, F1,
  F4, F6, F2, F3, resolving dictionary and file-map conflicts.
- One separate Opus reviewer then reads the whole range against this plan
  and `AGENTS.md`. It fixes confirmed bugs only, each with a regression test,
  and lists design objections for the user instead of acting on them.
- It lands on `develop` once the review is done (user, 2026-12-12).

## Live checks for the user

1. Claude: the context meter moves after each answer; switch `/model` mid-chat and
   the next answer names the new model.
2. Antigravity: sign in from the phone's ＋ sheet; paste the code.
3. Antigravity: trigger an approval; the tab shows a question, then working.
4. `agy usage --json` signed in: its output (account names removed) settles F4
   (the envelope was seen from a stub; a real account's bucket names were not).
5. Vibe: open two tabs, close one before typing, restart; each is its own chat.
6. Codex signed out: the warm-up row says so; Sign in opens the sign-in tab.
