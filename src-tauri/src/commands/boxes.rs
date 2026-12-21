//! Project boxes — meta-project grouping (TODO Group A: #13 + #41).
//!
//! Boxes live in their own sibling file `~/.local/share/tabtivity/boxes.json` so the
//! existing `projects.json` stays byte-compatible for Python rollback. A box owns
//! the authoritative ordered `member_ids` — membership is N:M (a project may sit
//! in several boxes at once) and lives NOWHERE else; the old per-project `box_id`
//! back-reference is retired (the frontend strips stale persisted keys on load).
//! This module never writes `projects.json`.
//!
//! A box folder also carries one **link per member** (a symlink on Unix, a
//! directory junction on Windows) beside the generated agent docs, so agent CLIs
//! launched in the box folder can traverse straight into each member's tree. Tabtivity's own file confinement
//! deliberately does NOT follow these links — the multi-root Files view (and the
//! explicit allowed-roots set in `compute_box_allowed_roots`) is Tabtivity's file
//! surface; the links exist purely for the agents' benefit. Ownership of the
//! links is recorded in `<folder>/.tabtivity-box-links.json` so regeneration only
//! ever removes links Tabtivity itself created (see `write_box_member_links`).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::commands::projects::{sanitize_name, uuid_v4};
use crate::paths;
use crate::schema::boxes::{BoxesList, ProjectBox};
use crate::storage;
use crate::tauri_host::Ctx;

/// Agent md files written into a box folder, paired with the member md file a
/// box file should link to (CLAUDE.md → members' CLAUDE.md, etc.).
pub(crate) const BOX_AGENT_DOCS: &[&str] = &["CLAUDE.md", "GEMINI.md", "AGENTS.md"];

/// Markers delimiting the Tabtivity-managed link block inside a box agent doc. Only
/// the text between (and including) these lines is rewritten on regeneration, so
/// anything a user adds outside the block survives.
const BOX_LINKS_START: &str = crate::brand::BOX_LINKS_START;
const BOX_LINKS_END: &str = crate::brand::BOX_LINKS_END;

// The store and the box scope live in `services::box_store` (S5);
// re-exported for the commands, their tests and other callers.
pub(crate) use crate::services::box_store::*;

/// Build the Tabtivity-managed link block for one box agent doc. Pure (no IO) so it
/// is unit-testable. `agent_file` is the filename of THIS doc (e.g. "CLAUDE.md");
/// each member is linked to its same-named md file plus its root path.
#[cfg(test)]
fn box_links_block(agent_file: &str, box_name: &str, members: &[(String, PathBuf)]) -> String {
    box_links_block_for(agent_file, box_name, members, &[])
}

/// [`box_links_block`] with the members a box tab cannot enter (`unreachable`:
/// kept only on their host, or set to Local models only): named so an agent
/// knows the box has them, with no path and no link.
fn box_links_block_for(
    agent_file: &str,
    box_name: &str,
    members: &[(String, PathBuf)],
    unreachable: &[String],
) -> String {
    let box_name = &doc_name(box_name);
    let mut out = String::new();
    out.push_str(BOX_LINKS_START);
    out.push('\n');
    out.push_str(concat!("<!-- Managed by ", crate::app_name!(), " — do not edit between these markers. -->\n\n"));
    out.push_str(&format!(
        "## Box \"{box_name}\" — member projects\n\nThis folder is a {app} project box grouping the projects below. Each entry \
links to the project root and its `{agent_file}`:\n\n", app = crate::brand::DISPLAY
    ));
    if members.is_empty() {
        out.push_str(if unreachable.is_empty() {
            "_No member projects yet._\n"
        } else {
            "_No member project is reachable from this folder._\n"
        });
    } else {
        for (name, dir) in members {
            let name = doc_name(name);
            let root = doc_text(&dir.to_string_lossy());
            // Build the doc link with a literal `/` rather than `Path::join`, so the
            // generated markdown is identical on every host OS (on Windows `join`
            // would splice in a `\`, producing a malformed link URL).
            let doc = format!("{}/{agent_file}", root.trim_end_matches(['/', '\\']));
            out.push_str(&format!(
                "- **{name}** — root: `{root}` · [`{agent_file}`]({doc})\n"
            ));
        }
        out.push_str(
            "\nEach member's root is also symlinked beside this file (`./<member>/`, Unix), \
so it is reachable by relative path from this folder.\n",
        );
    }
    if !unreachable.is_empty() {
        out.push_str(
            "\nAlso in this box, but not reachable from this folder (kept only on its host, or set to local models only):\n\n",
        );
        for name in unreachable {
            out.push_str(&format!("- **{}**\n", doc_name(name)));
        }
    }
    out.push('\n');
    out.push_str(BOX_LINKS_END);
    out.push('\n');
    out
}

/// The longest project or box name a generated doc spells out, in characters.
const MAX_DOC_NAME_CHARS: usize = 120;

/// `text` as it may stand in a generated agent doc. These docs are loaded as
/// instructions by every agent started in the box folder, and a project's name
/// (an imported bundle names its own) and path go into them: so no control
/// character (a newline would start a line of the name's own), no backtick
/// (the path sits in a code span) and no HTML comment delimiter (the managed
/// block is found by its comment markers; a name carrying the end marker made
/// every refresh splice at the wrong place and the doc grow without bound).
fn doc_text(text: &str) -> String {
    let flat: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    flat.replace("<!--", "<!- -").replace("-->", "- ->").replace('`', "'")
}

/// A name as one short line of a generated agent doc ([`doc_text`], runs of
/// white space folded, at most [`MAX_DOC_NAME_CHARS`]).
fn doc_name(name: &str) -> String {
    let line = doc_text(name).split_whitespace().collect::<Vec<_>>().join(" ");
    line.chars().take(MAX_DOC_NAME_CHARS).collect()
}

// ── Member symlink farm (Phase 4) ───────────────────────────────────────────

