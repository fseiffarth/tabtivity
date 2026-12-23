//! What every Seatbelt profile hides beyond the app's own state: the user's
//! `$TMPDIR`, the ssh control folder and the tmux socket folder.

use std::path::{Path, PathBuf};

use super::{in_shared_temp, sbpl_path_within, sbpl_string, trim_sbpl_path, SeatbeltInputs, SEATBELT_SHARED_TEMPS};

/// The user's own `$TMPDIR`, hidden from the fence (2442n): other apps' and
/// the user's temp files live there. The scope's private temp dir inside it is
/// allowed again after the hidden denials.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn seatbelt_user_tmp_hidden(tmpdir: Option<&str>) -> Vec<String> {
    tmpdir
        .filter(|t| t.starts_with('/') && trim_sbpl_path(t) != "/")
        .map(|t| trim_sbpl_path(t).to_string())
        .into_iter()
        .collect()
}

/// Deny everything under the ssh ControlMaster folder (gap 175, and
/// 176 for the runtime forwards' sockets inside it). On a Mac it is
/// `/tmp/<slug>-ssh-<uid>`, inside the shared `/tmp` a fenced agent writes: a
/// socket moved or linked out of it is one the agent may connect to.
///
/// [`super::sandbox_exec_profile`] calls this last, for every builder's
/// profile alike. The folder itself is covered (`subpath`), so it cannot be
/// renamed away, made, or stood in for by a link, existing or not.
pub(super) fn deny_ssh_masters(p: &mut String) {
    deny_folders(p, &crate::services::ssh_exec::possible_control_dirs());
}

/// Deny the tmux socket folder the same way (gap 196): a tmux server runs
/// outside the sandbox and starts what its clients ask for, and local shell
/// tabs keep one on the default socket, `/tmp/tmux-<uid>/default`. Its socket
/// moved or linked to a place the agent may connect to runs commands as the
/// user; a listener moved onto its path is met by the next client.
///
/// The agent's own tmux has its sockets in the private temp dir
/// ([`seatbelt_temp_env`]).
pub(super) fn deny_tmux_sockets(p: &mut String, inputs: &SeatbeltInputs) {
    // SAFETY: getuid has no preconditions.
    #[cfg(unix)]
    let uid = unsafe { libc::getuid() };
    #[cfg(not(unix))]
    let uid = 0;
    let var = |name| std::env::var_os(name).map(|value| value.to_string_lossy().into_owned());
    deny_tmux_places(p, inputs, &tmux_places(var("TMUX_TMPDIR").as_deref(), var("TMUX").as_deref(), uid));
}

/// Where the tmux clients the app starts look for a server, existing or not:
/// the default folder; the one in the app's own `$TMUX_TMPDIR` (tmux falls back
/// to the default when it cannot use that); and, for an app started in a tmux
/// pane, the socket `$TMUX` names, which a client without `-L` or `-S` takes
/// first. Text, not joined paths: the same on every system.
pub(super) fn tmux_places(tmux_tmpdir: Option<&str>, tmux: Option<&str>, uid: u32) -> Vec<PathBuf> {
    let absolute = |path: &str| path.starts_with('/') && trim_sbpl_path(path) != "/";
    let mut places = vec![format!("/tmp/tmux-{uid}")];
    places.extend(tmux_tmpdir.filter(|dir| absolute(dir)).map(|dir| format!("{}/tmux-{uid}", trim_sbpl_path(dir))));
    let socket = tmux.and_then(|value| value.split(',').next()).filter(|path| absolute(path));
    if let Some(socket) = socket.filter(|socket| !places.iter().any(|dir| sbpl_path_within(socket, dir))) {
        places.push(socket.to_string());
    }
    places.into_iter().map(PathBuf::from).collect()
}

/// [`deny_tmux_sockets`] for `places`. [`deny_folders`] keeps the folders above
/// them in a shared temp tree in place; one below a path this profile lets the
/// agent write (`$TMUX_TMPDIR` in a project) must not be renamed either.
pub(super) fn deny_tmux_places(p: &mut String, inputs: &SeatbeltInputs, places: &[PathBuf]) {
    deny_folders(p, places);
    let granted: Vec<String> = inputs.granted().flat_map(|path| inputs.spellings(path, true)).collect();
    let mut above = std::collections::BTreeSet::new();
    for place in spellings(places) {
        let mut at = place.as_str();
        while let Some((parent, _)) = at.rsplit_once('/') {
            if !in_shared_temp(parent) && granted.iter().any(|dir| sbpl_path_within(parent, dir)) {
                above.insert(parent.to_string());
            }
            at = parent;
        }
    }
    for dir in above {
        p.push_str(&format!("(deny file-write* (literal {}))\n", sbpl_string(&dir)));
    }
}

