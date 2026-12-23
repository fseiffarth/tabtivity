# 12 git — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`, branch `develop`. Read-only review. Nothing was run live; "confirmed" means reproduced at the git level (git 2.53.0) with the argument shape the app builds, or proven by reading the code path end to end. The app itself was not started.

## Coverage

**Files read whole (non-test part)**
`services/git/`: `git_hardened.rs`, `git_bounded.rs`, `git_guard.rs`, `git_credentials.rs`, `github_api.rs`, `git_release.rs`, `git_init.rs`, `git_worktrees.rs`, `git_ci.rs`, `git_hosting.rs`, `git_pr.rs`, `ci_watch.rs`; `services/exec_trust.rs`; `commands/git.rs`, `commands/git/branch_exchange.rs`, `git_pull.rs`, `git_autopilot.rs`, `git_hosting.rs`, `git_publish.rs`, `git_fork.rs`, `git_peer.rs`; `services/mcp/git_push_mcp/{pr,watch}.rs`; `src/lib/{gitHosts,gitLockstep,gitTimeline,gitWorktree,ciAutopilot,gitProposalLabel}.ts`; `src/components/agents/GitPushMcp.tsx` (lines cut at 260 characters).

**Read in part**
- `services/mcp/git_push_mcp.rs`: 1–1760 and 1810–2103 (the tool-description strings between were skipped).
- `services/git/git_peer.rs` (5,088 lines): the runner, parsers, probe, transfer and apply, retry, stash, audit, force moves, pairing, reconcile, checkout and resolve. The rest was read in the second pass.
- `services/checkpoints/snapshot.rs` 255–320, `services/mobile_control/{chat_uncommitted,git_overview}.rs` (the git calls), `src-gateway/src/hub.rs` (the git builder), `services/skills.rs` (the pull), `ProjectFilesView.tsx` 600–700, `GitPullPanel.tsx` 110–160.
- `docs/threat_model.md`: 150–156, 518–604, the gap rows listed below.