/// Ownership manifest for the member symlinks in a box folder: link name →
/// the target the link was created for. Only names recorded here (and still
/// symlinks on disk) are ever removed on regeneration — a user file or folder
/// that happens to share a member's name is never touched (the member's link
/// gets a `-1`/`-2` suffixed name instead).
pub(crate) const BOX_LINKS_MANIFEST: &str = crate::brand::BOX_LINKS_MANIFEST;

type BoxLinksManifest = std::collections::BTreeMap<String, String>;

/// Pure planner: pick a link name per member — `sanitize_name` of the member
/// name, suffixed `-1`/`-2`… past a collision with `taken` (names in the folder
/// that are not ours to use) or with an earlier member in the same plan.
/// Cross-platform (no IO), so it is unit-tested everywhere even though the
/// writer below is Unix-only.
fn plan_member_links(
    members: &[(String, PathBuf)],
    taken: &HashSet<String>,
) -> Vec<(String, PathBuf)> {
    let mut used: HashSet<String> = taken.iter().map(|name| fold_link_name(name)).collect();
    let mut out = Vec::new();
    for (name, dir) in members {
        let base = {
            let s = sanitize_name(name);
            if s.is_empty() {
                "project".to_string()
            } else {
                s
            }
        };
        let mut candidate = base.clone();
        let mut counter = 0u32;
        while used.contains(&fold_link_name(&candidate)) {
            counter += 1;
            candidate = format!("{base}-{counter}");
        }
        used.insert(fold_link_name(&candidate));
        out.push((candidate, dir.clone()));
    }
    out
}

/// A name as the box folder's file system tells names apart: Windows and
/// macOS volumes fold case by default, so there `Paper` and `paper` are one
/// entry and a member must not be planned onto a name the user's own entry
/// already answers to.
fn fold_link_name(name: &str) -> String {
    if cfg!(any(windows, target_os = "macos")) {
        name.to_lowercase()
    } else {
        name.to_string()
    }
}

/// Whether `name` is a manifest key this module could have written: one plain
/// file name inside the box folder. The manifest sits in a folder every
/// member's fenced agent can write, and the refresh runs unfenced: a key like
/// `../../.local/bin/tool` or an absolute path, joined onto the folder, named
/// a link anywhere on disk for the removal pass to delete.
fn is_link_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    matches!((parts.next(), parts.next()), (Some(std::path::Component::Normal(only)), None) if only == std::ffi::OsStr::new(name))
        && !name.contains(['/', '\\'])
}

/// Create/refresh the per-member links in `folder`. The rules:
///
/// - The manifest is read as untrusted: only keys that are plain names inside
///   the folder count ([`is_link_name`]), and it records only links that were
///   really made, so a name whose link failed is never claimed as owned.
/// - Only manifest-owned entries that are STILL links are ever removed, and
///   only when their member vanished or its target changed — a non-link at
///   an owned name (the user replaced it) is left alone forever.
/// - A user path shadowing a member's natural name costs the member a suffixed
///   link name, never the user their file.
/// - A dangling target is still linked: a member whose folder does not exist
///   yet (or is temporarily unmounted) keeps its place.
///
/// The link is a symlink on Unix and a **directory junction** on Windows (see
/// [`make_member_link`]): a symlink there needs a privilege ordinary accounts
/// do not hold, a junction does not, and both read back through the same
/// `symlink_metadata` / `read_link` calls this planner relies on.
fn write_box_member_links(folder: &Path, members: &[(String, PathBuf)]) -> std::io::Result<()> {
    // The manifest an older build wrote under the app's old name is taken
    // over (renamed); `folder.join(BOX_LINKS_MANIFEST)` while it is unchanged.
    let manifest_path = crate::services::brand_migration::adopt_named_file(
        &crate::brand::PAIR,
        crate::brand::Name::BOX_LINKS_MANIFEST,
        folder,
        "box-links-manifest",
    );
    // A manifest that is there but unreadable (a bad edit, a FIFO, a link) is
    // an error, never "no owned links": that read would orphan every owned link
    // (each then counts as foreign) and the rewrite below would drop them all.
    let stored: Option<BoxLinksManifest> =
        crate::storage::read_tree_json(&manifest_path).map_err(std::io::Error::other)?;
    let mut manifest = stored.clone().unwrap_or_default();
    manifest.retain(|name, _| is_link_name(name));

    // Names in the folder that are NOT ours to (re)use: every entry that is not
    // a manifest-owned symlink. The planner routes members around them.
    let mut taken: HashSet<String> = HashSet::new();
    if let Ok(entries) = fs::read_dir(folder) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let owned_symlink = manifest.contains_key(&name)
                && entry
                    .path()
                    .symlink_metadata()
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false);
            if !owned_symlink {
                taken.insert(name);
            }
        }
    }

    let plan = plan_member_links(members, &taken);
    let desired: BoxLinksManifest = plan
        .iter()
        .map(|(name, dir)| (name.clone(), dir.to_string_lossy().to_string()))
        .collect();

    // Removal pass: an owned link whose (name, target) pair is no longer in the
    // plan goes — but only while it is still a symlink.
    for name in manifest.keys() {
        if desired.get(name) == manifest.get(name) {
            continue;
        }
        let path = folder.join(name);
        let is_symlink = path
            .symlink_metadata()
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        if is_symlink {
            let _ = remove_member_link(&path);
        }
    }

    // Create pass: make each planned link, replacing an owned link whose
    // target moved (already removed above). An existing link already
    // pointing at the right target is left as-is.
    let mut made: HashSet<&String> = HashSet::new();
    for (name, dir) in &plan {
        let path = folder.join(name);
        match path.symlink_metadata() {
            Ok(meta) if meta.file_type().is_symlink() => {
                if link_points_at(&path, dir) {
                    made.insert(name);
                    continue;
                }
                // An owned link to the old target was removed above. A link
                // still standing here that the manifest does not own is
                // somebody else's and stays (the planner routes around the
                // names it can see, but a name can still resolve to an entry
                // the listing spelled differently).
                if !manifest.contains_key(name) {
                    continue;
                }
                let _ = remove_member_link(&path);
            }
            Ok(_) => continue, // never replace a non-link user path
            Err(_) => {}
        }
        if make_member_link(dir, &path).is_ok() {
            made.insert(name);
        }
    }

    // Only links that stand are recorded: a name whose link could not be made
    // is not owned, or a link the user later puts there would be removed as
    // ours. An unchanged manifest is not rewritten (every box open runs this).
    let recorded: BoxLinksManifest = desired.into_iter().filter(|(name, _)| made.contains(name)).collect();
    if stored.as_ref() != Some(&recorded) {
        crate::storage::write_json(&manifest_path, &recorded)
            .map_err(|e| std::io::Error::other(e.to_string()))?;
    }
    Ok(())
}

