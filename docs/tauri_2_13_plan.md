# Tauri 2.13 (gtk 0.19 / glib 0.22) — plan

**Status: T1–T3 (Linux) done on branch `tauri-2.13`** (2026-12-06), based on
develop `d9592c754`: the bump (`69d22b3cc`), the three Windows lints that
blocked its cross-check (`37da638ea`, decision 7) and this docs commit; results and
gotchas in `docs/tauri_2_13_handoff.md`. Not on develop yet (T4), never run
live. drag 2.2.0 was not published on the day, so `drag` is vendored. The
trial bump it came from is the local branch `spike/tauri-2.13` (`19165f824`,
`d175256bc`).

## Why

Dependabot flags `glib` 0.18 (fixed in 0.20). glib comes in through Tauri's
Linux stack, so the only way off it is the Tauri line that moved to gtk 0.19:
Tauri 2.13.0 (2026-11-28) with wry 0.58.2 and tao 0.38.0, which use glib 0.22.
After the bump no gtk-rs 0.18 crate is left in `Cargo.lock`.

Two side effects make it worth more than the alert:

- Upstream fixed the heap corruption we carry a patch for
  (tauri-apps/tauri#15411), so the vendored `tauri-runtime-wry` goes away.
- The lock shrinks from 850 to 833 packages.

## Measured surface (trial bump, 2026-12-06)

| What | Result |
|---|---|
| Our own source files changed | none (`src-tauri/src`, tests, examples, `src-core`, `src-gateway`, `src-serverd`) |
| Manifest edits | `src-tauri/Cargo.toml`: `webkit2gtk` `=2.0.2` → `=3.1.0`, `gtk` `0.18` → `0.19`; root `Cargo.toml` `[patch.crates-io]` |
| `cargo check -p tabtivity --all-targets` | exit 0, 0 warnings |
| `cargo check -p tabtivity --no-default-features --lib` | exit 0 |
| `cargo check --workspace --all-targets` | exit 0 |
| `cargo clippy -p tabtivity --all-targets -- -D warnings` | exit 0 |
| `cargo test -p tabtivity --lib` | 6935 passed, 0 failed, 23 ignored |
| Windows cross-check (clippy, msvc target) | all dependencies compile, no `webview2-com`/`windows` mismatch; stops on 3 lints in our code that predate the bump (see "Flagged for user") |
| Not run | `cargo test --workspace`, `server_secrets`, `app-serverd` clippy, any npm gate, macOS, anything live |

Versions the lock resolves to:

| Crate | Now | After |
|---|---|---|
| tauri / tauri-runtime / tauri-runtime-wry | 2.12.3 / 2.12.1 / 2.12.1 (vendored) | 2.13.0 (crates.io) |
| tauri-build, -codegen, -macros, -plugin / tauri-utils | 2.7.x / 2.10.1 | 2.8.0 / 2.11.0 |
| wry / tao / muda / tray-icon / rfd | 0.57.0 / 0.37.1 / 0.20.0 / 0.25.1 / 0.16.0 | 0.58.2 / 0.38.0 / 0.22.2 / 0.27.0 / 0.18.0 |
| gtk, gdk, atk (+ sys) | 0.18.x | 0.19.0 |
| glib, gio, cairo, pango, gdk-pixbuf (+ sys) | 0.18.x | 0.22.x |
| webkit2gtk / javascriptcore-rs / soup3 | 2.0.2 / 1.1.2 / 0.5.0 | 3.1.0 / 2.1.0 / 0.9.0 |
| tauri-plugin-dialog / -fs | 2.8.2 / 2.7.0 | 2.9.0 / 2.8.0 |
| tauri-plugin-notification | 2.6.0 | 2.6.0 (unchanged) |
| tauri-plugin-drag / drag | 2.1.1 / 2.1.1 | 2.1.1 / 2.1.1 vendored |
| webview2-com / windows (Windows) | 0.39 / 0.62 | unchanged, wry 0.58.2 uses the same |
| objc2 / objc2-* (macOS) | 0.6 / 0.3 | unchanged |

System libraries are the same set (`webkit2gtk-4.1` ≥ 2.40, `gtk+-3.0` ≥ 3.24,
`libsoup-3.0`, `javascriptcoregtk-4.1`); glib's floor rises to 2.70, which
ubuntu-24.04 (2.80) meets. The CI apt lists and the deb `depends` do not change.
MSRV of the new set is at most 1.94; we pin 1.99.0.

## Fixed decisions

These are settled. A reviewer does not reopen them; doubts go under "Flagged
for user" in the handoff.

1. **Target set**: exactly the table above. `tauri` goes to 2.13.0 with
   `cargo update -p tauri --precise 2.13.0` (plus `-p tauri-plugin-dialog
   --precise 2.9.0` if cargo stops on the `links` conflict: dialog 2.8.2 needs
   rfd 0.16, which needs gtk-sys 0.18). `webkit2gtk` stays an exact pin (`=3.1.0`), as `.github/dependabot.yml`
   says it is on purpose.
2. **The `tauri-runtime-wry` patch is dropped, not re-applied.** 2.13.0 holds
   tao's `EventLoopWindowTarget` as a `Weak` in `DispatcherMainThreadContext`
   and upgrades it only on the main thread (`tauri-runtime-wry-2.13.0`
   `src/lib.rs:262-270`, `:468`, `:2885-2892`). Re-applying our `Arc` on top
   would duplicate that fix. The residual `Rc` (`ActiveTraceSpanStore`) exists
   only under tauri's `tracing` feature: that feature stays off, and the
   `tauri` dependency line in `src-tauri/Cargo.toml` gets a comment saying why.
3. **`drag` is vendored until 2.2.0 is published.** gtk-sys and gdk-sys declare
   `links` (`gtk-3`, `gdk-3`), so Cargo refuses a graph holding both gtk 0.18
   and 0.19; a `cfg(not(linux))` dependency does not help, because the lockfile
   is resolved for every target (tried). `src-tauri/patches/drag` is pristine
   `drag` 2.1.1 with upstream's merged, unreleased gtk 0.19 change
   (crabnebula-dev/drag-rs#110): 2 files, +3/−12 lines. `tauri-plugin-drag`
   2.1.1 itself is untouched. On Linux the app's own code does not call the
   plugin (`fileTreeDrag.ts` routes to our own `start_file_drag`). The plugin
   is still registered on every OS (`lib.rs:2874`) and `drag:default` is
   granted, so the patched gtk code stays reachable from the webview, as the
   unpatched code was before. On the implementation day, check crates.io first:
   if `drag` 2.2.0 is out, bump `tauri-plugin-drag` to 2.2.0 and vendor nothing.
4. **Rust and npm halves land in one commit.** `tauri build` refuses a
   crate/npm pair on different minors (`check_mismatched_packages`). The
   per-commit frozen dev build does not go through the CLI
   (`package-dev.sh --head` runs `npm run build` and `cargo build`), but
   `package-dev.sh --tree`, `package-local.sh` and CI's package jobs do, so a
   commit with only one half breaks those. npm:
   `@tauri-apps/api` 2.13.0, `@tauri-apps/cli` 2.13.0,
   `@tauri-apps/plugin-dialog` 2.9.0; `@tauri-apps/plugin-notification` stays
   2.6.0 with its crate.
5. **No change to our own Rust or TS code is expected.** A change the gates
   force is made minimally and listed in the handoff. `wsInternals.ts` needs no
   edit (JS `core.js`/`event.js` are unchanged, both plugins' `dist-js` are
   code-identical); `WebTransport.test.ts` is the check.
6. **Notification plugin stays on 2.6.0.** 2.7.0 changes Linux D-Bus delivery;
   that is its own bump.
7. **The Windows lints that predate the bump are not fixed here** unless they
   are still red on develop when T1 starts and block its Windows cross-check;
   then T1 fixes them in a separate commit and says so.
8. **The GStreamer plugin in the `.deb` is accepted** (user, 2026-12-06): no
   strip step. T2 records it in the checklist and the threat model as shipped
   and not loaded by the packaged app.
9. **Implement and land on develop now** (user, 2026-12-06), although
   tauri-plugin-dialog 2.9.0 (6 days) and webkit2gtk 3.1.0 (4 days) are
   younger than the Dependabot cooldown: the bump clears a security alert,
   which the cooldown exempts.
10. **T2's stale comment lines are edited in this bump** (comment-only, five
    source files).

## Steps

### T1 — the bump (one commit)

Work in a worktree under `.claude/worktrees/` with `CARGO_TARGET_DIR` on the
spike worktree's (`agent-a2f474ef2f66bac6d`) warm `target/`. `cp -al` the
main `node_modules` into it and delete the bumped `@tauri-apps/*` directories
from the copy before installing, so npm never writes into files the main
checkout shares by hardlink.

Branch from develop, not from the spike branch's base; cherry-pick
`19165f824` and `d175256bc` from `spike/tauri-2.13` and squash them with the
npm half. If the lock conflicts with newer develop work (each push's version
bump touches both lockfiles), redo the resolution instead of merging the lock
by hand: `cargo update -p tauri --precise 2.13.0` after the manifest and
patch edits, and, if cargo stops on the gtk-sys `links` conflict, `cargo
update -p tauri-plugin-dialog --precise 2.9.0` (2.8.2 pulls rfd 0.16, which
links gtk-sys 0.18). Check the lock against the table above.

1. Root `Cargo.toml`: remove the `tauri-runtime-wry` patch line and its
   comment; add `drag = { path = "src-tauri/patches/drag" }` with a comment
   that names the upstream change and the removal condition (no "SPIKE"
   wording). `exclude = ["src-tauri/patches"]` stays.
2. Delete `src-tauri/patches/tauri-runtime-wry/`; add `src-tauri/patches/drag/`
   (both licence files and the changelog; no `Cargo.lock`, `Cargo.toml.orig`,
   `.cargo_vcs_info.json`, as on the spike). Mark the changed lines in
   `src/platform_impl/gtk/mod.rs` and `Cargo.toml` with a `TABTIVITY PATCH`
   comment, as the old patch did; the spike has none yet.
3. `src-tauri/Cargo.toml`: the two pins, the "same version wry uses" comments,
   and the `tracing` note on the `tauri` line (decision 2).
4. `Cargo.lock` and the regenerated `src-tauri/gen/schemas/*` (tauri-build
   rewrites them on the first build; commit what it writes).
5. `package.json` + `package-lock.json`: the three `@tauri-apps` packages,
   plus `@tauri-apps/cli`'s 11 platform packages (`cli-*`, lockfile
   ~2817–2992), which move to 2.13.0 with it (on Linux the CLI binary lives in
   `cli-linux-x64-gnu`). Install with any npm and `--ignore-scripts` (the
   registry is reachable from the fence), then carry only those entries into
   HEAD's lockfile and verify with `npx npm@10.9.4 ci --dry-run` (every local
   npm rewrites unrelated `libc`/`peer`/`license` fields).
