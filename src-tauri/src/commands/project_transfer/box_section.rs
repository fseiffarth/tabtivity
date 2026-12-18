//! A whole box in a project set: the box section.
//!
//! A set (`set.rs`) may carry, besides its member projects, the box they were
//! exported from. The box's own state travels as **one stored inner zip**,
//! `box/box.<ext>`, read in place through a `FileWindow` like a member:
//!
//! ```text
//! box-export.json              the box manifest (`BoxManifest`)
//! folder/…                     the box folder's own files
//! agents/home/…  agents/local/…  the box scope's conversations
//! ```
//!
//! What is *not* in the folder section is whatever import rebuilds from the
//! members: the member links (and the manifest that owns them) and the
//! generated block inside the agent docs. The docs travel with the user's own
//! text only ([`strip_box_doc_block`]). Tabs travel in the manifest as the raw
//! `terminals.json`, sanitized on import only, like a project bundle's.
//!
//! This file holds the wire types, the writer, the size preview and the import
//! (`inspect_box_info`, `import_box_from_set_blocking`). The inner zip is
//! untrusted like a project bundle: it is read in place, only as the one stored
//! `box/box.<ext>` entry the set's manifest lists, and the folder, tabs and
//! conversations go through the same extractor, sanitizer and allowlist a
//! project import uses.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::set::{ExportBoxOutcome, SetBoxInfo, SetManifest};
use super::{
    agent_history_source, agent_homes, dir_options, entry_directory, entry_mirror, extract_section,
    import_agent_history, keep_stored_session, link_options, tally_agent_history, walk_agent_history,
    walk_tree, zip_file, zip_stream, Bundle, HistoryItem, Skip, SkippedEntry, TreeItem, WalkFilter,
    AGENTS_HOME, AGENTS_LOCAL, SECTION_AGENTS, SKIP_LIST_CAP,
};
use crate::commands::boxes::{
    box_folder_root, box_link_names, box_links_manifest_names, claim_new_box_folder, create_box,
    ensure_box_folder, member_projects, read_boxes, strip_box_doc_block, update_box, update_boxes,
    BOX_AGENT_DOCS, BOX_SCOPE_PREFIX, MAX_BOX_DOC_BYTES,
};
use crate::commands::projects::validate_project_id;
use crate::schema::boxes::{BoxRelation, ProjectBox};
use crate::schema::session::TerminalSession;
use crate::services::terminal_service;
use crate::storage;

/// The box manifest inside `box/box.<ext>`. Not brand-named: new, no legacy.
pub const BOX_MANIFEST: &str = "box-export.json";

/// Box section format version; import refuses a newer one.
pub const BOX_FORMAT: u32 = 1;

/// The box folder's section inside the inner zip.
pub const SECTION_FOLDER: &str = "folder";

// ── Wire types ────────────────────────────────────────────────────────────

/// `box-export.json`: everything about the box that is not a file.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxManifest {
    pub format: u32,
    pub app_version: String,
    pub exported_at: String,
    /// The exporting machine's box id (informational: import mints its own).
    pub box_id: String,
    pub name: String,
    /// The box's own colour (`#rrggbb`), when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// The exported members in box order (members left out of the export are
    /// not listed).
    #[serde(default)]
    pub members: Vec<BoxMemberRecord>,
    /// Relations whose two ends are both exported members.
    #[serde(default)]
    pub relations: Vec<BoxRelation>,
    /// The box folder at export time: the prefix import re-points the tabs'
    /// and conversations' paths from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// The box scope's `terminals.json` as it stood. Sanitized on import,
    /// never before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<Value>,
    /// The scope's agent home and local-model home at export time, the
    /// prefixes import re-points inside the conversations.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_home: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_local_home: Option<String>,
    pub contents: BoxContents,
    /// A newer build's extra keys survive a round trip.
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// One member as the box manifest records it. The paths are what import
/// re-points the box's tabs from, to wherever the member landed.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxMemberRecord {
    /// The member's id on the exporting machine: what `relations` and the
    /// set's own member records name it by.
    pub project_id: String,
    pub name: String,
    pub directory: Option<String>,
    pub mirror: Option<String>,
}

/// What the box section carries, recorded at export.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxContents {
    /// `folder/` holds the box folder's files.
    #[serde(default)]
    pub folder: bool,
    /// The manifest holds the box's tabs.
    #[serde(default)]
    pub session: bool,
    /// `agents/` holds the box's conversations.
    #[serde(default)]
    pub agent_history: bool,
    /// Files written (folder and conversation files).
    #[serde(default)]
    pub files: u64,
    #[serde(default)]
    pub bytes: u64,
    /// Entries the export could not carry.
    #[serde(default)]
    pub skipped: u64,
}

/// What the export dialog shows before anything is written.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxExportPreview {
    pub box_id: String,
    pub name: String,
    /// The box's members (ids that are registered projects), in box order.
    pub member_ids: Vec<String>,
    pub has_folder: bool,
    /// What the folder would carry with every switch on.
    pub folder_files: u64,
    pub folder_bytes: u64,
    pub tabs: usize,
    pub agent_history_files: u64,
    pub agent_history_bytes: u64,
}

