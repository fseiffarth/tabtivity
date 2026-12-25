# 19 server mode (hosted plan, gateway, daemon, sharing, browser client) — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`. Read-only review. Server mode has never been run live (`docs/server.md`, "Live runs owed"), so "confirmed" below means confirmed by reading or by a synthetic check, never against a running server.

## Coverage

**Files read whole:** `src-gateway/src/`: `lib, config, cookie, policy, server, proxy, wire, rate, statics, oidc, oidc_wire, helper, names, db, audit, units, broker, hub, hub_wire, acl, calendars, cal_wire, sudoers`, `bin/gateway`, `bin/admin_helper`; `keeper` (without tests); `src-serverd/src/main.rs`; `src-core/src/sync.rs`; `src-tauri/src/services/server/{mod,daemon,secrets,vault,vault/rotation,share}.rs`, `agent_keys.rs` (without tests); `services/{connect,tauri_host,model_allowlist,pick_grants}.rs`; `services/mobile_control/{limits,web_client}.rs` and `core_dispatch.rs` (without tests); `mobile_control/host/server_bridge.rs`, `server_bridge/helpers.rs`; `commands/{share,shared_calendar,connect}.rs`; `src/lib/transport/{wsClient,bridgeSocket,browserHidden,saveToDevice,clientAdapters,installWeb,dialogAdapter,browserClipboard}.ts`; `scripts/package-server-deb.sh`; `docs/server.md`, `docs/context/{server_gateway,web_client,sharing}.md`.

**Read in part:** `keys_wire.rs`, `prereq.rs` (nearly whole); `services/server/oidc.rs` (to ~250), `services/server/shared_calendar.rs` (~1-420 of 565); `mobile_control/host.rs` (headers, pairing, login, secrets routes, model gate, router, socket adoption), `mobile_control/auth.rs` (to ~820), `mobile_control/linked.rs` (first 80 lines), `server_bridge/launch.rs` (most); `command_class.rs` (doc and class lists); `src/components/server/ServerSharing.tsx` (all but ~200-330); `src-core` `web_safety.rs` (first ~260 lines); `commands/copilot.rs` (the gate); `docs/guide/server.md` (to ~330); `scripts/server-isolation-test.sh` (start); hosted plan §4.2-5.4, §6.5-6.6; threat model rows for this area.

