use std::{fs, io::Read, path::Path};
use app_core::sync::LockExt;

use crate::services::mobile_control::inbox;
use crate::terminal::{DropTarget, PtyOptions};
use crate::tauri_host::Ctx;

// The registry's managed-state type lives beside `PtyRegistry` (S5).
pub use crate::terminal::RegistryState;

/// The PTY the caller means by `id`: a server client's own attach PTY onto
/// that tab when it has one (TODO #2347, `PtyRegistry::resolve`), else `id`.
/// A desktop window never has one, so its calls skip the lookup.
pub(crate) fn pty_id_for(ctx: &Ctx, registry: &RegistryState, id: String) -> String {
    match ctx.caller {
        app_core::Caller::Client(_) => registry.lock_ok().resolve(&ctx.caller, &id),
        _ => id,
    }
}

/// What `pty_spawn` tells the tab it launched.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct PtySpawned {
    /// The tab's previous process died mid-turn (`agent_turn::bind_tab`): the
    /// tab starts out marked interrupted.
    pub interrupted: bool,
    /// A server client joined a tab another client already runs (TODO #2347):
    /// its PTY is one more tmux client of the running session, so nothing may
    /// be typed into it on the launch's behalf. Never set on the desktop, and
    /// left out of the answer when unset.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub attached: bool,
    /// The tab's previous process left its turn finished: its agent sits at
    /// its composer, so the window reads no question off its screen until
    /// the hooks speak again (`agent_turn::LeftTurn`).
    pub resting: bool,
    /// The tab only reattached a session whose agent is mid-turn right now:
    /// the state its hooks last wrote (`working`/`decision`), which the tab
    /// starts out in. Left out of the answer when unset.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn: Option<&'static str>,
    /// The key the window names this tab's checkpoints by
    /// (`services::checkpoints`); only the window gets it. Left out when the
    /// tab has none.
    #[serde(rename = "checkpointKey", skip_serializing_if = "Option::is_none")]
    pub checkpoint_key: Option<String>,
    /// The tab reattached an agent session whose Tabtivity MCP credentials
    /// nobody honours any more (`root_mcp_mark::Reattach::Stale`): its tools
    /// do not answer until the agent is restarted. Left out when unset.
    #[serde(rename = "mcpStale", skip_serializing_if = "std::ops::Not::not")]
    pub mcp_stale: bool,
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_spawn(
    ctx: Ctx,
    mut opts: PtyOptions,
) -> Result<PtySpawned, String> {
    let registry = ctx.get::<RegistryState>();
    // For `services::pty_log`: what the tab asked to run, and whether this run
    // spawned it before (a remount, restart or reload respawns it).
    let log_id = opts.id.clone();
    let log_cmd = crate::services::pty_log::program(&opts.cmd);
    let respawn = registry.lock_ok().seen(&opts.id);
    // Whatever this spawn is, the id's previous spawn no longer runs a login once
    // it is replaced: its paste mark must not carry over (`commands::credentials`).
    crate::commands::credentials::forget_login_pty(&opts.id);
    // A login tab runs the backend's own ssh / OpenVPN argv, never the caller's
    // command line; refused outright when anything else rides along.
    // Checked before the login's argv is built: building a VPN one claims the
    // tunnel's pidfile.
    if opts.login.is_some() && login_would_join(&ctx, registry, &opts.id) {
        return Err(format!(
            "terminal: '{}' is a running tab; a login opens in a tab of its own",
            opts.id
        ));
    }
    let login = crate::commands::credentials::apply_login(&mut opts, &ctx.caller)?;
    // Building a VPN login's argv claimed its tunnel: every way out of here short
    // of the login running hands that claim back.
    let claim = crate::commands::credentials::LoginClaim::of(login.as_ref());
    // A server client opening a tab another client already runs in local
    // tmux gets a tmux client of its own instead of replacing that one's
    // (TODO #2347). Every desktop window takes the ordinary spawn below.
    let join = crate::terminal::join_tab(
        &ctx,
        registry,
        &opts,
        crate::services::tmux_local::attach_argv,
    )?;
    if let Some(stale) = join.stale {
        app_core::rt::blocking("terminal", move || stale.teardown()).await?;
    }
    if join.attached {
        crate::services::pty_log::record("attach", &log_id, &[("cmd", log_cmd)]);
        return Ok(PtySpawned { attached: true, ..PtySpawned::default() });
    }
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    // The launch assembly is shared with the Mobile sidecar's headless spawn
    // (`services::launch_prep`); this command keeps what needs the window:
    // the registry's crash-loop guard, the PTY itself and its event.
    let prepared = match crate::services::launch_prep::prepare(opts, Some(pool)).await {
        Ok(prepared) => prepared,
        Err(e) => {
            crate::services::pty_log::record("launch_failed", &log_id, &[("cmd", log_cmd), ("err", e.clone())]);
            return Err(e);
        }
    };

    // Crash-loop guard.
    {
        let mut reg = registry.lock_ok();
        if !reg.check_crash_loop(&prepared.opts.id) {
            crate::services::pty_log::record("crash_loop", &log_id, &[("cmd", log_cmd)]);
            return Err(format!(
                "terminal '{}' is crash-looping; not restarting",
                prepared.opts.id
            ));
        }
    }

    let mcp_token_handed_out = prepared.mcp_token_handed_out();
    let (interrupted, resting) = (prepared.interrupted, prepared.resting);
    let mcp_stale = prepared.mcp_stale;
    let turn = prepared.live_turn.map(crate::services::agent_turn::TurnState::as_str);
    let checkpoint_key = prepared.checkpoint_key.clone();
    let drop_dir = prepared.drop_dir.clone();
    let privacy_check = prepared.privacy_check();
    let (spawned_id, spawned_seq) = (prepared.opts.id.clone(), prepared.spawn_seq());
    let log_fields = vec![
        ("seq", spawned_seq.to_string()),
        ("cmd", log_cmd),
        ("prog", crate::services::pty_log::program(&prepared.opts.cmd)),
        ("respawn", respawn.to_string()),
        ("user_started", prepared.opts.user_started.to_string()),
        ("local_model", prepared.opts.local_model.to_string()),
        ("host", prepared.opts.mux_wrapped.to_string()),
        ("session", crate::services::pty_log::resumed_session(&prepared.opts.args).unwrap_or_else(|| "-".to_string())),
    ];
    let spawn = {
        let (core, registry, opts, seq) = (ctx.0.clone(), registry.clone(), prepared.opts.clone(), prepared.spawn_seq());
        let attach_only = prepared.host_attach_only;
        move || match attach_only {
            // Let through as a rejoin only (the AI switch), or found alive in
            // the session host: attach, never create.
            true => crate::terminal::spawn_pty_attach_only(core, registry, opts, seq),
            false => crate::terminal::spawn_pty(core, registry, opts, seq),
        }
    };
    // A launch the Windows session host takes connects (and may start the
    // host) before its stream exists: off the async workers.
    let result = if cfg!(windows) && prepared.opts.mux_wrapped {
        app_core::rt::blocking("terminal", spawn).await.and_then(|spawned| spawned)
    } else {
        spawn()
    };
    if let Err(e) = &result {
        let mut fields = log_fields.clone();
        fields.push(("err", e.clone()));
        crate::services::pty_log::record("spawn_failed", &log_id, &fields);
    }
    if result.is_ok() {
        claim.keep();
        if let Some(target) = login {
            crate::commands::credentials::note_login_pty(
                &prepared.opts.id,
                target,
                prepared.spawn_seq(),
            );
        }
        let pid = {
            let mut reg = registry.lock_ok();
            reg.set_drop_dir(&prepared.opts.id, drop_dir);
            reg.set_ai(&prepared.opts.id, prepared.ai);
            reg.pid(&prepared.opts.id)
        };
        let mut fields = log_fields;
        fields.push(("pid", pid.map_or_else(|| "-".to_string(), |p| p.to_string())));
        crate::services::pty_log::record("spawn", &log_id, &fields);
        prepared.commit();
        if mcp_token_handed_out {
            // The MCP session access fold lists live sessions; a new token is one.
            ctx.emit(crate::commands::root_mcp::SESSIONS_EVENT, ());
        }
        // Local models only switched on while this agent was starting: both gates
        // ran before the PTY existed, the switch's sweep saw only registered ones.
        // Judged again now that it is registered; refused, it ends here.
        if let Err(refusal) = crate::services::launch_prep::recheck_privacy(privacy_check).await {
            let note = crate::commands::agent_privacy::end_refused_spawn(registry, &spawned_id, spawned_seq).await;
            return Err(match note {
                Some(note) => format!("{refusal} {note}"),
                None => refusal,
            });
        }
    }
    result.map(|()| PtySpawned { interrupted, attached: false, resting, turn, checkpoint_key, mcp_stale })
}

