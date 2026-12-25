//! The phone's project routes: the project list and search, the activity list,
//! creating a project, one project's page, its launch options and activating it.

use super::*;

/// Most prompts one agent tab publishes to the phone, and the most characters
/// of each. The phone's project overview draws every one of them under every
/// agent card on a 5s poll, so this is a list to read at a glance, not a
/// transcript — the Focus view is where the whole conversation lives.
pub(super) const MAX_TAB_PROMPTS: usize = 5;

pub(super) const MAX_TAB_PROMPT_CHARS: usize = 240;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ProjectQuery {
    view: Option<String>,
    q: Option<String>,
}

/// `POST /projects/{id}/activate?tab=<tab id>`: the tab the phone is about to
/// open, so a scope that starts its chats lazily can start that one.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ActivateQuery {
    tab: Option<String>,
}

/// A project's git dot with no window (`headless::git_dot_for`), cached per
/// project for `READING_TTL`; the probe runs off the async thread.
async fn headless_git_dot(state: &HostState, raw_id: &str, root: &std::path::Path) -> Option<&'static str> {
    let now = Instant::now();
    if let Some(dot) = state.readings.lock_ok().git(raw_id, now) {
        return dot;
    }
    let dir = root.to_path_buf();
    let dot = tokio::task::spawn_blocking(move || headless::git_dot_for(&dir)).await.ok().flatten();
    state.readings.lock_ok().set_git(raw_id, dot, Instant::now());
    dot
}

/// A project's agent readings with no window, from the cache while fresh.
async fn headless_readings(state: &HostState, project: &ResolvedProject) -> headless::TurnReadings {
    let slot = state.readings.lock_ok().turn_slot(&project.raw_id, &project.tabs, Instant::now());
    slot.read(&state.config.state_dir, &project.raw_id).await
}

/// Whether a project answers the phone's search (`q` lower-cased): by its
/// name or a tag, or — after a leading `#` — by a tag alone, the desktop
/// search's rule (`shared/projectTags` `parseTagQuery`). A bare `#` lists
/// every tagged project; an empty query lists nothing.
pub(super) fn search_matches(label: &str, tags: &[String], q: &str) -> bool {
    let (text, tag_only) = match q.trim().strip_prefix('#') {
        Some(rest) => (rest.trim(), true),
        None => (q.trim(), false),
    };
    if tag_only && text.is_empty() {
        return !tags.is_empty();
    }
    if text.is_empty() {
        return false;
    }
    tags.iter().any(|tag| tag.to_lowercase().contains(text)) || (!tag_only && label.to_lowercase().contains(text))
}

