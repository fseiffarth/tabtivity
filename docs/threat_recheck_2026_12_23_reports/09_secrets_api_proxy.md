# 09 secrets_api_proxy — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`, `develop`, clean tree. Paths are under `src-tauri/src/` unless they start otherwise.

## Coverage

**Read whole:** `services/api/api_proxy.rs`, `services/api/api_proxy/runtime_route.rs`, `services/api/api_proxy_port.rs`, `commands/credentials.rs`, `commands/git_hosting.rs`, `services/git/git_credentials.rs`, `services/agent/{keychain_shim,copilot_auth,claude_token,agent_exec,antigravity_login}.rs`, `services/agent/agent_auth/file_store_env.rs`, `services/copilot/credentials.rs`, `mobile-web/src/{secrets,secretsCore,authStore}.ts`, `src/lib/keyring.ts`.

**Whole apart from tests or a stated part:** `services/server/vault.rs` (1–779), `services/server/vault/rotation.rs`, `services/ai_switch.rs`, `services/model_allowlist.rs`, `services/local_runtime/launch.rs` (from 150), `services/local_runtime/runtime_key.rs`.

**In part:** `services/agent/agent_api_keys.rs` (1–1760 of 2792), `services/loopback_owner.rs` (1–820 of 1315), `services/remote/remote_credentials.rs` (1–720), `services/remote/ssh_common.rs` (askpass guard), `services/remote.rs` (830–960), `services/sandbox.rs` (395–490, 855–885), `services/git/{git_hosting,git_hardened,git_guard,github_api,git_ci}.rs`, `services/exec_trust.rs` (1–560), `commands/{git,git_pull,git_publish,git_fork,projects,project_transfer,caldav}.rs`, `services/mcp/{git_push_mcp,web_lane}.rs`, `services/api/{api_meter,api_usage}.rs`, `services/agent/{agent_auth,agent_home,claude_otel}.rs`, `services/tmux_local.rs`, `services/session_mux/tmux.rs`, `services/launch_prep.rs`, `services/openvpn.rs`, `services/calendar/caldav.rs`, `services/server/{secrets,agent_keys}.rs`, `services/copilot/process.rs`.

**Grep only:** `services/local_runtime/{host_spawn,process}.rs` (how the key travels), `services/mobile_control/*` (file modes of secrets), mail and `mail_crypt.rs` password storage, `commands/crash.rs`, `services/pty_log.rs`.

**Not read:** `services/api/api_prices.rs`, `services/local_runtime/http_local.rs`, `services/server/{daemon,oidc,mod}.rs`, `tests/server_secrets.rs`, `commands/ssh.rs`, `services/tab_archive.rs`, `brand_migration` keyring move. Out of time, or another reviewer's main area. No claim is made about them.

**Synthetic checks** (`work/09/`, git 2.53.0, temporary HOME, made-up tokens, loopback only):

| Script | Shows |
|---|---|
| `nested_repo_status.sh` | a nested repo's filter runs at the app's exact `status`/`diff`/`add -A` command shape |
| `http_config.sh`, `mitm_proxy.py` | repo `http.*` keys send the token to another proxy |
| `repo_exec_keys.sh`, `cookie_server.py` | cookie file overwrite; `gpg.ssh.defaultKeyCommand` on commit |
| `gc_hook.sh`, `gc_hook_ff.sh` | `gc.recentObjectsHook` on commit, fetch and `merge --ff-only`, hooks off |
| `sub_alt.sh` | `core.alternateRefsCommand` on fetch. Stopped by hand later, at its submodule-fetch step, because the stand-in program waited for input; that step gave no result |
| `gh_commondir.sh` | which repo the GitHub CLI (2.46.0) picks with a planted `commondir` |
| `nested_repo_fetch.sh` | **no result**: a nested bubblewrap is refused in this session, so the agent half never ran |

Nothing was run against the live app. No build, test or gate was run (forbidden by the brief).

## New findings

Reviewer 12 (`12_git.md`) found F09-1, F09-2 and most of F09-4 too. I reached them separately and looked at that report only afterwards; merge them.

### F09-1 A nested repo's own config runs a program on the host at the background `git status` — severity: high — tier 0 once an agent has run in the project, tier 2 for a received folder — confidence: confirmed at git level, not run in the live app — platforms: all (same as F12-1)

