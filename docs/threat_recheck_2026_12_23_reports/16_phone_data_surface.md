# 16 Phone sidecar: data surface and masking — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`. `mc/` = `src-tauri/src/services/mobile_control/`, `bridge` =
`src/components/mobile/MobileBridgeHost.tsx`. Everything is from reading the
code; nothing was run live.

Result: 0 high, 0 medium, 4 low. No raw project id, tmux target or environment
value was found in any response type. Host paths and secrets cross only through
the masker's limits (F16-1), the login account through one field (F16-2), and
free text that is not masked by design (prompts, answers, usage panel text).

## Coverage

**Read whole (non-test code):** `BRIEF.md`; `docs/context/mobile_access.md`,
`mobile_sidecar.md`; in `mc/`: `shell_mask.rs` and its tests, `host/board.rs`,
`host/decks.rs`, `host/markup_objects.rs`, `files.rs`, `files_zip.rs`,
`outbox.rs`, `inbox.rs`, `uploads.rs`, `serve.rs`, `drop_sweep.rs`,
`named_files.rs`, `project_docs.rs`, `deadline.rs`, `chat_uncommitted.rs`,
`chat_changes.rs`, `diverged.rs`, `git_overview.rs`, `deck.rs`, `remarks.rs`,
`sign_in.rs`, `vpn.rs`, `alarms.rs`, `assistant.rs`, `local_models.rs`,
`scheduler.rs`, `host_files.rs`, `host_live.rs`, `protocol.rs`, `headless.rs`,
`markup.rs`, `markup_pdf.rs`; also `services/desktop_images.rs`,
`services/agent/agent_artifacts.rs`, `src/lib/mobileChats.ts`,
`mobileDiverged.ts`, `mobileGitDots.ts`, `mobileAlertDetail.ts`,
`mobileAgentTurns.ts`, `mobileSubagents.ts`.

**In part:** `mc/host.rs` (100 to about 10,700, all routes; not 1–99 beyond the
imports), `pty_bridge.rs` (to 1530), `discovery.rs` (296–960, 1105–1360,
1720–2290, 2375–2718), `push.rs` (1–640), `files_windows.rs` (1–400), `bridge`
(420–3745 except 1900–2030 and 2960–3040), `src/lib/mobileLocalModels.ts`
(most), `src/lib/mobileVpn.ts` (to 200), `agent_transcript.rs` (60–560),
`agent_transcript/steps.rs` (caps only), `commands/agents.rs` (2095–2420),
`cli_overview.rs` (240–305), `services/markup_rounds.rs` (types and
`outside_counted` only).

**Not read:** `mc/headless_board.rs` beyond its function list, `mc/limits.rs`,
`mc/host/server_bridge*` (server daemon lane), `mc/host/mcp_sweep.rs`,
`services/markups.rs`, `src/lib/localRuntimeChoices.ts`, `localChoiceRows.ts`.
Reason: outside the phone data path or another reviewer's area; not checked, so
no claim is made about them.

**Synthetic checks** (ports of the Rust code, not the Rust code itself):
- `work/16/mask_cost.mjs`: step count and time of `closing_quote` under
  `scan_paths`.
- `work/16/mask_secrets.py`: 22 command lines through the masker's secret pass.

## Inventory: what reaches the phone

