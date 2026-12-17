# Threat recheck — the code of 2026-12-10 to 2026-12-17

> **Status (2026-12-17):** REFERENCE (evidence for gaps 175–183). Nothing is
> fixed. A source review with synthetic checks; nothing was run live, and
> nothing on a Mac.

## Result and scope

**Nine new gaps: one high and one medium, both on macOS only and both read
from the code without a Mac to run them on, and seven low. No fixes
implemented. The fixes of 162–166, which landed in this range, were found
closed as their rows state (165 with leftovers, 162 with one path left:
gap 179).** Three read-only reviewers on Opus, one slice each, with
`docs/threat_model.md` as the blueprint, and the main session on a fourth
slice; no second pass, so every finding stands on one reviewer plus the main
session's re-read where listed below:

- **A** local-model runtimes, the new remote runtime (a model server on a
  connected machine: record, key store, tunnel, relay, host tabs), loopback
  ownership, port forwards, Ollama, the API proxy, machine connections.
- **B** agents, fences, agent homes and logins, launch, the window's agent
  automation, the general backend commands, the Windows arms, and the
  desktop renderer outside Mark up (path links, the presenter, Markdown, TeX
  completions, Downloads, disk usage).
- **C** project-wide Mark up objects (store, MCP lane, desktop, phone), the
  phone API and the phone PWA (the document scanner, offline files, the
  project wheel, the screen parsers).
- **M** (main session) supply chain and CI: workflows, the CI scripts,
  manifests, the CodeQL review list, the CLI probe scripts.

This is not a claim that no further bug exists: each slice lists unread code
(section "Coverage limits").

- Baseline `5ed786523` (cutoff of the 2026-12-10 recheck). Cutoff
  `307dbca31`, `develop`. 185 non-merge commits, 802 changed files. Line
  numbers are those of the cutoff and will drift.
- The committed tree was reviewed; the checkout was clean throughout.
- **Re-read by the main session at the cutoff:** 175 and 176
  (`ssh_exec::pick_control_dir` and `private_tmp_control_dir`, the state
  directory's macOS location, `seatbelt_temp_dirs`, `seatbelt_socket_rules`,
  that no fence code names the control directory, `runtime_route::forward`
  and `socket_client`, `tunnel::live_row`), 177 (`boxHidesDialog`, the `held`
  rule and the footer patterns of `selectPrompt.ts`), 178 (`account_of`,
  `admissible`), 181 (`add_ticks`), 182 (`claude_backgrounded`), 183 (whole).
  179 and 180 stand on their reviewer.
- Reproduced by script: 177 (the real modules fed a forged screen), 182 (node
  ports, timed), the socket mechanics of 175 and 176 on Linux (rename,
  symbolic link, hard link), the fixes of 164 and 166 (bypass attempts, a
  200,000-input comparison of the old and new Markdown renderer).
- Raw reports with coverage tables and refutation attempts: the ignored
  `tmp/threat_recheck_2026_12_17/` (`A.md`, `B.md`, `C.md`, `M.md`,
  `BRIEF.md`, `slice.py` and the slice lists, the scripts under
  `scratch_A` … `scratch_C`).

