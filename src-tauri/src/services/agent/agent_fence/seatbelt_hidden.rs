//! What every Seatbelt profile hides beyond the app's own state: the user's
//! `$TMPDIR` and the ssh control folder.

use std::path::{Path, PathBuf};

use super::{in_shared_temp, sbpl_string, trim_sbpl_path, SEATBELT_SHARED_TEMPS};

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