| Response | Fields worth naming | Crosses as |
|---|---|---|
| Projects, tabs, boxes, machines, hosts | ids | keyed opaque ids (`discovery.rs` 1134–1165). Raw id, path, tmux name and session id stay in `Resolved*`, which is never serialized |
| same | labels, tags, machine label | plain text; the machine label falls back to this computer's host name (documented) |
| Archived and closed tabs | label, kind | CLI name, not the command; filtered by the shells and files switches (`host.rs` 1698–1743) |
| Transcript | prompts, answers, reasoning, questions | plain, unmasked by design: may contain any path or secret the agent wrote |
| Transcript | `shells`, `shells_run`, `waiting_tools`, `step` | masked (`host.rs` 5932, 5987, 6013); `cwd`, `running_cwds`, `context_card`, `full` removed (6101 ff., 6028) |
| Files, search, Diffs, named files, docs | token, name, relative place, size | sealed token bound to the project; paths project-relative |
| `uncommitted`, markup undo | relative file names, counts | plain; not behind `project_files` (F16-3) |
| Diverged | relative path, token, diff | sealed under its own binding; diff cut at 256 KiB |
| Outbox, inbox, desktop pictures | names, times, sizes | names; picture id is an unkeyed path hash (hardening 7) |
| Launch options | models, hosts, worktrees, cloud, `sign_in[]` | opaque ids and labels; **`sign_in[].account` is the login account** (F16-2) |
| Agent status | usage, `raw` panel text | path-naming lines replaced; e-mail addresses not removed (hardening 8) |
| CLI overview | plans, usage | account dropped (`cli_overview.rs` 293 ff.) |
| VPN | name, state | keyed id; the config path stays in the sidecar |
| Mail, calendar, to-do, alerts | text, addresses, attachment names | plain, behind section switches; ids opaque |
| Board, decks, markups | texts, notes, asks, file names | plain or project-relative; board commands masked |
| Push | title, body | encrypted; with details off only opaque ids |
| Errors | `code` | fixed words. `DesktopResponse::Error.message`, which can hold exception text, is dropped by every arm |

**What a stolen, unlocked phone gives.** By design: every enabled project's
agents and their conversations, shells when `shell_tabs` is on, project files
when `project_files` is on, mail reading (on when unset), calendar and to-do.
It does not give raw credentials, but an agent's shell escape or a permission
answer runs commands (gap 67, open), which the "no shells" switch does not stop.

**Phone input that becomes an action.** Create, reopen and restore name an
installed agent, never a command; arguments are rebuilt from the registry
(`headless.rs`). VPN connect and local-model load name an item from the
desktop's own list. A markup source refuses control characters and backticks.
Prompt text goes only to `send-keys`/`paste-buffer` of an agent pane. I found no
route that builds a shell command line from phone text. The Terminal socket types
raw input by design: into agent panes always, into shells with `shell_tabs` on.

## New findings

### F16-1 The masker shows secrets in several common command shapes — severity: low — tier 3 — confidence: confirmed (port of the regexes) — platforms: all
- **What happens:** an agent runs a command that carries a password in one of
  the shapes below. The phone's shell list and tool-call details show the
  password. This widens gaps 79 and 171, whose rows do not list these shapes and
  (171) speak only of local-model turns: `mask_command` is the same for every
  agent's shells.
- **Path:** transcript → `phone_transcript` (`mc/host.rs` 6101) →
  `mask_shell_commands` (5932) → `hide_secrets` (`mc/shell_mask.rs` 204).
- **Shapes that pass** (`work/16/mask_secrets.py`):
  - the value's tail: `TOKEN=ab'secret'`, `TOKEN=$'secret'`, `TOKEN=ab\ secret`,
    `TOKEN="ab\"secret"`. `VALUE` (174) stops at the first quote, so the mask
    hides the start and prints the rest;
  - a URL with only a token, `https://token@host/…`: `URL_PASSWORD` (176) needs
    a `:`. `mask_url` handles it, `mask_command` does not;
  - `curl -u user:secret`, `sshpass -p secret`, `-psecret`, `PASS=…`,
    `{'token': 'secret'}`, a here-doc body, `echo secret | … --password-stdin`.
- **Why the defences do not stop it:** the pass is a list of names and token
  shapes. A random token of a known prefix, or of 32 or more mixed characters,
  is still caught.
- **Impact:** a secret shows on a paired phone. That phone can read the same
  text in the Terminal view, so this matters for what is on screen and what a
  borrowed phone shows at a glance, not for a new right.
- **Suggested fix:** let `VALUE` run over glued quoted parts and backslash
  escapes, as `body_len` already does for paths; make the `:password` part of
  `URL_PASSWORD` optional; add `pass`/`pwd` as whole name parts and `-u x:y`,
  `sshpass -p`. Mask a step's detail as one text before splitting it into lines
  (`host.rs` 6028–6031), which also closes the private-key part of gap 171.

### F16-2 The login account crosses to every phone in the launch options — severity: low — tier 1 — confidence: confirmed — platforms: all (window open)
- **What happens:** a phone allowed one project opens the ＋ sheet and is told
  which account each signed-in CLI uses, normally an e-mail address.