6. `scripts/privacy-reviewed-binaries.txt`: only if the vendored crate brings a
   binary file (the trial bump found none; `scripts/privacy-check.sh` decides).

Cargo inside the agent fence cannot download into `~/.cargo/registry`. Every
cargo run of this plan uses `CARGO_HOME=<repo>/.claude/worktrees/cargo-home-tauri213`
(seeded with the new crates) and `CARGO_INCREMENTAL=0`, exported before
`gates-job.sh start` and `ci-local.sh`, which pass the environment through.

### T2 — docs and repo metadata (one commit)

- `docs/third_party_update_checklist.md` §19: row 4190 (`@tauri-apps/api`
  internals) `2.12` → `2.13`; row 4189's "(0.57)" → 0.58 (wry 0.58.2's
  `wry_web_view_ui_delegate.rs:173` still answers *Grant* with no handler).
  Replace row 4191 (`tauri-runtime-wry`) with a `drag` row (what the patch
  is, when to drop it), moving its still-valid clause to row 4189: on a bump,
  move `src-tauri/Cargo.toml`'s Windows `webview2-com`/`windows` to the
  versions the new wry uses (only the Windows clippy cross-check sees a
  mismatch). Add the GStreamer plugin note (below).
- `docs/filemap_backend.md:27`, `docs/threat_model.md:424-428`: the patch
  directory row and the sentence that the patched `tauri-runtime-wry` differs
  from upstream only by its `TABTIVITY PATCH` hunks (now `drag` is the one
  vendored crate).
