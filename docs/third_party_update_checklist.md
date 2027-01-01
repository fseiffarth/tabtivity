# Third-party update checklist

Tabtivity wraps a lot of software it does not control: agent CLIs, Ollama,
Tailscale, tmux, Docker, QEMU, bubblewrap, OpenVPN, OpenSSH, SLURM, TeX, mail
and CalDAV servers, desktop shells, and the GitHub API. Each of those ships on
its own schedule, and every one of them is wired in through a *specific*
assumption — a flag, a file path, a JSON field, a line of TUI text. This file
collects those assumptions in one place so that "X released a new version" is a
checklist rather than an archaeology dig.

How to use it:

1. When a tool below updates (or a distro upgrade drags one along), open its
   section, walk the **Assumes** list against the new release notes, and run
   the **Verify** steps.
2. Every "verified against" version noted here or in a code comment is the last
   release someone actually checked. Bump it when you re-verify, in the code
   comment first.
   For the agent CLIs those notes also exist as data, in
   `services::agent_versions::VERIFIED` (one row per *check*, not per agent —
   Codex has four, because four surfaces are verified separately).
   That is what makes "did anything move?" answerable:
   `cargo run --example agent_versions --manifest-path src-tauri/Cargo.toml`
   prints installed-vs-verified for every installed CLI and exits non-zero on
   drift, and Manage Agents shows the same verdict per row. Re-verifying a
   surface means bumping **both** its row and the prose note here, in one
   commit; a version only Tabtivity can read and a version only a human can read
   drift apart exactly like the two install tables did. Bump `FRONTEND_VERIFIED`
   in `src/stores/agents/agentVersionNotice.ts` as well: it is what lets a
   hot-reloaded window drop its old backend's card, and a test holds it to
   `VERIFIED`. Every GitHub release lists `VERIFIED` as it stood at the
   released commit (`scripts/release-cli-notes.mjs`), so a row is a public claim.
3. A breakage found this way is a normal fix: patch the one place named under
   **Where**, add a test alongside the existing ones, update the version note.

Automated gates cover none of this — `cargo test` / `npm test` pin *our* parsers
to *sample* output, not to what the current binary prints. Only running the real
tool does that; the **Verify** steps say how without needing a window.
The tools for that live in `scripts/verify-cli/` (README there): a private
tmux with a scratch HOME, stub models, `--help` snapshots, and a replay of
captured frames through our own readers that compares two versions.

---

## 1. Agent CLIs (all of them)

The registry in `src-tauri/src/commands/agents.rs` (`AGENTS`) is the one list of
installable agents: Claude, Codex, Antigravity, Gemini, Kiro, Cline, Vibe,
Aider, OpenCode, Cursor, Copilot, Droid, Grok, Qwen, OpenClaw, Auggie, Kilo
Code, Continue.dev, Junie, CodeBuddy, Goose, Pi, Plandex, SWE-agent,
mini-SWE-agent, Crush, Amp, Kimi, Qoder, Muse. Everything below applies per
agent; the agent-specific sections that follow list what is *additionally*
coupled.

**Added 2026-09-18.** Droid (Factory), Auggie (Augment), Kilo Code, Continue.dev
(`cn`), Junie (JetBrains) and CodeBuddy (Tencent). Droid was already half here —
a `LOCAL_DRIVERS` row in `commands/ollama.rs`, a name in `sandbox.rs` and
`terminal_service.rs` — so it could be driven by a local Ollama model while
being uninstallable and unlaunchable as itself. Only Droid resumes
(`--resume`, cwd-scoped, `~/.factory/sessions` mounted in the fence); the other
five launch only, because a `--continue` whose session store the fence does not
map exits on "no conversation to continue" and takes the restored tab with it.

**Retired, 2026-09-18.** Mentat (repo archived), gpt-engineer (archived
2026-04-22, and pinned below Python 3.13) and the OpenHands CLI (upstream says
it is no longer actively maintained and points at Agent Canvas, a self-hosted
platform rather than a terminal agent) left the registry. Their metric leaves
stay in `src/lib/usageMetrics.ts`, which is a decode table for counters already
written, not a roster. Two more are on watch: Plandex's cloud wound down in
Oct 2025 (the OSS repo still moves), and Gemini CLI stopped serving free,
AI Pro and AI Ultra accounts on 2026-06-18 — it still works on a paid API key
or Code Assist Standard/Enterprise, and Antigravity (`agy`) is Google's
successor, already in the registry.

**Two names that are not the obvious one.** Kiro installs as `kiro-cli` (it is
the renamed Amazon Q Developer CLI, so no separate `q` row is needed), and two
different CLIs install as `grok` — the registry now installs xAI's own Grok
Build, not the third-party `@vibe-kit/grok-cli` it used to.

**Where**

- `commands/agents.rs` — `AGENTS` (binary name, official install one-liner per
  OS, extra user-install paths, docs URL, npm package for uninstall),
  `WARMUPS` (per-agent one-shot/print argv used by the scheduled warm-up).
- `services/remote_agents.rs` — the *same* install one-liners restated as a
  POSIX-sh prelude for remote hosts (userspace, no sudo). Two tables that must
  say the same thing; they have drifted before.
- `src/stores/tabs.ts` (`RESUME_ARGS` near the bottom) — per-agent "continue
  last session" flags used on relaunch/restore.
- `src/lib/agents/agentPrefaces.ts` — default slash commands offered per agent
  (`/clear`, `/compact`, `/new`, `/status`, …) and `DEFAULT_AGENT_MODELS`.
- `services/agent/agent_defaults.rs` — per-CLI startup model/effort defaults.
  Verified startup flags come from vendor references and installed `--help`
  (2026-10-29); OpenCode v2 uses `provider/model#variant`, Codex uses quoted
  `-c model_reasoning_effort=…`, Kimi has boolean thinking, and Vibe/Goose use
  their native model environment variables. Recheck capabilities when flags
  change; model IDs and supported effort subsets remain account/model-specific.
- `src/lib/agents/prompt/prompt.ts` — `looksLikeDecisionPrompt`: the regexes that turn a
  tab's output tail into the "needs a decision" lamp (pointer glyphs, numbered
  choices, yes/no pairs). Every agent's approval prompt has to keep matching.
- `mobile-web/src/terminal/{agentModes,statusLine,selectPrompt,readableScreen}.ts`
  — phone-side parsers of each TUI's status line, mode names, `/model`
  pickers, and box-drawing frames.
- `services/agent_fence.rs` — which per-agent home files/dirs the bubblewrap
  fence binds (`~/.claude`, `~/.claude.json*`, `~/.claude/settings*.json`,
  `~/.codex/config.toml`, `~/.local/share/claude/versions`, `~/.local/bin`).
- `services/sandbox.rs` — the same set for the Docker container.

**Assumes**

- The binary name and the install script URL are stable; `extra_paths` covers
  where the installer drops the binary when it is not on `PATH`.
- The print/one-shot mode listed in `WARMUPS` still exists and still exits on
  its own with no TTY (`-p`, `exec`, `run`, `-x`, `run -t`). An agent not in
  `WARMUPS` is refused, never guessed — keep it that way.
- The resume flag in `RESUME_ARGS` still means "continue the most recent
  session non-interactively" (a flag that now opens a picker hangs a restore).
- Approval prompts still render as a pointer (`❯`/`›`/`>`), numbered options,
  or a yes/no pair — otherwise the decision lamp goes dark.
- Config/state lives in the home paths the fence binds; a CLI that moves its
  config (e.g. into `~/.config/<agent>`) silently loses login inside the fence.

**Verify**

```sh
<agent> --version
<agent> --help | grep -iE 'print|resume|continue|session'   # flags still there?
cargo test --manifest-path src-tauri/Cargo.toml agents::     # WARMUPS/registry tests
npx vitest run src/__tests__/agents/agentPrompt.test.ts              # decision-prompt corpus
```

Then open one tab per updated agent, trigger a permission prompt, and check
the tab lamp turns to "decision"; close and reopen Tabtivity and check the tab
resumes.

**Editing an earlier Chat message** (`mobile-web/src/terminal/rewind/<cli>.ts`)
reads each CLI's own rewind screens by their exact words: Claude `Restore
conversation`, Codex `Conversation reverted to this point`, OpenCode `/fork`,
Copilot `Conversation only`, Antigravity `(chat only)`, Cursor and Muse
`/rewind`. On a new version run `scripts/verify-cli/<cli>/rewind.py`: it must
still pass and still leave the files alone. A changed label makes the edit
refuse, never pick the choice that reverts files.

### 1.1 Claude Code (deepest coupling)

- `/snow` (2.1.356, 2026-12-22): an idle new session repaints falling flakes
  every 160 ms (braille dots, `*`, `✻`). `paintsOnlySnow` drops those frames, or
  the pane never goes quiet and Chat prompts are held; new flake glyphs need
  adding there. The command exists only on a login that has it, not offline.
- Mobile send hint (2026-09-14): installed CLI is 2.1.270. The official
  [hooks reference](https://code.claude.com/docs/en/hooks#sessionstart) specifies
  SessionStart stdout as model context. Tabtivity prints `tabtivity-send <file>` only
  after session continuity accepts the payload, with `TABTIVITY_TAB_AGENT=claude`
  (or `codex`, see 1.2) and `TABTIVITY_PROJECT_DIR` set; tests execute the hook
  and prove nested startups, Stop and unscoped invocations stay silent. Verify
  context ingestion again on CLI upgrades; an authenticated live Claude round
  trip remains QA.


**Where** `services/agent_session.rs`, `services/agent_usage.rs`,
`commands/terminal.rs` (`--remote-control`), `commands/ollama.rs`
(`LOCAL_DRIVERS`), `src/lib/agents/agentPrefaces.ts`, `src/lib/agents/fastMode.ts` is *not*
Claude's `/fast` — different thing.

**Assumes**

- `claude doctor` (2026-11-24, 2.1.331; `services/agent/claude_doctor.rs`,
  Manage CLIs → Claude → API connection): plain text on stdout, exit 0, no TTY
  needed. From 2.1.331 it holds a blank-line-bounded `API connectivity`
  section: `- API (<host>|custom host)[ via <proxy source>]: answered HTTP <n>
  in <ms> ms[ (expected 200)] | no answer in <n> s | failed after <ms> ms:
  <error> (<CODE>)`, the same for `- Sign-in (platform.claude.com)`, then
  `- ANTHROPIC_BASE_URL: …`; or one `- Not tested: <why>` line (gateway or
  cloud provider, a settings source that did not load, …). 2.1.330 prints no
  such section, which the app shows as "needs 2.1.331". Doctor rewrites its
  own `.claude.json` (feature-flag cache) and shells out to `npm`; the app runs
  it in the probe home only. Re-run `claude doctor` in a scratch HOME (also with
  `HTTPS_PROXY=http://127.0.0.1:1` and `CLAUDE_CODE_USE_BEDROCK=1`) on every
  release and diff the section against `src-tauri/tests/fixtures/claude_doctor/`.
- Turn hooks (2026-11-16, 2.1.325; 2026-11-17, 2.1.326 and 2026-11-18, 2.1.327 the same; offline: `scripts/verify-cli/claude/turn_hooks.py`,
  no login, `stub_anthropic.py`): a turn the API refuses fires `StopFailure`
  (`error`: `rate_limit`, `authentication_failed`, `unknown` for a 400) and
  **no** `Stop`; a failed tool fires `PostToolUseFailure` (`error`,
  `is_interrupt`) instead of `PostToolUse`; an MCP elicitation fires
  `Elicitation` as its dialog opens (the `elicitation_dialog` notice 6 s
  later) and `ElicitationResult` (`action`) when answered; an Esc on a
  running tool fires nothing, a declined permission dialog nothing. All four
  are registered (`HOOK_EVENTS`). From 2.1.335 those two fire `Interrupt`
  (`source: user`, `via: terminal`, `reason: stop` for the Esc,
  `permission_denied` for the dialog; also `effort`, `permission_mode`,
  `prompt_id`): not registered, as an older binary given an event it does not
  know opens a settings dialog first. Seen, not used (they need UI):
  `PermissionDenied` (auto mode, `reason`), `SubagentStart`/`SubagentStop`,
  `PreCompact`/`PostCompact`, `CwdChanged`. Re-run the probe on every
  release; a `Stop` that starts firing after an error, or a failure event
  that stops, changes what ends a working mark.
- Root console (`services::root_mcp`): `--mcp-config <inline json>` with an
  HTTP server whose `headers` value `Bearer ${TABTIVITY_ROOT_MCP_TOKEN}` is
  **expanded from the environment** — verified on 2.1.276 against a logging
  loopback server (`headersHelper` worked too). If expansion ever stops, the
  root tools fail with 401 rather than leaking; the fallback is
  `headersHelper`, never the literal token (it would reach the tmux launcher
  script on disk).
- Flags: `--session-id <uuid>`, `--resume <uuid>`, `--permission-mode <mode>`,
  `--dangerously-skip-permissions` (detected, never added),
  `--remote-control` (added by default, setting `agent_remote_control`),
  no `--name` and no typed `/rename` (removed 2026-12-17: the tab's own label
  names it),
  `-p <prompt>`, `-p "/usage" --output-format json`.
- Permission modes are exactly `default | plan | acceptEdits | auto | dontAsk |
  bypassPermissions` (`is_permission_mode`); anything else is dropped.
- Hooks: `SessionStart`, `Stop`, `UserPromptSubmit`, `PostToolUse`,
  `PermissionRequest`, `Notification` and `SessionEnd` (`HOOK_EVENTS`) are registered in
  `~/.claude/settings.json` under `hooks.<Event>[].hooks[]` as
  `{type:"command", command:…}`, no matchers. The hook payload carries
  `session_id`, `hook_event_name`, (on `Stop`) `permission_mode`, and (on
  `Notification`) `notification_type` — the tab's working / decision / done
  marks (`services::agent_turn`) read `permission_prompt`,
  `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input` and
  `idle_prompt` off it; a renamed type means the decision lamp for a Claude
  tab falls back to the screen. `PermissionRequest` is the lamp's real source:
  it fires as a dialog opens (AskUserQuestion, a permission prompt, the plan
  approval) and the notice only 6 s later, never once a key was pressed in
  the dialog (2.1.322, `claude/ask*`/`deny` probes, 2026-11-10). A
  multi-question ask pages through its questions and a review under that one
  request, with no hook between; a declined ask (review → Cancel) fires no
  hook at all, not even `Stop`. The hook script
  greps those keys with `sed`, so a renamed key breaks resume silently.
  Verified against Claude Code 2.1.282 (2026-09-25, live: a `/clear`'s
  SessionStart carried `session_id` + `source: clear`, a Stop carried
  `permission_mode`, and a `/clear` fires no Stop event); re-checked against
  2.1.284 (2026-09-29, live: the tab records of a 2.1.284 session show
  `source: clear` / `startup`, `session_id` and `permission_mode` parsed off
  its payloads — and that a `claude -p` run from a Bash tool in another cwd
  passed the nested-startup guard and took the tab's record over; the guard
  now looks for the tab's transcript in every project folder); re-checked
  against 2.1.285 (2026-09-30, live, `-p` with an inline `--settings` hook
  dumping every payload: SessionStart `source: startup` / `resume`, Stop and
  UserPromptSubmit `permission_mode`, `session_id` equal to the
  `--session-id` passed, SessionEnd `reason`; the transcript at the path
  below, `--resume <uuid>` reopening it); re-checked against 2.1.286
  (2026-09-30, live, the same `-p` dump: identical keys and values); re-checked
  against 2.1.287 (2026-10-02, live, the same dump: identical keys — Stop now
  also carries `effort`, `last_assistant_message`, `background_tasks`, a
  resume start `seconds_since_last_response` and `context_tokens`, none read).
  That run, a `claude -p --resume <id>` from the tab's Bash tool, took the
  tab's record over: every hook, the tab's own included, gets `CLAUDECODE=1`,
  `CLAUDE_CODE_CHILD_SESSION=1` and its own `CLAUDE_CODE_SESSION_ID`, so the
  env cannot tell a nested CLI from the tab's; the hook now refuses a foreign
  `clear`/`resume` start sent by a `claude` with another `claude` above it
  among the processes carrying the tab's id (`/proc`, POSIX only). Re-checked
  against 2.1.288 (2026-10-02, live, the same dump: identical keys and values,
  `--permission-mode manual` reported as `default`; new and unread:
  `prompt_id` on every event but SessionStart, Stop `session_crons`, a resume
  start `estimated_cache_write_usd` and `prompt_cache_likely_expired`; the
  hook's `sed` extractions match `jq` on every payload). Re-checked against
  2.1.291 (2026-10-06, live, the same dump with both `*_TAB_UID` names unset:
  identical keys on all six events; `-p --resume` does not restore `plan`, the
  2.1.290 plan restore is terminal-only, so `agent_session`'s re-applied mode
  stays needed; `/usage` parsed into three meters, resets resolved; the
  binary still carries the three notification types and six modes; 2.1.290's
  `❯` on the selected `/`/`@` suggestion row does not trip `POINTER_WORD`,
  which needs a bare word right after the glyph). Re-checked against 2.1.292
  (2026-10-06, live, the same dump, both `*_TAB_UID` names unset: identical
  keys on SessionStart startup/resume, UserPromptSubmit, PostToolUse, Stop and
  SessionEnd, `session_id` equal to the `--session-id` passed, the hook's `sed`
  extractions match `jq` on every payload; its changelog's "plan mode not
  being restored when resuming" fix still does not reach `-p --resume` — a
  `plan` session resumed without a mode flag reports the default (`auto`
  here), so the re-applied
  mode stays needed; `/usage` three meters, resets resolved; the binary's
  notification-type and mode-label strings count the same as 2.1.291's).
  Re-checked against 2.1.294 (2026-10-08, live, the same dump, both
  `*_TAB_UID` names unset: identical keys on all five events it fired,
  `session_id` equal to the `--session-id` passed, `sed` matching `jq`
  throughout; `-p --resume` of a `plan` session still reports the default;
  `/usage` three meters, resets resolved; the three notification types and
  the cycle's mode labels count the same as 2.1.292's). 2.1.293 makes
  `claude-haiku-5-5` the default Haiku: the transcript reports that id, and
  `services::api_prices` now prices it (it had fallen to the dearest rate,
  about 100× over). Re-checked against 2.1.296 (2026-10-10, live, the npm
  linux-x64 binary run from a scratch directory, both `*_TAB_UID` names
  unset: the same keys on SessionStart startup/resume, UserPromptSubmit,
  PostToolUse, Stop and SessionEnd, `session_id` equal to the `--session-id`
  passed, `sed` matching `jq` throughout; `-p --resume` of a `plan` session
  still reports the default; `/usage` three meters, resets resolved; the
  notification types and mode labels count the same as 2.1.294's;
  `--permission-mode` still lists `manual` beside the six). 2.1.295's
  Program Status Protocol (OSC 7501) is sent only after a terminal answers
  its `OSC 7501 ; ?` probe, which xterm.js does not, so tabs see none of it.
  2.1.296 prices Sonnet 5.5 cache reads at 0.05× input ($0.10, as the
  pricing page says); `services::api_prices` had them at $0.20.
  Re-checked against 2.1.299 (2026-10-14, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.296 run of the same dump: the
  keys on SessionStart startup/resume, UserPromptSubmit, PostToolUse, Stop
  and SessionEnd are identical to 2.1.296's, `session_id` equal to the
  `--session-id` passed, `sed` matching `jq` on all 21 payloads; `-p
  --resume` of a `plan` session still reports the default; `/usage` three
  meters, every reset resolved, the new "always-on context" lines stay
  notes; the notification-type list and the cycle's mode labels unchanged in
  the bundle (raw string counts moved only with the embedded changelog).
  2.1.299 runs `UserPromptSubmit` before a skill or custom command expands:
  its `prompt` is the typed `/name` (2.1.296 sent the same in `-p`), and the
  transcript records `<command-message>` before `<command-name>` with no
  `<command-args>`, which the last-prompt reader still shows as `/name`. Its
  exit line now prints `claude --resume <id>`; Tabtivity reads none of it.
  Re-checked against 2.1.300 (2026-10-14, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.299 run of the same dump: keys
  identical on all 17 payloads, `session_id` equal to the `--session-id`
  passed, `sed` matching `jq` throughout; `-p --resume` of a `plan` session
  still reports the default; `/usage` three meters, every reset resolved;
  `--help` and the notification-type/mode-label strings unchanged). 2.1.300
  writes three new transcript record types, interactive and `-p` alike:
  `api-request-shape` (system prompt + tools, once per shape),
  `api-request` (per API call, `params.model`) and `api-request-blob`
  (`{hash, message:{role, content[]}}` — a `message` without `usage`,
  `timestamp` or a `user`/`assistant` `type`). They took 55% of a live
  session's bytes. Every reader here gates on `type` (or on `usage` +
  `timestamp`, or `toolUseResult`), so none counts a blob as a turn; the
  model tag's 512 KiB tail is unaffected (the records precede the answer),
  the prompt reader's growing tail just reaches further.
  Re-checked against 2.1.303 (2026-10-19, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.300 run of the same dump: keys
  identical on all 9 payloads, `session_id` equal to the `--session-id`
  passed, `sed` matching `jq` throughout; the transcript's record types and
  counts identical to 2.1.300's; `-p --resume` of a `plan` session still
  reports the default; `/usage` three meters, every reset resolved; `--help`
  unchanged, the notification-type and mode-label strings count the same).
  2.1.302 starts `-p` with no mode in `default` only on third-party
  providers, and caps *prompt and agent* hooks at 12 running per event;
  Tabtivity registers `command` hooks only, so neither reaches it.
  Re-checked against 2.1.306 (2026-10-21, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.303 run of the same dump: keys
  identical on all 18 payloads, `session_id` equal to the `--session-id`
  passed, the hook's own `sed` extractions (session_id, permission_mode,
  source, hook_event_name, reason, transcript_path) matching `jq` on every
  one; transcript record types and counts identical; `-p --resume` of a
  `plan` session still reports the default; `--help` differs only in wording
  (`--resume` now also takes a session *name*; Tabtivity passes UUIDs);
  notification-type and permission-mode strings unchanged — the extra
  `auto mode on` hits are plugin-policy prose, not the mode label). 2.1.305
  re-lays out `/usage`'s "What's contributing" rows as `52%  <advice>`
  (was `52% of your usage …`): `parseUsageReport` still yields the three
  meters with every reset resolved and keeps the rows as notes (pinned in
  `MobileUsageReport.test.ts`). 2.1.304 adds a "Resume this conversation?"
  dialog (numbered Resume / Start a new conversation) on `--resume` of a
  long-idle conversation, only where the server-side `tengu_amber_tally` config
  says a resume costs at least `minPercent` (5) of the 5-hour limit — not
  reproduced live on this account. It comes up after `SessionStart` and fires
  no hook, so `stores/activity` reads it off the tail past the post-resume
  silence (`looksLikeColdResumeDialogStripped`); both parsers are pinned by
  fixtures built from the bundle's strings, not a capture. The resume start's
  `seconds_since_last_response`, `context_tokens`, `estimated_cache_write_usd`
  and `prompt_cache_likely_expired` are now read: the hook writes `<uid>.resume`
  before `.src`, `agent-session-roll` carries it, and an expired cache shows a
  chip in the Chat facts row until the first prompt. A custom statusline
  opening `user@host:path (branch*)` is read for its path and branch
  (`statusLine.ts` `PATH`). 2.1.304–306 otherwise touch mods, sandbox, Remote
  Control and `-p` login in cloud sessions — nothing Tabtivity reads.
  Re-checked against 2.1.308 (2026-10-22, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.306 run of the same dump: keys
  identical on all 12 payloads, `session_id` equal to the `--session-id`
  passed, the hook's `sed` extractions matching `jq` on every one, the
  resume start's four cost fields included; transcript record types and
  counts identical; `-p --resume` of a `plan` session still reports the
  default; `/usage` three meters, every reset resolved; `--help` identical;
  notification-type, mode-label and cold-resume dialog strings count the
  same). 2.1.307 writes real `usage` and `stop_reason` into subagent
  transcripts (it wrote placeholders for streamed responses): checked live,
  `<session>/subagents/agent-<id>.jsonl` still, repeated lines share
  `message.id` + `requestId`, so `token_stats`' largest-value dedupe counts
  each message once — subagent token counts just get truer. 2.1.308 is
  "bug fixes" only; 2.1.307 otherwise touches OTel, MCP retries, cloud and
  self-hosted runners, VS Code — nothing Tabtivity reads.
  Re-checked against 2.1.309 (2026-10-23, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.308 run of the same dump: keys
  identical on all 19 payloads, `session_id` equal to the `--session-id`
  passed, the hook's `sed` extractions matching `jq` on every one, the
  resume start's four cost fields included; transcript record types
  identical; `-p --resume` of a `plan` session still reports the default;
  `/usage` three meters, every reset resolved; `--help` identical;
  notification-type, mode-label and cold-resume dialog strings count the
  same). 2.1.309 gives `sed -i` the standard Bash prompt instead of a
  simulated edit preview, which the decision lamp reads like any Bash
  prompt; its ctrl+enter, `/rename`-after-`--resume` and emoji-cut
  transcript fixes touch nothing Tabtivity sends (it never sends
  ctrl+enter) and only make such transcript lines parse; the rest is
  sandbox, MCP, IDE, cloud and Slack — nothing Tabtivity reads.
  Re-checked against 2.1.310 (2026-10-24, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.309 run of the same dump: keys
  identical on all 17 payloads, `session_id` equal to the `--session-id`
  passed, the hook's `sed` extractions matching `jq` on every one, the
  resume start's four cost fields included; transcript record types and
  counts identical; `-p --resume` of a `plan` session still reports the
  default; `/usage` three meters, every reset resolved; `--help` identical;
  the notification-type list byte-identical, mode-label and cold-resume
  dialog strings count the same). 2.1.310's file-read prompt for a symlink
  leading outside the working directory was captured live in a scratch tmux
  pane: `Read file` / `This will read <target>` / `(outside working
  directory) via a symlink` above the dashed rules, then the usual `Do you
  want to proceed?` with `❯ 1. Yes`. The desktop lamp lights, the phone
  dialog takes the title and its three options (context: the `Read(…)` row),
  and the Notification hook carried `permission_prompt`. Its auto-mode
  outside-read dialog (four options, unchanged) only gains an explainer
  sentence; the rest is gateways, compaction, Windows hooks Tabtivity does
  not register (`PreToolUse`/`PermissionRequest`), sandbox wording, mods,
  VS Code, cloud sessions, Claude Tag — nothing Tabtivity reads.
  Re-checked against 2.1.311 (2026-10-27, live, from a scratch directory,
  both `*_TAB_UID` names unset, the same `-p` dump: keys identical to
  2.1.310's on all 9 payloads of a `--session-id` run plus its `--resume`
  (SessionStart startup/resume, UserPromptSubmit, PostToolUse, Stop,
  SessionEnd), `session_id` equal to the `--session-id` passed, the hook's
  `sed` extractions (session_id, permission_mode, source, hook_event_name,
  reason, transcript_path) matching `jq` on every one, the resume start's four
  cost fields included; the transcript carries the same record types as
  before (`api-request-shape`, `api-request`, `api-request-blob` among them;
  not run beside a 2.1.310 session this time);
  `-p --resume` of a `plan` session still reports the default; `/usage` three
  meters, every reset resolved; `--help` differs only in the `purge`
  subcommand's wording; the quoted notification types
  (`permission_prompt`, `idle_prompt`, `elicitation_dialog`, …) and the mode
  label strings count the same, the cold-resume dialog string too — the extra
  raw `permission_prompt` hit is minified-name churn).
  Re-checked against 2.1.314 (2026-10-30, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.311 run of the same dump: keys
  identical on all 17 payloads of a `--session-id` run, a `plan` run and
  their `--resume`s, `session_id` equal to the `--session-id` passed, the
  hook's `sed` extractions matching `jq` on all 20 payloads counting the TUI
  run's, the resume start's four cost fields included; transcript record types
  and counts identical; `-p --resume` of a `plan` session still reports the
  default; `/usage` three meters, `resolveResetAt` placing every reset;
  `--help` differs only in the `auto-mode` subcommand's wording;
  notification-type, mode-label and cold-resume dialog strings and the
  bundle's model ids unchanged). 2.1.313 has no changelog entry. A `-p` dump
  sees no screen, so both versions were also driven in a private tmux pane
  with `--name`. 2.1.314 keeps the session's name up during a dialog: a
  labelled rule under the footer with no input box below it, on every
  permission prompt of a local tab, since Tabtivity passes `--name`. Parsers
  run over those captures match 2.1.311's: `readSelectPrompt` and
  `readReaderLive` read the title and four options, the lamp lights, and
  `inputFrameStart` stops at `OPTION_ROW`, so the rule frames nothing. The
  phone's question view draws only `[context, question)` and its own list, so
  the name stays off it (pinned in `AgentReaderLive.test.ts`).
  `Notification` / `permission_prompt` fired after 6 s on both, and not at all
  when the prompt was answered within 2 s, so a probe has to hold it.
  2.1.318: an Esc that lands before a turn has answered stops it and puts
  its prompt back in the input box, unsent (with a queue behind it the queue
  goes first); the transcript keeps a prompt already recorded, and the next
  prompt hangs from the same parent (`claude/esc_early.py`). An Esc meant for
  the `/model` picker that lands after it closed does the same, and the next
  chat send wipes the box: the prompt is gone (2.1.355,
  `claude/esc_picker.py late`; `mobile-web/src/terminal/pickerClose.ts`).
  `agent_transcript::claude_rewound` drops such branches, and the Reader's
  `pressEscape` takes the prompt back into its composer (`takeBackStopped`),
  since a chat send empties the box first. 2.1.318 also shows
  `ctrl+x ctrl+s to send now` under queued messages. 2.1.322: Send now (desktop
  `sendQueuedNow`, phone `pty_bridge::queue_hint`) presses that chord, both
  keys in one write, not Esc: a running Bash command moves to the background
  (its tool result says so) and the queue goes in ~3 s later; a streaming
  answer stops with no interrupt record; a turn still held before answering
  keeps its prompt and answers both, where Esc hands it back into the box
  (`claude/send_now.py <label> <bin> early|tool|typed|stream esc|chord|chord1`).
  `Press up to edit queued messages` is unchanged; 2.1.312's click to send is
  fullscreen only and acts on the `ctrl+enter to send now` row, which nothing
  here reads. 2.1.312 calls the five-hour window the "5-hour limit" in limit
  messages: `/usage` still prints `Current session`, the cold-resume dialog
  keeps `5-hour usage limit` (`COLD_RESUME_DIALOG`), and no parser here
  matched the old wording. 2.1.314's `-p` exits 1 with an error on a failed
  startup (was 0 and silent); `agent_usage::report_text` already reads a
  non-zero exit as a failure and shows the complaint. Its `--setting-sources`
  fix does not apply, Tabtivity never passes that flag. 2.1.312's mid-task
  effort note was not reproduced; no parser reads its text. Not a version
  change, though it looks like one: a running tool drew `● Bash(cmd)` or a
  description over `⎿  $ cmd` from run to run on both, and the running row's
  `●` blinks, so captures must not be compared on either.
  Re-checked against 2.1.316 (2026-10-31, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.314 run of the same dump: keys
  identical on all 19 payloads of a `--session-id` run, a `plan` run, their
  `--resume`s and `/usage`, `session_id` equal to the `--session-id` passed, the
  hook's `sed` extractions matching `jq` on all 23 payloads counting the TUI
  run's, the resume start's four cost fields included; transcript record types
  identical, counts apart from how a turn split into `assistant` records, which
  went one way in one run and the other way in the next; `-p --resume` of a
  `plan` session still reports the default; `/usage` three meters,
  `resolveResetAt` placing every reset; `--help` byte-identical;
  notification-type, mode-label and cold-resume dialog strings and the bundle's
  27 model ids unchanged, the one extra raw `permission_prompt` being telemetry
  fields such as `waits_behind_permission_prompt`). 2.1.315 has no changelog
  entry. Driven in a private tmux pane with `--name`, the Bash prompt held past
  6 s: the frame reads as 2.1.314's, the lamp lights, `readReaderLive` gives the
  title and four options at 120, 60 and 42 columns with the name rule off the
  dialog, and `Notification` / `permission_prompt` fired on both. 2.1.316's
  Bash-tool shell fixes, its `-p` output on an auto-mode stop and the plan
  restore after `/clear` touch nothing read here (the restore is the plan text,
  not the mode `agent_session` re-applies). Its first-Enter send of a prompt
  holding invisible characters was not reproduced: by its notes a plain prompt
  now goes cleaned and a command still waits for review, which would hold a
  `/command` sent from the Chat or phone with such a character in it. Fast mode on Opus 4.8 is deprecated and ends 2026-11-30, returning an
  error rather than falling back; `api_prices` keeps pricing past usage and
  needs nothing. The binary grew from 298 to 328 MB.
  Re-checked against 2.1.317 (2026-11-03, live, from a scratch directory,
  both `*_TAB_UID` names unset, beside a 2.1.316 run of the same dump: keys
  identical on all 19 payloads, `session_id` equal to the `--session-id`
  passed, the hook's `sed` extractions matching `jq` on all 23 payloads
  counting the TUI run's, the resume start's four cost fields included; `-p
  --resume` of a `plan` session still reports the default; `/usage` three
  meters, `resolveResetAt` placing every reset; `--help` byte-identical;
  notification-type and cold-resume dialog strings and the bundle's model ids
  unchanged). The transcript gains one record type, `session-owner`
  (`accountUuid`, `organizationUuid`, `sessionId`), now its first line and
  repeated each turn; every reader here gates on `type`, so none takes it for
  a turn — but a moved or exported transcript now carries the account's ids.
  The TUI pass with `--name` reads as 2.1.316's: `readReaderLive` gives the
  title and four options at 120, 60 and 42 columns, the lamp lights,
  `Notification` / `permission_prompt` fired; a finished turn may draw a
  right-aligned `◐ medium · /effort` row, which no parser reads. New in the
  bundle: a file-send consent dialog (server flag `tengu_misty_crown`) that
  withholds Yes in a terminal too short to show the file list ("This terminal
  is too short. Make it taller to choose Yes, or choose No."); a Bash prompt
  in a 60×12 pane still offers all four options. A phone tab hitting that
  dialog would show only No — the screen's truth, not a parser fault. The
  account-email check before web/shell calls is a tool check feeding the
  usual prompt; the Read tool's dropped "unchanged since last read" stub was
  read nowhere here. The binary grew from 328 to 331 MB.
  Re-checked against 2.1.318 (2026-11-04, live, the same harness beside
  2.1.317's run: keys identical on all 19 payloads, `session_id` equal to
  the `--session-id` passed, the hook's `sed` extractions matching `jq` on
  all 23 payloads counting the TUI run's; `-p --resume` of a `plan` session
  still reports the default (`auto` here); transcript record types unchanged; `--help`
  byte-identical; notification-type, cold-resume dialog strings and the
  bundle's 27 model ids unchanged). The TUI pass reads as 2.1.317's at 120,
  60 and 42 columns: title, four options, the lamp, `Notification` /
  `permission_prompt`. `/usage` gains one top-level key,
  `credential_expires_at` (an ISO time); nothing reads the envelope's keys
  but `result`, whose three meters parse and place as before. The binary
  grew from 331 to 338 MB.
  Re-checked against 2.1.319 (2026-11-07, outside the app, beside 2.1.318 from
  the install's `versions/`): `--help` identical; `hooks.sh` gives the same
  19 events with the same keys, and `sedcheck.py` the same 23 payloads with
  no mismatch; transcript record types and keys unchanged; the permission
  prompt reads the same title, options and lamp at 120, 60 and 42 columns
  (only the model's one-line summary of the command differs); `esc_early.py`
  queued/alone/pull behave as on 2.1.318. `claude/chat_send.py` (new) types a
  prompt as the Chat and the phone do — Ctrl-A Ctrl-K, ≤256-character pieces
  24 ms apart, Enter 200 ms later — fresh, idle, two-line, long and while
  busy: every one submitted on both versions. The status footer reads at 44
  to 200 columns. A report that Enter did nothing in a 2.1.319 Chat turned
  out to be the desktop not taking Enter at all (a shell tab too), not the CLI.
  An earlier probe unset only
  `TABTIVITY_TAB_UID`; the hook's legacy preamble filled it back in from the
  pre-rename name and the `/proc` walk, matching the current name only,
  counted no `claude` — the `--resume` took the record again, emptying the
  Reader's chat and Changes panel. The walk now matches the tab's id under
  any `*_TAB_UID` name. **Probing from a tab:** unset both names, or none and
  let the guard refuse it. The turn
  events against 2.1.272 by
  reading the binary's strings, not live — 2.1.288 still carries
  `permission_prompt`, `elicitation_dialog`, `idle_prompt` and the same six
  permission modes.
- Session logs: `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`; `--resume` is
  emitted only when that file exists.
- The model tag in the Agents views (`agent_session_model`) reads the tail of
  that log for the last `{"type":"assistant","message":{"model":…}}` record,
  skipping `<synthetic>`. A renamed key or type means no tag, never a wrong one.
- The last-prompt line (`agent_session_last_prompt`) reads the same tail for
  the last `{"type":"user","message":{"content":…}}` record that is a prompt:
  `isMeta`/`isSidechain` records, `tool_result` blocks, and string content
  opening with `<local-command-caveat>`, `<local-command-stdout>`,
  `<task-notification>`, `<bash-stdout>`, `<system-reminder>`,
  `<persisted-output>`, `<stdin>` or `[Request interrupted` are skipped;
  `<command-name>…<command-args>` reads as `/name args`, `<bash-input>` as
  `! cmd`. A new wrapper tag shows up as a prompt until it is added here.
- Limits on a `setup-token` token: `/usage` prints none there (a cost summary),
  the `statusLine` payload has `rate_limits.{five_hour,seven_day}.{used_percentage,resets_at}`
  after the first answer (null before, and on an API key), and a `statusLine` given with
  `--settings` wins over the home's, drawing no row when it prints nothing. Read by
  `services::claude_limits`. Checked on 2.1.355 with a fake token against the stub, its
  replies carrying `anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}` headers.
- `/usage` in print mode returns a JSON envelope with `result` (panel text),
  `is_error`, `num_turns: 0` (re-checked live against 2.1.286, 2026-09-30,
  its panel fed through `parseUsageReport`: three meters, the
  "What's contributing" lines kept as notes; 2.1.287, 2026-10-02, prints the
  same layout plus a `Last 7d` block of the same shape; 2.1.288, 2026-10-02,
  unchanged, every reset resolved by `resolveResetAt`). The
  panel text is parsed by `shared/usageReport.ts` for the phone's bars, the
  prompt chart's reset lines and auto-continue (five-hour / weekly windows,
  per-model lines) — a re-layout may cost figures. `resolveResetAt` places the
  reset phrase in time: 2.1.272 prints `resets Sep 15, 10:30pm (Europe/Berlin)`
  (a year only when it is not the current one, the zone always; 2.1.282 drops
  the minutes on the hour, `resets Sep 25, 1pm`) where earlier
  builds printed `resets 6:20pm` / `resets Mon 9am`. 2.1.284 appends a
  "What's contributing to your limits usage?" section (`Last 24h · N
  requests · N sessions`, `Top subagents: general-purpose 39%, …`); a meter
  needs its percentage to *lead* the value, so those shares stay notes. A shape it does not know
  resolves to nothing, which silently empties the chart's reset lines and
  leaves auto-continue unable to arm.
- Model short names `opus | sonnet | haiku | fable` for the `/model` chips.
- Preface commands `/clear /compact /context /cost`.
- Home files: `~/.claude/`, `~/.claude.json` (+ `.bak`, `.backup.N`),
  `~/.claude/settings.json`, `settings.local.json`,
  `~/.local/share/claude/versions/`.
- `claude update` and the background auto-updater (native installer) share
  one write path, read out of the 2.1.270 bundle (2026-09-14): the download
  is staged under `$XDG_CACHE_HOME/claude/staging/<v>` (`~/.cache/…`),
  **copied** (`copyFile`, not `rename`) to
  `~/.local/share/claude/versions/<v>.tmp.<pid>.…`, renamed into place,
  and the `~/.local/bin/claude` symlink is swapped by rename; a per-version
  lock lives under `$XDG_STATE_HOME/claude/locks/`; the result lands in
  `~/.claude/.last-update-result.json`. None of that runs in a tab: since
  2026-09-26 (`cbaa0bfb`) every CLI install is read-only in every fence, a
  host install too, and `agent_install::apply_fence_env` sets
  `DISABLE_AUTOUPDATER=1` on each fenced spawn (`docs/context/agent_authority.md`;
  `updatable_install_dirs` is gone). Claude in a tab moves only when Manage
  CLIs runs its installer again, into `<state_dir>/agents/install`. That
  tree's `.local/bin` comes before `~/.local/bin` on PATH, so a host copy that
  keeps updating outside the fence is shadowed, and an open tab stays on the
  version it started with. Seen 2026-10-30: `~/.local/bin/claude` was 2.1.314
  from 02:15 while tabs ran 2.1.311, until a Manage CLIs update at 20:45.
  Reading the result file (outside a fence only now): `status:
  "install_failed"` with `version_to: null` means the updater threw *before*
  resolving the target version — the version check talks to
  `downloads.claude.ai`, which is IPv4-only, so an IPv6-only moment on the
  host produces exactly that record while every directory is writable.
- Credentials: the OAuth record is `~/.claude/.credentials.json`
  (`{"claudeAiOauth":{accessToken, refreshToken, expiresAt, …}}`, 0600). The
  CLI opens it with `O_NOFOLLOW` — a symlink is refused (`refused-symlink`,
  `ELOOP`) — and **rotates it by atomic rename** (temp file + `rename(2)`),
  so the path gets a new inode on every refresh. `services/agent_creds.rs`
  relies on all three: the fence mounts a Tabtivity-owned mirror *file* (not a
  link, not the host inode) at that path and rewrites it in place; a
  cleared record has empty token strings and `expiresAt: 0`, which the mirror
  never copies back to the host. Verified against Claude Code 2.1.263. A moved
  file, a new key layout, or a CLI that starts writing in place changes what
  the keeper must watch — and a CLI that starts *following* symlinks would let
  the file join the staged shadows instead.
- Ollama-side: `ollama launch claude --model <m>` is the only way an
  Anthropic-compatible endpoint is stood up for Claude (Ollama ≥ 0.15).
- Mobile: mode family `default | accept edits | plan | auto | bypass
  permissions` — the cycle's labels `accept edits on`, `plan mode on`, `auto
  mode on` read out of the 2.1.272 bundle (unchanged in 2.1.288) — `default` draws `⏸ manual mode on`
  (seen live on 2.1.284 and 2.1.286; older builds drew nothing), which no mode
  pattern names, so it reads as the silent default. Shift+Tab is the legacy
  backtab `ESC [ Z`.
- Permission prompt (2.1.286, live capture): the command sits between dashed
  `╌` rules with no blank line before `Do you want to proceed?`.
  `readableScreen` drops the rules as frame; the line under one carries
  `afterRule`, and `selectPrompt`'s heading stops there — without that the
  phone dialog went untitled. Desktop lamp unaffected (`❯ 1.` rows). 2.1.287
  draws MCP/other tool prompts and a held message from another session the
  same way (changelog); the rule handling is not Bash-specific, but no such
  prompt has been captured live yet.
- `/model` picker (2.1.322, `claude/model.py`): 2.1.321 folds the older
  models under an unnumbered `▸   More models` row at the numbers' column
  (`▾` once open, footer `Enter to expand` / `Enter to collapse`, → does
  nothing) and numbers on under it (`6.  Fable 5.1` …); 2.1.319 drew it as a
  numbered `6.  More models  Show 9 more`. The reader ended its run there: the
  phone listed only rows 1–5, read nothing while the highlight sat on the
  row, and, opened, walked one model short across it. `selectPrompt.ts`
  (`EXPANDER_ROW`) keeps it in the run as an `expander` numbered half way
  between its neighbours, walks go by position (`selectRowPosition`), a tap
  on it only opens it, and `modelRowsOf` remembers the rows above it only.
  The `… +N models` note counts it among the rows below. Hook payloads (19
  events, `cmp.py`, `sedcheck.py` 0 mismatches), `/usage` envelope and panel
  lines, `--help` and the permission prompt's rows read the same as 2.1.319.
- **2.1.323 (2026-11-13), outside Tabtivity, beside 2.1.322** (both from the
  agent install's `versions/`, tab variables unset): `hooks.sh` 19 events with
  the same keys (`cmp.py`), `sedcheck.py` 0 mismatches over 23 payloads,
  transcript record types unchanged (`meta.py`), `-p --resume` of a `plan`
  session still the default mode; `/usage` three meters, every reset placed;
  `--help` differs only in `claude rm`'s wording (the conversation is kept).
  `send_now.py` with the chord: tool, typed, stream and early read as on
  2.1.322. The changelog's "last key of a chord acting on a dialog's text
  field" fix does not touch the Chat's Ctrl+X Ctrl+S. `prompt.py` and `model.py`
  (both widths, `expand`): rows and highlight the same. The dialog's `▔` edge
  carries a notice more often now (`▔▔▔ ● high · /effort ▔`, tmux hints);
  2.1.322 drew it too. `readableScreen` kept such an edge as text, glued the
  heading under it onto it, and the `/model` sheet went untitled. It now reads
  as the bare edge (`LABELLED_DIALOG_EDGE`, `MobileReadableScreen.test.ts`),
  and all 77 picker frames are titled. Not exercised: a live tab, the phone, a
  real sign-in.
- **2.1.325 (2026-11-16), outside Tabtivity, beside 2.1.323** (both from the
  agent install's `versions/`, tab variables unset; 2.1.324 has no changelog
  entry): `hooks.sh` 19 events with the same keys (`cmp.py`), `sedcheck.py` 0
  mismatches over 23 payloads, transcript record types and counts unchanged
  (`meta.py`), `-p --resume` of a `plan` session still the default mode;
  `/usage` the same envelope keys, three meters, every reset placed; `--help`
  byte-identical; the notification-type, mode-label, cold-resume and
  queue-hint strings count the same in both binaries. `send_now.py` with the
  chord (tool, typed, stream, early) reads as on 2.1.323. `model.py` (both
  widths, `expand`): rows and highlight the same; row 1's note names the
  account's default model, so it moves with a `/model` choice, not with the
  release. Two reader fixes. 2.1.325 keeps the pane's last column free when it
  wraps a long option (its "long options … partly overwritten when they wrap"
  fix): `prompt.py <label> <bin> 48 … 66` holds the prompt at each width, and
  `… auto mode handles` / `these prompts for you` is drawn from 55 to 60
  columns where 2.1.323 still put `these` in column 60. `wrapsLabel` read the
  second line as the row's note; it now counts the last column as no room
  (`MobileSelectPrompt.test.ts`). And a notice too long for the pane takes the
  dialog's whole edge, cut with `…`, down to one `▔`
  (` tmux focus-events off · … and rea… ▔` at 80 columns; a same-day rerun of
  2.1.323 draws it too), so the `/model` sheet went untitled again:
  `LABELLED_DIALOG_EDGE` takes that row as the edge
  (`MobileReadableScreen.test.ts`), and all 77 picker frames are titled. The
  edge also carries `You've used 88% of your weekly limit · resets …` now,
  read as an edge. Changelog items near what Tabtivity reads, not exercised:
  `/login` asks before it changes privacy settings (one more step in a
  sign-in driven from the Chat or the phone); read-only git commands in a
  repository that is not the project's now ask; `-p` with no cached account
  data waits for it before its first request, so a warm-up or `/usage` in a
  new home starts a few seconds later. Not exercised: a live tab, the phone, a
  real sign-in.
- **2.1.326 (2026-11-17), outside Tabtivity, beside 2.1.325** (both from the
  agent install's `versions/`): `hooks.sh` 19 events with the same keys
  (`cmp.py`), `sedcheck.py` 0 mismatches over 23 payloads, `meta.py` the same
  record types, the folder encoded the same; `/usage` the same envelope keys;
  `turn_hooks.py` (offline, both versions) the same events and keys in every
  case (`SubagentStart` and the background Agent's `PostToolUse` swap places,
  a race); `chat_send.py` all five cases submitted word for word; `send_now.py`
  (tool, stream, early, typed) reads as on 2.1.325. `--help` only rewords:
  no flag or subcommand added or gone. The queue hint the bridge's Send now
  keys on (`❯ Press up to edit queued messages`) is unchanged; the line under
  a queued message now reads `⎿  Queued · ctrl+x ctrl+s to send now` (nothing
  parses it). One reader fix: a windowed `/model` ("long menus … say how many
  rows are above and below") marks each hidden side with a row of its own,
  `↑ 2 more` over the slice and `↓ 1 more` under it, instead of an arrow in a
  row's number slot and a `… +N models` note. A scrolled slice then read as no
  dialog at all (it starts past 1 with no window mark) and the top slice lost
  its hidden count, so the sheet could not reveal the rest. `MORE_ROWS` reads
  the `↓` row as the old note and the `↑` row as the window's top edge, which
  starts the slice (`MobileSelectPrompt.test.ts`); all 80×24 and expanded
  120×40 frames then read the same rows, highlight, title and hidden count as
  2.1.325. Row 1 (`Default (recommended)`) now names the plan's default model,
  passed on as drawn. Changelog items near what Tabtivity reads, not exercised:
  sessions start in auto mode when an organization's policy hasn't loaded; a
  hook's `"decision": "block"` holds in more cases (Tabtivity's hooks print
  none). Not exercised: a live tab, the phone, a real sign-in.
- **2.1.327 (2026-11-18), outside Tabtivity, beside 2.1.326** (both from the
  agent install's `versions/`): `hooks.sh` 19 events with the same keys
  (`cmp.py`), `sedcheck.py` 0 mismatches over 19 payloads, `meta.py` the same
  record types, `/usage` the same envelope keys; `turn_hooks.py` (offline) the
  same events and keys in all 15 cases; `chat_send.py` all five submitted word
  for word. `--help` only rewords `--autocompact`. The queue hint, mode labels,
  notification types and the permission prompt's rows count the same in both
  binaries. `/model` (80×24, expanded 120×40) reads the same rows, highlight,
  title and hidden count; its subtitle is shorter (`Your pick is the default
  for new sessions. For other models, use --model.`), so the list starts a row
  higher. Arrow keys on a permission prompt now stop at No instead of wrapping;
  the Chat and the phone walk by distance (`selectMoveKeys`), never across the
  wrap. One reader fix: the question dialog's Submit page no longer asks
  `Ready to submit your answers?`, so the answers sat straight over the
  options and were read as the question, joined into one paragraph.
  `questionParts` now takes the heading (`Review your answers`) as the question
  and keeps the answers a list (`MobileChatTurns.test.ts`). `send_now.py`
  `typed` and `stream` lose the second prompt on 2.1.326 as well in a same-day
  rerun (the first prompt's Enter did not take, or the long answer ended
  first): a probe weakness, not a change; `early` and `tool` read as on
  2.1.326. Changelog items near what Tabtivity reads, not exercised: a line when
  a resumed session's earlier messages can't be loaded; Esc on a permission
  prompt that just appeared now takes; most prompts ignore keys other than Esc
  for a moment after `fg`; `/status` lists broken agent, skill and hook files.
  Not exercised: a live tab, the phone, a real sign-in.
- **2.1.329 (2026-11-20), partial, on Windows, beside 2.1.327** (both from the
  agent install's `versions/`; no tmux) — `VERIFIED` stays 2.1.327.
  `hooks.sh` 21 events with the same keys (`cmp.py`); the PowerShell hook's
  12 regex reads 0 mismatches over 21 payloads each (`pscheck.py`, new: the
  hook Windows runs); `sedcheck.py` differs only in `transcript_path`, the
  same on both (JSON-escaped backslashes, POSIX hook only). `meta.py` the same
  record types, user-record keys and folder encoding; `/usage` the same
  envelope and panel text. `turn_hooks.py`'s ten `-p` cases fire the same
  events with the same keys; `subagent` and `cwd` swap two events between
  runs on both versions (a race; nothing reads `CwdChanged`). `--help` only
  rewords `--name` and `--restricted`. In the binary, the mode labels, notification
  types, `Do you want to proceed?`, the queue hint, `More models`, `Review
  your answers` and the model ids count the same. Changelog items near what
  Tabtivity reads, not exercised: the trust dialog now says where a folder's
  hooks are declared; Esc at a permission prompt right after typing no longer
  gets lost (2.1.328); choosing `Default` in `/model` keeps the saved model;
  `Stop`'s `background_tasks` names a Monitor `monitor`, not `shell` (nothing
  reads it: the `.bg` record comes from `PostToolUse`'s `backgroundTaskId`); resumed sessions no longer show
  `Rejected`/`Declined` for cut-off edits and questions; short windows no
  longer crop panels and questions at the prompt. Still owed on Linux:
  `prompt.py`, `model.py`, `chat_send.py`, `send_now.py`, `esc_early.py`, the
  `tui_` cases and the frame replay.
- **2.1.329 (2026-11-20), the Linux half, beside 2.1.327 and 2.1.328** —
  `VERIFIED` moves to 2.1.329. `hooks.sh` 19 events with the same keys
  (`cmp.py`), `sedcheck.py` 0 mismatches over 23 payloads, `meta.py` and the
  `/usage` envelope keys the same. `turn_hooks.py` (all 23 cases, offline) the
  same events and keys; `subagent` swaps `PostToolUse` around the subagent's
  events, the race the Windows run saw. Frame replay (`prompt.py` at 120, 60,
  42 and 72 columns, `model.py` plain and `expand`, every `tui_` case): 165
  frames read the same as 2.1.328 and the rest differ only in raw text or in
  the model's one-line summary of the command; `~/.claude/settings.json`
  unchanged after the `/model` walks. `chat_send.py` all five submitted word
  for word. `send_now.py` with the chord: `early` and `tool` read as on
  2.1.327; `typed` and `stream`, which lost the second prompt on 2.1.326 and
  2.1.327 (a probe weakness), now send it and answer it (the Bash moved to the
  background, the stream cut short). `esc_early.py queued`: the queue goes
  first and the held prompt comes back into the box unsent, as on 2.1.318.
  Not exercised: a live tab, the phone, a real sign-in.
- **2.1.330 (2026-11-22), outside Tabtivity, beside 2.1.329** (both from the
  agent install's `versions/`) — `VERIFIED` moves to 2.1.330. One reader fix:
  the sign-in link is now short, `https://claude.ai/oauth/authorize?<opaque>`,
  with no `client_id`, `response_type` or PKCE key, so neither the desktop's
  sign-in card nor the phone's sheet saw it (`isSignInUrl`). Any query on an
  `/oauth/authorize` path now counts, and is the OAuth kind that may want the
  code pasted back (`TerminalUrls.test.ts`, `MobileSignIn.test.tsx`, frames
  from `claude auth login` at 120, 80 and 42 columns). `--help` identical.
  `hooks.sh` 19 events with the same keys (`cmp.py`), `sedcheck.py` 0
  mismatches over 19 payloads; `turn_hooks.py` all 23 cases the same events
  and keys. `meta.py`: two new record types, `derived-from` (the parent
  session a `-p` run came from) and `data-flow-records` (response ids), with no
  `message`; the Chat reader shows nothing for them
  (`claude_2_1_330_bookkeeping_records_reach_no_bubble`). Frame replay
  (`prompt.py` 120/60/42/72, `model.py` plain and `expand`, the `tui_` and
  Send now frames): 193 read the same, the rest differ in raw text, the model's
  one-line command summary, timing, or `/usage`'s note count. `chat_send.py`
  all five submitted word for word; `send_now.py` early/tool/typed read as on
  2.1.329, `stream` sent and answered the queued prompt (the model ran a tool,
  so the hint came late); `esc_early.py queued` as on 2.1.329. Changelog items
  near what Tabtivity reads, not exercised: SessionStart hook env kept with
  `-p --continue`; `--continue`/`--resume` no longer open an empty session on a
  bad timestamp; `/resume` hides sessions that only opened a screen;
  `CLAUDE_CODE_FULL_SIGN_IN_LINK=1` prints the long link. Not exercised: a live
  tab, the phone, a real sign-in.
- **2.1.331 (2026-11-24), outside Tabtivity, beside 2.1.330** (both from the
  agent install's `versions/`) — `VERIFIED` moves to 2.1.331; no reader
  fix. `--help` identical. The Console sign-in (`auth login --console`,
  `login.sh … console`) is now short too,
  `https://platform.claude.com/oauth/authorize?<opaque>`; the path rule
  already reads it, with the paste-code flow, at 120, 80 and 42 columns (the
  long link was missed at 42) — `TerminalUrls.test.ts` pins it. `hooks.sh` 19
  events with the same keys (`cmp.py`), `sedcheck.py` 0 mismatches over 23
  payloads, `meta.py` the same record types. `turn_hooks.py` all 23 cases the
  same events and keys (`tui_write` and `tui_edit` on a rerun: the first run
  shared the machine with two other rounds). Frame replay: 151 frames the
  same; the rest raw text, timers, a status line not drawn yet, or
  `AskUserQuestion` one row lower with the same options. `chat_send.py` all
  five submitted word for word. `send_now.py` early/typed/tool/stream and
  `esc_early.py queued` read as on 2.1.330, rerun beside it the same day —
  once `send_now.py` re-pressed the first Enter: Claude dropped an Enter typed
  before its status line had drawn, on both releases, and the probe then sent
  both prompts as one. Changelog items near what Tabtivity reads, not
  exercised: `claude doctor` reports API connectivity; Stop/SubagentStop
  hooks wait for the last reply in the transcript; `/clear`, `/compact` and
  `/rewind` questions in a subagent's view list Yes first but start on No;
  `PermissionDenied`'s `retry: true` now means "only if you asked for that
  call"; `CLAUDE_CODE_DISABLE_RESPONSE_COMPRESSION` for proxies that cut
  compressed replies; `gen_ai.usage.*` on `claude_code.llm_request` spans;
  start-up no longer waits for the model list. Not exercised: a live tab, the
  phone, a real sign-in.

- **2.1.332 (2026-11-25, Linux).** Four stub turns, including default and
  plan-mode resumes, returned success. The session hook's field reads matched
  JSON on all 18 payloads. A separate forced tool call fired PostToolUse, and
  a failed call fired PostToolUseFailure. The API-key `/usage` result had the
  same envelope keys as the previous subscription capture. A signed-in
  `/usage` returned session and weekly meters with zero turns and zero cost. Replayed Bash approvals and AskUserQuestion kept their
  choices and selection. Top-level help was identical. Upstream added beta
  MCP-provided skills, a PreSkillShellCommand hook (registering it on older
  versions opens a startup dialog), and a footer for model changes triggered
  by flagged messages. [Claude Code release notes](https://github.com/anthropics/claude-code/releases/tag/v2.1.332)

- **2.1.333 (2026-12-01, Linux), outside Tabtivity, beside 2.1.332** — no reader
  fix. `--help` differs only in `doctor`'s text. `hooks.sh` 19 events with the
  same keys (`cmp.py`), `sedcheck.py` 0 mismatches over 23 payloads, `meta.py`
  the same record types and permission modes. `turn_hooks.py` all 23 cases the
  same events and keys; `otel.py`'s span names the same. Frame replay: 190 read
  the same; the rest are sign-in link nonces, the session id on exit, the
  model's command summary, timers, and prompt suggestions (drawn now and then by
  both; forced through the stub, both draw them the same). `chat_send.py` all
  five submitted; `send_now.py` early/typed/tool/stream and `esc_early.py queued`
  as on 2.1.332, except Esc on a running tool (`send_now.py tool esc`): the
  tool result and `[Request interrupted …]` now come before the queued prompt
  and it hangs from them. Changelog item checked: `--tools`/`--allowedTools`
  may now stop the launch on some lists given as several values. The refused form was
  not found (a rule split across values, `Bash(git` `status)`, only warned under
  `-p` on both); every Tabby form, `--allowedTools mcp__web mcp__help` included,
  launches, in `-p` and up to the TUI's first dialog. Items near what Tabtivity reads, not exercised: the tab
  title's busy mark is a built-in plugin the user can turn off (the title is
  shown, never read for a state); `/compact`'s output reaches mods by another
  door; compaction no longer re-attaches uploads. Not exercised: a live tab,
  the phone, a real sign-in. [Claude Code release notes](https://github.com/anthropics/claude-code/releases/tag/v2.1.333)

- **2.1.334 (2026-12-02, Linux), outside Tabtivity, beside 2.1.333** (both npm
  `@anthropic-ai/claude-code-linux-x64` tarballs) — no reader fix. Every turn ran
  against `stub_anthropic.py` in a scratch HOME, none on the login:
  `hooks.sh` (with `ANTHROPIC_BASE_URL`) 18 payloads on both with the same keys
  (`cmp.py`), `sedcheck.py` 0 mismatches, `meta.py` the same record types, `-p
  --resume` of a `plan` session still reports `default`, `/usage` the same
  envelope keys (zero turns, API-key form). `--help` identical (only the version
  line). `turn_hooks.py` all 23 cases the same events and keys; five cases
  (`tui_write`, `tui_fetch`, `tui_ask_multi`, `tui_elicit`, `subagent`) were rerun
  alone after a first run at load 70 — event order of `PostToolUse` against
  `SubagentStop`/`Elicitation` and `SessionEnd`'s `reason`
  (`other`/`prompt_input_exit`) differ run to run on both versions. `otel.py`
  span names and attribute names the same. New `claude/stubbed.py` runs
  `prompt.py`, `chat_send.py` and `model.py` offline: the Bash approval at 120,
  90, 60 and 42 columns and all five Chat sends submitted word for word on both;
  frame replay: the rest read the same except timers and token counts. The
  `/model` picker on an API-billing account (aliases with `$in/$out per Mtok`, a
  wrapped description) reads the same on both. Not exercised: the 25-model
  `/model` search box (a stub model list does not reach the picker), the
  subscription `/usage` (needs the login), `send_now.py` (needs a real tool
  turn), a plugin's SessionStart hook (a plugin that loads late is now heard,
  twice for a mod; Tabtivity registers its hooks in settings, not a plugin). The
  changelog's `--continue` now restoring a slash-commands-only session's mode and
  auto-compact near 400K on 1M models touch no field Tabtivity reads. Not
  exercised: a live tab, the phone, a real sign-in. [Claude Code release notes](https://github.com/anthropics/claude-code/releases/tag/v2.1.334)

- **2.1.335 (2026-12-03, Linux), outside Tabtivity, beside 2.1.334** (the agent
  install's `versions/2.1.335`) — no reader fix. Every turn against
  `stub_anthropic.py` in a scratch HOME. `--help` and every subcommand's help
  identical. `hooks.sh` 18 payloads on both with the same keys (`cmp.py`),
  `sedcheck.py` 0 mismatches, `/usage` the same envelope keys. `turn_hooks.py`
  all 23 cases the same events and keys; it now also registers the new
  `Interrupt` event for 2.1.335 and later (`LATER_EVENTS`), which fires on
  `tui_interrupt` (`reason: stop`) and on each declined dialog (`tui_deny`,
  `tui_ask_esc`, `tui_bash`, `tui_edit`, `tui_write`, `tui_fetch`,
  `tui_bash_no`: `permission_denied`). `otel.py` span and attribute names the
  same in all nine cases. `claude doctor`'s `API connectivity` section matches
  `reachable-no-login`, `proxy-refused` and `not-tested-gateway` word for word.
  `stubbed.py`: the Bash approval held; all five Chat sends submitted word for
  word; the `/model` walk the same. Frame replay: the chat frames differ
  in `working` (2.1.334's were caught mid-hook, 2.1.335's after the turn) and
  `effort` (a tmux focus-events tip covered 2.1.334's effort row); each read
  matches its frame. Changelog item checked: Tab completion for `/model` and
  `/effort` arguments ("Enter runs what you typed unless you arrow to a
  row") — typed `/model haiku` and `/effort high` + Enter set at once, a bare
  `/model` + Enter opens the same picker, and ↓ + Enter there saves the row, as
  on 2.1.334. A fresh home also draws an "Auto mode is now Claude Code's
  default permission mode" notice; both versions start that home in auto
  mode. Not exercised: the subscription `/usage`, click-to-view (fullscreen,
  110+ columns), `/exit` no longer leaving an empty conversation for
  `--continue`, a live tab, the phone, a real sign-in. [Claude Code release notes](https://github.com/anthropics/claude-code/releases/tag/v2.1.335)

- **2.1.337 (2026-12-04, Linux), outside Tabtivity, beside 2.1.335** (npm
  `@anthropic-ai/claude-code-linux-x64`; 2.1.336 read in the changelog) — **one
  reader fix**. The permission dialog's new layout ("spacing and wording")
  drops the auto-mode tip and `This command requires approval`, and puts a
  blank on each side of the dashed fence around the command, so the command
  was a context block of its own and `readContext` stopped there: the Chat
  card and the phone showed the bare command without `Bash command` and the
  description (Bash, Edit, Write, WebFetch alike). `readableScreen` now marks
  a line under a dashed rule `afterFence`, and `readContext` reads on past
  such a block, up to `DIALOG_LINES` (`MobileSelectPrompt.test.ts` "reads past
  a fenced command…" and "…long fenced command…", `MobileReadableScreen.test.ts`
  "tells a dashed fence from a solid rule"); 2.1.335's frames read as before.
  Rows, title and `decisionLamp` were never affected. Everything else against
  `stub_anthropic.py`: `hooks.sh` 18 payloads with the same keys (`cmp.py`),
  `sedcheck.py` 0 mismatches, `meta.py` the same, `/usage` the same envelope
  keys; `turn_hooks.py` all 23 cases the same (only `PostToolUse` against
  `SubagentStop` order, as before); `otel.py` the same span and attribute
  names; `stubbed.py` all five Chat sends submitted word for word, the
  `/model` walk the same; `login.sh` the same link (per-run token only).
  `--help` adds `accept-program [path]`: behind the server flag
  `tengu_delegated_alpaca` (absent from this account's cached flags; never on
  Windows), Claude stores where PATH found `git`, `node`, `npm`, `uv`, `ssh`,
  `tmux`, `bwrap` and others (`storedPrograms` in `.claude.json`) and keeps the
  stored copy for its own spawns when PATH later finds one outside the system
  dirs. New `claude/pins.py` plants the flag in a scratch home on a PATH shaped
  like a tab's (install-root bin dir first): the Bash tool's commands still run
  whatever PATH finds (a newly installed `uv`, a moved `node`), nothing is
  printed in `-p`, and the TUI's idle screen shows no notice; `accept-program
  <path>` switches the stored copy "after a restart". No Tabtivity change.
  Not exercised: the subscription `/usage`, a live tab, the phone, a real
  sign-in. [Claude Code changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)

- **2.1.351 (2026-12-17, Linux), outside Tabtivity, beside 2.1.348** (npm
  `@anthropic-ai/claude-code-linux-x64`, `latest` and `next`; changelog of 2.1.349, 2.1.350
  (no entry) and 2.1.351 (no entry) read) — nothing to fix; two tests added. Run on both, stub model,
  no login, outside this repo (`VERIFY_OUT`): `--help` of every subcommand (only `mcp list` now
  prints `[options]`); `turn_hooks.py` all 23 cases plus the new `tui_auto` (same events and
  keys; `SubagentStop` against `Stop`/`PostToolUse` races on both in `subagent`, 7 reruns each);
  `sedcheck.py`/`pscheck.py` over ~310 payloads (the same three misses as in 2.1.348);
  `otel.py` the same span names and attributes (token values equal, subagent `agent_id` kept)
  and the new `err` case (a 429 gives one failed `llm_request` span with no tokens, the same on
  both; the app counts only spans with tokens); `claude doctor` the same `API connectivity`
  section in all three cases; `stubbed.py` prompt, `/model` (also expanded) and all five Chat
  sends the same; `startup.py` all cases the same frames; `repo_trust.py` the same answers
  (`sub_all` still `No, exit` first); `attach.py` the same `attachments` key; `login.sh` the
  same link; `pins.py` the same; frame replay 131 frames, only the `/tasks` ones differ, and
  that is the probe: from 2.1.349 a long `sleep` runs instead of being blocked, so
  `startup.py tasks` (it ran `sleep 45`) now holds a running task where 2.1.348 held a task that
  ended at once. The probe now runs a Python sleep (a task running on both) and a `done`
  capture: with one running task `/tasks` opens its details directly (`← to go back · x to stop ·
  f to foreground · enter/space to close · esc to close`, no list), on 2.1.348 as well; the
  finished list reads as before (`MobileSubagentInput.test.ts`, "reads the finished row of
  2.1.351…", built from those frames). **Changed upstream that the app can meet:** `git status`,
  `diff` and `log` ask first (2.1.349). With the stub, in a trusted subfolder of an untrusted
  repository, 2.1.348 ran `git status` and `git diff`; in default mode 2.1.351 draws a three-row
  approval (`Yes` / `Yes, and switch to auto mode` / `No`, no `don't ask again`) under a warning
  ("This project's git repository isn't trusted. Its settings can make git run programs…" and
  the repository's folder), which the Reader and the phone read (`MobileSelectPrompt.test.ts`,
  "reads 2.1.349's approval of `git status`…"; `repo_trust.py` with `VERIFY_REPO_MODE=default`
  and `VERIFY_REPO_CALL`); in auto mode it goes through the check: "Auto mode can't check
  actions in this session" (`enter to stay in auto mode · shift+tab to leave for accept edits
  mode and stop · esc to cancel`, the dialog any other command gets on both builds), which
  fires `Notification` `agent_needs_input` and no `PermissionRequest` (`turn_hooks.py tui_auto`,
  same on both), which the tab lamp reads. The Chat and the phone read that screen since
  2026-12-17 (`readClaudeAutoModePage`, `startup.py auto`/`auto_esc` at 110, 60 and 42 columns,
  `ClaudeAutoModePage.test.ts`): Enter stays and Claude asks `❯ No / Yes` for the command, Esc
  interrupts the turn; Shift+Tab (accept edits, no check) is left to the terminal. A local-model Claude tab in auto mode (whose check is the local model) now
  meets it for `git status` too. Also new, not reaching the app: a sandbox network prompt
  (`Ctrl+X O`/`Y`), the subagent limit 20 → 64, `PostToolUse` of a backgrounded `sleep` with
  little output, a pasted multi-line answer to a question (the app sends one line), the OTel
  `api_request` events and the span tokens of retried, failed and stopped replies,
  `CLAUDE_CODE_WEB_SEARCH_MODEL`. Not exercised: `hooks.sh` and `meta.py` (login), the
  subscription `/usage`, the new built-in Claude Platform plugin (Pro/Max/Ultra, interactive;
  whether the Tabby assistant's `--strict-mcp-config` keeps it out needs a subscription login),
  MCP event subscriptions, a live tab, the phone.

- **2.1.358 (2026-12-24, Linux), outside Tabtivity, beside 2.1.356** (npm
  `@anthropic-ai/claude-code-linux-x64`, integrity matches the registry) — no fix in the app. The
  changelog has one Windows line for 2.1.358 (auto mode checks a Git Bash `rm` with an unwritten
  target instead of asking or refusing; not runnable here) and "Bug fixes and reliability
  improvements" for 2.1.357; the binaries' environment and model names are unchanged. All of
  `round.py` reads the same on both (63 jobs; `pins` in another order), `rewind.py` all 15 cases OK,
  `esc_picker.py` all three (a late Esc still loses the first prompt), `sedcheck.py`/`pscheck.py`
  over 191 payloads (the same three known misses). Frame replay: 241 frames the same, 16 differ only
  in the login token, session id, stub port or version. Not exercised: `hooks.sh`, `meta.py`,
  `esc_early.py`, `send_now.py` (login), the subscription `/usage` and `/model` picker, Windows, a
  live tab, the phone.

- **2.1.356 (2026-12-22, Linux), outside Tabtivity, beside 2.1.355** (npm
  `@anthropic-ai/claude-code-linux-x64`, `latest` and `next`, integrity matches the registry) — no
  fix in the app. The changelog says only "Bug fixes and reliability improvements"; the binaries'
  quoted environment and model names are unchanged. All of `round.py` reads the same on both (62
  jobs; `pins` in another order): `--help` of the command and 18 subcommands, all 24 `turn_hooks.py`
  cases, `startup.py`, `repo_trust.py`, `resume_open.py`, `otel.py`, `inject.py`, `mcpset.py`,
  `attach.py`, `pins.py`, `login.sh`, the five Chat sends, `/model` (also expanded) and `claude
  doctor` in all three cases. Also run on both: `rewind.py` all 15 cases OK, `esc_picker.py` all three
  (a late Esc still loses the first prompt), `sedcheck.py`/`pscheck.py` over 191 payloads (the same
  three known misses: `PermissionDenied` `reason`, `Interrupt` `source`). Frame replay: 220 frames
  the same, 37 differ only in the login token, session id, stub port, output folder or version
  (one of them also in a blinking `●`). The harness's own mask was wrong for an output folder named
  after a version; `round.py` now masks the folder first. Not exercised: `hooks.sh`, `meta.py`,
  `esc_early.py`, `send_now.py` (login), the subscription `/usage` and `/model` picker, a live tab,
  the phone.

- **2.1.355 (2026-12-22, Linux), outside Tabtivity, beside 2.1.354** (npm
  `@anthropic-ai/claude-code-linux-x64`, `latest` and `next`, integrity matches the registry) — no
  fix. The changelog says only "Bug fixes and reliability improvements"; the binaries' strings add no
  environment variable and no model id. All of `scripts/verify-cli/claude/round.py` (new: every
  offline probe on both binaries in parallel) reads the same: `--help` of the command and 18
  subcommands, all 24 `turn_hooks.py` cases, `startup.py`, `repo_trust.py`, `resume_open.py`,
  `otel.py`, `inject.py`, `mcpset.py`, `attach.py`, `pins.py`, `login.sh`, the five Chat sends,
  `/model` (also expanded) and `claude doctor` in all three cases; `sedcheck.py` 0 mismatches; frame
  replay: 241 frames the same, 16 differ only in the login token, session id, stub port or version. Not
  exercised: `hooks.sh`, `meta.py`, `esc_early.py`, `send_now.py` (login), the subscription `/usage`
  and `/model` picker, a live tab, the phone.

- **2.1.354 (2026-12-21, Linux), outside Tabtivity, beside 2.1.353** (npm
  `@anthropic-ai/claude-code-linux-x64`, `latest`; changelog read) — one fix, outside the readers.
  Run on both, stub model, no login, outside this repo (`VERIFY_OUT`): `--help` of the command and 16
  subcommands identical; `turn_hooks.py` all 24 cases (same events and keys; the `subagent` order
  races); `sedcheck.py`/`pscheck.py` the same; `otel.py`, `inject.py`, `mcpset.py`, `attach.py`,
  `repo_trust.py`, `login.sh` and `pins.py` the same (pins: the default model is now
  `claude-opus-5-6`); `claude doctor` the same `API connectivity` section in all three cases;
  `stubbed.py` prompt, `/model` (also expanded) and all five Chat sends the same; `startup.py` all 12
  cases; frame replay: 158 frames the same, 12 differ (the login link's token, the stub's port in the
  auto-mode text, the effort below), and every `/model` frame, whose rows now name Opus 5.6 and
  Sonnet 5.6, read right. **Fixed:** 2.1.354 makes Opus 5.6 and Sonnet 5.6 the default Opus and
  Sonnet; `services::api_prices` knew neither, so the API-key proxy's spending meter priced them at
  the dearest rate (Fable 5.1, $10/$50): 2.5× and 5× over. Added at 5.5's rates (pricing page
  re-read 2026-12-21), with Fable/Mythos 5.2 ($8/$40), which the 2.1.353 picker already listed and
  the table lacked (`claude_code_2_1_354s_default_models_and_fable_5_2_are_priced`). **New screens,
  checked with `resume_open.py`:** a `--resume <id>` while the session is still open in another tmux
  pane prints one transcript line, `∷ This conversation is also open in tmux pane …, and the two
  can't see each other's work`; a MEMORY.md over 200 lines prints a `⚠ Auto-memory's MEMORY.md is
  over 200 lines` line at start-up. Neither is a question: the next prompt goes, no reader takes
  either for a question or a decision (`AgentReaderLive.test.ts` "reads 2.1.354's resume and memory
  notices…", `agentPrompt.test.ts`). Opus 5.6 starts at `◐ medium · /effort` (the status line's
  effort reads it). Also new, not reaching the app: Shift+Up/Down set effort (off with telemetry
  off, so the stub run could not draw it; a plain tab passes the keys through), the "Sandbox
  blocked" line removed (nothing read it), `/usage` Stats counting each response once (the app's
  own token stats already dedupe by message id), CLAUDE.md imports through a symlink now asking (box
  docs use Markdown links, not `@` imports), connector file transfers, `sandbox.filesystem.ask`.
  Not exercised: `hooks.sh` and `meta.py` (login), the subscription `/usage`, the real `/model`
  picker of a subscription (Enterprise keeps 5.5 as default), `esc_early.py` and `send_now.py`
  (login home), the effort keys, a live tab, the phone.

- **2.1.353 (2026-12-20, Linux), outside Tabtivity, beside 2.1.352** (npm
  `@anthropic-ai/claude-code-linux-x64`, `latest` and `next`, integrity matches the registry;
  changelog read) — one fix, one test added per reader. Run on both, stub model, no login, outside
  this repo (`VERIFY_OUT`): `--help` of the command and 19 subcommands identical but the
  `--strict-mcp-config` wording (below; in the command, `agents`, `plugin`, `stop` and `update`);
  `turn_hooks.py` all 24 cases (same events and keys; the `subagent` and `tui_elicit` orders race); `sedcheck.py`/`pscheck.py` over
  172 payloads (the same three misses as in 2.1.348); `otel.py` the same span names and attribute
  keys; `claude doctor` byte-identical `API connectivity` section in all three cases (plain, proxy,
  Bedrock; the new Chrome section and sandbox warnings show only under a policy); `inject.py` the
  same three verdicts (§1.7); `stubbed.py` prompt, `/model` (also expanded) and all five Chat sends,
  `startup.py` all 12 cases, `attach.py`, `login.sh` and `pins.py` the same; frame replay: 137 frames
  the same, 17 differ (the login link's token, the stub's port in the auto-mode text, and the trust
  screens below). **Fixed:** 2.1.353 shortened the trust dialogs ("Changed the folder trust dialog …
  in place of lists of its rules, hooks and settings files"): `Trust this folder?` /
  `Yes, I trust this folder`, and for a trusted folder inside an untrusted git repository `Trust
  this repository?` / `Yes, I trust this repository` (default row `No, exit` or `No, continue
  without trusting the repository`). The repository screen has no "folder" in it, so
  `showsAgentTrustDialog` (the last look before a tab types its first line, whose Enter confirms the
  default row) no longer saw it; it does now (`TerminalControl.test.ts`, `AgentTrustPrompt.test.tsx`
  "types nothing while Claude 2.1.353's repository question is on screen"; `AgentReaderLive.test.ts`
  holds the Reader's reading of both screens, built from `startup.py trust` and `repo_trust.py
  sub_skills`). `repo_trust.py` now also counts the new title as the question. **Changed upstream
  that the app can meet:** `--strict-mcp-config` is "only built-in MCP servers and those from
  `--mcp-config`" (it kept out only the others before); with no login both versions load just the
  lane and `WebSearch` under Tabby's flags (`mcpset.py`), but a login-gated built-in (the Claude
  Platform plugin) cannot show offline: ticketed in `todo/group-s-agents.md`. Also new, not
  reaching the app: `earlier_results` in `-p --output-format json`, `ctrl+x d` to deny a blocked
  site, `SubagentStop` hooks that can block a `SubagentHandback` reporter, image thumbnails, doctor's
  Chrome and sandbox-path warnings, many fixes (rewind, MCP reconnects, auto mode asking why for a
  file). Not exercised: `hooks.sh` and `meta.py` (login), the subscription `/usage`, `esc_early.py`
  and `send_now.py` (login home), the auto-mode reason line for a file, Chrome or workflow (the stub
  has no classifier), the sandbox network prompt, a live tab, the phone.

- **2.1.352 (2026-12-17, Linux), outside Tabtivity, beside 2.1.351** (npm
  `@anthropic-ai/claude-code-linux-x64`, `latest` and `next`, integrity matches the registry;
  changelog read) — nothing to fix; one test added. Run on both, stub model, no login, outside this
  repo (`VERIFY_OUT`): `--help` of the command and all 15 subcommands identical; `turn_hooks.py` all
  24 cases (same events and keys; the `subagent` order races on both, 6 reruns each);
  `sedcheck.py`/`pscheck.py` over 172 payloads (the same three misses as in 2.1.348); `otel.py` the
  same span names, attributes and token values; `claude doctor` the same `API connectivity` section
  in all three cases, with a new `This machine` section after the blank line the parser stops at;
  `stubbed.py` prompt, `/model` (also expanded) and all five Chat sends the same; `startup.py` all
  12 cases, `attach.py`, `login.sh` and `pins.py` the same; `repo_trust.py` the same questions
  (`sub_all` still `No, exit` first); frame replay: 145 frames the same, 17 differ, by the login
  link's token, the stub's port in the auto-mode text, and the approval and plan screens below.
  **Changed upstream that the app can meet:** (1) the approval of `git status`/`diff`/`log` in an
  untrusted repository is reworded and names `claude --permission-mode manual` as the way to trust
  it, one line longer where the project sits below a home folder that is a git repository; the three
  rows, the title and the highlighted row are the same and nothing reads the warning
  (`MobileSelectPrompt.test.ts`, "reads 2.1.352's reworded approval of `git status`…";
  `repo_trust.py … home` with `VERIFY_REPO_MODE=default` and `VERIFY_REPO_CALL`). (2) A command
  stopped with Esc while running says so in its `tool_result` ("Correction to the text above: this
  call was stopped while running…"), and a declined or stopped tool writes a new `declined-call`
  record; the `[Request interrupted by user for tool use]` record the app reads is unchanged and
  unknown record types are skipped. (3) `ExitPlanMode` with no plan file returns an error instead of
  drawing a blank `Exit plan mode?` dialog; with the file, the `Ready to code?` dialog is the same.
  Also new, not reaching the app: `OTEL_LOG_TOOL_NAMES` (log events only), deny/ask rules on one MCP
  parameter, `pluginRedirects`, `/diff` tabs, `/code-review --stack`. Not exercised: `hooks.sh` and
  `meta.py` (login), the subscription `/usage`, `esc_early.py` and `send_now.py` (login home; the
  changelog's Esc and `/clear` message fixes bear on them), the built-in Claude Platform plugin
  (whether the Tabby assistant's `--strict-mcp-config` keeps it out still needs a subscription
  login), MCP event subscriptions, a live tab, the phone.

- **2.1.348 (2026-12-16, Linux), outside Tabtivity, beside 2.1.347** (npm
  `@anthropic-ai/claude-code-linux-x64`, `latest` and `next`; changelog read) —
  nothing to fix. Run on both, stub model, no login: `--help` (one wording, `--allow-account-switch`);
  `turn_hooks.py` all 23 cases (same events and keys; `PostToolUse` against `SubagentStart`
  and `CwdChanged` race on both, rerun alone); `sedcheck.py`/`pscheck.py` over ~430
  payloads (the same three misses on both: a `PermissionDenied` two-word `reason`, a
  nested `"source":"user"` in a Pre/PostToolUse); `otel.py` the same span names and
  attributes; `claude doctor` the same `API connectivity` section in all three cases;
  `stubbed.py` prompt, `/model` (both widths) and all five Chat sends the same; `startup.py`
  `draft*`, `ask_draft`, `tasks`, `ask`, `askmulti`, `remote` the same frames (the draft
  held dialog and its Ctrl+S walk read as in 2.1.345); `login.sh` the same link; `pins.py`
  the same; frame replay: only the folder question differs. **Changed: the folder question
  of a trusted folder inside an untrusted git repository.** Where the repository's
  `.claude/settings.local.json` pre-approves tools and adds skills or MCP servers
  (`enableAllProjectMcpServers`), 2.1.348 asks "Is this a project you created or one you
  trust?" with a `This folder pre-approves N tool permissions…` warning and `No, exit`
  highlighted; 2.1.347 asked the repository variant with `No, continue without trusting the
  repository` first (`claude/repo_trust.py sub_all`). A bare Enter into it now ends the tab.
  The app is covered: `claude_folder_trusted` reads only the exact folder, but
  `TerminalView`'s last look (`showsAgentTrustDialog`, "one you trust") sees both variants and
  types nothing; the reader reads the new frame (rows `No, exit` / `Yes, I trust this
  folder and its repository`, current row 0). Harness: `turn_hooks.py`'s TUI cases pressed that
  Enter and exited, so they now stop with a message and need `VERIFY_OUT` outside this repo.
  New: `UserPromptSubmit` carries `attachments` (`type`, `media_type`, `file_path` per
  image) when a prompt has pictures (`claude/attach.py`); additive, `sedcheck.py` and
  `pscheck.py` read the payload as before. Not exercised: `hooks.sh` and `meta.py` (login),
  the subscription `/usage`, fullscreen's new Shift+Left/Ctrl+] keys, a live tab, the phone.

- **2.1.347 (2026-12-15, Windows), outside Tabtivity, beside 2.1.346** (npm
  `@anthropic-ai/claude-code-win32-x64`; changelog read) — nothing to fix.
  Run on both, stub model, no login: `--help` of every subcommand (no
  change); `turn_hooks.py`'s ten headless cases (same events and keys in every
  case; `SubagentStart` and `PostToolUse` race in `subagent` on both, nothing
  reads `SubagentStart`); `pscheck.py` over those 56 payloads (only
  `PermissionDenied`'s two-word `reason` missed, on both, as in 2.1.346);
  `otel.py` (same span names and attributes; one addition, `gen_ai.response.id`
  on `claude_code.llm_request`, metadata only; 2.1.347's OTLP retry when the
  collector is down, the `dead` case, ends the same). Compared as strings in the
  two binaries: every dialog and picker text the app reads is present in both
  (the `ctrl+x y` / `ctrl+x o` allow prompt after auto mode blocks an action is
  new, a post-Stop prompt the app does not read). Not exercised: every `tui_`
  case, the frame replay, `hooks.sh` and `meta.py` (login), the subscription
  `/usage`, a sign-in, a live tab, the phone.

- **2.1.346 (2026-12-12, Windows), outside Tabtivity, beside 2.1.345** (npm
  `@anthropic-ai/claude-code-win32-x64`, `latest`; changelog read) — nothing
  to fix. Run on both, stub model, no login: `--help` of every subcommand (no
  change); `turn_hooks.py`'s ten headless cases (same events and keys;
  `CwdChanged` and `PostToolUse` race in `cwd` on both, and nothing reads
  `CwdChanged`); `pscheck.py` (only `PermissionDenied`'s two-word `reason` is
  missed, on both; the hook needs `reason` for `SessionEnd` alone); `otel.py`
  (same span names and token attributes; the app's own environment adds
  `gen_ai.request.max_tokens`, `.reasoning.level`, `.stream` and
  `gen_ai.response.time_to_first_chunk`, metadata only). Compared as strings in
  the two binaries only, no screen drawn (no tmux there): the dialog, `/model`
  and `/usage` texts, unchanged where found. Not exercised: every `tui_` case, the
  frame replay, `hooks.sh` and `meta.py` (login), the subscription `/usage`, a
  sign-in, a live tab, the phone.

- **2.1.345 (2026-12-11, Linux), outside Tabtivity, beside 2.1.337** (npm
  `@anthropic-ai/claude-code-linux-x64`, the `next` tag; `latest` is 2.1.341,
  `stable` 2.1.332; 2.1.338 was never published, 2.1.339–2.1.341 read in the
  changelog) — **reader fixes**, all from redrawn dialogs. (1) 2.1.341 draws
  every dialog's key hints in lower case (`enter to confirm · esc to cancel`,
  `tab to amend · esc to cancel`, `↑/↓ to navigate · enter to view · esc to close`):
  `CONFIRM_FOOTER` (the unnumbered folder-trust and imports questions) and the
  `/tasks` dialog's `TASKS_HINT`/`TASKS_CLOSE` (the Chat's subagent Stop) were
  case-sensitive and read nothing; now `i`. (2) 2.1.339 redrew an
  `AskUserQuestion`: the header row is `Ask  Colours ✔   Layout   Submit` (no
  boxes, a ✔ behind an answered header, the step on screen in reverse video), a
  question asked alone `Ask · Pick`; the Chat-about-this row and option previews
  are gone (a `preview` field is now "Invalid tool parameters"), the free-text row
  is `Type something else`, and the review page lists `Colours:  Red` lines under
  no heading. `readQuestionTabs`/`questionTabsSubmit`/`questionTabFocus` read the
  new row (steps, answered, focus), `FREE_TEXT` takes `else`, and the decision
  lamp's `NUMBERED_ROW` takes a `[ ]` before the label (a multi-select question
  had lit only through its Chat row). Tests: `MobileSelectPrompt.test.ts` "reads
  2.1.339's redrawn header row…", "reads 2.1.345's multi-select question…",
  `AgentReaderLive.test.ts` "…2.1.341's lower-case footer",
  `MobileSubagentInput.test.ts` "reads 2.1.341's lower-case footer…",
  `agentPrompt.test.ts` "lights a multi-select question…". Unchanged: `hooks.sh`
  18 payloads, `sedcheck.py` 0 mismatches, `meta.py` the same record types;
  the only payload change is `model` and `context_window` on tool, permission,
  Stop, StopFailure, SubagentStop and Interrupt events (read since F1,
  `docs/cli_new_features_plan.md`: the hook keeps `<size> <model>` in
  `<uid>.window` for the context meter and the hook-model fallback);
  `turn_hooks.py` the same events in the same order in all 23 cases (an
  AskUserQuestion left open past 6 s also fires `Notification permission_prompt`,
  as the notice always did); `otel.py` the same span names; `claude doctor` the
  same `API connectivity` section in all three cases; the permission dialog (Bash,
  Edit, Write, WebFetch) reads the same apart from its footer; the `/model`
  picker reads the same at 120 columns and shows all five rows at 80×24 (it
  scrolled 3); `stubbed.py`: all five Chat sends submitted word for word; free-text
  answers walk as before (Down, Down, words, Enter; multi-select keeps the box
  ticked and Enter moves to Submit); `pins.py` the same. New `claude/startup.py`
  draws the trust, imports, `/tasks`, free-text and `--remote-control` screens.
  A folder under the repo is no longer trusted through its parent in the scratch
  `.claude.json`: 2.1.345 asks "No, continue without trusting the repository" /
  "Yes, I trust this folder and its repository", then the imports question
  (`prompt.py`, `model.py`, `chat_send.py` answer both). Not exercised: the
  subscription `/usage`, `--remote-control` with a subscription (2.1.339 asks in
  the terminal before it turns on by default; an API-key home starts without
  it), a live tab, the phone, a real sign-in.
  **Fixed after the round: a draft held the dialog.** From 2.1.339 a message
  typed into the input box makes a permission or question dialog draw with no
  highlighted row and the footer "Send or clear your message to answer · ctrl+s
  to stash" (the box stays under it; Down and Enter do nothing). The Reader and
  the phone now read it (`SelectPrompt.stash`, `draftHoldsDialog`), and an
  answer from the card, the phone or the steering keys sends Ctrl+S first
  (`stashFirst`), then waits `STASH_SETTLE_MS` (900 ms): on 2.1.345 over tmux
  keys 80 and 250 ms behind Ctrl+S were lost, 400, 500 and 600 ms landed
  (`startup.py draft_answer`, `draft_answer_<ms>`, `ask_draft`). Claude puts the
  draft back ("draft stashed"). 2.1.337 draws no such footer, so nothing is sent
  there. Tests: `ClaudeDraftHeldDialog.test.ts` from the real 2.1.345 frames.
  [Claude Code changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)

**Verify**

```sh
claude --version
claude --help | grep -E 'session-id|resume|permission-mode|remote-control|output-format|--name'
claude -p "/usage" --output-format json | head -c 600
grep -A4 SessionStart ~/.claude/settings.json
stat -c '%i %a' ~/.claude/.credentials.json   # note the inode, then after a refresh: a new one
cargo test --manifest-path src-tauri/Cargo.toml agent_auth
cargo test --manifest-path src-tauri/Cargo.toml agent_session
cargo test -p app-core agent_usage   # moved to app-core; in tabtivity it matches nothing
```

`claude --version` in a tab names the tab's own CLI: `agents/install` first, an
open tab's running version unchanged by an update. Probe the new release by its
absolute path under `versions/`, and beside the verified one, so a difference is
the release's and not the account's or the run's. Drive the TUI as well (a
private tmux pane, `--name`, the prompt held past 6 s) and run the real parsers
over the capture: the `-p` dump cannot see a dialog's rows.

Check the release notes for: hook event renames or payload changes, new
permission modes (add to `is_permission_mode` *and* `agentModes.ts`), session
directory moves, `--remote-control` becoming default or removed, new model
aliases, and anything about where or how credentials are stored.

- The Chat's Enter on Windows (2.1.352, 2026-12-30, `claude/conpty_send.py`): a
  Claude that reads the words and the CR in one read (stalled for longer than
  the 200 ms submit gap) takes the CR as a line break, and a prompt of some 80
  characters or more stays in its box. The app submits there with `CSI 13 u`
  (`ENTER_KEY_CODE`), which submitted every case, dialogs and the `/model`
  picker included. A prompt ending in `\` or `:word` keeps the Enter either way,
  so it gets a trailing space, which Claude trims. Codex 0.180.0 and Antigravity
  1.6.0 submitted under the same stall. Not run: tmux panes, OpenCode, Copilot.

### 1.2 Codex

Account usage (`src-core/src/services/agent_usage.rs`, `commands/agents.rs`):
`codex app-server --listen stdio://`, JSONL `initialize` → `initialized` →
`account/rateLimits/read`; no thread or turn is started. Verified on 0.169.0
and 0.170.0 (2026-11-18) with an empty temporary home: handshake accepted and the account
method returned the expected sign-in refusal. Successful/partial replies,
notifications, error redaction and output bounds are covered by the core tests.
The signed-in desktop/phone read remains tagged for live verification. The
account-wide `codex` bucket's camelCase windows are normalized to the shared
usage-panel format with UTC reset dates; unknown buckets never substitute.


Chat's queue (`mobile-web/src/terminal/queuePull.ts`, `queue_hint` in
`pty_bridge.rs`, `agentQueueWrites`): mid-turn, Tab still lists a prompt under
`• Queued follow-up inputs` with `… edit last queued message`, that key still
takes one back at a time, Esc still drops the list into the box, Tab on an idle
box still leaves the words, Enter on an empty box still does nothing. OpenCode:
a chat's mid-turn prompt goes in with Ctrl+X Enter (`agentQueueWrites`);
the mini footer still reads `· ctrl+x q N pending`, the full TUI's box
`N queued · <prompt>`, the panel's rows (the full TUI's `Search queued
prompts`, `1 of 2` at the right) and ctrl+d still work, a stop (two Escs, in
separate calls) still leaves the queue, and the panel's Enter still sends it
(`scripts/verify-cli/opencode/queue.py <label> <bin> <port> full|mini`).

API keys: `services/agent_api_keys.rs` selects a launch-only custom Codex
provider with `env_key=OPENAI_API_KEY`, `wire_api="responses"`,
`requires_openai_auth=false`, `supports_websockets=false` and a loopback base
URL. The proxy forwards `/v1/responses` and `/v1/responses/compact` to
`api.openai.com`, never a raw key to Codex. Verify against a fake upstream:
`C2_PROBE_CODEX=<executable> cargo test -p tabtivity --no-default-features --lib codex_cli_talks_to_the_proxy -- --ignored`.
Verified 2026-10-22 against Codex 0.163.0 with a fake loopback Responses
endpoint: the temporary provider authenticates with the supplied token and
displays the streamed answer, including with an existing saved API login
(the saved file is unchanged); `exec resume` switches an existing conversation
from the built-in OpenAI provider to the proxy token. The in-app interactive
tab and resume/fork remain tagged for live verification.

**Where** `services/agent_session.rs` (`resolve_codex_session`,
`register_codex_hook`, `codex_hook_state`), `services/codex_bind.rs`,
`src/lib/agents/codexHooks.ts`, `commands/ollama.rs` (`non_thinking_args`,
`write_local_catalog`), `mobile-web/src/terminal/agentModes.ts`,
`src/lib/agents/prompt/prompt.ts` + `src/stores/activity.ts` (the decision lamp).

- Mobile send hint (2026-10-01): the Codex [hooks
  docs](https://learn.chatgpt.com/docs/hooks) say plain SessionStart stdout
  "is added as extra developer context", so the hook prints the same
  `tabtivity-send <file>` line as for Claude (1.1) and the project scaffold's
  `AGENTS.md` no longer carries it. Never verified live.

**Assumes**

- **Turn hooks, 0.169.0 (2026-11-16; 0.170.0 the same, 2026-11-18; offline: `scripts/verify-cli/codex/turn_hooks.py`)**:
  `PermissionRequest` fires as the approval dialog opens (`tool_name: Bash`,
  `tool_input.command`); accepted → `PostToolUse`, `Stop`; declined (Esc) →
  no hook. Registered (`CODEX_HOOK_EVENTS`), trust label
  `permission_request`, hash reproduced against one 0.169.0 wrote. A new
  event in a home that trusted the others brings Codex's "Hooks need review
  — 1 hook is new or changed" screen at the next start; skipped, the new hook
  stays inert and the old ones run. Also fire, unused: `PreToolUse`,
  `SubagentStart`/`SubagentStop` (`agent_id`, `agent_type`; a subagent's
  `UserPromptSubmit` carries the parent's `session_id` plus `agent_id`),
  `PreCompact`/`PostCompact` (`trigger`). A turn against a closed port shows
  "Reconnecting… waiting for network" and fired no `Stop` within 20 s.
  `approval_policy = "untrusted"` is refused at config load since 0.169.0.
  With `approvals_reviewer = "auto_review"` `PermissionRequest` fires before
  the reviewer agent answers (one `guardian_review` thread per session; in
  the fence nearly every command asks to escalate): the hook writes nothing
  then (2026-11-17, live rollouts).
  0.177.4 (2026-12-15): "Approve for me" picked at the session's start or in
  `/permissions` stays out of `config.toml`; the rollout's `turn_context` and
  `thread_settings_applied` rows carry `"approvals_reviewer":"auto_review"`,
  and the hook reads their last one before the config.
- **Async question, 0.169.0 (2026-11-17; 0.170.0 the same, 2026-11-18; offline: `codex/async_question.py`)**:
  the GPT-6 family is offered `request_user_input_async` (`questions[]` of
  `title` + string `options`); the call returns `{"accepted":true}` at once
  (`PostToolUse`, `tool_use_id`) and the turn works on. Screen: `• Queued
  follow-up inputs / ? 1 question / shift+← to answer`; shift+← opens a picker
  under that heading (question, `› 1.` rows, `N. Other`, `enter submit ^] skip
  shift+→ main prompt`). The reply is a user message
  `<send_user_message_question_reply>[{answer, question, questionItemId:
  "[\"request_user_input_async\",\"<call>\",<i>]"}]</…>` and fires
  `UserPromptSubmit` with it as the prompt; a skip records nothing; the turn's
  end drops a waiting one. Read by the hook's `.ask` record, `agent_transcript`
  and the phone's `useAsyncAsk`. Choices taller than the area (0.171.0 and
  0.172.0 alike, 2026-11-24, `async_question.py … long`): the picker scrolls
  with the highlight (PageUp/PageDown page it), drops the queue's heading and
  ends `enter submit ^] skip option N/M shift+→ main prompt` (wrapped on a
  narrow pane); rows are read by their printed number (`readQueuedPicker`).
- **0.180.0 (2026-12-24, Linux), outside Tabtivity, beside 0.179.0** (npm
  `@openai/codex@0.180.0-linux-x64`, sha512 matching the registry's; same files as
  0.179.0's). Release notes read. `flags.sh`: `exec`/`review` gained `--effort`,
  `--verbosity`, `--reasoning-summary`, `--service-tier`, `--web-search`,
  `--approvals-reviewer`, memory switches; `app-server --forced-login-method`;
  `resume` no longer lists `--worktree`. Run on both, offline, stub or local
  model, identical: `config_keys.py`, `tools_offered.py` (Tabby's pin holds),
  `writer_lock.py`, `turn_hooks.py` (same events and keys), `title.py`,
  `async_question.py`, `queue.py`, `rollout_fd.py`, `headless.py` (six hook events,
  19 records; its hook dumper now runs `sys.executable`, Linux has no `python`),
  `launch_warnings.py` (the same three keys warn), `codex debug models`
  (byte-identical), `C2_PROBE_CODEX` probes. `rewind.py` passes on 0.180.0 at 120,
  60 and 42 columns and its 60-column screens equal `codexRewind179.json`'s.
  `screens.sh`: the same rows and titles. **Changed: model names.** The TUI prints
  `GPT-6.3 Astra` (footer, `/model` rows, the effort step's title) where 0.179.0
  printed `GPT-6.3-Astra`; the catalog keeps the hyphen. The footer reader takes
  two words and `modelRows.ts` matches on words
  (`StatusLineCodex`/`MobileModelRows` tests). **Changed: the default reviewer**
  (`default_reviewer.py`): with no `approvals_reviewer`, the built-in `openai`
  provider in a workspace-write session records and shows `auto_review` ("Approve
  for me"), 0.179.0 `user`. The hook reads the rollout's value, so the lamp stays
  right; the Manage CLIs switch now writes `user` when turned off, and a home that
  names no reviewer gets `user` (`agent_global.rs`,
  `the_codex_auto_review_switch_edits_one_key_and_reaches_every_home`,
  `codex_asks_the_user_in_a_home_where_nobody_chose_a_reviewer`).
  **Windows sandbox** (2027-01-01, real binary on Windows 11 build 26300):
  `features.prefer_mxc = true` selects `mxc` over `windows.sandbox` `elevated`,
  `unelevated` and unset (`.sandbox/sandbox.<date>.log`, "Windows sandbox
  selection"); MXC ran in a fresh home with no setup, wrote in the workspace, and
  was refused a write beside it and the network. The flag is "under development":
  re-check its name, and that `.sandbox/setup_marker.json` still marks a finished
  elevated setup (`default_codex_windows_sandbox`). Not exercised: the fallback
  on a Windows without MXC.
  Also new, unread: a per-launch log under `$CODEX_HOME/log/tui/`. Not exercised:
  a signed-in turn and its auto-review, the retry approval outside the sandbox,
  session switching during a turn, the signed-in model list and usage read, a
  live tab.
- **0.179.0 (2026-12-20, Linux), outside Tabtivity, beside 0.178.0** (npm
  `@openai/codex@0.179.0-linux-x64`, same layout as the release asset; no
  `codex-exec-server`, as before). Release notes read (retry outside the sandbox
  needs its own approval, `/model` slash row, `--approve-for-me` kept by the resume
  picker's Esc, initial git snapshot reused in the rollout header, `exec
  --subagents`, `app-server --log-dir`). Run on both, offline, stub model:
  `flags.sh` (only `exec --subagents/--no-subagents`, `app-server --log-dir`),
  `config_keys.py` (every key `ok`, the same `error` rows), `tools_offered.py`
  (Tabby's pin holds, same tool lists), `screens.sh` (trust, idle, both `/model`
  steps, Plan mode at 100 and 60 columns: same options, titles and rows; the
  idle screen draws a logo and the old build's update box is gone, so rows start
  elsewhere), `writer_lock.py`, `turn_hooks.py` (every phase: the same hook
  events and keys; `added` opens on "Hooks need review"), `title.py` (the
  `[ ! ]`/`[ . ]` pair), `async_question.py`, `queue.py` (all cases: the same
  rollout order), `rollout_fd.py`, `headless.py` (the same 19 rollout records),
  the rollout's 15 (type, payload type, keys) shapes (the `session_meta` keys
  too), `codex debug models` (byte-identical), `app-server generate-json-schema`
  (`approvalId` description, `workspaceAnnouncements`), `account/rateLimits/read`
  and `exec` signed out (the same refusals). Frame replay: 143 the same, the
  rest only row numbers (the old build's update box). **New: a startup
  warning.** The TUI now says once per launch `-c/--config is deprecated for
  <keys>. Save defaults in config.toml.` as an entry behind the footer's `⚠ N
  warnings · f2 to view` (`codex/launch_warnings.py`); probed keys that count: `model_reasoning_effort`,
  `web_search`, `approvals_reviewer`; none of `features.*`, `model_provider`,
  `oss_provider`, `developer_instructions`, `mcp_servers.*`, `tui.*`,
  `projects.*`, `model_providers.*`. Tabtivity passes the first two
  (`agent_defaults.rs`, `local_drivers.rs`, Tabby's pin in `assistant.rs`):
  those tabs carry a warning count; the readers take `⚠ 2 warnings`
  (`StatusLineCodex.test.ts`). Ticketed in `todo/group-s-agents.md`. Not
  exercised: a retry outside the sandbox (the fence here has no user
  namespaces), the signed-in model list and usage read, a live tab.
- **0.179.0 (2026-12-18, Windows), outside Tabtivity, beside 0.178.0** (npm
  `@openai/codex@<v>-win32-x64`; no tmux there, so no screen was drawn; the Linux round above
  bumped the four `VERIFIED` rows). Release notes read: sidebars hide with `Ctrl+X o`, Vim
  motions in transcript select mode, grouped transcript entries expand per command, `/model`
  in the slash menu shows the selected model, a command retried outside the sandbox needs
  its own approval (app-server: the retry keeps the `itemId` and gets an `approvalId`),
  Cloud tasks pinned in the agents overview, `--subagents`/`--no-subagents` on `exec`.
  Run on both, identical: `--help` of the top level and ten subcommands (new: `exec
  --subagents/--no-subagents`, `app-server --log-dir`), `config_keys.py` (every key `ok`,
  the two unknown `rejected`, the same `error` rows), `tools_offered.py` (Tabby's pin holds:
  `pinned` offers `web_search` and `message_user`/`request_user_input`, `tabby` nothing,
  `tabby-nonlite` `web_search` and `tool_search`), `app-server generate-json-schema` (only
  `WorkspaceAnnouncement` and `ConfigRequirements.workspaceAnnouncements` added, an
  `approvalId` description), `codex debug models` (byte-identical), `account/rateLimits/read`
  signed out (the same `-32600` refusal), `exec` signed out (the same `Not logged in` line),
  and `codex/headless.py` (`codex exec` with a tool call: `SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `Stop`, `SessionEnd` with the same keys, 18 rollout records of the same
  shapes). Not exercised: every TUI surface (mode lines and Shift+Tab, title and approval
  rows including the new retry approval, the `/model` sheet and its slash-menu row, the
  writer lock, the queue, `turn_hooks.py`), the API-key proxy probe
  (`codex_cli_talks_to_the_proxy`), the signed-in model list and usage read, a live tab.
  Re-run 2026-12-19 on the same host: all of the above again identical, and
  `C2_PROBE_CODEX=<0.179.0> cargo test -p tabtivity --lib codex_parses_the_local_catalog
  -- --ignored` passes.
- **0.178.0 (2026-12-16), outside Tabtivity, beside 0.177.4** (npm
  `@openai/codex@<v>-linux-x64`, the `vendor/x86_64-unknown-linux-musl/bin/codex`
  inside; npm's tarball is the same layout as the release asset); release notes
  of 0.178.0 read (its changelog runs from 0.177.0). Headline: GPT-6.3 Astra the
  default for eligible new chats (`Try in this thread`), `/goal` and a
  `/persistent` toggle (Tab steers a persistent turn), `/status` spend limits,
  `exec resume`/`fork` keep the saved model, permissions and workspace roots kept
  per thread on switch/resume/fork, a retry/exit choice after a TUI reconnect
  fails. Run on both, offline, stub model, beside each other: `--help` of the
  top level and the eight subcommands the app uses (byte-identical),
  `config_keys.py` (every key `ok`, the two unknown `rejected`, the same
  `error` rows), `app-server generate-json-schema` (only additions: thread-turn
  metadata, browser/automation types; every rate-limit/account/initialize
  definition identical), `codex debug models` (15 models, the catalog
  field-for-field identical), `account/rateLimits/read` signed out (the same
  `-32600` refusal), `exec` signed out (still `Error: Not logged in…` on stderr,
  exit 1 in 0.7 s; the line before it now reads `Reading additional input from
  stdin. Close stdin to start the turn.`), `screens.sh` (trust, idle, `/model`,
  the effort sheet with its `Persistent` and `More reasoning…` rows, Plan mode at
  100 and 60 columns: identical but the old build's "Update available" box),
  `writer_lock.py`, `turn_hooks.py` (every phase: the same hook events and keys;
  `added` opens on "Hooks need review"), `title.py` (the `[ ! ]`/`[ . ]` pair),
  `queue.py` (all eight cases: the same rollout order), `rollout_fd.py`, and the
  rollout record shapes (13 (type, payload type) pairs, the same keys). The
  async question's `async_question.py` run once ended early on 0.178.0 (the
  third phase and a `clock.sleep` result missing, a probe race under load 21);
  rerun alone on both, the same events. Frame replay: 138 the same, 11 differ in
  an elapsed timer, the hooks-review frame the old run lacks, and the picker/
  dialog start rows the old build's update box shifts (options and titles equal).
  Both `C2_PROBE_CODEX` probes (`codex_parses_the_local_catalog`,
  `codex_cli_talks_to_the_proxy`) and `cargo test codex` pass. **Tabby's tool
  pin** holds: `pinned` offers `web_search` and `message_user`/`request_user_input`
  only, `tabby` (the replica of a `use_responses_lite` entry) nothing, and
  `tabby-nonlite` (new in `tools_offered.py`, the `gpt-5.5` entry) `web_search`
  and `tool_search`, no `exec`/`collaboration.*`/goals/`list_agent_models` — all
  identical to 0.177.4, `features.multi_agent=false` still accepted. A launch
  with the app's own config no longer lists the `goals` namespace in its plain
  tools (0.177.4 did); the pin turns it off either way. Not exercised: the
  signed-in model list and usage read, the retry/exit choice after a reconnect
  failure (the probe waits 20 s; the screen was still `Reconnecting… waiting for
  network`), `/persistent`/`/goal` and Tab-steer of a persistent turn (needs an
  eligible model), `/status` spend, Cloud, a live tab.
- **0.177.4 (2026-12-14, Windows), outside Tabtivity, beside 0.177.3** (npm
  `@openai/codex@<v>-win32-x64`) — the release notes are empty; the source diff
  between the tags is two commits, `Stop inheriting the source turn's access
  program for composer predictions` (core client/session code, a removed
  cyber-access continuation) and the version bump: no TUI, rollout, resume, hook,
  config or catalog code. Run on both, identical: `--help` of the top level and
  the eight subcommands the app uses, `config_keys.py` (every key `ok`, the two
  unknown ones `rejected`, the `model_catalog_json` path `error` on both),
  `tools_offered.py` (`pinned`: `web_search`, `message_user` and its
  `request_user_input`; `tabby` none; `plain` unchanged), `app-server
  generate-json-schema` (byte-identical tree). By source diff only, no screen
  drawn (no tmux on Windows): mode lines, title and approval rows, the `/model`
  sheet, the writer lock, hook events. Not exercised: the signed-in model list
  and usage read, the `C2_PROBE_CODEX` probes, a live tab. `tools_offered.py`
  now writes the work folder's trust table key as a TOML literal string, which
  a Windows path with backslashes needs.
- **0.177.3 (2026-12-12, Windows), outside Tabtivity, beside 0.177.1** (npm
  `@openai/codex@<v>-win32-x64`; 0.177.2 is a tag that was never released) —
  the source diff between the tags is the model catalog, its test snapshots, a CI
  step and the changelog: no TUI, rollout, resume, hook or config code. The
  catalog gains `gpt-6.3-astra` (first row and default, effort `low`), whose
  efforts end in a new `persistent`: added to Codex's default-effort choices
  (`agent_defaults::capabilities`). `/model` has one row more, same layout. Run
  on both, stub model, identical: `--help` of the six subcommands the app uses,
  `config_keys.py`, `tools_offered.py` (Tabby's pin holds), `codex exec`'s hook
  events and rollout sequence, `app-server generate-json-schema`. By source diff
  only, no screen drawn (no tmux there): mode lines, title and approval rows,
  the `/model` sheet, the writer lock. Not exercised: the signed-in model list
  and `account/rateLimits/read`, the `C2_PROBE_CODEX` probes, a live tab.
  Windows hook trust, both versions: a `hooks.state` key fires only in the
  native spelling the app writes (`'C:\…\config.toml:stop:0:0'`); with forward
  slashes, as `turn_hooks.py` would build it there, the hook is silently skipped.
- **0.177.1 (2026-12-11), outside Tabtivity, beside 0.175.0** — the
  `codex-package-x86_64-unknown-linux-musl.tar.gz` release asset; release notes
  of 0.176.0, 0.177.0 and 0.177.1 (an empty changelog: a rebuild of 0.177.0)
  read. `--help` of every subcommand diffed: only `exec --output-schema` gained
  "Not supported with review". `app-server generate-json-schema` diffed: no
  method added or removed; new `Turn.clientTurnId`, thread-turn metadata types,
  `PlanType` `finserv`/`hc_consumption`/`law` (the usage read keeps no plan
  type). `config_keys.py` (now also the Tabby `features.*` pin keys, the
  API-key provider as one set, `approvals_reviewer`, `tui.status_line`,
  `projects.<p>.trust_level`): every key `ok` on both, the two unknown ones
  `rejected` on both. `screens.sh`, `writer_lock.py` (lock screen; resume after
  SIGKILL opens), `turn_hooks.py` (every phase: the same hook events and keys;
  `added` opens on "Hooks need review"), `title.py` (`[ ! ]`/`[ . ] Action
  Required` at the dialog), `async_question.py` (`request_user_input_async`
  still the call; the PreToolUse/PostToolUse pair, `UserPromptSubmit` reply),
  `queue.py` (every case's rollout order), `rollout_fd.py` and the rollout's
  record shapes incl. `token_count`: as on 0.175.0. Frame replay: 140 the
  same, the rest a work path, an elapsed timer, the hooks-review frame the old
  run lacks, and a stale frame of a probe that lost a start race. The two
  `C2_PROBE_CODEX` probes and `account/rateLimits/read` (signed out) pass.
  First start of `writer_lock.py` once lost its typed prompt (no rollout in
  90 s) and a `title.py` run once found its stub dead (empty log): both passed
  on a rerun, a race of the probe, not of 0.177.1. Approval requests now go
  to the user by default (`approvals_reviewer` manual again; 0.175.0 had made
  auto-review the default for eligible sessions): the Manage CLIs switch's
  "off" removes its own key only, so it is now true to its help text.
  **Tabby's tool pin** (`tools_offered.py`, new): the `features.*` pin
  holds (no `exec_command`, `view_image`, goals or apps); 0.177.1 offers
  `list_agent_models` (read-only subagent model lookup) in addition, and
  `message_user`/`request_user_input` moved into a deferred `message_user`
  namespace. Both versions, with Tabby's catalog shape, still offer the
  `collaboration.*` sub-agent tools and the code-mode `exec`/`wait` pair, which
  the pin does not name. **Fixed after the round:** none of that is a
  `features.*` key on a catalog entry that says so itself: the replica's
  `tool_mode: code_mode_only` made `exec`/`wait`, and `multi_agent_version` /
  `multi_agent_reasoning_effort` made `collaboration.*` (and 0.177.1's
  `list_agent_models`). `clean_codex_entry` no longer copies those three fields,
  and the pin adds `features.multi_agent=false` (accepted on 0.169.0 to 0.177.4;
  older Codex ignores it). Probed with `tools_offered.py`: `pinned` offers `web_search` and
  `request_user_input`/`message_user` only (no `multi_agent_v1.*`), `tabby` on
  0.175.0 `request_user_input` alone and on 0.177.1 nothing (the stub's
  `use_responses_lite` entry hides `web_search`; with the help MCP configured
  the MCP resource tools join, and a non-lite entry keeps `web_search`). `features.model_catalog_lookup` is NOT usable: 0.175.0 and 0.177.1
  reject it as an unknown `-c` key and exit.
  Not exercised: the signed-in model picker and usage read, `config_tools`
  (off by default), `/plugins` (Cloud), a restore of a saved chat in a
  "compatible terminal" (0.176.0; the raw pty start prints `OSC 7501
  state=blocked|clear|idle` as 0.175.0, no new sequence), Vim counts.
  **Signed-out warm-up** (2026-12-12, scratch `HOME`, no login, no model turn;
  `codex exec --skip-git-repo-check Test </dev/null`): 0.177.1 prints
  ``Error: Not logged in. Run `codex login` or set CODEX_API_KEY.`` on stderr and
  exits 1 after about 0.3 s (1.4 s with the scratch-home noise first); 0.175.0
  retried the Responses socket for 15 s and ended exit 1 on a 401 with no such
  line. Read by `services::warmup_watch` (a failed exit within 3 s whose stderr
  holds an `Error…not logged in` line): the scheduled warm-up answers
  `signed_out` and the agent's row says Not signed in; 0.175.0's late 401 is
  not matched and stays "started". Unverified: a signed-in Codex that exits
  within 3 s for another reason (never matched), and the same line through the
  probe fence's bubblewrap (the fence passes stderr through, not run live).
- **0.175.0 (2026-12-09), outside Tabtivity, beside 0.174.0** — the same
  release asset; release notes read (no 0.174.x between). `--help` of the top
  level, `exec`, `resume`, `fork`, `mcp`, `login`, `queue`, `app-server` and
  `review` diffed: **`codex cloud` and `codex apply` are gone** (`unrecognized
  subcommand`), and `-c/--config` reads "Deprecated. Override a legacy
  configuration key" — an **unknown key now exits** (`unknown configuration
  field \`x\` for -c/--config`, also `features.<unknown>` and
  `model_providers.*.<unknown>`) where 0.174.0 ignored it. Every key
  Tabtivity passes is still accepted (checked on both binaries with `features
  list`: `features.daemon_auto_start`, `oss_provider`, `model_provider`,
  `model_catalog_json`, `model_reasoning_effort`, `web_search`,
  `developer_instructions`, `mcp_servers.<n>.url`, `mcp_servers={}`,
  `projects.<p>.trust_level`, `tui.status_line`, `approvals_reviewer`,
  `hooks.state.…`), the TUI shows no new warning (`⚠ 1 warning` as before) and
  both real-binary probes pass. Fixed: the Codex cloud entry launched `codex
  cloud` (`cloudSessions.ts`, `headless.rs` `CLOUD_LAUNCHES`); it is now `codex
  --cloud` (0.174.0 and later; 0.173.0 rejects the flag, 0.174.0 still has
  both): signed out, both print "Sign in with ChatGPT and reopen Codex to use
  Cloud." and exit 1. Top-level `--approve-for-me` now applies to the first
  conversation only (Tabtivity passes neither it nor `--cloud`'s `--env`).
  `screens.sh`, `writer_lock.py`, `turn_hooks.py` (every phase: the same hook
  events and keys, "Hooks need review" at the start of `added`), `title.py`
  (the `[ ! ]`/`[ . ] Action Required` pair at the dialog), `async_question.py`,
  `queue.py` and `rollout_fd.py` read as on 0.174.0; frame replay: 141 the
  same, 8 differ in a work path, an elapsed timer or one extra capture of the
  hooks-review frame in 0.174.0's run. The startup `OSC 7501 ;
  state=blocked:app=codex:kind=permission:id=startup/trust` is unchanged (raw
  pty capture; still dropped by tmux; offered to the user, not read). Changelog
  items near what Tabtivity reads, not exercised: automatic approval review is
  now the default for eligible signed-in OpenAI sessions (`PermissionRequest`
  still fires first, as noted above); `/status` shows custom-provider rate
  limits; `/diff` is worktree-wide; `tui.max_conversation_width`; custom status
  lines refresh on input; `apply_patch` runs patch hooks (more `PreToolUse`/
  `PostToolUse` events); a turn that goes to sleep omits its `turn_aborted`
  marker (the `clock.sleep` probe's rollouts were not diffed for it); plugin
  hooks via `plugin.json`.
- **0.174.0 (2026-12-04), outside Tabtivity, beside 0.173.0** — the
  `codex-package-x86_64-unknown-linux-musl.tar.gz` release asset; release
  notes read (no 0.173.x between). `--help` adds `--cloud` and `--env <ENV_ID>`
  (Tabtivity passes neither). `screens.sh`, `writer_lock.py` (lock screen, then
  released after SIGKILL), `turn_hooks.py` (every phase: the same hook events
  and keys; `added` still opens on "Hooks need review"), `title.py` (`[ ! ]`/`[ . ]
  Action Required` alternating at the dialog, as before), `async_question.py`,
  `queue.py` and `rollout_fd.py`: the same, timings and ids aside. Frame
  replay: 143 the same; the rest row shifts — an empty session's idle screen
  now draws a large braille logo above the box — and a path wrapped at another
  column; every question, picker and lamp reads the same. New: a pending
  startup dialog is announced as `OSC 7501 ; state=blocked:app=codex:kind=
  permission:id=startup/trust` (raw pty capture; tmux drops it). Nothing in
  Tabtivity reads it, xterm.js ignores it; a possible cleaner input for the
  decision lamp than title repaints (an approval dialog's sequence was not
  captured). Changelog items near what Tabtivity reads, not exercised:
  `/status` as a tabbed modal, model attribution in persisted token usage
  (no `token_count` in the probes' rollouts), `SessionEnd` skipped for child
  threads, the model picker following the thread's provider.
- **0.173.0 (2026-12-02), outside Tabtivity, beside 0.172.0** — the canonical
  `codex-package-x86_64-unknown-linux-musl.tar.gz` release asset
  (`codex-package.json` says 0.173.0) beside 0.172.0's, unpacked under
  `tmp/verify-cli/codex/bin-<v>/`; release notes read (no 0.172.x between).
  `--help` of the top level, `exec`, `resume`, `fork`, `mcp`, `login`, `queue`
  and `app-server` identical. `screens.sh`: trust, idle, both `/model` steps,
  Esc back and Shift+Tab's `Plan mode` at 100 and 60 columns identical to
  0.172.0 apart from the version string (the footer still reads `Plan mode · ⚠
  N warning · f2 to view`). `writer_lock.py`: the second writer gets the same
  lock screen, a resume after SIGKILL opens. `turn_hooks.py` (every phase): the
  same hook events and keys, "Hooks need review" at the start of `added`, the
  approval dialog's three rows unchanged. New `codex/title.py` polls the pane
  title through an approval: `[ ! ] Action Required | <thread> | <dir>` and
  `[ . ] Action Required | …` alternate with no text repainted, a braille frame
  while working, as on 0.172.0 (what `activity.ts` leans on). `async_question.py`
  and `queue.py` (all eight cases): the same events, picker and queue frames
  (differences are timers only); frame replay 112 frames the same, the rest
  old-only captures (`free`/`long` not rerun) or a clock. Both real-binary
  probes: `codex_parses_the_local_catalog` and `codex_cli_talks_to_the_proxy`
  pass. Changelog items near what Tabtivity reads, not exercised: custom
  status lines align left/centre/right (the default footer is unchanged; a
  customised one was not drawn); a single warning hides its
  navigation hint (not seen: the probe's one warning still shows `f2 to
  view`); required hooks can block on failure (`onFailure`, Tabtivity sets
  none); a pasted image path becomes a private copy; the task-mention picker
  matches displayed titles; running threads pick up refreshed Guardian
  policies; MCP connections are shared by default (Tabtivity's MCP lanes
  through a real model were not run). Hooks against a real model, an approval
  in a window and the phone were not exercised.
- **0.172.0 (2026-11-24), outside Tabtivity, beside 0.171.0** — both from the
  agent install's `releases/`; release notes read (no 0.171.x between).
  `--help` of the top level, `exec`, `resume`, `fork`, `mcp`, `login`,
  `queue` and `app-server` identical. `screens.sh`, `writer_lock.py` (lock
  screen, then released after SIGKILL), `turn_hooks.py` (every phase: the same
  hook events, keys and rollout events, the usage-limit line unchanged) and
  `async_question.py` (the same events) read as on 0.171.0; frame replay: 42
  frames the same, the rest a timer and the work path.
  `codex_parses_the_local_catalog` passes. Changelog items near what
  Tabtivity reads, not exercised: PageUp/PageDown through async-question
  choices taller than the answer area; queued child-agent replies kept across
  an interrupted parent turn; provider errors surfaced mid-stream and spend
  limits named by scope (not reached by the stub's 429); optional stdio MCP
  servers with cached tool lists start on first call by default; Tab completes
  slash-command arguments; custom status lines under `/experimental`;
  `codex exec resume` restores saved sandbox permissions and roots.
- **0.171.0 (2026-11-20), outside Tabtivity, beside 0.170.0** — both from the
  agent install's `releases/`; release notes read (no 0.170.x between).
  `--help` identical except `exec`'s new `--remote <ADDR>` and
  `--remote-auth-token-env` (Tabtivity passes neither). `screens.sh`: trust,
  idle, both `/model` steps, Esc back and Shift+Tab's `Plan mode` at 100 and
  60 columns read the same; the catalog rows are unchanged (GPT-6.2-Sol and
  -Astra already led on 0.170.0), and the TUI workspace now on by default
  draws nothing new on these screens (`← for agents` in the footer was there
  on 0.170.0). `writer_lock.py`: the same lock screen and release.
  `turn_hooks.py`: the same events and keys in every phase, the approval
  dialog and its lamp read the same; `added` showed "Hooks need review" at
  start this time and ran the trusted hooks, the new one inert (0.170.0's
  capture was the run under load). `async_question.py` asks, opens, answers,
  skips and drops as on 0.170.0; its frames read the same.
  `codex_parses_the_local_catalog` passes. Changelog items near what
  Tabtivity reads, not exercised: drafts, queued follow-ups and interrupted
  input stay with their thread across a switch or resume; late completion
  events no longer cancel a newer turn's approval; scrolling no longer
  inserts stray characters; `/rc` and `/remote`; MCP status lines under
  `/statusline`. Hooks against a real model, an approval in a window and the
  phone were not exercised.
- **0.170.0 (2026-11-18), outside Tabtivity, beside 0.169.0** — both from the
  agent install's `releases/`; release notes read (no 0.169.x between).
  `--help` of the top level, `exec`, `resume`, `fork`, `mcp`, `login` and
  `queue` is identical. `screens.sh`: options, current row and titles read the
  same; the bundled catalog now leads with GPT-6.2-Sol (the new default) and
  GPT-6.2-Astra, which the sheet passes on as drawn. `writer_lock.py`: the same
  lock screen and release. `turn_hooks.py` (both versions, offline): the same
  events and keys in every phase, `codex_hook_hash`'s trust still accepted; one
  `added` run under load drew "Hooks need review" after the probe's wait, so
  its prompt landed in the review screen; rerun alone, both versions show it at
  start and run the trusted hooks. `async_question.py` asks, opens and answers
  as on 0.169.0. `codex_parses_the_local_catalog` and
  `codex_cli_talks_to_the_proxy` pass; the usage handshake is accepted and
  `account/rateLimits/read` refuses an empty home as before. Changelog items
  near what Tabtivity reads, not exercised: service tier names in the model
  status line are lowercase; multiline status lines kept in unfocused panes.
  Hooks against a real model, an approval in a window and the phone were not
  exercised.
- **0.169.0 (2026-11-13), outside Tabtivity, beside 0.167.2** — same setup as
  0.167.1 below; release notes of 0.168.0 and 0.169.0 read. `--help` of the top
  level, `resume`, `fork`, `mcp`, `login` and `queue` is identical; `exec` adds
  `--trust`. 0.169.0's `exec` keeps project config and MCP off in an untrusted
  folder; the warm-up's `exec --skip-git-repo-check` passes no `--trust` and
  still answers there (`codex_cli_talks_to_the_proxy`, a temp folder). Both
  real-binary probes pass. `screens.sh`: options, current row and titles read
  the same. The footer moved Shift+Tab's `Plan mode (shift+tab to cycle)` from
  its own row onto the `← for agents · ? for shortcuts` row, before `⚠ N
  warning`; `sessionStatus` still reads `plan` at 100 and 60 columns.
  `writer_lock.py`: the same lock screen and release (upstream reworked the lock
  coordination, #59969). The rollout's first line is still `session_meta`, with
  one new key, `account_scoped` (unread). Hooks, a real model turn, an approval
  and the window were not exercised.
- **0.167.2 (2026-11-12), outside Tabtivity, beside 0.167.1** — same setup as
  0.167.1 below. Upstream's three commits are core only: incremental tool
  declarations on by default for GCP Vertex (new `[features]` key
  `incremental_tools_legacy_gcp`, which Tabtivity never sets). `--help` of the
  top level, `exec`, `resume`, `fork`, `mcp`, `login` and `queue` is identical.
  Both real-binary probes pass on both versions. `tui.py` walked the trust
  question, idle, both `/model` steps and Shift+Tab's `Plan mode` at 100 and 60
  columns. The text is the same except 0.167.1's "Update available" box, which
  shifts the picker five rows and hides the welcome logo. Replayed, options,
  current row and title read the same. `writer_lock.py`: same lock screen and
  release on both. Hooks, a real model turn, an approval and the window were
  not exercised.
- **0.167.1 (2026-11-11), outside Tabtivity, beside 0.167.0** — both from the
  agent install's `releases/` folder, private `CODEX_HOME`, a work folder that is
  its own git root, `--no-daemon` and the local Ollama provider. Upstream's
  three commits only add opt-in incremental tools for Responses and limit the
  legacy ones to Bedrock (core, no TUI or rollout file). `--help` of the top level,
  `exec`, `resume`, `fork`, `mcp`, `login` and `queue` is identical. Both
  real-binary probes pass (local catalog, API-key proxy). `tui.py` captured the
  folder trust question, idle, both `/model` steps and Shift+Tab's `Plan mode`
  at 100 and 60 columns. Replayed, they read the same: the picker
  rows sit five lines lower on 0.167.0 only because it now draws an "Update
  available! 0.167.0 -> 0.167.1" box on top. The writer lock was probed on both
  with `scripts/verify-cli/codex/writer_lock.py`: a second `codex resume <id>`
  gets a lock screen, `🔒 This conversation is open in another app … r retry
  f fork` (no longer the words `active writer`; nothing in Tabtivity reads them),
  and after the first writer is SIGKILLed a third resume opens with the
  history. No approval for a model's tool call was captured (the stub speaks
  chat completions, not Responses). Hooks, a real model turn and the window
  were not exercised.
- **0.167.0 (2026-11-06), CLI checks outside Tabtivity** — installed Linux
  standalone binary, isolated `CODEX_HOME`, private 100-column tmux, `--no-daemon`
  and local Ollama provider. Launch/resume/exec flags remain available. Both
  real-binary probes pass: local model catalogs (thinking/non-thinking/unknown)
  and the API-key proxy against a fake loopback Responses provider, without a
  login. Captured both `/model` steps and Shift+Tab's `Plan mode` line; replayed
  through the production mobile parsers in `Codex167Contract.test.ts` (including
  the fifth “More reasoning…” row). Existing decision and mobile-picker corpus:
  86 tests pass. Concurrent resume with the same provider refuses an active
  writer; SIGKILL of the scratch TUI allows a new writer to resume that id.
  Config schema top-level keys are unchanged. Decision-lamp verification is
  source review plus the parser corpus: `approval_overlay.rs` differs from
  0.166.0 only by a `current_patch_approval` accessor; choice rendering is
  unchanged. No live approval/title capture, hook payload/hash verification,
  authenticated warm-up, installer update, or desktop/phone click-through was
  performed. Local inference is not verified: the scratch resume acquired its
  writer but Ollama rejected an `additional_tools` input item; the resumed
  exec also defaulted back to `gpt-6.1-sol` instead of the original local
  model. This is recorded as a provider-path limitation, not a successful
  local-model turn.
- **0.166.0 (2026-10-30), live but outside Tabtivity** — npm's linux-x64 build
  and the canonical `codex-package` (checked against `codex-package_SHA256SUMS`),
  each run in a private tmux with its own `CODEX_HOME` and a local Ollama model,
  inside a fenced agent tab, `--no-daemon`; the installed 0.164.0 run beside it
  on the same prompts as the baseline. 0.165.0 was read from its release notes
  and never run. `--version` prints `codex-cli 0.166.0`; `resume [SESSION_ID]`,
  `exec --skip-git-repo-check`, `--no-daemon`, `--oss`, `-m`, `-c`,
  `--dangerously-bypass-hook-trust` stand and `--help` is unchanged. Only
  `queue` (`--resume` added, its model and sandbox flags gone; Tabtivity does
  not call it) and `doctor` (`--network-only`) moved. `config-schema.json` lost
  no key, `state_5.sqlite` is still the live store, and `ModelInfo`'s required
  fields are as on 0.164.0. Replayed through the real parsers at 100 columns,
  0.164.0 and 0.166.0 get the same verdicts: the folder question, the "Hooks
  need review" menu, the hooks page, both `/model` steps (footer `enter default
  · s session · esc back`), the mode line, the approval menu (same three
  labels), an idle screen. While blocked it wrote only `[ ! ]`/`[ . ] Action
  Required | <dir>` titles. Hook payloads unchanged; `SessionStart` fires at the
  first prompt of a start or resume, its stdout landed as developer context, and
  `SessionEnd` still says `other`. All five trust hashes reproduced with
  `codex_hook_hash`'s formula. Rollout as on 0.164.0, plus `event_msg`
  `item_completed` and `thread_settings_applied` and a `cache_write_input_tokens`
  count, none of which Tabtivity reads. Writer lock: a second `exec resume`
  exits 1 with "already has an active writer"; after the TUI is SIGKILLed the
  same resume succeeds and the lock file is gone. No `--managed-daemon` was
  left behind. `ollama launch codex` (Ollama 0.40.13) and a resumed `--oss` TUI
  both completed a turn. An interrupted turn fires no `Stop`, as on 0.164.0.
  **`bin/codex-exec-server` is new** in the canonical package (`execServer` in
  `codex-package.json`; npm's package has none) and `install.sh` requires it
  when that key is set. The fence binds the whole install root, so it is
  visible in a tab; a turn with a shell call ran from that layout. `install.sh`
  itself was diffed, not run: update through Manage CLIs is unproven.
  **`codex exec --oss` is broken upstream** — `turn/start` fails with
  `modelProviderMismatch` ("your current provider is openai") where 0.164.0
  works; `-c model_provider="ollama"` gets past it. Tabtivity runs `exec` only
  for the warm-up, on the default provider, so it is unaffected; a warm-up
  against a real login was not run, only `exec` on that override.
  **Safety rewrites were read from source, not seen**: they need OpenAI's
  moderation metadata. The prompt is a normal selection view ("Here are a few
  ways I can help:") and picking a row forks the thread, the path `/fork` takes.
  `/fork` in a git repo first asks "Where should the forked conversation run?",
  which reads as a select. Inside the fence a shell call still fails on Codex's
  own bubblewrap, on 0.164.0 too (see `agent_authority.md`). Two Tabtivity bugs
  found this way, both older than 0.166.0 and fixed: `local_catalog_json` wrote
  reasoning levels with no `description`, which Codex requires, so any catalog
  listing levels stopped Codex at config load (a thinking or unknown model when
  `ollama launch` is unavailable); and a fork's `SessionStart` has source
  `fork`, which the registered matcher leaves out, so the tab's record stayed on
  the parent — a restart resumed the wrong thread and the fork's turn marks were
  dropped. Widening the matcher would change every home's trust hash, so the
  hook reads `forked_from_id` and `thread_source` off the rollout's first line
  instead. Fixed against captured payloads and that real rollout; the PowerShell
  twin has never run.
- **0.164.0 (2026-10-23), live but outside Tabtivity** — the standalone
  install's musl build (`codex-code-mode-host` still beside `codex`) run in a
  private tmux with its own `CODEX_HOME` and a local Ollama model, inside a
  fenced agent tab, `--no-daemon`. `--version` prints `codex-cli 0.164.0`;
  `resume [SESSION_ID]` (help now points at `--last` for the most recent),
  `exec --skip-git-repo-check`, `--no-daemon`, `--oss`, `-m`, `-c`,
  `--dangerously-bypass-hook-trust` stand. New subcommands `queue`,
  `archive`/`unarchive`/`delete`, `migrate-rollouts` (legacy sessions →
  paginated thread history, only with `--apply`) and `doctor`; new sessions
  still write `sessions/<Y>/<M>/<D>/rollout-*.jsonl` with `session_meta`
  first (`session_id`, `cwd`), `turn_context.model`, user prompts as
  `response_item` user messages and `event_msg` `token_count` totals. Fed to
  the parsers as captured (100 columns): the approval menu (same three labels,
  `›` on row 1, `Environment: local` / `Reason: …` over the `$ <command>`
  title `readSelectPrompt` takes; `looksLikeDecisionPrompt` true), the
  title frames `[ ! ]`/`[ . ] Action Required | <dir>`, both `/model` steps
  (unchanged; reasoning footer `enter default · s session · esc back`) and
  the mode line (tmux's backtab and CSI-u Shift+Tab toggle the silent default
  and `Plan mode`, read as `working` / `plan`). The "Hooks need review" menu
  and the hooks page (`t trust all · enter review · esc close`, then `enter
  details · esc close`) are as on 0.163.0. Hook payloads unchanged (Stop
  with `stop_hook_active` and `last_assistant_message`; SessionEnd `reason`
  `other` at an `exec` exit). Writer lock: a second `exec resume` exits 1 with
  "already has an active writer"; after the TUI is SIGKILLed the same resume
  succeeds and the lock file is gone. **Trust hash:** read off the codex-rs
  source (`hooks::engine::discovery::hook_hash`, `config::version_for_toml`)
  and reproduced byte for byte against the hashes 0.164.0 wrote:
  `sha256:` + hex SHA-256 of the compact, key-sorted JSON
  `{"event_name":<snake_case event>,"hooks":[{"async":false,"command":…,
  "timeout":<normalized>,"type":"command"}],"matcher":…}` — `matcher` only
  for events that keep one (not `Stop`/`UserPromptSubmit`), the timeout
  defaulted to 600 (`SessionEnd` 1, clamped to 1–3). The config path is only
  in the state key, never in the hash, so the hash of one home's hook is the
  hash of the same hook in every home. Manage CLIs' **Trust in every agent
  home** (`trust_codex_hooks`) writes it into each scope's config; until then
  `/hooks` in one tab trusted only that tab's home and the notice stayed.
- **0.163.0 (2026-10-16), live but outside Tabtivity** — the GitHub
  release's musl build plus its `codex-code-mode-host`, run in a private tmux
  with its own `CODEX_HOME` and a local Ollama model, inside a fenced agent
  tab, `--no-daemon`. `--version` prints `codex-cli 0.163.0`;
  `resume [SESSION_ID]`, `exec --skip-git-repo-check`, `--no-daemon`, `--oss`,
  `-m`, `-c`, `--dangerously-bypass-hook-trust` stand and `-a` still takes
  `on-request | never`. Fed to the parsers as captured (real xterm replay,
  100 columns): the approval menu (same three labels, `›` on row 1,
  `Environment: local` over the `$ <command>` title; the command in row 2 now
  carries an OSC 8 link, which `stripAnsi` drops), the decision lamp (while
  blocked only `[ ! ]`/`[ . ] Action Required | <action> | <dir>` titles and
  empty synchronized-update frames), both `/model` steps (unchanged, footer
  `enter default · s session · esc back`), the mode line (CSI-u Shift+Tab and
  tmux's backtab toggle the silent default and `Plan mode`). The first-run
  folder question (`Trust and continue` / `Quit`, footer `enter continue ·
  esc quit`) is followed in place by the "Hooks need review" menu; its
  `Review hooks` row opens the hooks page — an unnumbered event table, footer
  `t trust all · enter review · esc close` (`enter details · esc close` once
  trusted) — which `readCodexHooksPage` reads as a Trust all / Close card
  (`t` writes the bare `trusted_hash` tables `codex_hook_state_in` reads).
  Before it, a Chat-view double-click on `Trust and continue` landed its
  second click on `Review hooks` and left the session on a page the chat did
  not show; a dialog that replaces an answered one now takes no click for a
  moment. Hook payloads as on 0.162.1, Stop adding `stop_hook_active`.
  Rollout: first line `session_meta` with `session_id` and `cwd`,
  `turn_context.model`, user prompts as `response_item` user messages,
  `event_msg` `token_count` totals unchanged. Writer lock: a second
  `exec resume` exits 1 with "already has an active writer"; after the TUI is
  SIGKILLed the same resume succeeds and the lock file is gone. A fenced
  Codex still warns that its own bubblewrap sandbox cannot create user
  namespaces (the startup `⚠ 1 warning`), as expected inside the fence.
- **0.162.1 (2026-10-11), live but outside Tabtivity** — npm's linux-x64
  tarball (`vendor/<triple>/bin/` still carries `codex-code-mode-host` beside
  `codex`) run in a private tmux with its own `CODEX_HOME` and a local Ollama
  model, inside a fenced agent tab, `--no-daemon`; 0.161.0 from npm run the
  same way as the baseline. `--version` prints `codex-cli 0.162.1`;
  `resume [SESSION_ID]`, `exec --skip-git-repo-check`, `--no-daemon`, `--oss`,
  `-m`, `-c` stand and `-a` still takes `on-request | never`; the help text is
  otherwise as on 0.161.0. Fed to the parsers as captured: the
  approval menu (same three labels, `›` on row 1, now headed by
  `Environment: local` and `Reason: …` lines above the `$ <command>` row that
  `readSelectPrompt` takes as its title), the "Hooks need review" menu, both
  `/model` steps (unchanged layout and footer), the mode line (CSI-u Shift+Tab
  and tmux's backtab toggle the silent default and `Plan mode`, read as
  `working` / `plan`), and an idle screen that is no decision. The first-run
  folder question is "Folder access … Trust this folder?" (`Trust and
  continue` / `Quit`), as on 0.161.0, which `showsAgentTrustDialog` matches.
  Title frames `[ ! ]`/`[ . ] Action Required | <dir>` paint no text. Hook
  payloads now also carry `model` and `permission_mode` (SessionStart,
  UserPromptSubmit, Stop), `turn_id` (UserPromptSubmit, Stop) and Stop
  `last_assistant_message`; the hook script's `permission_mode` record feeds
  only Claude's `--resume` path, so Codex's value is never passed to a CLI.
  Trusting all hooks writes bare `trusted_hash` tables; no SessionEnd timeout
  warning with `timeout = 3`. Rollout: first line `session_meta` with
  `session_id` and `cwd`, `turn_context.model`, user prompts as
  `response_item` user messages, `event_msg` `token_count` totals unchanged.
  `exec --skip-git-repo-check` (the warm-up) runs and exits without a TTY.
  Writer lock: a TUI `resume` holds `thread-writer-locks/<id>.lock`, a second
  `exec resume` exits 1 with "already has an active writer", and after the
  TUI is SIGKILLed the same resume succeeds — the lock file is now removed
  afterwards (Tabtivity reads none of them). SessionEnd was captured at an
  `exec` exit (`reason` `other`), not at a TUI exit.
- **0.161.0 (2026-10-07), live but outside Tabtivity** — the GitHub release's
  musl build (npm's linux-x64 tarball was not served yet) run in a private
  tmux with its own `CODEX_HOME`, inside a fenced agent tab, `--no-daemon`.
  `--version` prints `codex-cli 0.161.0`; `resume [SESSION_ID]`,
  `exec --skip-git-repo-check`, `--no-daemon`, `--oss`, `-m`, `-c` stand and
  `-a` still takes `on-request | never`. Verified live and fed to the parsers
  as captured: the approval menu (same three labels as 0.159.2, `›` on row 1,
  `looksLikeDecisionPrompt` true, `readSelectPrompt` reads all three) and its
  title frames `[ ! ]`/`[ . ] Action Required | <action> | <dir>`; both
  `/model` steps (heading, two blank lines, rows from 1, row 5
  `More reasoning…`, footer `enter default · s session · esc back`); the mode
  line — CSI-u Shift+Tab (and tmux's backtab) toggles the silent default and
  `Plan mode`, which `sessionStatus` / `currentMode` read as `working` and
  `plan`; the rollout's first line `session_meta` with `session_id` and `cwd`,
  then `turn_context.model` and user prompts as `response_item` user messages
  (no `event_msg` `user_message`, as since 0.158.0). Hook events unchanged
  (`PreToolUse` … `Interrupt`, `UserPromptSubmit`, `Stop`; still no
  `Notification`). The writer lock is markers only (`active writer`,
  `thread-writer-locks`); its lifecycle was last probed on 0.154.0. The
  installed 0.160.1 matched 0.159.3 on the same binary markers and rollouts.
  New: the TUI runs shell commands through a sibling `codex-code-mode-host`
  and fails closed ("host executable is missing") without it. The standalone
  package ships it in `bin/` next to `codex`, a directory the fence already
  binds because it is on the binary's symlink chain; keep it that way if the
  binding is ever narrowed to the one file. Re-checked against 0.161.0 on
  2026-10-08 (still the latest release), same musl build, private
  `CODEX_HOME`, a local Ollama model: npm's linux-x64 tarball is now served
  and carries the same-size `codex` with `codex-code-mode-host` beside it in
  `vendor/<triple>/bin/`; `exec --skip-git-repo-check` (the warm-up) runs and
  exits on its own without a TTY. Hook payloads captured live (exec with
  `--dangerously-bypass-hook-trust`, then a TUI `resume`): every event carries
  `session_id`, `hook_event_name`, `transcript_path`, `cwd`; SessionStart adds
  `source` (`startup`, `resume`), UserPromptSubmit `prompt`, SessionEnd
  `reason`; `PreToolUse` and `PostToolUse` fire around a shell call. Plain
  SessionStart stdout lands in the rollout as a developer message; a Stop hook
  that prints non-JSON is reported "Failed" (ours prints nothing there).
  Trusting through the startup "Hooks need review" menu writes a bare
  `trusted_hash` under `[hooks.state."<config>:session_start:0:0"]`, what
  `codex_hook_state_in` reads. Writer lock, live: a TUI `resume` holds
  `thread-writer-locks/<id>.lock`, a second `exec resume` exits 1 with
  "already has an active writer", and after the TUI is SIGKILLed the same
  resume succeeds (the empty lock file stays). Rollouts now number each line
  (`ordinal`) and add `world_state` and `token_usage_record` records; the
  `event_msg` `token_count` totals that `token_stats` reads are unchanged.
  Two things that already held on 0.160.1 (same strings in its binary), both
  fixed 2026-10-08: Codex clamps a SessionEnd hook's timeout to 3s and warned
  about our `timeout = 10` on every start (`⚠ … warnings` in the TUI footer) —
  `register_codex_hook_as` now writes 3 there and lowers an older block in
  place (live: the trust hash does not cover the timeout, so the lowered hook
  stays trusted and the warning goes); and that "Hooks need review" menu
  (`Review hooks` / `Trust all and continue` / `Continue without trusting`)
  has no deny option, so it never lit the decision lamp — `prompt.ts` now
  matches its heading plus a numbered `Trust` row.
- **0.159.3 (2026-10-01), binary and rollout check** — the installed standalone
  CLI prints `codex-cli 0.159.3`. Its help still accepts `resume [SESSION_ID]`,
  `exec --skip-git-repo-check`, `--no-daemon`, `--oss`, `-m` and `-c`.
  The binary retains the model-sheet headings, mode names, `Action Required`,
  numbered approval choice text, `active writer` / `thread-writer-locks`, hook
  events, and `session_meta` / `turn_context` / `user_message` records. Recent
  rollouts written by 0.159.3 still start with `session_meta` carrying
  `session_id`. The parser regression tests below pass; the 0.159.3 TUI
  screens were inspected as binary markers rather than captured live.
  This was not a live approval, mode-cycle, model-picker or two-writer test;
  the latest live UI check remains 0.159.2 and the writer-lock lifecycle's
  offline probe remains 0.154.0. The four `VERIFIED` rows record this checked
  patch release with those limits, as 0.157.0 did for its binary check.
- **0.159.2 (2026-09-30), live but outside Tabtivity** — the npm linux-x64 build
  run in a private tmux with its own `CODEX_HOME`, inside a fenced agent tab.
  Verified live: the approval menu (labels below) and its title frames, the
  two-step `/model` screens (both fed to `looksLikeDecisionPrompt` and
  `readSelectPrompt` as captured), the rollout header and records, and that
  `resume <id>` / `exec --skip-git-repo-check` / `--oss` / `-m` / `-c` stand.
  `-a` now takes only `on-request | never` (Tabtivity passes none). Hook events
  are unchanged since 0.157.0 (`PermissionRequest` and `Interrupt` exist; still
  no `Notification`). Not verified: mobile mode lines, and the writer lock in
  a fenced (in-process) tab.
- **The shared app-server daemon.** Since at least 0.157.0
  (`daemon_auto_start`, stable, on) a TUI may detach a
  `codex app-server --managed-daemon` (own session, reparented to init) out of
  `$CODEX_HOME/packages/app-server-daemon/`, socket under
  `/tmp/codex-daemon-<uid>/`, and every later TUI on that `CODEX_HOME` attaches
  to it — a second `resume <id>` of a live thread then *joins* it instead of
  reporting an active writer. Fenced tabs have so far run in-process (the
  scope's log says `rpc.transport="in-process"` on 0.158.0) for a reason not
  pinned down; a TUI that does choose the daemon but cannot use it — only
  `current/bin` of the standalone install is bound, a sibling tab's socket is
  in another fence's private `/tmp` — exits 1 with "rerun … with
  `--no-daemon`". So Tabtivity appends `--no-daemon` to every host Codex TUI
  launch (fresh, `resume`, `--oss`; not `login`/`exec`/…) once the probed
  version is ≥ `CODEX_NO_DAEMON_SINCE` = 0.156.0, the release that brought
  both the daemon and the flag (0.155.x exits on it; unknown version → no
  flag). Containers, remote hosts and
  `ollama launch codex` run their own Codex and get no flag. A remote host's
  TUI instead gets `-c features.daemon_auto_start=false`
  (`launch_prep::keep_remote_codex_in_process`): its version is unknown, an
  unknown feature key is ignored (0.170.0 starts with one), the flag is not.
- **Remote-host Chat, 0.171.0 (2026-11-20; offline: `codex/rollout_fd.py`)**:
  `services::remote_transcript::codex` names a host tab's thread by the
  `codex` process (`/proc/<pid>/comm`) whose environment carries `TAB_UID`
  and the `…/sessions/YYYY/MM/DD/rollout-<stamp>-<thread id>.jsonl` files it
  holds open. Checked: the rollout appears with the first turn (none while
  idle) and stays open while the TUI runs; after `/new` (which first asks
  "Where should the new conversation run?") the old one stays open beside the
  new one, so the one written last is the thread on screen; in-process
  (`--no-daemon` or the `-c` above) each TUI holds only its own tab's
  rollouts; with the daemon, the first tab's `app-server --listen unix://`
  (its child, its environment) holds every tab's — the reason for the `-c`.
  Re-run the probe when the rollout path, `comm`, or `daemon_auto_start`'s
  name could have changed.
- **0.157.0 (2026-09-25) was checked from the binary's strings, not live** —
  launching a Codex TUI from an agent tab was refused, so all four
  `VERIFIED` rows moved to 0.157.0 on this evidence: `--help` still lists
  `resume [SESSION_ID]` and `exec --skip-git-repo-check`; the binary still
  carries `Select Model and Effort`, `Select Reasoning Level for`,
  `More reasoning`, `Action Required`, the three approval labels quoted
  below, the mode names, `session_meta` / `turn_context` / `user_message`,
  the `active writer` message and `thread-writer-locks`. None of that proves
  the screen layout, title timer or lock release still behave as described;
  the next live check of each surface should say so here.
- `codex resume <uuid>`; `codex exec --skip-git-repo-check <msg>` (warm-up).
- Codex 0.154.0 reports an active writer when two processes resume one thread.
  An isolated offline app-server probe verified that killing the writer releases
  the lock. Keep the binder's within-pass claims exclusive and its spawn-time
  duplicate guard independent of hook trust; duplicates use the documented
  `codex resume` picker (no id). Never delete Codex's writer locks to force a
  resume. Verify this lifecycle again when its thread store changes (last
  checked live on 0.166.0, with the CLI itself: a SIGKILLed writer releases
  the lock).
- Session rollouts at `~/.codex/sessions/<YYYY>/<MM>/<DD>/rollout-<ts>-<uuid>.jsonl`
  whose **first line** is `{"type":"session_meta","payload":{"session_id","cwd",…}}`.
  This is the hook-free binding path; a new layout or header breaks every
  restored Codex tab.
- The model tag reads the same rollout's tail for the last
  `{"type":"turn_context","payload":{"model":…}}` record; the last-prompt
  line reads it for the last `{"type":"event_msg","payload":{"type":
  "user_message","message":…}}` or `response_item` user `message` whose
  `input_text` does not open with `<` (environment context, user
  instructions) or `#` (`AGENTS.md`). The 0.153.4 thread store holds no
  messages, so on that release the line falls back to the `› …` echo on the
  pane's screen (mobile `chatTurns`).
- User hooks in `~/.codex/config.toml` as `[[hooks.SessionStart]]` with
  `matcher = "startup|resume|clear|compact"` and `[[hooks.SessionStart.hooks]]`
  `type="command"`, plus — since 2026-09-15, for the tab's working / done
  marks — `[[hooks.UserPromptSubmit]]`, `[[hooks.PostToolUse]]`,
  `[[hooks.Stop]]` and `[[hooks.SessionEnd]]` without matchers
  (`CODEX_HOOK_EVENTS`; 0.154.0 names those events and no `Notification`, read
  off the binary's strings, not live — so a Codex approval wait is still read
  off its screen). Their payloads carry `session_id` and `hook_event_name`
  like Claude's (verified live on 0.161.0, 0.162.1, 0.163.0, 0.164.0 and 0.166.0). Trust state is read from
  `[hooks.state."…"]` tables (`trusted_hash`, enabled flag), each hook by
  position, so the new blocks need the same one-time `/hooks` trust — in every
  agent home, which Manage CLIs' Trust in every agent home does at once
  (`trust_codex_hooks`, the hash as under 0.164.0 above).
  Text-appended per event, never reserialized.
- Local models: `codex --oss -c oss_provider="ollama" -m <model>` as the
  fallback when `ollama launch codex` cannot be used; reasoning is turned off
  with `-c model_reasoning_effort="none"`; the model catalog Codex expects is
  `model.json` (written under Tabtivity's own state dir, not `~/.codex`). Codex
  parses it with its config, so a schema mismatch stops the launch, not just
  the catalog: every reasoning level needs a `description`.
- Preface commands `/new /compact /status`; `/status` is *not* available in
  exec mode, so there is no usage recipe.
- The decision lamp reads Codex's screen off the PTY, and two habits of its
  ratatui TUI are load-bearing (verified against 0.153.0; live again on 0.166.0):
  - **A blocked Codex is not a quiet Codex.** It keeps repainting its terminal
    title on a ~100ms timer — a braille frame while working, and while blocked
    an `ESC ] 0 ; [ ! ] Action Required BEL` alternating with `[ . ]`. Those
    frames paint no text, and `notePtyOutput` therefore drops them; if a
    release starts animating VISIBLE cells behind an approval instead, the tab
    never goes quiet and the orange bar never lights.
  - **An idle Codex is not a quiet Codex either** (0.154.0). Once the terminal
    answers its `OSC 11` background query, it animates a field of braille dots
    (U+2800–U+28FF) around the composer every ~150ms, indefinitely.
    `notePtyOutput` drops braille cells before judging a frame, or a finished
    turn reads as "working" forever. An animation in any other glyph range
    brings that back. (0.159.2 under tmux: an idle TUI wrote nothing for 4s;
    a blocked one only the title, now `[ ! ] Action Required | <action> |
    <dir>` about once a second.)
  - **Approval menus are numbered rows whose labels decide, not their index.**
    Codex offers two flavours of yes before the no — on 0.159.2 "Yes, proceed
    (y)", "Yes, and don't ask again for commands that start with `…` (p)",
    "No, and tell Codex what to do differently (esc)"; earlier "Yes, just this
    once" / "…for this command in this session" — and the diff renderer skips unchanged cells
    so the row arrives as `2.Yes,and…` — spaces gone, glued to the row above.
    `agentPrompt.ts` matches the first word of each option; renaming the
    options away from yes/no/allow/cancel wording is what would break it.
- Mobile: modes `working (silent) | plan | read only | auto | full access`;
  Shift+Tab is sent as CSI-u. Verified against codex-cli 0.151.0; live on
  0.161.0, 0.162.1, 0.163.0, 0.164.0 and 0.166.0, where Shift+Tab toggles only the silent default and plan (the
  other three are not on its cycle).
- Mobile's model sheet reads `/model` off the screen, and Codex answers it in
  **two steps** — `Select Model and Effort`, then `Select Reasoning Level for
  <model>` (whose row 5, "More reasoning…", opens a third). Each step is a
  heading, blank lines (one through 0.153.4, two on 0.159.2), then rows `N. Label  Description` numbered from 1 with
  the highlight marked `›`; the sheet holds until a *different* list is drawn
  and closes when none is. Renumbering, dropping the heading, or drawing the
  next step without clearing the previous one is what would break it. Verified
  against codex-cli 0.153.4 and live against 0.159.2, 0.161.0, 0.162.1, 0.163.0, 0.164.0 and 0.166.0, whose reasoning step's
  footer reads `enter default · s session · esc back`: the Enter the sheet
  sends saves the pick as the default, `s` would keep it to the session.

**Verify**

```sh
codex --version
codex --help; codex exec --help | grep skip-git-repo-check
head -c 300 "$(ls -t ~/.codex/sessions/*/*/*/rollout-*.jsonl | head -1)"
grep -n 'hooks' ~/.codex/config.toml
cargo test --manifest-path src-tauri/Cargo.toml codex
npx vitest run src/__tests__/agents/agentPrompt.test.ts
npx vitest run src/__tests__/mobile/MobileSelectPrompt.test.ts src/__tests__/mobile/MobileModelSheetSteps.test.tsx
# A real Codex over the local catalog (offline) and the API-key proxy:
C2_PROBE_CODEX=<executable> cargo test -p tabtivity --no-default-features --lib codex_parses_the_local_catalog -- --ignored
C2_PROBE_CODEX=<executable> cargo test -p tabtivity --no-default-features --lib codex_cli_talks_to_the_proxy -- --ignored
```

Run the catalog probe on the release before any live check: a catalog Codex
rejects stops the TUI before there is anything to look at. In a tab, run a
turn after `/fork` as well: nothing but the tab's record shows it took.

### 1.3 Gemini CLI

**Assumes** `gemini --resume latest` (index or `latest`, not a uuid),
`gemini -p`; preface `/clear /compact /stats`; footer says `NN% used`
without the word "context" (mobile `statusLine.ts`). The approval mode is text
on the row **above** the input box (`ApprovalModeIndicator`):
`auto-accept edits Shift+Tab to plan|manual`, `plan Shift+Tab to manual`,
`YOLO Ctrl+Y`, and in default mode only `Shift+Tab to accept edits` — read by
`statusLine.ts`, walked by the Gemini family in `agentModes.ts` (YOLO is on
Ctrl+Y, off the Shift+Tab cycle; its prompt turns `*`). Answers open with `✦ `
(`chatTurns.ts`). Inline unless `ui.useAlternateBuffer`. Read out of the
installed 0.56.0 bundle and the 0.60.0 npm bundle (2026-09-15; not live).
Install via `npm install -g @google/gemini-cli`. The 0.59.0 bundle still
defines `--resume` (alias `-r`) and renders the `NN% used` footer (read out of
the package, 2026-09-15; not live).

- Phone Chat reads stored sessions through `services::google_chat` (not live
  verified): `.gemini/tmp/<project>/chats/*.json` and newer JSONL records with
  `$patch`, `$rewindTo`, `$set`; project directory is SHA-256 or the slug in
  `.gemini/projects.json`. Messages use `type: user|gemini`, `content`, optional
  `displayContent`, `timestamp`, `model`; tool calls and thoughts stay out.
  Re-check those fields and paths on update. The Agents view's last-prompt
  line still reads the pane's `> …` echo through mobile `chatTurns`.

**Verify** `gemini --help | grep -E 'resume|prompt'`; open a tab, `/stats`.

### 1.4 Qwen Code

**Assumes** `qwen --continue`, `qwen -p`; mode phrases `ask permissions |
plan | auto-accept | auto | yolo` on the Shift+Tab cycle, and `*` as the
YOLO input-line marker (mobile `statusLine.ts`, which takes a `*` with a draft
only beside the word YOLO). Answers open with `◆︎ ` (U+25C6 U+FE0E) since 0.23
(`chatTurns.ts`). **0.23.4 draws on the alternate screen by default**
(`ui.useTerminalBuffer`, "Virtualized History"), so Focus hands a Qwen tab to
Terminal unless `~/.qwen/settings.json` sets `"ui": {"useTerminalBuffer":
false}` (read out of the 0.23.4 bundle, 2026-09-15; not live).
`npm install -g @qwen-code/qwen-code`.
The last-prompt line reads the screen echo, as for Gemini.

### 1.5 Everyone else

| Agent | Resume flag | Warm-up | Install |
|-------|-------------|---------|---------|
| Vibe (Mistral) | `--continue` (`--resume` alone opens a picker — never use) | `-p` | `curl … mistral.ai/vibe/install.sh`; Windows: Astral's `install.ps1` then `uv tool install --upgrade --python cpython-3.14+gil mistral-vibe` (no vendor `install.ps1`; re-check against `install.sh`'s uv/Python pins) |
| OpenCode | `--continue` | `run` | `curl … opencode.ai/v2/install` (also writes `opencode2`, shimmed by `agent_bin::VENDOR_ALIASES`) / `npm i -g @opencode/cli` |
| Copilot | `--session-id <tab uuid>` (`copilot_session::resolve`; `--continue` only on a remote tab) | `-p` | `npm i -g @github/copilot` |
| Cursor agent | `--continue`, aimed at `--resume <chat id>` by `cursor_session::resolve` | `-p` | `curl … cursor.com/install` |
| Grok | — (0.0.34 keeps no sessions; `--session` is an unknown option) | `-p` | `npm i -g @vibe-kit/grok-cli` |
| Antigravity (`agy`) | `--conversation <id>` from its hook's record (`google_chat::resolve`; `--continue` without one) | — | `curl … antigravity.google/cli/install.sh` |
| Kimi | — | `-p` | `curl … code.kimi.com/install.sh` |
| Pi | — | `-p` | `npm i -g @earendil-works/pi-coding-agent` |
| Amp | — | `-x` | `npm i -g @sourcegraph/amp` |
| Goose | — | `run -t` | GitHub release `download_cli.sh` |
| Crush | — | `run` | `npm i -g @charmland/crush` |
| Aider | — | refused (no print mode) | `curl … aider.chat/install.sh` (uv) |
| Kiro, Cline, OpenClaw, OpenHands, Plandex, SWE-agent, mini-SWE-agent, Mentat, gpt-engineer, Qoder | — | — | see `AGENTS` |

Antigravity's newest release comes from the manifest its installer reads
(`agent_latest::Source::Manifest`), and Manage CLIs' Update runs `agy update`
(`agent_install::SELF_UPDATE_ARGV`) outside the fence, because `install.sh` and
`install.ps1` exit 0 at "already installed". Inside a fence the binary's folder
is read-only, so neither `agy update` nor its background self-update can work.
Outside one (Windows, a Host session) a read-only flag does not stop agy, so
every agy spawn gets `AGY_CLI_DISABLE_AUTO_UPDATE=true` (named in the binary,
not documented; up to 1.6.1 only the word `true` counts; re-check on each
release with `antigravity/updater.py` once a newer one is out, and
`grep -a AGY_CLI_DISABLE_AUTO_UPDATE <agy>`). **On Windows it did not cover `agy usage`
and `agy models`** (Windows, 1.5.13 and 1.5.29, 2026-12-12): each leaves a
detached `agy --bg-updater` that swaps the binary within about three minutes,
with the variable at `1`, `true` or empty. So the quota read (`usage --json`)
can update an unfenced agy behind Manage CLIs. `--version`, `--help`,
`login --status` and `login --no-browser` start none. Open: `todo/group-s-agents.md`.

Antigravity's status-line command (`services::antigravity_line`, since 2026-12-12,
1.5.29+, probed offline on the stub, never live): on each new release run
`scripts/verify-cli/antigravity/statusline.py approval` (and `rate`, `compat`,
`command`) and re-check:

- `settings.json` `"statusLine": {"type":"command","command":…,
  "stack_with_default":true}` still runs the command through a shell with the
  JSON on stdin, and a command that prints nothing leaves every row as it was
  (without `stack_with_default` it blanks the footer; a `command` that is no
  string makes agy exit at start);
- the payload still carries `conversation_id`, `conversation_title` (after the
  first answer), `model.effort`, `context_window.context_window_size` and
  `remaining_percentage` (0 and 0 before a model is chosen), `agent_state`
  (`authenticating`, `initializing`, `idle`, `working`, `tool_use`) and, only
  while a tool waits on its approval, `tool_confirmation_pending: true` (also
  for a subagent's approval: from the changelog, not probed);
- the order around an approval: hook `PreToolUse`, then the first flagged
  payload; answered, a payload without the flag and `working` first; refused
  or cancelled with Esc, a payload without the flag and `idle`, and no hook
  event. If the flag ever shows when no wait is on screen, or lags behind an
  answer by more than a redraw, the `decision` mark would flicker: drop the
  approval part of `line.sh` and keep the figures;
- the run rate stays event-driven (a few runs per state change, none while a
  turn spins or on a keystroke).

Antigravity's per-tab resume depends on its user hooks
(`services::antigravity_session`, since 2026-11-16, probed on 1.5.2–1.5.11). On
each new release run `scripts/verify-cli/antigravity/hooks.py format` (and
`events`, `tabs`) and re-check:

- the file is still `~/.gemini/config/hooks.json` and its shape `{"<hook
  name>": {"<Event>": [{"type": "command", "command": …}]}}`; a file that does
  not parse runs none of its hooks;
- `PreInvocation` still fires before every model call, of a resumed
  (`--conversation`, `--continue`) conversation too, and its stdin JSON still
  carries `conversationId` (uuid) and `lastUserInput`;
- a subagent's calls still carry an empty `lastUserInput` (no
  `parentConversationId` in 1.5.9; the script refuses one if it appears), and
  `conversation_summaries.parent_conversation_id` still names the parent;
- a `Stop` while a subagent or background task still runs carries
  `"fullyIdle": false` and leaves the turn `working` (the script skips it); the
  `Stop` after that work ends is `fullyIdle: true`;
- commands Antigravity's tools run still get `ANTIGRAVITY_AGENT=1` (what keeps
  an `agy -p` from the tab's shell tool off the record), and the hook still
  inherits the CLI's environment (`TABTIVITY_TAB_UID`, `TABTIVITY_TAB_AGENT`,
  `TABTIVITY_PROJECT_DIR`).

How Antigravity links a file it wrote (checked 1.5.9, 2026-11-17): an answer
carries `[plan.md](file:///<home>/.gemini/antigravity-cli/brain/<conversation>/plan.md)`
— a path outside the project — and `services::agent_artifacts` opens only such a
file of the tab's own conversation (read-only, text, no hidden name). On each
new release have the real binary write a plan and a task list, then grep the
conversation's `transcript.jsonl` for the link and re-check: it is still a
`file://` URL (not `[plan](plan.md)` or a bare path), the folder is still
`brain/<conversation id>/` under `.gemini/antigravity-cli`, a file it names
exists there (a name inside `.system_generated` is never linked), and the
answer's link shape still matches the captured sample in
`src/__tests__/mobile/MobileArtifactLinks.test.tsx`. A new shape fails open: the
phone draws the link as plain text (`answerMarkdown`'s `data-artifact` is only set
for the `file:///…/brain/…` form).

Antigravity's stored model (since 2026-11-18, `google_chat::agy_model`): the
newest `gen_metadata` row's request, field 3 → 28, an id like
`gemini-3.8-flash-high` that the tab tag words as its footer does
(`antigravityModelLabel` → `Gemini 3.8 Flash · high`). It answers the tag and
the phone's chip whenever the footer shows no model (a narrow pane, a dialog
open). On each new release `store.py` prints it per conversation (`model …`;
1.5.9–1.5.11 runs: `gemini-4-hydrogen-high`, footer `Gemini 4 Hydrogen ·
high`): `model None` or an id that no longer matches the footer means the field
moved. A moved field fails safe — no stored tag, the screen's still answers.

The same script writes the tab's turn record and the send hint (follow-up run,
2026-11-16, 1.5.9; `hooks.py turns` and `events`; `format` on every kept
baseline, each printing `turn done` and the `STUBMARK-APP-HINT` mark). Each
event's command passes the event's name as the script's argument, because
1.5.2 and 1.5.3 send no `hookEventName`. Also re-check:

- `Stop` still fires once per turn, for a turn that ended normally
  (`terminationReason: NO_TOOL_CALL`) and for one whose model call failed
  (`ERROR`, an HTTP 500 from the stub), with the turn's `conversationId` and
  `lastUserInput`; a subagent's `Stop` (empty `lastUserInput`) still comes
  before the parent's;
- an Esc (a running turn, or a refused approval) still fires nothing, and no
  event fires at the approval prompt itself: `PreToolUse` comes before it,
  `PostToolUse` after the command ran. If a release adds one, it can carry
  `decision`;
- `SessionStart`'s `{"injectSteps": [{"systemMessage": {"systemMessage": …}}]}`
  still reaches the model's request (`turns` prints the stub's marks:
  `STUBMARK-APP-HINT` is the app's hint);
- the tool events still need a `{"matcher": "*", "hooks": […]}` group (flat,
  they are ignored).

If one moved, lower or raise `HOOKS_SINCE`: an unaccepted release gets no
registration and keeps `--continue`.

Cursor is on no public registry and `cursor-agent update` asks Cursor's
signed-in API, so its newest build is read out of the download URL in
`cursor.com/install` (`agent_latest::Source::InstallScript`, marker
`downloads.cursor.com/lab/`), and the installed build from the
`~/.local/share/cursor-agent/versions/<build>/` folder its launcher links into.
Running the installer again always fetches the newest build and relinks, so
Update is the installer. Its only auto-update switch is the hidden top-level
`--disable-auto-update` flag (read in 2026.09.28, 2026.11.11 and 2026.11.22; no
environment variable), so every fenced Cursor session gets it first in its argv
(`agent_install::AUTOUPDATE_OFF_ARGS`, `apply_fence_args`) — only on a build at
least that old, read from its `versions/` folder, and never before a
subcommand. Without it a fenced Cursor downloaded every new build into the
agent home and could never link it in. Re-check the flag with each new build.

Vibe's `install.sh` (Manage CLIs' Install and Update) picks upgrade over
install when it finds *any* `vibe` on its PATH, then runs `uv tool upgrade
mistral-vibe` against the install home's `UV_TOOL_DIR`, where a host-only
copy is not: "`mistral-vibe` is not installed" and exit 1 (2026-11-10, a host
`~/.local/bin/vibe`). Its installer therefore runs without the PATH dirs that
hold a host `vibe` (`agent_install::installer_path_dirs`); system dirs stay.
It also needs a `uv` ≥ 0.11 for `--python cpython-3.14+gil`
(`agent_install::installer_prelude`).

Codex's installer gives `releases.openai.com` a hard `--max-time 300` per asset,
then falls back to a silent GitHub download; 0.166.0's package is 200 MB
(160 MB through 0.165.0). `services/agent/codex_package.rs` (Unix) fetches it first,
with no deadline and a resumable `.part`, and unpacks it as
`~/.codex/packages/standalone/releases/<version>-<target>`, which the installer
takes as installed and selects without downloading. It assumes
`channels/latest` (`tag_name`, `assets[].name`/`digest`), the
`codex-package-<target>.tar.gz` asset name and the package layout
(`release_dir_is_complete`, `EXECUTABLES`). If any of that moves the installer
downloads for itself as before, so the symptom of a stale assumption is a slow
update, not a broken one. Re-check with the ignored `the_real_package_prefetches`
test, then the real `install.sh` with the same `HOME`: it must not print
`Downloading Codex CLI`. Verified 2026-10-30 against 0.166.0.

Version probes (`agent_versions::VERSION_ARGV`) exist for Antigravity
(`agy --version` → `1.5.3`, the same bare shape as 1.2.9) and Muse (`muse --version` →
`Muse Code 1.3.0 (1.3.0-R3057.1)`) as well. Muse's launcher script starts a
background self-update on any invocation once its interval has passed, so its
probe sets `MUSE_NO_AUTO_UPDATE=1` (`VERSION_ENV`); a launcher that renames
that switch turns the daily probe into an updater. Muse's first recorded check
is **1.4.15** (2026-11-11), next section.

**Meta Muse Code** (`muse`; registry row in `agent_registry.rs`, the
`--model`/`--reasoning-effort` rows in `agent_defaults.rs`, `fence_env`'s
`TBH_CREDENTIAL_BACKEND=file` in `agent_auth.rs`, the `⟩` menu in
`prompt.ts`). How it ships: `dev.meta.ai/install.sh` puts a bash launcher at
`~/.local/bin/muse` (`MUSE_INSTALL_DIR` overrides), and the launcher downloads
`muse-bin-<version>-R<build>` beside itself from the public channel manifest
`api.meta.ai/muse-code/channels/muse-stable` → a release manifest on
`lookaside.facebook.com` with a sha256 and size per platform. No login is needed
to download. A new binary is fetched without installing by reading those two
manifests and checking the sha256. Checked on 2026-11-11, 1.4.15 (the channel's
version) beside the 1.3.0 still installed here, in scratch homes, outside
Tabtivity:

- The launcher is now version 3. It still honours `MUSE_NO_AUTO_UPDATE=1` and
  still keeps the login at `$XDG_CONFIG_HOME` or `~/.config/muse/auth.json`.
  It drops the URL overrides (`MUSE_CHANNEL_URL`, `MUSE_DOWNLOAD_HOST`, …) and
  adds `MUSE_CHANNEL` (`muse-stable` or `muse-canary`).
- `--version` keeps the `Muse Code X.Y.Z (X.Y.Z-R…)` shape. `--model` and
  `--reasoning-effort` (`none` … `ultra`, now with an `--effort` alias) are
  unchanged. New: `-c KEY=VALUE`, `--provider local` (behind a `local_models`
  experiment) and the subcommands `sessions`, `attach`, `usage`, `plugins`,
  `voice`, `mxp` and `model-profile`.
- Resume: the registry's `resume --last` (since 2026-11-11), which
  `muse_session::resolve` aims at a Resume-menu pick (`resume <id>`) or drops
  in a folder with no session, because there 1.4.15 prints `no retained
  sessions found for this workspace` and exits 1. Its "workspace" is the exact
  folder Muse started in, not the git root: run from a subfolder, it found no
  session. Sessions live in `~/.local/share/muse/sessions/<Y>/<M>/<D>/<id>/
  session.jsonl` (UUIDv7 ids; a resume appends to the same file;
  memory-reminder children under `<id>/subagent/`) plus `session-index.db`, and
  trust in `~/.config/muse/trust.json`. A running session also registers a
  socket under `/tmp/tbh-<uid>-rt/muse/`, which is outside `$HOME` and
  machine-wide.
- Chat view and Resume menu (`muse_session.rs`): the `metadata` record's
  `workspace_root`, a top-level `run` `started` with `prompt`, and
  `assistant_message_committed` `text`. Re-check with
  `MUSE_PROBE_HOME=<home> MUSE_PROBE_DIR=<folder> cargo test -p tabtivity --lib
  reads_a_real_muse_store -- --ignored --nocapture` on a store the new
  version wrote (`--provider echo`, a turn, then `resume --last` and another).
  Tool calls are read only for the Chat's work block (`assistant_tool_calls_committed` matched to the `tool_result*` records by call id, field names taken from the 1.5.1 binary, not yet checked against a real log: run the ignored `reads_a_real_muse_store` test on a store with tool calls); there are still no Diffs.
- Its menus number rows with no stop: `⟩ 1  Trust and continue` / `  2  Quit`
  (1.3.0 drew `>`). Neither version lit the decision lamp. `prompt.ts`
  `hasMuseMenu` now reads the 1.4.15 shape, held by `agentPrompt.test.ts`.
  The phone's question reader (`selectPrompt.ts`) still does not read it.
- Inside a fence its shell sandbox (bubblewrap, user namespaces) is
  unavailable. Its footer says so, and its strings say unsandboxed execution then
  needs an approval, so expect a prompt per shell command, as with Codex.
  Not run.
- Windows: `irm https://dev.meta.ai/install.ps1 | iex` installs
  `%LOCALAPPDATA%\Programs\muse\muse.cmd`. The registry has no Windows row yet.
- Session hook (`muse_session/hook.rs`, 2026-11-16, 1.3.0 and 1.4.15, offline):
  each home's `~/.config/muse/settings.json` gets
  `{"schema_version": 1, "hooks": {"UserPromptSubmit": [{"hooks": [{"type":
  "command", "command": "\"<state>/hooks/<slug>_muse_session.sh\""}]}]}}`.
  A file without `schema_version` makes Muse exit at launch (`malformed
  settings file`); a handler with an unknown field (`env`) is skipped with
  `UnsupportedHandler`, and 1.3.0 skips an event it does not know
  (`SessionFork`). Read from the stdin JSON: `hook_event_name` and
  `session_id`. The hook's environment is an allow-list (`HOME`, `PATH`,
  `MUSE_SESSION_ID`, …; 1.3.0 sets no `MUSE_*`), so the script reads the tab's
  variables from its parent's `/proc/<pid>/environ` (`ps -E` on macOS). A
  `muse exec` started by a tab's Muse has `MUSE_SESSION_ID` in its own
  environment in 1.4.15 and nothing in 1.3.0; the script also refuses a Muse
  with a same-named Muse above it among the tab's processes. Timing: no hook
  fires before the first prompt (`SessionStart` comes just before
  `UserPromptSubmit`), `/clear` fires `SessionEnd` then `SessionStart`
  `source: "clear"` with a new id, `resume` fires `source: "resume"`, `/fork`
  makes a separate session ("Source session stays active") and fires
  nothing, and the memory-reminder subagents fire `SubagentStart`/`Stop` with
  their own ids but no `UserPromptSubmit`. `resume <id>` opens a session that
  took no prompt, but `resume --last` skips it and exits when no other is
  left. Re-check with `scripts/verify-cli/muse/resume.py <label> <bin>`; the
  version gate is `FIRST_HOOKED` in `hook.rs`.
- Turn state and the hint (follow-up run, 2026-11-16, 1.3.0 and 1.4.15,
  `scripts/verify-cli/muse/turns.py events|shared <label> <bin>`): the same
  command now also sits on `SessionStart`, `Stop`, `SessionEnd` and, from
  1.4.15 (`hook::EVENTS`, `since`), `Interrupt` with `"async": true` (Muse
  refuses a synchronous `Interrupt` or `ToolUseStart` handler with
  `UnsupportedHandler`; 1.3.0 warns `UnsupportedEvent` for `Interrupt` at
  every launch). One command on several events is accepted (`shared`).
  Re-check: `Stop` fires at a turn's end with the main `session_id` (before
  the reminder subagents run); `Interrupt` at an Esc on a running turn;
  `SessionEnd` (`reason: other`) at `/exit`, Ctrl+C and `/clear`;
  `SessionStart` comes with a session's first prompt and its
  `hookSpecificOutput.additionalContext` lands in the session log as a
  `context_block_updated` developer block (`resume.py` checks the app's hint
  there); 1.4.15 puts the main session in the hook's `MUSE_SESSION_ID` and a
  subagent's events carry the subagent's id. Not reached with the echo
  provider, so not registered: `PermissionRequest`, `Notification`,
  `StopFailure`. A `!` shell escape fires `PreToolUse`, `ToolUseStart`
  (`post_stop: true` after a turn), `PostToolUse` / `PostToolUseFailure` and
  no `Stop`. Muse's own bundled Herdr plugin maps `UserPromptSubmit`,
  `ToolUseStart`, `PostToolUse`(`Failure`) to working, `PermissionRequest`
  and `Notification` to blocked (dropping a `post_stop: true` request), `Stop`
  and `Interrupt` to idle: once a real model can be driven, probe the first
  two and register them as `decision`.

Not verified: a session with tool calls or a real model's answers (an answer
split around tool calls should read as several answers), a tool-approval prompt (`Would you like to allow this tool
action?` with `Allow once` / `Reject once` / `Allow for this session` /
`Block for this session`, per the strings), `/model` with a login, sign-in,
the session store under a real turn, a real tab. `--base-url` to a
local Responses stub was not a reliable way to force calls. With
`META_API_KEY=test`, one turn's answer did not come from the stub, and its
endpoint is unknown. Don't drive Muse's `meta` provider from a probe until that
is understood: offline work uses `--provider echo`.

**1.4.23** (2026-11-17, the channel's version, beside 1.4.15; the binary from
the release manifest, sha256 and size checked, outside Tabtivity, scratch
homes): `--version` keeps its shape; `--help` adds the `acp` subcommand and
rewords `--reasoning-effort`'s default (same eight levels); `resume`, `exec`,
`auth` and `login` help are unchanged. `resume.py` passes all 14 checks on both
versions. `turns.py events` and `shared` name the same events with the same
fields (background-subagent events land in another order, a race). The echo
frames (trust, idle, a reply, the `/` menu, `/model`, 60 columns) read the
same through the readers. The public changelog
(`dev.meta.ai/docs/muse-code/changelog`) stops at 1.4.18. Of note there: a
prompt queued behind a running turn now reaches `UserPromptSubmit` with its
text (1.4.17), and settings without `schema_version` get a clearer error.
Manage CLIs could not update Muse: `agent_latest` had no source for it, so
the card never knew a newer release and offered no Update. Its channel
(`api.meta.ai/muse-code/channels/muse-stable`, `Source::Channel`, the
`-R<build>` dropped) is the source now; Update runs `install.sh` into the
install home as before, which puts launcher and binary in
`agents/install/.local/bin`, ahead of a host `~/.local/bin/muse` on PATH. A
fenced Muse gets `MUSE_NO_AUTO_UPDATE=1` (`agent_install::autoupdate_off`):
its launcher would otherwise start a ~470 MB download into a read-only
folder. Not verified: the Update click itself, a real model, sign-in.

**1.4.24** (2026-11-19/20, the channel's version, beside 1.4.23; the binary is
the one Manage CLIs installed, `muse-bin-1.4.24-R9131.1`, byte-identical to the
probe copy; outside Tabtivity, scratch homes): `--version` keeps its shape;
`exec --help` adds `--list-models`; `resume`, `auth` and `login` help are
unchanged. The launcher is now version 4: it
passes sign-in secrets to `curl` through `--config` instead of argv and keeps
the device-code exchange out of temp files; `MUSE_NO_AUTO_UPDATE=1`, `MUSE_CHANNEL`
and the login file (`$XDG_CONFIG_HOME` or `~/.config/muse/auth.json`) are
unchanged, and the binary still names `TBH_CREDENTIAL_BACKEND`. `resume.py`
passes all 14 checks. `turns.py events` and `shared` name the same events with
the same fields; the background subagents now come as one `SubagentStart`
after `Stop` (nothing reads them). The echo frames (trust, idle, a reply, the
`/` menu, `/model`, 60 columns) read the same through the readers, the `⟩`
menu included. `reads_a_real_muse_store` reads the 1.4.24 store (prompt,
answer, five chats). The public changelog still stops at 1.4.18. Not
verified: a real model, sign-in, the Update click.

**1.4.25** (2026-11-22, the channel's version, beside the saved 1.4.24 runs;
the binary is the one Manage CLIs installed, `muse-bin-1.4.25-R9361.1`, its
sha256 the channel manifest's; outside Tabtivity, scratch homes): `--version`
keeps its shape; `--help` and the `acp`, `auth`, `exec`, `login` and `resume`
help are identical. The launcher is still version 4 with `MUSE_NO_AUTO_UPDATE`,
`MUSE_CHANNEL` and the login file unchanged; the binary still names
`TBH_CREDENTIAL_BACKEND`. `resume.py` 14/14; `turns.py events` and `shared`
the same events and fields. `remote.py`: the tab's process holds its
`session.jsonl` and `.session.lock` (also after `resume <id>`), `route_facts`
names its pid (no saved 1.4.24 run to diff). The echo frames read the same, the
`/` menu one command longer. `reads_a_real_muse_store` reads the `resume.py`
store (prompt, answer, the chats); the `turns.py` home reads empty on 1.4.24
as well (its newest session has no turn). No public changelog for 1.4.25. Not
verified: a real model, sign-in, the Update click.

**1.4.28** (2026-12-09, the channel's version `1.4.28-R10562.1`, beside 1.4.25;
the binary from the release manifest, sha256 `98708074…d4202` checked, outside
Tabtivity, scratch homes). 1.4.26 and 1.4.27 were never on the channel and have
no changelog entry (the public changelog, `dev.meta.ai/docs/muse-code/changelog`,
lists 1.4.25 then 1.4.28), and a build number is needed to fetch one, so they
were not run. `--version` keeps its shape. `--help` drops the `mxp` subcommand
and rewords `--reasoning-effort`'s default (high on Anthropic models that take
effort, `none` on other providers; same eight levels); `acp`, `auth`, `exec`
(same reword), `login` and `resume` help otherwise identical. The launcher is
still version 4, byte-identical to the 1.4.24 one: `MUSE_NO_AUTO_UPDATE`,
`MUSE_CHANNEL`, `MUSE_AUTH_PATH` and the login file unchanged; the binary still
names `TBH_CREDENTIAL_BACKEND`. `resume.py` 14/14; the store's record types and
counts are identical to 1.4.25's for the same probe (`session.jsonl`,
`workspace_root`, `run` started, committed answers; a session folder also holds
a `cli-<id>.log` now). `turns.py events` and `shared`: the same events and
fields (`SessionStart`, `UserPromptSubmit`, `Stop`, `SessionEnd`, `Interrupt`),
**one change**: `SubagentStart`/`SubagentStop` and the subagents' `PreLLMCall`/
`PostLLMCall` now carry the parent's `session_id` (the changelog's "hooks report
the parent session"), the subagent's id only in `child_session_id`/`subagent_id`.
None of those is registered, so nothing reads them, but the hook's rule that a
`session_id` is never a subagent's now holds for every event. `remote.py`: the
tab's process holds `session.jsonl` and `.session.lock`, `route_facts` names its
pid, as on 1.4.25. Echo frames (trust, idle, a reply, `/` menu, `/model`, 60
columns) and the busy row (`◇ Thinking (2s · esc to interrupt)`, a queued
input, `◇ Double checking`, `/settings`) read the same through the readers; the
`/` menu lists four commands fewer (the changelog turns several game and 3D
skills off by default; the four were not named).
New on screen, nothing reads it: a queued input says `↑ to edit · esc to send
now`, `Double checking` gets a detail row (`└ Checking that the task is
finished · send a message to skip`), `/settings` has a Theme row and a verbose
choice `quiet`; Ctrl+Enter sends at once during a turn. The changelog also
makes `Unrestricted` a per-session choice (the footer still prints it) and adds
a free-text row to structured questions (not reachable offline). `MUSE_SESSIONS_DIR`
(session logs in a custom folder) is named in the binary; set in the probe
environment it did not move the echo session's log, so how it is switched on is
unknown, and `muse_session` reads only `~/.local/share/muse/sessions`. Not
verified: a real model, an approval prompt, the new free-text question row,
sign-in, the Update click, 1.4.26 and 1.4.27.

**1.5.0** (2026-12-16, the channel's version `1.5.0-R11039.1`, beside 1.4.28;
the binaries from the release manifests, sha256 checked, the 1.5.0 one also
byte-identical to the copy Manage CLIs installed; outside Tabtivity, scratch
homes). First minor jump since 1.4.15, with **no public changelog entry**
(`dev.meta.ai/docs/muse-code/changelog` still ends at 1.4.28), so it was read
off the binary. `--version` keeps its shape (`Muse Code 1.5.0 (1.5.0-R11039.1)`);
`--help` and the `acp`, `attach`, `auth`, `exec`, `login`, `model-profile`,
`plugins`, `resume`, `sessions`, `usage` and `voice` help are byte-identical to
1.4.28's. The launcher is still version 4 and byte-identical to the one Manage
CLIs installed on 2026-11-19 (`https://api.meta.ai/muse-launcher.sh`):
`MUSE_NO_AUTO_UPDATE`, `MUSE_CHANNEL`, `MUSE_AUTH_PATH`, the login file
unchanged; the binary still names `TBH_CREDENTIAL_BACKEND`. `resume.py` 14/14
(the hook's `Interrupt` and the send hint included); the session store has the
same record kinds (`runtime.session` `run` events, `metadata`, `route_facts`,
`started`, `assistant_message_committed`), the same files, apart from **no
`cron.db` per session** any more. `turns.py events` and `shared`: identical
events and fields to 1.4.28's (`SubagentStart`/`Stop` still carry the parent's
`session_id`). `remote.py`: the same facts, apart from which of the tab's two
processes holds `session.jsonl` (the `route_facts` pid names it, as before).
`reads_a_real_muse_store` reads the 1.5.0 store (prompt, answer, five chats).
Echo frames (trust, idle, a reply, `/model`, `/help`, `/permissions`, a `!`
escape, the busy row, a queued input, Ctrl+Enter, Esc, 60 and 42 columns)
read the same through the readers; the `/` menu loses `/bug` and gains
`/export` (the readers take the menu as a question list on both versions, as
before), `/settings` counts one more skill source. The vitest and `cargo test
services::agent::` runs pass. Not verified: a real model, a tool-approval
prompt (the local provider is only an on-device model; echo makes no calls),
the free-text question row, sign-in, the Update click.

**1.5.1** (2026-12-20, the channel's version `1.5.1-R11278.1`, beside 1.5.0;
the binary from the release manifest, sha256 `2b1058e2…fbec` checked, outside
Tabtivity, scratch homes, Linux). The public changelog still ends at 1.5.0, so
it was read off `--help` and the binary. `--version` keeps its shape
(`Muse Code 1.5.1 (1.5.1-R11278.1)`). `--help` adds a line (`/feedback` sends
feedback in the TUI when available), drops `openai-apply-patch` from `--preset`, and rewords
`--reasoning-effort`: the default is now the Meta model's own, and **a tier
saved in `settings.json` (per model or for all) wins over the default**
(todo, group S: whether the flag the app passes, `agent_defaults.rs`, still
wins over a saved tier needs a real tab); `model-profile` takes the model
without `show`; `acp`, `attach`, `auth`, `login`, `plugins`, `resume`,
`sessions`, `usage` and `voice` help are identical. The launcher is
byte-identical to 1.5.0's (still version 4). `resume.py` 14/14 on 1.5.1 and on
1.5.0 beside it. `turns.py events` and `shared`: identical events and fields.
The session store has the same 21 record kinds and the same files;
`reads_a_real_muse_store` reads the 1.5.1 store (prompt, answer, five chats).
`remote.py`: the same facts, apart from **one process per tab** now (1.5.0
had a second helper holding nothing); it holds `session.jsonl` and the
`route_facts` pid names it, so the remote Chat's read is unaffected. Echo
frames and the busy row read the same through the readers; the first launch
in a fresh home asks the trust question as `⟩ 1  Trust and continue` (the
decision lamp reads it), a launch in a terminal that does not answer the
background query adds a `Terminal background not detected` notice above the
warnings (a tmux harness shows it; nothing reads it), and the `/` menu is the
same question list (the frame's visible window shifted by the notice; `/feedback`
was not on screen). The binary names `BatchEditArgs` (a batch
`edit_file` with an `edits` list) for the first time, which the Chat's work
block already reads as `multiedit` (`muse_session.rs` `muse_tool`); the other
tool-name and record-kind strings it reads are present in both binaries.
The vitest (`agentPrompt`, `AgentVersionTabCard`) and `cargo test -p tabtivity
--lib muse` / `agent_versions` runs pass. Not verified: a real model, a
tool-approval prompt (echo makes no calls), a real tool-call log (so the
batch-edit step and the `reasoning` mapping stay unchecked), the free-text
question row, sign-in, the Update click.

**1.5.5** (2026-12-24, the channel's version `1.5.5-R11585.1`, beside 1.5.1;
the binary from the release manifest, sha256 `cd34211c…9af` and size checked,
outside Tabtivity, scratch homes, Linux). The changelog
(`dev.meta.ai/docs/muse-code/changelog`) goes from 1.5.0 to 1.5.5: the TUI
runs on the session protocol (`muse attach`), a first-start welcome
(`/onboarding`, `/theme light|dark|high-contrast`), Auto-review asks before
deploys, merges, messages and secret-printing commands, the `/` menu ranks by
use. `--version` keeps its shape (`--version --json` adds
`logFormatGeneration`); `help` differs only in the `--trust-workspace` wording
(it now starts MCP servers too, and so does the trust question's text) and in
`resume --last` skipping a session that needs a newer Muse. `--model` /
`--reasoning-effort` text and refusals are the same. The launcher is
byte-identical (still version 4); `muse auth set` writes
`.config/muse/auth.json` (0600) under `TBH_CREDENTIAL_BACKEND=file`.

**Broke: the welcome panel takes the first prompt.** A home with no session and
no `tui.welcome_shown` (every new scope's first Muse tab) draws "Colors for
your terminal's background" over the input box; a prompt pasted and sent then
is lost, the panel only closes. A prompt given as an argument is sent, and a
home an older release ran a turn in gets no panel. `hook.rs` now writes
`tui.welcome_shown: true` with its hook (`seed_welcome`; a value already there
stays; 1.4.28 and 1.5.1 take the key). Re-check with
`scripts/verify-cli/muse/welcome.py <label> <bin> [older-bin]`: a renamed key
brings the panel back.

`resume.py` 16/16, `rewind.py` 121/121, `turns.py events` and `shared`
identical events and fields, on both. `remote.py`: still two processes per tab,
and the one holding `session.jsonl` is the one `route_facts` names (in 1.5.5
usually the first of the two, and no log is held before the first prompt). The
store adds one record, `run.model.configured` (`run_model`, `model_id`; the
model reader's mark already matches it); same files;
`reads_a_real_muse_store` reads it. Echo frames through the readers: the busy
row is a still `◆ Thinking` (1.5.1 animates `◇◈◆`) with no time in its first
seconds, the `/` menu is one longer, `/settings` gains a Welcome row. The `⟩`
trust question still lights the lamp. `session.cron.job_defined`/`job_removed`
and the approval words are in the binary (strings only). Not verified: a real
model, a tool-approval prompt, a timer or tool-call record, sign-in, the Update
click, Windows and macOS.

**Cursor** (`cursor-agent`; `cursor_session.rs` and `cursor_session/hook.rs`,
`agent_hint.rs`'s `sessionStart` entry, `agent_install.rs`'s
`--disable-auto-update`, `agent_relocate.rs`'s `.cursor/chats` `FolderStore`,
the resume flag in `agentCliTable.ts`). **2026.11.22-e9042b2** is the first
verified build (2026-11-25, Linux; the agent install's copy, the real login, a
scratch project folder under `tmp/verify-cli/cursor/`, 12 short billed turns on
Auto, outside Tabtivity, never live). Flags against 2026.09.28-64d2043: only
`update --channel <cursor|prod|lab>` is new. Every assumption, where it lives
and how to re-check it:

- **Version.** `--disable-auto-update --version` prints `2026.11.22-e9042b2` (one
  line). Where: `agent_versions.rs` (`VERSION_ARGV` runs it with the hidden flag
  first, `VERIFIED`, the `drift("cursor-agent", …)` test). Verify: `cargo run
  --example agent_versions --manifest-path src-tauri/Cargo.toml`.
- **Updater switch.** The hidden top-level `--disable-auto-update` is still
  accepted (the flag is not in `--help`). Where: `agent_install.rs`
  `AUTOUPDATE_OFF_ARGS`. Verify: `scripts/verify-cli/flags.sh cursor-agent
  <label> <bin>` and a launch with the flag first.
- **Where a chat lives.** `~/.cursor/chats/<md5 hex of the working folder>/<uuid>/`
  holds `meta.json` (`cwd`, `createdAtMs`, `updatedAtMs`, `hasConversation`,
  later `title`) from the launch on, and `store.db` (+ `-wal`, `-shm`) from the
  first prompt. A subagent's chat is a folder of the same store with a
  `store.db` and **no** `meta.json` (its store `meta` names `subagentInfo`).
  Every fresh launch makes an empty chat folder at once; a resume makes none;
  `/clear` makes the next one. Where: `cursor_session.rs` (`folder_chats_all`,
  `chat_in`), `agent_relocate.rs`, `agent_history.rs` (`md5_hex`). Verify:
  `CURSOR_PROBE_HOME=<home> CURSOR_PROBE_DIR=<folder> cargo test -p tabtivity
  --lib reads_a_real_cursor_store -- --ignored --nocapture` on a store the new
  build wrote.
- **The store.** `store.db` is `blobs(id, data)` (id = sha256 hex of data) and
  `meta(key, value)` with one row, key `0`, value the hex of a JSON object whose
  `latestRootBlobId` names a protobuf root: repeated field 1 = the message
  blobs in conversation order, repeated field 8 = one blob per turn (its first
  sub-message names the user step: field 1 the prompt as typed, field 25 its
  time in ms). Message blobs are AI-SDK JSON: a prompt is a `user` message
  whose text holds `<user_query>…</user_query>` (a string `content` is
  `<user_info>` or the retry's synthetic prompt), an answer the `text` parts of
  an `assistant` message (its `reasoning` text is stored empty), a tool result
  a `tool` message whose `providerOptions.cursor.highLevelToolCallResult.output`
  carries the result. `meta` changes with every message written, so the read's
  fingerprint is its root id. Where: `cursor_session.rs` (`root`, `turns`,
  `turn_prompt`, `user_query`). A new build that changes any of these shows as
  an empty Chat on the same store: `reads_a_real_cursor_store` above.
- **The retry.** This build ends every turn with `RetriableError: WritableIterable
  is closed` and retries it (also in the TUI, and in `-p`, which exits 1): the
  store gets `Your previous response was interrupted. Continue from where you
  left off.` as a user message with string content, and the answer again.
  Stepped over / collapsed in `turns` (test
  `reads_prompts_and_answers_and_steps_over_the_retry`). If a build stops doing
  it, nothing changes.
- **Diffs.** A `Write` / `StrReplace` result's `success` has `path`, `linesAdded`,
  `linesRemoved`, `diffString` (`--- a//<abs>`, `+++ b//<abs>`, hunks; a new file
  `--- /dev/null` with `@@ -1,0 +1 @@`) and `afterFullFileContent`
  (`beforeFullFileContent` when the file existed); a delete is a
  `CallDynamicTool` (`toolName` `Delete`, reached through `GetDynamicTools`)
  whose `success` has `deletedFile`, `prevContent`. A failed call has no
  `success`. Where: `cursor_session.rs` `chat_changes_of`,
  `agent_changes.rs`. Verify: the same real-store test lists the changes.
- **Tool calls (unverified).** The Chat's steps read the assistant's `tool-call`
  parts (`toolCallId`, `toolName`, `args` or `input`; a `CallDynamicTool` by its
  `args.toolName`) and the `tool` message of the same call id
  (`highLevelToolCallResult`: `isError`, `output.success` or none for a failure,
  `linesAdded`/`linesRemoved`, a shell's `exitCode`/`stdout`/`stderr`). Only the
  edit fields were seen on a real store; the tool names (`Read`, `Shell`, `Grep`,
  `Glob`, `LS`, `WebSearch`, `WebFetch`, `TodoWrite`) and argument keys are
  guesses. Reasoning parts are stored empty. Where: `cursor_session.rs`
  (`cursor_tool`, `cursor_calls`, `cursor_result`). Verify: the real-store test
  prints each step's tool, subject and facts.
- **No question tool.** Asked for `AskQuestion` the model answered "There's no
  AskQuestion tool in this session": no question entry is read. Re-check with
  a prompt asking for it.
- **Hooks.** A project-level `.cursor/hooks.json` is honoured as the home's is
  (`{"version": 1, "hooks": {"<event>": [{"command": …}]}}`). Events seen in the
  TUI: `sessionStart`, `beforeSubmitPrompt`, `afterAgentThought`, `preToolUse`,
  `beforeShellExecution`, `afterShellExecution`, `postToolUse`, `beforeReadFile`,
  `stop`, `afterAgentResponse` (`sessionEnd` in `-p`). The payload is one line
  of JSON whose first key is `conversation_id` (= the chat folder's name =
  `session_id`), then `generation_id`, `model`, … `hook_event_name`,
  `transcript_path`; `beforeSubmitPrompt` adds `prompt`. `sessionStart` fires
  **only for a fresh launch** — not on `--continue`, `--resume <id>` or `/clear`;
  `beforeSubmitPrompt` carries the chat each prompt goes into (the new one after
  a `/clear`). A hook inherits the CLI's whole environment (the tab's keys
  included); the commands the agent's shell tool runs also have
  `CURSOR_CONVERSATION_ID`, `CURSOR_AGENT`, `CURSOR_REQUEST_ID`, `AI_AGENT`, so a
  nested `cursor-agent` is told apart by it. An empty stdout is accepted. Where:
  `cursor_session/hook.rs`, `agent_hint.rs` (`add_cursor_hook`). Verify:
  `scripts/verify-cli/cursor/hooks.py <label> <bin>` (two billed prompts): each
  tab records the chat of its own prompt, a launch with no prompt, `--resume`
  and `--continue` record nothing, `--resume <id>` shows the tab's own prompt.
- **Resume.** `--resume <id>` opens that chat (history drawn) and the next
  prompt goes into the same chat (the same `conversation_id`, same folder, the
  conversation appended); `--resume <unknown uuid>` does not fail, it opens a
  fresh chat created under that id; `--continue` resumes the chat the folder
  used last, and in a folder with no chat prints `No previous chats found.` and
  **exits 1** (so `resolve` drops the flag there). A second `--resume` on an
  open chat is not refused (idle; a second writer's prompt was not tried).
  Where: `cursor_session.rs` `resolve_in` / `resumed_onto`,
  `agent_resume_pinned.rs`. Verify: `drive.py <label> <bin> <name> <folder> --
  --continue` / `--resume <id>` and read the screen.
- **Not supported.** Subagents (`no_subagent`: their chats are in the store
  with `subagentInfo.parentAgentId`, the parent's `CallDynamicTool` `Task`
  names them by `toolCallId`; not read), remote-host Chat, Windows (no hook
  script: the restore stays `--continue`), the phone's uncommitted count
  (`changed_paths`).
- **Not verified.** A second writer prompting into one chat, a `/compact`ed
  chat's root, a hostile or encrypted store (`blobEncryptionKey` is in `meta`
  and never read; a blob that is not JSON is stepped over), the Resume menu
  click, a restore after a restart in a real tab, Windows and macOS.

**2026.12.01-2cce722 (2026-12-01, Linux), beside 2026.11.22-e9042b2.** The same
assumptions, each re-checked on a copy of the agent install's build:
`hooks.py` 9/9 (two billed prompts); `tui_round.py` free screens on both
(32 of 40 frames the same, the rest version string and login nonces) and the
four billed `--paid` scenarios on the new one (shell and write approvals at 120,
60 and 42 columns, the busy row, follow-ups, Ctrl+C, the tell-instead field,
the two-line send), all read as the 2026.11.22 captures do;
`reads_a_real_cursor_store` over both stores (prompts, answers, an added
file's diff; the write outside the workspace). `--help` adds
`GROK_BUILD_API_KEY` beside `CURSOR_API_KEY`. Findings:

- **Cursor is being renamed Grok Build** (vendor docs redirect to docs.grok.com).
  The installer, download URL, binary names, `~/.cursor` and
  `~/.config/cursor/auth.json` are unchanged. `cursor-agent update` and a new
  background switch (`agent-host-switch/background-switch.ts`, gated by an
  account flag) can relink `cursor-agent` to the Grok CLI. The background one
  runs inside the auto-update the `--disable-auto-update` flag skips, so a
  fenced session does not do it; `-p` (headless) and a proxy skip it as well.
  A typed `/update` or an unflagged launch on a remote host can. Each start may
  draw `Tip: Cursor CLI is now Grok Build! Run cursor-agent update to switch.`
  **Re-check on every build:** the flag still guards `backgroundUpdateCheckFailed`'s
  block and `install.sh` still links `cursor-agent`.
- **The Chat's line reset was text** (both builds): Ctrl+A Ctrl+K in one write went in
  front of the prompt and cleared nothing. `agentInputWrites` sends Cursor the
  two keys as two writes and the headless scheduler sends them apart
  (`MobileTerminalComposer.test.ts`, `cursor/reset.py`); a store's old prompts
  lose the two bytes in the Resume menu (`cursor_session` test). A draft of
  several lines still loses only the cursor's line.
- **Warm-ups** now pass the flag too (`agent_warmup` → `apply_fence_args`).
- A Free account refuses any model but Auto and Grok (`Error: Model unavailable on
  Free`, drawn under the box, with a stray `hideIcon: true`): not read.
- Not run: a real tab, the Update click, a write inside the workspace, Windows, macOS.

**2026.12.02-5c6ebdc (2026-12-02, Linux), beside 2026.12.01-2cce722.** Fetched
from `downloads.cursor.com/lab/2026.12.02-5c6ebdc/linux/x64/` (the URL
`cursor.com/install` names), still a Cursor build: `cursor-agent` is the same
node launcher, `--help` opens `Start the Cursor Agent`, the idle screen says
`Cursor Agent` with the same Grok Build tip, the installer still links
`cursor-agent` (and `agent`) to `versions/<build>/cursor-agent`. `--help`
and every subcommand's help are identical to 2026.12.01 (only `--version`
moves). No changelog entry for it on cursor.com. The installer also (not diffed against 2026.12.01's)
reads a `grok-switch.json` record (`$CURSOR_CONFIG_DIR`, `$XDG_CONFIG_HOME/cursor`
or `~/.cursor`) and, if one exists, runs a bare `cursor-agent --version` to let a
pending switch to the Grok host finish; nothing relinks. Five billed Auto turns
(two from `hooks.py`, a Write and a StrReplace, a prompt after `--resume <id>`):
every assumption above holds. **Grok guard re-checked**: the one caller of
the background switch (`backgroundGrokSwitchFailed`) is still behind
`!disableAutoUpdate`, and the flag is still hidden. Findings:

- `hooks.py` 7/9 on a host at load 70: both misses were the launch with no prompt, closed
  at 8 s, before `sessionStart` (which lands 4-6 s in, 5.2-5.6 s measured
  three times on this load). Free launches then showed it fires on a fresh
  start and **not** on `--resume <id>` or `--continue` (no new hook line, no new
  chat folder), and a prompt after `--resume` goes into the same chat
  (same `conversation_id`, appended). `hooks.py` now waits for it.
- The store is unchanged: the same `blobs`/`meta` tables, the same `meta` keys, a
  `Write` result with `diffString` `--- /dev/null` + `afterFullFileContent`,
  a `StrReplace` with `beforeFullFileContent`; `reads_a_real_cursor_store`
  lists the prompts, answers and the add/edit changes.
- Free TUI round: 32 of 40 frames read the same as 2026.12.01; the rest are
  the login nonce and the trust page, which the 2026.12.01 label never drew (its
  home had trusted the folder) and the readers now see as a question.
- Not run: the `--paid` TUI scenarios (approvals, busy row, follow-ups) on this
  build, a real tab, Windows, macOS.

**2026.12.02-8b70b6c (2026-12-03, Linux), beside 2026.12.02-5c6ebdc.** The
agent install's `versions/2026.12.02-8b70b6c`, linked as `cursor-agent` and
`agent`: still a Cursor build (`Cursor Agent`, the same Grok Build tip). `--help`
and every subcommand's help identical (only `--version` moves). **Grok guard
re-checked**: the background switch (`backgroundGrokSwitchFailed`, `7000.index.js`)
is still behind `!disableAutoUpdate`. Five billed Auto turns (the user's OK, this
round only): `hooks.py` 9/9 (last round's `sessionStart` wait holds), a Write, a
StrReplace and a prompt after `--resume <id>` (same chat, appended);
`reads_a_real_cursor_store` lists the three prompts and answers and the add/edit
changes. `reset.py`: the split reset clears, the multi-line gap as known.
Free TUI round and frame replay: 35 frames the same; the rest are the login
nonce, the context percentage, the scratch folder's name, and `/model` listing
`GPT-6.2 Sol`/`GPT-6.1 Sol` where `Gemini 4 Carbon`/`Hydrogen` were (the account's
list, read as drawn). Not run: the `--paid` TUI scenarios, a real tab, Windows,
macOS.

**2026.12.04-3564be9 (2026-12-06, Linux), beside 2026.12.02-8b70b6c.** Fetched
from `downloads.cursor.com/lab/2026.12.04-3564be9/linux/x64/` (the URL
`cursor.com/install` names), still a Cursor build (`Cursor Agent`, the same Grok
Build tip). No changelog entry (cursor.com's newest is 2026-11-06). `--help` and
every subcommand's help identical (only `--version` moves). The installer was
rewritten terse (plain `Installing Cursor CLI <build>...`, errors to stderr), but
its download line still carries the marker (`agent_latest` reads it first), it
still links `agent` and `cursor-agent` to `versions/<build>/cursor-agent`, and
still ends a `grok-switch.json` record with a bare `cursor-agent --version`.
**Grok guard re-checked**: `backgroundGrokSwitchFailed` (`7000.index.js`) is still
behind `!disableAutoUpdate`, the flag still hidden; the hook event names and the
store's key strings are the same in the bundle. Four billed Auto turns:
`hooks.py` 8/9 at load 25-40 — the miss was tab A's `--resume <id>` frame, read
empty at 8 s; relaunched free it shows its own prompt only, with no new chat
folder and no `sessionStart` (`hooks.py` now waits for the resumed box). One
turn did a Write and a StrReplace, then a prompt after `--resume <id>` went into
the same chat (no new folder): the store is unchanged (`blobs`/`meta`, the same
`meta` keys, `success` with `diffString`, `before`/`afterFullFileContent`), and
`reads_a_real_cursor_store` lists both prompts, answers and the add/edit changes.
`reset.py` prints exactly what 8b70b6c printed. Free TUI round and frame
replay: everything reads the same but the login nonce and `/model`'s `GPT-6.2
Sol` level (`272K High`, was `Medium`: the account's list, read as drawn). Not
run: the `--paid` TUI scenarios, a question-tool prompt (the bundle's
`AskQuestion` strings unchanged), a real tab, Windows, macOS.

**2026.12.10-bbb5732 (2026-12-11, Linux), beside 2026.12.04-3564be9.** Fetched
from `downloads.cursor.com/lab/2026.12.10-bbb5732/linux/x64/` (the URL
`cursor.com/install` names; the installer differs from 12.04's only in the
build string), still a Cursor build. No Cursor changelog entry (cursor.com's
newest, 2026-12-07, is Cloud Agents; the Grok Build changelog's 2.0.6-2.0.13 is
the Grok CLI, whose `--resume=-N`, `stream-json` and `grok about` are not in
this build's `--help`). `--help` and every subcommand's help identical (only
`--version` moves). **Run free, no billed turn this round** (no stub backend, no
budget given): `tui_round.py` free screens (37 frames the same; the login
challenge differs; `/model` lists 56 models, was 55), `hooks.py --free`
(new: a fresh launch fires `sessionStart` with the same keys as 12.04,
`--resume <id>` and `--continue` fire none), `CursorAgentLive.test.ts`. **Grok
guard re-checked**: `backgroundGrokSwitchFailed` (`7000.index.js`) still behind
`!disableAutoUpdate`; `--disable-auto-update` still in the bundle. New in the
bundle: `agent-host-switch/grok-handoff.ts` (a launch on a home whose
`grok-switch.json` says `agent` was switched hands the command to the old copy
or prints that `agent` runs the Grok CLI; env `CURSOR_AGENT_GROK_HANDOFF`,
`CURSOR_AGENT_SELF_RELAUNCH`); no record exists in an agent home Tabtivity
made, so it is not reached, but it was not run with a record. The shell tool's
`CURSOR_AGENT=1` now comes from `product-env.js` (`assignProductEnv`, same
value). The store's key strings (`latestRootBlobId`, `diffString`,
`before`/`afterFullFileContent`, `subagentInfo`, `blobEncryptionKey`, the
meta.json fields) occur as often as in 12.04. **Not verified** (billed turns):
`beforeSubmitPrompt`'s payload, a store written by this build, a Write and a
StrReplace diff, a prompt after `--resume <id>`, the `--paid` scenarios.

**2026.12.15-99da7c2 (2026-12-16, Linux), beside 2026.12.10-bbb5732.** Fetched
from `downloads.cursor.com/lab/2026.12.15-99da7c2/linux/x64/` (the URL
`cursor.com/install` names; the installer differs only in the build string),
still a Cursor build. No Cursor changelog entry (cursor.com's newest, 2026-12-07,
is Cloud Agents). `--help` gains the top-level `--api-key-file <path>` (reads the
key from a file again on a session refresh; env `CURSOR_API_KEY_FILE`) and
`worker --allow-mcp-egress` / `--mcp-egress-allow` / `--hook-concurrency`; nothing
the app passes moved (`--disable-auto-update`, `-p`, `--resume`, `--continue`).
**Run free, no billed turn this round**: `tui_round.py` free screens (37 frames the
same; the login challenge nonce differs), `hooks.py --free` (a fresh launch fires
`sessionStart` with the same keys as 12.10, `--resume <id>` and `--continue` fire
none; at load 20 and with other sessions compiling, the probe's own `cargo test`
waited minutes for the build lock before the launch), `CursorAgentLive.test.ts`,
`cargo test -p tabtivity --lib cursor`/`agent_install`/`agent_latest`. **Grok
guard re-checked**: `backgroundGrokSwitchFailed` (`7000.index.js`) is still behind
`!disableAutoUpdate`, the flag still hidden. The hook event names, the store's key
strings and `CURSOR_CONVERSATION_ID`/`transcript_path` occur as often as in 12.10.
New in the bundle's blob schema: a `ReadToolSuccess` field `page_image_blob_ids`
(field 14, a `bytes` blob reference: a PDF read's page images), a tool result's
content the app does not read (non-JSON blobs are stepped over). **Not verified**
(billed turns): a store written by this build, a Write and a StrReplace diff,
`beforeSubmitPrompt`'s payload, a prompt after `--resume <id>`, a PDF read's blobs,
the `--paid` scenarios.

**2026.12.23-045d656 (2026-12-24, Linux), beside 2026.12.15-99da7c2.** Fetched
from `downloads.cursor.com/lab/2026.12.23-045d656/linux/x64/` (published
`.sha256` matches; the installer differs only in the build string), still a
Cursor build. No Cursor changelog entry after 2026-12-07. `--help` differs only
in `worker`'s text. **No login and no billed turn**: `stub_round.py` (new: the
`rewind.py` stub backend drives the TUI, both builds) covers the trust page, the
idle box and drafts, the split line reset, the `/` menu, Shift+Tab modes, the
footers, shell and write approvals at three widths, the busy row, the follow-ups
box, Ctrl+C, the tell-instead field, the two-line send, `--resume <id>` / an
unknown id / `--continue` (with and without a chat) / `/clear`, the resume list,
every hook event's payload keys (the same on both), the app's own
`beforeSubmitPrompt` script recording two tabs, and the app's store reader over
the stores it wrote. `rewind.py`'s cases all pass. Frame replay: the only
differences are login nonces and folder names. **Grok guard re-checked**:
`backgroundGrokSwitchFailed` (`7000.index.js`) is still behind
`!disableAutoUpdate`. The bundle's protobuf tables only add fields to the types
checked. New: a second store journal, `held-wal` (SQLite `vfs=unix-excl`, which
locks out other processes), for the `agent-host` session stores; a chat's
`store.db` opened by the TUI here is plain WAL and was read while the CLI held
it. **Re-check:** if Chat ever goes empty only while Cursor runs, look there.
**Not verified** (Cursor's server writes these; the stub cannot): a tool call's
message (`highLevelToolCallResult`), so the Write and StrReplace diffs and the
Chat's steps; a `/loop` shell; the `/model` rows (the stub's list draws none);
a real account.
The diffs and Chat steps were last seen on 2026.12.04-3564be9 (billed turns), so
they have their own `VERIFIED` row there; bump it only after a signed-in turn.

**2026.12.29-c9d2c23 (2026-12-30, Windows, pseudoconsole), beside
2026.12.23-045d656.** Windows zips from `downloads.cursor.com/lab/…`, published
`.sha256` checked. No reader change. `--help` differs only in `worker`'s text
(`--share-desktop` on Windows). No login: `stub_round.py` `screens`, `turns` and
`resume`, and `rewind.py`'s cases (32 checks) read the same on both; the frame
replay's differences are capture timing. **Grok guard re-checked**:
`backgroundGrokSwitchFailed` is still behind `!disableAutoUpdate`. The hook event
names, `CURSOR_CONVERSATION_ID`, `latestRootBlobId` and `held-wal` occur as often.
**Hooks on Windows**: while `hooks.json` named a `beforeSubmitPrompt` command (five
spellings tried) neither build ran it, and the prompt left the box without a
turn. The app registers none on Windows; keep it so until a build runs one.
**Not verified**: the hook payloads and the app's hook script on this build
(Linux only), and what 2026.12.23 left open above.

### TUI screens

Cursor (`cursor-agent`), verified 2026.12.29-c9d2c23 on a stub backend (first 2026.11.22-e9042b2;
a real account's approvals and busy row last on 2026.12.01-2cce722, its `/model` rows on 2026.12.15).
**Verify**: `python3 scripts/verify-cli/cursor/stub_round.py <label> <bin>` (no login) and
`python3 scripts/verify-cli/cursor/tui_round.py <label> <bin> [--paid]` (real login), then
`VERIFY_CLI=cursor VERIFY_AGENT=cursor-agent VERIFY_NEW=<label> node_modules/.bin/vitest run --config scripts/verify-cli/parsers/vitest.config.mts`
and `npx vitest run src/__tests__/mobile/CursorAgentLive.test.ts`.

- The input row is `→` (draft rows 4 columns in); the footer rows are 2 in:
  `[N task]`, `[Plan|Debug|Ask (shift+tab to cycle)]`,
  `<model [window level]> [· N.N%] [· N files edited]  [Run Everything|Auto-review]`,
  `<folder> · <branch>`. The % is context FULL. **Where**: `cursorAgent.ts`
  `readCursorFrame`, wired in `statusLine.ts` (`sessionStatus`, `inputFrameStart`).
- A turn running = the box ends in `ctrl+c to stop` (gone while a draft is
  typed; then the `⠘⠤ <Verb>  N tokens` busy row with only its tip above the
  box); the busy row is left as a ghost after the turn. **Where**: `cursorWork`,
  `agentBusy.ts` `agentWork`.
- Stop = Ctrl+C; Esc does nothing mid-turn; Ctrl+C on an idle box prints
  `Press Ctrl+C again to exit`. **Where**: `agentBusy.ts` `stopKey("cursor")`.
- Dialogs: no numbers, each row ends in its key `(y)` `(tab)` `(shift+tab)`
  `(esc or n [or p])`, or opens with `[a]`/`[q]` (trust page, `▶` marks the
  highlight). **Where**: `cursorAgent.ts` `readCursorDialog` via
  `selectPrompt.ts` `readSelectPrompt`; lamp: `prompt.ts`
  `CURSOR_APPROVAL`/`CURSOR_TRUST`. Also: Esc/n on a shell approval opens
  `Tell the agent what to do instead`; a write inside the workspace asks nothing.
- Shift+Tab (legacy backtab `ESC [ Z`) cycles agent, Plan, Debug, Ask, agent;
  the agent mode draws no row. **Where**: `agentModes.ts` CURSOR family.
- The pane has bracketed paste on (`?2004h`): the Chat's writes (Ctrl+A,
  Ctrl+K, one paste, Enter, a write each) submit a multi-line prompt whole; Ctrl+J adds a
  line. **Where**: `shared/agentComposer.ts` `agentInputWrites`. Known gap: the
  reset clears only the cursor's line.
- `/` menu command names the catalog uses. **Where**: `slashCommands.ts`
  `CATALOG.cursor` (the test holds them to the real menu).
- `/model` is `Available models` / `Filter:` / rows / `N-M of K` (unchanged
  since 2026.09.26). **Where**: `readCursorPicker`, phone only.
- Not read: the `follow-ups` queue box (`↑` edit, Esc cancel),
  `Run Everything`/`Auto-review` as a mode.

Copilot's row started at 1.0.89 (2026-09-30, from the npm package, not live): `-p`,
`--continue`, `session-state` under `COPILOT_HOME`/home, and `authTokens` /
`storeTokenPlaintext` in the runtime it unpacks into `~/.cache/copilot/pkg/`.
Re-checked live on **1.0.102 and 1.0.103** (2026-10-24) for the Reader, Diffs
and Resume (next section): `-p`, `--session-id`, `--resume`, `--continue`,
`--connect`, `login --device-code` all unchanged; `--version` still prints
`GitHub Copilot CLI 1.0.102.`; the 102→103 event schema differs only by an
added `instruction.update` event and a compaction progress field.
The row moved to **1.0.105** on 2026-10-30 (the real binary against the stub
model, 1.0.103 run beside it, no signed-in Copilot, so not a real model's
output): same flags, same `--version` shape, `--help` differing only in
`--assisted-approval`'s text. The bundled `session-events.d.ts` gained only
optional Connector labels (`serverDisplayName`,
`elicitationSourceDisplayName`), which nothing here reads. Every event type the
two runs produced has the same fields; a `session.shutdown` map keyed by uuid
differs by value only. Not exercised: 1.0.104's and 1.0.105's Fusion and Auto
model changes need a Copilot account, so the model strings they record were
not seen. `npm i @github/copilot@<v>` fetches all eight platform packages, over
seven minutes here; the `copilot-linux-x64` binary alone runs, as `COPILOT_BIN`.
Until npm finishes the file answers `Text file busy`.

Re-checked **1.0.106** (2026-11-06), the latest stable GitHub release and the
installed Linux x64 native binary. `copilot-events-probe.py` passes all 13 checks
against its loopback stub with an isolated home: new/resumed pinned session ids,
message/model fields, workspace cwd, create/edit/apply_patch diff records, and
`sessionStart` payload/source. Launch/resume/connect and `login --device-code`
flags remain present. The unpacked 1.0.106 runtime still contains `authTokens`,
`lastLoggedInUser`, and `storeTokenPlaintext` (layout inspection, no login).
An isolated 110-column tmux TUI on the same stub draws the folder-trust question,
idle composer, and create/edit approvals with the expected three choices;
`Copilot106Contract.test.ts` replays trust, idle and create-approval captures
through the production Reader and decision parsers. Existing Reader/prompt/context
suite: 56 tests pass; Rust Copilot tests: 52 pass, one ignored. Release changes
include terminal program-status reporting and model-picker column handling; no
incompatibility was found in the checked paths. Authenticated model/Fusion/Auto
pickers, actual sign-in/keyring, assisted approval, installer update, real-model
inference and desktop/phone click-through were not exercised. Tabtivity was not
started or restarted.

Re-checked **1.0.107** (2026-11-07, `npm pack @github/copilot-linux-x64`, beside
1.0.106): all 13 `copilot-events-probe.py` checks pass on both; `--help` and
`login --help` identical; the unpacked runtime holds `authTokens`,
`lastLoggedInUser` and `storeTokenPlaintext` in as many files as 1.0.106's. The
TUI on the stub (`tui.py`, folder trust, idle, create approval at 110 and 60
columns) reads the same on both. That pass found an old misreading: with the
work folder inside a git repo, row 2 says `… in this repo (<path>)` and wraps,
and Copilot draws a wrapping row with no hanging indent — the row and its
next line start under the other rows' `1.`. The reader ended the run there
and lost row 3, the only "No, and tell Copilot…". `selectPrompt.ts` now
continues a Copilot row's label on a line between its number and label
columns (`HANGLESS_WRAP_AGENT`); `Copilot107Contract.test.ts` holds it at 110
and 60 columns, and that other agents still end the run there.

Re-checked **1.0.108** (2026-11-10, `npm pack @github/copilot-linux-x64`, beside
1.0.107): all 13 `copilot-events-probe.py` checks pass on both; `--help` adds
only the help topics `input`, `mcp` and `sessions`, `login --help` identical;
the unpacked runtimes hold `authTokens`, `lastLoggedInUser` and
`storeTokenPlaintext` in as many files. `tui.py` on the stub (BYOK now
refuses to start without `COPILOT_MODEL`: "BYOK providers require an explicit
model") captured trust, idle, the create approval at 110 and 60 columns and
the Esc after it; every frame reads the same on both, the hangless wrap
included. The changelog's `-p --output-format json` session events are not
read (Tabtivity reads `events.jsonl`).

Re-checked **1.0.109** (2026-11-11, `npm pack @github/copilot-linux-x64`, beside
1.0.108): all 13 `copilot-events-probe.py` checks pass on both. `--help` is
re-sorted alphabetically but has the same 78 flags, the same text except a
longer `--usage-output-file` description (now also for `-p`); it adds
the help topics `extensions`, `lsp`, `network`, `parallel-work`, `timeline`,
`providers-local` and `providers-env`, which is the old BYOK variables page,
now marked legacy (the probe's `COPILOT_PROVIDER_*` still work). `login --help`
only reorders. The runtimes hold `authTokens`, `lastLoggedInUser` and
`storeTokenPlaintext` in as many files, plus `.copilot/skills` and
`.agents/skills`. `tui.py` (trust, idle, create approval at 110 and 60
columns, the Esc after it) reads the same on both, the hangless wrap
included. Changelog items near what Tabtivity reads: number keys in
approval dialogs after the "No, and tell Copilot" row, file-move prompts
naming both paths, URL prompts that can approve every subdomain (a choice
row the generic dialog reader takes as is), `session.usage_info.isInitial`
now only on a session's first report (not read), and a `sessionStart`
`additionalContext: null` treated as absent (the hint hook prints text).
Real sign-in, model pickers and a model's own output were not exercised.

Re-checked **1.0.110** (2026-11-13, `npm pack @github/copilot-linux-x64`, beside
1.0.109): all 13 `copilot-events-probe.py` checks pass on both. `--help` only
drops `--plain-diff`, which Tabtivity never passes; `login --help` is
identical. The unpacked runtimes hold `authTokens`, `lastLoggedInUser` and
`storeTokenPlaintext` in as many files. `scripts/verify-cli/copilot/screens.sh`
(new: trust, idle, the stub's `create` approval at 110 and 60 columns, the Esc
after it) reads the same on both, the hangless wrap included. Changelog items
near what Tabtivity reads: a session reopened with `--resume` is marked in use
at once, so a second writer is kept out; Tabtivity spawns by `--session-id`
and runs no `-p --resume` beside a tab. Enter pressed twice on a permission
prompt no longer warns. Real sign-in, model pickers and a model's own output
were not exercised.

Re-checked **1.0.112** (2026-11-16, `npm pack @github/copilot-linux-x64`, beside
1.0.110; 1.0.111 from its changelog only): all 13 `copilot-events-probe.py`
checks pass on both, with the same event types and keys in `events.jsonl`.
`--help` differs only in the wording of `--allow-tool`, `--deny-tool` and
`--disallow-temp-dir`; `login --help` is identical. The unpacked runtimes hold
`authTokens`, `lastLoggedInUser` and `storeTokenPlaintext` in as many files.
`screens.sh` reads the same on both, the hangless wrap included. Both releases
rework pasted text and an Enter pressed right after it, which is how the Chat
and the phone send a prompt. `scripts/verify-cli/copilot/chat_send.py` (new)
writes `agentInputWrites`' own bytes (Ctrl-A Ctrl-K, the message as one
bracketed paste, Enter 200 ms later) into a real Copilot: fresh, idle, two
lines, over 256 characters, and while a shell call runs. Every prompt reached
the stub model and `user.message` word for word, on both versions. A prompt
sent while a shell call runs is taken at once on both, and the call goes on as
a background shell (footer `Waiting for background shells`). Changelog items
near what Tabtivity reads: a `config.json` that cannot be parsed is no longer
replaced at startup (`copilot_auth` reads that file); follow-ups typed while
the agent works run in the order typed; a short terminal keeps an approval's
title and selected answer and scrolls its details with PgUp/PgDn (not
captured: the probe's panes are 30 and 40 rows). Real sign-in, model pickers
and a model's own output were not exercised.

Re-checked **1.0.114** (2026-11-18, the agent install's package, beside
1.0.112; 1.0.113 and 1.0.114 from the changelog: a managed
`features.browserUse` switch and unnamed fixes): all 13
`copilot-events-probe.py` checks pass. `--help` differs only in naming the
bundled `@microsoft/copilot-sdk`. `hooks.py events` fires the same events per
step on both, and `turn`'s 12 checks pass on both with the same final words.
`chat_send.py`: all five prompts arrived word for word. `screens.sh` and the
hook walks' frames read the same options, decision lamp and context; 1.0.114
draws the folder-trust question before the welcome box, which only moves its
rows. Real sign-in, model pickers and a model's own output were not
exercised.

Re-checked **1.0.115** (2026-11-24, `npm pack @github/copilot-linux-x64`,
beside 1.0.114, offline against the stub): all 13 `copilot-events-probe.py`
checks pass on both. `--help` only adds `--sandbox` and the `hooks`/`skills`
help topics, and rewords `--assisted-approval`. `hooks.py events` fires the
same events per step, and `turn`'s 12 checks pass with the same final words.
Short turns now finish before the probe's first read, so `working` shows up
only in the longer steps. `chat_send.py`: all five prompts arrived word for
word, despite the changelog's "rapidly typed lines are submitted separately".
`remote_store.py` (every case) matches `remote_transcript/copilot.rs`. The
frame replay reads the same options, asks and decision lamp. The trust question
sits ten rows higher, and a long prompt's frame caught the idle footer, not
`Working`. The unpacked runtime still holds `authTokens`, `lastLoggedInUser`
and `storeTokenPlaintext`. Changelog items near what Tabtivity reads: a
session closed before its first prompt fires no `sessionEnd` (the turn record
still names the old session after `/new`, whose `sessionEnd` does fire); Esc
on a *hook* permission prompt now stops the turn (Tabtivity's hooks never
ask); the footer shows the model and effort on resume (not read);
`-p --continue` now resumes by directory (Tabtivity pins `--session-id`).
Real sign-in, model pickers and a model's own output were not exercised.

Re-checked **1.0.116** (2026-11-26, `npm pack @github/copilot-linux-x64`,
beside 1.0.115, offline against the stub): all 13 `copilot-events-probe.py`
checks pass on both; `screens.sh`, `chat_send.py` (all five arrived word for
word), `hooks.py events` and `turn` (12 checks, the same final words) and
`remote_store.py` (every case) print the same lines with ids and times
masked. `--help` only adds `--decision`/`--choice` (one-shot decision
inference, opt-in, not used). The frame replay reads the same options, asks
and decision lamp; the context above a dialog lost the "No Copilot
instructions found" notice. Changelog items near what Tabtivity reads: the
folder-trust "Yes" no longer waits for MCP reconnects; sub-agent events gain
`occurredAt` (not read); plan approval drops its fleet choice (not read); an
`env` setting for every process Copilot starts (Tabtivity sets none).
Real sign-in, model pickers and a model's own output were not exercised.

Re-checked **1.0.117** (2026-11-27, `npm pack @github/copilot-linux-x64`,
beside 1.0.116, offline against the stub, `scripts/verify-cli/copilot/round.sh`):
all 13 `copilot-events-probe.py` checks pass on both; `screens.sh`,
`chat_send.py` (all five arrived word for word), `hooks.py events` and `turn`
(12 checks; only the leading leftover `done` comes and goes with timing) and
`remote_store.py` (every case, the two versions run one after the other) print
the same lines with ids and times masked. `--help` only rewords
`--disable-mcp-server` (now case-insensitive; not used). The frame replay
reads the same options, asks and decision lamp; the trust box only moved rows.
The runtime still holds `authTokens`, `lastLoggedInUser` and
`storeTokenPlaintext`. Changelog items near what Tabtivity reads: answering a
permission prompt keeps the composer draft; `/exit` and Ctrl+D drop queued
prompts; extra Enters on the folder-trust prompt reload plugins once; the
`/model` picker shows service notices and retiring models (not read);
permission prompts say which approvals last across a resume (the captured
option labels did not change). Real sign-in, model pickers and a model's own
output were not exercised.

Re-checked **1.0.118** (2026-12-01, `npm pack @github/copilot-linux-x64`,
beside 1.0.117, offline against the stub, `scripts/verify-cli/copilot/round.sh`,
one version after the other): all 13 `copilot-events-probe.py` checks pass on
both; `chat_send.py` (all five word for word), `hooks.py events` and `turn` (12
checks) and `remote_store.py` (every case) print the same with ids and times
masked. `turn` misses `working` in most steps on both when the machine is idle
(the 0.3 s sampling), so its nested-run check, which began at `working`, tested
nothing there; it now begins at `working` or the approval's `decision` and
fails when neither showed. `--help` is unchanged. The frame replay reads the
same options and decision lamp. The transcript now folds tool calls into one
row by default (`timelineExpansion`, Ctrl+O): a running shell call shows its
description (`◉ nested`) where 1.0.117 drew the command under it, so the
context above a dialog loses that line; the approval box still holds the whole
command. The runtime names `authTokens`, `lastLoggedInUser` and
`storeTokenPlaintext` in as many files. Changelog items near what Tabtivity
reads, not exercised: startup prompts are no longer submitted twice; a history
repair of a session another process holds open loses less; parallel tool calls
no longer hang on resume. Real sign-in, model pickers and a model's own output
were not exercised.

Re-checked **1.0.119** (2026-12-02, `npm pack @github/copilot-linux-x64`,
beside 1.0.118, offline against the stub, `round.sh`, one version after the
other, at load average 60–160 from other sessions): all 13
`copilot-events-probe.py` checks pass on both; `chat_send.py` (all five word
for word), `hooks.py events` and `turn` (12 checks) print the same with ids,
times and the 0.3 s `working` samples masked; `remote_store.py` reads the same
store, locks and append-only log on both once rerun (its first runs missed
the turn in `resume` on 1.0.118 and in `homeonly` on 1.0.119: the prompt went
in before the CLI was ready). `screens.sh` failed on both versions under that
load for the same reason, the Esc then answering the trust question; it now
waits for each screen instead of sleeping. `--help` is unchanged; `help
environment` adds `OSC7577_TOKEN` (Program Resume Protocol: a terminal that
sets it gets `copilot --resume=<id>` run after it restarts; nothing here sets
it, and Copilot strips it from tools and hooks), `help config` adds
`sessionDirectoryTool` (off by default: `change_session_directory` moves the
tools' directory mid-session; the session folder stays where it is). The frame
replay reads the same ask, options, decision lamp and trust box; the row above
a pending approval is now `! Create a.txt · awaiting approval` where 1.0.118
drew `◉ Creating a.txt` (no reader keys on it). The runtime names `authTokens`,
`lastLoggedInUser` and `storeTokenPlaintext` as often; a fake
`COPILOT_GITHUB_TOKEN` is read and refused the same way by both, with no stored
login. Changelog items near what Tabtivity reads, not exercised: prompts no
longer appear twice while history loads; a resumed session no longer
duplicates messages after a full disk; `/clear` during a prompt hook puts the
prompt back; plugin hooks run in an untrusted folder (folder trust still gates
repository hooks); a permission prompt behind `/tasks` now says it is waiting.
Real sign-in, model pickers and a model's own output were not exercised.

Re-checked **1.0.121** (2026-12-04, `npm pack @github/copilot-linux-x64`,
beside 1.0.119 rerun, offline against the stub, `round.sh`, one version after
the other, low load; 1.0.120 read in the release notes): all 12 checks pass on
both; `chat_send.py` all five word for word (`busy` among them: the notes'
"Enter steers the first prompt's turn" did not change what arrived);
`hooks.py events` and `turn`, `remote_store.py` and the session store print
the same with ids and times masked (the nested run's records sampled without
a `working` in between, both ending `done`). `--help` adds `--blind`,
`--extension-preload` and an `agents` help topic (Tabtivity passes none). Frame
replay: 46 the same; the rest the trust box's path wrapped at another column
and two startup notices in the other order — every ask, option and lamp reads
the same. Changelog items near what Tabtivity reads, not exercised: recovery
from authorization errors after a plan change without a new sign-in, `-p`
no longer exiting before a background agent's final reply, Ctrl+C/SIGTERM
during startup exiting 130/143. Real sign-in, model pickers and a model's own
output were not exercised.

Re-checked **1.0.122** (2026-12-08, `npm pack @github/copilot-linux-x64`,
beside a 1.0.121 rerun, offline against the stub, `round.sh`, one version after
the other; the only release since 1.0.121): all 12 checks pass on both;
`chat_send.py` all five word for word; `hooks.py events` and `turn`,
`remote_store.py` and the session store print the same with ids, pids and
times masked (the `modelfail` step sampled `done` without a `working` in
between, as 1.0.121 did in an earlier run; every step ends where it should).
`--help` and `--version` differ only in the version; the runtime names
`authTokens`, `storeTokenPlaintext`, `lastLoggedInUser` and
`COPILOT_GITHUB_TOKEN` as often as 1.0.121's. Frame replay: 46 the same; the
rest the trust box's and the approval's path wrapped at another column (the
label is longer) — every ask, option and lamp reads the same. New in
1.0.122: a permission box taller than the terminal draws `↓ N more lines below
· pgdn/space to scroll` above its question. `screens.sh` now also walks a
30-line `create` at 110x14 (`long`, `longenter`): both versions draw only
`❯ 1. Yes`, so the Reader's dialog reader finds no question there (an old gap
at that height, not a regression), and Enter approves on both without a
scroll. Changelog items near what Tabtivity reads, not exercised: `Waiting for
background shells` status, `/resume` with a short session id before a first
message, numbered checklist rows, `/restart` keeping `/limits` credit caps,
a reconnecting notice. Real sign-in, model pickers and a model's own output
were not exercised.

Re-checked **1.0.123** (2026-12-09, `npm pack @github/copilot-linux-x64`,
beside a 1.0.122 rerun, offline against the stub, `round.sh`, one version after
the other; the only release since 1.0.122; 1.0.124 is prerelease on npm): all
13 `copilot-events-probe.py` checks pass on both; `chat_send.py` all five word
for word; `hooks.py events` and `turn` (12 checks), `remote_store.py` and the
session store print the same with ids, pids, sizes and the 0.3 s `working`
samples masked (one `/new` run listed `sessionStart` after the prompt's
`userPromptSubmitted`; two reruns per version fire it first, so that was load,
not a change; the turn hook drops an event whose `sessionId` is not the
record's, so an order flip would lose that prompt's `working`). `--help`,
`login --help` and `--version` differ only in the version; the runtime
names the token markers as often. **Changed: the footer while only background
shells run** reads `● Waiting for background shells · 65 B` with no
`ctrl+c interrupt` (1.0.122 drew it, and Ctrl+C did nothing there on either:
`stop.py shells`). So `busyRow` no longer fires (the pane reads idle, no Stop,
as it should) and `copilotFooter` had lost the model: it now knows the row
(`WAITING`, `StatusLineCopilot.test.ts`, `CopilotReader.test.ts`). A tool call
that runs, with the hint, still reads busy and Ctrl+C returns the idle footer
(`stop.py ctrlc`); one Esc on an approval answers it (`stop.py esc1`). **New
dialog shape: `Allow path access`** (a shell call reading outside the folder,
`pathaccess.sh`) now shows the command and its description above the path; the
three answers and the ask read the same, and the context above the question
gains the command. The 110x14 clipped approval from 1.0.122 (only
`❯ 1. Yes` is drawn) lit no decision lamp: `looksLikeDecisionPromptStripped`
now takes the `↓ N more lines below · pgdn/space to scroll` hint, the
question and the pointer on `1. Yes` as a menu (`Copilot123Contract.test.ts`,
on the real frame's text); the Reader still reads no question there (one
visible answer, `MIN_OPTIONS` is 2, a card would hide No), proposed not done.
Changelog items near what Tabtivity reads, not exercised: Esc once cancels an
approval even with a timeline row focused; Ctrl+C in Autopilot between turns
stops the request; `/resume` with a short id before a first prompt, and why a
session cannot be loaded; the `/model` picker's Tab and arrow hints and its
bold context window; a notice when `/ask` or `/btw` is open and Copilot needs
an answer; Ctrl+X then X dismisses Fusion and Auto hints; `copilot -p` shows
failed tools; Assisted Permissions asks less for routine actions and more for
unnamed remote hosts and credential stores. Real sign-in, model pickers and
a model's own output were not exercised.

Re-checked **1.0.124** (2026-12-11, `npm pack @github/copilot-linux-x64`,
beside 1.0.123, offline against the stub, `round.sh` plus `stop.py`,
`pathaccess.sh` and `ask.sh`; the only release since 1.0.123): all 12 checks
pass; `--help`, `login --help`, `help` and `--version` differ only in the
version; the session-events schema gains only ephemeral or internal data
(`next_action_prediction.changed`, `fusion_follow_up.started`, compaction and
transport-error metrics), none of the events the store reader takes; the
runtime names `authTokens`, `lastLoggedInUser`, `storeTokenPlaintext` and
`COPILOT_GITHUB_TOKEN` as often. The footer, `Waiting for background shells`
(no `ctrl+c interrupt`, Ctrl+C does nothing), the `ctrlc` stop and the Esc on
an approval read as in 1.0.123. **Changed: a long `ask_user` question**
(`ask.sh`): 1.0.123 drew all of it and scrolled to its tail, leaving only the
selected answer (`❯ Alpha`, no card); 1.0.124 keeps the answers on screen
(`Copilot needs information.`, the question's first lines, `↓ N more lines
below · pgdn to scroll`, then every answer, `↑ N lines above · pgup` after
Page Down), also at 110x14 (two answers of four), so the Reader now reads the
form as a question (`Copilot124Contract.test.ts`). The question's own tail and
`Pick one?` sit in the part a Page Down reveals, so the card shows the
`choice:` title and the head or tail of the text, not all of it. Under load
`hooks.py turn` saw no `working` word and failed `deny` and the nested check
once; rerun alone it passes as 1.0.123 does (the same timing noise as 1.0.121).
`/new` fired `sessionStart` before `userPromptSubmitted` (1.0.123 listed them the
other way in one run: both orders were seen before); the new session's
`events.jsonl` was still absent when `remote_store.py` dumped its tree under
load, and present with the same records after. Changelog items near what
Tabtivity reads, not exercised: `/resume` no longer lists an unnamed session
closed unsent after a mode, permission, folder or session-start hook change;
finished background commands no longer show as running after a resume; failed
tool calls, refusals and content-filter notices in `copilot -p`; the
`ci-status` statusline item polls GitHub every two or ten minutes; Assisted
Permissions asks less (read-only MCP calls, Git commits, session files);
`--fusion-tier`/`--auto-tier` in ACP mode; voice answers to a question and
`voice.language`. Real sign-in, model pickers and a model's own output were
not exercised.

Re-checked **1.0.125** (2026-12-11, `npm pack @github/copilot-linux-x64`,
beside the same day's 1.0.124 run, offline against the stub, `round.sh` plus
`stop.py`, `pathaccess.sh` and `ask.sh`; the only release since 1.0.124): all
six probes exit 0 and all 12 checks pass; `chat_send.py` all five word for
word; `stop.py` prints the same; `remote_store.py` the same (pid as the
`inuse.<pid>.lock` text, `open-sessions-state.json` with `refreshedAt` per open
session, both emptied on `/exit`; its `pinned` dump is now cut at 12000
characters, since 4000 hid `lock_contents` once the `/new` session's folder
filled in). The runtime names `authTokens`, `storeTokenPlaintext`,
`lastLoggedInUser` and `COPILOT_GITHUB_TOKEN` as often; the session-events
schema gains only the ephemeral `session.fusion_route_context_prepared` and
model-call failure telemetry. Frame replay: 59 the same; the rest differ only
by the scratch folder's name in a path or the trust dialog's row on screen
(10 rows up in one run, down in another), with the same ask, options and
context. `--help` changes wording only: `--continue` now resumes this
repository and branch's newest session first (a local tab pins
`--session-id` and drops it, `copilot_session::resolve`; a remote tab keeps
it), `--assisted-approval` is for non-interactive runs, `--bash-env` is saved
to settings. `login --help`: without a usable credential store Copilot now asks
before writing the token as plain text and, with no terminal, saves nothing
and exits 1; with `storeTokenPlaintext` true it writes the file without asking,
which is the setting a fenced tab's home carries (`copilot_auth.rs`), so the
keeper's harvest is unchanged (not run with a real login). Changelog items
near what Tabtivity reads, not exercised: `copilot sessions list [--json]`;
pasting into a question dialog's answer field with Ctrl+V; on short terminals
the sandbox bypass prompt shows the command before the warning; a shell
command moved to the background by a mid-turn message; MCP servers from
repository plugins and project agents no longer reach stored MCP secrets;
authenticated remote clients may create sessions on a CLI host by default.
Real sign-in, model pickers and a model's own output were not exercised.

**1.0.126 not verified** (2026-12-15, Windows host without tmux or WSL, so none
of the `round.sh` probes could run; `npm pack @github/copilot-win32-x64@1.0.126`
beside 1.0.125 under `tmp/verify-cli/copilot/bin-<v>/`, both print their
version): `--help` and `login --help` are identical apart from the version. The
changelog item that can touch the reader: a permission prompt that must be
scrolled to the end before approving draws its Yes like an unavailable answer
until the end is reached, and the mouse wheel over it scrolls (check
`selectPrompt.ts` and the Chat/phone approval card against a long `create`
frame, `screens.sh long`). Also unchecked: `reasoningSummary` setting, GPT-6.3
Astra in the picker, `/model` keeping the saved default's effort, `/user
switch` logout, sandbox `GH_CONFIG_DIR` isolation. The verified row stays 1.0.125.

Re-checked **1.0.127** (2026-12-16, `npm pack @github/copilot-linux-x64`, beside
1.0.125, offline against the stub, `round.sh` plus `stop.py`, `pathaccess.sh`,
`ask.sh` and the new `scroll.sh`; it covers 1.0.126 too, the Windows-only look
above could not run those): all six probes exit 0, all 12 events/turn checks and
`chat_send.py` pass; `--help` and `login --help` differ only in the version;
`stop.py` prints the same; `remote_store.py` the same; the runtime still names
`authTokens`, `storeTokenPlaintext`, `lastLoggedInUser`, `copilotTokens` and
`COPILOT_GITHUB_TOKEN` (`runtime.node`: 3 each version; `COPILOT_AGENT_SESSION_ID`
still read by the shell tool's environment). Frame replay: 69 the same, the rest
only by scratch paths, the random tip or the trust row's place. Under load
`hooks.py turn` missed the `working` word on both versions in different steps
(sampling); alone, 12 of 12 pass on each. **1.0.126's scroll-locked prompt**: only
a shell command's approval is locked (`↓ 29 more lines below · pgdn/space to
view before approving`: Enter does nothing, on 1.0.125 too); 1.0.126+ draws the
Yes plain instead of highlighted until then, the text and the pointer glyph are
the same, so no reader changes. A 30-line `create` is not locked on either
version (Enter answers it unscrolled). **Fixed (old gap, both versions):** the
decision lamp read the clipped shell approval, and any clipped one after a Page
Down (`↑ 8 above · ↓ 21 more lines below · pgdn/space to view before approving`,
`… · pgup/pgdn to scroll`), as no dialog; `COPILOT_CLIPPED_APPROVAL`
(`lib/agents/prompt/prompt.ts`) now takes all three hints
(`Copilot127Contract.test.ts`). Not covered: at 110x9 the box hides the hint
too, and only `Do you want…` over `❯ 1. Yes` is left (lamp off, as before).
Changelog items near what Tabtivity reads, not exercised: `reasoningSummary`;
GPT-6.3 Astra in the picker; `/model` keeping the saved default's effort;
`/user switch` logout; `--yolo` with a failed managed-settings refresh; ACP
sessions asking before read-only shell commands; approving a tool dismissing
other pending prompts it covers (a Chat card may go stale: check live); `/add-dir`
kept across `/clear`, `/new`, `/resume`; sandbox `GH_CONFIG_DIR` always isolated;
Backspace after a pasted path. Real sign-in, model pickers and a model's own
output were not exercised.

Re-checked **1.0.128** (2026-12-17, `npm pack @github/copilot-linux-x64`, beside
1.0.127, offline against the stub, `round.sh` plus `stop.py`, `pathaccess.sh`,
`ask.sh`, `scroll.sh` (default, `VERIFY_TOOL=bash`, `VERIFY_ROWS=9`) and the new
`assisted.sh` and `help_topics.py`): all six probes exit 0, all 12 events/turn
checks and `chat_send.py` pass (`hooks.py turn` samples `working` in a different
step than yesterday's run, as before); `--help` differs in the version and the
`--attachment` wording (audio now allowed, non-interactive only), `login --help`
not at all; `help config`/`environment` differ by one model name and the plugin
variables; `stop.py`, `pathaccess.sh`, `scroll*.sh` print the same, `ask.sh`
only in the branch marker; `remote_store.py` the same (lock text is the pid).
The unpacked runtime names `authTokens` (2), `storeTokenPlaintext` (3),
`lastLoggedInUser` (1), `copilotTokens` (1), `COPILOT_GITHUB_TOKEN` (3) and
`COPILOT_AGENT_SESSION_ID` (2) as often as 1.0.127. Frame replay: 74 the same;
the rest differ only by the scratch folder's name, the trust row's place, or the
moment a capture was taken (`chat_send` after Enter caught the finished turn).
`COPILOT_CLIPPED_APPROVAL` still holds on the 110x14 `scroll`/`scroll-bash`
frames (lamp on, `Copilot127Contract.test.ts`); the 110x9 case is dark on both
versions, as noted for 1.0.127. **`assisted.sh`** (new): under BYOK `/model` opens
the settings pane, not a picker; `/permissions` option 2 enables Assisted
Permissions, and a compound shell call reading outside the folder draws the
`Approval check` row and the `Allow path access` box with `No (Esc)` and
`ctrl+e explain`, identically on 1.0.127; the app reads it as a three-answer
question with the lamp on (`Copilot128Contract.test.ts`). Not covered: the judge
never answered (the stub is no judge: "Automatic review failed; no verdict
received"), so 1.0.128's summary of a long or compound command in that prompt
and "no second prompt after approving a shell command outside the workspace"
were not drawn. Changelog items near what Tabtivity reads, not exercised:
Agent Plugins 1.1 (portable hooks and skills; the app's own turn/session hooks
fired as before); the `/model` picker's loading and retry state (needs a
signed-in account); `!` shell commands waiting before a background completion
(the footer's `Waiting for background shells`, `stop.py shells`, is unchanged
for model-started shells); non-PNG clipboard images; audio attachments; org
setting for the saved model; model-retired fallback; `copilot` entering the
alternate screen under device policy; remote sessions following the host's
policies. Real sign-in, model pickers and a model's own output were not
exercised.

Re-checked **1.0.129** (2026-12-20, `npm pack @github/copilot-linux-x64`, beside
1.0.128, offline against the stub, `round.sh` plus `stop.py`, `pathaccess.sh`,
`ask.sh`, `scroll.sh` (default, `VERIFY_TOOL=bash`, `VERIFY_ROWS=9`),
`assisted.sh`, `help_topics.py`, `inject.py`): all six probes exit 0 once
`hooks.py turn` is rerun (its first run could not build the app's hooks: another
session's half-edited `MarkupRequest` broke the lib test build; rerun, 12 of 12
pass), `chat_send.py` all five word for word, `inject.py` unchanged (JSON
`additionalContext` reaches the model on `postToolUse` and `userPromptSubmitted`,
a bare word does not); `--help` and `login --help` differ only in the version;
`stop.py`, `pathaccess.sh`, `scroll*.sh` print the same; `remote_store.py` the
same; the runtime names `authTokens`/`copilotTokens` (1 file each),
`storeTokenPlaintext` (2), `lastLoggedInUser` (1), `COPILOT_GITHUB_TOKEN` (3) and
`COPILOT_AGENT_SESSION_ID` (4) as often as 1.0.128; an app-shaped `settings.json`
(`storeTokenPlaintext`) and a commented `config.json` draw no settings warning
(`1.0.129` now warns on invalid settings and exits 1 non-interactively on
malformed JSON). `sessionStart` and `userPromptSubmitted` fire within 10 ms with
the process of `sessionStart` started first; the dump file's order of the two
raced in this run (the app's hooks do not depend on it). `help permissions`
documents `/add-dir <dir> --save`, `/list-dirs`, `/remove-dir` (saved in
`~/.copilot/permissions-config.json` of the scope's home). Frame replay: 80 the
same; the rest differ by scratch paths, the banner row above a prompt, times or
the moment a capture was taken. **One real change:** a path-access approval whose
paths are folders (the `assisted.sh` compound call; a single file keeps three
answers) gets a "Saving grants future sessions read and write file access to
these folders ..." paragraph and a fourth answer after `No (Esc)`, `4. Yes,
always allow access to these folders in this repository`; the readers and the
lamp take it as written (`Copilot129Contract.test.ts`). Changelog items near
what Tabtivity reads, not exercised: project skills from `.copilot/skills/` and
MCP servers from `.copilot/mcp-config.json` in trusted workspaces (the CLI's own
folder-trust question gates it, inside the fence); `copilot sessions list`
table; Fusion progress while the timeline is collapsed; MCP sign-in waiting
notices; the `Computer Use`/`sandbox.computerUseBypass` setting; the resume
command printed on exit reflecting the active permissions. The judge's verdict
was not drawn (stub). Real sign-in, model pickers and a model's own output were
not exercised.

**`/model` picker** (2026-12-15, 1.0.125 signed in, isolated `COPILOT_HOME`
holding a copy of a tab's `config.json`, captured through a ConPTY driver
since this host has no tmux; nothing was picked but one session-only Copilot
Fusion): the Chat chip and the phone sheet had never listed it. It is no
numbered dialog: a scrolling table under group headings (`Local and
self-hosted`, `Recommended models`, `Other models`, `Unavailable models`) with
`Tier` and `Context  Reasoning  Status` column titles, a `❯  Search models…`
field and wrapped `↑/↓ to navigate · … · esc to cancel` hints under it, no row
numbers and no count of hidden rows. It opens on its first row (Copilot
Fusion), not on the session's model (`✓`); ↓ wraps after the last row (43 on
this account); the window scrolls only once the highlight passes its edge; the
top row's group heading stays drawn above the window; the highlighted row adds
a second context window and `←/→` round its effort. A row of only the
scrollbar separates groups and reads as a rule (`afterRule`). Under BYOK (the
probes' stub) `/model` is `Unknown command`, so `screens.sh` cannot draw it.
Reader: `mobile-web/src/terminal/copilotPicker.ts`, put together by
`OpenCodePickerWalk` with `COPILOT_WALK`; a tap walks the highlight and presses
Enter when the frame shows it there (none on an Unavailable row). Frames:
`src/__tests__/fixtures/copilot125Picker.json` (local model names replaced),
held by `CopilotModelPicker.test.ts` and `CopilotSessionPicker.test.tsx`.

The `tabtivity-send` hint (`services/agent_hint.rs`, 2026-10-01) leans on each
CLI's session-start context channel; re-check it on update. Gemini, Qwen,
Auggie, CodeBuddy: `settings.json` `hooks.SessionStart[].hooks[]`, stdout JSON
`hookSpecificOutput.additionalContext` (Gemini requires stdout to be JSON only).
Droid: `~/.factory/hooks.json` with the events at the top level, plain stdout.
Cursor: `~/.cursor/hooks.json` `hooks.sessionStart[]`, `{"additional_context"}`
(its forum reports the context dropped on some first messages). Copilot: every
`*.json` in `~/.copilot/hooks/`, the `bash`/`powershell` command printing
`{"additionalContext"}` — probed live on 1.0.88 (2026-10-01). Vibe (2.25 had
`pre_tool`/`post_tool`/`post_agent` only; 3.1.2's `session_start` fires in
the TUI, whether its output reaches the model is unchecked) and OpenCode (no start hook outside
the experimental plugin API) get instructions instead: a marker block in
`~/.vibe/AGENTS.md`, and for OpenCode `<state_dir>/hooks/tabtivity_agent_hint.md`
in `~/.config/opencode/opencode.json` `instructions` (its global `AGENTS.md`
would shadow the `~/.claude/CLAUDE.md` fallback). All but Copilot are from the vendors'
docs, not live.

"Reads the project's `AGENTS.md`" (new projects scaffold no `CLAUDE.md` /
`GEMINI.md` pointer; re-check yes/no per CLI on update, table in
`docs/done/scaffold_files_plan.md` §3a). Two CLIs do not by default, so
`agent_hint::register_in_home` sets it in Tabtivity's own agent homes, after
the global layer: **Gemini** `~/.gemini/settings.json` `context.fileName`
(string or array; `["GEMINI.md","AGENTS.md"]` union, the user's entries kept,
the first name is where `save_memory` writes), **Aider** `~/.aider.conf.yml`
`read:` (string or list, resolved against the cwd; a project without
`AGENTS.md` only prints "Read-only file … does not exist. Skipping." per
`aider/coders/base_coder.py`, read 2026-11-13, not live: no real Aider is
installed here to run `verify-cli` on). Re-check the key names and that the
default file lists did not change. Native readers (nothing to set): Codex,
Antigravity, Vibe, Kiro, Cline, OpenCode, Cursor, Copilot, Droid, Grok, Qwen
(since 0.11.1), Auggie, Kilo, Junie, Goose, Pi, Crush, Amp, Kimi, Qoder; Claude
only when no `CLAUDE.md` sits in or above the project; CodeBuddy only without a
`CODEBUDDY.md`. No way found: Plandex, SWE-agent, mini-SWE-agent, Continue,
OpenClaw (own workspace file by design); Muse unverified.

The `tabtivity-send` skill (`agent_hint::SKILL_DIRS`, 2026-11-08) leans on
each CLI's user-skill folder, found by searching the installed builds, not
live: Claude 2.1.319 `~/.claude/skills`, OpenCode 2.2.6 `~/.claude` and
`~/.agents` skills, Codex 0.167.0 `$CODEX_HOME/skills` and `~/.agents/skills`,
Copilot 1.0.107 `~/.copilot/skills` and `~/.agents/skills`; Antigravity 1.5.16
`~/.gemini/config/skills` and `~/.agents/skills` (run offline 2026-11-24: `/skills`
lists it and the request to the model carries its description; its built-ins
live in `~/.gemini/antigravity-cli/skills`). On update re-check
the folder, that the frontmatter is still `name` + `description` only, and
that the skill is listed once. A CLI that starts reading user skills joins
`SKILL_DIRS`, unless it reads one already listed.
The global layer imports the user's `~/.agents/skills` (`agent_global`
`IMPORT_DIRS`) for the CLIs that read it; Claude 2.1.319 does not (it only
offers to import from it into `.claude/skills`). If Claude starts reading it,
the send skill's `.claude/skills` copy would show twice there.

A fenced tab resumes only if its session store is mounted into the fence:
`sandbox::agent_home_mounts` lists each continue-last agent's store (OpenCode
`~/.local/share/opencode`, Qwen `~/.qwen/projects`, Copilot
`~/.copilot/session-state`, Cursor `~/.cursor/chats`, Vibe `~/.vibe/logs`;
Antigravity rides on `~/.gemini`). A CLI that moves its store breaks resume
silently — re-check the path on update.

Copilot's fenced sign-in (`services/copilot_auth.rs`) depends on its config
layout: a `/login` with `storeTokenPlaintext` on writes the token to
`~/.copilot/config.json` under `authTokens` (earlier 1.0.88 runtimes:
`copilotTokens`; 0.0.x: `copilot_tokens`), keyed
`"<host>:<login>"`, beside `lastLoggedInUser`; Copilot reads
`COPILOT_GITHUB_TOKEN` before any stored login. Checked against 1.0.88; the
`authTokens` / `storeTokenPlaintext` markers are in the 1.0.102, 1.0.103 and
1.0.105 runtimes too (`strings … runtime.node`, 2026-10-24 and 2026-10-30). If a
release moves the token, fenced tabs go back to asking for a login each time
(nothing breaks). Check with `strings` on
`~/.cache/copilot/pkg/linux-x64/<ver>/prebuilds/linux-x64/runtime.node | grep
-E 'authTokens|storeTokenPlaintext'` and
`cargo test --manifest-path src-tauri/Cargo.toml copilot_auth`.

**Copilot's session store and the Reader** (`services/copilot_session.rs`,
`agent_changes` `Store::Copilot`, `agent_chats`, the hook in `agent_hint.rs`;
desktop only). Run `python3 scripts/copilot-events-probe.py` after an update:
it drives `copilot -p` against a local stub model (BYOK, isolated HOME, no
login, no quota) and fails on any of the following, which is what the code
assumes (1.0.102 and 1.0.103 pass, 2026-10-24; 1.0.105, 2026-10-30):

- `--session-id <uuid>` creates the session on first use and resumes it after
  (a `session.resume` record in the same `events.jsonl`), so every Copilot tab
  is spawned with its own tab uuid instead of `--continue`; the log appears
  with the first prompt, not at start. `~/.copilot/session-state/<uuid>/` holds
  `events.jsonl` and `workspace.yaml` (`cwd: <path>`, plain or quoted).
- `user.message.data.content`, `assistant.message.data.{content,model,
  toolRequests}`, `session.model_change.data.{newModel,reasoningEffort}`,
  `session.usage_info.data.currentTokens`; a subagent's events carry
  `data.parentToolCallId` and are left out of the chat. `bash` and `task`
  `tool.execution_start` give the running-shell and subagent cards until their
  `tool.execution_complete`.
- Diffs: `tool.execution_complete` with `success`, `fileEdits[{path,kind:
  create|edit|delete}]` and `result.detailedContent`, a git-style diff with one
  `diff --git a/<path-without-leading-slash> b/…` section per file, in
  `fileEdits` order. Claude-family models edit with `create`/`edit`, GPT-family
  ones with the freeform `apply_patch` (several files per call); both record
  the same way. Shell-made changes are not in any of it.
- The `sessionStart` hook (`~/.copilot/hooks/*.json`) gets `{sessionId, source:
  new|resume, cwd, initialPrompt, timestamp}` — once per session, with its
  first prompt. The hint script records `sessionId` under the tab's key, so a
  `/new` or an in-CLI `/resume` is followed on the next spawn. A `copilot` run
  nested under a Copilot tab inherits the tab's variables and would move the
  record: probes unset `TABTIVITY_TAB_UID` (and the old-prefix one). One the
  tab's agent starts from its own shell tool also inherits
  `COPILOT_AGENT_SESSION_ID` (1.0.112 sets it, to the parent's session, for
  its tools' commands): the hint and the turn hook record nothing then.
- **Turn hooks** (`copilot_session/turn.sh`, its own
  `.copilot/hooks/tabtivity-turn.json`, gated on `TURN_HOOKS_SINCE`). Run
  `python3 scripts/verify-cli/copilot/hooks.py events <label> <bin>` for
  what fires, then `… turn <label> <bin>` for the words and the nested check.
  1.0.112 (2026-11-16, offline; 1.0.114 the same, 2026-11-18; 1.0.115, 2026-11-24): the tab variables reach hooks; every payload
  starts with the event's `sessionId`; a prompt fires `userPromptSubmitted`
  (`userPromptTransformed`), a tool `preToolUse`, then `postToolUse` or
  `postToolUseFailure`; an approval `permissionRequest` then `notification`
  `notification_type: permission_prompt`, an `ask_user` form `notification`
  `elicitation_dialog`; a turn ends with `agentStop` (`stopReason`), or after
  a failed model call with `errorOccurred` `errorContext: model_call` and no
  `agentStop` (once for a 400, once per retry for a 500, all
  `recoverable: true`); Esc on an approval fires nothing at all; a subagent
  fires `subagentStart`/`subagentStop` with the parent's id and its own
  `userPromptSubmitted`/`agentStop` with the subagent's id; `/compact` fires
  `preCompact` (`trigger`) only; `/new` fires nothing until the next prompt's
  `sessionStart`; `/exit` fires `sessionEnd` for the new session, then for
  the one `/new` left. If a release changes a payload's first `sessionId`,
  the notification types or the nested variable, the tab falls back to the
  terminal-output reading or (nested) a nested run moves its marks.
- Screen (1.0.103 drawn through xterm from a pty capture, alt screen, a
  `[Current] Sessions Issues Pull requests Gists` tab row on top): echoed
  prompt `❯ text  HH:MM`, a boxed `❯` input between two rules, the footer
  `← open sidebar · Interactive · Manual Approval · …` with the model at its
  right end; while working the footer's first cell is a cycling glyph, the verb
  and `esc esc edit prompt` (`agentBusy.BUSY_HINT`); an approval is a rounded
  box with `Do you want to run this command?` and `❯ 1. Yes / 2. … / 3. No, and
  tell Copilot what to do differently`, read by the generic dialog reader. The
  composer's Ctrl-A Ctrl-K, bracketed paste and Enter work as they do for the
  other CLIs. The footer's model and mode are not read off the screen (the
  facts row takes the model from the log).
- 1.0.105 in a private tmux pane, beside 1.0.103 on the same stub: the idle,
  working, approval, `/context` and resumed screens match apart from the random
  tip, and `readReaderLive` over the captures reads them as above. So does
  `readContextUsage` once the rows go through `readableScreen`, which takes off
  the `┃` scrollbar a long screen draws at the right edge; raw rows read as no
  card. Screens are not read by the `-p` probe, so drive one after an update.
- Assisted Permissions, out of experimental mode since 1.0.104, is `/permissions`
  option 2. The footer then says `Assisted Permissions`, an approval gets an
  `Approval check` row above its box, a third answer `No (Esc)` and
  `ctrl+e explain this escalation` in its key hints; the generic dialog reader
  takes all three answers, and the `Select Permission Mode` menu as a question
  with its three modes. `--assisted-approval` and `COPILOT_ASSISTED_APPROVAL`
  refuse an interactive start with exit 1 (1.0.103 too); Tabtivity sets neither.
- A cached update is used when `COPILOT_AUTO_UPDATE` is not `false`
  (`agent_install` sets it for installs), so a probe HOME that auto-updates runs
  a newer release than `--version` prints.

**OpenCode's session plugin** (`services/opencode_session.rs`) assumes, of
the V1 plugin API (`@opencode-ai/plugin` 1.18.32 types, not run live): a
`file://` entry in `opencode.json` `plugin` is imported as a module whose
exported functions are plugins; the `chat.message` hook gets `{sessionID}`
for every prompt, a `task` subagent's too; `session.*` events carry
`properties.info.{id,parentID}`; `opencode --session <id>` opens that
session. If a release breaks one, tabs record nothing and fall back to
`--continue` / a fresh start (no error). Check: prompt in two OpenCode tabs
of one folder, then `cat <state_dir>/live_sessions/<project>/<uid>` per tab.

**OpenCode's turn record** (the same plugin, `<uid>.turn`). Run
`python3 scripts/verify-cli/opencode/hooks.py events <label> <bin> <port>`
for the events, then `… turn …` for the words and the nested check.
2.2.7 and 2.3.0 (2026-11-16, offline, `--standalone`): `ctx.event.subscribe()`
is an async iterable of `{type, data}`; the prompt hook fires per prompt, a
child's too (its session has a `parentID`); an approval is `permission.asked`
then `permission.replied` (`reply: once|always|reject`), a question
`form.created` then `form.replied` / `form.cancelled`; a run ends with
`session.execution.succeeded`, `.failed` (a failed model call, after the
`retry` hook) or `.interrupted` (a rejection); every event carries
`data.sessionID`, a child's its own. The shell tool's environment is a
per-session copy, not the plugin's `process.env`, so the claim reaches it
only through `ctx.shell.hook("create.before")` (`input.env`); before that a
nested `opencode run` moved the tab's session record. 1.x (from the 1.19.5
binary's strings only, never run): `event` gets `{type, properties}` with
`session.idle`, `session.status`, `session.error`, `permission.asked` /
`replied`, `question.asked` / `replied` / `rejected`; the shell tool's
environment is `process.env` plus the `shell.env` hook.

**OpenCode 1.x dropped (2026-11-25).** Every launch, the session plugin, the
store reader, token stats, API-key routing and the phone's mini parser assume
OpenCode 2; nothing probes the version first. A 1.x binary still installed is
not refused: the daily update check offers 2.x (`agent_latest`, `@opencode/cli`)
and Update runs the V2 installer. A store OpenCode 2 migrated keeps its 1.x
`session`/`message`/`part` tables as a copy of rows it also holds in its own
(checked on the user's store: all 8 migrated sessions have their messages in
`session_message`); they are never read.

**OpenCode 2 (2026-10-22).** The standalone binary installed in the fenced
project home (not a verified host-wide installation) answers
`opencode v2.1.2`; `--help`, `mini --help`, `auth export --help` and
`debug paths` were run, without starting an agent or Tabtivity. The matching
`agent_versions::VERIFIED` row covers those CLI checks only. The
[V2 migration guide](https://opencode.ai/v2/docs/migrate-v1/) and
[plugin migration guide](https://opencode.ai/v2/docs/build/plugins/migrate-v1)
were reviewed. V2 uses a shared background service by default: local host
launches probe the version before spawning and add `--standalone` so each
tab's environment, MCP grants and session claim belong to its own server.
Saved `--mini` and root `--model`/`--agent` launches use `mini` (the full V2
TUI no longer accepts those model/agent flags). Explicit `--server` is kept;
remote/container binaries are not inferred from the host version.
Re-checked against 2.1.3 (2026-10-23, the install home's binary beside the
2.1.2 one, each in a scratch `HOME` with `OPENCODE_DISABLE_AUTOUPDATE=1`, no
agent turn): `--help`, `mini`, `run`, `session`, `serve`, `auth` and `auth
export --help` identical; `debug paths` the same layout; a fresh database
from `session list --standalone` has a byte-identical schema (`session_v2`,
`session_message` …); the binary strings the plugin, Reader and phone
parsers lean on (`session.hook`, `OPENCODE_DISABLE_AUTOUPDATE`, `Ask
anything`, `Type your own answer`, the question hints) count the same.
`v2.1.2...v2.1.3` (66 commits, no GitHub release) leaves `packages/plugin`
and the TUI's routes untouched; the session, plugin-host and V1-migration
changes are type-only refactors, plus relative V1 session directories now
resolved to the project worktree during migration; the rest is providers,
voice, desktop, console and a Windows-only service port move.
A tmux capture at 120×40 (stub provider on a dead local port) showed the full
TUI's session screen read as before, but its start screen — the composer
centred under the logo, its `┃` 23 columns in, and `home.footer`'s
right-aligned version row under the box's footer (2.1.2 the same) — had the
desktop Chat calling a fresh tab stray ("The terminal shows something the
chat can't display"); `openCodeFrame` now steps over that version row and
`openCodeComposer`/the placeholder allow the bar. A release that moves the
version row or adds rows under it brings that notice back on fresh tabs.

The session plugin now default-exports `{id, server, setup}`: V1 ≥1.18.29
calls `server`, V2 calls `setup`, which registers `session.hook("prompt")`
and checks `session.get({sessionID}).parentID` before recording. Native
`plugins` arrays take precedence over legacy `plugin`, so registration uses
the same active array. Reader queries support V2's `session_v2` and
`session_message` (typed user text / assistant content, durable `seq` order)
alongside V1 sessions, through a temporary view on a read-only connection.
V2 completed tools carry `FileDiff` metadata (`file`, `patch`, `status`),
read directly by Changes. Conversation exports keep V2 tables, blank session
permissions and continue dropping credential/account tables. Integration is
not live verified; the Reader carries `agents.opencode.v2`.

**OpenCode 2.2.4 (2026-10-30): run, not in the app.** The binary in the install
home, with 2.1.2 beside it as the baseline, each in a scratch `HOME` with
`OPENCODE_DISABLE_AUTOUPDATE=1`, driven in a private tmux against a stub
OpenAI-compatible model and MCP server on loopback (no account, no real model).
The real parsers read the captures at 50, 60, 100, 120 and 200 columns through
`@xterm/headless`, the real store readers read its database, and the keys they
produce went back in. Not covered: a Console sign-in, a real provider, a fenced
tab, the Tabtivity window, or a phone. Tags `v2.1.3`, `v2.2.0` and `v2.2.4` were
compared as files for what a run cannot show. What moved:

- `model.dialog.usage` is ctrl+u in the full TUI's model dialog since 2.2.0
  (not in 2.1.4), active only when `limits.info()` is set, that is, signed in
  to OpenCode Console. Pressing it replaces the picker with the Usage screen, so
  `openCodePickKeys` clears the search with backspaces (`MAX_QUERY`), which do
  nothing on an empty field. ctrl+a and Home are taken there too. Mini's own
  panel still clears on ctrl+u and takes backspace the same way. The pick was
  sent into both UIs and took; the Usage screen itself was not seen, for want of
  a Console login. A model with variants then opens `Select variant`.
- The composer prints `$1.20 left` / `Limit reached` after the variant, one
  space over, once the model's limits run low (`COMPOSER_LIMIT`). Not seen live.
- `session_part` (2.2.1+): 2.2.4 still writes `content` inline and only updates
  part rows that already exist; a real store held none after every tool below.
  Its projector says a newer release may move parts there and leave
  `content: []`. `v2_messages` already reads them, and the transcript fingerprint
  counts them; that read is checked against a fixture only.
- New tables: `session_part`, `blob`, `blob_ref` are in the export's `keep`;
  `job` and `schedule` are not, and `session_pending` is gone.
- The `tools` map (Tabby's pin) became rules (`config/normalize.ts`), the last
  match winning; `bash` and `task` are normalized to `shell` and `subagent`, and
  `execute`, new, falls to the `*` deny. A tool is hidden only when its last rule
  has resource `*` (`whollyDisabled`), and a built-in browser plugin appends
  `skill browser deny` after everything the config can write, so **`skill` stays
  in the model's tool list**. Each call is still refused (`Permission denied:
  skill`, forced through the stub) and no skill is listed. `agent.build.permission`
  and `agent.build.tools` do not change that. 2.1.2 offered the same config no
  tools at all, the lane's included; 2.2.4 offers the lane's two. `opencode run`
  can start a turn before MCP has connected, so check the lane in `mini`, which
  is the launch Tabby uses. `opencode debug agents --standalone` prints the
  effective rules.

Already true of 2.1.2, found only by running it; 2.2.4 draws them the same:

- A completed `write` stores `input.path` and no `metadata.files`; the diff is
  on its running state alone. `edit` keeps `metadata.files`. Changes reads
  `write` from the input, `add` when its result says `Created file`, else
  `write`. The earlier fixture's `filePath` shape stays for migrated V1 sessions.
- **The permission request** is chips on one row, no pointer and no numbers:
  `Allow once   Always allow   Reject`, with `⇆ select  enter confirm`
  right of them or under them. The chosen chip has the accent background, ←/→
  move it (Tab moves it in `mini` only). In the full TUI Reject and Always allow
  answer at once for a top-level session. `mini` asks `Confirm   Cancel` under
  `△ Always allow`, then a reason under `△ Reject permission`, which Enter leaves
  out, and draws a scrollbar down the body. Below 56 columns its hints are
  `pgup/pgdn scroll`. Nothing read this: the tab's decision lamp stayed dark,
  the full TUI's Chat called it stray, and `mini`'s said nothing, its prompt echo
  taken for an input box (`inputFrameStart`). `readOpenCodePermission` and
  `OPENCODE_PERMISSION_ROW` hang on those two rows and on the `△` title.
- **`mini`'s question form** is `◆ Questions` (`1/2` on a step, `Review` on the
  last page) over numbered rows, each with its description beside it in the
  footer's muted colour; `↑↓ select   enter choose   tab next   esc dismiss`,
  under 56 columns `enter choose esc dismiss pgup/pgdn scroll`. The chosen row
  has a background. A digit answers and moves on; `enter submit   esc dismiss`
  sends the Review page.

Unchanged: `--standalone`/`--server` became global flags, `mini`, `run` and
`auth` still take them; `--session <id>` (it creates an unknown id), `--continue`,
`--prompt`, `mini --model provider/model#variant`, the full TUI's refusal of
`--model`; `service.json` `disabled`; `OPENCODE_DISABLE_AUTOUPDATE`,
`OPENCODE_CONFIG_CONTENT`, `OPENCODE_MODELS_URL`; `plugins` and `file://`
directories, `session.hook("prompt")` (recorded for every turn, never for a
subagent's session); `instructions` (reached the model's system prompt);
`providers.<id>.models.<id>.disabled` (hid the model from `opencode models`), a
`providers` block outranking the legacy one for its provider; `session_v2`/
`session_message` columns the Reader selects (`time_busy` added, `allowance`
gone); the message and tool shapes, tools named `shell` and `subagent` with
children by `parent_id`; `opencode.ai/v2/install`
(`@opencode/cli-<target>`, `~/.opencode/bin`). The palette's `Switch model`, the
dialog's `Select model` title and the question form read as before; `new-designs`
stays off by default. `opencode run "text"` stores the prompt with literal quotes
(2.1.2 too), which only a warm-up's session shows.

**OpenCode 2.2.5 (2026-10-31): run, not in the app.** The 2.2.4 setup, 2.2.4 from
`npm pack @opencode/cli-linux-x64@<v>` beside it, plus the real session plugin
from `plugin_body` and Tabby's real `tools` map. A stub calls whichever tool a
prompt names, which is how a call no model would make gets forced. Not covered,
as for 2.2.4: a Console sign-in, a real provider, a fenced tab, the Tabtivity
window, a phone. Help text, `debug paths`, the 45-object schema and every string
the parsers lean on are identical; of the TUI only `dialog-integration.tsx`
moved, and nothing here reads the `connect` menu it trims of MCP servers.

- **A call to `bash` now runs as `shell`** (`tool-input-repair.ts`, only when no
  tool has that name). Under Tabby's pin it is refused as `No tool named
  "shell"`, as `shell` is itself, nothing runs, and the model is offered the same
  four tools as on 2.2.4, `skill` among them. Without the pin it obeys a `shell`
  rule: `ask` raises the usual chips, read at 50, 60, 100, 120 and 200 columns,
  and `deny` refuses it. The store keeps the name the model used, so a tool part
  named `bash` holds `shell`'s metadata and a second text item, `There is no
  "bash" tool, so this ran as "shell"…`. The Reader and Changes treat it as any
  other turn.
- A missed `edit` appends the closest lines, or says the change is already there,
  only where the rules allow reading that file; a missed `read` names the missing
  folder. Both are the error's `message` on a part in `status: error`, which
  Changes skips: `w.txt`'s two real changes read the same on both versions.
- `compaction.buffer` also takes `"20%"`; nothing here writes it. MCP stdio
  framing changed, which Tabby's lane and help server do not use: both are
  remote. No stdio MCP server was run.

Run again on 2.2.5, reading as on 2.2.4 wherever both exist: the session plugin
(the tab's id recorded, a subagent's session not), `--session <id>`, `--continue`
and their `mini` forms with no picker, `run` exiting 0, the question form at
120, 60 and 50 columns, the palette and `Select model`, `readReaderLive` and the
lamp over all 45 captures, `session_transcript` (17 entries) and `session_changes`
off the store. `mini`'s palette reads as stray on both, not a change.

Run again on **2.2.6** (2026-11-07, `npm pack`, beside 2.2.5): `turns.py` full,
mini and `ask`, `tabby.py` and `resume.py` print the same lines on both; the
45 captures read the same (three `mini` palette frames differ in raw text
only). `run` gains `--worktree`/`-w` and `--archived`; nothing here passes
either, and `--continue` skipping archived sessions touches no session the app
makes. `opencode run` now waits for background jobs its prompt started before
it exits: the warm-up's `run` starts none and still exits 0 in under 2 s. The
TUI's new message spacing changed no reading.

Run again on **2.2.7** (2026-11-10, official npm binary, scratch homes and
loopback stub models; no app window): `turns.py` full, mini and `ask`,
`tabby.py`, and `resume.py`. The session plugin records the parent session,
permission chips still appear at 120/200/100/60/50 columns, `--session` and
`--continue` restore history in full and mini without a picker, and warm-up
`run` exits 0 (2.4 s). Tabby's offered tools and refusals match 2.2.6 exactly;
no shell/subagent marker is created, and its allowed web call succeeds.
The real Rust `session_transcript` and `session_changes` readers return the
same 17 entries (including the subagent) and two completed `w.txt` changes
from each version's database; failed tools contribute no file change.
The checked top-level, `mini`, `run`, `debug` and `auth` help is unchanged.
Of 48 captured frames replayed through the real readers, 44 read identically:
the other four differ only in model-catalog rows/current index and raw mini
palette text. Questions, permission prompts and decision lamps are unchanged.
The upstream [release notes](https://github.com/anomalyco/opencode/releases/tag/v2.2.7)
remove the model picker's Usage action; an additional probe on both versions
clears a bogus search with the app's 200 backspaces, selects the stub model,
accepts its variant dialog and completes a stub turn. The SDK plugin-loading changes do
not break the exercised session plugin or remote MCP pin. This does not
verify Console/provider sign-in, real provider calls, fencing, the running
desktop window or a phone; their existing untested tags remain.

Run again on **2.3.0** (2026-11-13, official npm binary, beside a 2.2.7 rerun of
the same turns): `turns.py` full, mini and `ask`, `tabby.py` and `resume.py`
print the same lines, except the subagent. **Subagents now always run in the
background.** The spawn call's result comes back at once (`The subagent is
working in the background (sessionID: …)`). The finished report arrives later
in the parent session as a `session_message` row of type `synthetic`
(`metadata.source: "subagent"`, text `<subagent … state="completed">`), and the
model answers it in a turn of its own. The store reader skips `synthetic`, so
no report shows up as a prompt. `opencode_store`'s new opt-in probe
(`verify_cli_reads_a_captured_store`) reads 2.3.0's store as 2.2.7's: 18
entries against 17 (the one extra is the answer to the report), the subagent
read through its handle, two completed `w.txt` changes. The plugin still
records the parent, not the child. OpenCode's agent entries never claim
`running`/`finished`, so a background child is not called done early. The
TUI's new default verbosity (`low`, tool runs folded into one activity row)
only moves rows: of 55 frames, the question form, permission chips and lamp
read the same, mini's palette differs in raw text only, and the free-model
catalog changed its order upstream. Help is unchanged.

Run again on **2.3.2** (2026-11-18, the agent install's binary, beside 2.3.0;
release notes of 2.3.1 and 2.3.2 read): `turns.py` full, mini and `ask`,
`tabby.py` and `resume.py` print the same lines; the subagent's spawn result
now reads `The subagent is working in the background (sessionID: …)` in the
probe as well. `hooks.py events` and `turn` (both versions, same day): every
check passes, the same turn words end each step, the nested run moves neither
record; 2.3.2 adds an `artifact.updated` bus event (unread).
`verify_cli_reads_a_captured_store` reads 2.3.2's store as 2.3.0's (18
entries, the subagent through its handle, two completed changes). Of the
frames both rounds captured, the question form, permission chips and lamp read
the same; the picker differs only by the free-model catalog upstream, the
stub row still current. Changelog items near what Tabtivity reads, not
exercised: `CLAUDE.md` is read again where a folder has no `AGENTS.md`, and
`~/.claude/CLAUDE.md` stands in for a missing global `AGENTS.md` (a scope's
agent home can hold Claude's); a shell command past its timeout moves to the
background instead of being killed; a subagent's permission prompt now shows
while its session is viewed and over an open composer; the footer drops time
to first token; schedules became automations.

**2.4.0** (2026-11-23, Linux, local stub). The full and mini TUIs completed
the tool, approval, question and session-plugin probes. All four resume
cases restored history, and the warm-up exited 0. The Rust store reader found
18 entries, one readable subagent and two file changes. All 12 remote-store
snapshots passed SQLite's quick check. Tabby's web search succeeded and its
forced shell and subagent calls were refused. The advertised list still
includes `skill`. The help snapshots add `machine` to the top-level commands.

The full TUI now opens **Free models** with a wrapped subtitle and model
details below the list, or **Search models** with the filter in the header
and a square marking the current model. Captures at 42, 60 and 120 columns
cover both. Selecting by name applied Big Pickle, and selecting by name and
provider opened GPT-6.2 Astra's variant step. That step has no filter.
Its bar is the cursor, the square is the saved variant, and arrows followed
by Enter applied medium. Mini still opens the previous searchable picker.
Upstream's new MCP-event automations are a candidate for project-tab jobs.
[OpenCode release notes](https://opencode.ai/changelog/v2.4.0)

**2.4.1** (2026-11-23, Linux, local stub, npm binaries of both versions run
side by side). `turns.py` full, mini and `ask`, `tabby.py`, `resume.py`,
`hooks.py events` and `turn`, and `remote_store.py` print the same lines
(every turn word PASS, the nested run moves neither record, 12 snapshots
pass `quick_check`); the store reader reads 18 entries, the subagent and two
changes; help, including `models`, is unchanged. One reader-visible change:
a provider set only in config (the stub, and the app's inline Ollama
provider) now shows in the full TUI's model picker. 2.4.0 opened `Free
models` with no current row and a `Connect provider` tip beside permission
prompts; 2.4.1 opens `Search models` with `Ollama (local)` › `stub` first
and marked, and drops the tip. The readers already take both titles. The
provider's `whitelist` is still dropped: `opencode models` lists every
installed Ollama model on both versions, so a local tab's picker now shows
them all. A home 2.4.0 used opens 2.4.1 with no What's new notice. Not
exercised: the SDK's subscription-abort fix (the session plugin's
`ctx.event.subscribe()` was unaffected), compaction, and the experimental
`model_speeds` and plugin `ctx.experimental.automation` APIs.
[OpenCode release notes](https://opencode.ai/changelog/v2.4.1)

**2.4.2** (2026-11-26, Linux, local stub, npm binaries of both versions run
side by side). `round.sh`'s eight probes print the same lines with ids
masked (every turn word PASS, the nested run moves neither record, 12
snapshots pass `quick_check`); the store reader reads 18 entries, the
subagent and two changes; help is unchanged; `chat_send.py` reads the same
on both, full TUI and mini; the frame replay reads 92 of 94 frames the same,
the other two differ only in the binary's own path inside a permission
prompt. Two changes reach Tabtivity. **The take-back** ("Esc takes back your
last message"): in the full TUI, a stop that lands before the model's first
token or tool call — the Chat's Stop, Esc and the second Esc `finishStop`
sends — drops the prompt from `session_message` and puts it back in the
input box (`mini` keeps it, as 2.4.1 did). The Chat's next send emptied only
the cursor's line, so a one-line prompt was lost without a word and a
two-line one went out with its first line in front of the new prompt
(`opencode/takeback.py`, with `STUB:SLOW` holding the answer). Fixed: every
OpenCode send starts with `openCodeBoxReset` (Ctrl-E Ctrl-U Backspace per
line, 32 lines, then Ctrl-A Ctrl-K; OpenCode's own Ctrl+C quits on an empty
box), which also stops a draft typed over several lines in the terminal
from riding along (2.4.1 did that too), and the desktop Chat's Stop takes the
prompt back into its composer as it does for Claude (`takeBackStopped` with
`openCodeBoxLines`). **Tabby's pin:** `skill` is no longer offered at all
(upstream: tools stay hidden when narrower denies follow a blanket one), so
the pin now hides all 15 named built-ins. At start the plugin sees
`models-dev.refreshed` first and no repeated `provider`/`model.updated`
(the plugin reads neither). Not exercised: the per-site web-fetch "Always
allow", Plan mode's rules moving into the system prompt, automations, the
picker's large-catalog speed-up, and narrow-width picker frames (120 columns
only this round). [OpenCode release notes](https://opencode.ai/changelog/v2.4.2)

**2.4.3** (2026-11-30, Linux, local stub, npm binary sha256-equal to the
install's, beside 2.4.2). `round.sh` prints the same lines with ids and pids
masked (the subagent, every turn word, the nested run, 12 snapshots); one
startup `models-dev.refreshed` event is gone (the plugin reads none). The store
reader reads 18 entries, the subagent and two changes; help is unchanged;
frame replay: 74 the same, two differ in the binary's own path inside a
permission prompt. `chat_send.py`, `queue.py`
and `takeback.py` (full and mini) read the same, apart from timing flakes both
versions show under load. One was an old bug, on both: with a paste, the Chat's
`@file`-ending prompt sent its picker-closing space as its own key, and OpenCode
inserted the paste after it on a busy machine, so the prompt stayed in the box
(7 of 8 sends under CPU load). `agentInputWrites` now puts that space inside the
paste (0 of 8, `VERIFY_OC_MENTION=typed` shows the old writes). Not exercised: the `session-find` experiment,
MCP OAuth, `session.update`'s `archived`, narrow-width picker frames (120
columns only), a real provider.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.4.3)

**2.4.4** (2026-12-03, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.4.3, both run at once at load 5). `round.sh` prints the same lines with ids
and pids masked, apart from one startup event order (`plugin.updated` earlier,
one `provider`/`model.updated` pair fewer; the plugin reads none) and
`remote_store.py` seeing the other run's process (its fixed tab id). The store
reader reads 18 entries, the subagent and two changes on both; help is
unchanged; `chat_send.py`, `queue.py` and `takeback.py` (full and mini) print
the same on both (`mention_bare` fails on both: the control case). Frame
replay: 74 the same, two differ in the binary's path inside a permission
prompt; the send, queue and take-back frames all the same but one mini dialog's
raw text. Changelog items checked: the shell result's `outputPath` (now
`fullOutputPath`) and the removed `recommended_api` flag are read or set
nowhere in Tabtivity; the limit strings `limitHandoff.ts` matches are in the
bundle unchanged. Not exercised: `session.http.request` answering a request,
session jump by id, a real provider.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.4.4)

**2.4.5** (2026-12-06, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.4.4, at load 15–50 from other sessions). No code change needed. `round.sh`
gives the same PASS verdicts on both versions, and the session plugin's events
match 2.4.4's apart from the startup order. The plugin reads none of those
startup events. The store reader reads 18 entries, the subagent and two
changes; `remote_store.py` passes 12 of 12 snapshots; Tabby is offered the same
three tools and `bash`, `shell` and `subagent` are refused as before.
`chat_send.py`, `queue.py` and `takeback.py` (full and mini) print the same on
both. The take-back still asks `esc again`, and the Chat's second Esc stops
the turn. Only `--help` changed: `-p` is now short for `--prompt` in `opencode`
and `mini`. Tabtivity never passes either flag. Replaying the frames against
the 2.4.4 captures gives 70 the same; the others differ in the free-model
catalog (fetched upstream), the mini palette's raw text, and two exit frames.
In those, 2.4.5 exits sooner after the probe's two Ctrl+C presses, with code
130, not 0. Tabtivity never reads a tab's exit code. Under load, `resume.py`
(it waits a fixed 7 s), the start of `queue.py` mini and the baseline's
`hooks.py` question step flaked on both versions; each passed when run again
alone. Changelog items checked: an empty shell result now reads `(no output,
exit code 0)`, which Tabtivity does not read; the shell tool's `PATH` gains the
directory of the ripgrep it found (appended last, here `/usr/bin`). Not
exercised: the MCP reconnect and saved-tool-list changes (the reattach's `503`
is now retried; a lane never answers `404`/`410`), `run` without `-m` taking
the last session's model (the warm-up passes none), `@file#7`, a
`~/.config/opencode/.opencode` folder now loading, math rendering, a real
provider.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.4.5)

**2.4.6** (2026-12-08, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.4.5, both run at once). No code change needed. `round.sh` gives the same
PASS verdicts on both and the plugin's events match 2.4.5's (the subagent's
`working` word is sampled by a poll and shows on either version); `--help` and
every subcommand's help are unchanged. The store reader reads 18 entries, the
subagent and two changes; `remote_store.py` passes 12 of 12 snapshots. One
store change: 2.4.6 bundles the models.dev catalogs, so a fresh home's
database file stays 4 KiB with no WAL restart (2.4.5 wrote 14.8 MiB at
start); the whole store sits in the WAL until a checkpoint. The snapshot
code and its `quick_check` already take that (`verify_cli_follows_a_live_store`
followed it: 21 rows of 21). `chat_send.py`, `queue.py` and `takeback.py`
(full and mini) print the same on both (`mention_bare` fails on both),
`scrollback.py` too. Frame replay: 74 the same, two differ in the binary's
path inside a permission prompt; the send frames all the same but one mini
dialog's raw text. Changelog items checked: `/usage` still opens its
"Sign in to OpenCode Console" screen when signed out; the slash list now
shows each command once (`/auth` and `/continue` are aliases and still match
typed; `/new`, `/clear` and `/exit` unchanged); `prompt.hints` (`Shortcut
hints`) is on by default, the footer reads as before; the CLI strips
`OSC7577_TOKEN` from children (Tabtivity uses neither); the binary is 215 MB
against 272 MB. Not exercised: Go allowance windows in `/usage` (needs a
Console login), media-limit and password-PDF recovery, bare `--server` hosts
(the app adds `--standalone`; a `--server` is the user's own), a real provider.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.4.6)

**2.5.0** (2026-12-09, Linux, local stub, npm `@opencode/cli-linux-x64`
beside 2.4.6, both run at once at load 11–20). No code change needed.
`--help` and every subcommand's help (`auth debug machine mini models run
serve session`) are unchanged. `round.sh` gives the same PASS verdicts on
both and the plugin's event and hook sequence matches 2.4.6's (the
subagent's and approval's `working` word is sampled by a poll and shows on
either version); `opencode models --standalone` lists the same 24 models.
The store is unchanged: the same tables and `session_message` columns, the
same row counts, the same WAL growth (4 KiB database file, 12 of 12
`remote_store.py` snapshots pass `quick_check`), and the store reader reads
18 entries, the subagent and two changes. The 120-column full and mini frames
(start, palette, picker, question at three widths, every tool step) are
identical to 2.4.6's once digits are masked; the frame replay reads 146
frames the same and the 11 that differ move only `live.working`, `live.status`
and `live.screen` (a capture that landed mid-turn on one version, under
load). `chat_send.py`, `queue.py`, `takeback.py` (full and mini) and
`scrollback.py` print the same on both (`mention_bare` fails on both, and
the full queue's `idle` case flaked on both under load: 2 of 3 runs passed on
each). One harness trap: a bare `opencode models` starts a managed
`serve --service` that outlives the call and makes the next version's fail
with "port already in use"; the app passes `--standalone`
(`model_catalog.rs`), so the probe does too. Changelog items checked: the
stricter `plugin.use` policy only concerns git and URL plugins; Tabtivity
lists its session plugin as a local directory and writes no policy (the
`plugin.use` resource and top-level `policies` already existed in 2.4.6);
the new `artifact_publish` permission prompt (unseen: it needs an artifact
provider) reads through `readOpenCodePermission`, which keys on the `Allow
once / Always allow / Reject` row, not the title; Copilot Auto variants and the media viewer's keys are not reached by a
tab. Not exercised: the `artifact_publish` prompt itself (needs an artifact
provider), a `plugin.use` deny rule, remote MCP pooling (`pool: false`),
Desktop Home search, a real provider.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.5.0)

**2.5.1** (2026-12-11, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.5.0, at load 7-11). No code change needed. `--help` and every subcommand's
help are unchanged; `opencode models --standalone` lists 23 models against 24
(the free catalog, fetched upstream, swapped two). `round.sh` gives the same
PASS verdicts as 2.5.0; the plugin sees one new startup event,
`models-dev.refreshed` (followed by a second `integration`/`provider`/`model`
`.updated` run), which it does not read. The store is unchanged (same tables,
columns and row counts; 12 of 12 `remote_store.py` snapshots pass; the store
reader reads 18 entries, the subagent and two changes, as on 2.5.0).
`chat_send.py`, `queue.py`, `takeback.py` (full and mini), `scrollback.py` and
`subagent_stop.py` print the same as 2.5.0 (`subagent_stop.py`'s JSON is
identical; 2.5.0's `idle` cases that flaked under load passed here). Frame
replay: 152 the same, 18 differ: the free-model rows in both pickers, and
captures that landed mid-turn on one version. Changelog items checked: reverts
now cut at the reverted message's position (Tabtivity reads no revert state
and never reverts); OpenAI refusals end as a `provider.content-filter` error
and Claude Agent plan limits as `provider.quota` (both land as an error on the
assistant message, which the reader shows as its answer text; unexercised,
needs a provider); MCP Apps `ui://` resources are hidden from the model's
resource list. Not exercised: the quota and content-filter errors, a real
provider.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.5.1)

**2.6.1** (2026-12-17, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.5.1, both run at once; the notes of 2.6.0 and 2.6.1 read, 2.6.0 being the
minor jump and 2.6.1 desktop-only). No reader, plugin or pin code change was
needed. `--help` and every subcommand's help are byte-identical; the
`@opencode/plugin` types only add (`experimental.step` hook, an OAuth `notice`).
`round.sh` gives the same PASS verdicts: the plugin's event and hook sequence is
2.5.1's for a prompt, an approval allowed and rejected, a failing tool, a failed
model call, a question and a subagent, the `<uid>.turn` word ends `done` after
every case and a nested `opencode run` moves neither record; only the startup
order moved (`models-dev.refreshed` and its `provider`/`model.updated` pair now
last). `opencode models --standalone` lists the same 22 models once the home is
warm (a cold home printed before the local Ollama's rows arrived, on both
versions). The store: same `session_v2`/`session_message`/`session_part` columns
and row counts (39 messages, 18 parts), `job` gains `timeout`, new tables
`session_asset` (generated pictures and videos, `blob_id` into `blob_v2`) and
`blob_ref_v2`; none holds a row after these turns. The store reader reads 18
entries, the subagent and two changes on both, `remote_store.py` passes 12 of
12 snapshots and the app's snapshot follower (`verify_cli_follows_a_live_store`)
ended on 21 rows of 21. `chat_send.py`, `queue.py`, `takeback.py` (full and
mini), `scrollback.py` (mini still prints no tool lines) and `picture.py` print
the same on both; the frame replay reads 179 frames the same and 8 differ in
`live.screen` alone (timings in the footers). Changes that touch the app:
- **Two levels of subagents by default** (`nested.py`, new): a subagent is now
  offered `subagent` itself and a grandchild runs (its own `parent_id` chain,
  depth 2; the grandchild is offered none). The plugin records no prompt for
  either and leaves the tab's record and word alone; the store reader lists the
  grandchild as an `agent` entry of its parent's transcript (`descendants`
  walks eight levels).
- **The status row grew groups** (`cache.py`, new, the stub reports cached
  tokens with `STUB_CACHED`): `mini` prints `· 80% cache` right after the
  context (`Build · stub · 110 (0%) · 80% cache · Ollama (local) · $0.00 ·
  ctrl+p menu`, still there at 40 columns), the full TUI's footer prints `110
  (0%) · $0.00 · 80% cache · $0.00 sub  ctrl+p commands` (at 80 columns the
  cache group is gone from it, at 60 the key too). `openCodeMiniRow` and
  `openCodeFullFooter` read the context from the group before it, so both still
  read it; two tests hold the captured rows. A row where the context group is
  dropped but `cache` stays would not read (none seen).
- **Tabby's pin** (`tabby.py` now also forces `execute` and `question`): the
  unpinned model is offered the same 12 tools as on 2.5.1 (`execute`, Code
  Mode, whose scripts can call every other tool and, default-on in local
  sessions since 2.6.0, `tools.opencode.session.create|prompt`, is among them
  and was already);
  the pinned one is offered the lane's two web tools and the help tool only,
  every forced call to `bash`, `shell`, `subagent`, `execute` and `question` is
  refused, markers `[]`. Nothing new to add to `OPENCODE_TOOLS_OFF`: the `*`
  deny covers `execute`.
- **The export left media behind** (`agent_history.rs`, already so on 2.5.1):
  `blob_v2` only names files, whose bytes sit in `~/.local/share/opencode/blobs/<sha256>`
  (read out of 2.6.1's `BlobStore`). The tables `blob_v2`, `blob_ref_v2` and
  `session_asset` and that folder now travel, a `.part` (a write under way) and
  the `job` table (the old machine's background work) do not
  (`a_database_snapshot_keeps_conversation_and_drops_secrets`). No probe wrote a
  blob, so a conversation with real media has not been moved. On a later
  release re-check the folder's name (`"blobs"` beside `BlobStore` in the binary).
Changelog items checked and not reached by a tab: Code Mode's new default
(`tools.shell()` without `shellID`/`pid`; the foreground `shell` tool's 10
minute cap before it moves to the background); auto-compaction near 367k
tokens for 1M Claude models and 500k for GPT-6.1+ (the context row is read as
printed); Go limit notices on by default; `opencode run --session` no longer
waits on unrelated child sessions (the warm-up passes none); the Desktop and
Web UI rewrite (`opencode serve`, `plugin add`, Psychoscript GUI plugins) and
2.6.1's WSL and Linux sidecar fallback, which concern the Desktop app Tabtivity
neither installs nor starts; the installer's SSE4.2/POPCNT floor. Not
exercised: a real provider, a Console sign-in, the quota notices, a cache hit
reported by a real model, the update check with `OPENCODE_DISABLE_AUTOUPDATE`
unset (set in every run; its string is still in the binary). A harness trap met
again: `scrollback.py` without `--standalone` starts a managed `serve --service`
(with its pty daemon) that outlives the run and blocks the next binary's.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.6.0)
and [2.6.1](https://github.com/anomalyco/opencode/releases/tag/v2.6.1)

**2.6.4, partial (2026-12-18, Windows, no tmux: NOT bumped, the row stays 2.6.1).**
2.6.2 was never released (npm and GitHub skip to 2.6.3). `--help` and the
`run`/`serve`/`models`/`session`/`plugin` helps are byte-identical to 2.6.1; the
plugin types of `@opencode/plugin` only add GUI-plugin declarations; the strings
`OPENCODE_DISABLE_AUTOUPDATE`, `blob_ref_v2`, `session_asset` and `"blobs"` are
still in the binary. `opencode/headless.py` (two `opencode run` turns on the
stub, a `write` call) gives identical store tables, columns, part and message
types, plugin record, `.turn` word `done` and offered tools on both. Not run
(they need tmux): every TUI screen, status rows, the plugin's event sequence,
Tabby's pin, `chat_send`, `queue`, `takeback`, the frame replay. Notes 2.6.3 and
2.6.4 to re-check on Linux: pipe-backed shell commands now get `TERM=dumb`,
`NO_COLOR=1` and pager defaults; long tool outputs are cut from the middle with a
marker (the stored tool output and `shell_mask` tails); `Ctrl+Shift+P` and
`Super+K` open the command palette. (All three re-checked on Linux in the 2.6.5 round below.)

**2.6.5** (2026-12-20, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.6.1, both run at once; the notes of 2.6.3, 2.6.4 and 2.6.5 read, 2.6.2 never
having been released). No reader, plugin or pin code change was needed, no test
needed a new frame. `--help` and every subcommand's help (18 files) are
byte-identical; `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_MODELS_URL`,
`blob_ref_v2`, `session_asset` and `"blobs"` are still in the binary. `round.sh`
gives the same nine PASS verdicts as 2.6.1: the plugin's hook sequence per case
is unchanged (startup now also lists `project.updated`; the `.turn` word ends
`done` after every case, the nested run moves neither record; the intermediate
words differ only by where the poll caught them), the store has the same
tables, columns and row counts but one new column, `session_v2.doorbell` (the
resume bookkeeping beside `time_suspended` and `resume_attempts`; the store
reader names its columns and tolerates missing ones, the export copies the whole
database), `remote_store.py` (12 of 12 snapshots) and the resume probes read the
same, the store reader (`verify_cli_reads_a_captured_store`) reads 18 entries,
the subagent and two changes as on 2.6.1, `cargo test -q -p tabtivity --lib
opencode` passes (115, 2 ignored) and so do the six OpenCode vitest files
(`MobileOpenCodeMini`, `MobileOpenCodeQuestion`, `StatusLineOpenCode`,
`OpenCodeSubagentStop`, `MobileFocusQuestion`, `SteeringPromptOpenCodeModel`),
and `opencode models --standalone` lists 21 models against 22
(`opencode/tidepool-alpha-free` left the refreshed bundled catalog; the local
Ollama rows are the same). The Chat probes
(`chat_send`, `queue`, `takeback`, `subagent_stop`, `scrollback` mini, `picture`,
all new in `extras.sh`) print the same on both. `parsers/frames.probe.ts`
(fresh homes on both sides, `2.6.1n` beside `2.6.5`): the frames both runs
captured read the same outside `live.screen`. What moved, none of it reached
by a tab:
- **2.6.4's shell changes** (`shelloutput.py`, new, `opencode run` on the stub):
  a pipe-backed shell command now sees `TERM=dumb`, `NO_COLOR=1`, `COLORTERM=`,
  `PAGER=cat`, `GIT_PAGER=cat`, `GIT_TERMINAL_PROMPT=0`, `GIT_EDITOR=false`,
  `DEBIAN_FRONTEND=noninteractive` (2.6.1: `TERM` as given, `GIT_EDITOR=true`).
  The middle cut of long output is not new: 2.6.1 already stored a 20000-line
  `seq` as head and tail with `[lines 1001-19000 of 20000 cut (97 KB); full output
  saved to …/shell/<hash>/sh_….out]` between and `metadata.truncated`, and
  2.6.5 stores the same (10150 chars, 2003 lines). The store reader and
  `shell_mask` take the text as stored.
- **`read` on a picture** (`picture.py`): the tool's result now carries the
  picture's relative path as text beside the image (2.6.4's "path and MIME type
  on read media results"); the count of pictures reaching the model is
  unchanged for `@path`, pasted path, the composer's writes and `read`.
- **Cache telemetry in the TUI and mini** (2.6.5): `cache.py` rows are
  byte-identical to 2.6.1's at 120, 80, 60 and 40 columns (`80% cache`, `$0.00
  sub`); the stub's cached-token report is the only trigger tried.
- **`--continue` now opens the session timeline at once** with a delayed loading
  overlay: `resume.py` (`--session`, `--continue`, mini) shows the history in
  every case and no picker; the overlay is not seen at stub speed.
Changelog items checked and not reached by a tab: Home, themes, sidebar,
shortcuts and the Desktop/Web UI work of 2.6.3 to 2.6.5; the HTTP server's
keep-alive, gzip `/api/event` and ETag revalidation (the app does not talk to
`serve`); Gemini Helium as the Google AI plan default; `claude-agent` bare tool
names; empty-stop continuation and the first streamed delta published at once
(the stub always answers non-empty); Code Mode `llm()` stateless. Not run:
`Ctrl+Shift+P` and `Super+K` (tmux sends no Kitty-protocol modifiers; the
Chat opens the palette with Ctrl+P, which `turns.py` still reaches), a real
provider, a Console sign-in, a quota notice, a cache hit reported by a real
model, the update check with `OPENCODE_DISABLE_AUTOUPDATE` unset.
Harness traps met: a probe's reused home (a rerun's `write` says "Wrote", stored
prompts and subagent rows double up, and an edit's permission dialog then shows
its diff body) reads as a version difference. Compare against a fresh label
(`2.6.1n`), as above.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.6.5)
(also [2.6.3](https://github.com/anomalyco/opencode/releases/tag/v2.6.3) and
[2.6.4](https://github.com/anomalyco/opencode/releases/tag/v2.6.4))

**2.6.6** (2026-12-20, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.6.5, both run at once on fresh homes; the 2.6.6 notes read). No code or test
change was needed. The release is Desktop/Web work (GUI plugins on Web and
remote servers, sidebar headers, Media panel, startup and idle-CPU work); its
one Core line adds `include=files`/`revision` to `GET /api/plugin/gui`, which
the app never calls. `--help` and all 18 subcommand helps are byte-identical;
`OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_MODELS_URL`, `blob_ref_v2`,
`session_asset` and `doorbell` occur as often as in 2.6.5. `round.sh` gives the
same nine PASS verdicts and the same hook sequence per case (only the words the
poll caught between `working` and `done` and the timings differ); the store has
identical tables and columns; `remote_store.py` (WAL restarts/frames/commits per
turn identical) and the resume probes read the same; `extras.sh` (`chat_send`,
`queue`, `takeback`, `subagent_stop`, `scrollback`, `picture`) is identical after
masking ids and times; `cache.py` rows are byte-identical at 120, 80, 60 and 40
columns. `parsers/frames.probe.ts` (`2.6.5r` beside `2.6.6`): 184 frames read the
same, 11 differ only in `live.screen` or in the binary's path inside a
permission title. The store reader reads the same entries on both
(`h-pmini`: 18 entries, the subagent, two changes), `cargo test -q -p tabtivity
--lib opencode` passes (115, 2 ignored), the six OpenCode vitest files pass
(116 tests), and `opencode models --standalone` lists the same 21 models.
Not run: a real provider, a Console sign-in, the update check with
`OPENCODE_DISABLE_AUTOUPDATE` unset, and everything only a window shows.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.6.6)

**2.6.7** (2026-12-22, Linux, local stub, npm `@opencode/cli-linux-x64` beside
2.6.6, both run at once, load 30-75; the whole 2.6.7 notes read). 2.6.7 itself
needed no reader, plugin or pin change. The release is mostly Desktop/Web. `--help`
and every subcommand's help are byte-identical; `OPENCODE_DISABLE_AUTOUPDATE`,
`OPENCODE_MODELS_URL`, `blob_ref_v2`, `session_asset`, `doorbell` and `"blobs"`
occur as often as in 2.6.6; `@opencode/plugin` types change only the
experimental GUI contract. `round.sh`: the nine PASS
verdicts, Tabby's pin and the resume probes read as on 2.6.6, the plugin's hook
sequence per case is unchanged (only the words the poll caught mid-turn, pids
and timings differ); the store has the same 34 tables and columns, one new
migration (`clear_env_secret`, the removed `env_secrets` experiment empties its
table, which the export never carried). `extras.sh` reads the same after reruns
alone (`takeback`'s `late` case and a fresh `mini`'s dropped first Enter vary
with load on both). `rewind.py` (the Chat's message edit) gives the same answer
in all 27 cases (`newest` once read `branch_only` false on 2.6.6, true on a
rerun). The frame replay (`2.6.6r` beside `2.6.7`) reads 195 frames the same;
of the 25 others, five are `cache-mini` from a run whose stub was not up (a
clean rerun, `2.6.6-r1` beside `2.6.7-r1`, reads all five the same), one a model
name drawn before the catalog loaded, the rest `live.screen`, the binary's path
in a permission title, or frames caught at different moments. Those stuck frames
showed an older reader bug, fixed: with a prompt queued, `mini`'s status row
leads with `ctrl+x q 1 pending`, which at 40 columns read as the model and wider
hid the row (`MINI_PENDING`, `MobileOpenCodeMini.test.ts`). What moved:
- **`mini` prints its own `!` shell mode again** (`minishell.py`, new): `$ cmd`
  and the output stay in the scrollback, long lines wrapped, a last line without
  newline kept; 2.6.6 left nothing there. `chatTurns` reads the block whole
  at 120 and 42 columns, the next prompt its own turn; tool calls of a model turn are still not printed (`scrollback.py`).
- **`Persistent` variant** (`variant.py`, new, `/variants` against the stub's
  Responses endpoint): `gpt-6.3-astra` offers `persistent` and the composer row
  reads `… OpenAI · persistent`, which the reader takes as any variant; 2.6.6
  did the same, and `gpt-5.4`, `gpt-6-sol`, `gpt-6.1-sol`, `gpt-6.2-sol` offer
  it on neither.
- **`terminal.copy` now defaults to `both` on Linux** (clipboard and primary
  selection). `decodeOsc52Clipboard` ignores a primary-only write, so a
  selection still lands on the clipboard once. Read from the code only: no
  OSC 52 was captured from either binary.
Not run: a real provider, a Console sign-in, a quota notice, the Azure/Vertex/
LiteLLM and MCP OAuth changes, the update check with
`OPENCODE_DISABLE_AUTOUPDATE` unset, and everything only a window shows.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.6.7)

**2.7.0** (2026-12-30, Windows, pseudoconsole, local stub, npm
`@opencode/cli-windows-x64` beside 2.6.7; the 2.7.0 notes read). No reader, plugin
or pin change was needed. `--help` and every subcommand's help are byte-identical;
the store has the same tables and columns; `OPENCODE_DISABLE_AUTOUPDATE`,
`OPENCODE_MODELS_URL`, `blob_ref_v2`, `session_asset`, `doorbell` and `"blobs"` occur
as often. Same on both after reruns: `turns`, `hooks`, `nested`, `cache`, `resume`,
`takeback`, `queue`, `subagent_stop` with its `walk`, `scrollback`, `minishell`,
`variant`, `picture`, `chat_send`, `opencode models --standalone` (11 models), and
the Chat's message edit (`rewind.py`, 22 cases). The frame replay's differences
are capture timing. What moved:
- **`webfetch` is gone**: a web fetch is `fetch()` inside Code Mode's `execute`.
  Tabby's pin holds (`tabby.py`: only the help and web MCP tools are offered,
  `execute` is refused), so neither `fetch` nor the new `opencode_api` is reachable
  there. `OPENCODE_TOOLS_OFF` keeps the name for older releases.
- **The model dialog's ctrl+u Usage screen became `/usage`**. `CLEAR_SEARCH` still
  uses Backspace, for 2.2 to 2.6.
- The background subagent's result text lost its "and again after each later
  round of work" (not read by the app).

**The Chat's Enter on Windows, both versions**: `openCodeBoxReset()`'s 98 keys took
0.3 to 4 s (`reset_lag.py`), longer than the 200 ms submit gap, so `/new` stayed in
the box and a prompt went without its picture. Fixed in
`session_host::console_input` (Shift+End/Shift+Home and Backspace for the reset, a
wait before the submit key); re-check with `submit_gap.py … new 0.8 1.5`. A plain prompt submitted under the stall Claude fails
on (`stall_send.py`), but was lost now and then on a loaded machine. The probes'
`/undo` control took no file back on either version.
Not run: a real provider, a Console sign-in, a quota notice, `/usage`, `Revert
(keep files)`, `/side`, the update check with `OPENCODE_DISABLE_AUTOUPDATE` unset,
Linux, tmux, and everything only a window shows.
[OpenCode release notes](https://github.com/anomalyco/opencode/releases/tag/v2.7.0)

Pictures, 2026-12-12 (`picture.py`, new): a pasted or typed `@<picture>`
reaches the model as those words only; a pasted path, relative too, is
attached as `[Image N]`, and the composer now sends one per inbox picture. A
model entry without `modalities` is sent pictures all the same; with text
alone it gets an error line in their place. Rerun `picture.py` (`none:app`,
`textonly:app`, each also `-mini`) on every new version.

Since 2026-10-22 (the user's call) install, Update and the remote bootstrap
run `opencode.ai/v2/install` (Windows: `npm uninstall -g opencode-ai && npm
install -g @opencode/cli`, as both link `opencode`), and the update check
reads npm `@opencode/cli`: `opencode.ai/install` refuses 2.x and npm
`opencode-ai` is V1 only. Before that a V1 install offered "upgrade major"
inside the fence, whose installer wrote 2.x into the scope's agent home,
behind the install home on PATH, so a restart ran V1 again; fenced spawns
now set `OPENCODE_DISABLE_AUTOUPDATE=1` (honoured by 1.19 and 2.1, also for
that offer). Still open: V2 migrates legacy `auth.json` once, then stores
credentials in SQLite. Sharing the whole database would leak sessions
between scopes, so later V2 sign-ins/refreshes are not shared by
`agent_auth` and may have to be repeated per scope. Track that and the
structured model/form APIs in `todo/group-s-agents.md`.

**OpenCode's minimal interface** is read by the phone since 2026-09-18
(`mobile-web/src/terminal/openCodeMini.ts`, verified against 1.18.31 by live
capture). It assumes, of `opencode --mini`: the status row ` BUILD  223.0K
(21%) · ctrl+p cmd` as the last row of every frame (agent in capitals, a notice
slot, tokens used); the turn footer `▣ Build · <model> · 6.2s`; the tool glyphs
`→ ✱ ◈ % ✗` and `# … Task`; the banner `█▀▀█  OpenCode`; the box hint `Ask
anything…`; that it wraps its own rows at the pane width; that **no key
switches its agent** in mini (Tab/Shift+Tab and `<leader>` are the full TUI's);
that there is **no `/model`** (`/editor /exit /init /new /review /skills` only)
and the picker opens with ctrl+p → `model` → Enter and filters on typed text.
A release that changes any of those degrades the phone's
Focus view for OpenCode; a release that adds an agent switch to mini would let
the `fixed` flag in `agentModes.ts` be dropped.

**OpenCode questions** (`mobile-web/src/terminal/openCodeQuestion.ts`): source
checked against [1.18.34 QuestionPrompt](https://github.com/anomalyco/opencode/blob/v1.18.34/packages/tui/src/routes/session/question.tsx)
on 2026-10-16, using the phone screenshot for the numbered layout; not live
verified. Assumes `↑↓ select  enter submit|confirm|toggle  esc dismiss`, optional
`⇆ tab`, numbered choices with indented descriptions, a background highlight,
`Type your own answer`, and headers separated by padding ending in `Confirm`.
Digits 1–9 select directly; Tab/Shift+Tab changes questions; custom selection
opens an editor and Enter saves it (also for multi-select). Ctrl+U clears an
existing custom answer but closes an empty editor. Confirm shows `Review` and
Enter submits. Check those shapes and keys together after updates; run
`npx vitest run src/__tests__/mobile/MobileOpenCodeQuestion.test.ts src/__tests__/mobile/MobileFocusQuestion.test.tsx`.
Live QA: Chat choices and notes, custom answer, toggle several, switch headers,
Confirm, return to change an answer, then Submit, on phone and desktop.

**Antigravity's first-run color scheme step** (`Choose your color scheme:`,
unnumbered rows under a `>` highlight, `[Next]`, `↑/↓ Navigate · enter
Confirm`) is a Chat question card on desktop and phone since 2026-12-15
(`antigravity.ts::readAntigravityFirstRun`, found by that key hint). At a wide
pane the step draws a preview box beside the list, cut off each row at its
`│`. The wide layout was built from a screenshot, not a capture. On update,
capture the step at 160 and 42 columns and check its box glyphs and whether
Enter on a row confirms and moves on (the card's answer keys assume so):
`npx vitest run src/__tests__/mobile/MobileAntigravity.test.ts`.

**The two steps after it** (2026-12-31, 1.6.7 on Windows): `Terms of Service &
Data Use` (`antigravityTerms.ts`: the consent box, `[Previous]`, `[Done]`) and the
folder-trust question are cards too. Unread, the Chat said "No turns yet", and the
phone's model chip typed `/model` and Enter into the terms step: **the Enter ticks
the data-use box**. The chip now types nothing while any dialog waits
(`liveDialog.ts::dialogWaiting`, every CLI but OpenCode). Keys run on 1.6.7 at
120x40 and 44x30: Space or Enter toggles, Down then Right reaches Done, Up from
either button is the box. **1.6.7 prints every key hint in lower case**
(`navigate · enter confirm`, `space toggle · enter submit all`): the hint regexes
ignore case, since a multi-select question whose hint is missed is *sent* by a tap
on a box. On update compare the hint row of each dialog first. 1.6.7 has had no
full round; the `VERIFIED` row stays at 1.6.6.

**The phone's model picker and first screens in the other CLIs** (2026-12-31,
Windows, offline or stub accounts, 80 to 44 columns; no full round, no
`VERIFIED` row moved). Run each CLI's `/model` at 44 and 56 columns and with
more models than fit, and its first run, on every update:

- Codex 0.180.0: 12 models in an eight-row window with a lone `↑`/`↓` and no
  number past the ninth (`codexModelWindow.ts`); its sign-in notes wrap to
  column 0.
- Claude 2.1.352: under about 20 rows the picker draws one row between
  `↑ N more` and `↓ N more`. `/effort` also takes `ultracode`, not offered.
- Cursor 2026.12.29: names over 24 columns wrap; `Press any key to log in...`
  and `MCP Server Approval Required` have cards. Its effort (`Tab`, `Edit
  Parameters`) is not offered.
- Copilot 1.0.129: the key hints wrap inside `esc to cancel`, a `Cost` column
  can replace `Context`, and the window keeps its highlight centred. Its
  effort (←/→ on a row) is not offered. On a short pane folder trust draws
  one row and gets the "answer it on the screen" note, not a card.
- OpenCode 2.7.0: mini's list does not wrap (its title counts the models), says
  `current` in the last column and `Models loading` before it has any; a
  permission can have two answers.
- Vibe 3.2.7 (`vibe.ts`) and Muse 1.5.5 (`museDialogs.ts`): nothing was read
  before. On Vibe's trust page `/model` + Enter trusted the folder. **Never
  press Enter on Muse's `Yes, set up the sandbox`**: it raises a Windows admin
  prompt.

**Antigravity's model and effort** are read by the phone since 2026-09-20
(`mobile-web/src/terminal/antigravity.ts`, verified against 1.2.7 by a pty
capture; 1.2.14 by a tmux capture at 80×24 on 2026-09-30, run through
`readableScreen` and the parsers: six rows, `[1-6 of 7 items]`, three effort
stops — the 1.2.11 gauge rework left the slider's shape as below, and 1.2.9's
dialog is byte-identical; 1.3.3 on 2026-10-11, live in a private tmux server
at 80×24 beside 1.2.14 in the same setup: idle footer, `/model` with its
three-stop gauge moved by →, Enter applying both, `/effort`, the sign-in
menu and OAuth link page, each byte-identical to 1.2.14's but the banner's
version (the captures are in `MobileAntigravity.test.ts`), and `--continue`
reopening the last conversation, whose store is still
`~/.gemini/antigravity-cli/conversations/<id>.db`; 1.4.5 on 2026-10-22, the
same setup beside the 1.3.0 binary the updater left behind: first-run
screens, idle footer, gauge shape, Enter's `Model set to … (High)`,
`/effort`, sign-in menu and link page unchanged; `--version` still bare.
What moved: the catalog gained `Gemini 4 Argon` (low/medium/high), and
`/model` now opens with the highlight on the `(current)` row, so its gauge is
the session's model's — Gemini 3.1 Pro's two stops, which the reader takes
(captures in `MobileAntigravity.test.ts`). `--help` differs only in `--mode`
gaining `auto` — Tabtivity passes no mode. A second `--continue` while the
first is open still resumes, under a `⚠ Conversation already open` notice
(1.3.0 has it too; `presence/<id>.lock` marks the open one). The link page
pages itself in a short pane — `(1–20 of 34 lines)` at 42×24 cuts the URL
before `state=` (1.3.0 the same); at 80×24 it fits whole. The phone refuses a
link cut by that note and pages with Shift+↓/↑ (`ESC[1;2B`/`ESC[1;2A`, one
line each, the logo scrolling too) until every line was on screen
(`readSignInPage` in `signIn.ts`, which places the reading view's lines by the
buffer row in their key: that view has dropped the logo, the rules and blank
runs, so until 2026-10-30 only raw fixture rows paged, no real frame did); a
release that renames the note or its keys leaves a narrow phone tab without
the link again). 1.4.11 on 2026-10-30, the same setup beside a pinned 1.4.5:
sign-in menu, Google Cloud submenu, link page at 80×24 and 42×24 with its
paging (run from the real frames through `@xterm/headless` and the parsers),
`(1–20 of 40 lines)` on both, idle footer but for one blank row, `/model`,
both gauges, Enter, `/effort`, `--continue`, the second `--continue`'s notice,
`--conversation <id>`, `--model`, `--effort` and `agy models` unchanged;
`--version` still bare; `agy update` still exits 1 with its reason on stderr
from a read-only directory. `--help` gains only `--settings`, which Tabtivity
does not pass. What moved: since 1.4.9 a first-run step fits the pane, dropping
the logo first, and keeps the footer, where 1.4.5 ran off it and its list's
last row read as the model. At 42×24 the terms scroll in their own
`(1–17 of 26 lines)` note over `shift+↑/↓ Scroll`, the sign-in page's note
shape; they hold no sign-in link, so no page starts, and Space, ↓, → still
reach `Done`. 1.4.10's streaming into scrollback leaves the same buffer as
1.4.5 (120 lines, equal `history_size`). 1.4.7's default-theme tables draw
`│` and `┼`: `readableScreen` drops the `─┼─` row as a rule and keeps the `│`
rows, and the store keeps the markdown, so Chat is unaffected. At 42×24, on
both, `/model` leaves the stop's description out and the key hint is the next
row (`KEY_HINT`). Not seen live: 1.4.11's `Select billing model:` step after a
Google Cloud sign-in (strings only: `Pay As You Go`, `Use %s through your
Gemini subscription.`), which needs an account. Mid-turn, on both, the footer
says `esc to cancel` and the row over the box `⣽  Generating...`; `agentBusy`
reads neither, so the phone's busy state stays off for this CLI.
1.4.12 on 2026-10-31, the same setup beside the 1.4.11 the updater left as
`agy.<ns>.old`, both copied to read-only directories: first-run screens, idle
footer, `/model`, both gauges, Enter, `/effort`, three streamed turns and the
mid-turn frames byte-identical at 80×24 but the version, and the first-run,
`/model` and gauge frames at 42×24 too; sign-in menu and Google Cloud submenu
identical at both sizes. Link pages differ only in `state` and `code_challenge`,
with the same scopes and page notes (`1–20 of 23` here, `of 33` at 42×24). The
phone's route over them: `readSignIn` takes the link whole at 80×24, refuses it
cut at 42×24, and `readSignInPage` with `readPagedSignIn` rebuilds all 654
characters. `--help`, `agy models`, `--version` and `agy update`'s exit 1 from a
read-only directory unchanged; `--continue`, the second `--continue`'s notice,
`--conversation <id>`, `--model` and `--effort` work as before. The notes the
binary embeds stop at 1.4.11 and no changelog is published, so these runs are
all that is known of 1.4.12. `implicit/<id>.pb` appeared in one run's home only:
it is opaque, its id is not the conversation's, and a home from 2026-10-23 has
one too, so it is not new, and `agent_history` does not export it.
1.5.0 on 2026-11-04, the same setup beside the 1.4.12 the updater left as
`agy.<ns>.old`: every frame at 80×24 and 42×24 (first run, idle footer,
`/model`, both gauges, Enter, `/effort`, three streamed turns, mid-turn) the
same as 1.4.12's but the version and one bold run in a wrapped path; the
sign-in menu, Google Cloud submenu and link pages differ only in `state` and
`code_challenge`. Fed through `@xterm/headless` and the real parsers, both
versions give the same output: `readAntigravityPicker` five rows, the
gauges' stops, `readSignIn` the 654-character link whole at 80×24 and
refused cut at 42×24, `readSignInPage` + `readPagedSignIn` rebuilding it with
no holes. `agy models`, `--version` (still bare) and `agy update`'s exit 1
from a read-only directory unchanged; `--continue`, the second
`--continue`'s notice, `--conversation <id>`, `--model` and `--effort` work
as before. `--help` gains `--remote-agent` (conversations on remote agents)
and an `acp` subcommand (an Agent Client Protocol stdio server); Tabtivity
passes neither. The embedded notes stop at 1.4.12, so nothing more is known
of 1.5.0. That run signs in with no
account: a private `HOME`, `"modelProvider": "gemini"` in
`~/.gemini/antigravity-cli/settings.json`, a dummy `GEMINI_API_KEY` and
`GOOGLE_GEMINI_BASE_URL` at a dead local port — the UI draws fully, turns
just fail. Its catalog is four Gemini models, so the window note and a
model with xhigh/max stops were *not* seen live; strings only: the binary
keeps `[%d-%d of %d items]`, and 1.3 adds an `xhigh` level (`--effort
low|medium|high|xhigh|max`, a new `EffortXHigh` gauge colour) beside 1.2.14's
`max`, which the footer reader now accepts after the ` · `. The CLI
self-updates the binary it runs from, wherever it sits — check a pinned
build from a read-only directory (the `/releases` list on the updater host
gives each version's `execution_id` for its `antigravity-public` download
URL), and `agy.<ns>.old` beside the installed binary is the build it replaced.
1.5.2 on 2026-11-06: the official Linux updater manifest reports `1.5.2`,
matching the installed binary. A pinned scratch copy with auto-update disabled,
a private home and tmux, dummy Gemini key, and loopback stub completed a streamed
turn (`stub answer done`); `-p` against the same stub also exits 0 with that
answer. At 80×24 and 42×24, captured idle footer, `/model`,
the two-stop Pro gauge moved with →, Enter applying High, and `/effort`.
A resumed `--model gemini-3.8-flash-medium --effort medium` shows the expected
Flash footer and three-stop gauge. Captures replay through `readableScreen`
and the production model/effort/status parsers in `MobileAntigravity.test.ts`.
`--continue` reopens the stored turn and warns when another instance has the
conversation open; `--conversation <id>` also reopens it. Supplying conflicting
model-id effort suffix and `--effort` warns and retains the previous model,
so matching flags were checked separately. Conversation storage remains
`~/.gemini/antigravity-cli/conversations/<id>.db`. The sign-in menu still offers
Google OAuth and Google Cloud; its OAuth page uses the same page-note shape,
and Shift+↓ reaches `(15–34 of 34 lines)` at 42×24. No account was signed in.
Unlike the earlier run, `agy changelog` now supplies notes through 1.5.2:
outside-workspace file approval is now per path, protected commands no longer
auto-approve under `--dangerously-skip-permissions`, remote-agent plugin skills
and macOS Option shortcuts changed, and print mode stops requesting an unused
conversation title. Those permission prompts, authenticated/cloud/remote-agent
flows, macOS/Windows behavior, self-update, and desktop/phone click-throughs
were not live verified. No compatibility change was needed for the checked
model-sheet surface.
1.5.3 on 2026-11-07 (the installed binary, 1.5.2 from `agy.<ns>.old`, both
copied into read-only directories): `main.py` at the default width and at 42
columns and `signin.py` at 42×24 print the same lines on both; `--help`
identical; the 35 captures read the same (sign-in frames differ only in the
wrapped PKCE challenge). 1.5.3 adds each subagent's model to the subagent rows
above the prompt and in `/agents` — not reached here, as the stub starts no
subagent — plus plugin, hook and gateway fixes nothing here touches.
1.5.4 on 2026-11-10 (from the updater manifest's `antigravity-public` tarball,
sha512 checked, in a read-only directory, beside the 1.5.3 copy): `main.py` at
80 and 42 columns prints the same lines on both, `agy models` the same list,
and every `main`/`main42` frame reads the same; `signin.py` at 42×24 and
80×24 differs only in the OAuth link's random parameters. `--continue` with
`--model/--effort` flags still drops the history, as on 1.5.3. No release
notes are published for it.
1.5.5 on 2026-11-11 (the installed copy, made read-only, beside the 1.5.4
copy): `main.py` at 80 and 42 columns prints the same lines, `agy models`
exits 0, `--help` and `models --help` are identical, and 40 of 48 frames read
the same. The other eight are the sign-in link frames at 80×24 and 42×24,
differing only in the PKCE challenge. The 1.5.5 binary carries 1.5.4's
notes: `agy acp` Auto mode, hook input gains `hookEventName`, `cwd`
and `toolCall.id` (nothing here hooks Antigravity's tools), and fixes for
subagent prompts, PgUp/PgDn and the `remote-control` service. Neither the
second-window notice nor a real sign-in was exercised.
1.5.6 on 2026-11-12 (the updater manifest's tarball, sha512 checked and the
same bytes as the installed copy, in a read-only directory, beside the 1.5.5
copy): `main.py` at 80 and 42 columns prints the same lines, `agy models` the
same list, `--help` and `models --help` are identical, and 40 of 48 frames
read the same; the other eight are the sign-in frames, differing only in
the PKCE `state` and challenge (link whole at 80×24, page notes `1–20` and
`14–33` at 42×24 as before). `second.py` shows the `⚠ Conversation already
open` notice with the history. `agy changelog` now carries notes through
1.5.6. 1.5.5 added swarms (`/swarm`, a full-screen `/swarm board`, and a
`● Swarm(<title>)` row in the tray *below* the prompt while one runs) and
Gemini 4 Carbon for `AGY_ADC_AUTH` sign-ins; 1.5.6 adds a `continuation_active`
field to Stop-hook input (nothing here hooks Antigravity), Kitty-graphics bees
in the swarm board, and Auto-mode, plugin, gateway and undo-cursor fixes.
Not reached here, as the stub starts no swarm: whether the swarm tray row
moves the footer the model reader takes. The conversation store gained a
`conversation_parents` table (the search index's companion, joined to
`conversations_fts` in the binary); `conversation_summaries` and its
`parent_conversation_id` are unchanged.
1.5.8 on 2026-11-13 (the updater manifest's tarball, sha512 checked, in a
read-only directory, beside 1.5.6): `main.py` prints the same lines at 80 and 42
columns, apart from the model a fresh home starts on (Gemini 4 Hydrogen, was
Gemini 3.8 Flash). `second.py` shows the notice with the history, and
`store.py` reads the same three turns with identical schemas. `--help` and
`models --help` are identical. The sign-in frames differ only in the PKCE state
and challenge. `/model` now lists seven models: Gemini 4 Hydrogen (Low to
XHigh) and Gemini 4 Carbon (Low to High) are new to API-key sign-ins (1.5.8).
At 80×24 the dialog windows them with `[1-6 of 7 items]` / `[2-7 of 7 items]`,
and the reader numbers the rows and counts the hidden one from that note.
Carbon's effort slider adds an `xhigh` stop, read as such. 1.5.7 made **Auto**
the default `Agent Mode` (headless `-p` too) wherever Auto is available.
Tabtivity neither reads nor sets Antigravity's mode, so a tab now asks less
by Antigravity's own choice. 1.5.8 also adds click-to-expand in the altscreen
rendering mode (not the default) and `agy acp` context updates. Not reached:
swarms and a real sign-in.
1.5.9 on 2026-11-16 (the updater manifest's tarball, sha512 checked, in a
read-only directory, beside 1.5.8): `main.py` prints the same lines at 80 and 42
columns, `second.py` shows the notice with the history, and `store.py` reads
the same three turns with identical schemas. `--help` and `models --help` are
identical. 38 of 49 frames read the same; the rest are the sign-in frames' PKCE
state and challenge and the High stop's note, reworded to `Deeper reasoning for
complex problems — slower but stronger`, which the reader passes on as drawn.
The home no longer gets `bin/webm_encoder`: `/browser` recordings are `.mp4`
files made by Chrome now. `agy changelog` for 1.5.9: a `run_workflow` tool,
`pluginControls` admin settings, `/resume <id>` taking any unique prefix and
naming an unknown id instead of opening the picker (Tabtivity resumes with
`--conversation <id>`), implausible window-size reports ignored, and `agy acp`,
Windows, macOS keychain and MCP fixes. Not reached: swarms, workflows and a
real sign-in.
1.5.10 on 2026-11-17 (the updater manifest's tarball, sha512 checked, in a
read-only directory, beside 1.5.9): `main.py` prints the same lines at 80 and
42 columns, `second.py` shows the notice with the history, `store.py` reads
the same three turns with identical schemas, and `--help` and `models --help`
are identical. `hooks.py format`, `tabs` and `turns` print the same on both;
`events` differs in one place: while a subagent runs, the parent no longer
fires an early `Stop` (`fullyIdle: false`) and the subagent's call no
`PostInvocation` (its "OSC 7501 … done while … waiting for background
subagents" fix). The hook writes `done` on `Stop` only and skips the
subagent's (empty `lastUserInput`), so the record now stays `working` through
a subagent instead of flicking to `done`. The new `queued.py` (a held turn,
two prompts queued, `/model` over them, at 44 and 56 columns) reads the same
footer beside `Press up to edit queued messages` on both. 81 of 89 frames
read the same; the rest are the sign-in frames' PKCE challenge. The `brain/<conversation
id>/` folder (with `scratch`, `.system_generated`, `.user_uploaded`) is laid out
as before. `agy changelog` for 1.5.10: an `Orchestrator` `/model` row for
Gemini Enterprise and ADC sign-ins only (not reachable from an API-key
stub; with more than one planner it is one row with a `Planner` choice),
rate-limit waits of up to 4 minutes retried inside the turn, the terminal
sandbox blocking `~/.config`, `accept-edits` for `--remote-agent`, and Remote
Control and `agy acp` fixes. Not reached: the Orchestrator row, a real
sign-in, and a real model writing a plan (the link shape above).
1.5.11 on 2026-11-18 (the agent install's copy, made read-only, beside 1.5.10):
`main.py` prints the same lines (the first-run model still `Gemini 4 Hydrogen ·
high`), `second.py` shows the notice with the history, `store.py` reads the
same three turns with identical schemas, `--help` and `models --help` are
identical, and `queued.py` reads the same footer at 44 and 56 columns.
`hooks.py format`, `tabs` and `turns` print the same. `events` differs under a
subagent: in two of three runs 1.5.11 fires the parent's early `Stop`
(`fullyIdle: false`) again, which 1.5.10 had stopped (three runs, none). The
hook wrote `done` on it, so a tab's mark flicked to finished while its
subagent worked. It now skips a `Stop` with `fullyIdle: false`, in `hook.sh`
and `hook.ps1` (`each_event_writes_its_turn_word_for_the_tabs_own_conversation`;
the PowerShell twin is not run on Linux). 81 of 89 frames read the same; the
rest are the sign-in frames' PKCE challenge. `agy changelog` for 1.5.11:
`/usage`, `/quota` and `/credits` are hidden under a `GEMINI_API_KEY` and exit
2 under `-p`, Vim-mode undo, `agy plugin validate` taking a zip or URL, and
Remote Control fixes. Not reached: a real sign-in, a real subagent's timing.
1.5.13 on 2026-11-20, partial, on Windows, beside 1.5.11 (the agent install's
copy, sha512 = the manifest's; 1.5.11 its `agy.exe.<n>.old`; no tmux) —
`VERIFIED` stays 1.5.11. `--help` and every subcommand's help identical.
`agy models` adds `gemini-4-neon-{high,xhigh,medium,low}` on top (25 ids);
`antigravityModelLabel` already words `xhigh` (Hydrogen has it since 1.5.11).
`-p`, `-c -p` and a forced tool call against the stub: one conversation of
three turns, `store.py` the same turns, identical schemas, the stored model
read on both. The app's `hook.ps1` (filled as `powershell_script_in`,
registered as `hook_entry`) beside a dumper, with made-up tab variables, the
same on both: `SessionStart` on the first `-p` only; each turn
`PreInvocation`, `PostInvocation` and one `Stop` (`NO_TOOL_CALL`, `fullyIdle:
true`), with `conversationId` and `lastUserInput`; the record names the
conversation, `.turn` ends `done`, `STUBMARK-APP-HINT` reaches the model; tool
commands get `ANTIGRAVITY_AGENT=1`. Self-update on Windows: a copy marked
`attrib +r` still replaced itself with 1.5.13, in its first `--help` run and
under `agy update` (exit 0); denying write with `icacls` stops it from
running at all. `AGY_CLI_DISABLE_AUTO_UPDATE=1` (named in the binary) kept a
plain copy's sha512 through every run. Windows has no fence, so an agy tab
there could update itself behind Manage CLIs: every agy spawn now gets it
(`agent_install::autoupdate_off`, and `apply_unfenced_env` for the unfenced
Windows and Host-session spawns; not confirmed live). `agy changelog`: Gemini 4 Neon in `/model` and `--model`
(1.5.12 API key, 1.5.13 ADC), an altscreen-only scroll line above the prompt,
headings drawn without `##`, `AI: Out of credits` gone from the status line
under an API key, `--remote-control`/`--remote-agent` exit 2 under an API
key, Ctrl/Alt shortcuts following the keyboard layout. Still owed on Linux:
`main.py`, `queued.py`, `signin.py`, `second.py` frames (the footer, and
`/model` with four new rows on top: whether the default or `(current)` row
moves), `hooks.py events`/`tabs` (a subagent's `fullyIdle: false` `Stop`,
`/clear`, `--conversation`, a nested `agy -p`), a real plan's link, a real
sign-in.
The Linux half, the same day, beside 1.5.11 (the install's copy, read-only;
its sha512 unchanged after every run) — `VERIFIED` moves to 1.5.13.
`main.py` (80 and 42 columns), `second.py`, `queued.py` (44, 56), `signin.py`
(42×24, 80×24) and `hooks.py events|turns|tabs|format` print the same as on
1.5.11 apart from ids. The stub's default model is now Gemini 4 Carbon (was
Hydrogen), and the footer reads it. `/model` gains Gemini 4 Neon on top
(`1-6 of 8 items`): the readers take the rows as drawn, the `>` row stays
current, the hidden count follows, and each model's effort stops come from its
own gauge (Neon and Hydrogen have `xhigh`, Carbon stops at `high`). The sign-in
pages differ only in the PKCE challenge and state. A subagent's early `Stop`
(`fullyIdle: false`) did not fire this run; 1.5.11 drew it in one of two runs,
so it is a race, and `hook.sh` skips it either way. Not reached: a real plan's
link, a real sign-in.
**1.5.14** (2026-11-22, the agent install's copy, read-only, beside 1.5.13; run
with `AGY_CLI_DISABLE_AUTO_UPDATE=1`, still named in the binary; its sha512
unchanged after every run) — `VERIFIED` moves to 1.5.14. `--help` and `agy
models --help` identical. `main.py` (80, 42), `second.py`, `queued.py` (44,
56), `signin.py` (42×24, 80×24) and `hooks.py turns|tabs|format` print the same
as on 1.5.13 apart from ids and the PKCE challenge; `store.py` reads the same
turns and model from identical schemas; `remote.py` (rerun on 1.5.13 beside it)
shows the same holders — the tab's process with `conversations/<id>.db`, its
WAL and `presence/<id>.lock` — only fd numbers and timing differ. `hooks.py
events`: the subagent step now also dumps the subagent's own `SessionStart` and
`Stop` (another conversation, `emptyInput: true`) and the parent's early `Stop`
(`fullyIdle: false`), the race 1.5.11 showed once; the tab's record stays on
the parent and `.turn` ends `done`. Frame replay: 79 frames read the same; at
42 columns `/model`'s keyboard hint now wraps onto two rows, so the window shows
six models (`[3-8 of 8 items]`) and the readers follow the drawn rows, `(current)`
and the hidden count. Changelog items near what Tabtivity reads, not exercised:
the `Orchestrator` row in `/model` with Planner/Executor and their efforts (the
status line then names the planner), `/thinking`, Esc right after a send now
cancels it (`Message not sent: canceled before it was sent`), Auto mode reads
outside the workspace without asking, `AI: Out of credits` only with a positive
balance. Not reached: a real plan's link, a real sign-in.

**1.5.15** (2026-11-23, Linux, read-only binary copy and Gemini stub).
The model and effort dialogs, queued footer at 44 and 56 columns, sign-in
screens, hook registration, distinct same-folder tabs, resume and concurrent
conversation warning were exercised again. Both store schemas and the three
prompt/answer pairs matched 1.5.14. The remote-store probe still observed
separate conversation presence locks. With `AGY_CLI_AUTO_COMPACT_OVERRIDE=80%`,
`/context` showed a threshold of 838.9k and `/model` marked the active row
`(current · 838860)`. Keep the count out of the picker label. The threshold
is a candidate for the Reader's context card. Over ACP stdio, `session/load`
replayed all three prompts and answers in order before its reply, which
also carried models, modes and config options. An unknown session returned
`-32002`. Restoring a pending approval on reattach remains untested.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.15)

**1.5.16** (2026-11-24, Linux, read-only binary copy and Gemini stub, beside
1.5.15 from its GitHub release asset). `--help` adds `-r` and `--resume` as
aliases of `--conversation` (Tabtivity keeps passing `--conversation`).
`main.py` (80, 42), `second.py`, `queued.py` (44, 56), `signin.py` (42×24,
80×24), `hooks.py events|turns|tabs|format`, `store.py` (identical schemas,
the same three prompt/answer pairs) and `remote.py` (the tab's process holds
`conversations/<id>.db`, its WAL and `presence/<id>.lock`; a subagent and
`/clear` as before) read as on 1.5.15. Frame replay: 89 frames the same, the
sign-in frames differ only in the PKCE challenge. New: when the model calls
`update_steps` (`steps[]` of `title` + `status` ∈ pending, in_progress, done,
skipped, failed; at most 12), the working line reads `1/3 steps ·
Generating...` with a `⎿ ✓ / ● / ○` checklist under it, above the input box;
`antigravity/steps.py` forces one through the stub (`STUB:HOLD`), and the
readers see no question, picker or lamp there and still read the footer's
model and effort. Changelog items not exercised: user skills from
`~/.agents/skills` (agy's own are `~/.gemini/config/skills/<name>/`, which
wins on a name clash); Auto mode now writes outside the workspace without
asking inside a VCS repo or when only adding content (the fence still bounds
it); `agy acp` forwards subagent approvals and questions; quota refreshed
during long turns; thinking and each tool timed separately in the status line.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.16)

**1.5.17 (2026-11-25, Linux).** A pinned copy against the Gemini stub
resumed by ID and with `--continue`. The dedicated two-window probe saw
the already-open warning and the history. The 30 matching frames from the
80- and 42-column runs replayed identically through the readers. All three
prompt/answer pairs decoded and the store schemas matched 1.5.16. Upstream
added mouse selection in the fullscreen composer and changed Orchestrator
to run a single agent when planner and executor share both model and effort.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.17)

**1.5.18 (2026-11-26, Linux).** A read-only copy of the updater manifest's
build (sha512 checked; unchanged after every probe, so it never updated
itself) beside 1.5.17's GitHub asset, against the Gemini stub. `--help` and
`models` help are unchanged. `main.py` (80, 42) and `second.py` ran as on
1.5.17; `hooks.py events|turns|tabs|format` print the same events, records
and turn words on both; `queued.py` (44, 56), `steps.py` and `signin.py`
(42×24, 80×24) were run on both; `remote.py` reads the same processes, held
files, `presence/<id>.lock`, WAL growth, subagent and `/clear` with ids
masked; `store.py` decodes the same three prompt/answer pairs and finds the
schemas identical. Frame replay: 96 frames the same, the eight sign-in
frames differ only in the PKCE challenge. Upstream fixed image attachments,
`file:///` paths under permission rules and the Remote Control browser view,
none of which Tabtivity reads.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.18)

**1.5.20 (2026-11-30, Linux; 1.5.19 not run on its own).** Read-only copies
beside 1.5.18 (sha512 unchanged after every probe) through
`antigravity/round.sh` and `antigravity/rewind.py`, both new. Two changes
reached Tabtivity. **`/model`:** the session's row now carries the context
window, `(current · 512K)`, which left the note in the picker's label and no
current row (`antigravity.ts` `CURRENT`, fixed and tested). `/model`'s echo
gains `with a 512K context window`; nothing reads it. **Esc Esc:** one Esc on
an idle, empty box draws `press esc again to rewind` (full screen: `… to
browse or rewind`); a second opens the rewind picker (inline) or transcript
mode (full screen). Inline, the picker drops the Chat's paste and takes its
Enter for `(current)`, so the message is lost, nothing rewound; full screen the
send goes through. Stop (`stopWouldRewind`) holds its Esc back while that hint
is drawn, on both screens; an Esc pressed by hand in the terminal still opens
the picker, and a send into it is lost. A stop on a working turn interrupts as
before. `--help` adds `conversations` (list, clean, compact): `compact` keeps
`<id>.db` at its path and the newest `gen_metadata` row whole, writes backups
to the sibling folder `conversations_precompact`, so the store reader,
`agy_model` and the conversations export are untouched (it skips one modified
in the last 10 minutes). `-p --conversation <unknown>` now exits 1 (1.5.18
started a new one, exit 0); Tabtivity passes `--conversation` only to the TUI.
Read the same on both: `main.py` (80, 42), `second.py`, `hooks.py
events|turns|tabs|format`, `queued.py`, `steps.py`, `remote.py` (run alone:
run at once, the two see each other's fixed tab id) and the store schemas. A
nested `agy -p` can also fire `PreInvocation`/`Stop` under the parent's
conversation id; a race on both versions, kept off the record by
`ANTIGRAVITY_AGENT`. Frame replay: the model rows above, a wording-only
`effort` screen and the sign-in PKCE fields. Not reached: a Google sign-in,
other wordings of the window (`1M`: made-up rows only), `/rename` before a
first message, a real plan's link, the window, the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.20)

**1.5.21 (2026-12-01, Linux).** A read-only copy beside 1.5.20 (sha512 unchanged
after every probe), `round.sh` and `rewind.py` on both, one after the other.
`--help` identical. Same on both: `main.py` (80, 42), `second.py`, `hooks.py
events|turns|tabs|format` (but for the nested `agy -p` race noted at 1.5.20),
`queued.py`, `steps.py`, `remote.py` (ids and fds masked), `store.py`'s schemas
and prompt/answer pairs, and the rewind, compact and undo steps. Frame replay:
114 frames the same; the rest are sign-in nonces and the version string.
Changelog items near what Tabtivity reads, not exercised: hooks may return
`overwriteResult` (Tabtivity's hook returns only its hint), `conversation://`
links drawn as plain text, skill folders loading one version.
Not reached: a Google sign-in, the window, the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.21)

**1.5.22 (2026-12-02, Linux).** The binary from the agent install's `bin/`
(`agy`, the 1.5.21 beside it as `agy.<ns>.old`, sha512 matching the kept
1.5.21 copy), copied read-only; sha512 unchanged after `round.sh` and
`rewind.py`. `round.sh` ran on both, one after the other, on a machine at load
60–80: the same on both but for three timing races (the nested `agy -p`'s
`PostToolUse` landing after the probe's read, a `Stop` pair's order, `remote.py`'s
mid-turn copy reading 3 or 4 pairs, the last two seen on 1.5.18 too). `--help` gains
`usage` (account quota; nothing in Tabtivity calls it) and nothing else. Frame
replay: 115 frames the same; the eight sign-in frames differ only in the PKCE
challenge and `state`. `hooks.py events` shows every hook payload gaining
`rootConversationId` (equal to `conversationId`, a subagent's names its
parent) and `PostToolUse` gaining `result`; the app's hook reads `conversationId`
and `parentConversationId` by exact quoted key, so neither is taken for the
other (`hook.sh` `field`), and still skips a subagent by its empty
`lastUserInput`. `rewind.py`: the Esc Esc hint, picker and `conversations
compact`/`--undo` as in 1.5.20; `-p --conversation <unknown>` still exits 1.
Changelog items near what Tabtivity reads, not exercised: full-screen
mouse-wheel scrolls the conversation instead of cycling prompt history, headless
`/model` lists label-only custom models, hooks.json command hooks carry the
conversation id and tool result (seen above). Not reached: a Google sign-in, the
window, the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.22)

**1.5.23 (2026-12-03, Linux).** The agent install's `bin/agy`, copied
read-only; sha512 unchanged after `round.sh` and `rewind.py`, beside
yesterday's 1.5.22 captures (load 5). `round.sh` the same with ids masked but
for the step boundary of the shell-tool `agy -p` (1.5.22's read fell mid-turn,
`turn=working`; the record is the outer conversation on both), sign-in nonces,
fd numbers and mtimes; `remote.py` sees the same files held (presence lock,
conversation db and WAL) and the same WAL sizes per turn. `--help` and
subcommand help identical. Frame replay: 114 the same; the sign-in frames
differ only in the PKCE challenge and `state`. `rewind.py` the same as 1.5.22.
The `You have exhausted your quota` string `limitHandoff.ts` matches is still in
the binary. Changelog items near what Tabtivity reads, not exercised: an
`adaptive` colour scheme, `/config`'s Editor Mode row, `Ask`-rule approvals no
longer saving allow rules, `agy acp` `session/fork`. Not reached: a Google
sign-in, the window, the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.23)

**1.5.24 (2026-12-04, Linux).** The updater manifest's tarball (sha512
checked), read-only, beside 1.5.23 rerun the same evening. `--help` identical.
`round.sh` the same with ids masked except the subagent step: the subagent's
conversation no longer fires `SessionStart`, and the parent fires an extra
`Stop` with `fullyIdle: false` while the subagent runs — the session hook
already skips that one (`hook.sh`), and the probe's turn record ends `done`.
Frame replay: 95 the same; sign-in frames differ only in the PKCE challenge and
`state`. Changelog items near what Tabtivity reads, not exercised: interactive
and `-p` launches no longer auto-resume unrelated interrupted conversations in
the background; `default`/`accept-edits`/`auto` now ask before touching
`.env`, `.git` and `~/.gemini`. Not reached: a Google sign-in, the window, the
phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.24)

**1.5.25 (2026-12-06, Linux).** The updater manifest's tarball (sha512
checked), read-only; sha512 unchanged after `round.sh`, `rewind.py` and the new
`limit.py`, beside the 1.5.24 captures (`rewind.py` and `limit.py` rerun on
1.5.24 the same afternoon). `--help` differs only in `remote-control`'s
description; subcommand help identical. `round.sh` the same with ids masked
but for timing on a machine at load 50: the shell-tool `agy -p`'s hook events
landing in the next step's read, the subagent's `SessionStart` back (as in
1.5.22–1.5.23; 1.5.24's run lacked it) and no parent `Stop` with
`fullyIdle: false` this time — every subagent event carries an empty
`lastUserInput`, so the session hook skips them, and the turn record ends
`done`. Hook payload keys identical per event. Frame replay: 96 the same; the
sign-in frames differ only in the PKCE challenge and `state`. `rewind.py` the
same. `limit.py`: a plain 429 is retried nine times on both, then printed as
`⚠ agent executor error: … Error 429, Message: …`, which `limitHandoff.ts` does
not read (an old gap; an `ErrorInfo` `QUOTA_EXHAUSTED` stops the retries but
prints the same shape). Left unread on purpose (decided 2026-12-06): a plain
429 is also a short rate limit, and a false limit dialog is worse than none.
Read a quota line only once a real account at its limit shows its wording. The binary gains `5-hour usage limit reached` and `5-hour
third-party usage limit reached` (the changelog: no longer retried as transient);
`limitHandoff.ts` now reads both at a line's start, how the CLI words them
unseen. `AGY_CLI_DISABLE_AUTO_UPDATE`, `ANTIGRAVITY_AGENT` and `You have
exhausted your quota` still in the binary. Changelog items near what Tabtivity
reads, not exercised: `CLI_GRAPHICS` renamed `AGY_CLI_GRAPHICS` (Tabtivity sets
neither), user `PreToolUse` hooks fail open (Tabtivity registers none for agy),
`/theme` live preview. Not reached: a Google sign-in, a real limit, the window,
the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.25)

**1.5.26 (2026-12-08, Linux).** The updater manifest's tarball (sha512
checked), read-only, beside the 1.5.25 captures from 2026-12-06; sha512
unchanged after `round.sh`, `rewind.py` and `limit.py`. `--help` and every
subcommand's help identical. `round.sh` the same with ids masked: hook payload
keys identical per event, the subagent's `SessionStart` still fires, the parent
fires the `Stop` with `fullyIdle: false` while it runs (as 1.5.24; 1.5.25's run
lacked it) and the turn record ends `done`; `remote.py` sees the same files
held. Frame replay: 96 the same; the sign-in frames differ only in the PKCE
challenge; `rewind.py`'s frames the same as the 1.5.25 ones. `limit.py` the
same on a plain 429 (eleven requests, the `⚠ agent executor error` row) and on
an `ErrorInfo` `QUOTA_EXHAUSTED` (three requests); both stay unread by
`limitHandoff.ts`, as decided 2026-12-06. `AGY_CLI_DISABLE_AUTO_UPDATE`,
`ANTIGRAVITY_AGENT` and `You have exhausted your quota` still in the binary;
the 5-hour strings are unchanged (the new match is only the changelog text
embedded in the binary). Changelog items near what Tabtivity reads, not
exercised: `transcript.jsonl` failed appends roll back (the artifact-link
check reads it), OSC 8 hyperlinks no longer split across wrapped lines and
plain path tokens no longer linked, the model stream idle timeout back to
5 minutes, `/logout` clearing the account's overrides, the rest `agy acp` and
`--remote-agent` only. Not reached: a Google sign-in, a real limit, the window,
the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.26)

**1.5.27 (2026-12-09, Linux).** The updater manifest's tarball (sha512
checked, fetched with `dl-parallel.sh`), read-only, beside the 1.5.26 captures
from 2026-12-08; sha512 unchanged after `round.sh`, `rewind.py`, `limit.py` and
`effort.py`. `--help` differs in one line: `--effort` lists `none|low|medium|
high|xhigh|max`; every subcommand's help identical. `round.sh` the same with
ids masked: hook payload keys identical per event, the subagent's
`SessionStart` still fires (`emptyInput: true`, skipped by the session hook),
the turn record ends `done`, `format` still sets `ANTIGRAVITY_AGENT`;
`store.py` schemas identical and three prompts/answers decode; `remote.py` the
same files held (a transient `git ls-files --others` child of the CLI shows in
`/proc`, no store fds, so the lock scan never counts it). Frame replay: 134 the
same, the rest differ only in `live.screen` (a spinner frame) and the sign-in
PKCE/state. `rewind.py` the same, `compact`/`--undo` too. `limit.py` the same on
a plain 429 (eleven requests, the `⚠ agent executor error` row) and on an
`ErrorInfo` `QUOTA_EXHAUSTED` (three): both stay unread by `limitHandoff.ts`,
as decided 2026-12-06. The 5-hour and `You have exhausted your quota` strings
are unchanged. New: `--effort none`. A model without that stop clamps it to its
lowest (`effort.py`: `--model gemini-3.1-pro-high --effort none` runs as
`Gemini 3.1 Pro · low`, identical on 1.5.26's binary, which accepts the word
silently too); `agy models` lists no `none` id. The footer readers now word a
`· none` footer (`EFFORT_WORD`, `ANTIGRAVITY_EFFORT`), unseen; the New-agent
effort list for `agy` (`agent_defaults::capabilities`) stays without it, since
no model offers the stop. Changelog items near what Tabtivity reads, not
exercised: `/resume` loads conversation details once per switch, a
`PreToolUse` hook that asks or denies on a tool without static permission
resources now prompts (Tabtivity registers none for agy), `agy usage`/`/usage`
crash on a bucket without a reset time (Tabtivity does not read it), the rest
`agy acp`, Remote Control and `--remote-agent` only. Not reached: a Google
sign-in, a real limit, the window, the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.27)

**1.5.29 (2026-12-11, Linux; 1.5.28 skipped, see below).** The updater
manifest's tarball (`manifests/linux_amd64.json`; sha512 checked, fetched with
`dl-parallel.sh`), read-only, beside the 1.5.27 captures; sha512 unchanged after
`round.sh`, `rewind.py`, `limit.py`, `effort.py`, `usage.py`. The manifest only
ever names the newest build (its URL carries a build number), so 1.5.28 could
not be fetched; its changelog is read from `agy changelog`, which prints every
release's notes offline (1733 lines, 1.5.29 first). `--help` differs in two
lines: top-level `login` (`--no-browser`, `--status`) and `logout`. `round.sh`
the same with ids masked: `store.py` schemas identical and three prompts/answers
decode, `remote.py` the same files held, hook payload keys identical per event;
the subagent run now shows the `Stop` shapes the section above names (the
subagent's own `Stop`, `emptyInput`, then the parent's `fullyIdle: false`, then
the final `fullyIdle: true`; 1.5.27's run was quick enough to show none) and the
turn record still ends `done`. Frame replay: 161 the same, the rest differ only in
`live.screen`, the sign-in PKCE/state, the shifted indexes of a picker under a
`ctx` label (below) and a frame one run had and the other did not. `limit.py`
the same on a plain 429 (eleven requests) and on an `ErrorInfo`
`QUOTA_EXHAUSTED` (three, same rows on 1.5.27); both stay unread by
`limitHandoff.ts`, as decided 2026-12-06. `--effort none` clamps to `· low`
as in 1.5.27. The unconfigured sign-in menu is unchanged; the "Google OAuth"
link now asks for one more scope (`…/auth/aicode`), which the phone's reader
carries through (`signIn.url`, one more wrapped row at 42 columns). `signin.py`
had pressed the menu's entries blind through `first_run` and so showed the link
page, not the menu, on both versions: it now waits for the menu.
`login` is now used (2026-12-12; 1.5.27 answers `unexpected argument "login"`,
exit 2, 1.5.28 could not be fetched): a sign-in tab runs `agy login
--no-browser` on a host `agy` 1.5.28 or later (`agent_versions::antigravity_has_login`),
and `agy login --status` (exit 1 and `Error: not signed in; run 'agy login' to
sign in` signed out; a login it could not verify exits 1 too, see below)
refines the signed-in answer (`services::antigravity_login`). Probed with the new
`scripts/verify-cli/antigravity/login.py` on 1.5.29 at 80 and 42 columns: an
intro line (`Open this URL in a browser to sign in with Google:`), a blank row,
the link on one line (the same `accounts.google.com/o/oauth2/auth` link with the
`aicode` scope and the `antigravity.google/oauth-callback` redirect, which a pane
wraps hard), a blank row, `Paste the authorization code (or full callback URL)
and press Enter:`; an empty line is read past and the end of input ends it with
`Error: login cancelled: no authorization code was entered`, exit 1. The phone decides
a finished login by the CLIs overview, or by the line below.
Stubbed (2026-12-12, 1.5.29: a made-up `antigravity-oauth-token`
`{"token":{…},"auth_method":"consumer"}`, `HTTPS_PROXY` to a local CONNECT stub
answering as `oauth2.googleapis.com` and `daily-cloudcode-pa.googleapis.com`,
its certificate in `SSL_CERT_FILE`): `login --status` always refreshes the token.
It exits 0 with `Signed in (Google OAuth).`; `agy login --no-browser` given a code
the stub accepts ends with `Signed in as <account>.`, exit 0, which
`saysSignedIn` already matches; a 400 `invalid_grant` is exit 1 and
`Error: not signed in (saved credentials are expired or revoked); …`; offline or
on a 500 it is **exit 1 as well**, `Error: could not verify saved credentials:
…`, so only "not signed in" counts as signed out (`antigravity_login::from_run`).
`agy usage --json` words all three as `Please sign in to view account usage`
once the access token is past its expiry, so its `signed_out` is checked against
`login --status` (`usage_failure`). Re-check all three when the words move.
New: the opt-in `usageIndicators` setting (`["context","quota","reset"]` in
`settings.json`, off by default) draws `ctx 19k/1M` into the rule under the
input box (`ctx 19.1k/1M` in the next run). The footer, idle, working, queued
and `after_turn` frames read the same with and without it; `/model` did not:
`readableScreen` keeps the label as a row between the box and `Switch Model`,
so `dialogFrameStart` took the heading for the frame's start and the Reader
kept the empty box and the rule above the sheet. Fixed (`USAGE_DIVIDER` in
`mobile-web/src/terminal/antigravity.ts`; test in `MobileAntigravity.test.ts`,
1.5.28 block). The `quota` and `reset` indicators land in the built-in status
line and need account quota data, so they could not be drawn offline: unverified.
Changelog items near what Tabtivity reads, not exercised: the auto-generated
conversation title applies at once (`conversation_title` in a custom
`statusLine`, now read: `services::antigravity_line`, and OSC 7501, which
Tabtivity does not set), `agy usage` and the
`statusLine` JSON omit `remaining_amount` when a bucket has no count (`agy usage
--json` is now read: `agent_usage::antigravity_panel` for 1.5.29 and later, by
field name; the signed-in envelope, seen from the same stub, is
`command.data.groups[].buckets[]` with `name`, `remaining_fraction`,
`reset_time`, a real account's names and figures unverified; signed out it is
exit 1 and `Error: Please sign in to view account usage.`, re-checked on 1.5.29
with `scripts/verify-cli/antigravity/quota.py`, which also lists the bucket-shaped
objects of a signed-in answer; the `statusLine` JSON is read by
`services::antigravity_line`, which takes no quota), `NON_RETRYABLE_QUOTA_EXCEEDED` answers fail at once instead of
being retried (a Google-API code the stub's Gemini path never sends), queued
prompts no longer stick after a cancel with subagents running, `/resume`,
`/rewind`, `--continue` show a `Loading conversation` line, a resumed
conversation whose model left the catalog falls back to a default, `mcp_config.json`
is written `0600`, the rest `agy acp`, Remote Control and `--remote-agent`
only. Not reached: a Google sign-in, a real limit, the window, the phone.
[Antigravity release notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.29)

**1.5.30 (2026-12-12, Windows, headless only).** The updater manifest's
`cli_windows_x64.exe` (sha512 checked) beside 1.5.29 from the GitHub release's
`agy_cli_windows_x64.zip`. **One reader fix:** the opt-in `Usage Indicators`
divider is now a rounded percentage (`ctx 42%`, was `ctx 420k/1M`), which
`USAGE_DIVIDER` did not match; it takes both (test in `MobileAntigravity.test.ts`,
the row built from the changelog's wording, not captured). Same changelog item:
the status line's `used_percentage`/`remaining_percentage` now count to the
auto-compaction ceiling while `context_window_size` stays the raw window, so
"context left" reads as left before compaction. Run on both, Gemini stub or
signed out: `--help` of every subcommand the same, `login --status` and `usage`
the same words and exits, `-p` text and JSON, hook payload keys and order, the
app's `hook.ps1` over a turn and a `--continue` the same. `login --no-browser`
differs in its link alone, which asks the one scope `…/auth/flexible-api`. The
dialog, footer and sign-in texts were compared as strings in the binaries, no
screen drawn (no tmux there). Not exercised: `round.sh` and the frame replay,
`statusline.py`, the footer and `/model` on a screen, an approval, a signed-in
`usage --json` (shared-pool Workspace groups now print), a live tab, the phone.
Holding a version on Windows: `icacls` denying write and delete on the copy and
its folder kept the hash, and the binary still ran.

**1.5.31 (2026-12-15, Windows, headless only).** The updater manifest's
`cli_windows_x64.exe` (sha512 checked, unchanged after the run) beside 1.5.30's.
No reader fix. New `antigravity/headless.py` runs both without tmux: `--help`
of every subcommand identical, `login --status`/`--no-browser`, `-p` text and
JSON, `--continue -p`, `models` (same ids) identical; `usage` the same exit 2
and words on a Gemini API key; the hook events' payload keys and order the same
(`SessionStart`, `PreInvocation`, `Stop`, a `--continue` without
`SessionStart`); the stub saw three requests on each. `AGY_CLI_DISABLE_AUTO_UPDATE`,
`ANTIGRAVITY_AGENT`, `You have exhausted your quota`, both 5-hour strings,
`Switch Model`, `? for shortcuts` and `Loading quota summary` each still in the
binary, counts equal. Changelog items near what Tabtivity reads, not exercised
(no tmux): `/model` and `--model` now take a family's server default effort
when switching family (Tabtivity passes no `--model`/`--effort`; the footer
reader reads whatever effort shows); sign-in URLs on the waiting screen no
longer padded with spaces (the phone's sign-in reader trims anyway); custom
`statusLine` output keeps no trailing `\r` and clears on empty CRLF output
(`antigravity_line` prints plain `\n`); `agy models`/`usage` text now stripped of
control characters; unsandboxed shell commands get no credential-proxy
`HTTP_PROXY` unless a plugin rule applies; `/usage` panel no longer stuck on
`Loading quota summary...`; the rest `agy acp`, `--remote-agent`, Remote
Control and `/swarm`. Not exercised: `round.sh`, frame replay, `statusline.py`,
the footer, `/model` and sign-in screens, an approval, a live tab, the phone.

**1.5.32 (2026-12-16, Linux).** The updater manifest's tarball (sha512 checked)
beside 1.5.31's, which the manifest no longer names: the GitHub release's
`agy_cli_linux_x64.tar.gz` (the release lists every platform's asset; no
checksum file), both read-only, hash unchanged after the runs. No reader fix.
`--help` differs in two lines, `--hub` / `--hub-port` (a web UI instead of the
terminal UI; in no release note, Tabtivity passes neither); every subcommand's
help the same. `round.sh` on both, one after the other, every probe exit 0:
`store.py` schemas and stored model the same, `login.py` and `quota.py` the
same words, exits and sign-in link, `rewind.py` the same, frame replay 109
frames the same and none differing, `statusline.py approval` (run twice per
version): the approval order is unchanged (`tool_use` with the flag after
`PreToolUse`, answered gives `working` then `idle`, refused gives `idle` and no
hook event, an Esc on a streaming turn still ends `idle`). 1.5.32 runs the
command a little less often (the stub's 200 ms turns now sometimes show no
`working` payload at all, `rate` 3 runs against 7 over a turn; runs vary
between runs on both versions, so only the direction is noted): `line.sh` does not need
a `working` payload. `hooks.py` the same hook order; the subagent run shows the `fullyIdle:
false` `Stop` again (timing, as 1.5.29). `remote.py`: the process now holds
the conversation's `.db` open on two descriptors (one more `.db`/`-wal` pair
in `/proc/<pid>/fd`), the presence lock and the WAL salts behave as before, a
copy taken mid-turn read three prompts once, the final copies four; the remote
Chat reads `environ`, `presence/` and the store files, never descriptors, so
nothing reads it. Strings still in the binary with equal counts:
`AGY_CLI_DISABLE_AUTO_UPDATE`, `ANTIGRAVITY_AGENT`, `You have exhausted your
quota`, `Switch Model`, `? for shortcuts`, `Loading conversation`; new:
`third-party quota reached` (a hard quota exhaustion now, from the changelog;
`limitHandoff.ts` reads no agy quota error, as decided 2026-12-06).
Changelog items near what Tabtivity reads, not exercised: `Esc` leaves `!`
shell mode or a focused item before it interrupts a turn (the Chat's interrupt
sends Esc to an idle input or a turn, never in `!` mode; a held turn
cancelled by Esc behaved the same); `-i` / `--prompt-interactive` waits for
sign-in and trust before it sends; `settings.json` is no longer rewritten at
startup and a symlinked one is written through; conversation summaries load
from SQLite at startup and the legacy summary file is checkpointed instead of
rewritten every second; the localhost HTTPS listener and its certificate are
gone; saved media become artifacts; the rest Remote Control, `agy acp` and
`--remote-agent`. Not reached: a Google sign-in, a real limit, the window, the
phone.

**1.6.0 (2026-12-17, Linux).** The updater manifest's tarball (sha512 checked,
manifest shape unchanged) beside 1.5.32, read-only, hash unchanged after the
runs. **One reader fix:** while a tool waits on its approval 1.6.0 appends the
Agent View's counter to the footer (`esc to cancel   Gemini 3.1 Pro · low · ⚑ 1
needs you · alt+[ agents`; at 60 and 44 columns the model gives way to it).
`antigravityFooter` saw four columns, so the phone's model chip lost the model
for the length of the approval (frame replay: `live.status` null on 3 of 109
frames, question and decision lamp unchanged). The reader now cuts that tail
(`AGENT_VIEW_TAIL`); the test in `MobileAntigravity.test.ts` holds the real
rows. `--help` gains `--server`, `--no-server`, the `agentview` and `server`
subcommands and `remote-control pair`; no other subcommand's help moved.
`round.sh` on 1.6.0 (every probe exit 0) against 1.5.32's round, and the login,
quota, headless, effort, usage and limit probes: the same output. `store.py`:
schemas and stored model the same; `jetbox_summaries_proto.pb` is gone and a
`media_cas/` folder is new (empty after text-only turns). **Open:**
`agent_history`'s Antigravity roots do not include `media_cas/`, so if a
conversation's images live there an export leaves them out; nobody has seen it
filled yet. `statusline.py`: the 33 payload keys and the approval order the
same. `hooks.py` events, turns, tabs, format: the same order, keys and
`ANTIGRAVITY_AGENT=1`; new `hooks.py fast` (the Chat's paste the moment the
footer shows, on `--conversation`, `--continue` and a bare launch, because hook
discovery left the startup path): `PreInvocation`, `Stop`, the records and the
hint mark as on 1.5.32. `remote.py`: presence lock, WAL salts and process
environ as before. New `server.py`: the shared server is off by default; a bare
launch leaves no process or socket, `--server -p` fails without starting one,
`agy server status` prints `Status: inactive`; `agy server start` needs a saved
login, so it is unverified. A user who sets `Shared Server` to `attach` or
`auto-start` gets a server that outlives the tab and whose environment is not
the tab's; Tabtivity never sets it, and it was not exercised. New
`agentview.py`: Alt+[ / Alt+], `agy agentview` and `agentViewOnStart` all give
the footer back under the input box (Tabtivity sends none of them). Strings
still in the binary with equal counts: `AGY_CLI_DISABLE_AUTO_UPDATE`,
`ANTIGRAVITY_AGENT`, `You have exhausted your quota`, `Switch Model`, `? for
shortcuts`; `AGY_ENABLE_SHARED_SERVER` is gone. Changelog items near what
Tabtivity reads, not exercised beyond the runs above: subagents and
`run_workflow` workers run non-interactively; headless sessions are left out of
Remote Control lists; credential files are blocked from the agent's tools. Not
reached: a login (`server start`, a real quota, sign-in), the window, the
phone. [Antigravity release
notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.0)

**1.6.1 (2026-12-20, Linux).** The updater manifest's tarball (sha512 checked,
manifest shape unchanged) beside 1.6.0, read-only, hash unchanged after the
runs. **One reader fix, an old gap 1.6.1 widened:** while a subagent runs the
footer gains a count after the model (1.6.0 `Gemini 3.1 Pro · low · 1
subagent(s)`, 1.6.1 `… · 1 subagent · /agents`; under about 50 columns the
model alone). `antigravityFooter` read that as a fourth column and gave no
model, so the phone's model chip went blank for the subagent's length (also on
1.6.0, never seen before). It now cuts the count (`SUBAGENT_TAIL`, beside
`AGENT_VIEW_TAIL`, either order); test in `MobileAntigravity.test.ts`, 1.6.0
and 1.6.1 subagent block. New probe `subagent.py` (a subagent held 40 s by
`STUB:SLOW`). `--help` differs only in `remote-control unpair`. `round.sh` on
1.6.1 against a fresh 1.6.0 round (every probe exit 0): the same hook events,
keys and `ANTIGRAVITY_AGENT=1` (only the order of a final `Stop` against the
step's printout moved, timing), the same approval order and `statusLine` keys,
the same store schemas and stored model, `remote.py` locks and WAL salts as
before; `login`, `quota` (signed out exit 1), `headless`, `effort`, `usage`
and `limit` print the same. Frame replay (`frames.probe.ts`, 117 frames): 108
the same, the rest only `live.screen` on one frame or frames the old label
lacks. Strings with equal counts: `AGY_CLI_DISABLE_AUTO_UPDATE`,
`ANTIGRAVITY_AGENT`, `You have exhausted your quota`, `Switch Model`, `?
for shortcuts`, `Run /upgrade to unlock.`. Changelog items near what
Tabtivity reads, not exercised: Agent Plugins 1.1.0 `hooks.json` loading
(`hooks.py format` still runs the app's hook from `~/.gemini/config/hooks.json`),
`/upgrade` and the `PLAN` section of `/usage` and the `Run /upgrade to unlock.`
hint on plan-locked models in `/model` (hidden for API-key and signed-out
sessions, so never drawn here: the `Paid plan · …` note reader is as last
checked), media-only prompts and `(attached media)` rows (not sent), OSC 7501
titles on every state (xterm.js answers no probe, so tabs see none) and OSC 9;4
on in `tmux` (tmux drops it unless `progressbar` is a terminal feature), the
`read_file` line prefix gone. Still open from 1.6.0: `media_cas/` in the
history roots, `Shared Server` set by a user. Not reached: a login, the
window, the phone. [Antigravity release
notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.1)

**1.6.2 (2026-12-22, Linux).** The updater manifest's tarball (sha512 checked,
manifest shape unchanged) beside 1.6.1, both read-only, hashes unchanged after
the runs. **Fixes, all found by this round, all but the scrolling list older than 1.6.2:**
(1) `AGY_CLI_DISABLE_AUTO_UPDATE=1`, what every spawn set, is ignored up to
1.6.1: a writable 1.6.1 copy replaced itself with 1.6.2 in a TUI launch and in
`agy models`, with the variable unset or `1`, and held with `true` (new
`updater.py`; 1.6.2's notes say `1` and `on` work from here). Spawns now set
`true`. (2) agy wraps a long dialog row onto column 0, so the phone's and the
desktop Chat's question reader ended the run there: an `ask_question` with long
choices showed no card, and an approval with a long "always allow" row lost the
rows under it, the refusal too (`FLUSH_WRAP_AGENT`). On a multi-select
question Space ticks and Enter sends, so a tap on a box submitted without it,
and `Write-in...` opens a text field on Enter (`antigravityRows`, both in
`selectAgents.ts`; untested id `mobile.question.antigravity`).
1.6.2 also scrolls a list taller than the pane under `↑ N more` / `↓ N more`,
read by the existing window reader. (3) Under about 46 columns the four-stop
effort slider runs off the pane (`xhi`, `x`): `readAntigravityEffort` named a
stop by the cut word, or read no slider. Also: an `agent_launch_defaults` model
whose id names an effort (`…-high`) together with a different default effort made
agy refuse the model and start on its own default (`--model … conflicts with
--effort=low`, 1.6.1 too); `agent_defaults` now passes no `--effort` beside such
an id. Tests in `MobileAntigravity.test.ts` and `agent_defaults.rs`.
`--help` differs only in `plugin` (`name@marketplace`, no `link`). With an API
key the default model is now **Gemini 4 Neon · high** (four stops, low to
xhigh; was 3.1 Pro · low); its stored id `gemini-4-neon-high` words as the
footer does. The first-run data-sharing box is drawn unticked (`agy.py` presses
Space only on a tick). `round.sh` (every probe exit 0; `remote.py` rerun one at
a time), `rewind.py` (both modes, the walk 105/105 on each), `hooks.py fast`,
`server`, `agentview`, `subagent`, `statusline compat|command`, `login`,
`quota`, `headless`, `effort`, `usage`, `limit` against a fresh 1.6.1 round: the
same hook events, keys, `statusLine` approval order, store schemas, locks and
footer shapes. `agy conversations compact` skipped the probe's small
conversation as "nothing to reclaim" (twice; 1.6.1 compacts it), so no
compacted store was read on 1.6.2. New `ask.py`: the question dialog, and three
`read_file` calls in one response (`STUB:PAR`; 1.6.2 runs parallel-safe calls
at once) leave the same step rows as 1.6.1; the app's store reader was not run
on them. Frame replay beyond the model change: the scrolled question and the
new picker rows. Strings with equal counts: `AGY_CLI_DISABLE_AUTO_UPDATE`,
`ANTIGRAVITY_AGENT`, `You have exhausted your quota`, `Switch Model`, `? for
shortcuts`; the set of `AGY_*` names is the same. Changelog items near what
Tabtivity reads, not exercised: `ask` rules winning over saved `allow` rules
(Tabtivity writes none), rewind in `--remote-agent` sessions, recalling a queued
message, the status line's `transcript_path` and sandbox fields (not read).
Still open from 1.6.0: `media_cas/` in the history roots, `Shared Server` set by
a user. Not reached: a login, the window, the phone. [Antigravity release
notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.2)
Added 2026-12-23 (`modes.py`, 80 to 36 columns): where mode and model do not
fit, the footer drops both, and only the empty box's placeholder names the mode
(`> Accept-edits mode: …`, `Plan mode: …`; `Auto mode: …` is read from the
binary's strings, no signed-in session was run). Mid-turn the box is bare until
the mode is changed. `antigravityPlaceholderMode` reads it; a reworded
placeholder breaks the phone's mode switch.

**1.6.4 (2026-12-24, Linux; 1.6.3 lies between).** The manifest's tarball
(sha512 checked) beside 1.6.2, both read-only, hashes unchanged after the runs.
No reader fix. `--help` does not differ. Seen the same on both: `round.sh`
(every probe exit 0; `remote.py` rerun one at a time), `rewind.py` (both modes,
105 passes each), `ask.py` (80x30, 44x24 scrolling), new `keys.py` (80 and 44:
multi-select Space ticks and Enter sends, `Write-in...` opens a field on
single- and multi-select, a digit picks, a wrapped approval keeps all four
rows), `modes`, `effort` (`--effort` beside an id naming another effort still
starts on the default model), `usage`, `limit`, `hooks.py fast`, `server`,
`agentview`, `subagent`, `statusline compat|command`, `login`, `quota`,
`headless`; the frame replay's differences were path wrapping and capture
timing. Changed: the status line's `model.id` is now the model id
(`gemini-4-neon-high`, was the display label; not read), and
`conversation_summaries` gained `non_top_level`, `pinned`, `coordinator`,
`has_waiting_steps`, `spawner_conversation_id` and a `summarystore_meta` table
(the columns `google_chat` reads are unchanged; a `-p` run is stored with
`non_top_level` 1 and is still listed by the Resume menu, as agy's `/resume`
does while `showHeadlessSessions` is on, its default). `updater.py` with 1.6.2
as the old binary: unset replaced itself, `1` and `true` held. Nothing newer
than 1.6.4 is offered, so its own update is unproven; its log says `Auto-update
disabled via environment variable` with `1` and with `true`, and `Spawned
background update process` without. §1.7: the `PreInvocation` notice passed and
is now on. From the notes only, not exercised: mouse clicks on `ask_question`
in full-screen mode, `ask_question` after a permission check, the new
`terminalTitle` setting (off), `/plugin`'s hook review taking only `y`,
subagent depth 5. Not reached: a login, the window, the phone, Windows (the
`hook.ps1` mail notice was not run). [Antigravity release
notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4)

**1.6.6 (2026-12-30, Windows, pseudoconsole; 1.6.5 lies between).** The release's
Windows builds (hashes checked) beside 1.6.4, write-denied with `icacls`, hashes
unchanged after the runs. No reader fix. `--help` does not differ. Same on both:
`main` (100 and 42), `signin` (80 and 42), `second`, `steps`, `queued44`,
`subagent60`, `agentview`, `modes`, `effort`, `usage`, `limit`, `keys`, `ask`,
`headless`, `statusline approval|rate|compat`, `hooks
events|turns|tabs|format|fast|mail`, `store.py` (schemas identical), and the Chat's message edit
(`rewind.py edit`, 35 of 35 at 120x40 and 42x16 on 1.6.6; 1.6.4 once refused the
fullscreen case as `busy`, not `not_offered`, just after a relaunch); the
frame replay's differences are capture timing. First Windows proof that the app's
`hook.ps1` mail notice reaches the model mid-turn (`hooks.py mail`). PowerShell
starts once per hook event, a second or more each, so on a loaded machine a turn's
`working`/`done` word comes several seconds late. With
`AGY_CLI_DISABLE_AUTO_UPDATE=true`, `usage --json` and `models` started no updater
(signed out). **Lost characters on Windows, both
versions**: `„ “ ” ‘ ’ – — … → • ✓ ─` and emoji pasted into agy never reach the box
(`conpty_chars.py`; OpenCode 2.7.0 and Cursor 2026.12.29 lose none). Fixed in
`session_host::console_input` with win32 key records; a lone Escape after one must
be a record too. From the notes only: 1.6.5's status-line `model.quota_bucket`
(absent without a login), Esc on an approval with menus behind it, 1.6.6's faster
`-p` failure when signed out. Not reached: a login, the window, the phone, Linux.
[Antigravity release
notes](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.6)

`--version` alone updated nothing, which the daily probe relies on: a writable
1.4.5 stayed 1.4.5 for 90 s after one, in an empty home and a configured one
(2026-10-30). Since at least 1.2.9 an underline row
(`──────────`) sits under `Search:`; `readableScreen` drops it, so a parser fed
raw rows would miss the list. A fresh home opens on a theme picker, a
data-sharing opt-in (drawn ticked up to 1.6.1, unticked since; ↓ → to `Done`) and a folder-trust prompt. It assumes, of `agy`: the footer row under the input box, with
`? for shortcuts` on the left and the model right-aligned, the reasoning effort
after a ` · ` where the model has one (`Gemini 3.8 Flash · high`); the `/model`
dialog's heading `Switch Model` and its `Search:` field; unnumbered rows, two
spaces in, the highlighted one marked `>` and the session's own noted
`(current)`; the window note `[1-6 of 7 items]`, which is what numbers the rows;
and the effort slider `Effort ◂ ●━━━◉───○ ▸` over a row of stop labels, moved
one stop per ←/→ and applied with the model on Enter. The dialog is drawn
*below* the input box, which is where `inputFrameStart` cuts. A release that
changes any of those leaves the model chip on the tab's last known model and
the sheet without its rows. `agy models` lists the model ids and their efforts
(`gemini-3.1-pro-{high,low}` — no medium), which is the quickest check that the
list still looks as the sheet expects.

Phone Chat now reads Antigravity's stored conversation through
`services::google_chat` (not live verified): `conversation_summaries.db`
selects a main session by `workspace_uris`; its conversation database's
`steps` holds a CortexStep protobuf in `step_payload`. The installed 1.3.3
descriptor defines user input as type 14, field 19 → field 2; answers as
type 15, field 20 → field 1; completion status 3; timestamps at field 5 →
field 1. Re-check these against the binary descriptor and database schema on
update. Thinking and tools are omitted. Versions include the WAL's timestamp.
1.4.5 (2026-10-22) checked by a live turn: `GOOGLE_GEMINI_BASE_URL` at a local
stub answering `POST /v1beta/models/<id>:streamGenerateContent?alt=sse` with
one SSE `candidates` chunk gives a real answer step, and every field above
decodes from the stored rows (schema of both databases unchanged). That stub
is the way to see type 15 without an account. 1.4.11 (2026-10-30) the same,
beside 1.4.5: schemas identical, and the shipped `transcript` read three turns
off the store, one answer streamed in 121 chunks, and `antigravity_chats`
listed the conversation for the Resume menu with its first and last prompts,
as an example binary (a `src-tauri/examples` file calling
`app_lib::services::google_chat`). 1.4.12 (2026-10-31) the same, beside 1.4.11:
schemas and row counts identical, six entries off three turns, the conversation
listed. 1.5.0 (2026-11-04) the same, beside 1.4.12 (the example built in a
throwaway worktree and then deleted). 1.5.6 (2026-11-12) through
`scripts/verify-cli/antigravity/store.py`, which reads a probe home with the
reader's own queries and fields: three prompts and three answers decode on
both 1.5.5 and 1.5.6, and the only schema change is the search index's new
`conversation_parents` table.

Vibe and Copilot are full-screen (alternate-screen) TUIs, as plain `opencode`
is; the phone's Focus view cannot read them — a release that changes that is an
*opportunity*, not a break. The desktop Reader reads Copilot from its event log
and its screen (next section). Copilot has been alt-screen unconditionally since 1.0.12 (its
`--alt-screen` flag was removed). Copilot 1.0.81–1.0.82 also offered to restore
interrupted sessions at startup, a prompt a restored tab would open on; 1.0.83
turned it off by default. Vibe 2.25.4 still has `-c/--continue` and
`-p/--prompt` (read out of the wheel, 2026-09-15); 2.25.8 too (2026-09-30),
with `--resume [SESSION_ID]`, the `post_agent` hook type in `hooks.toml` whose
payload carries `session_id`, and `logs/session/unified/<id>/CURRENT` — what
`resolve_vibe_session` relies on. Vibe 3.1.2 (2026-11-16, offline:
`scripts/verify-cli/vibe/turn_hooks.py`) fires all seven hook types in its
TUI: `session_start` (at launch and `/clear`, before any prompt),
`pre_agent` (each prompt, `session_id`, `parent_session_id: null`),
`pre_tool`, `notification` (`approval_requested` as the dialog opens,
`turn_completed`), `post_tool` (also after a declined approval),
`post_agent`, `session_end` (`reason`: `clear`, `exit`). A `vibe -p` run from
its bash tool fires the same hooks with `VIBE_SESSION=1`; the tab's own never
carry it. The session hook uses `pre_agent`, `post_agent`, `post_tool`,
`notification`, `session_end` (`VIBE_HOOK_TYPES`). A turn against a closed
port retries (still "Retrying…" after 20 s). First recorded check, **3.1.2**
(2026-11-17, PyPI's latest, offline: `scripts/verify-cli/vibe/resume.py` with
the app's own hook and `hooks.toml` block, written by the ignored test
`writes_the_vibe_hook_for_a_probe`): two tabs of one folder each record their
own session, `logs/session/unified/<id>/CURRENT` exists for each (what
`vibe_session_exists` checks), `--resume <id>` comes back in the tab's own
conversation and keeps the record, a `vibe -p` from the bash tool moves none,
`/clear` moves it at the next prompt, the turn record reads `done` after a turn
and `idle` once the window closed (`session_end`), `VIBE_ACTIVE_MODEL` names
the model the request carries, and the user-level `.vibe/AGENTS.md` reaches
the model. `--help` still has `--resume [<RESUME>]`, `-c/--continue`,
`-p/--prompt`; `--version` prints `vibe 3.1.2`. One fix: Vibe runs a hook's
`command` through `/bin/sh` as written, so a script path with a space ran as
its first word ("…/hooks: not found" in `vibe.log`). On macOS the script sits
under `~/Library/Application Support`, so no Vibe hook could have run there:
no per-tab resume, no turn marks. `vibe_shell_command` quotes such a path, and
registration rewrites a stale `command` line of the session hooks in place
(`agent_session` tests). Claude and Codex get the same unquoted
`hook_command()`: not checked for the same split. Re-checked **3.1.3**
(2026-11-18, the agent install's copy; no 3.1.2 binary kept, so against the
3.1.2 notes above): `resume.py` 11/11 pass, `--help` keeps the same flags.
`turn_hooks.py` (now also registering 3.1.3's `pre_llm` and `post_llm`, only
for a binary that names 3.1.3 or later) fires the same sequence of the seven
older types per step, `pre_llm`/`post_llm` around each model call
(`post_llm`: `response_text`, `tool_calls`, `finish_reason`, `usage`), and
`post_agent` now carries `turn_id` and `response_text` (unread; the session
hook extracts only `session_id`). A closed port still fires no `post_agent`.
Changelog items near what Tabtivity reads, not exercised: Mistral Large 4 is
the default model (Tabtivity pins none for Vibe); hooks get 2 s rather than 5
s at quit (`session_end` writes one small file); `/goal` and `/loop`. Re-checked **3.1.4** (2026-11-22, the agent install's copy, against the saved 3.1.3 runs): `resume.py` 11/11 pass with the same facts (`unified/<id>/CURRENT` still written although local sessions now run on the "Session API" engine by default); `turn_hooks.py` and `apierr` fire the same hook sequence with the same keys. `--help` adds `--approval-policy`; `--agent` no longer names the approval policies but still accepts them (Tabtivity passes neither, and its local-model `config.toml` sets only `active_model` and `enabled_tools`). Changelog items near what Tabtivity reads, not exercised: Shift+Tab cycles approval policies only; Ctrl+X opens the status rail and no longer cuts (Tabtivity sends Vibe no Ctrl+X); Esc before the first answer puts the prompt back in the box; Ctrl+D or `/exit` mid-reply no longer ends the turn (resume carries it on); hooks with `match` select agents only.

**Vibe 3.1.5 (2026-11-25, Linux).** Two tabs resumed their own session IDs,
the unified store held both records, and the user instructions reached the
stub model. A fresh tab with `VIBE_ACTIVE_MODEL` sent the selected alias
to the provider. The first probe ended while the model-check prompt was
queued during initialization. Wait for its reply before reading the request
log. Top-level help now documents interactive `--model` and `--thinking` for
new sessions. With both flags set, the TUI showed the requested model and
reasoning level and the stub received the selected model. The release adds
a cross-folder Sessions browser, `/cd` to
move a conversation, and editable scheduled loops. Bare `--resume` opens
the browser. Tabtivity's per-tab restore supplies the explicit ID.
[Vibe release notes](https://github.com/mistralai/mistral-vibe/releases/tag/v3.1.5)

**Vibe 3.2.0 (2026-12-01, Linux, offline beside 3.1.5 in two venvs).**
`resume.py` 11/11 on both; `turn_hooks.py` and `apierr` fire the same hooks per
step (`pre_agent` gains `input_kind`, unread). `--help` is unchanged. The frame
replay reads the same; the footer adds `← sessions ·` before the folder on an
empty box, where `←` opens the Sessions page. `unified/<id>/CURRENT` stays; the
store gains `meta.json`, `listing-summary.json` and `.vibe-meta-*.lock` beside
it, and `VIBE_HOME` gains `auth_mechanism.json` (API key or OIDC; a home without
it infers API key from `.env`) and `plugin-data/`. A start writes nothing into
`config.toml` or `hooks.toml`, and no Vibe process outlives the window. The
shared OIDC path is still behind `VIBE_CLI_OIDC_ENABLED`.
One old bug fixed: a Vibe whose `cache.toml` knows a newer release opens on "A
new Vibe release is available", "Update now" selected, ahead of `--resume` too,
so a restored tab's first prompt landed in that dialog (3.1.5 failed 8 of
`resume.py`'s 11 checks on it). A fenced Vibe now gets
`VIBE_ENABLE_UPDATE_CHECKS=false` (`agent_install::autoupdate_off`). The dialog
reads `enableUpdateChecks` from the last session's `ui_startup_config.json`, so
the variable holds from the second start with it on: an already outdated home
shows it until one start gets past it. `VIBE_ENABLE_AUTO_UPDATE=false` and
`enable_update_checks = false` in `config.toml` did not stop it on 3.1.5. Not
covered: an unfenced Vibe (Windows, the Host session), a remote or container
one. Not exercised: a real sign-in, Mistral's own models, plugins.
[Vibe release notes](https://github.com/mistralai/mistral-vibe/releases/tag/v3.2.0)

**Vibe 3.2.1 (2026-12-04, Linux, offline beside 3.2.0 in two venvs).**
`resume.py` 11/11 on both; `turn_hooks.py` and `apierr` fire the same hooks
with the same keys per step. `--help` differs only in `--agent`'s example
(`lean` is gone; `--agent lean` now fails — Tabtivity passes no `--agent`).
Frame replay: 25 the same; the approval dialog's rows 2 and 3 now name their
reach (`(commands starting with "touch")`), read the same. Changelog items
near what Tabtivity reads, not exercised: Smart Approve now auto-denies an
approval left unanswered for 5 minutes (`approval_timeout_seconds`,
`VIBE_APPROVAL_TIMEOUT_SECONDS`), and every prompt at once after three — an
unattended tab in that mode moves on without the user; tips while a turn
waits (`enable_user_hints`); `/model` and `/thinking` open mid-turn; the tmux
integration no longer applies inside a tmux pane.
[Vibe release notes](https://github.com/mistralai/mistral-vibe/releases/tag/v3.2.1)

**Vibe 3.2.3 (2026-12-11, Linux, offline beside 3.2.1 in two venvs; 3.2.2 read
in the changelog only, PyPI went 3.2.1 to 3.2.3 for the probes).**
`resume.py` 11/11 on both, plus a new `--session-id <uuid>` case on 3.2.3 (the
hook records that ID, `unified/<id>/CURRENT` exists, `--resume <id>` comes back
in it, a second launch with the same ID is refused: "session/start failed:
[conflict] Session already exists"). **Read by the app (2026-12-12):** a local
Vibe tab is launched on `--session-id <its key>` (`resolve_vibe_session_impl`,
only for a host Vibe 3.2.3 or newer). `resume.py` also probes a tab closed before
its first prompt: Vibe saves no session folder then (only `session_end`'s `idle`
turn record), `--session-id <key>` is accepted again, `--resume <key>` fails with
"Session not found", and any `unified/<key>` folder, even empty, refuses
`--session-id`. `turn_hooks.py` and `apierr`: the same hook
sequence with the same keys, step for step (`/clear`, now "instant", still ends
the old session and starts the new one in the same order). Frame replay: 25 the
same, 5 differ only in `live.screen` (the busy row loses "Esc/Ctrl+C to
interrupt" while an approval is open, gains a `⌕ search` chip; the dialog is
unchanged). `--help` adds `--session-id`, the `logout` subcommand, and
describes `--auto-approve` as also applying on resume. Not exercised: a real
sign-in. 3.2.2 makes Mistral's OIDC the default: the tokens land in
`$VIBE_HOME/oidc_tokens.json` (a `0600` file, since the fence's
`PYTHON_KEYRING_BACKEND=fail` leaves no keyring) beside `auth_mechanism.json`,
per scope like `.env`; `VIBE_CLI_OIDC_ENABLED=0` restores the API-key flow.
New default tools on a local tab with Vibe's tools on: `web_fetch` (asks per
origin) and `compact_context` (`vibe/core/tools/builtins/web_fetch.py`); the
native `web_search` (permission `always` now) is offered only with Mistral
credentials, which a local-model home never holds. A local model's network use
is outside the Local-models-only guarantee anyway (see its doc). Old bug found,
not fixed: `enabled_tools = ["__no_tools__"]` (what `vibe_local_config` writes
for a model without Ollama's `tools` capability) no longer turns every tool
off: it removes the Python-provided ones (todo, cron, goals, ask_user_question,
web_*), but `read_file`, `write_file`, `edit`, `bash`, `skill`, `wait`,
`search_tool_functions` and `run_typescript` still reach the model, so a request
to such a model carries a tool list (`vibe/local_config.py`; 3.1.5, 3.2.1 and
3.2.3 alike; `--enabled-tools`, `--disabled-tools`, the `VIBE_*` variables and
`experimental_local_runtime_session_api = false` did not change it). Ollama
refuses such a request; never seen live. **Fixed after the round, 3.2.3 source
read:** the native runtime builds its tool settings itself (`app_server/_runtime.py`:
`programmatic` and the file system hard-coded on, `bash` from the host, `wait`
from `enable_subagents`/`enable_background_processes`), and `enabled_tools` /
`disabled_tools` only filter the legacy catalogue, so no config or agent-profile
key removes them; absent tools get approval mode "deny", offered and refused at
the call. So Mistral is no longer offered on a model Ollama says has no `tools`
capability, as every other tool-driving agent: `LocalDriverInfo.model_lacks_tools`
withholds the row, `prepare_local_agent` and the runtime spawn refuse
(`local_runtime_model_lacks_tools`); the tools-off config stays only so a home
an older build wrote still verifies. **Login, fixed after the round:** 3.2.2's
`oidc_tokens.json` and `auth_mechanism.json` (`vibe/core/paths/_vibe_home.py`)
are shared through `agent_auth` (`.vibe/…` in a scope's home); `.vibe/.env` stays
per scope (gap 16: loaded as environment), and the mechanism file alone is no
login (an API key writes it too). Changelog items near what Tabtivity
reads, not exercised: `--approval-policy`/`--agent <policy>`/`--yolo` now apply
on resume (Tabtivity passes none); shell commands no longer run with `CI=true`;
the terminal follows the session folder through OSC 7; the prompt box is one
line by default; `pre_agent` can hide a blocked message
(`hook_specific_output.hide_message`).
[Vibe release notes](https://github.com/mistralai/mistral-vibe/releases/tag/v3.2.3)

**Vibe 3.2.4 (2026-12-16, Linux, offline beside 3.2.3 in two venvs).**
`resume.py` 23/23 on both; `turn_hooks.py` fires the same hooks with the same
keys per step; `--help` and every subcommand's help are byte-identical. Frame
replay: 14 the same, 4 differ only in `live.screen` (version, paths, spinner;
the approval dialog is unchanged). A fresh home still opens on "Welcome to
Mistral Vibe" + Enter. `local_config.py`: the `__no_tools__` bug is unchanged
(`search_tool_functions`, `run_typescript`, `wait`, `read_file`, `write_file`,
`edit`, `bash`, `skill` still offered; `_runtime.py` still builds those tool
settings itself), and a tools-on tab's list gains `attach_pull_request` and
`detach_pull_request` (offered while `enable_pr_monitoring`; unread). The
`VIBE_`-prefix change is the config layer only parsing `VIBE_*` (Tabtivity sets
only `VIBE_HOME`, `VIBE_ACTIVE_MODEL`, `VIBE_ENABLE_UPDATE_CHECKS`,
`VIBE_MCP_SERVERS`, `VIBE_ENABLED_TOOLS`); `enable_auto_update` is gone (the
fence never relied on it). **Login:** `oidc_tokens.json` and
`auth_mechanism.json` are still what a file-mode login writes (the fence's
keyring is off, so every Linux/macOS-fenced tab). New: Windows with a keyring
keeps the OIDC bundle encrypted in `$VIBE_HOME/oidc_tokens.sealed.json` (the
key in Credential Manager, per user), so `.vibe/oidc_tokens.sealed.json` joins
Vibe's `auth_paths` (test `vibes_sealed_oidc_bundle_is_shared_as_a_login`);
read from source, never run on Windows. Not exercised, read from the notes:
managed config/hooks read from `/etc/mistral-vibe` (macOS
`/Library/Application Support/MistralVibe`, Windows `%ProgramData%\MistralVibe`),
`~/.vibe/config.d/*.toml`, a multi-organization OIDC picker, `/model` listing
plans the user lacks, tips that clear when the reply ends.
[Vibe release notes](https://github.com/mistralai/mistral-vibe/releases/tag/v3.2.4)

**Vibe 3.2.7 (2026-12-18; Windows headless pass 12-18, full Linux round 12-20; row at 3.2.7).**
**Linux round (2026-12-20, offline beside 3.2.4 in two venvs; 3.2.5 and 3.2.6 read from the
changelog):** `resume.py` 23/23 on 3.2.7 (as on 3.2.4); `turn_hooks.py` fires the same hooks with the
same keys per step (`diff` of the two logs is empty); `--help`/`logout` help byte-identical.
Frame replay: 50 the same, 7 differ only in `live.screen`: the shell approval dialog gains the call's
`description` as a row above the command (new `vibe/approval.py`; the dialog and its four answers are
unchanged, the lamp reads both), the quit screen prints the full session UUID in "Or: vibe --resume
<id>" (was 8 characters) and a token total of 0 where 3.2.4 read 300 (nothing reads either). A fresh home
still opens on "Welcome to Mistral Vibe" + Enter (the app server takes ~10 s to start; "Starting the
app server…" shows first). `local_config.py`: `__no_tools__` still drops nothing (same eight native
tools; no new config key switches them off; new `sandbox`/`experimental_enable_sandbox`,
`max_resident_sessions` keys unread), a tools-on tab's list gains `unified_harness_scratchpad` (`/scratchpad`).
New file in the OIDC bundle's neighbourhood: `oidc_tokens.sign_out_pending`, written only on Windows
(read from source: beside the sealed file or under `%LOCALAPPDATA%\MistralVibe`), a marker for a
sign-out the keyring did not finish; not shared through `auth_paths` (a state flag, not a login;
Windows only, unexercised). Not exercised (needs a Mistral login or
billing): the 3.2.5 sign-in recovery/migration screen on HTTP 401, `/org`, `/usage`, background
update download ("downloads a pending update in the background", lives in the Rust app server;
the fence sets `VIBE_ENABLE_UPDATE_CHECKS=false` and mounts the install read-only).
**Windows headless pass:** headless only (`scripts/verify-cli/vibe/headless.py`, `vibe -p` on the stub, 3.2.4
beside 3.2.7 in two uv venvs; 3.2.5 and 3.2.6 read from the changelog). `--help` and
every subcommand's help are byte-identical. Same on both: hook types and payload keys
(`session_start`, `pre_agent`, `pre_llm`, `post_llm`, `post_agent`, `notification`,
`session_end`; env `VIBE_HOME`/`VIBE_ENABLE_UPDATE_CHECKS`), `VIBE_ACTIVE_MODEL`, the user
`.vibe/AGENTS.md`, `--session-id` writing `unified/<id>/CURRENT`, `--resume <id>` carrying
the first prompt, and the refusal of a saved ID. The `__no_tools__` bug is unchanged; a
tools-on request loses `attach_pull_request`/`detach_pull_request`. **Not run** (needs Linux/tmux):
`resume.py`, `turn_hooks.py`, the Welcome and update dialogs, the approval prompt, `/clear`.
Changelog items near what Tabtivity reads: queued prompts now go one turn each (3.2.6); `/` or `!`
typed first opens command or shell mode keeping the text (3.2.7); Linux OIDC falls back to a 0600
token file when Secret Service fails (3.2.6).

**Vibe 3.2.8 (2026-12-22, Linux, offline beside 3.2.7 in two uv venvs; row at 3.2.8).**
`resume.py` 23/23 on both; `turn_hooks.py` and `apierr` fire the same hooks with the same keys per
step (the logs differ only in paths and ids); `approval.py` identical; `headless.py` 9/10 and
`local_config.py` 5/6 on both (the one failure each is the known tools-off bug, also with
`disabled_tools = ["*"]` and `["nonexistent"]`); `update_dialog.py` 2/2 on both
(`VIBE_ENABLE_UPDATE_CHECKS=false` still keeps a second start off the new-release dialog);
`--help`/`logout` help byte-identical. Frame replay: 54 the same, 7 differ only in `live.screen`
(spinner and ids; the running-call mark blinks `■`/`□`; a declined call now reads `⏵ Denied …`
where 3.2.7 wrote `Ran`; the quit screen puts `vibe --continue` and `vibe --resume <id>` on lines
of their own; nothing reads any of these). Config schema, `$VIBE_HOME` file names and the `press c`
sign-in hint are unchanged; `VIBE_CLI_OIDC_ENABLED` is gone (the app never set it; a `.env`
`MISTRAL_API_KEY` still means API-key mode, from source). `shared.py`: with
`VIBE_EXPERIMENTAL_SHARED_APP_SERVER=1` each tab still served itself on both ("not active yet"),
so the experimental shared app server is unverified; re-run it when Vibe turns it on.
`mcp.py` 5/5 on both: under `VIBE_MCP_SERVERS` + `VIBE_ENABLED_TOOLS=["<server>_*"]` (the root
MCP lane, which the mail tools lean on) the server's tool is found by `search_tool_functions`, and
forced `bash`, `write_file` and `read_file` calls are denied ("Tool execution denied by approval
policy") though the request still lists them.
**New, read by the app:** a plan account's allowance notices (`You've used your weekly|monthly
included Vibe usage · resets Mon 09:00 UTC`, `Weekly|Monthly Vibe limit reached`, `Your plan's
included Vibe usage is used up`) are matched by `limitHandoff.ts` (the hand-off dialog and
auto-continue), the UTC time or `3 Jan` date placed; strings from `vibe-rs` and the changelog,
**not seen live** (needs a Mistral plan). A refused turn's row is `✕ Error: <message>`
(`notices.py`). Not exercised (login/network): `/login`, the in-app re-login offered on startup or
resume when a sign-in expired (a restored tab could open on it), `/usage`, OpenTelemetry.
[Vibe release notes](https://github.com/mistralai/mistral-vibe/releases/tag/v3.2.8)

**Vibe 3.2.9 (2026-12-24, Linux, offline beside 3.2.8 in two uv venvs).**
`resume.py` 23/23 on both; `turn_hooks.py` and `apierr` fire the same hooks with the same keys per
step; `headless.py` 9/10 and `local_config.py` 5/6 on both (the known tools-off bug); `update_dialog.py`
2/2, `mcp.py` 5/5 and `shared.py` 2/2 on both (the shared app server is still not active);
`--help`/`logout` help and the first-run welcome and theme screens are the same. Frame replay: 66 the
same, 11 differ only in `live.screen` (spinner, session ids, the probe's port, and the new dialog
below; the decision lamp reads it the same). Hook, store and config-path files in the package are
unchanged.
**Approvals:** a git command that can read a sensitive file (`git show HEAD:.env`) now asks with only
"Allow once / Deny" and a title ending `, accessing sensitive files` (`approval.py` `gitsecret`;
3.2.8 offered all four answers). The app answers with what is on screen, so nothing depends on four.
**Sign-in** (new `sign_in.py`, a stub for the console's browser sign-in): on both, the waiting screen
says "Your browser should open automatically", `c` puts the link on the clipboard (OSC 52) and prints
it, and a phone-sized pane cuts the hint before its `(press c)`; `signIn.ts`'s Vibe key covers that
(test in `MobileSignIn.test.tsx`). 3.2.9 adds a device-code flow (`vibe --setup` option, `d` on the
waiting screen): with a stub provider `d` does nothing, so its screens are unverified.
**Not seen live:** the usage-limit notices; `vibe-rs` holds the same phrases as 3.2.8 (strings only).
New setting `headless_keep_processes` (default true, user config or `VIBE_HEADLESS_KEEP_PROCESSES`):
a successful `vibe -p` may leave background-tool services running. The app's one `-p` run (warm-up)
asks for none.
[Vibe release notes](https://github.com/mistralai/mistral-vibe/releases/tag/v3.2.9)

Cursor's checks are in its own section above (2026.11.22: `--continue`,
`--resume <id>`, the chat store, the hook). Aider 0.86.2 (latest) needs
only its binary name and `aider.chat/install.sh`, still served. Droid, OpenClaw and OpenCode are also `LOCAL_DRIVERS` (Ollama-backed
tabs via `ollama launch <agent>`).

### 1.6 Token usage records (Claude, Codex)

**Where** `services/token_stats.rs` (scan + cache), `commands/usage_stats.rs`
(`usage_token_stats`), `src/lib/tokenStats.ts` (the recap's Tokens section).
Plan: `docs/done/token_stats_plan.md`; context: `docs/context/usage_stats.md`.

**Assumes** (checked against live files, 2026-10-01)

- **Claude** — `<home>/.claude/projects/<slug>/<session>.jsonl` and
  `<slug>/<session>/subagents/agent-<id>.jsonl`. Assistant records carry
  `message.usage` with `input_tokens` (fresh, **excludes** cache),
  `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`
  (thinking included), plus `message.model`, `message.id`, top-level
  `requestId` and an ISO-UTC `timestamp`. `<synthetic>` models are skipped.
- **Claude writes one message on several adjacent lines**, one per content
  block, and they are *not* identical: the first is written mid-stream, so
  `output_tokens` can **grow** from one line to the next (1727 of 56728
  duplicate lines on live data). The scan keys a message on
  `(message.id, requestId)` and keeps the **largest value per field** — not
  the first line, not the sum. A release that stops repeating lines is
  harmless; one that spreads a message's lines further apart than the dedupe
  window (`DEDUPE_WINDOW`) would double-count.
- **Codex** — `<home>/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`,
  `event_msg` records with `payload.type == "token_count"` and
  `payload.info.total_token_usage` {`input_tokens` (**includes** cached),
  `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`}. Codex
  repeats a `token_count` without a new turn, so the scan counts **deltas of
  `total_token_usage`** between events, never `last_token_usage`; a total that
  goes *down* restarts the baseline (a new thread in the same file). Input is
  normalized: fresh = `input − cached − cache_write` (floor 0), cache read =
  `cached_input_tokens`, cache write = `cache_write_input_tokens`. The model
  comes from the preceding `turn_context`'s `payload.model`.
- **Codex fallback** — a thread with no rollout counts
  `threads.tokens_used` from `state_<n>.sqlite` as an unsplit `tokens.total`
  (shown as "no split reported").

**Verify** after a Claude or Codex update: `cargo test --manifest-path
src-tauri/Cargo.toml token_stats`; then in a fresh tab do a turn and compare the
recap's Tokens row with the CLI's own `/usage` (Claude) or `/status` (Codex)
for that session. Grep a new transcript for the field names above — a renamed
field reads as zero tokens, not as an error. If a field's meaning changes
(e.g. Claude's `input_tokens` starts including cache), bump `CACHE_VERSION` in
`token_stats.rs` so the cache rebuilds.

### 1.7 Tab-message hint delivery (hook output reaches the model)

The tab-messages lane may put only the fixed `tabs_mcp::NOTICE` into a model's
input, through a hook's output (`docs/tab_coordination_plan.md`, section 5). A
CLI's mid-turn (post-tool) or next-prompt branch is switched on **only** where
its probe below passed; the rest keep idle delivery (wake, Deliver). A probe
registers a hook that prints `STUBMARK-<WORD>`, runs a tool-calling turn against
a stub model (`STUB:CALL`) and reads the stub's log for the word in the model's
request: a word first seen in the request that holds the tool result was
injected mid-turn. Re-run each on a new release; a row that fails turns that
CLI's branch off (in `agent_session.rs`' shared script, `copilot_session/turn.sh`).

| CLI | Event | Output shape | Result | Branch |
|-----|-------|--------------|--------|--------|
| Claude 2.1.358 | `PostToolUse` | `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":…}}` | reaches the model after the tool result; a bare word does not | on |
| Claude 2.1.358 | `UserPromptSubmit` | bare stdout | reaches the model beside the prompt (in code since v1) | on |
| Codex 0.178.0 | `PostToolUse` | the same JSON | reaches the model after the tool output; a bare word does not | on |
| Codex 0.178.0 | `UserPromptSubmit` | bare stdout (the JSON shape works too) | reaches the model beside the prompt | on |
| Copilot 1.0.129 | `postToolUse` | `{"additionalContext":…}` | reaches the model after the tool result; a bare word does not | on |
| Copilot 1.0.129 | `userPromptSubmitted` | `{"additionalContext":…}` | reaches the model beside the prompt; a bare word does not | on |
| Antigravity | `PreInvocation` | `injectSteps` system message | reaches the model before the next call, mid-turn too (`antigravity/inject.py` on 1.6.2 and 1.6.4; the app's own hook through `hooks.py mail`, on Windows too with 1.6.4 and 1.6.6); stored as step type 101, which the Chat readers skip | on (`antigravity_session/hook.sh`) |
| OpenCode 2.6.1 | plugin | — | not probed: OpenCode 2's plugin API (`ctx.session.hook`, `ctx.tool.hook`) has no documented way to add model context, to be read from its SDK first | off |
| Muse | hook | — | not run: a bare `muse` writes into its own install folder; `--provider echo` shows no request to read, so a probe needs a signed-in run | off |

Run (each prints per request which markers it carried; outputs under
`tmp/verify-cli/<cli>/<label>/inject/`; no login, tab variables unset):

```
python3 -I scripts/verify-cli/claude/inject.py  <label> <claude> <port>
python3 -I scripts/verify-cli/codex/inject.py   <label> <codex> <port>
python3 -I scripts/verify-cli/copilot/inject.py <label> <copilot> <port>
```

Codex runs `codex exec` with `--dangerously-bypass-hook-trust` in a scratch
`CODEX_HOME` (probe only). The app registers no new Codex event for this, so its
hook trust hashes do not change. `scripts/verify-cli/antigravity/hooks.py turns`
already shows an injected `SessionStart` system message reaching the model.
Antigravity runs on a downloaded read-only copy:

```
python3 -I scripts/verify-cli/antigravity/inject.py <label> <read-only agy> <port>
python3 scripts/verify-cli/antigravity/hooks.py mail <label> <read-only agy> <port>
```

---

## 2. Ollama

Verified against **0.40.26** (2027-01-01, Windows, beside 0.40.19, both outside the
app and CPU-only). The API only gained fields: `/api/show` has `licenses[]` and
`serving_context_length`, the window the next load gets. It equals what `/api/ps`
then reports (a Modelfile `num_ctx` and the trained cap included), and is absent
while the server's default is automatic; `next_load_window` takes it first.
`ollama launch claude` now also sets `CLAUDE_CODE_MAX_CONTEXT_TOKENS` to the loaded
window. `ollama launch pi` no longer writes `models.json`: it installs the npm
package `@ollama/pi` into the home's Pi, so a home's first launch fails without the
registry (0.40.19 only warned), and later ones do not. Its `POST /api/me` is refused
by the local-models-only lane, which Pi survives. With a 4,096-token window Pi has
one token left and prints nothing. Claude, Codex, Droid, Cline and Copilot launch as
before (argv, environment and files seen by fake agents). Not exercised: GPU
discovery and `OLLAMA_IGPU_ENABLE`'s effect, the systemd unit, macOS, OpenClaw past
its risk question, a real agent other than Pi, cloud models and Ollama's web search
(threat model gap 228).

**Where** `commands/ollama.rs` and `commands/ollama/`, `services/ollama_client.rs`,
`services/local_drivers.rs`, `services/mail_ai.rs`, `src/lib/ollamaStatus.ts`, `src/lib/agents/localDrivers.ts`, `src/lib/gpu.ts`.
Headless probe: `cargo run --example ollama_probe --manifest-path src-tauri/Cargo.toml`.

**Assumes**

- HTTP/1.0 over a raw TCP stream to `127.0.0.1:11434` (or `Settings::ollama_host`),
  endpoints `/api/tags`, `/api/ps`, `/api/show`, `/api/pull`, `/api/generate`,
  `/api/chat` (mail assistant, `system` role, verified against llama3.2:3b),
  `/api/version`.
- Fields read: `models[].{name,size,digest,details.{family,parameter_size,
  quantization_level}}`, `/api/ps` `size_vram` and `expires_at`, `/api/show`
  `capabilities` (`tools`, `thinking`, `embedding`) and `model_info.*.context_length`
  (matched by *suffix*, so new architectures need no table entry), `keep_alive`,
  `options.num_gpu` (`auto` omits it, `gpu` = `MAX_GPU_LAYERS`, `cpu` = `0`).
- Registry update check: HEAD on the model manifest, `ollama-content-digest`
  response header compared with the local digest.
- `ollama --version` prints `ollama version is X.Y.Z` (a warning line may
  precede it; `parse_version` scans for a version token). Newest release via
  the GitHub releases API.
- `ollama launch <agent> --model <m>` exists since **0.15** and is the only way
  to hand Claude Code an Anthropic-compatible endpoint; sub-commands used:
  `claude`, `codex`, `droid`, `openclaw`, `pi`, `cline` (OpenCode never goes
  through it). `ollama launch --help` is read to learn whether the subcommand
  exists. `launch` writes `~/.codex/model.json`, Pi's `models.json` (up to
  0.40.19; in 0.40.26 the `@ollama/pi` package and `settings.json`'s `packages`; it
  migrates a legacy `@mariozechner/pi-coding-agent` install with `npm -g`),
  and Cline's `providers.json` + `globalState.json` — Cline's login file
  (per scope since 2026-10-08, not shared); a local-model home stays
  receive-only in `agent_auth` for every shared login. Before ~0.34 it forwarded
  no extra flags; 0.34 passes args after `--`, which Tabtivity doesn't use yet.
- **≥ 0.32 drops integrated GPUs** unless `OLLAMA_IGPU_ENABLE=1`; Tabtivity sets it
  on the server it spawns and offers a systemd drop-in for the unit. The flag's
  existence is read from `ollama serve --help`, not from the version.
- `OLLAMA_HOST`, `OLLAMA_MODELS` env semantics (a bare number is a port).
- systemd unit named `ollama` (`systemctl is-active/show -p User/start/stop`),
  install via `curl -fsSL https://ollama.com/install.sh | sh`, `winget
  install --id Ollama.Ollama`, macOS `launchctl setenv`.
- Error strings matched literally: `does not support tools`,
  `"<model>" does not support thinking`, `dropping integrated GPU`,
  `Model metadata for '<model>' not found`.
- Default model names used as examples in tests/UI (`qwen2.5-coder:7b`,
  `qwen3-coder`, `llama3.2`, `nomic-embed-text`, …) — cosmetic, but a
  renamed tag makes an example install fail.

**Verify**

```sh
ollama --version; ollama serve --help | grep -i igpu; ollama launch --help
curl -s localhost:11434/api/show -d '{"model":"<any>"}' | jq '.capabilities, (.model_info|keys)'
cargo run --example ollama_probe --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml ollama
python scripts/verify-cli/ollama/probe.py <version> <bin> <port> <models-dir>   # both versions, then diff
```

Release-note triggers: any `/api/*` shape change, a new capability keyword,
`launch` gaining/losing agents or flags, GPU discovery changes, the version
string format, a rename of the systemd unit.

---

### 2.1 Copilot Language Server (autocomplete, Group M #45a)

**Where** `services/copilot/`, `src/lib/viewers/completion/completionProvider.ts`,
`scripts/copilot-probe.py`, `docs/context/copilot_completion.md`.
`commands/copilot.rs`, `CopilotCompletionCard.tsx`. Separate from the Copilot
agent CLI. Behind the `copilot_completion` experimental flag; the pinned version
is `services/copilot/process.rs` `SERVER_VERSION` (install dir and npm spec follow it).

**Protocol reference** [GitHub's official server](https://github.com/github/copilot-language-server-release).
Inspected/probed **1.565.6**, Linux x64, 2026-11-14 (before: 1.547.0,
2026-09-18). Pick a release at least a week old (1.567.5 was one day old then).
The installer takes the native package alone,
`@github/copilot-language-server-linux-<x64|arm64>@<version>` (159 MB): the
umbrella package's optional dependencies pull every platform's build plus, since
1.56x, the Copilot CLI and SDK (about 600 MB on Linux x64). The probe passes
against the native package alone. Native npm packages list Linux/macOS/Windows
x64/arm64; upstream also documents Node >=20.8.

**Assumes** stdio Content-Length framing; initialize/initialized; incremental
didOpen/didChange/didClose plus didFocus; inlineCompletion includes document
version and returns original items; cancel uses `$/cancelRequest`; shown and
partial acceptance preserve the full original item, with cumulative UTF-16
acceptedLength; full acceptance executes the returned command. Status and
account/billing messages must be handled. Recheck all fields on server upgrades.

**Credential finding** 1.547.0's bundled implementation creates `auth.db` with a
plaintext writer. Do not infer keychain protection from its keytar dependency.
The synthetic probe blocks that file and exercises the in-memory fallback;
authenticated behavior and production credential policy are still unverified.

**Unverified calls** finishing `signIn` via `workspace/executeCommand`,
`signOut` and `checkStatus` (→ `status`, `user`) are written from upstream's
README and tested only against a fake server. `didChangeStatus`
`kind`/`message` likewise. `signIn` itself is probed anonymously (1.565.6:
`status: PromptUserDeviceFlow`, `userCode`, `verificationUri`
`https://github.com/login/device`, `command.command`
`github.copilot.finishDeviceFlow`). Stay signed in (`credentials.rs`) uses
`auth/getGitHubToken` (`{}` → `{credentialType, resource, token, scopes?}` or
null) and `signInWithGithubToken` (`{githubToken, user, githubAppId?}` →
the `checkStatus`-like `{status, user}`), read from 1.565.6's `dist/main.js`
handler table and schemas (the umbrella package's `dist/`; the native binary
carries the bundle compressed); neither ran against a live account. Error codes
from the same bundle: 1000 NoCopilotToken, 1001 DeviceFlowFailed, 1002
CopilotNotAvailable, 1004 CodeFlowFailed, 1005 NoBrowserAvailable, 1006
AuthEnvVarConflict; LSP -32800/-32801/-32802.

**Verify** after bumping `SERVER_VERSION`, the real server inside the real fence:
`TABTIVITY_COPILOT_INSTALL=<npm prefix> cargo test --manifest-path src-tauri/Cargo.toml --lib copilot -- --ignored --nocapture`
(initialize, unauthenticated error 1000, then an anonymous `signIn` that stops
at the user code — it proves DNS, TLS, the CA bundle and the fence's `/etc`
binds; a failure prints the server's stderr, e.g. bwrap's). It needs
unprivileged user namespaces: inside an agent fence bwrap cannot nest, so run it
from a normal shell. Also
`python3 scripts/copilot-probe.py [--sign-in] /absolute/path/to/copilot-language-server`
without launching Tabtivity (unfenced; HOME, XDG and the Copilot home in a
temporary directory). It verifies initialization, unsaved document sync,
unauthenticated error 1000, cancellation -32800 and, with `--sign-in`, the
device-code reply. Before release, also verify device sign-in/sign-out, stay
signed in, exclusions, workspace filesystem reads, quota messages and
accepted-item offsets against a real signed-in session. Never capture tokens or
raw protocol logs.

---

## 2b. Local runtimes (llama.cpp, LM Studio, Lemonade)

Plan and measurements: `docs/local_runtimes_plan.md`, `docs/context/local_runtimes.md`.
The installs are built in `src-tauri/src/services/local_runtime/install.rs` and run
by the backend **inside the install fence** (`services::install_fence::wrap`, run
built by `install::fence_run`) into the runtimes' own install root
(`<state_dir>/local-runtimes/install`, `install::install_root_of`; not the agents'
`<state_dir>/agents/install`, user 2026-12-04), as an agent CLI's installer does
(`docs/install_fence_plan.md`). The pinned version is also the folder name.

| What | Pinned where | How it is updated |
|---|---|---|
| llama.cpp release archive (Linux x86-64 Vulkan), into `<runtime root>/llama.cpp/<tag>` | `LLAMA_URL`, `LLAMA_SHA256`, `LLAMA_TAG` | Pick the newest `bNNNNN` release on github.com/ggml-org/llama.cpp that has the full asset list (GitHub's "latest" carries none), download `llama-<tag>-bin-ubuntu-vulkan-x64.tar.gz`, `sha256sum` it, change the three constants (the tag is the folder: an existing install keeps its old folder, and the runtime panel then offers Update, `local_runtime_update_offer`, which installs the new tag and removes the old folders in the fence), re-run `local_runtime` tests and re-record `fixtures/llama-server/` if `/props`, `/models` or `/models/sse` changed (`llama-server --version`). |
| Lemonade embeddable archive (Linux x64), into `<runtime root>/lemonade/<version>` | `LEMONADE_URL`, `LEMONADE_SHA256`, `LEMONADE_VERSION` | New `lemonade-embeddable-<v>-ubuntu-x64.tar.gz` on github.com/lemonade-sdk/lemonade releases; hash it, change the constants; re-check `/v1/health`, `/v1/pull`, `/v1/downloads`, `/v1/delete` against `fixtures/lemonade/`. Used instead of the deb/PPA (needs `sudo`, cannot be fenced). |
| LM Studio install script (Linux, macOS), `HOME` = the runtime install root, lands in `<runtime root>/.lmstudio` | not pinned (`LMSTUDIO_SCRIPT`: `https://lmstudio.ai/install.sh --no-modify-path`) | Upstream pins its own `llmster` build inside the script; after a new release re-run the Phase 0 download and status calls with `HOME` set to a scratch dir (the installer must still honour it), and check `lms daemon status` still says "not running" when down (`process::daemon_down`). |
| Version probes | `version::version_args` | `llama-server --version`, `lemond --version`, `lms version`, each asked through `wrap_probe`. |
| Start flags | `process::plan` | `llama-server --help` (`--models-dir`, `--host`, `--port`, `-c`, `-np`), `lemond --help` (`--no-broadcast`), `lms server start --help` (`--bind`, `--port`). |

**External oMLX** (macOS, `local_runtime/omlx.rs`) stays connect-only. Its adapter was read from the source of 0.8.6rc1, never measured. On a new release diff `omlx/server.py` for `/api/status`, `/v1/models`, `/v1/models/status`, `/v1/models/{id}/load` and `/unload`, `engine_pool.py` `get_status` for the fields read, and whether a sub key still passes those routes.

**Managed oMLX** pins `VERSION`, `SEQUOIA` and `TAHOE` in `local_runtime/install/omlx.rs`. Check [asset sizes and SHA-256 digests](https://api.github.com/repos/jundot/omlx/releases/tags/v0.8.8) for each OS family, the [bundled Python layout](https://github.com/jundot/omlx/blob/v0.8.8/apps/omlx-mac/Sources/Server/PythonRuntime.swift) and the [CLI socket binding and headless flags](https://github.com/jundot/omlx/blob/v0.8.8/omlx/cli.py). Set `unpacked` to the size of `oMLX.app` on disk (`du -sk`) and check that `codesign -d -r- oMLX.app` still prints the requirement in `SIGNER` (`app.omlx`, team `PSK5Q5T46L`). 0.8.8: over 1.8 GB unpacked, no ticket stapled to the app itself, so Gatekeeper asks Apple online. Update pins, OS selection, tests and these links together. For a model change, review the license, built-in model and tokenizer classes, file allowlist, revision, sizes and digests in `omlx_models.rs`. Run the [managed setup diagnostic](context/local_runtimes.md#managed-omlx) on each supported macOS family. Require a verified copy, authenticated startup, model discovery, stop and cleanup.

`brew install llama.cpp` and `winget install llama.cpp` are not offered: they write outside any install root and cannot be fenced. A runtime the user installed themselves is connect-only.

**A raised pin reaches existing installs through the update offer** (`install::update_offer`, folder names only): when the copy a start would use (`process::find_binary_in`) is not in the pinned folder, the panel offers Update (`update_local_runtime`: the pinned archive installed in the fence as above, then, in the same fenced script, the kind's other version folders removed; refused with `stop_first` while a runtime of that kind runs). LM Studio has no pin: Update reruns its script whenever the app has a copy. So a pin bump needs no migration; check the new archive's layout still puts the program at the top folder's root (`test -x "$P/<program>"`).

## 3. Tailscale (Tabtivity Mobile)

**Where** `services/mobile_control/config.rs` (`verify_tailscale_serve`,
detect settings), `services/mobile_control/host.rs`, `src/components/mobile/
MobileSettings.tsx` (the guide command), `mobile-web/src/connection.ts`.

**Assumes**

- `tailscale serve status --json` exists and returns `Web.<authority>.Handlers.
  "/".Proxy` plus `AllowFunnel.<authority>`; exactly one eligible HTTPS
  mapping proxying to `http://127.0.0.1:<port>`; Funnel must be **off** (refused
  otherwise).
- The guide tells the user `tailscale serve --bg http://127.0.0.1:<port>`.
- MagicDNS `*.ts.net` origins; re-verification after a `tailscaled` restart.

**Verify**

```sh
tailscale version; tailscale serve status --json | jq '.Web, .AllowFunnel'
cargo test --manifest-path src-tauri/Cargo.toml mobile_control::config
```

Triggers: `serve` JSON schema changes (they have renamed keys before), `--bg`
semantics, Funnel defaults, a new "Services" mapping type that the detector
should treat as eligible or not.

---

## 4. tmux

**Where** `services/tmux_local.rs`, `services/remote.rs` (remote tabs),
`src/lib/terminal/tmuxSession.ts`, `services/mobile_control/*` (phone replay),
`docs/context/tmux_sessions.md`.

**Assumes** `tmux -V` parses as `tmux <major>.<minor>[letter]` (`next-3.4`
too); `-e KEY=VAL` on `new-session` needs **≥ 3.2** (older exports the key
from the shell instead); `history-limit` option; `ls -F …`, `kill-session -t`,
`rename-session -t`, `capture-pane` before attach; standalone `;` splits argv;
new sessions inherit the *server's* global environment; the client refuses an
argv over `MAX_IMSGSIZE` (16384 bytes) with `command too long`, which is why a
long command line (a fenced agent's bubblewrap argv) is moved into
`<state_dir>/tmux-launch/<session>.sh` (`tmux_local::TMUX_ARGV_LIMIT`). That
script is on disk, so `tmux_local::SECRET_ENV` values never go into it. The pane
runs its command through `sh -c` and follows it with the login shell; after a
fenced command it first drains the input queue with `stty -g`, `stty raw -echo
min 0 time 0` and `cat` (POSIX `stty`, where `min 0 time 0` makes an empty queue
read as end-of-file).

**Verify** `tmux -V`; `cargo test --manifest-path src-tauri/Cargo.toml tmux`.
Also check the remote host's tmux, which is usually older.

---

## 5. Docker (project containers)

**Where** `services/sandbox.rs`, `docs/context/docker_containers.md`.

**Assumes** `docker --version`, `ps --filter label=… --format`, `run -d --init
--name --label --user 1000:1000 --cap-drop --security-opt --pids-limit
--memory --cpus --network --read-only --tmpfs … sleep infinity`, `exec`,
`rm -f`, `build -t`, `pull`; the image tag Tabtivity builds/pulls; bind-mount of
the project at its identical absolute path.

**Verify** `docker --version; docker run --help | grep -E 'pids-limit|init'`;
`cargo test --manifest-path src-tauri/Cargo.toml sandbox`. Podman is not
supported; a `docker` shim over podman will surface here.

---

## 6. QEMU / cloud images (VM projects)

**Where** `services/vm.rs`, `commands/vm.rs`, `docs/context/vm_projects.md`.

**Assumes** `qemu-system-x86_64` (`qemu-system-aarch64` on arm64 hosts) with
`-enable-kvm` / `-accel hvf` / `-accel whpx` per host, `-daemonize` except on
Windows (spawned detached, pidfile polled), virtio devices, `qemu-img`, one of
`genisoimage -output … | mkisofs | cloud-localds` for the cloud-init seed or
the in-process `services::iso9660` writer, a `qmp.sock` (loopback TCP on
Windows), `qemu.pid`, `serial.log`, the arm64 `edk2-aarch64-code.fd` firmware
under QEMU's share dir; the cloud image
download URL + `SHA256SUMS` of the chosen distro release; a proxy at
`http://10.0.2.100:3128` <!-- privacy-check: ok — QEMU slirp, not a real host -->for the egress knob. Never live-booted so far — a
distro that rotates its cloud-image URL or checksum file name breaks silently.

The doctor's install button additionally assumes **package names**: apt
`qemu-system-x86` / `qemu-system-arm` + `qemu-utils` + `qemu-efi-aarch64` +
`genisoimage`, Homebrew `qemu` + `xorriso`, and the winget id
`SoftwareFreedomConservancy.QEMU`. A renamed package makes the button fail in
its terminal tab (visibly, at least) rather than silently.

**Verify** `qemu-system-x86_64 --version; qemu-img --version`; the image URL
resolves; the package names above still resolve (`apt-cache policy <pkg>`,
`brew info qemu`, `winget show SoftwareFreedomConservancy.QEMU`);
`cargo test --manifest-path src-tauri/Cargo.toml vm::`.

---

## 7. bubblewrap (agent fence)

**Where** `services/agent_fence.rs`, `src/lib/agents/agentFence.ts`,
`docs/context/agent_authority.md`.

**Assumes** `bwrap` flags `--ro-bind --ro-bind-try --bind --bind-try --dev
--proc --tmpfs --symlink --unshare-pid --die-with-parent --chdir` — **not**
`--new-session` (see `docs/context/agent_authority.md`: it costs the agent
`SIGWINCH`; `TIOCSTI` is handled by the tmux pane's drain instead); unprivileged user namespaces allowed (AppArmor on Ubuntu ≥ 23.10
restricts them); missing/unusable bwrap **fails closed**. The per-agent home
list in §1 is what the fence exposes. A `--bind` of a single *file* pins its
inode and makes `rename(2)` onto it `EBUSY` — which is why the config shadows
are symlinks into one mounted stage and the Claude credential file is an
in-place-rewritten mirror (§1.1).

**Verify** `bwrap --version; bwrap --ro-bind / / --unshare-pid true`;
`cargo test --manifest-path src-tauri/Cargo.toml agent_fence`.

---

## 8. OpenVPN + polkit

**Where** `services/openvpn.rs`, `commands/openvpn.rs`,
`docs/context/openvpn.md`.

**Assumes** `pkexec openvpn --config --daemon --writepid --log --management
--verb --mute --connect-retry-max --connect-timeout --persist-tun
--persist-key --mlock` (no `--auth-nocache`: the hourly rekey needs the account) and, depending on the config, `--auth-user-pass` (file) or
`--askpass`; the management-interface protocol (`>PASSWORD:`, `>STATE:`, <!-- privacy-check: ok — OpenVPN management-protocol tokens, not a credential -->
`>HOLD:` lines) for status and teardown; `openvpn.exe` on Windows; config
directives `auth-user-pass` / encrypted key detection by text.

**Verify** `openvpn --version`; connect once via the header indicator and
watch the progress stream; `cargo test --manifest-path src-tauri/Cargo.toml openvpn`.

---

## 9. OpenSSH, SFTP, rsync, git

**Where** `services/remote.rs`, `ssh_common.rs`, `ssh_exec.rs`, `sftp.rs`
(`openssh-sftp-client` crate), `remote_credentials.rs`, `remote_sync.rs`,
`worker_sync.rs`, `git_peer.rs`, `docs/context/remote_credentials.md`,
`docs/context/git_sync.md`.

**Assumes**

- `-o ControlMaster=auto -o ControlPath=<state>/ssh-control/cm-<hash>
  -o ControlPersist=… -o ServerAliveInterval/CountMax`; `SSH_ASKPASS` +
  `SSH_ASKPASS_REQUIRE=force` (OpenSSH **≥ 8.4**) for passwords on Unix,
  `sshpass -e` on Windows; OpenSSH re-asks a rejected passphrase three times.
- `ssh-keygen -F/-l/-lf -/-t ed25519`, `ssh-keyscan` for host keys.
- rsync present on **both** ends for the bulk fast path (`rsync >/dev/null
  && echo tabtivity-rsync-yes`), pull-only.
- `git bundle create … --not …` and git's literal refusal text; `-c
  core.hooksPath=` suppresses hooks (verified against git 2.53.0);
  `GIT_OPTIONAL_LOCKS=0`.
- The import dialog's visibility probe (`git_remote_visibility`) reads
  `git ls-remote`'s **exit status plus its refusal wording** — "could not read
  Username", "Authentication failed", "terminal prompts disabled", "Repository
  not found", "access denied", 403/404 — to tell a private repo from an
  unreachable host, with `-c credential.helper=` clearing the helper list and
  `http.lowSpeedLimit`/`http.lowSpeedTime` bounding a stall. Reworded errors
  degrade to "unknown", which leaves the field on its private default.
- `keyring` crate → Secret Service / KWallet / keyutils / Windows Credential
  Manager / macOS Keychain; a locked keyring answers within 4 s or shows amber.

**Verify** `ssh -V; rsync --version | head -1; git --version`;
`cargo test --manifest-path src-tauri/Cargo.toml remote`; connect a remote
project and run the lockstep matrix (`docs/git_lockstep_case_matrix.md`).

---

## 10. GPU tooling, SLURM, HPC probes

**Where** `src-tauri/src/gpustat.rs`, `sysstat.rs`, `services/remote_usage.rs`,
`commands/slurm.rs`, `src/lib/remote/hpc/slurm.ts`, `services/hpc_mode.rs`,
`docs/context/hpc_careful_mode.md`.

**Assumes**

- `nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu,
  temperature.gpu,power.draw,power.limit,clocks.sm,clocks.mem,fan.speed,
  driver_version,pcie.link.gen.current,pcie.link.width.current
  --format=csv,noheader,nounits` and `--query-compute-apps=pid,process_name,
  used_memory`; `[N/A]` cells; the same parser runs on remote hosts.
- AMD/Intel via `/sys/class/drm/card*` and `/sys/class/hwmon/hwmon*`;
  `/proc/{stat,meminfo,loadavg,uptime}`; `ps -eo user,pid,pcpu,pmem,comm`.
- SLURM: `squeue --me --noheader -o '%i %j %T %M %R'` (falls back to `-u`),
  `scontrol show job <id>`, `sbatch`, `scancel`, `srun --pty … bash -l`;
  `command -v sbatch` to classify a host; the literal `sbatch: error: Batch
  job submission failed` text.

**Verify** `nvidia-smi --query-gpu=… --format=csv` on the driver in question;
`squeue --version` on the cluster; `cargo test --manifest-path
src-tauri/Cargo.toml -- gpustat slurm`.

---

## 11. TeX toolchain

**Where** `commands/tex.rs`, `commands/synctex.rs`, `src/lib/viewers/tex/texPdfLink.ts`,
`src/lib/viewers/*`, `docs/context` (none) — see `src-tauri/CLAUDE.md`.

**Assumes** `latexmk` argv per engine (pdflatex/xelatex/lualatex, shell-escape
opt-in), `bibtex`/`biber` reruns, `kpsewhich`, the `.synctex(.gz)` record
format (`Input:` mid-file, `72/72.27` sp→bp; LuaTeX + `luaotfload` tag
artefacts; beamer `\end{frame}` runs), `synctex edit` CLI as fallback, and
`pdfjs-dist` **≥ 6.x** for beamer shadows (below 6, black bars).

**Verify** `latexmk --version; synctex help`; `cargo run --example
synctex_probe --manifest-path src-tauri/Cargo.toml`; compile a beamer deck
after any TeX Live / pdf.js bump.

---

## 12. Mail servers (IMAP/SMTP)

**Where** `services/mail_engine.rs` (`async-imap`, `mail-send`, `mail-parser`,
`rustls-platform-verifier`), `mail_authres.rs`, `mail_sanitize.rs`
(`ammonia`), `docs/context/mail_encryption.md`, `docs/mail_qa_gmail.md`.

**Assumes** IMAP `IDLE`, `MOVE`, folder listing; Gmail's `[Gmail]/All Mail`,
`[Gmail]/Entwürfe` (modified-UTF-7 names) and app-password login (no OAuth);
`Authentication-Results` header grammar for the DKIM/SPF lamps; provider TLS
certs validated by the platform verifier. Rust crates own the protocol — an
`async-imap` / `rustls` major bump is the real risk.

**Verify** `cargo run --example mail_probe --manifest-path src-tauri/Cargo.toml`
against a test account, then the `docs/mail_qa_gmail.md` checklist;
`cargo test --manifest-path src-tauri/Cargo.toml mail_`.

---

## 13. CalDAV servers

**Where** `services/caldav.rs`, `commands/caldav.rs`, `src/lib/calendar/caldav*.ts`,
`docs/context/caldav.md`.

**Assumes** RFC 4791/6578 REPORT bodies, `/.well-known/caldav` discovery,
Radicale path-only hrefs, SOGo's namespace-prefix pickiness, merge-by-resource-URL
sync. A server upgrade (Nextcloud, Radicale, SOGo, iCloud) can change href
shape or ctag/sync-token behaviour.

**Verify** sync against the server in question, then `cargo test
--manifest-path src-tauri/Cargo.toml caldav`.

---

## 14. Desktop shells and host tools

**Where** `src-tauri/src/platform/{x11,wayland_kde,windows,macos,null}.rs`,
`commands/{default_apps,apps,workspace,screenshot,printing,clipboard,format}.rs`.

**Assumes**

- KDE: DBus `org.kde.KWin` scripting + `org.kde.KWin.VirtualDesktopManager`,
  `org.kde.plasmashell`; `workspace.*` JS API inside KWin scripts (Plasma 6
  renamed several members once already).
- Cinnamon/Muffin: `gsettings` schemas `org.cinnamon.desktop.wm.preferences`,
  `org.cinnamon.muffin`; X11 EWMH atoms `_NET_CLIENT_LIST(_STACKING)`,
  `_NET_WM_DESKTOP`, `_NET_CURRENT_DESKTOP`, `_NET_NUMBER_OF_DESKTOPS`,
  `_NET_WM_PID`, `_NET_WM_NAME`; `XDG_CURRENT_DESKTOP`, `XDG_DATA_{HOME,DIRS}`.
- Default apps: `xdg-mime query/default`; app launch via `.desktop` files.
- Screenshots: `spectacle | flameshot | gnome-screenshot | scrot | maim | grim |
  import`, `screencapture` (macOS), PowerShell (Windows) — first one found wins.
  Under Wayland with no tool configured, the desktop portal comes first:
  `org.freedesktop.portal.Screenshot.Screenshot` with `interactive: true`, the
  `Response` signal on `/org/freedesktop/portal/desktop/request/<sender>/<token>`,
  and a `file://` `uri` in its results (`commands/screenshot.rs`, `portal`).
- Wayland: `WAYLAND_DISPLAY` decides that X11 window scans are skipped
  (`platform::x11::session_is_wayland`), that popout positions are treated as
  unreadable, and that the presenter fullscreens by output index through
  `gtk_window_fullscreen_on_monitor` (GDK's monitor order == tao's).
- Printing: `lp`, `lpstat` (CUPS). The print preview's job progress also asks
  CUPS over IPP — one `Get-Jobs` for `job-impressions-completed` (falling back to
  `job-media-sheets-completed`), `job-impressions`, `time-at-processing` and
  `job-printer-up-time` (the same epoch clock, verified against CUPS 2.4) — at
  `CUPS_SERVER`, `client.conf`'s `ServerName`, the local socket or
  `localhost:631`, loopback only; Windows reads `Get-PrintJob`'s
  `PagesPrinted`/`TotalPages`. Clipboard: `arboard` with
  `wayland-data-control`. Formatters: `prettier`, `rustfmt`, `black`, `gofmt`.
- Power: `systemctl`, `starship-battery`; network: `ss`.

**Verify** after a desktop-environment upgrade: switch projects and confirm the
workspace follows; run `xprop` on the window (see
`memory: project_xprop_window_debug`); take a screenshot from the tab menu — on
Wayland, that is the shell's own picker via the portal.

---

## 15. Git hosting CLIs

**Where** `commands/git_hosting.rs`, `git_fork.rs`, `git_publish.rs`,
`services/git_credentials.rs`.

**Assumes** `gh auth login/status`, `gh api`, `gh repo create`; `glab auth
login`, `glab api`, `glab repo create/edit`; the login-status text each
prints (parsed to learn the account); token env vars honoured by each CLI.

**Verify** `gh --version; glab --version`; publish a throwaway repo.

---

## 16. Python environment tooling

**Where** `commands/python.rs`, `src/lib/terminal/pythonRun.ts`.

**Assumes** `conda env list` output shape (`#` comments, `name  prefix`),
`poetry env info`, active venv detection; interpreter precedence is ranked in
the backend only. `uv`, `pixi`, `pyenv` are not ranked — a user on those sees
the system interpreter.

**Verify** `conda env list; poetry --version`; `cargo test --manifest-path
src-tauri/Cargo.toml python`.

---

## 17. Spell dictionaries

**Where** `services/spell.rs` (`spellbook` crate), `commands/spell.rs`,
`src/lib/spellDictionaries.ts`.

**Assumes** `https://raw.githubusercontent.com/wooorm/dictionaries/main/
dictionaries/<code>/index.{aff,dic}` layout and Hunspell locale codes
(`hunspellToBcp47`); LibreOffice-style `.aff/.dic` pairs.

**Verify** fetch one dictionary from the UI after a `wooorm/dictionaries`
restructure or a `spellbook` bump.

---

## 18. Agent Skills

**Where** `services/skills.rs`, `commands/skills.rs`, `src/lib/agents/skills.ts`,
`docs/done/skills_plan.md`.

**Assumes** the `SKILL.md` frontmatter (`name`, `description`), install
target `.claude/skills/<name>/`, catalog source
`https://github.com/anthropics/skills` (cloned). Other agents' skill dirs are
not written.

**Verify** import one skill from the catalog after an upstream spec change;
`cargo test --manifest-path src-tauri/Cargo.toml skills`.

---

## 19. Runtime and dependency floors

| Dependency | Pinned / floor | Why it is load-bearing |
|------------|----------------|------------------------|
| WebKitGTK | 2.52 observed | no renderer-pid API (watchdog probes instead); scrollbar built once; DMABUF off (flicker + SIGBUS) |
| Tauri / wry / plugins | `^2` | IPC fallback path evaluates PDF bytes as script — keep the custom protocol. On macOS, wry's `WryWebViewUIDelegate` answers media-capture requests with *Grant* when no handler is set (0.58: `wry_web_view_ui_delegate.rs:173`); since the mic entitlement for dictation (browser plan §5.2, 2026-10-23) the app-level deny in `lib.rs` (`with_macos_permission_deny`) is what keeps browsed pages off the microphone — check it still reaches `request_media_capture_permission` in the new wry's `src/wkwebview/class/wry_web_view_ui_delegate.rs`. On a bump, move `src-tauri/Cargo.toml`'s Windows `webview2-com` and `windows` to the versions the new wry uses (only the Windows clippy cross-check sees a mismatch). Keep tauri's `tracing` feature off (an `Rc` in the cross-thread context, see the `tauri` line). Since CLI 2.13 (bundler 2.11) every x86_64/aarch64 `.deb` ships tauri's GStreamer plugin `libgsttauriasset.so` in `/usr/lib/Tabtivity/gstreamer-1.0/` (downloaded, hash-pinned; no switch turns it off). Accepted (2026-12-06): the packaged app loads it only with tauri's `protocol-asset` feature, which nothing enables (`cargo tree -e features`); `tauri dev` does put it on `GST_PLUGIN_PATH` for the window it starts. On a bump, recheck both |
| `@tauri-apps/api` internals (browser client) | 2.13 | `src/lib/transport/wsInternals.ts` re-implements `window.__TAURI_INTERNALS__` (`invoke`, `transformCallback`, `unregisterCallback`, `convertFileSrc`, `metadata`) and `__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener`, plus the wire shapes of `plugin:event\|*`, `plugin:dialog\|open/save/message` (`buttonsToRust`), `plugin:notification\|*` command names, `plugin:window\|*`. On an API or plugin-dialog/-notification bump: diff `core.js`, `event.js`, `window.js` and both plugins' `dist-js/index.js` against the shim (most of a release's diff is doc comments: strip them first); `WebTransport.test.ts` covers the shapes it knows and drives the installed `core`/`event`/`window`/`webview` and both plugins' JS through the shim, so a renamed command or argument key fails there |
| `tauri-plugin-drag` / `drag` | `2.2` (floor) | 2.2 is the first on gtk 0.19. gtk-sys/gdk-sys declare `links`, so 2.1 (gtk 0.18) cannot share a graph with Tauri 2.13. The npm half, `@crabnebula/tauri-plugin-drag`, is at 2.1.0 (no 2.2 exists) and only invokes `plugin:drag\|start_drag`: on a bump check that command and its arguments. Linux does not call the plugin; its file drag-out is our own `start_file_drag` (`commands/apps.rs`) |
| `pgp` (rPGP) | `0.23` (floor), `default-features = false` | the first on `rsa` 0.10 (RUSTSEC-2023-0071) and `curve25519-dalek` 5.1 (RUSTSEC-2026-0620); below it both `cargo audit` findings come back. It pins three pre-release RustCrypto crates with `=` (`sha1-checked`, `ed448-goldilocks`, `x448`; accepted 2026-12-20): look for a release that pins stable ones. Its RNG is `rand010` (`rand` 0.10), beside the `rand` 0.8 our own `p256` 0.13 needs. On a bump: read its changelog for breaking entries; move the lock by editing the version in `src-tauri/Cargo.toml` and running `cargo metadata --format-version 1 >/dev/null`, never `cargo update` (it re-points unrelated Windows-only edges); run `cargo test -p tabtivity --test it mail_pgp_compat::`, which reads a stored key, a message and a signature made by 0.20 |
| `@xterm/xterm` + addons | `^6.0`, webgl `^0.19` (no canvas addon since 6) | key encodings (`ESC [ Z`, CSI-u) the mobile bridge relies on; Alt+arrow word jumps re-added by `altArrowWordJump` (6 dropped them); scrollbar is xterm's own `.xterm-scrollable-element` slider, styled in `base.css` / phone `style.css`; mobile reads internal `_core._bufferService.buffers.normal.lines.onTrim` (`readableHistory.scrollbackTrimEvent`). On a bump run `TerminalXtermContract`, `TerminalRealXterm` and `MobileTerminalXtermTrim`: the only tests on the real package (the rest mock it) |
| `pdfjs-dist` | `^6.4` (floor 6.0) | beamer shadow compositing; the API shapes `outline`/`links`/`notes`/`pageText`/`pageFingerprint` read — `PdfjsContract.test.ts` and `MobilePdfFrame.test.ts` run the real (legacy) build, the one desktop and phone bundle, main module and worker alike. Never the modern build: it calls `Promise.try`, `Map.prototype.getOrInsertComputed` and `Math.sumPrecise` without polyfills (6.3 and 6.4 alike), and a webview without them cannot open a PDF — on a bump, `rg -c` them in `legacy/build` |
| `portable-pty` | 0.9 | PTY registry / reconnect |
| `keyring` | 3 | platform credential stores |
| `async-imap`, `mail-send`, `mail-parser`, `rustls` 0.23 | see `Cargo.toml` | mail protocol + TLS |
| `openssh-sftp-client` | 0.15 | SFTP over the ControlMaster |
| `zbus`, `xcb` | `5.19.3` (floor), 1 | DBus/X11 desktop integration. `zbus` below 5.19.3 is RUSTSEC-2026-0724, -0740 or -0752; the 4.4.0 left in `Cargo.lock` comes from `keyring` 3 and is never compiled (reason in `security.yml`) |
| `spellbook` | 0.4 | Hunspell-compatible checker |
| `mermaid`, `katex` | `^11`, `^0.19` | markdown viewers; `MarkdownKatex.test.ts` runs the real KaTeX (error notes, `trust: false`, output shape) |

On a bump: `npm run build && npm test`, `cargo test`, `cargo clippy
--all-targets -- -D warnings` (CI uses *today's* stable — `rustup update`
first), then `npm run package:dev` and click through the viewers.

---

## 20. Tabtivity's own updater

**Where** `services/app_update.rs`, `commands/app_update.rs`.

**Assumes** `https://api.github.com/repos/fseiffarth/tabtivity/releases/latest`
(unauthenticated, rate-limited), asset names
`tabtivity_<v>_amd64.AppImage`, `Tabtivity_<v>_x64-setup.exe`, `.dmg`, `.deb`,
download only from `https://github.com/fseiffarth/tabtivity/releases/download/`.
A GitHub API or release-naming change breaks the update banner.

**Verify** `curl -s https://api.github.com/repos/fseiffarth/tabtivity/releases/latest | jq '.assets[].name'`.

---

## 21. Voice: whisper.cpp, the model catalog, cpal, speech-dispatcher

**Where** `services/voice/` (`models.rs`, `stt.rs`, `capture.rs`; read-aloud
in step 2c), `Cargo.toml`'s voice block, `ci-cd.yml` (`GGML_NATIVE`, the apt
lists), `tauri.conf.json` (deb `depends`/`recommends`).
Plan: `docs/desktop_voice_plan.md`.

**Assumes**
- `whisper-rs` =0.16.0 / `whisper-rs-sys` 0.15.0 (whisper.cpp 1.8.3):
  `FullParams` setters leak and panic on a NUL (built once per session),
  the raw `set_abort_callback` + user data (its `set_abort_callback_safe`
  casts the boxed closure to the wrong type and aborts every run in
  0.16.0 — re-check before switching back), `no_speech_probability`, `get_lang_id` /
  `get_lang_str`, `WhisperVadContext::segments_from_samples`. Its build runs
  bindgen (libclang required; Windows needs `LIBCLANG_PATH` if clang-sys
  misses it) and forwards `GGML_*` to cmake; `GGML_NATIVE=OFF` means x86_64
  AVX/AVX2/FMA/F16C/BMI2, which `voice::cpu::REQUIRED` must match.
- The catalog pins each model by Hugging Face repo **and commit** with its
  SHA-256 and exact size (`ggerganov/whisper.cpp`, `ggml-org/whisper-vad`).
  A new model is a new row, never a moved commit under an old one.
- `cpal` =0.18.2, ALSA host only on Linux (its `pulseaudio` host drops input
  in 0.18.2); errors classified by `ErrorKind`, Windows privacy denial as a
  `BackendError` carrying `E_ACCESSDENIED`.
- `tts` =0.26.3 on Windows/macOS only (never on Linux, where it links
  libspeechd): `Tts::default`, `speak`, `stop`, `is_speaking` (polled for
  the end of a chunk), `voices`/`set_voice` (never macOS's `voice()`, which
  is `unimplemented!()`), `normal_rate`/`min_rate`/`max_rate`.
- speech-dispatcher's SSIP (0.12.0~rc2, `ssip.rs`): `SET self CLIENT_NAME`,
  `NOTIFICATION END/CANCEL on`, `SSML_MODE off`, `PRIORITY text`, `LANGUAGE`,
  `RATE` −100…100, `SPEAK` → `230`, dot-stuffed data, `225-<id>`, `CANCEL
  self` → `210`, events `701`/`702`/`703` naming the id; the socket at
  `$XDG_RUNTIME_DIR/speech-dispatcher/speechd.sock` or `SPEECHD_ADDRESS`
  `unix_socket:`, `speech-dispatcher --spawn` when nothing listens.
- Piper (`piper.rs`): the MIT `rhasspy/piper` **2023.11.14-2** release
  (archived upstream; Linux x86_64/aarch64 `.tar.gz`, Windows `.zip`, no
  macOS), each archive pinned by SHA-256 and size, unpacking to a `piper/`
  folder whose binary finds its libraries through `RUNPATH $ORIGIN`. Flags
  used: `--model`, `--config`, `--espeak_data`, `--length_scale`,
  `--output_raw` (16-bit LE mono at the voice's `audio.sample_rate`, per
  stdin line), `--quiet`. Voices from `rhasspy/piper-voices` at a fixed
  commit, `.onnx` + `.onnx.json` both hashed. Run only as a child, never
  linked (espeak-ng is GPL). Moving to `OHF-Voice/piper1-gpl` or another
  build is a new row per OS, never a swapped hash.

**Verify** `cargo test -p tabtivity --lib -- services::voice`; a clean
`cargo build` with the new pins on Linux, then the CI Windows/macOS jobs;
for a new catalog row, `sha256sum` and `stat -c %s` of the downloaded file
against the row, at the commit the URL names; dictate one sentence in a
frozen dev build.

---

## 22. Quick routine after any update

```sh
rustup update && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run build && npm test && npm run lint
cargo run --example ollama_probe --manifest-path src-tauri/Cargo.toml   # if Ollama moved
cargo run --example agent_versions --manifest-path src-tauri/Cargo.toml -- --refresh
tmux -V; bwrap --version; docker --version; tailscale version; ssh -V; git --version
for a in claude codex gemini qwen vibe opencode copilot; do command -v $a >/dev/null && $a --version; done
```

The `agent_versions` example answers only for the CLIs with a recipe in
`VERSION_ARGV`; the loop below it is what covers the rest, and what a new
recipe gets added from.

Then, in a window the user launched: one agent tab per updated CLI (prompt →
decision lamp → resume after relaunch), one Ollama-backed tab, the phone's
status sheet, and a project switch on the desktop in question. Record the
verified versions in the code comments named above.