**Not read (and why):** `services/api/api_proxy.rs`, `agent_api_keys.rs` (another reviewer's area; only the server hooks were followed); `src/components/server/*` other than `ServerSharing.tsx`, `WebShell.tsx`, `main-web.tsx`, `wsInternals.ts` beyond a grep, `server_bridge/{alerts,mail,tabs,turns}.rs`, `fence_scope.rs`, `vm_proxy.rs`, `scripts/server-vm.sh`, `docker/agent-sandbox/`, the CI `package-server` job, `src-tauri/tests/server_secrets.rs` (time). `core_dispatch` was read for its mechanism; each `USER_CONFINED` row was not checked against its command's arguments.

**Synthetic checks run:** `work/19/gate2_merge_base.sh` (git 2.53.0, throwaway repositories). It runs the command shapes `share.rs` uses, not the app's code. Result: two bypasses, F19-1.

## New findings

### F19-1 The shared-project merge review does not show everything the merge changes — severity: medium — tier 4 (Merge), then 3 — confidence: confirmed (git behaviour by synthetic check, app path by reading) — platforms: Linux server
- **What an attacker does.** An editor of a shared project prepares branches under their own name so that the review of agent-facing files comes back empty, while merging them changes `CLAUDE.md`, `AGENTS.md` or `.claude/settings.json`. The other member clicks Merge, sees no review card, and their next agent starts with the attacker's instructions or hooks.
- **Path.**
  - Entry: an editor may push any `refs/heads/<user>/...` (`src-gateway/src/hub_wire.rs:208-214`).
  - `merge_review_parts` lists agent paths with `git diff --name-only HEAD...<commit>` (`src-tauri/src/services/server/share.rs:898-899`). That is one merge base against the branch, not the merge's effect on HEAD.
  - With an empty list the page merges at once (`src/components/server/ServerSharing.tsx:372-373`), and `merge_in` asks for no digest (`share.rs:912-917`).
  - `git merge --no-edit --no-verify` runs (`share.rs:919`); then HEAD and the merged commit are both marked reviewed (`share.rs:925-930`).
  - The spawn gate walks only commits not behind a reviewed one (`share.rs:743-772`), so `spawn_gate` (`src-tauri/src/services/sandbox.rs:789`, `src-tauri/src/services/agent/agent_fence.rs:1950`) passes.
- **Two shapes shown.**
  1. *Two merge bases.* The attacker gets a harmless branch merged first (review empty, file still good), then offers a second branch with the same two parents. `HEAD...X` picks one of the two bases, whose content already equals X's; the real merge uses both. Review `[]`, `AGENTS.md` became the attacker's. Needs two Merge clicks, nothing else from the victim.
  2. *Rename.* The victim renamed `notes.md` to `AGENTS.md`; the attacker edits `notes.md` on an old base. Review `[]`, and git's rename detection carries the edit into `AGENTS.md`. Needs that earlier rename. Here the spawn gate would also miss a plain terminal `git merge`, because the hub commit never touches an agent path.
- **Why existing defences don't stop it.** The digest, the paging and the commit-based spawn gate all depend on the list from line 899. The evil-merge check (`diff-tree -c`, `share.rs:768`) runs only on commits not yet marked reviewed.
- **Impact.** Unreviewed instructions and hook commands from another account run in the victim's agent, inside the victim's fence and with that scope's logins and project. No fence escape by itself. It defeats the control hosted plan §6.5 gate 2 was built for.
- **Suggested fix.** Compute the merge first (`git merge-tree --write-tree HEAD <commit>`), diff HEAD's tree against the result over `AGENT_PATHSPEC` with `--no-renames`, and bind the digest to that tree. Then check that the merge commit's tree is the reviewed one before calling `mark_reviewed`. Add both shapes to `share/tests.rs`.

### F19-2 The review list misses project files of other agent CLIs the app launches — severity: low — tier 3 — confidence: plausible — platforms: Linux server
- **What an attacker does.** A co-member commits a project file that one of the less common CLIs reads. It is neither shown at the merge nor held back by the spawn gate.
- **Path.** `AGENT_PATHSPEC` (`src-tauri/src/services/server/share.rs:669-695`) covers Claude, Codex, Gemini, Antigravity, Kiro, Cline, Vibe, OpenCode, Droid, Cursor and part of Copilot. The registry also launches `aider`, `qwen`, `cn`, `junie`, `goose`, `auggie`, `kilo`, `crush`, `pi` and others (`src-tauri/src/services/agent/agent_registry.rs:319-642`). The project's own survey says some of these read project files: `QWEN.md`, `.goosehints`, `.junie/AGENTS.md`, `.continue/rules`, and `.aider.conf.yml` from the git root and cwd (`docs/done/scaffold_files_plan.md:169-182`). None is in the list.
- **Not verified.** That the list lacks these names is confirmed. How each CLI treats its file was not tested; `.augment/`, `.kilocode/`, `.pi/`, `crush.json`, and Copilot's `.github/hooks/` and `.github/skills/` are from general knowledge.
- **Why existing defences don't stop it.** Both the merge review and `unreviewed` filter by this one list. `docs/context/sharing.md:105` claims it covers "every other CLI" launched.
- **Impact.** As F19-1, only for users of those CLIs. An ordinary file named by an `@import` in an already reviewed `CLAUDE.md`, or reached through a symlink, is outside the list too.
- **Suggested fix.** Give each registry row its project files and derive the list from them, with a test that every row states them (empty allowed).

### F19-3 Any local account or fenced agent can take the key broker down for everyone — severity: low — tier 3 — confidence: confirmed by reading — platforms: Linux server
- **What an attacker does.** A process of any account opens many idle connections to `127.0.0.1:8739`, or sends large bodies without a token. The fence shares the host's network, so a fenced agent can do it too.
- **Path.** `serve` is a bare `axum::serve` with no connection cap or header deadline (`src-gateway/src/broker.rs:523-525`). `handle` takes `body: Bytes` (`broker.rs:370`), so up to 32 MiB (`:57`, `:494`) is buffered before the token is looked at. `MAX_IN_FLIGHT` and the per-user slots (`:59-61`) are taken only after authentication and the whole body.
- **Why existing defences don't stop it.** The gateway and the per-user daemon use a guarded listener (`src-gateway/src/server.rs:1014`, `:1028`); the broker does not. Its unit sets no `MemoryMax=` or `LimitNOFILE=` (`src-gateway/src/units.rs:321-350`; only the gateway's unit raises the latter, `:129`).
- **Impact.** Agents using the administrator's brokered key fail for every user while it lasts. No key or token leaks. Gap 144 records the same class for the OTel receiver, not for the broker.
- **Suggested fix.** Serve through the same `GuardedListener`, authenticate from headers before reading the body, and add `MemoryMax=`/`LimitNOFILE=` to the unit.