**Not read (why)**: the `*tests.rs` files, except the spawn scan and its allowlist; the hub protocol (other reviewers' area). `glab` is not installed on this machine, so claims about its behaviour stay plausible.

**Synthetic checks** (own `HOME`, no outside network; scripts in `work/12/`)
- `bypass.sh`, `bypass2.sh`: the hardened argument shape and a shell copy of the sanitizer against hostile repos.
- `trustkeys.sh`: config keys the hook approval does not fingerprint.
- `links.sh`, `links2.sh`: git's own writes through links planted in `.git/`.
- `ignored.sh`: a fast-forward over an ignored local file.
- `noignore.sh`: the fix proposed for F12-8.
- `tls.sh` + `fakehost.py`: loopback TLS server, made-up token.
- `checkpoint.sh`: a nested repo under the checkpoint store's git environment.
- `mv_guard.sh`: could not run (no user namespaces in this sandbox); proves nothing.

## New findings

### F12-1 A nested repo runs its filter program on the host at the background `git status` — high — tier 0 after an agent ran (tier 2 for a received folder) — confirmed at git level — Linux, macOS, Windows

- **Attacker:** a hijacked fenced agent in an ordinary project, or whoever sent a project folder that contains `.git` directories (an archive, a shared drive; a plain clone cannot carry this).
- **Path:** the agent makes a second repo inside the project (`inner/`), puts `filter.x.clean = <program>` in `inner/.git/config` and `* filter=x` in `inner/.gitattributes`, commits there, and stages `inner` in the outer index (a gitlink). The next poll runs `status --porcelain --branch` (`commands/git.rs:152`, `git_dirty_probe` `:278`, every 12 s) or the file tree's status (`:574`–`:590`). git recurses into the nested repo with a child `git status`, which reads the nested config and runs the program on the host.
- **Why defences miss it:** `sanitize_repo_git_config` (`git_hardened.rs:398`) strips only the config files of the repo found from the working directory. `git_guard::guard_paths` (`git_guard.rs:60`) binds the roots', the start folder's and the app worktrees' `.git`, never a nested one. `core.fsmonitor=false` and hooks-off do reach the child, filter keys cannot be pinned by a fixed `-c`. No local status caller passes `--ignore-submodules` except `git_peer.rs:3827` and the checkpoint restore.
- **Same class:** also ran for `diff`, `diff --numstat HEAD` and `add -A`; `checkout` with `submodule.recurse=true` ran a nested smudge filter; `fetch` recursed because of a tracked `.gitmodules` alone and ran the nested repo's `core.sshCommand` (see F12-5). Further local status callers: `git_peer.rs:1626`, `:4330`, `root_mcp.rs` (around 3926), `agent_cli_handoff.rs:648`, `mobile_control/git_overview.rs:452`, `mobile_control/chat_uncommitted.rs`.
- **Impact:** code outside the fence as the user, with no click after the agent's turn.
- **Not affected:** the checkpoint store's `add -A` (attributes come from the empty tree; `checkpoint.sh`).
- **Smallest fix:** in `git_hardened::git_args`, add `--ignore-submodules=all` after `status`/`diff` (a `-c diff.ignoreSubmodules=all` is overridden by a `.gitmodules` `ignore = none`, tested), and always pin `submodule.recurse=false` and `fetch.recurseSubmodules=false`. `add` has no such flag: refuse or exclude gitlinks whose folder holds a `.git`, or sanitize each before the call. Pinning the nested `.git` in `git_guard` is not enough, since the agent can make one after spawn.

### F12-2 The sanitizer reads `.git` pointers differently from git, so it cleans the wrong file — high — tier 2 — confirmed at git level — all

- **Attacker:** whoever supplied a project folder with a `.git` in it; or an agent that made the repo (project without git at spawn, or a nested repo the side panel re-roots to).
- **Path:** `.git` is a file `gitdir: .real ` with a trailing blank, and the directory is really named `.real `. `discover_git_dir` trims the target (`git_hardened.rs:455`–`469`) and looks in `.real/`, which is absent. git strips only the line end and uses `.real `. Filter keys survive and the first `git status` runs them. The same holds for a `commondir` with a trailing blank (`:433`). `lines().find_map(..)` also accepts a `gitdir:` on any line, git only at the start of the file.
- **Why defences miss it:** a config file that is not there is treated as nothing to clean. The same parsing is copied into `git_bounded::locate` (`git_bounded.rs:197`) and `hazard` (`:217`), and into `git_guard::pointer_target` (`git_guard.rs:142`), so the FIFO check and the fence guard are fooled alike.
- **Impact:** code on the host when the folder is opened.
- **Smallest fix:** one shared parser that does what git does (prefix at byte 0, strip trailing CR/LF only), used by all four places; when a pointer does not resolve to a directory, do not run git.

### F12-3 Stripping filter keys is best effort: a planted `config.lock` leaves them live — high — tier 2 — confirmed at git level — all

- **Path:** the folder ships `.git/config` with a filter driver and an empty `.git/config.lock`. `git config --unset-all` fails on the lock; `sanitize_git_config_file` drops the error (`git_hardened.rs:631`–`633`) and returns early for a non-UTF-8 path (`:597`); git then runs with the keys in place. A read-only `.git/` does the same. A program toggling the file between the strip and the run would win as well (not run).
- **Why defences miss it:** the module documents it as best effort (`:385`–`392`). `sanitize_repo_git_config_strict` and `surviving_denylisted_key`, which fail closed, are used only for hub-shared projects.
- **Impact:** as F12-2.
- **Smallest fix:** use the strict variant for every local call; if a denylisted key survives, refuse to run git and show the reason the way `git_bounded`'s refusals are shown.

### F12-4 A "partial clone" config makes read-only git start a program — high — tier 2 — confirmed at git level — all

- **Path:** the received repo sets `extensions.partialClone`, `remote.origin.promisor=true`, `core.sshCommand=<program>` (or `remote.origin.uploadpack` with a local URL) and lacks one object of HEAD. A plain `git status` lazily fetches it and runs the program.
- **Why defences miss it:** `CONFIG_DENYLIST` (`git_hardened.rs:287`–`316`) holds only filter, diff and include keys; the program keys are listed in `SHARED_PROGRAM_KEYS` (`:328`) for shared projects only. `GIT_NO_LAZY_FETCH=1` is set only in the checkpoint builder (`:795`) and `markup_rounds.rs`.
- **Impact:** as F12-2; also hidden network traffic from background status.
- **Smallest fix:** `GIT_NO_LAZY_FETCH=1` in `git_command` for every call that is not one of the `exec_trust`-gated exchange verbs (tested: stops it). git ignores the variable before 2.44, so also treat `core.sshCommand` and `remote.*.uploadpack` as denylisted on reads.

### F12-5 The hook approval does not cover every program a commit or fetch can start — medium — tier 4 — confirmed at git level — all

- **Path:** `is_exec_config_key` (`exec_trust.rs:324`) lacks `gpg.ssh.defaultKeyCommand` (ran on commit with ssh signing configured) and `core.alternateRefsCommand` (ran on fetch with alternates). A fetch also recurses into nested repos when only the tracked `.gitmodules` asks for it, and runs the nested `core.sshCommand`. No approval is asked and an existing one is not invalidated.
- **Reach:** Commit (`commands/git.rs:483`), Fetch (`git_pull.rs:339`), Push (`git.rs:1206`), Exchange (`:1211`). In a guarded project the main config is read-only to the agent, so there only the nested-repo form works; the others need a received folder or a nested root. The fetch child's environment also holds the git tokens.
- **Smallest fix:** add both keys to `is_exec_config_key`; pass `--no-recurse-submodules` on fetch and pull.

### F12-6 Repo-level `http.*` settings can hand the stored git token to another machine — medium — tier 3 (the agent's `git_push`, no click) or 4 (Fetch, Push) — confirmed with a loopback server and a made-up token — all

- **Path:** the repo keeps the right-looking `origin` URL, but its config sets `http.sslVerify=false` (or the URL-scoped form) with `http.proxy` or `http.curloptResolve`. `fetch_local`, `push_local`, `ls_remote_raw_within` (`git_push_mcp.rs:648`) and `push_transport_command` (`git_hardened.rs:993`) attach the token for that origin; git sends it to whatever answers. `tls.sh` cases B, D and F logged the token for `ls-remote` and `push`; with certificate checks on (A, C) it was not sent.
- **Who can plant it:** a received folder, or an agent that made the repo where none existed at spawn. Corrected in the second pass: a nested repo's Fetch and Push carry no app token.
- **Why defences miss it:** `repo_rewrites_urls` (`git_push_mcp.rs:580`) and the approval fingerprint look at `url.*.insteadOf` only; nothing pins `http.*`, and the URL shown to the user is the genuine one.
- **Impact:** theft of the hosting token.
- **Smallest fix:** whenever `GitAuth` attaches a token, refuse if the local or worktree scope sets any `http.*` or `remote.*.proxy*` key (extend `repo_rewrites_urls`). A generic `-c http.sslVerify=true` is **not** enough: a URL-scoped key in the repo beats it (case D).

### F12-7 git writes its own logs through links an agent plants in `.git/` — medium — tier 4 (branch switch; Commit only overwrites); tier 0 when lockstep follows the host's switch — confirmed at git level — Linux, macOS

- **Attacker:** a hijacked fenced agent. This is wider than gap 126, which covers the lockstep bundle and `FETCH_HEAD` only.
- **Path:** `.git/` stays writable, so the agent replaces `.git/logs/HEAD` with a link to, say, the user's shell start-up file, and leaves HEAD on a branch named `a;touch${IFS}pwn;b`. The user switches back to `main` (`commands/git.rs:1821`). git appends `checkout: moving from a;touch${IFS}pwn;b to main` to the linked file; sourcing that file ran the embedded command (`links2.sh`). `.git/COMMIT_EDITMSG` as a link is truncated and overwritten with the commit message on every commit, `.git/FETCH_HEAD` on every fetch, and a linked `.git/index` is rewritten by `add`.
- **Background form:** lockstep's `merge --ff-only`, `reset --hard` and `checkout` append to `logs/HEAD` too (`git_peer.rs:1962`, `:2864`, `:4096`).
- **Why defences miss it:** `git_bounded::hazard` checks a few files for FIFOs and devices, not for links; `git_guard` covers control files and, by handle, `info/`.
- **Impact:** code outside the fence at the next shell, or loss of any file the user can write.
- **Smallest fix:** extend `git_bounded::hazard` (it runs before every call) to refuse a symlink at `logs`, `logs/HEAD`, `COMMIT_EDITMSG`, `FETCH_HEAD`, `MERGE_MSG`, `index` and along `logs/refs/**` for the branch involved. `core.logAllRefUpdates=false` does not help: an existing log is still appended (tested). The check-then-run window remains; closing it needs `.git/logs` pinned in the fence.

### F12-8 A background fast-forward overwrites an ignored local file, and nothing records it — medium — tier 0 (lockstep on) — confirmed at git level — all

- **Attacker:** whoever can commit on the remote host's copy; also plain accident.
- **Path:** the mirror holds an untracked file its `.gitignore` names (a local settings or results file). The host commits a file at that path. Lockstep runs `merge --ff-only` (`git_peer.rs:1962`, `:2285`) or, following the host's branch switch, `checkout` (`:4096`). git treats ignored files as expendable and replaces the content without a word (`ignored.sh`, both verbs).
- **Why defences miss it:** the collision handling starts from git's "untracked files would be overwritten" refusal, which never comes for ignored files. The audit afterwards lists only deletions (`--diff-filter=D`, `:2797`). The forced path is safe: `reset_collisions` lists ignored files as well.
- **Impact:** silent loss of a file that was never committed; breaks "destructive background git moves record through `local_loss`".
- **Smallest fix:** `--no-overwrite-ignore` on both verbs (the existing refusal, "Back up and replace" and `local_loss` paths then apply; `stash_untracked_blockers` must drop `--exclude-standard`), or run `reset_collisions` before the move. With git 2.53.0 the flag makes both verbs refuse and keep the file (`noignore.sh`); older versions were not tried.

### F12-9 The hosting CLI for GitLab gets the token without a pinned host — medium — tier 4 — plausible — all

- **Path:** `local_publish` and `local_set_visibility` (`git_publish.rs:743`, `:840`) set the token variable but no host variable, and run in the project folder, where that CLI takes its host from the remote or from a config file under `.git/`. A repo-supplied host would receive the token on Publish or a visibility change.
- **Second route, read from source:** when no token is stored for the provider's public service, `cli_token` (`git_hosting.rs:281`) falls back to the first listed host of that provider. A self-hosted server's token is then given to a CLI that was not told which host it belongs to.
- **Basis:** where the CLI sends it is from knowledge of the tool; it is not installed here.
- **Related, low:** the visibility change acts on whatever repo the folder's `origin` names, without the approval gate `local_publish` has.
- **Smallest fix:** set the host variable to the origin the token belongs to, and pass the repo explicitly (`--repo owner/name`) after comparing it with the project's recorded one.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 2 | Fixed | Holds for hooks and a planted `commondir`; its claim is too wide | Hooks off on every call but three gated uses (`git.rs:1217`, `git_publish.rs:860`, `exec_trust.rs:455`/`:498`). Pin skipped when `.git` is a link to a directory: with an empty nearer `.git`, the parent's config ran (`bypass.sh` 4). |
| 10 | Fixed | Fixed (code read) | `transport` pushes `<sha>:refs/heads/<b>`; `decide_push` re-checks the head. |
| 13 | Fixed | Fixed for `info/` | Handle helpers in `git_guard.rs`. The sibling files are F12-7. |
| 15, 61 | Fixed | Fixed, but bypassed by the pointer mismatch | `hazard` uses the same parser as F12-2. |
| 19 | Fixed | Fixed (code read) | `git_entry_identity`, `repo_changed`, `ci_target`. |
| 64 | Fixed | Fixed (code read) | `commands/sync.rs:2297`. |
| 89 | Fixed | Fixed (code read) | `settle_pushed_elsewhere` asks the card's stored URL. |
| 102 | Fixed | Fixed (code read) | `clean_line` on subjects, statuses and paths. |
| 103 | Fixed | Fixed (code read) | `workflow_names_branch`; past either cap it answers "card". |
| 104 | Fixed | Fixed (code read) | `update_from` claims under the project lock. |
| 123 | Fixed | Fixed (code read) | `is_hex_sha` in `parse_refs`, `known_shas`, `bundle_create_args`; `--` before the propagated URL. |
| 126 | Medium, open | **Open, wider** | `download_file_streaming_on` still uses `File::create` (`sftp.rs:962`); `FETCH_HEAD` link still followed (`links.sh`); see F12-7. |
| 149 | Low, open | Open | `git_peer.rs`, end of `init_pairing`: URL copied verbatim. |
| 97, 112, 115, 116, 121, 127, 150, 161, 167, 168 | — | Re-verified | See "Second pass", gap statuses. |

## Threat-model rows that are stale, false or missing

- **Background git row (line 595), ✅:** "strips `filter.*`/`diff.*` drivers … before each local call" is false for nested repos (F12-1), odd pointers (F12-2), a locked config (F12-3); program keys on lazy fetch are not mentioned (F12-4). Should be ⚠️.
- **"`.git` is a file" row (596), ✅:** "finds the git dir the way git's discovery does" is false (F12-2).
- **Lockstep row (597):** "Destructive moves recorded by `services::local_loss`" is false for ignored files (F12-8). Its link sentence names only the bundle and `FETCH_HEAD`.
- **`git_guard.rs` 21–32:** says the app's own git "is not steered by" a repo an agent makes with `git init`. F12-1 to F12-4 each contradict it.
- **Missing rows:** submodule recursion, lazy fetch, repo-level `http.*` with the stored token, git's own link-following writes.

## Invariants checked

- **"Local git verbs never run bare": holds as written.** Every local spawn by literal name goes through the builder or the reasoned list `BARE_GIT_ALLOWED` (`commands/git/tests.rs:2243`, eleven entries, all looked at). Outside it: the gateway's hub git (`hub.rs:618`: cleared environment, no global or system config, hooks and fsmonitor off, own bare repos), and the hosting CLIs, whose internal `git push` is bare but behind the approval gate with the common dir pinned (`git_publish.rs:820`). The scan matches the literal program name only, so git started by another tool is invisible to it.
- **Background callers use the hookless form:** yes, wherever checked. "Hardened" is hooks-off too; only "hooked" is live.
- **Argument injection:** none found. Refs pass `check_rev` or `validate_branch`, shas are hex, URLs follow `--`, `ext::` is off, pathspecs are `:(literal)`, listings that feed actions use `-z`.
- **Destructive background moves:** `reset --hard`, tag moves and pairing back up refs first and refuse on dirty or differing files; `clean` acts only on proven copies; the stash path records. The holes are F12-8 and F12-10 (a click).
- **Token scope:** one helper per origin, userinfo cannot pose as the host, redirects off in the REST client, token never in arguments. Hole: F12-6.
- **CI and pull-request text:** capped, invisible characters stripped, labelled as data; the CI wake prompt is one constant. Card fields render as text nodes.
- **Clone of a hostile repo:** a plain clone cannot carry `.git/config` or live hooks; no submodule or LFS step runs before a decision was found.

## Hardening notes (not vulnerabilities)

- `github_api` reads the whole answer without a cap; only the fixed API host is asked.
- `services/server/share.rs:227` runs git with a plain `.output()`, without `git_bounded`'s time limit or FIFO check.
- A nested repo with a missing object makes the checkpoint `add -A` fail outright (`checkpoint.sh`, last case); `snapshot.rs:287` then returns an error. An agent can switch off its own undo this way; treat it like "does not have a commit" and mark the snapshot partial.
- `changed_tracked_paths` and `deleted_between` parse quoted, newline-separated output; a file name with special characters is recorded or re-stamped under the wrong name. Use `-z`.
- `services/skills.rs:197` pulls bare with no time limit; the clone lives in the state dir, so the exposure is availability only.

## Second pass

Read since the first pass: `git_peer.rs` 2346–2660 and 4308–5088 (watch loop included), `GitPullRequestParts.tsx`, `CiWatchRows.tsx`, the git parts of `services/server/share.rs`, `checkpoints/{restore,install,snapshot}.rs` (not every line of `install.rs`), the fence and container guard code. Nothing was run live.

### What changed

| Finding | Change |
|---|---|
| F12-1 | Stands. Reach is narrower than written: the nested repo must be a **gitlink in the outer index**; an untracked nested repo is not entered. Better fix found. |
| F12-2, F12-3, F12-4 | Stand, tier 2. For a fenced agent in a project whose `.git` existed at spawn they are **not** reachable through the main repo. F12-4 on `status` needs a missing tree; a missing blob only triggers on `diff`. |
| F12-6 | **Corrected both ways.** Wrong before: a nested repo's Fetch or Push gets *no* app token. Missed before: the agent's own `git_push` call sends the token **before any card**, so this is tier 3, no click. |
| F12-7 | **Downgraded in part.** Only branch switches carry agent-chosen text into the linked file. Commit, fast-forward and reset append or overwrite, but did not run anything. |
| F12-10, F12-11 | New. |

### The exact call

Built from `git_args`, `git_command` (`git_hardened.rs:199`) and `git_command_in` (`:823`), printed by `work/12/exact.py`:

```
git -c core.fsmonitor=false -c protocol.ext.allow=never -c safe.bareRepository=explicit
    -c color.ui=never -c color.diff=never -c color.status=never -c color.branch=never -c color.grep=never
    -c diff.noprefix=false -c diff.mnemonicPrefix=false -c diff.relative=false -c log.showSignature=false
    -c core.hooksPath=            (absent for the hooked runner)
    <the caller's own leading -c pairs> <verb> [--no-ext-diff --no-textconv after diff|log|show|blame] <rest>
```

- **Environment:** the app's own, plus `PATH` (the app's effective path), `GIT_OPTIONAL_LOCKS=0`, and `GIT_COMMON_DIR=<abs .git>` only when `.git` is a real directory. Lockstep's local arm adds `LC_ALL=C` and drops `LANGUAGE`. Working directory is the project folder, stdin is null.
- **Before it:** the sanitizer, then `git_bounded::hazard`.
- **Not set:** `GIT_NO_LAZY_FETCH`, any submodule flag, any `http.*` pin.
- `hookless_git_command_in` is the same function as `hardened_git_command_in`.

