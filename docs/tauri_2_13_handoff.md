# Tauri 2.13 bump — handoff

Spec: `docs/tauri_2_13_plan.md`. Branch `tauri-2.13`, built in a worktree.
**Nothing was run live**: no app window, `tauri dev` or package build was
started; the verification list at the end of the plan is still owed.

## Commits

BASE: develop `d9592c754`.

| Commit | What |
|---|---|
| `69d22b3cc` chore(deps): bump Tauri to 2.13 | T1: manifests, `Cargo.lock`, vendored `drag`, `tauri-runtime-wry` patch removed, all five `gen/schemas` files, `package.json` + `package-lock.json` |
| `37da638ea` fix(windows): clear three Windows-only Clippy errors | decision 7: the three pre-existing lints that stopped the Windows cross-check |
| the docs commit (holds this file) | T2: checklist §19, threat model, filemap row, todo, dependabot, the plan, this handoff, five stale comment lines |

## Choices

- drag 2.2.0 was not on crates.io (max 2.1.1, checked 2026-12-06), so `drag`
  is vendored as planned (`src-tauri/patches/drag`, two `TABTIVITY PATCH`
  comments: `Cargo.toml` and `src/platform_impl/gtk/mod.rs`). The rest is
  byte-identical to drag 2.1.1 without `Cargo.lock`, `Cargo.toml.orig`,
  `.cargo_vcs_info.json`.
- The spike's `Cargo.lock` applied as-is (the branch base is the spike's base);
  no re-resolution was needed. `cargo metadata --locked` and every build
  accepted it.
- `package-lock.json`: `npm install --package-lock-only --ignore-scripts`
  (npm 9.2) changed only the 14 `@tauri-apps` entries (api, cli + 11 `cli-*`,
  plugin-dialog) and the root ranges; `npx npm@10.9.4 ci --dry-run
  --ignore-scripts` exits 0. Caret style kept (`^2.13.0`, `^2.9.0`).
- The macOS and Windows `gen/schemas` files were rewritten by the
  cross-checks' builds (the spike had only built for Linux); they are part of
  T1.
- Commit order: the lint fix sits between T1 and the docs commit, so the docs
  can cite its sha. It carries no `CI-Only` trailer: its cfg edits compile on
  every OS and the bump needs every OS's CI anyway.
- Lint fix (no behaviour change): `probe.rs` imports `OsString` only under
  `any(linux, macos)` (its one user, `path_of`, has that cfg) and gates
  `refusal_for` to `any(not(windows), test)`; `agents.rs:937` drops the
  Windows binding's `mut`.
- Stale comments (decision 10): `wsInternals.ts:31` (api 2.13),
  `commands/browser.rs:19,83`, `services/browser_engine.rs:7`,
  `services/state_gc.rs:133,135` (tauri 2.13 / wry 0.58: facts rechecked in
  the 2.13 sources).

## Landing gotchas (T4)

- Paths changed vs BASE: `Cargo.toml`, `Cargo.lock`, `package.json`,
  `package-lock.json`, `src-tauri/Cargo.toml`,
  `src-tauri/gen/schemas/{acl-manifests,desktop-schema,linux-schema,macOS-schema,windows-schema}.json`,
  `src-tauri/patches/drag/**` (new), `src-tauri/patches/tauri-runtime-wry/**`
  (deleted: `rm -r` it in the main checkout),
  `src-tauri/src/commands/{agents,browser}.rs`,
  `src-tauri/src/services/{browser_engine,state_gc}.rs`,
  `src-tauri/src/services/agent/install_fence/probe.rs`,
  `src/lib/transport/wsInternals.ts`, `.github/dependabot.yml`,
  `docs/{third_party_update_checklist,threat_model,filemap_backend,tauri_2_13_plan,tauri_2_13_handoff}.md`,
  `todo/group-i-runtime.md`.
