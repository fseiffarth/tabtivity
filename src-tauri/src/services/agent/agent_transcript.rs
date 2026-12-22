//! The stored conversation behind an agent tab, read for the phone's Focus
//! view.
//!
//! Focus reads a session off the terminal screen: the rows tmux keeps, at
//! the desktop window's width, bounded by the pane's scrollback and cut short
//! by every full-screen redraw. The agent keeps a better record of the same
//! conversation — Claude's `~/.claude/projects/<cwd>/<id>.jsonl`, Codex's
//! rollout — in which every prompt and every answer is one record with a
//! timestamp, from the first turn on. This module turns that file into the
//! entries the phone lays out as a chat, resolved the same way the model tag
//! and the last-prompt line are ([`agent_session::read_agent_transcript`]):
//! the tab's own session, the live id (after a `/clear`) first — and, unlike
//! those, never the launch id's file once a live id is recorded, since after
//! a `/clear` that is the conversation the reader just cleared.
//!
//! What is read is deliberately narrow: the prompts the user submitted and
//! the text the agent answered with — and, the one tool call kept, a question
//! the agent put to the user with the answer it got. Other tool calls and their results, thinking
//! blocks, attachments, the reminders the CLI attaches to a prompt and the
//! notes it leaves for itself are not the conversation and are stepped over —
//! on a phone the answer is what is wanted, not the edit-by-edit status the
//! terminal shows beside it — except in the chats' own read
//! ([`agent_session_transcript_with`]), which adds each tool call as a `step`
//! and written-out reasoning as `thinking` ([`steps`]). Everything is bounded: a tail of the file, a cap
//! on the number of entries, a cap on the text of each. The file is written
//! by the agent and read onto a phone.
//!
//! A subagent the agent spawned is one `agent` entry in its place — what it
//! was sent to do and what kind of agent it is — carrying an opaque handle
//! ([`subagent_token`]) that reads *that* subagent's own conversation the same
//! way. Each CLI keeps them apart and says whose they are: Claude writes
//! `<session>/subagents/agent-<id>.jsonl` beside a `.meta.json` naming the tool
//! call that spawned it, Codex records a spawn edge per child thread in its
//! state store, OpenCode a `parent_id` per child session. A handle is only
//! ever resolved among the subagents of the tab's own session.
//!
//! A Claude `Workflow` call is one such `agent` entry too (`workflow`): its
//! handle opens a synthesized conversation of the run — one `agent` entry per
//! agent the run's `journal.jsonl` started, its phase as the kind — whose
//! agents open as subagents, their files in
//! `<session>/subagents/workflows/<run id>/`.
//!
//! A read answers with a `version` fingerprint of the file; a caller that
//! passes the one it last saw gets `unchanged` back without a parse, which is
//! what lets the phone poll while the agent is answering.

use serde::{Deserialize, Serialize};
use app_core::sync::LockExt;
use serde_json::Value;
use std::path::{Path, PathBuf};

use crate::services::agent_session::{self, TranscriptKind};

/// How much of a transcript's tail is read. A Claude session with a day of
/// tool results behind it runs to tens of megabytes, most of it tool output
/// this never shows; the tail holds the conversation a phone reader is
/// actually catching up on, and what fell before it is announced as
/// `truncated` rather than silently missing.
const TAIL_BYTES: u64 = 6 * 1024 * 1024;
/// The entries one `TAIL_BYTES` of tail is read for: a caller asking for
/// more (the Reader's "Show earlier turns") gets a longer tail, or a session
/// whose tail holds fewer entries than the first ask would answer the same
/// read again however far back it asks.
const TAIL_STEP_ENTRIES: usize = 60;
/// The longest tail any read takes.
const MAX_TAIL_BYTES: u64 = 64 * 1024 * 1024;
/// Entries answered when the caller names no limit.
pub const DEFAULT_LIMIT: usize = 120;
/// The most entries one answer carries, whatever the caller asks for.
pub const MAX_LIMIT: usize = 1000;

/// The CLIs whose conversation is offered as a chat (the desktop Reader, the
/// phone's Chat view): the ones verified against their CLI (user,
/// 2026-11-25; Cursor, `cursor-agent`, with 2026.11.22). Every other agent —
/// Gemini among them, though its store is read for other uses — gets Terminal
/// only. Mistral (`vibe`) is on the list but has no transcript reader yet, so
/// its chat still answers `unsupported`.
/// The desktop's copy: `CHAT_AGENTS` in `src/lib/agents/agentReader.ts`.
pub const CHAT_AGENTS: &[&str] = &["claude", "codex", "opencode", "copilot", "muse", "vibe", "agy", "cursor-agent"];

/// Whether `cmd`'s conversation may be shown as a chat ([`CHAT_AGENTS`]).
pub fn chat_offered(cmd: &str) -> bool {
    CHAT_AGENTS.contains(&cmd)
}
/// Longest text of one prompt. The full prompt is the user's own words, so
/// the bound is generous; a pasted log is cut and marked.
const MAX_PROMPT_CHARS: usize = 6_000;
/// Longest text of one answer record (its text blocks joined).
const MAX_ANSWER_CHARS: usize = 12_000;
/// Longest task line on a subagent's entry: what it was sent to do, as a
/// title — the whole task is the first prompt of its own conversation.
const MAX_AGENT_CHARS: usize = 200;
/// Longest subagent kind (`Explore`, a Codex role, an OpenCode agent).
const MAX_ROLE_CHARS: usize = 48;
/// Longest command line of a running shell; a heredoc script is cut.
const MAX_SHELL_CHARS: usize = 8_000;
/// Longest description of a running shell.
const MAX_SHELL_DESCRIPTION_CHARS: usize = 200;
/// Longest question, option label or note of a question the agent asked.
const MAX_QUESTION_CHARS: usize = 2_000;
/// Most lines and characters of one option's preview (the sample a question
/// shows beside a row, often a bit of code or a layout sketch): kept with its
/// line breaks, so it is cut here and not by [`bounded_line`].
const MAX_PREVIEW_LINES: usize = 40;
const MAX_PREVIEW_CHARS: usize = 2_000;
/// Longest name of a tool call the agent waits on; a longer one is no tool's.
const MAX_TOOL_NAME_CHARS: usize = 120;
/// Longest subject (file path, URL) of such a call, cut at one line.
pub(crate) const MAX_TOOL_SUBJECT_CHARS: usize = 500;
/// The most waiting calls one read lists, the newest.
pub(crate) const MAX_WAITING_TOOLS: usize = 16;
/// How many unanswered tool calls / asks the walk keeps at once (a bound on
/// the per-record rescans, not on what is shown).
const MAX_WALK_TOOLS: usize = 64;
/// The most shell calls one read lists in [`AgentTranscript::shells_run`]
/// (the newest), and the most characters their command lines carry together.
pub(crate) const MAX_SHELLS_RUN: usize = 200;
const MAX_SHELLS_RUN_CHARS: usize = 200_000;
const MAX_WALK_ASKS: usize = 8;
/// What one ask may hold: Claude's own tool takes 1-4 questions of 2-4 rows,
/// so these are far past use; the file is the agent's, and an ask is sent
/// again on every poll.
const MAX_ASK_QUESTIONS: usize = 8;
const MAX_ASK_OPTIONS: usize = 12;
/// All the text one ask may hold, in characters.
const MAX_ASK_CHARS: usize = 64_000;
/// How deep a subagent's own subagents are followed.
pub(crate) const MAX_SUBAGENT_DEPTH: usize = 8;

/// One turn of the conversation as the phone shows it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TranscriptEntry {
    /// `prompt` (the user's), `answer` (the agent's text), `agent` (a
    /// subagent it spawned; `text` is what it was sent to do),
    /// `interrupted` (the user cut the turn off; `text` is the CLI's own words)
    /// `thinking` (the model's reasoning, only in a read that asks for it:
    /// the chats', [`local_opencode_transcript`] and
    /// [`agent_session_transcript_with`]) or `step` (one tool call of such a
    /// read: `role` the tool in OpenCode's vocabulary, `text` what it worked
    /// on, `running`/`error` its state).
    pub kind: String,
    pub text: String,
    /// The record's own timestamp, as written (RFC 3339), when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// The text was cut at its bound; the entry shows what fit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    /// On an `agent` entry: the handle that reads this subagent's own
    /// conversation ([`subagent_token`]). Absent while its CLI has not yet
    /// recorded where that conversation lives.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent: Option<String>,
    /// On an `agent` entry: the kind of subagent, as its CLI names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// On an `answer` entry: the plan the agent put up for approval (Claude's
    /// `ExitPlanMode`), which the phone sets apart from its ordinary answers.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plan: bool,
    /// On an `answer` entry: the agent's turn ended with it (Claude, Codex).
    /// A session can start its next turn without a prompt (a background job
    /// reported back), and the chats must not fold this answer into that work.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ended: bool,
    /// On an `agent` entry: the subagent has not reported back yet — the call
    /// that spawned it has no result in the transcript, or (one sent to the
    /// background) no task notification has ended it (Claude's).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub running: bool,
    /// On an `agent` entry: the subagent has reported back — its spawn call
    /// has a result, or its task notification came (Claude's). Neither this
    /// nor `running` on a CLI whose record does not say, so a missing mark is
    /// "unknown", never "done".
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub finished: bool,
    /// On a `step` entry: the tool call ended in an error.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub error: bool,
    /// On an `agent` entry: it runs in the background (Claude's async
    /// `Agent` launch), so it can be at work while the session's turn is over.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub background: bool,
    /// On an `agent` entry: a Claude `Workflow` run, not one subagent. Its
    /// handle reads the run's agents as entries of their own; nothing can be
    /// typed to it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub workflow: bool,
    /// On an `agent` entry: a helper subagent the tab asked for through
    /// `tabs_helper` (`services::tab_helpers`): a real session on another CLI or
    /// model that the app adds to the parent's reading, not one its own CLI
    /// spawned. Its handle reads that helper's own conversation through its own
    /// CLI's reader; nothing of the parent CLI's footer applies to it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub helper: bool,
    /// On a `helper` entry: its turn waits on the user's decision (its CLI's
    /// own hook said `decision`, `agent_turn`), so the row says so. Absent
    /// when the helper is not live or its CLI reports no turn state: a missing
    /// reading is never "fine" and never "waiting".
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub decision: bool,
    /// On an `answer` entry: the questions the agent asked the user (Claude's
    /// `AskUserQuestion`), each with the answer it got. Claude's entry is
    /// written where the call has its result; a call still waiting is the
    /// last entry of the read, marked [`blocking`](Self::blocking), and the
    /// live card shows it, not the chat. `text` is the same exchange as plain
    /// text.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub questions: Vec<AskedQuestion>,
    /// On an `answer` entry with `questions`: still waiting for the user's
    /// reply. Only Codex's async question (`request_user_input_async`) is
    /// written before it is answered: the agent works on, the question waits
    /// in Codex's queue (shift+← opens it) and nowhere on its screen, so the
    /// chat is where it shows. Dropped, by Codex too, when the turn ends.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub asking: bool,
    /// On an `answer` entry with `questions`: the agent is blocked on this
    /// question *on its own screen* (Claude's `AskUserQuestion` call that has
    /// no result yet). The live card shows it, so the chat leaves it out; the
    /// entry loses the mark once the call has its result and is then the
    /// ordinary answered (or declined) card. Not [`asking`](Self::asking):
    /// that is Codex's queue, answered by another route.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub blocking: bool,
    /// On an `agent` entry: the folder the subagent works in — the worktree
    /// Claude made for it (`isolation: "worktree"`, named in its `.meta.json`),
    /// else the session's own folder when it was spawned. A path, so the
    /// phone's API turns it into a worktree name and drops it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// On a slash-command `prompt`: what the command left set, as the CLI's
    /// own confirmation names it — Claude's `/model` picker answered with
    /// `Fable 5.2`, `/effort` with `high`. The command is typed bare and the
    /// choice is made in a picker, so without it the chat's divider could not
    /// say what was chosen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setting: Option<String>,
    /// On the final `answer` of a Claude turn that ran on another model than
    /// the turn before it (a `/model` switch, a fallback): its API id. Absent
    /// on every other entry, and where a `/model` divider already says the
    /// switch ([`mark_model_changes`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// On a `step` entry: what the call came to, where its store says
    /// (`opencode_store::step_facts`, [`steps`]). Its command line and detail are raw:
    /// the phone's API masks them (`mobile_control::host::mask_steps`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<StepFacts>,
}

/// What one tool call came to (a `step` entry's [`step`](TranscriptEntry::step)):
/// every field only where the CLI's record says it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct StepFacts {
    /// How long it ran, in milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms: Option<u64>,
    /// The lines an edit or write added and removed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<u64>,
    /// An edit or write that made a new file, where the CLI's record says so
    /// (Claude's `create`, Codex's `add`, Gemini's `isNewFile`): the chat
    /// overview lists the file under Created, not Changed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub created: bool,
    /// How many hits a search found (matches, or files a glob listed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matches: Option<u64>,
    /// A shell call's exit code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit: Option<i64>,
    /// A to-do update: how many of how many are done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    /// A shell call's command line, one line, cut.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// A few lines of what it gave back: a shell's output tail, a search's
    /// first hits, or the error it ended in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// On the first step a read kept of a long run: how many earlier calls of
    /// that run it left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped: Option<u64>,
    /// On a step whose `detail` is not all of what the call gave back (cut
    /// to its lines, or left out by a read's detail budget): the CLI's call
    /// id, which the desktop Chat's "Show full output" reads the whole
    /// output of (`agent_tab_step_output`, [`steps::step_output`]). The
    /// phone's API drops it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full: Option<String>,
    /// A message to another tab (`tabs_send`): where it went, `all` for the
    /// board, else the tab's label as the reply named it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    /// The call id of a step with output, kept until [`steps::bound_steps`]
    /// knows whether its detail stays; never sent.
    #[serde(skip)]
    pub call: Option<String>,
}

impl StepFacts {
    /// Nothing to show: the unsent call id alone does not count.
    pub fn is_empty(&self) -> bool {
        *self == StepFacts { call: self.call.clone(), ..StepFacts::default() }
    }
}

/// One question the agent asked, as answered.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AskedQuestion {
    /// The short label the dialog's tab row shows for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub question: String,
    /// Several rows may be ticked (Claude's `multiSelect`).
    #[serde(rename = "multiSelect", default, skip_serializing_if = "std::ops::Not::not")]
    pub multi_select: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<AskedOption>,
    /// What the user answered — a row's label, several joined by `, ` on a
    /// multi-select, or their own words. Absent when the question was turned
    /// down rather than answered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
}

/// One row a question offered, and whether the answer took it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AskedOption {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The sample the dialog shows beside the row, with its line breaks
    /// (bounded by [`MAX_PREVIEW_LINES`] and [`MAX_PREVIEW_CHARS`]).
    /// Preformatted text, never markdown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chosen: bool,
}

/// What a tab's stored session answers with. Always a value, never an error:
/// an agent that keeps no transcript Tabtivity reads comes back `available:
/// false` with the reason, and the phone shows the screen instead.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentTranscript {
    pub available: bool,
    /// Why not, when `available` is false: `unsupported` (an agent whose
    /// transcript is not read), `no_session` (the tab has no session id yet),
    /// `no_transcript` (nothing on disk for it), `no_subagent` (the handle
    /// names no subagent of this session), `read_failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Fingerprint of the file the entries came from — pass it back to be
    /// answered `unchanged` while the file has not moved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The file is as the caller last saw it; `entries` is empty and stale
    /// content should be kept.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unchanged: bool,
    #[serde(default)]
    pub entries: Vec<TranscriptEntry>,
    /// Earlier turns exist that this answer does not carry — beyond the tail
    /// read, or beyond the entry limit. A larger `limit` reaches the latter.
    #[serde(default)]
    pub truncated: bool,
    /// How many of the session's subagents only the turns `truncated` leaves
    /// out spawned — the Subagents index counts them with the ones it lists.
    /// A long session that never spawned one is `truncated` with zero.
    #[serde(default, rename = "agentsEarlier", skip_serializing_if = "is_zero")]
    pub agents_earlier: u32,
    /// The prompt the oldest entry answers, when the entry limit left it out:
    /// a turn longer than the limit opens on its answers, and the Reader pins
    /// the prompt they belong to above them.
    #[serde(default, rename = "cutPrompt", skip_serializing_if = "Option::is_none")]
    pub cut_prompt: Option<Box<TranscriptEntry>>,
    /// How many of the session's subagents are at work right now (`running`
    /// entries, the cut-off ones included) — the count the phone's tab cards
    /// show. Zero on a CLI whose record does not say.
    #[serde(default, rename = "runningAgents", skip_serializing_if = "is_zero")]
    pub running_agents: u32,
    /// The session's own usage figures, where its transcript records them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TranscriptUsage>,
    /// What a Claude conversation's context holds now: the tokens of the
    /// newest main-conversation answer, unless a compaction came after it
    /// (that answer's figure is the context from before). Never sent: the
    /// read of a tab's own conversation pairs it with the window the hook
    /// recorded into `usage.context_left` (`claude_transcript`).
    #[serde(skip)]
    pub context_used: Option<u64>,
    /// The model the newest record that names one ran on, as its API id
    /// (`claude-opus-4-1-20250805`, `gpt-5-codex`) — a subagent's own, read
    /// off its own conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The reasoning effort the newest record that names one ran with
    /// (`high`, `xhigh`, …): Claude's assistant records and its `/effort`
    /// confirmation, Codex's turn context. Claude prints it on screen only
    /// while it thinks, so the Reader's facts row reads it here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The tokens the newest request that records its usage carried — the
    /// context it sent plus what came back, the figure Claude Code's own row
    /// for a subagent counts (Codex's `last_token_usage`). The phone's
    /// working row in a subagent's conversation shows it; a session's own
    /// row reads its spinner instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
    /// The shell commands the agent is running right now — Claude's `Bash`
    /// calls since the last prompt that have no result in the transcript
    /// yet. Desktop Reader only: the phone's API strips it, since a command
    /// line is not something that crosses to the browser.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shells: Vec<RunningShell>,
    /// The other tool calls the agent waits on — every `tool_use` since the
    /// last prompt that has no result yet and is no `Bash` call (those are
    /// `shells`) nor an `AskUserQuestion` (a `blocking` entry), oldest first.
    /// A running approved call has no result either, so a reader uses the
    /// list as a permission dialog's subject only while the tab's lamp says
    /// the agent asks. Desktop Reader only as it stands: the phone's API
    /// masks every subject (`mobile_control`).
    #[serde(default, rename = "waitingTools", skip_serializing_if = "Vec::is_empty")]
    pub waiting_tools: Vec<WaitingTool>,
    /// Every shell call the read covers, running or done, oldest first — the
    /// newest [`MAX_SHELLS_RUN`], within [`MAX_SHELLS_RUN_CHARS`] together.
    /// The desktop Reader's Data tab lists them, the phone's chat its
    /// Commands list: the phone's API masks each like `shells`
    /// (`mobile_control::shell_mask`) and keeps a tighter bound.
    #[serde(default, rename = "shellsRun", skip_serializing_if = "Vec::is_empty")]
    pub shells_run: Vec<RunningShell>,
    /// The newest `/context` card Claude printed (its `local_command` stdout,
    /// colour codes stripped). The fullscreen renderer draws it in the
    /// alternate screen, which keeps no scrollback, so the Reader's Context
    /// panel could not read its heading off the pane. Desktop Reader only:
    /// it lists memory files by path, so the phone's API strips it.
    #[serde(default, rename = "contextCard", skip_serializing_if = "Option::is_none")]
    pub context_card: Option<String>,
    /// The folder the newest record says the agent works in — Claude's `cwd`,
    /// which follows a worktree it entered and its shell's `cd`; Codex's turn
    /// context. A path, so the phone's API turns it into a worktree name and
    /// drops it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// The folder of each subagent at work right now ([`TranscriptEntry::cwd`]
    /// of the `running` entries, the cut-off ones included) — what the
    /// phone's tab cards name their worktrees by. Paths, as `cwd`.
    #[serde(default, rename = "runningCwds", skip_serializing_if = "Vec::is_empty")]
    pub running_cwds: Vec<String>,
    /// The read named a watch id and that watch is armed on what it read
    /// (`services::transcript_watch`): a change will be announced, so the
    /// desktop Reader needs only a slow backstop read. Never set for the phone.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub watched: bool,
}

