# Threat recheck — the code of 2026-11-26 to 2026-12-03

> **Status (2026-12-03):** REFERENCE (evidence for gaps 156–161). Nothing is
> fixed. A source review with synthetic checks; nothing was run live.

## Result and scope

**Six new gaps: one medium, five low, none high. No fixes implemented. The
fixes of 123, 124 (builds nobody pressed) and 125, which landed in this range,
were found closed.** Three read-only reviewers on Opus, one slice each, with
`docs/threat_model.md` as the blueprint; no second pass, so every finding
stands on one reviewer plus the main session's re-read:

- **A** agents, credentials, API keys and the API proxy (the new custom
  endpoints), local models, the fenced TeX build's backend, CLI tooling, CI
  and dependencies.
- **B** the phone API (VPN from the phone, per-phone Shells, box places),
  SSH, git lockstep, Send to project over SFTP, HPC.
- **C** file and project commands (archive extraction, Move project…, the
  archive popup), PDF form filling, Black out on desktop and phone, the link
  ask, the TeX rebuild's frontend, the Reader and the rest of the renderer.

This is not a claim that no further bug exists: each reviewer lists unread
code (section "Coverage limits").

- Baseline `367e24e9a` (end of the 2026-11-26 recheck). Cutoff `9c04e4f90`,
  `develop`. 105 non-merge commits, 409 changed files. Line numbers are those
  of the cutoff and will drift.
- The committed tree was reviewed. One uncommitted edit of another session was
  in the checkout (`mobile_control/discovery.rs`, `headless.rs`, the phone's
  `api.ts` and `Home.tsx`: an `inactive_sessions` count beside
  `live_sessions`); the main session read its diff: a count of tabs the phone
  already lists, nothing new crosses the API.
- **Re-read by the main session at the cutoff:** 156 (`validate_base_url`, the
  forward in `api_proxy.rs`, every caller of `loopback_owner`; the reviewer's
  script re-run: `getaddrinfo("localhost")` lists `::1` first on this machine
  and both clients delivered the header to the `::1` listener only), 157
  (`phone_script`, `connectVpnInTerminal`), 158 (the draft timer and the
  "Sent" line), 159 (`buildPdf`'s one `scrubMetadata` call), 160
  (`start_file_drag`), 161 (`lockstep_loop`, `watcher_burst_is_own`).
- Raw reports with coverage matrices and refutation attempts: the ignored
  `tmp/threat_recheck_2026_12_03/` (`A.md`, `B.md`, `C.md`, `BRIEF.md`,
  `scratch_A/loopback_squat.py`, `scratch_C/redact_pieceinfo.mts`).

| Gap | Severity | Finding | Evidence strength |
|---|---|---|---|
| 156 / A1 | **Medium** | A custom endpoint saved as plain `http://` on this computer gets the real key and every prompt forwarded with no check of who holds the port; `localhost` stays a name and resolves to `::1` first | address order and first-family preference reproduced synthetically (reviewer and main session); proxy chain read |
| 157 / B1 | Low | The phone's VPN connect leaves a sudo ticket on an interactive root-console shell tab | read; sudo's per-tty ticket assumed from `sudoers(5)` |
| 158 / B2 | Low | The computer password typed for that connect goes through the phone's plain composer: drafted to storage, echoed as "Sent" | read |
| 159 / C1 | Low | Desktop Black out keeps a kept page's `/PieceInfo` unless metadata deletion is also ticked | reproduced on the committed `pdfScrub.ts` with pdf-lib 1.17.1 |
| 160 / C2 | Low | Dragging a file row out of the window hands the OS a project path with no link check | read; the receiver following the link assumed |
| 161 / B4 | Low | On an HPC-tagged host an agent's ref moves drive lockstep passes against the login node | read |

## Findings

### 156 / A1 — a loopback custom endpoint's key goes to whoever holds the port (medium)

- **You do:** set up once: add a custom OpenAI-compatible endpoint at
  `http://localhost:<port>` or `http://127.0.0.1:<port>` (a local LiteLLM,
  vLLM, llama.cpp or LM Studio server, or an SSH-forwarded gateway: the
  plain-HTTP allowance exists for these) and run OpenCode on it.
- **Attacker:** a prompt-injected agent in any scope's fence (the fence shares
  the host's network namespace and may bind any loopback port), or another
  local account. Binding the port is all it needs.
- **Evidence:**
  - `agent_api_keys.rs:555–609` `validate_base_url` accepts `http://` to
    `localhost`, `127.0.0.1` and `[::1]` and rebuilds the URL with the host
    name kept (`url.host_str()`).
  - `api_proxy.rs:1704` takes the slot's saved base; `1772–1796` sends
    `{base}{rest}` with `Authorization: Bearer <real key>` through the
    `loopback` client. No owner check: `loopback_owner` is called by the
    Ollama client, the phone's sign-in relay and the proxy's own port only.
    The `/models` check at save and refresh (`custom_models_at`) sends the key
    the same way.
  - Two ways in. (1) `localhost` resolves through `getaddrinfo`, which lists
    `::1` first on a default Debian/Ubuntu/Fedora `/etc/hosts`; hyper-util
    0.1.21 (`split_by_preference`) tries the first address's family and the
    other only after 300 ms. A server bound to IPv4 only leaves `[::1]:<port>`
    free: the agent binds it while the real server is up. (2) With a literal
    address, the gap 50 squat whenever the server is down.
  - Trigger: a fenced OpenCode tab with a custom-slot token sends
    `GET /custom-<n>/models` to the proxy; GETs are not billed
    (`api_meter.rs:576–581`), so no limit applies. Without a token the
    squatter waits for the user's own tabs of any scope.
- **Impact:** the endpoint's key leaves the proxy (for a gateway that fronts
  paid providers, unmetered use from then on), and the squatter reads and can
  answer other scopes' OpenCode conversations, relaying to the real server to
  stay unnoticed.