- **Path:** `GET …/projects/{id}/launch-options` → `launch_options`
  (`mc/host.rs` 2733) → window's sign-in rows (`bridge` 1539) →
  `MobileSignInOption.account` (`mc/protocol.rs` 574) → shown by
  `mobile-web/src/screens/NewTabSheet.tsx` 511.
- **Why the defences do not stop it:** `cli_overview::for_phone` removes the
  account for `/clis` only. The launch options forward the field as it is.
- **Impact:** one personal identifier per CLI. The field is deliberate (the
  sheet says "signed in as"); the threat model does not say so and reads as if
  it never crossed.
- **Suggested fix:** decide which is meant. Either send the account only to
  phones that may open the root console, or shorten it in the sidecar, or state
  it in the model's row.

### F16-3 Changed-file names and markup Undo work with "Project files on the phone" off — severity: low — tier 1 — confidence: confirmed — platforms: all
- **What happens:** with the files switch off, a phone allowed the project can
  still read which files an agent tab changed (up to 100 names), read a markup
  round's changed files, and undo the round, which rewrites project files.
- **Path:** `tab_uncommitted` (`mc/host.rs` 5694), `markup_undo_preview` (8595)
  and `markup_undo` (8614) through `markup_undo_owner` (8499). None calls
  `files::files_open`; `tab_changes` (5745), `tab_named_files` and
  `tab_artifact` do.
- **Why the defences do not stop it:** the phone must reach the tab, and Undo
  touches only a recorded round within the project folder and refuses on a
  conflict. Nothing asks the switch.
- **Impact:** names, not contents, and a bounded, recorded rewrite. The same
  phone can already ask the agent for both.
- **Suggested fix:** check `files_open` in `tab_uncommitted` (or send only
  `total`), and either do the same for Undo or write down that the markup view
  is outside the switch. No model row or context file states it today.

### F16-4 Masking cost is quadratic and runs on the async runtime before the phone's caps — severity: low — tier 3 — confidence: confirmed for the algorithm (port), plausible for the effect — platforms: all
- **What happens:** an agent's transcript holds shell commands made of one `"`
  followed by thousands of `\"`. Each phone read of the changed conversation
  then costs a sidecar worker thread about half a second.
- **Path:** `phone_transcript` (`mc/host.rs` 6101, async, no `spawn_blocking`)
  → `mask_shell_commands` (5932) → `scan_paths` (`mc/shell_mask.rs` 379) →
  `closing_quote` (418), which scans to the end again at each quote.
  `phone_shell_history` (5956) cuts to 4,000 characters only afterwards.