### F19-4 The gateway passes `Set-Cookie` from any user's daemon through on the shared content origin — severity: low — tier 2 — confidence: plausible — platforms: Linux server
- **What an attacker does.** An account that controls its own daemon's answers sends another user a link `https://HOST:8443/content/<attacker>/<ticket>`. The answer sets a cookie for the host, and cookies ignore ports, so it also reaches the app origin.
- **Path.** `content()` needs no sign-in and forwards to the named account's daemon (`src-gateway/src/server.rs:984-997`). `forward` returns the daemon's headers unchanged (`src-gateway/src/proxy.rs:68-83`). `host_and_headers` adds the sandbox CSP and `nosniff` only when the daemon sent no CSP (`server.rs:950-956`) and removes nothing.
- **Precondition, not shown.** The user must control the daemon's response bytes. The shipped handler sends fixed headers (`src-tauri/src/services/mobile_control/web_client.rs:1501-1523`), the socket is close-on-exec, the daemon is not dumpable, and the prerequisite check requires ptrace scope 1 or more. So this needs a daemon bug or a weakened host. The threat model does say the daemon is its user's and untrusted.
- **Impact if met.** Planting the attacker's routing cookie or OIDC binder cookie in the victim's browser: the victim would then work on the attacker's daemon, or finish a sign-in the attacker started. How far that reaches was reasoned, not tested.
- **Suggested fix.** On the content router, always set `sandbox; default-src 'none'`, `nosniff` and `X-Frame-Options`, and strip `Set-Cookie`, `Clear-Site-Data` and `Service-Worker-Allowed` from the answer.

### F19-5 An ordinary user can push older rows out of the gateway audit log — severity: low — tier 3 — confidence: confirmed by reading — platforms: Linux server
- **What an attacker does.** A signed-in non-admin repeats an admin-only request from their own session. Every refusal is logged, until the log trims itself.
- **Path.** One row per refused request, with no rate limit: `src-gateway/src/server.rs:623-626` (policy), `:685-688` (agent key), `:747-750` (users), `:806-809` (the other key verbs). Past 8 MiB the log keeps only the newest 20,000 rows (`src-gateway/src/audit.rs:17-19`, `:79-94`).
- **Why existing defences don't stop it.** The exact-Origin check stops other sites, not the user's own script. The keeper limits repeated fetch rows for this reason; the gateway does not.
- **Impact.** Earlier pairing, role and key rows are lost. The flood stays visible under the attacker's name. Tens of thousands of requests are needed. Separately, append and trim take no lock, so a row written during a trim can be lost.
- **Suggested fix.** Reuse the broker's `due(...)` limiter for `refused` rows, and put a lock around append and trim.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence (file:line) |
|---|---|---|---|
| 45 browser client served from the checkout | Fixed, not live-verified | Holds on a server: `WEB_DIST` is the package directory | `src-gateway/src/units.rs:106` |
| 50 loopback Ollama trusted by address | Fixed, residual gap 162 | On a server the named uid comes from the admin policy only; the check itself was not re-read | `src-tauri/src/services/ollama_client.rs:297-300`, `loopback_owner.rs:267` |
| 63 client fetch SSRF / proxy | Fixed | Not re-traced | — |
| 66 tailnet is same-site | Open (low), holding | Holds for the gateway's own write routes read; the daemon checks Origin again | `src-gateway/src/server.rs:617`, `:679`, `:741`, `:800` |
| #2353 gateway body cap, rest of helper review | Open | Own routes are capped; forwarded bodies are not capped at the gateway. Helper, sudoers and units read here: no finding | `src-gateway/src/server.rs:978-979` |
| #2358 second page re-types launch input | Open | Not re-checked | `docs/server.md` |
| #2372 hub GC and quotas | Open | Still open; the hub's git work has no quota | `src-gateway/src/hub.rs:643` |
| #2376 calendar service wait / quota | Open | Still open | `todo/group-z-server.md` |
| #2379 Connect enrol/release Rust half | Open | Not re-checked | `docs/server.md` |
| #2371 per-author trust | Open | Still open; F19-1 is separate from it | `docs/context/sharing.md:134` |
| Fetch by path, then branch deletion, leaves no trace | Accepted residual | Unchanged | `docs/context/sharing.md:120-122` |
| Shared Ollama reachable from any shell | Accepted | Unchanged | threat model, "Shared Ollama" row |
| Release key fingerprint not published elsewhere | Open | Still open, and the guide says so | `docs/guide/server.md`, step 2 |
| Two-account isolation test owed | Open | Still never run | `docs/server.md`, live runs step 2 |

## Threat-model rows that are stale, false or missing

- **Missing:** a row for the shared-project review (gate 2) and its limits: F19-1, F19-2, and the by-path fetch residual.
- **Missing:** the content origin shares its host, and so its cookies, with the app origin (F19-4).
- **Stale:** "the hub, calendar service, key keeper, key broker and OIDC internals were not re-read" (server-mode intro and the 2026-11-04 note). They were read here, within the limits under Coverage. "`USER_CONFINED` rows were not read one by one" is still true.
- `docs/context/sharing.md:105`: "every other CLI Tabtivity launches" is false (F19-2).
- `docs/context/server_gateway.md:532` says the broker appends to the keeper's `audit.jsonl`; lines 459-460 and the unit say it writes its own.
- `docs/context/server_gateway.md:592-593` describes matching a person by verified e-mail; links are by `sub` only, and a test pins it (`src-gateway/src/oidc_wire.rs:156-157`).
- `src-gateway/src/keys_wire.rs:44`: the comment says fingerprints go to any server user; the keeper answers listed users only.