| Gap | Severity | Finding | Evidence strength |
|---|---|---|---|
| 175 / A2 | **High on macOS, if Seatbelt allows the move** | The ssh master sockets sit in `/tmp/<slug>-ssh-<uid>` on a Mac, which every agent fence may write. A fenced agent moves or links a master into its own temp folder, where connecting is allowed, and has a shell on every connected machine. Older than the week | paths and profile read (reviewer and main session); socket mechanics run on Linux; not run on a Mac |
| 176 / A1 | **Medium on macOS** | The same folder holds the remote runtime's tunnel socket. A fenced agent puts its own socket in its place; the API proxy relay dials by path and sends the saved key and every relayed prompt there | relay and tunnel read (reviewer and main session); same mechanics; not run on a Mac |
| 177 / C1 | Low | An answer that ends with Claude's "Send or clear your message to answer" footer raises a question card on an idle Claude tab; a tap types Ctrl+S, ↓ and Enter into the input box. Widens 140 | reproduced on the committed modules |
| 178 / B1 | Low | Vibe's login is shared across scope homes with no account pin: an agent that writes another account's tokens moves every scope's Vibe traffic to it. Gap 94's class | read (reviewer and main session); not run against Vibe |
| 179 / A3 | Low | Completion picks Ollama's address, waits up to 30 s in the model queue, then dials it unjudged; the retry reuses it. What 162's fix left | read |
| 180 / A4 | Low | A host tab judges the remote port's owner at spawn only; a later holder on a shared machine gets the saved key. Gap 170's class on the remote side | read; named in the feature's own review |
| 181 / C2 | Low | `markup_done` stores ticks for rounds that are not in the markup's log and drops the oldest past 5,000: one agent tab evicts the other tabs' unapproved ticks | read (reviewer and main session) |
| 182 / B2, B3 | Low | Two new scans of an agent's own transcript are quadratic: the background-shell output path (256 KiB: 42 s) and the Diffs tab's shell-edit merge (692 KiB: 3.9 s). Backend threads, not the window; the first stalls the phone's readings without a window | node ports timed; the code read (reviewer and main session) |
| 183 / M1 | Low, developer only | The hot-reload dev window loads its script from `localhost:1420`; the start guard probes IPv4 only and `localhost` resolves to `::1` first | read; resolution order checked on this machine; not run |

## Findings

### 175 / A2 — a fenced agent on a Mac can take an ssh master socket out of the control folder (high on macOS if confirmed; older than the range)

- **You do:** connect a remote project or a machine on a Mac while an agent
  tab of any scope is open.
- **Attacker:** a fenced agent of any scope on that Mac.
- **Evidence:**
  - `ssh_exec::pick_control_dir` (`remote/ssh_exec.rs:107–123`) takes
    `<state_dir>/ssh-control` only when the path plus 61 bytes fits a socket
    name (103 bytes on macOS). The state directory on macOS is under
    `~/Library/Application Support` (`storage.rs:654`), which never fits, and
    macOS has no `$XDG_RUNTIME_DIR`, so the folder is always
    `private_tmp_control_dir`: `/tmp/<slug>-ssh-<uid>`, mode `0700`.
  - Every Seatbelt profile lists `/private/tmp` and `/tmp` as writable
    (`seatbelt_temp_dirs`, `agent_fence.rs:2674`), and no fence code names the
    control folder (`rg control_dir src-tauri/src/services/agent`: nothing).
    Mode `0700` does not help: the agent is the same uid.
  - `seatbelt_socket_rules` (`:2627`) denies *connecting to* and *binding* a
    Unix socket under the shared temps, and allows connecting under the
    scope's private temp folder, its own home and the project roots. Moving a
    file is a file write, not a connect: `rename("…/cm-<hash>",
    "<private tmp>/x")` or a hard link puts the master's socket where
    connecting is allowed. Seatbelt judges the path handed to `connect`.
  - `ssh_exec.rs:104–106` says of this folder "fenced tabs get their own
    `/tmp`". That is Linux; on macOS it is false.
  - The mechanics ran on Linux (`scratch_A/socket_swap.py`): a client that
    connects to a renamed or hard-linked socket reaches the original
    listener.
- **Impact:** `ssh -S <moved socket> host <command>` runs commands as the
  user on every connected machine, HPC accounts included, with no login and
  no prompt: code execution outside the fence, on other machines. A rename
  also takes the master away from the app.
- **Limits:** macOS only (Linux: the folder is under the masked state
  directory, the fence's tmpfs `/run`, or the fence's own `/tmp`). Not run:
  whether `file-write*` on `/private/tmp` covers the rename of a socket node
  out of the folder, and a hard link to one, is read from the profile (no
  rule excludes it). A connection must be up.
- **Refutation attempts:** a hidden-path entry for the folder (none); a
  socket rule that follows the inode (path filters only); the `0700` mode
  (same uid); `SSH_AUTH_SOCK` unset (not needed: the master is already
  authenticated).
- **Proposed correction:** put the control folder in the `hidden` list of
  every Seatbelt builder (tabs, one-shots, the probe and install fences), so
  it is neither readable nor writable, as Linux's tmpfs gives. A test like
  the Linux one that pins "no fence mount names it".

### 176 / A1 — the remote runtime's tunnel socket can be replaced (medium on macOS)

