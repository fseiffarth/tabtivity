//! Helper sessions in the lane (`docs/tab_coordination_plan.md`, section 7,
//! step 7b): a helper's identity at spawn, its asker's task stored for it, the
//! host's own notices both ways and the `done` / `failed` events.
//!
//! A helper is bound by the host, never by a tool argument: its spawn carries
//! the launch uid `helpers.json` gave it and the PTY id the host built, and no
//! saved tab holds either. It reaches its asker and nobody else
//! (`identity::may_exchange`), reads no board post, and the task reaches it
//! only after it enrolled in the asker's scope and class. The only text the
//! host types for it, or for the asker, is the fixed [`super::NOTICE`].

use std::path::Path;

use app_core::sync::LockExt;
use serde_json::json;

use crate::services::tab_helpers::{self, session};

use super::identity::{cli_name, handle_of, Binding, Class, Launch};
use super::persist::{Dest, Kind};
use super::store::{post_tab_message, seat_key, world, Pending, Target};
use super::Now;

/// How long a live helper may take to enrol before it is given up on (its
/// session did not start, or was refused the lane): the asker hears `failed`.
pub(crate) const ENROL_WAIT_MS: u64 = 120_000;

/// The binding of a spawn that is a live helper's session, or `None`. The
/// record decides everything: the scope, the CLI and the PTY id must be the
/// ones the host built for it, and the class must be cloud.
pub(crate) fn binding_for_spawn(state: &Path, opts: &crate::terminal::PtyOptions) -> Option<Binding> {
    let uid = opts.env.get(crate::app_env!("TAB_UID")).filter(|u| crate::services::agent_session::is_uuid_shaped(u))?;
    if opts.assistant.is_some() || opts.sandbox || opts.tmux_attach.is_some() || opts.local_model || !opts.agent {
        return None;
    }
    let (scope, helper) = session::live_by_uid(state, uid)?;
    let cli = cli_name(&opts.cmd);
    if opts.project_id.as_deref() != Some(scope.as_str())
        || opts.id != session::pty_id(&scope, &helper.id)
        || cli != crate::services::agent_defaults::stem(&helper.cli)
    {
        return None;
    }
    let class = Class::of_spawn(opts);
    if class != Class::Cloud {
        return None;
    }
    let handle = handle_of(state, &scope, &helper.id)?;
    let seat = crate::services::cockpit_mcp::Binding { state: state.into(), scope, id: helper.id.clone(), spawn: String::new() };
    let launch = Launch {
        uid: Some(uid.clone()),
        session: None,
        cwd: Some(opts.cwd.clone()).filter(|c| !c.is_empty()),
        since: i64::try_from(helper.requested_at).ok(),
    };
    Some(Binding { seat, class, handle, cli, launch, helper_of: Some(helper.parent.tab) })
}

/// A notice the window types: the fixed sentence for one tab, by saved tab id
/// (the asker) or helper id (the helper's own pane).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Delivery {
    pub tab: String,
    /// `tab` is a helper id.
    pub helper: bool,
}

/// What a tick did that the window must act on.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Tick {
    pub deliveries: Vec<Delivery>,
}

fn event(helper: &str, status: &str) -> serde_json::Value {
    json!({"event": "helper", "status": status, "helper": helper, "tab": helper})
}

