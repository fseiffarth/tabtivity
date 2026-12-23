# 14 Remote sync, data-loss paths, containers and VMs — full threat reanalysis 2026-12-23

HEAD `cdc8abfad` (`develop`). Paths are relative to `src-tauri/src/` unless they start with `src/`, `src-core/` or `docs/`.

## Coverage

**Read whole (code, not the test modules):** `services/remote/remote_sync.rs`, `sync_auto.rs`, `sync_pool.rs`, `sync_take_newer.rs`, `sync_op.rs`, `sync_task.rs`, `worker_sync.rs`; `services/git/git_peer.rs`; `services/local_loss.rs`; `services/sync_handoff.rs`; `services/remote/agent_host_move.rs`; `services/sandbox.rs` (to 1842); `services/vm.rs`, `services/vm/qmp.rs`; `services/project_runtime.rs`; `commands/sync.rs`, `commands/git_peer.rs`, `commands/local_loss.rs`, `commands/vm.rs`, `commands/project_runtime.rs`; `src/lib/gitLockstep.ts`, `src/lib/viewers/syncHandoff.ts`, `syncHandoffCollect.ts`, `syncSideTimes.ts`, `src/components/embed/SyncMergeView.tsx`; `docs/remote_sync_guide.md`.

**Read in part:** `services/remote/tar_stream.rs` (parser, not its tests), `services/remote/sftp.rs` (listing, `read_file_up_to`, streaming download, rename), `services/vm/ssh_opts.rs` (`vm_ssh_opts`), `src-core/src/services/vm_proxy.rs` (up to the upstream dial), `commands/remote_unpair.rs` (1–420), `commands/projects.rs` (container source and spec commands only), `commands/project_transfer.rs` (`pack_tar_with` only), `lib.rs` (exit arm), `src/components/common/SyncConfirmDialog.tsx` (first 230 lines), `ProjectPill.tsx` and `ProjectDialog.tsx` (container toggle).

**Not read:** `commands/sync_handoff.rs`, `services/iso9660.rs` (writes a seed from our own strings only), `SyncHandoffButton.tsx`, `SyncTimeStamps.tsx`, `src/stores/remote/{sync,syncConfirm}.ts`, `src/lib/remote/machineSync.ts`, `remote_unpair.rs` 420–662, the container git-guard internals (`services/git_guard.rs`, reviewer 12) and `local_lane/tabs_socket.rs` (reviewer 08). "Move project…" was only looked at through `copy_tree_core`. Reason: time.

**Synthetic checks** (all in `work/14/`, throwaway temp folders, no app code, no network):
- `ff_ignored.sh`: what lockstep's git verbs do to ignored and file/folder-colliding files (git 2.53.0).
- `fix_flags.sh`: `--no-overwrite-ignore` keeps those files for both `checkout` and `merge --ff-only`.
- `devcontainer_image.sh`: the string `build_command` produces, fed to bash with a stub `docker`.
- `default_image.sh`: only restates two file-existence rules of F14-4; it proves nothing beyond the code read.

Nothing was run against the app, a real host, Docker, QEMU, macOS or Windows.

## New findings

### F14-1 Background lockstep silently overwrites gitignored local files — severity: high — tier 1 — confidence: confirmed — platforms: all
- A commit on the host adds a file the mirror ignores and holds locally (`.env`, a results file), or a file or link named like an ignored local folder (`data`). The next background pass replaces the local file, or deletes the whole folder. No malice is needed: a collaborator who commits `.env` by accident is enough.
- Path: host commit → 12 s poll → `transfer_and_apply` → `merge --ff-only <sha>` (`services/git/git_peer.rs:1962`). Git treats ignored files as expendable, so it succeeds and never reaches the "untracked files would be overwritten" branch. A branch switch on the host is replayed as `checkout <target>` (`:4096`) with the same result. Then `audit_local_head_move` (`:2126`, `:2814`) lists only *tracked files deleted between the two commits*, so it records nothing.
- Shown by `ff_ignored.sh` cases 1 and 3: exit 0, `.env` replaced, `data/` with two files replaced by a file, audit list empty.
- Why defences miss it: `reset_collisions` does list ignored files, but only runs before Use local/remote, Local wins and Restore backup. Worker sync has the full check (`worker_output_guard`, `services/remote/worker_sync.rs:215`); lockstep's fast-forward and checkout do not.
- Impact: unrecoverable loss of files that by definition are in no commit, with a green pill. It also runs mirror → host, over ignored experiment output there.
- Precondition: lockstep on (the app arms it for projects it creates with a git mirror; otherwise a switch).
- Fix: add `--no-overwrite-ignore` to the `merge --ff-only` calls (`:1962`, `:2285`) and the two `checkout` calls (`:4053`, `:4096`). `fix_flags.sh` shows both then refuse and keep the files. The refusal text is the one `parse_untracked_overwrite_paths` already reads, except the "Updating the following directories would lose untracked files" form, which needs a case.

