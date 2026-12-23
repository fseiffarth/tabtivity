# Full threat reanalysis — 2026-12-23

A full re-audit of Tabtivity as the code stands at `cdc8abfad` (clean tree),
by area, not by commit range. The gaps are 189–359 in
[`threat_model.md`](threat_model.md) ("Gaps found 2026-12-23"), the todos
#2528–#2627 in `todo/group-o-security.md`. The reviewers' own reports,
with every path, measurement and proposed fix, are in
[`threat_recheck_2026_12_23_reports/`](threat_recheck_2026_12_23_reports/).

## Result and scope

- **Who read:** 20 read-only reviewers, one area each (the list is the
  reports folder). 19 of them made a second pass over what their first pass
  had left unread. The main session coordinated, merged duplicates and re-ran
  or re-read the evidence for the high gaps (see "What the main session
  checked").
- **Result:** 8 high, 71 medium, 92 low; 171 gaps after
  merging findings two reviewers reported alike. The eight high ones were
  fixed the same day (see "Fixed afterwards"), not live-verified; the rest
  is open.
- **How:** code reading, plus small standalone checks in scratch folders
  (git 2.53.0, tmux 3.6, Node, Python, a local OpenSSH pair, a browser for one
  cookie test). No build, no test run, no gate run by the reviewers. The app
  was never started, nothing ran on macOS or Windows, and no real account,
  host or phone was contacted.
- **"Confirmed"** in a row is the reviewer's word for "every step read in
  code, or shown by a synthetic check". It never means run in the app.

The high gaps in one line each:

- **189** A fenced agent stages a nested repository; the 12-second
  background `git status` runs that repository's filter program on the host.
- **190, 191, 192** Three ways a received folder with its
  own `.git` gets a program run at the first background `git status`: a
  pointer file the cleaner parses differently from git, a planted
  `config.lock`, a partial-clone config.
- **193** `git worktree repair` at project open writes a `.git`
  pointer into a folder outside the project; plain git there then runs the
  project's program.
- **194** Background lockstep overwrites or deletes local files that
  are ignored or untracked, and records nothing.
- **195** A host folder spelled `.GIT` lands in the mirror's real
  `.git` on a case-insensitive disk (plausible, not run).
- **196** On macOS a fenced agent can take over the default tmux
  socket in the shared `/tmp` (plausible, not run).

## What the main session checked

| Gap | Check | Result |
|---|---|---|
| 194 | Re-ran the reviewer's script; read `services/git/git_peer.rs:1962` | git replaced an ignored `.env` and swapped an ignored folder for a file, exit 0, empty audit list; the call has no `--no-overwrite-ignore` |
| 189, 190, 191 | Re-ran the reviewer's script with the pinned options; read `git_hardened.rs` `HARDENED_CONFIG`, `git_args`, `git_command` | the planted program ran in each case; nothing in the runner names submodules or lazy fetch |
| 193 | Re-ran the reviewer's script; read `brand_migration/project.rs:164-185` | the outside `.git` pointer appeared, and a plain `git status` below it ran the planted program; the app's own hardened status there did not |
| 195 | Read `sync_pool.rs:201`, `:237`, `remote_sync.rs:336-345` | exact-name compare with `.git`; the case check returns early unless Windows |
| 196 | Read `tmux_local.rs:91-97` | the desktop passes `-L` in server mode only; the rest rests on the reviewer's reading of the sandbox profile |
| 242 | Read `mobile_control/web_client.rs:636-648`, `:963-967` | the cookie has no port binding and alone finds the session |
| 243 | Read `mobile_control/host.rs:7460-7466`, router layers at `:10239-10247` | `body: Bytes` is taken before `authenticate`; no auth layer in front |
| 197 | Read `schema/settings.rs` `DEFAULT_AGENT_FENCE_PATHS` | `~/.config/git` is in the default list, so git's credential file below it is shown |
| 202 | Read `services/agent/agent_home.rs:437-442` | the marker is tested with `is_file()` and then written with `std::fs::write` by path, after the seeding in between |
| 203 | Searched the git runner and the push lane | nothing sets a graft file or turns the commit-graph off for the ancestor test |
| 225 | Read `mobile_control/scheduler.rs:228-249`, `:612-661`; searched for callers of `Runner::screen` | the delivery loop decides from the turn record and quiet time; the only screen check sits in `host/server_bridge/helpers.rs:77`, not on this path |
| 210 | Read `commands/tex.rs:1408-1416` | the clicked build runs `latexmk` on the host outside the fence path; the latexmk rule itself was not re-run |

Every other gap stands as its reviewer reports it. No area had an independent
second reviewer. The only independent confirmations are the findings two
reviewers reached separately: 189 (git, secrets), 204 (git,
secrets), 206 (git, TeX, secrets), 194 (sync, git), 215 and
216 (sync, TeX), 228 (MCP lanes, local models), 244 (phone,
fence), 296 and 297 (fence, secrets, SSH), 277 (viewers,
phone), 269 (perimeter, text viewers), 339 (phone app, text
viewers), 323 (sync, text viewers).

## Earlier gaps whose status changed

| Gap | Recorded | Now | Why |
|---|---|---|---|
| 2 | fixed | holds for hooks; its wider claim is false | 189–192 |
| 3 | fixed | incomplete for case variants | 195 |
| 15, 61 | fixed | can be walked around | 190 |
| 35 | fixed | holds, except with a local rsync before 3.2.5 | 321 |
| 37 | fixed | does not hold | 281 |
| 38 | fixed | holds for app windows; the live-page gate misses frames on Windows | 263 |
| 43 | fixed | holds; a user's own prefix-less tmux binding is another way in | 244 |
| 49 | fixed | reopened | 224 |
| 50 | fixed | incomplete: the clean-up misses some tabs | 307 |
| 59 | fixed | needs a caveat if a foreground Funnel is not seen | 332 |
| 62 | fixed | the preview half can be pushed out of force | 269 |
| 70 | open, "narrower" (2026-12-17) | that note does not hold | 338 |
| 74 | fixed | holds at import, walked around through the archive | 218 |
| 86 | fixed | holds for manual pulls and the export; background passes are unbounded | 239 |
| 102 | fixed | weaker: a commit can be hidden from the card again | 203 |
| 113 | open | wider: opening the review lays out every copy before approval | report 03 |
| 124 | fixed | holds for automatic builds; a pressed Build runs commands too | 210 |
| 125 | fixed | does not cover folders | 276 |
| 126 | open, medium | wider; with a hostile host it reaches code outside the fence | 207, report 13 |
| 127, 146 | open | wider: Mark up rounds and more unbounded readers | reports 03, 07 |
| 129 | mostly fixed | both leftovers remain | report 20 |
| 130 | open | wider: copy source, import target, FIFO | report 05 |
| 132 | open | wider: more config shapes count as harmless | 214 |
| 135 | open | wider: Copilot too | 296 |
| 141 | open | wider: "continue" can repeat about every two minutes; the phone has the same card | reports 07, 08, 17 |
| 147 | open | worse: the marker write can empty any file of the user | 202 |
| 150 | open | needs no click on a host whose login shell is fish (modelled, not run) | report 14 |
| 155 | open | more cases | 262, 280, 283 |
| 158 | fixed with leftover | misses more prompts than recorded | 340, report 20 |
| 164 | fixed | holds; model rows 721 and 728 still call it open | report 06 |
| 166 | fixed with leftover | the leftover ("KaTeX's own limits") is now its own gap | 258 |
| 171 | open | wider: the phone's Board uses the same mask | report 15 |
| 175 | fixed | the ssh folder is fixed on paper; the class is open | 196 |
| #868 (VPN profile residual) | recorded | wider | 254 |

Found unchanged and still open by the reviewers who re-read them: 67, 68, 69,
70, 72, 73, 112, 114, 116, 120, 131, 134, 137, 139, 140, 143, 144, 145, 148,
149, 151, 152, 153, 154, 160, 167, 168, 169, 170, 172, 173, 174, 177, 178,
179, 180, 181, 183, 184, 185, 188. The fixes the reviewers re-read and found
in place are listed in each report's "Status of recorded gaps" table.

## AGENTS.md invariants found broken

- **Destructive background git and sync moves record through `local_loss`:**
  broken by 194, 237, 238 and 326.
- **A CLI typed into a shell tab runs fenced:** broken on a stock
  Ubuntu/Debian profile (231).
- **`kill_all` reaps the whole subtree:** not at a clean quit for tmux-backed
  tabs (313).
- **A store never pairs "read or default" with a write of the same file:**
  13 sites (290), `local_loss.json` among them, plus
  `shared_calendar.rs:128` and `calendar_alarms.rs:126` (report 18).
- **`project.json` is opened only through the guarded helpers:** raw reads at
  `commands/project_transfer.rs:1637` (220) and `git_publish.rs:244`.
- **Local git never runs repo-configured programs unhardened:** the runner is
  used everywhere, but what it pins is incomplete (189–192,
  204, 205).
- **What crosses to the phone is masked:** the masker misses common secret
  shapes (334), and the login account crosses (335).
- **Tabtivity never edits another app's config:** `ensure_vibe_ollama_model`
  (`commands/ollama.rs:4340`) would; nothing calls it (report 10).
- **Installers, updates and probes run only through `install_fence`:** holds
  on Linux and macOS for agent CLIs, except a host-copy `npm uninstall -g`,
  the clicked terminal fallback and Codex's prefetch (198); Ollama's
  own install script runs on the host with root (report 10).

## Coverage limits

- **Reviewer 04's second pass was stopped** by the model's safety filter
  before it wrote anything. Unread in that area: most of `launch_prep.rs`,
  the rest of `sandbox.rs`, the TeX highlighter, `shellScriptRun.ts`, the
  remote scaffold, most deck presenter files; the table of every host spawn
  fed by project content was not made; gaps 22 and 164 were not re-audited
  there.
- **Each report ends its coverage section with what it did not read.** The
  larger leftovers: the phone app's `api.ts` and Calendar editor (17); test
  modules almost everywhere; `mail_crypto.rs` and the proxy tests (09);
  `textSelection.ts` and the rest of `ssh_exec.rs` and `scheduler.rs` (11);
  managed oMLX beyond a spawn search (06); the remaining `verify-cli` probes
  (20); not every one of the 690 core commands' bodies in server mode (19).
- **One reader per area.** No finding had an adversarial second reader, and
  the main session checked only the rows in the table above.
- **No macOS or Windows run.** Every finding marked for those systems is
  from reading.
- **The run was interrupted** by the usage limit about 25 minutes in and
  resumed four hours later at the same commit; the interrupted passes were
  continued, not restarted.
- **One rule slip:** reviewer 10 sent one read-only version request to the
  Ollama running on this computer.
- **The reviewers' scratch scripts** are in `tmp/threat_full_2026_12_23/work/`
  (not in the repository). The reports name them.

## Fix order suggested

1. 189–192 together, in `git_hardened.rs`: ignore submodules on
   `status` and `diff`, one pointer parser that reads as git does, the strict
   cleaner for every local call, `GIT_NO_LAZY_FETCH=1` on reads.
2. 194: `--no-overwrite-ignore` on lockstep's fast-forward and
   checkout, with the refusal parsed.
3. 193: stop calling `git worktree repair` on entries that name a
   folder outside the project.
4. 195 and 196 need a Mac to decide; each has a test proposed in
   its report.
5. Then the medium gaps an agent reaches without a click: 204,
   203, 225, 197, 202, 242.

The next recheck starts at `cdc8abfad`.

## Fixed afterwards

The eight high gaps were fixed on 2026-12-23 by six fixers, one per file
area, in the shared tree; the main session read the new modules, ran the whole
backend lib suite and the gates on the combined result. Nothing was run in
the app, nothing on macOS or Windows.

| Gap | Fix | Where | Left open |
|---|---|---|---|
| 189 | No local git call enters a nested repository: flags on `status`/`diff`, recursion pinned off, `add` leaves nested repositories out, per-name pins for `commit`/`merge`/`stash`, a backstop that stops a nested `git status`. The checkpoint store had the same hole and is closed too. | `git_hardened/submodules.rs`, `checkpoints/snapshot.rs` | a `.gitmodules` changed between the app's read and git's on `commit`, `stash`, hooks-live `merge`; lockstep's `status` on the host |
| 190 | One parser and repository lookup that reads pointers as git does; an unresolvable `.git` is refused. Two more bypasses found and closed (project folder linked into a repository's subfolder; a nearer `.git` without `HEAD`). | `git/git_pointer.rs` | `agent_memory.rs` keeps its own parser (name lookup only) |
| 191 | The cleaner re-lists after the strip and refuses git with the reason, for every local call. | `git_hardened/config_strip.rs` | a program rewriting the config between check and run |
| 192 | No lazy fetch outside `clone`, `pull`, `submodule` and a `fetch` from a remote; no protocol at all for verbs that need no network. | `git_hardened/lazy_fetch.rs` | hooks-live calls rely on `exec_trust` |
| 193 | `git worktree repair` is no longer called; a link is rewritten only where the folder already points back at the entry. Move project… and Rename had the same fault and use it too. | `git/worktree_links.rs`, `brand_migration/project.rs`, `commands/projects.rs` | links broken before a move are not healed |
| 194 | `--no-overwrite-ignore` on every lockstep merge and checkout, both sides; the refusal takes the collision path; folder/file checks before `reset --hard`; host-side losses recorded. | `git_peer/overwrite_guard.rs` | pairing replaces a symlink at a tracked path; check and reset are separate steps |
| 195 | One predicate for every spelling a disk resolves to `.git` or the app's folder, applied wherever sync decides what crosses. | `remote/reserved_names.rs` | `README.md`/`readme.md` on a case-insensitive disk; Download to… |
| 196 | Every Seatbelt profile denies the tmux socket folder; fenced processes get their own. | `agent_fence/seatbelt_hidden.rs` | other sockets directly in `/tmp`; the launchd listeners |

What changes for the user: in a real partial clone, a history diff or
checkout that needs a missing object fails with git's error; a user's own
`submodule.recurse` and `push.recurseSubmodules` are ignored by the app's git;
`commit`, `merge` and `stash` are refused when a submodule name holds `=`; a
git call is refused, with the reason, when the config cannot be cleaned
(read-only `.git`, a stale `config.lock`); lockstep stops at an ignored file
in the way and offers Back up and replace where it used to overwrite.

Verification: `cargo test -p tabtivity --lib` 7,882 passed after one
argument-shape test in `commands/sync.rs` was updated; the gates (clippy in
three builds, lint, build, vitest, `cargo test -p tabtivity -p app-serverd`,
the daemon's lib build) passed on the combined tree. Fixer 4 saw its tests
fail with the fix removed (7 of them); fixer 3 saw the old remote script
plant the outside `.git` under three shells; the other new tests carry a
plain-git control that runs the planted program but were not run against the
old code. The macOS-only sandbox tests and two macOS-only code paths of gap
196 were never compiled: macOS CI decides.

## Gap, finding and report

| Gap | Severity | Reviewer finding | Confidence as reported | Report |
|---|---|---|---|---|
| 189 | high | F12-1, F09-1 | Confirmed at git level | `12_git.md` |
| 190 | high | F12-2 | Confirmed at git level | `12_git.md` |
| 191 | high | F12-3 | Confirmed at git level | `12_git.md` |
| 192 | high | F12-4 | Confirmed at git level | `12_git.md` |
| 193 | high | F14-19 | Confirmed by script, call path read | `14_sync_containers_vms.md` |
| 194 | high | F14-1, F12-8 | Confirmed | `14_sync_containers_vms.md` |
| 195 | high | F14-2 | Plausible (the case-folding step is macOS file system behaviour, not run) | `14_sync_containers_vms.md` |
| 196 | high | F06-1 | Plausible | `06_fence_homes_installers.md` |
| 197 | medium | F06-2 | Confirmed (reading) | `06_fence_homes_installers.md` |
| 198 | medium | F06-3 | Confirmed (code; open flags checked synthetically) | `06_fence_homes_installers.md` |
| 199 | medium | F06-4 | Plausible | `06_fence_homes_installers.md` |
| 200 | medium | F06-11 | Plausible | `06_fence_homes_installers.md` |
| 201 | medium | F06-12 | Plausible | `06_fence_homes_installers.md` |
| 202 | medium | F05-11 | Confirmed (code reading; the sequence reproduced synthetically, no app run) | `05_files_storage_transfer.md` |
| 203 | medium | F08-1 | Confirmed at git level, not run through the app | `08_mcp_lanes_root_console.md` |
| 204 | medium | F12-6, F09-2 | Confirmed with a loopback server and a made-up token | `12_git.md` |
| 205 | medium | F09-3 | Confirmed at git level | `09_secrets_api_proxy.md` |
| 206 | medium | F12-5, F04-7, F09-4 | Confirmed at git level | `12_git.md` |
| 207 | medium | F12-7 | Confirmed at git level | `12_git.md` |
| 208 | medium | F12-9 | Plausible | `12_git.md` |
| 209 | low to medium | F09-6 | Confirmed with the GitHub CLI; the visibility call itself not run | `09_secrets_api_proxy.md` |
| 210 | medium | F04-1 | Confirmed | `04_tex_deck_exec_trust.md` |
| 211 | medium | F04-2 | Confirmed | `04_tex_deck_exec_trust.md` |
| 212 | medium | F04-5 | Confirmed | `04_tex_deck_exec_trust.md` |
| 213 | medium | F04-6 | Confirmed | `04_tex_deck_exec_trust.md` |
| 214 | medium, as gap 132 | F04-9 | Confirmed | `04_tex_deck_exec_trust.md` |
| 215 | medium | F14-3, F04-4 | Confirmed | `14_sync_containers_vms.md` |
| 216 | medium | F14-4, F04-3 | Confirmed by reading | `14_sync_containers_vms.md` |
| 217 | medium | F14-8 | Confirmed by reading | `14_sync_containers_vms.md` |
| 218 | medium | F05-1 | Confirmed (code reading; the path behaviour reproduced synthetically, no app run) | `05_files_storage_transfer.md` |
| 219 | medium | F05-2 | Confirmed (code reading) | `05_files_storage_transfer.md` |
| 220 | medium | F05-3 | Confirmed (code reading; the read reproduced synthetically) | `05_files_storage_transfer.md` |
| 221 | medium | F05-4 | Confirmed (code reading) | `05_files_storage_transfer.md` |
| 222 | medium | F05-5 | Confirmed (code reading) | `05_files_storage_transfer.md` |
| 223 | medium | F05-6 | Plausible (race; only the generic pair was measured) | `05_files_storage_transfer.md` |
| 224 | medium | F07-1, F07-2 | Confirmed (mechanism; not run in the app) | `07_agent_sessions_automation.md` |
| 225 | medium | F07-3 | Confirmed by reading, not run | `07_agent_sessions_automation.md` |
| 226 | medium | F07-4 | Confirmed by reading, not run | `07_agent_sessions_automation.md` |
| 227 | medium | F10-1 | Confirmed for delete and pull, plausible for replacing a model | `10_local_models_runtimes.md` |
| 228 | medium | F08-2, F10-5 | Confirmed by reading the lane and the installed Ollama 0.40.25's code path, not run | `08_mcp_lanes_root_console.md` |
| 229 | low to medium | F10-4 | Plausible | `10_local_models_runtimes.md` |
| 230 | medium | F11-1 | Confirmed (git's name rule and the command line; the full app flow was not run) | `11_terminal_pty_tmux.md` |
| 231 | medium | F11-2 | Confirmed (tmux + bash + stock `~/.profile`; not run in the app) | `11_terminal_pty_tmux.md` |
| 232 | medium | F11-3 | Confirmed by code; costs from a port, not measured in the app | `11_terminal_pty_tmux.md` |
| 233 | medium | F11-4 | Confirmed for the pasted bytes in bash; the drag itself was not run | `11_terminal_pty_tmux.md` |
| 234 | medium | F11-10 | Plausible (path confirmed by code; not run on Windows) | `11_terminal_pty_tmux.md` |
| 235 | medium | F13-1 | Confirmed (Linux, by test), plausible (macOS same code; Windows by reading) | `13_ssh_remote.md` |
| 236 | medium | F13-2 | Confirmed on Linux for the allocation (replica) and by reading for the path; not run against the real app | `13_ssh_remote.md` |
| 237 | medium | F14-5 | Confirmed, call path read | `14_sync_containers_vms.md` |
| 238 | medium | F14-6 | Confirmed by reading | `14_sync_containers_vms.md` |
| 239 | medium | F14-7, F13-5 | Confirmed by reading | `14_sync_containers_vms.md` |
| 240 | medium | F14-9 | Plausible (Windows path joining from its documentation, not run) | `14_sync_containers_vms.md` |
| 241 | medium | F14-18 | Confirmed by reading | `14_sync_containers_vms.md` |
| 242 | medium | F15-1 | Confirmed (cookie delivery run in a browser; replay read from code) | `15_phone_auth_transport.md` |
| 243 | medium | F15-3 | Confirmed from source, not run | `15_phone_auth_transport.md` |
| 244 | low to medium | F16-5, F06-13 | Confirmed for tmux (synthetic), plausible through the app | `16_phone_data_surface.md` |
| 245 | medium | F18-1 | Confirmed by code, not run | `18_mail_calendar.md` |
| 246 | medium | F18-2 | Confirmed (synthetic check of the algorithm; ammonia itself not run) | `18_mail_calendar.md` |
| 247 | medium | F18-6 | Confirmed by code | `18_mail_calendar.md` |
| 248 | medium | F18-7 | Confirmed (synthetic check on the real modules); the sync and sharing entries by code | `18_mail_calendar.md` |
| 249 | medium | F09-9 | Confirmed in code, not run | `09_secrets_api_proxy.md` |
| 250 | medium | F19-1 | Confirmed (git behaviour by synthetic check, app path by reading) | `19_server_mode.md` |
| 251 | medium | F19-6 | Confirmed (git behaviour by synthetic check, app path by reading) | `19_server_mode.md` |
| 252 | medium | F19-7 | Confirmed by synthetic check; the race against a real daemon not run | `19_server_mode.md` |
| 253 | medium | F12-11 | Confirmed at git level | `12_git.md` |
| 254 | medium | F20-1 | Confirmed for the app's side; OpenVPN's part is from its 2.7.0 man page, not run | `20_supply_chain_platform_misc.md` |
| 255 | medium | F20-2 | Plausible (GitHub's environment and tag rules were not visible) | `20_supply_chain_platform_misc.md` |
| 256 | medium, engine-dependent | F02-1 | Confirmed in jsdom, plausible live | `02_text_viewers_chat.md` |
| 257 | medium | F02-2 | Confirmed (function), plausible (restart loop) | `02_text_viewers_chat.md` |
| 258 | medium | F02-3 | Confirmed | `02_text_viewers_chat.md` |
| 259 | medium | F02-8 | Plausible (race not run) | `02_text_viewers_chat.md` |
| 260 | medium | F03-1 | Confirmed (synthetic check) | `03_pdf_media_data_viewers.md` |
| 261 | medium | F03-2 | Confirmed by reading, not run | `03_pdf_media_data_viewers.md` |
| 262 | medium | F03-3 | Confirmed at module level, not run in a webview | `03_pdf_media_data_viewers.md` |
| 263 | medium | F01-1 | Plausible | `01_renderer_perimeter.md` |
| 264 | medium | F07-9 | Confirmed (mechanism; not run in the app) | `07_agent_sessions_automation.md` |
| 265 | medium | F07-10 | Confirmed (mechanism; not run in the app) | `07_agent_sessions_automation.md` |
| 266 | medium | F17-5 | Confirmed for the reader functions, plausible with a live dialog | `17_phone_pwa_client.md` |
| 267 | medium | F18-10 | Confirmed (synthetic check) for the request body; cancellation mails plausible | `18_mail_calendar.md` |
| 268 | low | F01-2 | Plausible | `01_renderer_perimeter.md` |
| 269 | low | F01-3, F02-6 | Confirmed (parser check); the network effect is not | `01_renderer_perimeter.md` |
| 270 | low | F01-4 | Plausible | `01_renderer_perimeter.md` |
| 271 | low | F01-5 | Confirmed by reading; needs a script-injection bug first, and none was found | `01_renderer_perimeter.md` |
| 272 | low | F02-4 | Confirmed (heap in Node) | `02_text_viewers_chat.md` |
| 273 | low | F02-5 | Confirmed | `02_text_viewers_chat.md` |
| 274 | low | F02-10 | Confirmed (functions) | `02_text_viewers_chat.md` |
| 275 | low | F03-4 | Confirmed (synthetic check at library level) | `03_pdf_media_data_viewers.md` |
| 276 | low | F03-5 | Confirmed by reading, sizes computed | `03_pdf_media_data_viewers.md` |
| 277 | low | F03-6, F16-6 | Confirmed by reading | `03_pdf_media_data_viewers.md` |
| 278 | low | F03-7 | Confirmed by reading | `03_pdf_media_data_viewers.md` |
| 279 | low | F03-8 | Plausible (no PowerShell here to run it) | `03_pdf_media_data_viewers.md` |
| 280 | low | F03-9 | Confirmed at module level | `03_pdf_media_data_viewers.md` |
| 281 | low | F03-10 | Confirmed for SQLite 3.46.1 with the same settings; the bundled SQLite was not run | `03_pdf_media_data_viewers.md` |
| 282 | low | F04-8 | Confirmed | `04_tex_deck_exec_trust.md` |
| 283 | low | F04-10 | Confirmed on the app's own modules, not in the live window | `04_tex_deck_exec_trust.md` |
| 284 | low | F04-11 | Confirmed for the format; the key reuse was read, not run | `04_tex_deck_exec_trust.md` |
| 285 | low | F05-7 | Confirmed (code reading) | `05_files_storage_transfer.md` |
| 286 | low | F05-8 | Confirmed (code reading) | `05_files_storage_transfer.md` |
| 287 | low | F05-9 | Plausible (which drop path runs on Windows was not checked live) | `05_files_storage_transfer.md` |
| 288 | low | F05-10 | Confirmed (code reading), effect not measured | `05_files_storage_transfer.md` |
| 289 | low | F05-12 | Confirmed for the code path, plausible for the trigger | `05_files_storage_transfer.md` |
| 290 | low | F05-13 | Confirmed (code reading) | `05_files_storage_transfer.md` |
| 291 | low | F05-14 | Confirmed (code reading) | `05_files_storage_transfer.md` |
| 292 | low | F06-5 | Confirmed (visibility) | `06_fence_homes_installers.md` |
| 293 | low | F06-6 | Plausible | `06_fence_homes_installers.md` |
| 294 | low | F06-7 | Confirmed (reading) | `06_fence_homes_installers.md` |
| 295 | low | F06-8 | Confirmed (reading) | `06_fence_homes_installers.md` |
| 296 | low | F06-9, F09-8 | Confirmed (reading) | `06_fence_homes_installers.md` |
| 297 | low | F06-10, F13-6 | Confirmed (reading) | `06_fence_homes_installers.md` |
| 298 | low | F07-5 | Confirmed by reading, not run | `07_agent_sessions_automation.md` |
| 299 | low | F07-6 | Confirmed by reading, not run | `07_agent_sessions_automation.md` |
| 300 | low | F07-7 | Confirmed by reading and timing of copies | `07_agent_sessions_automation.md` |
| 301 | low | F07-8 | Plausible (flood not run) | `07_agent_sessions_automation.md` |
| 302 | low | F08-3 | Confirmed by reading, sizes by arithmetic | `08_mcp_lanes_root_console.md` |
| 303 | low | F08-4 | Confirmed by reading | `08_mcp_lanes_root_console.md` |
| 304 | low | F08-5 | Confirmed for the script, plausible as an attack | `08_mcp_lanes_root_console.md` |
| 305 | low | F08-6 | Confirmed by reading, not run | `08_mcp_lanes_root_console.md` |
| 306 | low | F09-5 | Plausible | `09_secrets_api_proxy.md` |
| 307 | low | F09-7 | Confirmed in code | `09_secrets_api_proxy.md` |
| 308 | low | F09-10 | Confirmed in code | `09_secrets_api_proxy.md` |
| 309 | low | F09-11 | Confirmed (seen from inside this session's fence) | `09_secrets_api_proxy.md` |
| 310 | low | F10-2 | Confirmed | `10_local_models_runtimes.md` |
| 311 | low | F10-3 | Confirmed by reading | `10_local_models_runtimes.md` |
| 312 | low | F11-5 | Confirmed (tmux 3.6) | `11_terminal_pty_tmux.md` |
| 313 | low | F11-6 | Confirmed (tmux behaviour plus code) | `11_terminal_pty_tmux.md` |
| 314 | low | F11-7 | Confirmed (regex cost); effect in the app not measured | `11_terminal_pty_tmux.md` |
| 315 | low | F11-8 | Confirmed by code | `11_terminal_pty_tmux.md` |
| 316 | low | F11-9 | Confirmed on tmux 3.6 | `11_terminal_pty_tmux.md` |
| 317 | low | F11-11 | Confirmed for the quoting (`winquote.mjs`), plausible for the drop into PowerShell (not run) | `11_terminal_pty_tmux.md` |
| 318 | low | F12-10 | Confirmed (code read; the git step reproduced) | `12_git.md` |
| 319 | low | F13-3 | Confirmed by reading | `13_ssh_remote.md` |
| 320 | low | F13-4 | Confirmed by reading | `13_ssh_remote.md` |
| 321 | low | F13-7 | Plausible (from knowledge of rsync releases, not tested) | `13_ssh_remote.md` |
| 322 | low | F14-10 | Confirmed by reading | `14_sync_containers_vms.md` |
| 323 | low | F14-11, F02-9 | Confirmed by reading | `14_sync_containers_vms.md` |
| 324 | low | F14-12 | Confirmed by reading (rate not measured) | `14_sync_containers_vms.md` |
| 325 | low | F14-13 | Confirmed by reading | `14_sync_containers_vms.md` |
| 326 | low | F14-14 | Confirmed by reading | `14_sync_containers_vms.md` |
| 327 | low | F14-15 | Confirmed by reading | `14_sync_containers_vms.md` |
| 328 | low | F14-16 | Plausible (QEMU user networking as documented, not run) | `14_sync_containers_vms.md` |
| 329 | low | F14-17 | Confirmed by reading | `14_sync_containers_vms.md` |
| 330 | low | F15-2 | Confirmed for the check, plausible end to end | `15_phone_auth_transport.md` |
| 331 | low | F15-4 | Confirmed from source, not run | `15_phone_auth_transport.md` |
| 332 | low | F15-5 | Plausible (rests on the tool's config format, not checked here) | `15_phone_auth_transport.md` |
| 333 | low | F15-6 | Confirmed from source, not run | `15_phone_auth_transport.md` |
| 334 | low | F16-1 | Confirmed (port of the regexes) | `16_phone_data_surface.md` |
| 335 | low | F16-2 | Confirmed | `16_phone_data_surface.md` |
| 336 | low | F16-3 | Confirmed | `16_phone_data_surface.md` |
| 337 | low | F16-4 | Confirmed for the algorithm (port), plausible for the effect | `16_phone_data_surface.md` |
| 338 | low | F17-1 | Confirmed (code), not run on a phone | `17_phone_pwa_client.md` |
| 339 | low | F17-2, F02-7 | Confirmed for the function (reproduced); the full chain with a live Claude dialog is plausible | `17_phone_pwa_client.md` |
| 340 | low | F17-3 | Confirmed (pattern run on sample prompts) | `17_phone_pwa_client.md` |
| 341 | low | F17-4 | Confirmed by reading | `17_phone_pwa_client.md` |
| 342 | low | F18-3 | Confirmed by code; time computed, not measured | `18_mail_calendar.md` |
| 343 | low | F18-4 | Confirmed by code | `18_mail_calendar.md` |
| 344 | low | F18-5 | Confirmed by code, not run | `18_mail_calendar.md` |
| 345 | low | F18-8 | Confirmed by code, not run | `18_mail_calendar.md` |
| 346 | low | F18-9 | Confirmed (synthetic check) up to the request body; the server's reaction is plausible | `18_mail_calendar.md` |
| 347 | low | F18-11 | Confirmed by code | `18_mail_calendar.md` |
| 348 | low | F19-2 | Plausible | `19_server_mode.md` |
| 349 | low | F19-3 | Confirmed by reading | `19_server_mode.md` |
| 350 | low | F19-4 | Plausible | `19_server_mode.md` |
| 351 | low | F19-5 | Confirmed by reading | `19_server_mode.md` |
| 352 | low | F19-8 | Confirmed by reading | `19_server_mode.md` |
| 353 | low | F20-3 | Confirmed by reading | `20_supply_chain_platform_misc.md` |
| 354 | low | F20-4 | Plausible (spawn confirmed; the parser weakness is from general knowledge, not verified here) | `20_supply_chain_platform_misc.md` |
| 355 | low | F20-5 | Confirmed; that the server reads or sends such a file is plausible, not seen | `20_supply_chain_platform_misc.md` |
| 356 | low | F20-6 | Confirmed for the order (synthetic); not run with root | `20_supply_chain_platform_misc.md` |
| 357 | low | F20-7 | Confirmed by reading, not run | `20_supply_chain_platform_misc.md` |
| 358 | low | F20-8 | Plausible (rests on how GitHub scopes caches; not tested) | `20_supply_chain_platform_misc.md` |
| 359 | low | F20-9 | Plausible (every step read, the write shown synthetically; not run in the app) | `20_supply_chain_platform_misc.md` |
