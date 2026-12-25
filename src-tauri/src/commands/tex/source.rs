//! Every read of a TeX source, and of a path a source names (threat model gaps
//! 128 and 129). The text is the project's: a `.tex` may be a link to
//! `/dev/zero` or a FIFO, and a `% !TEX root` line, an `\input` or a
//! `\usepackage` may name anything. So a source is read only when it is a
//! regular file of at most [`MAX_SOURCE_BYTES`], and a file another one names
//! only inside the folders that file's project may reach.

use std::fs;
use std::path::{Path, PathBuf};

use crate::paths::without_verbatim_prefix;
use crate::schema::boxes::BoxesList;
use crate::schema::projects::ProjectsList;
use crate::services::box_store::{box_folder_root, BOX_SCOPE_PREFIX};
use crate::services::fs_confine::{self, Confined};
use crate::services::synctex::is_network_path;

use super::{canonical, parse_includes};

/// The most one source is read: the text viewer's own cap.
pub(super) const MAX_SOURCE_BYTES: u64 = crate::commands::fs::MAX_TEXT_VIEW_BYTES;
/// The most files one include walk looks up, and reads.
const MAX_INCLUDE_LOOKUPS: usize = 4096;
const MAX_INCLUDE_BYTES: u64 = 8 * MAX_SOURCE_BYTES;

/// The folders the files of one document may be read from.
pub(super) struct SourceRoots(Vec<PathBuf>);

impl SourceRoots {
    /// The roots of `source`, the file the user has open: those of every
    /// project or box holding it (`fs_confine`'s, as its viewers are bound),
    /// else the root work folder, else the file's own folder.
    pub(super) fn for_source(source: &Path) -> Self {
        let projects = fs_confine::PROJECTS.get("projects.json");
        let boxes = fs_confine::BOXES.get("boxes.json");
        Self::compute(source, &projects, &boxes, &crate::storage::root_work_dir())
    }

    pub(super) fn compute(source: &Path, projects: &ProjectsList, boxes: &BoxesList, root_work: &Path) -> Self {
        // `source` with its folder resolved and its own name kept: a link at
        // the name is judged by where it sits, not by where it leads.
        let probe = source
            .parent()
            .and_then(|p| fs::canonicalize(p).ok())
            .zip(source.file_name())
            .map(|(folder, name)| folder.join(name));
        let holds = |root: &Path| {
            root.is_absolute()
                && (source.starts_with(root)
                    || fs::canonicalize(root).is_ok_and(|r| probe.as_ref().is_some_and(|p| p.starts_with(r))))
        };
        let mut roots = Vec::new();
        for entry in projects {
            let folders = [fs_confine::project_dir(entry), fs_confine::mirror_override_dir(entry)];
            if folders.iter().flatten().any(|f| holds(f)) {
                roots.extend(fs_confine::compute_allowed_roots(projects, boxes, Some(&entry.id), root_work));
            }
        }
        for b in boxes {
            if box_folder_root(b).is_some_and(|f| holds(&f)) {
                let scope = format!("{BOX_SCOPE_PREFIX}{}", b.id);
                roots.extend(fs_confine::compute_allowed_roots(projects, boxes, Some(&scope), root_work));
            }
        }
        if roots.is_empty() {
            let own = if holds(root_work) { Some(root_work) } else { source.parent() };
            roots.extend(own.and_then(|f| fs::canonicalize(f).ok()));
        }
        // A relative (or empty) root would hold every relative path.
        roots.retain(|r| r.is_absolute());
        Self(roots)
    }

    /// The canonical path of `named` when it is a regular file inside the
    /// roots. A network path outside them is refused before the disk is asked
    /// about it: Windows would sign in to whatever host it names.
    pub(super) fn locate(&self, named: &Path) -> Option<PathBuf> {
        if is_network_path(&named.to_string_lossy())
            && !self.0.iter().any(|r| named.starts_with(without_verbatim_prefix(r.clone())))
        {
            return None;
        }
        let real = fs::canonicalize(named).ok()?;
        if !self.0.iter().any(|r| real.starts_with(r)) || !fs::metadata(&real).ok()?.is_file() {
            return None;
        }
        Some(without_verbatim_prefix(real))
    }

    /// The bytes of the source at `named` ([`Self::locate`]'s checks), whole;
    /// `None` past the cap. Never blocks.
    pub(super) fn read(&self, named: &Path) -> Option<Vec<u8>> {
        let real = self.locate(named)?;
        let file = fs_confine::open_confined(&real, &self.0, Confined::Read).ok()?;
        fs_confine::read_opened(file, MAX_SOURCE_BYTES).ok()
    }

