# Tabtivity — Agents

Canonical instructions for every AI coding agent here; `CLAUDE.md` and
`GEMINI.md` `@import` this file. Write guidance **here**. Keep it to rules an
agent would otherwise get wrong — no overviews, no history (that goes in
`docs/context/`). Tabtivity is a Tauri 2 + React/TS desktop workspace (`src/`
frontend, `src-tauri/` Rust backend, `mobile-web/` phone PWA).

## Running

- **Never start or stop Tabtivity** — no launcher script, `tauri:dev`, or
  `package:dev` launch, not even "to check one thing"; a running window holds
  the user's live tabs. To verify live, give the user exact steps to click
  through; otherwise report the gates and say plainly it was not run live.
- `src/` hot-reloads into the running window. `src-tauri/` does not, by design
  (`--no-watch`): after backend edits run **`npm run backend:stale`** and
  report its result. Never restart the app to apply them.
- The phone PWA is baked into the binary; `npm run mobile:bundle` rebuilds it.
  A mobile feature whose backend half isn't in the running window will render
  and then fail — `backend:stale` says so.
- Each commit queues a background frozen dev build (`post-commit` hook); leave
  it alone. `scripts/package-dev-auto.sh --status` reports it. Mechanics:
  `docs/context/dev_builds.md`.

## Gates

For implementation changes, before calling work done, run `scripts/gates.sh`:
only the gates below that your change (diff vs HEAD + untracked) touches; `--all` runs every one. Runs
are one at a time across sessions and batched: a queued run takes the result
of the next run that started after it asked, since that run checked the
shared tree with your edits in it. So start the gates once, after your last
edit; later edits need a new run. A failure lists the changed files it names:
one you did not touch is another session's work in progress, so leave it to
that session (`tabs_send` it if it lingers) and report it.
Use `scripts/gates-job.sh start` (add `--all` only for the pre-push/full-check
routine), finish independent work that edits nothing, then `scripts/gates-job.sh wait <printed
directory>`, the one wait to use: it blocks up to 50 s (`--timeout <s>` if
your tool call allows longer) and exits with the gates' code, 3 while still
running (run it again), 2 when the run died or waited past its limit: NOT
verified, say so. Do not poll each Clippy variant, tail progress logs, or
rerun a passing unchanged tree; report the final result once. Inspect full
logs only for a failure. A read-only review needs no build/test gate run unless the
user asks for one; other sessions' edits alone are not a reason to run gates.
All are CI gates, at zero warnings except `npm run lint`:

```
npm run build        # the ONLY type-check (tsc + desktop, mobile, web bundles)
npm test
cargo test --workspace
cargo test -p tabtivity --no-default-features --lib --test server_secrets   # the daemon's build
npm run lint
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p tabtivity --no-default-features --lib -- -D warnings
cargo clippy -p app-serverd --all-targets -- -D warnings
scripts/brand-check.sh   # the app's name is spelled only in the brand modules
```

`npm run build`'s `tsc` is TS 7 (`typescript-native`, called by path); the
`typescript` 5.9 package is only for typescript-eslint and editors — never
bump it to 7.

Before pushing or bumping the Rust toolchain: `docs/context/ci_local.md`
(`gates.sh --all`, `ci-local.sh`, the cross-OS checks it runs).
`npm run lint` fails only on errors. Its `react-hooks/exhaustive-deps`
warnings are advisory and mostly deliberate omissions (mount-only effects,
timer `tick`s): don't add a dependency just to silence one, since that can
restart a terminal or refetch on every render. Add no new warnings; no new `any`.
`cargo fmt` is not enforced. Without the RTK hook, keep output short:
`cargo test -q`, `npm test -- --reporter=dot`, `npm run build 2>&1 | tail -40`.
`git diff --check` for whitespace. If a gate's tool is unavailable, say so —
never skip silently.

