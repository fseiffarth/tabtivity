# Tabtivity — Agents

Canonical instructions for every AI coding agent here; `CLAUDE.md` and
`GEMINI.md` `@import` this file. Write guidance **here**: only rules an agent
would otherwise get wrong. Overviews and history go in `docs/context/`; a
rule a gate now enforces shrinks to that gate's name. Never add a nested
`AGENTS.md`/`CLAUDE.md` (agents auto-load those). Tabtivity is a Tauri 2 +
React/TS desktop workspace (`src/` frontend, `src-tauri/` Rust backend,
`mobile-web/` phone PWA).

## Running

- **Never start, stop or restart Tabtivity**: no launcher script, `tauri:dev`
  or `package:dev` launch, not even "to check one thing"; a running window
  holds the user's live tabs. To verify live, give the user exact steps to
  click through; otherwise report the gates and say plainly it was not run
  live.
- `src/` hot-reloads into a `tauri:dev` window. `src-tauri/` does not, by
  design (`--no-watch`): after backend edits run **`npm run backend:stale`**
  and report its result.
- The phone PWA is baked into the binary; `npm run mobile:bundle` rebuilds it.
  A mobile feature whose backend half isn't in the running window renders,
  then fails: `backend:stale` says so.
- Each commit queues a background frozen dev build (`post-commit` hook); leave
  it alone. `scripts/package-dev-auto.sh --status` reports it. Mechanics:
  `docs/context/dev_builds.md`.
- To show the user a file (phone or desktop chat): `tabtivity-send <file>`.

## Gates

For an implementation change, before calling it done:

1. After your last edit, `scripts/gates-job.sh start`. It runs
   `scripts/gates.sh`: only the gates below that the change (diff vs HEAD +
   untracked) touches. `--all` runs every one: only when the user asks for
   a full check.
2. Finish independent work that edits nothing; a later edit needs a new run.
3. `scripts/gates-job.sh wait <printed directory>`, the one wait to use. It
   blocks up to 50 s (`--timeout <s>` if your tool call allows longer) and
   exits with the gates' code: 3 = still running, run it again; 2 = the run
   died or waited past its limit: NOT verified, say so.
4. Report the final result once; read full logs only for a failure. Don't
   poll each Clippy variant, tail progress logs, or rerun a passing unchanged
   tree.

- Runs are one at a time across sessions and batched: a queued run takes the
  result of the next run that started after it asked, since that run checked
  the shared tree with your edits in it.
- A failure lists the changed files it names. One you did not touch is
  another session's work in progress: leave it to that session (`tabs_send`
  it if it lingers) and report it, with any gate its lane left `not run`.
  Never rerun the gates for it, whole or singly, not even once it looks
  fixed, unless the user explicitly says so.
- A read-only review needs no gate run unless the user asks; other sessions'
  edits alone are no reason to run one.
