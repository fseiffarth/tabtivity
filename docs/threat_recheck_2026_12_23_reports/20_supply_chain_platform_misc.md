# 20 Supply chain, CI, release, update; platform helpers, VPN, voice, completion, rest: full threat reanalysis 2026-12-23

HEAD `cdc8abfad`, `develop`, clean tree. Read-only; nothing built, nothing run live. Paths are relative to the repository; `S/` stands for `src-tauri/src/services/`, `C/` for `src-tauri/src/commands/`.

## Coverage

**Read whole:** `.github/workflows/{ci-cd,release,security,pages,pr-hygiene,mac-installs}.yml`, `.github/dependabot.yml`, `scripts/ci-skip.sh`, `deny.toml`, `.githooks/{pre-commit,pre-merge-commit,pre-push}`, `docs/context/release_signing.md`, `src-tauri/build.rs`, `package.json`, `src-tauri/tauri*.conf.json`, `.cargo/config.toml`, `S/app_update.rs`, `S/app_update/deb.rs`, `C/app_update.rs`, `S/openvpn.rs`, `S/openvpn/macos.rs`, `C/openvpn.rs`, `src/lib/mobileVpn.ts`, `src/lib/remote/vpn/{vpnConnect,vpnAutoConnect,vpnGate}.ts`, `scripts/{package-dev,package-server-deb,ci-apt-install,check-mac-signature,retain-dev-build,bump-version,install_phone}.sh`, `scripts/dependabot_absorb.py`, `scripts/lib/dev-launcher.sh`, the three `start-tabtivity-*.sh` launchers, the entitlements, `Info.plist` and `.desktop` files, `S/voice/{mod,models,piper}.rs`, `C/voice.rs`, `S/copilot/{process,remote,rpc,session}.rs`, `C/copilot.rs`, `C/spell.rs`, `S/win_links.rs`, `C/power.rs`, `C/default_apps.rs`, `S/webkit_gpu.rs`, `scripts/privacy-reviewed-binaries.txt`.

**In part:** `.githooks/post-commit` (most), `scripts/privacy-check.sh` (nearly all), `scripts/package-dev-auto.sh` (40-400), the `Cargo.toml` files, `Cargo.lock` (with a parser), `S/dev_build.rs` (header), `src/components/layout/UpdatesPanel.tsx`, `src-tauri/src/paths.rs`, `S/voice/{tts,session,ssip}.rs`, `src/lib/voice/{voiceCommands,desktopVoice}.ts`, `S/copilot/{policy,credentials,documents,requests}.rs`, `S/spell.rs`, `C/network.rs`, `S/net_usage.rs`, `S/platform/{mod,workspace_settings,x11}.rs`, `S/os_open.rs` (1-385), `S/webkit_video.rs`, `S/dev_todo.rs`, `S/desktop_space.rs`, `S/agent/agent_latest.rs` (1-140), `S/agent/codex_package.rs` (95-290), `S/local_runtime/install/omlx.rs` (1-260), `C/ollama.rs` (privileged lines, completion), `S/ollama_client/source.rs`, `C/mobile_control.rs` (850-1000), `S/mcp/git_push_mcp.rs` (release lane), `C/usage_stats.rs`.

**Searched for spawns, file writes and network only:** `S/platform/{macos*,windows*,wayland_kde,null}.rs`, `src/lib/{lantern,lessons,hintChance}`, `S/token_stats.rs`.

**Not read:** `S/voice/{capture,cpu,gpu,lang,phantom,resample,stt,vad}.rs`, `C/agents/daily_check.rs`, `scripts/{fresh-vm,server-vm,server-isolation-test,package-local,ci-failed-first}.sh` (searched only), `scripts/codeql_reviewed.py`, `install_phone.ps1`, `docs/start-qa-runner.sh`, `scripts/verify-cli/*`, `S/brand_migration/{compat,host}.rs`, `S/vm.rs` and `S/ui_priority.rs` spawn sites. Reason: time, spent on the elevated and signing paths. GitHub's own settings (environment rules, tag rulesets, branch protection) are not in the tree and were not looked up.

**Synthetic checks run:** `work/20/deb_symlink_check.sh`: the first half of `deb.rs`'s root script, without root, on files made there. Result: the linked file's content is in a 755 folder with mode 644 before the hash check fails. Also `openvpn --version` and its man page (2.7.0) on this machine, and a parse of `Cargo.lock`.

## New findings