/// Whether the link at `link` already resolves to `target`. Windows reads a
/// junction's substitute name back with the kernel's `\\?\` prefix, which the
/// planner never wrote, so the comparison strips it on both sides.
fn link_points_at(link: &Path, target: &Path) -> bool {
    fn plain(p: &Path) -> String {
        let s = p.to_string_lossy();
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
    }
    fs::read_link(link)
        .map(|got| plain(&got) == plain(target))
        .unwrap_or(false)
}

/// Unix: a plain symlink.
#[cfg(unix)]
fn make_member_link(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(unix)]
fn remove_member_link(link: &Path) -> std::io::Result<()> {
    fs::remove_file(link)
}

/// Windows: a **directory junction** (`services::win_links`), not a symlink —
/// a symlink needs a privilege an ordinary account does not hold. Agent CLIs
/// launched in the box folder traverse it like any directory. The target is
/// passed absolute and a missing one is accepted (a dangling junction,
/// mirroring the Unix rule).
#[cfg(windows)]
fn make_member_link(target: &Path, link: &Path) -> std::io::Result<()> {
    crate::services::win_links::make_junction(target, link)
}

/// Windows: a junction is removed as an (empty) directory — that unlinks the
/// reparse point and never touches the member folder it pointed at. A file
/// symlink (the user made one by hand) removes as a file.
#[cfg(windows)]
fn remove_member_link(link: &Path) -> std::io::Result<()> {
    fs::remove_dir(link).or_else(|_| fs::remove_file(link))
}

/// Splice a freshly-built link block into existing file content, replacing any
/// previous managed block (between the markers) and leaving the rest untouched.
/// When no file exists, `existing` is empty and a titled doc is created.
fn merge_box_doc(agent_file: &str, existing: &str, block: &str) -> String {
    merge_box_doc_for(&crate::brand::PAIR, agent_file, existing, block)
}

/// [`merge_box_doc`] for a brand pair. A block an older build wrote sits
/// between markers that carry the app's old name: it is found there (counted
/// as a legacy hit) and replaced in place by `block`, which carries the
/// current markers — never left beside a second block.
fn merge_box_doc_for(pair: &crate::brand::Pair, agent_file: &str, existing: &str, block: &str) -> String {
    if let Some((start, end)) = managed_block_span(pair, existing) {
        // Drop a trailing newline right after the old end marker so we don't
        // accumulate blank lines on each regeneration.
        let tail = existing[end..]
            .strip_prefix('\n')
            .unwrap_or(&existing[end..]);
        return format!("{}{}\n{}", &existing[..start], block.trim_end(), tail);
    }
    if existing.trim().is_empty() {
        let title = agent_file.strip_suffix(".md").unwrap_or(agent_file);
        return format!("# {title} — {app} box context\n\n{block}", app = crate::brand::DISPLAY);
    }
    // Existing content without a managed block: append the block at the end.
    format!("{}\n\n{block}", existing.trim_end())
}

/// Where the managed link block sits in `existing`: byte range from its start
/// marker to just past its end marker. A block an older build wrote sits
/// between markers that carry the app's old name: it is found there (counted
/// as a legacy hit) just as the current one is.
fn managed_block_span(pair: &crate::brand::Pair, existing: &str) -> Option<(usize, usize)> {
    use crate::brand::Name;
    let current = (pair.cur(Name::BOX_LINKS_START), pair.cur(Name::BOX_LINKS_END));
    let old = pair.legacy(Name::BOX_LINKS_START).zip(pair.legacy(Name::BOX_LINKS_END));
    // The end marker is the first one AFTER the start: a stray earlier one (in
    // the user's own text) must not hide the block, which then got a second
    // block appended beside it on every refresh.
    let found = |(start_marker, end_marker): &(String, String)| {
        let start = existing.find(start_marker.as_str())?;
        let end = start + existing[start..].find(end_marker.as_str())?;
        Some((start, end + end_marker.len()))
    };
    found(&current).or_else(|| {
        let span = found(old.as_ref()?)?;
        crate::brand::legacy_hit("box-links-marker");
        Some(span)
    })
}

/// The user's own text in a box agent doc: `text` without the managed link
/// block (current or legacy markers) and without the bare title this module
/// writes above it into a doc it creates. `None` when nothing of the user's is
/// left, so a doc Tabtivity wrote alone is never carried. Text with neither a
/// block nor a title comes back unchanged. What a box export carries of a doc;
/// import merges a fresh block back in ([`merge_box_doc`]).
pub(crate) fn strip_box_doc_block(text: &str) -> Option<String> {
    strip_box_doc_block_for(&crate::brand::PAIR, text)
}

fn strip_box_doc_block_for(pair: &crate::brand::Pair, text: &str) -> Option<String> {
    let span = managed_block_span(pair, text);
    let (before, after) = match span {
        Some((start, end)) => (&text[..start], text[end..].strip_prefix('\n').unwrap_or(&text[end..])),
        None => (text, ""),
    };
    let before = strip_box_doc_title(before);
    let mut out = before.trim_end().to_string();
    let after = after.trim();
    if !after.is_empty() {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(after);
    }
    if out.is_empty() {
        return None;
    }
    // Nothing was taken out: the doc is the user's, byte for byte.
    if span.is_none() && before.len() == text.len() {
        return Some(text.to_string());
    }
    out.push('\n');
    Some(out)
}

