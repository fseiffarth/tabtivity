# Threat recheck — the code of 2026-12-03 to 2026-12-09

> **Status (2026-12-10):** REFERENCE (evidence for gaps 162–173). Nothing is
> fixed. A source review with synthetic checks; nothing was run live.

## Result and scope

**Twelve new gaps: five medium, seven low, none high. No fixes implemented.
The fixes of 156, 157, 159 and 161, which landed in this range, were found
closed as their rows state; 158's fix holds but misses more prompts than its
row says. Gap 50's fix (2026-10-24) can be bypassed: gap 162.** Five read-only
reviewers on Opus, one slice each, with `docs/threat_model.md` as the
blueprint; no second pass, so every finding stands on one reviewer plus the
main session's re-read where listed below:

- **A** the install fence, agent homes and launch, agent commands, the
  OpenCode stores, the window's agent automation (warm-up at reset,
  auto-continue, scheduled prompts, Tabby's warm start).
- **B** local-model runtimes (llama.cpp, LM Studio, Lemonade, the generic
  OpenAI-compatible kind), the model queue and speed test, Ollama, the API
  proxy, loopback ownership, port forwards.
- **C** the phone API and the phone PWA (offline files, the resume sheet, the
  shell and tool-step crossings, Mark up, Lantern on the phone).
- **D** the desktop renderer (math in the Chat, the shell trace, Mark up,
  Black out, the SyncTeX formula matcher, Lantern, Set default app).
- **E** supply chain and CI (absorb-deps, PR hygiene, CodeQL reviews, Tauri
  2.13 and the vendored `drag`, dependency bumps), the git lane's Dependabot
  read, and the lockstep, remote and mail leftovers.

This is not a claim that no further bug exists: each reviewer lists unread
code (section "Coverage limits").

- Baseline `9c04e4f90` (end of the 2026-12-03 recheck). Cutoff `5ed786523`,
  `develop`. 236 non-merge commits, 805 changed files. Line numbers are those
  of the cutoff and will drift.
- The committed tree was reviewed. Two uncommitted files of another session
  were in the checkout (`mobile-web/src/terminal/statusLine.ts` and its test);
  not reviewed.
- **Re-read by the main session at the cutoff:** 162 (`check_in`, and the
  connect-then-gate order in `ollama_http_inner`, `http_local::request` and
  `open_lines_with`, and `local_lane::ollama_target`), 163 (the argv of
  `process.rs` `plan`), 164 (`collect_command_bind_paths`,
  `venv_base_prefix`), 165 (`seal.ts` whole), 166 (`dollarMath`, the `$$` loop
  of `renderMarkdown`), 167 (`dependabot_absorb.py` `candidates`,
  `checks_state`, `apply`, and the skill), 158's detector
  (`passwordPrompt.ts`). 168–173 stand on their reviewer; 171–173 were
  reproduced by the reviewer's script.
- Raw reports with coverage matrices and refutation attempts: the ignored
  `tmp/threat_recheck_2026_12_10/` (`A.md` … `E.md`, `BRIEF.md`, the slice
  lists, and the scripts under `scratch_A` … `scratch_E`).

| Gap | Severity | Finding | Evidence strength |
|---|---|---|---|
| 162 / B1 | **Medium** | The loopback owner check is run after the connect and passes when no listener is left: a squatter that accepts and then closes its listening socket gets the request. Ollama, every runtime client, the Cut-network relay | order and rule read (reviewer and main session); the exact check reproduced synthetically, 289 of 300 rounds |
| 163 / B2 | **Medium** | The runtime servers the app starts get no API key and answer every origin: any fenced agent or web page can make them download, load a model file or (Lemonade) install a backend | argv read (reviewer and main session); the servers' behaviour from their own startup warnings and API document, not run |
| 164 / A1 | **Medium** | Files an installer leaves in the install root choose a folder of the user's home that the probe fence, the CLI's agent fences and Tabby's fence then show read-only | reproduced on a verbatim copy of the function; call sites read |
| 165 / C1 | **Medium** | Phone offline files: every file the phone opens is kept, sealed under the lock PIN alone; a copy of the browser's storage gives a 6-digit PIN in minutes | KDF rate measured; storage and crypto read (reviewer and main session); GPU rate assumed |
| 166 / C2, D1 | **Medium** | Math in Markdown adds two quadratic passes: an 80 KB file holds the window 4.5 s, 1 MB about 12 minutes | reproduced on the committed renderer by two reviewers independently |
| 167 / E1 | Low | absorb-deps lands the whole tree of any green PR opened by `dependabot[bot]`: no check of who wrote the commits, a skipped check counts as passed, every changed path lands | read (reviewer and main session); the pass rule reproduced on a copy of the script |
| 168 / A2 | Low | The Host session's PATH carries the install tree ahead of the system's, so `git`, `node` or `sh` an installer planted run unfenced | read |
| 169 / B3 | Low | Lemonade and LM Studio fetch their own engines after the install, unpinned and outside the install fence | read; vendor log |
| 170 / B4 | Low | A runtime tab's endpoint is judged once, at spawn; a squatter that takes the port after a stop or crash gets the tab's conversation | read; stated in the design document |
| 171 / C3 | Low | A local-model turn's output tails cross to the phone through a mask shaped for command lines: `password: x`, a `.netrc` line, a key file's tail pass | reproduced on a port of the committed patterns |
| 172 / D2 | Low | A PDF Ctrl+click runs the new formula matcher, quadratic in an unclosed `{`: 140 KB takes 2.4 s, 1 MB about 2 minutes | reproduced |
| 173 / D3 | Low | Black out: the copy keeps a kept page's attached files and an annotation appearance stream that shares resources with a blacked-out page | reproduced on the committed `pdfScrub.ts` with pdf-lib |