- `todo/group-i-runtime.md` ~76–94, the heap-corruption bullet ("Fixed by a
  vendored tauri-runtime-wry"): now fixed upstream in 2.13; its 🖐️ box
  applies to the 2.13 build.
- `.github/dependabot.yml`: the comment block (lines 11–13) that says
  `tauri-runtime-wry` is a patched copy; keep the Tauri ignores (the two
  halves still move together and `wsInternals.ts` still needs its diff). Add
  `drag` to the cargo `ignore` list while the patch exists;
  `tauri-plugin-drag` is already ignored through `tauri-*` (line 47).
- `todo/`: one box in the matching group for "drop `src-tauri/patches/drag`
  when drag 2.2.0 is on crates.io".
- Comments 2.13 makes stale (comment-only; if the bump is to touch no source
  file, list them in the handoff instead): `wsInternals.ts:31` ("api 2.12");
  "wry 0.57" in `commands/browser.rs:83`, `services/state_gc.rs:135` (facts
  still hold for 0.58.2); `commands/browser.rs:19`,
  `services/browser_engine.rs:7` (a child webview now goes into the window's
  `gtk::Fixed` when it has one, `tauri-runtime-wry-2.13.0` `lib.rs:5506`; we
  create none).

### T3 — verification (no commit unless a gate forces a fix)

- `scripts/gates-job.sh start --base <develop sha the branch started from>`,
  then `wait`. Without `--base` the gates diff against `HEAD`, which after the
  T1/T2 commits selects only brand and whitespace; against develop,
  `Cargo.lock` and `package.json` select every gate. A worktree has its own
  gate lock and `gates.last`, so no other session's run stands in for this
  one. Report counts.
- The cross-checks: `scripts/ci-local.sh --from windows-clippy` runs its last
  three steps (`windows-clippy`, `windows-check`, `macos-check`) and stops at
  the first failure, so if the three lints under "Flagged for user" stop
  `windows-clippy`, run `--from windows-check` for the other two. macOS
  matters here: `with_macos_permission_deny` (`src-tauri/src/lib.rs:1146`)
  must still compile against `Builder::on_permission_request`.
- `npm test -- WebTransport ConnectTransport` on the bumped packages (both
  drive `WsInternals`).
- `scripts/privacy-check.sh <develop sha> HEAD` (with no arguments it scans
  only the staged index). On the spike range it is clean (16 paths, 0
  binaries).
- `cargo audit` with security.yml's three `--ignore`s, if it can read an
  advisory DB in the fence (else say so; security.yml runs it and
  `cargo-deny`, whose `deny.toml` the new set passes, on push).
- Capabilities: 2.13's `core:default` adds `core:path:allow-resolve-external-bin`
  and four `core:tray` commands; `capabilities/default.json` takes
  `core:default`, so `main`, `detached-*` and `present-*` gain them. Nothing
  is removed. The reviewer records this in the handoff.

### T4 — land

Main agent. The main checkout holds other sessions' edits and one shared
index, so land the worktree branch as worktree branches land, not by
cherry-picking there: check develop is still the branch's base (else rebase
and rerun T3), `git update-ref refs/heads/develop NEW OLD`; in the main
checkout `git reset -q NEW -- <paths>`, `git checkout NEW -- <paths>` for
paths nobody has dirty (`git merge-file` for the rest), `rm -r
src-tauri/patches/tauri-runtime-wry`, and confirm `git diff --cached
--name-only -- <paths>` prints nothing.