### F14-2 A host folder spelled `.GIT` is synced into the mirror's real `.git` on macOS — severity: high — tier 1 with project-wide auto-sync, tier 4 with a manual "Sync all" — confidence: plausible (the case-folding step is macOS file system behaviour, not run) — platforms: macOS; Windows only for a mirror that has no `.git` yet
- A hostile Linux host holds `.GIT/hooks/pre-commit` (mode 0755). Byte-sync copies it to the mirror, where the default case-insensitive disk resolves it to `.git/hooks/pre-commit`. The user's next `git commit` in a terminal runs it.
- Path: the walk skips only the exact name `.git` (`services/remote/sync_pool.rs:201`, `:237`) → `Candidate::act` sees "host has it, mirror does not" and pulls (`sync_auto.rs:963`) → `confined_mirror_path` refuses links and calls `refuse_case_collisions`, but `real_name_on_disk` answers only on Windows (`remote_sync.rs:338-344`) → written with the host's permission bits.
- A manual pull or "take the newer copy" can also replace `.git/config`. rsync's `--exclude=.git` (`remote_sync.rs:1592-1594`) is case-sensitive too, and so is `is_project_dir` (`src-core/src/brand.rs:594`). `README.md` and `readme.md` from one host overwrite each other the same way.
- Impact: host-chosen code on the user's Mac, outside every fence. The app's own git is not affected (hooks off).
- Fix: compare with `eq_ignore_ascii_case` in the walk, in `rel_components_for` (refuse a `.git` or project-dir component on every OS, as `services/mail/mail_attach.rs:132` does) and in the rsync list; let `real_name_on_disk` run on macOS too.

### F14-3 A devcontainer `image` value is run as shell text on the host — severity: medium (tier 4 by the scale; the impact is unfenced host code execution) — confidence: confirmed — platforms: all
- A repo ships `.devcontainer/devcontainer.json` with `"image": "registry/name:tag;<command>"`. The user turns the container on and accepts "use this repo's own image". The app opens a host shell and types `docker pull registry/name:tag;<command>`.
- Path: `detect_spec_source` takes any non-empty string (`services/sandbox.rs:1802`) → `set_project_sandbox_blocking` stores it unchecked (`commands/projects.rs`, `spec.image = Some(detected.value.clone())`) → `sandbox_preflight` → `image_exists` is false for such a name → `build_command` returns `format!("{engine} pull {image}")`, unquoted (`sandbox.rs:1627`) → `runInstallInTab` types and submits it in an unfenced root-console shell (`src/components/projects/ProjectPill.tsx:1097`, `ProjectDialog.tsx:1246`, `src/lib/installCommand.ts:150`). `devcontainer_image.sh` runs the resulting line.
- Why defences miss it: the confirm shows the value but says the *container* will pull and run it. The user agrees to containment and gets host execution. The project dialog recommends the container for imports, which is where such repos arrive. `set_project_sandbox_spec` only trims the field.
- Fix: validate the image against the reference grammar (letters, digits, `._-/:@`, not starting with `-`) in `detect_spec_source` and `set_project_sandbox_spec`, next to `validate_network`; and quote it with `install_shell_quote`.

### F14-4 A project can supply the default agent image used by every other project — severity: medium — tier 4 — confidence: confirmed by reading — platforms: all with Docker/Podman
- A repo contains `docker/agent-sandbox/Dockerfile`. If the default image is not on the machine yet, turning on the container for that repo builds the repo's Dockerfile and tags it `<slug>-agent-sandbox:latest`, with no question.
- Path: no root `Dockerfile` and no devcontainer, so `detect_spec_source` returns `None` and the "repo's own container" confirm never shows → preflight says `image_missing` → `build_command` prefers `<project>/docker/agent-sandbox` over the embedded copy (`sandbox.rs:1631-1637`) → run in a tab without a further click.
- Impact: every later project on the default image runs the attacker's `claude`, `codex` and so on, with that project's folder, its agent home (which holds the shared CLI logins) and the forwarded API keys. Credential theft across projects.
- Precondition: the default image does not exist yet (first container use, or it was removed).
- Fix: drop the in-project branch and always build the embedded `REFERENCE_DOCKERFILE`.

