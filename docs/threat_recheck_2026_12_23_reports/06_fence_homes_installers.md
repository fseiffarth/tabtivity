# 06 agent fence, homes, logins, installers — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`, `develop`. Read-only review. Paths are below `src-tauri/src/` unless they start with another top folder. Nothing was run live, nothing on a Mac or on Windows. "Confirmed" means read end to end in the code (plus a synthetic check where named), not reproduced in the running app.

## Coverage

**Read whole (production code):** `services/agent/agent_fence.rs`, `agent_fence/seatbelt_hidden.rs`, `agent_fence/seatbelt_escape.rs`, `agent_fence/seatbelt_tests/real/escapes.rs`, `agent_home.rs`, `agent_auth.rs`, `agent_auth/file_store_env.rs`, `agent_registry.rs`, `agent_registry/installer_tests.rs`, `install_fence.rs`, `install_fence/probe.rs`, `agent_install.rs`, `install_user_path.rs`, `agent_latest.rs`, `codex_package.rs`, `claude_doctor.rs`, `cli_overview.rs`, `model_catalog.rs`, `assistant_model_probe.rs`, `agent_global.rs`, `agent_bin.rs`, `agent_shim.rs`, `agent_exec.rs`, `keychain_shim.rs`, `hook_shell.rs`, `agent_import_offer.rs`, `agent_storage.rs`, `agent_sqlite.rs`, `lane_skills.rs`, `agent_defaults.rs`, `services/skills.rs`, `services/agent_memory.rs`, `commands/agents/daily_check.rs`, `commands/agents/live_install.rs`, `commands/agents/live_install/ollama.rs`, `commands/mobile_control/launchd.rs`.

**Read in part:** `commands/agents.rs` (production part, 1–3095, without its tests), `agent_privacy.rs` (40–1300 of 1721), `services/launch_prep.rs` (60–200, 440–470, 780–2000), `services/sandbox.rs` (575–890, 1950–2050), `services/home_io.rs` (production part), `services/git/git_guard.rs` (to ~260), `services/fs_confine.rs` (150–250), `paths.rs` (380–1010), `services/agent/warmup_watch.rs` (1–140), `services/agent/agent_versions.rs` (1–160, 480–560, the rest searched for spawns and reads), `terminal/mod.rs` (2560–2870), `services/tmux_local.rs` (40–200), `agent_bin/shell_path.rs` (to ~260), `services/copilot/process.rs` (60–230), `commands/mobile_control.rs` (780–960), `agent_fence/seatbelt_tests.rs`, `schema/settings.rs` (1–48), the area's rows of `docs/threat_model.md`, `docs/context/agent_authority.md` 380–900, `docs/install_fence_plan.md` 135–165.

**Commits:** `328fc46d8`, `45adb07c2`, `7e2217f1e`, `ae11b3a4c`, `45d5ac4e7`: file lists, and the resulting agent, fence, PATH and launchd code as it stands. The full diffs were not read line by line. `a44325f1b..6636da19d`: only the installer-scan test touches this area.

**Not read:** `services/copilot_auth.rs`, `claude_token.rs`, `claude_limits.rs` and `fence_scope` as files of their own (only their call sites); `agent_privacy.rs` 1300–1721; the project-container argv in `sandbox.rs`; `.github/workflows/mac-installs.yml` (CI reviewer); the TypeScript side of `45adb07c2` (`src/lib/installCommand.ts`).

**Synthetic checks run** (`work/06/`):
- `prefetch_link.py`: the open flags `codex_package::fetch_from` uses, on a `.part` that is a link. The resumed case appended to the link's target, the fresh case truncated it, and removing the `.part` left the damaged target.
- `tmuxsock.py`: a Unix socket hard-linked or renamed into another folder still reaches its listener. Run on Linux; the Seatbelt half is read, not run.
- In this session's own fence: `bwrap … true` and `unshare -Ur` are refused, `NoNewPrivs` 1, seccomp 2, no capabilities, and the mount list matches `bwrap_args`. A crash report in `/var/crash` is visible (listed, not opened).

## New findings

Counts: 1 high, 3 medium, 4 low.

### F06-1 macOS: the default tmux server's socket can be moved out of `/tmp` and used from inside the fence — severity: high — tier 3 (agent tab), tier 1 for an installed CLI package — confidence: plausible — platforms: macOS

This is gap 175's method on another folder. The 12-22 fix denies only the ssh control folder.

