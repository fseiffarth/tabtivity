# Agent git push MCP

Desktop v1: a fenced agent tab can ask
Tabtivity to push the project it works in, without a credential ever entering the
fence. Globally **on** by default since 2026-09-26 (`Settings::git_push_mcp`,
absent = on, `false` = off; Settings → Manage CLIs) — the fence has to stay
usable, and the default level only proposes. When on, every new local
project-agent spawn (not a container tab; not
a remote, VM or container project; not a folder outside any git repo at spawn,
`git_entry_identity` is `None` — every call would fail there, and a repo made
later answers `repo_changed` anyway) gets the `tabtivity-git` server on `/mcp/git`
with a `Caller::Pusher` token bound to the tab, the project and the trusted
entry's canonical directory. The per-project level lives in the `projects.json`
entry's `git_push_mcp` block (`level` off / propose / apply, `protected`,
`confirmed_url`), default **propose** (absent = propose, so every agent push
or release is a card the user clicks), also on the project pill menu. An `off`
project still gets the tools: every write answers `level_off` naming the
setting, so the agent can tell the user where to turn it on.

Tools: `git_push_status` (read-only), `git_push { branch?, note? }`,
`git_push_cancel { id }`, `git_release { tag?, note? }` (below), and the
read-only CI reads `ci_runs`, `ci_run`, `ci_security_alerts`,
`ci_dependabot_alerts` (below), the pull-request tools `pr_list`, `pr_view`,
`pr_create`, `pr_comment` (§ Pull requests) and `ci_watch` / `ci_unwatch`
(§ Fix CI while I'm away). No
remote, URL, refspec or force selector
exists. Every failure is a normal tool result with a fixed `category`, one
`message` saying what to do next, capped and redacted `output`, and `state`.

**Instructions vs skill.** The server's `instructions` hold only the rules that
must hold without a skill; the routine, limits and budgets are the
`<slug>-git` skill (`agent::lane_skills`, tests pin them to the lane's
constants). `docs/mcp_skill_split_plan.md` says why.

## Why two phases

`commands::git::git_push` runs the repo's `pre-push` on the host with
`TABTIVITY_GIT_TOKEN` in the environment after `exec_trust` approved the hook
*files*; what those files run is not fingerprinted (this repo's hook runs
`scripts/privacy-check.sh` and `scripts/bump-version.sh`, both agent-writable).
Fine for a user's click, a fence escape once the agent can trigger the push.
So an agent push never runs project code on the host, and no process that
runs project code holds the token:

1. **Preflight, fenced, no token.** `resolve_pre_push_hook` finds the hook the
   way `exec_trust` does (`rev-parse --git-path hooks`). It runs with git's
   arguments (`<remote> <url>`) and stdin line, `TABTIVITY_PUSH_PREFLIGHT=1`, the
   token variables removed, inside `agent_fence::one_shot_command` for the
   fence scope recorded on the tab's push identity
   (`PushBinding::fence_scope`, copied into the proposal) — a *narrower*
   profile built from the same primitives (project/box roots, allowlist,
   git-control guard, credential and state masks), none of the tab's
   agent-home or launcher mounts. On Linux that is bubblewrap; on macOS a
   `preflight.sb` Seatbelt profile run through `sandbox-exec`
   (`one_shot_seatbelt_inputs`: temp writable, the whole state dir hidden, no
   agent home; `HOME` stays the user's with reads under it denied except the
   allowlist). The token is minted in `launch_prep::prepare` before the fence
   is decided, so the spawn path stamps the scope onto the binding
   (`TokenStore::stamp_push_fence_scope`) once the decision is `Fenced` and
   the wrap succeeded, before the agent process exists. **No recorded scope,
   no hook run** (gap 18): the hook is agent-writable, so a missing scope is
   `fence_unavailable`, never a host fallback (the host branch exists only in
   the hook tests). A Pusher exists only for a local project agent, which is
   always fenced on Linux and macOS, and the root console's unfenced Host
   session gets no Pusher. A fence that cannot run fails closed too
   (`fence_unavailable`). Windows has no fence: an agent there runs on the
   host with the user's rights once the user accepted that, and the spawn
   path stamps `PushBinding::unfenced_host` for exactly that decision
   (`NotApplicable { reason: "platform" }`, local agent only — never an ssh
   or docker wrap, whose boundary a host run would cross). Its preflight
   (`HookBoundary::TrustedHost`, 2442g) runs the hook on the host, through
   Git for Windows' `sh.exe` (`git_hardened::hook_command`), token removed as
   everywhere, and only while `exec_trust` holds the user's approval of the
   repo's hooks — the git bar's own gate. An unapproved or changed hook
   never runs: the request waits `pending` on a "Review hooks…" card
   (`Proposal::hooks_trust`, the gate's `TrustRequest`) that opens the shared
   hook dialog; approving records it (`exec_trust_approve`) and `decide`
   re-runs the request from its plan (`retry_after_hooks`), which may stage
   an ordinary push card next. It used to refuse with "push once from the
   git bar", which left the user hunting for a prompt that agent pushes
   never raised. This gives the agent nothing it lacks (it can run the hook
   itself), and keeps the rule that the app runs no project code the user
   has not approved. A repo without a hook pushes on every platform. The scope used to come from the fence registry
   (`fenced_scope_of_tab`), which a stale `pty_kill` could clear after a
   pane remount — then the hook ran unfenced. Exit ≠ 0 refuses with
   the hook's output; five minutes is the cap. Commits the hook adds are
   picked up: the plan's SHA, commit list and diffstat are re-read, and the
   hook runs once more on the new tip, so its stdin line always names the SHA
   that is pushed (a scan then covers every commit that leaves); a hook that
   adds commits on that second run too is `preflight_failed`.
2. **Transport, host, hooks off.** `push_transport_command`:
   `hardened_git_command_in` (pins `core.hooksPath=`, so
   `reference-transaction` is off too) with the scoped inline credential
   helpers of the project's `GitAuth` (`git_hosting`: the project's own token
   for `token_origins(project)`, else each host default for its own host), `GIT_TERMINAL_PROMPT=0`, `--no-verify`,
   the URL positional and the one refspec `<sha>:refs/heads/B` — the SHA the
   plan validated (Apply) or the approved card showed (Propose), never the
   branch by name: `.git` refs stay writable in the fence, so the agent could
   move the branch between the approval and the transport (gap 10, #2344).
   The lane's own git reads (`lane_git_command`: plan, commit list,
   `merge-base`), the hook and the transport set `GIT_NO_REPLACE_OBJECTS=1`:
   a `refs/replace` graft (writable in the fence) would otherwise hide a
   commit from the card and the scan while `pack-objects` still sends it, or
   pass push's fast-forward check for a rewrite of the remote branch.

`.githooks/pre-push` knows the variable: under it the signing reminder (gh +
network) is skipped, the privacy scan and bump commit run as before, and it
exits 0 instead of re-pushing and aborting. Without it nothing changed.
Either way the bump commit is made from a private index inside the git dir
(the fence's `/tmp` is not the host's), so it holds the five version files
and nothing else that was staged; uncommitted edits in those files stop the
bump, since they would ride into a commit the scan never saw.

## What may be pushed

Decided on the host from the hardened git's view and `projects.json`; nothing
from the in-folder `project.json`. The checked-out branch only (`branch` must
name it), with a same-named upstream (`branch.B.remote` / `.merge`). Never a
listed `protected` one. The remote's default branch — `ls-remote --symref
HEAD` — and `main`/`master` whatever the remote says, and any branch a workflow of
the pushed commit names in its `on.push.branches` (a literal name or a literal
prefix such as `release/**`; a bare `**`, a negation or no filter names nothing;
read from the commit's committed blobs, `workflow_names_branch`; past 20 files or 64 KiB a file the check cannot read in full makes every branch need a card;
gap 103) are pushable but **always staged**,
whatever the level (`Plan::to_default`, `must_stage`; the card says so). Until
2026-10-26 it was refused outright, which left the lane useless in every
project that works on `main` alone: the agent fell back to a fenced
`git push`, which has no credentials, and handed the push to the user. The
click keeps the user's decision; a project that wants `main` closed lists it
under `protected`. `git_push_status` reports `defaultBranch` (the local
`refs/remotes/<r>/HEAD`), and the server instructions tell the agent that a
shell `git push` cannot work in its sandbox.
The remote branch must exist; the push is fast-forward only (`merge-base
--is-ancestor` against the `ls-remote` SHA, `diverged` otherwise, never
retried). No tags, no deletes, no `+`. The URL is the raw `remote.<r>.url`,
passed positionally so `pushurl` plays no part; because a repo-scope
`url.*.insteadOf` / `pushInsteadOf` would still rewrite a positional URL, its
presence refuses (`url_rewritten`). The first push to a URL stages for the
user's confirmation whatever the level, and pressing Push records it as
`confirmed_url`; a changed URL asks again. An https URL whose host has no stored token
is `auth_failed` up front.

## Levels, budget, proposals

`admit` validates arguments and takes the budget before any git runs: six
`git_push` calls per tab per rolling hour (`Session::admit_push_rate`), at most
two pending/running requests per tab. A request that gets staged dismisses the
tab's older still-pending ones of the same kind, and every tab's pending
pushes of the same branch in the same checkout (`supersede_older`; the card
no longer matches the branch), so a pending push never counts against a new
push. A push that goes out dismisses the branch's other pending cards
(`dismiss_pushed_branch`), and a card whose commit the remote already holds —
pushed from a terminal or the git bar — is dismissed when the *window* refreshes
the card list (`git_push_mcp_proposals` starts `settle_in_background`): one
`ls-remote` of `refs/heads/<branch>` at the card's stored URL (never the
agent-writable `remote.<name>.url` or the tracking ref, gap 89), 15 s, once per
card per 30 s, settling only when the remote's tip is the card's commit or a
descendant; an unconfirmed URL, no token or a failure leaves it pending, and
`git_push_status` never asks. A card the system closed (`Proposal.dismissed_by` =
`system`: settled, superseded, withdrawn by the agent) stays on the card list
with its reason until cleared; the user's own dismissal hides. Every status
write after admission is a compare-and-set (`update_from`); `decide` claims the
card (`Running`) under the project lock, and `fail()` never replaces `Pushed`
(gap 104). A `git_push` creates a proposal record
and runs plan → preflight → stage-or-push on a worker under a per-project lock;
the call waits up to 18 s (the listener's sockets live 30 s) and otherwise
answers `running` with the id. **propose** stages after the preflight, so the
card shows the *final* commit list, bump included; **apply** pushes at once.
Approval binds the post-preflight SHA: a branch moved before the click is
`stale_approval` (the card no longer describes it, so the user decides
again); one moved after the check changes nothing, because the transport
pushes that SHA itself. A moved remote is re-checked for fast-forward. Unapproved proposals expire after
24 h; records live 24 h in memory beside the tokens (neither survives a
restart) and go with a revoked session. Dismissing a *finished* card
(`git_push_mcp_clear`) only sets `cleared`: the card hides it, while
`git_push_status` still reports the outcome to the agent. A card the user
approved with Push or Release clears itself once it reads *pushed*
(`GitPushProposals`); a failed one, or one an agent applied, waits for its
Dismiss. There is no typed notice into the
tab — the schedule lane types *prompts*, and a push outcome must not become one
— so a `staged`/`running` result tells the agent to poll `git_push_status`.
The audit ring keeps the session, tool and category; never the note or output.

Output hygiene: last 8 KB, invisible controls stripped
(`root_mcp_mail::strip_invisible`), every token of the call's `GitAuth`, `ghp_`/`github_pat_`/
`glpat-`-shaped tokens and URL userinfo replaced by `[redacted]`. <!-- privacy-check: ok — names token prefixes, holds none -->

## Wiring

Copied from the schedule lane: `Caller::Pusher`, route `/mcp/git` checked
before the body read (`path_serves`), its own branch in `commands::root_mcp::
handle`, tools known only to `git_push_mcp` (the root registry never serves
the class; tests hold that). `root_mcp::lane` gives every class its lane, so
the schedule, push and help tokens coexist on one tab and a respawn replaces
only its own. Spawn: `apply_git_push_to_spawn` after the schedule wiring,
Claude `--mcp-config`, Codex `-c mcp_servers.tabtivity-git…`, tool-tagged Vibe
merged into `VIBE_MCP_SERVERS`, other CLIs the inert `TABTIVITY_GIT_MCP_TOKEN` /
`_URL` pair. `SpawnTokenGuard`, the PTY exit path, `tmux_local::SECRET_ENV` and
`sandbox::is_secret_exec_env` know the new variable. Sessions appear in MCP
session access with Revoke (which drops the session's proposals). State
changes ring `git-push-mcp-changed` through a change hook the command layer
installs, so the service stays `AppHandle`-free.

Frontend (`components/agents/GitPushMcp.tsx`): switch + per-project level and
protected list in Manage CLIs, pill-menu level (apply asks first), the card in
the git bar (`ProjectFilesView`) and the Agents view. Everything carries the
`gitPushMcp` untested id.

## Known limits

- **The token is inherited** by every process in the tab, as with schedule
  and root (`docs/context/root_console.md`). Hence propose by default and
  fixed rules even at apply.
- **The preflight can lie**: it runs agent-writable code with the agent's own
  authority, so a hook's privacy scan is only as strong as the fence. Inside
  the fence `$HOME` is empty, so this repo's per-user
  `~/.config/tabtivity/privacy-denylist` is not seen there (the per-clone
  `.git/info/privacy-denylist` is). CI's privacy job is the backstop. What the
  lie cannot do is touch the token or the host.
- Hooks other than `pre-push` do not run for agent pushes. Global
  `insteadOf` rewrites are the user's own and apply as they do to the Push
  button.
- **Tabs the Mobile host started with no window** (`docs/headless_mcp_plan.md`)
  get the lane from the host's own listener, which never reads the keychain
  (`git_push_mcp::serve_without_keyring`): `git_push` / `git_release` answer
  `window_required` (after argument checks, costing no budget), CI reads go
  without the token, and a private repo's `not_available` says why. Queuing
  those requests for the window's card is phase 2 of that plan.
- **CI confirmations are per project and never expire**: an allowed
  `owner/repo` stays in `git_ci_repos` until the entry is edited by hand
  (no UI lists or removes them yet). A tab whose project had no repo at
  spawn — or whose user ran `git init` after it started — gets
  `repo_changed` for push, release and CI until it is restarted.
- Watches, like proposals, are lost on restart. A notice the window already
  queued is delivered even if the switch goes off before the tab is idle.
- An unattended push can change what a workflow with a bare `on: push` runs
  with the repo's CI secrets, as at Apply.
- `pr_view` reads one page of reviews (100): on a longer pull request the
  "last 10" are of the first hundred. The compare behind a new pull-request
  card lists at most 250 commits and 300 files.
- The CI-read budget also counts `ci_watch`; the poller's own requests are
  outside it.
- Out of v1: phone approval cards, remote/mirror projects, creating remote
  branches, other forges' token quirks, a typed outcome notice.

## Pull requests (`services::git_pr`, `git_push_mcp::pr`)

The repo is the CI reads' one (`ci_target`: confirmed push repo or allowed on
an "Allow CI" card, which covers pull requests too); never an argument. The
head is always `<owner>:<checked-out branch>`.

- Reads work at every level and share the 60/h CI budget. `pr_list
  { state?, limit? }`; `pr_view { number }`: description, checks on the head,
  the last 10 reviews, 15 review comments and 15 comments, 2 KB a text and
  16 KB in all (newest first), each with its author and labelled as other
  people's data.
- `pr_create { title, body?, base?, draft?, note? }` and `pr_comment
  { number, body, note? }`: `level_off` / card / at once, as pushes. Title
  256, body 20 000, comment 8 000 characters. A token shape refuses
  (`secret_in_text`). Ten writes per tab per hour, apart from pushes; the
  two-pending limit is shared.
- `pr_create` needs the branch's remote tip to equal the local one
  (`not_pushed`), a base that exists and differs (default: GitHub's default
  branch), something to merge (`no_commits`) and none open already
  (`pr_exists`, with `prNumber` / `prUrl`). Commits and files on the card come
  from GitHub's compare.
- **Always a card**, even at Apply: base default/`main`/`master`/protected
  (the project's list or GitHub's), a repo only CI-allowed, @mentions, links
  into another repository, a line starting with `/`; and for comments, a
  fork's pull request or one the token's user did not write.
- **Binding.** A pull-request card holds repo, head branch and SHA, base and
  the text; a comment card the PR number, its head SHA and the text. Approval
  reads them again (`stale_approval`, `pr_not_open`, `pr_exists`,
  `ci_repo_unconfirmed`) and posts the stored text unchanged. An opened pull
  request or posted comment ends `pushed`.
- A newer pull-request card replaces the tab's (and the branch's) older one; a
  comment card only the tab's on the same pull request; a push that moves the
  branch dismisses its pending pull-request card.
- Endpoints and fine-grained permissions: reads need Pull requests: Read (and
  Checks: Read for the checks), `pr_create` Pull requests: Read and write plus
  Contents: Read, `pr_comment` posts to the issues endpoint with Pull
  requests: Read and write (not verified against GitHub that Issues: write is
  not needed as well).

## Fix CI while I'm away (`services::ci_watch`)

A per-project switch, off by default: `git_autopilot_until` in the trusted
`projects.json` entry (never `project.json`, never in a bundle), at most 24 h
ahead (the window offers 08:00, 12 h or a custom clock time), off by itself after that. Commands `git_autopilot_get/set`,
`git_ci_watches`, `git_ci_watch_cancel`, `git_ci_watch_wake_claim`. While on:

- `git_push` at Propose runs as Apply. Everything that always cards still
  does (default, `main`, `master`, workflow-named branches, a first push to a
  URL), protected branches stay refused, releases and pull requests follow
  their own rules, Off stays off.
- `ci_watch { run? }` watches a run (default: the newest unfinished one of the
  checked-out tip, else its newest): `watching`, or `completed` when it is
  already over (nothing watched), `no_run`, `watch_limit`, `autopilot_off`,
  `window_required`. `ci_unwatch { run }` drops it.
- One thread polls each watch every 3 minutes; the run's `completed` status
  owes the tab one notice, the constant `ci_watch::NOTICE`, which the window
  claims and queues through `queuePromptForTab`'s idle gate. Nothing from
  GitHub is in it.
- Two watches per tab, six hours each; six notices per tab per local day; one
  unanswered at a time (answered by the tab's next `ci_runs` / `ci_run`, a
  respawn, or six hours). A closed or exited tab, or the switch going off,
  drops watches and pending notices. Rows are kept a day for the morning
  review.

## Releases (`services::git_release`)

The git bar's **Release** button (shown when a local project's own repo has
a remote, nothing unpushed and nothing incoming) and the agent's
`git_release` share one path: tag the checked-out branch's tip, annotated and
never signed (`-c tag.gpgSign=false`, so a repo `gpg.program` cannot run), and
push the one refspec `<tag object>:refs/tags/T` through the hooks-off
transport — the local tag's object read once and checked to peel to the
tip (`stale_approval` otherwise), so a tag re-pointed before the transport
is not what leaves. Refused unless the tip is exactly the remote branch's SHA
(`not_pushed`) — a tag can never publish commits the branch push (and its
privacy scan) did not — and unless `T` is new on the remote (`tag_exists`;
never moved). On a github.com remote the tip's CI must also have passed
(`git_ci::tip_ci`): the latest run of each workflow the branch push started
on that commit; any still queued/running → `ci_pending`, any finished
without passing → `ci_failed`. No runs (no CI for that branch) passes, and
CI that can't be read (no access, offline) doesn't gate — this repo's
`release.yml` re-checks server-side and deletes a tag whose CI failed. A local tag already on the tip is reused; one this call made is
deleted again when the push fails. The suggested name is `v<version>` from
the first of `package.json`, `src-tauri/tauri.conf.json`, `tauri.conf.json`,
`Cargo.toml`, `pyproject.toml` at the tip, unless that tag already names
another commit (version not bumped), else the latest `v*` tag counted up. The
button runs behind `exec_trust` like Push (with no stored token the user's
own credential helpers answer); the agent path needs a stored token for https
and is **always staged**, whatever the level: approval re-plans against the
live remote and binds the proposed tip (`stale_approval` if it moved). The
button skips the `pre-push` hook (this repo's only guards branch pushes and
the signing reminder; the release job refuses unsigned anyway).

## CI reads (`services::git_ci`)

`ci_runs { ref?, limit?, failedOnly? }`, `ci_run { id }` and
`ci_security_alerts { ref?, limit? }` let a fenced agent read why the build,
the tests or the security workflow failed. `ci_dependabot_alerts { limit? }`
reads the open Dependabot alerts; GitHub raises those on the default branch
only, so the description tells the agent to compare with its own branch's
lockfiles. A 403 with a token names the fine-grained "Dependabot alerts:
Read-only" permission (`git_ci::dependabot_failure`); the token-scope guide
(`GitTokenScopes.tsx`) lists it and "Code scanning alerts: Read-only". Tabtivity calls api.github.com from
the host; the repo is the checked-out branch's upstream URL (else `origin`),
github.com only (`not_github`), never an argument, resolved once per call
(`git_ci::resolve`). The token goes to the API
only when `https://github.com` is one of the project's token origins.

**Only a confirmed repo is read** (gap 19, decision A2). `.git/config` is
read-only in the fence only when it existed at spawn, so an agent in a
repo-less folder could `git init`, point `origin` at any private repo the
token can see, and read its logs and alerts. Now `git_push_mcp::ci_target`
reads only when the remote's lowercase `owner/repo` equals the repo of the
policy's `confirmed_url`, or is listed in the entry's `git_ci_repos`
(lowercase `owner/repo` strings, beside the `git_push_mcp` block, not in it:
`ProjectPolicy` is `deny_unknown_fields`, so an older build would read a new
field there as an invalid policy). Anything else answers
`ci_repo_unconfirmed` and stages an **"Allow CI for <owner/repo>"** card
(`Kind::CiRepo` in the proposal store, `url` the remote URL, no branch): one
card per project and repo, deduped against a waiting one, outside the push
budget and the pending limit of two. Allow (`git_push_mcp_decide`) appends
the repo to `git_ci_repos` and ends the card `allowed`; Dismiss works as for
pushes. Neither `git_ci_repos` nor the policy's `confirmed_url` travels in
a project bundle, either way (`git_push_mcp::drop_confirmations`, as phone
access): a bundle may name any repo. A tab of the Mobile host (no window, no card) gets
`ci_repo_unconfirmed` with "restart this tab from the window". The release
gate runs the same check before `tip_ci` on the agent path (its pending or
failed workflow names reach the agent in the refusal), refusing before any
request and staging the same card; the user's own Release button is not
gated.

**A git dir that appeared after spawn is refused** (defence in depth).
`grant_git_push` records the `.git` entry git discovery finds from the bound
directory (nearest `<ancestor>/.git` that git would stop at: a pointer file,
or a folder holding `HEAD`, `objects` and `refs` — an empty `.git` that a
later `git init` fills in place is passed over; a link counts as its target)
as `(dev, ino)` in
`PushBinding::git_at_spawn`; before every `git_push`, `git_release` and
`ci_*` the walk is redone, and no entry at spawn, or another one now (a
`git init` in a repo-less project, or a nearer `.git` planted under a parent
repo), answers `repo_changed` ("restart this tab"). Bare-layout folders need
no check: the lane's git runs with `safe.bareRepository=explicit`. Windows
records presence only (no stable inode in std, and no fence there). `ci_run`
returns jobs and steps and, for up to three failed jobs, check annotations and
a log excerpt (120 lines before the first `##[error]` to 20 after the last;
timestamps and ANSI stripped; 12 KB; redacted). Job logs are fetched through
GitHub's redirect without the token, at most 32 MB read, the last 4 MB kept.
Budget: 60 reads per tab per hour (`git_ci::admit_rate`). Nothing writes — no
re-run, cancel or dispatch. Reads work at every level, `off` included.

## User-run live QA

Only after choosing to load a build with the backend; agents never restart
the app.

1. Settings → Manage CLIs: turn on agent pushes. Set this project to Propose
   (pill menu or the row). Open a fresh fenced Claude tab.
2. Commit something trivial and ask the agent to push. The git bar shows a
   card asking to confirm the URL; its commit list should include the bump
   commit. Press "Confirm URL and push"; check GitHub, and that the agent's
   `git_push_status` reports `pushed`.
3. In a project that works on `main`, ask it to push `main` at Apply: a card
   says it always waits for you and lists the changed files (workflows first). List `main` as
   protected: expect `branch_protected`. Ask for a force-push or a tag: the
   tool cannot express either.
4. Make `scripts/privacy-check.sh` exit 1: expect `preflight_failed` with its
   output on the card and in the tool result, nothing pushed. Restore it.
5. Set Apply: a push lands without a card (the URL is confirmed by now).
   Revoke the session in MCP session access: further calls fail, the tab
   stays open, its card disappears.
6. Repeat step 2 in Codex. On Windows (no fence), a repo with a `pre-push`
   hook nobody approved answers `fence_unavailable` ("push once from the git
   bar"); after one git-bar push that approves the hooks, the agent's push
   runs the hook (its output on the card) and goes out. Edit the hook: the
   next agent push refuses again.
7. Fresh settings (no `git_push_mcp` key): a new agent tab has the tools and
   a project with no block reads Propose on the pill menu.
8. Release button: with everything pushed, press Release; the dialog
   suggests `v<package.json version>`. Tag & push; check the tag on GitHub
   is annotated on the right commit. Press it again with the same name:
   `tag_exists`. Commit without pushing: the button hides.
9. Ask the agent to `git_release`: a Release card appears; press Release.
10. Ask the agent why the last CI run failed: `ci_runs { failedOnly: true }`
    then `ci_run { id }` should quote the failing step's log and annotations.
    `ci_security_alerts` lists open CodeQL alerts (or says it is not set up);
    `ci_dependabot_alerts` lists open Dependabot alerts (or names the missing
    token permission).
11. CI repo gate (gap 19): in a project whose push URL is confirmed, CI reads
    go without a card. Set `origin` to another github.com repo and ask for
    `ci_runs`: expect `ci_repo_unconfirmed` and an "Allow CI for
    <owner/repo>" card in the git bar; asking again adds no second card.
    Press Allow and ask again: the runs come back. In a folder with no repo
    at tab start, `git init` from the tab and ask for `ci_runs` or a push:
    expect `repo_changed`; restart the tab and it works.
12. Pull request, Propose: on a pushed feature branch ask for a pull request
    into `main`. A card shows title, head → base, the plain-text body, commits
    and files; Open PR opens it. Ask again: `pr_exists`.
13. Set Apply and ask for one into another feature branch: it opens without a
    card. Ask for one whose text mentions `@someone`: a card.
14. `pr_comment` on your own same-repo pull request at Apply posts directly;
    on a fork's or someone else's it cards. Push to the branch before
    pressing Post: `stale_approval`.
15. `pr_list` / `pr_view` with a token lacking Pull requests: Read answers
    `not_available` naming the permission.
16. Turn on "Fix CI while I'm away"; at Propose, ask for a fix push to a
    feature branch (no card) and `ci_watch`. When the run ends the tab gets
    the fixed notice once. Turn the switch off: `ci_watch` answers
    `autopilot_off` and the watches read dropped.