**How the first-pass scripts differed:** they passed 5 of the 13 `-c` pairs (eight output pins missing), set `GIT_CONFIG_NOSYSTEM`, `GIT_CEILING_DIRECTORIES` and identity variables, hard-coded the sanitizer's paths, skipped the `hazard` check, and left out `--branch`.

**Rerun:** `exact.py` ports the builder, the sanitizer and the fixed-name part of `hazard`, and passes exactly the list above. Every F12-1 to F12-4 result repeated. Remaining differences: a scratch `HOME` with only an identity in its global config, `PATH=/usr/bin:/bin`, and `hazard`'s check of path-valued config keys is left out (none of the test repos sets one). git 2.53.0 on Linux only.

### Who can plant it: what the fence guards

`guard_paths` covers the roots' own `.git`, the nearest `.git` above the tab's start folder, and the app's worktrees. Call sites: `agent_fence.rs:2035`–`2038`, `:3325`; macOS `:2808`; containers `sandbox.rs:1193`, without a start folder. Each guarded `.git` is a mount point, bound **read-write**; only the `config`, `config.worktree`, `hooks` and `commondir` that exist at spawn are read-only (`agent_fence.rs:1335`). The index, `logs/`, `COMMIT_EDITMSG` and new files stay writable. **A repo nested deeper is not guarded**, nor is one made after spawn. That the mount cannot be moved is taken from the module's own note; it could not be tested here.

