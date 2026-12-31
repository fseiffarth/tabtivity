//! The phone's terminal socket: the WebSocket route on one tab, and the notes
//! that a tab was seen or typed into.

use super::*;

/// Tell the desktop a phone had this agent tab on screen, so its activity
/// store marks the tab's output read (see `clearAttention`). Fire-and-forget:
/// nothing in the terminal path may wait on the desktop, which is why this
/// spawns rather than awaits — a wedged bridge would otherwise hold the
/// WebSocket attach for the full control-call deadline.
pub(super) fn mark_tab_seen(state: &HostState, project_id: Option<String>, tmux_session: String, uid: Option<&str>) {
    let Some(project_id) = project_id else {
        return;
    };
    // Remembered on disk too (H3): the headless readings answer from files,
    // and a turn the phone watched finish must not come back as `done` once
    // the window is closed.
    if let Some(uid) = uid {
        off_worker(|| headless::mark_seen(&state.config.state_dir, uid, now_ms() / 1000));
        state.readings.lock_ok().invalidate_turns(&project_id);
    }
    let socket = state.config.control_dir.join("desktop-control.sock");
    let state = state.clone();
    tokio::spawn(async move {
        // No `exists()` pre-check: a closed desktop refuses the connect at
        // once, and on Windows the nominal socket path is never a file, so the
        // check silently dropped every report there.
        let request_id = new_request_id();
        let _ = server_bridge::desktop_call(&state,
            &socket,
            &DesktopRequest::TabSeen {
                request_id,
                project_id,
                tmux_session,
            },
        )
        .await;
    });
}

/// Tell the desktop a phone typed into this agent tab, so its activity store
/// counts the session as commanded and classifies what follows (see
/// `noteUserInput`). Fire-and-forget for the same reason `mark_tab_seen` is:
/// nothing in the terminal path may wait on the desktop. `interrupt`: the input
/// was a bare Esc or Ctrl+C.
fn mark_tab_input(socket: &std::path::Path, project_id: Option<String>, tmux_session: String, interrupt: bool) {
    let Some(project_id) = project_id else {
        return;
    };
    let socket = socket.to_path_buf();
    tokio::spawn(async move {
        let request_id = new_request_id();
        let _ = admin::desktop_call(
            &socket,
            &DesktopRequest::TabInput {
                request_id,
                project_id,
                tmux_session,
                interrupt,
            },
        )
        .await;
    });
}