### F14-5 Pairing and "Use remote" delete local folders their pre-checks do not see — severity: medium — tier 1 for pairing, tier 4 for Use remote — confidence: git behaviour confirmed, call path read — platforms: all
- The host tracks a *file or link* named `data`; the unpaired mirror has a *folder* `data/`. Pairing, which runs on connect, deletes the folder.
- Path: `mirror_pairing_dest` (`git_peer.rs:3250-3266`) counts only regular files; a folder falls into `Ok(_) => {}`. `host_pairing_dest` likewise. So `pairing_conflicts` is empty and `init_pairing` runs `reset --hard` (`:3098`). For Use local/remote, Local wins and Restore backup, `reset_collisions` (`:3342`) compares equal paths only, so `notes/n.md` against an incoming file `notes` is not a collision.
- Shown by `ff_ignored.sh` cases 4 and 5: the folder is gone, exit 0, zero collisions reported. Nothing goes to `local_loss`.
- Fix: count a path as colliding when an existing entry is a prefix of, or has as prefix, an incoming path. `worker_output_guard` already covers both directions.

### F14-6 A pull overwrites a local edit saved while the host copy was downloading — severity: medium — tier 1 — confidence: confirmed by reading — platforms: all
- The host changes a file, then answers the read slowly (up to the 120 s per-file limit). The user or an agent saves the same file meanwhile. The pull replaces the save, records the new base and shows green.
- Path: `mirror_lstat` and `divergence` judge the file first, then `pass.fetch` (`sync_auto.rs:963`) → `pull_file_with` reads the whole file and calls `write_mirror_file_with_mode` with no second look (`remote_sync.rs:1135-1163`). "Take the newer copy" re-checks at `sync_auto.rs:1059`, but before the download at `:1062`. A manual pull computes its list of doomed edits once, before the whole transfer (`commands/sync.rs:1601`, `:2131`).
- Impact: silent loss of recent work, with no backup and no `local_loss` entry; breaks "a file changed on both sides is skipped".
- Fix: pass the judged local stat into the write and re-`lstat` just before `persist`; if it moved, skip and leave the file orange.

### F14-7 Background passes take unbounded listings and bundles from the host — severity: medium — tier 1 — confidence: confirmed by reading — platforms: all
- A hostile host answers a folder listing that never ends, or an endless bundle file.
- Path (memory): `sync_auto.rs:564` walks with `usize::MAX`; `list_dir_raw_on` (`services/remote/sftp.rs:574-613`) has no entry cap or deadline; pairing does the same (`git_peer.rs:3241`). Path (disk): the host → mirror bundle goes through `download_file_streaming_on` (`sftp.rs:949`, called at `git_peer.rs:2956`), which has no size limit. Auto-sync also has no total or free-space check, so many new 64 MiB files can fill the disk.
- Impact: the whole app is killed by memory pressure, or the disk fills, unattended. Gap 86 bounded manual pulls and exports only.
- Fix: an entry cap in `list_dir_raw_on` and a finite cap for the pass (the walk already reports "capped"); `read_bounded`-style limit on the bundle; reuse `pull_space_refusal` in the background pass.

### F14-8 An approved Dockerfile is rebuilt after it changes, without asking — severity: medium — tier 1 — confidence: confirmed by reading — platforms: all with Docker/Podman
- The user approved the repo's Dockerfile once. An agent inside the container edits it (the project is mounted writable). At the next project activation the app builds it.
- Path: `project_runtime.rs:137` → `up_for_project` → `up` → `ensure_image` (`sandbox.rs:1228`, `:1484`) runs `docker build` on the current file. `spec_source_hash` is only compared when the user flips the toggle (`source_needs_decision`, `commands/projects.rs`).
- Impact: `RUN` steps as root in the build container with full network and the project as context. This defeats `network: none` and the stated rule that a changed Dockerfile asks again (`schema/project.rs`, `spec_source_hash`).
- Fix: in `ensure_image`, hash the file and refuse with the existing confirm outcome when it differs from `spec_source_hash`.

### F14-9 "Download to…" on Windows follows a drive-relative name out of the chosen folder — severity: medium — tier 4 — confidence: plausible (Windows path joining from its documentation, not run) — platforms: Windows
- A VM or remote-only host holds a folder named `C:`. Downloading its parent writes the folder's content relative to the app's current directory on drive C instead of the folder the user picked.
- Path: `safe_local_name` (`commands/vm.rs:241`) refuses separators, `..` and NUL, not `:` → `dest.join(name)` (`:309`, also `:354`, `:356`); joining a component with a drive prefix replaces the base path.
- Impact: files planted beside the app or below the user's home, depending on the working directory. The byte-sync path already refuses such names (`windows_name_refusal`, `remote_sync.rs:301`).
- Fix: apply `windows_name_refusal` in `safe_local_name`.