### F12-1 — hardened

- **(a) Call sites:** `commands/git.rs:149`–`152`, `run_git(.., ["status","--porcelain","--branch"])`, reached by `git_dirty_probe` (`:278`) from the 12 s switcher tick (`gitDirty.ts:87`, `:193`). File tree: `:597` with `status --porcelain --ignored --untracked-files=normal`. Full command as above.
- **(b) Reproduction:** `exact.py`, F12-1 block. Ran for both `status` shapes, `add -A` and `diff --numstat HEAD`. Not run: nested repo untracked, or file-tree status limited to another path.
- **(c) Planter:** a fenced agent in an ordinary, fully guarded project. It needs the outer index (writable) and a nested `.git` (unguarded). Also a received folder.
- **(d) Refuted if** the fence denied creating a nested `.git/config`, the outer index were read-only, or any status caller passed `--ignore-submodules`. None holds in the code. A live run in a fenced tab is still owed.
- **Better fix:** `--ignore-submodules=dirty` instead of `=all`. It also stopped the program, even with `.gitmodules` saying `ignore = none`, and still reports a submodule that moved to another commit (`dirty.py`).

### F12-2 — hardened

- **(a) Call site:** the same status calls. `GIT_COMMON_DIR` is absent, because `.git` is a file.
- **(b) Reproduction:** `exact.py`: both the `gitdir:` and the `commondir` form ran.
- **(c) Planter:** a received folder with its `.git` (archive, shared drive), or an agent where no `.git` existed at spawn. In a guarded project the pointer cannot be replaced.
- **(d) Refuted if** git trimmed trailing blanks as the app does (2.53.0 does not), or the app refused a pointer that does not resolve (it treats that as nothing to clean).

