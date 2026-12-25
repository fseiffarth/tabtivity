# First run on a Mac: gaps and test order (2026-12-22)

Read-only audit of `develop` at `0d2b3b224` (v0.2.170) plus the working tree of
that day, by eight reviewers, one per area. It follows
`docs/cross_os_parity_2026_11_12.md` (ledger: `todo/group-h-crossplatform.md`
item 2442). **Nothing was built or run on a Mac.** CI runs the tests on Intel
macOS 15; Apple Silicon is compiled but never tested.

**Status, same day:** everything in sections 1 and 2 but row 9 (marked
open) is fixed in the working tree: type-checked for macOS, tested on Linux,
not run on a Mac. The Mac gets it only with a build made from that tree.

Backend paths are under `src-tauri/src/`.

## 1. Fixed: would have spoiled the first test

| # | What happened on the Mac | Now | Watch for |
|---|---|---|---|
| 1 | Claude and Codex hooks never started: unquoted path with `Application Support` | `services/agent/hook_shell.rs` quotes it and repairs registered entries; a Codex approval is carried over | Codex asking once more to approve its hooks |
| 2 | A hook could not write its record in a sandboxed tab | Every hook writes its scope's folder `live_sessions/<scope>/` | Muse has no turn state still (its hook needs `ps`) |
| 3 | Free memory read 0, so idle agent tabs were stopped | `services/sysstat/mach.rs`; a failed read is "unknown", not 0. Per-process CPU was 42 times too low, fixed too | The numbers in the system monitor |
| 4 | One-click install failed for Codex, Droid, Junie, Kimi, Qoder, Aider: `mktemp` refused | A `mktemp` shim in the run's temp folder | |
| 4a | Qoder's install read as failed although it had worked (every OS; first `mac-installs` run, 2026-12-25): the vendor now installs `qodercli` | The registry names `qodercli`; a typed `qoder` gets the same fenced shim | |
| 5 | Umlauts and symbols became `_` or `?` when started from Finder | UTF-8 `LANG` where none is set (`services/terminal_locale.rs`), tmux `-u` | |
| 6 | PDFs failed on WebKit older than Safari 26.2 | pdf.js legacy build | |
| 7 | Tailscale's Serve settings unreadable from Finder | `TAILSCALE_BE_CLI=1`, 10 s limit | |
| 8 | Hidden window: timers throttled, then suspended | Throttling off for all windows (macOS 14+; the presenter's two were missed at first, see 2a), no App Nap | WebKit may still slow timers of a hidden page |
| 9 | Downloaded app refused, probably as "damaged": the bundle has no signature | Ad-hoc signature (user's decision for now): `signingIdentity` `-` in `tauri.macos.conf.json`; `package-macos` checks it on the `.dmg` | macOS still blocks the first start: Privacy & Security → Open Anyway, or step 6. Developer ID and notarization (paid) would end that |

## 2. Fixed: the second list

| Area | What happened | Now |
|---|---|---|
| VPN | Background connect timed out with the tunnel up, daemon left running | `services/openvpn/macos.rs`: log made by the user first; a failed connect stops the daemon and gives its reason |
| VMs | Every ssh failed (space in the path); no boot for user names over 9 letters | `services/vm/ssh_opts.rs`, `services/vm/qmp.rs` |
| Files | Finder drop did nothing on Files, an error on terminals | `platform/macos_drop.rs` reads the paths of that one drop. A drop without a file (Photos, Mail) shows a message |
| Sandbox | A typed `claude` could be Homebrew's, unfenced | `services/agent/agent_bin/shell_path.rs` puts the shim first before each prompt (zsh, bash). Not fish |
| Sandbox | A shell tab inherited a fenced tab's variables through the tmux server; a typed `claude` then ran unfenced. **Linux too** | `services/tmux_local.rs` `client_takes`, `stale_global_env` |
| Git | Apple's install dialog on every background poll | `services/git/git_hardened/mac_stub.rs` |
| Node | "Install Node" stopped without the Command Line Tools | Asks for them first, waits, continues |
| Claude | `/login` could raise "Keychain Not Found", one login per project | `services/agent/keychain_shim.rs` answers `security` in agent homes, so the login stays in the shared file. Refusing `/usr/bin/security` instead **breaks** the sign-in. A Console (API key) login still wants a keychain |
| Cursor, Antigravity | Login not shared, wrong signed-in state | Their own file-store variables (`agent_auth/file_store_env.rs`) |
| Copilot | One sign-in per project | The Linux token store, now on macOS as well. Other processes of the same user can read the token from Copilot's environment |
| Print | Nothing for Markdown, code, images, TeX source | `commands/print_html.rs`, WebKit's own print |
| Presenter | Slides opened on the laptop; screen swap unreliable | Placed in points; waits for the end of fullscreen |
| Windows | Drags between screens of different scale landed wrong | Points everywhere (`services/desktop_space.rs`, `lib/window/coords.ts`) |
| Windows | A tab popped out in fullscreen became a macOS tab | Automatic tabbing off |

**Not wanted:** Kiro (its install fails on macOS).

## 2a. Fixed: windows, viewers, presenter, system monitor (same evening)

A second reading, one reviewer per area. Fixed in the working tree, tested on
Linux, **not run on a Mac**.

| Area | What happened | Now |
|---|---|---|
| PDF | No text selection, copy or search before Safari 26.4 (pdf.js reads page text with an iterator WebKit lacked); the page still drew. The phone too | `lib/viewers/pdfPolyfills.ts` |
| Print | Markdown, code and TeX source had no top or bottom margin from page 2 on | The print system supplies the margins (`flowMarginCm`); check their width on paper |
| TeX | Without `latexmk`, biblatex citations stayed `[?]` | `biber` runs; if it is missing, the viewer says so |
| SyncTeX | An `\input` spelled in another case or Unicode form missed | `services/synctex/names.rs` |
| Images, GIFs, PDFs | Every trackpad event zoomed a full step | Zoom follows the travel (`wheelZoom.ts`) |
| Images, GIFs, PDFs, 3D | Pinch: WebKit's gesture events were not handled | `usePinchZoom.ts` |
| Windows | A fullscreen popout or talk left a black Space on a project switch | `platform/macos_hide.rs` leaves fullscreen first |
| Windows | A minimised popout came back open; Dock click did nothing with all windows minimised; two title bars; first click only focused; a fullscreen popout reopened screen-sized | Fixed (`subwindow/platform_fit.rs`, `macos_window::reveal_main`, `boundsStream.ts`) |
| Windows | A popout's tab could dock into a main window nobody saw | Asks what lies under the pointer (`dropCover.ts`), on every system |
| Windows | Fullscreen at every launch (2442u) | Gone (user's decision): opens where it was left, else maximised |
| Presenter | "Displays have separate Spaces" off: the notes screen went black | Simple fullscreen then (`presenter/fullscreen.rs`). The green button, or a fullscreen main window, still blanks it |
| Presenter | Esc left fullscreen; timers throttled; Swap could undo its own move; the slides kept the keyboard | Fixed |
| Monitor | Idle agent tabs stopped below 4 GB free, the usual state of an 8 GB Mac | Only under kernel memory pressure as well (`sysstat/pressure.rs`) |
| Monitor | Memory unlike Activity Monitor; no command lines; every process "running"; other users' processes missing; `sudo` children lost from tab totals; `/` counted twice | Fixed (`sysstat/macos.rs`, `mac_proc.rs`, `duscan.rs`) |
| Monitor | The app's own figures and the memory watchdog missed the web view | Found through a private system call; started from a terminal it cannot, and the tooltip says so |
| Network, battery | Wrong process on macOS 14+; plugged in at the 80% limit counted as battery | `network/netstat.rs`, `power.rs` |

**Not fixed:** no temperature, fan or power readings; tectonic is not
recognised (any system); `.mkv`, `.ogv`, and `.ogg`/`.opus` before macOS 15.4,
open externally.

## 3. Degraded

- **Shell:** first click on the unfocused main window only focuses it;
  top-bar double-click does not zoom; Dock → Quit skips the layout save.
- **Keyboard:** labels show keys macOS owns (⌘Tab, ⌘Space, F11, **⇧⌘Q = log
  out**); ⇧⌘C/V/X are shown for terminals but only ⌃⇧ works; on a German
  layout `[` `]` switch autocomplete suggestions while one shows, and ⌥E sets
  Effort in the steering prompt.
- **Trackpad:** one swipe skips many sheets in the PDF present window.
- **Sandbox:** no new pseudo-terminals, no `ps`, no Xcode builds inside it;
  Codex cannot nest its own sandbox, so commands need approval; a project
  folder that is a symlink is read-only to agents.
- **Agents:** background-job lamp and running background commands not shown;
  Muse has no turn state; a nested `claude --resume` can take over the tab's
  session.
- **Ad-hoc signature (a new identity per build):** Keychain, microphone and folder prompts return after every
  update; Keychain reads give up after 4 s.
- **Git:** checkpoints and markup undo need git 2.40+ from Apple's tools;
  Homebrew's git is not used.
- **Sync:** `README` and `readme` on the host overwrite each other in a Mac
  mirror; Homebrew's rsync is never used.
- **Phone:** the helper logs nowhere, runs as a background-priority job, keeps
  the default open-file limit; a sleeping Mac is unreachable.
- **Other:** first dictation may say "refused" while the permission dialog is
  open; Wi-Fi name empty on macOS 15+;
  Copilot inline completion unavailable; no HEIC/TIFF viewer.
- **Texts:** minimum macOS is declared as 10.15, really about 13.3; release
  notes still say "right-click → Open"; the updater speaks of an installer;
  the VPN hint names polkit; `building.md` gives the Linux state path.
- **CI:** macOS clippy cannot fail the run (2442ab); nothing launches the app.

## 4. Test order on the Mac

Prepare in Terminal, before opening the app:

1. Update macOS; note `sw_vers` and the Safari version.
2. Check a sandbox rule no Mac has run yet; it must print `ok`:

   ```
   sandbox-exec -p '(version 1)(allow default)(deny file-link (subpath "/private/tmp/x"))' /usr/bin/true && echo ok
   ```

   If it does not, no fenced agent starts: drop `(deny file-link …)` in
   `services/agent/agent_fence/seatbelt_hidden.rs`.
3. Leave the Command Line Tools out for now, unless building from source:
   steps 7 and 8 test the app without them.
4. Install Homebrew only after step 8 (it installs the tools itself), then
   `brew install tmux`.
5. For the phone: Tailscale's **standalone** build.
6. Drag the app to Applications, then
   `xattr -dr com.apple.quarantine /Applications/Tabtivity.app`.

Then start it **from Finder**, on one screen:

7. Open a project and wait 2 minutes: no "install developer tools" dialog.
8. Install Node (or Git) from the app: it asks for the tools, waits, continues.
   Then `/usr/bin/git --version` (2.40 or newer), step 4, restart the app.
9. System monitor: used memory, CPU and one large process agree with Activity
   Monitor; Network → connections with `lsof -nP -iTCP`. Idle agent tabs stay
   alive while the pressure graph is green.
10. Shell tab: `echo "ä ❯ 😀"; locale`, type `@[]{}|\~`, Ctrl+C a `sleep 100`.
11. Shell tab: `command -v claude` names `…/tabtivity/bin/claude`.
12. Open a LaTeX-made PDF: text visible; select a word, copy it, find it (⌘F).
    Swipe and pinch on it, on a PNG and on an `.stl`.
12a. Build a biblatex document in a folder with spaces and umlauts; SyncTeX
    both ways.
13. Manage CLIs → install Claude, then Codex.
14. Claude tab, `/login`: no Keychain dialog, and
    `~/Library/Application Support/tabtivity/agent-auth/claude/` holds a file.
15. Second project, Claude: already signed in. The same for Cursor and Copilot.
16. Ask for an edit and a `git commit`; both should work.
17. Send a prompt: the tab shows working, then done, and
    `ls -R ~/Library/Application\ Support/tabtivity/live_sessions` has a `.turn`
    file in the project's folder.
18. `/clear`, a prompt, ⌘Q, relaunch: the new conversation returns.
19. Schedule a prompt 10 minutes ahead, ⌘H: it fires on time.
20. Drop from Finder a file, several, a folder: on a terminal, a chat, Files.
21. Print a Markdown file of three pages (page 2 has page 1's margins), code,
    an image; cancel once, then print again.
22. Drag a tab out: a separate window (in fullscreen, hold Shift). Drag it back
    by the tab and by its title bar: it docks. One title bar.
22a. Make that window fullscreen (green button), switch project and back, also
    quickly: no black Space. Again with it minimised: it stays in the Dock.
22b. Minimise everything, click the Dock icon: the main window returns.
23. Phone: detect Tailscale, switch Mobile on, pair, open a Claude tab.
24. Dictate; wait less than 3 s to allow the microphone.
25. Second screen: drag tabs across, restart, windows return in place. Then the
    presenter: open slides (N and G work at once), Esc with the laser on, Next
    screen, Swap screens, a project switch and back. Repeat with "Displays have
    separate Spaces" off (log out and in): the notes stay visible.
26. VPN: connect, a wrong password, disconnect. VM: boot and open a shell.

26a. Manage CLIs → Update on Claude and on one npm CLI (Codex or Cline): the
    run ends without an error and a new tab shows the new version.
26b. Ollama, on a Mac without it: install from the local models menu (it needs
    an administrator account; a password prompt has no terminal to appear in),
    then "Check for updates" and, when one is offered, the upgrade.
26c. Ollama from Homebrew (Apple Silicon, `brew install ollama` first): the
    offered upgrade updates that copy (`ollama --version` in the app changes)
    and puts no second Ollama.app into /Applications.
26d. Phone helper: update the app with Mobile on, then check that the phone
    still connects and shows the new version (the helper is the new build).

Keep this open in Terminal to see what the sandbox refuses:
`log stream --style compact --predicate 'eventMessage CONTAINS "deny("'`

## 5. Installers and a test .dmg in CI (`mac-installs`)

`.github/workflows/mac-installs.yml` runs the real vendor installers on macOS
runners (arm64 and Intel) through the app's install path, its Apple sandbox and
its version probe, then Update. One table row per CLI in the run's summary
page; a failed CLI turns the job red, and one with no installer on macOS reads
"not offered". Nothing waits for it.

Start it:

- **Before the workflow is on `main`:** push the commit to the branch
  `ci/mac-installs` (`git push origin HEAD:ci/mac-installs`; force it for a
  later try). Every CLI, both Macs, Ollama included.
- **Once it is on `main`:** Actions → mac-installs → Run workflow, choosing the
  branch, the CLIs (registry ids, comma separated), the Macs, Ollama and the
  .dmg.
  Start it from a branch other than `main`: a third-party script that took over
  the runner could write caches, and `main`'s are restored by every branch.

**The test .dmg.** A separate job builds what `package-macos` builds on `main`
(universal, ad-hoc signed) and runs the same signature check
(`scripts/check-mac-signature.sh`). It is not a release: the updater and
`release.yml` never see it. To try it:

1. Open the run (Actions → mac-installs → the run), scroll to **Artifacts** and
   download `untested-mac-dmg-<commit>`. It needs a GitHub sign-in and is kept
   for 7 days.
2. GitHub wraps it in a `.zip`: unpack that, open the `.dmg`, drag the app to
   Applications (it replaces an installed one).
3. macOS blocks the first start: System Settings → Privacy & Security → **Open
   Anyway** (or step 6 of section 4).

The job restores `package-macos`'s build cache and saves none. With a hit expect
about an hour (that job took 67 minutes warm, 2026-12-12); after a toolchain
change or an evicted cache it is a cold build of well over 90 minutes, under the
same 160-minute limit.

The installer jobs do not cover:

- the window: progress lines, the buttons, the fallback terminal tab;
- signing in, or running an agent tab (only `--version`);
- a Mac with the user's own setup: the runner has passwordless `sudo` (the
  Ollama installer's `sudo ln` succeeds there and cannot without a terminal on
  a real Mac), Command Line Tools, Xcode and Homebrew are preinstalled, Node
  comes from the CI setup, and the app is not started from Finder (the `PATH`
  is only made to look like it);
- the desktop build (it uses the daemon's build of the same code), macOS
  versions older than the runners', uninstall, and the phone helper.

## 6. Not checked by anyone

Mail, calendar and contacts beyond attachments; OpenPGP; 3D models, notebooks,
`.odt` and diff viewers; SyncTeX; push notifications and phone tool screens;
boxes, scaffolds and import; the token push lane; desktop notifications; the
smaller agent CLIs (goose, droid, qwen, junie, …) after install.