- **Measured (JavaScript port):** 8,000 characters 26 ms; 25 commands of 8,000
  characters (the backend's 200,000 total) 535 ms.
- **Why the defences do not stop it:** the caps of 8,000 per command and 200,000
  together bound it but come before a quadratic step. Steps are capped at 400
  characters and are not affected.
- **Impact:** slow phone answers while the agent keeps writing. No crash and no
  unbounded growth.
- **Suggested fix:** once a scan finds no closing quote, remember that for the
  rest of the text; or run the masking in the `spawn_blocking` the route already
  uses for reading.

## Status of recorded gaps in this area

"Holds" means the fix was read in the code at HEAD.

| Gap | Recorded | Now | Evidence |
|---|---|---|---|
| 11 | fixed | phone side holds: names outside the project only counted | `host.rs` 8595–8630, `markup_rounds.rs` 319; the snapshot code itself not re-read |
| 14 | fixed | holds: the device id goes with schedules, prompts, holds, edits, markup answers | `headless.rs` 1540–1899, `bridge` 2835–2965 |
| 43 | fixed | not re-verified as a whole; fenced panes set `remain-on-exit` | `services/tmux_local.rs` 652–668 |
| 44 | fixed | holds, no bypass found | `pty_bridge.rs`, `MouseReportFilter` |
| 57 | fixed | holds | `discovery.rs` ~1308, 2246 |
| 60 | fixed | holds | `services/desktop_images.rs` |
| 65 | fixed | holds, switch read per request | `host.rs` 7649, 7700; `discovery.rs` 1739 |
| 67 | open | open, unchanged | shell escapes and permission answers reach agent panes |
| 68 | open | open, unchanged: no phone file reads the mark except the server daemon's own filter | `host/server_bridge/tabs.rs` 33 |
| 70 | open | open | `host.rs` 8309 |
| 78 | fixed | holds | `host.rs` 5260, 7488, 7714 |
| 79 | mitigated | mitigated; more shapes pass (F16-1) | `shell_mask.rs` 171–204 |
| 96 | fixed | holds: reserved before staging | `uploads.rs`, `reserve` |
| 97 | fixed | holds: receipt, fingerprint and switch checked again in the window | `host.rs` 2585–2696, `mobileDiverged.ts` |
| 98 | fixed | holds | `files_zip.rs`, `plan` |
| 117 | fixed | holds | `shell_mask.rs` 374 ff. |
| 118 | fixed | holds | `host.rs` 2250–2291 |
| 119 | fixed | holds | `host.rs` 1698–1743 |
| 171 | open | open, confirmed by the port: `password: x`, netrc, spaced `=`, `DB_PASS`, hex, and a key's middle lines | `host.rs` 6028–6031 |
| 184 | open | open: a page may still open an outside address (`allow-popups`) | `host.rs` 8148 |
| 58, 69, 82, 120, 136, 165, 177, 185 | — | PWA code, not checked here | reviewer 17 |

No gap's recorded status changed.

## Threat-model rows that are stale, false or missing

- **Line 647 (Tab archive)** still lists gaps 118 and 119 as residual; both are
  fixed.
- **Line 746 (model sheet, CLI overview)** says the account e-mail is removed.
  True for `/clis`; the launch options send it (F16-2).
- **Missing:** `uncommitted` and markup Undo are outside the files switch
  (F16-3).
- **Missing:** the usage panel's `raw` text crosses with path lines replaced and
  nothing said about addresses (hardening 8).
- **Line 476 (gap 171)** limits the leak to local-model turns; the masker is shared by
  every agent's shell list.

## Invariants checked

- **Raw ids, paths, commands, tmux targets never cross:** holds for ids, tmux
  targets and structured path fields. Commands cross only through the masker,
  with F16-1's limits. Not claimed for free text the agent wrote.
- **One masked exception, never past `shell_mask`:** holds. `full` is dropped,
  the transcript's own `cwd` counts only inside a known folder
  (`masking_folders`, `host.rs` 6045).
- **Guarded file access:** every phone read and write walks held handles, one
  component at a time, following no link. The Windows half was read, not run.
- **Hardened git:** every git call seen in these modules goes through
  `git_hardened`.
- **Fence fails closed without a window:** `headless.rs` goes through
  `launch_prep`, `host_session` false (1102, 1151).
- **Reserved scopes:** refused in `discovery.rs`; root and assistant have their
  own per-phone lists.

## Hardening notes (not vulnerabilities)

1. `alert_section` (`host.rs` 588) shows an alert of an unknown kind to a phone
   with sections hidden. Only the three known kinds exist today; hide unknown.
2. `project_files_zip` (`host.rs` 9756) has no limit on parallel streams; each
   holds one blocking thread for up to 1 GiB.
3. `folder_spellings` (`host.rs` 6065) resolves folders on an async
   worker; a hung mount would stall it.
4. The outbox list probes every file before cutting to 40; `files::entries` and
   `host_files::read_rows` read a whole folder before their caps. An agent can
   fill the folder.
5. `tab_uncommitted` lacks the `not_on_host` check its siblings have. The
   remote-project check is there; a host tab of a local project falls through to
   a local lookup. I found no leak from it.
6. A tab with no hook record counts as ready after 30 s of quiet
   (`scheduler.rs` 236). If an unfenced CLI without hooks left a shell behind, a
   scheduled prompt would be typed there. Not shown to be reachable for fenced
   tabs.
7. `desktop_images::image_id` (158) is an unkeyed hash of the full path. A phone
   that knows the file name and folder can test guesses for the account name
   offline. Use the keyed `key_id`.
8. The usage `raw` text is not stripped of e-mail addresses.
9. The sign-in callback reaches any loopback listener of this user on ports from
   1024 (`host.rs` 4696); recorded as a residual in the phone bridge row.

## For reviewer 17: text and URLs the PWA renders that others control

- **Agent:** transcript entries, question options and previews, reasoning, step
  text/detail/`command`/`to`, waiting tools, chat `title` and `last`, artifact
  name and text, board texts and claim notes, markup asks and options, model
  rows, usage `raw`, terminal bytes, next-prompt text.
- **Files and git:** file, outbox, inbox and picture names, `place`, worktree
  and branch names, diff paths and text, deck text and talk notes.
- **Outside senders:** mail subject, body, sender, attachment `filename` and
  `mime`; calendar text, place and `conference` URL; to-do text; alerts; push
  title and body.
- **User-set but shown everywhere:** tab, project, machine and host labels.

## Second pass

Line numbers without a file are `src-tauri/src/services/mobile_control/host.rs`.
Nothing was built, launched or run against the app.

### Coverage now

- **Read whole (without tests):** `limits.rs`, `host/server_bridge.rs` and
  `turns`, `launch`, `helpers`, `tabs`, `alerts`, `mail` under it,
  `host/mcp_sweep.rs`, `headless_board.rs`, `push.rs`, `files_windows.rs`,
  `discovery.rs`, `pty_bridge.rs`, `services/markups.rs`,
  `services/markup_rounds.rs`, `localRuntimeChoices.ts`, `localChoiceRows.ts`.
  The last two are in `src/components/mobile/`, not `src/lib/`.
- **`MobileBridgeHost.tsx`:** read, across both passes. Of what it calls I read
  the phone-specific library files; the desktop stores behind them (tabs,
  schedules, prompts, VPN status) I followed only at the call.
- **Not run:** the Windows file code, the Windows session host, macOS.

### New findings

#### F16-5 A key the user bound in tmux's root table works from the phone and can open an unfenced shell — severity: medium — tier 1 — confidence: confirmed for tmux (synthetic), plausible through the app — platforms: Linux, macOS, remote hosts
- **What the attacker does:** holds an unlocked paired phone or its session, and
  sends the bytes of a key that the user's own `~/.tmux.conf` binds without a
  prefix (`bind -n M-n split-window`, or `new-window`, `display-popup`,
  `run-shell`). A plain shell opens beside the agent and takes the next input.
  It has no fence, also with "No shells on the phone" on.
- **Precondition:** the user has such a binding. Without one, nothing opens;
  tmux's own root table binds only the mouse.
- **Path:** Terminal WebSocket (7319) → `pty_bridge.rs` input arm →
  `MouseReportFilter::feed`, which drops mouse reports only → a tmux client on
  the user's default server (`tmux_local.rs` 93, `socket_args`). The session
  sets `prefix None` but no key table. On a remote host the same holds with the
  host's `~/.tmux.conf` (`remote/ssh_exec.rs` about 396).
- **Why the defences do not stop it:** `prefix None` turns off the prefix table,
  not the root table. The fence and the missing trailing shell (gap 43) concern
  the agent's pane, not a new one.
- **Impact:** commands as the user, outside the fence. This is what gap 44
  closed for the mouse menu. `docs/context/root_console.md` 912–921 says no
  keystroke from a phone can do this; that is false with such a binding.
- **Check:** `work/16/tmux_root_binding.py`, own private server and config. The
  binding opened a live shell in a session with a running program and in one
  whose pane was dead. A plain `x` changed nothing in either.
- **Suggested fix:** send phone input to the known pane (`send-keys -l` /
  `paste-buffer`) instead of through an attached client, or give only the
  phone's client an empty key table. As a stopgap, refuse phone input while the
  session has any pane other than the original.

#### F16-6 A named pipe at `.git/index` blocks markup Submit and every markup Undo — severity: low (availability) — tier 4 — confidence: confirmed for the steps (synthetic for the open), not run through the app — platforms: Linux, macOS
- **What the attacker does:** a fenced agent replaces the project's `.git/index`
  with a FIFO. The user's next markup Submit in "apply directly" mode (the
  default, PDF source, local project) never answers.