### F20-1 An imported `.ovpn` can load a library as root and send a root-only file's first lines to its server; the recorded residual is narrower — severity: medium — tier 4 — confidence: confirmed for the app's side; OpenVPN's part is from its 2.7.0 man page, not run — platforms: Linux, macOS (Windows' service applies its own option rules, not checked)
- A user picks an `.ovpn` file from someone else and connects. OpenVPN runs as root with that file. `--script-security 1` stops scripts, but not other directives that act as root.
- Path: `store_config` copies the bytes unread (`S/openvpn.rs:375-400`; checks passed: argument shape, `is_file`) → `openvpn_args` puts `--config <file> --script-security 1` first (`S/openvpn.rs:978-995`; the phone's twin at `:512`) → elevated spawn. No step looks at the directives except two narrow parsers (`config_requires_userpass` `:1261`, `config_declares_management` `:1280`).
- Beyond the recorded `plugin`, `log`, `status`, `cd`:
  - `pkcs11-providers <path>`, `providers <name>` and `engine <name>` load libraries into the root process.
  - `auth-user-pass <file>` reads two lines of any file as root and sends them to the profile's own server as name and password. `config_requires_userpass` returns false when a file is named, so the app asks for nothing. This one needs no file on the user's disk.
- Why the defences do not stop it: the flag covers scripts only. Dropping tunnels from imported bundles covers project bundles, not a config the user picks.
- Impact: root code execution where the attacker also has a library at a known path (a cloned project can hold it), or disclosure of two lines of a root-only file.
- Fix: one directive check in `S/openvpn.rs`, called from `store_config` and again before every connect (terminal and phone included): refuse `plugin`, `pkcs11-providers`, `providers`, `engine`, `iproute`, `config`, `cd`, `chroot`, `log*`, `status`, `writepid`, and any `auth-user-pass`, `askpass` or proxy login that names a file outside the store. Name the refused line to the user.

### F20-2 A `v*` tag runs the tagged commit's own release workflow with the signing environment — severity: medium — tier 1 — confidence: plausible (GitHub's environment and tag rules were not visible) — platforms: all, through the updater
- Someone who can push to the repository with workflow rights (a leaked token, a collaborator) commits a changed `release.yml` on any branch and tags it `v…`. A tag push runs the workflow file of that commit, so the checks in it are the attacker's to remove.
- Path: `on: push: tags: ['v*']` (`.github/workflows/release.yml:29-31`) → `environment: release`, which by the file's own comment admits "main and v* tags" (`:63-69`) → the "only what main holds" compare is a step of the same file (`:117-131`) → `RELEASE_SIGNING_KEY` (`:251`).
- Why the defences do not stop it: the pre-push hook (`.githooks/pre-push:159-169`) and the app's release card are local to the maintainer's machine.
- Impact: the signing key leaks, or a signed release reaches every user's updater.
- Not read: whether a tag ruleset or a required reviewer already closes it.
- Fix: let the `release` environment admit `main` only, and turn the tag route into a start of the workflow on `main` with the tag as input. A ruleset on `v*` tags plus a required reviewer is the settings-only version.

### F20-3 A stale VPN pidfile is adopted for any live process — severity: low (medium on Windows) — tier 1, by accident rather than by an attacker — confidence: confirmed by reading — platforms: Linux, Windows, macOS
- After a crash or reboot with a tunnel up, the pidfile stays in the state directory. At the next start its number may belong to another program, and the app takes that program for the tunnel.
- Path: start (`src-tauri/src/lib.rs:1267`) → `adopt_orphans` → `adopt_config` accepts any `pid_alive` pid (`S/openvpn.rs:2010-2032`) → `interactive_state` keeps it `Alive` (`:128-134`).
- Effects:
  - `any_tunnel_up` reads true (`:3209`), so `account_gate` (`:3228`) lets "only over VPN" mail (`S/mail/mail_engine.rs:1571`) and calendar accounts (`C/caldav.rs:161`) connect outside the tunnel.
  - `autoConnectVpnOnLaunch` skips the real connect (`src/lib/remote/vpn/vpnAutoConnect.ts:136`).
  - Disconnect or quit ends the unrelated process: silently with `taskkill /F` on Windows (`:158-168`, `:315-319`), after a password prompt and as root on Linux and macOS.
- Why the defences do not stop it: the name check exists (`pid_runs_openvpn`, `:2074`) but only the phone's status uses it, and it answers true off Linux.
- Fix: use `pid_runs_openvpn` in `adopt_config` and `interactive_state`, extend it to macOS and Windows, and record the start time beside the pid. `S/voice/ssip.rs` `is_ours` already does this for the speech server.

### F20-4 Read-aloud feeds agent and mail text to an unfenced, unmaintained native program — severity: low to medium — tier 2 to 3 — confidence: plausible (spawn confirmed; the parser weakness is from general knowledge, not verified here) — platforms: all with the natural voice installed
- The natural voice is the frozen Piper 2023.11.14-2 build, which carries an espeak-ng of that time. Text the user has read aloud can come from an agent answer or a message, so its author chooses the input of old C code.
- Path: `say_read` → `Command::new(dir.join(exe_name()))` with no `env_clear` and no fence (`S/voice/piper.rs:513-537`) → text on stdin after `piper_line`, which only folds control characters (`:407-411`).
- Why the defences do not stop it: the sha256 pin proves which build it is, not that it is sound. The upstream release is frozen, so no fix will arrive by update.
- Impact if a memory bug is reachable: code running as the user, outside every fence, with the app's environment.
- Fix: on Linux start it in a no-network, read-only sandbox with a cleared environment (the argument list in `S/copilot/process.rs:49-76` is the model); on macOS a probe profile from `S/install_fence.rs`. At minimum clear the environment everywhere.

### F20-5 The Copilot server can read a consented project's secret files, contrary to the settings text — severity: low (privacy) — tier 1 to 3 — confidence: mount confirmed; that the server reads or sends such a file is plausible, not seen — platforms: Linux
- The per-document checks refuse `.env` and key files, but the server process gets the whole folder.
- Path: `fence_args` binds the project read-only and starts there (`S/copilot/process.rs:72-74`) → the server is told the folder is its workspace (`S/copilot/session.rs:327-328`) → the network is shared with the host (no `--unshare-net`, `:49-62`).
- Why the defences do not stop it: `secret_shaped` (`S/copilot/policy.rs:92`) and the locked-project check (`S/agent/agent_privacy.rs:1071`) judge opened documents only. A nested project set to local models only is inside the same mount.
- Impact: the settings promise ".env and key files never go to Copilot" (`src/lib/i18n/en.ts:2157`; also `:11613`) rests on the vendor's server not looking.
- Fix: mount an empty folder as the workspace, as remote projects already do (`S/copilot/remote.rs:20-25`), and send documents only over the protocol.

### F20-6 The `.deb` update makes a root-read copy world-readable before it checks the hash — severity: low — tier 1, needs code already running as the user — confidence: confirmed for the order (synthetic); not run with root — platforms: Linux, `.deb` installs
- A program of the same user replaces the staged package with a link to a root-only file while the password prompt waits. Root copies the target into a folder anyone can read, then the hash check fails and deletes it.
- Path: `S/app_update/deb.rs:16-19`: `cp` follows the link, `chmod 755` and `644`, and only then `sha256sum -c`.
- Impact: a short window to read one root-only file. Installing a wrong package is not possible.
- Fix: hash the copy first and run both `chmod`s after it passed.

### F20-7 macOS and Windows take `openvpn` from PATH and run it elevated — severity: low — tier 1, needs code already running as the user — confidence: confirmed by reading, not run — platforms: macOS; Windows only when the app itself is elevated
- Path: `resolve_openvpn` returns the first `openvpn` on PATH, then the Homebrew prefixes, which the user owns (`S/openvpn/macos.rs:111-133`), and that path goes into the administrator prompt (`:195`). Windows asks PATH first too (`S/openvpn.rs:2927-2932`).
- Impact: a planted program becomes root at the user's next VPN password. Row 714 says this cannot happen; it is true for Linux only.
- Fix: on macOS refuse a binary, or a parent folder, that is not root-owned, or show the path and owner in the confirm; on Windows try the Program Files locations first.

### F20-8 The macOS installer test can run newest third-party installers in `main`'s cache scope — severity: low — tier 1 — confidence: plausible (rests on how GitHub scopes caches; not tested) — platforms: macOS release bundles
- `installs` runs vendors' newest scripts (`.github/workflows/mac-installs.yml:57-135`). The file says no cache is written there (`:13-15`), which is true of its steps, but a job's code can reach the cache service itself. Started by hand on `main`, it would write in the scope `package-macos` restores from (`.github/workflows/ci-cd.yml:1005-1036`).
- Impact: a compromised vendor script could seed build output for the next signed macOS bundle.
- Fix: refuse to run `installs` when the ref is `main`; the `ci/mac-installs` branch already serves the purpose.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 20 | Fixed, not live-verified | Holds: hash list and launcher live outside the checkout | `scripts/lib/dev-launcher.sh`, `start-tabtivity-dev-build.sh` |
| 45 | Fixed, not live-verified | Launcher and build side hold; the served-file side belongs to the phone reviewers | `scripts/package-dev-auto.sh` |
| 69 | Open (low) | Open: still falls back to the remote recognizer | `mobile-web/src/voiceInput.ts:120-148` |
| 80 | Fixed, not live-verified | Fix present in the code | `S/voice/session.rs`, `src/lib/voice/desktopVoice.ts` |
| 101 | Fixed, not live-verified | Holds: root-owned path, pid and start time checked | `S/voice/ssip.rs` |
| H8, H9 (recheck 2026-11-19 list) | Open hardening | Release notes script still runs in the job that holds the key, before the signing step; Windows setup still starts elevated from a user-writable folder | `release.yml:231`, `:248-251`; `S/app_update.rs` `launch_installer` (`:1021`) |
| 121 | Fixed | Holds: only runs of a push to `main` count | `release.yml` "Wait for the commit's ci-cd and security runs" |
| 129 | Mostly fixed | Not re-checked; it is not in this area's code | n/a |
| 157 | Fixed, not live-verified | Holds for the VPN script. Same class remains for other `sudo` lines the app types into a tab: they leave sudo's ticket behind | `S/app_update/deb.rs:24`, `C/ollama.rs:2327-2330`, `:2459` |
| 158 | Fixed with a leftover | Not re-read | n/a |
| 167 | Low, open | Still open. Also only the first 100 check runs are read, so a failed one past that is not seen | `scripts/dependabot_absorb.py:39`, `:73`, `:85`, `:239` |
| 179 | Low, open | Still open: address judged, then the queue wait, then the dial | `C/ollama.rs:4036`, `:4066-4069` |
| 183 | Low, open | Still open: the guard probes `127.0.0.1` only | `scripts/guard-single-instance.sh:69`, `src-tauri/tauri.conf.json:7` |
| #160 | Fixed | Signature, digest, version and install-time re-hash hold | `S/app_update.rs` |
| #868 | Residual recorded | Wider than recorded, see F20-1 | `S/openvpn.rs:375-400`, `:978-995` |

## Threat-model rows that are stale, false or missing

- "**Connect VPN**" (line 714): false for macOS and Windows on the absolute-path claim (F20-7); its residual list is too short (F20-1).
- "**Install update**" (720): no mention of the `.deb` install kind, which runs a root script in a terminal tab. The key is described as "a GitHub secret"; the workflow now reads it from the `release` environment.
- "**Local completion**" (687): Copilot's `session`, `process`, `policy` and `rpc` were read this time (`policy` in part), so the unread mark can go; add the whole-folder mount (F20-5).
- "**Desktop dictation and read-aloud**" (727): says read-aloud is speech-dispatcher or the OS voice. Piper is a third engine and has no row (F20-4).
- "**absorb-deps**" (756): correct; add the 100-run limit.
- "**The `.deb` and its key**" (774): still true, the fingerprint is not published outside the repository.
- "**Remote / VPN auto-connect**" (599): "never prompts" is true for a connect that cannot succeed silently. On Linux the silent path still raises the system's own authorisation dialog where policy asks for it, and with headless connections off it opens a waiting terminal tab.
- No row: the spelling-dictionary download; the managed oMLX install (pinned size, sha256 and signer, `S/local_runtime/install/omlx.rs:33-57`), of which only the runtime side is described; the `mac-installs` workflow.
- `docs/context/release_signing.md:9`, `:52-66` still tells the maintainer to set a repository secret. `release.yml:63-68` says to delete that one, since a repository secret reaches a run on any branch. The pre-push check (`.githooks/pre-push:67`) looks for the repository secret too. Following the document undoes the protection.

## Invariants checked

| Invariant | Result |
|---|---|
| Workflow actions pinned by commit; read-only default token; event values pass through `env:`; no `pull_request_target`; no self-hosted runner | Holds in all six workflows |
| Only `main` is released | Holds for the automatic and manual routes; on the tag route it depends on settings outside the tree (F20-2) |
| Dependencies come only from the public registry | Holds: 867 crates, no git or patch source; `deny.toml` refuses others; `npm ci --ignore-scripts` in CI |
| TLS checks are never turned off | Holds: no such switch found in Rust, TypeScript or scripts |
| An update is installed only after signature, digest and version checks, again at install | Holds for every install kind |
| Remote/VPN auto-connect never prompts for a password in the app and never elevates a hopeless connect | Holds: `src/lib/remote/vpn/vpnAutoConnect.ts`, `src/stores/projects.ts:470` |
| Passwords are not persisted by default | Holds for VPN and Copilot; credential files are 0600 and removed |
| Elevated helpers come from root-owned folders | Holds on Linux (`pkexec`, `kill`, `sudo`, `openvpn`, `dpkg-query`); broken for `openvpn` on macOS (F20-7) |
| Every spawned service ends with the app | Holds for tunnels, Piper, the speech server and the Copilot server |
| Imported bundles carry no VPN | Holds: `C/project_transfer.rs:1989`, `:2920` |
| Translations are never used as HTML | Holds |
| Usage and token statistics stay on the machine | Holds: no sender found |

### Hosts the app contacts, by purpose (replaced by the table in "Second pass")
No analytics or crash-report host was found.
- **App and git:** GitHub (releases, API, Copilot sign-in).
- **Daily version lookup** (switchable): npm, PyPI, GitHub, and vendor hosts for Antigravity, Muse and Cursor. It sends the app's name and nothing about the machine (`S/agent/agent_latest.rs:67-118`).
- **Installs, on click:** each agent CLI vendor's installer; OpenAI's release channel for Codex, with a checksum from that same channel (`S/agent/codex_package.rs`).
- **Models and voices:** the Ollama registry, Hugging Face, GitHub (Piper, oMLX), `models.dev`.
- **Dictionaries:** `raw.githubusercontent.com`.
- **Web lane:** Ollama's search and an Exa host.
- **User-configured:** mail, CalDAV, OAuth, sign-in provider, API providers, printers, linked desktops, browser push services.

## Hardening notes (not vulnerabilities)

1. Spelling dictionaries come from the moving `main` branch with no hash (`S/spell.rs:415`). Pin a commit. The header of `C/spell.rs` says nothing there reaches the network, which is no longer true.
2. `ss`, `netstat` and `nettop` are started by bare name, `ss` in the background (`C/network.rs:276`, `:571`, `:601`, `:731`, `:901`). They are not in `TRUSTED_HELPERS` (`src-tauri/src/paths.rs:127`), so a program in a user-writable PATH folder would run. Same class as #861.
3. A denylist hit prints the matching line (`scripts/privacy-check.sh:349-351`), and CI runs it with the private list (`ci-cd.yml:98`). A hit would put the private text in a public log unless GitHub masks it. Print the file and line number only.
4. `is_repo_download_url` (`S/app_update.rs:500`) refuses `..` as a repository name but not later in the path; the signature still decides. The release answer is read without a size limit.
5. The Copilot install is a pinned version without a hash check, and its sandbox shares the host's loopback.
6. The macOS entitlements allow foreign libraries and loader variables, so a same-user program can borrow the app's microphone permission. The app is signed ad hoc.
7. `S/win_links.rs`: `cmd` still expands `%NAME%` inside quotes, so a folder name containing it could send a junction elsewhere. Not run on Windows.
8. `start-tabtivity-dev-build.sh` calls plain `git` in the checkout twice instead of its own hardened `dev_git`.
9. The AppImage helper programs are fetched by the bundler; no pin for them was found in the repository. Whether the bundler checks them was not verified.

## Second pass

Same tree (`cdc8abfad`), read-only, nothing built, no network. Paths as above (`S/` = `src-tauri/src/services/`, `C/` = `src-tauri/src/commands/`); platform code is `src-tauri/src/platform/`, not `S/platform/` as the Coverage section says.

### Read now
- **Whole (platform files without their test modules where those are long):** `S/voice/{capture,cpu,gpu,lang,models,phantom,resample,stt,vad,mod}.rs`, `C/agents/daily_check.rs`, `S/brand_migration/{compat,host}.rs`, `src-tauri/src/platform/*.rs`, `scripts/codeql_reviewed.py`, `scripts/install_phone.{ps1,sh}`, `scripts/{fresh-vm,server-vm,package-local,ci-failed-first,gen-installer-images}.sh`, `docs/start-qa-runner.sh`, `scripts/tabtivity-send.sh`, `mobile-web/src/terminal/passwordPrompt.ts`.
- **In part:** `scripts/server-isolation-test.sh` (nearly all); `ReaderVoice.tsx` (every path that starts the microphone); of `scripts/verify-cli/`, `common.py`, `tui.py`, `hookdump.py`, `flags.sh`, all of `cursor/` except `rewind.py`, and about half of `claude/`, `antigravity/`, `vibe/`, `opencode/`, `copilot/`.
- **Only searched** (real home folder, downloads, credentials): the other `verify-cli` probes, among them every `rewind.py`, `codex/*.py`, `muse/*.py`, `copilot/*.py`, `claude/{otel,startup,turn_hooks}.py`, `antigravity/{hooks,remote,statusline}.py`.
- **Synthetic checks** in `work/20/`: `alias_marker.sh` (F20-9), `gap158.mjs` (gap 158).

### New finding

### F20-9 The old-named send command empties whatever file a planted link points to — severity: low — tier 1 to 3, needs an upgraded install and the old command run outside a fence — confidence: plausible (every step read, the write shown synthetically; not run in the app) — platforms: Linux, macOS
- An agent in the fence can write in the project's outbox. It puts a link named `.old-name-used` there, pointing at any file of the user. When the user, or a Host session's agent, later runs the send command by its old name in an unfenced tab, that file is emptied.
- Path: an upgraded install writes the alias into the shim folder (`S/agent/agent_bin.rs:119-127`) → that folder is first among the added PATH folders (`src-tauri/src/paths.rs:442`), and a project's tab gets `PROJECT_DIR` (`S/launch_prep.rs:100-106`) → the script checks that the outbox folder is no link, then runs `: > "$root/<outbox>/.old-name-used"` (`S/brand_migration/compat.rs:125-126`), which follows the link.
- Why the defences do not stop it: the check covers the folder, not the leaf. The reading side is safe (`compat.rs:143-149`, `symlink_metadata`), and the current command is safe too (it stages in its own folder and publishes by `mv` and `link`).
- Impact: one user file emptied per use, no code execution. Inside a fence the write reaches only what the fence can already write.
- Smallest fix: skip the marker when that name is already there, link or not, and create it under `set -C` (noclobber) in a subshell.

### Corrections to the first pass
1. The host list was incomplete; the table below replaces it. Missing were the Ubuntu image host, the Homebrew and nvm install scripts, LM Studio, the browser's default search engine and the script-only hosts.
2. The list did not say what is automatic: only the daily version lookup is on without the user having done anything. It is **on by default** (`Settings::daily_release_check`), first asked 90 s after start.
3. F20-2 stands as **plausible**. The paragraph "F20-2 split" below replaces its "Not read" line.
4. Gaps 129 and 158, given as "not re-checked", are checked below.

### Voice: no new finding
- **Models:** three speech models and the voice detector, from `huggingface.co`, at fixed commit addresses with the sha256 built in. The hash is checked before the `.part` file gets its final name. Only a catalogue id comes from the window. Afterwards "installed" means the right size only, so a file changed on disk is not noticed; that needs write access to the state folder. Hardening: hash once at load.
- **Where they run:** speech recognition and the detector parse the model inside the unfenced main process (row 727 says so). Piper is F20-4.
- **Microphone:** only `voice_listen_start` opens it, and `ReaderVoice.tsx:371` is its only caller. The first start is a click (`toggle`, `:540-544`), or the install card's button. After that, hands-free mode reopens it without a click: when a turn is over (`:576-590`) and after voice navigation (`useReaderVoiceNav.ts:304-309`). Both need hands-free on and a turn the user started by voice in a visible pane. No start on mount or from project content was found.
- **"Paused" is not "off":** pausing drops the samples (`S/voice/session.rs:535-541`), the device stays open. It is so whenever the pane is hidden. Hardening: close the stream after a while.
- **Audio and transcripts:** never written to disk and not logged. Text goes to the owning window as an event. Left on disk are models, install scripts, an empty GPU marker and a pid file; the scripts hold no secret.

### Platform code: no new finding
- It moves, hides and raises windows by id. It runs one program: `gsettings`, from a root-owned folder, with keys from a fixed list, also when restoring from its state file (`workspace_settings.rs`, `is_known_record`).
- The macOS drop hook ignores drags that began inside the app, so a page cannot name files with it.
- **Hardening:** any X11 program can make the app's window scan panic. The library asserts the property's format, and only `WM_STATE` is guarded (`x11.rs:562-566`). Unguarded: `x11.rs:547`, `:597`, `:610`, `:801`, `C/apps.rs:3064`, `:3073`. What the panic then stops was not traced. An X11 program can do worse already, so this is robustness.

### Scripts: no finding, five hardening notes
1. `fresh-vm.sh` checks the release package against `SHA256SUMS` but not that file's signature, and installs "unchecked" when a release has no sums file. `server-vm.sh` does verify the signature. The Ubuntu image is checked against sums from the same host in both scripts and in the app (`S/vm.rs:79-80`, `:858-862`, `:885-886`), so the check catches damage, not a changed host.
2. `server-vm.sh` pipes `tailscale.com/install.sh` into a root shell, inside the VM only.
3. Both scripts' VMs use the emulator's user networking without `restrict`, so the guest can reach the host's loopback services (from general knowledge, not tested).
4. `scripts/verify-cli/README.md:588-589` calls the real-login Claude probes "read-only". Several leave sessions, transcripts and folder-trust answers in the user's real `~/.claude*` (`claude/{prompt,model,chat_send,send_now,esc_early}.py`, `claude/hooks.sh`); `cursor/{drive,hooks}.py` use the real `~/.cursor`.
5. The probes start vendor programs unfenced with the caller's whole environment minus the tab variables (`common.py`, `clean_environ`), so exported API keys reach them. They are run by hand only, never by the app or CI. `antigravity/updater.py` lets the CLI replace scratch copies of itself.

### Gap 129 and gap 158
- **129: unchanged, rest still open (Windows, by reading).** The spelling checks are there: `C/tex/source.rs:77-82`, `:108`; `C/synctex.rs:42`, `:70`; `S/synctex.rs` before each resolve; `C/fs_watch.rs:134-145`. Both leftovers remain. `open_confined` resolves the path before its roots check (`S/fs_confine.rs:506-526`), and a link inside a project that leads to a network path is followed. One `is_network_path` check at the top of `open_confined`, allowing roots that are themselves network paths, closes the first. New detail: `is_network_path` (`S/synctex.rs:643`) does not know the `\??\UNC\…` spelling. Names taken from a project are joined to a drive first, which should make it harmless; refuse it anyway.
- **158: the fix holds, the leftover is as recorded on 2026-12-10.** The pattern still allows no earlier colon (`passwordPrompt.ts`, `PROMPT`). Checked with the real pattern: `Password for 'https://…':` and a passphrase prompt quoting a `C:\` path are missed. Also missed, not in the row: a security key's `Enter PIN for …:`, `Verification code:` and `Token:`.

### Every privileged call
"Influence" = what an unprivileged program or a project can change. Rows without another note use fixed text only.

| Where | What runs | How | Influence |
|---|---|---|---|
| `S/openvpn.rs:2158-2166`; terminal form `:505-527` | `openvpn` as root | `pkexec`, both from root-owned folders | The `.ovpn` file, wholly: **F20-1** |
| `S/openvpn.rs:252-267` | `kill -TERM <pid>` | `pkexec` | The pid, from a user-writable pidfile: **F20-3** |
| `S/openvpn.rs:541-550`, `S/openvpn/macos.rs:196` | `openvpn` as root (macOS) | `sudo` in a tab, or `osascript` administrator dialog (`:3123-3128`) | The `.ovpn` file (F20-1) and the `openvpn` program (**F20-7**) |
| `S/openvpn.rs:617-710` | `openvpn` for a phone's connect | `sudo` in a script that drops sudo's ticket | As above; the script is private to the user |
| `S/openvpn.rs` (Windows) | OpenVPN through its Interactive Service, else directly | The service's rights; the app does not elevate | The `.ovpn` file, under the service's own rules (not checked) |
| `S/app_update/deb.rs:16-31` | `cp`, hash check, `apt install` | `sudo sh -c` in a tab | The staged path (quoted) and file; the hash decides: **F20-6** |
| `S/app_update.rs:1021-1040` | The downloaded Windows installer | `ShellExecuteW` `runas` | The file, hashed again before the start; a same-user program could swap it between the two |
| `C/ollama.rs:643-664` | `rm -f -- <files>` | `pkexec`, root-owned `rm` | File names in the models folder, limited to `*-partial*` |
| `C/ollama.rs:2425-2470` | Writes a service drop-in, `mkdir`, `chown` of the models folder | `sudo` in a tab | The folder from the settings: quoted, and `"`, `%`, `\` and control characters refused. `chown` follows whatever is at that path |
| `C/ollama.rs:2327-2330`, `:2921-2932`; `S/brand_migration/compat.rs:79` | Drop-ins, service restart, one `rm` | `sudo` in a tab | None: values from fixed lists |
| `S/ollama_client/source.rs:100-113` | `snap refresh`, or `scoop`/`choco` elevated | `sudo`, or `Start-Process -Verb RunAs` | Which line, from where `ollama` is found. The elevated `scoop`/`choco` is looked up on PATH |
| Ollama's own install script | Vendor script that calls `sudo` | A tab, on click | The vendor |
| `C/agents.rs:370-378` | `npm install -g <package>` | `sudo` in a tab, on click | Package name fixed; npm's install scripts run as root, and `npm` comes from sudo's PATH |
| `S/openvpn.rs:873-895`, `S/agent/agent_fence.rs:61-67`, `S/vm.rs:544`, `:1939-1951`, `src/lib/installCommand.ts:63-83`, `TexView.tsx:134`, `ProjectDialog.tsx:65` | System package manager | `sudo` in a tab | Which manager, from `/etc/os-release` |
| `src-gateway/src/helper.rs:225-310`, `src-gateway/src/bin/admin_helper.rs:141` | Accounts, folders, system units, `systemctl` | The administrator's own `sudo` | Account name (checked), origin addresses |
| `scripts/package-server-deb.sh:118-137` | `systemctl try-restart` / `stop` | Package scripts, as root | None |
| `scripts/ci-apt-install.sh`, `ci-failed-first.sh:300`, `ci-cd.yml:664`, `mac-installs.yml:146-147` | Package installs, a process sample, clean-up | `sudo` on CI machines | CI only |
| `S/vm.rs:1133-1171`, `scripts/{fresh-vm,server-vm}.sh` | Guest set-up | `sudo` inside the VM | Guest only |

Units and autostart entries, all **without** elevation: the phone host as a user systemd unit, LaunchAgent or `HKCU` Run value (`C/mobile_control.rs:850-1000`, on when the user sets up the phone), and removal of the old-named one (`S/brand_migration/host.rs`). `systemctl`, `launchctl`, `reg`, `taskkill` and `caffeinate` are started by name, not by absolute path.
The other `sudo` lines leave sudo's ticket behind for that terminal (class of gap 157).

### Every outbound host

| Host | Purpose | Did the user turn it on? |
|---|---|---|
| `registry.npmjs.org`, `pypi.org`, `github.com`, `api.github.com`, the Antigravity update host, `api.meta.ai`, `cursor.com` | Daily version lookup for CLIs, Ollama and the app | **No: on by default**, can be switched off |
| `github.com`, `api.github.com` | App update, Ollama release, CI and pull requests, Copilot sign-in | Yes: click, or a stored token |
| The project's own git remote, GitLab or other forge | Fetch, push, CI | Yes: the project's remote |
| `claude.ai`, `chatgpt.com`, `releases.openai.com`, `antigravity.google`, `opencode.ai`, `mistral.ai`, `x.ai`, `aider.chat`, `qoder.com`, `kilo.ai`, `junie.jetbrains.com`, `cursor.com`, `code.kimi.com`, `cli.kiro.dev`, `dev.meta.ai`, `openclaw.ai`, `app.factory.ai`, `astral.sh`, `raw.githubusercontent.com` | CLI installers | Yes: click. Once installed, each CLI contacts its own hosts |
| `raw.githubusercontent.com` (Homebrew, nvm at a tag), `ollama.com`, `lmstudio.ai`, `github.com` (oMLX, pinned) | Tool installers | Yes: click |
| `registry.ollama.ai`, `huggingface.co` | Model search, download, update check | Yes: click |
| `huggingface.co`, `github.com` | Voice models, Piper | Yes: click |
| `raw.githubusercontent.com` | Spelling dictionaries, no hash | Yes: picking a language |
| `cloud-images.ubuntu.com` | VM image | Yes: click |
| `models.dev` | Model list for OpenCode | Indirectly: once an API key is stored, daily at most, at a launch |
| `api.anthropic.com`, the other key providers, custom endpoints | API lane | Yes: stored key |
| `ollama.com`, Exa's MCP host, the user's own search address | Web search for local models | Yes: set-up |
| `duckduckgo.com` | Search typed in the built-in browser | By typing a search; it is the default engine and can be changed |
| Any site | Built-in browser | Yes |
| Mail, CalDAV, Google's OAuth host, OIDC provider | Accounts | Yes: set-up |
| Push services of the phone's browser vendor (Google, Apple, Mozilla, Microsoft) | Phone notifications | Yes: allowed on the phone |
| Linked desktops, SSH hosts, VPN servers, printers | User's own machines | Yes: set-up |
| Scripts only: `cloud-images.ubuntu.com`, `tailscale.com`, `api.github.com`, Ubuntu's archives | VMs | Run by hand |
| CI only: package registries, `github.com`, `sdk.lunarg.com` | Builds | n/a |

No analytics or crash-report host, as before. Example and link-only addresses in the source are left out.

### F20-2 split
**In the repository:**
- `release.yml:27-40` starts on a `v*` tag, by hand, or after `ci-cd` on `main`. The job's condition (`:54-59`) limits only the third route. The tag filter is by name; it does not say which commit may carry it.
- `environment: release` (`:68`) is the only environment besides `pages.yml`'s `github-pages` (`:93`). A comment (`:63-67`) says it admits `main` and `v*` tags. That is a statement about the settings, not a control.
- "Only what main holds" (`:117-131`) and the wait for green runs are steps of the file in the tagged commit, so that commit can drop them.
- No other workflow names `RELEASE_SIGNING_KEY`. `security.yml`, `ci-cd.yml`, `pr-hygiene.yml` and `mac-installs.yml` have no `environment:` and no tag trigger. `ci-cd.yml` reads one other secret, the privacy list (`:99`).

**Only the hosting settings can answer:**
- which refs the `release` environment admits, and whether it asks for a reviewer;
- whether a ruleset limits who may create `v*` tags;
- whether `main` is protected;
- whether a repository secret of the same name still exists (it would reach every branch's run);
- who, and which tokens, may push workflow files.

If a ruleset limits `v*` tags to the maintainer, or the environment asks for a reviewer, F20-2 drops to low.
