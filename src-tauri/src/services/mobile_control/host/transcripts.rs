//! The phone's reading of an agent tab's conversation: status, transcript,
//! suggested next prompt, uncommitted files, changes, named files and artifacts.
//! Every shell command line, waiting tool and tool-call detail crosses masked
//! (`mask_shell_commands`, `mask_waiting_tools`, `mask_steps`): `phone_transcript`
//! is the one place a transcript is shaped for the phone.

use super::*;

/// `?refresh=1` — ask the desktop to run the agent's CLI again rather than
/// answering from its own short-lived cache. Anything else reads as "no".
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct AgentStatusQuery {
    pub(super) refresh: Option<String>,
}

/// `GET /api/v1/tabs/{tab_id}/status` — the phone's status button on an agent
/// tab. The desktop answers with what the session is doing plus the panel its
/// CLI prints for `/usage`; reading that panel may spawn the CLI once in print
/// mode, which is why this request carries a longer deadline than the other
/// control calls (`DesktopRequest::response_timeout`).
pub(super) async fn agent_status(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<AgentStatusQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let refresh = matches!(query.refresh.as_deref(), Some("1" | "true"));
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::AgentStatus {
            request_id,
            project_id,
            tmux_session,
            refresh,
        },
    )
    .await;
    if desktop_down(&response) {
        // No window: the state and today's tally off the files; the CLI's
        // usage panel needs the window (headless owner plan, H3).
        let Ok(snapshot) = catalog(&state, &phone) else {
            return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
        };
        let Some((project, tab)) = snapshot.tab(&tab_id) else {
            return api_error(StatusCode::NOT_FOUND, "tab_not_found");
        };
        let mut report = headless::agent_status(&state.config.state_dir, project, tab);
        if state.web.on_server() {
            report.usage.error = Some("no_usage_readout".into());
        }
        return (StatusCode::OK, Json(json!({ "report": report, "desktop_available": state.web.on_server() })));
    }
    match response {
        Ok(DesktopResponse::AgentStatus { report }) => (
            StatusCode::OK,
            Json(json!({ "report": report })),
        ),
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "tab_not_found" {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `?version=` is the fingerprint the phone last saw; `?limit=` how many of
/// the newest turns it wants; `?subagent=` the handle on an `agent` entry,
/// whose conversation is read instead. Anything else is refused.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct TranscriptQuery {
    version: Option<String>,
    limit: Option<usize>,
    subagent: Option<String>,
}

/// `GET /api/v1/tabs/{tab_id}/transcript` — the stored conversation behind
/// an agent tab, for the phone's Focus view. The desktop reads the CLI's own
/// transcript (`services::agent_transcript`) and answers with its prompts and
/// answers, or with why it cannot (`available: false`); a phone that hands
/// back the `version` it last saw is answered `unchanged`.
pub(super) async fn agent_transcript(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<TranscriptQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // A handle is a digest the desktop minted; anything else is not one.
    if query
        .subagent
        .as_deref()
        .is_some_and(|token| !crate::services::agent_transcript::is_subagent_token(token))
    {
        return api_error(StatusCode::BAD_REQUEST, "invalid_subagent");
    }
    let (project_id, tab) = match agent_tab(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::AgentTranscript {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tab.tmux_name.clone(),
            subagent: query.subagent.clone(),
            version: query.version.clone(),
            limit: query.limit,
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project_id, Some(&tab.tmux_name)) {
            return error;
        }
        // No window: the CLI's own transcript is read here, off the tab record.
        let transcript = tokio::task::spawn_blocking(move || {
            // A local model's reasoning too, as the window's bridge reads it.
            headless::transcript_with(
                &project_id,
                &tab,
                query.subagent.as_deref(),
                query.version.as_deref(),
                query.limit,
                true,
            )
        })
        .await
        .unwrap_or_else(|_| crate::services::agent_transcript::AgentTranscript::unavailable("read_failed"));
        let transcript = phone_transcript(&state, &phone, &tab_id, transcript).await;
        return (
            StatusCode::OK,
            Json(json!({ "transcript": transcript, "desktop_available": state.web.on_server() })),
        );
    }
    match response {
        Ok(DesktopResponse::AgentTranscript { transcript }) => (
            StatusCode::OK,
            Json(json!({ "transcript": phone_transcript(&state, &phone, &tab_id, *transcript).await })),
        ),
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "tab_not_found" {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `?phase=warm|final` (`final` when absent). Anything else is refused.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct NextPromptQuery {
    phase: Option<String>,
}

/// Entries read for a next-prompt suggestion: enough for a long turn whole.
const NEXT_PROMPT_LIMIT: usize = 400;

/// `GET /api/v1/tabs/{tab_id}/next-prompt?phase=warm|final` — the
/// local-model "what's next" suggestion for the agent tab's newest turn
/// (`services::next_prompt`), for the phone's composer. With the window open
/// the window answers it (`DesktopRequest::AgentNextPrompt`, one run per turn
/// for both screens); with none, the CLI's own transcript is read off the tab
/// record and the loopback Ollama run happens here, cached per turn. Answers only `text`,
/// `status` and the `model` that wrote the text — no turn key, no id, no path —
/// and always a status, never an error, once the tab resolves.
pub(super) async fn tab_next_prompt(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<NextPromptQuery>,
) -> impl IntoResponse {
    use crate::services::next_prompt::Phase;
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // `complete` carries a draft: it is the POST's alone.
    let Some(phase) = Phase::parse(query.phase.as_deref().unwrap_or("final")).filter(|phase| *phase != Phase::Complete) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_phase");
    };
    next_prompt_for(&state, &phone, &tab_id, phase, None).await
}

/// `POST /api/v1/tabs/{tab_id}/next-prompt` `{ "draft": "…" }` — how the
/// prompt being typed in the phone's composer goes on, by the same local
/// model (`services::next_prompt`, `complete`): `text` is what to append,
/// one inert capped line. Answered like the GET (through the window when it
/// is open), and like it only with `text`, `status` and `model`. The draft
/// goes to the loopback Ollama and nowhere else; one past the engine's
/// bound is `skipped` unsent.
pub(super) async fn tab_complete_prompt(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    use crate::services::next_prompt::Phase;
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct CompleteBody {
        draft: String,
    }
    let Ok(request) = request_body::parse_json::<CompleteBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    next_prompt_for(&state, &phone, &tab_id, Phase::Complete, Some(request.draft)).await
}

/// The answer of both next-prompt routes: the window's when it is open, else
/// this process's own run.
async fn next_prompt_for(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
    phase: crate::services::next_prompt::Phase,
    draft: Option<String>,
) -> (StatusCode, Json<serde_json::Value>) {
    use crate::services::next_prompt::{self, Ask, NextPrompt, Phase, Status};
    let (project_id, tab) = match agent_tab(state, phone, tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let answer = |prompt: NextPrompt| {
        // The engine's cleaned line, cleaned again here whoever answered: a
        // continuation keeps the one space it may open with.
        let text = prompt.text.as_deref().and_then(|line| {
            if phase == Phase::Complete { next_prompt::clean_completion(line) } else { next_prompt::clean(line) }
        });
        let prompt = NextPrompt { text, ..prompt };
        // Credited only beside text, as one inert capped line.
        let model = prompt.text.as_ref().and(prompt.model.as_deref()).and_then(next_prompt::clean_model);
        let mut body = json!({ "text": prompt.text, "status": prompt.status });
        if let Some(model) = model {
            body["model"] = json!(model);
        }
        (StatusCode::OK, Json(body))
    };
    if phase == Phase::Warm && tab.local_model {
        return answer(NextPrompt::status(Status::Skipped));
    }
    // A draft the engine writes no completion for never leaves this process.
    if phase == Phase::Complete && draft.as_deref().and_then(next_prompt::draft_tail).is_none() {
        return answer(NextPrompt::status(Status::Skipped));
    }
    // With the window open it answers: the window's composer asks the same
    // session, so a turn both screens watch runs the model once (user,
    // 2026-11-22), and this process does not talk to Ollama.
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(state,
        &desktop_socket,
        &DesktopRequest::AgentNextPrompt {
            request_id: new_request_id(),
            project_id: project_id.clone(),
            tmux_session: tab.tmux_name.clone(),
            phase: phase.word().to_string(),
            draft: draft.clone(),
        },
    )
    .await;
    if !desktop_down(&response) {
        return match response {
            Ok(DesktopResponse::AgentNextPrompt { text, outcome, model }) => {
                // Only a status word the engine knows crosses.
                let status = serde_json::from_value::<Status>(json!(outcome)).unwrap_or(Status::Unavailable);
                answer(NextPrompt { text, model, ..NextPrompt::status(status) })
            }
            Ok(DesktopResponse::Error { code, .. }) if code == "tab_not_found" => api_error(StatusCode::NOT_FOUND, &code),
            _ => answer(NextPrompt::status(Status::Unavailable)),
        };
    }
    if let Err(error) = still_reached(state, phone, &project_id, Some(&tab.tmux_name)) {
        return error;
    }
    // No window: the CLI's own transcript, read here off the tab record, and
    // the loopback Ollama run in this process.
    let key = format!("phone\u{1f}{project_id}\u{1f}{}", tab.tmux_name);
    let prompt = tokio::task::spawn_blocking(move || {
        let ask = Ask { key: &key, agent: &tab.cmd, phase, local_model: tab.local_model, draft: draft.as_deref() };
        // A completion goes on from the ended turn read a moment ago, if any.
        if let Some(kept) = next_prompt::complete_kept_blocking(&ask) {
            return kept;
        }
        let transcript = headless::transcript(&project_id, &tab, None, None, Some(NEXT_PROMPT_LIMIT));
        next_prompt::suggest_blocking(&ask, &transcript)
    })
    .await
    .unwrap_or_else(|_| NextPrompt::status(Status::Unavailable));
    answer(prompt)
}

/// `GET /api/v1/tabs/{tab_id}/uncommitted` — the files the agent tab's
/// conversation changed that are still not committed, for the chat screen's
/// Commit chip (`chat_uncommitted`). Answered here, window open or not: the
/// CLI's own transcript and hardened local git reads. Read-only; cached per
/// tab for `chat_uncommitted::TTL`.
pub(super) async fn tab_uncommitted(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = snapshot.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if let Err(error) = has_folder(project) {
        return error;
    }
    if tab.public.kind != "agent" {
        return api_error(StatusCode::BAD_REQUEST, "agent_tab_required");
    }
    if let Some(cached) = chat_uncommitted::cached(&tab_id, Instant::now()) {
        return (StatusCode::OK, Json(json!(cached)));
    }
    let raw_id = project.raw_id.clone();
    let roots = if project.roots.is_empty() { vec![project.root.clone()] } else { project.roots.clone() };
    let tab = tab.clone();
    let Ok(answer) = tokio::task::spawn_blocking(move || chat_uncommitted::for_tab(&raw_id, &roots, &tab)).await else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "git_failed");
    };
    chat_uncommitted::remember(&tab_id, answer.clone(), Instant::now());
    (StatusCode::OK, Json(json!(answer)))
}

/// `?version=` is the fingerprint the phone last saw, `?subagent=` the handle
/// of the subagent whose changes are read, `?limit=` how many of the newest,
/// `?files=1` which files they touched, without their diff text.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ChangesQuery {
    version: Option<String>,
    limit: Option<usize>,
    subagent: Option<String>,
    files: Option<String>,
}

/// `GET /api/v1/tabs/{tab_id}/changes` — the diffs the agent tab's
/// conversation (or `subagent`'s) recorded, for the chat screen's Diffs view
/// (`chat_changes`). File content, so behind the "Project files on the phone"
/// switch like the file library; answered here, window open or not, from the
/// CLI's own transcript. Read-only; paths cross checkout-relative.
pub(super) async fn tab_changes(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<ChangesQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !files::files_open(&state.config.state_dir) {
        return api_error(StatusCode::NOT_FOUND, "files_off");
    }
    if query
        .subagent
        .as_deref()
        .is_some_and(|token| !crate::services::agent_transcript::is_subagent_token(token))
    {
        return api_error(StatusCode::BAD_REQUEST, "invalid_subagent");
    }
    let Ok(snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = snapshot.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if let Err(error) = has_folder(project) {
        return error;
    }
    if tab.public.kind != "agent" {
        return api_error(StatusCode::BAD_REQUEST, "agent_tab_required");
    }
    if let Err(error) = not_on_host(tab) {
        return error;
    }
    let raw_id = project.raw_id.clone();
    let roots = if project.roots.is_empty() { vec![project.root.clone()] } else { project.roots.clone() };
    // Only where the library opens a file (`files_scope`), never a box's.
    let library = is_git_project(project).then(|| project.root.clone());
    let key = state.auth.lock_ok().host_key().to_vec();
    let tab = tab.clone();
    let Ok(answer) = tokio::task::spawn_blocking(move || {
        let mut answer = chat_changes::for_tab(&raw_id, &roots, &tab, query.subagent.as_deref(), query.version.as_deref(), query.limit);
        if let Some(root) = library {
            chat_changes::attach_files(&mut answer, &root, |relative| file_row(&root, relative, &key, &raw_id));
        }
        if query.files.is_some() {
            answer.drop_diffs();
        }
        answer
    })
    .await
    else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "read_failed");
    };
    (StatusCode::OK, Json(json!(answer)))
}