/// A shell command the agent started and is waiting on.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RunningShell {
    /// The command line as the agent wrote it, cut at its bound.
    pub command: String,
    /// The agent's own few words on what it does, when it gave them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// When the call was written (RFC 3339).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// The command was cut at its bound.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    /// Sent to the background (`run_in_background`, or moved there at its
    /// timeout): the agent no longer waits on it, and it can outlive the turn.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub background: bool,
}

/// A tool call the agent waits on: which tool, and what it acts on.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct WaitingTool {
    /// The tool's name as Claude calls it (`Edit`, `WebFetch`, `mcp__…`).
    pub name: String,
    /// What it acts on, for the few tools that name one ([`subject_kind`]):
    /// a file path or a URL, cut at its bound. Empty for any other tool.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub subject: String,
    /// When the call was written (RFC 3339).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

/// What a [`WaitingTool::subject`] is, so that whoever shows it to the phone
/// masks it the way that kind needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SubjectKind {
    Path,
    Url,
}

/// The kind of subject `tool` carries: the file tools a path, `WebFetch` a
/// URL; any other tool none.
pub(crate) fn subject_kind(tool: &str) -> Option<SubjectKind> {
    match tool {
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => Some(SubjectKind::Path),
        "WebFetch" => Some(SubjectKind::Url),
        _ => None,
    }
}

/// `name` could be a tool's name: letters, digits and `_ - . :` only, and not
/// long. The phone's API lists no other (a transcript read off a remote host
/// is not this machine's own).
pub(crate) fn tool_name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= MAX_TOOL_NAME_CHARS
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'))
}

/// The shells a transcript says are running: calls still waiting on their
/// result, and background ones that no notification has ended yet — each
/// with the output file its CLI named, by which [`running_outputs`] tells
/// whether it still runs.
#[derive(Debug, Default)]
struct ShellCalls {
    waiting: Vec<RunningShell>,
    /// The other tool calls still waiting on their result ([`WaitingTool`]).
    tools: Vec<WaitingTool>,
    background: Vec<(RunningShell, String)>,
    /// Every shell call read, in order ([`AgentTranscript::shells_run`]).
    ran: Vec<RunningShell>,
}

/// What Claude's status line shows beside the model — context left, the
/// 5-hour and the weekly window — for a CLI that draws none of it on screen
/// but writes it down: Codex puts its rate limits and the context it used
/// into every `token_count` event of its rollout. Only figures the record
/// carried are set.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptUsage {
    /// Percent of the context window left, counted as Codex's own footer does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_left: Option<u8>,
    /// The rolling session window (Codex's 5-hour one).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<UsageWindow>,
    /// The weekly window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub week: Option<UsageWindow>,
    /// The prompt cache as the session's newest answer left it (Claude,
    /// Codex): the Reader's "cache cold" chip once it has run out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache: Option<PromptCache>,
}

/// When the session's newest answer came back, how long the provider keeps
/// the prompt cache it wrote, and how many tokens that request carried — what
/// the next message writes to the cache again once the time has run out.
/// Claude says the lifetime per request (`usage.cache_creation`: 1 h for a
/// subscription's main conversation, 5 min on an API key); Codex's is
/// OpenAI's 30 minutes. See `docs/done/cli_caching_plan.md` phase 3.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PromptCache {
    /// Epoch milliseconds of the newest answer.
    pub last_at_ms: i64,
    pub ttl_secs: u32,
    pub context_tokens: u64,
}

/// One rate-limit window: how much of it is used, and when it rolls over.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    /// Percent used, 0–100.
    pub used: u8,
    /// Unix seconds of the reset, when the record gives one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<u64>,
}

impl AgentTranscript {
    pub fn unavailable(reason: &str) -> Self {
        Self {
            available: false,
            reason: Some(reason.to_string()),
            ..Default::default()
        }
    }
}

/// The stored conversation of the tab launched as `cmd` with launch id
/// `launch_id` in `tab_dir`: the last `limit` turns of its transcript, or
/// `unchanged` when `version` still names the file as it is. `subagent`, a
/// handle from one of its `agent` entries, reads that subagent's conversation
/// instead. `since` is the launch moment (epoch ms) of a tab opened fresh
/// rather than restored with its continue flag — only OpenCode, found by
/// folder, needs it. See [`AgentTranscript::reason`] for the ways this answers
/// without turns.
#[allow(clippy::too_many_arguments)]
pub fn agent_session_transcript(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
) -> AgentTranscript {
    agent_session_transcript_with(cmd, project_id, tab_dir, since, launch_id, subagent, version, limit, false)
}

/// [`agent_session_transcript`], with each turn's tool calls as `step`
/// entries and the reasoning the CLI writes out as `thinking` ones when
/// `steps` is set: the chats' read (desktop Chat, phone), drawn as one work
/// block per turn. Claude and Codex read them off their own records
/// ([`steps`]); a local-model OpenCode tab reads them through
/// [`local_opencode_transcript`]; the other CLIs' records carry none here.
#[allow(clippy::too_many_arguments)]
pub fn agent_session_transcript_with(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> AgentTranscript {
    let limit = limit.clamp(1, MAX_LIMIT);
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return AgentTranscript::unavailable("no_subagent");
    }
    if cmd == "opencode" {
        let db = crate::services::opencode_store::db_path_for(project_id);
        let reader = crate::services::opencode_session::reader_session(project_id, Some(launch_id), since);
        return opencode_transcript(&db, runs_remote(project_id), tab_dir, &reader, subagent, version, limit, false);
    }
    if matches!(cmd, "gemini" | "agy") {
        if subagent.is_some() { return AgentTranscript::unavailable("no_subagent"); }
        let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
            return AgentTranscript::unavailable("no_session");
        };
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return AgentTranscript::unavailable("unsupported");
        }
        let home = crate::services::agent_home::scope_home(project_id);
        if cmd == "agy" {
            // The tab's hook record, where it is authoritative (`google_chat::tab_choice`).
            return crate::services::google_chat::antigravity_tab(&home, directory, project_id, launch_id, since, version, limit, steps);
        }
        return crate::services::google_chat::transcript(cmd, &home, directory, since, None, version, limit, steps);
    }
    if cmd == "muse" {
        if subagent.is_some() { return AgentTranscript::unavailable("no_subagent"); }
        let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
            return AgentTranscript::unavailable("no_session");
        };
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return AgentTranscript::unavailable("unsupported");
        }
        let home = crate::services::agent_home::scope_home(project_id);
        let own = crate::services::muse_session::recorded(project_id, launch_id);
        return crate::services::muse_session::transcript(&home, directory, since, own.as_ref(), version, limit, steps);
    }
    if cmd == "cursor-agent" {
        if subagent.is_some() { return AgentTranscript::unavailable("no_subagent"); }
        let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
            return AgentTranscript::unavailable("no_session");
        };
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return AgentTranscript::unavailable("unsupported");
        }
        let home = crate::services::agent_home::scope_home(project_id);
        let own = crate::services::cursor_session::recorded(project_id, launch_id);
        return crate::services::cursor_session::transcript(&home, directory, since, own.as_ref(), version, limit, steps);
    }
    if cmd == "copilot" {
        return copilot_transcript(project_id, launch_id, subagent, version, limit, steps);
    }
    let read = match cmd {
        "claude" => claude_transcript(project_id, launch_id, subagent, version, limit, steps),
        "codex" => codex_transcript(project_id, launch_id, subagent, version, limit, steps),
        _ => None,
    };
    if subagent.is_some() {
        return read.unwrap_or_else(|| AgentTranscript::unavailable("no_subagent"));
    }
    read.or_else(|| (cmd == "claude").then(|| fresh_claude_session(project_id, launch_id)).flatten())
        .or_else(|| (cmd == "codex").then(|| fresh_codex_session(project_id, launch_id)).flatten())
        .unwrap_or_else(|| {
            AgentTranscript::unavailable(if matches!(cmd, "claude" | "codex") {
                "no_transcript"
            } else {
                "unsupported"
            })
        })
}

/// An earlier conversation `chat` of the tab's folder, picked in the Reader's
/// Resume menu (`services::agent_chats`), read as [`agent_session_transcript`]
/// reads the tab's own — its subagents' included. `no_transcript` for an id
/// that is not one of the folder's chats.
#[allow(clippy::too_many_arguments)]
pub fn stored_chat_transcript(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> AgentTranscript {
    let limit = limit.clamp(1, MAX_LIMIT);
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return AgentTranscript::unavailable("no_subagent");
    }
    if matches!(cmd, "opencode" | "agy" | "muse" | "cursor-agent") {
        if !crate::services::agent_chats::is_folder_chat(cmd, project_id, tab_dir, launch_id, chat) {
            return AgentTranscript::unavailable("no_transcript");
        }
        let dir = tab_dir.unwrap_or_default();
        if matches!(cmd, "agy" | "muse" | "cursor-agent") {
            if subagent.is_some() {
                return AgentTranscript::unavailable("no_subagent");
            }
            let home = crate::services::agent_home::scope_home(project_id);
            if cmd == "muse" {
                return crate::services::muse_session::chat(&home, dir, chat, version, limit, steps);
            }
            if cmd == "cursor-agent" {
                return crate::services::cursor_session::chat(&home, dir, chat, version, limit, steps);
            }
            return crate::services::google_chat::antigravity_chat(&home, dir, chat, version, limit, steps);
        }
        let db = crate::services::opencode_store::db_path_for(project_id);
        let reader = crate::services::opencode_session::ReaderSession { own: Some(chat.to_string()), ..Default::default() };
        return opencode_transcript(&db, runs_remote(project_id), tab_dir, &reader, subagent, version, limit, false);
    }
    let Some(main) = crate::services::agent_chats::chat_file(cmd, project_id, tab_dir, launch_id, chat) else {
        return AgentTranscript::unavailable("no_transcript");
    };
    let read = match cmd {
        "claude" => claude_transcript_at(&main, subagent, version, limit, steps),
        "codex" => codex_transcript_at(project_id, &main, chat, subagent, version, limit, steps),
        "copilot" if subagent.is_none() => read_transcript_in(&main, TranscriptKind::Copilot, &Spawns::None, false, version, limit, steps),
        _ => None,
    };
    read.unwrap_or_else(|| AgentTranscript::unavailable(if subagent.is_some() { "no_subagent" } else { "read_failed" }))
}

/// The whole output of the call `call` in the tab's conversation — or in the
/// earlier conversation `chat`, or `subagent`'s — for the desktop Chat's
/// "Show full output" ([`StepFacts::full`]). Claude and Codex only (the CLIs
/// whose steps carry the id); `None` for anything it cannot find.
pub(crate) fn tab_step_output(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: Option<&str>,
    subagent: Option<&str>,
    call: &str,
) -> Option<steps::StepOutput> {
    let kind = match cmd {
        "claude" => TranscriptKind::Claude,
        "codex" => TranscriptKind::Codex,
        _ => return None,
    };
    if subagent.is_some_and(|token| !is_subagent_token(token)) || !steps::call_id_ok(call) {
        return None;
    }
    let file = match chat {
        Some(chat) => stored_chat_file(cmd, project_id, tab_dir, launch_id, chat, subagent)?,
        None => conversation_file(cmd, project_id, launch_id, subagent)?,
    };
    steps::step_output(&file, kind, call)
}

/// What a Reader of the stored chat `chat` watches ([`watch_targets`] for it).
pub fn stored_chat_watch_targets(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: &str,
    subagent: Option<&str>,
) -> Vec<crate::services::transcript_watch::Target> {
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return Vec::new();
    }
    if cmd == "opencode" {
        // Its store, as the tab's own session is watched.
        return if crate::services::agent_chats::is_folder_chat(cmd, project_id, tab_dir, launch_id, chat) {
            watch_targets(cmd, project_id, launch_id, subagent, false)
        } else {
            Vec::new()
        };
    }
    if cmd == "cursor-agent" {
        let (Some(dir), None) = (tab_dir.filter(|dir| Path::new(dir).is_absolute()), subagent) else { return Vec::new() };
        if !crate::services::agent_chats::is_folder_chat(cmd, project_id, tab_dir, launch_id, chat) {
            return Vec::new();
        }
        let home = crate::services::agent_home::scope_home(project_id);
        return crate::services::cursor_session::chat_watch_targets(&home, dir, chat);
    }
    stored_chat_file(cmd, project_id, tab_dir, launch_id, chat, subagent)
        .map(|file| conversation_targets(cmd, &file, subagent.is_some()))
        .unwrap_or_default()
}

/// The file the stored chat `chat` — or, with `subagent`, that subagent's
/// own — is kept in: [`conversation_file`] for an earlier conversation
/// (`services::agent_changes` reads it too).
pub(crate) fn stored_chat_file(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: &str,
    subagent: Option<&str>,
) -> Option<PathBuf> {
    let main = crate::services::agent_chats::chat_file(cmd, project_id, tab_dir, launch_id, chat)?;
    let Some(token) = subagent else {
        return Some(main);
    };
    match cmd {
        "claude" => claude_conversation_file(&main.with_extension("").join("subagents"), token),
        "codex" => {
            let stores = crate::services::codex_store::state_dbs(Some(project_id.unwrap_or("root")));
            let child = stores.iter().find_map(|db| {
                crate::services::codex_store::descendant_threads(db, chat, MAX_SUBAGENT_DEPTH)
                    .into_iter()
                    .find(|child| subagent_token(&child.id) == token)
            })?;
            codex_rollout(project_id, &child)
        }
        _ => None,
    }
}

/// How many subagents the Claude tab launched with `launch_id` has at work
/// right now ([`AgentTranscript::running_agents`]), for the phone's tab cards
/// when no window answers for them. Only Claude's record says whether a
/// subagent is still at work, so any other CLI is zero without a read. A
/// transcript unchanged since the tab's last count is answered from it.
pub fn running_subagents(cmd: &str, project_id: Option<&str>, launch_id: &str) -> u32 {
    if cmd != "claude" {
        return 0;
    }
    let counted = || RUNNING_COUNTED.lock_ok();
    let known = counted().get(launch_id).cloned();
    let read = agent_session_transcript(cmd, project_id, None, None, launch_id, None, known.as_ref().map(|(version, _)| version.as_str()), 1);
    if read.unchanged {
        return known.map_or(0, |(_, count)| count);
    }
    let mut counted = counted();
    if counted.len() >= BACKGROUND_SEEN_MAX {
        counted.clear();
    }
    match read.version {
        Some(version) if read.available => {
            counted.insert(launch_id.to_string(), (version, read.running_agents));
        }
        _ => {
            counted.remove(launch_id);
        }
    }
    read.running_agents
}

/// Each tab's last [`running_subagents`] answer: the transcript version it
/// was counted at, and the count.
static RUNNING_COUNTED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, (String, u32)>>> =
    std::sync::LazyLock::new(Default::default);

/// Where a tab's agent works and where its subagents at work do
/// ([`AgentTranscript::cwd`], [`AgentTranscript::running_cwds`]) — paths,
/// which the phone's tab cards name by worktree.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LiveFolders {
    pub cwd: Option<String>,
    pub subagents: Vec<String>,
}

/// How long a tab's [`live_folders`] answer stands: the project screen polls
/// every 1.5 s, and a session at work moves its file on every record.
const FOLDERS_FLOOR: std::time::Duration = std::time::Duration::from_secs(10);

/// [`LiveFolders`] of the Claude or Codex tab launched with `launch_id`,
/// window or not. Read at most once per [`FOLDERS_FLOOR`] per tab, and only
/// stat-checked while its transcript sits still. Empty for any other CLI and
/// a tab with no transcript yet — its card falls back to where it launched.
pub fn live_folders(cmd: &str, project_id: Option<&str>, launch_id: &str) -> LiveFolders {
    if !matches!(cmd, "claude" | "codex") {
        return LiveFolders::default();
    }
    let read_folders = || FOLDERS_READ.lock_ok();
    let known = read_folders().get(launch_id).cloned();
    let now = std::time::Instant::now();
    if let Some((_, at, folders)) = &known {
        if now.duration_since(*at) < FOLDERS_FLOOR {
            return folders.clone();
        }
    }
    let version = known.as_ref().map(|(version, _, _)| version.as_str());
    let read = agent_session_transcript(cmd, project_id, None, None, launch_id, None, version, 1);
    let folders = if read.unchanged {
        known.map(|(_, _, folders)| folders).unwrap_or_default()
    } else if read.available {
        LiveFolders { cwd: read.cwd, subagents: read.running_cwds }
    } else {
        LiveFolders::default()
    };
    let mut seen = read_folders();
    if seen.len() >= BACKGROUND_SEEN_MAX && !seen.contains_key(launch_id) {
        seen.clear();
    }
    match read.version {
        Some(version) if read.available => {
            seen.insert(launch_id.to_string(), (version, now, folders.clone()));
        }
        _ => {
            seen.remove(launch_id);
        }
    }
    folders
}