- **Attacker:** a fenced agent runs `mv` or `ln` on `/private/tmp/tmux-<uid>/default` into its private `TMPDIR`, its home or its project, then `tmux -S <there> new-window '<command>'`. The command runs unfenced as the user. In the other direction it binds a socket in its own temp folder and renames it onto the server's path; the app's next `tmux new-session`, with that tab's environment, then goes to the agent.
- **Path:** the profile allows `file-write*` on `/private/tmp` (`services/agent/agent_fence.rs:2663` `seatbelt_temp_dirs`, rendered in `sandbox_exec_profile` 2563–2595). `seatbelt_socket_rules` (2616–2644) denies connect and bind below the shared temps, but allows connect below the private temp, the own home and the roots. Nothing denies the rename or the link. `seatbelt_hidden.rs` `deny_ssh_masters` passes only `possible_control_dirs()` to `deny_folders`. The app uses the default server on the desktop (`services/tmux_local.rs` `tmux_command` / `socket_args`, no `-L`).
- **Probes too:** `services/agent/install_fence/probe.rs` `seatbelt_inputs` sets `writable: seatbelt_temp_dirs(None)`. A hostile installed CLI gets the same reach from the automatic `--version`, usage or warm-up run, with no click. The installer fence itself grants no `/tmp` write and is not affected.
- **Same class:** the ssh-agent's launchd listener, `/private/tmp/com.apple.launchd.*/Listeners`. Newer macOS versions may keep it under `/var/run/com.apple.launchd.*`, which no socket rule names.
- **Precondition:** a tmux server on the default socket: the user's own, a persisted local shell tab, or an agent tab with Mobile access.
- **Why defences don't stop it:** `docs/context/agent_authority.md` (~825) and threat row 672 count the default tmux server as out of reach because connecting to its path is denied. Moving the file is a file write.
- **Impact:** code execution as the user, outside the fence.
- **Fix:** give `/tmp/tmux-<uid>` and the launchd listener folders to `seatbelt_hidden::deny_folders` in `sandbox_exec_profile`, so every builder gets them, existing or not. Add both to the real-sandbox test beside `the_ssh_control_folder_cannot_be_read_moved_linked_or_reached`. A private `-L` socket for the desktop, as server mode has, would be a second layer.

### F06-2 The default allowlist shows git's credential file to every fenced agent, installer and probe — severity: medium — tier 3 (agent), tier 4 (installer), tier 1 (probe) — confidence: confirmed (reading) — platforms: Linux, macOS

- **Attacker:** reads `~/.config/git/credentials` and sends it out; the fence keeps the network.
- **Path:** `schema/settings.rs:22` lists `~/.config/git` in `DEFAULT_AGENT_FENCE_PATHS` → `agent_fence.rs:621` `configured_read_only_paths` → bound read-only at `agent_fence.rs:1962` (Linux) and 2782 (macOS). `install_fence.rs:332` `toolchain_read_only` starts from the same list for installers and probes.
- **Precondition:** the user has git's `store` helper on the XDG path. Git writes there when `~/.git-credentials` is absent and the XDG file exists. The same view shows tokens kept in `~/.gitconfig` (`http.extraHeader`, `url.*.insteadOf`) and registry tokens in `~/.cargo/config.toml`.
- **Why defences don't stop it:** only Cargo's `credentials` and `credentials.toml` are masked (`agent_fence.rs:1291` `cargo_credential_paths`). The list's comment says secrets are intentionally absent.
- **Impact:** a plain-text Git host token with the user's push rights. Row 721 says no token is reachable by an installer.
- **Fix:** add `~/.config/git/credentials` (and `$XDG_CONFIG_HOME/git/credentials`) to the paths that `mask_cargo_credentials` and the Seatbelt `hidden` list cover, in all fences. Say in the settings text that `~/.gitconfig` is shown.

### F06-3 Codex's prefetch writes through links an installer left in the install root — severity: medium — tier 4 — confidence: confirmed (code; open flags checked synthetically) — platforms: Linux, macOS

- **Attacker:** any CLI's hostile installer or npm `postinstall`. All installers share one writable root. It leaves `<root>/.codex/packages/standalone/.prefetch.<version>-<target>.tar.gz.part` as a link to a file of the user's, or makes `standalone` or `releases` a link to a folder.
- **Path:** the user later presses Install or Update for Codex → `commands/agents.rs` `prefetch_release` (~716) → `services/agent/codex_package.rs` `prefetch` (118) → `seed` (142) → `fetch_from` (228), which runs in the app's process, outside any fence, with plain `std::fs`. `held()` (203) uses `fs::metadata`, which follows the link. The open at 255 follows it too: a 206 answer appends package bytes, a 200 answer truncates the file first. `create_dir_all` (155, 301), `tar -C` and `rename` (322) follow a linked folder.
- **Why defences don't stop it:** the digest check comes after the writing and then removes only the link. `drop_other_parts` keeps exactly the name that matches. The installer has the network and can read the current version from the channel, or plant many future names. `docs/install_fence_plan.md` and row 726 say only that the step "executes nothing it downloads".
- **Impact:** loss or corruption of any file the user can write, and package folders created outside the root: a write out of the install fence. The content is not the attacker's, so no code execution was found. A FIFO with the `.part` name blocks a runtime thread.
- **Fix:** open the tree through `home_io::HomeDir` / `HomeFile` (as every write into an agent home does) and unpack by handle, or run fetch and unpack inside `install_fence::wrap`. `RunTmp::create` (`install_fence.rs:100`) already treats the same root as hostile.

### F06-4 Linux: Unix sockets outside `/run`, `/tmp` and the home stay reachable, LXD's and Incus's among them — severity: medium — tier 3 (agent), tier 1 (probe), tier 4 (installer) — confidence: plausible — platforms: Linux

