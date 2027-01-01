# verify-cli — run a wrapped CLI outside the app

Tools for re-verifying a new version of an agent CLI (or any TUI the app
wraps) against what the app assumes of it. What to check per CLI is
`docs/third_party_update_checklist.md`; this folder is *how* to run the
binary for those checks without a window: a private tmux server
(`tmux -L`), a scratch HOME, the tab-identity variables unset, stub model
servers on loopback. The user's own install, config and live tabs are never
touched. Written for Linux; what also runs on Windows:

- Headless, under Git Bash: `flags.sh`, `claude/hooks.sh`, `cmp.py`, `meta.py`,
  `sedcheck.py`, `pscheck.py` and `turn_hooks.py`'s cases without `tui_`.
- Any probe that drives its TUI only through `common.Tui`. There `Tui` is a
  pseudoconsole (`conpty.py`) with the repo's xterm in Node as its screen
  (`screen.mjs`), and the TypeScript walks reach it through `pane.mjs`. Run so
  far (2026-12-30): all of `opencode/`'s and `antigravity/`'s TUI probes that
  the checklist's rounds of that day name, `cursor/stub_round.py` and
  `cursor/rewind.py`. A probe that calls `t.T` (tmux) itself does not run yet.
- Use the real `python.exe` (the WindowsApps alias cannot start the stubs), set
  `PYTHONUTF8=1`, and pass absolute paths. Keep it to about five probes at once:
  on a full machine a lost Enter or a late frame reads as a version difference,
  so rerun a difference on both versions before believing it.

Outputs and baselines go to `tmp/verify-cli/<cli>/<label>/` (gitignored;
`VERIFY_OUT` overrides). `<label>` is the version under test. Run the old
and the new version through the same probe, then compare the two labels.

## Generic: any CLI

| Tool | What it gives |
|------|---------------|
| `flags.sh <cli> <label> <bin> [sub ...]` | `--version`, `--help`, each subcommand's `--help` → `flags/`; `diff -ru` two labels' `flags/` to see flags that moved. |
| `tui.py <cli> <label> <name> [--step …] -- <bin> [args]` | Drives the TUI with steps (`sleep:`, `wait:TEXT[:SECS]`, `cap:`, `key:`, `type:`, `enter:`, `size:COLSxROWS`) and saves frames as `<name>/<frame>@<cols>x<rows>.esc`. `--home DIR` reuses a home (resume tests); `--env K=V`; `--stub openai\|gemini --port N` starts a stub. Default steps: one frame each at 120, 60 and 42 columns. |
| `stub_openai.py <port> <log>` | OpenAI-compatible streaming model at `http://127.0.0.1:<port>/v1` (chat completions and `/v1/responses`) plus MCP at `/mcp/web` and `/mcp/help`. A prompt `STUB:CALL <tool> <json>` makes it call that tool, `STUB:SEQ a {…} ;; b {…}` several, `STUB:FAIL <status>` answers that HTTP status (400 is not retried, 500 is), `STUB:SLOW <secs>` sends nothing for that long first (a chat completion's first request of a turn: a stop before the first token); a Responses tool inside a namespace is `<namespace>.<tool>` (Codex's `multi_agent_v1.spawn_agent`; the GPT-6 family's `functions` namespace is plain names). It logs every request (offered tools, tool results; a chat completion also its `model` and every `STUBMARK-<WORD>` it carries), so you can force calls no real model would make. `STUB_CACHED=<n>` (chat completions) reports n of its 100 prompt tokens as cached (OpenCode 2.6's cache-hit rate). |
| `hookdump.py <log> <event>` | A hook command that appends its event, pid, environment names (and the tab, Copilot and hook-depth values) and stdin payload to a JSONL log. Register it for every event to see which fire, with what. |
| `stub_anthropic.py <port> <log>` | Anthropic Messages API (`ANTHROPIC_BASE_URL=http://127.0.0.1:<port>`), streaming or not. `STUB:CALL`/`STUB:SEQ` as above (only in a request that offers tools), `STUB:ERR <status> <type>` answers that API error. Each request's log line also lists every `STUBMARK-<WORD>` it carries (what a hook injected). Lets Claude run with no login and no paid turn. |
| `stub_gemini.py <port> <log>` | Gemini streaming endpoint (`GOOGLE_GEMINI_BASE_URL`), answers `stub answer done`. A prompt `STUB:CALL <tool> <json>` anywhere in the current user turn (agy's `-p`
adds a system message after the prompt) makes it call that tool once first, `STUB:FAIL` answers HTTP 500 (`STUB:FAIL <status>` that status, 429 a `RESOURCE_EXHAUSTED` quota answer; `STUB_FAIL_BODY=<file>` replaces its `error` object), `STUB:SLOW <secs>` waits first, `STUB:HOLD <secs>` beside a `STUB:CALL` waits before answering the tool's result (a screen mid-turn). `STUB_DECLS=<file>` writes the first request's tool declarations there. Each request's log line lists the tools offered and every `STUBMARK-<WORD>` the request carries (what a hook injected). |
| `conpty_chars.py antigravity\|opencode\|cursor <label> <bin> <port>` | Windows: pastes typographic characters, box lines, CJK and an emoji and prints the ones the input box loses, as plain text and as win32 key records. |
| `parsers/frames.probe.ts` | Replays every frame of two labels through the app's own readers (Reader live view, model pickers, decision lamp, cold-resume dialog, Antigravity picker/effort, phone sign-in) and lists the frames and fields that read differently. See below. |

Replay two labels:

```sh
VERIFY_CLI=<cli> VERIFY_OLD=<old> VERIFY_NEW=<new> [VERIFY_AGENT=<label the readers get>] \
  node_modules/.bin/vitest run --config scripts/verify-cli/parsers/vitest.config.mts
```

Run it from the repo root. It writes `tmp/verify-cli/<cli>/parsers-<old>-vs-<new>.json`
and prints `frame: fields`. A frame that differs only in `live.screen` (the
raw text) or `live.context` changed its wording, not what a reader decides.
A difference in `question`, `decisionLamp`, a picker or `signIn` needs a
look at both frames. jsdom's "HTMLCanvasElement's getContext()" line is noise.
The `*.probe.ts` name keeps it out of `npm test`.

## Per CLI: deeper probes

The CLIs coupled most deeply have their own scripts. Each one's docstring
gives its usage.