- **Path:** `markup_submit` (8334) or `commands/pdf_markup.rs` 297 →
  `markup.rs` 887 → `markup_rounds::begin` → `std::fs::copy(git_dir/"index", …)`
  (`services/markup_rounds.rs` 1269), under the process-wide `LOCK`.
- **Why the defences do not stop it:** gap 15's check for pipes runs only inside
  `git_bounded::run`, and this module switches it off (`no_precheck: true`,
  `markup_rounds.rs` 413) because it "vets the files it reads itself". It does
  so for `info/attributes`, not for `index`. The 30 s budget covers git calls
  only.
- **Impact:** the lock stays held, so every later Submit, settle, preview and
  undo in that process (sidecar or window) hangs until it restarts, each on a
  blocking thread. The copy also has no size bound: a very large `index`, or a
  link to a large file, is copied whole into the state folder.
- **Check:** `work/16/index_fifo.py`: with the pipe in place `git rev-parse`
  still succeeds, and a plain open for reading had not returned after 5 s.
- **Suggested fix:** open the index with `home_io::open_regular` (no link, no
  block), copy at most a fixed size, and fall back to the fresh snapshot.

### Corrections to the first pass

- **F16-2 is wider.** It said "window open". A server daemon answers the launch
  options itself and also sends `account` (`host/server_bridge/launch.rs`).