/// `import_box_from_set`'s request.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBoxRequest {
    /// The set file.
    pub bundle_path: String,
    /// The members that landed, by the entry they came from.
    pub members: Vec<ImportedBoxMember>,
    #[serde(default = "super::yes")]
    pub restore_session: bool,
    #[serde(default = "super::yes")]
    pub restore_agent_history: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedBoxMember {
    /// The member's entry name in the set (`projects/…`).
    pub member: String,
    /// The id it landed under here.
    pub project_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBoxResult {
    #[serde(rename = "box")]
    pub project_box: ProjectBox,
    /// The projects joined a box of that name already here; none of the box's
    /// own state was applied.
    pub joined_existing: bool,
    pub folder: Option<String>,
    pub files: u64,
    pub tabs_restored: usize,
    pub tabs_downgraded: usize,
    pub agent_files: u64,
    /// Machine tokens the frontend words (`transfer.boxNote.*`).
    pub notes: Vec<String>,
}

// ── Export ────────────────────────────────────────────────────────────────

/// The set dialog's switches, as they apply to the box.
#[derive(Debug, Clone)]
pub struct BoxExportOptions {
    /// The box folder's files.
    pub include_files: bool,
    /// With `include_files`: a `.git` inside the folder.
    pub include_git: bool,
    /// The box's tabs.
    pub include_session: bool,
    /// With `include_files`: leave rebuildable folders (`node_modules`, …) out.
    pub skip_rebuildable: bool,
    /// The box's conversations.
    pub include_agent_history: bool,
}

/// `box:<id>`: the scope the box's tabs and agent homes are filed under.
pub fn scope_of(box_id: &str) -> String {
    format!("{BOX_SCOPE_PREFIX}{box_id}")
}

/// A written box section, waiting in the set's work dir.
#[derive(Debug)]
pub struct BoxWritten {
    /// The inner zip, to be stored into the set as `box/box.<ext>`.
    pub inner: PathBuf,
    pub name: String,
    pub files: u64,
    pub skipped_count: u64,
    pub skipped: Vec<SkippedEntry>,
}

impl BoxWritten {
    pub fn outcome(&self) -> ExportBoxOutcome {
        ExportBoxOutcome {
            name: self.name.clone(),
            files: self.files,
            skipped_count: self.skipped_count,
            skipped: self.skipped.clone(),
            error: None,
        }
    }
}

/// The outcome of a box section that could not be written.
pub fn failed_outcome(box_id: &str, error: String) -> ExportBoxOutcome {
    let name = read_boxes()
        .ok()
        .and_then(|boxes| boxes.into_iter().find(|b| b.id == box_id))
        .map(|b| b.name)
        .unwrap_or_default();
    ExportBoxOutcome {
        name,
        files: 0,
        skipped_count: 0,
        skipped: Vec::new(),
        error: Some(error),
    }
}

/// Where the box folder's walk leaves things out: what a refresh makes again
/// from the members. Read before the walk, so the preview and the writer
/// agree.
struct FolderRules {
    folder: PathBuf,
    /// Links the links manifest owns.
    link_names: HashSet<String>,
    manifests: [String; 2],
    /// The members' roots: a top-level link to one is a member link whoever
    /// made it.
    member_roots: Vec<PathBuf>,
}

impl FolderRules {
    fn new(folder: PathBuf, member_ids: &[String]) -> Self {
        let member_roots = member_projects(member_ids)
            .map(|m| m.reachable.into_iter().map(|(_, dir)| dir).collect())
            .unwrap_or_default();
        Self {
            link_names: box_link_names(&folder),
            manifests: box_links_manifest_names(),
            member_roots,
            folder,
        }
    }

    /// Whether the top-level entry `name` is one import makes again.
    fn is_generated(&self, name: &str, item: &TreeItem) -> bool {
        match item {
            TreeItem::File { .. } => self.manifests.iter().any(|m| m == name),
            TreeItem::Symlink(target) => {
                self.link_names.contains(name)
                    || self.manifests.iter().any(|m| m == name)
                    || self.points_at_member(name, target)
            }
            _ => false,
        }
    }

    fn points_at_member(&self, name: &str, target: &Path) -> bool {
        let at = if target.is_absolute() {
            target.to_path_buf()
        } else {
            self.folder.join(target)
        };
        let resolved = fs::canonicalize(self.folder.join(name)).ok();
        self.member_roots.iter().any(|root| {
            *root == at
                || resolved
                    .as_ref()
                    .is_some_and(|got| fs::canonicalize(root).is_ok_and(|want| want == *got))
        })
    }

    /// Walk the box folder, leaving out what import rebuilds.
    fn walk(
        &self,
        filter: &WalkFilter,
        exclude: &[PathBuf],
        visit: &mut impl FnMut(&str, TreeItem) -> Result<(), String>,
    ) -> Result<(), String> {
        walk_tree(&self.folder, filter, exclude, &mut |rel, _class, item| {
            if !rel.contains('/') && self.is_generated(rel, &item) {
                return Ok(());
            }
            visit(rel, item)
        })
    }
}

/// A top-level box agent doc, as it travels: the user's own text. The outer
/// `None` is a doc that could not be read; the inner `None` one that holds
/// nothing of the user's.
fn carried_doc(path: &Path) -> Option<Option<String>> {
    crate::services::home_io::read_record_capped(path, MAX_BOX_DOC_BYTES).map(|text| strip_box_doc_block(&text))
}

fn is_agent_doc(rel: &str) -> bool {
    BOX_AGENT_DOCS.contains(&rel)
}

/// `#rrggbb` only: a colour the box record holds as written.
fn clean_color(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?;
    let hex = text.strip_prefix('#')?;
    (hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| text.to_string())
}

fn find_box(box_id: &str) -> Result<ProjectBox, String> {
    read_boxes()?
        .into_iter()
        .find(|b| b.id == box_id)
        .ok_or_else(|| format!("box '{box_id}' not found"))
}

/// Write the box section of a set into `work` as a zip of its own.
///
/// `exported` are the members that made it into the set; only those (in box
/// order) are recorded, and a relation is kept only when both its ends are.
/// `exclude` keeps the set's own half-written files out of the folder walk
/// (a set saved inside the box folder). Nothing is deleted or changed in the
/// box; an error leaves no half-written zip behind.
pub fn write_box_section(
    box_id: &str,
    exported: &[String],
    opts: &BoxExportOptions,
    exclude: &[PathBuf],
    work: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<BoxWritten, String> {
    let b = find_box(box_id)?;
    let inner = work.join("box.part");
    let written = write_inner(&b, exported, opts, exclude, &inner, progress);
    if written.is_err() {
        let _ = fs::remove_file(&inner);
    }
    written
}

fn write_inner(
    b: &ProjectBox,
    exported: &[String],
    opts: &BoxExportOptions,
    exclude: &[PathBuf],
    inner: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<BoxWritten, String> {
    let scope = scope_of(&b.id);

    // The members, in box order, with the paths the tabs name them by.
    let mut members: Vec<BoxMemberRecord> = Vec::new();
    for id in b.member_ids.iter().filter(|id| exported.contains(id)) {
        if members.iter().any(|m| &m.project_id == id) {
            continue;
        }
        let Ok(entry) = crate::services::remote::project_entry(id) else {
            continue;
        };
        let remote_only = crate::services::remote::entry_is_remote_only(&entry);
        members.push(BoxMemberRecord {
            project_id: id.clone(),
            name: entry.name.clone(),
            directory: entry_directory(&entry),
            mirror: if remote_only { None } else { entry_mirror(&entry) },
        });
    }
    let kept = |id: &String| members.iter().any(|m| &m.project_id == id);
    let relations: Vec<BoxRelation> = b
        .relations
        .iter()
        .filter(|r| kept(&r.source) && kept(&r.target))
        .cloned()
        .collect();

    // Sections to write.
    let folder_rules = if opts.include_files {
        box_folder_root(b)
            .filter(|folder| folder.is_dir())
            .map(|folder| FolderRules::new(folder, &b.member_ids))
    } else {
        None
    };
    let filter = WalkFilter {
        git: opts.include_git,
        rebuildable: !opts.skip_rebuildable,
        keep: Default::default(),
    };
    let homes = agent_homes(&scope);

    // Count first, so progress has a denominator.
    let mut total: u64 = 0;
    if let Some(rules) = &folder_rules {
        rules.walk(&filter, exclude, &mut |_rel, item| {
            if matches!(item, TreeItem::File { .. }) {
                total += 1;
            }
            Ok(())
        })?;
    }
    if opts.include_agent_history {
        for (_, home) in &homes {
            walk_agent_history(home, &mut |_rel, item| {
                if matches!(item, HistoryItem::File { .. }) {
                    total += 1;
                }
                Ok(())
            })?;
        }
    }
    progress(0, total);

    let session = if opts.include_session {
        let path = storage::project_session_dir(&scope).join("terminals.json");
        storage::read_json::<Value>(&path).ok()
    } else {
        None
    };

    let mut file = fs::File::create(inner).map_err(|e| format!("create {}: {e}", inner.display()))?;
    let mut written_files: u64 = 0;
    let mut written_bytes: u64 = 0;
    let mut agent_files: u64 = 0;
    let mut skipped: Vec<SkippedEntry> = Vec::new();
    let mut skipped_count: u64 = 0;
    let mut skip = |path: &str, reason: Skip| {
        skipped_count += 1;
        if skipped.len() < SKIP_LIST_CAP {
            skipped.push(SkippedEntry { path: path.to_string(), reason });
        }
    };
    {
        let mut zip = zip::ZipWriter::new(&mut file);

        if let Some(rules) = &folder_rules {
            // Links last: a link entry written before a file entry whose path
            // runs through it would make the extractor follow it out of the
            // destination.
            let mut links: Vec<(String, PathBuf)> = Vec::new();
            rules.walk(&filter, exclude, &mut |rel, item| {
                let name = format!("{SECTION_FOLDER}/{rel}");
                match item {
                    TreeItem::Dir => zip
                        .add_directory(format!("{name}/"), dir_options())
                        .map_err(|e| format!("zip {name}: {e}"))?,
                    TreeItem::Symlink(target) => links.push((name, target)),
                    TreeItem::Skipped(reason) => skip(rel, reason),
                    TreeItem::File { mode, path, .. } if is_agent_doc(rel) => match carried_doc(&path) {
                        Some(Some(text)) => {
                            zip_file(&mut zip, &name, text.as_bytes(), mode)?;
                            written_files += 1;
                            written_bytes += text.len() as u64;
                        }
                        // Only what the app generated: import writes it again.
                        Some(None) => {}
                        None => skip(rel, Skip::Unreadable),
                    },
                    TreeItem::File { mode, path, .. } => {
                        match crate::services::home_io::open_regular(&path) {
                            Some(source) => match zip_stream(&mut zip, &name, source, mode)? {
                                Some(size) => {
                                    written_files += 1;
                                    written_bytes += size;
                                    if written_files.is_multiple_of(64) {
                                        progress(written_files, total);
                                    }
                                }
                                None => skip(rel, Skip::Unreadable),
                            },
                            None => {
                                eprintln!("project_transfer: skipping {}", path.display());
                                skip(rel, Skip::Unreadable);
                            }
                        }
                    }
                }
                Ok(())
            })?;
            for (name, target) in links {
                zip.add_symlink(&name, target.to_string_lossy().as_ref(), link_options())
                    .map_err(|e| format!("zip symlink {name}: {e}"))?;
            }
        }

        if opts.include_agent_history {
            for (key, home) in &homes {
                walk_agent_history(home, &mut |rel, item| {
                    match item {
                        HistoryItem::Skipped(reason) => skip(rel, reason),
                        HistoryItem::File { file, mode, .. } => {
                            let name = format!("{SECTION_AGENTS}/{key}/{rel}");
                            // A database goes in as a consistent, stripped
                            // snapshot, held until its bytes are written.
                            let (source, _snapshot) = match agent_history_source(&file, rel) {
                                Some((read, snap)) => (Some(read), snap),
                                None => (None, None),
                            };
                            match source.map(|read| zip_stream(&mut zip, &name, read, mode)) {
                                Some(Ok(Some(size))) => {
                                    written_files += 1;
                                    written_bytes += size;
                                    agent_files += 1;
                                    if written_files.is_multiple_of(64) {
                                        progress(written_files, total);
                                    }
                                }
                                Some(Err(e)) => return Err(e),
                                _ => skip(rel, Skip::Unreadable),
                            }
                        }
                    }
                    Ok(())
                })?;
            }
        }

        let has_agents = agent_files > 0;
        let home_path = |key: &str| {
            has_agents
                .then(|| homes.iter().find(|(k, _)| *k == key))
                .flatten()
                .map(|(_, home)| home.to_string_lossy().to_string())
        };
        let manifest = BoxManifest {
            format: BOX_FORMAT,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            exported_at: storage::iso_now(),
            box_id: b.id.clone(),
            name: b.name.clone(),
            color: clean_color(b.extra.get("color")),
            members,
            relations,
            folder: box_folder_root(b).map(|f| f.to_string_lossy().to_string()),
            contents: BoxContents {
                folder: folder_rules.is_some(),
                session: session.is_some(),
                agent_history: has_agents,
                files: written_files,
                bytes: written_bytes,
                skipped: skipped_count,
            },
            session,
            agent_home: home_path(AGENTS_HOME),
            agent_local_home: home_path(AGENTS_LOCAL),
            extra: HashMap::new(),
        };
        let bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
        zip_file(&mut zip, BOX_MANIFEST, &bytes, 0o644)?;
        zip.finish().map_err(|e| format!("finish box section: {e}"))?;
    }
    file.sync_all().map_err(|e| e.to_string())?;
    progress(written_files, total);

    Ok(BoxWritten {
        inner: inner.to_path_buf(),
        name: b.name.clone(),
        files: written_files,
        skipped_count,
        skipped,
    })
}

// ── Preview ───────────────────────────────────────────────────────────────

/// Size/shape of what a box export would carry, for the dialog. Read-only.
pub fn preview_box_export_blocking(box_id: String) -> Result<BoxExportPreview, String> {
    let b = find_box(&box_id)?;
    let scope = scope_of(&b.id);

    let known = crate::commands::boxes::known_project_ids().ok();
    let member_ids: Vec<String> = b
        .member_ids
        .iter()
        .filter(|id| known.as_ref().is_none_or(|known| known.contains(*id)))
        .cloned()
        .collect();

    let (mut folder_files, mut folder_bytes) = (0u64, 0u64);
    let folder = box_folder_root(&b).filter(|folder| folder.is_dir());
    if let Some(folder) = &folder {
        let rules = FolderRules::new(folder.clone(), &b.member_ids);
        rules.walk(&WalkFilter::all(), &[], &mut |rel, item| {
            if let TreeItem::File { size, path, .. } = item {
                // A doc carries only the user's own text, so that is what
                // is counted.
                let size = if is_agent_doc(rel) {
                    match carried_doc(&path) {
                        Some(Some(text)) => text.len() as u64,
                        Some(None) => return Ok(()),
                        None => size,
                    }
                } else {
                    size
                };
                folder_files += 1;
                folder_bytes += size;
            }
            Ok(())
        })?;
    }

    // project-tree-read: ok — a `TerminalSession` from the STATE dir, counted
    // for the dialog; nothing here touches a project tree.
    let tabs = crate::services::terminal_service::load_terminal_session(&scope).tab_layout.len();
    let (agent_history_files, agent_history_bytes) = tally_agent_history(&scope)?;

    Ok(BoxExportPreview {
        box_id: b.id,
        name: b.name,
        member_ids,
        has_folder: folder.is_some(),
        folder_files,
        folder_bytes,
        tabs,
        agent_history_files,
        agent_history_bytes,
    })
}

// ── Import ────────────────────────────────────────────────────────────────

/// The most `box-export.json` is read: the tabs are the only large part of
/// it, and a hand-made one must not fill the memory.
const MAX_BOX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;

/// The most relations a box takes from a file.
const MAX_RELATIONS: usize = 1000;

/// The longest relation label or hint kept.
const MAX_RELATION_TEXT_CHARS: usize = 200;

/// The box section of the set at `path`, opened in place: the inner zip and
/// its manifest. Refuses anything that is not exactly the stored
/// `box/box.<ext>` entry the set's manifest lists, an inner zip without a
/// manifest and a manifest of a newer format.
fn open_box(path: &str) -> Result<(Bundle, BoxManifest, SetManifest), String> {
    use std::io::Read;
    let (window, set_manifest) = super::set::box_window(path)?;
    let mut zip = zip::ZipArchive::new(window).map_err(|e| format!("read the box section of {path}: {e}"))?;
    let manifest: BoxManifest = {
        let entry = zip
            .by_name(BOX_MANIFEST)
            .map_err(|_| format!("the box section has no {BOX_MANIFEST}"))?;
        let mut text = Vec::new();
        entry
            .take(MAX_BOX_MANIFEST_BYTES + 1)
            .read_to_end(&mut text)
            .map_err(|e| format!("read {BOX_MANIFEST}: {e}"))?;
        if text.len() as u64 > MAX_BOX_MANIFEST_BYTES {
            return Err(format!("{BOX_MANIFEST} is too large"));
        }
        serde_json::from_slice(&text).map_err(|e| format!("read {BOX_MANIFEST}: {e}"))?
    };
    if manifest.format > BOX_FORMAT {
        return Err(format!(
            concat!(
                "This box was written by a newer ",
                crate::app_name!(),
                " (box format {}, this build reads {}). Update ",
                crate::app_name!(),
                " and try again."
            ),
            manifest.format, BOX_FORMAT
        ));
    }
    Ok((zip, manifest, set_manifest))
}

/// The set member entry (`projects/…`) a box member was exported as.
fn member_file_of<'a>(set: &'a SetManifest, exported_id: &str) -> Option<&'a str> {
    set.members
        .iter()
        .find(|m| m.project_id == exported_id)
        .map(|m| m.file.as_str())
}

/// The id of a box here named `name`, compared the way `clean_box_name` does.
fn box_named(boxes: &[ProjectBox], name: &str) -> Option<String> {
    let folded = name.trim().to_lowercase();
    boxes.iter().find(|b| b.name.trim().to_lowercase() == folded).map(|b| b.id.clone())
}

/// The box section of the set at `path` as the import dialog shows it. Never
/// fails: a section that cannot be read says why in `error` (the name still
/// from the set's own record), and the set's members import regardless.
pub fn inspect_box_info(path: &str, set: &SetManifest) -> SetBoxInfo {
    let record_name = set.box_entry.as_ref().map(|r| r.name.clone()).unwrap_or_default();
    let existing = |name: &str| read_boxes().ok().and_then(|boxes| box_named(&boxes, name));
    match open_box(path) {
        Ok((_zip, manifest, set)) => {
            let members = manifest
                .members
                .iter()
                .filter_map(|m| member_file_of(&set, &m.project_id).map(str::to_string))
                .collect();
            let tabs = manifest
                .session
                .as_ref()
                .and_then(|s| s.get("tabLayout"))
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            SetBoxInfo {
                existing_box_id: existing(&manifest.name),
                color: clean_color(manifest.color.as_deref().map(|c| Value::String(c.to_string())).as_ref()),
                name: manifest.name,
                members,
                contents: manifest.contents,
                tabs,
                error: None,
            }
        }
        Err(e) => SetBoxInfo {
            existing_box_id: existing(&record_name),
            name: record_name,
            color: None,
            members: Vec::new(),
            contents: BoxContents::default(),
            tabs: 0,
            error: Some(e),
        },
    }
}

/// Add `ids` (in order, those not in it yet) to the box named `name`, when a
/// box of that name is here, under the boxes file's lock. `None` when there is
/// none: the caller creates one.
fn join_named_box(name: &str, ids: &[String]) -> Result<Option<ProjectBox>, String> {
    let (written, joined) = update_boxes(|boxes| {
        let Some(id) = box_named(boxes, name) else {
            return Ok(None);
        };
        if let Some(target) = boxes.iter_mut().find(|b| b.id == id) {
            for member in ids {
                if !storage::is_reserved_scope(member) && !target.member_ids.contains(member) {
                    target.member_ids.push(member.clone());
                }
            }
        }
        Ok(Some(id))
    })?;
    Ok(joined.and_then(|id| written.into_iter().find(|b| b.id == id)))
}

/// `old -> new` for every path the box's tabs and conversations name, longest
/// `old` first (a member's folder can sit under the box's, or the reverse).
fn path_rewrites(pairs: impl IntoIterator<Item = (Option<String>, Option<String>)>) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = pairs
        .into_iter()
        .filter_map(|(old, new)| Some((old?, new?)))
        .filter(|(old, new)| !old.is_empty() && old != new)
        .collect();
    out.sort_by_key(|(old, _)| std::cmp::Reverse(old.len()));
    out.dedup_by(|a, b| a.0 == b.0);
    out
}