- **What the attacker does:** a fenced agent runs `git init lib` in the project, commits a file and `* filter=x` in `lib/.gitattributes`, sets `filter.x.clean=<program>` in `lib/.git/config`, stages `lib` in the outer repo (a gitlink) and touches the file. The outer `.git/config` is never written.
- **Path:** the switcher's dirty poll, every 12 s for the project on screen (`src/stores/gitDirty.ts:87`) → `git_dirty_probe` (`commands/git.rs:278`) → `git_status_probe_selected` (`commands/git.rs:125`) → `status --porcelain --branch` → git runs its own `status` inside `lib` → the filter, unfenced, as the user.
- **Why the defences miss it:** `sanitize_repo_git_config` (`services/git/git_hardened.rs:398`) cleans only the config files of the repo found from the working directory. `git_guard::guard_paths` (`services/git/git_guard.rs:60`) binds the roots, the start folder and app worktrees, not repos made later. `core.hooksPath=` and `core.fsmonitor=false` do not cover filters.
- **Shown:** the program ran at every poll, with the outer config unchanged. Not shown: the agent half inside a real fence (read from `git_guard.rs`, whose module text says the git dir stays writable).
- **Impact:** fence escape and code execution as the user; everything in this report's area (keychain, tokens) follows from it.
- **Fix:** add `--ignore-submodules=dirty` (or `all`) after `status`/`diff` in `git_hardened::git_args`. Tested: `-c diff.ignoreSubmodules=all` is **not** enough, a tracked `.gitmodules` with `ignore = none` overrides it. `add -A` also ran the filter and needs its own answer (sanitize the configs of nested repos, or refuse).

### F09-2 Repo-scope `http.*` settings send the stored git token to an attacker's proxy — severity: medium — tier 4 (Fetch, Pull, Push), tier 3 through an agent's `git_push` — confidence: confirmed at git level — platforms: all (same as F12-6)

- **What the attacker does:** ships a folder or project bundle whose `.git/config` keeps the genuine remote URL but sets `http.proxy` and `http.sslVerify=false` (or the `http.<url>.` form).
- **Path:** `GitAuth::git_args`/`apply_env` (`services/git/git_hosting.rs:118`, `:135`) → `exchange_local` (`commands/git.rs:1211`), `fetch_local` (`commands/git_pull.rs:339`), `ls_remote_raw_within` (`services/mcp/git_push_mcp.rs:648`). git answers the genuine origin, through the attacker's proxy.
- **Why the defences miss it:** the token is scoped to its origin, and the origin is right. `is_exec_config_key` (`services/exec_trust.rs:324`) and `repo_rewrites_urls` (`git_push_mcp.rs:580`) know `url.*.insteadOf` only; `HARDENED_CONFIG` (`git_hardened.rs:76`) pins no `http.*`. The agent lane calls `ls-remote` with the token while planning, before any card.
- **Reach:** a bundle import unpacks `.git` whole, config included (`commands/project_transfer.rs`, `extract_section` at 2522, called from `import_project_export_blocking` at 2762). A plain clone does not carry config. A fenced agent cannot edit a guarded config, but can write one in a repo it makes itself; the push lane refuses a `.git` that was not there at spawn (gap 19).
- **Shown:** the made-up token arrived at the loopback proxy for `fetch` and for `ls-remote -- <url>`. With `http.proxy` alone the certificate check stopped it.
- **Fix:** refuse a token-bearing call when `--local` or `--worktree` config sets any `http.*` or `remote.*.proxy*` key (extend `repo_rewrites_urls` and use it in all three places). Pinning `-c http.sslVerify=true` does not help: a URL-scoped repo key still won in the test.

### F09-3 `http.cookieFile` with `http.saveCookies` lets a fetch overwrite any file of the user — severity: medium — tier 4 — confidence: confirmed at git level — platforms: all

- **What the attacker does:** the received repo sets `http.cookieFile=<path>` and `http.saveCookies=true`, with the attacker's own server as remote. No token is needed.
- **Path:** the same calls as F09-2. git writes the cookie jar over the named file, with cookie values the server chose.
- **Why the defences miss it:** no question is asked, since neither key is in `is_exec_config_key`; they name a file, not a program.
- **Impact:** in the test a `.profile` in a temporary HOME was replaced, and sourcing it ran a command. So: data loss at once, code execution at the next login shell.
- **Fix:** the F09-2 refusal, applied to every network verb and not only when a token is attached. Listing `http.*` in `is_exec_config_key` would at least ask.

### F09-4 `exec_trust` does not know three keys that name a program — severity: medium — tier 4; tier 1 through lockstep (that part plausible) — confidence: confirmed at git level — platforms: all (overlaps F12-5)