/// `text` without its first line when that is the title [`merge_box_doc_for`]
/// gives a doc it creates: `# <CLAUDE|GEMINI|AGENTS> — <app> box context`.
fn strip_box_doc_title(text: &str) -> &str {
    let trimmed = text.trim_start();
    let (first, rest) = trimmed.split_once('\n').unwrap_or((trimmed, ""));
    let is_title = first
        .trim_end()
        .strip_prefix("# ")
        .and_then(|line| {
            let stem = BOX_AGENT_DOCS.iter().find_map(|doc| {
                let stem = doc.strip_suffix(".md")?;
                line.strip_prefix(stem)
            })?;
            stem.strip_prefix(" \u{2014} ")?.strip_suffix(" box context")
        })
        .is_some_and(|app| !app.is_empty() && !app.contains('\n'));
    if is_title {
        rest
    } else {
        text
    }
}

/// The names in `folder` that a box refresh made as member links: those the
/// links manifest owns and that are still links. What a box export leaves out
/// (import makes them again) while a link the user made by hand travels.
/// The manifest is read as untrusted ([`is_link_name`]); an unreadable one owns
/// nothing here.
pub(crate) fn box_link_names(folder: &Path) -> HashSet<String> {
    use crate::brand::{Name, LEGACY};
    let mut owned = HashSet::new();
    for file in [BOX_LINKS_MANIFEST.to_string(), LEGACY.name(Name::BOX_LINKS_MANIFEST)] {
        let Ok(Some(manifest)) = crate::storage::read_tree_json::<BoxLinksManifest>(&folder.join(file)) else {
            continue;
        };
        for name in manifest.into_keys().filter(|name| is_link_name(name)) {
            let is_link = folder
                .join(&name)
                .symlink_metadata()
                .is_ok_and(|meta| meta.file_type().is_symlink());
            if is_link {
                owned.insert(name);
            }
        }
    }
    owned
}

/// The manifest file names a box folder may hold (current and the old build's),
/// which a box export never carries.
pub(crate) fn box_links_manifest_names() -> [String; 2] {
    [BOX_LINKS_MANIFEST.to_string(), crate::brand::LEGACY.name(crate::brand::Name::BOX_LINKS_MANIFEST)]
}

/// The largest box agent doc the refresh reads back to merge into; a bigger one
/// is left alone rather than truncated.
pub(crate) const MAX_BOX_DOC_BYTES: u64 = 4 * 1024 * 1024;

/// Write/refresh the box agent docs (CLAUDE/GEMINI/AGENTS) in `folder`, each with
/// a managed link block pointing at the member project roots + their md files.
///
/// The box folder is writable by every member's fenced agent, so each doc is
/// read and written without following a link: a doc that is a link, not a
/// regular file, or not a readable UTF-8 file of at most
/// [`MAX_BOX_DOC_BYTES`] is skipped (and logged), never followed or replaced.
fn write_box_agent_docs(
    folder: &Path,
    box_name: &str,
    members: &[(String, PathBuf)],
    unreachable: &[String],
) -> std::io::Result<()> {
    for agent_file in BOX_AGENT_DOCS {
        let path = folder.join(agent_file);
        let existing = match fs::symlink_metadata(&path) {
            Ok(meta) if !meta.file_type().is_file() => {
                eprintln!("[boxes] {} is not a regular file; agent doc not refreshed", path.display());
                continue;
            }
            Ok(_) => match crate::services::home_io::read_record_capped(&path, MAX_BOX_DOC_BYTES) {
                Some(text) => Some(text),
                None => {
                    eprintln!("[boxes] {} is unreadable; agent doc not refreshed", path.display());
                    continue;
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        let block = box_links_block_for(agent_file, box_name, members, unreachable);
        let merged = merge_box_doc(agent_file, existing.as_deref().unwrap_or(""), &block);
        // Every box open runs this: an unchanged doc is not truncated and
        // rewritten (which also moved its mtime under anything watching it).
        if existing.as_deref() == Some(merged.as_str()) {
            continue;
        }
        crate::commands::projects::write_no_follow(&path, merged.as_bytes(), existing.is_none())?;
    }
    Ok(())
}

// ── Box CRUD (Phase 1) ──────────────────────────────────────────────────────

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn get_boxes() -> Result<BoxesList, String> {
    // Reconcile against the current project ids in-memory so a deleted project
    // never leaves a dangling member id in what the frontend sees. No surprise
    // write: the corrected list is persisted on the next mutating box action.
    let boxes = read_boxes()?;
    Ok(boxes_as_seen(boxes, known_project_ids()))
}

/// The whole-list save. Answers the list as written: a box this save changed
/// carries its new revision, which the window's store must adopt before its
/// next save or that one is refused as stale.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn save_boxes(boxes: BoxesList) -> Result<BoxesList, String> {
    save_boxes_at(&boxes_path(), &boxes)
}

/// The longest box name, in characters.
pub(crate) const MAX_BOX_NAME_CHARS: usize = 80;

/// The name a box may be given: trimmed, not empty, at most
/// [`MAX_BOX_NAME_CHARS`] characters, no control characters, and not the name of
/// any *other* box in `boxes` (compared case-insensitively; `own_id` is the box
/// being renamed, which may keep its name's spelling). Import joins boxes by
/// name and the folder is derived from it, so a name must pick out one box.
///
/// Only ever applied to a name that is being *written* and differs from the
/// stored one: a legacy empty or duplicate name on disk is read as it is and
/// never blocks an unrelated save.
pub(crate) fn clean_box_name(name: &str, boxes: &BoxesList, own_id: Option<&str>) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("a box needs a name".into());
    }
    if name.chars().count() > MAX_BOX_NAME_CHARS {
        return Err(format!("a box name is at most {MAX_BOX_NAME_CHARS} characters"));
    }
    if name.chars().any(char::is_control) {
        return Err("a box name cannot contain control characters".into());
    }
    let folded = name.to_lowercase();
    if boxes
        .iter()
        .filter(|b| Some(b.id.as_str()) != own_id)
        .any(|b| b.name.trim().to_lowercase() == folded)
    {
        return Err(format!("a box named \"{name}\" already exists"));
    }
    Ok(name.to_string())
}