pub(super) async fn projects(
    State(state): State<HostState>,
    headers: HeaderMap,
    Query(query): Query<ProjectQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let q = query.q.unwrap_or_default();
    if q.len() > 80 {
        return api_error(StatusCode::BAD_REQUEST, "query_too_long");
    }
    let q = q.to_lowercase();
    let view = query.view.as_deref().unwrap_or("active");
    if view != "active" && view != "search" {
        return api_error(StatusCode::BAD_REQUEST, "invalid_view");
    }
    let listed = catalog_snapshot
        .projects
        .iter()
        .filter(|p| {
            if view == "search" {
                search_matches(&p.public.label, &p.public.tags, &q)
            } else {
                p.public.live_sessions > 0
                    || p.public.status == "current"
                    || p.public.status == "active"
            }
        })
        .collect::<Vec<_>>();
    // Each row's agent tabs by state, from the readings the activity list
    // uses. Tmux session names are unique server-wide, so one map serves all.
    let agent_statuses = if listed.iter().any(|p| p.tabs.iter().any(|t| t.public.kind == "agent")) {
        let (_, statuses, _, _) = activity_readings(&state, listed.iter().copied()).await;
        statuses
            .into_iter()
            .map(|status| (status.tmux_session, status.status))
            .collect::<HashMap<_, _>>()
    } else {
        HashMap::new()
    };
    // Each row's git dot, from the desktop's own pills. Only asked when a
    // project is listed; a closed or older desktop leaves every row without one.
    let git = if listed.iter().any(|p| is_git_project(p)) {
        let desktop_socket = state.config.control_dir.join("desktop-control.sock");
        let request_id = new_request_id();
        match server_bridge::desktop_call(&state, &desktop_socket, &DesktopRequest::GitStates { request_id }).await {
            Ok(DesktopResponse::GitStates { states }) => states
                .into_iter()
                .filter_map(|row| git_dot(&row.state).map(|dot| (row.project_id, dot)))
                .collect::<HashMap<_, _>>(),
            // No window: probe the dots here (headless owner plan, H1b).
            response if desktop_down(&response) => {
                let mut dots = HashMap::new();
                for p in listed.iter().filter(|p| is_git_project(p)) {
                    if let Some(dot) = headless_git_dot(&state, &p.raw_id, &p.root).await {
                        dots.insert(p.raw_id.clone(), dot);
                    }
                }
                dots
            }
            _ => HashMap::new(),
        }
    } else {
        HashMap::new()
    };
    // A box row's members, narrowed to the projects this phone's catalog
    // lists (its own switch and device list): the phone folds those under
    // the box and never learns that any other member exists.
    let listable = catalog_snapshot
        .projects
        .iter()
        .filter(|p| p.public.kind == ScopeKind::Project)
        .map(|p| p.public.id.as_str())
        .collect::<std::collections::HashSet<_>>();
    let mut rows = listed
        .into_iter()
        .map(|p| {
            let mut public = p.public.clone();
            if let Some(members) = public.members.as_mut() {
                members.retain(|id| listable.contains(id.as_str()));
            }
            // The places a box tab can start in are the detail's alone.
            public.places.clear();
            public.places_hidden = 0;
            if is_git_project(p) {
                public.git = git.get(&p.raw_id).copied();
            }
            let mut agents = AgentCounts::default();
            for tab in p.tabs.iter().filter(|t| t.public.kind == "agent") {
                if let Some(status) = agent_statuses.get(&tab.tmux_name) {
                    agents.add(status);
                }
            }
            public.agents = agents.any().then_some(agents);
            public
        })
        .collect::<Vec<_>>();
    rows.sort_by_key(|p| {
        (
            std::cmp::Reverse(p.live_sessions > 0),
            std::cmp::Reverse(p.last_activity.unwrap_or(0)),
            p.label.to_lowercase(),
        )
    });
    (StatusCode::OK, Json(json!({ "projects": rows })))
}

/// One agent tab of any project, the way the phone's cross-project activity
/// list needs it: the ordinary tab row, plus the project it lives in. The list
/// is flat by design — a label on its own would not say where a session is —
/// and both project fields are the same opaque id and display label the project
/// list already publishes.
#[derive(Serialize)]
struct ActivityRow {
    #[serde(flatten)]
    tab: PublicTab,
    project_id: String,
    project_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    question: Option<PhoneQuestion>,
}

/// Where a status sorts in the activity list. A session waiting on a decision is
/// blocked on the reader and comes first; a finished or interrupted one is the
/// least urgent. Anything else never reaches this list.
pub(super) fn activity_rank(status: &str) -> u8 {
    match status {
        "question" => 0,
        "working" => 1,
        _ => 2,
    }
}

/// Every agent tab's status and prompt rows in one desktop round trip, and
/// whether the desktop answered. Without a window they come from the hooks'
/// turn records and the tabs' transcripts (headless owner plan, H1b).
async fn activity_readings<'a>(
    state: &HostState,
    projects: impl Iterator<Item = &'a ResolvedProject>,
) -> (
    bool,
    Vec<super::super::protocol::AgentTabStatus>,
    Vec<super::super::protocol::AgentTabPrompts>,
    Vec<super::super::protocol::TabQuestion>,
) {
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    match server_bridge::desktop_call(state, &desktop_socket, &DesktopRequest::Activity { request_id }).await {
        Ok(DesktopResponse::Activity { statuses, prompts, questions }) => (true, statuses, prompts, questions),
        response if desktop_down(&response) => {
            let mut statuses = Vec::new();
            let mut prompts = Vec::new();
            for project in projects {
                let readings = headless_readings(state, project).await;
                statuses.extend(readings.statuses);
                prompts.extend(readings.prompts);
            }
            (false, statuses, prompts, Vec::new())
        }
        _ => (false, vec![], vec![], vec![]),
    }
}