- **Keys:** `gpg.ssh.defaultKeyCommand` (with `commit.gpgSign=true`, `gpg.format=ssh`) ran on commit. `core.alternateRefsCommand` (with an alternates file) ran on fetch. `gc.recentObjectsHook` (with `gc.auto=1` and a short `gc.pruneExpire`) ran from automatic maintenance after commit, fetch and `merge --ff-only`, with hooks switched off.
- **Path:** Commit (`commands/git.rs:501`), Fetch (`git_pull.rs:339`), and lockstep's unattended `merge --ff-only` (`services/git/git_peer.rs:1962`, `:2285`), which has no gate because it counts as hookless.
- **Why the defences miss it:** none of the three is in `is_exec_config_key` (`exec_trust.rs:324`), so the user is never asked. The first and third are also missing from `SHARED_PROGRAM_KEYS` (`git_hardened.rs:328`), so a hub-shared project's fail-closed check passes them.
- **Not verified:** lockstep running in an imported mirror with its hostile config intact; the bundle does carry the mirror's `.git`.
- **Fix:** add the keys to both lists; pin `gc.auto=0` and `maintenance.auto=false` in `HARDENED_CONFIG`, as the checkpoint command already does (`git_hardened.rs:771`).

### F09-5 The scaffold commit runs repo-configured signing programs without the question — severity: low — tier 4 (extend a local project to a remote) — confidence: plausible — platforms: all

- **Path:** `git_scaffold_commit` (`commands/projects.rs:3732`) runs `commit` hookless and without `exec_trust`. Its comment says the config may be agent-written.
- **Why the defences miss it:** `commit.gpgSign` with `gpg.program` or `gpg.ssh.defaultKeyCommand` is not a hook.
- **Not run:** this exact command. Inferred from the code and the F09-4 commit test. It needs an existing repo with no commit yet.
- **Fix:** add `-c commit.gpgSign=false`, as in `git_hardened.rs:771` onwards.

### F09-6 Changing visibility acts on whichever repo the agent-writable `.git` names — severity: medium — tier 4 — confidence: repo selection confirmed with the GitHub CLI; the visibility call itself not run — platforms: all (F12 notes it as low)

- **What the attacker does:** a fenced agent creates `.git/commondir` pointing at another git dir whose remote is a different repo of the same account.
- **Path:** `local_set_visibility` (`commands/git_publish.rs:743`) runs `repo edit --visibility … --accept-visibility-change-consequences` (`:152`) in the project folder with the account token.
- **Why the defences miss it:** no `pin_common_dir`, no repo argument, no host variable. `local_publish` does pin for GitHub (`:831`).
- **Impact:** "make public" can publish another private repo; "make private" can leave the real one public while the app records it as private.
- **Related, plausible only (GitLab CLI not installed here):** no host variable is set, so the CLI may send its token to a host the repo names; `cli_token` (`services/git/git_hosting.rs:281`) returns a project's own token without checking which host it is for.
- **Fix:** read the remote through the hardened builder, pass `OWNER/REPO` and the host explicitly, call `pin_common_dir`, and name the repo in the confirm.

### F09-7 The crash clean-up of a lost proxy port misses some tabs (gap 50) — severity: low — tier 0 after a crash — confidence: confirmed in code — platforms: Linux with tmux

- **Path:** `names_port` (`services/api/api_proxy_port.rs:94`) looks for the port only in the three base-URL variables. OpenCode with a custom endpoint has it only inside its inline config, because `agent_api_keys.rs:1371` removes the base variable. Runtime tabs of OpenCode, Codex and Vibe keep it in inline or file config (`services/local_runtime/launch.rs`).
- **Impact:** if another local user holds the remembered port after a crash, those sessions are not ended and send their conversation and a dead token there.
- **Fix:** record the port with each keyed session, or match the proxy address anywhere in the session's environment, plus the config-file cases.

### F09-8 A Copilot token written by an agent becomes the app-wide sign-in when none is stored — severity: low — tier 3 — confidence: confirmed in code — platforms: Linux, macOS