/// A box colour as stored: `#rrggbb`, lower-cased; `None` for the empty string
/// (no picked colour: the one hashed from the id). Shared by the colour patch
/// and `create_box`.
fn clean_box_color(color: &str) -> Result<Option<String>, String> {
    let color = color.trim().to_ascii_lowercase();
    if color.is_empty() {
        Ok(None)
    } else if color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(Some(color))
    } else {
        Err(format!("not a box colour: {color:?} (#rrggbb)"))
    }
}

/// `ids` as box members: in order, without repeats, blanks or ids of a scope the
/// app keeps for itself (`storage::is_reserved_scope`). An id no project has
/// needs no check here: `boxes_as_seen` reconciles on read.
fn member_ids_of(ids: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for id in ids {
        if id.trim().is_empty() || storage::is_reserved_scope(&id) || out.contains(&id) {
            continue;
        }
        out.push(id);
    }
    out
}

/// A new box named `name`, holding `member_ids` and wearing `color` (`#rrggbb`)
/// when given. The name is validated ([`clean_box_name`]) against the boxes as
/// the file holds them, under the file's lock.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn create_box(name: String, member_ids: Option<Vec<String>>, color: Option<String>) -> Result<ProjectBox, String> {
    create_box_at(&boxes_path(), &name, member_ids, color.as_deref())
}

fn create_box_at(path: &Path, name: &str, member_ids: Option<Vec<String>>, color: Option<&str>) -> Result<ProjectBox, String> {
    let _lock = storage::FileLock::exclusive(path).map_err(|e| e.to_string())?;
    let current = read_boxes_at(path)?;
    let name = clean_box_name(name, &current, None)?;
    let color = match color {
        Some(c) => clean_box_color(c)?,
        None => None,
    };
    let mut boxes = current.clone();
    // Guard against time-based `uuid_v4` collisions for back-to-back creation.
    let existing: HashSet<String> = boxes.iter().map(|b| b.id.clone()).collect();
    let mut id = uuid_v4();
    while existing.contains(&id) {
        id = uuid_v4();
    }
    let position = next_box_position(&boxes);
    let mut new_box = ProjectBox {
        rev: 0,
        id,
        name,
        member_ids: member_ids_of(member_ids.unwrap_or_default()),
        position,
        folder: None,
        relations: vec![],
        app_mobile_access: false,
        app_mobile_devices: None,
        extra: Default::default(),
    };
    if let Some(color) = color {
        new_box.extra.insert("color".to_string(), Value::String(color));
    }
    let id = new_box.id.clone();
    boxes.push(new_box);
    write_boxes_stamped(path, &current, &boxes)?
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| format!("box '{id}' not found"))
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn rename_box(box_id: String, name: String) -> Result<ProjectBox, String> {
    rename_box_at(&boxes_path(), &box_id, &name)
}

fn rename_box_at(path: &Path, box_id: &str, name: &str) -> Result<ProjectBox, String> {
    // Rename updates only the box record. Once a `folder` is resolved (on first
    // open) it stays authoritative; a later rename does not move it (documented
    // limitation — "rename + move folder" is a Phase 4 nicety).
    patch_box_at(path, box_id, BoxPatch { name: Some(name.to_string()), ..Default::default() })
}

/// Dissolve a box: the record, and everything the app keeps *about* its
/// `box:<id>` scope (user decision 2026-11-16: "delete all of it", as removing
/// a project does). Kept: the box folder and what is in it (it may hold the
/// user's own files), and every member project, untouched.
///
/// The record goes FIRST, under the file's lock: once it is gone the scope can
/// no longer be entered or spawned into (`box_allowed_roots` fails closed), so
/// a cleanup failing partway leaves at worst an inert state folder — never a
/// box with half its state missing. Then the scope's live terminals end, then
/// its saved sessions and state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_box(ctx: Ctx, box_id: String) -> Result<(), String> {
    let id = box_id.clone();
    app_core::rt::try_blocking("boxes", move || unregister_box(&id)).await?;
    let scope = format!("{BOX_SCOPE_PREFIX}{box_id}");
    // Live PTYs of the scope, their child subtrees included: nothing may keep
    // running in (and writing to) the homes removed below. Best effort — the
    // box is already gone, and the window asks for the same kill itself.
    let _ = crate::commands::terminal::pty_kill_scope(Ctx(ctx.0.clone()), scope.clone()).await;
    let schedules_dropped =
        app_core::rt::try_blocking("boxes", move || Ok::<_, String>(forget_box_state(&scope))).await?;
    if schedules_dropped {
        crate::commands::agent_tasks::announce_changed(&ctx);
    }
    // What a paired phone scheduled or held in the box has lost its place too.
    crate::commands::agent_tasks::cancel_lost_phone_rules(&ctx, "after a box was dissolved");
    Ok(())
}

/// Take box `box_id` out of the boxes file. The box folder (if any) is
/// intentionally NOT deleted — it may hold user data placed there.
fn unregister_box(box_id: &str) -> Result<(), String> {
    update_boxes(|boxes| {
        let before = boxes.len();
        boxes.retain(|b| b.id != box_id);
        if boxes.len() == before {
            return Err(format!("box '{box_id}' not found"));
        }
        Ok(())
    })
    .map(|_| ())
}