### F12-3 — hardened

- **(a) Call site:** the same status calls.
- **(b) Reproduction:** `exact.py`: `--unset-all` exited 255 with a planted `config.lock` and with `.git` at mode 0555; the filter then ran both times.
- **(c) Planter:** a received folder. In a guarded project an agent can create `config.lock`, but cannot put a filter into the read-only `config`, so it gains nothing there.
- **(d) Refuted if** a failed strip stopped the call. `sanitize_git_config_file` drops the result (`git_hardened.rs:631`–`633`).
- **Does not apply** to hub-shared projects: the strict variant refuses.

### F12-4 — hardened

- **(a) Call sites:** the same status calls, and any `diff`, `log` or `show`.
- **(b) Reproduction:** `exact.py`. With HEAD's tree missing, `status` and `diff` both ran `core.sshCommand` and `remote.origin.uploadpack`. With only a blob missing, `diff` ran them and `status` did not. `GIT_NO_LAZY_FETCH=1` stopped the `status` cases; it was not tried on `diff`.
- **(c) Planter:** as F12-3 (the config keys are needed).
- **(d) Refuted if** the app set `GIT_NO_LAZY_FETCH` for reads. Only the checkpoint builder and `markup_rounds.rs` do.
- **Side effect:** with the tree missing, `status` exits 128, so the user sees an error, but after the program ran.
- **Does not apply** to hub-shared projects.