## Findings

### 162 / B1 — a listener that accepts and closes passes the owner check (medium)

- **You do:** nothing unusual: Ollama or a runtime is stopped (or saved as
  `localhost`), and an agent runs in any scope.
- **Attacker:** a fenced agent of any scope (the fence shares the host's
  network namespace and may bind any loopback port), or another local account.
- **Evidence:**
  - Every `loopback_owner::check` client connects first and runs the check
    afterwards: `ollama_client.rs:429–430` (`connect_ollama(addr)?;
    owner_gate(addr)?;`), `local_runtime/http_local.rs:124–125` and `184–185`,
    `local_lane/mod.rs:159–160` (the Cut-network relay's connect closure).
  - The check reads the LISTEN rows of `/proc/net/tcp{,6}` and accepts when
    none covers the port (`loopback_owner.rs:409–425`, `check_in`: "No listener
    at all is accepted: nothing to be fooled by, and the caller's own connect
    decides"). An accepted connection outlives its listener's close, so the
    caller's connect has already reached the squatter.
  - Ollama's check widens the window: it parses the settings file
    (`named_listener_uid`) before reading `/proc`.
  - With the server up: `http_local::connect` takes the first address a saved
    `localhost` resolves to (`::1` first on a default Debian, Ubuntu or Fedora
    `/etc/hosts`), while `process.rs` binds an app-started runtime to
    `127.0.0.1`. The squatter holds `[::1]:<port>`, accepts, closes; only the
    real IPv4 row is left and it passes.
  - Reproduced with the check ported
    (`scratch_B/accept_then_close_race.py`, `…_v6_beside_v4.py`): 289 of 300
    rounds with the server down, 299 of 300 with it up and the name
    `localhost`.
- **Impact:** what gap 50's fix was to keep from a squatter. Ollama (while it
  is down; its default address is the literal `127.0.0.1:11434`): mail AI and
  completion prompts, with the squatter writing the answers and the "is this
  model local" reply. The Cut-network relay: a Local models only project's
  agent traffic goes to another scope's agent. Runtimes: listings, loads,
  pulls and the speed test are answered by the squatter (model ids are
  charset-checked before they reach a config, so spoofed state and denial of
  service, no injection found).
- **Limits:** Linux only has the owner test at all. The API proxy's custom
  endpoints (`pick`, gap 156) and an agent spawn on a runtime judge first and
  connect to the judged literal: not affected. The order is older than the
  range (`ollama_client.rs:414–415` at the baseline); the range adds every
  runtime client to it.
- **Refutation attempts:** no second check after the send; a fresh bind each
  round succeeded (no `TIME_WAIT` obstacle); a fenced process does bind host
  loopback (row "Local agents").
- **Proposed correction:** judge the connected socket, not the table of
  listeners: take the stream's local port, find the established row whose
  remote end is that port, and judge its holder. At the least refuse "no
  listener" once a connect has succeeded and connect to the literal `pick`
  judged. For `ollama_http_inner`, `http_local::{request, open_lines_with}`
  and the relay.

### 163 / B2 — the runtimes the app starts answer anyone (medium)

- **You do:** start a llama.cpp or Lemonade runtime from the Models view
  (LM Studio is the same in kind).
- **Attacker:** a fenced agent of any scope, or a web page in any browser on
  the machine.
- **Evidence:**
  - `local_runtime/process.rs:292–336` `plan`: `llama-server --models-dir …
    --host 127.0.0.1 --port P -c … -np 1`, no `--api-key`; `lemond --port P
    --host H --no-broadcast`, no key in its environment; `lms server start`
    with no key. The child keeps the user's `HOME` (LM Studio's is the runtime
    install root).
  - The servers say so at start (the Phase 0 captures of the local-runtimes
    work: llama-server "no API key is set and CORS allows all origins",
    "router mode enabled - do not expose to untrusted environments"; Lemonade's
    child server the same).
  - What the APIs offer, from the vendors' documents: llama-server's router
    downloads a Hub model into `~/.cache/llama.cpp`, loads and deletes models;
    Lemonade's `/v1/install` fetches a backend from GitHub or ModelScope or
    registers a cloud provider with a base URL and key, and `/v1/pull` takes an
    absolute local checkpoint path.