Next the main checkout's `node_modules` (read by the freeze tree's `npm run
build`, `package:dev`, `package-local.sh`'s `tauri build`, which refuses a
crate/npm minor mismatch, and the next `tauri dev`): replace
`@tauri-apps/api`, `cli`, `cli-linux-x64-gnu`, `cli-linux-x64-musl` and
`plugin-dialog` by moving whole directories in, never by copying over files
(a running `tauri dev` has the old CLI's `.node` mapped; a running vite keeps
its pre-bundled `.vite/deps` until restarted). Only then `git hook run
post-commit` (`update-ref` fires none), so the queued dev build sees them.
Run `npm run backend:stale` and `scripts/package-dev-auto.sh --status`;
report.

Pushing is the user's call. The first CI run then compiles the Tauri/gtk
stack anew on every OS; `test-macos`'s build step has 120 minutes and green
builds take up to 75.

## Organisation

Small and coupled: one worktree, serial, three agents at most.

| Agent | Steps | Files |
|---|---|---|
| Implementer | T1, T2, the Linux part of T3 | manifests, lockfiles, `src-tauri/patches/`, `gen/schemas`, docs, T2's comment lines |
| Reviewer | final review of the whole range + the cross-OS part of T3 | read-only unless a confirmed bug needs a fix with a test |
| Reserve | only if a gate or cross-check failure needs a second pass | whatever the failure names |

Why: the trial bump already did the risky part, nothing is disjoint enough to
parallelise, and parallel cargo runs only fight over the same target lock.

## Known behaviour changes to watch