/// Each tab's last [`live_folders`] answer: the transcript version, when it
/// was read, and the folders.
type FoldersRead = std::collections::HashMap<String, (String, std::time::Instant, LiveFolders)>;
static FOLDERS_READ: std::sync::LazyLock<std::sync::Mutex<FoldersRead>> = std::sync::LazyLock::new(Default::default);

/// The handle a subagent's entry carries: a digest of the id its CLI gave it,
/// so no id of the CLI's — a resume handle — crosses to the phone, and a
/// handle read back can only be matched against the subagents of the session
/// asked about, never followed as a name.
///
/// The hash's context string is pinned (`PINNED_…`), like `gateway_id_of`'s:
/// a handle the phone already holds must still match after a rename, and the
/// string is never shown or written anywhere.
pub fn subagent_token(id: &str) -> String {
    crate::digest::sha256_hex(format!("{}{id}", crate::brand::PINNED_SUBAGENT_TOKEN_CONTEXT).as_bytes())[..16].to_string()
}

/// A well-formed [`subagent_token`]: sixteen lowercase hex digits.
pub fn is_subagent_token(token: &str) -> bool {
    token.len() == 16 && token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The transcript file behind a Claude or Codex tab, resolved the way every
/// other read of it is ([`agent_session::read_agent_transcript_from`]), never
/// the launch id's once a live id is recorded.
fn session_file(cmd: &str, project_id: Option<&str>, launch_id: &str) -> Option<PathBuf> {
    agent_session::read_agent_transcript_from(
        cmd,
        project_id,
        launch_id,
        // Never the launch id's file once a live id is recorded: after a
        // `/clear` that file is the cleared conversation.
        false,
        |path, _| Some(path.to_path_buf()),
        // Codex's thread store keeps no messages (only a thread's first one),
        // so a release that writes no rollout has no conversation to read.
        |_, _| None,
    )
}

/// A Claude tab's conversation, or one of its subagents'. Claude keeps every
/// subagent of a session — a subagent's own included — in one folder beside
/// the session's file, `<id>/subagents/agent-<agent id>.jsonl`.
fn claude_transcript(
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    let main = session_file("claude", project_id, launch_id)?;
    if subagent.is_some() {
        return claude_transcript_at(&main, subagent, version, limit, steps);
    }
    // The account's limits, which only a tab on the saved token records.
    let limits = crate::services::claude_limits::recorded(project_id);
    let version = crate::services::claude_limits::asked(version, limits.as_ref());
    let mut read = claude_transcript_at(&main, None, version, limit, steps)?;
    apply_window(&mut read, agent_session::read_live_window_for(project_id, launch_id));
    crate::services::claude_limits::apply(&mut read, limits);
    Some(read)
}

/// Fill what the hook's `.window` record adds to a Claude tab's own read: the
/// share of the window the newest answer leaves free (`context_left`, where
/// no record or answer, or a newer compaction, omits it), and the model where
/// the transcript names none yet — a first turn still running.
fn apply_window(read: &mut AgentTranscript, window: Option<agent_session::ContextWindow>) {
    let Some(window) = window else { return };
    let left = read.context_used.and_then(|used| context_left_in(window.size, used));
    if let Some(left) = left.filter(|_| read.usage.as_ref().is_none_or(|usage| usage.context_left.is_none())) {
        read.usage.get_or_insert_with(Default::default).context_left = Some(left);
    }
    if read.available && !read.unchanged && read.model.is_none() {
        read.model = window.model;
    }
}

/// [`claude_transcript`] of the session stored in `main` — a host tab's
/// local copy too (`services::remote_transcript`).
pub(crate) fn claude_transcript_at(main: &Path, subagent: Option<&str>, version: Option<&str>, limit: usize, steps: bool) -> Option<AgentTranscript> {
    let folder = main.with_extension("").join("subagents");
    let spawns = Spawns::Claude(&folder);
    match subagent {
        None => read_transcript_in(main, TranscriptKind::Claude, &spawns, false, version, limit, steps),
        Some(token) => match claude_subagent_file(&folder, token) {
            Some(file) => read_transcript_in(&file, TranscriptKind::Claude, &spawns, true, version, limit, steps),
            None => workflow_transcript(&claude_workflow_dir(&folder, token)?, version, limit),
        },
    }
}

/// The file a Claude or Codex tab's conversation is stored in — or, with
/// `subagent`, that subagent's own — resolved as [`claude_transcript`] and
/// [`codex_transcript`] resolve it (`services::agent_changes` reads it too).
pub(crate) fn conversation_file(
    cmd: &str,
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
) -> Option<PathBuf> {
    let main = session_file(cmd, project_id, launch_id)?;
    let Some(token) = subagent else {
        return Some(main);
    };
    match cmd {
        "claude" => claude_conversation_file(&main.with_extension("").join("subagents"), token),
        "codex" => {
            let thread = agent_session::read_live_session_for(project_id, launch_id)?;
            let stores = crate::services::codex_store::state_dbs(Some(project_id.unwrap_or("root")));
            let child = stores.iter().find_map(|db| {
                crate::services::codex_store::descendant_threads(db, &thread, MAX_SUBAGENT_DEPTH)
                    .into_iter()
                    .find(|child| subagent_token(&child.id) == token)
            })?;
            codex_rollout(project_id, &child)
        }
        _ => None,
    }
}

/// What a Reader of this conversation watches for changes
/// (`services::transcript_watch`): the file a read of it goes by, the folder a
/// `/clear` writes the next transcript into, and — for Claude — the subagents
/// folder whose `.meta.json`s are part of the read's version. OpenCode's is
/// its store and the store's `-wal`. Empty when there is nothing on disk to
/// watch yet (a session before its first turn, a remote tab's): the caller
/// then reads on its own clock.
pub fn watch_targets(
    cmd: &str,
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
    local_model: bool,
) -> Vec<crate::services::transcript_watch::Target> {
    use crate::services::transcript_watch::{Rule, Target};
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return Vec::new();
    }
    if cmd == "opencode" {
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return Vec::new();
        }
        let db = if local_model {
            crate::services::opencode_store::local_model_db_path_for(project_id)
        } else {
            crate::services::opencode_store::db_path_for(project_id)
        };
        let (Some(dir), Some(name)) = (db.parent(), db.file_name().and_then(|n| n.to_str())) else {
            return Vec::new();
        };
        if !db.is_file() {
            return Vec::new();
        }
        return vec![Target { dir: dir.to_path_buf(), rule: Rule::Prefix(name.to_string()) }];
    }
    if !matches!(cmd, "claude" | "codex" | "copilot") {
        return Vec::new();
    }
    if cmd == "copilot" && project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
        return Vec::new();
    }
    match conversation_file(cmd, project_id, launch_id, subagent) {
        Some(file) => {
            let mut targets = conversation_targets(cmd, &file, subagent.is_some());
            if subagent.is_none() {
                let mut dirs = vec![crate::services::agent_session::live_sessions_dir()];
                dirs.extend(project_id.map(crate::services::agent_session::project_live_sessions_dir));
                targets.extend(record_targets(&dirs, launch_id));
            }
            targets
        }
        None => Vec::new(),
    }
}

/// The tab's live-session record in each of `dirs` that exists (the shared
/// root, the project's slice): a resume — in the CLI's own picker, or the
/// Resume menu's typed `/resume <id>` — moves the record onto another
/// conversation's file without writing the one watched, so the move itself is
/// what tells the Reader to read the tab's chat again.
fn record_targets(dirs: &[PathBuf], uid: &str) -> Vec<crate::services::transcript_watch::Target> {
    use crate::services::transcript_watch::{Rule, Target};
    if !crate::services::agent_session::is_uuid_shaped(uid) {
        return Vec::new();
    }
    dirs.iter()
        .filter(|dir| dir.is_dir())
        .map(|dir| Target { dir: dir.clone(), rule: Rule::Exact(uid.into()) })
        .collect()
}

/// [`watch_targets`] for the tab launched as `cmd` working in `tab_dir`: the
/// CLIs that keep their chats by folder (Cursor) need the folder and the launch
/// moment, as [`agent_session_transcript`] does, to say which chat the tab reads.
pub fn tab_watch_targets(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: &str,
    subagent: Option<&str>,
    local_model: bool,
) -> Vec<crate::services::transcript_watch::Target> {
    if cmd != "cursor-agent" {
        return watch_targets(cmd, project_id, launch_id, subagent, local_model);
    }
    let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else { return Vec::new() };
    if subagent.is_some() || project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
        return Vec::new();
    }
    let home = crate::services::agent_home::scope_home(project_id);
    let own = crate::services::cursor_session::recorded(project_id, launch_id);
    crate::services::cursor_session::watch_targets(&home, directory, since, own.as_ref())
}

/// [`watch_targets`] for a Claude or Codex conversation stored in `file`.
fn conversation_targets(cmd: &str, file: &Path, subagent: bool) -> Vec<crate::services::transcript_watch::Target> {
    use crate::services::transcript_watch::{Rule, Target};
    let (Some(own), Some(dir)) = (Target::file(file), file.parent()) else {
        return Vec::new();
    };
    if subagent {
        // A Claude subagent's read is versioned by its whole folder.
        return if cmd == "claude" { vec![Target { dir: dir.to_path_buf(), rule: Rule::Any }] } else { vec![own] };
    }
    // A Copilot `/new` starts the next session in a folder of its own beside this one.
    let next = if cmd == "copilot" { dir.parent().unwrap_or(dir) } else { dir };
    let mut targets = vec![own, Target { dir: next.to_path_buf(), rule: Rule::Created }];
    let folder = file.with_extension("").join("subagents");
    if cmd == "claude" && folder.is_dir() {
        targets.push(Target { dir: folder, rule: Rule::Any });
    }
    targets
}

/// The subagent file whose handle is `token`: in `folder`, or in one of its
/// workflow runs' folders (`workflows/<run id>/`), where a `Workflow`'s agents
/// are written.
fn claude_subagent_file(folder: &Path, token: &str) -> Option<PathBuf> {
    let named = |dir: &Path| {
        std::fs::read_dir(dir).ok()?.flatten().map(|entry| entry.path()).find(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_prefix("agent-")?.strip_suffix(".jsonl"))
                .is_some_and(|id| subagent_token(id) == token)
        })
    };
    named(folder).or_else(|| claude_workflow_dirs(folder).iter().find_map(|run| named(run)))
}

/// The folders of the workflow runs in `folder` (`workflows/<run id>/`),
/// real directories only — the agent writes them, a link is not followed.
fn claude_workflow_dirs(folder: &Path) -> Vec<PathBuf> {
    let Ok(runs) = std::fs::read_dir(folder.join("workflows")) else {
        return Vec::new();
    };
    runs.flatten().filter(|run| run.file_type().is_ok_and(|kind| kind.is_dir())).map(|run| run.path()).collect()
}

/// The run folder whose run id has the handle `token`.
fn claude_workflow_dir(folder: &Path, token: &str) -> Option<PathBuf> {
    claude_workflow_dirs(folder)
        .into_iter()
        .find(|run| run.file_name().and_then(|name| name.to_str()).is_some_and(|id| subagent_token(id) == token))
}

/// What a subagent handle's conversation is stored in: its file, or — for a
/// workflow run — the run's journal, which the watch and the changes read go
/// by (it changes with every agent the run starts or ends).
fn claude_conversation_file(folder: &Path, token: &str) -> Option<PathBuf> {
    claude_subagent_file(folder, token).or_else(|| Some(claude_workflow_dir(folder, token)?.join("journal.jsonl")))
}

/// The most of a run's `journal.jsonl` read; it holds every agent's result.
const MAX_JOURNAL_BYTES: u64 = 32 * 1024 * 1024;

/// A workflow run as a conversation: one `agent` entry per agent its journal
/// says started, in that order, the phase as the kind and the label as the
/// task. An agent is at work until the journal has its result. Only one whose
/// file is written yet can be opened.
fn workflow_transcript(run: &Path, version: Option<&str>, limit: usize) -> Option<AgentTranscript> {
    use std::io::{BufRead, Read};
    let journal = run.join("journal.jsonl");
    let mut current = std::fs::metadata(run).map(|meta| fingerprint(&meta)).unwrap_or_default();
    let file = crate::services::home_io::open_regular(&journal);
    if let Some(meta) = file.as_ref().and_then(|file| file.metadata().ok()) {
        current = format!("{current}:{}", fingerprint(&meta));
    }
    if version == Some(current.as_str()) {
        return Some(AgentTranscript { available: true, version: Some(current), unchanged: true, ..Default::default() });
    }
    let mut entries: Vec<TranscriptEntry> = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    for line in std::io::BufReader::new(file?.take(MAX_JOURNAL_BYTES)).lines().map_while(Result::ok) {
        let Ok(record) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let text = |key: &str| record.get(key).and_then(Value::as_str);
        let Some(id) = text("agentId").filter(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric())) else {
            continue;
        };
        match text("type") {
            Some("started") => {
                let Some(mut entry) = agent_entry(text("label").unwrap_or_default(), text("phase"), None) else {
                    continue;
                };
                entry.running = true;
                entry.background = true;
                if run.join(format!("agent-{id}.jsonl")).is_file() {
                    entry.subagent = Some(subagent_token(id));
                }
                ids.push(id.to_string());
                entries.push(entry);
            }
            Some("result") => {
                if let Some(entry) = ids.iter().position(|known| known == id).map(|at| &mut entries[at]) {
                    entry.running = false;
                    entry.finished = true;
                }
            }
            _ => {}
        }
    }
    let running_agents = running_agents(&entries);
    let truncated = entries.len() > limit;
    if truncated {
        entries.drain(..entries.len() - limit);
    }
    Some(AgentTranscript { available: true, version: Some(current), entries, truncated, running_agents, ..Default::default() })
}

/// A Codex tab's conversation, or one of its subagents'. A subagent is a
/// thread of its own with a rollout of its own; which threads a thread
/// spawned is the state store's spawn-edge table
/// ([`crate::services::codex_store::spawned_threads`]).
fn codex_transcript(
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    let main = session_file("codex", project_id, launch_id)?;
    let thread = agent_session::read_live_session_for(project_id, launch_id)?;
    codex_transcript_at(project_id, &main, &thread, subagent, version, limit, steps)
}

/// [`codex_transcript`] of the thread `thread`, stored in `main`.
fn codex_transcript_at(
    project_id: Option<&str>,
    main: &Path,
    thread: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    let home = crate::services::agent_home::scope_home(project_id);
    let stores = crate::services::codex_store::state_dbs(Some(project_id.unwrap_or("root")));
    let Some(token) = subagent else {
        let spawns = Spawns::Codex { stores: &stores, home: &home, thread };
        return read_transcript_in(main, TranscriptKind::Codex, &spawns, false, version, limit, steps);
    };
    let child = stores.iter().find_map(|db| {
        crate::services::codex_store::descendant_threads(db, thread, MAX_SUBAGENT_DEPTH)
            .into_iter()
            .find(|child| subagent_token(&child.id) == token)
    })?;
    let rollout = codex_rollout(project_id, &child)?;
    let spawns = Spawns::Codex { stores: &stores, home: &home, thread: &child.id };
    read_transcript_in(&rollout, TranscriptKind::Codex, &spawns, false, version, limit, steps)
}

/// A host Codex tab's rollout, from its local copy `main`
/// (`services::remote_transcript::codex`). Its spawned threads are listed in
/// the host's state store, which is not copied: no subagent cards.
pub(crate) fn codex_host_transcript_at(main: &Path, version: Option<&str>, limit: usize) -> Option<AgentTranscript> {
    read_transcript_in(main, TranscriptKind::Codex, &Spawns::None, false, version, limit, false)
}

/// Where a Codex subagent's own records start in its rollout `file` at `path`,
/// as a byte offset. A spawned agent's rollout is a fork: after its own
/// `session_meta` it repeats the spawning thread's conversation (that thread's
/// `session_meta`, every turn up to the `spawn_agent` call, a `turn_aborted`,
/// the "you are now a newly spawned child agent" note), and its `session_meta`
/// names the 0-based line its own history starts on
/// (`subagent_history_start_ordinal`, Codex 0.159–0.172 at least). Read from
/// there, a subagent's Chat and Diffs show what it did, not its parent's
/// conversation. 0 for a rollout without one (a tab's own thread). Remembered
/// per path once settled: what Codex wrote before that line never changes.
pub(crate) fn codex_own_history_start(path: &Path, file: &mut std::fs::File) -> u64 {
    type Starts = std::collections::HashMap<PathBuf, u64>;
    static STARTS: std::sync::LazyLock<std::sync::Mutex<Starts>> = std::sync::LazyLock::new(Default::default);
    const STARTS_MAX: usize = 256;
    if let Some(&start) = STARTS.lock_ok().get(path) {
        return start;
    }
    let Some((start, settled)) = scan_own_history_start(file) else {
        return 0;
    };
    if settled {
        let mut starts = STARTS.lock_ok();
        if starts.len() >= STARTS_MAX {
            starts.clear();
        }
        starts.insert(path.to_path_buf(), start);
    }
    start
}

/// Longest `session_meta` line [`scan_own_history_start`] reads: it carries
/// Codex's base instructions, tens of KiB.
const SESSION_META_MAX: u64 = 4 * 1024 * 1024;

/// [`codex_own_history_start`]'s scan: the offset, and whether it is final —
/// not while the first line or the inherited lines are still being written
/// (then the offset is the end of what is there: nothing of the subagent's
/// own yet).
fn scan_own_history_start(file: &mut std::fs::File) -> Option<(u64, bool)> {
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
    file.seek(SeekFrom::Start(0)).ok()?;
    let mut first = Vec::new();
    BufReader::new(Read::by_ref(file).take(SESSION_META_MAX)).read_until(b'\n', &mut first).ok()?;
    if !first.ends_with(b"\n") {
        // Too long to be a `session_meta` worth reading; or not finished yet,
        // when nothing after it is either.
        let too_long = first.len() as u64 >= SESSION_META_MAX;
        return Some(if too_long { (0, true) } else { (first.len() as u64, false) });
    }
    let ordinal = serde_json::from_slice::<Value>(&first)
        .ok()
        .filter(|value| value.get("type").and_then(Value::as_str) == Some("session_meta"))
        .and_then(|value| value.pointer("/payload/subagent_history_start_ordinal").and_then(Value::as_u64))
        .unwrap_or(0);
    if ordinal == 0 {
        return Some((0, true));
    }
    // Line 0 is read; find the end of line `ordinal - 1`.
    let mut offset = first.len() as u64;
    let mut lines = 1u64;
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut chunk = vec![0u8; 64 * 1024];
    while lines < ordinal {
        let read = file.read(&mut chunk).ok()?;
        if read == 0 {
            return Some((offset, false));
        }
        for (index, _) in chunk[..read].iter().enumerate().filter(|(_, byte)| **byte == b'\n') {
            lines += 1;
            if lines == ordinal {
                return Some((offset + index as u64 + 1, true));
            }
        }
        offset += read as u64;
    }
    Some((offset, true))
}