/// The state-dir half of dissolving a box, for its scope id (`box:<id>`): the
/// local sessions its saved tabs minted (a box no window entered this session
/// has tabs only on disk, and their agents would run on), the saved tab layout,
/// the agents' resume records, both agent homes (with the CLI logins copied
/// into them), its checkpoints and its scheduled prompts. All under the state
/// dir, keyed by the scope; never the box folder. Best effort, each step
/// logged: the record is already gone. Answers whether schedules were dropped.
fn forget_box_state(scope: &str) -> bool {
    use crate::services::agent::{agent_home, agent_session};
    let state_dir = storage::state_dir();
    let mux = crate::services::session_mux::mux();
    if mux.holds_sessions() {
        for session in crate::services::mobile_control::discovery::saved_scope_sessions(&state_dir, scope) {
            let killed = mux.kill(&session);
            if !matches!(killed, Err(crate::services::session_mux::MuxError::Io(_))) {
                crate::services::api_proxy::on_tmux_session_gone(&session);
            }
        }
    }
    for dir in [
        storage::project_session_dir(scope),
        agent_session::project_live_sessions_dir(scope),
        agent_home::scope_home(Some(scope)),
        agent_home::local_model_home(Some(scope)),
    ] {
        if dir.exists() {
            if let Err(e) = fs::remove_dir_all(&dir) {
                eprintln!("[boxes] could not remove '{}': {e}", dir.display());
            }
        }
    }
    crate::services::checkpoints::purge_project(scope);
    match crate::services::agent_tasks::delete_scope(scope) {
        Ok(dropped) => dropped,
        Err(e) => {
            eprintln!("[boxes] schedules of {scope} not dropped: {e}");
            false
        }
    }
}

/// Add `project_id` to every box whose **name** matches one of `names`, and
/// report which names had no box. Used by the project-import path: a bundle
/// carries the box names its project belonged to, not box ids, because a box id
/// is meaningless on another installation.
///
/// Deliberately never *creates* a box: a single project's bundle carries only
/// box names, and conjuring a box (a meta-project with its own folder and agent
/// docs) because an imported file named it would let a bundle add entries to
/// the strip the user never asked for. Matching an existing name is the whole
/// contract here — the unmatched names are returned so the dialog can say so.
/// A project *set* exported from a box may create it, only with the user's
/// tick on the import dialog's box row (`box_section::import_box_from_set_blocking`).
pub(crate) fn join_boxes_by_name(
    project_id: &str,
    names: &[String],
) -> Result<(Vec<String>, Vec<String>), String> {
    if names.is_empty() {
        return Ok((vec![], vec![]));
    }
    update_boxes(|boxes| {
        let mut joined = Vec::new();
        let mut missing = Vec::new();
        for name in names {
            match boxes.iter_mut().find(|b| b.name == *name) {
                Some(target) => {
                    if !target.member_ids.iter().any(|id| id == project_id) {
                        target.member_ids.push(project_id.to_string());
                    }
                    joined.push(name.clone());
                }
                None => missing.push(name.clone()),
            }
        }
        Ok((joined, missing))
    })
    .map(|(_, answer)| answer)
}

/// The names of the boxes `project_id` is a member of, in box order — what a
/// project export records so the membership can be re-established elsewhere.
pub(crate) fn box_names_for(project_id: &str) -> Vec<String> {
    let mut boxes = read_boxes().unwrap_or_default();
    boxes.sort_by_key(|b| b.position);
    boxes
        .into_iter()
        .filter(|b| b.member_ids.iter().any(|id| id == project_id))
        .map(|b| b.name)
        .collect()
}

/// One edit of one box, applied to the box as the file holds it — the
/// patch-style sibling of the whole-document `save_boxes` (which is `off` in a
/// browser client: final review B5). Absent fields leave the box alone.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BoxPatch {
    /// The box's new name. Validated ([`clean_box_name`]) only when it differs
    /// from the stored one, so a legacy empty or duplicate name never blocks an
    /// unrelated save.
    #[serde(default)]
    pub name: Option<String>,
    /// Add these projects to the members (additive; nobody already in twice).
    /// Ids of a reserved scope are dropped.
    #[serde(default)]
    pub add_members: Option<Vec<String>>,
    /// Take these projects out of the members. Applied after every add, so an
    /// id named in both ends up out.
    #[serde(default)]
    pub remove_members: Option<Vec<String>>,
    /// Add this project to the members (additive; nothing if already in).
    #[serde(default)]
    pub add_member: Option<String>,
    /// Take this project out of the members (the box survives, even empty).
    #[serde(default)]
    pub remove_member: Option<String>,
    /// Reorder the members: the ids named here (and still members) take, in this
    /// order, the slots the named ids hold now. A member the caller did not know
    /// of (added meanwhile by another window) keeps its slot, so a reorder never
    /// drops or moves anyone it did not name. Applied after the adds and removals.
    #[serde(default)]
    pub order: Option<Vec<String>>,
    /// The picked colour, `#rrggbb`; `""` clears it (the hashed colour).
    #[serde(default)]
    pub color: Option<String>,
    /// Hide (`true`) or show the box's pill.
    #[serde(default)]
    pub hide_pill: Option<bool>,
}

/// Apply `patch` to box `box_id` under the boxes file's lock and return the
/// box as stored. A box membership is an agent scope (its members share the
/// fence's roots), so an edit that cannot be saved must fail loudly — the
/// store reverts on the error.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn patch_box(box_id: String, patch: BoxPatch) -> Result<ProjectBox, String> {
    patch_box_at(&boxes_path(), &box_id, patch)
}