/// Whether a server client's spawn of `id` would join the tab another client
/// runs in local tmux (`terminal::join_tab`) instead of spawning — never what a
/// login asks for: it must be the PTY's own program.
fn login_would_join(ctx: &Ctx, registry: &RegistryState, id: &str) -> bool {
    match &ctx.caller {
        app_core::Caller::Client(client) => registry.lock_ok().attachable(id, client).is_some(),
        _ => false,
    }
}

/// Honest per-scope fence status for the project-pill menu.  This performs no
/// spawn and uses the same cached bubblewrap probe and backend authority inputs
/// as `pty_spawn`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn agent_fence_status(project_id: String) -> crate::services::agent_fence::AgentFenceStatus {
    crate::services::agent_fence::status_for_scope(&project_id)
}

/// Whether fenced Copilot tabs have a sign-in Tabtivity holds for them, and as
/// whom. Never returns the token (see `services::copilot_auth`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn copilot_fence_auth_status() -> crate::services::copilot_auth::CopilotFenceAuth {
    crate::services::copilot_auth::status().await
}

/// Forget the Copilot sign-in Tabtivity holds for fenced tabs.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn copilot_fence_sign_out() -> Result<(), String> {
    app_core::rt::try_blocking("terminal", crate::services::copilot_auth::sign_out).await
}

/// The project pills' fence markers, one call for every pill: whether new
/// agent tabs start unfenced by choice, and how many live ones run outside the
/// fence right now — measured from the agent processes, not from what their
/// spawn decided (see `agent_fence::HostAgentTab`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_fence_marks(
    ctx: Ctx,
    project_ids: Vec<String>,
) -> Result<std::collections::HashMap<String, crate::services::agent_fence::AgentFenceMark>, String> {
    let registry = ctx.get::<RegistryState>().clone();
    app_core::rt::blocking("terminal", move || {
        let live = crate::services::agent_fence::live_unfenced_by_scope(|id| {
            registry.lock_ok().pid(id)
        });
        crate::services::agent_fence::marks_for_scopes(&project_ids, &live)
    })
    .await
}

/// Whether this machine has a usable tmux (2442r): persistent local terminals
/// and phone terminals need it, and a Mac ships without. Re-probed by the
/// backend while missing, so an install is noticed without a restart. `async`:
/// the probe spawns `tmux -V`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_tmux_available() -> bool {
    app_core::rt::try_blocking("terminal", || Ok::<bool, String>(crate::services::tmux_local::tmux_available()))
        .await
        .unwrap_or(false)
}

/// Kill a **local** tmux session (TODO #85) — the explicit-close / Sessions-view
/// kill of a local persistent tab, through the session mux (`SessionMux::kill`,
/// which reaps the pane's process subtree first). No-op where the machine has
/// no local session backend (Windows today, no tmux).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_tmux_kill(session: String) -> Result<(), String> {
    // As its siblings: a client names a session, never a tmux pattern or a
    // special target (`*`, `$0`) that could end a session the app never made.
    if !crate::services::ssh_exec::valid_tmux_session_name(&session) {
        return Err(format!("invalid tmux session name '{session}'"));
    }
    let mux = crate::services::session_mux::mux();
    if !mux.holds_sessions() {
        return Ok(());
    }
    app_core::rt::try_blocking("terminal", move || {
        use crate::services::session_mux::MuxError;
        // Explicit close is idempotent: a session that already exited is
        // already in the desired state (`kill` answers `Ok` for it).
        let killed = mux.kill(&session);
        // Killed or already gone either way — unless the backend could not
        // even be asked — its agent's API proxy tokens have nothing left to
        // serve (the mux dropped its launcher).
        if !matches!(killed, Err(MuxError::Io(_))) {
            crate::services::api_proxy::on_tmux_session_gone(&session);
            // Nothing left to revive: the reattach record drops its row.
            crate::services::root_mcp::root_mcp_reattach::on_session_gone(&session);
        }
        killed.map_err(|e| match e {
            MuxError::Refused(why) => {
                let detail = why.strip_prefix("tmux kill-session:").unwrap_or(&why).trim();
                if detail.is_empty() {
                    format!("tmux could not kill session '{session}'")
                } else {
                    format!("tmux could not kill session '{session}': {detail}")
                }
            }
            e => format!("tmux could not kill session '{session}': {e}"),
        })
    })
    .await
}

