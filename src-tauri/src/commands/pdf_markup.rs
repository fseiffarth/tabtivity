//! The desktop PDF viewer's **Mark up** → **Submit**
//! (`docs/done/pdf_markup_rounds_plan.md` §2.6): the same submit as the phone's
//! (`services::mobile_control::markup`), named by the project id and the
//! absolute path the viewer opened instead of a sealed token, with each
//! page's layer PNG in the payload rather than uploaded through the inbox
//! first.
//!
//! The project's folder comes from `projects.json` (`remote::project_directory`),
//! never from the in-folder `project.json`; a remote project is refused
//! (`remote::remote_target_for`). The source is only read; the layers and the
//! marked copy land in the project's `.tabtivity/inbox/` — the phone's existing,
//! user-initiated channel, git-ignored by default. Not gated by the phone's
//! `project_files` switch: that is the phone's door, not the desktop's.
//!
//! Errors are wire codes (`MarkupError::code()` plus `project_not_found`,
//! `remote_project`, `markup_failed`) for the frontend to map to text.
//!
//! **Apply marks directly** (`docs/done/pdf_markup_direct_apply_plan.md`): a
//! Submit with `mode: "apply"` takes an undo snapshot first
//! (`services::markup_rounds`, owned by the project id) and answers which mode
//! the round got; `pdf_markup_undo_settle` / `_preview` / `pdf_markup_undo`
//! settle, show and undo it. Their refusals are `{ code, files, more }`
//! (`PdfMarkupUndoFailure`).
//!
//! **Markup objects** (`docs/markup_objects_plan.md` §2.3): a Submit records
//! its round in the file's markup object (`services::markups`) — with the
//! view's layer after the Submit (`markup: { base, change }`) in the same
//! write, or, from a view that sends none, the request's pages moved to the
//! sent side — and the prompt names the object's handle. An undo id is
//! looked up among the project's rounds, so any view of the project undoes
//! a round under the owner its snapshot was taken by.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::services::markup_rounds;
use crate::services::markups::{self, MarkupChange, RoundRecorded};
use crate::services::mobile_control::markup::{self, Anchor, LocalPage, Mark};
use crate::services::remote;

/// One marked page as the viewer sends it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfMarkupPage {
    /// 1-based page number.
    pub n: u32,
    /// The page's size in points after `/Rotate` — the units of `marks`.
    pub size: [f64; 2],
    pub marks: Vec<Mark>,
    /// The page's PNG, standard base64 (no `data:` prefix): the page with its
    /// marks drawn on (`composed`), or the marks alone on a transparent page.
    pub layer_png: String,
    #[serde(default)]
    pub composed: bool,
    /// The page's words each mark is on (`markup::Anchor`).
    #[serde(default)]
    pub anchors: Vec<Anchor>,
}

/// What a submit answers: the prompt to queue into the agent tab and the
/// marked copy's project-relative inbox reference, when one was baked; the
/// mode the round got (`apply` only with an undo snapshot), the snapshot's
/// id, and why a requested `apply` runs as `list` (`markup_rounds::NoUndo`).
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PdfMarkupSubmitted {
    pub prompt: String,
    pub marked: Option<String>,
    pub mode: markup::Mode,
    pub undo: Option<String>,
    pub no_undo: Option<&'static str>,
    /// The markup object the round was recorded in (`{ id, rev, saved }`;
    /// `saved: false` — the view's change conflicted: re-read and save it
    /// again). Absent when the object could not be written; the Submit
    /// itself stands.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub markup: Option<RoundRecorded>,
}

/// A Submit's markup half (§2.3): the view's whole layer change after this
/// Submit, seen at `base` — its marks moved to the sent side, the round's
/// log entry, the counter.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SubmitMarkup {
    #[serde(default)]
    pub base: Option<u64>,
    pub change: MarkupChange,
}

/// The local project folder to submit into, from what `projects.json` says
/// of the project: a remote project or one with no recorded directory is
/// refused. Pure, so the refusals are testable without the state dir.
fn local_root(is_remote: bool, directory: Option<String>) -> Result<PathBuf, &'static str> {
    if is_remote {
        return Err("remote_project");
    }
    directory.filter(|dir| !dir.is_empty()).map(PathBuf::from).ok_or("project_not_found")
}

#[cfg(test)]
fn submit_in(root: &Path, path: &str, pages: Vec<PdfMarkupPage>) -> Result<PdfMarkupSubmitted, String> {
    submit_in_with(root, path, pages, None, None, None)
}

/// A `list` Submit, as before the **Apply marks directly** switch.
#[cfg(test)]
fn submit_in_with(
    root: &Path,
    path: &str,
    pages: Vec<PdfMarkupPage>,
    instruction: Option<String>,
    ask: Option<u8>,
    round: Option<String>,
) -> Result<PdfMarkupSubmitted, String> {
    let list = markup::UndoRequest { mode: markup::Mode::List, target: Err(markup_rounds::NoUndo::Failed) };
    submit_in_with_undo(root, path, pages, None, instruction, ask, round, list)
}

/// [`submit_core`] with no markup object, as the tests of the bake call it.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn submit_in_with_undo(
    root: &Path,
    path: &str,
    pages: Vec<PdfMarkupPage>,
    picture_png: Option<String>,
    instruction: Option<String>,
    ask: Option<u8>,
    round: Option<String>,
    undo: markup::UndoRequest,
) -> Result<PdfMarkupSubmitted, String> {
    submit_core(root, path, pages, picture_png, instruction, ask, round, None, None, undo).map(|done| submitted(done, None))
}

fn submitted(done: markup::Submitted, markup: Option<RoundRecorded>) -> PdfMarkupSubmitted {
    PdfMarkupSubmitted {
        prompt: done.prompt,
        marked: done.marked,
        mode: done.mode,
        undo: done.undo,
        no_undo: done.no_undo.map(markup_rounds::NoUndo::code),
        markup,
    }
}