/// [`storage::rewrite_path_prefix`] for each of `rewrites`, but every string is
/// re-pointed at most once: a new path that is another rewrite's old one (a
/// member that lands where another used to be) is not rewritten again.
fn rewrite_paths_once(value: &mut Value, rewrites: &[(String, String)]) {
    let token = |i: usize| format!("\u{1}rewrite-{i}");
    for (i, (old, _)) in rewrites.iter().enumerate() {
        storage::rewrite_path_prefix(value, old, &token(i));
    }
    for (i, (_, new)) in rewrites.iter().enumerate() {
        storage::rewrite_path_prefix(value, &token(i), new);
    }
}

fn clip(text: Option<String>) -> Option<String> {
    text.map(|t| t.chars().take(MAX_RELATION_TEXT_CHARS).collect())
}

/// Create (or join) the box a set carries, once its members have landed.
///
/// `req.members` are the set's members that landed, with the id each landed
/// under. A box of that name already here (compared like `clean_box_name`)
/// takes the projects and nothing else: its folder, tabs and conversations stay
/// its own (`joinedExisting`). Otherwise the box is created, then its folder
/// files, tabs and conversations are restored behind the request's switches.
///
/// The record goes first. Everything after it that fails is a machine token in
/// `notes` (`folderNotRestored`, `sessionUnreadable`, `sessionNotRestored`,
/// `sessionSanitized`, `agentHistoryNotRestored`, `memberUnknown`,
/// `boxStateNotApplied`), never an error and never a deletion: the box stays
/// usable. Only a box section that cannot be read at all fails the call, before
/// anything is written.
pub fn import_box_from_set_blocking(req: ImportBoxRequest) -> Result<ImportBoxResult, String> {
    let (mut zip, manifest, set) = open_box(&req.bundle_path)?;
    let mut notes: Vec<String> = Vec::new();

    // ── The members that landed, in box order ──────────────────────────
    let registered: HashSet<String> = crate::services::remote::projects()?.iter().map(|p| p.id.clone()).collect();
    let mut requested: HashMap<&str, &str> = HashMap::new();
    for m in &req.members {
        requested.entry(m.member.as_str()).or_insert(m.project_id.as_str());
    }
    let mut unknown = false;
    // (the record the box was exported with, the id it landed under)
    let mut landed: Vec<(&BoxMemberRecord, String)> = Vec::new();
    for record in &manifest.members {
        let Some(file) = member_file_of(&set, &record.project_id) else {
            continue;
        };
        let Some(id) = requested.get(file) else {
            continue;
        };
        if validate_project_id(id).is_err() || !registered.contains(*id) {
            unknown = true;
            continue;
        }
        if !landed.iter().any(|(_, have)| have == id) {
            landed.push((record, (*id).to_string()));
        }
    }
    // A request that names a project the set's box has no use for is not an
    // error; one that names an id no project has is dropped and said.
    unknown |= req
        .members
        .iter()
        .any(|m| validate_project_id(&m.project_id).is_err() || !registered.contains(&m.project_id));
    if unknown {
        notes.push("memberUnknown".to_string());
    }
    let landed_ids: Vec<String> = landed.iter().map(|(_, id)| id.clone()).collect();

    // ── A box of that name is here: the projects join it, nothing more ──
    let joined = |project_box: ProjectBox, mut notes: Vec<String>| {
        notes.push("boxStateNotApplied".to_string());
        ImportBoxResult {
            project_box,
            joined_existing: true,
            folder: None,
            files: 0,
            tabs_restored: 0,
            tabs_downgraded: 0,
            agent_files: 0,
            notes,
        }
    };
    if let Some(existing) = join_named_box(&manifest.name, &landed_ids)? {
        return Ok(joined(existing, notes));
    }

    // ── The record ─────────────────────────────────────────────────────
    let color = clean_color(manifest.color.as_deref().map(|c| Value::String(c.to_string())).as_ref());
    let mut project_box = match create_box(manifest.name.clone(), Some(landed_ids.clone()), color) {
        Ok(created) => created,
        // Another window made a box of that name since the check above.
        Err(e) => match join_named_box(&manifest.name, &landed_ids) {
            Ok(Some(existing)) => return Ok(joined(existing, notes)),
            _ => return Err(e),
        },
    };
    let box_id = project_box.id.clone();
    let scope = scope_of(&box_id);

    // Relations between the members that landed, on their new ids.
    let landed_of = |exported: &str| landed.iter().find(|(r, _)| r.project_id == exported).map(|(_, id)| id.clone());
    let mut relations: Vec<BoxRelation> = Vec::new();
    for r in &manifest.relations {
        let (Some(source), Some(target)) = (landed_of(&r.source), landed_of(&r.target)) else {
            continue;
        };
        let relation = BoxRelation { source, target, kind: clip(r.kind.clone()), hint: clip(r.hint.clone()), extra: HashMap::new() };
        if !relations.contains(&relation) && relations.len() < MAX_RELATIONS {
            relations.push(relation);
        }
    }
    if !relations.is_empty() {
        match update_box(&box_id, |target| {
            target.relations = relations;
            Ok(())
        }) {
            Ok(updated) => project_box = updated,
            Err(e) => eprintln!("project_transfer: box relations not restored: {e}"),
        }
    }

    // ── The folder ─────────────────────────────────────────────────────
    // Tabs and conversations name the old folder, so a box that carries them
    // gets a folder to point them at even when its files stayed behind.
    let wants_session = req.restore_session && manifest.session.is_some();
    let wants_agents = req.restore_agent_history && manifest.contents.agent_history;
    let mut folder: Option<PathBuf> = None;
    let mut files: u64 = 0;
    if manifest.contents.folder || (manifest.folder.is_some() && (wants_session || wants_agents)) {
        match claim_new_box_folder(&box_id) {
            Ok((claimed, path)) => {
                project_box = claimed;
                folder = Some(path);
            }
            Err(e) => {
                eprintln!("project_transfer: box folder not claimed: {e}");
                notes.push("folderNotRestored".to_string());
            }
        }
    }
    if let (Some(path), true) = (&folder, manifest.contents.folder) {
        // The folder was made by this very call, so it is empty and nobody's
        // link; that is checked again here before a byte is unpacked, because
        // `extract_section` would write into whatever is there.
        let unpacked = fresh_box_folder(path)
            .and_then(|()| extract_section(&mut zip, SECTION_FOLDER, path, None));
        match unpacked {
            Ok(n) => files = n,
            Err(e) => {
                eprintln!("project_transfer: box folder files: {e}");
                notes.push("folderNotRestored".to_string());
            }
        }
        // What the app generates is never taken from a file: the links manifest
        // decides which links a refresh may remove.
        for name in box_links_manifest_names() {
            let at = path.join(&name);
            if fs::symlink_metadata(&at).is_ok() {
                let _ = fs::remove_file(&at);
            }
        }
    }
    if folder.is_some() {
        // The generated block into the imported docs, and the member links.
        match ensure_box_folder(box_id.clone()) {
            Ok(ensured) => project_box = ensured,
            Err(e) => {
                eprintln!("project_transfer: box folder not refreshed: {e}");
                notes.push("folderNotRestored".to_string());
            }
        }
    }
    notes.dedup();

    // ── Where the paths went ───────────────────────────────────────────
    let entries = crate::services::remote::projects().unwrap_or_default();
    let member_paths = landed.iter().flat_map(|(record, id)| {
        let entry = entries.iter().find(|p| &p.id == id);
        [
            (record.directory.clone(), entry.and_then(entry_directory)),
            (record.mirror.clone(), entry.and_then(entry_mirror)),
        ]
    });
    let folder_text = folder.as_ref().map(|f| f.to_string_lossy().to_string());
    let path_pairs: Vec<(Option<String>, Option<String>)> =
        std::iter::once((manifest.folder.clone(), folder_text.clone())).chain(member_paths).collect();

    // ── Tabs ───────────────────────────────────────────────────────────
    let mut tabs_restored = 0usize;
    let mut tabs_downgraded = 0usize;
    if let (true, Some(value)) = (req.restore_session, manifest.session.clone()) {
        let mut value = value;
        rewrite_paths_once(&mut value, &path_rewrites(path_pairs.clone()));
        match serde_json::from_value::<TerminalSession>(value) {
            Ok(session) => {
                // project-tree-read: ok — `TerminalSession`s, not project.json
                // fields: the file's layout before sanitizing and what
                // `adopt_untrusted_session` stored, compared only to count the
                // tabs the sanitizer downgraded.
                let before: Vec<String> = session.tab_layout.iter().map(|t| t.cmd.clone()).collect();
                let stored = keep_stored_session(&scope)
                    .and_then(|()| terminal_service::adopt_untrusted_session(&scope, session));
                match stored {
                    Ok(stored) => {
                        // project-tree-read: ok — the stored (sanitized) state-dir session.
                        tabs_restored = stored.tab_layout.len();
                        tabs_downgraded = stored
                            // project-tree-read: ok — same sanitized session.
                            .tab_layout
                            .iter()
                            .zip(&before)
                            .filter(|(tab, was)| tab.cmd.is_empty() && !was.is_empty())
                            .count();
                    }
                    Err(e) => {
                        eprintln!("project_transfer: box tabs not restored: {e}");
                        notes.push("sessionNotRestored".to_string());
                    }
                }
            }
            Err(e) => {
                eprintln!("project_transfer: unreadable session in a box section: {e}");
                notes.push("sessionUnreadable".to_string());
            }
        }
    }
    if tabs_downgraded > 0 {
        notes.push("sessionSanitized".to_string());
    }

    // ── Conversations ──────────────────────────────────────────────────
    let mut agent_files: u64 = 0;
    if wants_agents {
        let homes = agent_homes(&scope);
        let home_of = |key: &str| {
            homes
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, home)| home.to_string_lossy().to_string())
        };
        let rewrites = path_rewrites(path_pairs.into_iter().chain([
            (manifest.agent_home.clone(), home_of(AGENTS_HOME)),
            (manifest.agent_local_home.clone(), home_of(AGENTS_LOCAL)),
        ]));
        match import_agent_history(&mut zip, &scope, &rewrites) {
            Ok(n) => agent_files = n,
            Err(e) => {
                eprintln!("project_transfer: box conversations: {e}");
                notes.push("agentHistoryNotRestored".to_string());
            }
        }
    }

    Ok(ImportBoxResult {
        project_box,
        joined_existing: false,
        folder: folder_text,
        files,
        tabs_restored,
        tabs_downgraded,
        agent_files,
        notes,
    })
}