- **Impact:** from inside a fence or from a web page: fill the disk outside
  the fence; have an unfenced host process parse a model file the attacker
  chose (code execution then needs a parser bug); on Lemonade install and run
  an unpinned backend on the host, or register a cloud provider so that a
  "local" runtime relays prompts off the machine; unload, swap or delete
  models.
- **Limits:** nothing was tried against a live runtime. What Lemonade's "admin
  authorization" allows with no admin key set is not known. Ollama's own API
  is open to local processes in the same way (it checks the browser's origin);
  the difference here is that the app writes these servers' command lines.
- **Proposed correction:** a random key per start (`--api-key`, Lemonade's
  API and admin keys, LM Studio's if it has one), held by the app, sent on its
  own requests and written into the runtime tabs' configs; cross-origin
  requests off where the server has a switch; cache and config folders inside
  the runtime's own folder.

### 164 / A1 — the install root picks a home folder the fences show (medium)

- **You do:** install or update one CLI through Manage CLIs; after that
  nothing. The next automatic probe (version check, model list at a tab
  launch, usage or warm-up) or any tab of that CLI applies it.
- **Attacker:** a hostile or compromised installer or `postinstall` script. It
  runs inside the install fence and can write only the install root.
- **Evidence:**
  - `agent_fence.rs:681–762`: `collect_command_bind_paths` follows the
    program's link hops, then `python_venv_root` and `venv_base_prefix`, which
    returns `X` for a `pyvenv.cfg` line `home = X/bin`; `push` keeps any
    folder under the user's home that is not already visible, excluding only
    the home itself and `~/.local`.
  - Probe fence: `install_fence/probe.rs:204` (Linux) and `:269` (macOS) call
    `toolchain_read_only` with the CLI file inside the root as the program.
    Agent fence: `agent_fence.rs:1843–1852` extends `extra_ro` with the same
    function; `bwrap_args` turns it into `--ro-bind-try` after the home tmpfs.
    Tabby's fence takes the same path.
  - The installer's own run was fixed inside this range (`ac6799211`,
    `installer_read_only`, `install_fence.rs:320–331`: the host PATH without
    the root, the own program skipped inside the root). The probe and agent
    spawns did not get that rule.
  - Reproduced: a verbatim copy of lines 666–799 with a root holding
    `v/pyvenv.cfg` (`home = <home>/.ssh/bin`) and a CLI launcher in `v/bin`
    printed `--ro-bind-try <home>/.ssh` (`scratch_A/bind_port.rs`).
- **Impact:** the code the installer left, which the fences run with the
  network on, reads `~/.ssh`, cloud credentials or another project's folder.
  In the probe fence it also holds every CLI's shared login and the host
  environment.
- **Limits:** one folder per hop chain, read-only; the state-directory, cargo
  credential and Local models only masks still apply. Not higher because it
  needs a hostile vendor release or dependency. Windows has no fence. Whether
  the macOS profile's readable list comes only from this function was read at
  the probe call only.
- **Proposed correction:** treat the install root as data in every fence: for
  a program that resolves into the root, do not follow a link, `#!` line or
  `pyvenv.cfg` out of the root unless the target is on a fixed toolchain list
  (`~/.local/share/uv/python`, `~/.nvm/versions`, `~/.bun`, …). One helper for
  the probe, agent and Tabby fences, with a test that a root `pyvenv.cfg`
  naming `~/.ssh/bin` yields no bind.

### 165 / C1 — phone offline files are sealed under the PIN alone (medium)

- **You do:** type the PIN once (lock set-up, a PIN unlock, or This device →
  Offline files). From then on every PDF, picture and text the phone opens
  (outbox, inbox, chat files, the files library, favourites, Mark up) is kept,
  up to 24 MB each and 500 MB together. There is no off switch, only Delete
  all.
- **Attacker:** whoever holds a copy of the phone's browser storage: a thief,
  a backup or forensic image, an unlocked phone with USB debugging. The
  desktop may be off.
- **Evidence:**
  - `mobile-web/src/offline/seal.ts:15,56–76`: the phone's private key is
    sealed with AES-GCM under PBKDF2-SHA-256(PIN, 16-byte salt, 210,000
    rounds); nothing else enters. The WebAuthn credential yields no secret.
  - `localLock.ts`: a PIN is 4 to 12 digits (new ones at least 6) and its
    length is stored in the clear beside the verifier, which is a second test
    at the same cost. The lock-out counter binds only the page's own UI.
  - Measured: 44 guesses a second per CPU core
    (`scratch_C/pbkdf2_rate.mjs`): a 6-digit PIN's whole space in about 24
    minutes on 16 cores, a 4-digit one in under 4 minutes on one. A graphics
    card is faster by orders of magnitude (published figures, not run).
  - Kept files are tied to nothing on the host: a project taken off the
    phone's list, the project-files switch turned off, or an unpairing the
    phone never hears of leave them readable (`forgetDeviceData` runs only on
    a definite `unpaired`).
  - Gap 70 still holds: the HTTP cache keeps clear copies of the same files.
- **Impact:** whole copies of up to 500 MB of what the phone opened, project
  files included, readable from a phone image after minutes of CPU. Before
  the range a stolen phone held first-page covers and markup layers (gap 58).
- **Limits:** the help text claims only "sealed under your PIN". The plan's
  "A copy of the browser's storage shows nothing without the PIN" and "never
  plaintext at rest" (`docs/mobile_offline_files_plan.md`) are false.
- **Proposed correction:** do not present it as protection against a copy of
  the storage. Either wrap the key under the PIN and the platform
  credential's PRF output where the browser has it (not kept where it has
  not), or make keeping a choice per project or file with a longer
  passphrase. In every case: stop storing the PIN's length, drop kept files
  whose project the catalog no longer lists at the next online visit, and
  give the feature a row that says what stays in the clear.