- **Path:** `process_config` → `should_adopt(None, …)` returns true (`services/agent/copilot_auth.rs:197`) → stored in the keychain → given to every scope's Copilot by `inject_env`.
- **Impact:** other projects' Copilot prompts run on an account the attacker can read. A stored valid token is never replaced.
- **Class:** the same as gaps 135 and 178, which do not mention Copilot.
- **Fix:** adopt only after the user confirms the login name (`github_login` already fetches it).

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 16 | fixed | holds | `git_hardened.rs`, `exec_trust.rs` |
| 26 | fixed | holds | `services/calendar/caldav.rs`: origin rule checked at each hop, http refused |
| 42 | fixed | holds | adoption checks in `agent_auth.rs` |
| 50 | fixed | **incomplete** | F09-7 |
| 94 | fixed, with residual | unchanged | `agent_auth.rs` |
| 134 | open | open | Claude's credentials file is adopted whole |
| 135 | open | open; also applies to Copilot | `account_of` knows Codex only; F09-8 |
| 156 | fixed | holds | custom endpoints in `api_proxy.rs` |
| 157 | fixed | holds | `sudo -k` in the phone script |
| 162 | fixed | holds | `loopback_owner.rs` (Linux only, as recorded) |
| 163 | recorded | holds | read in code |
| 170 | open | open | the endpoint's owner is judged at spawn only |
| 174 | open | open | `vet_for_tab` |
| 176 | fixed | holds | read in code |
| 178 | open | open | Vibe login adoption unchecked |
| 179, 180 | recorded | not re-checked in code | only the entries were read |

Other gaps read in the model (4, 8, 9, 18, 48, 66, 74, 79, 114, 171) were used as background; I give no fresh verdict on them.

## Threat-model rows that are stale, false or missing

- **Row 595, Background git (✅):** false for nested repos (F09-1). Should be ⚠️ at least.
- **Row 713, Commit/Push/Pull:** claims repo-configured programs are fingerprinted; three keys are not (F09-4), and `http.*` is not mentioned. It also lists fetch among the ungated calls, while `fetch_local` does pass the gate.
- **Row 597, Lockstep:** lists sanitizer, fsmonitor and hooks; automatic maintenance is missing (F09-4).
- **Row 682, Agent push lane:** `http.*` missing (F09-2).
- **Missing:** a row for the local visibility change, and Copilot in gap 135.

## Invariants checked

| Invariant | Result |
|---|---|
| Passwords not persisted by default, keyed by host/target | holds in `remote_credentials.rs`, CalDAV; mail by grep |
| Auto-connect never prompts | the saved-password read never asks a locked store (`services/remote.rs`, `remote_credentials::get`); VPN side not re-traced |
| Agent logins shared only through `agent_auth` | holds; Copilot uses its own keychain entry |
| Git verbs never run bare | holds for `git`; the provider CLIs in `git_publish.rs` run git themselves, unhardened (F09-6) |
| Project code on the host gated by `exec_trust` | **violated:** F09-1, F09-4; F09-5 plausible |
| `open_apps`, commands and places come from the registry | holds where read: bundle import keeps an allowlist only |
| Fence fails closed | not my area; not checked |

**Checked and holding:** proxy refuses any `Origin`, needs an exact `Host`, binds each token to its tab and scope, allowlists paths and queries, follows no redirect, logs no secret. An agent sees only a per-tab proxy token, never the real key. Container secrets ride as bare `-e NAME`, not on the command line. The ssh askpass script holds no secret and answers only password prompts. OpenVPN credential files are written owner-only and removed. Phone pairing files (`devices.json`, invite, push key) are written `0600`. Vault rotation commits by one rename and can be finished or undone after a crash. The device signs only a nonce whose shape it checked.

## Hardening notes (not vulnerabilities)

- `api_proxy.rs` 1995–2004: a client-sent `anthropic-workspace-id` passes when no workspace is stored; `x-goog-user-project` is not in the dropped headers.
- `loopback_owner` accepts a listener owned by root.
- `git_credentials` keychain reads have no lock check or timeout, and sync commands call them.
- With tmux older than 3.2, some secrets ride the command line (documented; API keys are refused there).
- `is_secret_exec_env` (`services/sandbox.rs:405`) does not list the Copilot, Claude-token or custom-endpoint carriers. I found no path that puts them in a container tab today; adding `tmux_local::SECRET_ENV` would keep it that way.

## Second pass

HEAD unchanged (`cdc8abfad`). Paths are under `src-tauri/src/` unless they say otherwise. Read-only; nothing was built or launched.

### Coverage of this pass