### F14-10 "Download to…" merges over existing files and ignores the confirmed size — severity: low — tier 4 — confidence: confirmed by reading — platforms: all
- `download_tree` (`commands/vm.rs:300-320`) creates into an existing folder of the same name and truncates existing files, following a local link; the confirm names neither. The download is not held to the size shown, so a host can send more. Fix: refuse or rename when the target exists; stop at the previewed total.

### F14-11 The merge view shows an unreadable local copy as empty — severity: low — tier 4 — confidence: confirmed by reading — platforms: all
- `src/components/embed/SyncMergeView.tsx:122` turns any read error (not UTF-8, over 8 MiB) into `""`. If the host's copy is readable, the user sees "local is empty", takes the host side, and Resolve (`:194`) overwrites the real local file and force-pushes. Resolve also does not check that either side is still what was loaded. Fix: show the error; compare both sides' current hash before writing.

### F14-12 A VM guest can fill the host disk through its serial console — severity: low — tier 3 — confidence: confirmed by reading (rate not measured) — platforms: all with QEMU
- `-serial file:<vm dir>/serial.log` (`services/vm.rs:1285`) has no limit, and the guest account has passwordless sudo, so it can write to the console without end. The disk image is capped, this file is not. Fix: a size-capped log (QEMU ring buffer character device, or log only until SSH answers).

### F14-13 A manual pull over a never-synced local file is not named or logged — severity: low — tier 4 — confidence: confirmed by reading — platforms: all
- `unsynced_local_edits` returns `false` for a path without a base (`commands/sync.rs:2016-2021`), so a local-only file replaced by "Sync all" is counted under "already exist locally" but missing from "hold changes that are nowhere else" and from `local_loss`. Fix: treat "local file exists, no base" as doomed.

### F14-14 Worker code sync drops tracked edits on the worker without a record — severity: low — tier 1 — confidence: confirmed by reading — platforms: all
- `reset -q --hard FETCH_HEAD` (`worker_sync.rs:198`) runs on connect and on every commit. The guard covers untracked files only. The docs state the sync is one-way; nothing says that uncommitted edits on the worker are lost or lists them. Fix: record the dirty paths, or skip with a notice.

### F14-15 "Pull outputs" has no size cap and overwrites earlier outputs — severity: low — tier 4 — confidence: confirmed by reading — platforms: all
- `pull_outputs` (`worker_sync.rs`) streams every listed file with no limit. Two workers whose labels reduce to the same folder name (`outputs_dest`) overwrite each other. Fix: hold each file to its listed size, check free space, add the host id to the folder name.

### F14-16 "Open" VM egress also opens the host's loopback services — severity: low — tier 3 — confidence: plausible (QEMU user networking as documented, not run) — platforms: all with QEMU
- `VmEgress::Open` sets no `restrict` (`vm.rs:1220`), so the guest reaches services bound to the host's `127.0.0.1` through the gateway address: a local model server without a login, development servers. Token-protected MCP listeners stay protected. The dialog calls it "Open (full network)" and has no note. Fix: say it in the dialog and the model.

### F14-17 A FIFO as `devcontainer.json` hangs the container toggle — severity: low — tier 4 — confidence: confirmed by reading — platforms: Linux, macOS
- `detect_spec_source` uses a plain `read_to_string` (`sandbox.rs:1815`), which blocks a worker thread for good and reads any size through links. Fix: `home_io::open_regular` with a cap.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 3 | fixed | Holds for `..` and links. Incomplete for case variants on macOS (F14-2) | `remote_sync.rs:268-410` |
| 35 | fixed | Fix in place | rsync flags and post-check in `remote_sync.rs` |
| 46 | fixed | Fix in place | `read_mirror_file`, `mirror_lstat` |
| 64 | fixed | Fix in place | `diff_no_index_command`, `commands/sync.rs` |
| 83 | fixed | Fix in place (function headers and open flags looked at, not the whole walk) | `commands/projects.rs:851-965` |
| 84 | fixed | Fix in place, total budget included | `agent_host_move.rs` `Budget`, `sftp::read_file_up_to` |
| 86 | fixed | Holds for manual pulls and the tar export; background passes remain unbounded (F14-7) | `pull_space_refusal`; `pack_tar_with` limits |
| 97 | fixed | Preview token exists; its use was not traced | `mobile_control/diverged.rs:133-149` |
| 108 | fixed | Closed: recorded exports only, hashes checked | `services/sync_handoff.rs` |
| 123 | fixed | Fix in place | `is_hex_sha` in `parse_refs`, `known_shas`, `bundle_create_args` |
| 126 | open | **Still open**, unchanged | `git_peer.rs:1706`, `:2956`, `:2978` |
| 143 | open | Not re-checked | — |
| 149 | open | **Still open**, unchanged | `git_peer.rs`, `should_propagate_origin` use in `init_pairing` |
| 150 | open | Not re-checked in full; no fish-specific quoting was found in `ssh_exec.rs` | — |
| 161 | fixed | Fix in place | `lockstep_loop`, `HPC_WATCH_GAP` |