- **F16-3 is wider.** See "Not gated" under table 1: marked files' names, marks
  and the message, and the paths tabs claim, also cross with the switch off. The
  model's PDF markup row (730) already states this for the `outbox:` source;
  it does not for Undo, `uncommitted` or the board.
- **Gap 43** was listed as not re-checked as a whole. It is now: see below.
- **On the wording of the question:** "Project files on the phone" is one switch
  for the whole computer (`files.rs` 50), not one per project. Which projects a
  phone sees is a separate, per-phone list.

### Gap 43, re-checked as a whole: the fix holds

- **Local fenced agent:** no shell after it, and the pane stays dead
  (`tmux_local.rs` 361–369, 592, 652–672). If the agent ends before
  `remain-on-exit` is set, the session just ends. Long command lines take the
  same path.
- **Assistant chats and helpers** end with their pane.
- **Remote host tabs:** the CLI is `exec`ed with no shell after it
  (`ssh_exec.rs` 398–410, 639). The host agent itself has no fence (gap 67).
- **Windows session host:** the pane stays, no shell (`winhost.rs` 176). Read,
  not run.
- **A dead pane** takes no input from the phone.
- **Left over:** a session made by a build before the fix keeps its shell until
  it ends. F16-5 is the other way to a shell.
- **Stale text:** `docs/context/agent_authority.md` 657 and 907–914, and the
  comments in `tmux_local.rs` and `host/mcp_sweep.rs`, still say a login shell
  follows a fenced agent.

### What a push carries

Not through the masker. With details on, the payload holds:
- **Title:** project label and tab label, at most 160 characters. An agent can
  rename its own tab.
- **Body, at most 240 characters:** "Needs your answer", "Finished its turn", or
  "Finished" with the user's last prompt, cut to 200.
- **Calendar notices:** title, time and place.

It adds no file names, command lines or mail subjects, and mail alerts are not
pushed. Such text crosses only if it is in the prompt, the label or the calendar
entry; a password typed into a prompt would show on the lock screen. With
details off only kind, status and opaque ids go out. The body is encrypted end
to end but not padded, so the push service sees its length (hardening).

### Table 1: phone routes that read or write files

"Walk" is `files::ProjectDir`: one name at a time from a held folder, never
following a link (`files.rs` 302–500; `files_windows.rs`). "Token" is a sealed
handle bound to the project (`files_rel` 9189).