fn patch_box_at(path: &Path, box_id: &str, mut patch: BoxPatch) -> Result<ProjectBox, String> {
    let _lock = storage::FileLock::exclusive(path).map_err(|e| e.to_string())?;
    let current = read_boxes_at(path)?;
    let mut next = current.clone();
    let idx = next
        .iter()
        .position(|b| b.id == box_id)
        .ok_or_else(|| format!("box '{box_id}' not found"))?;
    // The uniqueness rule needs the other boxes, so it is checked here, where
    // `next` is at hand, and not in the pure `apply_box_patch`.
    let name = match patch.name.take() {
        Some(raw) if raw != next[idx].name => Some(clean_box_name(&raw, &next, Some(box_id))?),
        _ => None,
    };
    apply_box_patch(&mut next[idx], patch)?;
    if let Some(name) = name {
        next[idx].name = name;
    }
    // One write for the name and the members: `rev` moves once.
    write_boxes_stamped(path, &current, &next)?;
    read_boxes_at(path)?
        .into_iter()
        .find(|b| b.id == box_id)
        .ok_or_else(|| format!("box '{box_id}' not found"))
}

/// [`patch_box`]'s edit on one box, but for its name (which needs the other
/// boxes: see `patch_box_at`). Pure.
fn apply_box_patch(target: &mut ProjectBox, patch: BoxPatch) -> Result<(), String> {
    let adds = member_ids_of(patch.add_member.into_iter().chain(patch.add_members.into_iter().flatten()));
    for id in adds {
        if !target.member_ids.contains(&id) {
            target.member_ids.push(id);
        }
    }
    if let Some(id) = patch.remove_member {
        target.member_ids.retain(|m| *m != id);
    }
    if let Some(ids) = patch.remove_members {
        target.member_ids.retain(|m| !ids.contains(m));
    }
    if let Some(order) = patch.order {
        reorder_members(&mut target.member_ids, &order);
    }
    if let Some(color) = patch.color {
        match clean_box_color(&color)? {
            Some(color) => {
                target.extra.insert("color".to_string(), Value::String(color));
            }
            None => {
                target.extra.remove("color");
            }
        }
    }
    match patch.hide_pill {
        // Absent from disk while shown, like the mobile switch while off.
        Some(true) => {
            target.extra.insert("hide_pill".to_string(), Value::Bool(true));
        }
        Some(false) => {
            target.extra.remove("hide_pill");
        }
        None => {}
    }
    Ok(())
}

/// Put the members named in `order` into that order, in the slots those same
/// ids hold now; every other member stays where it is. Names that are not
/// members, and repeats, are ignored.
fn reorder_members(members: &mut [String], order: &[String]) {
    let mut named: Vec<&String> = Vec::new();
    for id in order {
        if members.contains(id) && !named.contains(&id) {
            named.push(id);
        }
    }
    let slots: Vec<usize> = (0..members.len()).filter(|&i| named.contains(&&members[i])).collect();
    let picked: Vec<String> = named.into_iter().cloned().collect();
    for (slot, id) in slots.into_iter().zip(picked) {
        members[slot] = id;
    }
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_box_members(box_id: String, member_ids: Vec<String>) -> Result<ProjectBox, String> {
    // The whole list, but held to the same rules as a patch's adds: no blanks,
    // repeats or ids of a reserved scope.
    update_box(&box_id, |target| {
        target.member_ids = member_ids_of(member_ids);
        Ok(())
    })
}

/// Switch a box's Tabtivity Mobile reach (#31aa) — the box-scope twin of
/// `set_project_mobile_access`. The machine-wide preconditions are the same
/// (persistent local sessions, tmux), because a box tab reaches the phone the
/// way a project tab does: through the tmux session the tab already runs in.
/// No project type is checked here — a `box:<id>` scope's tabs always run
/// locally, and the sidecar takes only those whose cwd is the box folder or a
/// member's phone folder (`discovery::mobile_root`). Enabling also resolves the box folder: the sidecar lists
/// a box by that folder, and a box never opened on the desktop has none yet.
/// `devices` narrows it to some paired phones, as for a project; omitted,
/// every phone. Turning it off drops the list with the switch.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_box_mobile_access(
    ctx: Ctx,
    box_id: String,
    enabled: bool,
    devices: Option<Vec<String>>,
) -> Result<ProjectBox, String> {
    let devices = if enabled {
        crate::commands::projects::mobile_scope_devices(devices)?
    } else {
        None
    };
    if enabled {
        // The phone attaches to the box's local sessions (`SessionMux`).
        crate::commands::projects::mobile_access_prerequisites()?;
        ensure_box_folder(box_id.clone())?;
    }
    let written = update_box(&box_id, |target| {
        target.app_mobile_access = enabled;
        target.app_mobile_devices = devices;
        Ok(())
    })?;
    // A phone this leaves out loses what it scheduled or held here.
    crate::commands::agent_tasks::cancel_lost_phone_rules(&ctx, "after a box's Mobile access changed");
    Ok(written)
}

// ── Box folder + relations (Phase 2 groundwork) ─────────────────────────────

/// Resolve a unique on-disk folder name for `box_id` (named after `name`),
/// avoiding both folders already reserved by OTHER boxes in `boxes.json` and
/// directories that already exist on disk for an unrelated box. The chosen
/// absolute path is the return value; callers persist it into the box's `folder`.
fn resolve_box_folder(boxes: &BoxesList, box_id: &str, name: &str) -> std::path::PathBuf {
    let root = paths::boxes_root();
    // Folders already claimed by other boxes (reserved-but-maybe-not-created).
    let reserved: HashSet<String> = boxes
        .iter()
        .filter(|b| b.id != box_id)
        .filter_map(|b| b.folder.clone())
        .collect();

    let base = {
        let s = sanitize_name(name);
        if s.is_empty() {
            "box".to_string()
        } else {
            s
        }
    };

    // Try the bare name first, then suffix with a counter until the candidate is
    // neither reserved by another box nor an existing unrelated directory.
    let mut counter = 0u32;
    loop {
        let candidate_name = if counter == 0 {
            base.clone()
        } else {
            format!("{base}-{counter}")
        };
        let candidate = root.join(&candidate_name);
        let candidate_str = candidate.to_string_lossy().to_string();
        if !reserved.contains(&candidate_str) && !candidate.exists() {
            return candidate;
        }
        counter += 1;
    }
}