/// Decodes the payload and runs the shared core. Blocking (file reads, the
/// bake, inbox writes, an `apply` round's snapshot). `picture_png`: a picture
/// source's composed copy, standard base64 (`markup::submit_local_with_undo`).
/// `instruction`: the desktop's own Mark up prompt setting; `None` or blank is
/// the mode's default. `ask`: its asking dial (`markup::ASK_LINES`); `None` is
/// `DEFAULT_ASK`. `undo`: the switch's mode and where the snapshot goes.
#[allow(clippy::too_many_arguments)]
fn submit_core(
    root: &Path,
    path: &str,
    pages: Vec<PdfMarkupPage>,
    picture_png: Option<String>,
    instruction: Option<String>,
    ask: Option<u8>,
    round: Option<String>,
    handle: Option<String>,
    view: Option<markups::ModelView>,
    undo: markup::UndoRequest,
) -> Result<markup::Submitted, String> {
    if pages.is_empty() || pages.len() > markup::MAX_PAGES {
        return Err(markup::MarkupError::Invalid.code().into());
    }
    let mut local = Vec::with_capacity(pages.len());
    for page in pages {
        // Bound the text before decoding it: base64 is 4 bytes per 3.
        if page.layer_png.len() > markup::MAX_LAYER_BYTES / 3 * 4 + 4 {
            return Err(markup::MarkupError::InvalidLayer.code().into());
        }
        let layer_png = base64::engine::general_purpose::STANDARD
            .decode(page.layer_png.as_bytes())
            .map_err(|_| markup::MarkupError::InvalidLayer.code().to_string())?;
        local.push(LocalPage { n: page.n, size: page.size, marks: page.marks, layer_png, composed: page.composed, anchors: page.anchors });
    }
    let picture = match picture_png {
        Some(text) => {
            if text.len() > crate::services::mobile_control::inbox::MAX_INBOX_FILE / 3 * 4 + 4 {
                return Err(markup::MarkupError::InvalidLayer.code().into());
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(text.as_bytes())
                .map_err(|_| markup::MarkupError::InvalidLayer.code().to_string())?;
            Some(bytes)
        }
        None => None,
    };
    markup::submit_local_with_undo(root, Path::new(path), local, picture, instruction, ask, round, handle, view, undo).map_err(|error| error.code().into())
}

/// Where a Submit records its round: the state dir, the project, the asking
/// tab (`target`, its schedule target id) and the owner an `apply` round's
/// snapshot is taken under.
struct Recording<'a> {
    state_dir: &'a Path,
    project: &'a str,
    target: Option<String>,
    owner: markup_rounds::Owner,
}

/// The whole desktop Submit (§2.3): the file's markup object is made first
/// so the prompt names its handle; after the bake the round goes in with
/// the view's change (`markup`) in one write, or — a view that sends none —
/// the request's own pages move to the sent side. A failed bake leaves an
/// object it made, still empty and asked about by nobody, ended; a failed
/// record leaves the Submit standing (`markup` absent in the answer).
#[allow(clippy::too_many_arguments)]
fn submit_recorded(
    rec: Recording,
    root: &Path,
    path: &str,
    pages: Vec<PdfMarkupPage>,
    picture_png: Option<String>,
    instruction: Option<String>,
    ask: Option<u8>,
    round: Option<String>,
    mode: markup::Mode,
    change: Option<SubmitMarkup>,
) -> Result<PdfMarkupSubmitted, String> {
    let file = crate::commands::markups::file_of(root, path).ok();
    let handle = file.as_ref().and_then(|file| markups::ensure(rec.state_dir, rec.project, file, None).ok());
    let legacy: Vec<markups::SubmittedPage> = match change {
        Some(_) => Vec::new(),
        None => pages.iter().map(|p| markups::SubmittedPage { n: p.n, size: p.size, marks: p.marks.clone() }).collect(),
    };
    let round = round.filter(|r| markup::valid_round(r));
    let undo = markup::UndoRequest { mode, target: Ok(markup::UndoTarget { state_dir: rec.state_dir, owner: rec.owner.clone() }) };
    // The camera the marks were drawn on: this Submit's own change, else the
    // object's (`markups::view_for_submit`).
    let view = markups::view_for_submit(rec.state_dir, rec.project, handle.as_deref(), change.as_ref().and_then(|c| c.change.view));
    let done = match submit_core(root, path, pages, picture_png, instruction, ask, round.clone(), handle.clone(), view, undo) {
        Ok(done) => done,
        Err(code) => {
            if let Some(id) = &handle {
                let asked = !crate::services::markup_mcp::list(rec.project, id).is_empty();
                let _ = markups::end_if_empty(rec.state_dir, rec.project, id, asked);
            }
            return Err(code);
        }
    };
    let entry = markups::Round {
        id: round.unwrap_or_else(markups::mint_round),
        at: chrono::Local::now().to_rfc3339(),
        target: rec.target.clone(),
        origin: markups::Origin::Desktop,
        mode: done.mode,
        undo: done.undo.clone(),
        no_undo: done.no_undo.map(|n| n.code().to_string()),
        marked: done.marked.clone(),
        listing: done.listing.clone(),
        state: markups::RoundState::Out,
        owner: done.undo.is_some().then(|| rec.owner.clone()),
    };
    let recorded = match (&handle, change) {
        (Some(id), Some(change)) => markups::record_round(rec.state_dir, rec.project, id, entry, Some((change.base, change.change))).ok(),
        (Some(_), None) => file.as_ref().and_then(|file| markups::record_legacy_submit(rec.state_dir, rec.project, file, &legacy, entry).ok()),
        (None, _) => None,
    };
    if let (Some(target), Some(recorded)) = (&rec.target, &recorded) {
        crate::services::markup_mcp::note_markup(rec.project, target, &recorded.id);
    }
    Ok(submitted(done, recorded))
}