- **Attacker:** talks to `/var/snap/lxd/common/lxd/unix.socket`, `/var/lib/lxd/unix.socket` or `/var/lib/incus/unix.socket` and starts a privileged container with the host's `/` mounted.
- **Path:** `agent_fence.rs:1531` `bwrap_args` binds `/` read-only and covers only `/tmp`, `/run`, `/dev`, `/proc` and the home. A read-only mount does not stop `connect()` on a socket. The Landlock scope covers abstract sockets only.
- **Precondition:** the user is in the `lxd` or `incus-admin` group (some distributions add the first user to `lxd`) and the daemon is installed. Not present on this machine, so not run.
- **Impact:** root on the host, past every fence of the app. Docker's and Podman's sockets are under `/run` and are hidden; these are the same kind of socket in another place.
- **Fix:** cover the known daemon folders with `--tmpfs` where they exist, in the shared base that the agent, probe and installer fences use. A sweep of listening path sockets (`/proc/net/unix`) at spawn could name the rest.

### F06-5 Linux: crash dumps and `/var/tmp` are readable in every fence — severity: low — tier 3 / 1 / 4 — confidence: confirmed (visibility) — platforms: Linux

- `bwrap_args` (`agent_fence.rs:1531–1573`) leaves `/var/crash`, `/var/lib/systemd/coredump` and `/var/tmp` visible. A crash report of the user's own process is readable by that user and holds its memory, which can include tokens, mail text or a password. Projects on other disks are readable as well.
- Row 671 records that `/` is readable, but names none of these, and the user is unlikely to expect them.
- **Fix:** `--tmpfs` over the three folders; mask registered projects that lie outside the home and are not a root of the scope, as `agent_privacy::mask_dirs` does for local-models-only ones.

### F06-6 macOS: an agent can replace its own home or project folder with a link that the app then follows — severity: low — tier 3 — confidence: plausible — platforms: macOS

- `sandbox_exec_profile` allows `file-write*` on `own_home` and the roots as `subpath` (`agent_fence.rs:2580–2590`), which matches the folder itself. The code's own comment on `resolve_spelling` (2281–2286) says an agent can rename its root or home away and leave a link.
- The profile refuses to follow such a link, but the app does not: `agent_home.rs:278` `create_private_dir` accepts it through `is_dir()`, `home_io.rs` `open_root` (~118) opens the home by name, and `existing_homes_under` (`agent_home.rs:1150`) keeps it in the login keeper's sweep.
- **Impact:** at the next spawn or sweep the app writes its hooks, skills and login copies into, and adopts login files from, the folder the link names, for example the user's real home. No route to attacker-chosen content or code was found.
- **Fix:** pin the home and each root as `literal` in `pinned` (as `.git` is), and open the home entry with `O_NOFOLLOW` relative to the homes root.

### F06-7 The folder-trust check reads an agent's `.claude.json` by path — severity: low — tier 3 — confidence: confirmed (reading) — platforms: Linux, macOS

- `services/sandbox.rs:1989` `claude_folder_trusted` calls `std::fs::read` on `<agent home>/.claude.json`, which the agent writes. It is reached from the command `claude_folder_trusted` (`commands/agents.rs:2763`) around Claude tab launches.
- A FIFO parks a blocking thread for each call, and a huge sparse file is read whole. It is the class of gaps 92 and 146, at a site neither row names.
- **Fix:** `HomeFile::open_existing(home, ".claude.json")` with `read_capped`.

### F06-8 A hostile CLI package can exhaust memory or hang the app through unbounded output and reads — severity: low — tier 1 (probes), tier 4 (installer) — confidence: confirmed (reading) — platforms: all