/// End every tmux session Tabtivity created on the local machine during a clean
/// application quit — the frontend close handler's half of
/// `SessionMux::kill_app_sessions` (tmux: `services::tmux_local::kill_app_sessions`),
/// which owns the rule (every `tabtivity-` session, no foreign one) and is also
/// run by `RunEvent::Exit` as the net for exits that never reach frontend code.
/// A renderer or process crash reaches neither, leaving the sessions alive for
/// restore.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_tmux_kill_app_sessions() -> Result<(), String> {
    let mux = crate::services::session_mux::mux();
    if !mux.holds_sessions() {
        return Ok(());
    }
    app_core::rt::try_blocking("terminal", move || {
        let ended = mux.kill_app_sessions().map_err(|e| e.to_string());
        crate::services::root_mcp::root_mcp_reattach::on_all_sessions_gone();
        ended
    })
    .await
}

/// Whether a **local** tmux session's pane has ended and stays on screen — a
/// fenced agent that quit (`remain-on-exit`, `services::tmux_local`). The pane
/// card's Restart / Open a shell here offer reads it. `false` for a session
/// that is not here (a remote tab, one that exited, no local session backend).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_tmux_pane_dead(session: String) -> Result<bool, String> {
    let mux = crate::services::session_mux::mux();
    if !crate::services::ssh_exec::valid_tmux_session_name(&session) || !mux.available() {
        return Ok(false);
    }
    app_core::rt::blocking("terminal", move || mux.pane(&session).is_ok_and(|pane| pane.dead)).await
}

/// The local sessions the app minted that are running now
/// (`tmux_local::sessions_to_reap`'s rule): what the window's restore wake
/// reads to find a stopped tab whose agent a crash left running. Empty with no
/// local session backend or no server.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_tmux_app_sessions() -> Vec<String> {
    let mux = crate::services::session_mux::mux();
    if !mux.holds_sessions() {
        return Vec::new();
    }
    app_core::rt::try_blocking("terminal", move || Ok::<_, String>(crate::services::session_mux::app_session_names(mux.as_ref())))
        .await
        .unwrap_or_default()
}

/// The visible screen of a **local** tmux session, as plain rows — what the
/// model tag beside an agent tab reads the session's status line from
/// (`stores/agents/agentModels`). `None` when the session is not here (a remote
/// tab, one that exited, no local session backend), which the caller reads as
/// "no screen".
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_tmux_screen(session: String) -> Result<Option<String>, String> {
    let mux = crate::services::session_mux::mux();
    if !crate::services::ssh_exec::valid_tmux_session_name(&session) || !mux.available() {
        return Ok(None);
    }
    app_core::rt::blocking("terminal", move || mux.screen(&session).ok()).await
}

/// Rename a **local** tmux session (TODO #85). `new_name` must be a safe tmux name.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_tmux_rename(session: String, new_name: String) -> Result<(), String> {
    if !crate::services::ssh_exec::valid_tmux_session_name(&new_name) {
        return Err("a session name may only contain letters, digits, '-' and '_'".to_string());
    }
    let mux = crate::services::session_mux::mux();
    if !mux.available() {
        return Ok(());
    }
    app_core::rt::blocking("terminal", move || {
        // The agent inside keeps running: its API proxy tokens follow the
        // session's new name instead of being swept as gone.
        if mux.rename(&session, &new_name).is_ok() {
            crate::services::api_proxy::on_tmux_renamed(&session, &new_name);
            // Its stamp moved with it; so does its reattach row.
            crate::services::root_mcp::root_mcp_reattach::on_session_renamed(&session, &new_name);
        }
    })
    .await
}

/// What a drop of OS files onto a terminal tab gives the tab to type.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct PtyDropped {
    /// One per file that made it, in drop order: for an agent tab the inbox
    /// reference (`inbox::INBOX_DIR/<file>`, relative to the tab's folder),
    /// for a local shell the original path, for SSH tabs the uploaded path.
    pub items: Vec<String>,
    /// Why the first file that did not make it was refused — an inbox wire
    /// code, `not_a_file`, `not_found` or `unreadable`. The files after it are
    /// not tried.
    pub error: Option<String>,
}

/// Files dropped onto a terminal tab from the OS file manager. An agent
/// tab gets each file copied into the inbox of the folder it works in — the
/// same git-ignored drop box a file sent from the phone lands in, and readable
/// from inside the fence or container, which a path elsewhere on this disk is
/// not. A shell runs on the host and gets the paths themselves, as a native
/// terminal would. A remote tab gets a private copy on its SSH host.
///
/// `sizes`, one per path, is set for a path the frontend inferred rather than
/// read off the drag: WebKitGTK leaks only the first file's path of a
/// multi-file drop, so the others are that file's folder plus each dropped
/// `File`'s name. Such a path is used only if it is a regular file of the
/// dropped `File`'s size (`not_found` otherwise — the files came from more
/// than one folder).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_drop_files(
    ctx: Ctx,
    id: String,
    paths: Vec<String>,
    agent: bool,
    sizes: Option<Vec<Option<u64>>>,
) -> Result<PtyDropped, String> {
    let dir = ctx
        .get::<RegistryState>()
        .lock_ok()
        .drop_dir(&id)
        .ok_or("no_terminal")?;
    let sizes = sizes.unwrap_or_default();
    // A file of a local-models-only project is never copied into the inbox of
    // a tab that is not a verified local-model tab of it (a cloud agent, a
    // Tabby chat): `services::agent_privacy`.
    if (agent || matches!(dir, DropTarget::Remote(_))) && crate::services::agent_privacy::drop_refused(&id, &paths) {
        return Ok(PtyDropped { error: Some(crate::services::agent_privacy::DROP_REFUSED.to_string()), ..PtyDropped::default() });
    }
    let dropped = app_core::rt::blocking("terminal", move || drop_files(&dir, &paths, &sizes, agent)).await?;
    // A file in a Tabby chat's inbox is an attachment, whatever is typed next.
    if agent && !dropped.items.is_empty() {
        crate::services::assistant_attach::note_tab_file(&id);
    }
    Ok(dropped)
}