- **Limits:** `http://` loopback endpoints only (an `https://` one is
  certificate-checked). The `::1` path needs a resolver that lists `::1` and a
  server bound to IPv4 only.
- **Refutation attempts:** the saved URL sits in the masked state directory
  (the attacker takes the port, not the URL); `no_proxy()` on the loopback
  client stops only proxy variables; validation at every use cannot see who
  listens; the feature's own R1/R2 reviews list the proxy-variable case and
  private `https` addresses, not the squat.
- **Proposed correction:** store a literal address (resolve `localhost` once
  at save to the family that answered the check, or refuse the name); on
  Linux put the forward and the `/models` check behind `loopback_owner::check`
  with "the listener is the user's and not inside a fence", refusing
  otherwise; say in Manage CLIs that a plain-HTTP endpoint's key is readable
  by whoever binds the port.

### 157 / B1 — the phone's VPN connect leaves a sudo ticket on a shell tab (low)

- **You do:** tap Connect on the phone's VPN sheet and type the computer
  password into the "OpenVPN" root-console tab it opens.
- **Attacker:** whoever can type into that tab within sudo's timestamp window
  (15 minutes on Ubuntu): another paired phone with shells and the root
  console, script on the phone origin, a stolen phone, the browser desktop
  client.
- **Evidence:** `MobileBridgeHost.tsx:1099–1135` `connectVpnInTerminal`
  creates an ordinary interactive shell tab with `initialInput: command`; the
  command is `/bin/sh '<state>/openvpn/<stem>.phone.sh'`
  (`openvpn.rs` `write_phone_connect`); the script (`phone_script`,
  `openvpn.rs:608–634`) runs `sudo -- /usr/sbin/openvpn … --daemon` and ends
  with `exit 0`, back at the interactive shell on the same tty and session.
  Nothing resets the ticket. `docs/context/openvpn.md` says "nothing that
  elevates later is installed".
- **Impact:** user to root for whoever reaches the tab during the window.
- **Why low:** the attacker already types into the user's own shell, where a
  planted `sudo` alias takes the password later anyway.
- **Proposed correction:** `sudo -k` in the script's `clean` (or
  `sudo --reset-timestamp` right after the launch), and run the script as the
  tab's program (`exec`) so the tab ends with it.

### 158 / B2 — the computer password goes through the phone's plain composer (low)

- **You do:** the same connect; the sheet says to type the computer's password
  in the terminal (`mobile.vpn.terminalNote`).
- **Evidence:** for a shell tab `useComposer.ts` `submitText` types the text
  plus Enter and calls `setLastSent(text)`, which `Terminal.tsx:3241` shows as
  "Sent: <text>"; `useComposer.ts:1042` writes the draft to the phone's
  localStorage 400 ms after the last key, for every tab kind. The field is not
  a password field.
- **Impact:** the sudo password in clear on the phone's screen after sending,
  briefly at rest in localStorage, and offered to the keyboard's word
  learning. Any password typed into a shell tab from the composer has this;
  the VPN sheet is the first flow that asks for one.
- **Limits:** the draft is cleared on send; "Sent" lives in memory; the raw
  key bar avoids all three.