- **Probes:** `wait_with_output` keeps everything the CLI prints until the timeout: `agent_registry.rs` `probe_agent_version` (~944), `commands/agents.rs:2345` (usage) and 2463 (login check), `claude_doctor.rs:241`. Only `model_catalog::list` caps its output.
- **Installer:** `commands/agents.rs:768` `run_installer` keeps every line without a bound and has no timeout; a background child that holds stdout open keeps the install running for good.
- **Manifest:** `agent_latest.rs:303` `npm_version_near` reads `package.json` in the install tree with `read_to_string`: no cap, and it blocks on a FIFO.
- **Race:** `RunTmp::create` (`install_fence.rs:100–122`) checks `.tmp` for a link and then uses it by path. The run lock is per CLI while the root is shared, so another CLI's running installer can swap the folder in between; a temp dir then lands at the link's target.
- **Fix:** the capped reader `model_catalog` uses, for all probes; a line cap and an idle limit in `run_installer`; `home_io::read_record_capped` for the manifest; one install lock for the whole root.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence (file:line) |
|---|---|---|---|
| 1 | fixed | holds | installs read-only in the fence; `bwrap` only through `paths::system_executable` (`agent_fence.rs:975–1031`); install dirs only in `agent_launch_path` (`paths.rs:662`) |
| 7, 16, 42 | fixed | hold | control pins and protected paths (`agent_fence.rs:1937–2114`, 2782 ff.); OpenCode logins filtered (`agent_auth.rs:394`, 492) |
| 30 | fixed, residual | unchanged | bubblewrap still takes the paths by name |
| 43 | fixed | not re-traced | — |
| 56 | fixed | holds | `launch_prep.rs` `cwd_within` checks; `git_guard.rs` worktree filter |
| 77, 92, 95 | fixed | 95 holds; 92 holds for its own sites, one more site found (F06-7); 77 not re-traced | `sandbox.rs:1989` |
| 93 | fixed | holds | every probe goes through `into_probe_fence`; updates only for a copy in the install home (`commands/agents.rs` ~500–560) |
| 131 | open | open | `services/skills.rs:434`, 463, 473 `remove_dir_all` by path |
| 134, 135, 178 | open | open | `agent_auth.rs:492–497`: every CLI but OpenCode is adopted whole; `account_of` (230) knows Codex only |
| 145 | open | open | `agent_home.rs:544` `trust_claude_added_dirs`, called from `launch_prep.rs` `trust_added_box_roots` |
| 146 | open | open, plus F06-7 and F06-8 | `agent_home.rs:852`, 889, 925; `agent_auth.rs:650`, 959, 1445; `agent_global.rs:149`, 174 |
| 147 | open | open (seed marker; the gate scripts were not checked) | `agent_home.rs:437`, 442 |
| 164 | fixed | holds in agent, installer and probe fences | `agent_fence.rs:675–866`; `install_fence.rs:324–361`; `probe.rs:212`, 278 |
| 168 | open | open | `terminal/mod.rs:2833`; root is never a Mobile scope, so the Host session is not tmux-wrapped |
| 169 | open | not re-traced (runtime reviewer) | — |
| 175 | fixed on paper | the ssh folder is denied last in every profile; the class is still open for the tmux and ssh-agent sockets (F06-1) | `seatbelt_hidden.rs` `deny_ssh_masters` |
| 176 | fixed on paper | covered by the same denial; the second layer was not checked here | same |

## Threat-model rows that are stale, false or missing

- **672** (macOS): counts the default tmux server and the ssh-agent listener as out of reach. False while the files can be moved (F06-1). `docs/context/agent_authority.md` ~825 says the same.
- **695** (per-CLI model list): "outside the fence, as the version probes do". Stale: `model_catalog::list` and the version probes run in the probe fence.
- **721** (one-click installers): still calls gap 164 open (fixed 12-11), and "no … token … is reachable" is false for `~/.config/git/credentials` (F06-2).
- **726** (Codex prefetch): says nothing about links in the installer-writable tree (F06-3).
- **728** (update check): "hides your home except for what the install root's files name (gap 164)" is stale, and the allowlist is missing from the text.
- **608, 725**: still mark gaps 175 and 176 as open for macOS although both were fixed on paper on 12-22.
- **671** (Linux): does not name crash dumps, `/var/tmp`, or daemon sockets under `/var` (F06-4, F06-5).
- `launch_prep.rs` ~120, comment on `inject_api_keys`: "the Host session is tmux-wrapped like any agent tab" contradicts gap 168 and the frontend rule.
- AGENTS.md says installers, updates, removals and probes run only through the install fence. `npm uninstall -g` of a copy outside the install root does not (`commands/agents.rs:954`, 1019). Row 721 records this; the invariant's wording does not.

## Invariants checked

- **Installers, updates, probes only through `install_fence`:** holds. Install, update and removal from the install root go through `into_install_fence`; version, usage, warm-up, login check, model list and `claude doctor` go through `into_probe_fence`. `assistant_model_probe` uses the full agent fence. The exceptions are the host `npm uninstall` above, the visible terminal fallback after a click, Windows (no fence), Codex's in-process prefetch (F06-3), and the CI-only `live_install.rs`, which is compiled for tests only.
- **Fail closed:** holds. A missing or unusable bubblewrap or `sandbox-exec` refuses agents, installers and probes. `launch_prep.rs` refuses any local agent that no arm handled (`unfenced_local_agent_allowed`).
- **Host session:** holds. `decide()` accepts `host_session` only without a project id (`agent_fence.rs:239`). The only place that sets it is the root + menu (`NewTabMenu.tsx:326`); a restored one is paused (`tabEntries.ts:336`). The phone's headless spawns never set it, and control variables from a saved tab are stripped (`launch_prep.rs:77–98`).
- **Install root never on `effective_path`:** holds (`paths.rs:431`, 662). `agent_launch_path` is used only for agents.
- **Agent-global layer never mounted into a fence:** holds.
- **Agent memories read by handle, capped:** holds (`services/agent_memory.rs`).
- **Local models only:** the gate, the stamp and the masks fail closed on an unreadable registry (`agent_privacy.rs`, part read).
- **Phone helper on macOS (`launchd.rs`):** fixed label, escaped path, bounded wait and retries. No finding.
- **Windows:** no fence, by design; the first agent launch needs the user's acceptance (`PlatformUnaccepted`).

## Hardening notes (not vulnerabilities)

