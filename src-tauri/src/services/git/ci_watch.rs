//! "Fix CI while I'm away" and `ci_watch` (`docs/context/git_push_mcp.md`).
//! The per-project switch, stored with its expiry in the trusted
//! `projects.json` entry; the watches an agent tab holds on GitHub Actions
//! runs, in memory beside the lane's proposals; and the wakes a finished run
//! owes its tab. The window queues the wake — the fixed [`NOTICE`] through the
//! scheduler's idle gate — and nothing GitHub said ever reaches that prompt.
//! AppHandle-free.
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use app_core::sync::LockExt;
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;

use crate::services::github_api::{GithubApi, Rest};

/// The whole wake prompt. A constant: no run name, conclusion, branch or log
/// text ever becomes a prompt.
pub const NOTICE: &str = "A CI run you are watching has finished. Call ci_runs or ci_run for the result.";
/// The `projects.json` entry key: when the switch turns itself off (RFC 3339,
/// UTC). Absent is off. Never in the in-folder `project.json`, and stripped
/// from a project bundle (`git_push_mcp::drop_confirmations`).
pub const UNTIL_KEY: &str = "git_autopilot_until";
/// The furthest ahead the switch may be set.
const AUTOPILOT_MAX_HOURS: i64 = 24;
pub const WATCHES_PER_TAB: usize = 2;
pub const WAKES_PER_DAY: usize = 6;
const WATCH_LIFE: Duration = Duration::from_secs(6 * 3600);
const POLL_EVERY: Duration = Duration::from_secs(180);
const SWEEP_EVERY: Duration = Duration::from_secs(30);
/// Ended rows are kept this long, as finished cards are.
const RETENTION: Duration = Duration::from_secs(24 * 3600);
/// A notice the tab never answered stops blocking the next one after this.
const NOTICE_LIFE: Duration = WATCH_LIFE;

// ── The switch ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Autopilot {
    pub on: bool,
    pub until: Option<String>,
}

fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// The switch as the entry's stored expiry reads at `now`.
pub fn autopilot_of(entry: &crate::schema::projects::ProjectEntry, now: DateTime<Utc>) -> Autopilot {
    let until = entry.extra.get(UNTIL_KEY).and_then(|v| v.as_str())
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.with_timezone(&Utc))
        .filter(|t| *t > now && *t <= now + chrono::Duration::hours(AUTOPILOT_MAX_HOURS));
    Autopilot { on: until.is_some(), until: until.map(stamp) }
}

/// Write the switch into an entry: `None` turns it off; a time in the past or
/// more than 24 hours ahead is refused.
pub fn set_autopilot_in(entry: &mut crate::schema::projects::ProjectEntry, until: Option<&str>, now: DateTime<Utc>) -> Result<Autopilot, String> {
    match until {
        None => {
            entry.extra.remove(UNTIL_KEY);
        }
        Some(text) => {
            let at = DateTime::parse_from_rfc3339(text).map_err(|_| "until is not an RFC 3339 time")?.with_timezone(&Utc);
            if at <= now { return Err("until is in the past".into()); }
            if at > now + chrono::Duration::hours(AUTOPILOT_MAX_HOURS) { return Err("until is more than 24 hours ahead".into()); }
            entry.extra.insert(UNTIL_KEY.into(), serde_json::Value::String(stamp(at)));
        }
    }
    Ok(autopilot_of(entry, now))
}

/// An unreadable list reads as off.
pub fn autopilot(project: &str) -> Autopilot {
    crate::storage::read_json::<crate::schema::projects::ProjectsList>(&crate::storage::projects_path()).ok()
        .and_then(|list| list.iter().find(|p| p.id == project).map(|p| autopilot_of(p, Utc::now())))
        .unwrap_or_default()
}

pub fn autopilot_on(project: &str) -> bool {
    autopilot(project).on
}

/// Set the switch; turning it off drops the project's watches and notices.
pub fn set_autopilot(project: &str, until: Option<&str>) -> Result<Autopilot, String> {
    let state = crate::services::project_registry::patch_project_entry(project, |entry| set_autopilot_in(entry, until, Utc::now()))?;
    if !state.on { store().lock_ok().drop_project(project, Instant::now()); }
    Ok(state)
}

// ── Watches ─────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WatchStatus { Watching, Finished, Expired, Dropped }

/// One watched run, as the card lists it.
#[derive(Clone, Debug, Serialize)]
pub struct Watch {
    pub id: String,
    pub tab: String,
    pub project: String,
    pub run: u64,
    pub sha: String,
    pub status: WatchStatus,
    pub created_at: String,
    /// A wake for this run was handed to the window.
    pub woke: bool,
    #[serde(skip)]
    pub session: String,
    #[serde(skip)]
    pub owner: String,
    #[serde(skip)]
    pub repo: String,
    /// The tab's schedule target, where the window queues the notice.
    #[serde(skip)]
    pub target: String,
    #[serde(skip)]
    created: Instant,
    #[serde(skip)]
    ended: Option<Instant>,
    #[serde(skip)]
    next_poll: Instant,
    /// Finished, and the tab has not been told yet.
    #[serde(skip)]
    wake_due: bool,
}

