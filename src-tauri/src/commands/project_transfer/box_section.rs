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
//! This file holds the wire types, the writer and the size preview. The
//! import side (`import_box_from_set_blocking`) is a separate step.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::set::ExportBoxOutcome;
use super::{
    agent_history_source, agent_homes, dir_options, entry_directory, entry_mirror, link_options,
    tally_agent_history, walk_agent_history, walk_tree, zip_file, zip_stream, HistoryItem, Skip,
    SkippedEntry, TreeItem, WalkFilter, AGENTS_HOME, AGENTS_LOCAL, SECTION_AGENTS, SKIP_LIST_CAP,
};
use crate::commands::boxes::{
    box_folder_root, box_link_names, box_links_manifest_names, member_projects, read_boxes,
    strip_box_doc_block, BOX_AGENT_DOCS, BOX_SCOPE_PREFIX, MAX_BOX_DOC_BYTES,
};
use crate::schema::boxes::{BoxRelation, ProjectBox};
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

/// Create (or join) the box a set carries, once its members have landed.
/// Not built yet: a later step fills this in.
pub fn import_box_from_set_blocking(_req: ImportBoxRequest) -> Result<ImportBoxResult, String> {
    Err("not implemented yet".to_string())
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
}