- An agent tab inherits the app's whole environment (`terminal/mod.rs` `build_command`), so tokens the user exported in the shell that started the app reach fenced agents. `docs/threat_model.md:797` lists part of this as backlog.
- All agent CLIs share one install root: one hostile package can replace every other CLI's binary, which then runs in that CLI's fences with its login. Recorded in row 721; per-CLI roots would end it.
- Between `drop_planted_roots` (`fs_confine.rs:167`) and bubblewrap opening a root by path, an agent that can write a parent project can swap a nested root for a link. Same kind as gap 30's residual; not raced.
- `services/skills.rs:491` `list_installed_at` follows links and reads each `SKILL.md` without a cap.
- On Windows an installer's folders are in the user's `Path` until `install_user_path::guard()` drops.
- `git_guard::guard_paths` covers the roots, the cwd's repository and the app's worktrees, not other nested repositories or `.git/modules/*`. Left to the git reviewer.
- No check that refuses the user's home as a project folder was found by search; the agent would then see the whole home except the state dir and Cargo's credentials. Not traced.

## Second pass

Same day, same HEAD, read-only. New: 2 medium on macOS (F06-11, F06-12), 3 low (F06-9, F06-10, F06-13). F06-1 stays high and plausible; no Mac has run it.

### Coverage now

- **Read whole (production part):** `copilot_auth.rs`, `claude_token.rs`, `claude_limits.rs` with its `line.sh` and tests, `src-core/src/services/fence_scope.rs` (re-exported in `services/mod.rs:41`), `agent_privacy.rs` 1300 to the end, `local_runtime/install.rs`, `port_forward/bound_socket.rs`, `src/lib/agents/limitHandoff.ts`, `TerminalLimitHandoff.tsx`, `TerminalDeadPaneCard.tsx`.
- **Read in part, for the question asked:** `sandbox.rs` 1–1260 (container argv), `tmux_local.rs`, `local_runtime/process.rs`, `tunnel.rs`, `api_proxy/runtime_route.rs`, `http_local.rs` 530–560, `mobile_control/pty_bridge.rs` 690–850, the Seatbelt tests.
- **Diffs:** the files of this area, both ranges (table below).
- **Still not covered:** the managed oMLX copy (`fcc3c3c58`, after both ranges; `install/omlx.rs`, `omlx/trial.rs`): only its spawns were searched. Its install script and probe go through `install_fence`; `hdiutil detach` and `codesign` run on the host with fixed programs. The tests of the files above were not all read.
- No finding in `fence_scope` (refuses to start when the scope cannot be entered; covers abstract sockets only, by design), `claude_limits`, `agent_privacy` 1300–end, or the container argv (capabilities dropped, `no-new-privileges`, no engine socket, secrets as names only).

### F06-1, hardened

**The profile lines that allow it** (`services/agent/agent_fence.rs`):

- 2664: `let mut dirs: Vec<String> = ["/private/tmp", "/tmp"]…` (`seatbelt_temp_dirs`), added at 2779 for a tab: `writable.extend(seatbelt_temp_dirs(user_tmp.clone()));`, at 2692 for one-shots, and at `install_fence/probe.rs:259` for probes: `writable: fence::seatbelt_temp_dirs(None)`.
- 2580: `inputs.push_rules(&mut p, "allow file-write*", "subpath", inputs.roots.iter().chain(&inputs.writable));` renders `(allow file-write* (subpath "/private/tmp"))`. No later rule takes `/private/tmp/tmux-<uid>` back: `deny_ssh_masters` names only `possible_control_dirs()`.
- 2621–2622 deny connect and bind below the shared temps. 2637–2643 allow connect below the private temp, the own home and restored paths, and bind below the private temp. So the rules follow the path a socket has at the moment of the connect.

**Where the socket is.** The desktop passes neither `-S` nor `-L` and never sets `TMUX_TMPDIR`:

- `tmux_local.rs:91–97`: `socket_args()` gives `-L <socket>` in server mode, else `Vec::new()`; the comment at 83 says "The desktop passes no `-L` and shares the default server as before."
- `commands/mobile_control.rs:570–572`: the "socket lives at `$TMUX_TMPDIR/tmux-$UID/default` — and `TMUX_TMPDIR` is unset in a normal desktop session, so that is `/tmp`."
- On macOS that is `/private/tmp/tmux-<uid>/default`, in a `0700` folder of the same user.

**Who has a server there.** Local shell tabs: `shouldPersistLocalTab` (`src/lib/terminal/tmuxSession.ts:187`) keeps every local shell in tmux while `persist_local_sessions` is on, and that is the default (`schema/settings.rs:1759`). So one open shell tab is enough where tmux is installed. Also agent tabs with Mobile access, and any tmux the user started.

**Steps, out of the fence (needs no user action after the agent runs):**

1. `mv /private/tmp/tmux-$UID/default "$TMPDIR/s"` (or `ln`, which leaves the original usable and is not noticed).
2. `tmux -S "$TMPDIR/s" new-window '<command>'`. With `-S`, tmux does not check the folder.
3. The server, which is outside the sandbox, starts the command as the user.

**Steps, planted server:**