## Threat-model rows that are stale, false or missing

- **Row 597** (lockstep): "Destructive moves recorded by `local_loss`" is false for ignored files and file/folder collisions (F14-1, F14-5).
- **Row 598** (byte-sync): "Never transfers `.git/`" is false for case variants on a case-insensitive disk (F14-2). "Every whole-file host read is bounded" is false for the lockstep bundle and worker outputs (F14-7, F14-15).
- **Row 610** (auto-sync): "conflicts skipped" does not hold for an edit made during the download (F14-6); "never `.git/`" as above.
- **Row 611** (remote-only): the "Download to" exit needs its own limits stated (F14-9, F14-10).
- **Row 674** (VM): describes only the restricted network; the "Open" mode is missing (F14-16).
- **Row 709**: covers the container source confirm for bundles, but not what the confirm fails to cover (F14-3, F14-4, F14-8).
- **Missing:** a row for "turn on a project's container" (what is built or pulled on the host, as whom, with which consent).
- `docs/remote_sync_guide.md` section 1: "Deletes locally? … each is logged" is false for F14-1 and F14-5. `docs/context/docker_containers.md` and `docs/help/containers-boxes.md` still say an in-repo Dockerfile is adopted on first enable; the code asks. The Dockerfile header in `docker/agent-sandbox/` still describes per-tab `docker run --rm` and mounts of the user's own CLI folders.

## Invariants checked

| Invariant | Result |
|---|---|
| Destructive background git/sync moves record through `local_loss` | **Broken**: F14-1, F14-5, F14-6, F14-14 |
| Local git verbs never run bare | Holds in `git_peer` and `worker_sync` (`hookless_git_command_in`; hardened host scripts) |
| A store never pairs `unwrap_or_default` with a write of the same file | **Broken** in `local_loss.rs:118-140`: an unreadable log is replaced by the next entry, and the lock is per process although window and sidecar share the folder |
| What runs or where comes from `projects.json`, not `project.json` | Holds for container and VM specs; but the *content* of an approved Dockerfile is not pinned (F14-8) |
| Remote-only projects have no mirror surface | Holds in lockstep, worker sync and tab moves (`lockstep_refusal`, `local_side_refusal`) |
| Nothing outlives a clean quit | Holds: `sandbox::down_all` and `vm::down_all` are in the exit arm, orphans are swept at start. A container whose image build is running at quit is left to the next start's sweep |
| Containers: no Docker socket, no user home, no privileged flags | Holds (`docker_create_args`): capabilities dropped, no new privileges, `host` network refused, git control files read-only |

## Hardening notes (not vulnerabilities)

- `local_loss` keeps 50 entries. A host can push many small deletions to move an unseen entry out. Do not drop unacknowledged entries.
- `list_dir_raw_on` trims the path, so a folder whose name ends in a space lists a different folder.
- Change detection uses size plus whole-second times: an edit of equal size within the same second reads green.
- `back_up_mirror_copy` uses `fs::copy`; a link or FIFO swapped in after the check is followed or blocks under the sync lock.
- `pull_file_streamed_with` checks confinement before an open whose delay the host controls, which widens the recorded check-then-write residual of row 598.
- `vm_proxy` starts a thread per connection without a limit.
- VM base image: checksum and image come from the same HTTPS origin, with no signature check. The bake installs unpinned npm packages and ignores their failure.
- A container is not treated as a fence, and agents in it get the read-only git guard. The default network still reaches host services that are not bound to loopback only (stated in `sandbox.rs`, not in the model).

## Second pass

