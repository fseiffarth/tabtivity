//! Starting the host: binding its listener (loopback, or the daemon's unix
//! socket), the background relays it runs and the serve loop.

use super::*;

/// Where the host listens.
pub enum Listen {
    /// The Mobile sidecar: loopback on `port`, Tailscale Serve in front, the
    /// user-content origin on the next port.
    Loopback { port: u16 },
    /// The per-user server daemon (hosted plan §3.1): a unix socket only
    /// `peer_uid` — the gateway — may connect to; the gateway's public host is
    /// what `Host` carries, and `/content/*` is served on this socket too, for
    /// the gateway to forward from `content_origin` (none → no tickets).
    Unix { path: PathBuf, peer_uid: Option<u32>, content_origin: Option<String> },
}

pub async fn run(state_dir: PathBuf) -> Result<(), String> {
    let config = HostConfig::load(&state_dir)?;
    verify_tailscale_serve(&config.origin, config.host.port)?;
    let port = config.host.port;
    // The sidecar launches agents headlessly with no window to have run the
    // startup sweep of login files that fail their CLI's content check.
    crate::services::agent_auth::sweep_unadmissible();
    enable_background_relays();
    run_with(config, Listen::Loopback { port }).await
}

/// Whether [`run_with`] starts this process's background relays (below).
static BACKGROUND_RELAYS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Let [`run_with`] start the process-wide background work a host owns
/// beside its listener: the agent turn relay (`services::agent_turn`, for
/// the browser clients — the window's own relay feeds only the window) and,
/// in the server daemon, the usage samplers the window would run. Called by
/// the real entry points only (the sidecar's [`run`], the daemon's `main`):
/// a test serving a host must not watch or write the real state dir.
pub fn enable_background_relays() {
    BACKGROUND_RELAYS.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Start the relays [`enable_background_relays`] allowed. The turn relay
/// only reads the hooks' records and emits to this process's own clients, so
/// the window and the sidecar may each run one; only a server (no window)
/// runs what writes files or asks out, which the window runs otherwise.
fn start_background_relays(core_ctx: &app_core::CoreCtx, state_dir: &std::path::Path, browser_clients: bool, server: bool) {
    if !BACKGROUND_RELAYS.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    if browser_clients || server {
        crate::services::agent_turn::start(core_ctx.clone());
        crate::services::checkpoints::start(core_ctx.clone());
        // The browser Reader's transcript watches (`transcript-changed`), as
        // the window installs its own: this process's `agent_tab_transcript`
        // arms them, and without a sink the panel would only poll.
        let events = core_ctx.clone();
        crate::services::transcript_watch::install(move |id| events.emit("transcript-changed", id));
    }
    if server {
        if let Some(pool) = core_ctx.state.try_get::<crate::services::remote::RemotePoolState>() {
            crate::services::net_usage::start(pool.clone());
        }
        if let Some(watch) = core_ctx.state.try_get::<crate::services::usage_stats::UsageWatchState>() {
            crate::services::usage_stats::start(watch.clone());
        }
        super::super::drop_sweep::start(state_dir.to_path_buf());
        crate::commands::agents::start_daily_update_check(core_ctx.clone()); // asks only for an administrator
    }
}

/// The host's whole life on `listen`: the sidecar's and the daemon's one body.
pub async fn run_with(config: HostConfig, listen: Listen) -> Result<(), String> {
    let state_dir = config.state_dir.clone();
    let auth = Arc::new(Mutex::new(AuthStore::open(
        &config.control_dir,
        config.origin.clone(),
    )?));
    // This process as a host of `app_core` (hosted plan §10 P2): the core's
    // runtime seam points at this runtime, TLS has its provider before any
    // client is built, and the browser clients are the event sink of a system
    // context over fresh singletons. The window's own singletons live in the
    // window's process; nothing here shares them.
    app_core::rt::install(tokio::runtime::Handle::current());
    crate::services::mail_engine::install_crypto_provider();
    let web_events = Arc::new(web_client::WebEvents::default());
    let core_ctx = app_core::CoreCtx::system(Arc::new(crate::standalone_core_state()), web_events.clone());
    let mut web = web_client::WebClientState::new(
        config.host.browser_client == Some(true),
        core_ctx.clone(),
        web_events,
        &config.control_dir,
        config.host.port,
        web_client::bundle_source(&config.control_dir),
    );
    if let Listen::Unix { content_origin, .. } = &listen {
        web = web.behind_gateway(web_client::ServerLink {
            public_host: crate::services::server::host_of(&config.origin),
            content_origin: content_origin.clone(),
            auth: auth.clone(),
        });
    }
    start_background_relays(&core_ctx, &config.state_dir, web.enabled, matches!(listen, Listen::Unix { .. }));
    if web.enabled {
        match (&web.bundle, web.has_token(), &listen) {
            (Some(bundle), _, Listen::Unix { .. }) => eprintln!("desktop client: serving {} at {}/desktop/ behind the gateway", bundle.label(), config.origin),
            (Some(bundle), true, Listen::Loopback { port }) => eprintln!(
                "desktop client: serving {} at http://127.0.0.1:{port}/desktop/ (sign in with the link in Settings → Mobile → Browser access, or the token in {})",
                bundle.label(),
                config.control_dir.join(web_client::TOKEN_FILE).display()
            ),
            (None, _, _) => eprintln!("desktop client: on, but no web bundle was found (npm run web:bundle)"),
            (_, false, _) => eprintln!("desktop client: on, but no login token could be written"),
        }
    }
    // The remote hosts' reachability (`host_live`): written by its refresher,
    // read by every catalog load.
    let host_live: host_live::SharedHostLive = Arc::default();
    let state = HostState {
        config: config.clone(),
        auth: auth.clone(),
        catalog: Arc::new(Mutex::new(CatalogCache::with_host_live(host_live.clone()))),
        terminal_registry: TerminalRegistry::default(),
        sightings: presence::Sightings::default(),
        spawner: HeadlessSpawner::default(),
        readings: Arc::new(Mutex::new(headless::ReadingCache::default())),
        runner: Arc::new(scheduler::TmuxRunner::new(&state_dir, None)),
        holds: Arc::default(),
        web: web.clone(),
        git_overview: Arc::default(),
        worktree_spots: Arc::default(),
        host_files: Arc::default(),
        host_kick: Arc::default(),
    };
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);
    // The user-content origin (plan §3.5): ticketed files on the next port,
    // a different origin from the app's, so a project's HTML never runs on
    // it. Only with the browser client on; a bind failure is reported, not
    // fatal — the app runs without "open outside".
    if web.enabled && matches!(listen, Listen::Loopback { .. }) {
        let content_address = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), web.content_port);
        match tokio::net::TcpListener::bind(content_address).await {
            Ok(listener) => {
                let content_app = web_client::content_routes(web.clone());
                let mut content_shutdown = shutdown_tx.subscribe();
                tokio::spawn(async move {
                    let _ = axum::serve(limits::GuardedListener::new(listener), content_app)
                        .with_graceful_shutdown(async move {
                            while !*content_shutdown.borrow() {
                                if content_shutdown.changed().await.is_err() {
                                    break;
                                }
                            }
                        })
                        .await;
                });
            }
            Err(error) => eprintln!("desktop client: user-content origin: bind {content_address}: {error}"),
        }
    }
    // A Serve verification failure must be a real service failure. A clean
    // graceful shutdown would satisfy systemd's `Restart=on-failure` policy,
    // leaving Mobile permanently down after a transient tailscaled restart.
    // Keep the reason separate from an intentional AdminRequest::Shutdown so
    // only the former exits non-zero and is restarted.
    let serve_failure = Arc::new(Mutex::new(None::<String>));
    let admin_path = config.control_dir.join("admin.sock");
    let admin_origin = Some(config.origin.clone());
    let port = config.host.port;
    let lookup_state = state.clone();
    let presence_state = state.clone();
    let admin_context = admin::AdminContext {
        auth,
        port,
        origin: admin_origin,
        shutdown: shutdown_tx.clone(),
        agent_tab: Some(Arc::new(move |tmux: &str| agent_tab_ref(&lookup_state, tmux))),
        presence: Some(Arc::new(move || {
            (presence_state.sightings.current(), presence_state.terminal_registry.viewers())
        })),
        state_dir: Some(state_dir.clone()),
        // The window's markup views read the asks of the tabs this process
        // spawned from here (`commands::markup_mcp`).
        markup: Some(Arc::new(crate::commands::markup_mcp::admin_markup)),
    };
    tokio::spawn(async move {
        let _ = admin::serve(&admin_path, admin_context).await;
    });
    // The agent MCP servers of the tabs this host spawns with no window open
    // (`docs/headless_mcp_plan.md`): schedule, push and help on a listener of
    // its own, bound here, before the scheduler's first restart can need it.
    // A server daemon has no window at all, so its listener serves every
    // lane the window would — root, reader and markup too — with this host's
    // context: the browser client's review, session and markup commands and
    // the phone's markup routes (`markup_call`) read the same state here.
    // This process never reads the git token from the keychain.
    crate::services::git_push_mcp::serve_without_keyring();
    let notice_dir = config.control_dir.clone();
    let on_server = matches!(listen, Listen::Unix { .. });
    let listener = crate::commands::root_mcp::start_headless(
        Arc::new(move |notice| {
            use crate::commands::root_mcp::Notice;
            match notice {
                Notice::Schedules => poke_desktop(&notice_dir, None, &["schedules"]),
                // A tab of this host asked or ticked: an open window's markup
                // views re-read (their event, `markup-mcp-changed`).
                Notice::Markup => poke_desktop(&notice_dir, None, &["markup"]),
                Notice::GitPush => {}
                Notice::Workspace { scope, .. } => poke_desktop(&notice_dir, Some(&scope), &["workspace"]),
                // A tab this host spawned: the window only joins its PTY and
                // shows no stale card for it (`TerminalView`), so the flag
                // stays this process's (a server daemon's clients hear it
                // through `serve_everything`).
                Notice::TabStale { .. } => {}
            }
        }),
        on_server.then_some(&core_ctx),
        shutdown_tx.subscribe(),
    )
    .await;
    if let Err(error) = listener {
        eprintln!("mobile: the agent MCP servers are unavailable to tabs started here until a retry binds: {error}");
    }
    tokio::spawn(sweep_mcp_tokens(state.runner.clone(), shutdown_tx.subscribe()));
    // With no window there is nobody else to notice a turn's edge (#2384).
    if on_server {
        tokio::spawn(server_bridge::turns::run(state.clone(), shutdown_tx.subscribe()));
        tokio::spawn(server_bridge::helpers::run(state.clone(), shutdown_tx.subscribe()));
    }
    // The owner's timers (headless owner plan, H2): scheduled prompts fire
    // from here while no window holds the timer lease, through the same
    // launch seam the headless create uses. Ends with the server.
    tokio::spawn(scheduler::run(
        state.config.state_dir.clone(),
        state.spawner.launch.clone(),
        state.holds.clone(),
        shutdown_tx.subscribe(),
    ));
    tokio::spawn(alarms::run(state.config.state_dir.clone(), state.auth.clone(), shutdown_tx.subscribe()));
    // The host liveness refresher reads ssh's view of this user's masters:
    // the real entry points only, like the relays (a test serving a host
    // builds its snapshot by hand).
    if BACKGROUND_RELAYS.load(std::sync::atomic::Ordering::Relaxed) {
        tokio::spawn(host_live::run(state.config.state_dir.clone(), state.auth.clone(), host_live, state.host_kick.clone(), shutdown_tx.subscribe()));
    }
    if matches!(listen, Listen::Loopback { .. }) {
        let publisher_shutdown = shutdown_tx.clone();
        let publisher_origin = config.origin.clone();
        let publisher_failure = serve_failure.clone();
        tokio::spawn(async move {
            let (mut interval, mut late) = (tokio::time::interval(Duration::from_secs(30)), 0);
            interval.tick().await;
            loop {
                interval.tick().await;
                if let Err(error) = recheck_tailscale_serve(&publisher_origin, port, &mut late) {
                    *publisher_failure.lock_ok() = Some(error);
                    let _ = publisher_shutdown.send(true);
                    break;
                }
            }
        });
    }
    let shutdown = async move {
        while !*shutdown_rx.borrow() {
            if shutdown_rx.changed().await.is_err() {
                break;
            }
        }
    };
    match listen {
        Listen::Loopback { port } => {
            let app = router(state);
            let address = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
            let listener = tokio::net::TcpListener::bind(address)
                .await
                .map_err(|e| format!("bind {address}: {e}"))?;
            axum::serve(limits::GuardedListener::new(listener), app)
                .with_graceful_shutdown(shutdown)
                .await
                .map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        Listen::Unix { path, peer_uid, .. } => {
            // The content routes ride the same socket: the gateway forwards
            // `/content/*` from the user-content origin here.
            let app = router(state).merge(web_client::content_routes(web.clone()));
            let (listener, inherited) = bind_unix(&path)?;
            axum::serve(limits::PeerGatedUnixListener::new(listener, peer_uid), app)
                .with_graceful_shutdown(shutdown)
                .await
                .map_err(|e| e.to_string())?;
            // A socket systemd made (socket activation) is systemd's to keep.
            if !inherited {
                let _ = std::fs::remove_file(&path);
            }
        }
        #[cfg(not(unix))]
        Listen::Unix { .. } => return Err("the per-user daemon runs on Linux only".into()),
    }
    // Nothing outlives a clean stop: the PTYs browser clients spawned here
    // (tmux attach clients, mostly — the sessions live on) go with the
    // process, as the window's do at its exit.
    if let Some(registry) = core_ctx.state.try_get::<crate::terminal::RegistryState>() {
        registry.lock_ok().kill_all();
    }
    // The local lanes of the cut tabs this process spawned (a phone-started tab
    // fences here): no socket outlives the stop.
    #[cfg(unix)]
    crate::services::local_lane::stop_for_exit();
    if let Some(error) = serve_failure.lock_ok().take() {
        return Err(format!("Tailscale Serve verification failed: {error}"));
    }
    Ok(())
}