1. Start any listener on `$TMPDIR/s`: binding there is allowed (2643).
2. Rename it onto `/private/tmp/tmux-$UID/default`. The deny at 2622 covers `bind`, not the rename, so the comment above it ("an agent cannot stand in for a server a user process will look for there") does not hold.
3. **Why it is picked up:** each `tmux` client of the app and of the user opens that path by name. The client checks the folder's owner and mode, which are unchanged, and not who listens. The next `new-session`, attach or `list-panes` goes to the agent, with the client's environment and what the user types. The local-models-only sweep (`agent_privacy.rs` 1300 ff.) reads the same server, so it can be told that no tab runs.

**What would refute it:**

- Seatbelt refuses to rename or link a socket file under an allowed `file-write*`. The app's own gap 175 fix assumes it does not.
- Seatbelt judges a connect by something other than the present path.
- No tmux is installed, or no server runs on the default socket (this refutes only the first direction).
- A `TMUX_TMPDIR` that the user exports to a folder outside the shared temps.

**What was run:** on Linux, a renamed and a hard-linked listening socket both still connect (`work/06/tmuxsock.py`). The macOS tests cover a direct connect in `/tmp` and moving the ssh folder's sockets, not tmux's. A ten-line addition to `seatbelt_tests.rs` would decide it in CI: the test at 600–620, on a folder `/private/tmp/tmux-…`.

### macOS: what the profile leaves open under shared temp locations

"Hidden" is denied for read and write. The profile starts with `(allow default)`, so a place no rule names is readable, and its sockets can be connected to.