### F12-6 — corrected and hardened

- **How the token travels:** `GitAuth::git_args` (`git_hosting.rs:118`) adds `-c credential.helper=` and, per host, `-c credential.<origin>.helper=!f() { test "$1" = get && echo username=x-access-token && echo "password=$<VAR>"; }; f`. The token sits in the child's environment, with `GIT_TERMINAL_PROMPT=0`; it is never in the arguments. git sends it as a Basic header to whatever answered for `<origin>`. <!-- privacy-check: ok — prompt text or a placeholder in a finding, no credential -->
- **Requests that carry it:**

| Request | Runner | Trigger |
|---|---|---|
| `ls-remote --symref -- <url> HEAD refs/heads/<b>` (`git_push_mcp.rs:648`) | hardened | **agent's `git_push`, no click** |
| `push --no-verify --porcelain -- <url> <sha>:refs/heads/<b>` (`git_hardened.rs:993`) | hardened | approved card, or Apply level |
| `fetch [-- <remote>]` (`git_pull.rs:339`) | hardened | Fetch |
| `-c push.autoSetupRemote=true push` (`git.rs:1206`) | hooked | Push |

- **Missed before:** `run_request` calls `plan` (`git_push_mcp.rs:734`), which runs `ls-remote` with the token, before `must_stage` decides on a card. The lane is on by default at "propose". The URL-confirmation card therefore comes after the token has gone out.
- **Wrong before:** for a nested repo the panel passes no project id, and `git_push_blocking` (`git.rs:1256`), `git_fetch_blocking` (`git_pull.rs:314`) and `branch_exchange.rs:375` then use an **empty** `GitAuth`, not all hosts' tokens. The user's own credential helper, if any, still answers.
- **Reproduction:** `exact_tls.py` (loopback, made-up token, the exact lists). With `http.curloptResolve` and `http.sslVerify=false`, all four requests delivered the token. With the address redirected only, `ls-remote` did not. `repo_rewrites_urls` did not object. `tls.sh` differed as described above and in its variable name.
- **Planter:** a received folder; or an agent that ran `git init` where there was no repo. In the second case that tab is refused (`repo_changed`), and the refusal asks the user to restart the tab; the restarted tab accepts the hostile repo.
- **Refuted if** the lane compared `http.*` keys, or asked for the URL before the first `ls-remote`. Neither is in the code.
- **Rating:** medium stays; now tier 3. Extra fix: confirm a new URL before the first request that carries a token.

### F12-7 — corrected and hardened

- **(a) Call sites:** `git.rs:1821` `checkout <target>` (hardened); `:501` `commit -m <msg>` (hooked, so no `core.hooksPath=`); lockstep `git_peer.rs:1962`, `:2864`, `:4096` with `LC_ALL=C`.
- **(b) Reproduction:** `exact.py`, F12-7 block; the first scripts differed as above.

| Call | Linked file | Embedded command ran when sourced |
|---|---|---|
| `checkout main`, away from the crafted branch | appended | **yes** |
| lockstep `checkout`, following the host | appended | **yes** |
| `commit`, `logs/HEAD` linked | appended | no |
| `commit`, `COMMIT_EDITMSG` linked | replaced by the message | not tried |
| lockstep `merge --ff-only`, `reset --hard` | appended | no |

