# One-click Tailscale install

Status: implemented, not run live.

## Why

The phone setup guide installs tmux with one click but only links to
Tailscale's download page. Installs here are one click that opens a tab and
runs (`AGENTS.md`, Conventions). Tailscale is step 1 of the phone setup.

## Fixed decisions

1. **Frontend only.** The existing `mobile_tailscale_serve_status` already
   answers `installed: false` when no CLI is found (PATH, `Tailscale.app`,
   `Program Files`). No new Tauri command, no change under `src-tauri/`.
2. **Commands** (checked 2026-12-24 against tailscale.com, pkgs.tailscale.com
   and the Homebrew cask), run through `runInstallInTab`:

   | Host | Line | Shell |
   |---|---|---|
   | Linux | `s=$(if command -v curl >/dev/null; then curl -fsSL https://tailscale.com/install.sh; else wget -qO- https://tailscale.com/install.sh; fi) && sh -c "$s" && sudo tailscale up --operator="$(id -un)"` | `bash` |
   | macOS | `d=$(mktemp -d) && curl -fL -o "$d/Tailscale.pkg" https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg && sudo installer -pkg "$d/Tailscale.pkg" -target / && open /Applications/Tailscale.app` | `bash` |
   | Windows | `winget install --id Tailscale.Tailscale -e --source winget` | `default` |

   - Linux: `up` prints the sign-in link; `--operator` lets the user's own
     account run `tailscale serve`, which the guide's step 3 does without
     `sudo`. The button shows only where Tailscale is missing, so `up` meets
     no earlier settings.
   - Linux line: a failed download must stop the line (`curl … \| sh` exits
     with `sh`'s status, 0 on empty input, and would go on to `sudo`); `wget`
     because a desktop may ship without `curl`; `id -un` because an empty
     `$USER` would set an empty operator.
   - macOS: the app's path, not `open -a`, which asks LaunchServices for an
     app installed a second earlier.
   - macOS: Tailscale's own package, not Homebrew. It is the file the cask
     `tailscale-app` installs (the standalone variant Tailscale recommends),
     and Homebrew installs itself only on Apple Silicon; the package serves
     Intel Macs too. It needs macOS 13.
3. **The button shows only on a certain `installed === false`.** Unknown (no
   answer yet, an error, an old backend) and `true` show no button. The
   download link always stays.
4. **Two places:** step 1 of `MobileSetupGuide`, and `MobileSettings` in the
   setup fold's `mobile-settings-guide-actions` row. Not for a server client
   (`isServerClient()`): the install is for the desktop's own machine.
5. **No confirm**, as for tmux: the tab shows the line, and `sudo` or Windows
   asks. In the guide the click also closes the guide, as Install tmux does.
6. **Signing in stays with the user.** One hint line per host says what comes
   next. No account data passes through the app.
7. Copy the tmux sibling: same classes, same `runInstallInTab` call, same hook
   shape. No new component or CSS.

## Steps

1. `src/lib/installCommand.ts`: `tailscaleInstall(): { command: string;
   shellKind: InstallShellKind }` beside `tmuxInstallCmd`, by `IS_HOST_WINDOWS`
   / `IS_HOST_MAC`, read inside the function (so tests can switch them). Use
   plain quoted strings, not a template literal, and no `!` or newline.
2. `src/lib/tailscaleInstalled.ts`: `useTailscaleInstalled(): boolean | null`,
   shaped like `useTmuxAvailable` (probe on mount and on window focus) but on
   every host; reads `answer?.installed` off `mobile_tailscale_serve_status`;
   anything but a boolean, or a rejection, leaves the last answer. `null`, no
   probe and no listener for a server client. The probe runs a CLI with a 10 s
   limit: do not start one while one is pending (clear the flag in `finally`).
   Call it inside `MobileSetupGuide`, which `MobileIndicator` mounts only after
   the icon is clicked, so "nothing is probed for a host that was never
   configured" still holds.
3. `MobileSetupGuide.tsx`, step 1: button and hint (a `settings-link-row`
   like step 3's) before the download link. The click calls `runInstallInTab`
   with the button's label as the tab label, then `onClose()`.
4. `MobileSettings.tsx`: the same button in the guide-actions row, from the
   `serveStatus` it already holds (`serveStatus?.installed === false &&
   !isServerClient()`, already imported); the hint is a `settings-help` line
   under the row; no confirm and no close. No `useTailscaleInstalled` here.
   After an install the user presses the
   existing Refresh status; add a focus re-probe only if it is a few lines
   and touches nothing else `refresh` does.
5. i18n, all five dictionaries (`en`, `de`, `fr`, `es`, `it`; each keeps the
   form of address its neighbouring `mobile.*` keys use):
   - `mobile.installTailscale`: "Install Tailscale"
   - `mobile.installTailscaleNextLinux`: "Asks for your password, then shows a
     sign-in link in the terminal."
   - `mobile.installTailscaleNextMac`: "Asks for your password, then opens
     Tailscale: allow its network extension and sign in."
   - `mobile.installTailscaleNextWindows`: "Confirm the Windows prompt, then
     sign in from the Tailscale icon in the taskbar."
6. `src/lib/untested.ts`: `mobile.installTailscale` (area `mobile`), pill
   beside each button, written literally as
   `<UntestedTag id="mobile.installTailscale" />` (the audit matches that text);
   one register row serves both.
7. Tests: `src/__tests__/run/InstallCommand.test.ts` (the exact line and
   shell per host; mock `lib/platform` with getters, as
   `remote/VpnToolingWarning.test.tsx` does);
   `mobile/MobileSetupGuide.test.tsx`: button only on `installed: false`; none
   on `true`, `undefined` or a rejection; the click puts the line into a root
   tab and closes the guide; separately, with the guide still open, the answer
   turns `true` and a window `focus` hides the button. One `MobileSettings`
   test for its button and its absence (the harness in
   `MobileTailscaleSetupOverlay.test.tsx` already answers `installed: false`;
   the button appears only after that answer, so `findByRole`). The other
   `MobileSettings` tests that answer `installed: false` query other names and
   need no change.
8. Docs: `docs/help/mobile.md` step 1; the `MobileSetupGuide.tsx` row of
   `docs/filemap_frontend.md`; `todo/group-h-crossplatform.md`, an entry
   **2442al** after 2442ak with one 🖐️ box and the ✅/❌ pairs for the four platforms.

## Verification

`scripts/gates-job.sh start`, then `wait` on the directory it prints. The
installs themselves need a machine without Tailscale; nothing here runs them,
so the feature stays tagged untested.

## Organisation

Small, one subsystem: three Sonnet subagents one after another, in the shared
tree, no worktree. Nobody commits.

| Agent | Does | Writes |
|---|---|---|
| 1 Plan reviewer | checks the plan against the code and `AGENTS.md` | this file only |
| 2 Implementer | steps 1–8, gates | the files above |
| 3 Final reviewer | reads the whole diff, fixes confirmed bugs with a test, reruns the gates | the files above |

Doubts and design objections go under "Flagged for user" below, not into code.

## Flagged for user

- No focus re-probe in `MobileSettings` (step 5 made it optional): after an
  install the button stays until Refresh status.
