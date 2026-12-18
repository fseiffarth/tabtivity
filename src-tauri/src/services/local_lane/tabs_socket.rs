//! The container tabs' route to the tab messages lane (`docs/tab_coordination_plan.md`,
//! fixed decision 8; Linux only).
//!
//! A project's session container has no route to the host's loopback MCP port,
//! so the window serves one Unix socket per project instead: a folder
//! `<state_dir>/local-lane/tabs/<stem>/` (0700) holding `tabs.sock` (0600), the
//! folder bound **read-only** into that project's container at [`FENCE_DIR`]
//! (a socket in a read-only mount still takes connections; the container cannot
//! unlink or replace it). The host side is a [`server::LaneServer`] whose target
//! is [`server::Target::Tabs`]: `/mcp/tabs` and nothing else
//! ([`policy::TABS_ONLY`], not the cut-network fences' `MCP_ALLOWED`), and only
//! for a bearer the caller's `admit` vouches for (a Tabs-lane token bound to
//! this project, cloud class). Identity inside a container is that token alone,
//! as accepted in the plan: tabs of one container can read each other's
//! environment, so a container tab can pose as a sibling container tab of the
//! same project, never as another project's or another class's.
//!
//! The server's life follows the project's container (`sandbox::down_for_project`,
//! `down_all`) and the quit ([`stop_all`], called by `local_lane::stop_for_exit`).
//! `AppHandle`-free.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use app_core::sync::LockExt;

use super::server::{self, Admit, LaneServer, Limits, Target};

/// The folder of the container sockets under `local-lane/`.
pub const DIR_NAME: &str = "tabs";
/// The socket's file name inside a project's folder.
pub const SOCKET_NAME: &str = "tabs.sock";

/// Where the project's folder is bound inside its container.
pub const FENCE_DIR: &str = concat!("/run/", crate::app_slug!(), "-tabs");
/// The socket as the container's tabs name it (`TABS_SOCKET_ENV`).
pub const FENCE_SOCKET: &str = concat!("/run/", crate::app_slug!(), "-tabs/tabs.sock");

/// The project's folder: a hash of the id names it, so an id never reaches a path.
pub fn host_dir(state_dir: &Path, project_id: &str) -> PathBuf {
    state_dir.join(super::DIR_NAME).join(DIR_NAME).join(super::socket_stem(project_id))
}

/// The host-side socket of a project.
pub fn host_socket(state_dir: &Path, project_id: &str) -> PathBuf {
    host_dir(state_dir, project_id).join(SOCKET_NAME)
}

/// The `src:dst` pair `sandbox` binds read-only into the project's container.
pub fn mount_pair(host_dir: &Path) -> String {
    format!("{}:{FENCE_DIR}", host_dir.to_string_lossy())
}

/// The project's folder, created (0700) when missing: it must exist before the
/// container does, or the engine would create the mount source itself.
pub fn prepare_dir(state_dir: &Path, project_id: &str) -> std::io::Result<PathBuf> {
    let dir = host_dir(state_dir, project_id);
    server::make_private_dir(&dir)?;
    Ok(dir)
}

struct Open {
    server: LaneServer,
    port: u16,
}

fn open_servers() -> &'static Mutex<HashMap<String, Open>> {
    static OPEN: OnceLock<Mutex<HashMap<String, Open>>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

/// The target of a project's socket: the loopback MCP server on `port`, behind `admit`.
pub fn target(port: u16, admit: Admit) -> Target {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    Target::Tabs {
        connect: std::sync::Arc::new(move || std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_secs(4)).map_err(|e| e.to_string())),
        host: format!("127.0.0.1:{port}"),
        admit,
    }
}

/// Serve `project_id`'s container socket, once: a project already served on
/// `port` keeps its server (the first call of a run also removes the sockets an
/// earlier run left). Returns the host-side socket path.
pub fn ensure(state_dir: &Path, project_id: &str, port: u16, admit: Admit) -> Result<PathBuf, String> {
    static SWEPT: OnceLock<()> = OnceLock::new();
    let root = state_dir.join(super::DIR_NAME).join(DIR_NAME);
    SWEPT.get_or_init(|| {
        for entry in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            let _ = std::fs::remove_file(entry.path().join(SOCKET_NAME));
        }
    });
    let path = host_socket(state_dir, project_id);
    let mut open = open_servers().lock_ok();
    if open.get(project_id).is_some_and(|o| o.port == port && o.server.path() == path) && path.exists() {
        return Ok(path);
    }
    if let Some(old) = open.remove(project_id) {
        old.server.stop();
    }
    let started = LaneServer::start(&path, target(port, admit), Limits::default())
        .map_err(|e| format!("the tab messages socket for the container could not be opened: {e}"))?;
    open.insert(project_id.to_string(), Open { server: started, port });
    Ok(path)
}

/// End `project_id`'s socket and remove it (its container is gone).
pub fn close(project_id: &str) {
    let old = open_servers().lock_ok().remove(project_id);
    if let Some(old) = old {
        old.server.stop();
    }
}

/// Whether `project_id` has a socket open.
pub fn is_open(project_id: &str) -> bool {
    open_servers().lock_ok().contains_key(project_id)
}

/// End every container socket (`local_lane::stop_for_exit`): none outlives the quit.
pub fn stop_all() {
    let all: Vec<Open> = open_servers().lock_ok().drain().map(|(_, o)| o).collect();
    all.iter().for_each(|o| o.server.signal());
    for o in all {
        o.server.stop();
    }
}
