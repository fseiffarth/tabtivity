//! What a read of a stored conversation answers with: its entries, the facts
//! beside them (steps, questions, shells, waiting tools, usage), and the
//! `AgentTranscript` that carries them on the wire.

use super::*;
use serde::{Deserialize, Serialize};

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
    /// The `agent` entries of the subagents that the turns `truncated` leaves
    /// out sent off, oldest first ([`MAX_AGENTS_BEFORE`]): every list of the
    /// session's subagents shows them, at work or done.
    #[serde(default, rename = "agentsBefore", skip_serializing_if = "Vec::is_empty")]
    pub agents_before: Vec<TranscriptEntry>,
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

fn is_zero(value: &u32) -> bool {
    *value == 0
}