- **You do:** add a model server on a connected machine, use it once (the
  tunnel opens), and have an agent tab open in any scope on the same Mac.
- **Attacker:** as 175.
- **Evidence:**
  - The forward's local end is `/tmp/<slug>-ssh-<uid>/rt/rt-<id>.sock`
    (`port_forward.rs`, `tunnel.rs`), inside the folder of 175.
  - The agent binds a listener in its private temp folder (allowed) and
    renames it onto that path, or replaces the path with a symbolic link.
  - The relay connects by path: `runtime_route::forward`
    (`api_proxy/runtime_route.rs:562–612`) takes `backend.row(id)` from the
    registry and calls `socket_client(&row.socket)` (`:546`, reqwest
    `.unix_socket`). No `lstat`, inode, master or peer check. Its owner
    recheck (every 60 s and after a failure) asks the remote side over the
    master and cannot see a local swap.
  - The app's own requests go through `tunnel::live_row` (`tunnel.rs:324`:
    the path is a socket, the master lives), then connect by path. A renamed
    real socket passes that check.
  - Every request carries `Authorization: Bearer <saved key>`
    (`runtime_key::get`, `runtime_route.rs:344`).
  - `docs/context/port_forwards.md` ("Out of every fence") said a fenced
    agent on macOS "can at worst unlink the file". Corrected with this
    recheck.
- **Impact:** the saved runtime key, which is long-lived (keychain), and
  with it the remote server as that key's holder; every relayed tab's
  prompts, code and tool output across scopes; answers of the attacker's
  choosing, which steer agents in other scopes.
- **Limits:** macOS only; not run there (the same two questions as 175).
  The tunnel must have been opened. The agent learns the runtime id by
  listing the folder.
- **Refutation attempts:** "binding in `/tmp` is denied" (a rename is not a
  bind); the owner recheck (remote side only); `live_row` (app requests
  only, and a renamed socket passes); `SOCKET_FILES` unlinking leftovers
  (at open only).
- **Proposed correction:** 175's, which closes this too. In addition the
  relay dials through `tunnel::live_row`, and each dial compares the
  socket's `(dev, ino)` with the one recorded when ssh bound it.

### 177 / C1 — a forged "draft holds the dialog" footer raises a question card (low; widens 140)

- **You do:** read an idle Claude tab in the phone's Focus view or the
  desktop Reader; a question card appears and you tap a row or type into its
  free-text row.
- **Attacker:** whoever controls the agent's printed answer (the agent, or a
  prompt injection it read). The answer ends with a numbered list of two or
  more rows and a line that starts with `Send or clear your message to
  answer` or ends with `· ctrl+s to stash`.
- **Evidence:**
  - `boxHidesDialog` (`mobile-web/src/terminal/liveDialog.ts:35–37`) hid
    every screen-read dialog on a Claude tab whose input box is drawn. Since
    `3aeea816d` it returns false when `draftHoldsDialog(tail, 1)` finds that
    footer as the last non-blank row above the box.
  - `selectPrompt.ts:771`: `held = marks === 0 && draftFooterLast(…)` accepts
    a list with no highlighted row and marks it `stash`. The patterns are
    `DRAFT_FOOTER_START` and `DRAFT_FOOTER_END` (`:807–808`); either half is
    enough. Neither asks that the box below holds text.
  - The desktop takes the same path (`src/lib/agents/readerLive.ts:168`,
    `src/lib/shortcuts/steeringAnswer.ts:90`: `question.stash ? [STASH_KEY,
    ...walk] : walk`).
  - Reproduced (`scratch_C/fake_dialog.mjs`, the real modules): with the
    footer line `readLiveQuestion` returns a card with `stash: true`; a tap
    on row 2 sends Ctrl+S, ↓, Enter. Without the line it returns `null`.
- **Impact:** a spoofed control on the surface that answers real dialogs:
  the user believes they allowed or refused something while no dialog is
  open. Ctrl+S stashes the user's own unsent draft; a free-text answer is
  typed and sent as a new prompt, written under a false question.
- **Limits:** Claude tabs. No key reaches a real permission dialog, since
  none is open. This path sends ↓ only, never ↑.
- **Refutation attempts:** a requirement that the box holds a draft (none:
  only the rows above are read); `marks === 0` (plain output has no
  highlight, so it holds); `liveCardGate.ts` (gates transcript cards, this
  one is read off the screen).