/// What a new watch needs.
pub struct NewWatch {
    pub session: String,
    pub tab: String,
    pub project: String,
    pub target: String,
    pub owner: String,
    pub repo: String,
    pub run: u64,
    pub sha: String,
}

impl Watch {
    fn end(&mut self, status: WatchStatus, now: Instant) {
        self.status = status;
        self.ended = Some(now);
        self.wake_due = false;
    }
}

/// A wake the window queues.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WakeTarget {
    pub project_id: String,
    pub schedule_target_id: String,
}

#[derive(Default)]
pub struct Watches {
    list: Vec<Watch>,
    /// Per tab, the notice it has not answered: the session it went to.
    outstanding: HashMap<String, (String, Instant)>,
    /// Per tab, the local day and the wakes spent on it.
    spent: HashMap<String, (NaiveDate, usize)>,
}

impl Watches {
    /// Watch a run for a tab, or find the watch it already has. `None` at the
    /// per-tab limit.
    pub fn add(&mut self, new: NewWatch, now: Instant) -> Option<Watch> {
        // A respawned tab starts over: nothing is outstanding for it.
        if self.outstanding.get(&new.tab).is_some_and(|(session, _)| *session != new.session) { self.outstanding.remove(&new.tab); }
        if let Some(have) = self.list.iter().find(|w| w.tab == new.tab && w.run == new.run && w.status == WatchStatus::Watching) {
            return Some(have.clone());
        }
        if self.list.iter().filter(|w| w.tab == new.tab && w.status == WatchStatus::Watching).count() >= WATCHES_PER_TAB { return None; }
        let random = crate::services::root_mcp::mint_token().map(|t| t[..16].to_string()).unwrap_or_else(|| format!("{}-{}", new.run, self.list.len()));
        let watch = Watch {
            id: format!("watch-{random}"), tab: new.tab, project: new.project, run: new.run, sha: new.sha, status: WatchStatus::Watching,
            created_at: chrono::Local::now().to_rfc3339(), woke: false, session: new.session, owner: new.owner, repo: new.repo, target: new.target,
            created: now, ended: None, next_poll: now + POLL_EVERY, wake_due: false,
        };
        self.list.push(watch.clone());
        Some(watch)
    }

    /// `ci_unwatch`: whether the tab was watching `run`.
    pub fn unwatch(&mut self, tab: &str, run: u64, now: Instant) -> bool {
        let mut any = false;
        for w in self.list.iter_mut().filter(|w| w.tab == tab && w.run == run && (w.status == WatchStatus::Watching || w.wake_due)) {
            w.end(WatchStatus::Dropped, now);
            any = true;
        }
        any
    }

    /// The user's Cancel: the updated row, `None` when there is none.
    pub fn cancel(&mut self, id: &str, now: Instant) -> Option<Watch> {
        let w = self.list.iter_mut().find(|w| w.id == id)?;
        if w.status == WatchStatus::Watching { w.end(WatchStatus::Dropped, now); }
        w.wake_due = false;
        Some(w.clone())
    }

    pub fn rows(&self, project: &str) -> Vec<Watch> {
        self.list.iter().filter(|w| w.project == project).cloned().collect()
    }

    /// The switch went off: watches end and pending notices are forgotten.
    pub fn drop_project(&mut self, project: &str, now: Instant) -> bool {
        let mut changed = false;
        for w in self.list.iter_mut().filter(|w| w.project == project) {
            if w.status == WatchStatus::Watching { w.end(WatchStatus::Dropped, now); changed = true; }
            changed |= std::mem::take(&mut w.wake_due);
        }
        changed
    }

    /// The session was revoked: its rows go.
    pub fn remove_session(&mut self, session: &str) -> bool {
        let before = self.list.len();
        self.list.retain(|w| w.session != session);
        self.outstanding.retain(|_, (s, _)| s != session);
        self.list.len() != before
    }

    /// The tab read CI itself (`ci_runs`, or `ci_run` of `run`): its notice is
    /// answered, and what it has now seen needs none.
    pub fn saw(&mut self, tab: &str, run: Option<u64>) {
        self.outstanding.remove(tab);
        for w in self.list.iter_mut().filter(|w| w.tab == tab && run.is_none_or(|id| w.run == id)) {
            w.wake_due = false;
        }
    }

    /// Expire, drop and forget: the switch off, a closed or exited tab, six
    /// hours, and a day after the end. Whether anything changed.
    pub fn sweep(&mut self, now: Instant, on: &dyn Fn(&str) -> bool, alive: &dyn Fn(&str) -> bool) -> bool {
        let mut changed = false;
        let mut switch: HashMap<String, bool> = HashMap::new();
        for w in self.list.iter_mut() {
            if w.status != WatchStatus::Watching && !w.wake_due { continue; }
            let on = *switch.entry(w.project.clone()).or_insert_with(|| on(&w.project));
            if !on || !alive(&w.session) {
                if w.status == WatchStatus::Watching { w.end(WatchStatus::Dropped, now); }
                w.wake_due = false;
                changed = true;
            } else if w.status == WatchStatus::Watching && now.duration_since(w.created) >= WATCH_LIFE {
                w.end(WatchStatus::Expired, now);
                changed = true;
            }
        }
        let before = self.list.len();
        self.list.retain(|w| w.ended.is_none_or(|at| now.duration_since(at) < RETENTION));
        self.outstanding.retain(|_, (session, at)| alive(session) && now.duration_since(*at) < NOTICE_LIFE);
        changed | (self.list.len() != before)
    }