fn drop_files(dir: &DropTarget, paths: &[String], sizes: &[Option<u64>], agent: bool) -> PtyDropped {
    let mut dropped = PtyDropped::default();
    for (i, path) in paths.iter().enumerate() {
        let path = Path::new(path);
        let expected = sizes.get(i).copied().flatten();
        let checked = match expected {
            Some(size) if !fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == size) => {
                Err("not_found")
            }
            _ => drop_file(dir, path, agent),
        };
        match checked {
            Ok(item) => dropped.items.push(item),
            Err(code) => {
                dropped.error = Some(code.to_string());
                break;
            }
        }
    }
    dropped
}

fn drop_file(dir: &DropTarget, path: &Path, agent: bool) -> Result<String, &'static str> {
    if !path.is_absolute() {
        return Err("not_a_file");
    }
    if !agent && matches!(dir, DropTarget::Local(_)) {
        return Ok(path.to_string_lossy().into_owned());
    }
    let meta = fs::metadata(path).map_err(|_| "unreadable")?;
    if !meta.is_file() {
        return Err("not_a_file");
    }
    if meta.len() > inbox::MAX_INBOX_FILE as u64 {
        return Err("file_too_large");
    }
    // Bounded even if the file grew since the check: `store` refuses the excess.
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(inbox::MAX_INBOX_FILE as u64 + 1).read_to_end(&mut bytes))
        .map_err(|_| "unreadable")?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    match dir {
        DropTarget::Local(dir) => inbox::store(dir, &name, &bytes)
            .map(|stored| stored.reference)
            .map_err(|e| e.code()),
        DropTarget::Remote(spec) => remote_attachment(spec, &name, bytes),
    }
}

/// Upload into a fresh, owner-only temporary directory on the tab's SSH host.
/// The returned path is built here, never taken from host output that would
/// then be typed into a shell. Only advertise it after the full write.
fn remote_attachment(
    spec: &crate::schema::project::RemoteSpec,
    name: &str,
    bytes: Vec<u8>,
) -> Result<String, &'static str> {
    use crate::services::{git_bounded, ssh_exec};
    use crate::quote::posix;
    if bytes.len() > inbox::MAX_INBOX_FILE {
        return Err("file_too_large");
    }
    let dir = format!("/tmp/{}-drop-{:032x}", crate::app_slug!(), rand::random::<u128>());
    let name = inbox::safe_name(name);
    let script = attachment_script(&dir, &name, bytes.len());
    let mut cmd = ssh_exec::remote_shell_command(spec, &format!("sh -c {}", posix(&script)))
        .map_err(|_| "upload_failed")?;
    let opts = git_bounded::Opts {
        stdin: Some(bytes),
        stdout_cap: Some(4096),
        timeout: Some(std::time::Duration::from_secs(120)),
        no_precheck: true,
        ..Default::default()
    };
    let ran = git_bounded::run(&mut cmd, opts).map_err(|_| "upload_failed")?;
    if !ran.output.status.success() {
        return Err("upload_failed");
    }
    Ok(format!("{dir}/{name}"))
}

fn attachment_script(dir: &str, name: &str, size: usize) -> String {
    // mkdir is exclusive. Only clean up after it succeeds, so a collision
    // can never remove or replace someone else's file.
    let dir = crate::quote::posix(dir);
    let file = crate::quote::posix(name);
    format!("umask 077; mkdir {dir} && cd {dir} || exit 1; \
        if cat > {file} && [ \"$(wc -c < {file})\" -eq {size} ]; then exit 0; fi; \
        rm -f {file}; rmdir {dir}; exit 1")
}

/// The OS clipboard's image pasted into a terminal tab — the terminal's
/// paste chord, an agent pane's Ctrl+V or double-click, or the Reader's
/// composer, whenever the clipboard holds no text. A fenced agent cannot read
/// the clipboard itself (its `/tmp` and `/run` hide the display), so the image
/// reaches it the way a dropped file does ([`pty_drop_files`]): as a PNG in
/// its folder's inbox, typed as the `@` reference. A shell gets the path of a
/// copy in the global inbox instead, outside the project, since nothing pasted
/// into a shell files itself into the project. The `Err` is a wire code:
/// `no_clipboard_image`, `upload_failed` or an inbox one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_paste_clipboard_image(ctx: Ctx, id: String, agent: bool) -> Result<String, String> {
    let dir = ctx
        .get::<RegistryState>()
        .lock_ok()
        .drop_dir(&id)
        .ok_or("no_terminal")?;
    // On X11 a clipboard with no image waits out a selection transfer timeout.
    let read = app_core::rt::spawn_blocking(crate::commands::mobile_control::clipboard_png);
    let png = tokio::time::timeout(std::time::Duration::from_secs(3), read)
        .await
        .map_err(|_| "no_clipboard_image")?
        .map_err(|_| "no_clipboard_image")??;
    let state_dir = crate::storage::state_dir();
    let pasted = app_core::rt::blocking("terminal", move || match dir {
        DropTarget::Local(dir) => paste_image(&dir, &state_dir, &png, agent),
        DropTarget::Remote(spec) => remote_attachment(&spec, "clipboard.png", png).map_err(String::from),
    }).await?;
    if agent && pasted.is_ok() {
        crate::services::assistant_attach::note_tab_file(&id);
    }
    pasted
}

fn paste_image(dir: &Path, state_dir: &Path, png: &[u8], agent: bool) -> Result<String, String> {
    paste_image_named(dir, state_dir, "clipboard.png", png, agent)
}