- **Proposed correction:** honour the held dialog only when the box below
  shows a draft and the footer sits directly above the box's top rule;
  better, only while Claude's hook-recorded state says it waits for an
  answer. Send Ctrl+S only when a draft is shown.

### 178 / B1 — Vibe's shared login has no account pin (low; gap 94's class)

- **You do:** use Vibe signed in with Mistral in more than one scope, or in
  the Host session.
- **Attacker:** a fenced agent in one scope; it writes its own agent home.
- **Evidence:** since `86f2b246a` and `10ce515aa` `agent_auth.rs` shares
  `.vibe/oidc_tokens.json`, `.vibe/oidc_tokens.sealed.json` and
  `.vibe/auth_mechanism.json`. A changed home copy is adopted whole for
  every CLI but OpenCode. `account_of` (`:226`) knows Codex only (Claude has
  `claude_account_in_home`), and `admissible` (`:390`) checks OpenCode only,
  so nothing compares the account. The adopted copy is placed in every
  scope's home and the Host home.
- **Impact:** the agent writes tokens of a Mistral account it controls;
  every other scope's Vibe prompts, project text and tool output then go to
  that account. No click: the next spawn elsewhere applies it.
- **Limits:** Vibe only; the attacker needs a Mistral account. The agent
  could always read the real token; the redirection across scopes is what is
  new. Not run against a real Vibe.
- **Refutation attempts:** a Vibe arm in `account_of`, `admissible` or the
  command check (none); `HomeFile`'s link safety (holds, checks no content).
- **Proposed correction:** an `account_of` for Vibe from a stable subject or
  organisation field of the token file, if it has one (open question);
  otherwise refuse a home copy whose account differs from the stored one, as
  for Codex.

### 179 / A3 — completion dials an address judged before the queue wait (low; what 162's fix left)

- **You do:** type with local completion on while Ollama restarts.
- **Attacker:** a local process that binds Ollama's port after it stops; on
  Linux a fenced agent shares the network namespace.
- **Evidence:** `commands/ollama.rs` (about 3825–4180): `pinned_dial` picks
  and judges the address before `model_queue::wait` (class Typing, up to
  30 s); the stream then goes to `http://{dial}` through reqwest, and the
  retry after a refused fill-in-the-middle request reuses `dial`. The
  connected socket is never judged; every other Ollama path goes through
  `connect_judged`.
- **Impact:** up to 16 KB of the text before the cursor, the text after it
  and the referenced files of the open document.
- **Limits:** Ollama must stop inside the window. The week made stops
  routine: the context gate and Reset Ollama settings both restart it. Row
  162 names the window ("if Ollama stops between them") without the queue
  wait.
- **Proposed correction:** `connect_judged` and hand the stream to the
  client, or `pinned_dial` again after the wait and before the retry.

### 180 / A4 — a host tab judges the remote port's owner at spawn only (low; gap 170's class)