/// `GET /api/v1/activity` — every agent tab the desktop reports as working,
/// waiting on a decision, or done, across every project this phone may reach,
/// in one flat list. One desktop round trip serves the whole list: a per-project
/// `Catalog` call would be one round trip per project on every poll.
pub(super) async fn activity(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let (desktop_available, statuses, prompts, questions) = activity_readings(&state, catalog_snapshot.projects.iter()).await;
    // A server daemon is its own desktop: the phone must not wait for one.
    let desktop_available = desktop_available || state.web.on_server();
    // Tmux session names are unique across the whole server, so one map covers
    // every project's tabs.
    let statuses = statuses
        .into_iter()
        .map(|status| (status.tmux_session.clone(), status))
        .collect::<HashMap<_, _>>();
    let mut questions = questions.into_iter().map(|question| (question.tmux_session.clone(), question)).collect::<HashMap<_, _>>();
    let mut prompts = prompt_rows(prompts);
    let mut rows = Vec::new();
    for project in &catalog_snapshot.projects {
        for resolved in &project.tabs {
            if resolved.public.kind != "agent" {
                continue;
            }
            let Some(status) = statuses.get(&resolved.tmux_name) else {
                continue;
            };
            let mut tab = resolved.public.clone();
            tab.agent_status = Some(status.status.clone());
            tab.agent_model = status.model.clone();
            tab.agent_plan = status.plan;
            tab.agent_goal = status.goal;
            tab.agent_subagents = status.subagents;
            tab.working_at = status.working_at;
            tab.done_at = status.done_at;
            tab.turn_started_at = status.turn_started_at;
            tab.viewer_busy = state.terminal_registry.is_busy(&resolved.tmux_name);
            tab.prompts = prompts.remove(&resolved.tmux_name).unwrap_or_default();
            let question = questions
                .remove(&resolved.tmux_name)
                .filter(|_| status.status == "question" && !resolved.place.on_host())
                .and_then(|raw| {
                    let folders = off_worker(|| tab_folders(project, resolved));
                    phone_question(&raw, &folders.iter().map(String::as_str).collect::<Vec<_>>())
                });
            rows.push(ActivityRow {
                tab,
                project_id: project.public.id.clone(),
                project_label: project.public.label.clone(),
                question,
            });
        }
    }
    rows.sort_by(|a, b| {
        activity_rank(a.tab.agent_status.as_deref().unwrap_or_default())
            .cmp(&activity_rank(
                b.tab.agent_status.as_deref().unwrap_or_default(),
            ))
            .then(b.tab.last_activity.cmp(&a.tab.last_activity))
            .then(a.tab.label.to_lowercase().cmp(&b.tab.label.to_lowercase()))
    });
    (
        StatusCode::OK,
        Json(json!({ "tabs": rows, "desktop_available": desktop_available, "ai_off": ai_is_off(&state) })),
    )
}

/// The fewest characters of a session id that find its tab: a uuid's first
/// block. Shorter ones match names alone, so a paired phone cannot spell an id
/// out letter by letter from which tabs answer.
pub(super) const MIN_SESSION_QUERY: usize = 8;

/// Most tabs one search answers.
const MAX_TAB_HITS: usize = 50;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct TabQuery {
    q: Option<String>,
    project: Option<String>,
}

