#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use app_lib::brand::SLUG;
fn main() {
    // Before anything looks a name up: where a lookup that only finds the old
    // name is counted (`<state>/legacy-hits.json`).
    app_lib::services::brand_migration::hits::install();
    // An agent secret's carrier is read only by the two launch steps below;
    // every other mode drops any it inherited before a thread or a child
    // exists (`services::agent_exec`), so none rides into a spawn unmapped.
    let launch_step = std::env::args_os().nth(1).is_some_and(|mode| {
        mode == app_lib::services::agent_exec::MODE_FLAG || mode == "--fence-scope"
    });
    if !launch_step {
        app_lib::services::agent_exec::forget_inherited_carriers();
    }
    // `tabtivity --agent-shim <cli> [args…]`: the shell-tab shim
    // (`services::agent_shim`) — builds the calling tab's fence and execs it.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--agent-shim")) {
        let args: Vec<String> = std::env::args().skip(2).collect();
        let Some((cli, rest)) = args.split_first() else {
            eprintln!(concat!("agent shim: usage: ", app_lib::app_slug!(), " --agent-shim <cli> [args…]"));
            std::process::exit(2);
        };
        std::process::exit(app_lib::services::agent_shim::run(cli, rest));
    }
    // `tabtivity --agent-shim-env <cli>`: the Windows `.cmd` shim's question
    // — the real CLI and the scope's environment, printed for it to apply.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--agent-shim-env")) {
        let cli = std::env::args().nth(2).unwrap_or_default();
        std::process::exit(app_lib::services::agent_shim::run_env(&cli));
    }
    // `tabtivity --scope-guard …`: the hook that refuses a Claude tool call
    // outside the tab's project on Windows (`services::scope_guard`).
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(app_lib::services::scope_guard::MODE_FLAG)) {
        let args: Vec<String> = std::env::args_os().skip(2).map(|arg| arg.to_string_lossy().into_owned()).collect();
        std::process::exit(app_lib::services::scope_guard::run(&args));
    }
    // `tabtivity --local-relay PORT=SOCKET… -- <cli> [args…]`: the command of a
    // fence with no network (`services::local_lane::relay`) — listens on the
    // loopback ports the CLI was configured with, pumps them to the app over
    // the sockets bound into the fence, then execs the CLI in this process.
    #[cfg(unix)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(app_lib::services::local_lane::relay::MODE_FLAG)) {
        let args: Vec<std::ffi::OsString> = std::env::args_os().skip(2).collect();
        std::process::exit(app_lib::services::local_lane::relay::run(&args));
    }
    // `tabtivity --fence-scope <bwrap> [args…]`: the agent fence's step before
    // bwrap (`services::fence_scope`) — enters the Landlock scope and execs.
    #[cfg(target_os = "linux")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--fence-scope")) {
        let args: Vec<std::ffi::OsString> = std::env::args_os().skip(2).collect();
        std::process::exit(app_lib::services::fence_scope::run(&args, app_lib::services::agent_exec::apply));
    }
    // `tabtivity --serverd`: the per-user server daemon (hosted plan §3.1),
    // the same entry as the `tabtivity-serverd` binary.
    #[cfg(unix)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--serverd")) {
        app_lib::services::server::daemon::main();
    }
    // `tabtivity --agent-exec <program> [args…]`: an agent launch's last step
    // (`services::agent_exec`) — carriers become the CLI's variables, then exec.
    #[cfg(unix)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(app_lib::services::agent_exec::MODE_FLAG)) {
        let args: Vec<std::ffi::OsString> = std::env::args_os().skip(2).collect();
        std::process::exit(app_lib::services::agent_exec::run(&args));
    }
    // `tabtivity --sheet-read <path> [sheet]`: a spreadsheet viewer's parse, in
    // a limited child so a crafted workbook can abort only this process
    // (`services::sheet_reader`).
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(app_lib::services::sheet_reader::MODE_FLAG)) {
        let args: Vec<std::ffi::OsString> = std::env::args_os().skip(2).collect();
        std::process::exit(app_lib::services::sheet_reader::child_main(&args));
    }
    // `tabtivity --session-host`: the Windows session host
    // (`services::session_host::win::run_host`), started detached by the
    // first client that finds no pipe; exits once idle. A second one for the
    // same state dir exits 0 at once.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(app_lib::services::session_host::MODE_FLAG)) {
        #[cfg(windows)]
        {
            let state_dir = app_lib::storage::state_dir();
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
                .expect("session host runtime");
            let opts = app_lib::services::session_host::win::HostOptions::default();
            match runtime.block_on(app_lib::services::session_host::win::run_host(&state_dir, opts)) {
                Ok(_) => std::process::exit(0),
                Err(error) => {
                    eprintln!("{SLUG}-session-host: {error}");
                    std::process::exit(1);
                }
            }
        }
        #[cfg(not(windows))]
        {
            eprintln!("{SLUG}: the session host is Windows-only (tmux serves this platform)");
            std::process::exit(2);
        }
    }
    // On Windows `--mobile-host` (the Run key, the window's start) is the
    // host's supervisor, which runs the host itself under its child flag and
    // restarts it after a failure: there is no service manager to
    // (`services::mobile_control::supervise`).
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mobile-host")) {
        std::process::exit(app_lib::services::mobile_control::supervise::run(&app_lib::storage::state_dir()));
    }
    #[cfg(windows)]
    const MOBILE_HOST_FLAG: &str = app_lib::services::mobile_control::supervise::CHILD_FLAG;
    #[cfg(not(windows))]
    const MOBILE_HOST_FLAG: &str = "--mobile-host";
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(MOBILE_HOST_FLAG)) {
        let state_dir = app_lib::storage::state_dir();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("mobile runtime");
        // Every exit is announced, including the clean ones. A sidecar that
        // stops with `Restart=on-failure` watching it is gone until somebody
        // presses Reconnect, so "why did Mobile stop?" has to be answerable
        // from `journalctl --user -u tabtivity-mobile-host` alone — a silent exit 0
        // leaves a dead process, a stale socket, and a desktop that can only
        // report `Connection refused (os error 111)`.
        match runtime.block_on(app_lib::services::mobile_control::host::run(state_dir)) {
            // Disabled is a decision, not a failure: exiting non-zero would make
            // `Restart=on-failure` relaunch an enabled unit forever against a
            // configuration that says off.
            Err(error)
                if error == app_lib::services::mobile_control::config::DISABLED_ERROR =>
            {
                eprintln!("{SLUG}-mobile-host: exiting: {error}");
            }
            Err(error) => {
                eprintln!("{SLUG}-mobile-host: {error}");
                std::process::exit(1);
            }
            Ok(()) => eprintln!(concat!(app_lib::app_slug!(), "-mobile-host: exiting: shut down on admin request")),
        }
        return;
    }
    app_lib::run()
}