- **You do:** keep an agent tab on a shared machine's model server open
  while that server stops (a restart, a job's end on an HPC node).
- **Attacker:** another account on that machine that binds the port.
- **Evidence:** `host_spawn::launch` runs the remote owner check at spawn,
  restore and reattach. The CLI then talks to `127.0.0.1:<port>` on the
  machine by itself, with the saved key in its environment. The relay
  rechecks at most every 60 s; a host tab never.
- **Impact:** the long-lived key on the next request and every later
  prompt. For relayed tabs: up to 60 s of requests.
- **Limits:** a multi-user machine and a server stop. Named in the
  feature's second review (`docs/remote_runtime_chat_handoff.md`), absent
  from the threat model.
- **Proposed correction:** state it in the feature's row and in the Add
  dialog; nothing can re-probe per request for a CLI that runs remotely.
  Decide whether a host tab should refuse a runtime with no saved key.

### 181 / C2 — ticks for rounds the markup never sent (low)

- **You do:** nothing; later you open the markup to approve ticks.
- **Attacker:** any agent tab of the project that has the Mark up lane.
- **Evidence:** `markups::add_ticks` (`services/markups.rs:979–1000`) pushes
  a tick for any round id of valid shape and any mark number, never checking
  the round against `sent.log`; only the display filters (`tick_matches`,
  `:303`). Past `MAX_TICKS` (5,000) it drains the oldest, whoever set them.
  `call_done` (`mcp/markup_mcp.rs`) also lets a tab tick rounds sent to
  another tab. One call carries 200 marks, a tab has 60 calls an hour: 25
  calls with invented rounds push every earlier tick out.
- **Impact:** the review state only: ticks other tabs earned and the user
  has not approved disappear, and a tab can tick work another tab was asked
  to do. Nothing in the project is deleted.
- **Limits:** same project (from the lane's token); the invented ticks are
  never shown; the 8 MiB object cap holds.
- **Proposed correction:** keep at write time only ticks `tick_matches`
  would show; refuse the rest. A cap per ticking tab.

### 182 / B2, B3 — two quadratic scans of an agent's own transcript (low)

- **You do:** keep a Claude tab open (B3), or open its Diffs view (B2).
- **Attacker:** that tab's agent, which writes its own transcript.
- **Evidence:**
  - **B3** `claude_backgrounded` (`agent_transcript.rs:2579–2617`,
    `02663954d`): for a record with `toolUseResult.backgroundTaskId` and no
    usable `backgroundOutputPath` it scans the result text; for every match
    of `<task>.output` whose word does not start with `/` it scans the whole
    text before the match backwards for a drive letter. Node port
    (`scratch_B/background_output_scan.mjs`): 64 KiB 2.6 s, 128 KiB 10.6 s,
    256 KiB 42 s. The tail read is 6 MiB.
  - **B2** `claude_changes` (`agent_changes.rs`, `0d3903d58`): for each
    listed path `created.contains` and `deleted.contains` on vectors, and
    the 1,000-entry cap is applied after the merge. Node port
    (`scratch_B/bash_edit_diff_quadratic.mjs`): 80,000 paths (692 KiB)
    3.9 s.
- **Impact:** a blocking-pool thread busy for minutes per read; every
  appended line starts a new read. The window does not freeze. B3 runs for
  the Reader, the Chat, the phone's tab cards and the headless catalog:
  `mobile_control/headless.rs` `read_turns` reads tab after tab, so one tab
  holds up the phone's readings of every other tab of the project when no
  window answers.
- **Limits:** needs a forged record; Claude's own text is short and fixed.
- **Proposed correction:** B3: look at the first match within the last
  4 KiB only, scan back to the start of the word, and accept only a task id
  of the fixed shape. B2: hash sets, and cap the listed paths before the
  merge.

### 183 / M1 — the hot-reload dev window takes its script from whoever answers on `localhost:1420` (low; developer only)

- **You do:** start a hot-reload session (`npm run tauri:dev`, the
  hot-reload launcher, the dev sandbox) while an agent of any scope runs,
  for instance in the packaged build beside it.
- **Attacker:** a fenced agent of any scope, or another local account.
- **Evidence:**
  - `src-tauri/tauri.conf.json:7`: `devUrl` is `http://localhost:1420`.
    `vite.config.ts`: `port: 1420, strictPort: true`, no `host`.
  - `localhost` resolves to `::1` first here (`getent ahosts`, node's
    `dns.lookup`).
  - `scripts/guard-single-instance.sh:71` probes `127.0.0.1:1420` only.
  - With `[::1]:1420` held, vite's own port test fails and it exits; the
    guard's header records that `tauri dev` then "logs the bind failure and
    carries on anyway, pointing its window at the first session's dev
    server". Not run.
  - Without squatting: vite serves any file under the repository root by
    name to any loopback client (only `.env*`, certificates and `.git` are
    denied), so another scope's agent reads this folder's untracked files.
- **Impact:** script in the main window, which is the whole backend, as the
  developer. Not the shipped app or the frozen dev build, which embed the
  frontend.
- **Limits:** the port must be held before the session starts. This week's
  Vite advisory (`307dbca31`) was about the same server.
- **Proposed correction:** `devUrl` and `server.host` on the literal
  `127.0.0.1`; the guard probes both families and refuses any holder;
  `server.fs.deny` for `tmp/` and the project-state folder.

## Earlier gaps

- **162** (`894e32dd2`): closed as stated for Ollama's client, pull, show,
  the Cut-network relay and every runtime client: the socket judged is the
  one connected (`check_connected`). One path is left and wider than its row
  says: 179. Linux only, as before.
- **163** (`2074f1514`): holds. A random key per start, a separate Lemonade
  admin key, both in the environment only. The key's carrier never reaches
  a local tmux command line (the local wrap skips ssh tabs; the remote one
  takes it from an environment slot and unsets it). Left: a runtime tab's
  agent holds the whole key (on Lemonade it is unknown whether that key
  reaches the install and provider routes); LM Studio has none.
- **164** (`7656295ea`): closed as stated. Refused in the reviewer's
  attempts: a hop chain root → toolchain → elsewhere, a directory link
  inside a root, `..`, a relative `#!`, macOS case folding, a writable
  toolchain folder. Small leftover: `anaconda3`, `miniconda3` and
  `.local/share/pnpm` are broad folders on the toolchain list.
- **165** (`afb33f835`): closed as stated: the key pair is wrapped under
  HKDF(PBKDF2(PIN) ‖ PRF output) with the credential id as associated data,
  PRF required, old PIN-only data purged at first touch. Leftovers: a synced
  passkey can be the PRF source, so a cloud keychain then holds half the
  key; the PRF bytes are not zeroed after use (the PIN bits are); an
  assertion that comes back without PRF deletes every kept file; the PIN's
  verifier sits beside the files, so the PIN can still be guessed offline
  (the PRF half stays needed).
- **166** (`5db654930`): closed as stated. Old and new renderer compared on
  200,000 random inputs: no output differs, none holds a `javascript:` URL
  or an event handler; every hostile 1 MiB shape renders in 3–113 ms.
- **174:** wider (A5): `omlx::vet_for_tab` passes when nobody listens, so a
  tab started while oMLX is down gets the saved key and its CLI sends it to
  whatever answers later, with no need to pass `greet`'s check.
- **140:** wider. 177, and two key sequences the app now sends by itself
  after reading the screen: `/permissions` and Esc into an idle, focused
  Codex tab with an empty composer (`aaa326850`; the gate wants a Codex
  footer row as the last non-blank line), and up to three more Enters,
  2.5 s apart, while a sent prompt still reads as sitting in the input box
  (`9fb76996c`, `submitLanding.ts`): if the reader misses a real dialog, an
  Enter answers it with its default. Whether output can pose as Claude's
  settings-form footer is still not traced.
- **141:** slightly narrower: Antigravity's quota panel no longer arms the
  auto-continue (`546503556`); the screen notice and Claude's transcript
  record still do. The new Antigravity sign-in tab (`agy login
  --no-browser`) types the code into the pane that printed the link, as
  before. Antigravity's first-run question is read before the input-box
  rule and needs its hint within three rows of the bottom: 177's class,
  narrower, not reproduced.
- **155:** wider, two cases: hovering a path link for 150 ms decodes a
  picture of up to 24 MiB with no pixel cap (`6dc66af91`,
  `PathLinkHint.tsx`), so a decompression bomb needs a hover, not an open;
  the TeX completion ranking (`bc2e3ff49`, `walkTexUses`) is quadratic in
  unclosed `\begin`s (512 KiB: 2.2 s, once per completion session).
- **58, 70:** narrower. Unpairing now also clears recent projects, the
  wheel cache, Mark up pages, pending drafts and undo; kept files that are
  not pictures are fetched with `no-store`. A phone that never reconnects
  still keeps everything.
- **138:** unchanged (`# a`, 8,000 spaces, `b`: 79.7 s). **168:** unchanged.
  **169, 170:** unchanged; 170 gains a remote sibling (180). **167:**
  unchanged; Dependabot #98 landed through it. **142:** the host-tab part is
  closed (`agent_privacy::gate_with` refuses a host runtime tab by name in a
  Local models only project); creation and Docker paths not re-read.
  **121:** holds. **50:** the residual off Linux is unchanged. **156:** not
  touched.
- **112, 160, 171, 172, 173, 79, 158, 159:** their files are untouched by
  the range.
- Last recheck's hardening notes: tmux `leave_mode_argv`, uninstall by path
  and the output-tail mask are unchanged; a past `resetsAt` was not re-read.

## Threat-model claims found false or stale

- **"Fenced agent on macOS / Windows":** "`/tmp` files stay shared" is
  listed as open without its consequence: the ssh control folder and the
  runtime tunnel sockets are files in `/tmp` (175, 176).
- **`docs/context/port_forwards.md`, "Out of every fence":** "it can at
  worst unlink the file" was false (176); corrected.
- **Row 162:** "the socket judged is the one used" does not hold for
  completion across the queue wait (179).
- **Row 174:** "another program is refused" misses the nobody-listening
  case.
- **"Markup questions":** "Bound at spawn to (project, schedule target);
  one tab cannot see, withdraw or tick another's … in memory, 24 h" is false
  for reads and ticks since the project-wide markup objects. Every agent tab
  of the project can list and read every markup, with rounds sent to other
  tabs and the user's unsent marks and their note text
  (`markup_mcp.rs:1113`), and tick any round (181); ticks persist in the
  object. Asks (one open per tab, withdraw own only) and the budgets stay
  per tab. The row did not name `markup_list` and `markup_read`.
- **"PDF markup Submit / Undo":** did not say that the state now lives in
  objects under the state directory, or that any view of the project may
  undo a round under the round's stored owner.
- **"A paired phone is lost/stolen":** the storage list lacks pending Mark
  up drafts with their message text, the undo cache, the wheel's recent
  project ids and the sealed offline files.
- **Gap 16's residual ("the account guard"):** only Codex and Claude have
  one; Vibe's login (178) and Antigravity's off-Linux sign-in marker
  (presence only, never read) are shared now.
- **Row 155:** "open the file" is no longer needed for a picture (a hover).
- **Hardening backlog:** nothing on a failed test passing on one retry, or
  on package jobs skipping on a branch.
- New rows written for: a model server on a connected machine, machine
  connections, the phone's document scanner, Downloads in the viewer, path
  links in text files and the hover preview. The Mark up objects, Vibe's
  shared login, the Antigravity status-line hook, the context meter,
  Duplicate as a fork, the PTY log, the update card, the presenter's
  audience link, the project wheel and the CI changes went into existing
  rows or the hardening backlog.

## Hardening notes (not gaps)

- **Remote runtime:** the owner probes of reopen-after-connect and the
  relay's recheck also run on HPC-tagged hosts (one `sh -s` per runtime,
  8 s and 256 KiB at most): skip them there. `runtime_socket_dir_in` makes
  `rt` `0700` and checks it, but the control folder itself is made with the
  default mode off the `/tmp` path. OpenCode and Codex host tabs set no
  `NO_PROXY`, so a remote `HTTP_PROXY` could carry loopback requests.
  `process::listening` is a connect-only probe: a squatter makes a start
  read as "already running".
- **Mark up objects:** an outbox copy is mapped to its project file through
  the agent-writable `.<leaf>.src` sidecar on every read (shape-checked,
  same project): pin the mapping in state when the copy is made. The
  phone's `outbox:` markup source is not behind the `project_files` switch
  (marks and sent words only, no file bytes). The phone keeps pending
  drafts and the undo cache unsealed in IndexedDB. `sent.log.words` is
  stored and returned with no shape check on the server. The budgets key on
  the tab id: whether a respawn keeps it was not checked.
- **Agents:** `pty.log` takes the value after `-s` for a session id, which
  for some CLIs is another flag's value (clipped, local). The Windows
  restart supervisor's `Local\` mutex can be held by the same user (a
  denial only). `npm_shim_target` (`terminal/mod.rs`, Windows) refuses `..`
  but a `C:` part would replace the path. `persist_lane.rs` moves many store
  commands onto one ordered lane; races with writers outside it were not
  traced.
