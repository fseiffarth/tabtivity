//! Revoking the MCP tokens of tabs this host started once their session is
//! gone.

use super::*;

/// How often [`sweep_mcp_tokens`] looks, and how many looks in a row a tab's
/// session must be missing before its tokens go.
pub(super) const MCP_SWEEP_EVERY: Duration = Duration::from_secs(60);
pub(super) const MCP_SWEEP_MISSES: u8 = 3;

/// Revoke the MCP tokens of tabs this host started whose tmux session is gone
/// (`docs/headless_mcp_plan.md`): the window closed the tab, or something
/// killed the session. A CLI that merely exits does not end it — the session
/// runs a login shell after it — so its tokens live as long as the session,
/// as a window tab's live as long as its PTY. The window revokes on its own
/// PTY's exit; here no PTY is ours, so the tmux server is asked. Several
/// misses in a row, so a briefly unreachable server does not cost a live tab
/// its tools; counted per token generation, so a tab the scheduler restarts
/// meanwhile keeps its new tokens.
pub(super) async fn sweep_mcp_tokens(runner: Arc<dyn scheduler::Runner>, mut shutdown: tokio::sync::watch::Receiver<bool>) {
    let mut missed = HashMap::new();
    let mut every = tokio::time::interval(MCP_SWEEP_EVERY);
    // After a suspend, one look, not a burst that spends every miss at once.
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = every.tick() => {}
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() { return; }
                continue;
            }
        }
        let held = crate::services::root_mcp::token_generations();
        let probe = runner.clone();
        let tabs: Vec<String> = held.iter().map(|(tab, _)| tab.clone()).collect();
        let Ok(alive) = tokio::task::spawn_blocking(move || {
            tabs.into_iter().filter(|tab| headless_session_alive(tab, |tmux| probe.probe(tmux).is_some())).collect::<std::collections::HashSet<_>>()
        })
        .await
        else {
            continue;
        };
        for (_, sessions) in mcp_sweep_step(&mut missed, &held, |tab| alive.contains(tab)) {
            // Only the generation that was missing: a token registered after
            // this look's snapshot (a restart) has another session id.
            for id in sessions {
                let _ = crate::services::root_mcp::revoke_session(&id);
            }
            // What the tab asked or ticked goes with its tokens (phase 1b).
            crate::services::markup_mcp::sweep();
        }
    }
}

/// Whether `tab`'s session may still be running: a headless launch id whose
/// tmux session answers, or an id this host cannot check (kept).
pub(super) fn headless_session_alive(tab: &str, probe: impl Fn(&str) -> bool) -> bool {
    tab.strip_prefix(headless::LAUNCH_ID_PREFIX).is_none_or(probe)
}

/// One tab's tokens at one look: its id and the session ids it holds.
pub(super) type Generation = (String, Vec<String>);

/// One look of the sweep: the generations whose tab's session has now been
/// missing [`MCP_SWEEP_MISSES`] looks in a row. `missed` carries the count
/// between looks, keyed by generation, and forgets what is no longer held —
/// a restarted tab's new tokens start from zero.
pub(super) fn mcp_sweep_step(missed: &mut HashMap<Generation, u8>, held: &[Generation], alive: impl Fn(&str) -> bool) -> Vec<Generation> {
    missed.retain(|generation, _| held.contains(generation));
    let mut gone = Vec::new();
    for generation in held {
        if alive(&generation.0) {
            missed.remove(generation);
            continue;
        }
        let count = missed.entry(generation.clone()).or_insert(0);
        *count += 1;
        if *count >= MCP_SWEEP_MISSES {
            missed.remove(generation);
            gone.push(generation.clone());
        }
    }
    gone
}