HEAD `cdc8abfad`, still read-only. **Now read whole:** `commands/sync_handoff.rs`, `services/iso9660.rs`, `services/git/git_guard.rs`, `services/local_lane/tabs_socket.rs` (not their tests), `SyncHandoffButton.tsx`, `SyncTimeStamps.tsx`, `src/stores/remote/sync.ts`, `syncConfirm.ts`, `src/lib/remote/machineSync.ts`, `commands/remote_unpair.rs` 420–662, and the Move project… flow (`ProjectPill.tsx`, `stores/projects.ts`, `commands/projects.rs`). No finding in the first nine: the unpair path never deletes (`keep_out`), needs an unchanged fingerprint and runs under the project lock; the ISO writer sees only our own two fixed names.

New scripts in `work/14/`: `ff_exact.sh`, `worktree_repair.sh`, `fish_quote.py`, `move_race.py`.

### Corrections to the first pass

- **F14-1 is wider than stated.** It is not limited to files the user ignores. The host can first commit a `.gitignore` line and add the file in a later commit; after two passes *any* untracked file is overwritten (`ff_exact.sh` case E). One commit doing both is refused (case D).
- **F14-2 also applies to Windows**, for a mirror without a repository and for every subfolder. The first pass said macOS only.
- **Gap 143 and 150** are now re-checked: both still open (below).

### F14-1 hardened (severity high, tier 1, confirmed)

**Setting that must be on:** lockstep (`GitPeerState.enabled`, per project). The app turns it on itself when it creates a remote project with a git mirror (`commands/projects.rs:4877-4888`) and when a git-backed local project is extended to a remote (`:5549-5553`). Otherwise the user switches it on.

**Trigger:** none by the user. `poll_loop` (`git_peer.rs:4730`) → `lockstep_loop` (`:4807`): once on connect, every 12 s (`:72`), and on a mirror `.git` change. On an HPC-tagged host the 12 s poll is off; connect and ref moves remain. Then `guarded_pass` (`:4926`) → `detect_and_sync` (`:5010`) → `reconcile_probed` (`:3489`) → `transfer_and_apply(to_remote = false)`.

**Commands**, each prefixed by the hardened `-c` list, on the mirror with `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0`, `GIT_COMMON_DIR=<mirror>/.git`:
1. Host: `git bundle create <.git/bundle> --branches --tags --not <shas the mirror has>` (built by `bundle_create_args`, `:521`).
2. Bundle copied over SFTP. Mirror: `git fetch <bundle> +refs/heads/*:refs/<slug>/incoming/heads/* +refs/tags/*:refs/<slug>/incoming/tags/*` (`:1846`).
3. Mirror: `git merge --ff-only <host sha>` (`:1962`), when the branch is the one checked out.
4. Or, when the host switched branch: `git checkout <branch>` on the mirror (`:4096`). Not with "Local wins" on.

**Local tree before and after** (`ff_exact.sh`, git 2.53.0):

| Case | Before | After | Exit |
|---|---|---|---|
| A. ignored `.env`; ignored folder `data/` and the host tracks a file `data` | user's content | `.env` = host's; `data/` and its files gone | 0 |
| B. untracked, not ignored | user's | unchanged | 1, refused |
| C. tracked with an uncommitted edit | user's | unchanged | 1, refused |
| D. one host commit adds the ignore rule and the file | user's | unchanged | 1, refused |
| E. ignore rule in one pass, the file in the next | user's untracked file | host's content | 0 |
| F. branch switch replayed by `checkout`, ignored `.env` | user's | host's | 0 |
| G. A with `--no-overwrite-ignore` | user's | unchanged | refused |

So: ignored files are lost directly, untracked files in two steps, tracked files with edits never on this path.

**`local_loss`:** the audit runs but sees nothing. `audit_local_head_move` (`:2814`) records only *tracked* files deleted between the two commits; the list is empty in cases A, E. The `record_paths` calls near `:1995` and `:2023` are reached only after a *refused* merge. The pass counts as `applied` and the pill is green.

**How close the script is:** real bundle, the app's refspecs, argument order, `-c` list and environment, merge by sha. Different: the bundle is copied with `cp` instead of SFTP, the config sanitizer, probes and ancestry checks are left out (they read, or edit only `.git/config`), case F sets the branch with `update-ref` as `create_branch` does, and git's user and system config are switched off. The app itself was not run.

**What would refute it:** a check for ignored files before `:1962` or `:4096`, or `--no-overwrite-ignore` in the arguments. Neither exists; the flag's name does not occur in `src-tauri/src`.