- **Correction:** "tier 0 with lockstep" holds for code execution only when the host's branch switch is followed. The other background forms add junk to a file.
- **(c) Planter:** a fenced agent in an ordinary guarded project; `logs/` and `COMMIT_EDITMSG` are not guarded.
- **(d) Refuted if** git opened its logs without following links (it does not), or `hazard` refused links (it checks for pipes and devices only).

### F12-10 Restoring a lockstep backup discards uncommitted edits — low — tier 4 — confirmed (code read; the git step reproduced) — all

- **Attacker:** none needed; plain data loss.
- **Path:** Git view, Restore backup, on the checked-out branch. `restore_backup_on` (`git_peer.rs:4399`) checks only untracked collisions, then `force_reset_branch` runs `reset --hard` (`:2864`). It never looks at `dirty_tracked`.
- **Why defences miss it:** the sibling `force_apply` refuses for exactly this reason (`:4269`); the restore path has no such check. The audit afterwards lists deleted files only.
- **Impact:** edits to tracked files on that side are gone, and in the reproduction no git object held them. The dialog says the restore "is itself undoable" (`en.ts:9564`), which is false for these edits.
- **Smallest fix:** the same dirty check as `force_apply`.

### F12-11 A linked agent folder passes the shared-project review unseen — medium — tier 3 — confirmed at git level — Linux server

- **Attacker:** a co-member of a hub-shared project.
- **Path:** commit `.claude` as a symbolic link to `tools/cfg/`, which holds `settings.json` with hooks. `AGENT_PATHSPEC` (`share.rs:669`) has `:(glob)**/.claude/**`, which matches neither the link itself nor the target. `share_link.py`, using the list read from the source, got an empty merge review and an empty spawn-gate answer; after the merge `.claude/settings.json` was readable. The plain folder was listed correctly.
- **Same shape by reading:** the other entries that exist only as `<dir>/**`, such as `.codex`, `.gemini`, `.cursor`, `.agents`.
- **Not tested:** that each CLI follows such a link.
- **Overlap:** the server report (F19-2) mentions links in one clause, untested. This is the same gate as its F19-1.
- **Impact:** unreviewed hooks and instructions from another account run in the user's agent, inside that user's fence.
- **Smallest fix:** add the bare folder names to the list, and refuse or list any link among agent-facing paths, together with its target.

### Shared projects, otherwise

- F12-1 and F12-2 still apply; F12-3 and F12-4 do not.
- `gpg.ssh.defaultKeyCommand` is missing from `SHARED_PROGRAM_KEYS` too.
- Pins name one exact hub path, merges use the reviewed commit id, clones use `--no-local` with an empty template. All of `share.rs`'s git runs are unbounded (`:227`, `:282`).

### Gap statuses

| Gap | Status now | Evidence |
|---|---|---|
| 97 | Fixed (code read) | `host.rs:2676` demands the token for every op but forget; `mobileDiverged.ts:231` recomputes it. |
| 112 | Open | `capDiffFiles` (`diffBudget.ts:43`) returns every file when the line total is under budget; no cap on files. |
| 115 | Fixed on Unix (code read) | Checkout goes to a private staging folder; `install.rs` writes through directory handles. Windows stays path-based, as its header says. |
| 116 | Open | `python.rs:246` uses `approved_for`, true for any of the three kinds (`exec_trust.rs:222`). |
| 121 | Fixed (code read) | `release.yml` counts only runs whose branch is the release branch; `ci-skip.sh:169` never skips on `main`. |
| 127 | Open | `snapshot.rs` still runs `git add -A` by path on the live folder. |
| 150 | Open | Remote git strings still use POSIX quoting (`ssh_exec.rs`, `git_command_string`). No fish here, so not run. |
| 161 | Fixed (loop now read) | One pass per `HPC_WATCH_GAP` on a tagged host; held moves are carried once. |
| 167 | Open | `dependabot_absorb.py:39` counts `skipped` as passed, checks only who opened the request; the skill runs plain `npm ci`. |
| 168 | Open | `terminal/mod.rs:2833` gives any agent tab outside tmux, the Host session included, `agent_launch_path`. |

### Read without a new finding

- **Watch loop:** own moves are filtered by signature, one lock per project. It watches `.git` recursively; whether a directory link planted there widens the watch was not tested.
- **Dirt verdict (2346–2660):** batched, literal pathspecs, unknown counts as different.
- **`GitPullRequestParts.tsx`, `CiWatchRows.tsx`:** text nodes only; links go through the ask-first opener. Hardening: a pending pull-request card does not show the backend's own reason text.

### Inventory of git spawns

`H` hardened or hookless (the same runner), `K` hooked, `C` checkpoint store, `R` over ssh with the hardened list, `B` **bare**. Test code left out. Line numbers are the spawn or runner call. Fed by "repo" means names or ids git itself printed.