/// How a tab answers the search (`q` trimmed and lower-cased): `label` when its
/// name holds every word, `session` when one of its session ids starts with
/// `q` ([`MIN_SESSION_QUERY`] characters at least).
pub(super) fn tab_match(label: &str, sessions: &[String], q: &str) -> Option<&'static str> {
    let label = label.to_lowercase();
    if q.is_empty() {
        None
    } else if q.split_whitespace().all(|word| label.contains(word)) {
        Some("label")
    } else {
        (q.len() >= MIN_SESSION_QUERY && sessions.iter().any(|id| id.to_lowercase().starts_with(q))).then_some("session")
    }
}

/// The session ids a tab is known by: the one it was launched with, and the one
/// its CLI is in now, which the hooks record (a `/clear` or a resume moves it).
fn tab_sessions(state_dir: &std::path::Path, raw_id: &str, tab: &ResolvedTab) -> Vec<String> {
    let Some(uid) = tab.session_id.clone().filter(|id| !id.is_empty()) else {
        return Vec::new();
    };
    let shared = state_dir.join("live_sessions");
    let own = shared.join(crate::storage::project_key(raw_id));
    let live = [shared, own].into_iter().filter_map(|dir| crate::services::agent_session::read_live_session_in(&dir, &uid)).collect::<Vec<_>>();
    std::iter::once(uid).chain(live).collect()
}

/// `GET /api/v1/tabs/search?q=<words>[&project=<id>]`: the listed tabs, of one
/// project or of every one this phone may reach, whose name or session id
/// matches, the last used first. The ids are compared here and never answered:
/// a hit says only that one matched.
pub(super) async fn tabs_search(State(state): State<HostState>, headers: HeaderMap, Query(query): Query<TabQuery>) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let q = query.q.unwrap_or_default();
    if q.len() > 80 {
        return api_error(StatusCode::BAD_REQUEST, "query_too_long");
    }
    let q = q.trim().to_lowercase();
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let mut hits = Vec::new();
    for project in catalog_snapshot.projects.iter().filter(|p| query.project.as_ref().is_none_or(|id| *id == p.public.id)) {
        for resolved in &project.tabs {
            let sessions = if q.len() >= MIN_SESSION_QUERY { tab_sessions(&state.config.state_dir, &project.raw_id, resolved) } else { Vec::new() };
            let Some(matched) = tab_match(&resolved.public.label, &sessions, &q) else {
                continue;
            };
            let mut tab = resolved.public.clone();
            tab.viewer_busy = state.terminal_registry.is_busy(&resolved.tmux_name);
            hits.push(TabHit {
                row: ActivityRow { tab, project_id: project.public.id.clone(), project_label: project.public.label.clone(), question: None },
                matched,
            });
        }
    }
    hits.sort_by_key(|hit| (std::cmp::Reverse(hit.row.tab.last_activity), hit.row.tab.label.to_lowercase()));
    hits.truncate(MAX_TAB_HITS);
    (StatusCode::OK, Json(json!({ "tabs": hits })))
}

/// One tab a search found, and by what (`label` or `session`).
#[derive(Serialize)]
struct TabHit {
    #[serde(flatten)]
    row: ActivityRow,
    matched: &'static str,
}

/// What a phone sends to make a new project: its name, nothing else.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewProjectBody {
    name: String,
}