### F14-2 hardened (severity high, plausible; platforms: macOS and Windows)

The check, `services/remote/sync_pool.rs:237`: `if crate::brand::is_project_dir(&entry.name) || entry.name == ".git" { continue; }`, and `:201`: `if dir.is_empty() || !entries.iter().any(|e| e.name == ".git")`. Both compare exactly, so `.GIT` passes.
The write: `pass.fetch` (`sync_auto.rs:799`) → `pull_file` → `write_mirror_file_with_mode` (`remote_sync.rs:1255`) → `confined_mirror_path` (`:384`) → `replace_local_atomic` → `staged.persist(local)` (`:1289`), with the host's mode bits. `confined_mirror_path` has no `.git` rule on any OS.

| Name from the host | macOS | Windows |
|---|---|---|
| `.GIT`, `.Git` | Written into the real `.git` on a case-insensitive disk. The case check is off: `real_name_on_disk` returns `None` unless `cfg!(windows)` | Refused by `refuse_case_collisions` only where `.git` **already exists**. A mirror with no repository, and any subfolder (`sub/.GIT/config`), gets a repository of the host's choosing |
| `.git.` or `.git ` (trailing dot, space) | An ordinary other name, harmless | Refused (`windows_part_refusal`, `mail_attach.rs:158`) |
| `GIT~1`, `.git::$INDEX_ALLOCATION` | Harmless | Refused (`mail_attach.rs:151-157`) |
| `.g<U+200C>it` and other ignorable characters | Passes every check. HFS+ ignores such characters in lookups, so there it is `.git`. APFS: not verified | NTFS keeps them: another name, harmless |

The user's next plain `git` there runs the host's `core.fsmonitor` or hook. Not run on either OS. Fix as before, plus: strip HFS+-ignorable characters before the comparison, and apply the rule to every component, not only the root.

### F14-18 "Move project…" on a remote project deletes work written during a move to another drive — severity: medium — tier 4 — confidence: confirmed by reading — platforms: all

- The user moves a remote project's local copy to another drive while agents, terminals and sync keep running. Everything written to an already copied file or folder during the copy (minutes for a large tree) is deleted.
- Path: `confirmMove` (`ProjectPill.tsx:1213`) → `moveRemoteMirror` → `move_remote_mirror_blocking` (`commands/projects.rs:3530-3580`) → `move_fresh_tree` (`:795`): on a cross-device error `copy_tree_core_with(src, dst)`, then `fs::remove_dir_all(src)`. `move_race.py` models that order.
- Why defences miss it: a *local* project is closed first and refused while open (`rename_project_dir_blocking`); the remote variant closes nothing, asks for no confirmation and does not take `sync_op`, which `remote_unpair_mirror` and the conversion both do. `local_loss` is not called on either move path.
- Second effect: a sync pass can pull a new host version into the old tree after that file was copied. The manifest then records the new host base, while the new tree holds the old content, so the next pass sees "only local changed" and pushes the **old content over the host's newer file**, with no backup (`divergence`, `push_decision`, `sync_auto.rs` `(false, true)` arm).
- Third effect: the copy does not keep modification times (`copy_file_core` sets only the mode), so every synced file reads as locally changed. With "take the newer copy" on, a file that really changed on the host loses to the untouched local one (that loser is backed up).
- What happens on failure: the copy fails half way → the half-made tree is removed, the source is untouched, the pointer is unchanged (good). The *delete* fails half way → an error, so the pointer stays on the old, partly emptied tree while the complete copy is at the new place. The window only writes `console.error`, so the user is told nothing.
- Also: the fallback name `<leaf>-<id>` is never checked to be free. If it exists on the other drive the copy merges over it, and a failed copy then removes that whole folder.
- Local project, same flow: closed first, exclusive `mkdir`, source removed only after a complete copy. Left: a write by another program (an editor) during the copy is lost, and a source that could not be fully removed is only logged to stderr.
- Fix: take `sync_op::acquire_manual` around the move, close the project's local tabs as `renameProjectFolder` does, use `rename_dir_no_replace`, and across drives leave the original in place as `remote_unpair::keep_out` does. Show errors with `showMessage`.

### F14-19 Opening a project can write a `.git` pointer into any folder outside it, and plain git there then runs the project's program — severity: high — tier 2 (a folder the user opens) or tier 3 (a fenced agent) for launch/open, tier 4 for Move or Rename — confidence: git behaviour confirmed by script, call path read — platforms: all