/// `pdf_markup_submit({ projectId, path, pages, picturePng?, instruction?, ask?, round?, mode?,
/// markup?, target? })` → `{ prompt, marked, mode, undo, noUndo, markup? }`.
/// `markup: { base, change }`: the view's layer change after this Submit
/// (§2.3), recorded with the round in one write; absent (an older view), the
/// pages' marks move to the sent side. `target`: the schedule target id of
/// the tab the prompt goes to, kept on the round. The answer's `markup` is
/// `{ id, rev, saved }`. `picturePng`: the image viewer's
/// Mark up — the picture with its marks drawn on, base64; `marked` is then its
/// inbox reference. `round` is the id the viewer
/// minted for this Submit (`markup::valid_round`), under which the agent
/// ticks marks off. `mode`: `"apply"` (the **Apply marks directly** switch,
/// `Settings::pdf_markup_direct`) or `"list"`; absent is `list`.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn pdf_markup_submit(
    project_id: String,
    path: String,
    pages: Vec<PdfMarkupPage>,
    picture_png: Option<String>,
    instruction: Option<String>,
    ask: Option<u8>,
    round: Option<String>,
    mode: Option<markup::Mode>,
    markup: Option<SubmitMarkup>,
    target: Option<String>,
) -> Result<PdfMarkupSubmitted, String> {
    app_core::rt::spawn_blocking(move || {
        let root = local_root(
            remote::remote_target_for(&project_id).is_some(),
            remote::project_directory(&project_id),
        )?;
        // A file of a Local models only project is not marked up into the prompt
        // of another project's tab (`agent_privacy::foreign_source`).
        if crate::services::agent_privacy::foreign_source(&root, Path::new(&path)) {
            return Err(markup::MarkupError::LocalModelsOnly.code().to_string());
        }
        let state_dir = crate::storage::state_dir();
        let target = target.filter(|t| crate::services::agent_tasks::validate_id("schedule target", t).is_ok());
        let rec = Recording { state_dir: &state_dir, project: &project_id, target, owner: desktop_owner(&project_id) };
        submit_recorded(rec, &root, &path, pages, picture_png, instruction, ask, round, mode.unwrap_or_default(), markup)
    })
    .await
    .map_err(|_| "markup_failed".to_string())?
}

/// The owner a desktop Submit's undo snapshot is recorded under.
fn desktop_owner(project_id: &str) -> markup_rounds::Owner {
    markup_rounds::Owner::Desktop { project: project_id.to_string() }
}

/// A refused settle, preview or undo: `markup_rounds::RoundError::code()`
/// (`round_not_found`, `undo_gone`, `undo_not_ready`, `undo_conflict`,
/// `undo_failed`, or `markup_failed` when the task died), and for
/// `undo_conflict` the project-relative files changed since and how many more.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct PdfMarkupUndoFailure {
    pub code: &'static str,
    pub files: Vec<String>,
    pub more: usize,
}

impl From<markup_rounds::RoundError> for PdfMarkupUndoFailure {
    fn from(error: markup_rounds::RoundError) -> Self {
        let code = error.code();
        match error {
            markup_rounds::RoundError::Conflict { files, more } => PdfMarkupUndoFailure { code, files, more },
            _ => PdfMarkupUndoFailure { code, files: Vec::new(), more: 0 },
        }
    }
}

/// The owner the snapshot `undo_id` was taken under: the round of the
/// project's markup that recorded it (a phone's Submit, too), else the
/// desktop's own — and that round's markup, to mark it undone.
fn round_owner(state_dir: &Path, project_id: &str, undo_id: &str) -> (markup_rounds::Owner, Option<(String, String)>) {
    match markups::round_by_undo(state_dir, project_id, undo_id) {
        Some((markup, round)) => (round.owner.unwrap_or_else(|| desktop_owner(project_id)), Some((markup, round.id))),
        None => (desktop_owner(project_id), None),
    }
}

/// [`round_call`] in a given state dir. `undoes`: a call that, done, set the
/// round `undone`.
fn round_call_in<T>(
    state_dir: &Path,
    project_id: &str,
    undo_id: &str,
    undoes: bool,
    call: fn(&Path, &str, &markup_rounds::Owner) -> Result<T, markup_rounds::RoundError>,
) -> Result<T, PdfMarkupUndoFailure> {
    let (owner, round) = round_owner(state_dir, project_id, undo_id);
    let done = call(state_dir, undo_id, &owner).map_err(PdfMarkupUndoFailure::from)?;
    if let (true, Some((markup, round))) = (undoes, round) {
        let _ = markups::set_round_state(state_dir, project_id, &markup, &round, markups::RoundState::Undone);
    }
    Ok(done)
}

/// Runs one round call off the async runtime under the owner its snapshot
/// was taken by ([`round_owner`]).
async fn round_call<T: Send + 'static>(
    project_id: String,
    undo_id: String,
    undoes: bool,
    call: fn(&Path, &str, &markup_rounds::Owner) -> Result<T, markup_rounds::RoundError>,
) -> Result<T, PdfMarkupUndoFailure> {
    app_core::rt::spawn_blocking(move || round_call_in(&crate::storage::state_dir(), &project_id, &undo_id, undoes, call))
        .await
        .map_err(|_| PdfMarkupUndoFailure { code: "markup_failed", files: Vec::new(), more: 0 })?
}

/// `pdf_markup_undo_settle({ projectId, undoId })` → `null`: the round's
/// after-snapshot, each time its turn finishes (the last one wins).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pdf_markup_undo_settle(project_id: String, undo_id: String) -> Result<(), PdfMarkupUndoFailure> {
    round_call(project_id, undo_id, false, markup_rounds::settle).await
}

/// `pdf_markup_undo_preview({ projectId, undoId })` → `{ files: [{ path,
/// change }], more, pdf }`: what an undo would put back (settles first when
/// the round has not).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pdf_markup_undo_preview(project_id: String, undo_id: String) -> Result<markup_rounds::Changes, PdfMarkupUndoFailure> {
    round_call(project_id, undo_id, false, markup_rounds::preview).await
}