/// `?paths=` is the words to look up, one per line.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct NamedFilesQuery {
    paths: Option<String>,
}

/// `GET /api/v1/tabs/{tab_id}/named-files?paths=` — the project files among
/// the paths an agent tab's chat names, sealed as the library rows them, for
/// the pictures and PDFs under its answers and its Files list
/// (`named_files`). Behind the "Project files on the phone" switch; a path
/// that names nothing is left out. A remote project's paths are its host's,
/// which nothing here looks up: it answers none, as the desktop's links do.
pub(super) async fn tab_named_files(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<NamedFilesQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !files::files_open(&state.config.state_dir) {
        return api_error(StatusCode::NOT_FOUND, "files_off");
    }
    let Ok(snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = snapshot.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if !is_git_project(project) {
        return api_error(StatusCode::NOT_FOUND, "not_a_project");
    }
    if tab.public.kind != "agent" {
        return api_error(StatusCode::BAD_REQUEST, "agent_tab_required");
    }
    if let Err(error) = not_on_host(tab) {
        return error;
    }
    if crate::services::remote::remote_target_for(&project.raw_id).is_some() {
        return (StatusCode::OK, Json(json!({ "files": [] })));
    }
    let raw_id = project.raw_id.clone();
    let root = project.root.clone();
    let cwd = tab.cwd.clone();
    let key = state.auth.lock_ok().host_key().to_vec();
    let paths = named_files::asked_paths(query.paths.as_deref().unwrap_or_default());
    let Ok(found) = tokio::task::spawn_blocking(move || {
        named_files::resolve(&root, &cwd, paths, |relative| file_row(&root, relative, &key, &raw_id))
    })
    .await
    else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "read_failed");
    };
    (StatusCode::OK, Json(json!({ "files": found })))
}

