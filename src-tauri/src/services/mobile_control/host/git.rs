//! The phone's git routes: the project's git overview, the worktrees its tabs
//! run in, and the Diverged list of a synced remote project (preview, resolve,
//! diff).

use super::*;

/// The linked worktree each of the project's tabs works in, in tab order, for
/// its card — and the worktrees its subagents at work are in, other than that
/// one. Only agent tabs are named: where the agent is now and where its
/// subagents are come off its transcript (`agent_transcript::live_folders`,
/// window or not); a tab with none yet is where it launched. Git is asked only
/// when one of those folders is outside the project folder — a tab there is in
/// its own checkout by definition — so a project without worktrees never
/// spawns git on the screen's poll.
pub(super) async fn project_tab_worktrees(
    state: &HostState,
    project: &super::super::discovery::ResolvedProject,
) -> Vec<(Option<git_overview::TabWorktree>, Vec<git_overview::SubagentWorktree>)> {
    let tabs: Vec<(bool, Option<String>, String, String)> = project
        .tabs
        .iter()
        .map(|tab| {
            let session = tab.session_id.clone().filter(|id| !id.is_empty() && !tab.local_model);
            // A host tab's folders are on the host: no worktree here is its.
            (tab.public.kind == "agent" && !tab.place.on_host(), session, tab.cmd.clone(), tab.cwd.clone())
        })
        .collect();
    let launched: Vec<(String, Vec<String>)> =
        tabs.iter().map(|(agent, _, _, cwd)| (if *agent { cwd.clone() } else { String::new() }, Vec::new())).collect();
    let raw_id = project.raw_id.clone();
    let folders = tokio::task::spawn_blocking(move || {
        tabs.into_iter()
            .map(|(agent, session, cmd, cwd)| {
                if !agent {
                    return (String::new(), Vec::new());
                }
                let live = session
                    .map(|uid| crate::services::agent_transcript::live_folders(&cmd, Some(&raw_id), &uid))
                    .unwrap_or_default();
                (live.cwd.unwrap_or(cwd), live.subagents)
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or(launched);
    let all: Vec<&str> = folders
        .iter()
        .flat_map(|(cwd, subagents)| std::iter::once(cwd.as_str()).chain(subagents.iter().map(String::as_str)))
        .collect();
    let spots = worktree_spots_for(state, project, &all).await;
    let Some(spots) = spots else {
        return vec![(None, Vec::new()); folders.len()];
    };
    let mut named = git_overview::tab_worktrees(&spots, &all).into_iter();
    folders
        .iter()
        .map(|(_, subagents)| {
            let own = named.next().flatten();
            let others = git_overview::subagent_worktrees(own.as_ref(), named.by_ref().take(subagents.len()));
            (own, others)
        })
        .collect()
}

/// The project's worktrees as tab spots, for naming `cwds` — `None` when
/// none of them is outside the project folder, without asking git. The list
/// is one hardened `git worktree list`, cached per project for
/// `git_overview::SPOT_TTL`, and taken again at once when a folder is in no
/// worktree of the cached one (`SpotCache::first_miss`): a subagent's new
/// worktree is named on the next poll.
pub(super) async fn worktree_spots_for(
    state: &HostState,
    project: &super::super::discovery::ResolvedProject,
    cwds: &[&str],
) -> Option<Vec<git_overview::WorktreeSpot>> {
    let elsewhere: Vec<&str> = cwds
        .iter()
        .copied()
        .filter(|cwd| !cwd.is_empty() && std::path::Path::new(cwd) != project.root)
        .collect();
    if elsewhere.is_empty() {
        return None;
    }
    let cached = state
        .worktree_spots
        .lock_ok()
        .get(&project.raw_id, Instant::now());
    if let Some(spots) = cached {
        let unplaced: Vec<&str> = elsewhere.iter().copied().filter(|cwd| git_overview::unplaced(&spots, cwd)).collect();
        let retry = !unplaced.is_empty()
            && state
                .worktree_spots
                .lock_ok()
                .first_miss(&project.raw_id, &unplaced);
        if !retry {
            return Some(spots);
        }
    }
    let root = project.root.clone();
    let spots = tokio::task::spawn_blocking(move || git_overview::worktree_spots(&root))
        .await
        .unwrap_or_default();
    state
        .worktree_spots
        .lock_ok()
        .set(&project.raw_id, spots.clone(), Instant::now());
    Some(spots)
}

/// `GET /api/v1/projects/{project_id}/git` — the project's worktrees, branches
/// and remote branches for the phone's Git sheet (`git_overview`). Answered
/// here, window open or not: every fact is a hardened local git read. A box or
/// the root console is `not_a_project`. Read-only; cached per project for
/// `git_overview::TTL`.
pub(super) async fn project_git(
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
    if !is_git_project(project) {
        return api_error(StatusCode::NOT_FOUND, "not_a_project");
    }
    let raw_id = project.raw_id.clone();
    if let Some(cached) = state
        .git_overview
        .lock_ok()
        .get(&raw_id, Instant::now())
    {
        return (StatusCode::OK, Json(json!(cached)));
    }
    let root = project.root.clone();
    let key = host_key(&state);
    // A host tab runs in the host's tree, which no local worktree counts.
    let tab_cwds: Vec<String> = project.tabs.iter().filter(|tab| !tab.place.on_host()).map(|tab| tab.cwd.clone()).collect();
    let Ok(overview) = tokio::task::spawn_blocking(move || git_overview::probe(&root, &key, &tab_cwds)).await else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "git_failed");
    };
    state
        .git_overview
        .lock_ok()
        .set(&raw_id, overview.clone(), Instant::now());
    (StatusCode::OK, Json(json!(overview)))
}

/// Whether a scope has a Diverged list: a remote (not VM) project with a local
/// mirror. A remote-only project has no second copy to diverge from.
pub(super) fn has_diverged_list(project: &super::super::discovery::ResolvedProject) -> bool {
    is_git_project(project) && project.host == super::super::discovery::ProjectHost::Remote
}

/// The raw id a Diverged request works on. Closed — `files_off` — unless the
/// browser switch is on, read per request, as the list shows what the library
/// would; a scope with no mirror is `diverged_unavailable`.
fn diverged_scope(state: &HostState, phone: &Phone, project_id: &str) -> Result<String, (StatusCode, Json<serde_json::Value>)> {
    if !files::files_open(&state.config.state_dir) {
        return Err(api_error(StatusCode::NOT_FOUND, "files_off"));
    }
    let catalog = catalog(state, phone)?;
    let Some(project) = catalog.project(project_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "project_not_found"));
    };
    if !has_diverged_list(project) {
        return Err(api_error(StatusCode::NOT_FOUND, "diverged_unavailable"));
    }
    Ok(project.raw_id.clone())
}