/// `POST /api/v1/projects` — a new, empty project from the phone, always a
/// folder in the projects folder and open to this phone alone
/// (`projects::create_project_for_phone`). No import, and no path crosses:
/// the phone sends a name and gets the new row back. It works with the window
/// closed (the registry is a file the owner writes); an open window is told
/// to re-read it.
pub(super) async fn new_project(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(request) = request_body::parse_json::<NewProjectBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let create = state.spawner.new_project.clone();
    let device = phone.device_id().to_string();
    let raw_id = match off_worker(move || create(&request.name, &device)) {
        Ok(raw_id) => raw_id,
        Err(refusal) => {
            if let PhoneProjectRefusal::Failed(why) | PhoneProjectRefusal::Unavailable(why) = &refusal {
                eprintln!("mobile: a phone's new project was not created ({}): {why}", refusal.code());
            }
            let status = match refusal {
                PhoneProjectRefusal::InvalidName => StatusCode::BAD_REQUEST,
                PhoneProjectRefusal::Exists => StatusCode::CONFLICT,
                PhoneProjectRefusal::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
                PhoneProjectRefusal::Failed(_) => StatusCode::INTERNAL_SERVER_ERROR,
            };
            return api_error(status, refusal.code());
        }
    };
    poke_window(&state, None, &["projects"]);
    for _ in 0..8 {
        if let Ok(next) = catalog_fresh(&state, &phone) {
            if let Some(project) = next.projects.iter().find(|p| p.raw_id == raw_id) {
                return (StatusCode::CREATED, Json(json!({ "project": project.public })));
            }
        }
        tokio::time::sleep(Duration::from_millis(125)).await;
    }
    api_error(StatusCode::GATEWAY_TIMEOUT, "project_pending")
}