/// A spawned thread's rollout: the path its row names, taken only when it is
/// a file under the scope's `.codex/sessions` whose name ends in the thread's id.
fn codex_rollout(project_id: Option<&str>, thread: &crate::services::codex_store::SpawnedThread) -> Option<PathBuf> {
    codex_rollout_in(&agent_session::codex_sessions_root(project_id), thread)
}

/// Testable core of [`codex_rollout`] against an explicit sessions root.
/// Codex records the path as its own tab sees it — inside the fence the agent
/// home is mounted as `$HOME`, so the row says `/home/<user>/.codex/sessions/…`
/// while Tabtivity reads the same file under `<state_dir>/agent-homes/<key>` — so
/// the part after `.codex/sessions/` is re-rooted onto `root` first, and the
/// recorded path is tried as is only after that.
fn codex_rollout_in(root: &Path, thread: &crate::services::codex_store::SpawnedThread) -> Option<PathBuf> {
    let root = std::fs::canonicalize(root).ok()?;
    let recorded = Path::new(thread.rollout_path.as_deref()?);
    let parts: Vec<_> = recorded.components().map(|part| part.as_os_str()).collect();
    let rerooted = parts
        .windows(2)
        .position(|pair| pair[0] == ".codex" && pair[1] == "sessions")
        .map(|at| root.join(parts[at + 2..].iter().collect::<PathBuf>()));
    let named = |path: &Path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.ends_with(&format!("{}.jsonl", thread.id)))
    };
    rerooted
        .into_iter()
        .chain(std::iter::once(recorded.to_path_buf()))
        .filter_map(|path| std::fs::canonicalize(path).ok())
        .find(|path| named(path) && path.starts_with(&root) && path.is_file())
}

/// A Copilot tab's conversation, from its pinned session's event log
/// (`services::copilot_session`). Copilot writes the log with the first
/// prompt, so a tab before it is available and empty. A remote tab's Copilot
/// keeps its store on the far host. Its subagents' events ride in the same
/// log, tagged with their call, but have no conversation of their own to open.
fn copilot_transcript(project_id: Option<&str>, launch_id: &str, subagent: Option<&str>, version: Option<&str>, limit: usize, steps: bool) -> AgentTranscript {
    if subagent.is_some() {
        return AgentTranscript::unavailable("no_subagent");
    }
    if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
        return AgentTranscript::unavailable("unsupported");
    }
    let Some(live) = crate::services::copilot_session::live_id(project_id, launch_id) else {
        return AgentTranscript::unavailable("no_session");
    };
    match crate::services::copilot_session::events_file(project_id, &live) {
        Some(path) => read_transcript_in(&path, TranscriptKind::Copilot, &Spawns::None, false, version, limit, steps).unwrap_or_else(|| AgentTranscript::unavailable("read_failed")),
        None => AgentTranscript { available: true, version: Some(format!("new:{live}")), ..Default::default() },
    }
}

/// A Claude session the hook has recorded but Claude has not written yet —
/// right after a `/clear`, or a launch before its first turn: available and
/// empty, so the phone shows a fresh chat rather than the screen or the
/// conversation before it.
fn fresh_claude_session(project_id: Option<&str>, launch_id: &str) -> Option<AgentTranscript> {
    if !agent_session::is_uuid_shaped(launch_id) {
        return None;
    }
    let live = agent_session::read_live_session_for(project_id, launch_id)?;
    Some(AgentTranscript {
        available: true,
        version: Some(format!("new:{live}")),
        ..Default::default()
    })
}

/// A Codex tab whose session has not started yet: Codex mints its session id
/// itself and reports it to the hook only once the session starts, with its
/// first turn — so a new or restored tab has no id recorded until then.
/// Available and empty, as a fresh Claude session is, rather than "not found"
/// on every Codex tab until it is prompted. Local tabs only: a remote tab's
/// hook records on the remote host, never here, so it would wait forever.
fn fresh_codex_session(project_id: Option<&str>, launch_id: &str) -> Option<AgentTranscript> {
    if !agent_session::is_uuid_shaped(launch_id)
        || agent_session::read_live_session_for(project_id, launch_id).is_some()
        || project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some())
    {
        return None;
    }
    Some(AgentTranscript {
        available: true,
        version: Some(format!("new:{launch_id}")),
        ..Default::default()
    })
}

/// An OpenCode tab's conversation, from OpenCode's session store
/// (`services::opencode_store`): its `own` recorded session
/// (`services::opencode_session`), else the newest session of the tab's
/// folder — created since `since` for a tab opened fresh, so it never shows
/// the folder's previous conversation — or, with `subagent`, one of the child
/// sessions it spawned. A remote tab's OpenCode writes a store on
/// the remote host, so it has none here to read.
/// A local-model OpenCode tab's conversation (`ollama launch opencode`): what
/// [`agent_session_transcript`] answers for `opencode`, read from the scope's
/// local-model home, where such a tab's OpenCode keeps its sessions. `launch_id`
/// names its recorded session; a tab from before it had one is read by folder.
/// Such a tab runs on this machine even in a remote project (its spawn is
/// `local_only`), so the project being remote does not put its store away.
/// `thinking` adds the model's reasoning as `thinking` entries (the desktop
/// Chat asks for it; the phone, the handoff and the next-prompt reads do not).
#[allow(clippy::too_many_arguments)]
pub fn local_opencode_transcript(
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: Option<&str>,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    thinking: bool,
) -> AgentTranscript {
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return AgentTranscript::unavailable("no_subagent");
    }
    let db = crate::services::opencode_store::local_model_db_path_for(project_id);
    let reader = crate::services::opencode_session::reader_session(project_id, launch_id, since);
    opencode_transcript(&db, false, tab_dir, &reader, subagent, version, limit.clamp(1, MAX_LIMIT), thinking)
}

#[allow(clippy::too_many_arguments)]
fn opencode_transcript(
    db: &Path,
    remote: bool,
    tab_dir: Option<&str>,
    reader: &crate::services::opencode_session::ReaderSession,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    thinking: bool,
) -> AgentTranscript {
    let Some(dir) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
        return AgentTranscript::unavailable("no_session");
    };
    if remote {
        return AgentTranscript::unavailable("unsupported");
    }
    if !db.is_file() {
        return AgentTranscript::unavailable("no_transcript");
    }
    crate::services::opencode_store::session_transcript_with(
        db,
        dir,
        reader.since,
        reader.own.as_deref(),
        &reader.claimed,
        subagent,
        version,
        limit,
        thinking,
    )
        .unwrap_or_else(|| AgentTranscript::unavailable("read_failed"))
}

/// Whether a tab of `project_id` runs its agent on a remote host — every
/// agent tab of a remote project but a local-model one — so its CLI's store
/// is there and not here.
pub(crate) fn runs_remote(project_id: Option<&str>) -> bool {
    project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some())
}

/// The file's fingerprint: its length and modification time. Both move on
/// every append, and neither costs a read.
pub(crate) fn fingerprint(meta: &std::fs::Metadata) -> String {
    let stamp = meta
        .modified()
        .ok()
        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{}:{stamp}", meta.len())
}

/// Where the subagents a transcript's agent spawned are found.
enum Spawns<'a> {
    /// None looked for.
    None,
    /// Claude: each `Agent` tool call in the transcript, matched to its
    /// subagent by the `.meta.json` Claude writes beside that subagent's file
    /// in this folder, naming the call.
    Claude(&'a Path),
    /// Codex: the threads `thread` spawned, per its state stores.
    Codex { stores: &'a [PathBuf], home: &'a Path, thread: &'a str },
}

/// How much of a transcript's tail a read for `limit` entries takes: one
/// `TAIL_BYTES` per `TAIL_STEP_ENTRIES`, at most `MAX_TAIL_BYTES`.
fn tail_bytes(limit: usize) -> u64 {
    let steps = limit.div_ceil(TAIL_STEP_ENTRIES).max(1) as u64;
    TAIL_BYTES.saturating_mul(steps).min(MAX_TAIL_BYTES)
}

/// Read the transcript at `path` — its tail, then the last `limit` entries.
/// `None` only when the file cannot be read; a session with no turn yet is an
/// empty, available transcript.
pub fn read_transcript(
    path: &Path,
    kind: TranscriptKind,
    version: Option<&str>,
    limit: usize,
) -> Option<AgentTranscript> {
    read_transcript_in(path, kind, &Spawns::None, false, version, limit, false)
}

/// [`read_transcript`], with the subagents it spawned as `agent` entries.
/// `sidechain` reads a Claude subagent's own file, every record of which is
/// flagged as one — the flag that keeps them out of the session's
/// conversation is what they all share there. `steps` adds the tool calls and
/// written-out reasoning ([`steps`]); `limit` counts neither.
fn read_transcript_in(
    path: &Path,
    kind: TranscriptKind,
    spawns: &Spawns,
    sidechain: bool,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    // The agent writes its transcript: never a link, a FIFO or another special
    // file (threat model gap 29).
    let mut file = crate::services::home_io::open_regular(path)?;
    let meta = file.metadata().ok()?;
    let mut current = fingerprint(&meta);
    // A subagent's `.meta.json` can land after the call that spawned it was
    // written, while the session's file sits still until the subagent is done.
    if let Spawns::Claude(folder) = spawns {
        if let Ok(folder) = std::fs::metadata(folder) {
            current = format!("{current}:{}", fingerprint(&folder));
        }
    }
    if version == Some(current.as_str()) && background_unchanged(path, &current) {
        return Some(AgentTranscript {
            available: true,
            version: Some(current),
            unchanged: true,
            ..Default::default()
        });
    }
    let from = match kind {
        TranscriptKind::Codex => codex_own_history_start(path, &mut file),
        TranscriptKind::Claude | TranscriptKind::Copilot => 0,
    };
    let (text, mut truncated) = agent_session::read_conversation_tail_from(&mut file, meta.len(), tail_bytes(limit), from)?;
    let lines: Vec<&str> = text.lines().collect();
    let mut usage = match kind {
        TranscriptKind::Codex => codex_usage(&lines),
        TranscriptKind::Claude | TranscriptKind::Copilot => None,
    };
    // A subagent's own cache is not the one the user's next message meets.
    if let Some(cache) = (!sidechain).then(|| newest_prompt_cache(&lines, kind)).flatten() {
        usage.get_or_insert_with(Default::default).cache = Some(cache);
    }
    let context_used = (kind == TranscriptKind::Claude && !sidechain).then(|| claude_context_used(&lines)).flatten();
    let model = newest_model(&lines, kind);
    let effort = newest_effort(&lines, kind);
    let tokens = newest_tokens(&lines, kind);
    let context_card = newest_context_card(&lines, kind);
    let history = match spawns {
        Spawns::Codex { home, thread, .. } => Some((*home, *thread)),
        _ => None,
    };
    let (mut entries, calls, mut shell_calls) = parse_entries(&lines, kind, sidechain, history, steps);
    let waiting_tools = shell_calls.tools.clone();
    let shells_run = std::mem::take(&mut shell_calls.ran);
    let shells = running_shells(path, &current, shell_calls);
    // Every subagent the session spawned, as tokens, for `agents_earlier`.
    let mut spawned_tokens: Vec<String> = Vec::new();
    match spawns {
        Spawns::None => {}
        Spawns::Claude(folder) => {
            // The session's own read only: a subagent's file shares the folder
            // but spawned none of what it lists.
            if !calls.is_empty() || (truncated && !sidechain) {
                let spawned = claude_spawned(folder);
                for (index, call) in calls {
                    let Some(spawn) = spawned.get(&call) else {
                        continue;
                    };
                    entries[index].subagent = Some(subagent_token(&spawn.id));
                    if spawn.worktree.is_some() {
                        entries[index].cwd = spawn.worktree.clone();
                    }
                }
                // A subagent's own spawns answer to a call in its file, never
                // this one's: no read of the session lists them.
                if !sidechain {
                    spawned_tokens = spawned.values().filter(|spawn| !spawn.nested).map(|spawn| subagent_token(&spawn.id)).collect();
                }
            }
        }
        Spawns::Codex { stores, thread, .. } => {
            let children = stores
                .iter()
                .map(|db| crate::services::codex_store::spawned_threads(db, thread))
                .find(|children| !children.is_empty())
                .unwrap_or_default();
            let placed: Vec<TranscriptEntry> = children.iter().filter_map(codex_agent_entry).collect();
            spawned_tokens = placed.iter().filter_map(|entry| entry.subagent.clone()).collect();
            insert_by_time(&mut entries, placed, truncated);
        }
    }
    let running_agents = running_agents(&entries);
    let running_cwds = running_cwds(&entries);
    let cwd = newest_cwd(&text, kind, sidechain);
    let mut cut_prompt = None;
    // Tool calls and reasoning ride along: `limit` counts the conversation.
    let drop = steps::conversation_cut(&entries, limit);
    if drop > 0 {
        cut_prompt = prompt_cut_off(&entries, drop);
        entries.drain(..drop);
        truncated = true;
    }
    if steps {
        steps::bound_steps(&mut entries);
        steps::relativize(&mut entries, cwd.as_deref());
    }
    let agents_earlier = if truncated { agents_unlisted(&entries, &spawned_tokens) } else { 0 };
    Some(AgentTranscript {
        available: true,
        reason: None,
        version: Some(current),
        unchanged: false,
        entries,
        truncated,
        agents_earlier,
        cut_prompt,
        running_agents,
        usage,
        context_used,
        model,
        effort,
        tokens,
        shells,
        waiting_tools,
        shells_run,
        context_card,
        cwd,
        running_cwds,
        watched: false,
    })
}

/// The folder of each of `entries`' subagents still at work, in order — one
/// per subagent, so a card can say how many share a worktree.
pub(crate) fn running_cwds(entries: &[TranscriptEntry]) -> Vec<String> {
    entries
        .iter()
        .filter(|entry| entry.kind == "agent" && entry.running)
        .filter_map(|entry| entry.cwd.clone())
        .collect()
}

/// The folder the newest record of `text` names ([`AgentTranscript::cwd`]):
/// Claude's `cwd` on a record of the session's own — a subagent's record in
/// the session's file is its folder, not the session's — and Codex's
/// `turn_context` (or, before the first turn, `session_meta`).
fn newest_cwd(text: &str, kind: TranscriptKind, sidechain: bool) -> Option<String> {
    text.lines().rev().filter(|line| line.contains("\"cwd\"")).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        let cwd = match kind {
            TranscriptKind::Claude => {
                if !sidechain && value.get("isSidechain").and_then(Value::as_bool) == Some(true) {
                    return None;
                }
                value.get("cwd")
            }
            TranscriptKind::Codex => {
                if !matches!(value.get("type").and_then(Value::as_str), Some("turn_context" | "session_meta")) {
                    return None;
                }
                value.pointer("/payload/cwd")
            }
            TranscriptKind::Copilot => {
                if !matches!(value.get("type").and_then(Value::as_str), Some("session.start" | "session.resume")) {
                    return None;
                }
                value.pointer("/data/context/cwd")
            }
        };
        cwd.and_then(Value::as_str).filter(|cwd| !cwd.is_empty()).map(str::to_string)
    })
}

/// How many of `entries`' subagents are still at work — counted over every
/// entry read, before the limit cuts the front off: a background one spawned
/// many turns ago can still be running.
pub(crate) fn running_agents(entries: &[TranscriptEntry]) -> u32 {
    entries.iter().filter(|entry| entry.kind == "agent" && entry.running).count() as u32
}

fn is_zero(value: &u32) -> bool {
    *value == 0
}

/// Each transcript's background shells as last answered: the version, their
/// output files, and which of those still ran. A shell that died with its CLI
/// writes nothing to the transcript, so an unchanged file is answered
/// `unchanged` only while the same ones still run.
type BackgroundSeen = std::collections::HashMap<PathBuf, (String, Vec<String>, std::collections::HashSet<String>)>;
static BACKGROUND_SEEN: std::sync::LazyLock<std::sync::Mutex<BackgroundSeen>> = std::sync::LazyLock::new(Default::default);
/// Transcripts remembered at most; past it the memory starts over, which
/// costs one full read each.
const BACKGROUND_SEEN_MAX: usize = 64;

/// Whether `path`'s background shells, at `version`, run as they did when
/// last answered.
fn background_unchanged(path: &Path, version: &str) -> bool {
    let seen = BACKGROUND_SEEN.lock_ok();
    let Some((at, outputs, running)) = seen.get(path) else {
        return true;
    };
    if at != version {
        return true;
    }
    let outputs: Vec<&str> = outputs.iter().map(String::as_str).collect();
    running_outputs(&outputs) == *running
}

/// The shells to show: every call still waiting on its result, then the
/// background ones whose output file is still held open — remembered for
/// [`background_unchanged`].
fn running_shells(path: &Path, version: &str, calls: ShellCalls) -> Vec<RunningShell> {
    let outputs: Vec<&str> = calls.background.iter().map(|(_, output)| output.as_str()).collect();
    let running = running_outputs(&outputs);
    let mut seen = BACKGROUND_SEEN.lock_ok();
    if outputs.is_empty() {
        seen.remove(path);
    } else {
        if seen.len() >= BACKGROUND_SEEN_MAX && !seen.contains_key(path) {
            seen.clear();
        }
        seen.insert(path.to_path_buf(), (version.to_string(), outputs.iter().map(|o| o.to_string()).collect(), running.clone()));
    }
    drop(seen);
    let mut shells = calls.waiting;
    shells.extend(calls.background.into_iter().filter(|(_, output)| running.contains(output)).map(|(shell, _)| shell));
    shells
}

/// The model the newest record in `lines` names, as the tab's model tag
/// reads it ([`agent_session::model_in_record`]).
fn newest_model(lines: &[&str], kind: TranscriptKind) -> Option<String> {
    lines.iter().rev().find_map(|line| agent_session::model_in_record(line, kind))
}