/// Make sure the box has its folder on disk, resolving and persisting one on
/// first open, and answer the box as the file now holds it: a first open
/// stamps a new revision, and the window's store must adopt it or its next
/// whole-list `save_boxes` is refused as stale.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn ensure_box_folder(box_id: String) -> Result<ProjectBox, String> {
    let missing = || format!("box '{box_id}' not found");
    // If the box already has a resolved folder, that path is authoritative —
    // just (idempotently) ensure the directory exists. Otherwise (first open)
    // resolve a unique folder, create it, and persist the chosen path. Resolved
    // and created under the file's lock: two first opens side by side each saw
    // no folder, the second took `name-1` beside the first's directory, and
    // the last write orphaned the other's.
    let (written, ()) = update_boxes(|boxes| {
        let target = boxes.iter().find(|b| b.id == box_id).ok_or_else(missing)?;
        match target.folder.clone() {
            Some(folder) => fs::create_dir_all(&folder).map_err(|e| e.to_string()),
            None => {
                let path = resolve_box_folder(boxes, &box_id, &target.name);
                fs::create_dir_all(&path).map_err(|e| e.to_string())?;
                let folder = path.to_string_lossy().to_string();
                if let Some(t) = boxes.iter_mut().find(|b| b.id == box_id) {
                    t.folder = Some(folder);
                }
                Ok(())
            }
        }
    })?;
    let answered = written.into_iter().find(|b| b.id == box_id).ok_or_else(missing)?;
    let name = answered.name.clone();
    let member_ids = answered.member_ids.clone();
    let folder = answered.folder.clone().unwrap_or_default();

    // Refresh the box agent docs + member symlinks (best effort — a write
    // failure here must not block opening the box).
    match member_projects(&member_ids) {
        Ok(members) => {
            let _ = write_box_agent_docs(Path::new(&folder), &name, &members.reachable, &members.unreachable);
            if let Err(e) = write_box_member_links(Path::new(&folder), &members.reachable) {
                eprintln!("[boxes] member links not refreshed: {e}");
            }
        }
        Err(e) => eprintln!("[boxes] box docs and links not refreshed: {e}"),
    }
    Ok(answered)
}

/// Give a box that has no folder yet a brand-new, empty one, for a box set's
/// folder files to be unpacked into: what [`ensure_box_folder`]'s first-open
/// branch does (resolve a unique folder, create it, persist `folder`, all under
/// the boxes file's lock), except that the folder is made with an exclusive
/// `create_dir`, so it is certainly this call's and never one that was there.
/// Answers the box as the file now holds it and the folder.
///
/// This and [`ensure_box_folder`] are the only writers of a box's `folder`
/// (`save_boxes` keeps what the file holds). A box that already has a folder is
/// refused: an import never lands files in a place a box already uses.
pub(crate) fn claim_new_box_folder(box_id: &str) -> Result<(ProjectBox, PathBuf), String> {
    let missing = || format!("box '{box_id}' not found");
    let (written, path) = update_boxes(|boxes| {
        let target = boxes.iter().find(|b| b.id == box_id).ok_or_else(missing)?;
        if target.folder.is_some() {
            return Err(format!("box '{box_id}' already has a folder"));
        }
        let path = resolve_box_folder(boxes, box_id, &target.name);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::create_dir(&path).map_err(|e| format!("create {}: {e}", path.display()))?;
        let folder = path.to_string_lossy().to_string();
        if let Some(t) = boxes.iter_mut().find(|b| b.id == box_id) {
            t.folder = Some(folder);
        }
        Ok(path)
    })?;
    let answered = written.into_iter().find(|b| b.id == box_id).ok_or_else(missing)?;
    Ok((answered, path))
}

/// Regenerate the box agent docs (CLAUDE/GEMINI/AGENTS link blocks) for a box
/// that already has a folder. No-op when the box has never been opened (no
/// `folder` yet) — we never create a folder here, only refresh existing docs.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn refresh_box_agent_docs(box_id: String) -> Result<(), String> {
    let boxes = read_boxes()?;
    let Some(b) = boxes.iter().find(|b| b.id == box_id) else {
        return Ok(());
    };
    let Some(folder) = b.folder.clone() else {
        return Ok(());
    };
    let folder = Path::new(&folder);
    if !folder.is_dir() {
        return Ok(());
    }
    let members = member_projects(&b.member_ids)?;
    // Symlinks first, best-effort (the docs-write pattern): a failed link farm
    // must not block the doc refresh, and vice versa.
    if let Err(e) = write_box_member_links(folder, &members.reachable) {
        eprintln!("[boxes] member links not refreshed: {e}");
    }
    write_box_agent_docs(folder, &b.name, &members.reachable, &members.unreachable).map_err(|e| e.to_string())
}

/// The `box:<id>` tab scopes of every box that holds `project_id`: their tabs
/// may work in the project's folder, and their agent homes file those
/// conversations under it. Empty when the boxes cannot be read.
pub(crate) fn box_scopes_with_member(project_id: &str) -> Vec<String> {
    read_boxes()
        .unwrap_or_default()
        .iter()
        .filter(|b| b.member_ids.iter().any(|m| m == project_id))
        .map(|b| format!("{BOX_SCOPE_PREFIX}{}", b.id))
        .collect()
}

/// Refresh the docs and member links of every opened box that holds
/// `project_id`, after that project's folder moved: the links name the old
/// path until the box is next opened otherwise. Best effort, each box alone.
pub(crate) fn refresh_boxes_with_member(project_id: &str) {
    let Ok(boxes) = read_boxes() else { return };
    for b in boxes.iter().filter(|b| b.folder.is_some() && b.member_ids.iter().any(|m| m == project_id)) {
        if let Err(e) = refresh_box_agent_docs(b.id.clone()) {
            eprintln!("[boxes] box '{}' not refreshed after a member moved: {e}", b.id);
        }
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests;