pub(super) async fn project(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some(project) = catalog_snapshot.project(&project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    // The project screen reads this every 5 s while it is on screen: the
    // desktop marks the scope as being looked into (`presence.rs`).
    state.sightings.saw(phone.device_id(), &project.raw_id);
    let mut tabs = project
        .tabs
        .iter()
        .map(|t| {
            let mut row = t.public.clone();
            row.viewer_busy = state.terminal_registry.is_busy(&t.tmux_name);
            row
        })
        .collect::<Vec<_>>();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    // `desktop_available` is whether the desktop *answered*, not whether its
    // socket file exists: that file outlives an exit (and every crash), so the
    // phone was told the desktop was there for as long as it stayed closed —
    // and on Windows the nominal path is never a file, so it was never told.
    // A closed desktop refuses the connect at once, on both.
    let request_id = new_request_id();
    let (desktop_available, agents, statuses, schedules, prompts, timings, closed, git, diverged_count) = match server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::Catalog {
            request_id,
            project_id: Some(project.raw_id.clone()),
        },
    )
    .await
    {
        Ok(DesktopResponse::Catalog {
            agents,
            statuses,
            schedules,
            prompts,
            timings,
            closed,
            git,
            diverged: diverged_count,
        }) => (true, agents, statuses, schedules, prompts, timings, closed, git, diverged_count),
        // No window: the same rows off the state dir (headless owner plan,
        // H1b); the closed row is what the owner closed (H3).
        response if desktop_down(&response) => {
            if let Err(error) = still_reached(&state, &phone, &project.raw_id, None) {
                return error;
            }
            let state_dir = &state.config.state_dir;
            let agents = headless::agents(state_dir, &host_key(&state), &*state.spawner.installed)
                .into_iter()
                .map(|choice| choice.public)
                .collect();
            let readings = headless_readings(&state, project).await;
            let schedules = headless::schedule_summaries(state_dir, &project.raw_id, &project.tabs, chrono::Local::now());
            let git = if is_git_project(project) {
                headless_git_dot(&state, &project.raw_id, &project.root).await.map(str::to_string)
            } else {
                None
            };
            let closed = headless::closed_tabs(state_dir, &project.raw_id);
            (false, agents, readings.statuses, schedules, readings.prompts, readings.timings, closed, git, None)
        }
        _ => (false, vec![], vec![], vec![], vec![], vec![], vec![], None, None),
    };
    let desktop_available = desktop_available || state.web.on_server();
    let mut public = project.public.clone();
    // Only the list folds members under a box, and only there are they
    // narrowed to what this phone may see: the detail sends none.
    public.members = None;
    if is_git_project(project) {
        public.git = git.as_deref().and_then(git_dot);
    }
    // The assistant scope starts chats from its own launches, never a plain
    // agent: the ＋ sheet's agent list would only offer what the create refuses.
    let agents = if public.kind == ScopeKind::Assistant { Vec::new() } else { agents };
    let closed = closed_tab_rows(closed);
    let archived = archived_tab_rows(&state.config.state_dir, &project.raw_id, project.public.kind == ScopeKind::Assistant, phone_shells(&state, &phone));
    let mut timings = timings
        .into_iter()
        .map(|timing| (timing.tmux_session.clone(), timing))
        .collect::<HashMap<_, _>>();
    let statuses = statuses
        .into_iter()
        .map(|status| (status.tmux_session.clone(), status))
        .collect::<HashMap<_, _>>();
    let mut schedules = schedules
        .into_iter()
        .map(|row| {
            (
                row.tmux_session,
                TabSchedules {
                    total: row.total,
                    enabled: row.enabled,
                    next: row.next,
                    upcoming: row
                        .upcoming
                        .into_iter()
                        .map(|prompt| TabPrompt {
                            text: prompt.text,
                            at: prompt.at,
                        })
                        .collect(),
                },
            )
        })
        .collect::<HashMap<_, _>>();
    let mut prompts = prompt_rows(prompts);
    for (tab, resolved) in tabs.iter_mut().zip(&project.tabs) {
        if tab.kind == "agent" {
            if let Some(status) = statuses.get(&resolved.tmux_name) {
                tab.agent_status = Some(status.status.clone());
                tab.agent_model = status.model.clone();
                tab.agent_plan = status.plan;
                tab.agent_goal = status.goal;
                tab.agent_subagents = status.subagents;
                tab.working_at = status.working_at;
                tab.done_at = status.done_at;
                tab.turn_started_at = status.turn_started_at;
            } else if let Some(timing) = timings.remove(&resolved.tmux_name) {
                // A read turn has no status, but it still sorts by when it ran
                // and still names its model.
                tab.agent_model = timing.model;
                tab.agent_plan = timing.plan;
                tab.agent_goal = timing.goal;
                tab.agent_subagents = timing.subagents;
                tab.working_at = timing.working_at;
                tab.done_at = timing.done_at;
                tab.turn_started_at = timing.turn_started_at;
            }
            tab.schedules = schedules.remove(&resolved.tmux_name);
            // Published whether or not the tab has a status: a quiet session's
            // last prompt is the reading its card exists to carry.
            tab.prompts = prompts.remove(&resolved.tmux_name).unwrap_or_default();
        }
    }
    if is_git_project(project) {
        for (tab, (worktree, subagents)) in tabs.iter_mut().zip(project_tab_worktrees(&state, project).await) {
            tab.worktree = worktree;
            tab.subagent_worktrees = subagents;
        }
    }
    let host_files = has_host_files(project) && files::files_open(&state.config.state_dir);
    let diverged_offered = has_diverged_list(project) && files::files_open(&state.config.state_dir);
    (
        StatusCode::OK,
        Json(
            json!({ "project": public, "tabs": tabs, "desktop_available": desktop_available, "agents": agents, "closed": closed, "archived": archived,
                // Whether this project's 📁 answers (`files.rs`): the host-wide
                // switch, and a project with a folder rather than a box, the
                // root console or a project the phone has no folder of.
                "files": is_git_project(project) && files::files_open(&state.config.state_dir),
                // Whether the 📁 is missing only because of that switch, which
                // the project screen then names.
                "files_off": !files::files_open(&state.config.state_dir),
                // Whether the 📁 has a remote side too (`host_files`): the same
                // switch, and a remote project's primary host.
                "host_files": host_files,
                // What the remote side's switch is called: the primary's label,
                // as the ＋ sheet's machines are (`machine_label`).
                "host_label": project.primary_host.as_ref().filter(|_| host_files).map(super::super::discovery::machine_label),
                // Whether the drawer offers Diverged (`diverged`), how many
                // files the window last found there, and whether its actions
                // answer (`project_sync`).
                "diverged": diverged_offered,
                "diverged_count": diverged_count.filter(|_| diverged_offered),
                "sync_writes": diverged_offered && diverged::sync_open(&state.config.state_dir),
                // Whether the scope has a folder at all, and what the phone may
                // create in it (`all`, `agents` or `none`): the phone words the
                // reason and offers only what these allow, never a project type.
                "folder": project.has_folder(),
                "create": project.create,
                // Whether the phone may offer a new shell (`phone_shells`).
                "shells": phone_shells(&state, &phone),
                // Whether the ＋ sheet offers Desktop (`desktop_images_open`).
                "desktop_images": desktop_images_open(&state.config.state_dir),
                // `tmux` where tabs attach through tmux; `unsupported` on a
                // host with none (Windows), where the phone hides ＋, Schedule
                // and Mark up's Submit (`terminals_support`).
                "terminals": terminals_support() }),
        ),
    )
}