/// The reasoning effort the newest record in `lines` names
/// ([`AgentTranscript::effort`]).
fn newest_effort(lines: &[&str], kind: TranscriptKind) -> Option<String> {
    lines.iter().rev().filter(|line| line.contains("ffort")).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        let effort = match (kind, value.get("type").and_then(Value::as_str)?) {
            (TranscriptKind::Claude, "assistant") => value.get("effort")?.as_str()?.to_string(),
            (TranscriptKind::Claude, "user" | "system") => claude_effort_switch(&value)?,
            (TranscriptKind::Codex, "turn_context") => value.pointer("/payload/effort")?.as_str()?.to_string(),
            (TranscriptKind::Copilot, "session.model_change") => crate::services::copilot_session::effort_in_record(&value)?.to_string(),
            _ => return None,
        };
        let effort = effort.trim().to_lowercase();
        (!effort.is_empty() && effort.len() <= 16 && effort.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).then_some(effort)
    })
}

/// The level a `/effort` set, from the confirmation Claude writes as a user
/// record (`<local-command-stdout>Set effort level to high (this session
/// only): …`, or `Effort 'max' exceeds the cap for … set to 'high' instead`)
/// — the session's next answer is the first to carry it otherwise.
fn claude_effort_switch(value: &Value) -> Option<String> {
    let content = agent_session::claude_command_content(value)?;
    let body = content.trim_start().strip_prefix("<local-command-stdout>")?;
    let body = crate::services::agent_usage::strip_ansi(body);
    let level = if let Some(rest) = body.strip_prefix("Set effort level to ") {
        rest.split(|c: char| c.is_whitespace() || c == ':' || c == '<').next()?.to_string()
    } else if body.starts_with("Effort '") {
        body.split(" set to '").nth(1)?.split('\'').next()?.to_string()
    } else {
        return None;
    };
    Some(level)
}

/// Longest `/context` card kept: its listings grow with every MCP tool and
/// skill, and the file is written by the agent.
const MAX_CONTEXT_CARD: usize = 64 * 1024;

/// The newest `/context` card in `lines` ([`AgentTranscript::context_card`]):
/// a `<local-command-stdout>` that opens with Claude's `Context Usage`
/// heading. A sidechain's is never the session's.
fn newest_context_card(lines: &[&str], kind: TranscriptKind) -> Option<String> {
    if kind != TranscriptKind::Claude {
        return None;
    }
    lines.iter().rev().filter(|line| line.contains("Context Usage")).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        let content = agent_session::claude_command_content(&value)?;
        let body = content.trim_start().strip_prefix("<local-command-stdout>")?;
        let body = body.trim_end().strip_suffix("</local-command-stdout>").unwrap_or(body);
        let card = crate::services::agent_usage::strip_ansi(body);
        let card = card.trim_end();
        if !card.trim_start().starts_with("Context Usage") {
            return None;
        }
        Some(card[..card.floor_char_boundary(MAX_CONTEXT_CARD)].to_string())
    })
}

/// The tokens the newest record in `lines` that carries usage counts
/// ([`AgentTranscript::tokens`]): a Claude assistant message's input, cache
/// and output tokens together, a Codex `token_count`'s last request, or the
/// context window Copilot's `session.usage_info` reports in use.
fn newest_tokens(lines: &[&str], kind: TranscriptKind) -> Option<u64> {
    let needle = match kind {
        TranscriptKind::Claude => "\"usage\"",
        TranscriptKind::Codex => "\"token_count\"",
        TranscriptKind::Copilot => "\"session.usage_info\"",
    };
    lines.iter().rev().filter(|line| line.contains(needle)).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        match kind {
            TranscriptKind::Claude => {
                let message = value.get("message").filter(|_| value.get("type").and_then(Value::as_str) == Some("assistant"))?;
                let usage = message.get("usage")?;
                let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
                let total = count("input_tokens")
                    + count("cache_creation_input_tokens")
                    + count("cache_read_input_tokens")
                    + count("output_tokens");
                (total > 0).then_some(total)
            }
            TranscriptKind::Codex => value
                .get("payload")
                .filter(|p| p.get("type").and_then(Value::as_str) == Some("token_count"))?
                .pointer("/info/last_token_usage/total_tokens")?
                .as_u64(),
            TranscriptKind::Copilot => crate::services::copilot_session::tokens_in_record(&value),
        }
    })
}

/// How long OpenAI keeps a prompt cache after the request that wrote it.
const CODEX_CACHE_TTL_SECS: u32 = 30 * 60;
const CLAUDE_CACHE_TTL_LONG_SECS: u32 = 60 * 60;
const CLAUDE_CACHE_TTL_SHORT_SECS: u32 = 5 * 60;

/// The record's own `timestamp` (RFC 3339), as epoch milliseconds.
fn record_ms(value: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(value.get("timestamp")?.as_str()?)
        .ok()
        .map(|at| at.timestamp_millis())
}

/// The [`PromptCache`] the newest answer in `lines` left. `None` for a CLI
/// whose record does not say, or a Claude session none of whose requests in
/// the tail says how long its cache writes live.
fn newest_prompt_cache(lines: &[&str], kind: TranscriptKind) -> Option<PromptCache> {
    match kind {
        TranscriptKind::Claude => claude_prompt_cache(lines),
        TranscriptKind::Codex => lines.iter().rev().filter(|line| line.contains("\"token_count\"")).find_map(|line| {
            let value = serde_json::from_str::<Value>(line).ok()?;
            let payload = value
                .get("payload")
                .filter(|p| p.get("type").and_then(Value::as_str) == Some("token_count"))?;
            let context_tokens = payload.pointer("/info/last_token_usage/total_tokens")?.as_u64().filter(|n| *n > 0)?;
            Some(PromptCache { last_at_ms: record_ms(&value)?, ttl_secs: CODEX_CACHE_TTL_SECS, context_tokens })
        }),
        TranscriptKind::Copilot => None,
    }
}

/// The tokens a Claude record's request carried — the context it sent plus
/// what came back — when it is a main-conversation answer that reached the
/// cache (a synthetic one, an API error or an interrupt, reached none).
fn claude_answer_tokens(value: &Value) -> Option<u64> {
    if value.get("type").and_then(Value::as_str) != Some("assistant")
        || value.get("isSidechain").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    let usage = value.pointer("/message/usage")?;
    let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
    let total = count("input_tokens")
        + count("cache_creation_input_tokens")
        + count("cache_read_input_tokens")
        + count("output_tokens");
    (total > 0).then_some(total)
}

/// What a Claude conversation's context holds now, from `lines`: the newest
/// main-conversation answer's tokens. `None` with no answer in the read, or
/// when a compaction (`compact_boundary`, its summary) is newer than the
/// newest answer — that answer's figure is the context from before it, and
/// the next answer says the new one.
fn claude_context_used(lines: &[&str]) -> Option<u64> {
    for line in lines.iter().rev() {
        let compacted = line.contains("compact_boundary") || line.contains("isCompactSummary");
        if !compacted && !line.contains("\"usage\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        if value.get("subtype").and_then(Value::as_str) == Some("compact_boundary")
            || value.get("isCompactSummary").and_then(Value::as_bool) == Some(true)
        {
            return None;
        }
        if let Some(total) = claude_answer_tokens(&value) {
            return Some(total);
        }
    }
    None
}

/// Percent of a `window`-token context that `used` tokens leave free.
pub(crate) fn context_left_in(window: u64, used: u64) -> Option<u8> {
    if window == 0 {
        return None;
    }
    let left = window.saturating_sub(used) as f64 / window as f64 * 100.0;
    Some(left.clamp(0.0, 100.0).round() as u8)
}

/// Claude's: the newest answer's time and tokens, and the lifetime of the
/// newest cache write at or before it — an answer that only read the cache
/// says nothing about how long it lives.
fn claude_prompt_cache(lines: &[&str]) -> Option<PromptCache> {
    let mut newest: Option<(i64, u64)> = None;
    for line in lines.iter().rev().filter(|line| line.contains("\"usage\"")) {
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        if value.get("type").and_then(Value::as_str) != Some("assistant")
            || value.get("isSidechain").and_then(Value::as_bool) == Some(true)
        {
            continue;
        }
        let Some(usage) = value.pointer("/message/usage") else { continue };
        let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
        let total = count("input_tokens")
            + count("cache_creation_input_tokens")
            + count("cache_read_input_tokens")
            + count("output_tokens");
        // A synthetic record (an API error, an interrupt) reached no cache.
        if total == 0 {
            continue;
        }
        if newest.is_none() {
            newest = Some((record_ms(&value)?, total));
        }
        let written = |name: &str| usage.pointer(&format!("/cache_creation/{name}")).and_then(Value::as_u64).unwrap_or(0);
        let ttl_secs = if written("ephemeral_1h_input_tokens") > 0 {
            CLAUDE_CACHE_TTL_LONG_SECS
        } else if written("ephemeral_5m_input_tokens") > 0 {
            CLAUDE_CACHE_TTL_SHORT_SECS
        } else {
            continue;
        };
        let (last_at_ms, context_tokens) = newest?;
        return Some(PromptCache { last_at_ms, ttl_secs, context_tokens });
    }
    None
}

/// A subagent in a Claude session's folder: the agent id its file is named
/// by, and the worktree Claude made for it, when it made one.
struct ClaudeSpawn {
    id: String,
    worktree: Option<String>,
    /// Spawned by another subagent (`parentAgentId`), not the session.
    nested: bool,
}

/// The subagents in a Claude session's `folder`, by the tool call that
/// spawned each: `toolu_…` → its [`ClaudeSpawn`].
fn claude_spawned(folder: &Path) -> std::collections::HashMap<String, ClaudeSpawn> {
    let mut spawned = std::collections::HashMap::new();
    let Ok(entries) = std::fs::read_dir(folder) else {
        return spawned;
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        let Some(id) = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("agent-")?.strip_suffix(".meta.json"))
        else {
            continue;
        };
        // A few hundred bytes; anything past a record's cap is not Claude's.
        // Agent-written: never a link or a FIFO (gap 29).
        let Some(meta) = crate::services::home_io::read_record(&path).and_then(|text| serde_json::from_str::<Value>(&text).ok()) else {
            continue;
        };
        let text = |key: &str| meta.get(key).and_then(Value::as_str).filter(|value| !value.is_empty()).map(str::to_string);
        if let Some(call) = text("toolUseId") {
            let nested = text("parentAgentId").is_some() || meta.get("spawnDepth").and_then(Value::as_u64).is_some_and(|depth| depth > 1);
            spawned.insert(call, ClaudeSpawn { id: id.to_string(), worktree: text("worktreePath"), nested });
        }
    }
    spawned
}

/// The prompt `entries[drop]` answers when a cut of the first `drop` entries
/// leaves it out: the newest prompt before the cut, unless the first kept
/// entry is a prompt of its own.
pub(crate) fn prompt_cut_off(entries: &[TranscriptEntry], drop: usize) -> Option<Box<TranscriptEntry>> {
    if entries.get(drop).is_none_or(|first| first.kind == "prompt") {
        return None;
    }
    entries[..drop].iter().rev().find(|entry| entry.kind == "prompt").map(|entry| Box::new(entry.clone()))
}

/// How many of the session's `spawned` subagents (tokens) are missing from
/// `entries` — ones only the turns a truncated answer leaves out list.
pub(crate) fn agents_unlisted(entries: &[TranscriptEntry], spawned: &[String]) -> u32 {
    let listed: std::collections::HashSet<&str> = entries.iter().filter_map(|entry| entry.subagent.as_deref()).collect();
    let unlisted = spawned.iter().collect::<std::collections::HashSet<_>>().into_iter().filter(|token| !listed.contains(token.as_str())).count();
    u32::try_from(unlisted).unwrap_or(u32::MAX)
}

/// A spawned Codex thread as its parent's `agent` entry, at the moment it was
/// created: its task, and its role and nickname as the kind.
fn codex_agent_entry(child: &crate::services::codex_store::SpawnedThread) -> Option<TranscriptEntry> {
    let kind = [child.role.as_deref(), child.nickname.as_deref()]
        .into_iter()
        .flatten()
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    let mut entry = agent_entry(&child.task, Some(&kind), child.created_ms.map(crate::services::prompt_blame::epoch_ms_to_iso))?;
    entry.subagent = Some(subagent_token(&child.id));
    Some(entry)
}

/// Place `placed` among `entries` by time: each after the last entry that is
/// not later than it. One that predates what a tail read (`truncated`) kept is
/// dropped rather than shown at the top of turns it came long before.
pub(crate) fn insert_by_time(entries: &mut Vec<TranscriptEntry>, placed: Vec<TranscriptEntry>, truncated: bool) {
    fn epoch_ms(entry: &TranscriptEntry) -> Option<i64> {
        chrono::DateTime::parse_from_rfc3339(entry.at.as_deref()?).ok().map(|at| at.timestamp_millis())
    }
    let first = entries.iter().find_map(epoch_ms);
    for entry in placed {
        let Some(at) = epoch_ms(&entry) else {
            continue;
        };
        if truncated && first.is_none_or(|first| at < first) {
            continue;
        }
        let index = entries
            .iter()
            .rposition(|shown| epoch_ms(shown).is_some_and(|shown| shown <= at))
            .map_or(0, |index| index + 1);
        entries.insert(index, entry);
    }
}

/// Tokens Codex counts as the fixed cost of any conversation (instructions,
/// tools) and leaves out of its "context left" — the footer's own baseline.
const CODEX_BASELINE_TOKENS: i64 = 12_000;
/// A window this long or shorter is the session one; longer is the week.
const SESSION_WINDOW_MAX_MINUTES: i64 = 24 * 60;