- **Renderer:** `src/lib/projects/diskUsage.ts` and `fileViewSnapshots.ts`
  hold literal NUL bytes as key separators, so git shows their diffs as
  binary and `rg`-based checks (privacy, brand) skip them: write `"\0"`.
  `textPathLinks.ts` `linkedCandidates` reruns per keystroke (66 ms on a
  2 MB file of path-like words; linear).
- **CI:** one retry for a few failed tests (`049558535`,
  `ci-failed-first.sh`: at most 3 vitest files or 5 cargo tests, on `main`
  too): a regression that fails a race test one run in two, such as 162's
  accept-then-close test, now passes a release run with a warning. Keep a
  list of suites that never retry. Package jobs skip on a branch when a
  `package-passed-<job>-<key>` artifact of this repository's own runs
  exists (`cf14987d4`); the key covers packaging inputs, not `src/`, so a
  branch artifact is not proof that the tip packages; `main` always
  packages and only its run is released. The action bumps (setup-node
  7.2.0, rust-toolchain, action-gh-release 3.0.5, install-action 2.90.16,
  codeql-action 4.39.5) are pinned by commit; the commits were not compared
  with upstream. Five new CodeQL review entries, all test code.

## Open questions

- **175, 176 on a Mac:** does Seatbelt's `file-write*` on `/private/tmp`
  allow renaming a socket out of, and onto a path inside, the `0700`
  control folder, and a hard link to `cm-*`? A five-minute test settles
  both gaps.