| Path | In the profile | Consequence |
|---|---|---|
| `/private/tmp/tmux-<uid>/default` | read, write; connect denied at this path only | code execution outside the fence (F06-1) |
| `/private/tmp/com.apple.launchd.*/Listeners` (ssh-agent) | same | moved like tmux's: the agent signs with the user's loaded ssh keys (F06-1's class). Depends on whether the folder's owner is the user; not checked on a Mac |
| `/var/run/com.apple.launchd.*` | not named: connect allowed | if a macOS version keeps the ssh-agent there, it is reachable with no trick. To check on a Mac |
| Other servers' sockets in `/tmp` (databases such as MySQL's `mysql.sock` and PostgreSQL's `.s.PGSQL.5432`, terminals, editors) | write; connect denied at this path only | the same move reaches a local database that trusts the local user, or a terminal's control socket |
| `/tmp/<slug>-ssh-<uid>` (ssh masters, runtime tunnels, VM control sockets that need a short path) | hidden, link and bind denied | closed on paper (gaps 175, 176) |
| `/private/tmp`, ordinary files | read, write | shared by all scopes and unfenced programs (F06-12) |
| `/private/var/folders/…/T` (`$TMPDIR`) | hidden, except the scope's own `<slug>-tmp/<hash>` | none found |
| `/private/var/folders/…/C` (user cache) | read, write | F06-11 |
| `/private/var/folders/…/0` (user folder) | readable, not named | F06-11 |
| `/private/var/tmp` | read only | the user's files there are readable, as in F06-5 |
| `/var/run/docker.sock` | connect denied | closed; other engines keep their sockets in the home, also denied |
| `/var/run/mDNSResponder`, `syslog`, `cupsd`, `usbmuxd`, a VPN daemon's socket | connect allowed | DNS is needed. Printing without the approval card, a connected phone's pairing service and VPN status depend on each daemon's own check. Not tried |

Probes have the same view with no scope (`probe.rs:259`), except that they do not get `…/C`. The installer fence has no write below `/tmp`.

**Fix for the class:** stop granting `/private/tmp` as a whole. Deny it like `$TMPDIR` and allow only one per-scope folder in it. If tools that name `/tmp` outright must work, at least deny every `tmux-*` and `com.apple.launchd.*` folder, and deny `file-write*` and `file-link` on sockets by file type (`(vnode-type SOCKET)`), if the profile language on all supported versions accepts it.

### Linux: what is visible under `/tmp`, `/run`, `/var` and the runtime folder

From `bwrap_args` (`agent_fence.rs:1531–1573`) and a listing by name inside this session's own fence. No file was opened.

| Path | Inside | Harmless? |
|---|---|---|
| `/tmp` | empty tmpfs per fence | yes: no host file or socket |
| `/run`, and `/var/run`, `/var/lock` (links into it) | empty tmpfs | yes: Docker, Podman, D-Bus, systemd and the keyring's sockets are gone |
| `/run/user/<uid>` | not mounted; what is there the CLI made itself | yes |
| `/run/systemd/resolve` | host folder, read-only, with two sockets of mode 0666 | yes with a network, as DNS is open anyway. `…resolve.Monitor` would show other programs' lookups; access is up to the system's policy, not tried. Removed when the network is cut (`insert_local_lane`) |
| `/run/current-system` | NixOS only, read-only | yes |
| `/run/<slug>-lane`, `/run/<slug>-tabs` | the app's own sockets, only where given to the tab | yes: meant for the agent |
| `/var/lib/lxd`, `/var/lib/incus`, `/var/snap/lxd` | host's, connect works | **no: F06-4** |
| other sockets under `/var/lib` (a database's, for example `/var/lib/mysql/mysql.sock` on some distributions; a Kerberos proxy's) | host's, connect works | depends on the daemon: one that trusts the peer's user id gives the agent the user's rights in it. Part of F06-4 |
| `/var/crash`, `/var/lib/systemd/coredump`, `/var/tmp` | readable by normal file rights | **no: F06-5** |
| `/var/log`, `/var/log/journal` | readable by normal file rights **and the user's groups** | **no: adds to F06-5** |
| `/var/lib/docker`, `containerd`, `NetworkManager`, `tailscale`, crontabs | present, not readable by the user | yes |
| `/var/cache`, `/var/backups`, `/var/spool`, `/var/lib/*` otherwise | package state | yes, as far as listed |

Here no socket or FIFO exists under `/var` to a depth of six folders.

**Correction to F06-5:** it is wider than written. bubblewrap keeps the user's supplementary groups, so a user in `adm` (the first user on some distributions) shows every fenced agent, probe and installer `/var/log/syslog`, `auth.log` and the system journal: all `test -r` true here. They hold host names, `sudo` command lines and whatever programs log. Severity stays low. The fix gains `/var/log`.

### F06-9 The first Copilot token found in any agent home becomes everybody's sign-in — severity: low — tier 3 — confidence: confirmed (reading) — platforms: Linux, macOS

- **Attacker:** a prompt-injected agent of any CLI writes a token of its own account into its home's `.copilot/config.json`.
- **Path:** `copilot_auth.rs:333` `sweep` runs every few seconds over all homes → 281 `process_config` → 197 `should_adopt`: `None => true`. With nothing stored (never signed in, or signed out), the token goes into the keyring and `inject_env` gives it to every scope's Copilot and the Host session.
- **Why defences don't stop it:** the token's shape is checked, not its account. A later real `/login` is refused while the planted token is valid ("kept the stored one") and stripped from the file; the user has to sign out in settings first.
- **Impact:** all Copilot tabs work on the attacker's account; what that account can see depends on Copilot's session sync. Same class as gaps 135 and 178, which do not name Copilot.
- **Also:** `file.read()` in `process_config` has no cap and runs unattended, so a huge sparse `config.json` exhausts the app's memory with no spawn. Gap 146's row speaks of reads at spawn; this and the login keeper (`agent_auth.rs:650`, 1445) need none.
- **Fix:** adopt a first token only from a home with a running Copilot tab, and ask the user with the GitHub login shown. Read with a cap.

### F06-10 Claude's one-year token is sent to every remote host a Claude tab opens on — severity: low — tier 3 (the user opens a remote Claude tab) — confidence: confirmed (reading) — platforms: all with remote projects

- **Path:** `claude_token.rs:270` `inject_remote` → `ssh_exec.rs:1840` `SendEnv`. The setting is on by default (`schema/settings.rs:1588`; an unreadable settings file also counts as on, `claude_token.rs:199`). The host's shell decides whether to use the token (`remote_export_line`), so it is sent to hosts with a login of their own too.
- **Attacker:** the administrator of a shared machine, or anyone holding the account there.
- **Impact:** a long-lived token for inference on the user's plan. The settings text says how it is sent and when a host "uses it", not that every host gets it. `docs/threat_model.md` has no row for this token.
- **Fix:** off by default or a choice per host; ask the host first whether it has a login; treat an unreadable settings file as off; add the row.

### F06-11 macOS: the user's system cache is writable and the system user folder readable in every agent fence — severity: medium — tier 3 — confidence: plausible — platforms: macOS

- **Path:** `seatbelt_temp_dirs` grants `…/C` beside `$TMPDIR` (`agent_fence.rs:2398`, 2663) for clang's module cache. `seatbelt_user_tmp_hidden` hides only `…/T`. The sibling `…/0` is not named, so `(allow default)` leaves it readable.
- **Read:** as I know macOS, versions before 15 keep the notification database in `…/0/com.apple.notificationcenter/db2`: the text of the user's notifications, one-time codes and message previews included. I could not check this on a Mac.
- **Write:** command-line clang and Swift load precompiled modules from `…/C/clang/ModuleCache`. A changed module could alter what the user's own, unfenced build compiles. Not shown.
- **Fix:** hide the whole per-user folder (`…/0`, `C`, `T`, `X`), allow the private temp dir, and point clang's module cache into it.

### F06-12 macOS: all scopes and unfenced sessions share Claude's work folder in `/tmp` — severity: medium — tier 3 — confidence: plausible — platforms: macOS

- **Path:** Claude Code keeps scratch files and background-task output in `/tmp/claude-<uid>/<folder>/<session>/`. That path was seen in this session on Linux, where `/tmp` is private. On macOS the profile sets `TMPDIR`, but nothing in the app sets `CLAUDE_CODE_TMPDIR` (searched), and `/private/tmp` is shared and writable.
- **Attacker:** a fenced agent of one project reads another scope's output there and changes a script that the other session is about to run.
- **Impact:** scope isolation is broken in both directions. Where the other session is the root console's Host session, or a Claude the user runs in their own terminal, the changed script runs outside the fence.
- **Why defences don't stop it:** row 672 says "`/tmp` files stay shared" as an accepted limit, without this consequence.
- **To check:** whether Claude follows `TMPDIR` on macOS; if it does, this falls.
- **Fix:** set `CLAUDE_CODE_TMPDIR` to the private temp dir in both fences, and to a folder under the state directory for the Host session; better, the class fix above.

### F06-13 A prefix-less binding in the user's own tmux config gives a paired phone a shell, also on a dead agent pane — severity: low — tier 4 (paired or stolen phone) — confidence: confirmed (tmux behaviour run; bridge read) — platforms: Linux, macOS

- **Path:** the app's sessions run on the user's default server, with their `~/.tmux.conf`. `prefix None` (`tmux_local.rs:705–715`) turns off prefix keys. Bindings made with `bind -n` stay active in the root table, and `pty_bridge.rs` `MouseReportFilter` drops mouse reports only.
- **Run:** `work/06/tmux_rootbind.py`, tmux 3.6 on a private server with the app's options and `bind -n M-n new-window`. On a dead pane, prefix and `c` did nothing; Alt-n opened a new window with a live shell.
- **Precondition:** the user has a `bind -n` for `new-window`, `split-window` or similar.
- **Impact:** an unfenced shell on the host with "No shells on the phone" on. Gap 43's guarantee and the sentence "no *keystroke* from a paired phone can open…" in `docs/context/root_console.md` fail for these users. Gap 44's residual names only the mouse menu.
- **Fix:** set the session's `key-table` option to an empty table (run: Alt-n then opens nothing). It is per session, so the desktop loses its wheel and drag bindings unless they are copied, which is why gap 44's fix left it out. Or run the app's sessions on a `-L` server of their own. That also closes F06-1 for the app's sessions if the socket lies in the state directory.

### Gaps traced again

| Gap | Now | Evidence |
|---|---|---|
| 43 | holds, except for F06-13 | `tmux_local.rs:656–672`: no trailing shell for a fenced command, `remain-on-exit` on; `is_fence` (362) goes by the launcher's name or the fence marker; the dead-pane card opens a shell only on a click |
| 77 | holds | `TerminalLimitHandoff.tsx` only opens the dialog, with the matched line quoted (`limitHandoff.ts` `quotableLine`); `agent_limit_auto_handoff` is read nowhere in production |
| 169 | open, wording to correct | Lemonade is started with cache, config and model folders below `<state>/local-runtimes/<id>` (`process.rs:475–486`), not `~/.cache/lemonade`. It and LM Studio still run unfenced on the host and fetch engines there with no pin of the app's; LM Studio's install script is unpinned (`install.rs:84`) |
| 176 | second layer holds as described | device and inode recorded after the bind (`port_forward.rs:1025`), compared in `tunnel.rs:312` `live_row`, by the app's client before and after its connect (`http_local.rs:542`, 547), by the relay right before its dial (`runtime_route.rs:622`); the relay's gap between connect and write remains, as recorded |

### New spawns in the two commit ranges

"By design" means it was never meant to be fenced: not an agent CLI, or a visible terminal line after a click.

| Commit | New or changed spawn | In `install_fence`? |
|---|---|---|
| `328fc46d8` | installer lines for uv, SWE-agent and Goose | yes, all through `installer_command` → `into_install_fence`. SWE-agent installs from an unpinned default branch. The visible terminal fallback and remote installs run unfenced, as before. Windows has no fence |
| `6345ca6b7` | `launchctl`, `tasklist`, `pgrep`, `open`, `snap` for Ollama | no, by design |
| `45adb07c2` | none in the backend; OpenVPN, Homebrew and nvm lines typed into a terminal tab | no, by design. Homebrew's script comes from its branch head, unpinned; nvm is pinned |
| `45d5ac4e7` | `launchctl` for the phone helper, fixed arguments | no, by design |
| `fe7e39271` | `dpkg -S`, and a `sudo` line in a terminal tab | no, by design (updater reviewer) |
| `7e2217f1e` | the CI-only live install | compiled for tests only; its version probe uses the probe fence |
| `f977d3f23`, `ae11b3a4c`, `a7e1cd959` | none in this area | — |
| `a44325f1b` to `6636da19d` | none in this area (`a44325f1b` changes a test scan) | — |

No agent CLI installer, update or probe added in these ranges runs outside `install_fence` on Linux or macOS. The PATH invariant holds: nvm's folder goes first only for `node`, `npm`, `npx` and `corepack`, and never names the install root.

### Other corrections and notes

- F06-1's text said a persisted shell tab is one possible precondition. It is the normal case: the setting is on by default.
- The status rows for gaps 43, 77, 169 and 176 in the first pass ("not re-traced") are replaced by the table above, and its "Not read" list by the coverage here.
- Hardening: `create_cli_home_dirs` (`328fc46d8`) makes `.sweagent/trajectories` by path after a link check (gap 147's class; at worst an empty folder elsewhere). I found no check that refuses a `:` in the folder path of a container project, where `-v src:dst` would be split wrongly.