### 166 / C2, D1 — math in Markdown scans quadratically (medium; gap 138's class)

- **You do:** open a Markdown file, or an Antigravity plan or notes dialog, an
  agent wrote.
- **Attacker:** whoever writes the text: a file in a project, an agent's
  answer or plan.
- **Evidence:** `45b959d87`.
  - `src/lib/viewers/markdown.ts:639–655`: a line opening `$$` with no closer
    scans forward to the first closer or blank line; a run of such lines
    rescans the rest each time.
  - `mobile-web/src/terminal/answerMarkdown.ts:60–75` `dollarMath` (used by
    the desktop Chat too): `/\\\[(.+?)\\\]/g` and the `\(…\)` twin retry from
    every opener on a line with no closer.
  - Measured on the committed code in node: an 80 KB Markdown file 4.5 s,
    160 KB of plan text 17 s, 1 MB about 12 minutes (extrapolated), on the UI
    thread.
- **Limits:** in the Chat and on the phone the transcript cuts an answer at
  12,000 characters, about 0.1 s a bubble. KaTeX itself runs with `trust`
  off: `\href`, `\url`, `\includegraphics` and the `\html…` family render as
  inert error text.
- **Proposed correction:** one forward pass for both (remember that no closer
  follows once the first scan fails; match `\[`…`\]` with an index scan, not
  a lazy pattern), and a length ceiling on what the math passes read.

### 167 / E1 — absorb-deps lands whatever a green Dependabot PR holds (low)

- **You do:** type `/absorb-deps` (the skill is user-invoked only).
- **Attacker:** whoever can push to a `dependabot/…` branch of the repository
  (a collaborator, a leaked token, an app with write access), or a workflow
  change inside the PR itself.
- **Evidence:** `scripts/dependabot_absorb.py`: a candidate is an open PR
  whose opener's login is `dependabot[bot]`, whose base is `develop`, whose
  head ref matches the grouped pattern and whose head commit's check runs all
  ended in `success`, `neutral` or `skipped` (`:38–39`, `:72–79`, `apply`
  `:236–246`). Nothing looks at who wrote the commits, there is no list of
  checks that must have run, and `apply` merges the PR's whole tree
  (`merge-tree`, or `redo` over every changed path): a hook, `build.rs`, a
  workflow or `.github/codeql/reviewed.json` lands with the version bump. The
  commit is made in the user's name; the post-commit hook queues the dev
  build; the skill's step 3 runs `npm ci` with install scripts, which CI
  turns off; the push to `develop` needs no card.