- **Read whole (non-test code):** `services/api/api_proxy.rs`, `api_proxy/runtime_route.rs`, `services/local_runtime/http_local.rs`, `services/server/{daemon,oidc,mod}.rs`, `tests/server_secrets.rs`, `commands/ssh.rs`, `services/tab_archive.rs`, `services/brand_migration/keyring.rs`, `services/mail/mail_crypt.rs`.
- **Read in part, for the credentials:** `services/mail/mail_engine.rs` (password type, errors, TLS, login, pool, SMTP), `commands/mail.rs` (store opening, accounts, encryption, test, forget), `services/mail/{mail_pgp,mail_store,mail_rekey}.rs`, `commands/caldav.rs` (60–500), `services/calendar/caldav.rs` (credentials, client, redirect rule), `services/remote/remote_credentials.rs`, `services/openvpn.rs` (credential files, phone script, management password), `services/connect.rs` (1–140), `services/agent/agent_fence.rs` (mounts, masks, Seatbelt profile).
- **Not read:** `api_proxy/tests.rs` and `runtime_route/tests.rs`; in `agent_api_keys.rs` 1760–2792 only the test names (it is all tests); the arithmetic of `api_prices.rs` past line 110 (price tables, no secret and no I/O found by search); `mail_crypto.rs`; the calendar store (it holds no login). `services/mail/mail_thunderbird.rs` reads address books only, no saved logins (first 80 lines and a search).
- **Not live:** nothing here was run in the app. macOS and Windows statements are from code.

### Corrections to the first pass

- "Binds each token to its tab and scope" was too strong. The grant **records** tab and scope, but the handler checks only the provider (`api_proxy.rs:1892–1896`). Nothing compares the caller's scope.
- "The real key is never seen by an agent" holds for **API keys only**. Claude, Copilot and every CLI with a login file hold a real credential inside the fence, and so does a tab on an oMLX server of this Mac (table 1).
- Mail password storage was by search only; it is now read and holds, apart from F09-9 and F09-10.
- Gaps 179 and 180 were "not re-checked"; both are now confirmed still open (below).

### New findings

### F09-9 A second copy of the app with its own state folder overwrites the only key of the first copy's encrypted mail store — severity: medium (data loss, no attacker needed) — tier 4 — confidence: confirmed in code, not run — platforms: Linux with the sandbox launcher; all, for a state folder set aside and restored later

- **What happens:** the user opens Mail in the sandboxed dev window (`start-tabtivity-dev-sandbox.sh`). The daily window's mail store can never be opened again.
- **Path:** the sandbox has a new state folder but the same OS keychain (its header says so, lines 14–15). Opening Mail calls `store_of` → `open_unencrypted_or_enable` (`commands/mail.rs:472`). With no `mail.db` there, it enables encryption without asking (`:507`) → `enable_with_keychain` (`services/mail/mail_crypt.rs:987`) → `write_keychain_kek` (`:999`). That writes a new random key to the fixed entry `mail:store-key` (`services/remote/remote_credentials.rs:139`) and does not look whether one is there.
- **Why the defences miss it:** `is_enabled` and the "sealed leftovers" check look only at the own folder. The comment in `remote_credentials.rs` assumes that a second installation has its own keychain.
- **Same cause:** "Reset encryption" in the sandbox deletes the entry (`forget`, `:1162`). A first start with an empty state folder, followed by restoring the old folder from a backup, loses the key as well.
- **Impact:** the message cache can be fetched again. The account list, filters, address book, drafts and the **OpenPGP private keys** cannot; the app has no secret-key export (`mail_pgp.rs`, comment on `keyring_plaintext`).
- **Fix:** name the entry after the store (a random id kept in `key.json`, the old name still read), and refuse to replace an existing entry without a question.

### F09-10 The unsaved CalDAV password follows a changed server address; the mail "Test" button has the same fault — severity: low — tier 4 — confidence: confirmed in code — platforms: all

- **What the attacker does:** runs a lookalike host with a valid certificate; the user edits an existing account to that address (a typo, a mail telling them the server moved) and leaves the password field empty.
- **Path, calendar:** session passwords are kept by account id (`commands/caldav.rs:145`). `caldav_account_upsert` does not drop one when the address changes. The next sync builds the login with the **new** address as its allowed origin and sends the old password. "Find calendars" does it before saving (`:459`, with the account id sent by `CalDavAccountDialog.tsx`). With "Save password" ticked, the password is also filed under the new host (`:322`).
- **Path, mail:** `mail_account_test` (`commands/mail.rs:2103`, `:2112`) looks the session password up by id and probes the edited, unsaved host.
- **Why the defences miss it:** this is `todo/group-j-mail.md` item 851, marked fixed. The fix (`server_changed`, `commands/mail.rs:1479`) covers saving a mail account only. Passwords saved in the keychain are safe, because their entry names the host.
- **Fix:** store the entry name (user, host, port) beside the session password and return it only when it matches; use that one lookup in both modules.