fn paste_image_named(dir: &Path, state_dir: &Path, name: &str, bytes: &[u8], agent: bool) -> Result<String, String> {
    if agent {
        return inbox::store(dir, name, bytes).map(|stored| stored.reference).map_err(|e| e.code().into());
    }
    let stored = inbox::store_global(state_dir, name, bytes).map_err(|e| e.code().to_string())?;
    Ok(state_dir.join(inbox::GLOBAL_INBOX_DIR).join(&stored.name).to_string_lossy().into_owned())
}

/// The file name a pasted picture is stored under, by its magic bytes: the
/// picture formats a browser's clipboard hands out. `None` for anything else,
/// so the browser path cannot be used to file arbitrary bytes as a "paste".
fn pasted_image_name(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("clipboard.png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("clipboard.jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("clipboard.gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("clipboard.webp")
    } else {
        None
    }
}

/// The browser client's form of [`pty_paste_clipboard_image`]: a server has
/// no clipboard of the user's, so the page reads the picture from its own
/// clipboard and sends it here (base64 `image`), and it is filed exactly as
/// the window files the OS clipboard's — an agent tab's inbox, typed as the
/// `@` reference; a shell's global inbox, typed as the path. The wire codes
/// are the desktop command's, plus `not_an_image`; an inbox's size limit
/// holds (`file_too_large`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_paste_image(ctx: Ctx, id: String, agent: bool, image: String) -> Result<String, String> {
    use base64::Engine as _;
    // Base64 of the inbox limit, plus a margin: anything longer is refused
    // before it is decoded.
    if image.len() > inbox::MAX_INBOX_FILE / 3 * 4 + 8 {
        return Err("file_too_large".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(image.trim()).map_err(|_| "not_an_image")?;
    if bytes.is_empty() {
        return Err("no_clipboard_image".into());
    }
    let name = pasted_image_name(&bytes).ok_or("not_an_image")?;
    let dir = ctx
        .get::<RegistryState>()
        .lock_ok()
        .drop_dir(&id)
        .ok_or("no_terminal")?;
    let state_dir = crate::storage::state_dir();
    // Filed as [`pty_paste_clipboard_image`] files the OS clipboard's: a
    // local tab's inbox, or the host of a remote one.
    let pasted = app_core::rt::blocking("terminal", move || match dir {
        DropTarget::Local(dir) => paste_image_named(&dir, &state_dir, name, &bytes, agent),
        DropTarget::Remote(spec) => remote_attachment(&spec, name, bytes).map_err(String::from),
    }).await?;
    if agent && pasted.is_ok() {
        crate::services::assistant_attach::note_tab_file(&id);
    }
    pasted
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_write(
    ctx: Ctx,
    id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    let registry = ctx.get::<RegistryState>();
    let id = pty_id_for(&ctx, registry, id);
    let (sender, ai) = {
        let reg = registry.lock_ok();
        (reg.input_sender(&id), reg.is_ai(&id))
    };
    // A Tabby chat's keystrokes decide, here in the backend, whether the chat
    // has had an `@` attachment (the web lane then narrows its URLs).
    crate::services::assistant_attach::note_tab_input(&id, &data);
    // The AI switch: while it is off nothing typed reaches an agent; an
    // interrupt or a key that only steers its screen still does.
    let kept = if ai && crate::services::ai_switch::is_off() {
        crate::services::ai_switch::filter_while_off(&data)
    } else {
        None
    };
    if let Some(kept) = kept {
        if let (Some(sender), false) = (sender, kept.is_empty()) {
            let _ = sender.send(kept).await;
        }
        return Err(crate::services::ai_switch::AI_OFF.to_string());
    }
    let Some(sender) = sender else { return Ok(()) };
    let closed = || format!("terminal '{id}' is no longer accepting input");
    // A Tabby chat whose CLI has no file tool gets each inbox picture it is
    // sent as a paste of the file (`assistant_attach`, Claude); an Enter
    // straight after one waits for the CLI to take it. Writes to one chat
    // queue behind that wait, so a key typed meanwhile stays after the Enter.
    if crate::services::assistant_attach::chat_of_tab(&id).is_some() {
        let _turn = chat_write_lock(&id).lock_owned().await;
        let Some(pieces) = crate::services::assistant_attach::tab_picture_pastes(&id, &data) else {
            return sender.send(data).await.map_err(|_| closed());
        };
        for (index, piece) in pieces.into_iter().enumerate() {
            if index > 0 {
                tokio::time::sleep(crate::services::assistant_attach::PICTURE_SUBMIT_HOLD).await;
            }
            sender.send(piece).await.map_err(|_| closed())?;
        }
        return Ok(());
    }
    sender.send(data).await.map_err(|_| closed())
}

/// One lock per Tabby chat PTY, held across a `pty_write` that may wait out
/// [`assistant_attach::PICTURE_SUBMIT_HOLD`](crate::services::assistant_attach::PICTURE_SUBMIT_HOLD).
fn chat_write_lock(id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex, OnceLock};
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS.get_or_init(Default::default).lock_ok();
    if locks.len() >= 256 && !locks.contains_key(id) {
        locks.retain(|_, lock| Arc::strong_count(lock) > 1);
    }
    locks.entry(id.to_string()).or_default().clone()
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_resize(
    ctx: Ctx,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let registry = ctx.get::<RegistryState>();
    // A server client resizes its own PTY onto the tab, never another
    // client's: each has its own size (TODO #2347).
    let id = pty_id_for(&ctx, registry, id);
    crate::terminal::resize_pty(registry, &id, cols, rows)
}

/// Take PTY `id`'s local tmux pane out of copy mode before the app types into
/// it on the user's behalf (a chat's send, an answer button, Stop): a mouse
/// wheel over the terminal leaves the pane there, frozen, and the keys would
/// drive copy mode instead of reaching the agent (`SessionMux::leave_mode`).
/// Nothing for a pane in no mode, or a PTY no local session holds.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_leave_copy_mode(ctx: Ctx, id: String) -> Result<(), String> {
    let registry = ctx.get::<RegistryState>();
    let id = pty_id_for(&ctx, registry, id);
    let Some(session) = registry.lock_ok().local_tmux_of(&id) else { return Ok(()) };
    let mux = crate::services::session_mux::mux();
    if !crate::services::ssh_exec::valid_tmux_session_name(&session) || !mux.available() {
        return Ok(());
    }
    app_core::rt::blocking("terminal", move || mux.leave_mode(&session).map_err(|e| e.to_string())).await?
}

/// The user typed into PTY `id` from `from` (`"phone"` or `"desktop"`):
/// recorded beside the tab's turn record, where `tabtivity-send` reads which
/// screen a file goes to (`agent_turn::note_input_from`). The window reports
/// a change of screen, not every keystroke.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_input_from(ctx: Ctx, id: String, from: String) -> Result<(), String> {
    let from = crate::services::agent_turn::InputFrom::parse(&from).ok_or_else(|| format!("unknown input source '{from}'"))?;
    let id = pty_id_for(&ctx, ctx.get::<RegistryState>(), id);
    app_core::rt::blocking("terminal", move || crate::services::agent_turn::note_input_from(&id, from).map_err(|e| e.to_string())).await?
}

/// A pane's visibility report (visible-only streaming): a hidden pane's PTY
/// stops emitting `terminal-output` over IPC entirely — the backend buffers it
/// and condenses throttled digests (`terminal-activity-batch`) for the pill
/// indicators — and re-showing drains the buffer as one `terminal-replay`.
/// See the routing block in `terminal/mod.rs`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_set_visible(
    ctx: Ctx,
    id: String,
    viewer_id: String,
    visible: bool,
    update_seq: u64,
) -> Result<(), String> {
    // The window label is the CALLER's (`Ctx` takes it from the calling
    // webview), never payload data — a view may only ever speak for itself
    // (the rule `webview_renderer_claim` follows). It is what lets the
    // `Destroyed` hook drop the registrations of a window that died without
    // unmounting (Group B #238).
    let window = ctx
        .caller
        .client()
        .ok_or_else(|| "pty_set_visible: no calling client".to_string())?
        .clone();
    let id = pty_id_for(&ctx, ctx.get::<RegistryState>(), id);
    crate::terminal::route_set_visible(&ctx, &id, &viewer_id, visible, update_seq, window.as_str());
    Ok(())
}

