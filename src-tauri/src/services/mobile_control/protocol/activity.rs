//! The activity answer's smaller rows.

use serde::{Deserialize, Serialize};

use super::is_zero;

/// What an asking agent tab asks, as the window read it off the pane
/// (`lib/agents/inboxQuestion`). Raw: the sidecar masks and bounds it
/// (`host::answer`) before anything reaches a phone.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TabQuestion {
    pub tmux_session: String,
    pub text: String,
    /// The whole command a permission dialog asks to run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// The buttons' words, in order; none when only the chat can answer.
    #[serde(default)]
    pub options: Vec<String>,
    /// Names this very question (`AnswerTab`).
    pub signature: String,
}

/// The same two readings for an agent tab with no status to report — one whose
/// finished turn has since been read. Without them the phone's "last working"
/// sort had nothing to order that tab by, and a turn just opened fell back to
/// its tab-bar place instead of keeping its spot among the finished ones.
/// Another internal desktop-control row keyed by tmux name.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTabTiming {
    pub tmux_session: String,
    /// The quiet tab's model, composed as `AgentTabStatus::model`: a session
    /// with no status still shows which model it will answer with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The quiet tab's plan / goal marks, as `AgentTabStatus::plan`/`goal`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plan: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub goal: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_started_at: Option<u64>,
    /// The quiet tab's subagents still at work, as `AgentTabStatus::subagents`:
    /// a background one runs on after the turn is over.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub subagents: u32,
}