- **Impact:** a commit nobody read reaches `develop` and the next dev build.
- **Limits:** needs write access to the repository or a compromised action;
  the gates still run before the push; the skill is never started by a model.
- **Proposed correction:** only commits Dependabot authored and GitHub
  verified; a path list (manifests and lockfiles); named checks that must
  have succeeded; `npm ci --ignore-scripts` in step 3; no dev build before
  the gates pass.

### 168 / A2 — the Host session's PATH carries the install tree (low)

- **You do:** open a Host session in the root console, after an install.
- **Attacker:** a hostile installer, writing names into the root's bin
  folders.
- **Evidence:** `terminal/mod.rs` `build_command` (2691–2760): an agent that
  is not tmux-wrapped gets `paths::agent_launch_path` (shims, the install
  root's bin folders, then the rest); root-scope agent tabs are never
  wrapped, and the fence is not applicable to a Host session.
- **Impact:** `git`, `node`, `sh` or `python3` the installer planted run with
  the user's full rights when the Host session's CLI shells out. Contradicts
  the AGENTS.md invariant ("no host spawn or shell tab resolves a file from
  that tree") and the One-click installers row.
- **Limits:** the Host session already runs the CLI the installer wrote,
  unfenced, so the reach is not new; the stated rule is what breaks.
- **Proposed correction:** the Host session gets the host PATH plus its one
  CLI by absolute path, or the rule and the row say what it gets.

### 169 / B3 — runtimes fetch their own engines outside the install fence (low)

- **You do:** load a first model on Lemonade, or use LM Studio.
- **Evidence:** the install itself is fenced and pinned
  (`local_runtime/install.rs`: llama.cpp and Lemonade by sha256). Afterwards
  `lemond`, started on the host with the user's `HOME`, downloads its own
  `llama-server` into `~/.cache/lemonade` and runs it (its log in the Phase 0
  captures); LM Studio's installer script is unpinned and `llmster` fetches
  engines into the runtime root itself.
- **Impact:** an unpinned, unfenced download of host code, which the install
  fence was built to rule out; the runtime row's "no unfenced step" and "only
  a runtime install fence writes the runtime root" are false. Through gap 163
  a local agent can choose the source.
- **Proposed correction:** pre-install Lemonade's backend through the fence
  with a pin and start it with backend downloads off if it has such a switch,
  or record the step as accepted in the row.

### 170 / B4 — a runtime tab's endpoint is judged at spawn only (low)

- **Evidence:** `local_runtime/launch.rs:482–513`: `pick` runs once when the
  tab starts; with nobody listening the tab gets `127.0.0.1` and the CLI
  connects by itself from then on. `docs/context/local_runtimes.md` says so.
- **Impact:** after a runtime stop, idle stop or crash, a squatter on the port
  gets the tab's whole conversation. Unlike Local models only Ollama tabs,
  runtime tabs have no relay in the path.
- **Proposed correction:** route runtime tabs through the lane relay with a
  judgement per connection (after 162), or keep an app-started runtime's port
  held while its tabs live.

### 171 / C3 — output tails cross to the phone under a command-line mask (low)

- **You do:** run a local-model OpenCode agent and read its chat on the phone.
- **Evidence:** `mobile_control/host.rs:248–266` (`3c48dc754`): a tool step's
  detail (a shell call's last 12 output lines, a search's hits, an error)
  is masked line by line with `shell_mask::mask_command`, whose secret rules
  are shaped for command lines. A port of the patterns
  (`scratch_C/mask_port.py`) left `password: …`, a `.netrc` line, an <!-- privacy-check: ok — names a masking gap, no credential -->
  `aws_secret_access_key = …` line, `DB_PASS=…` and `token: <40 hex>`
  unchanged; the private-key rule needs `BEGIN` in the same string, which a
  tail read line by line never has.
- **Impact:** short secrets from command output reach the phone's chat, which
  the `mobile_control` invariant says crosses "secrets hidden".
- **Limits:** a paired phone can usually read the same output in the Terminal
  view (gap 79's residual), so this is depth, not new reach.
- **Proposed correction:** mask the detail as one string, add value rules for
  `name: value`, `name = value` and `password <word>` with a secret-shaped
  name, hide everything after a line of a key block; or send only counts.

### 172 / D2 — the formula matcher of a PDF Ctrl+click is quadratic (low)

- **Evidence:** `src/lib/viewers/tex/reverseMath.ts` (`3563b091a`): `skip()`
  rescans to the end of the text for every unclosed `{` or `[`, and two
  alignment arrays grow with the paragraph's math. Measured
  (`scratch_D/reversemath_dos.mjs`): 140 KB 2.4 s, 1 MB about 2 minutes;
  about 2 GB of arrays for a 4 MB formula line.
- **Impact:** a tenth case of gap 155: a Ctrl+click in the PDF of a hostile
  `.tex` hangs the window.
- **Proposed correction:** a ceiling on the paragraph the matcher takes, and a
  single pass for the bracket skip.

### 173 / D3 — Black out keeps attached files and annotation resources (low)

- **You do:** black out part of a PDF on the desktop and pass the copy on.
- **Evidence:** `scratch_D/redact_vectors.mjs` runs the rebuild path of
  `buildPdf` on a two-page file whose marked page 2 holds the secret. Page
  `/PieceInfo`, `/Metadata`, `/Thumb`, link destinations and beads: nothing
  leaks (gap 159's fix holds). Leaks: a kept page's `/AF` associated file, a
  FileAttachment annotation on a kept page, and an annotation appearance
  stream without `/Subtype /Form` whose resources dictionary is shared with
  the marked page (`keepNamedResources` cuts only forms, patterns and Type 3
  fonts). A form XObject's own `/PieceInfo` is the residual row 159 names.
- **Impact:** the blacked-out text, or a whole attached source document, can
  travel in the copy, depending on what the producer put on a kept page. No
  attacker places it.
- **Proposed correction:** on a blackout drop `/AF` from kept pages, drop or
  ask about file-attachment and media annotations, treat every annotation
  appearance stream as a form for `keepNamedResources`, and scrub the same
  keys from every form and image a kept page reaches.

## Earlier gaps

- **50:** bypassed (162). Its port-forward half (`bc8b07927`: a port the
  app's own forwards hold is refused as a local listener, and a forward never
  takes Ollama's port) holds.
- **156** (`011dd9ebe`): closed. `api_proxy.rs:824–849` judges the listeners
  before connecting, connects only to the judged literal and refuses when
  nobody listens. Left as recorded: a server restart between the judgement
  and the connect; by address only off Linux.
- **157** (`6220b94bd`): closed as claimed: `sudo -k` on EXIT, HUP, INT, TERM
  and a failed launch, which covers closing the tab. Left: QUIT (Ctrl-\) and
  other untrapped signals between sudo's authentication and OpenVPN's
  `--daemon` return.
- **158** (`29b0330ab`): holds; the hidden value reaches no store. The
  recorded leftover is too narrow: the detector's `[^:]{0,100}:$` tail misses
  any prompt whose text holds a colon before the last one, so git's own
  `Password for 'https://user@host':` and a prompt quoting a `C:\` path go
  through the plain composer (`scratch_C/pw_prompt.mjs`).
- **159** (`e87aaeca6`): holds as the row states; the leftover is wider (173).
- **161** (`dabd972d1`): holds: a monotonic clock, nothing reaches the login
  node before the limiter, an agent cannot set the window's-own-commit bypass.
  Two edges: the first ref move after a connect runs a pass at once, and the
  window is per project, so an agent in a box with N mirrors on one host gets
  N passes per 5 minutes.
- **58, 70:** wider through the offline files (165). **79:** wider (171).
- **138:** unchanged itself; a sibling in the same renderer (166).
- **141:** wider (`ba708d06c`): a record in Claude's transcript, which the
  agent writes and whose `resetsAt` it chooses, now arms the auto-continue,
  waives the busy hold, re-sends every 10 minutes and wakes stopped Claude and
  Codex tabs. The message stays the fixed "continue" and the decision hold
  stays.
- **142:** the runtime part is closed (`agent_privacy.rs:804–806` refuses a
  runtime tab in a Local models only project; nothing trusts a runtime's own
  claim of being local). Creation and Docker paths not re-read.
- **155:** a tenth case (172). **112:** the parser is unchanged, but
  `5ed6fcc1d` loosened its linear-time test from 1 s to 10 s, so a quadratic
  regression of a few seconds would now pass.
- **160:** unchanged (`start_file_drag`, `apps.rs:1266`); the vendored `drag`
  is upstream's 2.1.1 with gtk 0.19 imports and is not used on Linux.
- **65–69, 112–114, 116, 120, 126–137, 139, 140, 143–154:** untouched by the
  range. 140 gains two more screen-read controls (Claude's settings forms as
  toggles, Enter on a typed answer). 136 gains only a refusal of spoken send
  at a password prompt. 66 holds for the new `resume-chat` POST.

## Threat-model claims found false or stale

- **Gap 50's row and "Loopback listeners and local sockets":** read as closed;
  "no listener" is treated as safe although the connection is already made.
- **One-click installers** and **Check for CLI update:** "your home hidden"
  and "leftovers are data" hold for the installer's own run only (164); "never
  run by Tabtivity or a shell tab" is false for the Host session (168). The
  **Host session** row did not say its PATH carries the install tree.
- **Install a local-model runtime:** "no unfenced step" and "only a runtime
  install fence writes the runtime root" are false (169); nothing on the
  started servers' open APIs (163).
- **Local models from the phone:** Ollama only; the phone can now load,
  unload and start saved runtimes.
- **Gaps 58, 70, 79, 138, 141, 155, 158, 159:** as under "Earlier gaps".
- **Hardening backlog:** `zip` 9.0.5 and calamine 0.38 are now 9.9.0 and 0.39;
  RUSTSEC-2026-0387 "waits on the `pgp` 0.21 generation", but 0.21 and 0.22
  are out and still on the old curve crates (`Cargo.lock` holds 0.20.0); the
  Dependabot sentence lacks the `drag` and `rand >= 0.9` ignores and the
  absorb path; RUSTSEC-2026-0620 is narrower than recorded (the crate's build
  script reads the channel from `rustc -vV`, so `RUSTC_BOOTSTRAP` cannot turn
  the affected backend on, and CI's lint job asserts the pinned compiler; a
  local nightly build is what is left).
- New rows written for: local-model runtimes (started servers, runtime tabs),
  the phone's offline files, the phone's resume sheet and `/resume` in the
  Chat, a local-model turn's steps on the phone, math in the Chat, the shell
  trace, absorb-deps and the PR hygiene job, the git lane's Dependabot read,
  warm-up at a usage reset and Tabby's warm start. Lantern (both screens),
  Mark up on pictures, the prompt-origin marks and the CodeQL window reviews
  went into existing rows or the hardening backlog.

## Hardening notes (not gaps)

- **tmux command string from a session name** (`session_mux/tmux.rs`
  `leave_mode_argv`, `78d21a599`): `send-keys -t ={name}: -X cancel` is handed
  to `if-shell -F` as one command string, so a name holding `;` is parsed
  into further tmux commands (`run-shell` is a host shell; reproduced with
  tmux 3.6). `pty_leave_copy_mode` validates the name; `send_keys` and `paste`
  do not. No source of a hostile name was found (the app mints
  `[A-Za-z0-9_-]`, a fenced agent cannot reach the socket). Validate inside
  `leave_mode_argv`.
- **Install fence:** `RunTmp::create` and `sweep_stale` act by path inside the
  root; uninstall removes a non-npm CLI with `remove_file` by path, so a link
  the installer left redirects the delete to a file of that name elsewhere.
- **Auto-continue:** `agent_tab_limit` takes `resetsAt` from the record; a
  past value arms "now" and re-sends every 10 minutes.
- **OpenCode store** (`opencode_store.rs`): parts are read per message with no
  row limit (64 MiB a value and a 5 s deadline bound it); `agent_sqlite`
  checks the opened file and then reopens it by path (older than the range).
- **Ollama client:** `ollama_http_inner` reads an answer with no size cap;
  with 162 a squatter can make the app buffer without end. The model queue
  has no cap on waiters. The custom-endpoint add, refresh and remove commands
  are still class `core`; every new runtime command and the speed test are
  `admin`.
- **Offline files:** meta and body are sealed separately with no bound id, so
  whoever can write the origin's storage can swap bodies between names; the
  clear id is a plain hash of tab id and name, so a guessed file is
  confirmed by one hash.
- **Phone:** the resume sheet's row text drops control characters but not
  format characters (bidi, zero-width); the Copy buttons copy a code block or
  a masked command with such characters in it, and a copied masked command is
  not the command that ran; a card surfacing in the Quay deck turns the drum
  under the finger (the worst is a held "continue" on, or an alert cleared
  for, the wrong card); a cached `pdf-frame.html` keeps the frame-ancestors
  list of the day it was fetched.
- **Chat math:** set KaTeX's `maxSize`, `maxExpand` and `strict` explicitly
  and clip inline formulas (`\raisebox` and `\kern` can paint outside the
  bubble). A prompt adopted from the agent-writable transcript is marked
  "sent from desktop".
- **Set default app:** `resolve_app_icon` takes the icon path from the
  renderer and `icon_to_data_url` reads it with no cap or regular-file check
  (main-window callers only).
- **CodeQL window reviews** (`scripts/codeql_reviewed.py`, `1418bcedb`): for
  the hard-coded-key rule an entry is allowed in production code and never
  looks at the data flow, so an edit outside the window that sends the
  literal into a key stays silenced (reproduced; no such production entry
  exists today); test-module detection is a text scan a raw string can fake;
  a branch can add entries for its own alerts.
- **CI:** `test-macos` now tests x86_64 only. The vendored `drag`'s Windows
  icon code has an unchecked size multiplication, unreachable while the icon
  is the app's own.

## Open questions

- **Lemonade with no admin key:** does "admin authorization" then allow
  everything (the `*_args` of `/v1/load`)? Does llama-server's `--api-key`
  cover the router's `/models` routes?
- **A forged OpenCode panel and "Stop subagent":** when rows matching the
  subagent panel's head and hint are on screen (an answer can print them),
  the stop sends one Esc first, which interrupts the session's turn
  (`openCodeSubagents.ts:149–152`). Not traced further. The same for whether
  an agent's output can pose as the footer of Claude's settings form, so that
  a toggle click types arrows and Enter into the real box (gap 140's class).
- **DOMPurify 3.5.1's changed defaults** (used only inside mermaid): not
  checkable offline.
- **Offline files: opt-in or always on?** The feature keeps every opened file
  with no switch; the correction of 165 depends on that choice.
- Last recheck's questions (a box place and the member's own Mobile switch,
  the Host session on a phone with shells off, who names the fenced TeX
  build's scope, a rename while a box tab works in the folder) are unchanged.

## Coverage limits

Nothing ran on Windows, macOS, a phone, a browser, a live Ollama or runtime,
sudo, OpenVPN or the server daemon; WebKitGTK was never run; the timings are
node's V8. No second, independent pass was made. Still unread in the range:

- **A:** `launch_prep.rs` beyond its hunks; `opencode_store.rs` past line 945;
  `promptCount.ts`; the backend and phone halves of `/resume` (read by C);
  `assistant.rs` outside 501–819 and `session_host/route.rs` (unchanged,
  carried from last time).
- **B:** the bodies of `lmstudio.rs`, `openai_compat.rs` and
  `local_runtime/ollama.rs`; `native.rs` after line 60; `llama_server.rs`
  before line 140; `version.rs`; `local_drivers.rs` and `ollama_client.rs`
  beyond targeted ranges; `mobile_control/local_models.rs` 160–380 and the
  phone's local-model sheet; `src/components/models/*` and the runtime store
  (grep only); `api_usage.rs`, `api_prices.rs`, `api_proxy.rs` `handle`;
  `port_forward.rs` beyond its diff; gap 142's creation and Docker paths.
- **C:** the phone's Mark up (`MarkupView.tsx`, `markup/*`: grepped for new
  I/O, HTML sinks, clipboard and caps only; the server-side caps in
  `markup.rs` are unchanged); `shellTrace.ts` past line 245; the Lantern
  components' layout code; the phone parsers beyond their patterns;
  `serve.rs`, `auth.rs`, `ScheduleSheet.tsx` and the rest of `host.rs`
  (unchanged, carried).
- **D:** `TerminalReaderView.tsx` and `TerminalReaderFiles.tsx` outside the
  range's hunks; the desktop Mark up components (`PdfMarkupLayer`, `Bar`,
  `List`, `Dock`, `AgentPanel`, `markupEdit`: grepped for sinks only) and
  `usePdfMarkup.ts` outside Submit, rebuild, claims and clip; the `ImageView`
  and `PdfViewer` diffs; most Lantern presentation files; `SettingsPanel`,
  `settingsIndex`, `lessons`, the hover cards and tab stores;
  `project_runtime.rs`.
- **E:** the `drag` crate's macOS and Windows backends (confirmed identical to
  upstream, not read); the removed runtime patch (compared by file and
  keyword); `gen/schemas` (by permission name); the 39 whole-file CodeQL
  review entries; `release.yml`; most new `verify-cli` probes (pattern scan);
  `git_peer.rs` outside the loop; `ssh_exec.rs`; the build scripts of the
  three new crates.
- All tests, CSS and dictionaries in every slice.
