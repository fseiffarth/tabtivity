//! File claims (`tabs_claim`): a tab says which project paths it is working
//! on, so a sibling about to edit one hears of it first. Courtesy data,
//! self-reported and agent-writable: shown to agents and the user as hints,
//! never used to grant or refuse anything, and nothing is locked.

use crate::services::cockpit_results::clean_path;

/// Paths one tab may claim.
pub const MAX_CLAIM_PATHS: usize = 20;
/// The longest claim note.
pub const MAX_NOTE_CHARS: usize = 200;

/// A claim as the caller wrote it, cleaned: a trailing `/` is stripped, then
/// the path must pass `cockpit_results::clean_path` (project-relative, no
/// `..`, no absolute form, no glob or `\ : < > " | ? *`), and the slash is put
/// back, so a folder stays a folder. Duplicates collapse. `None` when any path
/// is refused or there are too many.
pub(super) fn clean_paths(raw: &[String]) -> Option<Vec<String>> {
    if raw.len() > MAX_CLAIM_PATHS { return None; }
    let mut out: Vec<String> = Vec::new();
    for path in raw {
        let folder = path.ends_with('/');
        let bare = if folder { &path[..path.len() - 1] } else { path.as_str() };
        let clean = clean_path(bare)?;
        let claim = if folder { format!("{clean}/") } else { clean };
        if !out.contains(&claim) { out.push(claim); }
    }
    Some(out)
}

fn components(path: &str) -> impl Iterator<Item = &str> {
    path.trim_end_matches('/').split('/')
}

/// Whether two claimed or changed paths overlap: equal, or one a prefix of the
/// other by whole components (`src/` and `src/a.ts`, never `src` and `srcx`).
pub(super) fn overlap(a: &str, b: &str) -> bool {
    components(a).zip(components(b)).all(|(x, y)| x == y)
}

/// The paths of `theirs` that overlap any of `mine`, in `theirs`' order.
pub(super) fn overlapping(mine: &[String], theirs: &[String]) -> Vec<String> {
    theirs.iter().filter(|t| mine.iter().any(|m| overlap(m, t))).cloned().collect()
}