/// One pass over `scope`'s live helpers, run when the lane changed (the
/// window's `TabHelperHost`): store each helper's task once it enrolled, tell
/// its asker when its turn ended or its start failed, end the helpers of an
/// asker whose saved tab left the layout (`exists`: the tab id is still there),
/// and claim a notice for each side of a helper pair that has a new message
/// from the other.
///
/// The notice is claimed as [`super::host_claim_in`] does, with the project's
/// wake switched off too, and **no person asked for it**: depth is kept, so
/// the asker and its helper stop after [`super::MAX_ROUNDS`] hops, and Stop
/// holds every claim here. The task is always stored (it is the asker's own
/// message); only the notice waits for Resume.
pub fn tick_in(
    state: &Path, scope: &str, now: Now, alive: &dyn Fn(&str) -> bool, turn_state: &dyn Fn(&str) -> Option<&'static str>, mark: &dyn Fn(&str),
    exists: &dyn Fn(&str) -> bool,
    mine: &dyn Fn(&str) -> bool,
) -> Tick {
    let mut tick = Tick::default();
    for live in session::live_in(state, scope) {
        let (h, flags) = (&live.helper, live.flags);
        let find = |id: &str| -> Option<Binding> {
            world().lock_ok().members.iter()
                .find(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && m.binding.seat.id == id && alive(&m.session))
                .map(|m| m.binding.clone())
        };
        let asker_live = find(&h.parent.tab);
        // The sweep at the asker's PTY exit ends its helpers when its tab was closed,
        // but not when the CLI exited first and the tab was closed later: the pass
        // sees that, from the layout.
        if asker_live.is_none() && !exists(&h.parent.tab) {
            tab_helpers::parent_closed(state, scope, &h.parent.tab, now.ms);
            continue;
        }
        let (Some(me), asker) = (find(&h.id), asker_live) else {
            if flags.task_sent {
                // It enrolled and is gone: its process ended (the CLI quit or was killed).
                let _ = tab_helpers::end(state, &h.id, now.ms);
            } else if now.ms.saturating_sub(flags.live_since) > ENROL_WAIT_MS {
                // Not enrolled: its session may still be starting; this is past giving it a while.
                fail(state, scope, h, now, alive, mark);
            }
            continue;
        };
        let Some(asker) = asker else { continue };
        if !flags.task_sent {
            // The task goes only to a session that enrolled in the asker's scope and class.
            let same = me.seat.scope == asker.seat.scope && me.seat.state == asker.seat.state && me.class == asker.class && me.class == Class::Cloud;
            if !same {
                fail(state, scope, h, now, alive, mark);
                continue;
            }
            if post_tab_message(&asker, Target::Tab(&me), h.task.clone(), None, now).is_err() { continue; }
            session::update_flags(state, &h.id, |f| f.task_sent = true);
        }
        // Its turn ended: tell the asker, once per turn, so a helper that forgets still reports.
        match turn_state(&h.uid) {
            Some("working" | "decision") => session::update_flags(state, &h.id, |f| { f.saw_work = true; f.done_posted = false; }),
            Some("done") if flags.saw_work && !flags.done_posted => {
                session::update_flags(state, &h.id, |f| f.done_posted = true);
                super::post_host_event(state, scope, &asker.seat.id, event(&h.id, "done"), now, alive, mark);
            }
            _ => {}
        }
        tick.deliveries.extend(claim_pair(state, scope, &me, &asker, mine(&h.id)));
    }
    tick
}

/// Claim a notice for `a` and for `b` when the other wrote them a direct `tab`
/// message nobody covered yet, under the round bound, unless a notice is out
/// for them already or the scope is held.
fn claim_pair(state: &Path, scope: &str, helper: &Binding, asker: &Binding, mine: bool) -> Vec<Delivery> {
    let mut w = world().lock_ok();
    if w.held.contains(&(state.to_path_buf(), scope.to_string())) { return Vec::new(); }
    let mut claimed = Vec::new();
    for (to, from, is_helper) in [(helper, asker, true), (asker, helper, false)] {
        // The helper's pane is in one client; another's pass leaves it unclaimed.
        if is_helper && !mine { continue; }
        let key = seat_key(state, scope, &to.seat.id);
        if w.pending.contains_key(&key) { continue; }
        let new = |m: &super::store::Message| {
            m.unread_for(to) && !m.woken && m.kind == Kind::Tab && matches!(m.to, Dest::Tab(_))
                && m.sender_tab() == Some(from.seat.id.as_str()) && m.depth < super::MAX_ROUNDS
        };
        if !w.messages.iter().any(new) { continue; }
        for m in w.messages.iter_mut().filter(|m| m.unread_for(to)) { m.woken = true; }
        w.pending.insert(key, Pending::Host);
        claimed.push(Delivery { tab: to.seat.id.clone(), helper: is_helper });
    }
    claimed
}

/// The helper did not start for the asker: it is told, and the helper ends.
fn fail(state: &Path, scope: &str, h: &tab_helpers::Helper, now: Now, alive: &dyn Fn(&str) -> bool, mark: &dyn Fn(&str)) {
    let _ = tab_helpers::end(state, &h.id, now.ms);
    super::post_host_event(state, scope, &h.parent.tab, event(&h.id, "failed"), now, alive, mark);
}

/// The label of a helper's seat, for the lane's rows.
pub(crate) fn label_of(binding: &Binding) -> Option<String> {
    if !tab_helpers::is_helper_id(&binding.seat.id) { return None; }
    session::label_of(&binding.seat.state, &binding.seat.scope, &binding.seat.id)
}