/// Bind the daemon's socket. In a deployment the socket unit always makes
/// it (below); binding here is the unprivileged path tests and a hand-run
/// daemon use: a stale file is removed first and the new one is `0660`.
///
/// Under socket activation (`<slug>-serverd@.socket`) systemd already made
/// the socket — `root:<slug>-gw 0660` in a directory only root and the
/// gateway's group may enter — and passes it as fd 3; it is adopted as is
/// (`true`), never re-bound, and never removed at exit.
#[cfg(unix)]
fn bind_unix(path: &std::path::Path) -> Result<(tokio::net::UnixListener, bool), String> {
    use std::os::unix::fs::PermissionsExt;
    if let Some(fd) = crate::services::server::activation_fd(|k| std::env::var(k).ok(), std::process::id()) {
        let listener = adopt_activation_fd(fd)?;
        std::env::remove_var("LISTEN_PID");
        std::env::remove_var("LISTEN_FDS");
        std::env::remove_var("LISTEN_FDNAMES");
        return Ok((listener, true));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    match std::fs::remove_file(path) {
        Ok(()) | Err(_) => {}
    }
    let listener = tokio::net::UnixListener::bind(path).map_err(|e| format!("bind {}: {e}", path.display()))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o660)).map_err(|e| format!("chmod {}: {e}", path.display()))?;
    Ok((listener, false))
}

/// Take over the listening socket systemd passed as `fd`. systemd hands it
/// over without `FD_CLOEXEC` (it had to survive the exec); left so, every
/// child this daemon spawns — git, an installer, a tmux that starts its own
/// server — would inherit the listening socket and could accept the
/// gateway's connections in the daemon's place. So it is set first.
#[cfg(unix)]
pub(super) fn adopt_activation_fd(fd: i32) -> Result<tokio::net::UnixListener, String> {
    use std::os::unix::io::FromRawFd;
    // SAFETY: F_SETFD on the descriptor systemd passed this process.
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } != 0 {
        return Err(format!("activation socket: {}", std::io::Error::last_os_error()));
    }
    // SAFETY: systemd hands this process `fd` as its listening socket
    // (LISTEN_PID matched); nothing else in the process owns it.
    let std_listener = unsafe { std::os::unix::net::UnixListener::from_raw_fd(fd) };
    std_listener.set_nonblocking(true).map_err(|e| format!("activation socket: {e}"))?;
    tokio::net::UnixListener::from_std(std_listener).map_err(|e| format!("activation socket: {e}"))
}