/// The temp variables of a fenced process: its private temp dir as `TMPDIR`,
/// and as `TMUX_TMPDIR`, since the default tmux folder is denied
/// ([`deny_tmux_sockets`]). For a process started inside the sandbox only. A
/// tab gets the second from `SEATBELT_ENV_STEP`, never from its
/// `PtyOptions.env`: the app's own tmux client runs with that one, outside the
/// sandbox, and would open its server in the agent's folder.
pub(crate) fn seatbelt_temp_env(private_tmp: &Path) -> [(&'static str, PathBuf); 2] {
    ["TMPDIR", "TMUX_TMPDIR"].map(|name| (name, private_tmp.to_path_buf()))
}

/// [`deny_ssh_masters`] for the folders `dirs`.
pub(super) fn deny_folders(p: &mut String, dirs: &[PathBuf]) {
    let spelled = spellings(dirs);
    for dir in &spelled {
        let dir = sbpl_string(dir);
        // `file-link` is its own operation: named, not left to `file-write*`.
        p.push_str(&format!("(deny file-read* file-write* (subpath {dir}))\n(deny file-link (subpath {dir}))\n"));
        p.push_str(&format!("(deny network-outbound (remote unix-socket (subpath {dir})))\n"));
        p.push_str(&format!("(deny network-bind (local unix-socket (subpath {dir})))\n"));
    }
    // Where the folder does not exist yet, an agent could make it under another
    // case of its name, which the default macOS volume takes for the same
    // folder. No connect rule: the shared temps deny that for every name.
    for dir in spelled.iter().filter(|dir| in_shared_temp(dir)) {
        p.push_str(&format!("(deny file-write* file-link (regex #\"^{}\"))\n", any_case(dir)));
    }
    // A folder above it inside a shared temp tree (a runtime dir set there)
    // must not be renamed with it inside. `/tmp` itself and the folders above
    // it are the system's: no user can rename them.
    let mut above = std::collections::BTreeSet::new();
    for dir in &spelled {
        let mut at = dir.as_str();
        while let Some((parent, _)) = at.rsplit_once('/') {
            if in_shared_temp(parent) && !SEATBELT_SHARED_TEMPS.contains(&parent) {
                above.insert(parent.to_string());
            }
            at = parent;
        }
    }
    for dir in above {
        p.push_str(&format!("(deny file-write* (literal {}))\n", sbpl_string(&dir)));
    }
}

/// `path` as a regex that matches it in any ASCII case, and longer names that
/// start with it. A byte that could mean something in a regex matches any.
fn any_case(path: &str) -> String {
    let one = |byte: u8| match byte {
        b'a'..=b'z' | b'A'..=b'Z' => format!("[{}{}]", byte.to_ascii_uppercase() as char, byte.to_ascii_lowercase() as char),
        b'0'..=b'9' | b'/' | b'-' | b'_' => (byte as char).to_string(),
        _ => ".".to_string(),
    };
    path.bytes().map(one).collect()
}

/// Each of `dirs` as written, with the links above it resolved (Seatbelt
/// matches resolved paths), and both sides of macOS's `/tmp` and `/var` links
/// into `/private`, which need no look at the disk. In the order of `dirs`.
fn spellings(dirs: &[PathBuf]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for dir in dirs {
        let text = dir.to_string_lossy();
        let text = trim_sbpl_path(&text);
        for text in [Some(text.to_string()), resolved_above(dir)].into_iter().flatten() {
            let linked = |t: &str| t.starts_with("/tmp/") || t.starts_with("/var/");
            let bare = text.strip_prefix("/private").filter(|rest| linked(rest)).map(str::to_string);
            let private = linked(&text).then(|| format!("/private{text}"));
            for spelled in [Some(text), bare, private].into_iter().flatten() {
                if !out.contains(&spelled) {
                    out.push(spelled);
                }
            }
        }
    }
    out
}

/// `dir` with the nearest existing folder above it resolved. Its own name is
/// kept: a link planted at it must not move the deny elsewhere.
fn resolved_above(dir: &Path) -> Option<String> {
    let mut rest = vec![dir.file_name()?];
    let mut at = dir.parent()?;
    loop {
        if let Ok(real) = at.canonicalize() {
            let full = rest.iter().rev().fold(real, |path, name| path.join(name));
            return Some(full.to_string_lossy().into_owned());
        }
        rest.push(at.file_name()?);
        at = at.parent()?;
    }
}