- **Proposed correction:** when the pane shows a password prompt (sudo's,
  OpenSSH's), or at least in the tab the VPN sheet opened, use a
  `type="password"` field with `autocomplete="off"` and skip the draft save
  and "Sent".

### 159 / C1 — desktop Black out keeps a kept page's `/PieceInfo` (low)

- **You do:** black out areas on one page of a PDF in the desktop viewer, keep
  another page unmarked, save, with "delete metadata" left off (the default).
- **Attacker:** none; the recipient of the copy gets the text. Needs a PDF
  whose pages carry the editor's private data: Illustrator's "Preserve
  Illustrator Editing Capabilities" (on by default) writes the native document
  into `/PieceInfo` (the code's own comment says so, `pdfScrub.ts:26–33`).
- **Evidence:** `buildPdf` (`pdfDoc.ts:763–834`) rasterizes marked sheets and
  copies the others with `copyPages` after `flattenFormFields`, `forgetPages`
  and `keepNamedResources`; none touches a kept page's `/PieceInfo` or
  `/Metadata`. `scrubMetadata` does, and runs only `if (stripMetadata)`
  (line 832). The phone's twin always scrubs (`pdfFrame/redact.ts:57`).
- **Reproduced:** `scratch_C/redact_pieceinfo.mts` on the committed module: a
  two-page PDF whose page 1 holds page 2's text in `/PieceInfo`, page 2
  blacked out. Without the scrub the text is in the copy; with it, not; a
  control without `/PieceInfo` shows no leak.
- **Proposed correction:** on any save with marks, drop `Metadata`,
  `PieceInfo`, `LastModified` (and `/Thumb`, `/SeparationInfo`) from every
  copied page and run the garbage sweep, whatever `stripMetadata` says; add
  the case to `PdfRedact.test.ts`.

### 160 / C2 — a dragged-out file row can be a link to any file (low)

- **You do:** drag a file row of an agent tab's Reader Data tab (new in
  `9aa477f01`; file-tree rows behave the same) out of the window into another
  app.
- **Attacker:** a prompt-injected fenced agent. It names a file in its answer,
  which lists the row, then replaces the file with a symbolic link to a file
  outside its fence. Making the link needs no read access to the target.
- **Evidence:** the row's path is the lexical joined path
  (`commands/fs.rs:229–230`); the inside-the-project check runs once and is
  cached 10 s (`pathLinks.ts:61–94`), the row stays for the conversation. The
  drag leaving the window calls `start_file_drag`
  (`commands/apps.rs:1247–1290`): `glib::filename_to_uri` per path, no
  `lstat`, no confinement. Windows and macOS hand the drag plugin the same
  paths.
- **Impact:** the content of a file the user can read leaves through whatever
  the user dropped it into, under the harmless name.
- **Why low:** the user's own drag into another app, and a drop target the
  attacker can read. Gap 139's class in the outbound direction.
- **Proposed correction:** resolve at drag start in the backend (no link on
  any component below the project root, regular file or plain folder only) and
  hand the OS the checked canonical path; the check belongs in
  `start_file_drag` so tree rows get it too.

### 161 / B4 — an agent's commits drive lockstep passes on an HPC host (low)

- **You do:** connect a remote project whose host is tagged HPC, with
  lockstep on, and run an agent in the mirror.
- **Evidence:** since `2299cf0b7` `start_now` no longer returns for an HPC
  spec. `lockstep_loop` (`git_peer.rs:4763–4792`) skips only the 12 s poll
  while `tagged()`; a `.git` burst whose refs signature changed still runs a
  full pass (`watcher_burst_is_own(.., refs_only = tagged())`) after the
  800 ms quiet window (`GIT_DEBOUNCE`). The fence leaves `.git/refs`
  writable, so a commit or `update-ref` loop gives about one pass a second
  (probe script, bundle, fetch on the login node).
- **Impact:** standing load on the cluster from the user's account, which the
  tag exists to prevent. AGENTS.md's "`hpc_hosts` gates background behaviour"
  holds for timers, not for this trigger. No malice needed: an agent that
  commits often does it.
- **Limits:** only over a session the user connected; no dial.
- **Proposed correction:** on a tagged host at most one watcher-driven pass
  per N minutes, or tie the pass to the window's own commit action; show a
  waiting pass in the status.

## Earlier gaps

- **123** (`0d376abc1`): closed as recorded. Other routes from a host string
  to a local argv were tried and are prefixed, hex-checked, constant or after
  `--` as `:(literal)` (head name through `check_rev`, ref names behind
  `refs/…/`, `merge`/`reset` shas, fetch specs, the new stash paths, bundle
  content). Not run against git this time.
- **124** (`0ad2e4c98`): closed for builds nobody pressed, backend and
  frontend. The fenced build has no agent home (no logins), keeps seccomp,
  drops lane and git tokens, writes no format dump and runs no host
  `latexmkrc`; the window never falls back to `compile_tex`. Three notes: the
  source and its `% !TEX` targets are still read on the host before the fence
  (`tex.rs:369–375`: gap 128, now reached by the automatic rebuild too); the
  scope is the renderer's (a box scope widens the roots to every member); a
  pressed Build is still unfenced.
- **125** (`8dc7d0428`): closed. Entry names (`..`, absolute, drive letters,
  NUL, `\`, `:`, trailing dot or space, device names, case twins), a link
  swapped in mid-extraction, link entries (written as plain files) and bombs
  (declared-size budget plus the one-byte overrun check) were tried. The
  recorded leftover is bounded: zip 9.0.5 caps its allocation by the central
  directory's offset, so a 1 GB archive of empty entries costs some hundreds
  of MB before the entry limit refuses it.
- **128**: reach wider (above). **139**: a third target: a `file://` link
  dragged onto the file tree imports with no question and no size check
  (`importDrop.tsx`, `expectedSize: null`), a folder whole; since `961a2ef4e`
  the copy of a remote-only project or VM is uploaded to its host (B3).
  **141**: narrower: the sign-in card shows the host and the whole link
  (`3d50aeb67`), and `/device` and `/activate` count only as the last path
  segment (`eff6cf6f9`); wider: `limitHandoff.ts` recognises more CLIs' limit
  notices (`ea7f47ad9`), so more shapes of screen text arm the auto-continue.
  **150**: slightly wider: Back up and replace sends agent-chosen file names
  to the host through the same POSIX quoting, behind a click. **155**: a
  ninth case: PDF form filling builds one element per widget per painted page
  with no cap (`formFields.ts:379–401`), not measured.
- **126, 127, 129–138, 140, 142–149, 151–154**: untouched by the range. 142:
  `0196a8a3b` only makes the switch start off every time. 145:
  `repoint_folder_settings` moves one folder's trust entry to its new path in
  the same home. 146: the two new reads are capped (the rename rewrite at
  1 GiB, the model catalog at 16 MiB).

## Threat-model claims found false or stale

- **Agent API proxy** row: named three providers; custom endpoint slots and
  gap 156 were missing. Gap 50's row: the custom endpoint is a loopback target
  its owner check does not cover.
- **Remote / VPN auto-connect** and **Connect VPN** rows: `pkexec` is no
  longer the only route (the phone's connect, gap 157).
- **Phone shell tabs** row: the per-phone switch was missing.
- **Lockstep** row: HPC-tagged hosts are no longer left alone (gap 161); Back
  up and replace is a new destructive move.
- **Gap 141's row**: "shows no host" is stale.
- **Tabby** row: the Codex model catalog now comes from the newest sibling
  home at every chat start.
- New rows written for: Move project…, Black out, dragging a file out, the
  per-CLI model list, the phone's VPN sheet, a box tab started in a member,
  Send to project onto a host, the Machines row shell. PDF form filling, the
  link ask, the key-only SSH fallback, the archive popup and conversations
  carried along a rename went into existing rows.

## Hardening notes (not gaps)

- **Tabby's Codex catalog** (`assistant.rs:753–776`, `2c35c56b6`): the newest
  `models_cache.json` of any sibling agent home is taken at every Tabby Codex
  chat start, chosen by an mtime the fenced agent of any project sets. The
  entry allowlist holds (base prompt and tool fields forced), so the agent
  chooses Tabby's model slugs, default, display names, descriptions and
  context numbers. Prefer the assistant's own and the Host home's cache; take
  a project home's only when there is none; ignore a future mtime.
- **Custom endpoints:** an `https://` endpoint may be any host, private and
  link-local addresses included, and the add/remove commands are class `core`
  (a paired phone or browser client can add one that becomes an OpenCode
  route; `admin` would match `agent_api_key_set`). The meter trusts the
  endpoint's own `usage` and holds no worst case for `best_of`.
- **Rename carries conversations** (`agent_history/in_place.rs`): the
  per-file cap is 1 GiB, about 3 GiB transient for one planted sparse file
  (64 MiB would do for text stores). That box scopes are closed during a
  rename or move rests on the frontend (`closeBoxScopesWorkingIn`); the
  backend refuses only an open project.
- **Move project…:** a destination inside another project's folder or under
  the state directory is accepted (`plan_dir_rename`). The cross-drive copy
  re-reads each subfolder by path; on Windows the destination placeholder is
  not created first, so a name made between the check and a failed copy is
  removed by the cleanup.
- **Link ask:** `LinkOpenHost` focuses "Open link"; an ask that arrives late
  (a terminal link after its delay, a port forward, the sign-in flow) is
  opened by an Enter meant for the terminal. Focus Cancel or arm the button as
  `ArchiveDueDialog` does. The browser pane's "Open in browser" shows
  `display_url`, not the literal string.
- **Phone:** a device file rewritten by an older build without the
  `shell_tabs` field gives every phone its shells back (missing defaults to
  on); two phone VPN connects of one config delete each other's credential
  files; `tunnel_end` reads the phone connect's log uncapped; the scheduler
  takes "safe to type" from the agent-writable turn record's async flag (a
  forged `Working` already did).
- **PDF:** `loadPdf` does not pass `isEvalSupported: false` (the window's CSP
  blocks `eval`; the worker's was not checked). `keepNamedResources` keeps
  names found in strings and comments, so a crafted kept page can pull a
  marked page's XObject along (needs a hostile author of the PDF being
  redacted).
- **`opencode_session.rs` `claimed_in`** lists two folders with no entry cap.
  **`HomeFile::set_modified`** on Windows checks the path, then opens it again
  by path for writing (only the mtime is set).
- **RUSTSEC-2026-0620** (`0bc27bbc7`): unreachable as built, since
  `curve25519-dalek` 4.1.3's AVX-512 backend compiles only under
  `cfg(nightly)` and the toolchain is pinned to stable 1.99.0. Nothing
  enforces that: assert in CI that the compiler is not nightly and
  `RUSTC_BOOTSTRAP` is unset.

## Open questions

- **Box places and the member's own Mobile switch.** A phone allowed into a
  box can start a tab (a shell too, with its shells on) in any startable
  member's root, even when that member's own Mobile switch is off or its phone
  list leaves this phone out. Listing already worked this way; creating there
  is new (`8906213cd`). Intended consent, or should a member have to reach the
  phone before it is a place?
- **The root console's Host session on a phone with shells off.** It is an
  agent tab, so the per-phone switch does not cover it. Older than the range.
- **Should `compile_tex_fenced` derive its scope from the file's path** in the
  backend instead of taking the renderer's?
- **Should `rename_project_dir` refuse while a box scope the project belongs
  to has a live agent tab?**

## Coverage limits

Nothing ran on Windows, macOS, a phone, a live Ollama, sudo, OpenVPN or the
server daemon; WebKitGTK was never run. No second, independent pass was made.
Still unread in the range:

- **A:** the custom endpoint's frontend and its tests; `api_proxy.rs` outside
  `handle`, the route and path checks, the client builder and
  `custom_models_at`; `api_usage.rs`/`api_prices.rs` beyond the diff; the
  OpenCode, chat, transcript and version files outside their diffs;
  `assistant.rs` outside 501–819; `launch_prep.rs` and `session_host/route.rs`
  beyond their hunks; the Ollama cards; the new `scripts/verify-cli` scripts
  beyond a pattern scan and four heads; the workflows beyond the diff.
- **B:** `mobile_control/serve.rs` and the rest of `host.rs` and `auth.rs`;
  the bodies of `NewTabSheet.tsx` and `ScheduleSheet.tsx`; the `agent_turn`,
  `agent_session` changes of `6a5d24e80`; `ssh_exec.rs` (gap 150's quoting not
  re-read); `git_peer.rs` outside the changed regions (pairing body,
  `force_apply`, unpair, restore); the lockstep UI; `ssh_common`'s askpass and
  handshake; `slurm.rs`; the HPC wizard's UI (the host commands it calls were
  read in `hpc_ws.rs`); OpenVPN's macOS and Windows arms.
- **C:** most of `remote_import.rs` and `sftp.rs` (read by B),
  `markup_pdf.rs`; the phone's `MarkupView.tsx` beyond the redact hunks;
  `PdfFormLayer.tsx` (grep only), `PdfPageCanvas.tsx`, `usePdfMarkup.ts`; most
  of `TerminalReaderView.tsx` and `TerminalReaderFacts.tsx`; `FileTree`, the
  column code, `QuickOpen`, the print chord, steering and box UI, `TextView`,
  `MailPane` (grepped for new sinks, not read line by line); the autocomplete
  change `8ebb2909b`; all tests.