/// The newest context and rate-limit figures in a Codex rollout's `lines`.
/// Each comes from the newest `token_count` event that carries it: an event
/// can hold the limits without the token counts, or the other way round.
pub(crate) fn codex_usage(lines: &[&str]) -> Option<TranscriptUsage> {
    let mut usage = TranscriptUsage::default();
    let mut limits_read = false;
    for line in lines.iter().rev() {
        if usage.context_left.is_some() && limits_read {
            break;
        }
        if !line.contains("\"token_count\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(payload) = value
            .get("payload")
            .filter(|p| p.get("type").and_then(Value::as_str) == Some("token_count"))
        else {
            continue;
        };
        if usage.context_left.is_none() {
            usage.context_left = payload.get("info").and_then(codex_context_left);
        }
        if !limits_read {
            if let Some(limits) = payload.get("rate_limits").filter(|l| l.is_object()) {
                limits_read = true;
                for (key, fallback_session) in [("primary", true), ("secondary", false)] {
                    let Some(window) = limits.get(key).filter(|w| w.is_object()) else {
                        continue;
                    };
                    let Some(used) = window.get("used_percent").and_then(Value::as_f64) else {
                        continue;
                    };
                    let reading = UsageWindow {
                        used: used.clamp(0.0, 100.0).round() as u8,
                        resets_at: window.get("resets_at").and_then(Value::as_u64),
                    };
                    let session = window
                        .get("window_minutes")
                        .and_then(Value::as_i64)
                        .map_or(fallback_session, |minutes| minutes <= SESSION_WINDOW_MAX_MINUTES);
                    let slot = if session { &mut usage.session } else { &mut usage.week };
                    slot.get_or_insert(reading);
                }
            }
        }
    }
    (usage != TranscriptUsage::default()).then_some(usage)
}

/// Codex's "context left": the last request's tokens against the model's
/// window, both less the baseline every conversation carries.
fn codex_context_left(info: &Value) -> Option<u8> {
    let window = info.get("model_context_window")?.as_i64()?;
    let used = info.get("last_token_usage")?.get("total_tokens")?.as_i64()?;
    if window <= CODEX_BASELINE_TOKENS {
        return None;
    }
    let effective = window - CODEX_BASELINE_TOKENS;
    let used = (used - CODEX_BASELINE_TOKENS).max(0);
    let left = (effective - used).max(0) as f64 / effective as f64 * 100.0;
    Some(left.clamp(0.0, 100.0).round() as u8)
}

/// The turns in `lines`, in order. Each answer record is an entry of its own:
/// Claude writes each message of a turn as a record, with the tool calls it
/// made in between, and the phone shows them as separate bubbles — joined
/// into one they ran together ("Let me check…" glued to the final answer).
/// Beside them, each Claude `Agent` call's entry index and call id, for the
/// caller to match to its subagent, and the shells it has started.
fn parse_entries(
    lines: &[&str],
    kind: TranscriptKind,
    sidechain: bool,
    codex_history: Option<(&Path, &str)>,
    steps: bool,
) -> (Vec<TranscriptEntry>, Vec<(usize, String)>, ShellCalls) {
    // Branches Claude left: nothing on them is in its conversation any more.
    let rewound = if kind == TranscriptKind::Claude && !sidechain { claude_rewound(lines) } else { Default::default() };
    let mut entries: Vec<TranscriptEntry> = Vec::new();
    let mut calls: Vec<(usize, String)> = Vec::new();
    // Shell calls since the last prompt, by call id: one an earlier turn
    // never got a result for (the CLI was killed mid-call) is not running.
    let mut shells: Vec<(String, RunningShell)> = Vec::new();
    // The same for every other tool call, by call id (a subagent's file has
    // none: its calls are not this session's screen).
    let mut tools: Vec<(String, WaitingTool)> = Vec::new();
    // Every shell call read, for a background one's command; the calls sent
    // to the background, with their output files; and those a notification
    // has since ended.
    let mut commands: std::collections::HashMap<String, RunningShell> = std::collections::HashMap::new();
    let mut backgrounded: Vec<(String, String)> = Vec::new();
    let mut ended = std::collections::HashSet::new();
    // Every shell call in order, for the Data tab's list.
    let mut ran: Vec<RunningShell> = Vec::new();
    // The tool calls that have their result: a spawn call without one is a
    // subagent still at work. A background spawn's result comes at once
    // (`async_launched`); what it does after is replayed in `agents`.
    let mut returned = std::collections::HashSet::new();
    let mut agents = BackgroundAgents::default();
    // The `Workflow` calls among `calls`, and the runs their results named.
    let mut workflows = std::collections::HashSet::new();
    let mut runs: std::collections::HashMap<String, WorkflowRun> = std::collections::HashMap::new();
    // Where the newest typed prompt's turn starts: a foreground spawn before
    // it that never got its result (the CLI was killed mid-call) is not at
    // work, as a shell from an earlier turn is not.
    let mut turn_start = 0;
    // Questions asked, by call id, until their result comes: the exchange is
    // one entry, placed where the result lands — the agent waits on it, so
    // nothing of its own comes in between.
    // A call still waiting at the end is the agent blocked on its own screen
    // (`blocking`): kept in ask order, dropped by the next typed prompt or an
    // interrupt notice (the CLI went on, or the call can never be answered).
    let mut asked: Vec<(String, Vec<AskedQuestion>, Option<String>)> = Vec::new();
    // Codex's async questions by call: their entry, written when asked, and
    // whether the turn they wait in is still going.
    let mut async_asks: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut async_open: Vec<String> = Vec::new();
    let mut unrecorded_turn = None;
    let history = std::cell::OnceCell::new();
    // With `steps`: each Claude or Copilot call's step entry, by call id,
    // until its result comes.
    let mut step_at: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for line in lines {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(mut value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if !rewound.is_empty() && value.get("uuid").and_then(Value::as_str).is_some_and(|uuid| rewound.contains(uuid)) {
            continue;
        }
        if sidechain {
            if let Some(record) = value.as_object_mut() {
                record.remove("isSidechain");
            }
        }
        if kind == TranscriptKind::Claude && steps {
            for (call, block) in steps::claude_results(&value) {
                if let Some(at) = step_at.remove(&call) {
                    steps::claude_result(&mut entries[at], block, &value);
                }
            }
        }
        if kind == TranscriptKind::Claude {
            for call in claude_tool_results(&value) {
                if let Some(pos) = asked.iter().position(|(asked_call, ..)| *asked_call == call) {
                    let (_, questions, at) = asked.remove(pos);
                    entries.extend(question_entry(questions, value.get("toolUseResult"), at));
                }
                tools.retain(|(tool_call, _)| *tool_call != call);
                returned.insert(call);
            }
            backgrounded.extend(claude_backgrounded(&value));
            ended.extend(claude_tasks_ended(line));
            agents.read(&value, line);
            runs.extend(claude_workflow_launch(&value));
        }
        if kind == TranscriptKind::Codex {
            if value["type"] == "event_msg" && value["payload"]["type"] == "task_started" {
                unrecorded_turn = value["payload"]["turn_id"].as_str().map(str::to_owned);
            }
            for (call, index, answer) in codex_async_replies(&value) {
                // One call may ask several; each is answered on its own.
                let mut answered = true;
                if let Some(entry) = async_asks.get(&call).and_then(|&at| entries.get_mut(at)) {
                    answer_async_question(entry, index, answer);
                    answered = entry.questions.iter().all(|question| question.answer.is_some());
                }
                if answered {
                    async_open.retain(|open| *open != call);
                }
            }
            if codex_turn_ended(&value) {
                async_open.clear();
            }
            if let Some((call, questions)) = codex_async_ask(&value) {
                let at = value.get("timestamp").and_then(Value::as_str).map(str::to_string);
                if let Some(entry) = transcript_entry("answer", &asked_text(&questions), at) {
                    async_asks.insert(call.clone(), entries.len());
                    async_open.push(call);
                    // Bounded like Claude's asks: the reply's `retain` above
                    // must not rescan an unbounded list per record.
                    if async_open.len() > MAX_WALK_ASKS {
                        async_open.remove(0);
                    }
                    entries.push(TranscriptEntry { questions, ..entry });
                }
            }
        }
        let records = match kind {
            TranscriptKind::Claude => claude_records(&value, sidechain),
            TranscriptKind::Codex => codex_entry(&value).map(|(role, raw)| Record::Turn(role, raw)).into_iter().collect(),
            TranscriptKind::Copilot => copilot_records(&value),
        };
        let at = value
            .get("timestamp")
            .and_then(Value::as_str)
            .map(str::to_string);
        let typed = matches!(value.get("type").and_then(Value::as_str), Some("user" | "user.message"));
        // A record's blocks come thinking, words, calls: the reasoning goes
        // before what the record says, its calls after.
        if steps && kind == TranscriptKind::Claude {
            entries.extend(steps::claude_thinking(&value, at.as_deref()));
        }
        if kind == TranscriptKind::Copilot {
            if let Some(call) = crate::services::copilot_session::finished_call(&value) {
                returned.insert(call.to_string());
            }
        }
        if kind == TranscriptKind::Copilot && steps {
            if let Some(at) = steps::copilot_finished(&value).and_then(|call| step_at.remove(&call)) {
                steps::copilot_result(&mut entries[at], &value);
            }
        }
        let said_from = entries.len();
        for record in records {
            match record {
                Record::Turn(role, raw) => {
                    if role == "prompt" {
                        unrecorded_turn = None;
                    }
                    // Codex takes an open async question out of its queue at any
                    // other prompt, one steered into the turn included.
                    if kind == TranscriptKind::Codex && role == "prompt" {
                        async_open.clear();
                    }
                    if typed && role == "prompt" {
                        shells.clear();
                        tools.clear();
                        asked.clear();
                        turn_start = entries.len();
                    }
                    if role == "interrupted" {
                        let turn = unrecorded_turn.take();
                        if let (Some(turn), Some((home, thread)), Some(ts)) = (turn, codex_history, value["payload"]["started_at"].as_i64()) {
                            if value["payload"]["turn_id"].as_str() == Some(&turn) {
                                let rows = history.get_or_init(|| codex_input_history(home, thread));
                                if let Some(Some(prompt)) = rows.as_ref().and_then(|rows| rows.get(&ts)) {
                                    let sent_at = chrono::DateTime::from_timestamp(ts, 0).map(|time| time.to_rfc3339());
                                    entries.extend(transcript_entry("prompt", prompt, sent_at));
                                }
                            }
                        }
                        asked.clear();
                        tools.clear();
                    }
                    let before = entries.len();
                    entries.extend(transcript_entry(role, &raw, at.clone()));
                    note_answer_model(&mut entries, before, &value, kind, sidechain);
                }
                Record::CommandArgs(raw) => {
                    // Only onto the bare command its warning just recorded
                    // (that prompt, then Claude's answer).
                    let Some(args) = clean_text(&raw) else { continue };
                    let len = entries.len();
                    if len >= 2 && entries[len - 1].kind == "answer" && entries[len - 1].text.starts_with("Unknown command: /") {
                        let prompt = &mut entries[len - 2];
                        if prompt.kind == "prompt" && prompt.text.starts_with('/') && !prompt.text.contains(char::is_whitespace) {
                            prompt.text = format!("{} {args}", prompt.text);
                            bound_entry(prompt, MAX_PROMPT_CHARS);
                        }
                    }
                }
                Record::CommandSetting { command, value } => {
                    // Only onto that command, recorded just before it.
                    if let Some(prompt) = entries.last_mut().filter(|entry| {
                        entry.kind == "prompt" && entry.text.split_whitespace().next() == Some(command)
                    }) {
                        prompt.setting = Some(value);
                    }
                }
                Record::Shell { call, mut shell } => {
                    shell.at = at.clone();
                    commands.insert(call.clone(), shell.clone());
                    ran.push(shell.clone());
                    // Bounded as the walk goes: a long session's file must
                    // not hold every command it ever ran in memory twice.
                    if ran.len() >= MAX_SHELLS_RUN * 2 {
                        ran.drain(..MAX_SHELLS_RUN);
                    }
                    shells.push((call, shell));
                }
                Record::Tool { call, mut tool } => {
                    if !sidechain {
                        tool.at = at.clone();
                        tools.retain(|(tool_call, _)| *tool_call != call);
                        tools.push((call, tool));
                        // The file is the agent's: a hostile tail of unique
                        // calls must not make every record rescan them all.
                        tools.drain(..tools.len().saturating_sub(MAX_WALK_TOOLS));
                    }
                }
                Record::Plan(raw) => {
                    let before = entries.len();
                    entries.extend(transcript_entry("answer", &raw, at.clone()).map(|entry| TranscriptEntry { plan: true, ..entry }));
                    note_answer_model(&mut entries, before, &value, kind, sidechain);
                }
                Record::Question { call, questions } => {
                    // A subagent's own file: its questions are not this
                    // session's screen.
                    if !sidechain {
                        asked.retain(|(asked_call, ..)| *asked_call != call);
                        asked.push((call, questions, at.clone()));
                        asked.drain(..asked.len().saturating_sub(MAX_WALK_ASKS));
                    }
                }
                Record::Workflow { call, title } => {
                    if let Some(mut entry) = agent_entry(&title, Some("workflow"), at.clone()) {
                        entry.workflow = true;
                        workflows.insert(call.clone());
                        calls.push((entries.len(), call));
                        entries.push(entry);
                    }
                }
                Record::Spawn { call, task, kind } => {
                    if let Some(mut entry) = agent_entry(&task, kind.as_deref(), at.clone()) {
                        // Where the session was when it spawned it; a
                        // worktree of its own replaces this once matched.
                        entry.cwd = value.get("cwd").and_then(Value::as_str).filter(|cwd| !cwd.is_empty()).map(str::to_string);
                        calls.push((entries.len(), call));
                        entries.push(entry);
                    }
                }
            }
        }
        steps::mark_ended(&mut entries, said_from, &value, kind);
        if steps {
            match kind {
                TranscriptKind::Claude => {
                    for (call, entry) in steps::claude_calls(&value, at.as_deref()) {
                        step_at.insert(call, entries.len());
                        entries.push(entry);
                    }
                }
                TranscriptKind::Codex => entries.extend(steps::codex_item(&value)),
                TranscriptKind::Copilot => {
                    if let Some((call, entry)) = steps::copilot_call(&value, at.as_deref()) {
                        step_at.insert(call, entries.len());
                        entries.push(entry);
                    }
                }
            }
        }
    }
    // A call with no result is at work in the turn going on; one an earlier
    // turn never got a result for (the CLI was killed mid-call) is not.
    for at in step_at.into_values() {
        entries[at].running = at >= turn_start;
    }
    for (index, call) in &calls {
        // A workflow's handle is its run's, known from the launch result.
        if let Some(run) = workflows.contains(call).then(|| runs.get(call)).flatten() {
            let entry = &mut entries[*index];
            entry.subagent = Some(subagent_token(&run.run));
            let titled = agent_entry(run.summary.as_deref().unwrap_or(&entry.text), run.name.as_deref().or(entry.role.as_deref()), None);
            if let Some(titled) = titled {
                (entry.text, entry.cut, entry.role) = (titled.text, titled.cut, titled.role);
            }
        }
        let background = agents.at_work.get(call).copied();
        let finished = background.map_or_else(|| returned.contains(call), |at_work| !at_work);
        entries[*index].running = !finished && (background.is_some() || *index >= turn_start);
        entries[*index].finished = finished;
        entries[*index].background = background.is_some();
    }
    for call in &async_open {
        if let Some(entry) = async_asks.get(call).and_then(|&at| entries.get_mut(at)) {
            entry.asking = true;
        }
    }
    for (_, questions, at) in asked {
        entries.extend(waiting_question_entry(questions, at));
    }
    let mut tools: Vec<WaitingTool> = tools.into_iter().filter(|(call, _)| !returned.contains(call)).map(|(_, tool)| tool).collect();
    tools.drain(..tools.len().saturating_sub(MAX_WAITING_TOOLS));
    let waiting = shells.into_iter().filter(|(call, _)| !returned.contains(call)).map(|(_, shell)| shell).collect();
    let background = backgrounded
        .into_iter()
        .filter(|(call, _)| !ended.contains(call))
        .filter_map(|(call, output)| Some((RunningShell { background: true, ..commands.remove(&call)? }, output)))
        .collect();
    if kind == TranscriptKind::Claude && !sidechain {
        mark_model_changes(&mut entries);
    }
    (entries, calls, ShellCalls { waiting, tools, background, ran: newest_shells(ran) })
}

/// The model of the Claude answer record `value`, onto the answer entry
/// `entries[before..]` just made from it. Every answer carries it until
/// [`mark_model_changes`] keeps only the one worth a chip.
fn note_answer_model(entries: &mut [TranscriptEntry], before: usize, value: &Value, kind: TranscriptKind, sidechain: bool) {
    if kind != TranscriptKind::Claude || sidechain {
        return;
    }
    let model = value.pointer("/message/model").and_then(Value::as_str).and_then(agent_session::clean_model_name);
    if let Some(entry) = entries.get_mut(before).filter(|entry| entry.kind == "answer") {
        entry.model = model;
    }
}

/// Leave [`TranscriptEntry::model`] on a turn's final answer only where the
/// model differs from the turn before's: the first turn read has nothing to
/// differ from, and a `/model` divider between the two turns (a prompt
/// holding the setting it left) already says the switch, so that turn's
/// answer says nothing again.
fn mark_model_changes(entries: &mut [TranscriptEntry]) {
    let mut previous: Option<String> = None;
    let mut divider = false;
    let mut last: Option<usize> = None;
    for index in 0..=entries.len() {
        let prompt = entries.get(index).is_some_and(|entry| entry.kind == "prompt");
        if index == entries.len() || prompt {
            if let Some(done) = last.take() {
                let model = entries[done].model.clone();
                if divider || previous.is_none() || model == previous {
                    entries[done].model = None;
                }
                previous = model;
                divider = false;
            }
        }
        let Some(entry) = entries.get(index) else { break };
        if prompt {
            divider |= entry.setting.is_some() && entry.text.split_whitespace().next() == Some("/model");
        } else if entry.kind == "answer" && entry.model.is_some() {
            if let Some(earlier) = last.replace(index) {
                entries[earlier].model = None;
            }
        }
    }
}

/// The newest of `ran` that [`AgentTranscript::shells_run`] carries: at most
/// [`MAX_SHELLS_RUN`], their command lines within [`MAX_SHELLS_RUN_CHARS`]
/// together, oldest first.
fn newest_shells(mut ran: Vec<RunningShell>) -> Vec<RunningShell> {
    ran.drain(..ran.len().saturating_sub(MAX_SHELLS_RUN));
    let mut chars = 0;
    let keep = ran
        .iter()
        .rev()
        .take_while(|shell| {
            chars += shell.command.chars().count();
            chars <= MAX_SHELLS_RUN_CHARS
        })
        .count();
    ran.drain(..ran.len() - keep);
    ran
}

/// Claude's background subagents (`Agent` calls whose result is only the
/// launch, `async_launched`), replayed in record order: launched, each is at
/// work until a task notification says it stopped. Notifications name the
/// call (`<tool-use-id>`) or only the agent (`<task-id>`, on a later stop —
/// or with the id of the `SendMessage` that resumed it); one that "may be
/// interim" stopped with background work of its own still running, and works
/// on until its hand-back message brings the final report. A `SendMessage` to
/// a stopped one resumes it, until its next notification. A notification is recorded more than once (queued,
/// delivered, absorbed): each counts once, where it is first read, so a copy
/// delivered after a resume does not end it again.
#[derive(Default)]
struct BackgroundAgents {
    /// By spawn call: whether it is at work.
    at_work: std::collections::HashMap<String, bool>,
    /// The spawn call of each agent id.
    calls: std::collections::HashMap<String, String>,
    seen: std::collections::HashSet<String>,
}

impl BackgroundAgents {
    fn read(&mut self, value: &Value, line: &str) {
        if let Some((call, agent)) = claude_async_launched(value) {
            self.at_work.insert(call.clone(), true);
            if let Some(agent) = agent {
                self.calls.insert(agent, call);
            }
        }
        for agent in claude_messaged(value) {
            if let Some(at_work) = self.calls.get(&agent).and_then(|call| self.at_work.get_mut(call)) {
                *at_work = true;
            }
        }
        for note in claude_task_notes(line) {
            if !self.seen.insert(note.text.to_string()) || !note.ends || note.interim {
                continue;
            }
            // A resumed agent's notifications name the `SendMessage` call
            // that resumed it, not its spawn: those end it by its task id.
            let call = note
                .call
                .filter(|call| self.at_work.contains_key(call))
                .or_else(|| self.calls.get(note.task.as_deref()?).cloned());
            if let Some(at_work) = call.and_then(|call| self.at_work.get_mut(&call)) {
                *at_work = false;
            }
        }
        // Its final report, handed back as a message, ends an agent that only
        // stopped "interim" — no later notification comes for it.
        for (agent, text) in claude_handbacks(line) {
            if !self.seen.insert(text.to_string()) {
                continue;
            }
            if let Some(at_work) = self.calls.get(&agent).and_then(|call| self.at_work.get_mut(call)) {
                *at_work = false;
            }
        }
    }
}

/// The subagent hand-backs in a raw Claude record — `<agent-message
/// from="<agent id>">` carrying `[Subagent hand-back]`, a subagent's final
/// report — queued or delivered: the agent id, and the whole message.
fn claude_handbacks(line: &str) -> Vec<(String, &str)> {
    line.split("<agent-message from=")
        .skip(1)
        .filter_map(|message| {
            let text = message.split("</agent-message>").next()?;
            if !text.contains("[Subagent hand-back]") {
                return None;
            }
            let id = text.trim_start_matches(['\\', '"']);
            let id = &id[..id.find(['\\', '"'])?];
            Some((id.to_string(), text))
        })
        .collect()
}

/// The spawn call a Claude `user` record says went to the background
/// (`toolUseResult.status` `async_launched`): its result is only the launch.
/// With the agent id its notifications and messages name it by.
fn claude_async_launched(value: &Value) -> Option<(String, Option<String>)> {
    let result = value.get("toolUseResult")?;
    if result.get("status").and_then(Value::as_str) != Some("async_launched") && result.get("isAsync").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let agent = result.get("agentId").and_then(Value::as_str).map(str::to_string);
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return None;
    };
    let result = blocks.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))?;
    Some((result.get("tool_use_id")?.as_str()?.to_string(), agent))
}

/// Whom a Claude `assistant` record's `SendMessage` calls write to (`to`).
fn claude_messaged(value: &Value) -> Vec<String> {
    if value.get("type").and_then(Value::as_str) != Some("assistant") {
        return Vec::new();
    }
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_use") && b.get("name").and_then(Value::as_str) == Some("SendMessage"))
        .filter_map(|b| b.get("input")?.get("to")?.as_str().map(str::to_string))
        .collect()
}