- An attacker controls a project's `.git/` (an unpacked folder, or an agent inside the fence). They add `.git/worktrees/x/gitdir` holding `<home>/.git`, and `.eldrun/worktrees/w/.git` as any small file. The next app start or project open writes `<home>/.git` with `gitdir: <project>/.git/worktrees/x`. The next plain `git` in the home folder, or in any folder below it that is not a repository (a shell prompt that shows git state is enough), reads config from where the project's `commondir` points and runs its `core.fsmonitor` program, unfenced.
- Path 1, unattended: `sweep_at_launch` over **every** known project (`lib.rs:1034`), `on_project_open` (`project_runtime.rs:40`, `:74`; `commands/remote.rs:250`) → `migrate_project` (`services/brand_migration/project.rs:66`) → `rename_folder` moves `.eldrun` to the current name → `repair_worktrees` (`:164`) → `git worktree repair <paths>`.
- Path 2, a click: Move project… or Rename with the folder → `repair_moved_worktrees` (`commands/projects.rs:2007`) → the same command. This one needs no old folder.
- Why defences miss it: `git worktree repair` always also walks **all** of `.git/worktrees/*` and writes `<parent of gitdir>/.git`, whatever paths it was given. The hardened flags and `GIT_COMMON_DIR` do not affect that. `git_guard` protects `config`, `hooks` and `commondir` of the repositories it finds, not a new folder under `.git/worktrees/`, and `.eldrun` is an ordinary project folder.
- Shown by `worktree_repair.sh` with the app's main flags: the outside `.git` file appears in both shapes, also when the repair itself exits 1, and a plain `git status` in a subfolder ran the planted program. An existing `.git` **folder** is left alone; an existing `.git` **pointer file** (another worktree or submodule) is overwritten. The app's own hardened `git status` there did not run the program.
- Preconditions: the target folder exists, has no `.git` folder and is writable by the user; `.tabtivity` is absent at that moment for path 1 (true for a fresh folder; an agent can rename it); the user runs plain git there. Not checked: the bundle import (whether `.git/worktrees` and `.eldrun` survive it), and a real fenced agent performing the rename.
- On connect the same repair runs in the host's shell script (`remote_script`, `project.rs:354`), so a project on the host can do this to the host account.
- Not in the threat model. Row 595 calls the launch sweep "Status-only", which is false: it renames, edits `info/exclude`, moves refs and runs this repair.
- Fix: before any `worktree repair`, read each `.git/worktrees/*/gitdir` through `home_io::read_record` and skip the repair when one names a folder outside the project whose `.git` is not already a pointer back to that entry. Better, write the two files for the app's own worktrees directly and never call the command.

### Recorded gaps, re-checked

- **143 — still open, as recorded.** `resolveAll` sends `relPath: ""` with `relPaths` for pull and push (`stores/remote/sync.ts:686`, `:690`). No version is checked on either side, and unknown arguments are ignored by a backend that predates the list. The current backend is right: `Some(paths)` never falls back to the walk (`commands/sync.rs:1781-1795`), and an empty list returns early in the window. In a release both halves ship together, so this needs a hot-reloaded window over an older backend. The same call shape prices the transfer (`sync_transfer_preview`), so the dialog of such a backend shows the whole-project numbers. Fix: send a `relPath` no file can have when `relPaths` is set, so an old backend fails.
- **150 — still open, and it needs no click.** `quote::posix` writes `'` as `'\''`. In fish, `\'` inside single quotes is an escape, so a file named `n\';<command>;#` ends the quote and runs the command. `fish_quote.py` models this from fish's documented rules; fish is not installed here and was not run. Chain: a fenced local agent creates the file, byte-sync sends it, the agent commits it with other content; the fast-forward on the host is refused; git prints the name unescaped (checked with git 2.53.0); `retry_ff_clearing_identical` sends it in `rev-parse` and `hash-object` (`git_peer.rs:2333-2337`). The batched probe is POSIX-only, but its failure falls back to one command per read, so lockstep does work on a fish host. Runs as the host login. `host_sh` already wraps tmux scripts in `sh -c`, but refuses single quotes. Fix: quote so that both shells agree, writing a backslash outside the quotes (`'n'\\\''…'`) in `ssh_exec::shell_quote`.

### Threat-model rows to change

- Row 595: not "Status-only" (F14-19). Row 597: add that a host can make an untracked file ignored first (F14-1, case E). Rows 598 and 610: "never `.git/`" is false on macOS and Windows (F14-2). Row 713: "the folder-rename `worktree repair` is hardened too" is true for programs, not for where it writes (F14-19).
- Missing: a row for Move project… (F14-18).