| Route (handler) | Named by | Confinement and links | Size bound | `project_files` gate |
|---|---|---|---|---|
| files list, entry, search (9216, 9317, 9378) | token; `entry` also a checked name (9329) | walk | 500 entries, 200 hits, query 80 | yes, `files_scope` 9088 |
| files raw (9442) | token | walk | none on a local stream; text and host side 24 MiB | yes |
| files zip (9756) | token | walk, links left out | 2,000 files, 1 GiB | yes |
| host-side list, entry, search, raw | host token (9162) | on the host, inside the project folder | 24 MiB | yes, 9142 |
| upload, undo (9570, 9886) | folder token and cleaned name | walk, create-new; undo re-hashes | 1 GiB a file and a day | yes, and `project_uploads` 9558 |
| new folder, undo (9647, 9723) | folder token and name | walk | 200 a day | yes, and `project_uploads` |
| docs create (9687) | catalog name, never joined | create-new, no link | template | yes, and `project_uploads` |
| remarks (9823) | token | walk, temp and rename | body 2 MiB, PDF 24 MiB | yes, and `project_remarks` 9841 |
| deck save (`host/decks.rs`) | token and version | walk, only an existing deck | 4 MiB | yes, uploads and decks switch |
| talks, clicker (`host/decks.rs`) | deck token, talk id | none read; window answers | 1 KiB | yes |
| diverged list, diff (2518, 2701) | own token | window, listed rows only | 500 rows, diff 256 KiB | yes, 2475 |
| diverged preview, resolve (2585, 2652) | own token | same, preview receipt | same | yes, and `project_sync` |
| tab changes, named files (5745, 5816) | nothing, or a path matched to rows | rows of the tab's own conversation | capped rows | yes, 5755, 5826 |
| tab artifact (5879) | text up to 1,024 | looked up in the tab's own conversation folder | 1 MiB | yes, 5889 |
| markup Submit, `files:` (8334) | token | walk | body 4 MiB | yes, 8382 |
| markup at, get and save (`host/markup_objects.rs` 435, 472) | `files:` token | state folder, minted handle | object 8 MiB | yes, 101 |
| **markup Submit and at, `outbox:`** | file name | walk in the outbox | 24 MiB read | **no** |
| **markup list, object, finish, round** (`markup_objects.rs`) | `mk-` handle, checked | state folder | 200 open, 8 MiB each | **no**; only the row to open the file is held back (82) |
| **markup settle, preview, undo** (8572, 8595, 8614) | 32-hex id and stored owner (8499) | recorded files inside the project; no-link folders | 512 MiB of blobs, 50 names | **no** |
| **uncommitted** (5694) | tab id | hardened git in the project | 100 names | **no** |
| **outbox list, read, delete, clear** (7824–8105) | checked leaf (8088, 8106) | walk | 40 rows, 24 MiB | **no**, by design |
| **inbox upload: tab, project, computer** (7460, 7497, 7561) | cleaned name | walk, create-new | 24 MiB a file, 1 GiB in all | **no**, by design |
| **inbox list, read, delete** (8210, 8241, 8278) | checked stored name | walk | 64 listed, 24 MiB | **no**, by design |
| **desktop images** (7640, 7690) | checked id | listed pictures only, copied into the inbox | 24 MiB | **no**, own switch |
| **board** (`host/board.rs`) | project id | reads no project file; claimed paths masked | capped | **no** |
| **transcript** (5468) | tab id, subagent handle | the CLI's own record | capped | **no**; diff text and pictures are elsewhere |
| **project git** (2425) | project id | hardened git | capped | **no**; branches and worktree labels, no files |

**Not gated, in short.** By design and with their own scope: outbox, inbox,
desktop images, transcript, git overview. Worth a decision, because they show or
change project files: `uncommitted`, markup settle/preview/undo, the markup list
and object routes, and the board's claimed paths. No unguarded path or link
handling was found in any row.

### Table 2: phone input that becomes text, an argument or an action

**No phone route uses the Admin or Dangerous class.** `command_class.rs` sorts
the commands a *browser client* may call. A phone's requests are bounded by the
switches, the per-phone lists and the checks below. All writes check the exact
origin (`exact_origin`, or `mutation_guard` 6392).

