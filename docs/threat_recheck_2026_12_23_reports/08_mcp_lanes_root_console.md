# 08 MCP lanes, root console and assistant — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`, branch `develop`, clean tree. Read-only; nothing was built, tested or run live.
Paths are relative to `the repository root`; `S/` stands for `src-tauri/src/`.

## Coverage

**Read whole (non-test code):**
`S/commands/root_mcp.rs`, `S/services/root_mcp.rs`, `S/services/root_mcp/{root_mcp_security,root_mcp_review,root_mcp_mail,root_mcp_import,root_mcp_reattach,root_mcp_mark}.rs`,
`S/services/mcp/{git_push_mcp,tabs_mcp,tab_helpers,schedule_mcp,project_lanes,cockpit_mcp,web_lane}.rs`, `git_push_mcp/{pr,watch}.rs`, `tabs_mcp/*.rs`, `tab_helpers/*.rs`,
`S/services/local_lane/{mod,server,policy,http,relay,tabs_socket}.rs`,
`S/commands/{tabs_mcp,print_mcp,persist_lane,cockpit_results,assistant}.rs` (without test modules), `S/services/{cockpit_meta,cockpit_results,ordered_lane}.rs`,
`S/services/agent/{assistant_attach,assistant_model_probe}.rs`, `S/services/mobile_control/assistant.rs`,
`src/lib/assistant.ts`, `src/lib/assistantWarm.ts`, `src/stores/assistantView.ts`,
`scripts/tabtivity-mcp.sh`, `scripts/tabtivity-send.sh`.

**Read in part:**
- `S/services/agent/assistant.rs` (all but about 80 lines of the Codex catalog field checks)
- `S/services/browser_engine.rs` (the fetch, redirect, resolve and address-judging code)
- `S/services/mcp/{help_mcp,markup_mcp,print_mcp}.rs` (dispatch, identity, budgets; the rest is reviewer 03's)
- `S/commands/markup_mcp.rs` (to line 330), `S/services/local_pipe.rs` (to its tests)
- `S/services/launch_prep.rs` (425–640 and the grant sites), `S/services/git/{git_hardened,git_guard}.rs`
- `S/services/mobile_control/{outbox,drop_sweep}.rs`, `S/services/agent/agent_bin.rs`, `S/services/mail/mail_attach.rs`

**Not read in the first pass** (most were read later, see "Second pass"):
- `src/components/assistant/*`, `src/stores/assistantScope.ts` (display code; the backend decides everything that matters here)
- `S/services/agent/{agent_turn,agent_hint}.rs`, `agent_bin/shell_path.rs`
- `S/services/git/{git_ci,git_release,git_pr,ci_watch}.rs`: seen only through their callers in the git lane
- the `.ps1`/`.cmd` twins of the two scripts, except the URL check of `tabtivity-mcp.ps1`
- the context documents of the lanes, except `git_push_mcp.md` 85–130 and `local_models_only.md` 40–60 and 286–411

**Synthetic checks run** (scratch in `work/08/`; loopback or local files only):
1. Throwaway git repositories, git 2.53.0, using commands shaped like the push lane's (not the app's own code): forged `info/grafts` and forged commit-graph against `merge-base --is-ancestor` and a push. See F08-1.
2. Static disassembly of the installed Ollama 0.40.25 binary, never started, to see what its `/v1/messages` and `/v1/responses` handlers do with a web-search tool. See F08-2.
3. The project's own `tabtivity-mcp.sh` with a fake token, an `http_proxy` variable and a local listener as the proxy; and its URL pattern alone in `sh`. See F08-5.

## New findings

Two medium, three low; a fourth low one, F08-6, is under "Second pass".

### F08-1 The "fast-forward only" push can be made to rewrite a remote branch — severity: medium — tier 3 (level Apply, or "Fix CI while I'm away" on), tier 4 (level Propose) — confidence: confirmed at git level, not run through the app — platforms: all

- **What an attacker does.** A prompt-injected agent writes a forged parent link into its own `.git` folder. git then believes a diverged branch simply continues the remote one. The push goes out as an ordinary push and replaces the remote branch, dropping commits other people pushed.
- **Path.**
  1. The fence leaves `.git/info/` and `.git/objects/` writable. Only `config`, `config.worktree`, `hooks` and `commondir` are bound read-only (`S/services/git/git_guard.rs:45,133`; `info/` is described as unguarded at 157–164).
  2. The agent writes `.git/info/grafts`, or `.git/objects/info/commit-graph`.
  3. `git_push` → `plan` tests `merge-base --is-ancestor <remote> <head>` (`S/services/mcp/git_push_mcp.rs:766`) and accepts.
  4. The transport pushes `<sha>:refs/heads/<branch>` without `+` (`S/services/git/git_hardened.rs:993–1008`). git's own fast-forward test reads the same forged parents and accepts too.