CI runs the tests on Linux, Windows and macOS; the local gates run Linux only.
Backend tests must be cross-OS: paths built per component with `Path::join`
(no `"a/b"` literals), absolute-path literals gated with `cfg!(windows)`,
spawned programs compared by file stem.
Don't push new work while the branch's last ci-cd run is red; the next push is its fix.
A commit only one OS's CI can see (a cfg-gated arm, an OS-only test) carries a
`CI-Only: <os>` trailer (`linux`, `windows`, `macos`; comma-separated): the
other OSes then keep their last green verdict on that push. `scripts/ci-skip.sh`
says how; main always runs every OS.

## Git & privacy (public repo)

- Work on `develop`; `main` is reached by PR. Every green push to `main` is
  released automatically (`release.yml`), so a merge into `main` is a release.
- Before any push: `scripts/privacy-check.sh` must pass (the pre-commit and
  pre-push hooks and CI run it; hooks need `git config core.hooksPath
  .githooks` once per clone). A plumbing commit (private index + `update-ref`)
  skips pre-commit: run `GIT_INDEX_FILE=<yours> git hook run pre-commit` first.
  Never hardcode institution/lab hostnames. Author email must be the GitHub
  `noreply` one. New/changed binaries need their blob id in
  `scripts/privacy-reviewed-binaries.txt`. Private literals that must never
  ship go in the untracked `.git/info/privacy-denylist`.
- Pushes auto-bump the patch version; don't bump by hand.
- Don't rewrite unrelated docs, generated state, `dist/`, `target/`, or backups.

## Where to look

- File maps: `docs/filemap_frontend.md`, `docs/filemap_backend.md` — **grep
  them for the file you're touching; never read them whole.** Adding or
  reshaping a load-bearing file? Update its row, one line. Never add a nested
  `CLAUDE.md`/`AGENTS.md`: agents auto-load those. Why a file is the way it
  is: grep `docs/filemap_rationale/` (frozen, verify against code).
- Design rationale, one file per subsystem in `docs/context/` (`ls` it) —
  open only the one you're touching.
- Server version (hosted plan, gateway, daemon, sharing): start at
  `docs/server.md` — status, the user's decisions, open problems, doc map.
- Before touching byte-sync or git lockstep: `docs/remote_sync_guide.md`.
- Updating a wrapped third-party tool: `docs/third_party_update_checklist.md`.
- New TODOs go in the matching `todo/<group>.md`. A 🖐️ manual box gets a
  `✅ Works on <P>` / `❌ Doesn't work on <P>` child pair for each platform P —
  `Linux (X11)`, `Linux (Wayland)`, `Windows`, `macOS`; tick only where checked.
- `todo/*.md`, `DOCUMENTATION.md` and `README.md` run 50–160 KB each: find the
  spot with `rg -n`, then read or edit only that range. Never read one whole.

## Conventions

- New Tauri commands (the server daemon builds the library without Tauri):
  `#[cfg_attr(feature = "desktop", tauri::command)]`, never a bare
  `#[tauri::command]`; take `tauri_host::Ctx` (or nothing), never
  `AppHandle`/`State`/`Window`, and no `use tauri::…` outside
  `#[cfg(feature = "desktop")]` code. Give every new command a row in
  `services::command_class` (`core`/`client`/`admin`/`off`) and regenerate
  `src/lib/transport/commandClasses.ts` (`UPDATE_COMMAND_CLASSES=1 cargo
  test -p tabtivity --lib -- the_generated_command_classes_ts_is_current`).
  A command that names an Ollama model gets a `model_allowlist::MODEL_ARG`
  row. A browser client cannot run a whole-document save: give a new store a
  patch or compare-and-swap command.

- Match surrounding style; small focused changes; `rg` for search.
- A `Some` scope id is reserved (root, assistant) through
  `storage::is_reserved_scope`: projects, boxes and every registry refuse or
  drop it. A new registry or id check calls it, not a `"root"` literal.
