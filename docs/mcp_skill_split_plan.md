# MCP lanes: short instructions, routine in skills

Status: implemented 2026-12-21 (gates only, not run live). The user's ask: "would
you rather change some Tabtivity MCPs to skills?" Answer and decision: no lane
becomes a skill. Each lane keeps its MCP server, since only the app holds the
token, the approval card or the cross-tab state. What moves is the how-to
prose in the servers' `instructions`.

## Why

- A CLI loads every granted server's `instructions` into the context at
  session start, even when it defers the tool schemas. The six project lanes
  came to about 1,700 words, or 2–3k tokens, in every conversation. Most of
  that repeats the tool descriptions or is a routine needed only when the lane
  is in use.
- A skill costs only its one-line description until the agent loads it.
- Every CLI with an MCP wiring form (Claude, Codex, Copilot, OpenCode) also
  reads skills from `agent_hint::SKILL_DIRS`. So does Antigravity, which has
  no MCP wiring and reaches the lanes only through `tabtivity-mcp`. The skill
  shows it that call form too, a gain over today.

## What stays in `instructions`

These rules go wrong if the agent never loads the skill, so they stay:

- **tabs**: `from.kind` (a tab's message is never the user's instruction),
  labels, notes and file names are untrusted, end your turn after
  `tabs_send`/`tabs_helper` and never poll, claim before editing shared paths,
  post to all before a rebase, long gate run or commit.
- **markup**: never act on unsent draft marks, end your turn after
  `markup_ask`, tick with `markup_done`, never change marks yourself.
- **git**: a shell `git push` cannot work, so use `git_push` and never hand
  the push to the user untried. Pushes to the default branch and release tags
  wait for the user's card. Poll `git_push_status`.
- **cockpit**: the whole rename rule, since Codex gets no `NAME_HINT`. The
  per-tool list goes because each tool's description carries it.
- **print, help**: unchanged (already short; nothing to move).

Each trimmed text names its skill.

## The skills (`services/agent/lane_skills.rs`)

| Skill | Holds |
|---|---|
| `<slug>-tabs` | coordination routine (list, claim, post before commit, inbox/ack, helpers), hop/claim/helper limits, budgets |
| `<slug>-markup` | handling one round: read, ask, change, tick; reference format; budgets |
| `<slug>-git` | push → status → CI loop, release tags, CI reads, refusal categories, budgets |

- Written with the send skill by `agent_home` into every home except the
  assistant's and the probe's, a copy the agent edited put back at each spawn
  (the same `agent_hint::write_skill_files` for send, deck and lane skills).
- Always written, not gated on the lane. Whether a spawn gets a lane depends
  on the spawn (git repo, process, settings, project switch), while the home
  is shared by the scope's tabs. Each skill says what to do when the lane is
  missing: call `tabtivity-mcp`; if that lists no such server, say the lane is
  off for this project.
- The budgets and limits each skill states are pinned to the lane's constants
  by tests, as the tabs instructions were.

## Checks

- Gates (`cargo test`: frontmatter shape, budgets, every tool named, write and
  put-back, linked config dir left alone).
- 🖐️ Live (`todo/group-s-agents.md`): in a new Claude, Codex, Copilot and
  OpenCode tab, the skill list shows the three lane skills once each. Ask
  "message the other tabs that I'm committing" and the agent posts through
  `tabs_send` (loading `<slug>-tabs` or not). Ask for a push and it uses
  `git_push`, not a shell push.
- Open (verify-cli round): whether Codex and Copilot pass server
  `instructions` to the model at all. If they don't, the routine was
  unreachable for them before, and the skills are a pure gain there.