- If a gate's tool is unavailable, say so; never skip silently.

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
node scripts/size-budget.mjs   # files ≤ 1,500 lines; oversize ones only shrink
git diff --check         # whitespace
```

- `npm run build`'s `tsc` is TS 7 (`typescript-native`, called by path); the
  `typescript` 5.9 package is only for typescript-eslint and editors: never
  bump it to 7.
- `npm run lint` fails only on errors. Its `react-hooks/exhaustive-deps`
  warnings are advisory and mostly deliberate (mount-only effects, timer
  `tick`s): a dependency added just to silence one can restart a terminal or
  refetch on every render. Add no new warnings and no new `any`.
- Over the size budget: split the file or move its inline tests to a sibling
  `tests.rs`, never delete tests. Only the user raises a baseline number.
- `cargo fmt` is not enforced.
- Keep output short: `cargo test -q`, `npm test -- --reporter=dot`,
  `npm run build 2>&1 | tail -40`.

## CI & pushing

- CI runs the tests on Linux, Windows and macOS; the local gates run Linux
  only. Backend tests must be cross-OS: paths built per component with
  `Path::join` (no `"a/b"` literals), absolute-path literals gated with
  `cfg!(windows)`, spawned programs compared by file stem.
- Before a push run only `scripts/privacy-check.sh`; CI does the full run,
  and the report says the full gates did not run. `gates.sh --all` and
  `ci-local.sh` are for when the user asks and for a Rust toolchain bump:
  `docs/context/ci_local.md`.
- Don't push new work while the branch's last ci-cd run is red; the next push
  is its fix.
- A commit only one OS's CI can see (a cfg-gated arm, an OS-only test) carries
  a `CI-Only: <os>` trailer (`linux`, `windows`, `macos`; comma-separated):
  the other OSes then keep their last green verdict on that push.
  `scripts/ci-skip.sh` says how; main always runs every OS.

## Git & privacy (public repo)

- Work on `develop`; `main` is reached by PR. Every green push to `main` is
  released automatically (`release.yml`), so a merge into `main` is a release.
- Before any push `scripts/privacy-check.sh` must pass (the pre-commit and
  pre-push hooks and CI run it; hooks need `git config core.hooksPath
  .githooks` once per clone). A plumbing commit (private index + `update-ref`)
  skips pre-commit: run `GIT_INDEX_FILE=<yours> git hook run pre-commit` first.
- Never hardcode institution/lab hostnames. Author email must be the GitHub
  `noreply` one. New/changed binaries need their blob id in
  `scripts/privacy-reviewed-binaries.txt`. Private literals that must never
  ship go in the untracked `.git/info/privacy-denylist`.
- Pushes auto-bump the patch version; don't bump by hand.
- Don't rewrite unrelated docs, generated state, `dist/`, `target/`, or backups.

## Where to look

- File maps: `docs/filemap_frontend.md`, `docs/filemap_backend.md`. **Grep
  them for the file you're touching; never read them whole.** Adding or
  reshaping a load-bearing file? Update its row, one line. Why a file is the
  way it is: grep `docs/filemap_rationale/` (frozen, verify against code).
- Design rationale: one file per subsystem in `docs/context/` (`ls` it); open
  only the one you're touching.
- Server version (hosted plan, gateway, daemon, sharing): start at
  `docs/server.md` (status, the user's decisions, open problems, doc map).
- Before touching byte-sync or git lockstep: `docs/remote_sync_guide.md`.
- Updating a wrapped third-party tool: `docs/third_party_update_checklist.md`.
- `todo/*.md`, `DOCUMENTATION.md` and `README.md` run 50–160 KB each: find the
  spot with `rg -n`, then read or edit only that range. Never read one whole.
- New TODOs go in the matching `todo/<group>.md`. A 🖐️ manual box gets a
  `✅ Works on <P>` / `❌ Doesn't work on <P>` child pair for each platform P
  (`Linux (X11)`, `Linux (Wayland)`, `Windows`, `macOS`); tick only where
  checked.

## Conventions

- Tauri command payloads use the frontend's camelCase keys.
- Keep `services/` modules `AppHandle`-free and unit-testable.
- A `Some` scope id is reserved (root, assistant) through
  `storage::is_reserved_scope`: projects, boxes and every registry refuse or
  drop it. A new registry or id check calls it, not a `"root"` literal.
- Persisted JSON must round-trip existing user state (Python-era shapes too).
- Never spell the app's name in code. Rust: `crate::brand` constants and
  `app_name!`/`app_slug!` macros; TS (desktop and phone): `src/lib/brand.ts`
  (`BRAND`, `NAMES`, `storageKey`, …); dictionaries: `{app}`/`{slug}`; shell:
  source `scripts/lib/brand.sh`. Comments and docs may name it, the current
  name only; the old one (Eldrun) belongs to history prose and `LEGACY_*`.
  What an older build may have written under the old name is looked up
  through `brand::PAIR.legacy(Name::…)` and counted with `brand::legacy_hit`;
  nothing is ever *written* under it.
- All user-facing strings go through `src/lib/i18n` (`useT()`); English
  (`i18n/en.ts`) holds every key. Never hardcode display text.
- Tag new, not-live-verified features with the `UntestedTag` pill and a row
  in the register (`src/lib/untested.ts`): pills carry its id, menu-entry
  data carries it as `untested: "<id>"`. Clear one only when the user says
  that item is tested: `npm run untested -- tested <id-or-prefix>` stamps the
  row and the pills stop rendering; `-- sweep` later deletes the markup,
  `-- list` shows what is still tagged and where.
- A new user-visible feature carries its `docs/help/` paragraph, and a new
  setting its `SEARCH_INDEX` row, in the same change. Hints, phone tips,
  lessons and the Feature Guide are swept periodically:
  `docs/context/onboarding_refresh.md` (surfaces, rules, last swept commit).
- Prefer local state and existing Zustand stores over new global state.
- Install flows are one-click open-a-tab-and-run, never copy-it-yourself.
- Box agent docs: edit only outside the
  `<!-- tabtivity:box-links:start/end -->` generated blocks.
- Tabtivity never edits another app's paths or config.

## Invariants

By area: read the file whole before your first edit there in a session.

- `src-tauri/` (new Tauri commands, remote & sync, agent modes and the
  assistant scope): `docs/context/invariants_backend.md`.
- `src/`, `mobile-web/` (probes, hidden panes, animation, links, the ESLint
  rules): `docs/context/invariants_frontend.md`.

Security / data loss, for every change:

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
  `services::git_hardened::hardened_git_command_in` (the `hookless_` variant
  for background work).
- Project code Tabtivity runs on the host (git hooks, `latexmkrc`, a project's
  prettier) is gated by `services::exec_trust`; what runs or where comes from
  `projects.json`, never the in-folder `project.json`.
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
- Agents live only in Tabtivity: every local agent tab's `$HOME` is its
  scope's `<state_dir>/agent-homes/<key>` (`services::agent_home`), never the
  user's. Tabtivity registers its session hooks in those homes, not in the
  user's own CLI config.
  - Logins are shared per CLI through `services::agent_auth` (credential files
    only, copied into every home and kept in step); config, skills, hooks and
    MCP entries are per scope.
  - What the user wants everywhere lives in the Tabtivity-wide layer
    `<state_dir>/agent-global` (`services::agent_global`), copied/merged into
    each home at every spawn and never mounted into a fence: no agent may be
    able to write it.
- `services::mobile_control`: raw project ids, paths, commands, tmux targets
  never cross the browser API. One exception: an agent's shell command lines
  (running ones and the session's history) and a chat turn's tool-call
  details (output tails, hits, errors: `mask_steps`) cross masked
  (`shell_mask`: project-relative, other paths cut to the leaf, secrets
  hidden); never send one past it.
- Terminal `kill`/`kill_all` reap the whole child subtree.
- A project's `.gitignore`/`project.json`/`info/exclude` is opened only
  through the guarded helpers, never raw `fs::*`.
- A store never pairs `read_json(..).unwrap_or_default()` with a write of the
  same file: use `patch_json` or return the read error.
- A sync `tauri::command` never does `remove_dir_all`/`.output()`/
  `ollama_http`: make it `async` over a `*_blocking` body (source scans in
  `commands/git/tests.rs` and `commands/projects/tests.rs`).