/// The retained tail of a PTY's output (Group B #235).
///
/// A second viewer — a tab popped out into its own window, a pane remounted by
/// a reseed — opens a fresh xterm on a PTY that may have been running for hours,
/// and used to render blank until the program next drew. This is the catch-up:
/// the router keeps a bounded tail of everything it routed (visible or not) and
/// hands it back here, to be written into the new terminal before its first live
/// byte. A read, not a drain: a third window attaching later gets it too.
///
/// `wake`: the pane that owns this PTY is waking from sleep (performance plan
/// §5.3) — the tail comes back cut at its last full clear and the route's
/// sleep ends (`route_wake_scrollback`). Absent from older frontends.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_scrollback(
    ctx: Ctx,
    id: String,
    wake: Option<bool>,
) -> Result<crate::terminal::TerminalScrollback, String> {
    // A server client's catch-up is its own stream's: the offsets it saw are
    // that PTY's (TODO #2347).
    let id = pty_id_for(&ctx, ctx.get::<RegistryState>(), id);
    if wake == Some(true) {
        return Ok(crate::terminal::route_wake_scrollback(&id));
    }
    Ok(crate::terminal::route_scrollback(&id))
}

/// A view leaves (`TerminalView` unmount). `sleeping`: its pane is going to
/// sleep with the PTY still running (§5.3) — absent from older frontends,
/// which never sleep a terminal.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_remove_view(
    ctx: Ctx,
    id: String,
    viewer_id: String,
    update_seq: u64,
    sleeping: Option<bool>,
) -> Result<(), String> {
    let id = pty_id_for(&ctx, ctx.get::<RegistryState>(), id);
    crate::terminal::route_remove_view(&id, &viewer_id, update_seq, sleeping == Some(true));
    Ok(())
}

/// Hold a marker-watch on a PTY: stream its output as if its pane were
/// visible, for the login flows that scan a possibly-hidden terminal's raw
/// stream (`useRemoteSession`/`useRemoteReconnect`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_watch(ctx: Ctx, id: String) -> Result<(), String> {
    let id = pty_id_for(&ctx, ctx.get::<RegistryState>(), id);
    crate::terminal::route_watch(&ctx, &id);
    Ok(())
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_unwatch(ctx: Ctx, id: String) -> Result<(), String> {
    let id = pty_id_for(&ctx, ctx.get::<RegistryState>(), id);
    crate::terminal::route_unwatch(&id);
    Ok(())
}

/// What the agent in tab `id` was handed, for the tab hover card: sandbox,
/// Tabtivity's MCP servers and the user's own, skills, API keys
/// (`services::agent_features`). The tab's own id, not a server client's
/// attach PTY: the record is the spawn's. `None` when this process did not
/// spawn it. Reads the home's config off the async runtime.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_features(id: String) -> Result<Option<crate::services::agent_features::Features>, String> {
    app_core::rt::blocking("agent features", move || crate::services::agent_features::features(&id)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_kill(ctx: Ctx, id: String) -> Result<(), String> {
    let registry = ctx.get::<RegistryState>();
    // A server client with its own attach PTY onto the tab closes that one —
    // a tmux client; the tab's own PTY and the session are another client's
    // (TODO #2347). Its route goes with it: nothing else will ever end it.
    let resolved = pty_id_for(&ctx, registry, id.clone());
    if resolved != id {
        crate::commands::credentials::forget_login_pty(&resolved);
        let taken = registry.lock_ok().take(&resolved);
        crate::terminal::route_remove_all_views(&resolved);
        if let Some(taken) = taken {
            app_core::rt::blocking("terminal", move || taken.teardown()).await?;
        }
        return Ok(());
    }
    // The terminal is gone, so its login marking must not outlive it and bless a
    // future PTY that reuses the id.
    crate::commands::credentials::forget_login_pty(&id);
    // A sleeping pane's route waits for a wake that will not come now (§5.3).
    crate::terminal::route_forget_sleep(&id);
    // Taken under the lock, torn down after it: the lock is on every
    // keystroke's path, the teardown walks the process table. The teardown
    // ends the per-tab state of the spawn it took, and only while that spawn
    // is still the id's newest: this kill can land after a remount began
    // respawning the id (gap 18). Nothing taken, nothing to end — the
    // reader task's end already cleaned up that spawn.
    let taken = registry.lock_ok().take(&id);
    match taken {
        Some(taken) => app_core::rt::blocking("terminal", move || taken.teardown()).await?,
        // No PTY: a spawn of the tab may still be opening (a session host
        // open takes seconds). Retire it, so it cannot register after the
        // tab closed and leave its agent running with no tab.
        None => {
            app_core::rt::blocking("terminal", move || crate::terminal::retire_inflight_spawn(&id)).await?;
        }
    }
    Ok(())
}

/// Kill every live PTY belonging to one project scope. PTY ids are
/// `<scope>:<tab-key>`; the delimiter is part of the match so similarly named
/// projects cannot affect each other.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pty_kill_scope(
    ctx: Ctx,
    scope: String,
) -> Result<Vec<String>, String> {
    let registry = ctx.get::<RegistryState>();
    // Every PTY of the scope is taken in one short hold of the registry lock
    // (it is on every keystroke's path) and torn down after it, with one
    // process-table walk for the lot instead of one per tab.
    let (ids, taken) = {
        let mut registry = registry.lock_ok();
        let ids = registry.ids_for_scope(&scope);
        let taken: Vec<_> = ids.iter().filter_map(|id| registry.take(id)).collect();
        (ids, taken)
    };
    for id in &ids {
        crate::commands::credentials::forget_login_pty(id);
        crate::terminal::route_remove_all_views(id);
    }
    // The teardown ends each taken spawn's per-tab state, generation-guarded
    // like `pty_kill`'s.
    app_core::rt::blocking("terminal", move || crate::terminal::teardown_taken(taken)).await?;
    Ok(ids)
}