- **Claude** (`claude/`): `hooks.sh <label> <bin>` makes four `-p` turns
  plus `/usage` and dumps every hook payload. `prompt.py <label> <bin> [cols…]`
  holds the permission prompt at four widths, and at each extra `cols` for
  where a long option wraps. `cmp.py <old> <new>` compares
  hook events and keys. `sedcheck.py <label>…` runs the session hook's own
  `sed` extractions, read live from `agent_session.rs`, against each
  payload; on Windows its `transcript_path` reads differ by design, and
  `pscheck.py <label>…` checks the hook that runs there instead (the
  PowerShell twin's `[regex]::Match` reads). `meta.py <label>…` lists the transcript record types and
  permission modes. `esc_early.py <label> <bin> [queued|alone|pull]` holds a
  turn unanswered with a sleeping hook and presses Esc (or ↑) on it, for
  where the prompt goes. `esc_picker.py <label> <bin> <port> [open|picked|late]`
  (offline) lands an Esc on the `/model` picker, or just after it closed, while
  a turn is unanswered. `send_now.py <label> <bin>
  early|tool|typed|stream esc|chord|chord1` lands Esc or Claude's Ctrl+X
  Ctrl+S on a held, tool-running, typed or streaming turn, for whether the
  queue goes at once and what the turn keeps (Send now). The login home's
  settings apply (its `tui` too); `VERIFY_CLAUDE_TUI=default|fullscreen` pins
  the renderer.
  `scope_guard.py <port> <claude.exe> <tabtivity.exe>` (Windows): the hook that
  refuses tool calls outside the project (`services::scope_guard`), against a
  project that tries to switch hooks off. Run it after every Claude update.
  `chat_send.py <label> <bin> [case…]` types prompts
  with the Chat's and the phone's exact writes (`agentInputWrites` and its
  pacing) — fresh, idle, two-line, long, while busy — and reads
  `UserPromptSubmit` for whether each Enter submitted. `conpty_send.py <port>
  <claude.exe> <label> [stall] [cr|key] [case…]` is its Windows twin (a
  pseudoconsole, the stub, no login): with Claude stalled while the writes go
  in, whether the Enter still submits. `model.py <label> <bin>
  [expand]` walks the `/model` picker at 120×40 and 80×24 with arrows and
  Esc only (no turn); `expand` opens the folded `More models` row first. These need the login
  and make small paid haiku turns. `login.sh <label> <bin>` needs none: it
  draws `claude auth login`'s sign-in link in a scratch HOME at 120, 80 and 42
  columns for the frame replay's `signIn` (2.1.330 shortened the link);
  `login.sh <label> <bin> console` draws `--console`'s (shortened in 2.1.331).
  Binaries come from the agent install's `.local/share/claude/versions/<v>`.
  `stubbed.py <port> <script.py> <label> <bin> [args]` runs `prompt.py`, `chat_send.py` or
  `model.py` against `stub_anthropic.py` in a scratch HOME (no login, no paid turn); label it
  `<version>-stub`. `pins.py <label> <bin> <port> [off]` plants 2.1.337's
  program-pin flag in a scratch home and plays a first start, a newly
  installed and a moved program on a tab-shaped PATH, and `accept-program`:
  what the Bash tool runs and what `storedPrograms` keeps. `STUB_MODELS=<n>` makes the stub list n models; `VERIFY_CLAUDE_PROMPT` swaps
  `prompt.py`'s prompt for a `STUB:CALL` line. An npm tarball also carries the binary:
  `npm pack @anthropic-ai/claude-code-linux-x64@<v>`, `package/claude`.
  `turn_hooks.py <label> <bin> <port> [case…]` needs no login: a scratch
  HOME, `stub_anthropic.py`, a dumping hook on every turn-relevant event. It
  answers which event ends or opens a turn — an API error (`StopFailure`, no
  `Stop`), a failed tool (`PostToolUseFailure`), an Esc on a running tool, a
  permission dialog declined, an MCP elicitation (a stdio server inside the
  script), a subagent, `/compact`, a `cd`, auto mode's classifier, an
  `AskUserQuestion` answered page by page or declined (`tui_ask`,
  `tui_ask_esc`: payloads plus `timing.json`, i.e. hook vs transcript vs
  screen). An
  event a release added (`LATER_EVENTS`, 2.1.335's `Interrupt`) is registered
  only for a binary of that release or later. Its
  scratch work dir sits under the repo, so the TUI cases answer the repo
  `CLAUDE.md`'s external-imports question with its default.
  `otel.py <label> <bin> <stub-port> <otlp-port> [case…]` needs no login
  either: it starts a loopback OTLP/HTTP receiver (`Receiver`, 127.0.0.1
  only) and runs `-p` turns against the stub with Claude's trace export on
  (the plain opt-in, protobuf, no beta flag, tools, every `OTEL_LOG_*`
  content opt-in, a subagent, and `app`: the exact environment the app
  injects). It dumps each POST body and `spans.txt` (name, ids, attributes,
  resource) to `tmp/verify-cli/claude/<label>/otel/<case>/`: the span names
  and attributes `services::claude_otel` reads
  (`docs/claude_otel_tokens_plan.md`). `stub_anthropic.py` answers with the
  cache tokens `STUB_CACHE_READ` / `STUB_CACHE_WRITE` name (the script sets 7
  and 5).
  `startup.py <label> <bin> <port> [case…]` (no login, stub model) draws the dialogs
  that come before or beside a turn: `trust` and `imports` (their footers; 2.1.341
  lower-cases every key hint), `tasks` (`/tasks` over a running subagent), `ask` and
  `askmulti` (an `AskUserQuestion` answered in its free-text row with the Chat's
  and phone's writes), `remote` (`--remote-control`) and `auto`/`auto_esc` (the "Auto mode
  can't check actions" screen at three widths, answered with Enter or Esc). `prompt.py`, `model.py`
  and `chat_send.py` now answer the trust and external-imports questions a binary
  asks of a folder under the repo (2.1.345 trusts no parent folder).
  `repo_trust.py <label> <bin> <port> [case…]` (no login, stub model) starts Claude in a
  trusted folder inside a git repository (the repo untrusted) and records whether the
  repository question comes and which row is highlighted: 2.1.348 puts `No, exit` first
  where the repository's settings pre-approve tools and add skills or MCP servers
  (`sub_all`), earlier builds `No, continue without trusting the repository`. Keep the
  probe's tree outside this repo (`VERIFY_OUT=` elsewhere) for any probe that presses a bare
  Enter, `turn_hooks.py`'s TUI cases stop on that default. `attach.py <label> <bin> <port>`
  (no login) sends a stream-json prompt with a picture and dumps the hook payload:
  2.1.348's `UserPromptSubmit` carries `attachments`.
  `VERIFY_REPO_CALL='STUB:CALL Bash {…}'` makes `repo_trust.py` also type that call into a case
  with no question and save the next screen (`call@…esc`, `call dialog:` in `result.txt`; `VERIFY_REPO_MODE=default` pins the mode, else the scratch
  home opens in auto mode, where the stub has no classifier and a command gets "Auto mode can't
  check actions in this session"): 2.1.349 asks before `git status`/`diff` in a trusted subfolder
  of an untrusted repository (a three-row approval under a warning), 2.1.348 ran them;
  `turn_hooks.py tui_auto` shows its hooks (`Notification` `agent_needs_input`, no
  `PermissionRequest`). `repo_trust.py … home` makes the scratch HOME itself the repository (a
  dotfiles repo): 2.1.352's approval of `git status` there names `claude --permission-mode manual`
  as the way to trust it. `startup.py tasks` runs a Python sleep (2.1.349 stopped blocking a long
  `sleep`, so the old `sleep 45` task now ran) and adds `done`, `/tasks` after it finished;
  `otel.py … err` is a refused turn's span. `repo_trust.py` also knows 2.1.353's short
  "Trust this repository?" question (`question: True`), which a trusted folder in an untrusted
  repository gets in place of 2.1.352's long "Accessing workspace:" screen. `mcpset.py <label>
  <bin> <port> [case…]` (no login, stub model) runs the Tabby assistant's Claude launch
  (`assistant`, `bare`, `local`; `plain` is the baseline with the user's own MCP server) and
  writes the `system/init` message's tools and MCP servers to `<label>/mcpset/<case>/init.json`:
  what `--strict-mcp-config` lets load (2.1.353 words it as also keeping built-in servers).
  `resume_open.py <label> <bin> <port> [case…]` (no login, stub model) draws 2.1.354's start-up
  notices: `open` resumes a session still open in another tmux pane (the `∷ … also open in tmux
  pane` line), `closed` the restart baseline, `memory` a MEMORY.md over 200 lines, `effort` the
  footer on `claude-opus-5-6`/`5-5` with Shift+Up/Down; `result.txt` says whether a first prompt
  still reached the stub.
  `rewind.py <label> <bin> <port> [case…]` (no login, stub model) runs the app's own way back to an
  earlier prompt (`rewind_walk.mjs` around `rewind/claude.ts`) on `/rewind` in both renderers at
  120, 60 and 42 columns and in the odd cases, and checks that the agent's file stays, that the box
  is left empty and that one session file holds it all.
  `round.py <old> <old-bin> <new> <new-bin> <port>` runs all of these that need no login on both
  binaries at once (about four minutes, `VERIFY_OUT` outside the repo), compares the masked logs
  and lays the frames out for the replay. Start a round here.
- **Hook delivery** (`inject.py` in `claude/`, `codex/`, `copilot/`): `inject.py <label>
  <bin> <port> [case…]` registers a hook that prints `STUBMARK-<WORD>`, runs a `-p`/`exec` turn
  that calls one tool (`STUB:CALL`) against the stub and prints, per model request, the markers it
  carried: a marker first seen in the request holding the tool result was injected mid-turn
  (post-tool event), one in the first request beside the prompt (prompt event). Cases: the post-tool
  hook printing JSON `additionalContext` or a bare word, the prompt hook likewise. No login, no
  paid turn. It is the evidence for the tab-messages hint (`docs/third_party_update_checklist.md`
  §1.7); Antigravity has `antigravity/inject.py` (a `PreInvocation` hook) and `antigravity/hooks.py mail` (the app's own hook); OpenCode and Muse have none yet.
- **OpenCode** (`opencode/`): `round.sh <label> <bin> <port>` runs the whole
  set below except `db.py` for one binary into `probe-<label>.log` (eleven
  ports from `<port>`); run old and new at once, ports 100 apart, and diff the
  logs. `turns.py <label> <bin> <port> full|mini [ask|allow|deny]`
  forces tool calls through the stub in a tab-like home. The session plugin
  is rebuilt from `opencode_session.rs` on every run. `hooks.py
  events|turn <label> <bin> <port>` lists a dumping plugin beside it (every
  bus event, the V1 hooks, V2's `session`/`tool`/`shell` hooks) and walks a
  prompt, an approval allowed and rejected, a failing tool, a failed model
  call, a question, a subagent and an `opencode run` from the shell tool;
  `turn` checks the word the plugin leaves in `<uid>.turn` after each and
  that the nested run moves neither record. A label `1.*` is run as 1.x
  (`plugin` entry file, `bash`, `task`). `tabby.py` checks the
  assistant's tool pin, read from `assistant.rs`. `resume.py` covers
  `--session`, `--continue` and the warm-up `run`. `db.py` reads the session
  database. `remote_store.py <label> <bin> <port> [turns]` runs one tab-like
  OpenCode with no plugin, as on a remote host, and prints what the host-side
  reader (`remote_transcript/opencode.rs`) relies on: the processes carrying the
  launch id and the one holding the db, its start on the host clock against the
  session's `time_created`, the WAL's restarts and valid frames per turn (its
  file size is not its length), and db+WAL snapshots taken mid-turn. While it runs,
  `VERIFY_OPENCODE_HOME=<its home> cargo test -p tabtivity --lib
  verify_cli_follows_a_live_store -- --ignored --nocapture` follows it with the
  app's snapshot code. The app's own store reader runs over a run's database with
  `VERIFY_OPENCODE_DB=<home>/.local/share/opencode/opencode.db
  VERIFY_OPENCODE_DIR=<home>/work VERIFY_OPENCODE_SESSION=<live record>
  cargo test -p tabtivity --no-default-features --lib verify_cli_reads_a_captured_store -- --ignored --nocapture`
  (entries, the subagent through its handle, completed changes).
  `chat_send.py <label> <bin> <port> full|mini [case…]` replays the Chat's
  exact writes (`agentInputWrites`, its pacing) — a plain, two-line, long and
  one-character prompt, one ending or holding an `@file`, a dialog closed
  first, one sent mid-turn, the Stop's Esc pair, `/new` and `/clear` — and
  reads the stub's log for whether each Enter submitted. `VERIFY_OC_MENTION=typed` sends
  the space that closes the `@` picker as its own key (the old, racy writes).
  `picture.py <label> <bin> <port> [<config>:<way>…]` counts the pictures that
  reach the model, per delivery (`@path`, a pasted path, the composer's own
  writes as `app`, the `read` tool) and per model entry (with, without and
  silent about vision).
  Run it from a tab
  that is not OpenCode, or with `OPENCODE*` and `TABTIVITY_OPENCODE_SESSION`
  unset: inside an OpenCode tab the session plugin takes the probe for a
  nested run and records nothing (`turns.py`'s `live record None`).
  `queue.py <label> <bin> <port> full|mini [case…]` queues two prompts mid-turn
  the way the Chat does (Ctrl+X Enter) and reads the full TUI's `N queued` row
  or the mini's footer, the `ctrl+x q` panel, ctrl+d deleting, a stop leaving
  the queue, and the panel's Enter releasing it.
  `subagent_stop.py <label> <bin> <port> [case…]` holds two subagents and
  reads what the Chat's subagent Stop relies on: 2.5 runs them in the
  background (`↓ N subagents`, the children's `time_busy` without
  `time_idle`, also while a failed call retries), the full TUI's ctrl+x ↓
  panel (Terminals first, ← to Subagents, newest first, top row selected),
  ctrl+d interrupting the selected one only, Esc on the session leaving them
  running, and `mini`'s picker that cannot stop one; `walk` runs the app's own
  `stopOpenCodeSubagent` over the pane (`parsers/subagentStop.probe.ts`).
  `scrollback.py <label> <bin> <port> [--standalone]` captures what `mini`
  writes into the terminal mid-turn and after a shell + read turn
  (`VERBOSITY=`, `NO_PLUGIN=1` vary it). 2.3.2–2.5.0 print no tool lines at all. It must be
  run with `--standalone`: without it `mini` starts a managed `serve --service` (and
  its pty daemon) that outlives the run and makes the next binary's fail.
  `nested.py <label> <bin> <port>` has a subagent spawn a subagent (2.6.0 raised the
  default depth from 1 to 2) and prints the session tree, the offered `subagent` tool
  per turn and the plugin's record and `<uid>.turn` word. `cache.py <label> <bin>
  <port> full|mini [cached]` has the stub report cached tokens and captures the
  status rows 2.6 extends (`80% cache`, `$0.00 sub`) at 120, 80, 60 and 40 columns.
  `extras.sh <label> <bin> <port>` runs the Chat-facing probes round.sh leaves
  out (`chat_send`, `queue`, `takeback` in full and mini, `subagent_stop`,
  `scrollback --standalone`, `picture`; nine ports from `<port>`) into
  `extra-<label>-A.log`/`-B.log`. Probes reuse a label's homes: compare an old
  binary under a fresh label, or a stale home reads as a version difference.
  `shelloutput.py <label> <bin> <port>` (no tmux) prints a shell call's env
  (`TERM=dumb`, `NO_COLOR`, pager defaults since 2.6.4) and the head/tail cut a
  20000-line output is stored with. `variant.py <label> <bin> <port> [model…]`
  points the `openai` provider at the stub and captures the `/variants` list,
  the composer row with its last variant picked (`persistent` where offered),
  and `mini`. `minishell.py <label> <bin> <port> [cols]` runs `mini`'s own `!`
  shell mode and prints the scrollback (2.6.7 keeps the command and output
  there). A probe's stub may not be listening yet on a loaded machine: a run
  whose `stub.jsonl` is empty is the harness, rerun it.
  `takeback.py <label> <bin> <port> full|mini [case…]` holds an answer
  (`STUB:SLOW`), presses the Chat's Stop on it before the first token and
  reads what 2.4.2 hands back into the box, whether the session still stores
  the prompt, and what the Chat's next send gets to the model: a one-line,
  two-line and twelve-line prompt, a stop after the answer, and a draft typed
  over three lines. It sends `openCodeBoxReset`'s bytes;
  `VERIFY_OC_RESET=line` the line reset alone (the bug), and
  `VERIFY_OC_RESET_LINES` sizes the box reset. Keep its and `chat_send.py`'s
  `RESET` equal to what `agentInputWrites` writes.
  `rewind.py <label> <bin> <port> [case[@60|@42|@200]…]` plays a conversation in a git folder,
  runs the app's own `openCodeRewind` over the pane (`parsers/opencodeRewind.probe.ts`: `/timeline`
  to load the history, `/fork`, the prompt's row), sends an edited prompt and checks the plugin's
  record, the new session's prompts and the files; `undo` is the control that takes files back.
  It allows only the stub's provider: a prompt sent before the stub's model is up otherwise
  opens the free-model picker, and later ones reach a hosted model.
  `stall_send.py <label> <bin> <port> [stall] [cr|key|typed-cr]` (Windows) suspends OpenCode while
  the Chat's writes go in and says which prompts the Enter submitted; `reset_lag.py <label> <bin>
  <port>` prints how long the words behind a box reset take to show; `submit_gap.py <label> <bin>
  <port> old|new [gap…]` counts the prompts, pictures and `/new` that go out at each wait before Enter.
  `headless.py <label> <bin> <port>` is the tmux-free subset for Windows (run it with a real
  `python.exe`, not the WindowsApps alias): two `opencode run` turns (one `write` call) against the stub, then
  the store's tables, columns and row counts, part/message types, the plugin's record and `.turn`
  word and the offered tools; diff two labels' output. It does not reach any TUI screen.
  Get a binary without installing it:
  `npm pack @opencode/cli-linux-x64@<v>` (Windows: `@opencode/cli-windows-x64`, `opencode.exe`), unpack, `package/bin/opencode`.
  A bare `opencode models` starts a managed `serve --service` that outlives
  the call (and blocks the next version's with "port already in use"): run it
  as the app does, `models --standalone`, with a scratch HOME.
- **Antigravity** (`antigravity/`): `main.py <label> <bin> <port> [cols]`
  covers first run, `/model`, `/effort`, turns, a second `--continue`,
  resume flags and `agy models`. `second.py` checks two windows on one
  conversation. `signin.py <label> <bin> <cols> <rows>` reaches the sign-in
  link at a width. Copy `<bin>` into a directory you made read-only first:
  agy updates itself in place. On Windows a read-only flag does not stop
  it, and `AGY_CLI_DISABLE_AUTO_UPDATE` did not cover `usage` and `models` there:
  deny write and delete on the copy and its folder with `icacls` and check the
  copy's sha512 a few minutes after. `store.py <label> [<label>…]` reads `main.py`'s
  home the way the phone Chat does (`google_chat`'s queries and protobuf
  fields) and prints the schema statements that differ between labels.
  `headless.py <label> <bin> <port>` is the no-tmux Windows round: headless commands, `-p`/`--continue` turns on the stub, the hook events' payload keys.
  `statusline.py approval|rate|compat|command <label> <bin> <port>`
  (1.5.29+) registers a probe `statusLine` command beside the app's hook and
  stamps every run and every hook event into one `timeline.log`: the payloads
  around an approval (answered, refused, cancelled with Esc), how often the
  command runs, which `statusLine` shapes and older releases it tolerates, and
  how its `command` is quoted. Run it on a new release before trusting
  `antigravity_line`.
  `hooks.py events|turns|tabs|format <label> <bin> <port>` registers the
  app's conversation hook (rebuilt from `antigravity_session/hook.sh`, its
  hint a stub mark) beside a dumping hook of every event, with made-up tab
  variables, and prints the session and turn records it writes: `events`
  walks a turn, an `agy -p` from the shell tool, a subagent, `/clear` and
  relaunches; `turns` (permission prompts on) a turn, an approval answered
  and one refused, a failed and a cancelled turn, and which hook injections
  reached the model; `tabs` two tabs in one folder, each back on its own
  conversation; `format` whether a release runs the hook and sets
  `ANTIGRAVITY_AGENT` for tool commands (run it on every baseline).
  `hooks.py mail` leaves a `.mail` marker mid-turn and checks the app hook's
  notice reaches the next model call.
  `hooks.py fast` (1.6.0) sends the Chat's paste the moment the footer shows, on
  a `--conversation`, a `--continue` and a bare launch, for hook discovery that
  no longer blocks startup.
  `server.py <label> <bin> <port>` (1.6.0, uses `<port>` and `<port>+1`) runs
  `agy server status|start|stop` and `--server` offline and lists the processes
  and sockets a bare launch leaves behind (none: `Shared Server` is off by
  default; `server start` needs a saved login, so it stays unprobed).
  `agentview.py <label> <bin> <port> [cols] [rows]` opens Agent View (Alt+[,
  Alt+]), `agy agentview` and `agentViewOnStart`, and holds an approval to
  capture the footer's `⚑ 1 needs you · alt+[ agents` tail at any width
  (run it at 100, 60 and 44).
  `subagent.py <label> <bin> <port> [cols] [rows]` (1.6.1) holds a subagent with `STUB:SLOW` and prints the footer's
  `· 1 subagent · /agents` count at a width (run at 100, 60, 44), for `antigravityFooter`'s tail cut.
  `stub_gemini.py` forces the tool calls (`STUB:CALL <tool> <json>`).
  `updater.py <label> <older-bin> <port> [secs]` (1.6.2) gives writable scratch
  copies of an *older* release and prints which values of
  `AGY_CLI_DISABLE_AUTO_UPDATE` kept each from replacing itself.
  `keys.py <label> <bin> <port> [cols] [rows]` (1.6.4, 80 and 44) sends the keys
  the question cards send (multi-select Space and Enter, both `Write-in...` fields,
  a digit) and prints each answer row, then an approval whose rows wrap.
  `ask.py <label> <bin> <port> [cols] [rows]` draws the `ask_question` dialog
  with long choices (a short pane scrolls it since 1.6.2) and a turn of
  parallel `read_file` calls (`STUB:PAR`).
  `steps.py <label> <bin> <port> [cols]` forces an `update_steps` call and
  holds the turn, for the step checklist (1.5.16) above the input box, and
  writes the tool declarations to `decls.json`.
  `queued.py <label> <bin> <port> <cols> [rows]` holds a turn, queues two
  prompts behind it and opens `/model` over them (`busy`, `queued`,
  `queued_model`), for the phone's footer read beside `Press up to edit queued
  messages`; run it at 44 and 56 columns.
  `remote.py <label> <bin> <port>` reads one tab's and a second tab's store
  the way the remote-host Chat can (over SFTP: `/proc`, never a command): the
  processes carrying the tab's launch id, the `presence/<id>.lock` they hold,
  the database and WAL across turns, a copy taken while a turn writes, the WAL
  salts across a checkpoint, a subagent and `/clear`.
  `limit.py <label> <bin> <port> [status] [body.json]` ends a turn on a quota
  error (default 429) and prints the rows it leaves, what `limitHandoff.ts`
  must read as an exhaustion notice (1.5.25).
  `effort.py <label> <bin> <port> [word …]` launches with `--effort <word>`
  (default `none low high`) and prints the footer row and `/model`'s slider,
  for what a new `--effort` word does (1.5.27's `none`).
  `modes.py <label> <bin> <port> [cols] [agy args…]` presses Shift+Tab eight
  times and prints the box and footer after each: the mode's word, and at 44
  columns and less the box placeholder that names it instead (1.6.2).
  `usage.py <label> <bin> <port> [cols] [rows]` runs the same held turn with
  `usageIndicators` unset and set to all three (1.5.28), and prints the footer and
  the `ctx 19k/1M` label in the box's rule, with idle/working/queued/`/model`
  frames for `frames.probe.ts`. `signin.py` waits for the sign-in menu itself
  (an unconfigured launch has no theme/terms/trust screens before it).
  `rewind.py <label> <bin> <port> [cols]` presses Esc once and twice on an idle
  box and on a held turn, then the Chat's send, for 1.5.19's rewind picker, and
  runs `agy conversations compact`/`--undo` on the store it leaves.
  `rewind.py edit <label> <bin> <port> [<cols>x<rows> ...]` runs the app's own
  way back to an earlier prompt (`rewind_walk.mjs`) on the real screen, case by
  case, and checks the store, the hook's record and that the agent's files stay.
  Run it on every release: `/rewind` heads the same list without `(chat only)`
  and takes the files back.
  `round.sh <label> <bin> <port>` runs every probe but `rewind.py` for one
  binary into `round-<label>.log` (fourteen ports from `<port>`), with the
  binary's sha512 before and after. Run old and new one after the other where
  `remote.py` matters: its fixed tab id makes two runs see each other.
  A pinned build: the updater manifest (`agent_latest::Source::Manifest`)
  names the tarball and its sha512.
- **Codex** (`codex/`): `writer_lock.py <label> <bin> [model]` opens a
  thread on the local Ollama, resumes it in a second window (it must show the
  lock screen), SIGKILLs the first and resumes again (it must open). Beyond
  that, `screens.sh <label> <bin> [model]` walks the trust question, idle,
  both `/model` steps and Shift+Tab's `Plan mode` (100 and 60 columns) for
  `frames.probe.ts`. Then use
  `C2_PROBE_CODEX=<bin> cargo test -p tabtivity --lib codex_parses_the_local_catalog -- --ignored`
  (checklist §1.2) plus `flags.sh` and `tui.py`. Binaries come from the agent
  install's `.codex/packages/standalone/releases/<v>-<triple>/`.
  `turn_hooks.py <label> <bin> <port> [phase…]` runs Codex offline against
  the stub's `/v1/responses` (launch provider, `approval_policy =
  "on-request"`, the call asks `require_escalated`, which forces the approval
  dialog) with dumping hooks: `trusted` (today's events, trusted with
  `codex_hook_hash`'s formula), `added` (a new event appended: the "Hooks
  need review" screen, the new hook inert), `approve` (`PermissionRequest`
  at the dialog, after accept and Esc), `extras` (`spawn_agent`, `/compact`;
  `--dangerously-bypass-hook-trust`), `apierr` (a closed port), `usage`
  (`STUB:FAIL 429 usage_limit_reached`), `interrupt` (Esc on a `sleep 30`
  call); the last three also write the rollout's events
  (`rollout-events.txt`). Give the
  work folder its own `git init`, or the trust question offers to trust
  the enclosing repo.
  `rollout_fd.py <label> <bin> <port> [variant…]` checks what the remote-host
  Chat leans on: which process holds a thread's rollout open (`/proc/<pid>/fd`)
  and whose launch id its environment carries — two tabs on one `CODEX_HOME`,
  in-process (`--no-daemon`, `-c features.daemon_auto_start=false`) and under
  the shared app-server daemon, through a turn and `/new`.
  `async_question.py <label> <bin> <port> [model]` (same home, model
  `gpt-6.1-sol` by default: the GPT-6 family's tools, `request_user_input_async`
  and `clock.sleep` among them, ride as an `additional_tools` input item, which
  the stub reads) asks an async question while the turn works on, opens it
  (shift+←) and answers it; then one skipped (^]) and one left waiting as the
  turn ends. Frames, the rollout and the hook dumps land in `async_question/`.
  `async_question.py <label> <bin> <port> [model] long [many|tall]` asks one
  question taller than the picker's area (12 options at 80x12, multi-line
  options at 60x16), resizes the pane after asking, and answers the last real
  option by the app's walk, by digits and by paging (PageDown/PageUp); frames
  and `answers.txt` (what Codex got back) land in `async_question_long/`.
  `async_question.py <label> <bin> <port> [model] free [case...]` answers with
  typed words: a question without options, the `Other` row, two in one call, a
  prompt queued or drafted beside it (`async_question_free/`).
  `queue.py <label> <bin> <port> [model] [case...]` queues prompts behind a
  turn held by a command: where Tab and Enter put them, what takes them back,
  what Esc costs and what an async question does beside them (`queue/`,
  `turns.txt` is when the model got what).
  `rewind.py <label> <bin> <port> [cols] [case...]` goes back to an earlier
  prompt with the app's own walk (`rewind_walk.mjs`) in sixteen cases, sends an
  edited one and checks the thread's rollouts, files and id.
  `config_keys.py <label> <bin> [key=value…]` runs each `-c` override the app
  passes through `codex features list` (no model): `ok`, `rejected` (0.175.0's
  `unknown configuration field`, where 0.174.0 ignored the key) or `error`
  (a `a=1 && b=2` entry passes several at once: the API-key provider's set, which
  only loads together; the Tabby `features.*` pin keys are in the list).
  `tools_offered.py <label> <bin> <port>` lists the tools a `codex exec` turn
  offers a stub, bare, under Tabby's `-c` pin, and with its catalog shape
  (`tools/{plain,pinned,tabby,tabby-nonlite}.txt`; the last takes `gpt-5.5`, a
  non-`use_responses_lite` entry): diff two labels for a tool the pin missed.
  `title.py <label> <bin> <port>` polls the pane title (tmux `#{pane_title}`)
  at idle, at a stub-forced approval dialog and after the answer: the
  decision lamp relies on a blocked tab painting only `[ ! ]`/`[ . ] Action
  Required | <thread> | <dir>` repaints (`titles.txt`, plus how often the
  screen text changed meanwhile).
  `headless.py <label> <bin> <port>` (no tmux: Windows) runs one `codex exec` turn with a
  `STUB:CALL exec_command` and a dumping hook on every event (`--dangerously-bypass-hook-trust`
  goes before `exec`), and writes `events.txt` (hook events with payload keys) and `rollout.txt`
  (record and payload types with keys); diff two labels. Run it with `-X utf8`; `-I` ignores
  `PYTHONUTF8`, so `tools_offered.py` needs `python -I -X utf8` on Windows too.
  `conpty_send.py <port> <codex.exe> <label> [fixed|plain] [reps]` (Windows): whether a prompt typed
  as the Chat types it is submitted unaltered (`session_mux::codex_console`, `shared/codexConsole.ts`).
  `launch_warnings.py <label> <bin> [key=value…]` launches the TUI once per `-c`
  override the app passes (offline, no model call) and prints the startup
  warnings each adds over a bare launch (0.179.0: `-c/--config is deprecated
  for model_reasoning_effort`, `web_search`, `approvals_reviewer`; the other keys
  stay quiet). Run it for the old and the new label.
  `default_reviewer.py <label> <bin> <port>` shows who reviews approvals on the
  built-in `openai` provider with no reviewer key, `user` and `auto_review` (the
  rollout's `turn_context` and the `/permissions` screen): a made-up API key, all
  proxies on a closed loopback `<port>`, so nothing is sent and the turn fails.

- **Copilot** (`copilot/`): `round.sh <label> <bin> <port>` runs every probe
  below for one binary into `probe-<label>.log` (five ports from `<port>`);
  run old and new one after the other, not at once (`remote_store.py`'s
  fixed tab id makes two runs see each other's processes), and diff the logs.
  `screens.sh <label> <bin> [port]` walks the folder
  trust question, idle, a stub-forced `create` approval at 110 and 60 columns
  and the Esc after it, then a 30-line `create` at 110x14 (`long`, and
  `longenter` after an Enter without scrolling), BYOK against
  `stub_openai.py`, for `frames.probe.ts`;
  it waits for each screen (up to 60 s), so a loaded machine only slows it.
  `chat_send.py <label> <bin> [port] [case…]` sends prompts with the Chat's and
  the phone's exact writes (one bracketed paste, Enter 200 ms later) — fresh,
  idle, two-line, long, while a shell call runs — and reads the stub's request
  and `user.message` for whether each arrived word for word.
  `hooks.py events|turn <label> <bin> [port]` registers `hookdump.py` on
  every hook event and walks a session pinned with `--session-id`: a prompt,
  an approval answered and one Esc'd, a failing tool, failed model calls
  (400, and 500 for the retries), an `ask_user` form, a subagent, a
  `copilot -p` from the shell tool, `/compact`, `/new`, `/exit`. `turn` also
  registers the app's hooks (the ignored test
  `writes_the_copilot_hooks_for_a_probe`) and checks the tab's turn record
  after each step and that the nested run moves neither record. It sets
  made-up tab variables, which the hooks write only into the scratch home.
  The session store is `scripts/copilot-events-probe.py` (`COPILOT_BIN=<bin>`).
  `remote_store.py <label> <bin> [port] [case…]` is what a Copilot tab leaves
  on a remote host for the desktop Chat (`remote_transcript/copilot.rs`): the
  session folder and its `inuse.<pid>.lock`, `open-sessions-state.json`, the
  log only growing through `/compact` and `/new`, a nested `copilot -p`'s
  marker, the store with `COPILOT_HOME` unset and with `XDG_*` set, and a
  second launch on the same `--session-id` (cases `pinned`, `unpinned`,
  `homeonly`, `nested`, `resume`).
  `rewind.py <label> <bin> [port] [120|60|42|compact…]` runs the Chat's own
  walk back to an earlier prompt (`mobile-web/src/terminal/rewind/copilot.ts`,
  bundled with rolldown) over `/rewind` and its `Conversation only`, sends the
  edited prompt and checks the log, the model's request and the agent's file.
  `stop.py <label> <bin> [port] [case…]` (cases `ctrlc`, `shells`, `esc1`)
  is what stops a turn: Ctrl+C on a running shell call, Ctrl+C on the footer
  that waits for background shells (1.0.123 prints no `ctrl+c interrupt` there,
  and Ctrl+C does nothing on either version), and one Esc on an approval.
  `pathaccess.sh <label> <bin> [port]` draws the `Allow path access` prompt
  (a shell call reading outside the folder, all tools allowed) for the frame
  replay; 1.0.123 adds the command and its description above the path.
  `ask.sh <label> <bin> [port]` draws an `ask_user` form with a short and a
  40-line question (110x40, Page Down, 110x14); 1.0.124 keeps the answers on screen.
  `scroll.sh <label> <bin> [port]` draws a 30-line `create` approval in a terminal
  that starts 110x14 (`VERIFY_ROWS=<n>`; `VERIFY_TOOL=bash` for a shell command),
  presses Enter at once, then Page Down and Enter on a second one: the clipped
  approval's hint (`pgdn/space to scroll`, or `to view before approving` over a
  shell command, which Enter does not answer yet) for the decision lamp.
  `assisted.sh <label> <bin> [port]` types `/model` (under BYOK it opens the settings
  pane, not the picker, which needs a signed-in account), switches the session to
  Assisted Permissions through `/permissions` and forces a compound shell call
  reading outside the folder: the `Allow path access` approval with its `Approval
  check` row and `No (Esc)`; the stub gives no judge verdict, so a judge's summary
  is not drawn. `help_topics.py <label> <bin> [topic…]` saves `help config`,
  `environment`, `permissions`, `providers`, `logging`, `monitoring`, `hooks` (no
  model) for `diff -ru` between two labels: the settings and variables the app
  leans on are documented only there, not in `--help`.
  Run a probe through its script: a bare `copilot` in your shell loads the
  user's cached update from `~/.cache/copilot/pkg`, whatever binary it was.
  Get a binary without installing it: `npm pack @github/copilot-linux-x64@<v>`,
  unpack, `package/copilot`.

- **Ollama** (`ollama/`): `fetch.py <version> <dir>` takes `ollama.exe` and the
  CPU libraries out of a Windows release zip by range requests (90 MB of 1.8 GB).
  `probe.py <version> <bin> <port> <models-dir> [api|launch|window|pi]` starts that
  build's own server on a scratch home and store, never the user's, and records what
  the app depends on: `api` every endpoint's status, JSON paths, capabilities and
  error strings; `launch` the argv, environment and files of `ollama launch <agent>`
  seen by fake agents; `window` the announced against the loaded context window;
  `pi` a turn of a real Pi, also past the local-models-only lane's route list. Run
  two versions at once on two ports with one store, then `diff` their files. CPU
  only: GPU discovery stays unchecked. Use the real `python.exe` on Windows.
- **Vibe** (`vibe/`): `turn_hooks.py <label> <bin> <port> [apierr]` gives
  a scratch `VIBE_HOME` a provider at `stub_openai.py` and a dumping hook of
  each of Vibe's hook types (seven; 3.1.3 adds `pre_llm` and `post_llm`, registered
  only for a binary that names 3.1.3 or later), with the hook's `VIBE*` environment, then
  plays a prompt, an approval accepted and one declined, `/clear`, a `vibe -p`
  from the bash tool and `/exit`. `apierr` points the provider at a closed
  port. The binary is the agent install's `.local/bin/vibe`.
  `resume.py <label> <bin> <port>` runs the app's own session hook (written
  by the ignored test `writes_the_vibe_hook_for_a_probe`, into a folder with
  a space in its name) with made-up tab keys: each tab's record, the unified
  store's `CURRENT`, `--resume <id>`, a nested `vibe -p`, `/clear`, the turn
  record, `VIBE_ACTIVE_MODEL`, the user-level `.vibe/AGENTS.md` and (3.2.3+)
  `--session-id <uuid>` (recorded, stored, resumable, refused when the ID exists).
  `local_config.py <label> <bin> <port>` runs a local-model tab's config (tools on, and `__no_tools__`)
  against the stub and prints the tools each request carries.
  `headless.py <label> <bin> <port>` is the tmux-free subset (runs on Windows, `vibe -p`
  against the stub): the local-model config and the tools a request offers, `VIBE_ACTIVE_MODEL`,
  `.vibe/AGENTS.md`, a dump hook of every type, `--session-id`/`--resume <id>`/the refusal and
  the store's `CURRENT`. It cannot show a TUI screen or run the app's `sh` session hook.
  `approval.py <label> <bin> <port>` forces two `bash` calls on the stub (one with
  only a `command`, one that also names a `description`, which 3.2.7 shows above the
  command), plus a git command that reads a secrets file (3.2.9: only "Allow once / Deny"),
  and saves each open approval dialog as a frame for `frames.probe.ts`.
  `sign_in.py <label> <bin> <port>` draws the browser sign-in waiting screen of `vibe --setup`
  against a stub, presses `c` and prints what reached the clipboard (the phone's sign-in path).
  `notices.py <label> <bin> <port>` saves the screen a refused model call leaves
  (402, 429). `update_dialog.py <label> <bin> <port>` checks that
  `VIBE_ENABLE_UPDATE_CHECKS=false` still keeps a home that knows a newer release
  off the "new release" dialog. `shared.py <label> <bin> <port>` runs two tabs at
  once with the experimental shared app server asked for: each hook must see its
  own tab's variable and nothing may be left after the windows close.
  `mcp.py <label> <bin> <port>` launches with the root MCP lane's
  `VIBE_MCP_SERVERS`/`VIBE_ENABLED_TOOLS` and checks the lane's tool is found
  and that forced shell and file calls do nothing.

- **Muse** (`muse/`): `resume.py <label> <bin>` writes the app's session
  hook (through the ignored test `writes_the_hook_for_a_probe`) into a scratch
  home and plays two tabs of one folder: each must record its own session and
  come back in it on `resume <id>`; a `muse exec` from a tab's `!` escape,
  another CLI's tab and a launch with no prompt must record nothing, and a
  `/clear` moves the record at its first prompt; it also checks the turn
  record and that the project tab's session log holds the send hint. It sets
  made-up tab keys, which the hook writes only into that home. `turns.py
  events <label> <bin>` registers a dumping hook on every event the binary
  names and prints, per step, which fired with which fields: a turn, a `!`
  shell escape, a `muse exec` from it, `/compact`, `/clear`, `/exit`, a
  `resume` with an Esc, Ctrl+C and a `!` under `--approval-mode untrusted`.
  `remote.py <label> <bin>` runs two tabs of one folder and prints what the
  remote-host Chat can read over SFTP (`/proc`, never a command): the
  processes carrying each tab's launch id, the `session.jsonl` they hold
  open (and across `/clear` and `resume <id>`), the log's `route_facts` pid,
  and the log's growth while a turn writes.
  `rewind.py <label> <bin> [case…]` runs the app's own way back to an earlier
  prompt (`rewind_walk.mjs`) on `/rewind`, case by case (about ten minutes), and
  checks the box, the branch's session log and that a written file stays;
  `resume.py` also checks that the branch becomes the tab's session.
  `welcome.py <label> <bin> [older-bin]` sends one pasted prompt into a new
  home (bare, with the app's hook file, with `tui.welcome_shown` set, as an
  argument, and after an older release) and says whether 1.5.5's first-run panel
  was up and took it; the other probes set that key so the panel stays away.
  `turns.py shared` checks one command on all the app's events. The busy row and a
  queued input come from `tui.py muse <label> busy --home <a trusted home> --step
  'enter:slow turn' --step cap:busy --step 'enter:queued' --step cap:queued … -- <bin>
  --provider echo --echo-delay-ms 6000` (the trust question needs `key:Enter` first in
  a fresh home); `frames.sh <label> <bin>` takes all of those screens plus the `/`
  menu, `/model`, `/settings`, `/help`, `/permissions`, a `!` escape and 60/42
  columns in one go (`ui/`, `busy/`) for the frame replay. Fetch a binary from the public
  channel manifest (checklist §1.5, Meta Muse Code). Run the binary, not the
  launcher, and drive other checks with `tui.py … -- <bin> --provider echo`,
  which answers offline. Don't use its `meta` provider from a probe: with
  `--base-url` at the stub, one turn was still answered by something that
  wasn't the stub.
- **Cursor** (`cursor/`): all but `rewind.py` and `stub_round.py` use the real login and
  small billed turns (budget them). `drive.py <label> <bin> <name> <folder>
  [--step …] [-- args]` drives the TUI against the real `$HOME` in a scratch
  project folder (git-init it, give it a project-level `.cursor/hooks.json`
  running `hookdump.py`); the chats land in `~/.cursor/chats/<md5 of the
  folder>/`, which no real tab reads. Never copy `~/.config/cursor/auth.json`.
  `hooks.py <label> <bin> [--free]` (`--free`: no prompt, free: the `sessionStart` payload and that
  `--resume`/`--continue` fire none) writes the app's `beforeSubmitPrompt` hook (ignored
  test `writes_the_cursor_hook_for_a_probe`) into such a folder and plays two tabs
  with made-up keys (two prompts): each must record the chat of its own prompt,
  a launch with no prompt, `--resume` and `--continue` record nothing, and
  `--resume <id>` shows the tab's own prompt. The app's own store reader runs
  over a real store with `CURSOR_PROBE_HOME=<home> CURSOR_PROBE_DIR=<folder>
  cargo test -p tabtivity --lib reads_a_real_cursor_store -- --ignored
  --nocapture`. `-p` ends every turn with a retry loop in 2026.11.22 (exit 1),
  so use the TUI for turns. Get a build without installing it: the agent
  install's `.local/share/cursor-agent/versions/<build>/cursor-agent`.
  `tui_round.py <label> <bin> [--paid]` captures every TUI screen the Chat
  reads (sign-in, trust page, idle box and drafts, the `/` menu, the Shift+Tab
  modes, `/model`, the resume list and, with `--paid`, the approvals, busy
  row, follow-ups box, Ctrl+C and the Chat's two-line send) in a scratch home
  on the real login (only `XDG_CONFIG_HOME` points at it, nothing is copied,
  `~/.cursor` is never read); `tui_screens.py` runs one scripted launch. `reset.py <label> <bin>` (free) checks
  which key writes clear the input box.
  `rewind.py <label> <bin> [--only CASE]` needs no login: a loopback stub of
  Cursor's agent service answers the turns, and the app's own `/rewind` walk
  (`mobile-web/src/terminal/rewind/cursor.ts`) is played on the CLI, then the
  files, the next request and the store are checked. `<bin>` is
  `cursor-agent-sea`.
  `stub_round.py <label> <bin> [--only CASE]` needs no login either: on the same
  stub it captures the turn screens (approvals, busy row, follow-ups) and checks
  the hooks, resume, `/clear` and the app's own record script. `CURSOR_STUB_PORT`
  keeps both in a port range. Store messages are the stub's own, so a tool
  result's shape still needs a real account.

## Traps

- Never run a probe in an app tab or against the user's HOME config. The
  Claude probes are the one exception: they use the real login, read-only.
- Never `pkill -f` a pattern that appears in your own command line, because
  it kills the shell running it. Each probe closes its own tmux server.
- Pick a fresh port per concurrent run. Ports stay bound until the stub exits.
- Release assets from GitHub download slowly from here. npm tarballs are
  faster, but npm can ship a different layout (Codex's npm package lacks
  `codex-exec-server`).