/// `pdf_markup_undo({ projectId, undoId })` → `{ files, more, pdf }`, or
/// `{ code: "undo_conflict", files, more }` with nothing changed.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pdf_markup_undo(project_id: String, undo_id: String) -> Result<markup_rounds::Changes, PdfMarkupUndoFailure> {
    round_call(project_id, undo_id, true, markup_rounds::undo).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::mobile_control::markup::{Color, PenStyle, MAX_PROMPT_BYTES};
    use crate::services::mobile_control::{inbox, markup_pdf, outbox};
    use std::fs;

    /// A minimal PNG head: signature + a 1200×1553 `IHDR` (+ a fake CRC).
    fn png() -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend_from_slice(&1200u32.to_be_bytes());
        bytes.extend_from_slice(&1553u32.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        bytes
    }

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn ink() -> Mark {
        Mark::Ink { color: Color::Red, width: 2.0, points: vec![[10.0, 10.0, 0.5], [20.0, 20.0, 0.6]], style: PenStyle::Pen, comment: None }
    }

    fn page(n: u32) -> PdfMarkupPage {
        PdfMarkupPage { n, size: [600.0, 800.0], marks: vec![ink()], layer_png: b64(&png()), composed: false, anchors: vec![] }
    }

    /// A local project with a three-page PDF at `docs/draft.pdf`.
    fn project() -> (tempfile::TempDir, PathBuf, Vec<u8>) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();
        let pdf = markup_pdf::tests::classic_pdf(&[0, 0, 0], false);
        fs::write(root.join("docs/draft.pdf"), &pdf).unwrap();
        (dir, root, pdf)
    }

    fn inbox_names(root: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(root.join(inbox::INBOX_DIR))
            .map(|entries| entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    fn path_of(root: &Path, rel: &str) -> String {
        root.join(rel).to_string_lossy().into_owned()
    }

    #[test]
    fn the_payload_is_camel_case_and_closed() {
        let body = r#"{"n":2,"size":[612,792],"layerPng":"aGk=","marks":[{"kind":"box","color":"yellow","rect":[1,2,30,4]}]}"#;
        let parsed: PdfMarkupPage = serde_json::from_str(body).unwrap();
        assert_eq!((parsed.n, parsed.layer_png.as_str()), (2, "aGk="));
        for bad in [
            r#"{"n":2,"size":[612,792],"layer_png":"aGk=","marks":[]}"#,
            r#"{"n":2,"size":[612,792],"layerPng":"aGk=","marks":[],"extra":1}"#,
            r#"{"n":2,"size":[612,792],"layerPng":"aGk=","marks":[{"kind":"ink","color":"red","width":2,"points":[[1,2,0.5]],"sent":true}]}"#,
        ] {
            assert!(serde_json::from_str::<PdfMarkupPage>(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn remote_and_unknown_projects_are_refused() {
        assert_eq!(local_root(true, Some("/home/u/p".into())), Err("remote_project"));
        assert_eq!(local_root(false, None), Err("project_not_found"));
        assert_eq!(local_root(false, Some(String::new())), Err("project_not_found"));
        assert_eq!(local_root(false, Some("/home/u/p".into())), Ok(PathBuf::from("/home/u/p")));
    }

    #[test]
    fn a_submit_bakes_into_the_inbox_and_leaves_the_source_alone() {
        let (_dir, root, pdf) = project();
        let before = fs::metadata(root.join("docs/draft.pdf")).unwrap().modified().unwrap();
        let mut p3 = page(3);
        p3.marks.push(Mark::Text { color: Color::Blue, at: [5.0, 5.0], size: 12.0, text: "use the 2024 numbers".into() });
        let done = submit_in(&root, &path_of(&root, "docs/draft.pdf"), vec![p3, page(1)]).unwrap();
        let marked = done.marked.clone().expect("a marked copy");
        assert!(marked.starts_with(concat!(".", crate::app_slug!(), "/inbox/")) && marked.ends_with("-draft-marked.pdf"), "{marked}");
        assert!(fs::read(root.join(&marked)).unwrap().starts_with(&pdf));
        let names = inbox_names(&root);
        assert_eq!(names.len(), 3, "two layers and the marked copy: {names:?}");
        assert!(names.iter().any(|n| n.ends_with("-draft-p1-layer.png")) && names.iter().any(|n| n.ends_with("-draft-p3-layer.png")));
        assert_eq!(fs::read(root.join("docs/draft.pdf")).unwrap(), pdf);
        assert_eq!(fs::metadata(root.join("docs/draft.pdf")).unwrap().modified().unwrap(), before);
        assert!(done.prompt.starts_with("I marked these changes by hand on `docs/draft.pdf`."));
        assert!(done.prompt.contains("- p3: blue note \"use the 2024 numbers\""));
        assert!(done.prompt.ends_with(&format!("{}\n{}\n{}", markup::DEFAULT_INSTRUCTION, markup::ask_line(None, markup::Origin::Viewer), markup::LIST_GO_AHEAD)), "desktop list round: default instruction, its viewer asking line and the go-ahead line, no send-back line");
        assert!(done.prompt.contains(markup::VIEWER_ASK_ONLY) && !done.prompt.contains("if you have it"), "the desktop viewer is never the chat");
        assert!(!done.prompt.contains(&root.to_string_lossy().to_string()), "no absolute path in the prompt");
    }

    #[test]
    fn the_desktop_instruction_replaces_the_default_and_is_bounded() {
        let (_dir, root, _pdf) = project();
        let path = path_of(&root, "docs/draft.pdf");
        let done = submit_in_with(&root, &path, vec![page(1)], Some("Fix only the typos.".into()), Some(4), None).unwrap();
        assert!(done.prompt.ends_with(&format!("Fix only the typos.\n{}\n{}", markup::ASK_LINES[4], markup::LIST_GO_AHEAD)));
        assert!(!done.prompt.contains(markup::DEFAULT_INSTRUCTION));
        let blank = submit_in_with(&root, &path, vec![page(1)], Some("  \n ".into()), None, None).unwrap();
        assert!(blank.prompt.ends_with(&format!("{}\n{}\n{}", markup::DEFAULT_INSTRUCTION, markup::ask_line(None, markup::Origin::Viewer), markup::LIST_GO_AHEAD)));
        let before = inbox_names(&root).len();
        let long = "x".repeat(markup::MAX_INSTRUCTION + 1);
        assert_eq!(submit_in_with(&root, &path, vec![page(1)], Some(long), None, None), Err("invalid_markup".into()));
        assert_eq!(submit_in_with(&root, &path, vec![page(1)], None, Some(5), None), Err("invalid_markup".into()));
        assert_eq!(inbox_names(&root).len(), before, "a refused instruction or dial writes nothing");
    }

    #[test]
    fn the_same_marks_give_the_sidecar_prompt() {
        let (_dir, root, _pdf) = project();
        let mut p2 = page(2);
        p2.marks.push(Mark::Text { color: Color::Black, at: [5.0, 5.0], size: 12.0, text: "tighten\nthis".into() });
        let marks = p2.marks.clone();
        let desktop = submit_in(&root, &path_of(&root, "docs/draft.pdf"), vec![p2]).unwrap();
        let layer = inbox_names(&root).into_iter().find(|n| n.ends_with("-p2-layer.png")).unwrap();
        let phone = markup::MarkupRequest {
            source: markup::MarkupSource::Files("tok".into()),
            pages: vec![markup::MarkupPage {
                n: 2,
                size: [600.0, 800.0],
                marks,
                layer: format!("{}/{layer}", inbox::INBOX_DIR),
                composed: false,
                anchors: vec![],
            }],
            picture: None,
            instruction: None,
            ask: None,
            round: None,
            mode: markup::Mode::List,
            // The phone's markup view without a chat to send to, like the desktop's.
            origin: markup::Origin::Viewer,
            markup: None,
            handle: None,
            view: None,
        };
        markup::validate(&phone).unwrap();
        let sidecar = markup::submit(&root, &markup::ResolvedSource::Files("docs/draft.pdf".into()), &phone, false).unwrap();
        let (a, b) = (desktop.marked.unwrap(), sidecar.marked.unwrap());
        assert_ne!(a, b, "each submit bakes its own copy");
        assert_eq!(desktop.prompt.replace(&a, "M"), sidecar.prompt.replace(&b, "M"));
    }

    #[test]
    fn an_outbox_path_reads_as_an_outbox_source() {
        let (_dir, root, pdf) = project();
        fs::create_dir_all(root.join(outbox::OUTBOX_DIR)).unwrap();
        fs::write(root.join(outbox::OUTBOX_DIR).join("20261001-090000-paper.pdf"), &pdf).unwrap();
        let done = submit_in(&root, &path_of(&root, concat!(".", crate::app_slug!(), "/outbox/20261001-090000-paper.pdf")), vec![page(1)]).unwrap();
        assert!(done.prompt.contains(concat!("`.", crate::app_slug!(), "/outbox/20261001-090000-paper.pdf`")));
        assert!(done.marked.unwrap().ends_with("-paper-marked.pdf"), "named after the send-stamp-free stem");
    }

    #[test]
    fn paths_outside_hidden_or_linked_are_refused_before_any_write() {
        let (_dir, root, pdf) = project();
        let elsewhere = tempfile::tempdir().unwrap();
        fs::write(elsewhere.path().join("x.pdf"), &pdf).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/x.pdf"), &pdf).unwrap();
        fs::create_dir_all(root.join(inbox::INBOX_DIR)).unwrap();
        fs::write(root.join(concat!(".", crate::app_slug!(), "/inbox/x.pdf")), &pdf).unwrap();
        let outside = elsewhere.path().join("x.pdf").to_string_lossy().into_owned();
        let cases: Vec<(String, &str)> = vec![
            (outside, "outside_project"),
            (path_of(&root, "docs/../../x.pdf"), "outside_project"),
            ("docs/draft.pdf".into(), "outside_project"),
            (root.to_string_lossy().into_owned(), "file_not_found"),
            (path_of(&root, ".git/x.pdf"), "hidden_path"),
            (path_of(&root, concat!(".", crate::app_slug!(), "/inbox/x.pdf")), "hidden_path"),
            (path_of(&root, ".env.pdf"), "hidden_path"),
            (path_of(&root, "docs/missing.pdf"), "file_not_found"),
        ];
        for (path, code) in &cases {
            assert_eq!(submit_in(&root, path, vec![page(1)]), Err(code.to_string()), "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(elsewhere.path(), root.join("linked")).unwrap();
            std::os::unix::fs::symlink(elsewhere.path().join("x.pdf"), root.join("docs/leaf.pdf")).unwrap();
            for rel in ["linked/x.pdf", "docs/leaf.pdf"] {
                assert_eq!(submit_in(&root, &path_of(&root, rel), vec![page(1)]), Err("file_not_found".into()), "{rel}");
            }
        }
        assert_eq!(inbox_names(&root), vec!["x.pdf".to_string()], "nothing written by a refused submit");
    }

    #[test]
    fn a_non_pdf_source_is_refused_before_any_write() {
        let (_dir, root, _pdf) = project();
        fs::write(root.join("docs/notes.txt"), "plain").unwrap();
        fs::write(root.join("docs/plot.png"), png()).unwrap();
        for rel in ["docs/notes.txt", "docs/plot.png"] {
            assert_eq!(submit_in(&root, &path_of(&root, rel), vec![page(1)]), Err("unsupported_source".into()), "{rel}");
        }
        assert!(inbox_names(&root).is_empty());
    }

    #[test]
    fn layers_must_be_pngs() {
        let (_dir, root, _pdf) = project();
        let path = path_of(&root, "docs/draft.pdf");
        let mut gif = page(1);
        gif.layer_png = b64(b"GIF89a not a png at all, padded out past the head");
        let mut not_b64 = page(1);
        not_b64.layer_png = "%%%".into();
        let mut huge = page(1);
        let mut bytes = png();
        bytes[16..20].copy_from_slice(&100_000u32.to_be_bytes());
        huge.layer_png = b64(&bytes);
        let mut oversized = page(1);
        oversized.layer_png = "A".repeat(markup::MAX_LAYER_BYTES / 3 * 4 + 8);
        for bad in [gif, not_b64, huge, oversized] {
            assert_eq!(submit_in(&root, &path, vec![bad]), Err("invalid_layer".into()));
        }
        let mut off_page = page(1);
        off_page.marks = vec![Mark::Ink { color: Color::Red, width: 2.0, points: vec![[700.0, 10.0, 0.5]], style: PenStyle::Pen, comment: None }];
        assert_eq!(submit_in(&root, &path, vec![off_page]), Err("invalid_markup".into()));
        assert_eq!(submit_in(&root, &path, vec![]), Err("invalid_markup".into()));
        assert!(inbox_names(&root).is_empty());
    }

    #[test]
    fn three_hundred_noted_pages_stay_under_the_prompt_cap() {
        let pages: Vec<markup::MarkupPage> = (1..=300)
            .map(|n| markup::MarkupPage {
                n,
                size: [600.0, 800.0],
                marks: vec![Mark::Text { color: Color::Blue, at: [5.0, 5.0], size: 12.0, text: format!("note on page {n}: {}", "x".repeat(120)) }],
                layer: format!(concat!(".", crate::app_slug!(), "/inbox/20261002-120000-a-rather-long-draft-name-p{}-layer.png"), n),
                composed: false,
                anchors: vec![],
            })
            .collect();
        let text = markup::prompt(&markup::Prompt {
            markup: None,
            source: "docs/paper/draft.pdf",
            picture: false,
            marked: Some(concat!(".", crate::app_slug!(), "/inbox/20261002-120000-draft-marked.pdf")),
            failure: None,
            pages: &pages,
            sources: &Default::default(),
            instruction: None,
            ask: None,
            origin: markup::Origin::Chat,
            round: None,
            list_round: false,
            send_back: true,
            model: None,
            text: false,
        });
        assert!(text.len() <= MAX_PROMPT_BYTES, "{} bytes", text.len());
        assert!(text.contains(concat!("Page 1: @.", crate::app_slug!(), "/inbox/")));
        assert!(text.contains(concat!("more layers, beside these in `.", crate::app_slug!(), "/inbox/`, named `…-p<page>-layer.png`")));
        assert!(text.contains("- p1: blue note \"note on page 1:"));
        assert!(text.contains("more notes — read them in the marked copy."));
        assert!(text.ends_with(concat!("send it to me with `", crate::app_slug!(), "-send --phone <file>`.")));
    }

    #[test]
    fn an_apply_submit_answers_its_mode_and_undo_in_camel_case() {
        let (_dir, root, _pdf) = project();
        let state = tempfile::tempdir().unwrap();
        let path = path_of(&root, "docs/draft.pdf");
        let apply = |state_dir| markup::UndoRequest {
            mode: markup::Mode::Apply,
            target: Ok(markup::UndoTarget { state_dir, owner: desktop_owner("p") }),
        };
        // A folder in no git work tree: list, and why.
        let plain = submit_in_with_undo(&root, &path, vec![page(1)], None, None, None, None, apply(state.path())).unwrap();
        assert_eq!((plain.mode, plain.undo.as_deref(), plain.no_undo), (markup::Mode::List, None, Some("not_git")));
        let wire = serde_json::to_value(&plain).unwrap();
        assert_eq!((wire["mode"].as_str(), wire["noUndo"].as_str()), (Some("list"), Some("not_git")));
        assert!(wire.get("undo").is_some_and(serde_json::Value::is_null));
        // In a repo: apply, with a snapshot the same owner can settle.
        let ok = std::process::Command::new("git").args(["init", "-q"]).current_dir(&root).env_remove("GIT_DIR").env_remove("GIT_INDEX_FILE").status().unwrap();
        assert!(ok.success());
        let done = submit_in_with_undo(&root, &path, vec![page(1)], None, None, None, None, apply(state.path())).unwrap();
        assert_eq!((done.mode, done.no_undo), (markup::Mode::Apply, None));
        let id = done.undo.unwrap();
        assert!(done.prompt.contains(markup::DEFAULT_APPLY_INSTRUCTION));
        assert_eq!(markup_rounds::settle(state.path(), &id, &desktop_owner("p")), Ok(()));
        assert_eq!(markup_rounds::settle(state.path(), &id, &desktop_owner("q")), Err(markup_rounds::RoundError::NotFound));
    }

    fn recording<'a>(state: &'a Path, project: &'a str) -> Recording<'a> {
        Recording { state_dir: state, project, target: Some("t-submit".into()), owner: desktop_owner(project) }
    }

    #[test]
    fn a_submit_records_its_round_in_the_files_markup_and_names_it() {
        let (_dir, root, _pdf) = project();
        let state = tempfile::tempdir().unwrap();
        let path = path_of(&root, "docs/draft.pdf");
        let list = markup::Mode::List;
        // An older view: no layer change, the pages' marks go to the sent side.
        let done = submit_recorded(recording(state.path(), "p"), &root, &path, vec![page(1)], None, None, None, Some("ab12".into()), list, None).unwrap();
        let rec = done.markup.clone().expect("recorded");
        assert!(rec.saved);
        assert!(done.prompt.contains(&format!("markup `{}` of `docs/draft.pdf`, round `ab12`", rec.id)), "{}", done.prompt);
        let wire = serde_json::to_value(&done).unwrap();
        assert_eq!(wire["markup"], serde_json::json!({"id": rec.id, "rev": rec.rev, "saved": true}));
        let object = markups::get(state.path(), "p", &rec.id).unwrap().unwrap();
        assert_eq!((object.sent_marks(), object.unsent_marks(), object.sent.rounds), (1, 0, 1));
        let round = &object.rounds[0];
        assert_eq!((round.id.as_str(), round.target.as_deref(), round.state, round.owner.as_ref()), ("ab12", Some("t-submit"), markups::RoundState::Out, None));
        assert!(round.listing.starts_with("- p1 m1: red pen mark"), "{}", round.listing);
        // A current view: its change after the Submit goes in with the round,
        // at the base it saw; a stale base still records the round.
        let change = |marks: serde_json::Value| -> MarkupChange {
            serde_json::from_value(serde_json::json!({"sentPages": {"1": {"size": [600, 800], "marks": marks}}, "sentRounds": 2})).unwrap()
        };
        let ink = serde_json::to_value(ink()).unwrap();
        let body = SubmitMarkup { base: Some(rec.rev), change: change(serde_json::json!([ink.clone(), ink.clone()])) };
        let next = submit_recorded(recording(state.path(), "p"), &root, &path, vec![page(1)], None, None, None, None, list, Some(body)).unwrap();
        let next_rec = next.markup.unwrap();
        assert_eq!((next_rec.id.as_str(), next_rec.saved), (rec.id.as_str(), true));
        let object = markups::get(state.path(), "p", &rec.id).unwrap().unwrap();
        assert_eq!((object.sent_marks(), object.sent.rounds, object.rounds.len()), (2, 2, 2));
        assert!(markup::valid_round(&object.rounds[1].id), "a round id minted for a view that sent none");
        let stale = SubmitMarkup { base: Some(rec.rev), change: change(serde_json::json!([ink])) };
        let late = submit_recorded(recording(state.path(), "p"), &root, &path, vec![page(1)], None, None, None, None, list, Some(stale)).unwrap();
        assert!(!late.markup.unwrap().saved, "the view re-reads and saves again");
        assert_eq!(markups::get(state.path(), "p", &rec.id).unwrap().unwrap().rounds.len(), 3);
        // A failed bake leaves no markup it made.
        fs::write(root.join("docs/other.pdf"), b"not a pdf").unwrap();
        let other = path_of(&root, "docs/other.pdf");
        assert!(submit_recorded(recording(state.path(), "p"), &root, &other, vec![], None, None, None, None, list, None).is_err());
        assert_eq!(markups::list(state.path(), "p").unwrap().len(), 1);
    }

    #[test]
    fn an_undo_from_any_view_runs_under_the_rounds_owner() {
        let (_dir, root, _pdf) = project();
        let state = tempfile::tempdir().unwrap();
        let ok = std::process::Command::new("git").args(["init", "-q"]).current_dir(&root).env_remove("GIT_DIR").env_remove("GIT_INDEX_FILE").status().unwrap();
        assert!(ok.success());
        let path = path_of(&root, "docs/draft.pdf");
        // The phone's Submit: its snapshot is the phone tab's.
        let phone = markup_rounds::Owner::Phone { tab: "tab-1".into(), project: "p".into() };
        let rec = Recording { state_dir: state.path(), project: "p", target: None, owner: phone.clone() };
        let done = submit_recorded(rec, &root, &path, vec![page(1)], None, None, None, Some("r1".into()), markup::Mode::Apply, None).unwrap();
        let undo = done.undo.clone().expect("an apply round");
        let id = done.markup.unwrap().id;
        assert_eq!(markups::get(state.path(), "p", &id).unwrap().unwrap().rounds[0].owner, Some(phone.clone()));
        assert_eq!(round_owner(state.path(), "p", &undo).0, phone);
        assert_eq!(round_owner(state.path(), "q", &undo).0, desktop_owner("q"), "another project's rounds are not looked at");
        // The desktop settles and undoes it by the project id alone.
        assert_eq!(round_call_in(state.path(), "p", &undo, false, markup_rounds::settle), Ok(()));
        assert!(round_call_in(state.path(), "p", &undo, true, markup_rounds::undo).is_ok());
        assert_eq!(markups::get(state.path(), "p", &id).unwrap().unwrap().rounds[0].state, markups::RoundState::Undone);
        assert_eq!(round_call_in(state.path(), "q", &undo, false, markup_rounds::settle).unwrap_err().code, "round_not_found");
    }

    #[test]
    fn an_undo_conflict_carries_its_files() {
        let conflict = PdfMarkupUndoFailure::from(markup_rounds::RoundError::Conflict { files: vec!["a.tex".into()], more: 2 });
        assert_eq!(serde_json::to_value(&conflict).unwrap(), serde_json::json!({ "code": "undo_conflict", "files": ["a.tex"], "more": 2 }));
        let gone = PdfMarkupUndoFailure::from(markup_rounds::RoundError::Gone);
        assert_eq!((gone.code, gone.files.len(), gone.more), ("undo_gone", 0, 0));
    }

    #[test]
    fn a_picture_submit_stores_its_composed_copy_as_the_marked_one() {
        let (_dir, root, _pdf) = project();
        fs::write(root.join("docs/plot.png"), png()).unwrap();
        let mut one = page(1);
        one.size = [1200.0, 1553.0];
        let list = || markup::UndoRequest { mode: markup::Mode::List, target: Err(markup_rounds::NoUndo::Failed) };
        let done = submit_in_with_undo(&root, &path_of(&root, "docs/plot.png"), vec![one], Some(b64(&png())), None, None, None, list()).unwrap();
        let marked = done.marked.clone().expect("the composed copy");
        assert!(marked.ends_with("-plot-marked.png"), "{marked}");
        assert_eq!(fs::read(root.join(&marked)).unwrap(), png());
        assert!(done.prompt.contains("docs/plot.png"), "{}", done.prompt);
        assert_eq!(inbox_names(&root).len(), 2, "the layer and the composed copy");
    }

    #[test]
    fn a_picture_needs_its_copy_and_a_pdf_takes_none() {
        let (_dir, root, _pdf) = project();
        fs::write(root.join("docs/plot.png"), png()).unwrap();
        let list = || markup::UndoRequest { mode: markup::Mode::List, target: Err(markup_rounds::NoUndo::Failed) };
        let picture = path_of(&root, "docs/plot.png");
        let pdf = path_of(&root, "docs/draft.pdf");
        assert_eq!(submit_in_with_undo(&root, &picture, vec![page(1)], None, None, None, None, list()), Err("unsupported_source".into()));
        assert_eq!(submit_in_with_undo(&root, &picture, vec![page(2)], Some(b64(&png())), None, None, None, list()), Err("unsupported_source".into()));
        assert_eq!(submit_in_with_undo(&root, &pdf, vec![page(1)], Some(b64(&png())), None, None, None, list()), Err("unsupported_source".into()));
        assert_eq!(submit_in_with_undo(&root, &picture, vec![page(1)], Some(b64(b"not a png")), None, None, None, list()), Err("invalid_layer".into()));
        assert!(inbox_names(&root).is_empty(), "nothing written before a refusal");
    }

    fn view() -> markups::ModelView {
        serde_json::from_value(serde_json::json!({
            "v": 1, "position": [30, 20, 25], "target": [0, 0, 0], "up": "z", "mode": "flat",
            "cut": {"axis": "y", "at": 0.25, "flip": true},
        }))
        .unwrap()
    }

    /// A model of `len` bytes (sparse: nothing of it is ever read) at `rel`.
    fn model_at(root: &Path, rel: &str, len: u64) {
        let file = fs::File::create(root.join(rel)).unwrap();
        file.set_len(len).unwrap();
    }

    fn list() -> markup::UndoRequest<'static> {
        markup::UndoRequest { mode: markup::Mode::List, target: Err(markup_rounds::NoUndo::Failed) }
    }

    #[test]
    fn a_model_submit_is_the_picture_of_its_view_and_never_reads_the_model() {
        let (_dir, root, _pdf) = project();
        // Over the outbox's file cap, and not even a model's bytes: only its name and presence count.
        model_at(&root, "docs/Part.STL", crate::services::mobile_control::outbox::MAX_OUTBOX_FILE + 1);
        let mut one = page(1);
        one.size = [1200.0, 1553.0];
        let done = submit_core(&root, &path_of(&root, "docs/Part.STL"), vec![one], Some(b64(&png())), None, None, Some("r1".into()), None, Some(view()), list()).unwrap();
        let marked = done.marked.clone().expect("the picture with the marks");
        assert!(marked.ends_with("-Part-marked.png"), "{marked}");
        assert_eq!(fs::read(root.join(&marked)).unwrap(), png());
        assert!(done.prompt.starts_with("I marked these changes by hand on a rendered view of the 3D model `docs/Part.STL`."), "{}", done.prompt);
        assert!(done.prompt.contains("rendered view of the 3D model"), "{}", done.prompt);
        assert!(done.prompt.contains("camera at (30, 20, 25) looking at (0, 0, 0)"), "{}", done.prompt);
        assert!(done.prompt.contains("Z axis up") && done.prompt.contains("flat shading") && done.prompt.contains("cut by a plane across the Y axis at 25%"), "{}", done.prompt);
        assert!(done.prompt.contains(&format!("The picture with my marks drawn on it:\n@{marked}")), "{}", done.prompt);
        assert!(done.prompt.contains("m1"), "a picture's marks are named by number alone");
        assert!(!done.prompt.contains(&root.to_string_lossy().to_string()), "no absolute path in the prompt");
        assert!(done.listing.starts_with("The picture is a rendered view of the 3D model") && done.listing.contains("camera at (30, 20, 25)"), "{}", done.listing);
        assert!(done.listing.contains("- m1:"), "{}", done.listing);
        // The model is untouched.
        assert_eq!(fs::metadata(root.join("docs/Part.STL")).unwrap().len(), crate::services::mobile_control::outbox::MAX_OUTBOX_FILE + 1);
        // No view known: the prompt still says what the picture is.
        let mut one = page(1);
        one.size = [1200.0, 1553.0];
        let bare = submit_core(&root, &path_of(&root, "docs/Part.STL"), vec![one], Some(b64(&png())), None, None, None, None, None, list()).unwrap();
        assert!(bare.prompt.contains("its camera was not recorded"), "{}", bare.prompt);
    }

    #[test]
    fn a_model_submit_needs_its_picture_and_the_file_and_never_takes_an_undo_snapshot() {
        let (_dir, root, _pdf) = project();
        model_at(&root, "docs/part.obj", 10);
        let path = path_of(&root, "docs/part.obj");
        assert_eq!(submit_core(&root, &path, vec![page(1)], None, None, None, None, None, Some(view()), list()), Err("unsupported_source".into()));
        assert_eq!(submit_core(&root, &path, vec![page(2)], Some(b64(&png())), None, None, None, None, Some(view()), list()), Err("unsupported_source".into()));
        assert_eq!(
            submit_core(&root, &path_of(&root, "docs/gone.ply"), vec![page(1)], Some(b64(&png())), None, None, None, None, Some(view()), list()),
            Err("file_not_found".into())
        );
        let bad = markups::ModelView { v: 7, ..view() };
        assert_eq!(submit_core(&root, &path, vec![page(1)], Some(b64(&png())), None, None, None, None, Some(bad), list()), Err("invalid_markup".into()));
        assert!(inbox_names(&root).is_empty(), "nothing written before a refusal");
        // Apply directly never edits a model's project: it runs as a list round with no snapshot.
        let state = tempfile::tempdir().unwrap();
        let apply = markup::UndoRequest {
            mode: markup::Mode::Apply,
            target: Ok(markup::UndoTarget { state_dir: state.path(), owner: desktop_owner("p") }),
        };
        let done = submit_core(&root, &path, vec![page(1)], Some(b64(&png())), None, None, None, None, Some(view()), apply).unwrap();
        assert_eq!((done.mode, done.undo.clone(), done.no_undo), (markup::Mode::List, None, Some(markup_rounds::NoUndo::NotPdf)));
    }

    #[test]
    fn a_model_submit_records_its_view_with_the_round_and_reads_it_from_the_object_later() {
        let (_dir, root, _pdf) = project();
        let state = tempfile::tempdir().unwrap();
        model_at(&root, "docs/part.glb", 4);
        let path = path_of(&root, "docs/part.glb");
        let list = markup::Mode::List;
        let ink_json = serde_json::to_value(ink()).unwrap();
        let change = |view: Option<markups::ModelView>| -> MarkupChange {
            let mut change: MarkupChange = serde_json::from_value(serde_json::json!({
                "kind": "model",
                "sentPages": {"1": {"size": [1200, 1553], "marks": [ink_json.clone()]}},
                "sentRounds": 1,
            }))
            .unwrap();
            change.view = view;
            change
        };
        let mut one = page(1);
        one.size = [1200.0, 1553.0];
        // The first Submit carries the view in its own change: the prompt names it before any save landed.
        let body = SubmitMarkup { base: None, change: change(Some(view())) };
        let done = submit_recorded(recording(state.path(), "p"), &root, &path, vec![one], Some(b64(&png())), None, None, Some("ab12".into()), list, Some(body)).unwrap();
        assert!(done.prompt.contains("camera at (30, 20, 25)"), "{}", done.prompt);
        let rec = done.markup.clone().expect("recorded");
        assert!(rec.saved);
        let object = markups::get(state.path(), "p", &rec.id).unwrap().unwrap();
        assert_eq!((object.kind, object.view), (markups::Kind::Model, Some(view())));
        assert!(object.rounds[0].listing.contains("rendered view of the 3D model"), "{}", object.rounds[0].listing);
        assert_eq!(object.rounds[0].no_undo, None, "a list round asked for no snapshot");
        // A later Submit whose change names no view uses the object's.
        let mut two = page(1);
        two.size = [1200.0, 1553.0];
        let body = SubmitMarkup { base: Some(rec.rev), change: change(None) };
        let again = submit_recorded(recording(state.path(), "p"), &root, &path, vec![two], Some(b64(&png())), None, None, None, list, Some(body)).unwrap();
        assert!(again.prompt.contains("camera at (30, 20, 25)"), "{}", again.prompt);
    }
}