/// Live CPU usage (percent of a single core; may exceed 100 on multi-core work)
/// for the processes rooted at the given PTYs and all their descendants.
///
/// Samples busy CPU ticks twice over a short interval via `sysstat` (Linux
/// `/proc`, Windows `GetProcessTimes`). On backends that don't sample (other
/// OSes) the ticks are always 0, so this returns 0.0 and the UI hides the figure.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_cpu_percent(
    ctx: Ctx,
    pty_ids: Vec<String>,
) -> Result<f64, String> {
    let registry = ctx.get::<RegistryState>();
    use crate::sysstat;

    let roots: Vec<u32> = {
        let reg = registry.lock_ok();
        pty_ids.iter().filter_map(|id| reg.pid(id)).collect()
    };
    if roots.is_empty() {
        return Ok(0.0);
    }

    // Resolve the process tree once, then sample its busy time across a fixed
    // window. Newly spawned children mid-window simply contribute less; that is
    // acceptable for a coarse live readout.
    let pids = sysstat::descendant_pids(&roots);
    let interval = std::time::Duration::from_millis(300);
    let t0 = sysstat::sum_jiffies(&pids);
    tokio::time::sleep(interval).await;
    let t1 = sysstat::sum_jiffies(&pids);

    let busy_secs = t1.saturating_sub(t0) as f64 / sysstat::clk_tck() as f64;
    let pct = busy_secs / interval.as_secs_f64() * 100.0;
    Ok((pct * 10.0).round() / 10.0)
}