- Never spell the app's name in code. Rust: `crate::brand` constants and
  `app_name!`/`app_slug!` macros; TS (desktop and phone): `src/lib/brand.ts`
  (`BRAND`, `NAMES`, `storageKey`, …); dictionaries: `{app}`/`{slug}`; shell:
  source `scripts/lib/brand.sh`. Comments and docs may name it — the current
  name only; the old one (Eldrun) belongs to history prose and `LEGACY_*`.
  Something an older build may have written under the old name is looked up
  through `brand::PAIR.legacy(Name::…)` and counted with `brand::legacy_hit`;
  nothing is ever *written* under it.
- All user-facing strings via `src/lib/i18n` (`useT()`; English in `i18n/en.ts`); English holds
  every key. Never hardcode display text.
- Tag new, not-live-verified features with the `UntestedTag` pill, and give it
  a row in the register (`src/lib/untested.ts`) — pills carry its id, menu-entry
  data carries it as `untested: "<id>"`. Clear one only when the user says that
  item is tested: `npm run untested -- tested <id-or-prefix>` stamps the row and
  the pills stop rendering; `-- sweep` later deletes the markup. `-- list` shows
  what is still tagged and where.
- A new user-visible feature carries its `docs/help/` paragraph, and a new
  setting its `SEARCH_INDEX` row, in the same change. Hints, phone tips,
  lessons and the Feature Guide are swept periodically:
  `docs/context/onboarding_refresh.md` (surfaces, rules, last swept commit).
- Prefer local state and existing Zustand stores over new global state.
- Tauri command payloads use the frontend's camelCase keys.
- Keep `services/` modules `AppHandle`-free and unit-testable.
- Persisted JSON must round-trip existing user state (Python-era shapes too).
- Install flows are one-click open-a-tab-and-run, never copy-it-yourself.
- Box agent docs: edit only outside the
  `<!-- tabtivity:box-links:start/end -->` generated blocks.
- Tabtivity never edits another app's paths or config.

## Invariants

Security / data loss:
- Anything inside a project folder is attacker-controlled. Session state
  (tabs, `open_apps`) lives in `<state_dir>/sessions/<id>/`; `open_apps` is
  never adopted from a project folder.
- Passwords are never persisted by default (opt-in → OS keychain, keyed by
  host/config target, not project id).
- Remote/VPN auto-connect must never prompt; never `pkexec` a connect that
  can't succeed silently.