- `node_modules`: the main checkout must swap `@tauri-apps/api`, `cli`,
  `cli-linux-x64-gnu`, `cli-linux-x64-musl` and `plugin-dialog` (move whole
  directories, plan T4). Built copies: this worktree's
  `node_modules/@tauri-apps/<name>` (own files, not hardlinks; installed with
  `--ignore-scripts` from the registry). `plugin-notification` is unchanged.
  The worktree's `node_modules/.package-lock.json` still lists the old
  versions; do not copy it.
- `src-tauri/` changes need `npm run backend:stale` after landing (plan T4).

## Gates

Env for every cargo run: `CARGO_HOME=<repo>/.claude/worktrees/cargo-home-tauri213
CARGO_INCREMENTAL=0 CARGO_TARGET_DIR=<spike worktree>/target`.

- `scripts/gates-job.sh start --base d9592c754` then `wait`: exit 0, all ten
  selected gates PASS (50 files changed: frontend, src-tauri, workspace):
  brand, whitespace, `npm run lint`, clippy (workspace, all targets),
  clippy-dlib (`--no-default-features --lib`), clippy-dmn (`app-serverd`),
  `npm run build`, vitest, `cargo test` (core, gateway, tabtivity, serverd),
  test-dlib (`--no-default-features --lib --test server_secrets`). The run's
  tree was the final code; only this file and the plan's Status line were
  edited while it ran.
- Counts (the gate logs are deleted on a pass, so the test commands were run
  once more on the same tree): vitest 1368 files, 14545 tests passed;
  `cargo test -p app-core -p app-gateway -p tabtivity -p app-serverd` 7372
  passed, 0 failed, 23 ignored (tabtivity lib 6935); the daemon build
  6726 + 1 passed, 0 failed, 20 ignored.

- `npm test -- WebTransport ConnectTransport`: 2 files, 29 tests passed, on
  the 2.13.0 packages.
- `scripts/ci-local.sh --from windows-clippy`: first run stopped at
  `windows-clippy` on exactly the three pre-existing lints (present on BASE);
  after `37da638ea`: `windows-clippy` ok, `windows-check` ok, `macos-check`
  ok (so `with_macos_permission_deny` compiles against 2.13's
  `on_permission_request`). The only other output is the future-incompat note
  for `block 0.1.6`, which BASE's lock already has.
- `cargo audit --ignore RUSTSEC-2023-0071 --ignore RUSTSEC-2026-0387
  --ignore RUSTSEC-2026-0620` (fresh advisory DB, 833 crates): exit 0, no
  vulnerability; 16 allowed warnings (9 unmaintained, 3 unsound, 4 yanked),
  none on a gtk-rs crate (the glib 0.18 one is gone).
- `rg -n 'name = "(glib|gtk|gdk|gio)"' -A1 Cargo.lock`: gdk 0.19.0, gio
  0.22.11, glib 0.22.11, gtk 0.19.0; no 0.18 in any gtk-rs or `-sys` crate.
  Every crate matches the plan's version table.

- On the final branch: `scripts/privacy-check.sh d9592c754 HEAD`,
  `scripts/brand-check.sh` and `git diff --check d9592c754 HEAD` all pass;
  no binary file is added (no `privacy-reviewed-binaries.txt` entry needed).

## Capabilities

2.13's `core:default` adds `core:path:allow-resolve-external-bin` and four
`core:tray` commands; `capabilities/default.json` takes `core:default`, so
`main`, `detached-*` and `present-*` gain them. Nothing is removed. The
regenerated schemas also list new `core:app` profile commands
(`fetch-profile-identifiers`, `remove-profile`), not granted by default.

## Flagged for user

1. Not live-verified: the whole plan's "Verification the user does" list,
   especially the heap-corruption soak (the patch it replaces took days to
   show) and the Linux file drag-out on the vendored drag (gtk 0.19).
2. The `.deb` now ships the GStreamer plugin (decision 8, accepted); no
   package was built here, so its presence and the bundle's download were
   not seen.
3. Windows and macOS were only compile-checked (clippy/check), not tested;
   CI's first run builds the new stack on every OS.
4. Develop's ci-cd was red from other work when the plan was written; not
   rechecked here (nothing was pushed).