/// `path` is a real, empty folder: what a box folder just claimed must still
/// be when its files are unpacked (the claim made it a moment ago).
fn fresh_box_folder(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if !meta.is_dir() {
        return Err(format!("{} is not a folder", path.display()));
    }
    let mut entries = fs::read_dir(path).map_err(|e| format!("{}: {e}", path.display()))?;
    match entries.next() {
        None => Ok(()),
        Some(_) => Err(format!("{} is not empty; nothing was unpacked into it", path.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_box_scope_is_the_prefixed_id() {
        assert_eq!(scope_of("abc"), "box:abc");
    }

    #[test]
    fn only_a_plain_hex_colour_is_carried() {
        let v = |s: &str| Value::String(s.to_string());
        assert_eq!(clean_color(Some(&v("#a1b2c3"))).as_deref(), Some("#a1b2c3"));
        assert_eq!(clean_color(Some(&v("red"))), None);
        assert_eq!(clean_color(Some(&v("#abc"))), None);
        assert_eq!(clean_color(Some(&v("#gggggg"))), None);
        assert_eq!(clean_color(Some(&Value::Null)), None);
        assert_eq!(clean_color(None), None);
    }

    #[test]
    fn a_box_manifest_keeps_a_newer_builds_keys_and_defaults_what_is_missing() {
        let text = r#"{"format":1,"appVersion":"9","exportedAt":"x","boxId":"b","name":"N",
            "contents":{"files":3},"future":{"a":1}}"#;
        let m: BoxManifest = serde_json::from_str(text).unwrap();
        assert!(m.members.is_empty() && m.session.is_none());
        assert_eq!(m.contents.files, 3);
        assert!(!m.contents.folder);
        assert!(m.extra.contains_key("future"));
        let back = serde_json::to_value(&m).unwrap();
        assert_eq!(back["future"]["a"], 1);
    }

    #[test]
    fn an_import_request_defaults_both_restores_on() {
        let req: ImportBoxRequest =
            serde_json::from_str(r#"{"bundlePath":"/x","members":[{"member":"projects/a","projectId":"p"}]}"#).unwrap();
        assert!(req.restore_session && req.restore_agent_history);
        assert_eq!(req.members[0].project_id, "p");
    }

    // ── Import: what needs no state dir ────────────────────────────────

    fn pair(old: &str, new: &str) -> (Option<String>, Option<String>) {
        (Some(old.to_string()), Some(new.to_string()))
    }

    #[test]
    fn path_rewrites_drop_blanks_and_no_ops_and_put_the_longest_first() {
        let rewrites = path_rewrites([
            pair("/a", "/x"),
            pair("/a/b", "/y"),
            pair("/same", "/same"),
            pair("", "/z"),
            (Some("/gone".into()), None),
            pair("/a", "/dup"),
        ]);
        assert_eq!(
            rewrites,
            [("/a/b".to_string(), "/y".to_string()), ("/a".to_string(), "/x".to_string())]
        );
    }

    #[test]
    fn a_path_is_repointed_once_even_when_its_new_place_is_anothers_old_one() {
        // Member one moves from /old/a to /old/b, member two from /old/b to /new/c.
        let rewrites = path_rewrites([pair("/old/a", "/old/b"), pair("/old/b", "/new/c")]);
        let mut value = serde_json::json!({ "cwd": "/old/a/src", "other": "/old/b/x", "keep": "/else" });
        rewrite_paths_once(&mut value, &rewrites);
        assert_eq!(value["cwd"], "/old/b/src");
        assert_eq!(value["other"], "/new/c/x");
        assert_eq!(value["keep"], "/else");
    }

    /// A set holding only a box section: `entry` is the entry's name in the
    /// zip, `listed` the name the set manifest gives it.
    fn hand_set(dir: &Path, listed: &str, entry: &str, stored: bool, inner: &[u8]) -> String {
        use std::io::Write;
        let path = dir.join("hand-set.zip");
        let mut file = fs::File::create(&path).unwrap();
        let mut z = zip::ZipWriter::new(&mut file);
        let method = if stored { zip::CompressionMethod::Stored } else { zip::CompressionMethod::Deflated };
        z.start_file(entry, zip::write::FileOptions::<()>::default().compression_method(method)).unwrap();
        z.write_all(inner).unwrap();
        let manifest = serde_json::json!({
            "format": 1, "appVersion": "t", "exportedAt": "now", "members": [],
            "box": { "file": listed, "boxId": "b", "name": "Hand", "bytes": inner.len() },
        });
        z.start_file(super::super::set::SET_MANIFEST, zip::write::FileOptions::<()>::default()).unwrap();
        z.write_all(manifest.to_string().as_bytes()).unwrap();
        z.finish().unwrap();
        path.to_string_lossy().to_string()
    }

    fn inner_zip(manifest: Option<serde_json::Value>) -> Vec<u8> {
        use std::io::Write;
        let mut buf = std::io::Cursor::new(Vec::new());
        let mut z = zip::ZipWriter::new(&mut buf);
        if let Some(manifest) = manifest {
            z.start_file(BOX_MANIFEST, zip::write::FileOptions::<()>::default()).unwrap();
            z.write_all(manifest.to_string().as_bytes()).unwrap();
        }
        z.finish().unwrap();
        buf.into_inner()
    }

    fn good_manifest() -> serde_json::Value {
        serde_json::json!({ "format": 1, "appVersion": "t", "exportedAt": "now", "boxId": "b", "name": "Hand",
            "contents": {} })
    }

    fn box_entry() -> String {
        format!("box/box.{}", super::super::BUNDLE_EXTENSION)
    }

    #[test]
    fn only_the_one_stored_box_entry_the_set_lists_is_opened() {
        let tmp = tempfile::tempdir().unwrap();
        let inner = inner_zip(Some(good_manifest()));
        let entry = box_entry();

        let ok = hand_set(tmp.path(), &entry, &entry, true, &inner);
        let (_zip, manifest, _set) = open_box(&ok).expect("a plain box section opens");
        assert_eq!(manifest.name, "Hand");

        // Listed under a name that is not `box/box.<ext>`.
        for listed in ["box/other.zip", "box/../x.zip", "projects/01-a.zip", "box/sub/box.zip", "/box/box.zip"] {
            let path = hand_set(tmp.path(), listed, listed, true, &inner);
            assert!(open_box(&path).is_err(), "{listed} must be refused");
        }
        // The manifest lists one entry, the zip holds another.
        let path = hand_set(tmp.path(), &entry, "box/else.zip", true, &inner);
        assert!(open_box(&path).is_err());
        // Deflated: cannot be read in place.
        let path = hand_set(tmp.path(), &entry, &entry, false, &inner);
        assert!(open_box(&path).unwrap_err().contains("not stored"));
        // Not a zip at all, and a zip without the manifest.
        let path = hand_set(tmp.path(), &entry, &entry, true, b"not a zip");
        assert!(open_box(&path).is_err());
        let path = hand_set(tmp.path(), &entry, &entry, true, &inner_zip(None));
        assert!(open_box(&path).unwrap_err().contains(BOX_MANIFEST));
        // Newer than this build.
        let mut newer = good_manifest();
        newer["format"] = serde_json::json!(BOX_FORMAT + 1);
        let path = hand_set(tmp.path(), &entry, &entry, true, &inner_zip(Some(newer)));
        assert!(open_box(&path).unwrap_err().contains("newer"));
    }

    #[test]
    fn an_unreadable_box_section_is_reported_beside_the_set_not_instead_of_it() {
        let tmp = tempfile::tempdir().unwrap();
        let entry = box_entry();
        let path = hand_set(tmp.path(), &entry, &entry, false, &inner_zip(Some(good_manifest())));
        let set: SetManifest = {
            let mut zip = zip::ZipArchive::new(fs::File::open(&path).unwrap()).unwrap();
            serde_json::from_reader(zip.by_name(super::super::set::SET_MANIFEST).unwrap()).unwrap()
        };
        let info = inspect_box_info(&path, &set);
        assert!(info.error.is_some());
        assert_eq!(info.name, "Hand");
        assert!(info.members.is_empty() && info.tabs == 0);
    }
}