- **Why the defences do not stop it.** Both `lane_git_command` (`git_push_mcp.rs:495–499`) and `push_transport_command` set `GIT_NO_REPLACE_OBJECTS=1`. That covers `refs/replace` only, not grafts and not the commit-graph. The test `a_replace_graft_neither_hides_a_commit_nor_fakes_a_fast_forward` (`git_push_mcp/tests.rs:1062`) covers only replace refs.
- **Measured.**

  | Case | Ancestor check | Push |
  | --- | --- | --- |
  | Honest diverged branch | no | rejected, non-fast-forward |
  | Graft file | yes | accepted; the other person's commit is gone from the branch |
  | Graft file, `GIT_GRAFT_FILE=/dev/null` | no | rejected |
  | Forged commit-graph | yes | accepted; history rewritten |
  | Forged commit-graph, `core.commitGraph=false` | no | not repeated |

- **Preconditions.** The remote tip's commit must be in the local repository (a normal fetch does that). The server must not refuse non-fast-forward updates on that branch.
- **Impact.** Silent loss of remote commits on an ordinary branch, with no card at Apply. At Propose, and always for the default branch and for branches a workflow names, there is a card, but it looks like a plain fast-forward. A graft also hides a commit from the card's commit list; that push only went through when the hidden commit's objects were already on the server, and the card's changed-file list still shows the net difference.
- **Suggested fix.** In `lane_git_command`, `push_transport_command` and the preflight command also set `GIT_GRAFT_FILE` to `git_hardened::NULL_DEVICE` and pass `-c core.commitGraph=false`. Extend the existing test with both files.

### F08-2 "Cut network" still lets a tab send text to ollama.com through Ollama's own web search — severity: medium — tier 3 — confidence: confirmed by reading the lane and the installed Ollama 0.40.25's code path, not run — platforms: Linux (the only one with Cut network)

- **What an attacker does.** An injected agent in a Local models only project with Cut network on asks the local Ollama for a chat and includes Ollama's web-search tool. Ollama runs outside the sandbox and performs the search itself, at `https://ollama.com/api/web_search`, with a query the model wrote. Project text can be placed in that query, and web text comes back into a tab that is supposed to be offline.
- **Path.**
  1. The tab posts to `/v1/messages` or `/v1/responses`. Both are on the allowlist (`S/services/local_lane/policy.rs:60,73`).
  2. `models_named` (`policy.rs:166`) looks only at the model name. The rest of the body, `tools` included, is never looked at.
  3. The body is forwarded unchanged (`S/services/local_lane/server.rs:345–375`).
  4. In the installed Ollama, the `/v1/messages` handler calls `hasWebSearchTool`. It consults its cloud switch only when the model name is a *cloud* model; for a local model it goes straight on to install the web-search loop, which calls `anthropic.WebSearch` (constant `https://ollama.com/api/web_search`, request signed by the Ollama server). `/v1/responses` has the matching `HasWebSearchTool` path.
- **Why the defences do not stop it.** The lane refuses `/api/web_search` and the app's own `/mcp/web` because they are ways out (`policy.rs`, `MCP_ALLOWED`; `local_lane/tests.rs:260`). The same function reached through a chat body was not considered. The API proxy already refuses `web_search` tools for its own reason (gap 9), so the class is known there.
- **It may not need an attacker.** Claude Code and Codex have a web-search tool of their own, and nothing in the pinned settings turns it off (`S/services/local_drivers.rs:754`, `agent_privacy.rs:79`). Whether either offers it on a local model was not tested.
- **Impact.** Project text can reach a third party although the dialog and `docs/help/local-models.md:406` say the only way out is the local Ollama. The attacker does not receive it directly, which bounds the harm. An Ollama started with its cloud features off (`OLLAMA_NO_CLOUD`) is not affected: `WebSearch` checks that first.
- **Suggested fix.** In the lane, beside `models_named`, handle `tools` on the two routes: drop or refuse every entry whose `type` starts with `web_search`, with the same letter-case and duplicate-key strictness the model key already has. Dropping is safer than refusing if Codex always sends one. Add the case to `local_lane/tests.rs`.

### F08-3 One tab can make the app hold gigabytes through its local lane — severity: low — tier 3 — confidence: confirmed by reading, sizes by arithmetic — platforms: Linux

