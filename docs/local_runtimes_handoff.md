# Local runtimes — handoff

Running notes of the build of `docs/local_runtimes_plan.md`. Every agent reads
the rules and the notes of the steps before its own, then appends its section.

## Rules for every agent in this run

- **Where you work:** the worktree `.claude/worktrees/local-runtimes` under
  the repo (branch `local-runtimes`, cut from `develop` at b09a24940; your
  brief has the absolute path). Edit, build and commit only there. The main
  checkout two levels up is other sessions' live work: never edit, stage,
  reset or stash anything in it. Never write an absolute home path into a
  tracked file: the privacy check refuses the commit.
- **Steps are serial.** You are the only agent editing code in the worktree.
  A measuring agent (Phase 0) may run beside you; it writes only under the main
  checkout's `tmp/local-runtimes-phase0/`.
- **Your step only.** Implement the agent step named in your brief, from the
  plan's "Organisation" table. Fixed decisions and the user's decisions (U1–U5)
  are not open: an objection goes under "Flagged for user" here, not into code.
- **AGENTS.md applies** (it is loaded for you). The ones that bite here: never
  start or stop the app; new commands are
  `#[cfg_attr(feature = "desktop", tauri::command)]` with a `command_class` row
  and a regenerated `commandClasses.ts`; no app name in code; every display
  string through i18n (`en.ts` holds every key); new, not-live-verified surfaces
  get an `UntestedTag` and a row in `src/lib/untested.ts`; a store never pairs
  `read_json(..).unwrap_or_default()` with a write; a sync command never does
  network I/O (async over a `*_blocking` body); floating surfaces follow the
  `add-menu` skill; backend tests are cross-OS.
- **Reading source:** use the Read tool, or `rtk proxy rg/sed/cat`. A plain
  `rg`/`cat`/`sed` in Bash goes through a hook that can abridge or rewrite what
  it prints. For lint, trust only `rtk proxy npx eslint …`.
- **Gates:** run them on your **uncommitted** tree (after a commit `gates.sh`
  sees no diff and checks nothing): `scripts/gates-job.sh start`, then
  `scripts/gates-job.sh wait <printed directory> --timeout 550` until it exits
  (3 = still running, call it again; 2 = died, NOT verified). The first cargo
  run in this worktree is a full build. Tests known to flake under load are in
  `terminal::host_pty`, `terminal::pty_child`, `services::voice::session` and
  `services::api::api_proxy` (`at_the_limit…`): rerun such a one alone before
  calling it yours. A red gate in code you did not touch at b09a24940 is
  reported here, not fixed.
- **Commit** green work in the worktree with plain `git add <your paths>` +
  `git commit` (never `-A`; the pre-commit privacy scan must pass; no
  institution or lab hostnames anywhere). One commit per coherent unit is fine.
  End each message with
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Never push, never touch
  `develop`.
- **Docs:** one line per new or reshaped load-bearing file in
  `docs/filemap_backend.md` / `docs/filemap_frontend.md` (grep them, never read
  them whole). Design notes for the subsystem go in
  `docs/context/local_runtimes.md` (Phase 0 creates it; add a short section if
  your step fixes something a later reader would get wrong).
- **Before you stop:** append your section below: commits (sha + subject), what
  you chose where the plan left room, gotchas for the next step, gate result
  with test counts, and "Flagged for user". Commit that too. If you run low on
  context, stop at a green commit and say so here and in your final message.
- **Your final message** to the orchestrator: shas, gate result, flagged items,
  anything the next step must know. Short; raw facts.

## Step order

A1 → A2 → C1 → B → C2 → review of C1+C2 → C3 → D → E → final review.
(B moved after C1 only so Phase 0's recorded JSON is there for its fixtures.)

## Phase 0 — measurements

(filled from `docs/context/local_runtimes.md` once Phase 0 reports)

## A1 — seam + generic kind (backend)

## A2 — runtime tabs + dropdown blocks

## C1 — carrier, vibe, OpenCode, allowlist

## B — native adapters

## C2 — Claude + Codex

## Review of C1 + C2

## C3 — frontend wiring

## D — install / start / download

## E — phone

## Final review

## Flagged for user