/// A Claude `user` record's shell results that went to the background
/// (`toolUseResult.backgroundTaskId`): the call, and the output file the
/// result names — `<…>/<task id>.output`, written to while it runs. The
/// record's `backgroundOutputPath` names it where the CLI writes one;
/// otherwise the result's text does: a POSIX path, or on Windows a drive
/// path (`C:\…\tasks\<id>.output`), which may hold spaces.
fn claude_backgrounded(value: &Value) -> Option<(String, String)> {
    let result_meta = value.get("toolUseResult")?;
    // A fixed shape (gap 182): the id is a file name's stem, never a paragraph.
    let task = result_meta.get("backgroundTaskId")?.as_str().filter(|id| steps::call_id_ok(id))?;
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return None;
    };
    let result = blocks.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))?;
    let call = result.get("tool_use_id")?.as_str()?;
    let name = format!("{task}.output");
    let names_task = |path: &str| path.strip_suffix(&name).is_some_and(|dir| dir.ends_with(['/', '\\']));
    if let Some(path) = result_meta.get("backgroundOutputPath").and_then(Value::as_str).filter(|path| names_task(path)) {
        return Some((call.to_string(), path.to_string()));
    }
    let text = match result.get("content")? {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"),
        _ => return None,
    };
    let bytes = text.as_bytes();
    // One pass however many matches the text holds (gap 182): where the word
    // and the last drive path (`X:\` starting a word) before a match began.
    let (mut seen, mut word, mut drive) = (0, 0, None);
    let output = text.match_indices(&name).find_map(|(at, _)| {
        for (i, c) in text[seen..at].char_indices().map(|(i, c)| (seen + i, c)) {
            if c.is_whitespace() {
                word = i + c.len_utf8();
            } else if c.is_ascii_alphabetic() && bytes.get(i + 1) == Some(&b':') && matches!(bytes.get(i + 2), Some(b'\\' | b'/')) && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
                drive = Some(i);
            }
        }
        seen = at;
        let head = &text[..at + name.len()];
        let from = if head[word..].starts_with('/') { word } else { drive? };
        // No longer than a path can be (`PATH_MAX`).
        (names_task(head) && head.len() - from <= 4096).then(|| &head[from..])
    })?;
    Some((call.to_string(), output.to_string()))
}

/// One `<task-notification>` in a raw Claude record: the call it names
/// (`<tool-use-id>`, absent on an agent's later stops), the task
/// (`<task-id>`), whether its status ends the task — every one but
/// `starting` (`completed`, `failed`, `killed`, `stopped`) — and whether its
/// note says the result "may be interim". `text` is the whole notification.
struct TaskNote<'a> {
    call: Option<String>,
    task: Option<String>,
    ends: bool,
    interim: bool,
    text: &'a str,
}

/// The `<task-notification>`s in a raw Claude record — queued, delivered as
/// a prompt, or absorbed mid-turn.
fn claude_task_notes(line: &str) -> Vec<TaskNote<'_>> {
    let tag = |text: &str, name: &str| -> Option<String> {
        let open = format!("<{name}>");
        let start = text.find(&open)? + open.len();
        let end = text[start..].find(&format!("</{name}>"))?;
        Some(text[start..start + end].to_string())
    };
    line.split("<task-notification>")
        .skip(1)
        .filter_map(|note| {
            let text = note.split("</task-notification>").next()?;
            let status = tag(text, "status")?;
            Some(TaskNote {
                call: tag(text, "tool-use-id").filter(|call| call.starts_with("toolu_")),
                task: tag(text, "task-id"),
                ends: status != "starting",
                interim: text.contains("may be interim"),
                text,
            })
        })
        .collect()
}

/// The background calls a raw Claude record says have ended: each
/// notification that names its call and ends it (`claude_task_notes`).
fn claude_tasks_ended(line: &str) -> Vec<String> {
    claude_task_notes(line).into_iter().filter(|note| note.ends).filter_map(|note| note.call).collect()
}

/// Which of `outputs` some process still holds open — a background shell
/// writes its output file until it exits, and a CLI that quit took its
/// shells with it without a notification. Read off `/proc/<pid>/fd`, whose
/// links name the file as the process sees it — the path its CLI wrote down,
/// inside a fence or a container too. Those links are resolved paths, though:
/// when the path written down runs through a symlink (a symlinked `$TMPDIR`
/// or home), its real path is matched as well. Elsewhere nothing is known to
/// run.
///
/// The pids come from the shared process table (`services::proc_table`, at
/// most a second old) rather than a walk of their own, shells first: the
/// holder of a running shell's output is the Bash tool's wrapper shell, so
/// while the shells still run the look ends there; every other process is
/// still looked at before an output is called closed (a command that
/// `exec`ed out of its shell holds it too). The fds are read live, so only a
/// process the table does not list yet can hold what the look missed — and a
/// read the transcript watch fires on the record that started a shell comes
/// within a second of that start: before an output is called closed, the
/// processes a fresh walk adds are looked at too.
///
/// On Windows there is no `/proc`, but an open handle holds a sharing mode:
/// the shell writing an output keeps it open for writing until it exits
/// ([`outputs_held_for_writing`]).
fn running_outputs(outputs: &[&str]) -> std::collections::HashSet<String> {
    use crate::services::proc_table;
    let mut open = std::collections::HashSet::new();
    if outputs.is_empty() {
        return open;
    }
    if cfg!(windows) {
        return outputs_held_for_writing(outputs);
    }
    if !cfg!(target_os = "linux") {
        return open;
    }
    // Each output under the name it was written down as and, where that runs
    // through a symlink, under its real path too — the one an fd link shows.
    let mut names: Vec<(std::ffi::OsString, &str)> = Vec::new();
    for output in outputs {
        names.push(((*output).into(), *output));
        if let Ok(real) = std::fs::canonicalize(output) {
            if real.as_os_str() != std::ffi::OsStr::new(output) {
                names.push((real.into_os_string(), *output));
            }
        }
    }
    let table = proc_table::snapshot();
    let is_shell = |comm: &str| matches!(comm, "bash" | "sh" | "dash" | "zsh" | "fish" | "ksh" | "mksh");
    let (shells, rest): (Vec<_>, Vec<_>) = table.procs().partition(|p| is_shell(&p.comm));
    if holders_of(shells.into_iter().chain(rest).map(|p| p.pid), &names, outputs.len(), &mut open) {
        return open;
    }
    let fresh = proc_table::snapshot_within(std::time::Duration::ZERO);
    let new = fresh
        .procs()
        .filter(|p| table.get(p.pid).is_none_or(|seen| seen.start != p.start))
        .map(|p| p.pid);
    holders_of(new, &names, outputs.len(), &mut open);
    open
}

/// Which of `outputs` some process holds open for writing, on Windows: an
/// open asking for read access that refuses to share write access fails
/// with a sharing violation exactly while a writer's handle is open — the
/// background shell's, inherited by whatever it runs (measured 2026-12-15 on
/// Windows 11: held while the shell ran, free once it ended or was stopped). A
/// reader's handle (the CLI tailing the output) shares reading and does not
/// count. The paths come from a file the agent writes, so only a regular
/// file on a drive path (`X:\…\<id>.output`) is opened: never a share
/// (`\\host\…`, which would reach the network) or a device.
#[cfg(windows)]
fn outputs_held_for_writing(outputs: &[&str]) -> std::collections::HashSet<String> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_SHARE_DELETE: u32 = 0x4;
    const ERROR_SHARING_VIOLATION: i32 = 32;
    let on_a_drive = |path: &str| {
        let bytes = path.as_bytes();
        bytes.len() > 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/')
    };
    outputs
        .iter()
        .filter(|output| on_a_drive(output) && output.ends_with(".output"))
        .filter(|output| std::fs::symlink_metadata(output).is_ok_and(|meta| meta.is_file()))
        .filter(|output| {
            std::fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
                .open(output)
                .is_err_and(|err| err.raw_os_error() == Some(ERROR_SHARING_VIOLATION))
        })
        .map(|output| output.to_string())
        .collect()
}

#[cfg(not(windows))]
fn outputs_held_for_writing(_outputs: &[&str]) -> std::collections::HashSet<String> {
    std::collections::HashSet::new()
}

/// Add to `open` each output one of `pids` holds open under one of its
/// `names` (an fd link → the output it names); true once all `wanted` are.
fn holders_of(
    pids: impl Iterator<Item = u32>,
    names: &[(std::ffi::OsString, &str)],
    wanted: usize,
    open: &mut std::collections::HashSet<String>,
) -> bool {
    for pid in pids {
        if open.len() == wanted {
            break;
        }
        let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else {
            continue;
        };
        for fd in fds.flatten() {
            if let Ok(target) = std::fs::read_link(fd.path()) {
                if let Some((_, output)) = names.iter().find(|(name, _)| target.as_os_str() == name) {
                    open.insert(output.to_string());
                }
            }
        }
    }
    open.len() == wanted
}

/// The tool calls a Claude `user` record carries the results of.
fn claude_tool_results(value: &Value) -> Vec<String> {
    if value.get("type").and_then(Value::as_str) != Some("user") {
        return Vec::new();
    }
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
        .filter_map(|b| b.get("tool_use_id").and_then(Value::as_str).map(str::to_string))
        .collect()
}

/// What one record contributes.
enum Record {
    /// A prompt or an answer.
    Turn(&'static str, String),
    /// The words typed after a command Claude refused as unknown, recorded
    /// apart from it ([`claude_unknown_command`]): they join that prompt.
    CommandArgs(String),
    /// What the slash command `command` (`/model`) just recorded left set
    /// ([`claude_command_setting`]): it joins that command's prompt.
    CommandSetting { command: &'static str, value: String },
    /// A plan put up for approval: an answer, marked as the plan.
    Plan(String),
    /// A subagent spawned by tool call `call`, sent to do `task`.
    Spawn { call: String, task: String, kind: Option<String> },
    /// A `Workflow` run started by tool call `call`, titled `title`.
    Workflow { call: String, title: String },
    /// A tool call other than a shell, a question or a spawn's own record.
    Tool { call: String, tool: WaitingTool },
    /// A shell command started by tool call `call`.
    Shell { call: String, shell: RunningShell },
    /// Questions put to the user by tool call `call`, not yet answered.
    Question { call: String, questions: Vec<AskedQuestion> },
}

/// A subagent's entry: its task as one bounded line, its kind beside it.
/// `None` when neither says anything.
pub(crate) fn agent_entry(task: &str, kind: Option<&str>, at: Option<String>) -> Option<TranscriptEntry> {
    let line = |raw: &str, bound: usize| -> Option<(String, bool)> {
        let text = clean_text(raw)?.split_whitespace().collect::<Vec<_>>().join(" ");
        let cut = text.chars().count() > bound;
        Some((if cut { text.chars().take(bound).collect() } else { text }, cut))
    };
    let (text, cut) = line(task, MAX_AGENT_CHARS).unwrap_or_default();
    let role = kind.and_then(|kind| line(kind, MAX_ROLE_CHARS)).map(|(role, _)| role);
    if text.is_empty() && role.is_none() {
        return None;
    }
    Some(TranscriptEntry { kind: "agent".to_string(), text, at, cut, role, ..Default::default() })
}

/// One turn as the phone shows it: `raw` cleaned (`clean_text`) and cut at
/// its kind's bound. `None` when nothing is left to show. Shared by every
/// reader, whatever the agent keeps its conversation in.
pub(crate) fn transcript_entry(role: &str, raw: &str, at: Option<String>) -> Option<TranscriptEntry> {
    let bound = if matches!(role, "answer" | "thinking") { MAX_ANSWER_CHARS } else { MAX_PROMPT_CHARS };
    let mut entry = TranscriptEntry {
        kind: role.to_string(),
        text: clean_text(raw)?,
        at,
        ..Default::default()
    };
    bound_entry(&mut entry, bound);
    Some(entry)
}

/// Cut `entry.text` at `bound` characters, marking the cut.
fn bound_entry(entry: &mut TranscriptEntry, bound: usize) {
    if entry.text.chars().count() > bound {
        entry.text = entry.text.chars().take(bound).collect();
        entry.cut = true;
    }
}

/// The text fit to show: line endings normalized, control characters other
/// than the line break and the tab dropped, trimmed. Empty is no entry.
fn clean_text(raw: &str) -> Option<String> {
    let text: String = raw
        .replace("\r\n", "\n")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// A Claude record as turns: a `user` record that is a prompt (the same
/// reading the last-prompt line makes — tool results, meta notes and
/// reminders are not), a slash command a `local_command` system record holds,
/// a prompt the user queued mid-turn (the prompt chart's
/// reading), or an `assistant` record's text blocks, the plan its
/// `ExitPlanMode` call put up, the subagents its `Agent` calls spawned and
/// the questions its `AskUserQuestion` calls asked. Thinking and other tool-use blocks are stepped over, as is a sidechain (a
/// subagent's) record, and a `<synthetic>` one Claude writes for itself
/// ("No response requested." on a resume) unless it reports an API error.
fn claude_records(value: &Value, subagent_file: bool) -> Vec<Record> {
    let sidechain = value.get("isSidechain").and_then(Value::as_bool) == Some(true);
    let placeholder = value.pointer("/message/model").and_then(Value::as_str) == Some("<synthetic>")
        && value.get("isApiErrorMessage").and_then(Value::as_bool) != Some(true);
    match value.get("type").and_then(Value::as_str) {
        // Esc mid-turn: Claude notes it as a user record of its own words.
        Some("user") => claude_interrupt(value)
            .map(|text| Record::Turn("interrupted", text))
            .or_else(|| agent_session::claude_prompt_in_record(value).map(|text| Record::Turn("prompt", text)))
            .or_else(|| claude_command_setting(value))
            .into_iter()
            .collect(),
        // A slash command typed at the prompt, as current releases record it,
        // or one Claude refused as unknown.
        Some("system") if !sidechain => match agent_session::claude_local_command(value) {
            Some(text) => vec![Record::Turn("prompt", text)],
            None => match claude_command_setting(value) {
                Some(setting) => vec![setting],
                None => claude_unknown_command(value),
            },
        },
        // A prompt typed while Claude was working lives only here.
        Some("attachment") if !sidechain => agent_session::claude_queued_prompt(value)
            .map(|text| Record::Turn("prompt", text))
            .into_iter()
            .collect(),
        Some("assistant") if !sidechain && !placeholder => {
            let Some(content) = value.get("message").and_then(|m| m.get("content")) else {
                return Vec::new();
            };
            let (text, tools) = match content {
                Value::String(text) => (text.clone(), Vec::new()),
                Value::Array(blocks) => (
                    blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|b| b.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n\n"),
                    blocks
                        .iter()
                        .flat_map(|b| {
                            let specific = claude_plan(b)
                                .or_else(|| claude_spawn(b))
                                .or_else(|| claude_workflow(b))
                                .or_else(|| claude_shell(b))
                                .or_else(|| claude_question(b))
                                .or_else(|| subagent_file.then(|| claude_handback_answer(b)).flatten());
                            claude_tool(b).into_iter().chain(specific)
                        })
                        .collect(),
                ),
                _ => return Vec::new(),
            };
            let text = text.trim();
            (!text.is_empty())
                .then(|| Record::Turn("answer", text.to_string()))
                .into_iter()
                .chain(tools)
                .collect()
        }
        _ => Vec::new(),
    }
}

/// The confirmation Claude writes when a `/model` or `/effort` is answered
/// (`<local-command-stdout>Set model to `Fable 5.2``), as the setting it
/// names. Older releases write it as a `user` record, current ones as a
/// `local_command` system record.
fn claude_command_setting(value: &Value) -> Option<Record> {
    if let Some(model) = agent_session::claude_model_switch_label(value) {
        return Some(Record::CommandSetting { command: "/model", value: model });
    }
    claude_effort_switch(value).map(|level| Record::CommandSetting { command: "/effort", value: level })
}

/// Claude can write a subagent's final report as the input to this tool
/// instead of a text block. Read it from the subagent's own conversation.
fn claude_handback_answer(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("SubagentHandback")
    {
        return None;
    }
    Some(Record::Turn("answer", block.pointer("/input/message")?.as_str()?.to_string()))
}

/// The records on branches Claude abandoned, by uuid. Claude chains its
/// records by `parentUuid` and shows the chain that ends in the newest one.
/// When it takes a prompt back — an Esc before the turn answered puts the
/// words back in its input box, unsent (2.1.318) — or the user rewinds to an
/// earlier prompt, the next prompt hangs from the record the earlier prompt
/// hung from. Everything under that earlier prompt is then off the
/// conversation, and a chat that showed it would claim the agent had it.
fn claude_rewound(lines: &[&str]) -> std::collections::HashSet<String> {
    use std::collections::{HashMap, HashSet};
    #[derive(Deserialize)]
    struct Link {
        uuid: Option<String>,
        #[serde(rename = "parentUuid")]
        parent: Option<String>,
    }
    let mut dead: HashSet<String> = HashSet::new();
    // The prompt hanging from each parent: a later one from the same parent
    // leaves it. Only prompt lines are parsed whole here.
    let mut prompt_under: HashMap<String, String> = HashMap::new();
    for line in lines {
        if !line.contains("\"type\":\"user\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else { continue };
        if claude_interrupt(&value).is_some() || agent_session::claude_prompt_in_record(&value).is_none() {
            continue;
        }
        let (Some(uuid), Some(parent)) = (value.get("uuid").and_then(Value::as_str), value.get("parentUuid").and_then(Value::as_str)) else {
            continue;
        };
        if let Some(earlier) = prompt_under.insert(parent.to_string(), uuid.to_string()) {
            dead.insert(earlier);
        }
    }
    if dead.is_empty() {
        return dead;
    }
    // A record is written after its parent: one pass in file order carries
    // the mark down each dead branch.
    for line in lines {
        let Ok(link) = serde_json::from_str::<Link>(line.trim()) else { continue };
        if let (Some(uuid), Some(parent)) = (link.uuid, link.parent) {
            if dead.contains(&parent) {
                dead.insert(uuid);
            }
        }
    }
    dead
}

/// A slash command Claude refused as unknown (2.1.323): it runs nothing and
/// records no prompt, only its own warning — an `informational` system record
/// `Unknown command: /simplity. Did you mean /simplify?` and, when words
/// followed the command, a second one `Args from unknown skill: <words>`. The
/// first becomes the command's prompt with Claude's words as the answer, the
/// second the prompt's words ([`Record::CommandArgs`]), so the chat shows what
/// was typed and why nothing came of it instead of waiting for a turn.
fn claude_unknown_command(value: &Value) -> Vec<Record> {
    if value.get("subtype").and_then(Value::as_str) != Some("informational") {
        return Vec::new();
    }
    let Some(text) = value.get("content").and_then(Value::as_str).map(str::trim) else {
        return Vec::new();
    };
    if let Some(args) = text.strip_prefix("Args from unknown skill:") {
        return vec![Record::CommandArgs(args.trim().to_string())];
    }
    let Some(rest) = text.strip_prefix("Unknown command: /") else {
        return Vec::new();
    };
    let name: String = rest.chars().take_while(|c| !c.is_whitespace() && *c != '.').collect();
    if name.is_empty() {
        return Vec::new();
    }
    vec![Record::Turn("prompt", format!("/{name}")), Record::Turn("answer", text.to_string())]
}

/// The notice Claude writes when the user cuts a turn off —
/// `[Request interrupted by user]`, `… for tool use]` — as a string or as a
/// lone text block of a `user` record. `None` for anything else.
fn claude_interrupt(value: &Value) -> Option<String> {
    if value.get("isMeta").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let text = match value.pointer("/message/content")? {
        Value::String(text) => text.as_str(),
        Value::Array(blocks) => match blocks.as_slice() {
            [block] if block.get("type").and_then(Value::as_str) == Some("text") => block.get("text")?.as_str()?,
            _ => return None,
        },
        _ => return None,
    };
    let text = text.trim();
    (text.starts_with("[Request interrupted") && text.ends_with(']')).then(|| text.to_string())
}

/// What one Copilot event adds to the conversation: a prompt, an answer, a
/// shell it started (`bash`) or a subagent it spawned (`task`).
fn copilot_records(value: &Value) -> Vec<Record> {
    use crate::services::copilot_session as copilot;
    if let Some(text) = copilot::prompt_in_record(value) {
        return vec![Record::Turn("prompt", text)];
    }
    if let Some(text) = copilot::answer_in_record(value) {
        return vec![Record::Turn("answer", text)];
    }
    if let Some((call, task, kind)) = copilot::spawn_in_record(value) {
        return vec![Record::Spawn { call, task, kind: Some(kind.unwrap_or_else(|| "general-purpose".to_string())) }];
    }
    if let Some((call, command, description)) = copilot::shell_in_record(value) {
        let Some(raw) = clean_text(&command) else { return Vec::new() };
        let cut = raw.chars().count() > MAX_SHELL_CHARS;
        let command = if cut { raw.chars().take(MAX_SHELL_CHARS).collect() } else { raw };
        let description = description
            .as_deref()
            .and_then(clean_text)
            .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_SHELL_DESCRIPTION_CHARS).collect());
        return vec![Record::Shell { call, shell: RunningShell { command, description, cut, ..Default::default() } }];
    }
    Vec::new()
}

/// Any `tool_use` block but a shell's (`shells`) and a question's (`blocking`
/// entry): the tool and, for the file tools and `WebFetch`, what it acts on.
/// A name that is no tool name (other characters, too long) is not listed.
fn claude_tool(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use") {
        return None;
    }
    let name = block.get("name")?.as_str()?;
    if !tool_name_ok(name) || matches!(name, "Bash" | "AskUserQuestion") {
        return None;
    }
    let key = match subject_kind(name) {
        Some(SubjectKind::Path) if name == "NotebookEdit" => "notebook_path",
        Some(SubjectKind::Path) => "file_path",
        Some(SubjectKind::Url) => "url",
        None => "",
    };
    let subject = block
        .get("input")
        .and_then(|input| input.get(key))
        .and_then(Value::as_str)
        .and_then(clean_text)
        .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_TOOL_SUBJECT_CHARS).collect())
        .unwrap_or_default();
    Some(Record::Tool { call: block.get("id")?.as_str()?.to_string(), tool: WaitingTool { name: name.to_string(), subject, at: None } })
}