## Invariants checked

- **Identity and routing:** client-sent `x-gateway-*` headers are removed; the daemon accepts only the gateway's uid, and the gateway checks the daemon end's owner (`proxy.rs:37-48`). Role is taken from the gateway, never from a socket message. Holds.
- **CSRF and WebSocket origin:** exact Origin on the state-changing gateway routes read and on the desktop socket; Host checked on both listeners (`server.rs:934-938`). Holds.
- **Command authorization:** the class check runs before arguments are parsed, and sessions are re-checked during a socket's life. Holds. Path confinement is defence in depth; the uid is the boundary.
- **OIDC:** RS256/ES256 only, nonce bound to the pairing key, state spent once, binder cookie required. Holds.
- **Vault:** exchanges are single-use, actions signed, payloads built on the client. Holds.
- **Admin keys:** no real key or broker token found in an agent's environment. Holds in the code read.
- **Sharing:** editors move only their own branches (`hub_wire.rs:208-214`); hub hooks and repository config do not run. Holds.
- **Agent-facing files are reviewed before an agent reads them:** **does not hold** (F19-1, F19-2).
- **Shared calendars:** mail, file, event and project links and every `caldav_*` key are stripped (`cal_wire.rs:49`, `:198`); compared with the named fields of the current task schema, none is missed. Holds.
- **Copilot admin switch:** checked in the backend before any project check (`commands/copilot.rs:42-48`). Holds.
- **Linked desktops:** off behind the gateway (`linked.rs`, `host::linked_for`). Holds.
- **Browser client:** `open_external_url` accepts only http(s) and opens with `noopener`; saved files are opaque downloads. Holds.

## Hardening notes (not vulnerabilities)

- The gateway's connection caps (2048 app, 256 content; `server.rs:67-69`) are global. One account's devices can use most of them; a per-source share would bound that.
- `hub.push` checks the role before it takes the share lock (`hub.rs:644-655`), so a push racing a revoke can still land. Re-check after locking.
- Broker metering starts only once the provider has answered; a client that leaves before that is not counted, though the provider may bill. The budget is documented as soft.
- `runuser` starts commands without a new terminal session (`helper.rs:738`); on old kernels that accept terminal input injection, `--pty` or `setsid` is safer.
- Both OIDC `get_json` functions read the whole answer before the size check (`src-gateway/src/oidc.rs:159-167`, `services/server/oidc.rs:178-183`). The provider is trusted; a capped read costs little.
- `clean_record` strips by a list of names, so a new linking field on a task would cross by default. An allowlist, or a test over the schema's fields, would fail safe.
- `percent_decode` in `web_client.rs` looks able to panic on a multi-byte boundary; only that request's task would end. Not tested.

## Second pass

Same rules, HEAD and limits: nothing was run against a live server, and the app's own code was not run. Three new findings: two medium (F19-6, F19-7), one low (F19-8). No command was found by which a normal user reaches another live account's objects with an id they were not given.

### Read in this pass

- **Whole:** `services/api/{api_proxy,api_proxy_port}.rs`; `src/web/WebShell.tsx`; `mobile_control/host/server_bridge/{alerts,mail,tabs,turns}.rs`; `src/components/server/{ConnectToServer,ServerAgentKeys,ServerSecrets,ServerSettings,ServerSharing,ServerCalendarSharing}.tsx`; `src-tauri/tests/server_secrets.rs`; `scripts/server-vm.sh`; `docker/agent-sandbox/{Dockerfile,README.md}`; the CI job `package-server` (`.github/workflows/ci-cd.yml:961-1003`); all 291 rows of `USER_CONFINED` with `confine_for_user` (`services/core_dispatch.rs:278-800`).
- **In part:** `agent_api_keys.rs` (all but the route constants and tests); `fs_confine.rs` (roots and `confine_user_path`); `share.rs` (review, merge, spawn gate, fence); `share/tests.rs` (test names and the main gate-2 test); `browser_engine.rs` (the fetch and hop rules); `hub.rs` and `calendars.rs` again, for the id checks.
- **Mechanical inventory:** `work/19/inventory.py` lists all 690 `core` commands with their arguments; `work/19/bodies.py` lists the guard calls in the bodies of about 80 of them. I opened the bodies where the table claims more than the script showed. The bodies of the rest were **not** read one by one; their verdict rests on the uid boundary below.

### New findings