- **The `.deb` now carries a GStreamer plugin.** Bundler 2.11 (CLI 2.13)
  downloads `libgsttauriasset.so` (hash-pinned in `gst_plugin.rs`) for every
  x86_64/aarch64 `deb` and ships it in `/usr/lib/Tabtivity/gstreamer-1.0/`
  (`debian.rs:89`, `:344`); a failed download fails the bundle. The AppImage
  gets it only with `appimage > bundleMediaFramework`, which we do not set.
  No config key, flag or env var turns the deb copy off
  (`TAURI_BUNDLER_TOOLS_GITHUB_MIRROR` only redirects; a correctly hashed copy
  in `~/.cache/tauri/gstreamer-1.0/x86_64/` skips the download). The packaged
  app loads it only with tauri's `protocol-asset` feature, which nothing of
  ours enables (`cargo tree -e features`, all features). `tauri dev` (the
  hot-reload window) downloads it to that cache and puts it on
  `GST_PLUGIN_PATH` for the app it starts whatever the feature (`tauri-cli`
  `interface/rust/gst_plugin.rs`), so GStreamer's registry scan does load it
  there; a failed download only warns. The frozen dev build runs no CLI.
  CI's `package-linux` has network, and nothing there or in `release.yml`
  checks the deb's contents or size. `package-local.sh` installs only the
  AppImage and falls back to the raw binary if `tauri:bundle` fails.
- The app's origin on Linux and macOS is now `tauri://localhost/` with a
  trailing slash. `services::nav_gate` compares origins and its tests already
  use that form.
- wry 0.58 reworked how the webview sits in its `gtk::Fixed`; tao 0.38 makes
  `set_theme(None)` follow the XDG portal colour scheme.
- `display_handle()` now goes through the event loop and blocks off the main
  thread. Our code does not call it.

## Flagged for user

1. **Three Windows-only Clippy errors on develop**, from other work
   (`services/agent/install_fence/probe.rs:23` unused import, `:93` dead
   `refusal_for`, `commands/agents.rs:937` needless `mut`). They fail the
   Windows Clippy lane with or without this bump (decision 7). Still red on
   `d9592c754` and blocking the cross-check, so fixed in `37da638ea`.
2. **The last two ci-cd runs on develop are red** (2026-12-06), from other
   work. This plan lands locally and pushes nothing.
3. **The drag plugin stays registered on Linux**, where our own code never
   calls it. Registering it only on Windows and macOS would take the patched
   gtk path out of reach of the webview; not done here.

## Verification the user does (never run by an agent)

The patch being dropped existed for a crash that took days to show, so the
bump is not "tested" until a normal working session has run on it.

On Linux, on X11 and on Wayland if you use both:

1. Once the header's dev-build chip shows the landed commit built, press
   **Relaunch now**; the window and a popout open normally.
2. Switch between several projects with agent tabs running, open and close a
   popout, leave it running for a working day. No main-process abort and no
   `PREVIOUS RUN DIED` line in `crash.log`.
3. Popouts (`subwindow.rs`): move a popout to the second monitor, close it and
   open it again: it comes back on that monitor. Make it fullscreen there and
   leave fullscreen. On X11, drag a tab out of the window: the popout opens
   where you drop it.
4. Files panel: drag a file out of the window onto the desktop or a file
   manager (our own GTK drag on gtk 0.19, started when the cursor crosses the
   window edge): the drag shows the file's icon and the file arrives. Drag out
   and back in: the in-app ghost returns. With Shift held nothing is exported.
   A Ctrl-press drag starts the OS drag at once.
5. Print a PDF: the system print dialog opens; two-sided and another paper
   size, printed to a file, come out as chosen.
6. Presenter: open a deck fullscreen on a second monitor, leave fullscreen.
7. Native scrollbars inside the web content still carry the app's colours.
8. Renderer crash reporter (no menu entry exists): in a terminal, `pgrep -af
   WebKitWebProcess`, then `kill -9` the newest. One window reloads by itself
   and `crash.log` gains `=== WEBVIEW '<label>' TERMINATED … reason=Crashed`.
   With GPU compositing on, the crash turns it off for the next launch and
   the window asks about it.
9. An open/save dialog, and a calendar reminder's desktop notification while
   the window is not focused.
10. Windows and macOS, once CI packages exist: file drag-out (the plugin's
    path), an open/save dialog; on macOS also the app menu (muda 0.22).