    /// The watches due a poll, each rescheduled.
    fn due(&mut self, now: Instant) -> Vec<Watch> {
        self.list.iter_mut().filter(|w| w.status == WatchStatus::Watching && w.next_poll <= now).map(|w| {
            w.next_poll = now + POLL_EVERY;
            w.clone()
        }).collect()
    }

    fn finish(&mut self, id: &str, status: WatchStatus, now: Instant) -> bool {
        let Some(w) = self.list.iter_mut().find(|w| w.id == id && w.status == WatchStatus::Watching) else { return false };
        w.end(status, now);
        w.wake_due = status == WatchStatus::Finished;
        true
    }

    /// Ask GitHub about every watch in `due`: one call each. A run that is
    /// over finishes its watch; a run that is gone drops it; anything else is
    /// asked again in three minutes.
    fn poll(store: &Mutex<Watches>, now: Instant, api_for: &dyn Fn(&Watch) -> Box<dyn GithubApi>) -> bool {
        let due = store.lock_ok().due(now);
        let mut changed = false;
        for w in due {
            // The lock is not held over the request.
            let answer = api_for(&w).get(&format!("/repos/{}/{}/actions/runs/{}", w.owner, w.repo, w.run));
            let status = match answer {
                Ok(run) if run["status"] == "completed" => WatchStatus::Finished,
                Err(e) if e.status == 404 => WatchStatus::Dropped,
                _ => continue,
            };
            changed |= store.lock_ok().finish(&w.id, status, now);
        }
        changed
    }

    /// The wakes to queue now: one notice per tab, only while the switch is
    /// on and the tab lives, six per tab per local day, and none while an
    /// earlier one is unanswered. One notice covers every finished run of the
    /// tab.
    pub fn claim(&mut self, now: Instant, today: NaiveDate, on: &dyn Fn(&str) -> bool, alive: &dyn Fn(&str) -> bool) -> Vec<WakeTarget> {
        self.sweep(now, on, alive);
        let mut out = Vec::new();
        let tabs: Vec<(String, String, String, String)> = self.list.iter().filter(|w| w.wake_due)
            .map(|w| (w.tab.clone(), w.session.clone(), w.project.clone(), w.target.clone())).collect();
        for (tab, session, project, target) in tabs {
            if self.outstanding.get(&tab).is_some_and(|(s, _)| *s == session) { continue; }
            let spent = self.spent.entry(tab.clone()).or_insert((today, 0));
            if spent.0 != today { *spent = (today, 0); }
            let admitted = spent.1 < WAKES_PER_DAY;
            if admitted {
                spent.1 += 1;
                self.outstanding.insert(tab.clone(), (session, now));
                out.push(WakeTarget { project_id: project, schedule_target_id: target });
            }
            for w in self.list.iter_mut().filter(|w| w.tab == tab && w.wake_due) {
                w.wake_due = false;
                w.woke = admitted;
            }
        }
        out
    }
}

pub fn store() -> &'static Mutex<Watches> {
    static STORE: OnceLock<Mutex<Watches>> = OnceLock::new();
    STORE.get_or_init(Default::default)
}

/// The project's rows, swept first.
pub fn watches(project: &str) -> Vec<Watch> {
    let mut store = store().lock_ok();
    store.sweep(Instant::now(), &autopilot_on, &crate::services::root_mcp::session_alive);
    store.rows(project)
}

pub fn cancel(id: &str) -> Result<Watch, String> {
    store().lock_ok().cancel(id, Instant::now()).ok_or_else(|| "watch not found".into())
}

/// Claim the wakes the window is to queue ([`Watches::claim`]).
pub fn wake_claim() -> Vec<WakeTarget> {
    store().lock_ok().claim(Instant::now(), chrono::Local::now().date_naive(), &autopilot_on, &crate::services::root_mcp::session_alive)
}

/// One pass of the poller.
fn tick() {
    let now = Instant::now();
    let swept = store().lock_ok().sweep(now, &autopilot_on, &crate::services::root_mcp::session_alive);
    let polled = Watches::poll(store(), now, &|w| Box::new(Rest::for_project(&w.project)));
    if swept || polled { crate::services::git_push_mcp::changed(); }
}

/// Start the one poller thread, once, with the first watch.
pub fn ensure_poller() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let _ = std::thread::Builder::new().name("ci-watch".into()).spawn(|| loop {
            std::thread::sleep(SWEEP_EVERY);
            tick();
        });
    });
}

#[cfg(test)]
mod tests;