| Input | Becomes | Validation | Extra right |
|---|---|---|---|
| terminal bytes (7319) | keys in the pane | 64 KiB a frame; mouse reports dropped; re-checked every 5 s | shell tabs: `shell_tabs` and the phone's own flag |
| prompt text (4444, 4468) | record, then typed | not empty, 16 KiB | none |
| held prompt, edit (4595, 4644) | typed by the scheduler | same, 4534; id 4542 | none |
| schedules (6239, 6267) | typed later | rule and text checked by the owner; not on host 6210 | none; carries the phone's id, so revoking cancels it |
| collected prompts and send (6480–6545) | typed | 16 KiB; tab resolved 6561 | none |
| markup Submit, answer (8334, 9013) | prompt text | `markup::validate`; ids 8648, answers are option indices plus bounded text | none |
| resume chat (6799) | CLI resume argument | id or up to 200 characters, no controls (6820); only a listed chat | none |
| next prompt, mail completion drafts (5585, 4181) | text to a loopback model | 8 KiB for mail, character cap; result cleaned | none |
| new tab (1782) | spawn | agent by opaque id; arguments from the registry; key 16–128 | shells flag 1816; assistant and root by per-phone list |
| host, place, worktree for it | folder or host | matched to the project's own list; host connection must already be up | none |
| reopen, restore, archive, close, order | tab actions | ids matched to rows | restoring a shell: shells flag |
| label, colour (4284, 4366) | tab title | `clean_tab_label` 4276, palette id | none |
| worktree move, location move (6914, 7036) | restart elsewhere | id up to 128, matched to a list | none |
| teleport (4819) | CLI argument | `is_cloud_session_id` 4841 | none |
| sign-in, callback (4741, 4696) | fixed spawn; loopback GET | fixed table; `parse_callback` 4726, ports from 1024 | none |
| new project (1430) | folder and local git repo | name sanitized, length cap (`commands/projects.rs` 2556); no overwrite | none |
| assistant model (7218) | tab restart | `model_name_ok` 7235, listed | assistant list |
| model rows (7180) | cached list | 512 KiB body | none |
| local models (3986) | load, unload, start | 1 KiB; `modelRefOk` and listed only | `local_models` switch |
| VPN (3888) | connect or restart | keyed id, looked up in the window's list | root console on this phone; a terminal connect also needs shells |
| diverged resolve (2652) | overwrite one side | tokens and preview receipt | `project_sync` |
| markup Undo (8614) | writes files back | recorded round, refuses conflicts | none |
| mail mark, reply (4097, 4132) | mail action | ids; 16 KiB body; only to the sender | `mail_actions`, `mail_reply` |
| to-do, calendar, alerts (3636, 3565, 3012) | store writes | `valid_todo_task` 3721, `valid_calendar_action` 3526 | none |
| push address (3112) | outgoing HTTPS | fixed list of push services, no redirects | none |

No phone input reaches a shell command line as text of its own choosing, except
the keys and prompts that are meant to. I found no phone route that
pushes, commits or checks out a branch in an existing project folder; the git
actions are making or using a worktree, and Undo.

### F16-1: exact inputs and outputs

`S` stands for `hunter2val`. From the Python port
`work/16/mask_secrets.py`, not the Rust code itself.

| Input | Shown on the phone | Common in agent commands? |
|---|---|---|
| `curl -u admin:S h.example` | unchanged | **yes** |
| `git clone https://S@h.example/r` | unchanged | **yes** |
| `DB_PASS=S run`, `PASS=S` | unchanged | **yes** |
| `mysql -uroot -pS` | unchanged | **yes** |
| `echo S \| login --password-stdin` | unchanged | **yes** |
| here-doc with `password S` | unchanged | **yes**, writing a config |
| `password: S`, `aws_secret_access_key = S`, `{'token': 'S'}` | unchanged | **yes**, mostly in output tails |
| `sshpass -p S ssh h` | unchanged | sometimes |
| `machine h login u password S` | unchanged | sometimes |
| `curl h?k=<40 hex>` | unchanged | sometimes |
| `TOKEN="ab\"S" run` | `TOKEN=•••S" run` | rare |
| `TOKEN=ab'S' run`, `TOKEN=$'S' run` | `TOKEN=•••'S' run` | rare |
| `TOKEN=ab\ S run` | `TOKEN=••• S run` | rare |
| `API_TOKEN=S run` | `API_TOKEN=••• run` | hidden |
| `--token=S`, `--password S` | value hidden | hidden |
| `https://u:S@h.example/r` | `https://•••@h.example/r` | hidden |
| `-H 'Authorization: Bearer S9'` | `-H 'Authorization: •••'` | hidden |

"Common" is my judgement, not a count. A private key is hidden when it is one
text; split into lines, only its first line is. The most useful fixes are
`-u name:value`, the token-only URL and `PASS` as a name part.

### Further hardening notes

- `mcp_sweep.rs` keeps a dead pane's MCP token as long as the pane stays, since
  a dead pane still answers the probe. No process holds the token then.
- `discovery.rs`: `SavedTab` has no field for a Host session, so the catalog
  cannot tell one apart (gap 68, unchanged).