/// The desktop's per-tab prompt rows, keyed by tmux name and bounded again on
/// the way out. The desktop already caps both the count and the length, but
/// this is the browser boundary and the far side is somebody else's build: the
/// caps are re-applied here so a desktop one version ahead cannot widen what
/// reaches the phone.
pub(super) fn prompt_rows(rows: Vec<super::super::protocol::AgentTabPrompts>) -> HashMap<String, Vec<TabPrompt>> {
    rows.into_iter()
        .map(|row| {
            let prompts = row
                .prompts
                .into_iter()
                .rev()
                .take(MAX_TAB_PROMPTS)
                .map(|prompt| TabPrompt {
                    text: prompt.text.chars().take(MAX_TAB_PROMPT_CHARS).collect(),
                    at: prompt.at,
                })
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            (row.tmux_session, prompts)
        })
        .collect()
}

/// `GET /api/v1/projects/{project_id}/launch-options` — what the ＋ sheet can
/// start an agent in: the project's linked worktrees (opaque ids, directory
/// and branch names — never a path) and each agent's cloud launches.
pub(super) async fn launch_options(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some(project) = catalog_snapshot.project(&project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    if project.public.kind == ScopeKind::Assistant {
        // Answered here, window or not: the options are the desktop's own
        // command run in this process, and the scope has no worktree, cloud
        // session, sign-in tab or local-model agent to ask the window about.
        // Bounded below the phone's 10 s default: its keychain reads (4 s
        // each against a stalled keyring) and the Ollama probe (3 s) add up
        // past it, and the phone then asked whether Tailscale was on.
        let options = tokio::time::timeout(ASSISTANT_OPTIONS_DEADLINE, (state.spawner.assistant_options)()).await;
        return match options.unwrap_or_else(|_| Err("assistant_options_timeout".into())) {
            Ok(options) => (
                StatusCode::OK,
                Json(json!({
                    "worktrees": [],
                    "cloud": [],
                    "sign_in": [],
                    "local": null,
                    "assistant": super::super::assistant::phone_options(&host_key(&state), &options),
                })),
            ),
            Err(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "assistant_unavailable"),
        };
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::LaunchOptions {
            request_id,
            project_id: project.raw_id.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        // No window: the ＋ sheet offers what the owner can start — the
        // project folder, a shell, a plain agent (headless owner plan, H3)
        // and a project's cloud sessions. Worktrees, sign-ins, local models
        // and API-key agents wait for the window, so none is listed.
        let cloud = if project.public.kind == ScopeKind::Project && !project.pinned {
            headless::cloud_options(&headless::agents(&state.config.state_dir, &host_key(&state), &*state.spawner.installed))
        } else {
            Vec::new()
        };
        return (
            StatusCode::OK,
            Json(json!({ "worktrees": [], "cloud": cloud, "sign_in": [], "local": null, "desktop_available": state.web.on_server(), "here": !project.pinned })),
        );
    }
    match response {
        Ok(DesktopResponse::LaunchOptions {
            worktrees,
            cloud,
            sign_in,
            local,
            api_key,
            local_runtimes,
        }) => {
            // Where an agent may start besides the mirror: the sidecar's own
            // list, since only it knows the masters the desktop holds.
            let hosts = if matches!(project.create, super::super::discovery::CreateVerdict::None) {
                Vec::new()
            } else {
                phone_machines(&state, project).await
            };
            // A project that lives only on its host has no "this computer":
            // a worktree, a cloud session, a sign-in, a local model and an API
            // key all start here, so none is listed (`creatable` refuses them).
            if project.pinned {
                return (
                    StatusCode::OK,
                    Json(json!({ "worktrees": [], "cloud": [], "sign_in": [], "local": null, "api_key": [], "hosts": hosts, "here": false })),
                );
            }
            // The runtimes' groups are rebuilt here (`local_models::sanitize_launch`):
            // only ids, names and codes cross, and the key is absent with none saved.
            let mut options = json!({ "worktrees": worktrees, "cloud": cloud, "sign_in": sign_in, "local": local, "api_key": api_key, "hosts": hosts, "here": true });
            let groups = local_models::sanitize_launch(&local_runtimes);
            if !groups.is_empty() {
                options["local_runtimes"] = serde_json::Value::Array(groups);
            }
            (StatusCode::OK, Json(options))
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "desktop_unavailable" {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

pub(super) async fn activate_project(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<ActivateQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some(project) = catalog_snapshot.project(&project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    // A named tab must be one of this scope's own; its tmux name is what the
    // window knows it by.
    let mut chat_running = false;
    let tmux_session = match query.tab.as_deref() {
        None => None,
        Some(tab_id) => match catalog_snapshot.tab(tab_id) {
            // The phone's "restart for phone": a host tab is never the
            // window's to wrap, so the desktop is not switched for one.
            Some((owner, tab)) if owner.raw_id == project.raw_id && tab.place.on_host() => {
                return api_error(StatusCode::CONFLICT, "tab_on_host");
            }
            Some((owner, tab)) if owner.raw_id == project.raw_id => {
                chat_running = tab.public.available;
                Some(tab.tmux_name.clone())
            }
            _ => return api_error(StatusCode::NOT_FOUND, "tab_not_found"),
        },
    };
    // Opening a chat that is not running starts it: not while AI is off.
    if project.public.kind == ScopeKind::Assistant && tmux_session.is_some() && !chat_running {
        if let Err(error) = ai_off_guard(&state) {
            return error;
        }
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::Activate {
            request_id,
            project_id: project.raw_id.clone(),
            tmux_session: tmux_session.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project.raw_id, tmux_session.as_deref()) {
            return error;
        }
        // No window: the registry entry is marked active under the file's
        // lock, and the next window restores it open (headless owner plan,
        // H3). A box or the root console has no such status.
        // A chat of the assistant's scope the phone is opening: its process
        // ends with its CLI (no shell is left behind), and no window means
        // nobody to start it again, so the owner does, detached, like the
        // create did. One that is running is left alone.
        if project.public.kind == ScopeKind::Assistant {
            let Some(tmux) = tmux_session.as_deref() else {
                return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
            };
            if !chat_running {
                if let Err(refusal) = headless::start_chat(&state.config.state_dir, project, tmux, &state.spawner.launch).await {
                    return headless_create_error(refusal);
                }
                catalog_stale(&state);
                poke_window(&state, Some(&project.raw_id), &["workspace"]);
            }
            return (StatusCode::OK, Json(json!({ "status": "activated", "desktop_available": state.web.on_server() })));
        }
        if project.public.kind != ScopeKind::Project {
            return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
        }
        return match headless::activate(&state.config.state_dir, &project.raw_id) {
            Ok(()) => {
                catalog_stale(&state);
                poke_window(&state, Some(&project.raw_id), &["projects"]);
                (StatusCode::OK, Json(json!({ "status": "activated", "desktop_available": state.web.on_server() })))
            }
            Err(why) => {
                eprintln!("mobile: an activate with no window failed: {why}");
                api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable")
            }
        };
    }
    match response {
        Ok(DesktopResponse::Activated) => (StatusCode::OK, Json(json!({ "status": "activated" }))),
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "desktop_unavailable" {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}