#### F19-6 Merging any harmless branch clears a pending review the user never saw — severity: medium — tier 4 (Merge), then 3 — confidence: confirmed (git behaviour by synthetic check, app path by reading) — platforms: Linux server
- **What an attacker does.** The owner, or an editor, of a shared project has a hostile `CLAUDE.md` or `.claude/settings.json` in the project. A member adds the share; agents are correctly held back until they review it. The attacker (or any other member, innocently) pushes a branch with, say, a typo fix. The member clicks Merge on it. No card appears, the hold is gone, and the next agent reads the hostile file.
- **Path.**
  - A fresh clone starts with nothing reviewed (`src-tauri/src/services/server/share.rs:623-626`), so `unreviewed` lists the files (`:743-772`) and `spawn_gate_in` refuses (`:992-1011`).
  - `merge_in` (`:910-932`) looks only at what the new branch adds. It never asks whether something is already pending.
  - After the merge it marks the new **HEAD** reviewed (`:923-925`). `unreviewed` excludes everything reachable from a reviewed commit (`:745`), so the clone's own files count as reviewed.
  - The page offers Merge while a review is pending (`src/components/server/ServerSharing.tsx:356-384`).
  - The same applies to a terminal `git merge` awaiting review, followed by any app merge.
- **Why existing defences don't stop it.** The authors closed this for a push: `push_in` refuses while anything is unreviewed (`share.rs:405-406`), and `docs/context/sharing.md` says why ("a push would mark it reviewed"). The merge has the same effect and no such check. No test covers a merge while a review is pending.
- **Evidence.** `work/19/gate2_launder.sh`: after the clone, unreviewed `.claude/settings.json CLAUDE.md`; review of the second branch `[]`; after the merge, unreviewed `[]`, with the hostile `CLAUDE.md` still there.
- **Impact.** As F19-1: another account's instructions and hook commands run in the member's agent, inside its fence. Easier than F19-1: no crafted history, one click.
- **Suggested fix.** Refuse `merge_in` while `unreviewed(link)` is not empty, as `push_in` does. In general never mark HEAD reviewed unless everything unreviewed behind it was shown.

#### F19-7 Another account can take a user's agent API proxy port while that user's daemon restarts, and answer the user's agents as the provider — severity: medium — tier 3 (a keyed agent is running) — confidence: socket behaviour confirmed by synthetic check; the race against a real daemon not run — platforms: Linux server (same mechanism on a shared desktop)
- **What an attacker does.** A process of any account, or a fenced agent, waits for a victim's daemon to restart and binds the loopback port it frees. The victim's agents survive the restart in tmux and retry against that port. The attacker gets the conversation and can answer with tool calls, which the victim's CLI treats as the model's.
- **Path.**
  - The proxy binds a plain `127.0.0.1:<remembered port>` itself (`src-tauri/src/services/api/api_proxy.rs:1161-1166`, `start` at `:1175`), in the daemon process (`services/server/daemon.rs:137-147`).
  - The daemon restarts on every package upgrade (`scripts/package-server-deb.sh:123`) and on the documented per-user restart; agents keep running by design (`docs/guide/server.md:292`, `:324-325`). The port is free between `stop_for_exit` (`api_proxy.rs:1232`) and the next `start`.
- **Why existing defences don't stop it.** `on_fallback` (`api_proxy_port.rs`) ends the sessions that name the port only when the port is still held at start. By then requests may have gone out. An attacker who accepts the connections and then closes only the *listening* socket avoids it completely: the daemon binds at the first try, no notice is written, and the kept connection stays with the attacker (`work/19/port_gap.py`). The threat model measured this trick for the MCP listener and closed it there for revived tokens (row 589); row 590 does not mention it for the API proxy. The key broker's port avoids the problem because systemd holds its socket (`src-gateway/src/broker.rs:497-502`).
- **What does not leak.** No real key and no live token: the token died with the old daemon.
- **Impact.** Another tenant reads a conversation and can steer an agent in the victim's fence, as far as that agent's permission mode allows. It needs a keyed CLI, a surviving agent that sends during the gap, and winning the race. Gap 50 and row 590 record only "port still held at start".
- **Suggested fix.** Let systemd hold a per-user socket for the proxy across restarts, as for the broker; or end the keyed sessions when the daemon stops. Until then, record the restart window in row 590.

#### F19-8 Shared calendars and shared projects belong to an account name, so a reused name inherits them — severity: low — tier 1 (the administrator reuses a name) — confidence: confirmed by reading — platforms: Linux server
- **What happens.** The administrator removes `alice` from the server, later deletes that Unix account, and creates a new `alice` for somebody else. The new person sees the calendars the old one owned or was a member of, and is the owner of the old one's shared projects.
- **Path.** `user-remove` takes the account off projects shared *with* it and off key lists (`src-gateway/src/helper.rs:312`, `:315`), but does nothing for calendars: that service has no such request (`cal_wire.rs:74-92`). It compares names only (`calendars.rs:175-184`, `:288-295`) and stores no uid. The hub does store the owner's uid but judges ownership by name (`hub.rs:133-139`), and its `forget` leaves owned shares alone (`hub.rs:264-265`).
- **Impact.** Calendars: full content. Projects: the new person can delete the share, change its members and push to any branch; reading the files still needs the filesystem entry, which names the old uid. The same applies, without a new person, to an account removed and added again. The user already decided the opposite for keys: a removed account re-added later "starts with no key access" (`docs/context/server_gateway.md:126-131`).
- **While the account is only removed** there is no access: every service also requires the server's user group (`helper.rs:93-95`), which removal takes away.
- **Suggested fix.** Store and compare the uid with the name in both services, and add a calendar step to `user-remove`.