pub(super) async fn terminal(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    ws: WebSocketUpgrade,
) -> Response<Body> {
    let Ok(phone) = authenticate(&headers, &state) else {
        return api_error(StatusCode::UNAUTHORIZED, "authentication_required").into_response();
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin").into_response();
    }
    let offered = headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let Some(protocol) = terminal_protocol_in(&crate::brand::PAIR, offered) else {
        return api_error(StatusCode::BAD_REQUEST, "terminal_protocol_required").into_response();
    };
    let Ok(catalog) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable").into_response();
    };
    let Some((tab_project, tab)) = catalog.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found").into_response();
    };
    let target = match terminal_target(tab, |path| crate::services::ssh_exec::master_alive(&path, host_live::PROBE_TIMEOUT)).await {
        Ok(target) => target,
        Err((status, code)) => return api_error(status, code).into_response(),
    };
    // Only an agent tab carries a status the phone can retire; a shell raises
    // none, so it never needs the desktop told about it.
    let seen_project = (tab.public.kind == "agent").then(|| tab_project.raw_id.clone());
    // Deliberately no `session_busy` pre-check: the bridge now displaces a
    // stale viewer instead, so a phone that was backgrounded before its
    // `detached` frame flushed does not lock the user out of their own agent
    // until the idle reaper (`pty_bridge::IDLE_TIMEOUT`) fires. A genuinely live viewer that
    // refuses to yield still produces `session_busy`, from the bridge.
    // Everything but a shell runs an AI: its input obeys the AI switch.
    let ai = tab.public.kind != "shell";
    // A Tabby chat on Claude: its inbox pictures go in as pastes of the file.
    let pictures = tab_project.public.kind == ScopeKind::Assistant
        && crate::services::assistant::AssistantCli::cmd_takes_pasted_pictures(&tab.cmd);
    let claude = ai && tab.cmd.to_ascii_lowercase().contains("claude");
    let codex = ai && crate::services::session_mux::codex_console::is_codex(&tab.cmd);
    let tmux = tab.tmux_name.clone();
    let viewer = pty_bridge::Viewer {
        device_id: phone.device_id().to_string(),
        project_id: tab_project.raw_id.clone(),
    };
    let registry = state.terminal_registry.clone();
    let auth = state.auth.clone();
    let token = cookie_token(&headers, &state).unwrap_or_default().to_string();
    let state_dir = state.config.state_dir.clone();
    let catalog = state.catalog.clone();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let seen_tmux = tmux.clone();
    let seen_uid = tab.session_id.clone();
    let seen_state = state.clone();
    let input_socket = desktop_socket.clone();
    let input_project = seen_project.clone();
    let input_tmux = tmux.clone();
    // `DefaultBodyLimit` does not reach WebSocket frames, and tungstenite's
    // default is 64 MiB — so `MAX_INPUT_FRAME` was only checked *after* the
    // server had already buffered a thousandfold more than it allows.
    ws.protocols([protocol])
        .max_message_size(MAX_INPUT_FRAME)
        .max_frame_size(MAX_INPUT_FRAME)
        .on_upgrade(move |socket| async move {
            // Opening the tab on the phone reads its output, exactly as
            // switching to it on the desktop does — and closing it again is the
            // last moment the screen was in front of somebody. Both edges are
            // stamped, so a turn that finished while the phone was watching
            // does not come back as an unread `done` the moment it detaches.
            // A page going hidden and coming back are the same two edges with
            // the socket left open, and the bridge stamps those (and the
            // detach, unless the page was hidden by then): a turn that
            // finishes in a pocket is still unread when the phone comes out.
            let seen = move || {
                mark_tab_seen(&seen_state, seen_project.clone(), seen_tmux.clone(), seen_uid.as_deref())
            };
            seen();
            let _ = pty_bridge::attach(
                socket,
                target,
                viewer,
                registry,
                auth,
                token,
                state_dir,
                tab_id,
                catalog,
                ai,
                pictures,
                claude,
                codex,
                move |interrupt| {
                    mark_tab_input(&input_socket, input_project.clone(), input_tmux.clone(), interrupt);
                },
                seen,
            )
            .await;
        })
}

/// What a terminal upgrade for `tab` attaches to, or why it may not. A host
/// tab rides the desktop's master for its host: none found by the last round
/// is `409 host_offline`, and the master is asked again here — a foreground
/// act, window or not (`master_alive`, off the async workers, under a
/// deadline) — since with no window the round trusted the socket file alone.
pub(super) async fn terminal_target(
    tab: &ResolvedTab,
    master_alive: impl FnOnce(std::path::PathBuf) -> bool + Send + 'static,
) -> Result<pty_bridge::AttachTarget, (StatusCode, &'static str)> {
    let name = tab.tmux_name.clone();
    if !tab.place.on_host() {
        return if tab.public.available { Ok(pty_bridge::AttachTarget::Local { name }) } else { Err((StatusCode::GONE, "session_gone")) };
    }
    let Some(ssh) = tab.place.host_ssh() else {
        return Err((StatusCode::CONFLICT, "host_offline"));
    };
    if !tab.public.available {
        return Err((StatusCode::GONE, "session_gone"));
    }
    let path = ssh.control_path.clone();
    if !tokio::task::spawn_blocking(move || master_alive(path)).await.unwrap_or(false) {
        return Err((StatusCode::CONFLICT, "host_offline"));
    }
    Ok(pty_bridge::AttachTarget::Host { name, ssh })
}