/// `?target=` is the link's target as the agent wrote it (`file://…`).
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ArtifactQuery {
    target: Option<String>,
}

/// The longest link target looked at.
const ARTIFACT_TARGET_MAX: usize = 1024;

/// `GET /api/v1/tabs/{tab_id}/artifact?target=` — the plan or notes an
/// Antigravity chat wrote and linked from an answer (`agent_artifacts`): the
/// text of one file of this tab's own conversation folder, read-only, as
/// `{ "artifact": { name, text } }`. Behind the "Project files on the phone"
/// switch, like the answers' other file reads. The target is only a name to
/// look up: the conversation comes from the tab's record, and anything that
/// is not a text file below it is `artifact_not_found`.
pub(super) async fn tab_artifact(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<ArtifactQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !files::files_open(&state.config.state_dir) {
        return api_error(StatusCode::NOT_FOUND, "files_off");
    }
    let Ok(snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = snapshot.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if !is_git_project(project) {
        return api_error(StatusCode::NOT_FOUND, "not_a_project");
    }
    if tab.public.kind != "agent" || tab.cmd != "agy" {
        return api_error(StatusCode::BAD_REQUEST, "agent_tab_required");
    }
    if let Err(error) = not_on_host(tab) {
        return error;
    }
    let target = query.target.unwrap_or_default();
    if target.is_empty() || target.len() > ARTIFACT_TARGET_MAX {
        return api_error(StatusCode::BAD_REQUEST, "invalid_target");
    }
    let (project_id, cwd, launch_id) = (project.raw_id.clone(), tab.cwd.clone(), tab.session_id.clone().unwrap_or_default());
    let found = tokio::task::spawn_blocking(move || {
        crate::services::agent_artifacts::read_for_tab(Some(&project_id), &cwd, &launch_id, &target)
    })
    .await;
    match found {
        Ok(Some(artifact)) => (StatusCode::OK, Json(json!({ "artifact": artifact }))),
        Ok(None) => api_error(StatusCode::NOT_FOUND, "artifact_not_found"),
        Err(_) => api_error(StatusCode::INTERNAL_SERVER_ERROR, "read_failed"),
    }
}

/// The shells cross masked (`shell_mask`, threat model gap 79), the running
/// ones and the whole history the desktop's Data tab lists (`shells_run`): the
/// command line and the agent's description of it with the tab's own folders
/// made project-relative, every other host path cut to its leaf and anything
/// secret-shaped hidden. `folders` are the scope's roots, the tab's and the
/// session's cwd. The masked line may be longer or shorter than the desktop's
/// cut; `cut` still says the desktop cut it. The history is sent again on
/// every changed poll, so the phone's is bounded tighter after masking
/// ([`phone_shell_history`]).
fn mask_shell_commands(transcript: &mut crate::services::agent_transcript::AgentTranscript, folders: &[&str]) {
    for shell in transcript.shells.iter_mut().chain(transcript.shells_run.iter_mut()) {
        shell.command = shell_mask::mask_command(&shell.command, folders);
        if let Some(description) = shell.description.as_mut() {
            *description = shell_mask::mask_command(description, folders);
        }
    }
    let history = std::mem::take(&mut transcript.shells_run);
    transcript.shells_run = phone_shell_history(history);
}

/// Longest masked command line of the phone's shell history; a longer one is
/// cut and marked `cut`.
pub(super) const PHONE_SHELL_RUN_CHARS: usize = 4 * 1024;

/// The most characters the phone's shell history carries together.
pub(super) const PHONE_SHELLS_RUN_CHARS: usize = 64 * 1024;

/// Longest description of a shell in the phone's history.
const PHONE_SHELL_DESCRIPTION_CHARS: usize = 300;

/// The newest of the (masked) shell history, oldest first, within the phone's
/// bounds: each command cut at [`PHONE_SHELL_RUN_CHARS`], all of them within
/// [`PHONE_SHELLS_RUN_CHARS`], at most `MAX_SHELLS_RUN`. A stamp that is no
/// timestamp is dropped (a transcript read off a remote host is not ours to
/// trust).
pub(super) fn phone_shell_history(mut ran: Vec<crate::services::agent_transcript::RunningShell>) -> Vec<crate::services::agent_transcript::RunningShell> {
    use crate::services::agent_transcript::MAX_SHELLS_RUN;
    ran.drain(..ran.len().saturating_sub(MAX_SHELLS_RUN));
    for shell in &mut ran {
        if shell.command.chars().count() > PHONE_SHELL_RUN_CHARS {
            shell.command = shell.command.chars().take(PHONE_SHELL_RUN_CHARS).collect();
            shell.cut = true;
        }
        if let Some(description) = shell.description.as_mut() {
            *description = description.chars().take(PHONE_SHELL_DESCRIPTION_CHARS).collect();
        }
        shell.at = shell.at.take().filter(|at| at.len() <= 40 && chrono::DateTime::parse_from_rfc3339(at).is_ok());
    }
    let mut chars = 0;
    let keep = ran
        .iter()
        .rev()
        .take_while(|shell| {
            chars += shell.command.chars().count() + shell.description.as_deref().map_or(0, |d| d.chars().count());
            chars <= PHONE_SHELLS_RUN_CHARS
        })
        .count();
    ran.drain(..ran.len() - keep);
    ran
}

/// The waiting tool calls cross masked the same way: a file tool's path
/// project-relative or cut to its leaf, `WebFetch`'s URL to its scheme and
/// host, any other tool's subject dropped (the backend sets none; a transcript
/// read off a remote host is not ours to trust). An entry whose name is no
/// tool name is dropped.
fn mask_waiting_tools(transcript: &mut crate::services::agent_transcript::AgentTranscript, folders: &[&str]) {
    use crate::services::agent_transcript::{subject_kind, tool_name_ok, SubjectKind, MAX_TOOL_SUBJECT_CHARS, MAX_WAITING_TOOLS};
    transcript.waiting_tools.retain(|tool| tool_name_ok(&tool.name));
    // A remote host's list is as long and as odd as its agent made it: the
    // newest few, each subject cut before it is masked, a stamp that is no
    // timestamp dropped.
    let extra = transcript.waiting_tools.len().saturating_sub(MAX_WAITING_TOOLS);
    transcript.waiting_tools.drain(..extra);
    for tool in &mut transcript.waiting_tools {
        tool.at = tool.at.take().filter(|at| at.len() <= 40 && chrono::DateTime::parse_from_rfc3339(at).is_ok());
        tool.subject = tool.subject.chars().take(MAX_TOOL_SUBJECT_CHARS).collect();
        tool.subject = match subject_kind(&tool.name) {
            Some(SubjectKind::Path) => shell_mask::mask_path(&tool.subject, folders),
            Some(SubjectKind::Url) => shell_mask::mask_url(&tool.subject),
            None => String::new(),
        };
    }
}

/// A local-model turn's tool calls (`step` entries, `opencode_store::step_facts`)
/// cross masked too: the subject as its tool names it — a file through
/// `mask_path`, an address through `mask_url` (the tool's name alone when
/// nothing is left), a shell's description or a pattern through
/// `mask_command` — and a shell's command line and every detail (an output
/// tail, search hits, an error) line by line through `mask_command`, each
/// cut to the phone's bound.
fn mask_steps(transcript: &mut crate::services::agent_transcript::AgentTranscript, folders: &[&str]) {
    for entry in transcript.entries.iter_mut().filter(|entry| entry.kind == "step") {
        let tool = entry.role.clone().unwrap_or_default();
        if entry.text != tool {
            entry.text = match tool.as_str() {
                "webfetch" | "fetch" => Some(shell_mask::mask_url(&entry.text)).filter(|host| !host.is_empty()).unwrap_or_else(|| tool.clone()),
                "read" | "edit" | "write" | "patch" | "multiedit" | "apply_patch" | "list" | "ls" | "view" => shell_mask::mask_path(&entry.text, folders),
                _ => shell_mask::mask_command(&entry.text, folders),
            };
        }
        if let Some(facts) = entry.step.as_mut() {
            // The whole output is the desktop Chat's alone.
            facts.full = None;
            facts.to = facts.to.take().map(|to| shell_mask::mask_command(&to, folders));
            facts.command = facts.command.take().map(|command| shell_mask::mask_command(&command, folders).chars().take(PHONE_STEP_COMMAND_CHARS).collect());
            facts.detail = facts.detail.take().map(|detail| {
                let masked: Vec<String> = detail.lines().map(|line| shell_mask::mask_command(line, folders)).collect();
                masked.join("\n").chars().take(PHONE_STEP_DETAIL_CHARS).collect()
            });
        }
    }
}

/// The longest masked command line and detail of a step on the phone.
const PHONE_STEP_COMMAND_CHARS: usize = 600;

const PHONE_STEP_DETAIL_CHARS: usize = 2000;

/// The folders a phone transcript is made relative to: the catalog's (the
/// tab's cwd, the project's roots) and the transcript's own newest `cwd` only
/// when it is one of them or inside one. That `cwd` is written by the agent
/// (or read off a remote host): taken alone, `/home` would make every path
/// below it relative and show `alice/.ssh/id` where `…/id` belongs.
pub(super) fn masking_folders(mut known: Vec<String>, transcript_cwd: Option<&str>) -> Vec<String> {
    known.retain(|folder| !folder.is_empty());
    let inside = |cwd: &std::path::Path| {
        !cwd.components().any(|part| matches!(part, std::path::Component::ParentDir))
            && known.iter().any(|folder| {
                let folder = std::path::Path::new(folder);
                folder.components().any(|part| matches!(part, std::path::Component::Normal(_))) && cwd.starts_with(folder)
            })
    };
    if let Some(cwd) = transcript_cwd.filter(|cwd| inside(std::path::Path::new(cwd))) {
        known.push(cwd.to_string());
    }
    known
}

/// Each of `folders` as a command line may spell it: as given, as
/// `canonicalize` resolves it (links followed; on Windows the long names,
/// without the `\\?\` prefix) and, on Windows, by its 8.3 short name (a CI
/// runner's `RUNNER~1` temp dir). A spelling none of these catches is not
/// shown whole: `shell_mask` cuts it to its leaf like any other host path.
pub(super) fn folder_spellings(folders: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for folder in folders.iter().filter(|folder| !folder.is_empty()) {
        out.push(folder.clone());
        let Ok(real) = std::fs::canonicalize(folder) else { continue };
        let real = crate::paths::without_verbatim_prefix(real);
        #[cfg(windows)]
        out.extend(short_path_name(&real));
        out.push(real.to_string_lossy().into_owned());
    }
    out.sort();
    out.dedup();
    out
}

/// `path`'s 8.3 short spelling, `None` when it has none or it cannot be read.
#[cfg(windows)]
fn short_path_name(path: &std::path::Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetShortPathNameW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut buf = vec![0u16; 1024];
    // SAFETY: `wide` is NUL-terminated and outlives the call, which writes
    // within the slice it is given.
    let len = unsafe { GetShortPathNameW(PCWSTR(wide.as_ptr()), Some(&mut buf)) } as usize;
    (len > 0 && len < buf.len()).then(|| String::from_utf16_lossy(&buf[..len]))
}

/// A transcript as the phone may see it: the folders the agent and its
/// subagents work in are paths, which do not cross the browser API. A
/// subagent's folder in a linked worktree of the tab's project crosses as that
/// worktree's name and branch instead (`worktree` on its `agent` entry), as the
/// tab cards name it. The running shells and the waiting tool calls cross
/// masked ([`mask_shell_commands`], [`mask_waiting_tools`], [`mask_steps`]): no raw command,
/// path or URL reaches `json!(transcript)`.
pub(super) async fn phone_transcript(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
    mut transcript: crate::services::agent_transcript::AgentTranscript,
) -> serde_json::Value {
    let mut entry_cwds: Vec<String> = transcript.entries.iter_mut().chain(&mut transcript.agents_before).map(|entry| entry.cwd.take().unwrap_or_default()).collect();
    let has_blocking = transcript.entries.iter().any(|entry| entry.blocking);
    let has_steps = transcript.entries.iter().any(|entry| entry.kind == "step");
    let wants_tab = has_blocking || has_steps || !transcript.shells.is_empty() || !transcript.shells_run.is_empty() || !transcript.waiting_tools.is_empty() || entry_cwds.iter().any(|cwd| !cwd.is_empty());
    let found = wants_tab
        .then(|| catalog(state, phone).ok())
        .flatten()
        .and_then(|catalog| catalog.tab(tab_id).map(|(project, tab)| (project.clone(), tab.cwd.clone(), tab.session_id.clone().filter(|_| !tab.place.on_host()))));
    if has_blocking {
        // The phone has no live "asking" state, so a question the agent is
        // blocked on stands only while the tab's turn record says `decision`;
        // a leftover one (dead or resumed session, a question the phone never
        // saw while Claude works) would be a phantom card. Fail closed.
        let record = match found.as_ref().and_then(|(project, _, uid)| uid.clone().map(|uid| (project.raw_id.clone(), uid))) {
            Some((project_id, uid)) => {
                let state_dir = state.config.state_dir.clone();
                tokio::task::spawn_blocking(move || headless::turn_record(&state_dir, &project_id, &uid)).await.ok().flatten()
            }
            None => None,
        };
        if !matches!(record, Some((crate::services::agent_turn::TurnState::Decision, _))) {
            // `entry_cwds` is positional with the entries (`agents_before`
            // after them): drop in step.
            let mut keep = transcript.entries.iter().map(|entry| !entry.blocking).collect::<Vec<_>>().into_iter();
            entry_cwds.retain(|_| keep.next().unwrap_or(true));
            transcript.entries.retain(|entry| !entry.blocking);
            // The `version` fingerprints the file, which does not move when
            // the hook writes `decision` a moment later: handing it out would
            // answer the phone's next poll `unchanged` and the question would
            // never arrive. No version, a full read until the record says so.
            transcript.version = None;
        }
    }
    if has_steps || !transcript.shells.is_empty() || !transcript.shells_run.is_empty() || !transcript.waiting_tools.is_empty() {
        let mut folders: Vec<String> = Vec::new();
        if let Some((project, cwd, _)) = &found {
            folders.push(cwd.clone());
            folders.extend(std::iter::once(&project.root).chain(&project.roots).map(|root| root.to_string_lossy().into_owned()));
        }
        let folders = masking_folders(folders, transcript.cwd.as_deref());
        let folders = folder_spellings(&folders);
        let folders: Vec<&str> = folders.iter().map(String::as_str).collect();
        mask_shell_commands(&mut transcript, &folders);
        mask_waiting_tools(&mut transcript, &folders);
        mask_steps(&mut transcript, &folders);
    }
    transcript.context_card = None;
    transcript.cwd = None;
    transcript.running_cwds.clear();
    if let Some(prompt) = transcript.cut_prompt.as_mut() {
        prompt.cwd = None;
    }
    let mut named: Vec<Option<git_overview::TabWorktree>> = Vec::new();
    let project = found
        .filter(|_| entry_cwds.iter().any(|cwd| !cwd.is_empty()))
        .map(|(project, _, _)| project)
        .filter(is_git_project);
    if let Some(project) = project {
        let all: Vec<&str> = entry_cwds.iter().map(String::as_str).collect();
        if let Some(spots) = worktree_spots_for(state, &project, &all).await {
            named = git_overview::tab_worktrees(&spots, &all);
        }
    }
    let mut value = json!(transcript);
    let mut named = named.into_iter();
    for list in ["entries", "agentsBefore"] {
        let entries = value.get_mut(list).and_then(serde_json::Value::as_array_mut);
        // The entries first: `zip` would take one worktree too many.
        for entry in entries.into_iter().flatten() {
            if let Some(worktree) = named.next().flatten() {
                entry["worktree"] = json!(worktree);
            }
        }
    }
    value
}