- **Unsent marks and other tabs' rounds reach every agent tab of the
  project**, and through a cloud CLI its provider. The plan decided so
  (`docs/markup_objects_plan.md` §2.4); the model had no line on it. Keep,
  or send kinds and counts only until Submit? Should a tab tick or undo a
  round sent to another tab?
- **A synced passkey as the offline files' PRF source** (165's leftover):
  acceptable, or require a device-bound credential?
- **Vibe's token file:** does it carry a stable subject, organisation or
  issuer to pin (178)?
- **Lemonade:** can a runtime tab's ordinary key reach the install, pull
  and provider routes, or are they admin-only (163, 169)?
- **182 from a host:** are transcripts mirrored from a remote machine read
  through `claude_backgrounded`? Then a hostile machine reaches it with no
  agent.
- **A forged Codex footer row** as the last non-blank line while the real
  composer holds text: the residual of the `/permissions` gate.
- **183:** does `tauri dev` keep its window when `beforeDevCommand` exits
  non-zero, and which address does WebKitGTK try first for `localhost`?
- Last recheck's questions (a forged OpenCode panel and "Stop subagent",
  DOMPurify 3.5.1's defaults, and those carried from 2026-12-03) are
  unchanged.

## Coverage limits

Nothing ran on macOS, Windows, a phone, a browser, a live Ollama, runtime or
remote machine; WebKitGTK was never run; the timings are node's V8. No
second, independent pass was made. Still unread in the range:

- **A:** 36 frontend files by pattern search only (`src/components/models/*`,
  the runtime stores, the + menu groups: HTML sinks, link opens, direct
  spawns and settings saves); `local_runtime/version.rs`; the three
  remote-transcript adapters; most of `services/remote.rs` outside the
  machine pool, `connect_machine`, `hold_connection` and `live_target`; the
  backend files of the slice by their hunks, not whole. Gap 142's creation
  and Docker paths.
- **B:** unread: `google_chat.rs`, `agent_resume_pinned.rs`,
  `antigravity_session.rs`, `agent_shim.rs`, `agent_defaults.rs`,
  `opencode_store.rs`, `core_dispatch.rs`, `project_runtime.rs`,
  `root_mcp_security.rs`, `sandbox.rs`, `schema/project.rs`,
  `commands/terminal.rs`. By pattern search only: the presenter, deck and
  PDF-present components (`embed/deck/*`, `embed/present/*`,
  `PdfPresent*`), the agent automation and Reader components
  (`src/lib/agents/*` except `submitLanding.ts` and `cliHandoff.ts`, the
  `Terminal*` views, `useSteering.ts`), the cockpit, Lantern, classic chrome
  and layout files, and two dozen few-line backend files.
- **C:** by pattern search only: `MarkupView.tsx`, `MarkupsSheet.tsx`,
  `mobile-web/src/markup/*` except `nextChip.ts` and `openTarget.ts`, the
  desktop Mark up components and `usePdfMarkup.ts`, the scanner's
  `detect.ts`, `filters.ts`, `warp.ts` (bounds only), the Lantern bloom and
  wheel components; `markup_mcp.rs` past line 1340 and
  `commands/markup_mcp.rs` past line 330.
- **M:** `package-lock.json` (the session's rules deny reading it);
  `scripts/verify-cli/**` by pattern search (downloads, pipes to a shell,
  credential paths).
- All tests, CSS and dictionaries in every slice.
