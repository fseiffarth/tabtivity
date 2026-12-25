//! Agent-turn push notices with no window (#2384): what the desktop's
//! `mobileAgentTurns.ts` finds in the window's tab states, found here in the
//! hooks' turn records. A server daemon only; a desktop's window keeps doing
//! it for the sidecar.

use std::collections::HashMap;
use std::time::Duration;

use super::*;
use crate::services::agent_turn::TurnState;
use crate::services::mobile_control::push;

const EVERY: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in super::super) enum Seen {
    Working,
    Question,
    Done,
    Idle,
}

/// The edges between two looks, as `agentTurnEdges`: into a question from
/// anything else, and from working to done. A tab seen for the first time is
/// never one.
pub(in super::super) fn edges(previous: &HashMap<String, Seen>, next: &HashMap<String, Seen>) -> Vec<(String, push::AgentTurn)> {
    let mut edges: Vec<(String, push::AgentTurn)> = next
        .iter()
        .filter_map(|(tmux, now)| {
            let before = previous.get(tmux)?;
            match (before, now) {
                _ if before == now => None,
                (_, Seen::Question) => Some((tmux.clone(), push::AgentTurn::Question)),
                (Seen::Working, Seen::Done) => Some((tmux.clone(), push::AgentTurn::Done)),
                _ => None,
            }
        })
        .collect();
    edges.sort_by(|a, b| a.0.cmp(&b.0));
    edges
}

/// Every local agent tab's state, with the CLI and ids a notice needs.
fn look(state: &HostState) -> HashMap<String, (Seen, String, String, String)> {
    let Ok(catalog) = catalog_unfiltered(state) else { return HashMap::new() };
    let mut seen = HashMap::new();
    for project in &catalog.projects {
        for tab in project.tabs.iter().filter(|tab| tab.public.kind == "agent" && !tab.place.on_host()) {
            let Some(uid) = tab.session_id.as_deref().filter(|uid| !uid.is_empty()) else { continue };
            let state = match headless::turn_record(&state.config.state_dir, &project.raw_id, uid) {
                Some((TurnState::Working, _)) => Seen::Working,
                Some((TurnState::Decision, _)) => Seen::Question,
                Some((TurnState::Done, _)) => Seen::Done,
                _ => Seen::Idle,
            };
            seen.insert(tab.tmux_name.clone(), (state, tab.cmd.clone(), project.raw_id.clone(), uid.to_string()));
        }
    }
    seen
}

/// One look: the notices to queue since `previous`, which it replaces.
pub(in super::super) fn step(state: &HostState, previous: &mut HashMap<String, Seen>) -> Vec<(AgentTabRef, String, push::AgentTurn, Option<String>)> {
    let seen = look(state);
    let next: HashMap<String, Seen> = seen.iter().map(|(tmux, row)| (tmux.clone(), row.0)).collect();
    let notices = edges(previous, &next)
        .into_iter()
        .filter_map(|(tmux, turn)| {
            let tab = agent_tab_ref(state, &tmux)?;
            // A phone looking at the tab needs no notice.
            if tab.attached {
                return None;
            }
            let (_, cmd, project, uid) = &seen[&tmux];
            let prompt = matches!(turn, push::AgentTurn::Done)
                .then(|| crate::services::agent_session::agent_session_recent_prompts(cmd, Some(project), uid).pop())
                .flatten()
                .map(|prompt| prompt.text);
            Some((tab, tmux, turn, prompt))
        })
        .collect();
    *previous = next;
    notices
}

pub(in super::super) async fn run(state: HostState, mut shutdown: tokio::sync::watch::Receiver<bool>) {
    let mut previous = HashMap::new();
    let mut every = tokio::time::interval(EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = every.tick() => {}
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() { return; }
                continue;
            }
        }
        let (held, mut last) = (state.clone(), std::mem::take(&mut previous));
        let Ok((notices, last)) = tokio::task::spawn_blocking(move || (step(&held, &mut last), last)).await else {
            continue;
        };
        previous = last;
        for (tab, tmux, turn, prompt) in notices {
            admin::queue_notice(&state.auth, &tab.notice(&tmux, turn, prompt.as_deref()), tab.devices.as_deref());
        }
    }
}
