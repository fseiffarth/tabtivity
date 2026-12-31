## Group O — Project Security & Permissions (new feature)
*Files: `src-tauri/src/commands/projects.rs` (create/import), `schema/project.rs`
+ `schema/settings.rs` (new security/permission fields), `ProjectSwitcher.tsx`
(import/add dialog) + a project-settings "Security" area, download-routing in
`services/project_runtime.rs`/`commands/`. Distinct from the SSH "no in-app
passwords" stance — this is per-project policy. Ties into Group G (remote/agent
auth) and the local/remote git push axis (#21).*

58. **Security stages for project import/add.** Offer graded security modes when
    adding/importing a project, stored in project settings:
    - **Highest** — only local models allowed; no git push (optionally no git,
      no scaffolds).
    - **Restricted** — a checkable allow-list of models; no git push (optionally
      no git, no scaffolds).
    - **Lowest** — everything allowed.
    Surface as a "Security" area in project settings and enforce it where agents
    are spawned and where pushes happen.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

59. **Per-project remote-control toggle. (DONE ✅ · 🧪 Untested)** **Shipped
    2026-07-28.** `Project.remote_control: Option<bool>` (`schema/project.rs`)
    overrides the global `agent_remote_control` per project: `Some(true/false)`
    forces `claude` tabs of that project on/off, `None` (untouched — every
    existing project) inherits the global setting. `commands::terminal`'s
    `resolve_agent_remote_control` reads the override the same way
    `services::sandbox` reads a spec: from the `projects.json` entry's
    flattened `extra["remote_control"]` — the state-dir mirror, never
    `project.json` (inside the project tree / a container's rw mount). Written
    by `set_project_remote_control` (mirrors `set_project_python`'s
    write-both-stores shape). Surfaced in the pill's Runtime menu as a
    three-state cycle (inherit → off → on), i18n'd ×5.
    - **The "default off" / "flip the global default" half is deliberately NOT
      done.** Flipping the shipped global default would silently change
      existing users' Claude sessions from steerable to not, with no
      migration and no signal anyone asked for that — a bigger, more
      debatable UX call than "add a working per-project override," and one
      the original item explicitly left open ("a decision on whether the
      global default should flip"). What shipped is the unambiguous, safe
      part: a real per-project override that can force it off, with zero
      behavior change for anyone who never touches it. Revisit the global
      default separately if wanted.
    - [x] 🤖 Automated test — `commands::terminal::tests` (pure
      `agent_remote_control_effective`: no project id / unknown project /
      override-wins-both-directions / no-override-inherits-global) +
      `projects_commands.rs`'s `set_project_remote_control_writes_both_stores_and_clears`
      (both stores written; clearing removes the field rather than storing
      `null`).
    - [ ] 🖐️ Manual test — set a project's remote control to "off", spawn a
      Claude tab, confirm `--remote-control` is absent from its argv even
      with the global setting on; confirm "inherit" goes back to matching the
      global setting.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

87. **Per-tab Plan/Auto agent mode. (REMOVED — the mode is the agent's own.)**
    *(This is group-O's #87; group-M has a different #87.)* Built, then taken
    back out: an agent tab carried an optional `agentMode` (**Plan** =
    `--permission-mode plan`, **Auto** = `acceptEdits`; Gemini via
    `--approval-mode plan`/`auto_edit`) behind the experimental
    `agent_mode_toggle`, surfaced as a clickable badge in the tab strip. Gone
    with it: `components/tabs/agentModes.ts`, `TabEntry.agentMode`, the setting
    on both sides, the badge, and `src/__tests__/AgentMode{,Badge}.test.ts{,x}`.

    Everything now goes through the agent's own CLI. Two things drove that, and
    both are properties of the design rather than bugs in it:
    - **The mode was a launch flag, so a flip respawned the PTY** — the
      conversation resumed, the scrollback and any turn in flight did not. The
      agent's own in-TUI switch restarts nothing.
    - **It made the tab layout a second authority record.** A mode set inside
      the CLI and a persisted `agentMode` are two answers to one question, and
      the layout's was the one re-applied on restart.

    What is kept: `services::agent_session` still re-applies the mode Claude's
    Stop hook recorded onto the `--resume` respawn, so a mode set *in-session*
    survives a relaunch. That is the CLI's answer being preserved, not Tabtivity
    choosing one. Tabtivity Mobile's mode sheet is untouched — it presses Shift+Tab
    and verifies against the TUI's own status line
    (`mobile-web/src/terminal/agentModes.ts`), never a launch flag; only the
    desktop bridge's launch-`modes` list went (now always empty).

    Not reopening this without a mechanism that does not restart the session.
    See `docs/context/agent_authority.md`.

60. **Never manipulate the browser download path. (DONE — removed.)** Tabtivity must
    not touch any browser's download directory. The `commands/downloads.rs` module
    that edited Firefox `prefs.js` / Chromium `Preferences` was removed entirely
    (file, `mod` decl, and handler registration). Routing a download into a project
    is a security risk if the file is then pushed with the project's git, and even
    the "reset to `~/Downloads`" path still wrote into browser config — so we leave
    browser download settings fully alone.

86. **Docker sandbox on Windows (BUILT 2026-09-03 · 🧪 Untested).** *(This is
    group-O's #86; group-G has a different #86.)* Done as described in the
    remaining-work line: `sandbox::container_path` spells every host path for
    Docker Desktop (`C:\x` → `/c/x`) at the argv layer only, `--user` is
    omitted on Windows, the staged Claude/Codex configs point at a POSIX twin
    of the SessionStart hook (`tabtivity_session_start.sh`, written beside the
    PowerShell one) so in-container resume records still land, and the
    frontend gates are lifted. Still needs the real Docker Desktop box below.
    **Two premises below are now stale:**
    `services::sandbox` is **no longer** `#[cfg(unix)]` — it compiles everywhere
    (`services/mod.rs:30-36`), and the refusal lives at the call site
    (`commands/terminal.rs:149-150`). Its `staged_config_mounts_copies_and_shadows_host_originals`
    test is **not** cfg-gated either (`sandbox.rs:1935`), so there is nothing to
    "re-enable". The remaining work is only: host-path→container-path
    translation, the `--user` decision, and a real Docker Desktop box.
    Original text follows. The sandbox was Unix-only:
    `services::sandbox` was `#[cfg(unix)]` and `pty_spawn` returns a clear error on
    Windows rather than silently spawning an agent unsandboxed that the user asked
    to sandbox. It was never actually functional there — `staged_config_mounts` and
    `rw_mounts` bind host paths straight into a **Linux** container, so on Windows
    the container-side destination came out as a Windows host path
    (`C:\Users\…\.claude\settings.json`), which means nothing inside the container
    and whose drive colon also makes the `src:dst` mount string ambiguous;
    `host_uid_gid()` is equally meaningless there. CI only surfaced this by
    accident, through a test assertion rather than the feature itself. To support
    it: translate host paths to Docker Desktop's container view (`C:\x` → `/c/x`,
    or a WSL2 path), decide what `--user` should be on Windows (likely: omit it),
    and re-enable the module plus its `staged_config_mounts` test for Windows.
    Needs a real Docker Desktop box to verify — it cannot be validated from CI or
    from a Linux dev host. Ties into Group H (Windows parity).
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

### Sandbox-audit follow-ups (2026-07-26)

An adversarial review of the agent-tab container found ten issues (S-1 … S-10).
Eight were fixed in place; the root cause was that Tabtivity's own control files
(`project.json`, `.tabtivity/sessions/terminals.json`) live **inside** the
container's writable project mount while the host reads them back as executable
intent. What is left is listed here.

142. **DONE (2026-07-27) — Move `.tabtivity/sessions/` out of the project tree.**
    The layout and `open_apps` now live at `<state_dir>/sessions/<project key>/
    terminals.json`, keyed by **project id** rather than by the path to a
    `project.json` (that re-keying was the actual work — the whole
    `terminal_service` API took a `local_file`). `load_project` no longer serves
    the layout at all; `CenterPanel` restores from the new `load_tab_session`.
    The project-tree copy is still **written** — so a byte-synced or hand-copied
    folder keeps carrying its tabs — but is never read without an explicit click
    ("Restore layout saved in the folder…" in the pill menu →
    `adopt_folder_tab_layout`, which sanitizes and refuses to adopt `open_apps`).
    Migration is **once per installation**, so a project imported afterwards is
    never adopted from. The invariant is a test now, not a memory:
    `src-tauri/tests/project_tree_intent.rs`. The migration has run against the
    real 27-project workspace: 26 migrated (the 27th had no saved layout at all),
    85 tabs carried, zero neutered by the sanitizer.
    - [x] 🤖 Automated test
    - [ ] 🖐️ Manual test — migration verified on the real workspace. Still worth a
      look on the next relaunch: that restored tabs come back where expected, and
      that "Restore layout saved in the folder…" adopts a synced folder's layout.
      - [x] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

    <details><summary>Original entry</summary>

    The persisted tab
    layout is now *sanitized* on load (`services::terminal_service::
    sanitize_tab_layout` neutralizes any entry whose `cmd` is not a known tab
    command) and `pty_spawn` no longer trusts the renderer's `sandbox`/
    `local_only` flags (`services::sandbox::enforce_spawn_authority`). But the
    file itself still sits in the container's rw mount and in any cloned repo,
    so a planted layout is still *read* — the sanitizer is what makes it
    harmless. The cleaner fix is `<state_dir>/sessions/<project-id>/
    terminals.json`, which also removes the hostile-repo variant entirely.
    Deliberately **not** done in the audit pass: it drops the "layout travels
    with the folder" property (and with it the byte-sync/multi-host case, where a
    synced project folder currently carries its tab layout) and needs a one-time
    migration read of the old location, both of which are product decisions.
    The layout's *argv* is no longer attacker-controlled either — a persisted
    `resumeArgs` is re-derived from the frontend's `RESUMABLE_AGENTS` table or the
    custom agent's `settings.json` spec (`terminal_service::rebuild_resume_args`)
    — so what is left is the file still being *read* from the mount at all.
    Phased plan (incl. the project-tree-read tripwire that makes the invariant
    checkable rather than remembered):
    [`docs/sandbox_hardening_plan.md`](../docs/sandbox_hardening_plan.md) Phase 1.

    </details>

143. **Confirm before adopting a repo's own `Dockerfile` / devcontainer image.
    (DONE ✅ · 🧪 Untested)** **Shipped 2026-07-28.** Detection and adoption are
    split: `services::sandbox::detect_spec_source` is now pure (reports a
    `DetectedSpecSource{kind,value,hash}`, mutates nothing), and
    `commands::projects::set_project_sandbox` takes an optional
    `source_decision` and returns a `SandboxToggleOutcome` — `Applied{spec}` or
    `NeedsConfirmation{source}`. Enabling a project whose repo currently
    declares a Dockerfile/devcontainer image and hasn't been decided about
    (`SandboxSpec.spec_source_hash` unset or stale) comes back
    `NeedsConfirmation` and writes nothing; the frontend (`ProjectPill.tsx`'s
    toggle, `ProjectDialog.tsx`'s create-time row) shows a `confirm()` dialog
    naming the root-as-build risk (`scaffold.ts`'s `describeDetectedSpecSource`,
    one wording shared by both call sites) and re-invokes with
    `{hash, adopt}`. A hash that doesn't match the live detection — a stale
    dialog, or the file changed between the two calls — is refused the same
    way rather than applied. **Re-asks when the Dockerfile changes**: the
    decision is keyed by a SHA-256 of the file's bytes (or the image string),
    so editing `RUN` steps after an adopt *or* a decline re-triggers the
    dialog; an unchanged decline never re-asks. A `dockerfile`/`image` set to
    something detection wouldn't produce (the knobs dialog, `set_project_sandbox_spec`)
    is always treated as a deliberate manual choice and never second-guessed.
    - [x] 🤖 Automated test — `sandbox::tests` (`detect_spec_sources_prefers_dockerfile_then_devcontainer_image`)
      + `projects_commands.rs` (`set_project_sandbox_preserves_spec_and_confirms_dockerfile`,
      `set_project_sandbox_decline_sticks_until_dockerfile_changes`): first enable
      with a repo Dockerfile comes back `NeedsConfirmation`; a mismatched hash is
      refused; a matching adopt/decline applies and persists; an unchanged
      decision never re-asks; a changed Dockerfile does.
    - [ ] 🖐️ Manual test — enable a project container on a repo with its own
      Dockerfile, confirm the dialog names the root/network risk, decline once
      and confirm no re-ask on an unchanged file, then edit the Dockerfile and
      confirm it re-asks.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

144. **Per-window capability split for `present-*` / `detached-*`.**
    **Re-evaluated 2026-09-18 — the "verify first" question below is answered,
    and the answer is *no*.** `capabilities/browser.json`'s own description
    says it: `build.rs` defines no app ACL manifest, and Tauri 2 checks an app
    (`generate_handler!`) command's ACL only for a **remote** origin — a
    capability file governs plugin permissions only. So a local-origin
    `present-*` webview can invoke every app command whatever
    `capabilities/*.json` says, and splitting `default.json` would narrow
    plugin permissions and nothing else. (An earlier note here claimed the
    opposite; it was wrong.) The two real shapes: declare the commands in
    `build.rs` (`tauri_build::AppManifest::commands(...)`), which puts app
    commands under the ACL for every window and needs the full allowlist for
    `main`/`detached-*` up front; or a runtime `webview.label()` guard that
    refuses everything but the presenter's handful for `present-*` — the
    smaller change, and none exists today. Scoping is by **webview**, not
    window (`capabilities/default.json:5`). Severity unchanged (low): the
    audience window only ever loads the app's own bundle.
    Original text: `capabilities/default.json` was the only capability file and applies to
    `windows: ["main", "detached-*", "present-*"]`, so every one of the ~300
    application commands is reachable from the deck presenter's audience window
    as well as the main one. Tauri v2 supports per-window command permissions.
    Deliberately deferred: detached subwindows legitimately use a wide command
    surface, and an under-specified allowlist breaks them in ways only live QA
    finds. Do the `present-*` window first — it needs almost nothing. **Verify
    first** whether Tauri v2's ACL gates app-defined (`generate_handler!`)
    commands at all, or only plugin ones — the approach changes completely, and a
    `webview.label()` runtime guard is the fallback. Plan:
    [`docs/sandbox_hardening_plan.md`](../docs/sandbox_hardening_plan.md) Phase 5.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

145. **Narrow `~/.claude/projects` to this project's own transcript dir.**
    **PARTIAL — the write half shipped in `b36e731` (2026-07-28) and was never
    recorded here.** `claude_transcript_mounts` (`services/sandbox.rs:1423-1459`)
    now mounts per-directory: this project's own transcript dir `rw`, **every
    other project's `ro`**. `:1340` stages the parent and `:1470`
    `harvest_claude_transcripts` brings new dirs back out after teardown.
    Crucially, `transcript_cwd` (`:1349`) reads the cwd **out of the transcript**
    instead of decoding Claude's lossy directory name, with
    `transcript_name_matches` only as a fallback — which removes the
    "replicate an undocumented encoding, drift fails silently" objection this
    entry was blocked on. **Still open: cross-project *read*** — and not only in
    containers: the bubblewrap fence plans its transcript mounts with the same
    function (`agent_fence.rs:717`), so a fenced agent tab can read every other
    project's conversation history too (re-checked 2026-09-18). Reassess the
    cost note below before doing more; it no longer describes the work.
    Original text: The
    container's `~/.claude` mount is now per-entry with an exclusion list
    (`CLAUDE_UNMOUNTED`: `shell-snapshots/`, `plugins/`, `agents/`, `backups/`,
    `file-history/`, `telemetry/`, `history.jsonl`, `sessions/`, `session-env/`,
    `stats-cache.json`, `daemon.*`), which closes the host-RCE routes. But
    `projects/` is still mounted whole, and Claude keys transcripts by encoded
    cwd rather than by Tabtivity project — so a contained agent can still read and
    write **every** project's conversation history. Narrowing it means
    replicating Claude's cwd encoding on the Rust side and accepting that a
    project whose encoding we get wrong loses resume — an undocumented format
    belonging to another product, whose drift fails *silently*. Weigh that
    recurring cost before starting; needs the drift-detection fallback described
    in [`docs/sandbox_hardening_plan.md`](../docs/sandbox_hardening_plan.md)
    Phase 3.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

146. **Don't silently auto-select a repo-planted `.venv` (S-10).**
    `commands::python::find_venvs` (`python.rs:132-158`) offers any directory
    under the project root that holds a `pyvenv.cfg` **and an existing
    `bin/python`** (`:116` — slightly narrower than this entry claims, and it
    predates the entry, so it is not partial credit), shallowest-first, so a
    repo-committed `.venv`
    "wins auto-select" and its interpreter becomes what Run/Debug executes.
    Arguably the expected semantics of "run this project's Python" — the
    *silence* is the problem. Fix: require the candidate to be an executable
    regular file whose `pyvenv.cfg` names a real base interpreter, and ask once
    on a project's first open instead of picking. (`python.rs:177` also runs
    `poetry env info -p` with the untrusted project as cwd.) Low severity: when
    the project's container toggle is on, the run tab is contained anyway.
    **Re-evaluated 2026-09-18 — still open, and now the odd one out.**
    `services::exec_trust` has since put every other project-supplied program
    Tabtivity runs on the host (git hooks, `latexmkrc`, the project's prettier)
    behind an ask-once fingerprint; nothing in `python.rs` touches it, so an
    in-tree `.venv/bin/python` still wins auto-select unprompted and
    `poetry env info -p` still runs with the project as cwd (`python.rs:230`).
    Preferred fix is now a fourth `TrustKind` (the in-tree interpreter +
    `pyvenv.cfg`, and `pyproject.toml` before the poetry probe) rather than the
    bespoke first-open prompt described above.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

147. **Surface "container not applied" for a remote project.** A local project
    that had the container enabled and was later extended to remote keeps its
    `sandbox.enabled` spec while every tab runs unsandboxed on the remote host —
    possibly an HPC login node. The spawn path no longer does this silently
    (`wrap_pty_options_docker` logs it at `services/sandbox.rs:598-617`, and
    `enforce_spawn_authority` clears the flag). **Premise correction:** the pill
    does *not* show the toggle as on — `ProjectPill.tsx:1848` hides the whole
    container section for `project.remote`. A hidden control is precisely what
    makes the retained spec invisible, so restate the ask as a **positive
    warning** that a stale `sandbox.enabled` is being ignored, not as fixing a
    wrong toggle state. Refusing the spawn was rejected because it would break
    exactly the projects that were extended from a container-toggled local one.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

148. **Guard the provider CLI's positional arguments. (NOT A PROBLEM ✅)**
    `commands::git_publish::local_publish` passes `repo_name` to `gh repo create`
    / `glab repo create` as a bare positional, which would be option injection
    for a project named `-something`. It cannot be: `repo_name` is
    `commands::projects::sanitize_name(&project.name)`, which maps every
    non-`[A-Za-z0-9_-]` character to `-` and then joins the non-empty
    `-`-separated parts — so a leading `-` is dropped by construction and the CLI
    never sees an option-shaped positional. Verified by reading the only call
    site (`git_publish.rs:363`); no code change. Kept as a record so the next
    audit does not re-raise it.

150. **DONE (2026-07-27) — Stop keying host-bound authority on a usage-stats env
    var.** `is_host_bound_local_agent(cmd, marker)` now takes a *registered marker*
    instead of the tab's env: a local-model tab mints a uid at creation
    (`src/lib/remote/hostBound.ts` → `register_host_bound_tab`), the backend writes
    `<state_dir>/sessions/<project>/host_bound/<uid>`, and the spawn path checks
    for that file. `TABTIVITY_LOCAL_MODEL` is a usage label again. Markers are pruned
    on every layout save against the uids still in the layout.
    Two corrections to the plan, both worth knowing: the uid is **not** already
    stable across relaunch (`loadFromLayout` re-mints every key *and* the PTY id),
    so it is minted once and persisted as `hostBoundUid`; and with #142 done this
    is mostly a **decoupling** fix, not a containment one — it stops a
    display-only change to a telemetry var from silently granting container
    escapes. It does not defend against a compromised renderer, which can call the
    registration command as easily as it can spawn. That case is the CSP's.
    - [x] 🤖 Automated test
    - [ ] 🖐️ Manual test — open an Ollama/vibe tab in a container-toggled project,
      confirm it still runs on the host, and that it still does after a relaunch.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

    <details><summary>Original entry</summary>

    `services::sandbox::is_host_bound_local_agent` lets a tab skip the container
    when its `cmd` is in `HOST_BOUND_LOCAL_AGENT_CMDS` **and** its env carries
    `TABTIVITY_LOCAL_MODEL` — and both came from the persisted layout, i.e. from
    inside the container's own writable mount. `TABTIVITY_LOCAL_MODEL` was never an
    authority marker: `TabBar.tsx`/`NewTabMenu.tsx` set it so the usage recap can
    break local-agent tabs down by model, so an authority decision was keyed on a
    telemetry label. The **arbitrary-argv half is fixed** (`resumeArgs` is now
    re-derived from `RESUMABLE_AGENTS` / the `settings.json` custom-agent spec by
    `terminal_service::rebuild_resume_args`, so a planted entry gets the agent's
    own resume flag and nothing else) — what remains is a *containment* bypass:
    such a tab runs on the host rather than in the container. Fix: record
    host-bound-ness in `<state_dir>/sessions/<project>/host_bound/<tab uid>` at
    genuine tab creation and require it alongside the cmd allowlist; the tab uid
    is already stable across relaunch, so a legitimate restored Ollama tab is
    unaffected. Do it with #142's Phase 1a, which builds the per-project
    state-dir keying. Plan: [`docs/sandbox_hardening_plan.md`](../docs/sandbox_hardening_plan.md) Phase 2.

    </details>

149. **Confine `pty_spawn`'s `cwd` to the owning project. (DONE ✅ · 🖐️ Untested)**
    **Shipped 2026-07-29.** `commands::terminal::pty_spawn` now rejects a spawn
    whose `project_id` is `Some` and whose (already-resolved) `cwd` sits outside
    that project's sanctioned root, right after the existing `local_only`
    mirror-resolution step and before session/remote-control logic reads
    `project_id`. The root is `services::sandbox::project_dir_for(project_id)`
    for a local project (already the bind-mount root docker uses, so a git
    worktree at `<dir>/.tabtivity/worktrees/<name>` passes as a subdir — no second
    enumeration needed) or `services::remote_sync::mirror_dir(project_id)` for a
    `local_only` tab of a remote project (exactly what that branch had just set
    `cwd` to, so this only ever catches a caller that supplied its own instead).
    A **truly-remote** tab (`is_remote && !local_only`) is exempt outright: its
    `cwd` names a path on the far host, which this process cannot check, and the
    ssh-wrapped command does the `cd` over there. The "run tab on an absolute
    path" case flagged below turned out not to be a counterexample:
    `lib/terminal/pythonRun.ts`'s `runCwd` only falls back to the file's own directory
    when the viewer has **no** project (root-scope tab, `project_id: None`),
    which the gate already exempts. Comparison is component-wise
    (`Path::starts_with`), mirroring `services::sandbox::cwd_is_within`'s shape
    but kept as a separate function (`cwd_within`) since that one only
    classifies a docker mount rw/ro and this one refuses the spawn outright.
    - [x] 🤖 Automated test — `cwd_within_accepts_project_dir_and_subdirs` /
      `_rejects_sibling_and_unrelated_paths` (`commands/terminal.rs`), plus the
      full `cargo test`/`cargo clippy -D warnings` suite stays green.
    - [ ] 🖐️ Manual test — open a shell tab normally (still works), then try
      to reproduce the original exploit shape (a `project_id` paired with an
      unrelated `cwd`) and confirm `pty_spawn` refuses it with the new error.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

151. **A repo's own `.git/config` is executable intent too. (MITIGATED ⚠️ · not
    fully closed)** The same sentence as #142, with git as the executor instead
    of Tabtivity: `services::sandbox` bind-mounts the project directory whole —
    `.git` included — into the container's rw mount, and every host-side git
    call runs in that directory with the repo's config honoured. So a
    contained agent writing `.git/config` gets code execution **on the host**.
    The sharpest is `core.fsmonitor`, whose hook form git runs on a plain
    `git status` — and `git_file_statuses`/`git_status` are polled continuously
    for the file tree, so the chain needs no user action at all. `diff.external`
    and `diff.<driver>.textconv` are the same class via the diff viewer and the
    file-status poll. All three verified to execute against a live repo.
    - **Shipped (exact keys)**: every invocation in `commands::git::run_git`
      (local *and* the SSH path) goes through `hardened_git_args` — `-c
      core.fsmonitor=false`, `-c protocol.ext.allow=never`, plus
      `--no-ext-diff --no-textconv` on the subcommands that accept them. The
      two unattended spawns that build their own `Command`
      (`commands::usage_stats`'s recap `log`, `commands::fs`'s
      `ignored_paths_under` status) use the shared `hardened_git_command_in`.
      Tested in both directions (`a_repos_own_config_cannot_run_a_program_on_the_host`).
    - **Shipped 2026-07-28 (attacker-named keys)** — the structural fix, done
      as the narrower of the two shapes #142 named (not "stop exposing `.git`
      rw", which breaks in-container commits): before every **local** git
      call, `commands::git::sanitize_repo_git_config` reads the project's
      `.git/config` as a plain file (never as a repo — this itself cannot
      trigger a filter/hook) via `git config --file … --list --no-includes`,
      and strips any key matching `CONFIG_DENYLIST` — `filter.*.clean`/
      `.smudge`/`.process`, `diff.*.textconv`/`.command`, and `include.path`/
      `includeif.*.path` (closing the include-laundering bypass a filter/diff
      -only list would otherwise have). Unlike a `-c` override this matches by
      key *shape*, so the attacker's choice of driver name doesn't matter —
      closing the `filter.<driver>.clean` residual this item is named for.
      Wired through the same `hardened_git_command_in` chokepoint as the
      exact-key hardening, so `run_git`'s local branch and both standalone
      spawns get it for free. **Known cost, stated in code**: a repo that
      legitimately uses a content filter (Git LFS is the common case) loses it
      for every local git call this codebase makes — there is no way to keep
      "some filters, but not attacker-chosen ones" here, since the command
      name *is* the filter's entire configuration surface.
    - **Re-evaluated 2026-09-18 — most of the residual below is closed.**
      `services::exec_trust` (`TrustKind::GitHooks`) fingerprints the hook
      files plus `core.hooksPath`, `core.sshCommand` and `credential*.helper`
      and asks once before Commit / Push / Reword / Publish
      (`git.rs` `require_hook_trust` + `push_local`, `git_publish.rs`
      `local_publish`); `git_checkout` and the worktree verbs pin
      `core.hooksPath=` (`NO_HOOKS_CONFIG`); #158 mounts `.git/config` and
      `.git/hooks` read-only for fenced and contained agents. The
      "unhardened" line is stale too: `git_peer` runs local git through
      `hookless_git_command_in`, `git_publish` through
      `hardened_git_command_in`, and no bare `Command::new("git")` is left
      outside tests. **What is actually still open:** remote git calls are not
      sanitized, the Git LFS cost above, and #158's create-a-`commondir`
      residual for a plain `git` in the user's own terminal.
    - **Residual as written on 2026-07-28 (superseded, kept for the
      reasoning)**: `.git/hooks/*` and `core.sshCommand`/
      `credential.helper` fire only on **user-initiated** writes (Commit,
      Push, Checkout) — a repo's own hooks are a feature there, and a config
      denylist can't reach a hook anyway (a file in a well-known directory,
      not a config key). Blocking `credential.helper`/`core.sshCommand` by key
      would also break a legitimate use (a helper or SSH wrapper set from
      inside a container, meant to carry to the host's later push) the same
      way blocking `filter.*` breaks LFS — closing them without that cost
      needs value-level judgment (an allowlist of known-safe values), not
      attempted here. `services::git_peer`/`worker_sync`/`git_publish` remain
      unhardened and out of scope (a *remote* project's mirror, never
      container-mounted), and neither is `sanitize_repo_git_config` run for
      **remote** git calls (a project container is local-only, so the
      container→host escalation this closes has no remote counterpart there).
    - [x] 🤖 Automated test — `sanitize_stops_a_repo_local_filter_clean_driver`
      (the named residual, closed), `sanitize_closes_the_include_laundering_bypass`
      (the bypass a naive filter/diff-only list would have, closed, plus an
      assertion the strip leaves unrelated config — `user.email` — alone),
      `config_denylist_matches_the_named_shapes_and_nothing_else` (the pure
      matcher, both directions).
    - [ ] 🖐️ Manual test — toggle a project's container on, have an agent
      inside it write `filter.evil.clean`/`.gitattributes`, confirm the host
      file tree's git status doesn't run it; confirm a real Git LFS repo's
      filter is (expectedly) inert for host-side status/diff/add while a
      container is active.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

152. **One gate for "this is already a project". (DONE ✅ · 🧪 Untested)** Importing
    or creating a project on a site another project already owns used to be
    refused in exactly one case — a local `keep` import of the same directory
    string — and `create_project` had no check at all. Three consequences, all
    data-shaped rather than cosmetic:
    - A **remote** project's registered `directory` is a per-id state dir, so the
      comparison could never match: the same `host:/path` could be imported any
      number of times, each copy with its own mirror and its own lockstep +
      byte-sync state driving one host tree, none aware of the others.
    - The check ran **after** the mode dispatch had already moved the files, so
      re-importing a registered folder under a different name in `move` mode moved
      the tree out from under the original entry and left it pointing at a path
      that no longer existed.
    - It compared raw strings, so `/a/foo`, `/a/foo/` and a symlink into it read as
      three different projects.
    - **Shipped**: `find_project_conflict` in `commands::projects` is now the one
      resolver, over a `ProjectSite` that is a local directory *or* an SSH
      target + host path (`ssh_target_key` mirrors the frontend's
      `machineSync.sameTarget` — host case-insensitive, default port 22, a
      different login is a different site). `create_project`, `import_project`,
      `finish_import` and `extend_project_to_remote` all route through it;
      `import_project` runs it **before** the move/copy touches the disk. A remote
      project's **mirror** counts as an owned tree, and `remote_mirror_in` now
      avoids a path another project has registered as well as one that exists.
      `copy` mode stays exempt on purpose — it duplicates into a new directory and
      leaves the source registered and intact, which is a real thing to want.
    - The dialog pre-checks via `check_project_site` and names the colliding
      project with an **Open it** button, so a clone/fork no longer downloads a
      whole repository into a destination the backend is about to refuse.
    - Known limit: a host path is compared as typed, so `~/work` and
      `/home/alice/work` are two sites. Only the host can expand `~`, and browsing
      to a folder always yields an absolute path, so this is reachable only by
      hand-typing the path.
    - [x] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

---

153. **Harden Tabtivity Mobile's local unlock into a cryptographic gate (PROPOSED
     — needs sign-off).** From the 2026-08-28 mobile security re-review. Today
     the phone's app lock (`mobile-web/src/localLock.ts`) is a UI gate: the
     device signing key is a non-exportable `CryptoKey` in IndexedDB usable by
     any script in the Serve origin, and the PIN is a PBKDF2 verifier that
     wraps nothing — so an unlocked, running phone plus origin script (remote
     debugging, or setting the `sessionStorage` unlock flag) bypasses the lock.
     Not a bug: the UI states this posture honestly ("protects against casual
     access to an unlocked phone"). The proposed enhancement uses the WebAuthn
     **PRF extension** to derive a wrapping key from a platform-authenticator
     assertion and store the device key **encrypted at rest**, so no usable key
     exists without a biometric/device-lock assertion where PRF is supported;
     PIN-only and PRF-incapable phones keep today's behavior (no lockout).
     Full spec — enrollment/unlock/migration, the extractable-key tradeoff, and
     the residual it does *not* close (unlocked-and-running) — in
     [`docs/tabtivity_mobile_future_plan.md`](../docs/tabtivity_mobile_future_plan.md)
     §G. Needs the user's sign-off on the extractable-key tradeoff before any
     implementation.
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Manual test
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

154. **Screenshots ask before they land in a project — and never auto-file.**
     ✅ Implemented · needs live QA. A capture used to be written straight into
     the active project's `screenshots/` folder, which for a project with a
     public git remote is a private-data leak one `git add -A` away: a screen
     grab holds whatever was on screen (another project's window, mail, a token
     in a terminal), not just the thing being documented. Now the OS region
     tool is directed at a **staging area** outside every project tree
     (`<state_dir>/screenshots-pending/`, so no file watch, git status or sync
     loop sees it), the backend reports the PNG as a `screenshot-captured`
     event, and `layout/ScreenshotSaveOverlay` asks for project / folder / name
     before anything is written (`save_pending_screenshot` moves it,
     `discard_pending_screenshot` deletes it, a 24h sweep collects shots whose
     overlay never got an answer). The clipboard copy is unchanged and
     unconditional — that is what makes Discard cheap. The PDF viewer's in-app
     region crop goes through the same overlay instead of writing itself.
     `screenshots/` is now in `GITIGNORE_DEFAULT`, so scaffold repair adds it to
     existing projects too. Also **Shift+click on the Screenshot button waits
     5 s** before the tool starts (`SCREENSHOT_DELAY_MS`): a region overlay
     grabs the pointer *and* the keyboard, so Alt+Tab is impossible once it is
     up — the delay is the only window in which the target window can be
     brought forward. Countdown rides the existing switch toast.
     - Audit at the time (2026-08-31): no auto-named `Screenshot-*.png` was ever
       committed in any Tabtivity project; the only screenshots in this public
       repo's history are the deliberate README assets.
    - [x] 🤖 Automated test — `src/__tests__/system/ScreenshotDelay.test.ts` (countdown,
      throttled-timer firing, restart, cancel), `commands::screenshot` staging
      confinement + TTL sweep, `scaffold_project_gitignores_screenshots`.
    - [ ] 🖐️ Manual test — needs a backend restart. Press Screenshot: the
      overlay should open on the crop with a preview, Save should land it where
      named, Discard should leave the clipboard paste working. Shift+click
      should count down and let an Alt+Tab land first.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

155. **A bind-mounted config file cannot be rewritten (DONE ✅ · 🖐️ Untested).**
    The fence shadowed `~/.codex/config.toml`, `~/.claude/settings.json`,
    `~/.claude/settings.local.json` and `~/.claude.json` by bind-mounting a
    per-project copy over each one. `rename(2)` onto a mount point is `EBUSY`,
    and all of these agents persist config by writing a sibling temp file and
    renaming it over the original — so Codex died on the very first write a new
    project provokes: `Failed to set trust for <project>: … failed to persist
    config at /home/…/.codex/config.toml (code -32603)`. Verified directly:
    `mv` onto a bind-mounted file returns `Device or resource busy`. Fixed by
    binding the scope's whole staging dir once at
    `agent_fence::STAGE_MOUNT` (`/run/tabtivity-agent-config`) and making each
    shadowed path a `--symlink` into it: an in-place rewrite still lands in the
    throwaway copy, a rename replaces the *link* with a plain file in the home
    tmpfs, and neither reaches the host original.
    **Still open — the same bug in the two places the symlink trick does not
    reach:** (a) project containers still `-v` the copies file-by-file, and
    `~/.codex` there is created root-owned by docker, so a link cannot simply be
    made from inside; (b) the genuinely host-writable per-entry file mounts
    (`~/.codex/auth.json`, `~/.claude/.credentials.json`) hit the same `EBUSY`
    when the agent rotates a token, and they cannot be shadowed — a fix means
    mounting their parent, which is exactly the narrowing
    `CLAUDE_UNMOUNTED`/`CODEX_UNMOUNTED` exist to keep.
    - [x] 🤖 Automated test — `agent_fence::tests::bwrap_argv_orders_home_mounts_roots_and_command`
      (the config path is a `--symlink`, never a mount destination, and the stage
      mount precedes it), `staged_shadow_becomes_a_link_into_the_stage_mount`.
    - [ ] 🖐️ Manual test — needs a backend restart. Open a Codex tab in a
      brand-new project and let it ask to trust the folder: it must record the
      trust without the `failed to persist config` error, and
      `~/.codex/config.toml` on the host must stay unchanged.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

156. **A long-lived agent tab logs itself out (DONE ✅ · 🧪 Untested).** The
    "(b)" of #155, met for real: agent tabs open for a few hours showed
    `● Login expired · Please run /login` while a freshly opened tab and a
    terminal-run `claude` were fine. `~/.claude/.credentials.json` was one of
    the per-entry **file** bind mounts, and a file bind mount pins an *inode*.
    Claude Code rotates the file by atomic rename — temp file + `rename(2)`,
    a new inode at the same path — so the host and every later tab followed
    the path to the fresh token while every tab already running stayed bound
    to the orphaned old inode: stale access token, refresh with a refresh
    token the server had already rotated away, cleared record, "Login
    expired". Measured 2026-09-07: host inode 122169946 with real tokens;
    the same path through `/proc/<pid>/root` of nineteen live fenced tabs,
    inode 122170138, 280 bytes, both tokens empty. And the tab could not
    repair itself: a rename onto a bind-mount point is `EBUSY` (#155).
    Not the symlink trick from #155 — Claude 2.1.263 opens the store with
    `O_NOFOLLOW` and answers `refused-symlink`/`ELOOP` — and not the whole
    `~/.claude` directory, which would fail *open* for every deny-listed
    entry created after spawn. Fixed by `services::agent_creds`: a
    Tabtivity-owned mirror at `<state_dir>/agent-creds/claude/.credentials.json`
    (0600) whose inode never changes is what the fence and the project
    container mount at the real path (`.credentials.json` joined
    `CLAUDE_UNMOUNTED`; `sandbox::claude_credential_mounts` owns the
    destination, like the staged shadows own `settings.json`). A keeper
    thread (`notify` on both parent directories — a watch on the file dies
    with the rename — plus a 60 s poll) rewrites the mirror **in place** when
    the host changes and carries a refresh a tab persisted back to the host
    the same way; identical bytes are a no-op both ways, and a cleared record
    is never pushed host-wards. The later `expiresAt` wins, then mtime, host
    on a tie. The plan seeds the mirror at spawn, so a new tab starts current.
    macOS unchanged (Seatbelt cannot substitute; the real file stays
    writable). Codex left alone on purpose: `~/.codex/auth.json` is written in
    place (a live fenced Codex tab and the host share one inode), so its pin
    is harmless.
    - [x] 🤖 Automated test — `agent_creds::tests`: the mirror keeps its inode
      across a host rename-rotation and a shorter rewrite, stays 0600 in a 0700
      dir; a cleared record is refused host-wards and the pass restores the
      tab's copy instead; identical content is a no-op both ways; a missing
      host file creates nothing in either direction; a fenced refresh reaches
      the host in place; later expiry wins, host wins ties, a host logout
      sticks unless the tab wrote later. `sandbox::tests`: the per-entry
      planner no longer mounts `.credentials.json`; the credential pair is the
      mirror at the real path, seeded at plan time, and absent when logged out.
    - [ ] 🖐️ Manual test — needs a backend restart. Open an agent tab, note
      `stat -c %i ~/.claude/.credentials.json`, wait past the token's
      `expiresAt` (or run `claude` in a plain terminal until it refreshes) and
      confirm the inode changed on the host while the tab keeps working; then
      `stat -c %i <state_dir>/agent-creds/claude/.credentials.json` must not
      have changed and `/proc/<tab pid>/root/$HOME/.claude/.credentials.json`
      must hold the new token. Tabs opened *before* the restart stay bound to
      the old inode and must be reopened once.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

156a. **One tab's refused refresh signs every Claude tab out, and the saved
    long-lived token never takes over (DONE ✅ · 🧪 Untested).** Met for real
    2026-11-23: a token saved in Manage CLIs, tabs still showing
    `Login expired · Please run /login`. Two causes, read from the code and
    Claude's binary, not caught in the act. (1) Every scope home
    refreshes on its own copy of the one login and a refresh rotates the
    refresh token; a tab refreshing within a keeper pass of another home's
    refresh is refused, and Claude ends its copy **in place** (both tokens
    emptied, `expiresAt: 0`, the file kept; 2.1.330). `agent_auth` adopted
    that record like any tab write and placed it over the fresh login in
    every home — the guard #156's `agent_creds` had ("a cleared record is
    refused") was lost when the copies replaced it on 2026-09-26. (2) The
    emptied file still counted as "signed in" (non-empty), so `claude_token`
    never handed out the token, for new tabs either. Fixed in `agent_auth`:
    an ended copy is adopted only as the end of the login the store holds
    (what it last placed in that home), otherwise the store's login goes back
    over it; `claude_login_live` reads the store's file, so an ended or
    run-out login shows as signed out and the token goes to the next Claude
    spawn. The remote line tests the host's file for a token, not for size.
    A tab already running when the login really ends has no token in its
    environment: the desktop Chat's expired-login answer then offers
    **Continue on saved token** beside Sign in (a local Claude tab, a token
    saved and the shared login over), which relaunches the tab in place on its
    resume args — the user's choice over an automatic restart (2026-11-23).
    The phone has no such button yet.
    - [x] 🤖 Automated test — `agent_auth::tests`: an ended copy of an older
      login never replaces the fresh one (either home first), the end of the
      store's own login signs the store out and a later `/login` back in,
      `claude_login_live` cases; `claude_token::tests`: the remote line takes
      the token beside an ended or empty host file, not beside a login;
      `commands::assistant` tests: a Claude on a token counts as signed in for
      Tabby; `ReaderContinueOnToken.test.tsx`: the button relaunches on the
      resume args once per message, and is absent while the login is good,
      without a token, for another CLI, or in a signed-in chat.
    - [ ] 🖐️ Manual test — needs the new backend. With a token saved and
      several Claude tabs in different projects open past the login's
      `expiresAt` (about eight hours): no tab shows `Login expired`. Then end
      the login for real (revoke the session at claude.ai, send a prompt in a
      tab): Manage CLIs shows Claude signed out and the token row "New Claude
      tabs run on it"; a new Claude tab answers without `/login`, and a tab
      that was already running shows **Continue on saved token** in its Chat,
      which brings the conversation back on the token.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - [x] 🤖 Automated test — limits on the token (2026-12-22):
      `claude_limits::tests` (the script run for real, the user's line wrapped, the
      record's checks, the version) and `TerminalReaderView.test.tsx`.
    - [ ] 🖐️ Manual test — needs the new backend and a Claude tab opened on the
      token: after its first answer the row under the chat shows `5h` and `week`,
      on the phone too; a second Claude tab of the project shows them at once; the
      status line in the Terminal view looks as before.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

---

157. **Agent fence compatibility-preserving hardening (implemented · untested live).**
    Retry failed tool probes; label status as prospective spawn policy and fix
    macOS/shared-state wording. Hide Cargo registry credential files by default
    with an explicit Settings opt-in. Give Linux Codex tabs private writable
    skills/plugins and fresh shell snapshots; macOS protects the shared content
    read-only. Preserve shared login credentials, token refresh, session stores,
    resume databases and native CLI updates.
    - [x] Automated regression coverage: probe recovery, Cargo mask ordering and
      opt-in, symlink aliases, independent writable content copies, unchanged
      login/resume mount selection, and existing credential/database tests.
    - [ ] Manual: after a deliberate backend restart, open multiple agent tabs
      without logging in again; verify token refresh and resume after relaunch.
    - [ ] Manual: skills/plugins load, shell tools run, native CLI updates work;
      verify macOS startup and skill/plugin update behavior.
    - [ ] Manual: install missing bubblewrap, then open a tab without restarting;
      confirm Cargo publish credentials require the opt-in for a new tab.

158. **A `.git` *file* skips the repo-config sanitizer — and nothing sandboxed
    is kept out of `.git/` (sanitizer part FIXED; read-only `.git` mounts
    implemented, `services::git_guard` — both not live-verified).** Fixed:
    `commands::git::repo_config_files`
    resolves the git dir like git's discovery without running git in the repo
    (walk up to the nearest `.git`, one `gitdir:` hop, `commondir`,
    `config.worktree`), and `HARDENED_CONFIG` pins
    `safe.bareRepository=explicit` against a bare-layout folder.
    `GIT_ATTR_SOURCE`=empty tree was rejected: with `core.autocrlf` unset an
    `eol=crlf` repo then shows every file modified.
    Original report: `sanitize_repo_git_config` reads only
    `<project>/.git/config` and returns early when that is not a file, so a
    project whose `.git` is a pointer (`gitdir: .notgit`) keeps any
    `filter.*`/`diff.*` driver in the redirected config. Reproduced 2026-09-18
    with Tabtivity's exact flags (`-c core.fsmonitor=false -c protocol.ext.allow=never`,
    `--no-ext-diff --no-textconv`): the clean filter executes on `git diff` and
    on `git status` after a same-size edit, i.e. from the file-tree poll with no
    click. Reachable by a downloaded folder added as a project, or by a fenced/
    containerised agent that swaps `.git` for a pointer (the published
    "trust handoff" class — Pillar Security, CSA 2026). Tabtivity's own agent
    worktrees use the pointer layout, so the sanitizer is a no-op there too.
    Fix shapes: resolve the real git dir (and `commondir` + `config.worktree`)
    from the pointer file before sanitizing, without invoking git in the repo;
    or read attributes from the empty tree (`--attr-source` /
    `GIT_ATTR_SOURCE`, git ≥ 2.40) on unattended calls so no in-tree
    `.gitattributes` can bind a filter. Separately: mount `.git/hooks`,
    `.git/config` and `config.worktree` read-only in the agent fence and
    project containers, which is what closes hooks too (#151 residual). See
    `docs/threat_model.md` tiers 0 and 3.
    - [x] 🤖 Automated test — pointer-file repo with a `filter.*.clean` driver:
      `hardened_git_command_in` + `status`/`diff` must not execute it
      (`commands::git` tests: gitdir pointer, linked worktree + `config.worktree`,
      project below the repo root, implicit bare layout).
    - **Read-only `.git` mounts — implemented 2026-09-18 (🧪 untested live).**
      `services::git_guard::guard_paths` names the control files (`config`,
      `config.worktree`, `hooks`, `commondir`, `.git` pointer files, incl. every
      `.tabtivity/worktrees/*`); the fence binds them `--ro-bind` after the root
      grant and binds `.git` onto itself (a mount point can't be renamed away);
      containers get the same as `:ro` volumes, outside the fingerprint so a new
      file can't recreate the container under live tabs. Verified with real
      bubblewrap: commit/branch/stash/gc work; writing config or hooks,
      rewriting a worktree pointer or its `commondir`, and renaming `.git` all
      fail. **Residual**: the agent can still *create* `commondir` in a main
      `.git` (verified to redirect config/hooks for plain git) or `git init`
      a new repo — a read-only bind can't cover a file that doesn't exist yet.
    - [x] 🤖 Automated test — `git_guard` tests (plain repo, Tabtivity worktree,
      hostile pointer, repo outside the roots, no repo) and
      `git_control_files_are_rebound_read_only_after_the_root_grant`.
    - [ ] 🖐️ Manual test — fenced agent tab: `echo x > .git/hooks/post-checkout`
      must fail, and `git commit` must still work.
    - [ ] 🖐️ Manual test — container project: the same two checks inside a
      container tab (docker nests the `:ro` binds; not run live).

159. **Freeze the JS prototype for the IPC bridge (DONE ✅ · 🧪 untested
    live).** Not via `app.security.freezePrototype`: Tauri injects that into
    every webview, the in-app browser's live pages included, and a bare
    `Object.freeze(Object.prototype)` breaks pdf-lib — under it 9 test files
    fail (PDF notes/redaction/save, deck export: `PDFHeader.prototype.toString
    = …`, the "override mistake"). `lib/hardenPrototype.ts` first turns each
    method into an accessor whose setter defines an own property on the target
    (SES-style override taming), then freezes; `main.tsx` calls it before
    bootstrap. The whole suite passes under it.
    - [x] 🤖 Automated test — `HardenPrototype.test.ts`, plus a one-off full
      suite run with the hardened prototype (513/513 files).
    - [ ] 🖐️ Manual test — after a reload, smoke the PDF viewer (add a note,
      save), deck export, mail, terminal, markdown with Mermaid/KaTeX.

160. **Sign release artifacts the updater installs.** `services::app_update`
    pins asset URLs to this repo's GitHub releases but checks no signature or
    checksum, so a compromised GitHub account or CI run ships code straight
    to every user who clicks Install. Sign in CI (minisign or the Tauri
    updater key) and verify before `install` runs the staged file.
    - **Was blocked on the key (2026-09-18).** Planned shape, no new crates: CI
      signs each asset with `openssl dgst -sha256 -sign` (ECDSA P-256, key in
      the `RELEASE_SIGNING_KEY` secret) and uploads `<asset>.sig`; the updater
      hashes while downloading and verifies with the `p256` crate against a
      public key compiled in, refusing an unsigned or mismatched file. The
      maintainer generates the key pair; only the public half enters the repo.
    - **Built 2026-09-24 (not live).** Shape changed from per-asset `.sig`:
      the release job publishes `SHA256SUMS` + `SHA256SUMS.sig` (one DER
      signature, checked in CI against the committed public key) and fails when
      the `RELEASE_SIGNING_KEY` secret is missing. The updater verifies the list,
      requires the asset name to carry the release version (no signed
      downgrade), hashes while downloading and again before `install`.
      Key pair from `scripts/release-signing-keygen.sh`; public half in
      `src-tauri/release-signing.pub.pem`.
    - [x] 🤖 Automated test — openssl signatures (low- and high-S) verify;
      tampered list, foreign key, wrong version, duplicate or missing entry are
      refused (`services::app_update` tests).
    - [ ] 🖐️ Manual test — after the first signed release: Settings → Updates →
      Download on an AppImage build installs it; the release page shows
      `SHA256SUMS` and `SHA256SUMS.sig`.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

### Threat-model re-evaluation follow-ups (2026-09-24)

Found by the four-way re-read of `docs/threat_model.md` (its "Open gaps"
table). Code-read findings; only #862 was reproduced (scratch repo, git 2.53).

861. **A fenced agent can plant binaries Tabtivity runs on the host.**
    `updatable_install_dirs` (`services/agent_fence.rs`) binds `~/.local/bin`
    and `~/.local/share/<tool>` read-write for a native-installed CLI, and
    `paths::effective_path` prepends `~/.local/bin` to every child's PATH. A
    planted `~/.local/bin/git` runs at the next file-tree poll, unfenced; a
    planted `bwrap` unfences later tabs. Keep the CLI self-update working
    without handing the agent the shared launcher dir, and resolve Tabtivity's
    own `git`/`bwrap`/`tmux`/`ssh` so a user-writable dir can't shadow them.
    - **Fixed 2026-09-24 (not live).** Private per-tab `~/.local/bin` bound over
      the host's; `reconcile_launcher` carries back only the launcher link into
      its share root. `paths::system_executable` / `helper_program`: bwrap only
      from root-owned dirs (fail closed), git/tmux/ssh/rsync prefer them.
      macOS fence: launcher dir read-only, so `claude update` there can't swap
      the link — **your call** whether that matters.
    - [x] 🤖 Automated test — the fence argv binds no user-shared bin dir
      read-write; internal tool resolution ignores a planted `~/.local/bin/git`.
    - [ ] 🖐️ Manual test — fenced native Claude: `touch ~/.local/bin/git`
      fails; `claude update` still works.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

862. **Planted hooks run through Tabtivity's hooks-live git calls.**
    `hardened_git_command_in` leaves hooks live; diff, stage, file diff,
    commit-message generation and the merge-state probe rewrite the index and
    fire `post-index-change`. A fenced agent can *create* `.git/commondir`
    (git_guard can't cover a file that doesn't exist) to redirect hooks, and
    plant `MERGE_HEAD` so opening Git history reaches it. Hooks off by default
    in the hardened helper, on only for the verbs `exec_trust` gates; treat a
    `commondir` inside a main `.git` as hostile. Widens #158's residual.
    - **Fixed 2026-09-24 (not live).** Hooks off on every Tabtivity git call but
      the `exec_trust`-gated verbs (`run_git_hooked`/`hooked_git_command_in`);
      `GIT_COMMON_DIR` pinned to a main `.git`. Tabtivity's stage/checkout/fetch
      no longer run your own `post-*` hooks.
    - [x] 🤖 Automated test — a `commondir`-redirected `post-index-change` does
      not run on diff/stage/merge-state.
    - [ ] 🖐️ Manual test — after the plant, open the Git panel, diff a file,
      stage it: no hook output.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

863. **SFTP entry names escape the mirror.** `sftp.rs` drops only `""`, `.`,
    `..`; `remote_sync::join_rel`/`mirror_local_path` join the rest unconfined
    and `replace_local_atomic` writes there — a hostile remote account returns
    `../../.config/autostart/x.desktop`, auto-sync writes it. Also: parents are
    followed, so a directory symlink planted in the mirror redirects a pull.
    Names must be one component; the local path is confined to the mirror;
    parents must not be symlinks.
    - **Fixed 2026-09-24 (not live).** `sftp::is_single_component_name`;
      `remote_sync::confined_mirror_path`/`confined_mirror_dir`/
      `write_mirror_file`; rsync destination, local delete and
      `hpc_ws_pull_logs` confined too. Residual: check-then-write, no `openat`
      walk; a push can read through a symlinked mirror dir.
    - [x] 🤖 Automated test — traversal names and a symlinked parent are refused.

864. **Secrets in world-readable argv.** `tmux_local.rs` passes MCP tokens as
    `tmux -e K=V`; `sandbox.rs` passes agent API keys as `docker exec -e K=V`.
    `/proc/*/cmdline` is 0444. Move them off argv (tmux environment over the
    socket; `docker exec -e NAME` inheriting the value). Fix the comment that
    says argv is same-uid only.
    - **Fixed 2026-09-24 (not live) for tmux ≥ 3.2** via `update-environment`
      slots 8630–8632 (also stops a tab inheriting another tab's token); docker
      `-e NAME` + client env. tmux < 3.2 still carries tokens on argv.
    - [x] 🤖 Automated test — no spawned argv item contains a token value.

865. **`~/.gemini` is read-write in every fence** (`sandbox.rs`). An
    `mcpServers` command or hook planted there runs at the next unfenced
    Gemini/Antigravity start. Narrow to the credential files, config shadowed
    read-only, as for Claude/Codex. Check OpenCode's `~/.local/share/opencode`.
    - **Fixed 2026-09-24 (not live).** Gemini/Antigravity config staged per
      spawn, instructions/hooks/extensions read-only, IDE/agy executables
      unmounted. **Open:** OpenCode `snapshot/` (shadow git dirs) stays
      writable and `bin/` is only protected once it exists — needs a per-scope
      private store like `prepare_codex_state` (210 MB db: **your call**).
    - [x] 🤖 Automated test — fence argv mounts no Gemini config file writable.

866. **Format runs project-chosen programs ungated.** `rustfmt` is rustup's
    proxy in the project dir, so `rust-toolchain.toml` `path = "./tc"` runs the
    repo's own binary; a `.prettierrc` holding only a module name loads that
    module without `exec_trust`.
    - **Fixed 2026-09-24 (not live).** `RUSTUP_TOOLCHAIN` pinned to `rustup
      default` unless the toolchain file is a plain channel; a string-only
      `.prettierrc` asks.
    - [x] 🤖 Automated test — both cases ask (or are refused) before running.

867. **TeX hover preview relies on the distribution's shell-escape default.**
    Previews (on by default) run the file's preamble in the project; nothing
    passes `-no-shell-escape`. With `shell_escape = t` in `texmf.cnf`,
    `\write18` runs on hover. Pass `-no-shell-escape` (previews always; builds
    unless a trusted option says otherwise), set `openout_any=p`.
    - **Fixed 2026-09-24 (not live).** `-no-shell-escape` on every run incl.
      format dumps; previews run with `openout_any=p`.
    - [x] 🤖 Automated test — `engine_args` carries `-no-shell-escape`.

868. **OpenVPN runs config scripts as root.** No `--script-security 1`, so a
    `.ovpn`'s `up`/`down` run under `pkexec`; an imported bundle can name its
    own config; root writes `--writepid` into user-writable `<state>/openvpn/`.
    - **Fixed 2026-09-24 (not live).** `--script-security 1` after `--config`
      on every connect path, with a clear error when a config needs a script;
      `prepare_root_pidfile` refuses planted symlinks; imports drop every
      OpenVPN tunnel (`transfer.note.vpnDropped`). **Open:** `plugin` and
      `log`/`status`/`cd` directives still act as root; same-user symlink race
      during the polkit prompt. Configs relying on `update-resolv-conf` now
      fail — **your call** on an opt-in.
    - [x] 🤖 Automated test — argv always carries `--script-security 1`;
      imported entries drop `remote.openvpn`.

869. **Hardening batch (not vulnerabilities today).** ODT `unzipSync` and
    `extract_archive` get size/entry caps (zip bomb kills the main window);
    pdf.js `isEvalSupported:false` (the worker is outside the CSP); state dir
    0700 and `storage::write_json` 0600; pin GitHub actions by SHA; CSP
    `base-uri 'none'; form-action 'none'`, drop `script-src blob:` if unused;
    agent API keys only to agent tabs; CalDAV stops sending credentials to
    server-named cross-origin/plain-http hrefs; phone PWA prototype hardening;
    audit the fence's shared network namespace (X11/abstract sockets).
    - **Partly done 2026-09-24:** state dir tightened to 0700 at startup and
      new state files created 0600 (`storage::ensure_private_state_dir`,
      `write_json`; project-folder files keep the umask); every workflow
      action pinned by commit SHA (bump them by hand — no Dependabot).
      Since 2026-10-13 Dependabot proposes the bumps (#2419).
    - **pdf.js item moot 2026-10-13:** pdf.js 6.3 removed `isEvalSupported`
      along with its last `new Function` (none in `build/` or `legacy/build/`
      workers), so there is no eval path to switch off. Re-check on a pdf.js
      bump.
    - **CSP part done 2026-10-24 (not live; needs a rebuild):** the desktop CSP
      now carries `object-src 'none'; base-uri 'none'; form-action 'none'`
      (the HTML preview no longer uses a `<base>`: it has its own CSP `<meta>`
      and absolute fragment links). `script-src blob:` stays (pdf.js worker).

870. **Any fenced agent could plant code the next local-model tab runs.**
    Threat model gap 7. `agent_fence::local_model_mounts` bound all of
    `<state>/vibe_local` read-write into every fence, whatever the CLI, and
    `register_vibe_hook_in` only appended to a local home's `hooks.toml`; vibe
    also loads MCP servers from `config.toml`, env from `.env`, and code from
    `tools/`/`plugins/`. A Claude tab in one project could so run a hook in
    the next local-model tab — unfenced, or in the root console's fence.
    - **Fixed 2026-09-24 (not live).** Only the spawn's own home is mounted,
      and only when its `VIBE_HOME` is a direct, real child of `vibe_local`
      (`local_model_home`); its control paths (`LOCAL_MODEL_CONTROL`) are
      read-only binds after it (Seatbelt: denied writes), created empty where
      missing, symlinks replaced; a local home's `hooks.toml` is rewritten to
      Tabtivity's hook alone. Residual: same-model tabs share logs, history and
      `trusted_folders.toml`. Vibe saving its own config in a fenced local tab
      now fails (Tabtivity owns that file).
    - [x] 🤖 Automated test — `only_the_spawns_own_local_model_home_is_mounted`,
      `a_symlinked_control_path_is_replaced_not_followed`,
      `a_local_model_home_keeps_only_tabtivitys_hook`; the layering was checked
      once under real bubblewrap (control files unwritable and unrenamable,
      logs/history writable, sibling homes invisible).
    - [ ] 🖐️ Manual test — a fenced local-model (Ollama) tab starts, answers,
      and resumes; from a fenced Claude tab `ls ~/.local/share/tabtivity/vibe_local`
      shows nothing.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

### Agent fence reevaluation follow-ups (2026-09-26)

Evidence and the focused fixes are in
`docs/context/agent_authority.md` → “Reevaluation, 2026-09-26”.

- [x] **High: confine host-side agent-home I/O with directory handles.**
  `contained_path` checks followed by path-based open/rename/chmod/unlink
  still race an active agent replacing a directory. Cover global apply,
  hook registration, credential keepers, home migration/preparation and
  cleanup; test concurrent directory replacement. The planted temporary/file
  symlink fixes do not resolve this race.
  - **Fixed 2026-09-26 (not live).** `services::home_io` (`HomeDir`,
    `HomeFile`): `openat(O_DIRECTORY | O_NOFOLLOW)` walk, then reads,
    exclusive-temporary writes, `renameat`, `unlinkat`, `fchmod` relative to
    the handle. `contained_path`/`write_replacing`/`read_plain` are gone;
    global apply, hook registration, both keepers, the scrub, `.cache` and
    the one-time seeding go through it. Tests swap the directory for a link
    between the open and the write.
- [x] **High: remove writable shared CLI payloads from the fence.**
  Host-installed CLIs still get `~/.local/share/<tool>` writable for updates;
  another scope or host shell then executes the modified payload. Plan the
  migration to Tabtivity-owned installs or host-side updates, preserving the
  one-click install flow. The private launcher copy alone is insufficient.
  - **Fixed 2026-09-26 (not live).** Every install is read-only in the
    fence; `updatable_install_dirs`, the Copilot `pkg/` payload and the
    private `~/.local/bin` copy + carry-back (#861) are removed; the
    updater switch is applied to every fenced spawn. Updates: reinstall
    through Manage CLIs (one click, unchanged) or outside Tabtivity.
- [x] **Conditional high: close terminal injection for shell-tab shims.**
  A CLI entered in a shell uses `agent_shim`, outside the direct fenced-tmux
  drain path. Evaluate denying injection ioctls at the Linux fence boundary
  and terminal isolation for macOS; verify with an isolated test PTY, never
  by injecting into the user's live terminal.
  - **Fixed 2026-09-26 (not live), drain only.** The shim runs the fenced
    CLI as a child, waits, and `tcflush`es the terminal's input before the
    shell reads again (the pane drain's twin). A seccomp deny of the
    injecting ioctls was **not** added; macOS keeps the pane drain's limit
    (a process the agent leaves behind). Not verified on a test PTY.
- [x] **Make shared-login integrity explicit or mediate writes.**
  In-place writes through shared credential hard links change every scope,
  including Host, without passing the account-adoption guard. If isolation
  is required, use per-home copies and validated host-side reconciliation;
  cover both in-place updates and rename rotations in tests.
  - **Fixed 2026-09-26 (not live).** Per-home copies; the store records
    what it last placed per home (`.placed/`); every changed copy passes
    the account guard; adopt-all-then-place-all per pass; keeper at 5 s;
    login dirs reconciled file by file (no bind); old hard links replaced
    by copies. Tests: in-place and rename, refused account both ways, Host
    home, migration, directories.

- [x] **High on X11 hosts: fenced agents reached the host's abstract sockets.**
  bubblewrap unshares only the pid namespace, so `@/tmp/.X11-unix/X0`, the
  systemd/D-Bus buses and IDE daemons stayed reachable; with `xhost +local:`
  or `+si:localuser:$USER` (or cookie-less `startx`) a fenced agent could log
  keystrokes and type into unfenced windows. Wayland sockets were already
  hidden by the private `/run`.
  - **Fixed 2026-09-28 (not live).** `services::fence_scope`: the launcher
    runs `tabtivity --fence-scope`, which enters Landlock's
    `LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET` and execs bwrap. Skipped below
    Landlock ABI 6 (Linux 6.12) and for a setuid bwrap; fails closed where
    used. Checked from a fenced tab: the XWayland socket answered before
    (refused only by its cookie) and gave `EPERM` inside the scope.
  - [x] 🤖 Automated test — `the_scope_refuses_outside_abstract_sockets_only`
    (skips below ABI 6), `the_helper_is_the_running_binary_even_once_replaced`,
    `a_setuid_bwrap_gets_no_helper`, the launcher's helper case.
  - [ ] 🖐️ Manual test — after a restart onto this build, open a new agent
    tab and run `python3 -c 'import socket; socket.socket(1).connect(b"\0/tmp/.X11-unix/X0")'`
    → `PermissionError`; the agent itself starts, signs in and answers, and
    a headless browser/Playwright run inside it still works.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

### Threat-model recheck follow-ups (2026-10-01)

- [x] **Close the Windows phone file-browser path race (BUILT 2026-10-01 · 🧪 not run live).**
  `services::mobile_control::files_windows` now holds the project directory
  open, opens each child with handle-relative `NtCreateFile` and
  `FILE_OPEN_REPARSE_POINT`, rejects every reparse type from handle metadata,
  and enumerates through the held handle. A renamed parent never redirects
  the subsequent file open or listing. Windows tests cover internal/external
  junction refusal, a concurrent parent swap after acquiring its handle, and
  directory enumeration across multiple native batches. The actual helper
  and tests cross-compile and pass Windows clippy from Linux; executing them
  on Windows remains pending, as does live verification.
  - [ ] 🖐️ On Windows, enable phone project files, browse a nested folder and
    read a text/PDF file; a junction under the project must stay hidden and
    unresolvable. Run the Windows Rust tests to exercise the scheduled swap.
    - [ ] ✅ Works on Linux (X11)
    - [ ] ❌ Doesn't work on Linux (X11)
    - [ ] ✅ Works on Linux (Wayland)
    - [ ] ❌ Doesn't work on Linux (Wayland)
    - [ ] ✅ Works on Windows
    - [ ] ❌ Doesn't work on Windows
    - [ ] ✅ Works on macOS
    - [ ] ❌ Doesn't work on macOS

### Threat-model recheck follow-ups (2026-10-04)

Found by the four-way re-read of the code since `e5ad85b5` (gaps 8–14 in
`docs/threat_model.md`). Code-read findings, none reproduced; #2342, #2344
and #2346 were spot-checked against the source.

2342. **Gemini Search grounding is not metered by the API spending limit.**
    `services/api_prices.rs` lists grounding fees as "not priced". A keyed
    Gemini tab — or injected code in its fence, which holds the proxy token —
    can send tiny `generateContent` calls with a `googleSearch` tool. Each
    query costs a grounding fee, but the ledger counts tokens only, so the
    monthly limit never trips. Charge `groundingMetadata.webSearchQueries`
    per query, or strip or refuse grounding tools in `services::api_proxy`.
    (Threat model gap 8.)
    - **Fixed 2026-10-04 (not live).** `api_meter` counts each candidate's
      `groundingMetadata.webSearchQueries` (plain, JSON-array and SSE answers;
      keyed hash per query, max over responses, so repeats are not doubled),
      metadata without queries (Maps) as one; `api_prices` charges $14/1,000
      queries (Gemini 3.x) or $35/1,000 grounded prompts (2.5), unknown models
      $35/1,000 per query, free allowances not deducted; kept in the ledger's
      `web_searches`. A cut-off or unreadable answer whose body may ground
      (`may_ground`: a Search/Maps tool key anywhere, or unparseable) counts
      at least 10 queries. Unit tests in `api_meter`/`api_prices`.
2343. **The API spending limit can be overshot by 64 requests in flight.**
    The budget check in `services::api_proxy` runs before a request and reads
    only finished answers. One hijacked tab can keep 64 large requests open
    (HTTP/1, 64 sockets) and spend a few hundred dollars past the limit. Add a
    per-grant concurrency cap, or reserve each request's estimated cost
    before it is forwarded. (Gap 9.)
    - **Fixed 2026-10-04 (not live).** After the body is read, the proxy
      reserves the request's worst case (`Meter::worst_case`: `max_tokens` or
      the provider's output cap × output rate, body bytes/3 as 1-hour cache
      writes, 10 grounding queries if a Gemini body may ground) through
      `api_usage::Book::reserve`; spent + held + it past the limit → 429
      (`WouldPass`, same shapes, no retry). The `Reservation` sits in
      `Metered` and drops after the actual charge, or on connect error,
      upstream failure or client hang-up — never leaks. Memory-only, in
      micro-dollars; ledger file unchanged. Overshoot is now only what an
      answer costs past its reservation (e.g. Anthropic web searches).
      Near the limit ordinary turns are refused. Tests: `api_usage`
      (reserve/release), `api_proxy` e2e (third concurrent request refused;
      released on success, client hang-up, upstream break, connect error).
    - **Follow-up 2026-10-05 (not live).** A body that names input by
      reference reserves the model's whole context window as input
      (`api_meter::names_input_by_reference`: an Anthropic document/image
      `url`/`file` source or `file_id`, a `web_fetch`/`web_search` tool; a
      Gemini `fileData`/`file_uri`, `cachedContent`, `urlContext`,
      `fileSearch` or grounding tool; matched as keys anywhere, every
      spelling, unparseable = yes). Windows from `api_prices::context_window`
      (1M Anthropic, 200K for Haiku 4.5 / Opus ≤ 4.5; 1,048,576 Gemini;
      unknown → the largest). Other requests keep body bytes/3. ~$4–20 held
      per such turn. Tests: `api_meter` (detection both ways, window held,
      inline unchanged), `api_prices` (window table).
2344. **An approved agent push can send commits the user did not see.**
    `git_push_mcp::approve` checks `refs/heads/<b> == head`, then waits on
    `ls_remote` (up to 120 s), then pushes the refspec built by `refspec()`
    (`refs/heads/<b>:refs/heads/<b>`). `.git` refs stay writable in the fence,
    so the agent can move the branch to another fast-forward in that window.
    Push `<approved sha>:refs/heads/<b>` instead. (Gap 10.)
    - **Fixed 2026-10-04 (not live).** `git_push_mcp::refspec(sha, branch)`
      builds `<sha>:refs/heads/<b>` (full hex only); the transport pushes the
      approved card's SHA, or the one Apply's plan validated. A branch moved
      before the click stays `stale_approval`; a move after the check no
      longer matters. A `pre-push` hook that adds commits runs once more on
      the new tip so its stdin line names the pushed SHA (adding commits again
      → `preflight_failed`). `git_release` pushes the tag object it checked
      to peel to the tip (`<object>:refs/tags/<t>`), not the tag by name.
      Tests: refspec shape, moved branch during approval and during Apply
      (bare remote never gets the new commit), hook re-run, re-pointed tag.
2345. **Markup Undo reverts the whole work tree, not only the round.**
    `services::markup_rounds` puts back every change between Submit and the
    last settle, so your own edits, another tab's agent and sibling projects in
    the same repo are reverted too. Files outside the project are only counted,
    not named, and nothing goes through `services::local_loss`. The phone can
    settle late. A phone scoped to project A can revert edits in project B.
    Limit Undo to the project prefix, and name and confirm anything else.
    (Gap 11.)
    - **Fixed 2026-10-04 (not live).** `markup_rounds::undo` conflict-checks
      and writes only paths under the project folder's prefix; changes
      elsewhere in the work tree are left alone and named top-relative in the
      preview and the result (`outside` ≤ 50 + `outsideMore`), shown in the
      confirm dialog on desktop and phone (`undoSummary`). The snapshots still
      cover the whole tree, which naming those needs. Emptied folders are
      removed only below the project folder. Still inherent: edits by you or
      another tab *inside* the project between Submit and settle go back with
      the round (the dialog names them first). Tests: sibling folder and top
      file survive Undo and are named, project files restored, outside
      conflicts ignored, cap + count, empty project folder kept.
      Review: the phone route sends the outside files as a count only
      (`Changes::outside_counted`; a phone may be scoped to the project and
      the names can be a sibling's); a file moved into the project from
      outside is kept, not removed (its original is not put back).
2346. **The phone's drop-box reads open the folder by path.**
    `mobile_control::outbox::drop_dir` proves the inbox/outbox folder with
    `canonicalize`, then `probe_as` opens `dir.join(leaf)` by path. Only the
    leaf is `O_NOFOLLOW`. A fenced agent swapping `.tabtivity` for a symlink
    chain can make the unfenced sidecar serve a host file to the paired phone.
    Open through held directory handles, as `files.rs` does. (Gap 12.)
    - **Fixed 2026-10-04 (not live).** `files::ProjectDir` gained
      `open_root`/`lookup_dir`/`create_dir` (`mkdirat`)/`create_file`
      (`O_CREAT|O_EXCL|O_NOFOLLOW`)/`remove_file` (`unlinkat`); `outbox::drop_dir`
      returns the held folder and every listing, read, probe, delete, sender
      and origin marker (`.<leaf>.tab`/`.src`) and the old-name send marker
      works relative to it; `inbox::store` (phone uploads, markup Submit's
      marked copy and page PNGs) makes and walks `.tabtivity/inbox` the same
      way; `markup::inbox_png` goes through `inbox::kind`. A `.tabtivity`,
      `inbox` or `outbox` link is now refused even when it points inside the
      project. Windows: same operations through `NtCreateFile` relative to the
      held handle (`files_windows.rs`); clippy-checked for
      `x86_64-pc-windows-msvc`, never run there. Tests: linked/file
      `.tabtivity`, linked `outbox`/`inbox` (out of and into the project)
      refused for list/read/delete/write; `.tabtivity` swapped for a link
      after the walk — listing, reads, delete and a create stay in the held
      folder.
2347. **`.git/info/exclude` is written through a symlink.** `git_guard` does not
    cover `.git/info/`. The launch rename sweep (`brand_migration::project`)
    and the project-open `update_exclude` append or rewrite it with
    `std::fs::write`, which follows a planted symlink, e.g. into `~/.profile`.
    The remote script's `>>` does the same on the host. The content is fixed,
    so the risk is corruption, not code execution. Refuse a non-regular
    `info/exclude` (`symlink_metadata` / `O_NOFOLLOW`). (Gap 13.)
    - **Fixed 2026-10-04 (not live).** `git_guard` gained
      `read_info_exclude`/`edit_info_exclude`/`open_info_file`, built on
      `home_io::HomeFile`: `info` opened `O_DIRECTORY|O_NOFOLLOW` relative to
      the git dir, the file `O_NOFOLLOW|O_NONBLOCK` and checked regular on the
      opened inode, a write landing as an exclusive temporary in the held
      `info` renamed over the name. A linked/non-folder `info` or a
      linked/non-regular/non-UTF-8 `exclude` is refused and left as it is.
      Used by `brand_migration::project` (`update_exclude`,
      `exclude_folder_ignored_under_old_name`, `needs_work`), the worktree
      `exclude_app_dir`, and `markup_rounds`' `info/attributes` check (a link
      or FIFO there now means no undo, and never blocks). Both remote scripts
      test `[ -L ]`/`[ -d ]`/`[ -f ]` on `info` and `exclude` first; the
      rename script's rewrite uses `mktemp` instead of `exclude.tmp$$`.
      `info/` is **not** made read-only in the fence: `git sparse-checkout`
      fails outright and every repack (auto-gc) errors on `info/refs`
      (verified, git 2.53). Windows: path-based `symlink_metadata` checks
      behind the same API, unverified. Tests: linked `exclude`, linked `info`,
      FIFO/folder `exclude` refused with targets unchanged; a plain one
      appended once (local and both remote scripts).
2348. **A revoked phone's held prompts and schedules still fire.** Revoke, a
    narrowed access list or Lock down does not cancel the prompts that phone
    held (`mobile_control/host.rs` hold routes) or the schedules it made
    (`scheduler.rs`). They are typed into agent tabs, headless ones too.
    Cancel or flag them on revoke and narrowing. (Gap 14.)
    - **Fixed 2026-10-04 (not live).** Every rule a phone makes records it:
      `ScheduledAgentPrompt::phone_device` (the paired device id; optional,
      kept across edits, absent = unknown origin and left alone). Stamped
      headless in `headless::{schedule_mutate,prompt_mutate,hold_prompt}` and
      in the window from a new `device_id` on `ScheduleMutate`,
      `PromptMutate`, `HoldPrompt`, `MarkupAnswer` (`MobileBridgeHost` →
      `queuePromptForTab`/`sendCollectedPrompt`). `mobile_control::phone_origin`
      cancels a rule whose phone is unpaired or whose scope no longer reaches
      it (`discovery::ScopeAccess`, extracted from the catalog's own rule):
      after admin revoke/forget-all (sidecar), in the window's `mobile_admin`
      and `set_{project,box}_mobile_access`, at sidecar scheduler start, and
      in `agent_tasks` claim (fire-time backstop for both owners:
      `ClaimOutcome::Cancelled` removes the rule instead of typing it; an
      unreadable access holds it back). Cancelled rules leave the lists; one
      log line per pass. No UI added (revoke has no toast). Tests:
      `phone_origin` (revoke, Lock down, narrowing, claim backstop, old rules
      still fire, unreadable access), `admin` forget-all, `headless` stamping,
      `protocol` field, `MobileSchedulePreface.test.tsx`.
    - **Follow-up 2026-10-05 (not live).** A phone's edit takes a rule over:
      a schedule update, a held-prompt edit (`EditHeldPrompt` now carries
      `device_id`, retried without it for an older window) and a collected
      prompt it creates or edits (new `ProjectAgentPrompt::phone_device`)
      stamp that phone, so revoking it or narrowing its access cancels the
      rule — a desktop or agent rule included. The rule a send makes of a
      collected prompt names the sending phone, else the phone that wrote it,
      whichever surface sends it (`sendCollectedPrompt`, headless
      `prompt_mutate`). A desktop or agent edit names no phone and keeps a
      stamp (`agent_tasks::apply_upsert`, `agent_prompts::apply_upsert`).
      Both owners. Tests: `phone_origin` takeover + revoke, `headless`
      (update, held edit, collected edit then send), `agent_prompts`,
      `admin` retry, `protocol`, `MobileSchedulePreface.test.tsx` (schedule
      update, held edit, prompt edit, desktop send).

2349. **A FIFO in a repo hangs Tabtivity's git calls.** A named pipe at
    `.git/info/exclude` or an in-tree `.gitignore` makes `git status` block
    forever (git 2.53; `timeout 3` exits 124). Found by the #2347 reviewer.
    `commands::git::run_git` has no timeout, so a fenced agent can plant one
    and hang the file-tree / dirty-poll / usage-recap git calls (and any
    window command waiting on them). Put a bounded timeout (kill the whole
    child) on background and window-path git calls, and/or refuse a non-regular
    `info/exclude`, `.gitignore`, `.gitattributes` before running git.
    (Threat model gap 15.)
    - **Fixed 2026-10-04 (not live).** Reproduced (git 2.53): a FIFO
      `info/exclude`, `info/attributes`, top-level or nested `.gitignore` /
      `.gitattributes`, `config`, `HEAD`, `index` or `packed-refs` hangs
      `status`; `.gitattributes` also hangs `diff`; `rev-parse` hangs only on
      `config`/`HEAD`. New `services::git_bounded`: a pre-check `stat`s the
      fixed-name files (top-level `.gitignore`/`.gitattributes`, the git and
      common dir's `info/exclude`, `info/attributes`, `config`, `HEAD`,
      `index`, `packed-refs`, `commondir`) and refuses a FIFO/socket/device
      (logged once per file; a link to `/dev/null` is fine); every run is
      spawned in its own process group and stopped at a ceiling (the subtree
      killed, the child reaped) with a clear error, never an empty "clean"
      output: 2 min for reads and ref verbs, 10 min for index verbs
      (`add`, `commit`, …) and unlisted ones, 1 h for transport/maintenance,
      work-tree writes (`checkout`, `reset`, `merge`, `worktree`, …: an LFS
      smudge may download) and hooks-live calls.
      Wired into `run_git`/`run_git_hooked` (local half), the config
      sanitizer, the push/release lanes' local reads, `git_peer`, the usage
      recap, the file-size breakdown, the phone's git overview and file
      browser (stdin + output cap), `prompt_blame`, `brand_migration`,
      `exec_trust`, worktree repair, the scaffold commit, `git_pull`'s
      viewer merge; `markup_rounds` (already bounded) now reaps the subtree.
      `.git` pointer and `commondir` are read non-blocking, regular files only.
      Fail closed where "no answer" meant "safe": `exec_trust` turns an
      unreadable repo into a subject (asks), `repo_rewrites_urls` counts it
      as a rewrite. Polls stay independent (tokio blocking pool; the dirty
      poll dedups in flight). Left: user-initiated push/fetch/clone keep their
      own handling; a killed write verb can leave `index.lock`.
      Tests: `git_bounded` (6), `commands::git::a_fifo_ignore_file_makes_the_status_polls_fail_fast_not_hang`,
      `exec_trust::an_unreadable_repo_is_a_subject_not_nothing`, the push
      lane's rewrite test.
    - **Review 2026-10-05 (not live).** The switcher's dirty dot now drops an
      errored probe (no entry) instead of writing "clean", and re-runs the old
      two-command spelling only for a backend missing `git_dirty_probe`
      (`stores/gitDirty.ts`, test in `GitDirtyState.test.ts`). Bounded too:
      the provider sniff (`detect_git_providers`) and `git_init`'s Publish
      branch checks. Work-tree writes moved to the 1 h ceiling.
    - **Follow-up 2026-10-05 (not live).** An errored dirty probe is its own
      `"unknown"` state (`stores/gitDirty.ts`), drawn as a hollow grey folder
      (`.pill-folder-icon.git-unknown`) with the hover-card line "Git status
      unavailable" (`pill.gitUnknown`, the card is the pill's tooltip;
      `UntestedTag`), never as clean; the phone gets no dot for it. The
      Files/Git view no longer turns a failed `git_unpushed_commits` into
      `[]`: it keeps the last list and leaves a clean-looking pill to the
      switcher's probe. Tests: `GitDirtyState`, `ProjectHoverCardGitState`,
      `MobileGitDots`, `GitBarRefresh`.

### Threat-model mail analysis follow-ups (2026-10-26)

From the mail-only pass in `docs/threat_model.md` ("Gaps found 2026-10-26 —
mail analysis", gaps 71–73). These are findings from reading the code; none
was reproduced against a live mailbox.

2424. **An imported OpenPGP private key verified itself.** `PgpKeyring::import`
    stored a secret key as Verified together with every user ID in it, so a
    private key mailed by an attacker as "my key" gave positive signature
    chrome to any `From` address it named, and became the preferred key for
    encrypting to that address. (Gap 71.)
    - **Fixed 2026-10-27 (not live, uncommitted).** An imported private key
      starts Known and a re-import keeps the stored flag. Binding refuses a
      key that does not name the account's address, and verifies the key only
      when every address on it is one of the user's accounts. Unverified
      private keys get the fingerprint checkbox. Old keyrings have their
      unbound private keys demoted once (`secret_trust_migrated`).
    - [ ] Refuse a bind unless *every* address on the key is one of the
      user's accounts. A key naming the user's address plus a foreign one can
      still become the signing key and receive encrypt-to-self copies. Also
      run the all-own-addresses rule over keys bound under an older build.
    - [ ] Keys dialog: let a fingerprint tick on a private key be undone, and
      lowercase addresses the way the backend does (ASCII only) when deciding
      whether to show Use for this account.
    - [ ] 🖐️ Import a private key whose user ID is someone else's address:
      it appears unverified with no Use for this account button, and a
      message it signed shows no Verified badge. A private key naming only
      your account's address can be bound, and then reads "your key".
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2425. **The address-book star and Add from Inbox trust an unauthenticated
    `From`.** The message view's ★ fills for any mail whose `From` address
    has a card, and Add from Inbox makes a card for every Inbox sender,
    phishing senders included, under the name they chose. Show the filled star
    only for Personal cards, or only when `Authentication-Results` passes for
    the `From` domain; have harvest skip senders that failed DMARC and junk
    folders. (Gap 72.)
2426. **The Thunderbird address-book import opens a picked SQLite file
    without the viewer's hardening.** `mail_thunderbird::read_book` sets only
    `trusted_schema = OFF` and ignores whether that worked. Use the hardened
    opener from `commands/sqlite.rs` (`SQLITE_DBCONFIG_DEFENSIVE`, a progress
    deadline, length limits), open the picked path without following a link,
    and read a `-wal` only from the Thunderbird profile scan, not from beside
    a picked file. (Gap 73.)

### Threat-model recheck follow-ups (2026-11-12)

From the new-feature review in `docs/threat_model.md` ("Gaps found
2026-11-12", gaps 105–110) and its evidence file
`docs/threat_recheck_2026_11_12_handoff.md`. Read from the code and checked
with synthetic inputs; nothing was run live.

2431. **TensorBoard viewer: hostile tag names and unbounded accumulated
    tags. (Fixed 2026-11-12, uncommitted · 🧪 Untested)** A scalar tag named `__proto__`/`constructor`/`toString` throws in
    `applyRead` and leaves the view loading; distinct tags accumulate across
    reads and files with no total budget. Safe dictionaries, a per-view
    budget with a visible drop count, and a `pollAll` that survives a bad
    fold. (Gaps 105, 106.)
    - [x] 🤖 Automated test
    - [ ] 🖐️ Open an event file with a tag called `__proto__` and one with
      more than 2,000 distinct tags: the charts load, the notice names what
      was left out, the window stays responsive.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2432. **Agent print request: claim before printing. (Fixed 2026-11-12,
    uncommitted · 🧪 Untested)** Approve & print checks
    Pending, lays the PDF out and prints with no claim, so `print_cancel`,
    expiry or the tab closing in between still prints and is recorded as
    withdrawn. A Printing state claimed before the side effect; only the
    winner of two windows dispatches. (Gap 107.)
    - [x] 🤖 Automated test
    - [ ] 🖐️ Approve a request and have the agent cancel it while the
      layout runs: either nothing prints and the card says it is gone, or it
      prints and the agent is told it printed. Cancel the system print
      dialog: the request is pending again.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2433. **Sync hand-over: Load resolved is not bound to the export. (Fixed
    2026-11-12, uncommitted · 🧪 Untested)** It
    returns the newest-by-name `conflicts-*` folder that has the file: an
    older export's result is shown as the current one, and any agent of the
    project can plant a folder that wins from then on. Bind the readback to
    the export id the window made and to the exported texts; offer an older
    result only as older. (Gaps 108, 108b.)
    - [x] 🤖 Automated test
    - [ ] 🖐️ Hand a conflict over twice, the second time before the agent
      answered: Load resolved says none yet (or offers the older result as
      older), never the first answer as the second's.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2434. **Local models only: activation reports success when the cleanup did
    not happen. (Fixed 2026-11-12, uncommitted · 🧪 Untested)** A failed tmux listing reads as "nothing to end", kill
    results are dropped, and nothing checks the sessions are gone. Keep the
    policy, tell "no tmux server" from a failed listing, verify the ends and
    show an incomplete activation. (Gap 109.)
    - [x] 🤖 Automated test
    - [ ] 🖐️ Switch Local models only on with a cloud agent running in a
      detached session: it ends and is listed. With no tmux server at all the
      switch still succeeds without a warning.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2435. **Local models only: an agent that is starting while the switch turns
    on survives. (Fixed 2026-11-12, uncommitted)** The spawn checks the policy before it is registered and
    the switch sweeps once; re-check after registration and end an agent the
    switch now forbids. (Gap 110.)
    - [x] 🤖 Automated test
2436. **Hardening from the 2026-11-12 recheck. (Fixed 2026-11-12,
    uncommitted; the tab-exit revoke in `terminal/mod.rs` still lists the
    tokens by hand)** (H1) cap the body
    `registry_response` reads; (H2) one table of lane-token variable names
    for the pre-push hook scrub, `SpawnTokenGuard` and the tab-exit revoke;
    (H3) create a hand-over export folder exclusively; (H4) bound Muse's
    session listing before sorting.
    - [x] 🤖 Automated test
2438. **Diff viewer: a crafted patch freezes the window.** A quadratic
    `Binary files … differ` regex on uncapped lines (gap 111), and no cap on
    the number of file rows and index entries (gap 112). Linear parse of the
    binary line, a length guard before `parseMeta`, capped or virtualised
    file rows. **Gap 111 fixed 2026-11-17** (linear `binaryFilesPaths`, and
    `unquotePath` no longer quadratic); gap 112 still open.
    - [ ] 🤖 Automated test
2439. **Agent print request: bound the cost of a hostile PDF.** No page
    limit, flate-expansion bound or `copies × sheets` ceiling before Review
    renders and Approve lays out (gap 113). Refuse at the request and before
    layout.
    - [ ] 🤖 Automated test
2440. **Hardening from the 2026-11-12 follow-up reviewers.** (H5)
    `sync_handoff_load_resolved` and `sync_handoff_reveal` require a remote
    project, as the export does; (H6) the Cut-network relay's `/api/show`
    answer leaves out the host's blob path.
    - [ ] 🤖 Automated test
2441. **A pasted `file://` address must not copy a file into an agent's
    inbox.** Paste into the Chat composer or a typed answer takes files only
    from the clipboard's file list or `text/uri-list`, never from plain text
    or HTML; an agent-tab drop refuses paths under the state directory and
    credential directories. (Gap 114.)
    - [ ] 🤖 Automated test
    - [ ] 🖐️ Copy a sentence containing a `file://` address from a browser
      and paste it into an agent's Chat composer: the sentence is pasted as
      text and nothing appears in the tab's inbox. Copy a file in the file
      manager and paste it: it is attached as before.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2437. **Decisions and unread surfaces left by the 2026-11-12 recheck.**
    - [ ] Decide: should a background host TeX build ask before running a
      project's `latexmkrc` on the remote login, as the local build does?
    - [ ] Decide: should the Claude fallback token go to remote hosts by
      default, or only after opting in per host?
    - [ ] Settle what the follow-up reviewers left unresolved (handoff,
      section G): a forwarded remote page's reach to local loopback services,
      Ollama's URL-valued image fields behind the relay, pdf.js memory on a
      flate-bomb page, look-alike dialog text in `readReaderLive`, the Copilot
      language server across activation, the Windows admin pipe, phone
      steering's K/L queue keys.

### Threat-model recheck follow-ups (2026-11-19)

From the review of the week's code (`214933ab5..4cf65018d`) in
`docs/threat_model.md` ("Gaps found 2026-11-19", gaps 115–122) and its
evidence file `docs/threat_recheck_2026_11_19_handoff.md`. Read from the code
with two synthetic checks; nothing was run live and nothing is fixed.

> Screened 2026-11-22: fixed on develop, not live-verified — 2443 (`affddece6`), 2445
> (`2f84f38ad`, `aaaddf71a`, `8b9c945e3`), 2446 (`d7967299a`), 2448 (`d344f742c`),
> 2449 (`855d3c832`); their test boxes are not re-checked here. Open: 2444 (gap 116),
> 2447 (gap 120), 2450, 2451.

2443. **Checkpoint restore must not write or delete through a swapped
    folder.** The restore checks each path, then removes and checks out by
    path; a writer in the folder's fence swaps a subfolder for a link in
    between and the file lands outside the fence (gap 115, medium). Check out
    into a private directory and install through held directory handles, or
    run the store's git in a one-shot fence; the idle gate must not rest on
    the agent's own hook record. Same change: a file the undo snapshot left
    out for its size budget is not overwritten without an undo copy.
    - [ ] 🤖 Automated test
2444. **The Poetry probe needs an approval that covers what Poetry reads.**
    `exec_trust::approved_for` is true for any current approval of the
    folder; none fingerprints `pyproject.toml` or `poetry.toml` (gap 116).
    - [ ] Decide: a trust kind of its own for Poetry, the probe inside the
      project's fence, or no probe when the project names a Poetry plugin.
    - [ ] Settle on a machine with Poetry 2.x: does `poetry env info -p` load
      project plugins?
    - [ ] 🤖 Automated test
2445. **`shell_mask` must cut every host path to its leaf.** Paths after
    `>`, `<`, `@`, `;`, `{`, a glued flag or `file://`, and quoted paths with
    spaces, cross to the phone whole (gap 117). Find a path by content, not
    by what precedes it; add the reviewers' lines to `shell_mask/tests.rs`.
    - [ ] 🤖 Automated test
2446. **Archived tabs on the phone follow the phone's own rules.** The
    restore route starts shells with "No shells on the phone" on and tabs the
    phone could not create (gap 118); the rows send the raw `cmd` and list
    shell and viewer labels with their switches off (gap 119).
    - [ ] Decide: should the phone list and restore agent tabs only?
    - [ ] 🤖 Automated test
2447. **Linked desktops: the framed page's guard and the frame.** The guard
    misses a frame moved by layout or cropped by an ancestor, and one page
    renders outside it (gap 120). Require a full intersection and a stable
    on-screen offset, guard every page, sandbox the frame without top
    navigation, show the origin before the name a framed desktop claims.
    - [ ] Decide: may a linked frame use the microphone under the home
      page's grant?
    - [ ] Settle with a two-page browser test: can an in-frame script see a
      layout-only move of a fully visible frame?
    - [ ] 🤖 Automated test
2448. **A release takes only a full run on `main`.** The release gate
    accepts the newest green push run of the commit on any branch, and
    branch runs may skip an OS's tests or most frontend tests (gap 121).
    Count only `main`'s run, or require a "full run" marker. Same change:
    the release-notes script runs in a job without the signing key.
    - [ ] 🤖 Automated test
2449. **The remote agent folder's home is private and the login's own.**
    `mkdir -p` under the host's umask, no ownership test, its `.local/bin`
    first on `PATH` (gap 122). `umask 077`, then refuse a home that is a
    link, not owned by the login or writable by others.
    - [ ] 🤖 Automated test
2450. **Hardening from the 2026-11-19 recheck** (handoff, "Hardening"):
    (H2) say that the checkpoint store keeps captured files for 14 days and
    offer to forget one; (H3) the `tabtivity-mcp.sh` loopback check matches
    what the PowerShell twin's does; (H4) a hooked user push gets only the
    token of its remote's origin; (H9) hold the staged Windows installer
    with a deny-write handle from the hash to the elevated launch; (H10) the
    sidecar's archive read goes through the sanitizer; (H11)
    `home_io::create_subdir` on Windows; (H12) which lanes a revived MCP
    token reaches off Linux, where the peer check does not run; (H13) a
    child's death signal where `setpriv` is missing.
    - [ ] 🤖 Automated test
2451. **Read what the 2026-11-19 recheck left unread** (handoff, "Coverage
    limits"): the Windows session host and mux internals, the week's macOS
    Seatbelt and Windows shim commits, the Codex-hooks and
    Antigravity-plugins import into the agent layer, the new hook bodies
    (Muse, Antigravity, Copilot, OpenCode), Copilot's server modules, the
    box docs fix (screen H5), the Hugging Face pull path, the new `vt100`
    crate, and the frontend of the week's agent features.
    - [ ] Settle the open questions: the gap-50 owner gate on an Ollama
      restart without systemd; whether the CLI hand-off can name a
      Host-session conversation with no project id; the read-side variant of
      gap 115 during the automatic snapshot.
2452. **LuaTeX writes are not confined on TeX Live older than 2025.** A Build
    sets `openout_any=p` (gap 36, #867), but LuaHBTeX 1.16 (TeX Live 2023,
    Ubuntu 24.04's) applies no kpathsea mode to Lua's `io.open`: a document's
    `\directlua` writes an absolute path or `../` even under `p`. Found by
    CI on 2026-11-20; `a_build_engine_run_confines_luatex_writes` now skips
    on such an engine. Options: refuse LuaLaTeX Builds (or ask) where a probe
    shows `p` is ignored; `--safer` (makes `io.open` read-only, may break
    luaotfload's font cache); or the agent fence around host TeX runs.
    **Your call.** Which TeX Live first honours `p` for `io.open` is
    unverified (confirmed on 2025, not on 2024).
    - [ ] 🤖 Automated test — a Build on an engine that ignores `p` writes
      nothing outside the document and output folders.

### Threat-model recheck follow-ups (2026-11-26)

From the review of the week's code (`4cf65018d..367e24e9a`) and of every
viewer as it stands, in `docs/threat_model.md` ("Gaps found 2026-11-26", gaps
123–155) and its evidence file `docs/threat_recheck_2026_11_26_handoff.md`.
Read from the code with synthetic checks; nothing was run live. 2453–2455
are fixed (2026-11-30). Order: the two high gaps, then by severity.

2453. **Validate every ref a host prints before it reaches local git.**
    Fixed 2026-11-30 (gap 123, high): hex-only shas in `parse_refs`,
    `known_shas` and the bundle excludes. Names are not screened and
    `--end-of-options` is not passed (`docs/threat_model.md` row 123).
    - [x] 🤖 Automated test — a ref line `--output=x y` yields no entry;
      `known_shas` against real git writes and echoes nothing.
2454. **No unfenced TeX build without a click.** Fixed 2026-11-30 (gap 124,
    high), the user's choice: Mark up's automatic rebuild stays, inside the
    project's fence (`compile_tex_fenced`); with no fence it waits for Rebuild.
    - [x] 🤖 Automated test — scope check, and the automatic path never calls
      `compile_tex`.
    - [ ] 🤖 `a_fenced_build_cannot_read_the_users_home` on a box with a
      working bubblewrap and latexmk (it skips inside an agent's sandbox).
    - [ ] 🖐️ Edit a `.tex` of a PDF in Mark up: it rebuilds by itself.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
    - [ ] 🖐️ The same on Windows: nothing builds, the strip says to press
      Rebuild, and Rebuild builds.
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
    - [ ] Decide: pressed Builds inside the fence too, or `openin_any=p` for
      them (refuses `../`; LuaLaTeX cannot run under it).
2455. **Extract archives through held directory handles, with a budget.**
    Fixed 2026-11-30 (gap 125, medium to high; #869's residual).
    - [x] 🤖 Automated test — planted links at a folder, a file and the
      destination; the budget; an entry past its declared size.
    - [ ] The listing is parsed whole before the entry limit is checked.
2456. **Lockstep must not write through links in `.git/`.** The bundle moves
    to the state directory (as `worker_sync` has it); every fetch in a tree
    an agent can write gets `--no-write-fetch-head`, `git_pull.rs` and
    `branch_exchange.rs` included (gap 126, medium).
    - [ ] 🤖 Automated test
2457. **The checkpoint snapshot must not follow a swapped folder.** Stage
    from a handle-held view or inside a one-shot fence; re-check a
    linked-worktree folder at every git call (gap 127, medium).
    - [ ] 🤖 Automated test
2458. **One bounded, regular-file-only reader for every TeX source read.**
    `resolve_tex_root`, `auto_engine`, `scan_tex_includes`,
    `detect_engine_hint`; `synctex_edit` returns only paths inside the
    scope's roots (gap 128, medium).
    Fixed 2026-12-22, not live-verified (`docs/threat_model.md` row 128).
    - [x] 🤖 Automated test — `commands/tex/source/tests.rs`, `synctex.rs`
      `reverse_search_drops_a_source_outside_the_roots`.
2459. **Refuse network paths a `.tex` names before any canonicalize or
    stat.** `magic_root`, the include walk, the engine-hint scan;
    `open_confined` checks roots lexically first (gap 129, medium on
    Windows).
    Mostly done 2026-12-22 (row 129): the names a source gives are refused by
    their spelling. Open: `open_confined` lexically first, and a link inside a
    project that leads to a network path.
    - [ ] 🤖 Automated test
2460. **File-tree operations act through a held parent handle.** Delete,
    rename, move, create and `write_confined`; a link is removed as a link
    (gap 130, medium). Same change for skill Uninstall and overwrite-copy
    (gap 131, medium).
    - [ ] 🤖 Automated test
2461. **The Prettier trust gate must see every shape that loads code.**
    `overrides[].options.plugins`, a `package.yaml` string config, an
    escaped key (gap 132, medium).
    - [ ] Decide: parse properly and walk `overrides`, or run Prettier with
      `--no-config --no-plugin-search` unless approved.
    - [ ] 🤖 Automated test
2462. **`watch_dir` off the main thread, with the bounded reader.** A FIFO at
    the `.git` pointer or `commondir` freezes every window (gap 133, medium).
    Fixed 2026-12-22, not live-verified (`docs/threat_model.md` row 133).
    - [x] 🤖 Automated test — `fs_watch.rs` `a_planted_fifo_never_blocks_the_watch`,
      `an_unwatch_during_the_setup_leaves_no_watcher`.
2463. **Share only the login record of a credentials file.** Claude's file
    also holds MCP OAuth tokens (gap 134, medium); logins are adopted with no
    real account guard and three CLIs' files may carry an endpoint (gap 135).
    - [ ] Check the file layouts on the real CLIs (Claude MCP tokens; Qwen,
      Auggie, Plandex endpoints).
    - [ ] 🤖 Automated test
2464. **An untouched suggestion is not a draft for hands-free.** The phone
    sends the local model's suggestion on any sound (gap 136, medium).
    - [ ] Check the desktop Reader's hands-free for the same shape.
    - [ ] 🤖 Automated test
2465. **Strip control characters from text pasted into a terminal and from
    text the viewers copy.** ESC ends bracketed paste early (gap 137,
    medium).
    - [ ] 🤖 Automated test
2466. **Markdown renderer: a linear heading split, a nesting cap, an error
    boundary around the Chat's answers.** One line hangs the window; deep
    quotes unmount the UI (gap 138, medium).
    Fixed 2026-12-22, not live-verified (`docs/threat_model.md` row 138).
    Open: `inert` on very many tiny elements.
    - [x] 🤖 Automated test — `MarkdownHostile.test.ts`.
2467. **Finish gap 114.** Accept a `file://` reference only with a matching
    `Files` entry; `pty_drop_files` refuses fence-hidden roots and opens with
    no link followed; the SSH copy is removed when the tab ends (gap 139).
    - [ ] 🤖 Automated test
2468. **An entry-only question card needs the CLI's own question hook.**
    Same for steering's raw digit (gap 140).
    - [ ] 🤖 Automated test
2469. **Screen text must not raise the app's controls unchecked.** Keep the
    auto-continue's busy hold; show the host on the sign-in card (gap 141).
    - [ ] 🤖 Automated test
2470. **Local models only: fail closed at creation; no cloud logins in a
    locked project's container home** (gap 142).
    - [ ] 🤖 Automated test
2471. **The backend refuses an empty `relPath` without `relPaths`** (gap 143).
    - [ ] 🤖 Automated test
2472. **Claude OTel receiver: guarded listener, model and key caps, a size
    bound on load** (gap 144).
    - [ ] 🤖 Automated test
2473. **Box tabs seed folder trust only from what the user trusted** (gap
    145).
    - [ ] 🤖 Automated test
2474. **The capped reader everywhere an agent or a project chose the file.**
    `HomeFile::read`, the Codex rollout scan, the trust gate's subjects,
    project search (gap 146).
    - [ ] 🤖 Automated test
2475. **No by-path create through a plantable link.** The seeded marker
    through `home_io`; gate state out of `.git/` or created exclusively (gap
    147).
    - [ ] 🤖 Automated test
2476. **Mail autocomplete drops a completion holding a domain, an address or
    a long digit run that is not in the user's own draft** (gap 148).
    - [ ] 🤖 Automated test
2477. **Strip userinfo from `remote.origin.url` at pairing** (gap 149).
    - [ ] 🤖 Automated test
2478. **Remote scripts must not depend on the login shell's quoting** (gap
    150, fish).
    - [ ] 🤖 Automated test
2479. **No interpreter probe on view** (gap 151; with #2444, gap 116).
    - [ ] 🤖 Automated test
2480. **The SQLite viewer on the hardened opener** (gap 152).
    - [ ] 🤖 Automated test
2481. **Quoted page words go through `strip_invisible`** (gap 153).
    - [ ] 🤖 Automated test
2482. **Ask before loading a deck's fonts** (gap 154).
    - [ ] 🤖 Automated test
2483. **A budget per viewer before the first draw.** pdf.js `maxImageSize`
    and `canvasMaxAreaInBytes`, a page ceiling, capped canvases, GIF frame
    count, TeX highlighter and BibTeX scans linear, the SyncTeX box walk, CSV
    columns (gap 155); the diff viewer's file count (gap 112, #2438) and the
    print ceilings (gap 113, #2439) belong to the same pass.
    - [ ] 🤖 Automated test
2484. **Correct the CodeQL review note for `request_body.rs`.** "Every route
    authenticates before parsing" is wrong as worded: `open_ticket` parses
    before its guard and answers a caller with no session.
    - [ ] 🤖 Automated test
2485. **Hardening from the 2026-11-26 recheck** (handoff, "Hardening
    notes"): never re-apply a raised permission mode from a fence-writable
    record; accept only `localhost` and IP literals in the loopback rule; an
    origin check on the phone's next-prompt route; the share dialog must not
    write "all phones, future ones too" by default; printer names and job ids
    after `--`; `apply_mode` honours the umask; a pixel budget for notebook
    and ODT pictures; Mermaid labels lose `class`, `style` and `data-*`.
    - [ ] 🤖 Automated test
2486. **Read what the 2026-11-26 recheck left unread** (handoff, "Coverage
    limits"), and settle its open questions (handoff, "Open questions").
    First: `agent_transcript.rs` parse bodies, `terminal/**`, the bulk of
    `remote_sync.rs`/`worker_sync.rs`, `printing.rs`'s IPP client,
    `default_apps.rs`/`ide.rs`/`os_open`, the YAML and CSV edit code.

### Threat-model recheck follow-ups (2026-12-03)

From the review of the week's code (`367e24e9a..9c04e4f90`), in
`docs/threat_model.md` ("Gaps found 2026-12-03", gaps 156–161) and its
evidence file `docs/threat_recheck_2026_12_03_handoff.md`. Read from the code
with two synthetic checks; nothing was run live. #2487–#2490 and #2492 were
fixed the same day, not live-verified; #2491 is open. The same
review widened four open items, each noted on its row: #2458 (gap 128: the
fenced automatic rebuild reads the source before its fence), #2467 (gap 139:
a `file://` link dragged onto the file tree, now uploaded to a host), #2469
(gap 141: more limit notices arm the auto-continue; the card's host is done)
and #2483 (gap 155: PDF form widgets).

2487. **A plain-HTTP custom endpoint must not send its key to a stranger.**
    Store a literal address (no `localhost` name, or resolve it once at save
    to the family that answered), and put the forward and the `/models` check
    behind `loopback_owner::check` (the listener is the user's and not inside
    a fence), refusing otherwise; say in Manage CLIs what plain HTTP means
    for the key (gap 156, medium).
    Fixed 2026-12-03: the address is judged and pinned at each use
    (`loopback_owner::pick`) rather than stored at save; off Linux trust is
    by address (`docs/threat_model.md` row 156).
    - [x] 🤖 Automated test — a listener on `[::1]` beside a server on
      `127.0.0.1` receives nothing; a fenced or foreign listener is refused.
2488. **No sudo ticket left on the phone's VPN tab.** `sudo -k` when the
    script ends, and the script as the tab's own program so the tab ends
    with it (gap 157, low).
    Fixed 2026-12-03: `sudo -k` on every way out. The script stays typed into
    the shell, so a failed connect's messages stay on the phone.
    - [x] 🤖 Automated test — the script text resets the ticket on every way
      out.
2489. **A password typed on the phone is not kept or echoed.** A password
    field with no draft save and no "Sent" line while the pane shows a
    password prompt, at least in the tab the VPN sheet opened (gap 158, low).
    Fixed 2026-12-03, in every tab; the prompt is read off the screen
    (`docs/threat_model.md` row 158).
    - [x] 🤖 Automated test — `MobileComposerPassword.test.tsx`.
2490. **Black out drops a kept page's private data whatever the metadata
    switch says.** `Metadata`, `PieceInfo`, `LastModified`, `/Thumb` and
    `/SeparationInfo` off every copied page of a save with marks, then the
    garbage sweep, as the phone does (gap 159, low).
    Fixed 2026-12-03; the same keys on an object inside a kept page are not
    reached.
    - [x] 🤖 Automated test — a kept page's `/PieceInfo` holding the marked
      page's text is not in the copy (`PdfRedact.test.ts`).
2491. **Check a path when its drag leaves the window.** In `start_file_drag`
    and the Windows and macOS drag: no link on any component below the
    project root, a regular file or plain folder only, the checked canonical
    path handed to the OS (gap 160, low).
    - [ ] 🤖 Automated test
2492. **An agent's ref moves must not drive passes on an HPC host.** At most
    one watcher-driven pass per N minutes on a tagged host, or only the
    window's own commit; the status says a pass is waiting. Restores the
    AGENTS.md invariant (gap 161, low).
    Fixed 2026-12-03, the user's choice: at most one ref-move pass per 5
    minutes; the window's own Commit syncs at once.
    - [x] 🤖 Automated test — a burst of ref moves on a tagged spec runs one
      pass.
2493. **Hardening from the 2026-12-03 recheck** (handoff, "Hardening
    notes"): Tabby's Codex catalog prefers its own and the Host home's cache
    and ignores a future file time; the custom-endpoint commands become
    `admin`; a 64 MiB cap for the conversation rewrite of a rename, and the
    backend refuses a rename or move while a box tab works in the folder;
    Move project… refuses a destination inside another project or the state
    directory; the link ask focuses Cancel or arms "Open link" after a
    moment; a one-time marker instead of "missing means on" for the per-phone
    Shells switch; separate credential file names per phone VPN connect and a
    cap on the log read; `isEvalSupported: false` for pdf.js.
    - [ ] 🤖 Automated test
2494. **Read what the 2026-12-03 recheck left unread** (handoff, "Coverage
    limits"), and settle its open questions (handoff, "Open questions":
    whether a box place needs the member's own Mobile consent, the Host
    session on a phone with shells off, who names the fenced TeX build's
    scope). No second pass was made this time. First: `mobile_control/serve.rs`
    and `auth.rs`, `ssh_exec.rs`, the rest of `git_peer.rs`, `PdfFormLayer.tsx`,
    the custom endpoint's frontend.

### Threat-model recheck follow-ups (2026-12-10)

From the review of the week's code (`9c04e4f90..5ed786523`), in
`docs/threat_model.md` ("Gaps found 2026-12-10", gaps 162–173) and its
evidence file `docs/threat_recheck_2026_12_10_handoff.md`. Read from the code
with synthetic checks; nothing was run live; none is fixed. The same review
widened open items, each noted on its row: #2469 (gap 141: Claude's
transcript record arms the auto-continue and wakes stopped tabs), #2483 (gap
155: the formula matcher, #2505 here), gap 79 (#2504 here), gaps 58 and 70
(#2498 here), and the leftovers of the fixed 158 (prompts with a colon inside
them) and 157 (untrapped signals), which are in #2507.

2495. **Judge the socket that was connected, not the table of listeners.**
    Ollama's client, the local-runtime client and the Cut-network relay
    connect first and check the owner afterwards, and the check passes when
    no listener is left: take the stream's local port, find the established
    row whose remote end it is, judge that holder; at the least refuse "no
    listener" after a successful connect and connect to the literal `pick`
    judged (gap 162, medium; re-opens gap 50).
    Fixed 2026-12-11, not live-verified (`docs/threat_model.md` row 162).
    - [x] 🤖 Automated test — `loopback_owner` `a_listener_that_accepts_and_closes_is_refused`, `local_runtime` `a_squatter_on_the_other_family_receives_nothing`.
2496. **A key for every runtime server the app starts.** A random key per
    start for `llama-server`, Lemonade (API and admin) and LM Studio, held
    by the app, sent on its own requests and written into runtime tabs'
    configs; cross-origin requests off where the server has a switch; cache
    and config folders inside the runtime's own folder (gap 163, medium).
    First settle the two open questions on what the keys cover (handoff).
    Fixed 2026-12-11, not live-verified (`docs/threat_model.md` row 163).
    - [x] 🤖 Automated test — `process/tests.rs` (key in the environment, not argv), `http_local` bearer round trip, `launch` `a_runtime_tab_gets_the_key_of_the_runtime_this_run_started`.
    - [ ] 🖐️ Manual test — a request without the key is refused by each
      started runtime.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2497. **The install root is data in every fence.** For a program that
    resolves into the install root, the probe, agent and Tabby fences do not
    follow a link, `#!` line or `pyvenv.cfg` out of the root unless the
    target is on a fixed toolchain list; one helper for all three (gap 164,
    medium).
    Fixed 2026-12-11, not live-verified (`docs/threat_model.md` row 164).
    - [x] 🤖 Automated test — `agent_fence` `an_install_roots_files_pick_no_home_folder_for_any_fence`.
2498. **Offline files must not rest on the lock PIN alone.** Decide first:
    always on, or a choice per project or file. Then either wrap the key
    under the PIN and the platform credential's PRF output (not kept where
    the browser has none) or ask for a longer passphrase; stop storing the
    PIN's length; drop kept files whose project the catalog no longer lists
    at the next online visit; correct the plan's two claims and write the
    help paragraph (gap 165, medium; also gaps 58 and 70).
    Fixed 2026-12-11, not live-verified (`docs/threat_model.md` row 165).
    - [x] 🤖 Automated test — `MobileOfflinePrf.test.ts`, `MobileOfflineFiles.test.ts`, `MobileLocalUnlock.test.tsx`.
2499. **Linear math passes in Markdown.** One forward pass for the
    multi-line `$$` scan and for `dollarMath` (an index scan, not a lazy
    pattern), and a length ceiling on what they read (gap 166, medium; with
    #2466).
    Fixed 2026-12-11, not live-verified (`docs/threat_model.md` row 166).
    - [x] 🤖 Automated test — `MarkdownForwardScan.test.ts`.
2500. **absorb-deps takes only what Dependabot wrote.** Commits authored by
    Dependabot and verified by GitHub; a path list (manifests and
    lockfiles); named checks that must have succeeded, `skipped` not
    counting; `npm ci --ignore-scripts` in the skill; no dev build before
    the gates pass (gap 167, low).
    - [ ] 🤖 Automated test — a PR with a foreign commit, a changed workflow
      or only skipped checks is not a candidate.
2501. **The Host session's PATH without the install tree.** The host PATH
    plus its one CLI by absolute path; or say in AGENTS.md and the row what
    it gets (gap 168, low).
    - [ ] 🤖 Automated test
2502. **Runtime engines through the install fence, or said plainly.**
    Pre-install Lemonade's backend fenced and pinned and start it with
    backend downloads off if it has the switch; pin LM Studio's script or
    record the step as accepted (gap 169, low).
    - [ ] 🤖 Automated test
2503. **A runtime tab's endpoint judged per connection.** Route runtime tabs
    through the lane relay (after #2495), or hold an app-started runtime's
    port while its tabs live (gap 170, low).
    - [ ] 🤖 Automated test
2504. **Mask output as output.** A tool step's detail is masked as one
    string, with value rules for `name: value`, `name = value` and
    `password <word>` and everything after a key-block line hidden; or only
    counts cross (gap 171, low; gap 79).
    - [ ] 🤖 Automated test — the reviewer's five shapes and a key tail come
      out hidden.
2505. **A ceiling for the formula matcher.** A cap on the paragraph a PDF
    Ctrl+click hands to `reverseMath`, and a single pass for its bracket
    skip (gap 172, low; gap 155).
    - [ ] 🤖 Automated test
2506. **Black out drops what a kept page attaches.** `/AF` off kept pages,
    file-attachment and media annotations dropped or asked about, every
    annotation appearance stream treated as a form by `keepNamedResources`,
    the scrubbed keys also off every form and image a kept page reaches
    (gap 173, low).
    - [ ] 🤖 Automated test — the reviewer's three leaking cases
      (`PdfRedact.test.ts`).
2507. **Hardening from the 2026-12-10 recheck** (handoff, "Hardening notes"
    and "Earlier gaps"): validate the session name inside tmux's
    `leave_mode_argv`; the phone's password detector takes prompts with a
    colon inside them (git's HTTPS prompt), and the VPN script traps QUIT
    and the other signals; a size cap on `ollama_http_inner`'s answer and on
    the model queue's waiters; the custom-endpoint commands become `admin`;
    uninstall and the install fence's temp folder act through handles, not
    paths; a floor for a past `resetsAt`; a row limit for OpenCode's parts;
    an id bound into each offline seal and a keyed id; format characters
    out of the resume sheet's rows and the Copy buttons; KaTeX `maxSize`,
    `maxExpand` and `strict` set, inline formulas clipped; a cap and a
    regular-file check for `resolve_app_icon`; the diff parser's time test
    back near 1 s; CodeQL window entries refused for production code and
    for a branch's own alerts.
    - [ ] 🤖 Automated test
2508. **Read what the 2026-12-10 recheck left unread** (handoff, "Coverage
    limits"), and settle its open questions (handoff, "Open questions":
    Lemonade with no admin key, a forged OpenCode panel and "Stop
    subagent", a forged settings-form footer, DOMPurify 3.5.1's defaults).
    No second pass was made. First: the phone's and the desktop's Mark up
    components, `mobile_control/local_models.rs`, the runtime adapters
    (`lmstudio.rs`, `openai_compat.rs`), `src/components/models/*`, and
    #2494's list, which is still unread.

### Threat-model recheck follow-ups (2026-12-17)

From the review of the week's code (`5ed786523..307dbca31`), in
`docs/threat_model.md` ("Gaps found 2026-12-17", gaps 175–183) and its
evidence file `docs/threat_recheck_2026_12_17_handoff.md`. Read from the code
with synthetic checks; nothing was run live and nothing on a Mac; none is
fixed. The same review widened open items, each noted on its row: #2468 (gap
140: gap 177 here, and the keys the app now sends by itself), #2483 (gap 155:
a hovered picture, the TeX completion ranking), gap 174 (#2514 here), and
found 58, 70 and 141 narrower.

2509. **Hide the ssh control folder from every macOS fence.** On a Mac the
    folder is `/tmp/<slug>-ssh-<uid>` and the Seatbelt profiles may write
    the shared `/tmp`: a fenced agent can move a master socket to where it
    may connect. The folder joins the `hidden` list of every Seatbelt
    builder (tabs, one-shots, the probe and install fences); the comment in
    `ssh_exec.rs` that says fenced tabs get their own `/tmp` is corrected
    (gap 175, high on macOS if confirmed; closes most of 176).
    Written 2026-12-22, no Mac has run it (row 175). Before a release the
    macOS CI run must be green: it parses the new `file-link` rule.
    - [x] 🤖 Automated test — `seatbelt_tests.rs`
      `a_tabs_and_a_one_shots_profile_keep_the_ssh_folder_out_of_reach`; on
      macOS `the_ssh_control_folder_cannot_be_read_moved_linked_or_reached`.
    - [ ] 🖐️ Manual test — on a Mac, from an agent tab: `mv` and `ln` of a
      `cm-*` socket out of the folder are refused. Run it before the fix
      too: it settles whether 175 and 176 are real.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2510. **The runtime relay dials a socket it has checked.** The relay takes
    the forward through `tunnel::live_row`, and every dial compares the
    socket's device and inode with the ones recorded when ssh bound it; a
    link or a replaced socket is refused and the forward closed (gap 176,
    medium on macOS).
    Fixed 2026-12-22, not live-verified (`docs/threat_model.md` row 176).
    - [x] 🤖 Automated test — `a_replaced_socket_gets_no_request_and_no_key` (the
      relay and the app's own client).
2511. **A held dialog needs a draft in the box.** The "Send or clear your
    message to answer" footer lifts the input-box rule only when the box
    below shows a draft and the footer sits directly above the box's top
    rule, or only while Claude's hook state says it waits for an answer;
    Ctrl+S is sent only when a draft is shown (gap 177, low; gap 140).
    - [ ] 🤖 Automated test — the reviewer's forged screen
      (`scratch_C/fake_dialog.mjs`) reads as no question, on the phone and
      in the Reader.
2512. **An account pin for Vibe's shared login.** `account_of` for Vibe from
    a stable field of its token file, a home copy of another account
    refused and put back as for Codex. First find out whether the file has
    such a field (gap 178, low).
    - [ ] 🤖 Automated test
2513. **Completion judges the socket it uses.** `connect_judged` with the
    stream handed to the client, or `pinned_dial` again after the queue wait
    and before the fill-in-the-middle retry (gap 179, low; gap 162).
    - [ ] 🤖 Automated test — a listener swapped during the queue wait gets
      no prompt.
2514. **A saved runtime key is not handed to a port nobody was judged on.**
    oMLX: no key for a tab started while nothing listens (`vet_for_tab`), or
    greet again before handing it over (gap 174). Host tabs: the Add dialog
    and the tab say that the key goes to whoever holds the port later;
    decide whether a host tab refuses a runtime with no saved key (gap 180,
    low).
    - [ ] 🤖 Automated test — an oMLX tab started with nobody listening
      carries no key.
2515. **Ticks only for rounds the markup sent.** `add_ticks` keeps what
    `tick_matches` would show and refuses the rest; a cap per ticking tab,
    so one tab cannot push another's ticks out. Decide whether a tab may
    tick a round sent to another tab (gap 181, low).
    - [ ] 🤖 Automated test — 25 calls with invented rounds leave another
      tab's ticks in place.
2516. **Linear transcript scans.** `claude_backgrounded` looks at the first
    match in the last 4 KiB, scans back to the word's start and takes only a
    task id of the fixed shape; `claude_changes` uses hash sets and caps the
    listed paths before the merge (gap 182, low).
    Fixed 2026-12-22, not live-verified (`docs/threat_model.md` row 182).
    - [x] 🤖 Automated test — `agent_transcript/steps/tests.rs`,
      `agent_changes/scan_tests.rs`.
2517. **The dev window names its server by address.** `devUrl` and vite's
    `server.host` on the literal `127.0.0.1`; `guard-single-instance.sh`
    probes both families and refuses any holder; `server.fs.deny` for
    `tmp/` and the project-state folder (gap 183, low, developer only).
    - [ ] 🤖 Automated test — the guard refuses with only `[::1]:1420` held.
2518. **Hardening from the 2026-12-17 recheck** (handoff, "Hardening notes"
    and "Earlier gaps"): a pixel cap for the hovered-picture preview and a
    linear `walkTexUses` (gap 155); the three automatic Enters of
    `submitLanding.ts` stop when any dialog footer is on screen (gap 140);
    owner probes skipped on HPC-tagged hosts; the control folder made
    `0700` on every path; `NO_PROXY` for host tabs; the outbox-to-file
    mapping of a markup pinned in state, the phone's `outbox:` markup
    source behind `project_files`, pending drafts sealed or aged out, a
    shape check for `sent.log.words`; `"\0"` escapes in `diskUsage.ts` and
    `fileViewSnapshots.ts`; a `C:` part refused in `npm_shim_target`; the
    PRF bytes zeroed and a device-bound passkey asked for (gap 165's
    leftovers); a list of test suites CI never retries; the threat model's
    lost-phone row kept in step with what the phone stores.
    - [ ] 🤖 Automated test
2519. **Read what the 2026-12-17 recheck left unread** (handoff, "Coverage
    limits"), and settle its open questions (handoff, "Open questions"):
    first the Mac test of #2509; then whether unsent marks and other tabs'
    rounds should reach every agent tab of a project, Vibe's token fields,
    Lemonade's ordinary key, mirrored transcripts and gap 182, a forged
    Codex footer row. No second pass was made. First: `google_chat.rs`,
    `opencode_store.rs`, `agent_shim.rs`, the presenter and deck
    components, the phone's and the desktop's Mark up components (unread
    for the second week), `src/components/models/*`, `markup_mcp.rs` past
    line 1340, and #2508's list.

### Threat-model recheck follow-ups (2026-12-22)

From the review of the code since the last recheck (`307dbca31..9899bd44a`),
in `docs/threat_model.md` ("Gaps found 2026-12-22", gaps 184–188) and its
evidence file `docs/threat_recheck_2026_12_22_handoff.md`. Read from the code
with synthetic checks by one reader; nothing was run live; none is fixed. The
same review widened gap 29 (#2520 here), gap 155 (#2523 and #2524 here, with
#2483) and gap 182 (#2521 here, with #2516).

2520. **"Show full output" reads within a limit.** `step_output` opens the
    transcript with `home_io::open_regular`, reads back from the end within a
    fixed budget and skips a line over a cap instead of holding it; the copy
    of a remote conversation takes the same path (gap 186, medium).
    Fixed 2026-12-22, not live-verified (`docs/threat_model.md` row 186).
    - [x] 🤖 Automated test — `agent_transcript/steps/tests.rs`.
2521. **Linear Diffs and Gemini reads.** `names_file` looks at the first few
    KiB of the command and finds a word's start once; `claude_command_of` and
    the Gemini message lookups go by an index of ids (gap 187, low). Belongs
    with #2516.
    Fixed 2026-12-22, not live-verified (`docs/threat_model.md` row 187).
    Copilot's diff sections had the same fault and went with it.
    - [x] 🤖 Automated test — `agent_changes/scan_tests.rs`,
      `google_chat/replay_tests.rs`.
2522. **An HTML page on the phone reaches only what was approved.** The policy
    names the approved hosts instead of all of `https:`; the sheet says that a
    page can still open addresses; decide whether pages get an address of
    their own (gap 184, low).
    - [ ] 🤖 Automated test — the served policy holds the approved hosts and
      no bare `https:`.
    - [ ] 🖐️ Manual test — a page opened without network tries to navigate to
      an outside address, in the phone's browser.
2523. **Naming a page's hosts is linear.** `outsideHosts` scans once, or stops
    at a cap and says it could not check the rest (gap 185, low).
    - [ ] 🤖 Automated test — 1 MiB of each hostile shape in under a second.
2524. **Linear deck parsers.** `latexToPlain` patterns that cannot cross the
    next `\item[`, one line index for `framesIn`, a cap on the `alignLines`
    table with matching by order above it (gap 188, low).
    - [ ] 🤖 Automated test — 1 MiB of each hostile shape in under a second;
      10,000 slides on 10,000 pages stays within the cap.
2525. **Hardening from the 2026-12-22 recheck** (handoff, "Hardening notes"):
    `disk_usage_clear_agent_sessions` refuses while a tab of that CLI is open;
    `deck::save` closes the window before its write; the wake count in the
    `TabMessagesHost.tsx` comment and the socket mount in
    `docs/tab_coordination_plan.md` §8 match the code.
    - [ ] 🤖 Automated test
2526. **Read what the 2026-12-22 recheck left unread** (handoff, "Coverage
    limits"), first: `threemf.ts` and the rest of `shared/model3d`, the deck
    components, `ImageAnnotator.tsx`, the Reader's file groups,
    `MobileBridgeHost.tsx`, and #2519's list. One reader, no second pass.

### Full threat reanalysis follow-ups (2026-12-23)

From the full reanalysis of the code as it stands at `cdc8abfad`, in
`docs/threat_model.md` ("Gaps found 2026-12-23", gaps 189–359), with the
evidence in `docs/threat_recheck_2026_12_23_handoff.md` and the 20 reports in
`docs/threat_recheck_2026_12_23_reports/`. Read from the code with synthetic
checks, one reviewer per area; nothing was run live. The eight high gaps
(#2528–#2535) were fixed the same day, not live-verified; the rest is open. Each high
and medium gap has its own item, the low ones are grouped by area. The fix
named in an item is its reviewer's proposal, not a decision. The handoff says
which earlier gaps this review found wider or not holding.

2528. **Gap 189 (high): A nested repo runs its filter program on the host at
    the background `git status`.** In `git_hardened::git_args`, add
    `--ignore-submodules=all` after `status`/`diff` (a `-c
    diff.ignoreSubmodules=all` is overridden by a `.gitmodules` `ignore =
    none`, tested), and always pin `submodule.recurse=false` and
    `fetch.recurseSubmodules=false`. `add` has no such flag: refuse or exclude
    gitlinks whose folder holds a `.git`, or sanitize each before the call.
    Report F12-1, F09-1.
    Fixed 2026-12-23, not live-verified (row 189).
    - [x] 🤖 Automated test — `git_hardened/submodules_tests.rs`
      `no_verb_the_app_runs_enters_a_nested_repository`,
      `a_nested_repository_the_list_missed_stops_the_call`;
      `checkpoints/tests.rs` `a_later_snapshot_does_not_enter_a_nested_repo`
      (unix).
    - [ ] 🖐️ Manual test — in a fenced agent tab of a scratch project, make a
      nested repository with a harmless `filter.x.clean` program (one that
      only touches a marker file), stage it as a gitlink and wait 15 s: before
      the fix the marker appears outside the fence, after it it does not
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2529. **Gap 190 (high): The sanitizer reads `.git` pointers differently from
    git, so it cleans the wrong file.** One shared parser that does what git
    does (prefix at byte 0, strip trailing CR/LF only), used by all four
    places; when a pointer does not resolve to a directory, do not run git.
    Report F12-2.
    Fixed 2026-12-23, not live-verified (row 190).
    - [x] 🤖 Automated test — `git_pointer.rs` tests (parser, every OS);
      `git_hardened/config_strip_tests.rs` (trailing-blank pointer and
      `commondir`, unix).
2530. **Gap 191 (high): Stripping filter keys is best effort: a planted
    `config.lock` leaves them live.** Use the strict variant for every local
    call; if a denylisted key survives, refuse to run git and show the reason
    the way `git_bounded`'s refusals are shown. Report F12-3.
    Fixed 2026-12-23, not live-verified (row 191).
    - [x] 🤖 Automated test — `git_hardened/config_strip_tests.rs` (planted
      `config.lock`, read-only config, unix); `shared_gate_tests.rs` expects
      the refusal outside shared projects too.
2531. **Gap 192 (high): A "partial clone" config makes read-only git start a
    program.** `GIT_NO_LAZY_FETCH=1` in `git_command` for every call that is
    not one of the `exec_trust`-gated exchange verbs (tested: stops it). git
    ignores the variable before 2.44, so also treat `core.sshCommand` and
    `remote.*.uploadpack` as denylisted on reads. Report F12-4.
    Fixed 2026-12-23, not live-verified (row 192).
    - [x] 🤖 Automated test — `git_hardened/lazy_fetch.rs`
      `only_a_fetch_from_a_remote_may_fetch`,
      `a_partial_clone_starts_no_program_for_a_missing_object` (unix).
2532. **Gap 193 (high): Opening a project can write a `.git` pointer into any
    folder outside it, and plain git there then runs the project's program.**
    Before any `worktree repair`, read each `.git/worktrees/*/gitdir` through
    `home_io::read_record` and skip the repair when one names a folder outside
    the project whose `.git` is not already a pointer back to that entry.
    Better, write the two files for the app's own worktrees directly and never
    call the command. Report F14-19.
    Fixed 2026-12-23, not live-verified (row 193).
    - [x] 🤖 Automated test — `worktree_links/tests.rs`; `brand_migration`
      `a_planted_worktree_entry_writes_nothing_outside_the_project` (local and
      the remote script).
2533. **Gap 194 (high): Background lockstep silently overwrites gitignored
    local files.** Add `--no-overwrite-ignore` to the `merge --ff-only` calls
    (`:1962`, `:2285`) and the two `checkout` calls (`:4053`, `:4096`).
    `fix_flags.sh` shows both then refuse and keep the files. The refusal text
    is the one `parse_untracked_overwrite_paths` already reads, except the
    "Updating the following directories would lose untracked files" form,
    which needs a case. Report F14-1, F12-8.
    Fixed 2026-12-23, not live-verified (row 194).
    - [x] 🤖 Automated test — `git_peer/overwrite_guard/tests.rs` (17 tests:
      ignored file, ignored folder, ignore-then-add, replayed checkout, Back
      up and replace).
2534. **Gap 195 (high): A host folder spelled `.GIT` is synced into the
    mirror's real `.git` on macOS.** Compare with `eq_ignore_ascii_case` in
    the walk, in `rel_components_for` (refuse a `.git` or project-dir
    component on every OS, as `services/mail/mail_attach.rs:132` does) and in
    the rsync list; let `real_name_on_disk` run on macOS too. Report F14-2.
    Fixed 2026-12-23, not live-verified (row 195).
    - [x] 🤖 Automated test — `remote/reserved_names.rs` tests;
      `a_host_folder_spelled_like_git_never_reaches_the_mirror`,
      `a_named_path_spelled_like_git_is_refused_both_ways`,
      `rsync_excludes_hold_git_in_any_case`. Decided on Linux by what the sync
      transfers; no case-insensitive disk was used.
    - [ ] 🖐️ Manual test — on a case-insensitive disk, sync a scratch remote
      project whose host copy holds a folder `.GIT` with a file in it: nothing
      may land in the mirror's `.git`
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2535. **Gap 196 (high): macOS: the default tmux server's socket can be moved
    out of `/tmp` and used from inside the fence.** Give `/tmp/tmux-<uid>` and
    the launchd listener folders to `seatbelt_hidden::deny_folders` in
    `sandbox_exec_profile`, so every builder gets them, existing or not. Add
    both to the real-sandbox test beside
    `the_ssh_control_folder_cannot_be_read_moved_linked_or_reached`. A private
    `-L` socket for the desktop, as server mode has, would be a second layer.
    Report F06-1.
    Fixed 2026-12-23, not live-verified (row 196).
    - [x] 🤖 Automated test — `seatbelt_tests.rs` profile-text tests on every
      OS; on macOS
      `the_default_tmux_folder_cannot_be_read_moved_linked_replaced_or_reached`
      and two more, never run. Before a release the macOS CI run must be
      green: it parses the new `regex` rule.
    - [ ] 🖐️ Manual test — on a Mac with a local shell tab open, in a fenced
      agent tab try `mv` and `ln` on the default tmux socket under
      `/private/tmp/tmux-<uid>/` and `tmux -S` on the result: each must be
      refused
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
2536. **Gap 197 (medium): The default allowlist shows git's credential file to
    every fenced agent, installer and probe.** Add `~/.config/git/credentials`
    (and `$XDG_CONFIG_HOME/git/credentials`) to the paths that
    `mask_cargo_credentials` and the Seatbelt `hidden` list cover, in all
    fences. Say in the settings text that `~/.gitconfig` is shown. Report
    F06-2.
    - [ ] 🤖 Automated test
2537. **Gap 198 (medium): Codex's prefetch writes through links an installer
    left in the install root.** Open the tree through `home_io::HomeDir` /
    `HomeFile` (as every write into an agent home does) and unpack by handle,
    or run fetch and unpack inside `install_fence::wrap`. `RunTmp::create`
    (`install_fence.rs:100`) already treats the same root as hostile. Report
    F06-3.
    - [ ] 🤖 Automated test
2538. **Gap 199 (medium): Linux: Unix sockets outside `/run`, `/tmp` and the
    home stay reachable, LXD's and Incus's among them.** Cover the known
    daemon folders with `--tmpfs` where they exist, in the shared base that
    the agent, probe and installer fences use. A sweep of listening path
    sockets (`/proc/net/unix`) at spawn could name the rest. Report F06-4.
    - [ ] 🤖 Automated test
2539. **Gap 200 (medium): macOS: the user's system cache is writable and the
    system user folder readable in every agent fence.** Hide the whole
    per-user folder (`…/0`, `C`, `T`, `X`), allow the private temp dir, and
    point clang's module cache into it. Report F06-11.
    - [ ] 🤖 Automated test
2540. **Gap 201 (medium): macOS: all scopes and unfenced sessions share
    Claude's work folder in `/tmp`.** Set `CLAUDE_CODE_TMPDIR` to the private
    temp dir in both fences, and to a folder under the state directory for the
    Host session; better, the class fix above. Report F06-12.
    - [ ] 🤖 Automated test
2541. **Gap 202 (medium): The agent-home marker empties any file the user can
    write.** Write the marker through `HomeFile::write`. Raise gap 147's
    rating. Report F05-11.
    - [ ] 🤖 Automated test
2542. **Gap 203 (medium): The "fast-forward only" push can be made to rewrite
    a remote branch.** In `lane_git_command`, `push_transport_command` and the
    preflight command also set `GIT_GRAFT_FILE` to `git_hardened::NULL_DEVICE`
    and pass `-c core.commitGraph=false`. Extend the existing test with both
    files. Report F08-1.
    - [ ] 🤖 Automated test
2543. **Gap 204 (medium): Repo-level `http.*` settings can hand the stored git
    token to another machine.** Whenever `GitAuth` attaches a token, refuse if
    the local or worktree scope sets any `http.*` or `remote.*.proxy*` key
    (extend `repo_rewrites_urls`). A generic `-c http.sslVerify=true` is
    **not** enough: a URL-scoped key in the repo beats it (case D). Report
    F12-6, F09-2.
    - [ ] 🤖 Automated test
2544. **Gap 205 (medium): `http.cookieFile` with `http.saveCookies` lets a
    fetch overwrite any file of the user.** The F09-2 refusal, applied to
    every network verb and not only when a token is attached. Listing `http.*`
    in `is_exec_config_key` would at least ask. Report F09-3.
    - [ ] 🤖 Automated test
2545. **Gap 206 (medium): The hook approval does not cover every program a
    commit or fetch can start.** Add both keys to `is_exec_config_key`; pass
    `--no-recurse-submodules` on fetch and pull. Report F12-5, F04-7, F09-4.
    - [ ] 🤖 Automated test
2546. **Gap 207 (medium): git writes its own logs through links an agent
    plants in `.git/`.** Extend `git_bounded::hazard` (it runs before every
    call) to refuse a symlink at `logs`, `logs/HEAD`, `COMMIT_EDITMSG`,
    `FETCH_HEAD`, `MERGE_MSG`, `index` and along `logs/refs/**` for the branch
    involved. `core.logAllRefUpdates=false` does not help: an existing log is
    still appended (tested). The check-then-run window remains; closing it
    needs `.git/logs` pinned in the fence. Report F12-7.
    - [ ] 🤖 Automated test
2547. **Gap 208 (medium): The hosting CLI for GitLab gets the token without a
    pinned host.** Set the host variable to the origin the token belongs to,
    and pass the repo explicitly (`--repo owner/name`) after comparing it with
    the project's recorded one. Report F12-9.
    - [ ] 🤖 Automated test
2548. **Gap 209 (medium): Changing visibility acts on whichever repo the
    agent-writable `.git` names.** Read the remote through the hardened
    builder, pass `OWNER/REPO` and the host explicitly, call `pin_common_dir`,
    and name the repo in the confirm. Report F09-6.
    - [ ] 🤖 Automated test
2549. **Gap 210 (medium): The text of a `.tex` file runs a shell command when
    Build is pressed.** Run a pressed build through `run_in_fence` /
    `agent_fence::one_shot_command` as `compile_tex_fenced` does
    (`tex.rs:1199`, `:1407`). Filtering names in the log is not enough, since
    latexmk has several rules of this kind. Report F04-1.
    - [ ] 🤖 Automated test
2550. **Gap 211 (medium): The trust gate reads "no file" where the tool finds
    one: links through `/proc/self/cwd`.** Use `symlink_metadata`. Any entry
    with a watched name that cannot be read, or whose link does not resolve
    inside the project, becomes a subject through the existing `unread_path`.
    Report F04-2.
    - [ ] 🤖 Automated test
2551. **Gap 212 (medium): A `.tex` file name is taken as a latexmk option or
    as shell text.** The fence from F04-1. Also pass `./<name>` and refuse
    names with shell characters. Report F04-5.
    - [ ] 🤖 Automated test
2552. **Gap 213 (medium): The build's retry runs latexmk again without asking
    the trust gate.** Call `require` inside `run_latexmk`, and treat a
    dangling link as a subject. Report F04-6.
    - [ ] 🤖 Automated test
2553. **Gap 214 (medium): Prettier configs that the app cannot parse count as
    harmless (more shapes for gap 132).** Any parse failure is a subject. Fix
    together with gap 132. Report F04-9.
    - [ ] 🤖 Automated test
2554. **Gap 215 (medium): A devcontainer `image` value is run as shell text on
    the host.** Validate the image against the reference grammar (letters,
    digits, `._-/:@`, not starting with `-`) in `detect_spec_source` and
    `set_project_sandbox_spec`, next to `validate_network`; and quote it with
    `install_shell_quote`. Report F14-3, F04-4.
    - [ ] 🤖 Automated test
2555. **Gap 216 (medium): A project can supply the default agent image used by
    every other project.** Drop the in-project branch and always build the
    embedded `REFERENCE_DOCKERFILE`. Report F14-4, F04-3.
    - [ ] 🤖 Automated test
2556. **Gap 217 (medium): An approved Dockerfile is rebuilt after it changes,
    without asking.** In `ensure_image`, hash the file and refuse with the
    existing confirm outcome when it differs from `spec_source_hash`. Report
    F14-8.
    - [ ] 🤖 Automated test
2557. **Gap 218 (medium): A bundle's project id "." makes the archive hand out
    attacker-written manifests and wipe itself.** `validate_project_id`
    accepts one plain component only (`storage::plain_component(id) == id`,
    and not `.`). `list_archived_projects` skips a record whose id is not its
    folder's name. The import compares ids without case. Report F05-1.
    - [ ] 🤖 Automated test
2558. **Gap 219 (medium): Deleting an archived project wipes the conversations
    and time log of a live project with the same id.** Move the popup's
    registry check into `delete_archived_project_blocking` (delete the folder,
    keep the home and time log when the id is registered). Restore refuses or
    takes a new id. The import treats an archived id as in use. Report F05-2.
    - [ ] 🤖 Automated test
2559. **Gap 220 (medium): Export follows a linked `project.json` and puts the
    file it points to into the bundle.** `storage::read_tree_json` in both
    places. Report F05-3.
    - [ ] 🤖 Automated test
2560. **Gap 221 (medium): "New file" and "New presentation" empty an existing
    file of that name.** `create_new(true)` for `create_file_local`, an
    exclusive open on SFTP. Report F05-4.
    - [ ] 🤖 Automated test
2561. **Gap 222 (medium): "Replace" on a dropped file deletes the old copy
    before the new one exists.** Refuse when the source is the target or below
    it; copy to a temporary sibling, then swap. Report F05-5.
    - [ ] 🤖 Automated test
2562. **Gap 223 (medium): Export and Duplicate project walk the tree by path
    while an agent can swap folders.** Walk through
    `home_io::HomeDir::open_subdir`, as `tree_copy` and `remote_import` do.
    Sibling of open gap 130. Report F05-6.
    - [ ] 🤖 Automated test
2563. **Gap 224 (medium): An agent can crash the whole app by truncating its
    store's `-shm` file.** Never map a file an agent can write. Read a private
    copy of the database and its `-wal`, without `-shm`, as
    `agent_history::snapshot_for_export` already does, under a size cap. This
    also closes F07-2. Setting `PRAGMA locking_mode=EXCLUSIVE` before the
    first read keeps the index in heap memory, but it takes locks the CLI
    would notice. Report F07-1, F07-2.
    - [ ] 🤖 Automated test
2564. **Gap 225 (medium): With no window open, a due prompt is typed into an
    approval dialog.** Read `runner.screen()` just before `deliver`, refuse
    while a dialog is shown, and refuse when the screen cannot be read. For
    CLIs without hooks, require a recognised empty input box. Report F07-3.
    - [ ] 🤖 Automated test
2565. **Gap 226 (medium): The pending-timer check reads an agent's log with no
    size limit.** Read through `take(cap)` with a per-record limit, as
    `agent_transcript/steps.rs::step_output` does, treat an over-cap log as
    "timer pending", and look up `tool_use_id` in the map after parsing.
    Report F07-4.
    - [ ] 🤖 Automated test
2566. **Gap 227 (medium): Any fenced agent, and on a server any account, can
    change or delete the shared Ollama models.** First correct line 772 and
    record the gap. Then: Report F10-1.
    - [ ] 🤖 Automated test
2567. **Gap 228 (medium): "Cut network" still lets a tab send text to
    ollama.com through Ollama's own web search.** In the lane, beside
    `models_named`, handle `tools` on the two routes: drop or refuse every
    entry whose `type` starts with `web_search`, with the same letter-case and
    duplicate-key strictness the model key already has. Dropping is safer than
    refusing if Codex always sends one. Add the case to `local_lane/tests.rs`.
    Report F08-2, F10-5.
    - [ ] 🤖 Automated test
2568. **Gap 229 (medium): Model names reported by Ollama enter OpenCode's
    inline config unchecked.** Filter `loaded_models` through the name check
    used for the requested model. Report F10-4.
    - [ ] 🤖 Automated test
2569. **Gap 230 (medium): "Resolve in terminal" types an unquoted branch name
    into an unfenced local shell.** Quote the ref with `shellQuote(…,
    currentPlatform())` from `src/lib/terminal/pythonRun.ts`, as the other
    typed command lines do. Report F11-1.
    - [ ] 🤖 Automated test
2570. **Gap 231 (medium): On a stock Ubuntu/Debian profile, a CLI typed into a
    shell tab skips the shim and runs unfenced.** Let `shell_path::apply` run
    on Linux too; its own comment says the hook would work there. Correct
    #2364 and add a threat-model row. Report F11-2.
    - [ ] 🤖 Automated test
2571. **Gap 232 (medium): Printed output can grow and stall the replay code
    while it holds the one lock every terminal needs.** Replace `sgr` by the
    current attribute set (or cap it), cap `modes` and `osc` at a few hundred
    entries, and store one index instead of a copied list in `find_cut`.
    Report F11-3.
    - [ ] 🤖 Automated test
2572. **Gap 233 (medium): Dropping a file whose name holds control characters
    runs a command in a shell tab.** Refuse a path with control characters in
    `drop_file`, and put one shared sanitiser in front of every `term.paste`
    (drop ESC and the rest of C0/C1 except tab and newline). That closes gap
    137 too. Report F11-4.
    - [ ] 🤖 Automated test
2573. **Gap 234 (medium): On Windows, text printed in an agent tab can make
    the app contact an attacker's network share.** Refuse network and device
    paths in `osc_cwd` with the existing `is_network_path`, and cap the
    length. Report F11-10.
    - [ ] 🤖 Automated test
2574. **Gap 235 (medium): A jump host is handed the target's password.** -
    Pass the expected prompt to the shim and compare it exactly:
    `<user>@<host>'s password: `, with user and host as `ssh -G` resolves <!-- privacy-check: ok — prompt text or a placeholder in a finding, no credential -->
    them. An anchored match also refuses keyboard-interactive, whose prompts
    OpenSSH prefixes with `(user@host) `. Report F13-1.
    - [ ] 🤖 Automated test
2575. **Gap 236 (medium): A hostile host can abort the whole app with one
    13-byte SFTP answer.** Put a small framing guard between ssh's stdout and
    `Sftp::new` in `sftp.rs:357`. It refuses a packet above a fixed size (for
    example 1 MiB) or shorter than its header, and a name count larger than
    the packet can hold. Or patch the crate the same way and report it
    upstream. Report F13-2.
    - [ ] 🤖 Automated test
2576. **Gap 237 (medium): Pairing and "Use remote" delete local folders their
    pre-checks do not see.** Count a path as colliding when an existing entry
    is a prefix of, or has as prefix, an incoming path. `worker_output_guard`
    already covers both directions. Report F14-5.
    - [ ] 🤖 Automated test
2577. **Gap 238 (medium): A pull overwrites a local edit saved while the host
    copy was downloading.** Pass the judged local stat into the write and
    re-`lstat` just before `persist`; if it moved, skip and leave the file
    orange. Report F14-6.
    - [ ] 🤖 Automated test
2578. **Gap 239 (medium): Background passes take unbounded listings and
    bundles from the host.** An entry cap in `list_dir_raw_on` and a finite
    cap for the pass (the walk already reports "capped"); `read_bounded`-style
    limit on the bundle; reuse `pull_space_refusal` in the background pass.
    Report F14-7, F13-5.
    - [ ] 🤖 Automated test
2579. **Gap 240 (medium): "Download to…" on Windows follows a drive-relative
    name out of the chosen folder.** Apply `windows_name_refusal` in
    `safe_local_name`. Report F14-9.
    - [ ] 🤖 Automated test
2580. **Gap 241 (medium): "Move project…" on a remote project deletes work
    written during a move to another drive.** Take `sync_op::acquire_manual`
    around the move, close the project's local tabs as `renameProjectFolder`
    does, use `rename_dir_no_replace`, and across drives leave the original in
    place as `remote_unpair::keep_out` does. Show errors with `showMessage`.
    Report F14-18.
    - [ ] 🤖 Automated test
2581. **Gap 242 (medium): The browser desktop client's admin session cookie
    goes to every other port on this computer.** Do not let the cookie alone
    authenticate. At login hand the page a second random value (URL fragment →
    `sessionStorage`, which is scoped by port) and require it in the socket's
    subprotocol or first frame, with its hash held in `Session`. The shell
    page may keep using the cookie. A port in the cookie name, as the phone's
    has, only avoids name clashes; the cookie is still sent. Report F15-1.
    - [ ] 🤖 Automated test
2582. **Gap 243 (medium): Upload bodies are held in memory before the sender
    is authenticated.** Authenticate and check the origin before the body,
    either as a `route_layer` on these routes or as a `FromRequestParts`
    extractor placed before `Bytes`. `project_files_upload` already has the
    right order. Report F15-3.
    - [ ] 🤖 Automated test
2583. **Gap 244 (medium): A key the user bound in tmux's root table works from
    the phone and can open an unfenced shell.** Send phone input to the known
    pane (`send-keys -l` / `paste-buffer`) instead of through an attached
    client, or give only the phone's client an empty key table. As a stopgap,
    refuse phone input while the session has any pane other than the original.
    Report F16-5, F06-13.
    - [ ] 🤖 Automated test
2584. **Gap 245 (medium): A mail made of nested `message/rfc822` headers
    aborts the whole app.** A pre-parse byte scan in `parse_bounded`, next to
    `scan_headers`, that refuses more than `MAX_MIME_PARTS` `Content-Type:`
    lines or more than `MAX_MIME_DEPTH` `message/*` headers; route
    `apply_crypto_at` through `parse_bounded`. That scan also closes F18-3.
    Report F18-1.
    - [ ] 🤖 Automated test
2585. **Gap 246 (medium): A 112 KB HTML mail grows to about 24 million nodes
    before any limit applies.** In `bound_raw`, let a close tag lower the
    depth only if an element of that name is open (a count per name). The
    unclosed formatting elements then reach `MAX_NESTING` and the body is cut.
    Report F18-2.
    - [ ] 🤖 Automated test
2586. **Gap 247 (medium): Answering an encrypted mail from the phone sends its
    decrypted text back in clear.** On both paths leave out the quote when
    `crypto.decrypted` is true, and tell the phone the message was encrypted.
    Report F18-6.
    - [ ] 🤖 Automated test
2587. **Gap 248 (medium): A few hundred bytes of calendar data freeze the
    window at every start.** Clamp in one place on each side, at parse **and**
    when `calendar.json` or a shared record is loaded
    (`CalendarData::normalize`): whole numbers, interval at most 1,000,
    reminder lead at most 366 days. Compare the event's dates with the window
    instead of walking its days; use a remainder for months; start old series
    at the window. In Rust use `chrono` in `add_days`. Refuse out-of-range
    numbers in `clean_record`. Report F18-7.
    - [ ] 🤖 Automated test
2588. **Gap 249 (medium): A second copy of the app with its own state folder
    overwrites the only key of the first copy's encrypted mail store.** Name
    the entry after the store (a random id kept in `key.json`, the old name
    still read), and refuse to replace an existing entry without a question.
    Report F09-9.
    - [ ] 🤖 Automated test
2589. **Gap 250 (medium): The shared-project merge review does not show
    everything the merge changes.** Compute the merge first (`git merge-tree
    --write-tree HEAD <commit>`), diff HEAD's tree against the result over
    `AGENT_PATHSPEC` with `--no-renames`, and bind the digest to that tree.
    Then check that the merge commit's tree is the reviewed one before calling
    `mark_reviewed`. Add both shapes to `share/tests.rs`. Report F19-1.
    - [ ] 🤖 Automated test
2590. **Gap 251 (medium): Merging any harmless branch clears a pending review
    the user never saw.** Refuse `merge_in` while `unreviewed(link)` is not
    empty, as `push_in` does. In general never mark HEAD reviewed unless
    everything unreviewed behind it was shown. Report F19-6.
    - [ ] 🤖 Automated test
2591. **Gap 252 (medium): Another account can take a user's agent API proxy
    port while that user's daemon restarts, and answer the user's agents as
    the provider.** Let systemd hold a per-user socket for the proxy across
    restarts, as for the broker; or end the keyed sessions when the daemon
    stops. Until then, record the restart window in row 590. Report F19-7.
    - [ ] 🤖 Automated test
2592. **Gap 253 (medium): A linked agent folder passes the shared-project
    review unseen.** Add the bare folder names to the list, and refuse or list
    any link among agent-facing paths, together with its target. Report
    F12-11.
    - [ ] 🤖 Automated test
2593. **Gap 254 (medium): An imported `.ovpn` can load a library as root and
    send a root-only file's first lines to its server; the recorded residual
    is narrower.** One directive check in `S/openvpn.rs`, called from
    `store_config` and again before every connect (terminal and phone
    included): refuse `plugin`, `pkcs11-providers`, `providers`, `engine`,
    `iproute`, `config`, `cd`, `chroot`, `log*`, `status`, `writepid`, and any
    `auth-user-pass`, `askpass` or proxy login that names a file outside the
    store. Name the refused line to the user. Report F20-1.
    - [ ] 🤖 Automated test
2594. **Gap 255 (medium): A `v*` tag runs the tagged commit's own release
    workflow with the signing environment.** Let the `release` environment
    admit `main` only, and turn the tag route into a start of the workflow on
    `main` with the tag as input. A ruleset on `v*` tags plus a required
    reviewer is the settings-only version. Report F20-2.
    - [ ] 🤖 Automated test
2595. **Gap 256 (medium): An answer can put its own HTML into the Chat, past
    the allowlist.** Wrap the `<pre>` elements as DOM nodes inside
    `copyChildren`, or in the template `linkPathsInHtml` already parses, never
    by a text replace; and have `artifactTargetOf` refuse `<`, `>`, quotes and
    control characters. Report F02-1.
    - [ ] 🤖 Automated test
2596. **Gap 257 (medium): A 200-byte `.jsx`/`.tsx` file hangs the window,
    again at every start.** Decide first whether the element closes (one
    forward pass, no output), or carry a work budget through
    `scanJsx`/`nestedCode` that falls back to `scanPlain`. Report F02-2.
    - [ ] 🤖 Automated test
2597. **Gap 258 (medium): A short formula freezes the window: macro expansion
    in KaTeX has no budget.** Pass a small `maxExpand` (about 50) and
    `maxSize`, refuse macro definitions in document text, and wrap each
    `katex.render` in try/catch. Report F02-3.
    - [ ] 🤖 Automated test
2598. **Gap 259 (medium): Format on a Rust file: rustup reads the toolchain
    file again after the check.** For Rust always set `RUSTUP_TOOLCHAIN`: the
    channel just parsed, or `rustup default`. If a toolchain file exists and
    `rustup` cannot be found, refuse. Report F02-8.
    - [ ] 🤖 Automated test
2599. **Gap 260 (medium): Saving a remark on an owner-locked PDF leaves it
    unreadable.** After each `PDFDocument.load`, refuse when `doc.isEncrypted`
    is true, with the phone's wording. Do it before the write and before a
    print layout. Report F03-1.
    - [ ] 🤖 Automated test
2600. **Gap 261 (medium): A marked PDF can exhaust the app's memory while its
    marked copy is made.** Call `charge_inflated(raw.len())` on the unfiltered
    branch, and refuse in `packed()` when the object number found is not
    `stream`. Report F03-2.
    - [ ] 🤖 Automated test
2601. **Gap 262 (medium): A small 3MF model exhausts the window's memory.**
    Cap objects (10,000, like `OBJ_MAX_OBJECTS`), components and build items,
    and allocate `Grow` on the first push. Report F03-3.
    - [ ] 🤖 Automated test
2602. **Gap 263 (medium): On Windows a live browsed page can frame the app
    itself, with the full command bridge in that frame.** In `window_may_call`
    refuse every app command for a label whose `nav_gate::gate_for` is
    `Gate::Own` (`browser-*` needs none), with a test beside
    `connect.rs:275-282`. That closes it on every platform whatever the engine
    does with frames. Report F01-1.
    - [ ] 🤖 Automated test
2603. **Gap 264 (medium): A tiny agent database makes the app allocate about
    20 GB.** Refuse a store whose queried tables have generated columns
    (`pragma table_xinfo`, `hidden` 2 or 3). Add a total byte budget while
    collecting rows, and lower the per-value limit for each use. The budget is
    needed on its own: rows sharing overflow pages might give similar growth
    without generated columns (plausible, not tested). Report F07-9.
    - [ ] 🤖 Automated test
2604. **Gap 265 (medium): One SQL function call outlives the read deadline.**
    Refuse generated columns, as in F07-9. Where that is not enough, read in a
    child process that can be killed. Report F07-10.
    - [ ] 🤖 Automated test
2605. **Gap 266 (medium): A permission card can leave out the dangerous part
    of the command.** Inside a dialog that is ruled or fenced (`afterRule`,
    `afterFence`) never stop at `sessionRow`. When rows were cut, or the walk
    ended before the dialog's heading, say so on the card and send the user to
    the Terminal view: the unread-question card already has that wording. End
    a cut label with "…", and do not cut a "don't ask again" label at all.
    Report F17-5.
    - [ ] 🤖 Automated test
2606. **Gap 267 (medium): Editing a synced event removes its guests,
    organiser, time zone and attachments on the server.** Keep the raw
    resource text at sync, and on a push change only the edited properties in
    it. Until then, refuse to push (or ask first) when the server copy holds
    properties the app would drop. Report F18-10.
    - [ ] 🤖 Automated test
2607. **Low gaps in webview perimeter: 268, 269, 270, 271.** One fix each, as
    its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/01_renderer_perimeter.md`).
    - [ ] 🤖 Automated test
2608. **Low gaps in text viewers and the Chat: 272, 273, 274.** One fix each,
    as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/02_text_viewers_chat.md`).
    - [ ] 🤖 Automated test
2609. **Low gaps in PDF, print, Mark up, media and data viewers: 275, 276,
    277, 278, 279, 280, 281.** One fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/03_pdf_media_data_viewers.md`).
    - [ ] 🤖 Automated test
2610. **Low gaps in TeX, decks and host-run project code: 282, 283, 284.** One
    fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/04_tex_deck_exec_trust.md`).
    - [ ] 🤖 Automated test
2611. **Low gaps in file commands, storage and project transfer: 285, 286,
    287, 288, 289, 290, 291.** One fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/05_files_storage_transfer.md`).
    - [ ] 🤖 Automated test
2612. **Low gaps in agent fence, homes and installers: 292, 293, 294, 295,
    296, 297.** One fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/06_fence_homes_installers.md`).
    - [ ] 🤖 Automated test
2613. **Low gaps in agent sessions and automation: 298, 299, 300, 301.** One
    fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/07_agent_sessions_automation.md`).
    - [ ] 🤖 Automated test
2614. **Low gaps in MCP lanes and the root console: 302, 303, 304, 305.** One
    fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/08_mcp_lanes_root_console.md`).
    - [ ] 🤖 Automated test
2615. **Low gaps in secrets and the API proxy: 306, 307, 308, 309.** One fix
    each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/09_secrets_api_proxy.md`).
    - [ ] 🤖 Automated test
2616. **Low gaps in local models and runtimes: 310, 311.** One fix each, as
    its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/10_local_models_runtimes.md`).
    - [ ] 🤖 Automated test
2617. **Low gaps in terminals: 312, 313, 314, 315, 316, 317.** One fix each,
    as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/11_terminal_pty_tmux.md`).
    - [ ] 🤖 Automated test
2618. **Low gaps in git: 318.** One fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/12_git.md`).
    - [ ] 🤖 Automated test
2619. **Low gaps in SSH and remote machines: 319, 320, 321.** One fix each, as
    its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/13_ssh_remote.md`).
    - [ ] 🤖 Automated test
2620. **Low gaps in sync, containers and VMs: 322, 323, 324, 325, 326, 327,
    328, 329.** One fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/14_sync_containers_vms.md`).
    - [ ] 🤖 Automated test
2621. **Low gaps in the phone's front door: 330, 331, 332, 333.** One fix
    each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/15_phone_auth_transport.md`).
    - [ ] 🤖 Automated test
2622. **Low gaps in the phone's data surface: 334, 335, 336, 337.** One fix
    each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/16_phone_data_surface.md`).
    - [ ] 🤖 Automated test
2623. **Low gaps in the phone app: 338, 339, 340, 341.** One fix each, as its
    report section proposes
    (`docs/threat_recheck_2026_12_23_reports/17_phone_pwa_client.md`).
    - [ ] 🤖 Automated test
2624. **Low gaps in mail and calendar: 342, 343, 344, 345, 346, 347.** One fix
    each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/18_mail_calendar.md`).
    - [ ] 🤖 Automated test
2625. **Low gaps in the server version: 348, 349, 350, 351, 352.** One fix
    each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/19_server_mode.md`).
    - [ ] 🤖 Automated test
2626. **Low gaps in supply chain, update, VPN and platform: 353, 354, 355,
    356, 357, 358, 359.** One fix each, as its report section proposes
    (`docs/threat_recheck_2026_12_23_reports/20_supply_chain_platform_misc.md`).
    - [ ] 🤖 Automated test

2627. **Read what the 2026-12-23 reanalysis left unread** (handoff, "Coverage
    limits"), first area 04's second pass, which was cut off: `launch_prep.rs`,
    the rest of `sandbox.rs`, `shellScriptRun.ts`, the deck presenter files
    and the table of every host spawn fed by project content. Then a second,
    independent reader for the high gaps, and a Mac for gaps 195 and
    196.

### Agent pull requests and the CI autopilot (2026-12-22)

Plan: `docs/git_lane_pr_plan.md`. Not run live.

2527. **Agents open and comment on pull requests; "Fix CI while I'm away".**
    `pr_create` / `pr_comment` cards, `ci_watch` and its fixed wake, the
    per-project self-expiring switch.
    - [ ] 🖐️ Manual test — with a token holding "Pull requests: Read and
      write", ask a fenced agent for a PR into the default branch: the card
      shows title, head → base, the whole text as plain text, commits and
      files; **Open PR** opens it and **View on GitHub** shows the address and
      asks. A comment on another author's PR waits on a card. Turn **Fix CI
      while I'm away** on (pill menu or git bar), check the chip and its
      expiry, let the agent push a feature branch and `ci_watch` it: no card
      for the push, one fixed notice once the run has finished and the tab is
      idle, the watch row kept afterwards. Turn it off: the watches drop.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS

### Safe for everyone — non-expert users (2026-09-24)

Plan: `docs/safe_for_everyone_plan.md`. Goal: every "⚠️ yours" row in
`docs/threat_model.md` becomes a safe default, something Tabtivity handles, or a
warning the user can't miss, so that a typical engineer or a teacher can use
Tabtivity. None of these is started.

2321. **Can a fenced agent type into host windows?** The fence shares the host
    network namespace; `DISPLAY` is not scrubbed and the abstract X11 socket is
    reachable. With `SI:localuser:$USER` (GNOME's default) a same-uid client
    may connect without a cookie and use XTEST. Audit it under real bubblewrap
    on an X11 session. If it works: scrub `DISPLAY`/`XAUTHORITY` and block the
    abstract socket (`--unshare-net` + loopback proxy to the agent's API hosts,
    reusing the VM proxy allowlist). Splits the "shared network namespace"
    line out of #869. **Your call:** `--unshare-net` in Standard only, or
    everywhere. Scrubbing `DISPLAY` alone doesn't fix it: the agent can
    connect to the abstract socket directly. On a Wayland session the exposure
    is limited to Xwayland clients (the Wayland socket under `/run/user` is
    hidden), so audit on a real X11 session.

2322. **tmux < 3.2 still leaks tokens to other users.** Refuse token-carrying
    tabs on an old tmux (or spawn them without tmux) instead of putting the
    token on world-readable argv. Residual of #864.

2323. **One webview script reaches all 630 commands.** Declare app commands
    in `build.rs` (`tauri_build::Attributes::app_manifest`) and grant them per
    window in named sets (`terminal`, `git-write`, `mail-send`, `fs-write`,
    `update-install`, …): `main` keeps what it uses, `detached-*` only its tab
    kind's sets, `present-*` read-only viewer commands, `browser-*` nothing.
    Pin each window's grants in a test beside `tests/capability_scope.rs`.

2324. **Safety profiles and a Safety panel.** `settings.safety_profile`:
    `standard` (new installs) | `developer` (existing installs, today's
    defaults) | `expert`. Standard: fence required, root console can't read
    projects, schedule MCP off, auto-sync off, VPN import off, phone pairing
    hidden, trust prompts per #2325. A profile sets defaults and visibility
    only; it never overrides an explicit user choice. Safety panel: every
    "⚠️ yours" row as on/off with a one-line risk and a link to its setting.
    **Your call:** offer Standard once to existing installs, or not.

2325. **Trust prompts a non-expert can answer.** `exec_trust` dialogs default
    to "Don't run", say in words what would run, and in Standard run the
    approved program in the project container when one exists. Remembered
    answers are listed in the Safety panel and can be revoked.

2326. **Red badge for unfenced + bypass mode.** When an unfenced tab's CLI has
    a bypass/auto-approve mode (recorded by the session hook), badge the tab.
    Display only — Tabtivity still never picks or changes the mode.

2327. **Agents on Windows run with the user's full rights.** No fence exists
    there (`platform_fenceable()`).
    - ✅ (e) Guard rail for Claude tabs (the user's wish, 2026-12-30: an agent
      had edited another project): `services::scope_guard` refuses tool calls
      that name a path outside the project. No boundary; (c)/(d) stay open.
      🖐️ Manual test: restart a Claude tab, ask it to read a file of another
      project; it reports the refusal. Asked for a file of its own project, it
      reads it.
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
    - [ ] (f) The same for the other CLIs with a hook that can refuse a tool
      call (Cursor, Copilot, OpenCode, …): each needs its payload and its
      refusal checked against the real binary first.
    - ✅ (b) The first local agent spawn is refused until the user accepts
      once — `FenceDecision::PlatformUnaccepted`, `UnfencedPlatformDialog`,
      `agent_fence_platform_accepted`; Settings → Agent fence can withdraw it.
      🖐️ Not run live (no Windows box here): open an agent tab on Windows;
      the prompt shows once, Cancel starts nothing, Accept starts the tab and
      the next tab starts without asking. Linux/macOS never show it.
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
    - ❌ AppContainer, rejected: cuts loopback (every Tabtivity MCP endpoint,
      Ollama, agent OAuth callbacks are `127.0.0.1`; exemption is admin-only),
      blocks Credential Manager and `%TEMP%`. Low-IL/restricted tokens don't
      hide reads. Rationale in `docs/context/agent_authority.md`.
    - (a) Project container (Docker Desktop) stays the opt-in stronger boundary;
      needs `C:\` ↔ container path mapping (the same-absolute-path invariant
      can't hold on Windows) and Docker Desktop's licensing.
    - (c) **Candidate real fence: the Linux fence unchanged inside WSL2.**
      Agent tabs run `wsl.exe -d <distro>` with Tabtivity-owned Linux agent
      installs; `services::agent_fence` wraps them as on Linux. Costs: hide
      `/mnt/*` except the project (else `C:\Users\<you>` is readable), kill
      interop, `C:\`↔`/mnt/c/` path mapping wherever paths cross (tabtivity-send,
      git MCP, mobile control), drvfs speed, no Windows toolchain for the
      agent, one-time `wsl --install` (UAC + reboot). **Go/no-go checks, run
      in the default WSL distro before any code:**
      1. `bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --tmpfs /tmp true; echo $?`
         — must print `0` (unprivileged userns + bwrap work in WSL2).
      2. `bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /run --tmpfs /tmp --unshare-user --unsetenv WSL_INTEROP --unsetenv WSL_DISTRO_NAME bash -c 'cmd.exe /c echo LEAK; powershell.exe -c echo LEAK'`
         — must print no `LEAK` (interop dead inside the fence; if it prints,
         the design is void until interop can be disabled per process, e.g.
         `/proc/sys/fs/binfmt_misc/WSLInterop` is ro-bound to an empty file).
      3. `bwrap --ro-bind / / --tmpfs /mnt/c/Users/$WINUSER --bind /mnt/c/Users/$WINUSER/<project> /mnt/c/Users/$WINUSER/<project> --unshare-user ls /mnt/c/Users/$WINUSER`
         — must list only `<project>`, and a write into it must land on `C:\`.
      4. From WSL: `curl -s http://127.0.0.1:<tabtivity-mcp-port>/mcp/help` —
         reaches Tabtivity only under mirrored networking (`.wslconfig`
         `networkingMode=mirrored`, Win11 22H2+); NAT needs Tabtivity to also
         bind the WSL vEthernet address (token-protected as today).
    - (d) **Candidate native fence: a dedicated low-privilege Windows user.**
      Agent tabs run as a local standard account Tabtivity creates once
      (one UAC prompt). `C:\Users\<you>` is readable only by you, SYSTEM and
      Administrators, so that account cannot read it: the hidden reads
      AppContainer was wanted for, with loopback intact (an ordinary user) and
      native Windows toolchains and paths (no mapping, no reboot). The project
      folder, the scope's agent home and Tabtivity's CLI installs get an
      explicit permission entry for the account. Codex ships this shape as its
      "elevated" Windows sandbox (dedicated sandbox users, permission
      boundaries, firewall rules; its "unelevated" mode only restricts writes,
      which is not enough here): <https://developers.openai.com/codex/windows>.
      Costs: the permission entries are written onto the user's project
      folders (slow on big trees, need an undo on project removal and
      uninstall); what every user can read stays readable (`C:\ProgramData`,
      often a whole second drive); one account does not separate scopes from
      each other (one account per scope, or a per-scope restricted SID on
      top); a CLI installed under the user's profile (`%APPDATA%\npm`) is out
      of reach, only Tabtivity's installs work; the account's password has to
      be kept (DPAPI, never on argv) and the account hidden from the sign-in
      screen; a managed machine may forbid creating local accounts, which
      falls back to (b). Not compiled or run anywhere. **Go/no-go checks, run
      on a Windows machine before any code** (account from an elevated
      prompt: `net user fenceprobe <password> /add`; each check in
      `runas /user:fenceprobe cmd`; afterwards `net user fenceprobe /delete`
      and `icacls <project> /remove fenceprobe /T`):
      1. `dir C:\Users\<you>` and `type C:\Users\<you>\.gitconfig` — both must
         say `Access is denied` (the profile is hidden without any setup).
      2. As you, no elevation: `icacls C:\Users\<you>\<project> /grant "fenceprobe:(OI)(CI)M"`.
         As the probe: `dir` of the project lists it and
         `echo x > C:\Users\<you>\<project>\probe.txt` lands, while check 1
         still fails and `dir C:\Users\<you>\Documents` is denied (the grant
         does not open the parents). As you: `probe.txt` can be edited and
         deleted (the inherited entries keep the agent's files yours).
      3. `curl.exe -s http://127.0.0.1:<tabtivity-mcp-port>/mcp/help` — must
         answer. The other direction too (an agent's sign-in callback): the
         probe runs
         `powershell -c "$l=[Net.Sockets.TcpListener]::new([ipaddress]::Loopback,8765);$l.Start();$l.AcceptTcpClient()"`
         and `curl.exe http://127.0.0.1:8765` from your own prompt must
         connect, with no firewall prompt.
      4. Not a gate, the residual to write down: what `dir D:\`,
         `dir C:\ProgramData` and a `dir` of a project outside the profile
         print. Whatever lists is what this fence does not hide.
      5. With `USERPROFILE` and `HOME` set to a folder granted as in check 2
         and a CLI copied to a granted folder: the CLI starts, reads a
         credential file from that home and finishes one turn.
      6. The terminal, which needs a probe program rather than a command: a
         process running as the account draws in and takes input from a
         ConPTY Tabtivity owns, and `kill` reaps its whole subtree (job
         object). `CreateProcessWithLogonW` is believed to take no
         pseudoconsole attribute list and `CreateProcessAsUser` to need a
         privilege a normal process lacks — confirm both; if so the design
         needs a small relay helper that runs as the account and owns the
         ConPTY (Codex's command runner is one), and that helper is the first
         thing to prototype.
      CI's Windows runner is an administrator, so checks 1–3 can become a
      `CI-Only: windows` test once there is code.
    - (e) **To watch, nothing to build: Windows 11's "agent workspace".**
      Microsoft isolates its own agents the way (d) does: a separate account
      per agent, a separate session, folder access the user grants. It is
      experimental and off by default (Settings → "Experimental agentic
      features"), and as of 2026-11-30 no API was found that lets a
      third-party app run an arbitrary CLI in one. If Microsoft opens it, it
      replaces hand-rolling (d): the OS would own the account, the grants and
      the consent screen. Recheck before starting (d):
      <https://learn.microsoft.com/en-us/windows/security/book/operating-system-agentic-security>.

2328. **Warn about a planted `.git/commondir`.** Tabtivity's own git ignores it
    (#862), but the user's own terminal git follows it. Detect a `commondir`
    inside a main `.git` and offer to remove it.

2329. **Updates: check in the background, sign offline.** The update check runs
    only when the Updates panel opens (`UpdatesPanel.tsx`). Check once a day
    (not when headless connections are off), badge quietly, badge clearly for
    a release marked security. Never install on its own. Move the release
    signing key off GitHub (hardware key or offline step), so a CI compromise
    can't sign. **Your call:** where the key lives, who can sign.

2330. **Warn about an outdated WebKitGTK / GStreamer.** Linux only (WebView2
    updates itself, macOS WebKit comes with the OS). On startup compare
    against a version floor kept in the binary; the warning names the
    package-manager command.

2331. **Hostile-input test suite.** `tests/hostile/`: repos with planted git
    config, hooks, `commondir`, `gitdir:` files, `latexmkrc`,
    `rust-toolchain.toml`, `.prettierrc`; hostile mails, PDFs, ODTs, zip
    bombs, SVGs, notebooks. Each case asserts that opening or viewing it runs
    nothing and writes nothing outside scratch. CI on Linux, Windows, macOS.

2332. **Fuzz the parsers.** `cargo fuzz` targets for mail parsing, iCalendar,
    WebDAV XML, the git-config sanitizer and SFTP name confinement.

2333. **Disclosure policy and an outside audit.** Add `SECURITY.md` (how to
    report, scope, link to the threat model); reproducible release builds; an
    external audit or pentest before telling non-experts Tabtivity is safe.

2336. **`~/.claude/jobs/` and other new entries are writable in every fence.**
    `CLAUDE_UNMOUNTED` (`sandbox.rs`) lists what to hide, so an entry a newer
    Claude Code adds is mounted read-write from the host by default. Seen
    inside a fenced tab (2026-09-25): `jobs/`, `state/`, `cache/`,
    `downloads/`, `plans/`, `statusline-mode/`, `.last-update-result.json`,
    `.last-cleanup` are all host mounts, read-write. `jobs/<id>/state.json`
    carries `respawnFlags`, `cwd`, `providerEnv` and `resumeSessionId`: if a
    host-side Claude (daemon or the user's own terminal) respawns jobs from it,
    a fenced agent can plant one that runs unfenced with its own flags, cwd and
    `ANTHROPIC_BASE_URL`. Not verified; audit what reads `jobs/`. Also readable:
    every session's `jobs/` output and `plans/` across projects. Fix: invert
    to an allowlist (mount only what resume/login need; everything else lands
    in the fence's tmpfs), and do the same for `CODEX_UNMOUNTED`, which has
    the same shape. Stopgap until group S #2335 Phase 1 replaces the host home
    with a per-scope one; drop it if that ships first.

### CI/CD hardening (2026-10-13)

Landed in the workflows (unpushed, no CI run yet): `release.yml`'s job runs
in a `release` environment; Dependabot (`.github/dependabot.yml`, onto
develop, week-long cooldown, Tauri left to the hand update of the third-party
checklist §19); zizmor (blocking) and cargo-deny (`deny.toml`: licenses,
crates.io only) in `security.yml`; `persist-credentials: false` on every
checkout; `npm ci --ignore-scripts`; Windows/macOS runners pinned to
`windows-2025`/`macos-26`; a `timeout-minutes` on every job.

2419. **Repository settings the workflows cannot set.** The first push after
    the change above needs these on GitHub, or the key stays where it was.
    - [ ] Settings → Environments → new `release`: deployment branches and
      tags "Selected" → branch `main`, tag `v*`. Move `RELEASE_SIGNING_KEY`
      into it, then delete the repository secret of that name (a repository
      secret still reaches the job). Required reviewers: optional; with one,
      every automatic release waits for that click.
    - [ ] Settings → Actions → General: workflow permissions "Read
      repository contents"; "Allow GitHub Actions to create and approve pull
      requests" off; fork pull-request workflows need approval for all
      outside contributors.
    - [ ] Settings → Rules → a tag ruleset on `v*` that blocks updates (a
      moved tag), not deletion — `release.yml` deletes a tag whose Release
      failed.
    - [ ] Settings → General → Releases: enable immutable releases, so a
      published Release's assets and tag cannot be swapped afterwards.
    - [ ] Settings → Code security: Dependabot alerts and security updates on.
    - [ ] Watch the first `security` run: zizmor's online audits (impostor
      commits, actions with advisories) need the job's token, so they ran
      offline only before this landed.

2420. **CI/CD follow-ups not done yet.**
    - Build provenance: `actions/attest-build-provenance` in the package
      jobs of main's runs (`id-token: write`, `attestations: write`), so a
      download can be checked with `gh attestation verify`.
    - StepSecurity harden-runner (≥ v2.16.0, egress block mode) on the
      release job only: it needs only the GitHub API, github.com and the
      artifact hosts.
    - A composite action (`.github/actions/setup`) for the checkout / Node /
      Rust / cache / `npm ci` block the jobs repeat eight times;
      `ci-local.sh --check-drift` has to follow it.
    - `rust-cache` `save-if: main` so branch pushes stop evicting main's
      caches; `apt-get -o Acquire::Retries=3`; `retention-days` on the
      package artifacts.
    - Drop `continue-on-error` from the Windows/macOS clippy steps once green.
    - Windows Authenticode (SignPath for open source, or Azure Trusted
      Signing) and Apple notarization for the `.exe` and `.dmg`.

- **Fence network isolation: Landlock TCP-bind restriction (tracked hardening,
  threat-model recheck gap 50, D7).** The agent fence shares the host's network
  namespace, so a fenced agent can bind any loopback port. Step 10 added the
  client-side owner checks (`services::loopback_owner`: Ollama, the API proxy's
  remembered port, the phone sign-in relay); the real fix is to deny
  `bind`/`connect` for fenced processes outside the ports Tabtivity hands them
  (Landlock ABI v4 `LANDLOCK_ACCESS_NET_BIND_TCP`, kernel ≥ 6.7), with the
  checks kept as the fallback on older kernels. `--unshare-net` with a
  forwarder was rejected: it changes every MCP lane and the proxy. Not
  implemented.

- **Local models only projects, phase 1 (DONE ✅ · 🧪 Untested).** Built
  2026-11-08, `docs/local_models_only_plan.md` and
  `docs/context/local_models_only.md`: a project's pill menu → Local models
  only… sets `agent_privacy.local_models_only` on its `projects.json` entry;
  the spawn gate (`services::agent_privacy`) lets only a verified local-model
  launch start there, other fences mask the folder, box roots and the root
  console's read-only list skip it, and the Copilot, drop and root-MCP git
  paths are closed. Cut network is phase 2 (below; Linux).
    - [x] 🤖 Automated test
    - [ ] 🖐️ Manual test — mark a scratch project Local models only; the + menu
      shows only local rows (no OpenCode row, and an OpenCode tab typed into a
      shell tab is refused with a message naming the local agents that can run),
      a cloud tab restored from before is gone; a Pi local tab works; from a Claude tab of another project `ls` of the
      scratch folder is empty; in a box with another project the box tab cannot
      see it and the local tab cannot see the other member; dropping one of its
      files on a cloud tab is refused; turning it off brings the + menu back.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
- **Local models only, Cut network (phase 2, Linux; DONE ✅ · 🧪 Untested).** Built
  2026-11-09, `docs/context/local_models_only.md` ("Cut network"): with the switch on, the
  project's local tabs run in a fence with `--unshare-net` and reach the local Ollama only
  through the app's lane (`services::local_lane`). Never run inside a real namespace.
    - [x] 🤖 Automated test
    - [ ] 🖐️ Manual test — turn Cut network on in the dialog; it offers to restart the
      running local tabs (Later leaves them). Restart a Claude Code, an OpenCode and a
      Codex tab: each starts and answers; `curl https://example.com` and `curl
      127.0.0.1:11434` in the tab fail; `/model` to a `:cloud` model is refused; the cockpit
      tools work and the web tool does not; `tabtivity-send` still reaches the phone. A Pi tab
      is refused naming Pi. The phone's + sheet lists the local rows and shells only.
      Quit the app: `<state>/local-lane/` is empty.
      - [ ] ✅ Works on Linux (X11)
      - [ ] ❌ Doesn't work on Linux (X11)
      - [ ] ✅ Works on Linux (Wayland)
      - [ ] ❌ Doesn't work on Linux (Wayland)
      - [ ] ✅ Works on Windows
      - [ ] ❌ Doesn't work on Windows
      - [ ] ✅ Works on macOS
      - [ ] ❌ Doesn't work on macOS