### F09-11 The app's own logs show every fenced agent the names, paths and errors of all other projects — severity: low — tier 3 — confidence: confirmed (seen from inside this session's fence) — platforms: Linux; macOS from code

- **What the attacker does:** an injected agent in any project reads `crash.log` and the frozen dev build's log.
- **Path:** `diagnostic_logs` (`services/agent/agent_fence.rs:1632`) mounts both read-only over the state mask (`:1670`; macOS `:2781`). The scope is not considered: the assistant's fence and the agent of any other project get them too. Both files were readable in this session, while `settings.json` was masked as intended; the logs name dozens of project folders of other scopes.
- **What is in them:** panic text, and in it up to 256 bytes of the string a bad slice was in; unhandled frontend errors up to 2,000 characters (`commands/crash.rs:10`); all backend error lines in the dev log, for example mail sending errors with the server's words. A search for common token shapes in the two files found **none**.
- **Impact:** project names (those of local-models-only projects included), folder names, host names and server texts reach a cloud agent of another project. No password path into them was found.
- **Not in `docs/threat_model.md`.** `docs/context/agent_authority.md` records it as intended for Linux, and wrongly says the macOS profile hides both.
- **Fix:** give an agent only a filtered copy (process events, no project ids, paths or error text) or show the files only to the root console; never to the assistant or beside a local-models-only project.

**Adds to F06-5 (crash dumps readable in the fence):** the impact is larger than stated there. On this machine `/var/crash` holds a dump of the **desktop's keyring daemon**, owned by the user with mode 0640. Such a dump can contain every unlocked keychain secret, so all "no" answers in table 1 fail there. Names and modes were listed; no dump was opened. The desktop app does not switch its own dumps off; the server daemon does (`services/server/daemon.rs:315`). I would rate F06-5 medium.

### Gaps 179 and 180

- **179, open, text accurate.** `completion_endpoint` judges the address once (`commands/ollama.rs:3823` onwards); then comes `model_queue::wait` (`:4066`); then the request goes to the judged address with no second look. The second round of the loop, after a refused fill-in request, reuses the address and waits in the queue again.
- **180, open, text accurate.** `launch` → `launch_with` (`services/local_runtime/host_spawn.rs`) checks the port's owner at each spawn, restore and reattach. The key then sits in the environment of the CLI on that machine, and nothing checks again. The relay used by local tabs rechecks every 60 s.

### The API proxy: exact answers