/// An `ExitPlanMode` `tool_use` block: the plan Claude put up for approval.
fn claude_plan(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("ExitPlanMode")
    {
        return None;
    }
    let plan = block.get("input")?.get("plan")?.as_str()?.trim();
    (!plan.is_empty()).then(|| Record::Plan(plan.to_string()))
}

/// An `AskUserQuestion` `tool_use` block: the questions, with their rows.
fn claude_question(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("AskUserQuestion")
    {
        return None;
    }
    let call = block.get("id")?.as_str()?.to_string();
    let field = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).and_then(bounded_line);
    let questions: Vec<AskedQuestion> = block
        .get("input")?
        .get("questions")?
        .as_array()?
        .iter()
        .filter_map(|q| {
            Some(AskedQuestion {
                header: field(q, "header"),
                question: field(q, "question")?,
                options: q
                    .get("options")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|o| {
                        Some(AskedOption {
                            label: field(o, "label")?,
                            description: field(o, "description"),
                            preview: o.get("preview").and_then(Value::as_str).and_then(bounded_preview),
                            chosen: false,
                        })
                    })
                    .collect(),
                multi_select: q.get("multiSelect").and_then(Value::as_bool) == Some(true),
                answer: None,
            })
        })
        .collect();
    let questions = cap_questions(questions);
    (!questions.is_empty()).then_some(Record::Question { call, questions })
}

/// `questions` held to [`MAX_ASK_QUESTIONS`] questions of [`MAX_ASK_OPTIONS`]
/// rows and [`MAX_ASK_CHARS`] characters of text in all: what comes past is
/// dropped, the first question's first rows always kept.
fn cap_questions(mut questions: Vec<AskedQuestion>) -> Vec<AskedQuestion> {
    questions.truncate(MAX_ASK_QUESTIONS);
    let mut used = 0usize;
    let mut kept = 0;
    for question in &mut questions {
        used += question.header.as_deref().map_or(0, |h| h.chars().count()) + question.question.chars().count();
        if kept > 0 && used > MAX_ASK_CHARS {
            break;
        }
        question.options.truncate(MAX_ASK_OPTIONS);
        let mut rows = 0;
        for option in &question.options {
            used += option.label.chars().count()
                + option.description.as_deref().map_or(0, |d| d.chars().count())
                + option.preview.as_deref().map_or(0, |p| p.chars().count());
            if used > MAX_ASK_CHARS {
                break;
            }
            rows += 1;
        }
        question.options.truncate(rows.max(usize::from(kept == 0 && !question.options.is_empty())));
        kept += 1;
    }
    questions.truncate(kept);
    questions
}

/// A question's text cleaned and cut at its bound; `None` when empty.
fn bounded_line(raw: &str) -> Option<String> {
    Some(clean_text(raw)?.chars().take(MAX_QUESTION_CHARS).collect())
}

/// An option's preview cleaned (line breaks and tabs kept) and cut at
/// [`MAX_PREVIEW_LINES`] lines and [`MAX_PREVIEW_CHARS`] characters; `None`
/// when empty. Trailing blanks of each line go, its indentation stays.
fn bounded_preview(raw: &str) -> Option<String> {
    let text = clean_text(raw)?;
    let lines: Vec<&str> = text.lines().take(MAX_PREVIEW_LINES).map(str::trim_end).collect();
    Some(lines.join("\n").chars().take(MAX_PREVIEW_CHARS).collect())
}

/// The entry for a question whose call has no result yet: the agent waits on
/// it on its own screen. `text` holds the questions alone; the entry is
/// marked `blocking` and is placed after every other.
fn waiting_question_entry(questions: Vec<AskedQuestion>, at: Option<String>) -> Option<TranscriptEntry> {
    let text = questions.iter().map(|q| q.question.as_str()).collect::<Vec<_>>().join("\n\n");
    transcript_entry("answer", &text, at).map(|entry| TranscriptEntry { questions, blocking: true, ..entry })
}

/// The entry for questions whose call has its result: each answer read off
/// the result's `answers` (keyed by the question's text as asked) and the
/// rows it took marked. A call turned down has no answers, and its questions
/// none.
fn question_entry(mut questions: Vec<AskedQuestion>, result: Option<&Value>, at: Option<String>) -> Option<TranscriptEntry> {
    let answers = result.and_then(|r| r.get("answers")).and_then(Value::as_object);
    for question in &mut questions {
        question.answer = answers
            .and_then(|a| a.iter().find(|(asked, _)| bounded_line(asked).as_deref() == Some(question.question.as_str())))
            .and_then(|(_, answer)| answer.as_str())
            .and_then(bounded_line);
        if let Some(answer) = &question.answer {
            for option in &mut question.options {
                option.chosen = *answer == option.label || answer.split(", ").any(|part| part == option.label);
            }
        }
    }
    transcript_entry("answer", &asked_text(&questions), at).map(|entry| TranscriptEntry { questions, ..entry })
}

/// Questions and their answers as plain text, an entry's `text`.
fn asked_text(questions: &[AskedQuestion]) -> String {
    questions
        .iter()
        .map(|q| format!("{}\n→ {}", q.question, q.answer.as_deref().unwrap_or("—")))
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The tool Codex (0.169.0) asks an async question with.
const CODEX_ASYNC_ASK: &str = "request_user_input_async";
/// The tag Codex wraps the user's reply to one in, as a user message.
const CODEX_ASYNC_REPLY: &str = "send_user_message_question_reply";

/// A Codex `request_user_input_async` call: its id and the questions, each a
/// `title` with plain-string `options` (a `{label, description}` row read too).
fn codex_async_ask(value: &Value) -> Option<(String, Vec<AskedQuestion>)> {
    if value.get("type").and_then(Value::as_str) != Some("response_item") {
        return None;
    }
    let payload = value.get("payload")?;
    if payload.get("type").and_then(Value::as_str) != Some("function_call") || payload.get("name").and_then(Value::as_str) != Some(CODEX_ASYNC_ASK) {
        return None;
    }
    let call = payload.get("call_id")?.as_str()?.to_string();
    let args: Value = serde_json::from_str(payload.get("arguments")?.as_str()?).ok()?;
    let questions: Vec<AskedQuestion> = args
        .get("questions")?
        .as_array()?
        .iter()
        .filter_map(|q| {
            let question = bounded_line(q.get("title").or_else(|| q.get("question"))?.as_str()?)?;
            let options = q
                .get("options")
                .and_then(Value::as_array)
                .map(|rows| {
                    rows.iter()
                        .filter_map(|row| {
                            let (label, description) = match row {
                                Value::String(label) => (label.as_str(), None),
                                _ => (row.get("label")?.as_str()?, row.get("description").and_then(Value::as_str)),
                            };
                            Some(AskedOption { label: bounded_line(label)?, description: description.and_then(bounded_line), ..Default::default() })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let header = q.get("header").and_then(Value::as_str).and_then(bounded_line);
            Some(AskedQuestion { header, question, options, ..Default::default() })
        })
        .collect();
    let questions = cap_questions(questions);
    (!questions.is_empty()).then_some((call, questions))
}

/// The user's reply to async questions: a user message holding
/// `<send_user_message_question_reply>[{answer, question, questionItemId}]`,
/// where `questionItemId` is itself JSON — `["request_user_input_async",
/// "<call>", <index>]`. Each (call, question index, answer).
fn codex_async_replies(value: &Value) -> Vec<(String, usize, String)> {
    let payload = value.get("payload");
    let user = value.get("type").and_then(Value::as_str) == Some("response_item")
        && payload.and_then(|p| p.get("type")).and_then(Value::as_str) == Some("message")
        && payload.and_then(|p| p.get("role")).and_then(Value::as_str) == Some("user");
    let Some(blocks) = payload.filter(|_| user).and_then(|p| p.get("content")).and_then(Value::as_array) else {
        return Vec::new();
    };
    let (open, close) = (format!("<{CODEX_ASYNC_REPLY}>"), format!("</{CODEX_ASYNC_REPLY}>"));
    let mut out = Vec::new();
    for text in blocks.iter().filter_map(|b| b.get("text").and_then(Value::as_str)) {
        let Some(body) = text.split_once(open.as_str()).and_then(|(_, rest)| rest.split_once(close.as_str())).map(|(body, _)| body) else {
            continue;
        };
        let Ok(Value::Array(items)) = serde_json::from_str::<Value>(body.trim()) else { continue };
        for item in &items {
            let Some(answer) = item.get("answer").and_then(Value::as_str).and_then(bounded_line) else { continue };
            let Some(Ok(Value::Array(id))) = item.get("questionItemId").and_then(Value::as_str).map(serde_json::from_str::<Value>) else {
                continue;
            };
            if id.first().and_then(Value::as_str) != Some(CODEX_ASYNC_ASK) {
                continue;
            }
            let (Some(call), Some(index)) = (id.get(1).and_then(Value::as_str), id.get(2).and_then(Value::as_u64)) else { continue };
            out.push((call.to_string(), index as usize, answer));
        }
    }
    out
}

/// A Codex turn ended (finished or cut off): an async question still waiting
/// in it is dropped.
fn codex_turn_ended(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("event_msg")
        && matches!(value.pointer("/payload/type").and_then(Value::as_str), Some("task_complete" | "turn_aborted"))
}

/// One reply put on its question, the row it names marked.
fn answer_async_question(entry: &mut TranscriptEntry, index: usize, answer: String) {
    let Some(question) = entry.questions.get_mut(index) else { return };
    for option in &mut question.options {
        option.chosen = option.label == answer;
    }
    question.answer = Some(answer);
    entry.text = asked_text(&entry.questions);
}

/// A `Bash` `tool_use` block: the command, and the description Claude gave it.
fn claude_shell(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("Bash")
    {
        return None;
    }
    let call = block.get("id")?.as_str()?.to_string();
    let input = block.get("input")?;
    let raw = clean_text(input.get("command")?.as_str()?)?;
    let cut = raw.chars().count() > MAX_SHELL_CHARS;
    let command = if cut { raw.chars().take(MAX_SHELL_CHARS).collect() } else { raw };
    let description = input
        .get("description")
        .and_then(Value::as_str)
        .and_then(clean_text)
        .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_SHELL_DESCRIPTION_CHARS).collect());
    Some(Record::Shell { call, shell: RunningShell { command, description, cut, ..Default::default() } })
}

/// A `tool_use` block that spawns a subagent — `Agent`, `Task` before it was
/// renamed — with the short description Claude gave it, or the start of the
/// task itself when it gave none.
fn claude_spawn(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || !matches!(block.get("name").and_then(Value::as_str), Some("Agent" | "Task"))
    {
        return None;
    }
    let input = block.get("input");
    let field = |key: &str| input.and_then(|i| i.get(key)).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    Some(Record::Spawn {
        call: block.get("id").and_then(Value::as_str)?.to_string(),
        task: field("description").or_else(|| field("prompt")).unwrap_or_default().to_string(),
        kind: Some(field("subagent_type").unwrap_or("general-purpose").to_string()),
    })
}

/// A `Workflow` `tool_use` block: a run of agents the script starts, titled by
/// the script's own `description` (its `meta`) until the launch result names
/// the run.
fn claude_workflow(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use") || block.get("name").and_then(Value::as_str) != Some("Workflow") {
        return None;
    }
    let input = block.get("input");
    let field = |key: &str| input.and_then(|i| i.get(key)).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let described = field("script").and_then(|script| {
        let rest = script.split("description:").nth(1)?.trim_start();
        let quote = rest.chars().next().filter(|quote| matches!(quote, '\'' | '"' | '`'))?;
        Some(rest[1..].split(quote).next()?.to_string())
    });
    Some(Record::Workflow {
        call: block.get("id").and_then(Value::as_str)?.to_string(),
        title: described.or_else(|| field("name").map(str::to_string)).unwrap_or_default(),
    })
}

/// The run a Claude `user` record says a `Workflow` call launched
/// (`toolUseResult`): the call, the run id its folder is named by, the
/// workflow's name and its summary.
fn claude_workflow_launch(value: &Value) -> Option<(String, WorkflowRun)> {
    let result = value.get("toolUseResult")?;
    if result.get("taskType").and_then(Value::as_str) != Some("local_workflow") {
        return None;
    }
    let text = |key: &str| result.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
    let run = text("runId").filter(|id| id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))?;
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return None;
    };
    let call = blocks.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))?.get("tool_use_id")?.as_str()?;
    Some((call.to_string(), WorkflowRun { run, name: text("workflowName"), summary: text("summary") }))
}

/// A launched `Workflow` run, as its launch result names it.
struct WorkflowRun {
    run: String,
    name: Option<String>,
    summary: Option<String>,
}

/// Codex writes submitted input here even when an early interrupt prevents
/// the user message reaching the rollout. Match only an unambiguous row of
/// this thread at the aborted turn's start second.
fn codex_input_history(home: &Path, thread: &str) -> Option<std::collections::HashMap<i64, Option<String>>> {
    use crate::services::home_io::HomeFile;
    use std::io::{Read, Seek, SeekFrom};

    #[derive(Deserialize)]
    struct Input {
        session_id: String,
        ts: i64,
        text: String,
    }
    let mut file = HomeFile::open_existing(home, ".codex/history.jsonl")?.open_read()?;
    let start = file.metadata().ok()?.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes).ok()?;
    let mut prompts = std::collections::HashMap::new();
    for line in bytes.split(|&b| b == b'\n').skip(usize::from(start > 0)) {
        if let Ok(row) = serde_json::from_slice::<Input>(line) {
            if row.session_id == thread {
                prompts.entry(row.ts).and_modify(|entry| *entry = None).or_insert(Some(row.text));
            }
        }
    }
    Some(prompts)
}

/// A Codex rollout record as a turn: the `response_item` messages — the
/// user's `input_text` (minus the context Codex injects, as the last-prompt
/// reader skips it) and the assistant's `output_text`. The `event_msg` copies
/// of the same messages are not read, so nothing shows twice; function calls,
/// their outputs and reasoning items are stepped over. A `/goal` has no
/// message of its own and is read off the event that sets it, and an
/// interrupted turn off its `turn_aborted` event. A turn Codex
/// ended on an error (a hit usage limit, a policy refusal) has no message
/// either: the error rides on its `task_complete` event, and is shown as the
/// answer, as Claude writes its limit notice into the conversation.
fn codex_entry(value: &Value) -> Option<(&'static str, String)> {
    let payload = value.get("payload")?;
    match value.get("type").and_then(Value::as_str)? {
        "response_item" => {}
        "event_msg" if payload.get("type").and_then(Value::as_str) == Some("thread_goal_updated") => {
            return agent_session::codex_prompt_in_record(value).map(|text| ("prompt", text));
        }
        // Esc mid-turn. Its `<turn_aborted>` note to the model is a
        // `developer` message, which is not read.
        "event_msg" if payload.get("type").and_then(Value::as_str) == Some("turn_aborted") => {
            let reason = payload.get("reason").and_then(Value::as_str).unwrap_or("interrupted");
            return (reason == "interrupted").then(|| ("interrupted", reason.to_string()));
        }
        "event_msg" if payload.get("type").and_then(Value::as_str) == Some("task_complete") => {
            let message = payload.pointer("/error/message")?.as_str()?.trim();
            return (!message.is_empty()).then(|| ("answer", message.to_string()));
        }
        _ => return None,
    }
    if payload.get("type").and_then(Value::as_str)? != "message" {
        return None;
    }
    match payload.get("role").and_then(Value::as_str)? {
        "user" => agent_session::codex_prompt_in_record(value).map(|text| ("prompt", text)),
        "assistant" => {
            let text = payload
                .get("content")?
                .as_array()?
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("output_text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n\n");
            let text = text.trim();
            (!text.is_empty()).then(|| ("answer", text.to_string()))
        }
        _ => None,
    }
}

pub(crate) mod steps;

#[cfg(test)]
mod tests;