### F19-1, stated exactly

- **What the review shows.** The agent-facing paths of `git diff HEAD...X`, that is `diff(B, X)`, where B is *one* merge base git picks (`share.rs:898-900`).
- **What the merge produces.** `git merge X` (`share.rs:919`) builds a tree T from HEAD, X and *all* merge bases, with rename detection. What changes for the victim is `diff(HEAD, T)`.
- **Where they differ.** With two or more merge bases, and when the victim renamed a file that X still edits under its old name. Then `diff(B, X)` can be empty over the agent paths while `diff(HEAD, T)` is not.
- **What would refute it.**
  1. A git option in the app's wrapper that changes the merge or the diff. Checked: `git_in` adds only `safe.directory`, and the hardened builder pins `core.fsmonitor`, `protocol.ext.allow`, `safe.bareRepository`, hooks off and output formatting (`services/git/git_hardened.rs:83-99`, `:144-182`), nothing about merging or renames. The script was rerun with the four config pins and three of the nine output keys (the others only turn off colour, prefixes and signatures): both bypasses still work.
  2. A check of the merged tree before `mark_reviewed`. There is none (`share.rs:918-931`).
  3. The hub refusing such histories. It checks role, ref names and session files; I found no history-shape rule.
  4. A test in `share/tests.rs` that runs either shape through `merge_in` and is refused. None by name; `an_evil_merge_and_other_clis_files_are_reviewed_too` covers a different case. **Running both shapes through the real `merge_in` is the one check still owed**, and it would settle this.
- **Related gap in the shown text.** An already merged `.gitattributes` with `CLAUDE.md -diff` (not an agent-facing path, so never reviewed) turns the review text into "Binary files differ"; the path is still listed (`work/19/attr.sh`). Add `--text` to the diff at `share.rs:900`.

### Whose key, and who can spend it

| Key | Where it lives | Who can spend it |
|---|---|---|
| The user's own | Their vault, read by their daemon | Their agents, through a per-tab 256-bit token bound to provider, scope, tab and tmux session; revoked when the tab ends |
| The administrator's, brokered | The broker only | Users on that key's list. The keeper judges the caller by uid (`src-gateway/src/keeper.rs:112`, `:269`, `:785`) and the daemon gets a broker token, cached 60 s |
| The administrator's, delivered directly | The listed user's daemon | That user, who can also read it: by design and recorded |

No path was found by which one user spends another's key without already holding a token. Custom endpoints are refused on a server. Agents using the administrator's key are outside the user's own monthly limit (recorded).

### Commands that take an id

**The boundary.** The gateway picks the daemon from its signed cookie (`src-gateway/src/server.rs:201-209`), checks who owns that socket (`proxy.rs:42-50`) and sets the role itself (`server.rs:234-257`). The daemon accepts only the gateway's uid (`mobile_control/host.rs:10542-10547`). Each account has its own daemon, state directory and tmux socket directory, mode 0700 (`units.rs:202-205`, `:512-517`). So an id from another account names nothing in the caller's daemon. "Own store" below means exactly that; there is no further per-id owner check, and none is needed between accounts.