/// What the window said to a Diverged request that is not its answer. The
/// window repeats the sidecar's checks (the reach, `project_sync`, the HPC
/// hosts, the preview's fingerprint), and each refusal keeps its name; any
/// other error is the transfer's, and its words stay on that side.
fn diverged_desktop_error(response: Result<DesktopResponse, String>) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Error { code, .. }) if code == "sync_off" || code == "hpc_host" => {
            api_error(StatusCode::FORBIDDEN, if code == "sync_off" { "sync_off" } else { "hpc_host" })
        }
        // Its Mobile switch went off since this side's look, or during the
        // window's status pass: refused as the other routes refuse it.
        Ok(DesktopResponse::Error { code, .. }) if code == "project_ineligible" => api_error(StatusCode::BAD_REQUEST, "project_ineligible"),
        Ok(DesktopResponse::Error { code, .. }) if code == "preview_stale" => api_error(StatusCode::CONFLICT, "preview_stale"),
        Ok(DesktopResponse::Error { code, .. }) if code != "desktop_unavailable" => {
            eprintln!("mobile: the window refused a Diverged request: {code}");
            api_error(StatusCode::CONFLICT, "sync_failed")
        }
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// The paths a body's `files` name, for a route that acts on them: at least
/// one, at most a shown list's worth, and every token one of this project's.
fn diverged_paths(state: &HostState, raw_id: &str, tokens: &[String]) -> Result<Vec<String>, (StatusCode, Json<serde_json::Value>)> {
    if tokens.is_empty() || tokens.len() > diverged::MAX_ROWS {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_request"));
    }
    diverged::open_all(&host_key(state), raw_id, tokens).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "file_not_found"))
}