    pub(super) fn read_text(&self, named: &Path) -> Option<String> {
        String::from_utf8(self.read(named)?).ok()
    }
}

/// A regular file of a build the user asked for (the source itself, its `.aux`,
/// a preamble dependency beside it in `dir`), capped like a source but not
/// confined: the engine reads whatever the document names right after. A
/// network path outside `dir` is left to the engine.
pub(super) fn read_regular(path: &Path, dir: &Path) -> Option<Vec<u8>> {
    if is_network_path(&path.to_string_lossy()) && !path.starts_with(dir) {
        return None;
    }
    let file = crate::services::home_io::open_regular(&fs::canonicalize(path).ok()?)?;
    fs_confine::read_opened(file, MAX_SOURCE_BYTES).ok()
}

pub(super) fn read_regular_text(path: &Path, dir: &Path) -> Option<String> {
    String::from_utf8(read_regular(path, dir)?).ok()
}

/// The next `needle` at or after a rising position, found once: a source of
/// openers with no closer costs one pass, not one per opener.
pub(super) struct NextByte<'a> {
    bytes: &'a [u8],
    needle: u8,
    last: Option<(usize, Option<usize>)>,
}

impl<'a> NextByte<'a> {
    pub(super) fn new(text: &'a str, needle: u8) -> Self {
        Self { bytes: text.as_bytes(), needle, last: None }
    }

    pub(super) fn at(&mut self, from: usize) -> Option<usize> {
        if let Some((searched, found)) = self.last {
            if from >= searched && found.is_none_or(|f| from <= f) {
                return found;
            }
        }
        let found = self.bytes.get(from..).and_then(|rest| rest.iter().position(|b| *b == self.needle)).map(|i| from + i);
        self.last = Some((from, found));
        found
    }
}

/// Recursively collect every `.tex` file reachable from `root` via include
/// commands, as canonicalized absolute paths (excluding `root` itself). Bounded
/// by a visited set, a depth cap, and caps on the files looked up and read.
pub(super) fn scan_tex_includes(root: &Path) -> Vec<PathBuf> {
    struct Walk {
        roots: SourceRoots,
        seen: std::collections::HashSet<PathBuf>,
        out: Vec<PathBuf>,
        lookups: usize,
        bytes: u64,
    }
    fn walk(w: &mut Walk, file: &Path, depth: usize) {
        if depth > 32 || w.bytes >= MAX_INCLUDE_BYTES {
            return;
        }
        let Some(text) = w.roots.read_text(file) else {
            return;
        };
        w.bytes += text.len() as u64;
        let includes = parse_includes(&text);
        drop(text);
        let dir = file.parent().unwrap_or_else(|| Path::new("."));
        for rel in includes {
            if w.lookups >= MAX_INCLUDE_LOOKUPS {
                return;
            }
            w.lookups += 1;
            // `join` keeps an absolute `rel` as it is.
            let Some(abs) = w.roots.locate(&dir.join(rel)) else { continue };
            if w.seen.insert(abs.clone()) {
                w.out.push(abs.clone());
                walk(w, &abs, depth + 1);
            }
        }
    }
    let mut w = Walk { roots: SourceRoots::for_source(root), seen: Default::default(), out: Vec::new(), lookups: 0, bytes: 0 };
    let root = w.roots.locate(root).or_else(|| canonical(root).ok()).unwrap_or_else(|| root.to_path_buf());
    w.seen.insert(root.clone());
    walk(&mut w, &root, 0);
    w.out
}

/// The `% !TEX root = …` magic comment from the head of `source`, joined to
/// `dir` but not looked at: [`SourceRoots::locate`] does that. Matches the
/// de-facto editor convention (TeXShop/TeXstudio/…).
pub(super) fn magic_root(source: &str, dir: &Path) -> Option<PathBuf> {
    for raw in source.lines().take(20) {
        let l = raw.trim_start();
        if !l.starts_with('%') {
            continue;
        }
        let body = l.trim_start_matches('%').trim();
        // Case-insensitive "!TEX root =" / "!TEX root:".
        let lower = body.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("!tex root") {
            let rest = rest.trim_start();
            let rest = rest.strip_prefix('=').or_else(|| rest.strip_prefix(':'))?;
            // Map back to the original-cased slice for the path value.
            let val = &body[body.len() - rest.len()..];
            let val = val.trim();
            if val.is_empty() {
                return None;
            }
            return Some(dir.join(val));
        }
    }
    None
}

#[cfg(test)]
mod tests;