| Command | Id it takes | How ownership is checked | Verdict |
|---|---|---|---|
| Projects, tabs, prompts, schedules, archive, usage, sync, git-peer (about 237 commands with `projectId`) | project id | Own `projects.json` / own state directory (uid) | OK |
| `load_project`, `adopt_folder_tab_layout`, `*_side_panel_folder`, `*_project_panel_prefs`, `workspace_sync` | `project.json` path | Must be a known project's file: `fs_confine.rs` `is_project_local_file`, called from `confine_arg` | OK |
| `create_box`, `patch_box`, `set_box_members`, … | box id | Own `boxes.json` (uid) | OK |
| `agent_tab_*`, `agent_cli_handoff_prepare` | session id, chat id, tab folder | Own agent homes (uid); the hand-off's folder also held to the user's roots | OK |
| `pty_write`, `pty_resize`, `pty_kill`, `pty_scrollback`, `pty_kill_scope`, … | pty id | Registry in the user's own daemon. All of that user's pages share it on purpose | OK |
| `pty_spawn` | pty id, tmux session, project id | Own registry; another page's attach id refused (`terminal/mod.rs:2228-2232`); a page may not spawn a helper's id (`commands/terminal.rs:98-101`) | OK |
| `credential_paste_to_pty` | pty id | Own registry (uid); the login marking is dropped when an id is reused (`commands/terminal.rs:66`) | OK |
| `local_tmux_*` | session name | User's own tmux socket (uid); name pattern checked for kill, screen and pane (`commands/terminal.rs:273`, `:338`, `:363`); a rename checks only the new name (`:373`) | OK |
| `remote_tmux_*`, `ssh_*`, `remote_*` | host, user, session | The user's own SSH credentials. No host allow-list exists in the code, although two comments in `core_dispatch.rs` name one; a user's shell can reach the same hosts | OK |
| `share_grant`, `share_revoke`, `share_delete` | share id, member name | Hub: caller by peer uid (`src-gateway/src/hub.rs:241-245`, `:814`), membership (`live`, `:226-237`), then owner only (`:361`, `:403`, `:444`) | OK while names are not reused (F19-8) |
| `share_add` | share id | Must be in the hub's list for this uid (`commands/share.rs:137`); reading the hub needs its ACL entry | OK |
| `share_push` | project id → share id | Own link map, then role and ref rules (`hub.rs:643-651`) | OK (revoke race: hardening note above) |
| `share_fetch`, `share_review*`, `share_merge`, `share_pending`, `share_accept` | project id, branch, digest | Own link map; digest bound to the shown text | Ownership OK; **the review itself is not: F19-1, F19-6** |
| `share_presence` | project id → share id | `hub.rs:588-591` | OK |
| `shared_calendar_grant`, `_revoke`, `_unshare` | calendar id, member name | Service: peer uid (`src-gateway/src/calendars.rs:201-205`, `:559`), owner only (`owned`, `:288-295`) | OK while names are not reused (F19-8) |
| Events and tasks on `shared:<id>` | calendar id, record id | Role per part, viewer refused (`calendars.rs:368-386`); id shape checked (`:148-151`) | OK |
| `calendar_replace_events` | calendar id | A shared id refused (`commands/calendar.rs:136`) | OK |
| `mail_*` | account, folder, message, draft, contact ids | Own mail store (uid) | OK |
| `mail_attach_grants`, `*_grant` | pick grant | Own daemon, single use, 5 minutes, minted only for a held path (`services/pick_grants.rs`, `web_client.rs:1376-1387`) | OK |
| `desktop_file_ticket` → `/content/{user}/{ticket}` | path → ticket | Path held to the user's roots at mint; the ticket exists only in that user's daemon, is short-lived, and reading it is confined again. It is a bearer link: whoever has the URL can read the file while it lasts, as designed | OK (F19-4 for the answer's headers) |
| `agent_login_use_admin_key` | CLI id | Keeper judges the uid and its list | OK |
| `agent_api_key_*`, `agent_api_custom_endpoint_*` | provider, slot | Own vault; custom endpoints refused on a server | OK |
| `/gateway/v1/agent-keys/…`, users, policy | CLI id, user name | Admin role from the cookie's account, and exact Origin (`server.rs:617-626`, `:679-688`, `:741-750`, `:800-809`) | OK (F19-5) |
| `root_mcp_*`, `git_push_mcp_*`, `tabs_mcp_*`, `print_mcp_*`, `markup_mcp_*` | proposal, tab, request ids | Own daemon and state (uid) | OK |
| `clear_pending_ollama_pull`, `clear_local_model_conversations`, `ensure_vibe_ollama_model` | model name | Own marker, own home. Changing the shared model store is admin only | OK |
| `phone_upload_undo`, `global_inbox_*`, phone API ids | opaque or listed ids | Resolved against the daemon's own list (`services/mobile_control/inbox`, `server_bridge`) | OK |
| `network_host_snapshot`, `system_monitor_snapshot` | project id | No tenant filter: shows what the kernel shows this uid, the same as a shell tab would | OK; how much of other tenants' processes is visible is the server's `/proc` setting |

**Result:** one weak binding, F19-8: shares and calendars belong to an account *name*, not to its uid. Everything else is bound by the uid or by the services' role checks.

### `USER_CONFINED`, row by row

The table is a second layer: a user has unfenced shell tabs under the same uid, so a miss here crosses no account. An administrator is never confined.

| Kind | Rows | Result |
|---|---|---|
| Picker, UserPath, UserPathOpt, OutDirOf, Hint, HintEach | absolute local paths | Held before the body runs (`confine_arg`, `hold_path`). Spelling is normalized first, so a padded path cannot differ from what the body gets |
| LocalSite, LocalSiteOrVm, LocalUnlessRemote | new or imported project, disk scan | Holds. A root swapped for a link later is dropped (`compute_user_roots`) |
| ProjectDir, WorktreeOf | file, git and cluster commands | Holds |
| LocalFile(Opt), SkillTarget, Refuse | as named | Holds; the personal skills layer is refused |
| BodyConfined, viewers | `file_*`, `read_*`, `write_*`, sheets, SQLite, tfevents, markup, Copilot, `run_script_detached` | Guard found in each body; `file_source` opens nothing. `read_file_bytes` bypasses the table (answered by the transport) but is confined by its own body, and a transport test covers an outside path |
| BodyConfined, relative paths | `copy_path` … `write_project_file_bytes`, worktrees | `enforce_confinement` or the worktree helpers found in each. Unlisted siblings (`copy_path.srcRel`, `move_path.srcRel`, `rename_path.oldRel` and `newName`) are confined too |
| BodyConfined, skills and hand-over | `skills_*`, `sync_handoff_*` | `skills_*` checked in `services/skills.rs:51-66`. `sync_handoff_*`: `safe_rel` is called before both uses (`services/sync_handoff.rs:274`, `:414`, `:524`) |
| Remote | paths on an SSH host | The user's own login there; not this server's files |
| NotAPath | ids, refs, flags, store keys | Plausible for every row; the "compared, never opened" claim for `tabDir` was not re-traced in each CLI reader |

- **One row's reason is false:** `git_repo_root.relPath` is listed as "a pathspec git resolves inside the repo", but the body joins it to the project folder and runs git there with no confinement (`commands/git.rs:321-333`). An absolute path or `../..` leaves the project. Effect: it tells a user whether a folder readable by their own uid is a repository. Not a finding between accounts; add `enforce_confinement`.
- **The coverage test's name filter misses** `srcRel`, `oldRel`, `rel`, `scriptRel`, `anchorRel`, `interpreter`, `config` and fields inside structs (`core_dispatch.rs`, `PATH_NAMED`). `set_project_python.interpreter`, `set_project_openvpn.config`, `create_project.req.remote.*`, `extend_project_to_remote.req.*` and `check_project_site.req.directory` therefore have no row. The first two are stored as given; the third is only compared. No crossing found, but the test promises more than it checks.

### Re-traced items

| Item | Status now | Evidence |
|---|---|---|
| Gap 63 | **Holds for reader, ICS and markdown images.** On a server the origin is `Client`: hop 0 must be globally routable and not one of the machine's own addresses, every hop is resolved, judged and pinned, and no proxy is used. Limits, both stated in the code: a router's own public IPv4 (hairpin), and a kernel with `ip_nonlocal_bind=1` | `services/browser_engine.rs:746-752`, `:778-806`, `:1051-1053`, `:1079-1102`, `:1123-1145`, `:1198-1210` |
| #2358 | **Still open; affects only the same user's own pages.** The "already typed" mark is per page (`terminalControl.ts:146`), and only a tab in local tmux is joined instead of respawned (`terminal/mod.rs:1747-1755`). Remote, container and Windows tabs take the ordinary spawn, so the launch line can be typed again into a running program. Whether a remote tab really does so was not run | `src/components/terminal/TerminalView.tsx:1710` |
| #2379 | **Still open; fails closed.** Neither `services/connect.rs` nor `commands/connect.rs` has an enrol or release step. A Connect-only user's vault stays locked after a server reboot, and the page says so. A loss of function, not of secrecy | `src/components/server/ServerSecrets.tsx:94` |

### Corrections to the first pass

- "Commit-based spawn gate" was described as depending on the merge list only. It is weaker: any app merge resets it (F19-6).
- The status table's "Not re-traced / Not re-checked" for gap 63, #2358 and #2379 is replaced by the table above, and "`USER_CONFINED` rows were not read one by one is still true" by the section above.
- `core_dispatch.rs` and `command_class.rs` are in `src-tauri/src/services/`, not beside `web_client.rs`.
- Threat-model row 590 is incomplete for a server (F19-7). `docs/context/sharing.md` lists "a merge made after its review" as what marks work reviewed; a merge with an empty review does so too, and covers everything already behind HEAD.

### Hardening notes from this pass

- `ServerSettings.tsx` saves the whole policy from the browser's copy, so a stale administrator page can switch a feature back on without notice. Send a revision and refuse a stale one.
- `scripts/server-vm.sh` turns off the AppArmor limit on unprivileged user namespaces for the whole machine and installs the VPN client by piping a download into a shell. Acceptable for a test machine; say so in the script.
- `docker/agent-sandbox/`: its README and Dockerfile header still describe mounting the user's own CLI folders; agents now use per-scope homes. The CLIs are installed unpinned.
- CI `package-server`: pinned actions, no install scripts, no persisted credentials, `main` only. No finding.
- `WebShell`, the four bridge files, `ConnectToServer`, `ServerAgentKeys`, `ServerSecrets`, `ServerCalendarSharing` and `tests/server_secrets.rs`: no finding.
