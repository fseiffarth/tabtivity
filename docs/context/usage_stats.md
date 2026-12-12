# Usage stats

**Usage stats are local-only** (`usage_stats.json`, `schema::usage_stats`): a
rolling hour+day counter store behind the daily recap (which agents/models you
used, prompts asked, shell commands, file churn, tabs). It clones
`schema::net_usage`'s bucket+prune shape but its payload is an **open
string-keyed counter map**, so adding a statistic costs one const in `metric`
(mirrored in `src/lib/usageMetrics.ts`) and one render line — no migration.
Deliberately NOT counted into it: **time** (`time_summary.json`), **network
bytes** (`net_usage.json`) and **git** (re-derived from `git log` on demand) —
the recap reads those at their source so they can never drift. Tab opens are
counted in the frontend's `addTab`, *not* at `pty_spawn`, because the backend
spawn fires again for every resumable agent tab respawned on relaunch. File
churn comes from a recursive `notify` watcher on the **active** project
(`services::usage_stats`); it cannot see an SFTP tree, so a remote project is
counted only via its local mirror. The recap (`components/stats/`) opens on the
first launch of each day (`daily_stats_recap`, default on) and from Settings.
The launch recap covers the last day with tracked time, not a fixed
"yesterday" (after a weekend that is Friday), and opens with a typed
welcome-back line plus Continue / Switch buttons for that day's top project and
two recent others (`lib/welcomeBack`). With no time tracked before today (a
fresh install, where the intro wizard has the screen) it does not open.

Autocomplete records `autocomplete.accept.<mode>.<model>` or
`autocomplete.dismiss.<mode>.<model>` once per offered candidate. Accepting a
word/line or typing its matching prefix counts as acceptance; later handling of
its remainder does not count again. The recap groups outcomes by mode/model.
These are local counters only: no document text, paths or reference contents.

**Agent tokens are derived, not counted** (`services::token_stats`,
`usage_token_stats`, plan in `docs/done/token_stats_plan.md`, caching follow-ups in
`docs/done/cli_caching_plan.md`). Claude, Codex, OpenCode, Gemini CLI and Copilot
CLI already write per-message usage into each agent home, so the recap's Tokens section reads
those records (fresh in, cache write, cache read, output; a Codex SQLite
`total` with no split when a thread has no rollout) as
`tokens.<kind>.<cli>.<model>` counters — the model is everything after the
third `.` — and shows cache read ÷ all input as the cache-hit share. OpenCode
has no transcript file: its finished assistant rows in `opencode.db` (V2
`session_message`, V1 `message`) are read through `agent_sqlite` with a
`(time_created, id)` mark per table, rows younger than a minute left for the
next scan (two writers can commit out of stamp order), and still-streaming
messages re-read by id until they finish; reasoning counts as output. Copilot
CLI logs each model call once in `.copilot/session-store.db`
`assistant_usage_events` (an `AUTOINCREMENT` id is the cursor; its
`input_tokens` include the cache read and write, taken back out). Gemini CLI
re-appends a whole message record whenever it changes, anywhere later in the
session file, so a changed `.gemini/tmp/*/chats` file is folded whole — each
message id once, its last tokens — and replaces what it counted before;
`input` includes `cached` (taken out), tool-use prompt tokens are fresh,
thoughts are output, and a legacy `.json` with a `.jsonl` beside it (migrated
on resume) is dropped, not retired. Beside the split (never added to it)
Claude also files details: cache writes by lifetime (`tokens.cache_w5m` /
`cache_w1h`, from `usage.cache_creation`) and the subagents' part of each
split kind (`tokens.sub_*`, from transcripts under `subagents/`); the recap
shows them as a line under the row. A Claude cursor from before the details
(`detail` false) is re-read from the start once, so a period's shares are not
diluted by older undetailed counts; `retired` history keeps no details. The one stored state is a **rebuildable scan cache**,
`<state_dir>/token_stats.json`: a cursor per source file plus what that file
contributed, version-gated (another version is discarded and rebuilt). Claude
deletes old transcripts, so a vanished file's contribution moves to `retired`
instead of being dropped; a shrunk or replaced file is re-read after its old
share is taken back out. Seeded pre-Eldrun history is not counted once per
home: records older than the home's seed marker are skipped, and the cache
keeps the earliest marker time it saw per home, so a re-stamped marker can't
let old history in later. Homes are agent-writable, so reads go through
`home_io` (no symlinks), long lines are skipped unbuffered, counts and
timestamps are bounded, and each scan has a byte/file budget — past it the
command answers `partial` and the frontend asks again a few times (capped),
never polling. CLIs Tabtivity cannot read show as "not reported", never `0`; no
cost figures.

**The CLI overview** (`services::cli_overview`, `docs/done/cli_overview_plan.md`)
is read, never counted or stored: per CLI its plan (off Tabtivity's login
store copies — only the plan fields leave the module, never a token), Claude's
windows from the `agent_usage` panel, Antigravity's from `agy usage --json`
(`agent_usage::antigravity_panel`, read only with a stored login and `agy` 1.5.29
or later, turned into the same panel text; its signed-in JSON was seen
from a stub only, so the walk looks for bucket-shaped objects; auto-continue
never arms off it, since it lists every bucket's reset and not the tab's) and Codex's from the newest rollout that
carries `rate_limits`, "as of" that file's mtime. The desktop shows it as the
side panel's CLIs view; the phone asks the window over the bridge
(`CliOverview`) and, with no window, gets the file-only rows (no Claude
panel — reading it runs the CLI, which needs the window, as for
`AgentStatus`). Phone rows never carry the account.