- Destructive background git/sync moves record through `services::local_loss`.
- Local git verbs that can run repo-configured programs (status, diff, add,
  commit, checkout, merge, push, …) never run bare: use
  `services::git_hardened::hardened_git_command_in` (the `hookless_` variant for
  background work). Project code Tabtivity runs on the
  host (git hooks, `latexmkrc`, a project's prettier) is gated by
  `services::exec_trust`; what runs or where comes from `projects.json`, never
  the in-folder `project.json`.
- `services::agent_fence` fails closed: missing/unusable bubblewrap never
  falls back to launching unfenced. The fence is the only mode (no per-project
  or global "off"); the one unfenced local agent is the root console's explicit
  Host session (`PtyOptions.host_session`, its own `agent-homes/host`). A CLI
  typed into a shell tab runs through the `agent_bin` shim, fenced.
- Agent CLI installers, updates, removals and probes (version, usage, warm-up,
  model list, `claude doctor`) run only through `services::install_fence`
  (`wrap`; `wrap_probe` via `into_probe_fence`) and fail closed on Linux/macOS.
  The install root's bin dirs are only on `paths::agent_launch_path`, never on
  `effective_path`: no host spawn or shell tab resolves a file from that tree.
- Agents live only in Tabtivity: every local agent tab's `$HOME` is its scope's
  `<state_dir>/agent-homes/<key>` (`services::agent_home`), never the user's.
  Logins are shared per CLI through `services::agent_auth` (credential files
  only, copied into every home and kept in step); config, skills, hooks and MCP entries
  are per scope. What the user wants everywhere lives in the Tabtivity-wide layer
  `<state_dir>/agent-global` (`services::agent_global`), copied/merged into
  each home at every spawn and never mounted into a fence — no agent may be
  able to write it. Tabtivity registers its session hooks in those homes, not in
  the user's own CLI config.
- `services::mobile_control`: raw project ids, paths, commands, tmux targets
  never cross the browser API. One exception: an agent's shell command lines
  (running ones and the session's history) and a local-model turn's tool-call
  details (output tails, hits, errors: `mask_steps`) cross masked
  (`shell_mask`: project-relative, other paths cut to the leaf, secrets
  hidden) — never send one past it.
- Terminal `kill`/`kill_all` reap the whole child subtree.
- A project's `.gitignore`/`project.json`/`info/exclude` is opened only
  through the guarded helpers, never raw `fs::*`. A store never pairs
  `read_json(..).unwrap_or_default()` with a write of the same file: use
  `patch_json` or return the read error.
- A sync `tauri::command` never does `remove_dir_all`/`.output()`/
  `ollama_http`: make it `async` over a `*_blocking` body (source scans in
  `commands/git/tests.rs` and `commands/projects/tests.rs`).

Remote & sync:
- Remoteness is explicit (`remote_target_for{,_dir}` and host-aware variants);
  never infer it from paths. `services::remote` is the source of truth.
- `worker_sync` is push-only, tracked files only — never `git clean`.
- Lockstep (`git_peer`) owns tracked files, byte-sync owns the rest; keep the
  `drop_tracked` split. A tracked edit reaches the peer only once committed —
  don't "fix" that into continuous mirroring.
- Byte-sync is opt-in per path and ignores `.gitignore`; preview before
  pulling big trees.
- OpenVPN is machine-wide; `VpnIndicator` owns it — no project-scoped UI.
- Containers: one session container per local project, project mounted at the
  same absolute path; `services::sandbox` owns lifecycle.
- `hpc_hosts` gates background behaviour and outranks `careful_hosts`.

Agents:
- An agent's permission mode is its own CLI's. Tabtivity injects no mode flag and
  has no mode toggle; `agent_session` only re-applies the mode Claude's hook
  recorded on `--resume`. Don't grow that into a mode Tabtivity chooses. (The
  Manage CLIs Codex auto-review switch only edits the user's own Codex config
  in the Tabtivity-wide layer; it is off unless the user turns it on.)
- The assistant scope (`assistant`, Tabby) is the one place Tabtivity pins an
  agent CLI's *tool set* (the web tools and the read-only help docs only, argv
  built by `services::assistant`, never taken from the renderer or phone); that
  is not a mode. Its home never gets the `agent_global` layer, and no page
  fetch runs inside its fence: fetches go
  through the web lane (`services::web_lane`, `/mcp/web`). Rationale and limits:
  `docs/context/assistant.md`.

Frontend:
- Gate remote/SFTP/git probes on connected — a sync command against a dead
  session can freeze the window.
- Gate work in hidden panes (`PaneVisibleContext`) and catch up on show.
- Never animate a blurred `box-shadow` (WebKitGTK software path); use a static
  shadow pseudo-element and animate opacity. Opacity is not free there either: a
  new loop or entry not tied to work in progress stops under
  `[data-software-paint]` (`docs/context/desktop_ui_system.md`).
- A link reaches the browser only after the user saw its exact address and
  said yes: `lib/externalLinks` `openExternalUrl` (the window's
  `LinkOpenHost` asks); `openShownUrl` only from a surface that already shows
  that exact URL (ESLint).
- Viewer features go in the shared `ProjectFilesView`, not one host.
- YAML/table viewers edit surgically: comments, quoting, line endings survive.
- Never render a missing sensor reading as zero; omit it.
- Python interpreter precedence comes from the backend; don't re-rank.
- Experimental features use `useExperimental`.
- Menus/dialogs use the one shared scheme; portaled dialogs set an explicit
  `color` (`body` has none → black text).
- Components subscribe through `subscribeTauri`/`useTauriListener`, never a
  bare `listen()`; path leaf/parent via `lib/paths` `basename`/`dirname`,
  never `.split("/").pop()`/`lastIndexOf("/")`; ask through `useDialogs()`,
  not plugin-dialog `confirm`/`ask`/`message` (ESLint, `eslint.config.js`).
- To show the user a file on their phone: `tabtivity-send <file>`.