/// Register a tab as a **host-bound local-model tab** — the one kind of tab that
/// keeps running on the host when the project's container toggle is on.
///
/// Called by `TabBar` / `NewTabMenu` at the moment such a tab is created, with the
/// uuid the tab persists as `hostBoundUid`. The grant is a file in the state dir
/// (`services::sandbox::register_host_bound_tab`), which is what makes it survive
/// a relaunch — the tab's key and PTY id do not — without the decision riding on
/// anything a project's own files can state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn register_host_bound_tab(project_id: String, uid: String) -> Result<(), String> {
    crate::services::sandbox::register_host_bound_tab(&project_id, &uid)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The frontend reads `mcpStale` (camelCase) off the spawn's answer, and
    /// only when it is set.
    #[test]
    fn a_stale_spawn_answers_mcp_stale_in_camel_case() {
        let json = serde_json::to_value(PtySpawned { mcp_stale: true, ..PtySpawned::default() }).unwrap();
        assert_eq!(json["mcpStale"], true);
        let json = serde_json::to_value(PtySpawned::default()).unwrap();
        assert!(json.get("mcpStale").is_none() && json.get("mcp_stale").is_none(), "left out when unset");
    }

    /// A client can name no tmux pattern or special target: `*`, `$0`, `%1`
    /// would end a session the app never made (screen 2026-11-12 H9). The
    /// check runs before tmux is even looked for, so no tmux server is touched.
    #[test]
    fn local_tmux_kill_refuses_a_name_that_is_not_a_session_name() {
        for name in ["*", "$0", "%1", "", "a:b", "x.y", "train*"] {
            assert!(app_core::rt::block_on(local_tmux_kill(name.to_string())).is_err(), "{name:?}");
        }
    }

    #[test]
    fn agent_drop_copies_into_the_tab_folders_inbox() {
        let tab = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let shot = outside.path().join("shot one.png");
        fs::write(&shot, b"png bytes").unwrap();
        let dropped = drop_files(&DropTarget::Local(tab.path().into()), &[shot.to_string_lossy().into_owned()], &[], true);
        assert_eq!(dropped.error, None);
        let reference = &dropped.items[0];
        assert!(reference.starts_with(&format!("{}/", inbox::INBOX_DIR)), "{reference}");
        assert_eq!(fs::read(tab.path().join(reference)).unwrap(), b"png bytes");
    }

    #[cfg(unix)]
    #[test]
    fn remote_copy_is_binary_safe_exclusive_and_cleans_up_short_writes() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("private copy");
        let write = |size: usize| {
            let script = attachment_script(dir.to_str().unwrap(), "sample.bin", size);
            let mut child = Command::new("sh").args(["-c", &script])
                .stdin(Stdio::piped()).spawn().unwrap();
            let _ = child.stdin.take().unwrap().write_all(b"\0\xff");
            child.wait().unwrap().success()
        };
        assert!(!write(3));
        assert!(!dir.exists());
        assert!(write(2));
        assert!(!write(2));
        assert_eq!(fs::read(dir.join("sample.bin")).unwrap(), b"\0\xff");
    }

    #[test]
    fn shell_drop_hands_back_the_path_and_copies_nothing() {
        let tab = tempfile::tempdir().unwrap();
        // Absolute on this OS: a leading `/` alone is relative on Windows.
        let path = if cfg!(windows) { r"C:\somewhere\a file.txt" } else { "/somewhere/a file.txt" }.to_string();
        let dropped = drop_files(&DropTarget::Local(tab.path().into()), std::slice::from_ref(&path), &[], false);
        assert_eq!(dropped, PtyDropped { items: vec![path], error: None });
        assert!(!tab.path().join(inbox::INBOX_DIR).exists());
    }

    #[test]
    fn a_pasted_image_reaches_an_agent_through_its_inbox() {
        let tab = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let reference = paste_image(tab.path(), state.path(), b"png bytes", true).unwrap();
        assert!(reference.starts_with(&format!("{}/", inbox::INBOX_DIR)), "{reference}");
        assert!(reference.ends_with(".png"), "{reference}");
        assert_eq!(fs::read(tab.path().join(&reference)).unwrap(), b"png bytes");
        assert!(!state.path().join(inbox::GLOBAL_INBOX_DIR).exists());
    }

    #[test]
    fn a_pasted_image_reaches_a_shell_as_a_path_outside_the_project() {
        let tab = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let path = paste_image(tab.path(), state.path(), b"png bytes", false).unwrap();
        let path = Path::new(&path);
        assert!(path.starts_with(state.path().join(inbox::GLOBAL_INBOX_DIR)), "{}", path.display());
        assert_eq!(fs::read(path).unwrap(), b"png bytes");
        assert!(fs::read_dir(tab.path()).unwrap().next().is_none());
        assert_eq!(paste_image(tab.path(), state.path(), b"", true).unwrap_err(), "empty_file");
    }

    #[test]
    fn a_browser_paste_is_named_by_what_its_bytes_are() {
        assert_eq!(pasted_image_name(b"\x89PNG\r\n\x1a\nrest"), Some("clipboard.png"));
        assert_eq!(pasted_image_name(&[0xFF, 0xD8, 0xFF, 0xE0, 0]), Some("clipboard.jpg"));
        assert_eq!(pasted_image_name(b"GIF89a..."), Some("clipboard.gif"));
        assert_eq!(pasted_image_name(b"RIFF\0\0\0\0WEBPVP8 "), Some("clipboard.webp"));
        assert_eq!(pasted_image_name(b"#!/bin/sh\necho hi\n"), None);
        assert_eq!(pasted_image_name(b"RIFF\0\0\0\0WAVE"), None);
        assert_eq!(pasted_image_name(b""), None);
    }

    #[test]
    fn a_browser_paste_is_filed_like_the_windows() {
        let tab = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        let reference = paste_image_named(tab.path(), state.path(), "clipboard.jpg", &jpeg, true).unwrap();
        assert!(reference.starts_with(&format!("{}/", inbox::INBOX_DIR)), "{reference}");
        assert!(reference.ends_with(".jpg"), "{reference}");
        assert_eq!(fs::read(tab.path().join(&reference)).unwrap(), jpeg);
    }

    fn browser_ctx() -> Ctx {
        Ctx(app_core::CoreCtx::system(std::sync::Arc::new(crate::standalone_core_state()), std::sync::Arc::new(app_core::NullEvents)))
    }

    #[tokio::test]
    async fn a_browser_paste_refuses_what_is_not_a_picture_before_looking_for_the_tab() {
        use base64::Engine as _;
        let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
        let paste = |image: String| pty_paste_image(browser_ctx(), "nope".into(), true, image);
        assert_eq!(paste(b64(b"#!/bin/sh\nrm -rf ~\n")).await.unwrap_err(), "not_an_image");
        assert_eq!(paste("%%% not base64".into()).await.unwrap_err(), "not_an_image");
        assert_eq!(paste(String::new()).await.unwrap_err(), "no_clipboard_image");
        assert_eq!(paste("A".repeat(inbox::MAX_INBOX_FILE / 3 * 4 + 12)).await.unwrap_err(), "file_too_large");
        // A real picture gets as far as the tab, which this daemon does not have.
        assert_eq!(paste(b64(b"\x89PNG\r\n\x1a\n")).await.unwrap_err(), "no_terminal");
    }

    #[test]
    fn agent_drop_stops_at_the_first_refusal() {
        let tab = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let good = outside.path().join("a.txt");
        fs::write(&good, b"a").unwrap();
        let paths = [
            good.to_string_lossy().into_owned(),
            outside.path().to_string_lossy().into_owned(),
            good.to_string_lossy().into_owned(),
        ];
        let dropped = drop_files(&DropTarget::Local(tab.path().into()), &paths, &[], true);
        assert_eq!(dropped.items.len(), 1);
        assert_eq!(dropped.error.as_deref(), Some("not_a_file"));
        assert_eq!(drop_files(&DropTarget::Local(tab.path().into()), &["rel.txt".into()], &[], true).error.as_deref(), Some("not_a_file"));
    }

    #[test]
    fn an_inferred_path_is_used_only_when_the_dropped_files_size_matches() {
        let tab = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let first = outside.path().join("a.png");
        let second = outside.path().join("b.png");
        fs::write(&first, b"aa").unwrap();
        fs::write(&second, b"bbb").unwrap();
        let paths = [first.to_string_lossy().into_owned(), second.to_string_lossy().into_owned()];
        for agent in [true, false] {
            let dropped = drop_files(&DropTarget::Local(tab.path().into()), &paths, &[None, Some(3)], agent);
            assert_eq!((dropped.items.len(), dropped.error), (2, None));
            // Same name, another file: the drop came from a second folder.
            let dropped = drop_files(&DropTarget::Local(tab.path().into()), &paths, &[None, Some(9)], agent);
            assert_eq!(dropped.items.len(), 1);
            assert_eq!(dropped.error.as_deref(), Some("not_found"));
        }
        let missing = outside.path().join("c.png").to_string_lossy().into_owned();
        let dropped = drop_files(&DropTarget::Local(tab.path().into()), &[missing], &[Some(1)], false);
        assert_eq!(dropped.error.as_deref(), Some("not_found"));
    }
}