/// `GET /api/v1/projects/{project_id}/diverged` — the project's diverged and
/// new files (`diverged::Listing`) and whether the window reached the host.
/// Read-only, and only with a window: the host side is its SSH session's.
pub(super) async fn diverged_list(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let raw_id = match diverged_scope(&state, &phone, &project_id) {
        Ok(raw_id) => raw_id,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::SyncDiverged { request_id: new_request_id(), project_id: raw_id.clone() },
    )
    .await;
    match response {
        Ok(DesktopResponse::Diverged { connected, files }) => match diverged::listing(&host_key(&state), &raw_id, files) {
            Ok(listing) => {
                let mut answer = json!(listing);
                answer["connected"] = json!(connected);
                answer["writes"] = json!(diverged::sync_open(&state.config.state_dir));
                (StatusCode::OK, Json(answer))
            }
            Err(error) => files_error(error),
        },
        other => diverged_desktop_error(other),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DivergedPreviewBody {
    /// Any op but `forget`.
    #[serde(default)]
    op: Option<SyncOp>,
    /// What an older phone sent for `op`: a transfer's direction. Its token
    /// is still handed back, so the refusal comes from the resolve.
    #[serde(default)]
    direction: Option<SyncDirection>,
    files: Vec<String>,
}

impl DivergedPreviewBody {
    /// The op previewed: `op`, or the older `direction`; never both and never
    /// `forget`, which has nothing to preview.
    fn previewed_op(&self) -> Option<SyncOp> {
        let op = match (self.op, self.direction) {
            (Some(op), None) => op,
            (None, Some(direction)) => direction.into(),
            _ => return None,
        };
        op.needs_preview().then_some(op)
    }
}

/// `POST /api/v1/projects/{project_id}/diverged/preview` with `{ "op",
/// "files": [token…] }` — what the act would do, for the phone's
/// confirmation (`sync_transfer_preview` for a transfer; the files a deletion
/// would remove). Reads only, but it prices an act only `project_sync` allows,
/// so it is closed with the act. The answer carries `token`: the window's
/// fingerprint of the rows it read, sealed (`diverged::preview_token`) for
/// ten minutes against this op over exactly these files. `resolve` takes no
/// destructive op without it.
pub(super) async fn diverged_preview(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let raw_id = match diverged_scope(&state, &phone, &project_id) {
        Ok(raw_id) => raw_id,
        Err(error) => return error,
    };
    if !diverged::sync_open(&state.config.state_dir) {
        return api_error(StatusCode::FORBIDDEN, "sync_off");
    }
    let Ok(preview_body) = request_body::parse_json::<DivergedPreviewBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let Some(op) = preview_body.previewed_op() else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let paths = match diverged_paths(&state, &raw_id, &preview_body.files) {
        Ok(paths) => paths,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::SyncPreview { request_id: new_request_id(), project_id: raw_id.clone(), op, paths: paths.clone() },
    )
    .await;
    match response {
        Ok(DesktopResponse::SyncPreview { preview, fingerprint }) => {
            // A window that sent no usable fingerprint is one this sidecar
            // cannot bind a resolve to: no token, so no destructive act.
            let Some(token) = diverged::preview_token(&host_key(&state), &raw_id, op, &paths, &fingerprint, crate::clock::now_secs()) else {
                return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
            };
            (StatusCode::OK, Json(json!({ "preview": preview, "token": token })))
        }
        other => diverged_desktop_error(other),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DivergedResolveBody {
    op: SyncOp,
    files: Vec<String>,
    /// The `token` of the preview the phone confirmed; every op but `forget`.
    #[serde(default)]
    token: Option<String>,
}

/// `POST /api/v1/projects/{project_id}/diverged/resolve` with `{ "op",
/// "files": [token…], "token" }` — take a side, complete a deletion or
/// forget, file by file, over the commands the desktop's orange view calls.
/// `403 sync_off` unless `project_sync` is on. Every op but `forget` needs the
/// preview's `token` for this op over exactly these files, or it is refused
/// `409 preview_required` / `preview_stale` and nothing reaches the window;
/// the window then checks the token's fingerprint against a fresh status pass
/// and refuses `preview_stale` too if the rows moved. Answers `{ done,
/// failed, skipped }`; a window that overruns the deadline is
/// `desktop_unavailable`, and it is still working: the phone says it does not
/// know and reads the list again.
pub(super) async fn diverged_resolve(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let raw_id = match diverged_scope(&state, &phone, &project_id) {
        Ok(raw_id) => raw_id,
        Err(error) => return error,
    };
    if !diverged::sync_open(&state.config.state_dir) {
        return api_error(StatusCode::FORBIDDEN, "sync_off");
    }
    let Ok(DivergedResolveBody { op, files, token }) = request_body::parse_json(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let paths = match diverged_paths(&state, &raw_id, &files) {
        Ok(paths) => paths,
        Err(error) => return error,
    };
    let expect = if op.needs_preview() {
        match diverged::open_preview_token(&host_key(&state), &raw_id, op, &paths, token.as_deref(), crate::clock::now_secs()) {
            Ok(fingerprint) => Some(fingerprint),
            Err(refusal) => return api_error(StatusCode::CONFLICT, refusal.code()),
        }
    } else {
        None
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::SyncResolve { request_id: new_request_id(), project_id: raw_id, op, paths, expect },
    )
    .await;
    match response {
        Ok(DesktopResponse::SyncResolved { done, failed, skipped }) => {
            (StatusCode::OK, Json(json!({ "done": done, "failed": failed, "skipped": skipped })))
        }
        other => diverged_desktop_error(other),
    }
}

/// `GET /api/v1/projects/{project_id}/diverged/diff?file=<token>` — the
/// mirror's copy against the host's as a unified diff (`sync_diff`). The token
/// names one listed file, so this reads no more than the library would.
pub(super) async fn diverged_diff(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let raw_id = match diverged_scope(&state, &phone, &project_id) {
        Ok(raw_id) => raw_id,
        Err(error) => return error,
    };
    let Some(path) = query.get("file").and_then(|token| diverged::unseal(&host_key(&state), &raw_id, token)) else {
        return api_error(StatusCode::NOT_FOUND, "file_not_found");
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::SyncDiff { request_id: new_request_id(), project_id: raw_id, path },
    )
    .await;
    match response {
        Ok(DesktopResponse::SyncDiff { diff, cut }) => (StatusCode::OK, Json(json!({ "diff": diff, "cut": cut }))),
        other => diverged_desktop_error(other),
    }
}