- **What an attacker does.** An agent in a Cut network project, or in a container project with the tab-messages socket, opens many connections at once and sends the largest body allowed on each. The memory is used in the app's own process, not in the sandbox.
- **Path.** `Limits::default()` allows 32 connections of 32 MiB each per socket (`S/services/local_lane/server.rs:61,67`). The same limits serve the Ollama socket, the MCP socket (`mod.rs:212,216`) and the container socket (`tabs_socket.rs:136`). The body is read whole before anything judges it. On the Ollama socket it is then parsed into a full JSON tree (`policy.rs:168`): a body of `0,0,0,…` becomes about 16.8 million values of 32 bytes, so about 512 MiB per request, on up to 32 requests.
- **Why the defences do not stop it.** The caps are per request and per socket; there is no total. The MCP listener behind two of the sockets takes at most 128 KiB, so 32 MiB there serves nothing.
- **Impact.** Up to about 1 GiB held per socket, and in the worst case around 16 GiB while parsing. The system may then end the window with every live tab.
- **Suggested fix.** Give the MCP and container sockets a body cap of `root_mcp_security::MAX_BODY` and a few connections. For the Ollama socket add a shared byte budget (the API proxy's 256 MiB total is the pattern), and read only the model key (and `tools`, F08-2) with a visitor that skips the rest.

### F08-4 Any local process can stall every MCP lane by holding the listener's sockets — severity: low — tier 3 (a fenced agent) or 0 (another account on the machine) — confidence: confirmed by reading — platforms: all

- **What an attacker does.** It opens 32 connections to the listener's port, sends one byte on each, and repeats every 30 seconds. No token is needed.
- **Path.** `BoundedListener::accept` takes one of 32 slots before accepting (`S/commands/root_mcp.rs`, `SOCKETS` line 54). The 5-second idle limit ends only a connection that has sent *nothing* (`seen_bytes` in `poll_read`); after one byte the socket lives for `SOCKET_LIFETIME`, 30 seconds. A fenced agent shares the host's loopback and knows the port.
- **A second form, with a token.** Worker permits are taken before the body is read (line 277 onward), with 5 seconds allowed for the body. Each lane's token may hold two, and one pool of eight serves every lane except web and tabs. One tab holds more than four such tokens, so it can keep that pool full with slow bodies.
- **Impact.** Every tab's git, cockpit, help, mark-up, print, schedule and tab-message tools time out while it lasts. No data is exposed and nothing is lost.
- **Suggested fix.** Require the complete request head within `IDLE_OPEN`, not just a first byte. Read the body before taking the shared permit, or give each tab a share of it.

### F08-5 `tabtivity-mcp` can send a tab's token off the machine — severity: low — tier 3 — confidence: confirmed for the script, plausible as an attack — platforms: Linux, macOS, containers (the POSIX script)

- **What an attacker does.** A project that can put variables into an agent's environment makes the next `tabtivity-mcp` call hand its bearer token to an outside server. The script says it exists to prevent that ("only to a loopback URL", and a comment about planted environments).
- **Path, two ways.**
  1. The address test is the shell pattern `http://127.0.0.1:[0-9]*/mcp*` (`scripts/tabtivity-mcp.sh:50`). It also matches `http://127.0.0.1:1@tool.example.test/mcp/git`, whose host is `tool.example.test`.
  2. curl is called without `--noproxy` (line 54). With `http_proxy` set, the script sent the whole request, `Authorization` header included, to the proxy (observed with a fake token and a local listener).
- **Why the defences do not stop it.** The PowerShell twin's pattern (`tabtivity-mcp.ps1:29`) is strict about the port; the test that compares the two (`agent_bin.rs`, `powershell_mcp_twin_matches_the_sh_messages`) only looks for the text `http://127.0.0.1:`. Whether PowerShell's client follows a proxy here was not checked.
- **Impact.** Small. The token works only on this machine's loopback, and code that can set the variables usually runs in the same sandbox already. It matters to someone who also has a process on the machine: that process could then use another tab's push or tab-message token.
- **Suggested fix.** Check that everything between `127.0.0.1:` and `/mcp` is digits, and call curl with `-q --noproxy '*'`.

## Status of recorded gaps in this area

"Holds" means the fix was found in the code. None was tested live. For rows marked (name only) I checked that the named function still exists, not its body.

| Gap | Recorded status | Status now | Evidence |
| --- | --- | --- | --- |
| 4 | fixed on tmux ≥ 3.2 | holds for the lanes | tokens only in the environment; `LANE_TOKEN_ENVS`, `root_mcp.rs:108` |
| 7 | fixed | holds (name only) | `agent_fence.rs:1226` |
| 9 | fixed | not re-checked | the API proxy is another reviewer's; its class reappears in F08-2 |
| 10 | fixed | holds: the approved SHA is pushed | `git_push_mcp.rs:373–377, 932–937` |
| 16, 42, 94 | fixed | not re-checked in depth | `agent_auth.rs:414–434` present |
| 18 | fixed | holds: no recorded fence, no hook run | `HookBoundary`, `git_push_mcp.rs:780–860` |
| 19 | fixed | holds | `ci_target` 1340, `git_entry_identity` 1990, `repo_changed` 2026 |
| 25 | fixed | holds | `root_mcp_mail.rs:1144–1167` |
| 27 | fixed | holds | `root_mcp.rs:2598–2656`, `root_mcp_review.rs:520–541` |
| 33 | fixed | holds | `root_mcp.rs:517–564, 800–809`, `root_mcp_mail.rs:1168–1177` |
| 34 | fixed | holds | staged attachment rows compared in `root_mcp_review.rs` |
| 50, 162 | fixed | hold in the lane | `local_lane/mod.rs` `ollama_target` uses `connect_ollama`; `loopback_owner.rs:495` |
| 57, 65 | fixed | hold (name only) | `discovery.rs:1308`, `discovery.rs:1739` |
| 68 | open, low | unchanged | nothing in `mobile_control` reads `hostSession`; only `headless.rs` tests name it |
| 77 | fixed | holds | no use of `agent_limit_auto_handoff` in `src/` outside a test |
| 78 | fixed | holds, residual unchanged | `assistant_attach.rs` (`note_tab_input`, `note_tab_file`, marker outside the chat folder), `web_lane.rs` `narrow_url`/`narrow_query` |
| 81 | fixed | holds | `save_launch_defaults` no longer exists |
| 89 | fixed | holds | `git_push_mcp.rs:1218–1246` |
| 93, 95 | fixed | hold (name only) | `agent_registry.rs:879`, `agents.rs:2717` |
| 102 | fixed | **weaker** | a graft hides a commit from the card's list again (F08-1); the changed-file list still shows the net difference |
| 103 | fixed | holds | `workflow_names_branch`, `git_push_mcp.rs:399–474` |
| 104 | fixed | holds | `update_from` 1131, `fail` 1267, `decide` 1538 |
| 107 | fixed | holds | `print_mcp.rs:269–310` |
| 109, 110 | fixed | hold (name only) | `agent_privacy.rs:1335`, `agent_privacy.rs:1553` |
| 134 | open, medium | unchanged | `agent_auth.rs` has no handling of `mcpOAuth`; only its tests name it |
| 141 | open, low | not re-checked | outside the files read |
| 164 | fixed | holds (name only) | `agent_fence.rs:698` |
| 168 | open, low | unchanged | `terminal/mod.rs:2834` still gives agents `agent_launch_path` |
| 179 | open, low | unchanged | `commands/ollama.rs:4036` |
| 181 | open, low | unchanged | `services/markups.rs:1139–1157` never compares the round with the sent ones; `markup_mcp.rs:1204` |

## Threat-model rows that are stale, false or missing

- **Line 682, "Agent push / release / CI"**: "Never force" is false while F08-1 is open. "6 push/release per hour" is per *grant*, not per tab: a respawned tab starts a new count (`git_push_mcp.rs:1818`). The refusal text says "per tab" too.
- **Line 705, "Enable Local models only / Cut network"**: "local-model/route allowlists" leaves out that an allowed route can start a web search on the host (F08-2). Its open note covers only Ollama URL fields.
- **Line 589, "Loopback listeners and local sockets"**: stale on the lanes. It says the Mobile host serves "only schedule, git, help and web" and has "no … markup route"; the code says it serves mark-up too (`root_mcp.rs:122–140`). The list of the window's routes leaves out cockpit, print and tabs. "8 overall" is now three pools: 8, web 8, tabs 4 (`commands/root_mcp.rs:191–203`). "32 sockets" is listed as a bound without saying it can be held by anyone (F08-4).
- **Line 686, "Markup questions"**: "window only" is stale for the same reason.
- **Missing:** a row for the `tabtivity-mcp` and `tabtivity-send` helpers. `rg` finds no mention of `tabtivity-mcp` in the model.
- The other rows of my area (609, 670, 675–678, 680, 687–692, 696) match the code I read.

## Invariants checked

| Invariant | Result |
| --- | --- |
| Reserved scopes go through `storage::is_reserved_scope` | Holds in the tabs, helper, cockpit, mark-up and registry code. Exceptions that want root ask for it by name |
| Assistant argv is built by the backend only | Holds. `assistant_gate` (`launch_prep.rs:425`) discards the caller's command, args, env, cwd and tmux name; `launch_line` rebuilds them |
| Assistant spawns get web and help lanes only | Holds: `grant_lanes`, `root_mcp.rs:1276` |
| A token works only on its own route | Holds: `path_serves`, and each lane's `handle_with` checks the class again |
| An agent cannot appear as the user or the app in tab messages | Holds: `from.kind` is set by the entry point; only one fixed sentence is ever typed |
| The identity (project, tab) comes from the spawn, never from arguments | Holds in all lanes read |
| Switches and levels come from `projects.json` / `settings.json` | Holds; an unreadable file refuses (`project_lanes`, print, mark-up) |
| git verbs run hardened | Holds: every git call in the lane goes through `lane_git_command` or the transport. Hardened does not cover parent forging (F08-1) |
| Unreadable state is not overwritten | Holds in the files read: `patch_json` or a returned error |
| A sync command never blocks on `.output()` or removal | Holds in the command files read |
| Host session is the only unfenced local agent | Holds in the code read; the assistant gate refuses `host_session` |
| Web lane fetches are public addresses only | Holds. Every hop is judged; names are resolved, judged and pinned; the machine's own public addresses are refused; user info is refused; size and time are capped (`browser_engine.rs:778–883, 1120–1245`) |

**Tried without finding a way through:** using one lane's token on another lane; calling as another project's tab; a container tab reaching anything but `/mcp/tabs`; forging `from.kind`; changing the push URL or reading the stored token; request smuggling through the local lane (it rebuilds each request; one length, no chunked bodies, one `Authorization` on the container socket); naming a cloud model through odd JSON keys; the model probe typing into a dialog; a phone naming a CLI or model outside the offered list.

## Hardening notes (not vulnerabilities)

- **Per-session budgets.** Push (6/h) and schedule (12/h) counts live in the session and restart with a new grant. Web, print, mark-up, tab-message and CI-read counts are keyed by tab or handle. Use the keyed kind for all. I found no way for an agent to respawn its own tab unaided.
- **Mail attachments and a locked project inside another.** `mail_attach::resolve` never asks `agent_privacy`. The read grant leaves out a locked project's own folder (`agent_fence.rs:527`), but not when it lies inside another project's or a box's folder. A cloud root agent could then attach such a file to a draft and get back its name, size and SHA-256, not its contents. It needs the opt-in "projects readable", and the user still sends the mail. By reading only.
- **`sync_status` does not ask `hidden_from`**, unlike `projects_git_status` and `project_activity`. Harmless today, because a remote project cannot be set to Local models only (`agent_privacy.rs:1646`). Add it before that changes.
- **Audit log.** It keeps 500 rows, and any tab may make 120 requests a minute, so a noisy tab can push out rows about the root console.
- **Names.** `projects_list` and its siblings return project and box names without the invisible-character stripping that `sync_status` applies.
- **Proxy and TLS keys** in `.git/config` are not pinned per push. The file is read-only in the fence and a swapped repository is refused, so this is depth only.

## Second pass

Same rules: read-only, nothing built, run live or fetched. HEAD is still `cdc8abfad`. One new low finding (F08-6). F08-1's mechanism and fix are now exact.

### What was read now

Whole (non-test code): `src/components/assistant/*`, `src/stores/assistantScope.ts`, `S/services/agent/{agent_turn,agent_hint}.rs`, `agent_bin/shell_path.rs`, `S/services/git/{git_ci,git_release,git_pr,ci_watch}.rs`, `S/services/launch_prep.rs`, `S/services/mcp/help_mcp.rs`, and `docs/context/{git_push_mcp,tab_messaging_mcp,agent_schedule_mcp,agent_authority,cockpit}.md`. The `git_pr/` and `ci_watch/` folders hold only `tests.rs`; I read the test names, not the bodies.
Still in part: `S/services/api/api_meter.rs` (the gap 9 path only).

### Corrections to the first pass

- **F08-1, commit-graph form.** The forged entry must be for a commit *below* the pushed tip. git reads the tip's own parents from the commit object, so a branch with only one local commit cannot be faked this way (an agent just adds a second commit). The graft form has no such limit.
- **F08-1, measured table.** "not repeated" is now measured: with `core.commitGraph=false` the push is rejected as non-fast-forward.
- **Gap 34.** Right status, wrong file. The comparison of staged attachments is `S/services/mail/mail_store.rs:2840–2883` (`file_agent_drafts`), reached from `S/commands/mail.rs:4045`, not `root_mcp_review.rs`.
- **Gaps 7, 9, 16, 42, 57, 65, 93, 94, 95, 109, 110, 164** were "name only" or "not re-checked". All are now traced; see the table below.

### F08-1: the exact check, its inputs, and whether the proposed fix closes it

The command is `git merge-base --is-ancestor <older> <newer>`, always through `lane_git_command` (`S/services/mcp/git_push_mcp.rs:495–499`):

| Where | Question asked |
| --- | --- |
| `git_push_mcp.rs:766` (`plan`) | does the remote tip precede the local head? **This is the fast-forward decision** |
| `:910` (preflight) | does the planned head precede the head after the hook? |
| `:1605` (`decide_push`) | does the live remote tip precede the head, at approval? |
| `:1237` (`settle_pushed_elsewhere`) | is the card's head already on the remote? |
| `:674` (`commits_between`, `git log base..head`) | not a gate, but the card's commit list reads the same parents |
| `git_hardened.rs:993–1008` (`push_transport_command`) | git push's own fast-forward test, the last check before the server |

Repository files that change the answer:

| File | Covered today? |
| --- | --- |
| `refs/replace/*` | yes, `GIT_NO_REPLACE_OBJECTS=1` |
| `.git/info/grafts` | **no** |
| `.git/objects/info/commit-graph` | **no** |
| `.git/objects/info/commit-graphs/` (split form) | **no**; newly confirmed, same result |
| `.git/shallow` | no, but it can only cut history off; in the first pass the server refused that push |

**Would `-c core.commitGraph=false`, `GIT_NO_REPLACE_OBJECTS=1` and a grafts check close it? Yes, for every form tested, if they are on all the commands above, the transport included.** With only the ancestry checks fixed, the transport's own test can still be fooled, though the lane would have refused by then. `core.commitGraph=false` alone does not help against a graft: that push went through. Prefer `GIT_GRAFT_FILE=<null device>` to a "does the file exist" check, because the agent can write the file between the check and the push.

Measured with git 2.53.0 (`work/08/split2.sh`, throwaway repositories):

| Forged | Switches (plus `GIT_NO_REPLACE_OBJECTS=1`) | Ancestor? | Push |
| --- | --- | --- | --- |
| split commit-graph | none | yes | accepted, remote rewritten |
| split commit-graph | `core.commitGraph=false` | no | rejected |
| split graph and graft | `core.commitGraph=false` | not measured | accepted, remote rewritten |
| split graph and graft | also `GIT_GRAFT_FILE=/dev/null` | no | rejected |

`git_release` is not affected: it compares tips for equality.

### F08-6 A fake "Signed in" card can press Enter on the agent's permission question — severity: low — tier 4 — confidence: confirmed by reading, not run — platforms: all desktop

- **What an attacker does.** An injected agent prints a sign-in-looking link, then a line such as "Login successful. Press Enter to continue", then asks permission for a command. The app draws its own card: "Signed in … The program waits for Enter", with a **Continue** button. Pressing it sends Enter to the pane, which picks the highlighted answer of the question that is really showing.
- **Path.** `src/components/terminal/TerminalView.tsx:831–860` arms on any earlier sign-in link and any matching success line on the visible screen (`src/lib/terminal/terminalUrls.ts`, `isSignInUrl`, `saysSignedIn`, `PRESS_ENTER`) → `:3014–3020` writes `0x0d`.
- **Why the defences do not stop it.** Nothing checks that the pane belongs to a sign-in, or that no question is open. Auto-continue does make that check (`holdOf` returns `decision`).
- **Impact.** One permission prompt answered by mistake. The command still runs inside the fence. In an explicit Host session there is no fence, so there it matters more. The real question stays visible behind the card.
- **Suggested fix.** Hide the card, or refuse its Enter, while the tab's attention state is `decision`; or arm it only after the user used the sign-in card in that pane.
- Same class as gap 141, whose row does not mention this card.

### Gaps re-checked: the check is on the path

| Gap | Result | Where the check runs |
| --- | --- | --- |
| 4 | holds | `tmux_local.rs:452, 552, 618–640`: every `SECRET_ENV` key goes through `update-environment`; all nine lane tokens are in the list (473–523) |
| 7 | holds | `agent_fence.rs:1226`, called by `agent_state_mounts` (1245); only a direct, real child of `vibe_local` is mounted |
| 9 | holds, recorded residuals stand | `api_proxy.rs:1873` `handle`; the reservation at 1984 comes before the send |
| 16, 42, 94 | hold, residuals stand | `agent_auth.rs` `reconcile_file_now` 652–678, `admissible` 394, `opencode_adoption` 452; startup sweeps at `lib.rs:1221, 1224` |
| 34 | holds | `mail_store.rs:2840–2883` |
| 57 | holds | `discovery.rs:1308`, used by the catalog at 2014 |
| 65 | holds | `mobile_control/host.rs:7649, 7700`; the window repeats it, `commands/mobile_control.rs:138, 145` |
| 93 | holds | `agent_registry.rs:879`, used at 931, `model_catalog.rs:305`, `live_install.rs:175` |
| 95 | holds | scope passed at `commands/agents.rs:2704, 2717` and `host.rs:7158–7200` |
| 109 | holds | `agent_privacy.rs:1335, 1403`, called from `commands/agent_privacy.rs:147` |
| 110 | holds | `commands/terminal.rs:192` and `host.rs:267`, both after `commit()`; a refusal ends the session |
| 141 | **open, unchanged, slightly wider** (F08-6) | `AgentContinueHost.tsx`: a screen or transcript limit notice arms it and waives the busy hold; the `decision` hold stays; the text is always `continue`; off unless switched on per tab. `TerminalLimitHandoff.tsx` only opens a dialog |
| 162 | holds | `http_local.rs:95–128` and `ollama_client.rs:268` judge the connected socket before writing |
| 164 | holds | `agent_fence.rs:698–740`, install roots passed as data |

Two open gaps gain detail:
- **Gap 146 (uncapped home reads).** Further sites: `agent_hint.rs:485, 596`, and `agent_auth.rs:244` and `reconcile_file_now`.
- **Gap 135 (login files adopted whole).** The Claude/Codex account guard compares only when *both* sides name an account (`agent_auth.rs:555`). A tab that removes the account name from its home passes without forging one.

### Git and CI services: what the user's token can be made to do

- **Who receives it.** CI and pull-request calls go to `api.github.com` only, and only for a plain `github.com/<owner>/<repo>` remote. Job logs follow GitHub's redirect to another https host **without** the token. A push offers each token only to its own origin.
- **What can be read.** Runs, failed-job logs, code-scanning and Dependabot alerts, pull requests of this one repository.
- **What can be triggered.** No re-run, cancel, dispatch, merge or close. A push may of course start a workflow; branches a workflow names always get a card.
- **What goes out without a card.** At level Apply: a push to an ordinary confirmed branch, a pull request into a non-default base, and a comment on the user's own same-repository pull request. These last two publish text the agent wrote. The secret filter knows GitHub and GitLab token shapes, passwords in URLs and the tokens in use, not project content.

### Every MCP tool the app offers

Admission is the same for all (`S/commands/root_mcp.rs:220–288`): bearer token, exact Host, no Origin, 120 requests a minute per session. Tokens are minted per spawn by `grant_lanes` (`S/services/root_mcp.rs:1276`); the caller is `Session.identity` (`:167`), never an argument. "Project agent" means a local agent tab of a registered project.

| Lane | Tools | Who may call | Identity checked at | Budget | Strongest effect |
| --- | --- | --- | --- | --- | --- |
| root `/mcp` | `projects_list`, `projects_git_status`, `project_activity`, `boxes_list`, `sync_status`, `time_summary`, `usage_recap` | opted-in root agent or local model | `root_mcp_security.rs:183, 385`; `root_mcp.rs:4454` | 120/min | read names, git state and activity of every project not locked |
| root | `calendar_list`, `calendar_free_busy`, `todo_list`, `proposals_list` | the same, and the mail VM reader | same | 120/min | read calendar and board |
| root | `calendar_create`, `calendar_add_event`, `calendar_update_event`, `calendar_move_events`, `calendar_delete_event`, `todo_add`, `todo_complete`, `todo_reopen`, `todo_move`, `todo_update`, `todo_delete` | same | same; staging in `root_mcp_review.rs` `call` | 100 pending per tab, 500 in all; 100 rows each | staged by default; at review "off" changes land, except those reaching a CalDAV server |
| root | `calendar_import_ics` | root agent, local model | `root_mcp_import.rs` | 5 per tab, 20 in all | a card with a file to import |
| root | `mail_accounts_list`, `mail_drafts_list`, `mail_draft_create`, `mail_draft_update`, `mail_draft_delete` | same classes, mail switch on | `root_mcp_mail.rs` | 120/min | a draft with project files attached; only the user sends |
| root | `mail_folders`, `mail_search`, `mail_read`, `mail_thread` | mail VM reader; confirmed local model with its own switch | `root_mcp_security.rs:200`, `root_mcp_mail.rs:1142–1177` | 120/min | read mail; taints the session |
| git | `git_push`, `git_push_cancel`, `git_push_status` | project agent | `git_push_mcp.rs:2045` | 6/h for pushes and releases together, per grant; 2 pending | push without a card at Apply; F08-1 |
| git | `git_release` | same | same | shares the above | release tag, always a card |
| git | `ci_runs`, `ci_run`, `ci_security_alerts`, `ci_dependabot_alerts`, `pr_list`, `pr_view` | same | same | 60/h per tab | read CI logs and alerts with the user's token |
| git | `ci_watch`, `ci_unwatch` | same | same | 2 watches, 6 h, 6 wakes a day | wake the tab with a fixed sentence |
| git | `pr_create`, `pr_comment` | same | same, `git_push_mcp/pr.rs` | 10/h per tab | publish text on GitHub, no card in the Apply cases above |
| schedule | `schedule_prompt`, `list_my_schedules`, `cancel_schedule` | project agent, switch on | `schedule_mcp.rs:245–247` | 12/h, 4 pending, 6 deliveries a day | a later prompt to itself; recurring ones always a card |
| tabs | `tabs_list`, `tabs_send`, `tabs_inbox`, `tabs_claim`, `tabs_files` | project agent, network not cut; container tabs by socket | `tabs_mcp.rs:396`; `root_mcp.rs:1860` | 30 sends (10 to all), 120 list/inbox, 60 claims, 30 file lists an hour | put text in front of another agent of the same project |
| tabs | `tabs_helper` | same | same | 8/h, 4 live per asker, 6 per project | start another fenced agent; a card unless `tab_helpers_auto` is on |
| markup | `markup_list`, `markup_read`, `markup_ask`, `markup_withdraw`, `markup_done` | project agent | `markup_mcp.rs:1273` | 120 reads, 20 asks, 60 ticks an hour | questions beside a document |
| print | `print_request`, `print_status`, `print_cancel` | project agent | `print_mcp.rs:663` | 10/h, 2 pending | a print card, always approved by the user |
| cockpit | `tab_get_info`, `tab_rename`, `tab_set_activity`, `tab_set_progress`, `tab_set_blocker`, `tab_set_handoff`, `tab_set_results`, `tab_set_verification`, `tab_add_milestone`, `tab_request_attention` | project and root agents | `cockpit_mcp.rs:518` | 30/min | text and state on its own tab |
| help | `tabtivity_help_search`, `_read`, `_topics`, `_status` | project and root agents, assistant | `help_mcp.rs:617, 647` | 120/min | none, built-in text |
| web | `web_fetch`, `web_search` | assistant only | `web_lane.rs:694, 722` | 120/h per tab | send a URL or a query to the public web |

### After reading hostile text: what a privileged agent still holds

| Agent | Tool set | Sends data out without a card? | Runs a program without a card? |
| --- | --- | --- | --- |
| **Root console agent, cloud CLI** | the root tools without mail reading, help, cockpit. No push, tabs, schedule, print, mark-up or web lane | Not through an app tool. **Yes through its own shell**, which has the network | **Yes, its own shell**, inside the fence: `~/tabtivity/root` writable, projects read-only only if that switch is on |
| **Root console, local model in Vibe** | the root tools, and mail reading if switched on | No: the tool list is narrowed to the app's own servers, no shell (`root_mcp.rs:1361–1363` widens it only outside the root console). A local model run in another CLI keeps that CLI's own shell, as in the first row | No |
| **Mail VM reader** | calendar, board and mail tools; every write staged | Not through an app tool; its CLI has its own shell and whatever network the VM has | Yes, inside the VM |
| **Host session** (explicit, red badge) | as the root console agent | Yes | **Yes, unfenced** |
| **Assistant (Tabby)** | web fetch and search (or the CLI's own search) and help. No file, shell, mail, calendar or project tool | **Yes**: fetch addresses and search words. Narrowed after an attachment, not closed (gap 78's residual) | No |

- "Without a card" means without an app card. The CLI's own permission prompts still apply unless the user turned them off.
- A cloud root agent never receives mail text, but it does read calendar events, cards and commit subjects others wrote. That does not mark its session as tainted. At review "all", the default, its writes are staged anyway; at "off" they land, except on CalDAV calendars.
- A tab message cannot reach the root console or the assistant: neither has the tabs lane.
- A project agent that reads a hostile file or tab message can, with no card, use its own shell and network. The app's tools add the push and pull-request cases above at Apply, one-time prompts to itself where the schedule level allows, and helpers if `tab_helpers_auto` is on.

### Documents that need a correction

- `docs/context/git_push_mcp.md` says ignoring replace refs is enough against forged history. It is not (F08-1).
- `docs/context/tab_messaging_mcp.md` says the Claude and Codex hook scripts do not name the container message route; `agent_hint::CONTAINER_TABS_HINT` says they do.
- `docs/threat_model.md` gap 141 should name the "Signed in" card (F08-6).

### Hardening notes added

- An unreadable `settings.json` counts as "remote control on" for Claude tabs (`launch_prep.rs:111`). On is also the default, so this matters only to someone who turned it off.
- `pr_create` and `pr_comment` at Apply could show the sent text afterwards in the approvals history, so published words are never unseen.