| Question | Answer |
|---|---|
| Where it listens | `127.0.0.1` only, last port or a free one; 64 sockets; 32 MiB per body, 256 MiB in all |
| Checks, in order | known route; no `Origin` header at all and exactly one `Host` equal to `127.0.0.1:<port>` (`api_proxy.rs:1888`); token live and made for this provider (`:1892`); method and path on the provider's list; query on the list; budget. The real key is read only after that |
| Token carriers | `x-api-key`, `x-goog-api-key`, `Authorization: Bearer`, `key=`. A repeated header is refused; all given values must agree (`:1736`) |
| Peer check | **None.** Any local process that has the token may use it. It is documented (module text, lines 72–78). The token is 32 random bytes, kept in memory only |
| What a fenced agent holds | the proxy token, never the real key |
| One scope's token for another scope's key | There are no keys per scope: one key per provider for the whole app. A token works for its own provider, whoever presents it, and for no other provider, custom slot or runtime |
| When it ends | tab end, tmux session end, key removed, app exit |
| Where the real key may go | three fixed HTTPS hosts (`upstream_host`, `:132`); a custom endpoint from `settings.json` (masked in the fence, checked again at each use; HTTPS, or plain HTTP to loopback with the listener's owner judged on Linux); the server's own broker on loopback; a runtime's key only through the app's own forward socket. **Never an address from a project.** No redirects are followed |
| Answers | cookies and hop headers dropped; a provider's 401 replaced by the app's own words. A custom endpoint that echoes request headers in another answer would show its key to the agent (hardening note) |

### Table 1: secrets at rest, and whether a fenced agent can read them

Linux decision points, all in `services/agent/agent_fence.rs`: the user's home is replaced by the scope's own (`:1572`), `/run` (session bus, keychain and ssh-agent sockets) and `/tmp` are empty (`:1557–1560`), the whole state folder is masked last (`mask_state`, `:1658`), kernel keyring calls are refused by a filter (`:1353–1510`). "No" below means no through these. **macOS:** the home, with the state folder in it, is read-denied, but the login keychain service stays reachable (model row 672, recorded). **Windows:** no fence, so every row reads "yes". **Host session:** unfenced, reads everything. Keychain entries are also cached in the kernel keyring on Linux, readable by any *unfenced* process of the user.

| Secret | Where at rest | Mode | Fenced agent can read it? |
|---|---|---|---|
| API keys, custom endpoints included | keychain, `agent-key:<provider>` (`agent_api_keys.rs:187`) | keychain | no; gets a proxy token |
| Runtime keys (saved) | keychain, `runtime-key:<id>` (`runtime_key.rs:35`) | keychain | connected machine: a local tab no (relay token), a host tab's unfenced CLI yes. **oMLX on this Mac: yes**, a fenced tab on it gets the saved, long-lived key (`local_runtime/launch.rs:703`, `:770`) |
| Per-start key of a local runtime | memory of the app and the server | none | a tab started on that runtime gets it (`local_runtime/launch.rs:703`) |
| Web search key | keychain, `web-search:<provider>` | keychain | no; the web lane calls for it |
| Git hosting tokens | keychain, `token:global` or `token:<project>` (`git_credentials.rs:21`) | keychain | no; but see F09-2 |
| Cargo registry token | user's `~/.cargo/credentials*` | the user's | no, masked (`:1318`), unless the user's setting allows it |
| Mail passwords | keychain, `mail:imap:…`, `mail:smtp:…`; else memory (wiped on drop) | keychain | no. There is no mail OAuth in the app: such accounts are refused |
| Mail store key | keychain, `mail:store-key`; or passphrase (Argon2id); on a server from the vault | `mail/key.json` 0600, wrapped | no |
| OpenPGP private keys | `<state>/mail/pgp.json`, sealed | 0600 | no |
| Calendar passwords | keychain, `caldav:<user>@<host>`; else memory as a plain string, not wiped | keychain | no. No calendar OAuth either |
| SSH password or key passphrase | keychain, `ssh:<user>@<host>:<port>` | keychain | no |
| VPN password, key passphrase, user name | keychain, `openvpn:`, `openvpn-key:`, `openvpn-user:` | keychain | no |
| VPN files during a connect | `<state>/openvpn/*.auth`, `*.pass`, management password | 0600, first two removed after use | no |
| Phone devices (public keys), invite (hash), host key, push key | `<state>/mobile-control/` | 0600 | no |
| Phone and browser session tokens | memory only | none | no |
| Browser sign-in token | `<state>/mobile-control/web-client.token` | 0600 | no |
| Key of this computer at a server | `<state>/connect/device.key` | 0600 | no |
| Local control tokens (Windows pipes) | `*.token` beside the socket name | owner only | Windows has no fence |
| App lane (MCP) tokens | memory; on disk only SHA-256 (`root_mcp_reattach.rs:11–14`) | state file | each tab holds its own, by design |
| VM egress token | `<state>` VM folder, `proxy.token` | 0600 | no; the guest holds it by design |
| **Copilot token** | keychain, `agent-token:copilot` | keychain | **yes, the real token**, in a Copilot tab of any scope (`copilot_auth.rs:227`) |
| **Claude long-lived token** | keychain, `agent-token:claude` | keychain | **yes, the real token**, in a Claude tab when no shared login exists (`claude_token.rs:252`) |
| **CLI login files** (Claude, Codex and others) | `<state>/agent-auth/<cli>/`, and a copy in every scope's home | 0600, folder 0700 | store no; **its own home's copy yes**, any CLI of that scope, not only the owner |
| **Tokens exported in the shell that started the app** | the app's environment | none | **yes**: the fence does not filter the environment (`terminal/mod.rs` `build_command`; recorded backlog, model line 797) |
| Server vault key | kernel persistent keyring; device wraps in `<state>/secrets/` | 0600 | no |
| Secrets sealed by the vault (a server's keychain) | `<state>/secrets/` | 0600, sealed | no |
| Server sign-in binding | control folder, no secret in it | 0600 | no |

### Table 2: secrets handed to a child process

No secret on a command line was found, except the recorded case of tmux older than 3.2.

| Secret | Child | How | Fenced? |
|---|---|---|---|
| Proxy token | agent CLI | environment, under a carrier name; `agent_exec` renames it | yes (Host session: no) |
| Same, through tmux | tmux client, then the pane | environment through `update-environment` (`tmux_local.rs:473`) | the client no, the agent yes |
| Copilot token, Claude token | agent CLI | environment | yes (Host session: no) |
| Claude token to a remote tab | ssh client → remote shell | environment, `SendEnv` of an `LC_*` name (`ssh_exec.rs:1840`) | no; the remote agent is unfenced |
| Runtime key to a host tab | ssh client → remote CLI | the same way (`ssh_exec.rs:1872`) | no |
| Lane (MCP) tokens | agent CLI | environment; config files name only the variable | yes |
| Container tab secrets | `docker exec` client | the client's environment, bare `-e NAME` (`sandbox.rs:405`, `:425`) | the client no; the agent is in the container |
| Host's exported provider keys | container agent | same way, from the app's environment (`sandbox.rs`, `host_auth_env`) | container |
| Git token | `git` | environment plus an inline helper limited to one origin (`git_hosting.rs:118`, `:135`) | **no**, and repo config applies: F09-1, F09-2 |
| Git token | GitHub or GitLab CLI | environment (`commands/git_publish.rs:753`, `:833`, `:850`; `commands/git_fork.rs:308`) | no: F09-6 |
| SSH password | `ssh` → askpass script | environment; the script holds none (`commands/ssh.rs:586`). Old Windows OpenSSH: `sshpass -e`, environment (`:620`, `sftp.rs:301`) | no. A password goes only to a host whose key was accepted (`:514`) |
| Saved SSH or VPN password, "paste" | login terminal | typed into the terminal, only one the backend itself started for that login (`commands/credentials.rs`) | no |
| VPN secrets | `openvpn` as root | 0600 files, path on the command line | no |
| Local runtime key | model server | environment (`local_runtime/process.rs:738`; trial run of managed oMLX `install/omlx/trial.rs:370`) | no (recorded: runtimes run unfenced) |
| Browser sign-in link | the browser | address on the command line: a signature, one use, ten minutes, not the token | no |
| Server administrator's secrets | `serverd` | standard input (`server/daemon.rs:332`) | no |

### Table 3: places a secret could leak to, and what scrubs them

| Place | Can carry | What protects it |
|---|---|---|
| `crash.log`, dev build log | error texts, paths, host names | length limit only, **no scrub**; readable in every fence: F09-11 |
| Core dumps | all memory | none on the desktop: F06-5 and the note above; daemon has them off |
| `pty.log` | program name, resumed session id | no command line by construction; masked in the fence |
| Server journal | state words, error texts | values never formatted; sign-in errors drop the address (`oidc.rs:179`) |
| Mail errors | server's words | passwords cannot be printed (`Password` has no text form); no login echo path found |
| Calendar errors | host name, HTTP status | password only in a header, hidden in debug output |
| SSH errors | ssh's own text, refused prompt | the password never enters the text; no scrub |
| Git output shown in the window | git's text | no scrub by the app; git itself hides passwords in addresses in its own messages |
| Git output given to an agent | git's text | exact tokens, known prefixes and address passwords replaced (`git_push_mcp.rs:306`) |
| Phone: commands, tool details | command lines, output | `shell_mask`, a heuristic by its own words |
| Tab archive | the tab's saved command, folder, session id and extra fields | 0600, state folder, 500 entries, read back through the layout's sanitizer. That sanitizer's drop of saved environments was in the first pass's area |
| Project bundle | `.git/config` with an address password, project `.env` files, conversations if ticked | keychain secrets never travel; conversations are off by default with a warning; **`.git/config` is not scrubbed** |
| Chat and session export | whatever the conversation shows | no scrub found (by search); a user action with a file dialog |
| Old-name keychain move | copies an entry to the new name; the old one stays | "forget" clears both; no prompt while locked. Holds |

### Hardening notes from this pass (not vulnerabilities)

- `mail_crypt::rewrap` to keychain mode replaces the keychain key **before** the new `key.json` is written: a full disk in between loses the store. Nothing calls it today.
- "Reset encryption" while the key is unreadable moves the sealed files aside "to be put back by hand", then deletes the keychain key. For a keychain store the set-aside files can then never be opened.
- `commands/caldav.rs` keeps session passwords as plain strings, not wiped like mail's.
- `server/oidc.rs` and `calendar/caldav.rs` read a whole answer before they check its size (F18-8 has the calendar half).
- Runtime key: off Linux no owner check stands before a saved key is sent on loopback (recorded: 174).

### Threat-model changes suggested

- Add a row for the app's logs in the fence (F09-11) and correct the macOS sentence in `docs/context/agent_authority.md`.
- Add a row for the shared keychain entry of the mail store (F09-9).
- The rows on agent credentials should say in one place which CLIs hold a **real** credential and which a proxy token.