| Where | Verb | Runner | Fed by |
|---|---|---|---|
| `commands/git.rs:149`, `:597` | status | H/R | constants, browsed folder |
| `git.rs:364`, `:397` | add, unstage | H/R | user's selection |
| `git.rs:501`, `:1895` | commit, reword | K/R | message typed by the user |
| `git.rs:792`, `:958` | stage verbs, ls-files | H/R | file path |
| `git.rs:554`, `:697`, `:887`, `:915`, `:1001`, `:1063`, `:1475`–`:1751`, `:1855` | log, rev-parse, show, branch, other reads | H/R | repo, checked revs |
| `git.rs:1821` | checkout | H/R | branch from the list, `check_rev` |
| `git.rs:1929`–`:1971`, `:2090` | diff, ls-files, rev-parse | H/R | file path |
| `git.rs:332`, `:1449`, `:2843` | rev-parse, remote get-url | H | constants |
| `git.rs:1215` / `:1217`, `:1113`, `:1252` | fetch / push | H / K, R | remote and branch, token |
| `git.rs:1310`, `:2439`, `:2578` | branch, worktree verbs, rev-parse | H/R | user's choice, repo |
| `git/branch_exchange.rs:63`, `:359`–`:406` | reads, branch, checkout -b, push | H/K/R | user's choice |
| `git_pull.rs:143`–`:312`, `:650`, `:664` | reads, fetch (remote) | H/R | repo |
| `git_pull.rs:347` | fetch | H | remote name, token |
| `git_pull.rs:518`, `:623` | merge, commit --no-edit | K/R | reviewed commit |
| `git_publish.rs:222`, `:563`, `:776`, `:778` | remote verbs | H | constants |
| `git_publish.rs:860`, `:900` | push -u | K, R | constants, token |
| `git_publish.rs:914` | remote verbs on the host | R | publish settings |
| `git_fork.rs:212` | remote add | H | validated URL |
| `commands/fs.rs:626` | status --ignored | H | folder |
| `commands/projects.rs:2010`, `:3737`–`:3769` | worktree repair, add, commit, rev-parse | H | constants |
| `commands/sync.rs:2297` | diff --no-index | H | two app-made files |
| `commands/usage_stats.rs:209`, `:225` | log, config user.email | H | constants |
| `git_peer.rs:309` | all lockstep verbs, mirror side | H + `LC_ALL=C` | repo, checked ids |
| `git_peer.rs:312`, `:1443`, `:2212` | the same on the host | R, script with a hardened `git` function | repo, checked ids |
| `git_release.rs:261`, `:272`, `:298` | tag, push, tag -d | H | checked tag, token |
| `git_init.rs:51` | init | H | constants |
| `git_hardened.rs:1001`, `:1015` | push, rev-parse | H, K | plan, token |
| `git_push_mcp.rs:447`–`:1605` | ls-tree, cat-file, config, ls-remote, diff, merge-base | H | repo, token on ls-remote |
| `exec_trust.rs:455`, `:498`, `:526` | rev-parse, config --list | K, K, H | constants |
| `root_mcp.rs:3937` | status, log | H | constants |
| `markup_rounds.rs:425` | markup round reads and writes | H + no lazy fetch | marked file |
| `prompt_blame.rs:47` | diff, status | H | checked commit |
| `agent_cli_handoff.rs:648`, `agent_relocate.rs:295` | status, worktree list | H | constants |
| `brand_migration/project.rs:46` | update-ref, worktree repair | H | app's own refs |
| `mobile_control/files.rs:685`, `:919`; `chat_uncommitted.rs:197`; `git_overview.rs:452` | check-ignore, ls-files, status | H | file paths, constants |
| `mobile_control/chat_changes.rs`, `discovery.rs` | reads | H (builder named in the first-pass scan) | lines not re-listed |
| `server/share.rs:227`, `:282` | fetch, merge, clone, bundle, reads, update-ref | H, unbounded | hub path, repo ids |
| `checkpoints/store.rs:301`, `:309` | add -A, write-tree, checkout, diff-index | C | agent's folder |
| `remote_scaffold.rs:193` | scaffold verbs | R | constants |
| `remote/ssh_exec.rs:1652` | rev-parse, init on the host | **B (host)** | folder |
| `remote/worker_sync.rs:195`, `:418` | init, fetch, reset on the worker | **B (worker)** | app-made bundle |
| `git_hardened.rs:201` | the builder itself | — | — |
| `git_hardened.rs:523`, `:605`, `:631`; `git_bounded.rs:293` | config --file | **B** | one config file, no repo |
| `git_hardened.rs:963`, `:976` | version probes | **B** | constants |
| `git_hardened.rs:1333` | clone | **B**, own pins | checked URL, token |
| `commands/git.rs:1396` | remote visibility probe | **B** | origin URL |
| `dev_build.rs:243`, `:514` | rev-list, rev-parse | **B**, unbounded | the app's own checkout |
| `skills.rs:197` | pull --ff-only | **B**, unbounded | app's clone in the state folder |
| `src-tauri/build.rs:157` | rev-parse and similar, at build time | **B** | the app's own checkout |
| `src-gateway/src/hub.rs:618` | hub verbs | own closed builder | hub's bare repos |
| `git_publish.rs:749`, `:820`, `:840`; `git_fork.rs:131`, `:304` | hosting CLIs, which start git themselves | **outside the scan** | publish settings, token |

`src-core` and `src-serverd` start no git. No bare spawn runs in a project folder except through the hosting CLIs. `dev_build.rs` and `build.rs` run in the app's own source checkout, where that repo's config applies.
