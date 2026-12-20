//! **Markup objects** — one project-wide object per marked file
//! (`docs/markup_objects_plan.md` §1–§2.1, rationale in
//! `docs/context/markup_objects.md`).
//!
//! When marks are added to a file, the file gets an object that belongs to
//! the project and lives until it is finished: the marks (unsent and sent),
//! the round log, the message draft, the rounds and the agents' ticks. Every
//! view (desktop panes, phones) and every agent tab of the project addresses
//! it by its handle, `mk-` + 8 hex digits.
//!
//! Stored in the app's state, never in the project folder (a project folder is
//! attacker-controlled and agent-writable; marks are the user's instructions):
//! `<state_dir>/sessions/<project key>/markups/<id>.json`, owner-only, beside
//! `index.json` (identity → handle, so two first saves of one file make one
//! object). Every read-modify-write goes through `storage::patch_json`'s file
//! lock, so the window, the Mobile host and a server daemon share one store.
//! An unreadable file is an error for that object and is never written over.
//!
//! Writes are page-level compare-and-swap (§1.2): a write names the revision
//! it last saw and only the pieces it changed; a piece written since is a
//! `conflict` and nothing changes. Marks are stored as the views send them
//! (opaque JSON, so a field a newer view adds survives) and validated through
//! `mobile_control::markup::Mark` and the Submit's bounds.
//!
//! An object ends when the user finishes it, or when a write or a closed ask
//! leaves it with no mark on either side, no open ask and no round still out.
//! An ended object leaves a small tombstone for a while, so a writer that
//! still holds its handle gets `conflict` rather than bringing it back.
//!
//! `AppHandle`-free: every entry point takes the state dir; the window learns
//! of changes through [`set_change_hook`].

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::services::markup_rounds::Owner;
use crate::services::mobile_control::markup::{self, Mark, ResolvedSource};
use crate::services::mobile_control::{files, outbox};

/// Open objects one project may hold.
pub const MAX_OPEN: usize = 200;
/// Rounds one object keeps, newest last.
pub const MAX_ROUNDS: usize = 12;
/// Ticks one object keeps; the oldest go first.
pub const MAX_TICKS: usize = 5000;
/// The largest an object may be, serialised.
pub const MAX_OBJECT_BYTES: usize = 8 << 20;
/// Rounds the sent side's log keeps (the views' `MAX_LOGGED_ROUNDS`).
pub const MAX_LOGGED_ROUNDS: usize = 6;
/// The sent side's ceilings (`layer.ts` `SENT_LIMITS`): four Submits' worth.
pub const SENT_MAX_MARKS: usize = markup::MAX_MARKS * 4;
pub const SENT_MAX_POINTS: usize = markup::MAX_POINTS * 4;
/// The longest message draft, in characters (the instruction's bound).
pub const MAX_MESSAGE_CHARS: usize = markup::MAX_INSTRUCTION;
/// How long an ended object's tombstone stays before a listing removes it.
const TOMBSTONE_SECS: i64 = 600;
const HANDLE_PREFIX: &str = "mk-";
const INDEX_FILE: &str = "index.json";

// ── The object ──────────────────────────────────────────────────────────────

/// Which file an object belongs to: a project-relative path, or an outbox
/// leaf with no project file behind it. `{ "files": … }` / `{ "outbox": … }`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileRef {
    Files(String),
    Outbox(String),
}

impl FileRef {
    /// The key `index.json` files the object under.
    fn key(&self) -> String {
        match self {
            FileRef::Files(rel) => format!("files:{rel}"),
            FileRef::Outbox(leaf) => format!("outbox:{leaf}"),
        }
    }

    /// The project-relative path, as an agent and the desktop name the file.
    pub fn rel(&self) -> String {
        match self {
            FileRef::Files(rel) => rel.clone(),
            FileRef::Outbox(leaf) => format!("{}/{leaf}", outbox::OUTBOX_DIR),
        }
    }

    /// The leaf the phone is shown: no folder, no send stamps.
    pub fn file_name(&self) -> String {
        match self {
            FileRef::Files(rel) => rel.rsplit('/').next().unwrap_or(rel).to_string(),
            FileRef::Outbox(leaf) => outbox::sent_name(leaf).to_string(),
        }
    }

    /// Whether the file is still there (a regular file, no link on the way).
    pub fn exists(&self, root: &Path) -> bool {
        match self {
            FileRef::Files(rel) => files::exists(root, rel),
            FileRef::Outbox(leaf) => outbox::exists(root, leaf),
        }
    }

    fn kind(&self) -> Kind {
        let name = self.file_name();
        if name.to_ascii_lowercase().ends_with(".pdf") {
            Kind::Pdf
        } else if is_model_name(&name) {
            Kind::Model
        } else {
            Kind::Image
        }
    }
}

impl From<&ResolvedSource> for FileRef {
    fn from(source: &ResolvedSource) -> Self {
        match source {
            ResolvedSource::Files(rel) => FileRef::Files(rel.clone()),
            ResolvedSource::Outbox(leaf) => FileRef::Outbox(leaf.clone()),
        }
    }
}

/// The object a view's source belongs to: an outbox copy that records the
/// project file it was sent from (`.<leaf>.src`), whose file still exists and
/// is no hidden name, is that file's — the copy and the file share one
/// markup, wherever it is opened from.
pub fn identity(root: &Path, source: &ResolvedSource) -> FileRef {
    if let ResolvedSource::Outbox(leaf) = source {
        if let Some(rel) = outbox::recorded_source(root, leaf) {
            let plain = rel.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != ".." && !files::hidden(segment));
            if plain && files::exists(root, &rel) {
                return FileRef::Files(rel);
            }
        }
    }
    FileRef::from(source)
}

/// The 3D model files Mark up takes (`shared/model3d/formats.ts`
/// `MODEL_EXTENSIONS`), lower case, without the dot.
pub const MODEL_EXTENSIONS: [&str; 5] = ["stl", "obj", "ply", "glb", "3mf"];

/// Whether `name` ends in a model extension, in any case.
pub fn is_model_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else { return false };
    !stem.is_empty() && MODEL_EXTENSIONS.iter().any(|m| ext.eq_ignore_ascii_case(m))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Pdf,
    Image,
    /// A frozen view of a 3D model (`docs/model_markup_plan.md`): a picture
    /// of the model, with the camera it was drawn on in `view`.
    Model,
}

/// The largest coordinate a view may hold (`shared/model3d/view.ts`).
pub const VIEW_MAX_COORD: f64 = 1e9;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewUp {
    Y,
    Z,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewMode {
    Smooth,
    Flat,
    Wireframe,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewAxis {
    X,
    Y,
    Z,
}

/// The cut plane of a view: along `axis`, `at` 0..1 across the model's box.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ViewCut {
    pub axis: ViewAxis,
    pub at: f64,
    pub flip: bool,
}

/// The camera a model markup was drawn on (`ModelViewState` in
/// `shared/model3d/view.ts`): in the viewer's world frame, the model centred
/// on the origin and turned to `up`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModelView {
    pub v: u32,
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub up: ViewUp,
    pub mode: ViewMode,
    #[serde(default)]
    pub cut: Option<ViewCut>,
}

impl ModelView {
    /// What `parseModelView` accepts: version 1, finite coordinates within
    /// [`VIEW_MAX_COORD`], a camera that is not at its target, a cut inside
    /// the box.
    pub fn valid(&self) -> bool {
        let coord = |n: &f64| n.is_finite() && n.abs() <= VIEW_MAX_COORD;
        self.v == 1
            && self.position.iter().all(coord)
            && self.target.iter().all(coord)
            && self.position != self.target
            && self.cut.is_none_or(|c| c.at.is_finite() && (0.0..=1.0).contains(&c.at))
    }

    /// The view in plain words, for a prompt or a listing: where the camera
    /// stands and looks, which axis is up, how it is drawn, any cut.
    pub fn words(&self) -> String {
        let n = |v: f64| {
            let r = (v * 1000.0).round() / 1000.0;
            if r == 0.0 { "0".to_string() } else { format!("{r}") }
        };
        let p = |v: &[f64; 3]| format!("({}, {}, {})", n(v[0]), n(v[1]), n(v[2]));
        let up = match self.up {
            ViewUp::Y => "Y",
            ViewUp::Z => "Z",
        };
        let mode = match self.mode {
            ViewMode::Smooth => "smooth shading",
            ViewMode::Flat => "flat shading",
            ViewMode::Wireframe => "wireframe",
        };
        let mut text = format!(
            "camera at {} looking at {} (the model is centred on the origin, in its own units), {up} axis up, drawn in {mode}",
            p(&self.position),
            p(&self.target)
        );
        if let Some(cut) = self.cut {
            let axis = match cut.axis {
                ViewAxis::X => "X",
                ViewAxis::Y => "Y",
                ViewAxis::Z => "Z",
            };
            let side = if cut.flip { "low" } else { "high" };
            text.push_str(&format!(
                ", cut by a plane across the {axis} axis at {}% of the model's extent (the {side} side kept)",
                (cut.at * 100.0).round()
            ));
        }
        text
    }
}

/// The file the marks were drawn on, as the view saw it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Fingerprint {
    pub size: f64,
    pub modified: f64,
}

/// One page of marks: its size in the units the marks are measured in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Page {
    /// The object revision that last wrote this page.
    pub rev: u64,
    pub size: [f64; 2],
    pub marks: Vec<Value>,
}

/// The marks earlier Submits sent, and the log of what each round sent.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    #[serde(default)]
    pub pages: BTreeMap<u32, Page>,
    #[serde(default)]
    pub rounds: u64,
    #[serde(default)]
    pub log: Vec<WireRound>,
    #[serde(default)]
    pub log_rev: u64,
}

/// One logged round: per page, what it sent, each a `{ at }` index into the
/// sent page's marks or a `{ mark }` no longer there; `words` the views' own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WireRound {
    pub id: String,
    #[serde(default)]
    pub pages: BTreeMap<u32, Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<Value>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Desktop,
    Phone,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoundState {
    Out,
    Done,
    Undone,
}

/// One Submit: where it went, what it asked for, how to undo it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Round {
    pub id: String,
    pub at: String,
    /// The schedule target id of the tab the prompt went to.
    pub target: Option<String>,
    pub origin: Origin,
    pub mode: markup::Mode,
    pub undo: Option<String>,
    pub no_undo: Option<String>,
    /// The marked copy's project-relative inbox reference.
    pub marked: Option<String>,
    /// The prompt's mark lines (`markup::listing`), for `markup_read`.
    pub listing: String,
    pub state: RoundState,
    /// Server-only: the owner the round's undo snapshot was taken under
    /// (`markup_rounds`). Never sent to a client ([`client_view`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<Owner>,
}

/// A mark an agent ticked off (`markup_done`): page and mark number as the
/// round's prompt named it (`p<page> m<mark>`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tick {
    pub round: String,
    pub page: u32,
    pub mark: u32,
    /// The ticking tab's schedule target id.
    pub by: String,
    pub at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkupObject {
    pub v: u32,
    pub id: String,
    pub kind: Kind,
    pub file: FileRef,
    pub created: String,
    pub updated: String,
    pub rev: u64,
    #[serde(default)]
    pub fingerprint: Option<Fingerprint>,
    /// The camera of a `Model` object; locked while it holds marks or a round.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<ModelView>,
    #[serde(default)]
    pub pages: BTreeMap<u32, Page>,
    #[serde(default)]
    pub sent: Sent,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub message_rev: u64,
    #[serde(default)]
    pub rounds: Vec<Round>,
    #[serde(default)]
    pub ticks: Vec<Tick>,
    /// A tombstone: finished or ended empty. Never listed or read.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ended: bool,
}

impl MarkupObject {
    fn new(id: &str, file: FileRef, kind: Kind) -> Self {
        let now = now();
        MarkupObject {
            v: 1,
            id: id.to_string(),
            kind,
            file,
            created: now.clone(),
            updated: now,
            rev: 0,
            fingerprint: None,
            view: None,
            pages: BTreeMap::new(),
            sent: Sent::default(),
            message: String::new(),
            message_rev: 0,
            rounds: Vec::new(),
            ticks: Vec::new(),
            ended: false,
        }
    }

    pub fn unsent_marks(&self) -> usize {
        self.pages.values().map(|p| p.marks.len()).sum()
    }

    pub fn sent_marks(&self) -> usize {
        self.sent.pages.values().map(|p| p.marks.len()).sum()
    }

    /// No mark on either side and no round still out — what ends it, once
    /// no ask holds it open either.
    pub fn is_empty(&self) -> bool {
        self.unsent_marks() == 0 && self.sent_marks() == 0 && !self.rounds.iter().any(|r| r.state == RoundState::Out)
    }

    /// Whether a tick still names a mark of a logged round.
    pub fn tick_matches(&self, tick: &Tick) -> bool {
        self.sent.log.iter().any(|round| {
            round.id == tick.round && round.pages.get(&tick.page).is_some_and(|refs| (tick.mark as usize) <= refs.len())
        })
    }

    pub fn ticked(&self) -> usize {
        self.ticks.iter().filter(|t| self.tick_matches(t)).count()
    }
}

/// The object as a client gets it: without the rounds' `owner`.
pub fn client_view(object: &MarkupObject) -> Value {
    let mut value = serde_json::to_value(object).unwrap_or(Value::Null);
    if let Some(rounds) = value.get_mut("rounds").and_then(Value::as_array_mut) {
        for round in rounds {
            if let Some(round) = round.as_object_mut() {
                round.remove("owner");
            }
        }
    }
    value
}

// ── Changes ─────────────────────────────────────────────────────────────────

/// A page as a write sends it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageChange {
    pub size: [f64; 2],
    pub marks: Vec<Value>,
}

/// What a write changed (§1.2): only the pieces named are compared and
/// written. A `null` page removes it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarkupChange {
    #[serde(default)]
    pub kind: Option<Kind>,
    #[serde(default)]
    pub fingerprint: Option<Fingerprint>,
    /// A model markup's camera: only on a `Model` object, and only while it
    /// holds no marks and no round is out (else `conflict`).
    #[serde(default)]
    pub view: Option<ModelView>,
    #[serde(default)]
    pub pages: BTreeMap<u32, Option<PageChange>>,
    #[serde(default)]
    pub sent_pages: BTreeMap<u32, Option<PageChange>>,
    #[serde(default)]
    pub sent_rounds: Option<u64>,
    #[serde(default)]
    pub log: Option<Vec<WireRound>>,
    #[serde(default)]
    pub message: Option<String>,
}

/// A view's write as a request body carries it: the change and the revision
/// it was made against (`null`: none — the file's first mark). The phone's
/// `PUT …/markups/at` body and the `markup` of a phone Submit (§2.3, §2.5).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ViewChange {
    #[serde(default)]
    pub base: Option<u64>,
    pub change: MarkupChange,
}

/// A round id for a Submit from a view that minted none (`markup::valid_round`
/// takes it): the round is still recorded, though its prompt names no round
/// to tick.
pub fn mint_round() -> String {
    let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default().unsigned_abs();
    let id = format!("d{:x}", nanos ^ u64::from(std::process::id()));
    id.chars().take(markup::MAX_ROUND_CHARS).collect()
}

impl MarkupChange {
    fn adds_marks(&self) -> bool {
        let any = |pages: &BTreeMap<u32, Option<PageChange>>| pages.values().flatten().any(|p| !p.marks.is_empty());
        any(&self.pages) || any(&self.sent_pages)
    }
}

/// A mark as the views store it, read as the Submit's `Mark` with only the
/// fields that type knows: a field a newer view adds rides along unchecked.
pub fn parse_mark(value: &Value) -> Option<Mark> {
    known_mark(value)
}

fn known_mark(value: &Value) -> Option<Mark> {
    const KNOWN: &[&str] = &["kind", "color", "width", "points", "style", "comment", "rect", "at", "size", "text", "symbol"];
    let object = value.as_object()?;
    let known: serde_json::Map<String, Value> = object.iter().filter(|(k, _)| KNOWN.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
    serde_json::from_value(Value::Object(known)).ok()
}

/// One side's pages against the bounds: every page as a Submit page, the
/// side's totals under `max_marks` / `max_points`.
fn check_side(pages: &BTreeMap<u32, Page>, max_marks: usize, max_points: usize) -> Result<(), MarkupsError> {
    let (mut marks, mut points) = (0usize, 0usize);
    for (n, page) in pages {
        let parsed: Vec<Mark> = page.marks.iter().map(known_mark).collect::<Option<_>>().ok_or(MarkupsError::Invalid)?;
        let (m, p) = markup::check_page(*n, page.size, &parsed).map_err(|_| MarkupsError::Invalid)?;
        marks += m;
        points += p;
    }
    if marks > max_marks || points > max_points {
        return Err(MarkupsError::Invalid);
    }
    Ok(())
}

/// A logged round's shape: a round id the views mint, references that are
/// an index or a checkable mark.
fn check_log(log: &[WireRound]) -> Result<(), MarkupsError> {
    if log.len() > MAX_LOGGED_ROUNDS * 2 {
        return Err(MarkupsError::Invalid);
    }
    for round in log {
        if !markup::valid_round(&round.id) || round.pages.keys().any(|n| *n == 0 || *n > 100_000) {
            return Err(MarkupsError::Invalid);
        }
        for refs in round.pages.values() {
            if refs.len() > SENT_MAX_MARKS {
                return Err(MarkupsError::Invalid);
            }
            for r in refs {
                let ok = match (r.get("at"), r.get("mark")) {
                    (Some(at), None) => at.as_u64().is_some_and(|at| (at as usize) < SENT_MAX_MARKS),
                    (None, Some(mark)) => known_mark(mark).is_some(),
                    _ => false,
                };
                if !ok {
                    return Err(MarkupsError::Invalid);
                }
            }
        }
    }
    Ok(())
}

fn check_message(message: &str) -> Result<(), MarkupsError> {
    if message.chars().count() > MAX_MESSAGE_CHARS || message.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Err(MarkupsError::Invalid);
    }
    Ok(())
}

/// A change's view against the object it is written to: well formed, and on a
/// `Model` object (the change's own `kind` counts).
fn check_view(object: &MarkupObject, change: &MarkupChange) -> Result<(), MarkupsError> {
    let Some(view) = &change.view else { return Ok(()) };
    if !view.valid() || change.kind.unwrap_or(object.kind) != Kind::Model {
        return Err(MarkupsError::Invalid);
    }
    Ok(())
}

/// Whether `change` may be written over `object` seen at `base`: every piece
/// it names was not written since, and a new view is only for an object that
/// holds no mark and no round out (its view is what the marks were drawn on).
fn fits(object: &MarkupObject, base: u64, change: &MarkupChange) -> bool {
    let view_ok = change.view.is_none_or(|view| object.view == Some(view) || object.is_empty());
    let page_ok = |pages: &BTreeMap<u32, Page>, n: &u32| pages.get(n).is_none_or(|p| p.rev <= base);
    view_ok
        && change.pages.keys().all(|n| page_ok(&object.pages, n))
        && change.sent_pages.keys().all(|n| page_ok(&object.sent.pages, n))
        && ((change.log.is_none() && change.sent_rounds.is_none()) || object.sent.log_rev <= base)
        && (change.message.is_none() || object.message_rev <= base)
}

/// Write `change` into `object` as revision `rev` (already checked to fit),
/// then check the result's bounds. On `Err` the caller drops `object`.
fn apply(object: &mut MarkupObject, rev: u64, change: MarkupChange) -> Result<(), MarkupsError> {
    let write = |pages: &mut BTreeMap<u32, Page>, changes: BTreeMap<u32, Option<PageChange>>| {
        for (n, page) in changes {
            match page {
                Some(page) if !page.marks.is_empty() => {
                    pages.insert(n, Page { rev, size: page.size, marks: page.marks });
                }
                _ => {
                    pages.remove(&n);
                }
            }
        }
    };
    check_view(object, &change)?;
    if let Some(kind) = change.kind {
        object.kind = kind;
        if kind != Kind::Model {
            object.view = None;
        }
    }
    if let Some(view) = change.view {
        object.view = Some(view);
    }
    if let Some(fingerprint) = change.fingerprint {
        object.fingerprint = Some(fingerprint);
    }
    write(&mut object.pages, change.pages);
    write(&mut object.sent.pages, change.sent_pages);
    if change.log.is_some() || change.sent_rounds.is_some() {
        if let Some(log) = change.log {
            check_log(&log)?;
            object.sent.log = log;
        }
        if let Some(rounds) = change.sent_rounds {
            object.sent.rounds = rounds;
        }
        object.sent.log_rev = rev;
    }
    if let Some(message) = change.message {
        check_message(&message)?;
        object.message = message;
        object.message_rev = rev;
    }
    check_side(&object.pages, markup::MAX_MARKS, markup::MAX_POINTS)?;
    check_side(&object.sent.pages, SENT_MAX_MARKS, SENT_MAX_POINTS)?;
    Ok(())
}

// ── Errors ──────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MarkupsError {
    /// A piece the write names was written since its base.
    Conflict,
    /// The project holds [`MAX_OPEN`] open objects.
    Full,
    /// The change is not one the bounds take.
    Invalid,
    /// No such open object.
    NotFound,
    /// A reserved scope (`storage::is_reserved_scope`) or an unusable id.
    Project,
    /// The store could not be read or written (an unreadable file among it).
    Io(String),
}

impl MarkupsError {
    pub fn code(&self) -> &'static str {
        match self {
            MarkupsError::Conflict => "conflict",
            MarkupsError::Full => "markups_full",
            MarkupsError::Invalid => "invalid_markup",
            MarkupsError::NotFound => "markup_not_found",
            MarkupsError::Project => "project_not_found",
            MarkupsError::Io(_) => "markup_failed",
        }
    }

    /// Through `patch_json`'s `String` error: a code of ours comes back as
    /// itself, anything else is the store failing.
    fn from_patch(text: String) -> Self {
        match text.as_str() {
            "conflict" => MarkupsError::Conflict,
            "markups_full" => MarkupsError::Full,
            "invalid_markup" => MarkupsError::Invalid,
            "markup_not_found" => MarkupsError::NotFound,
            _ => MarkupsError::Io(text),
        }
    }
}

fn code(error: MarkupsError) -> String {
    error.code().to_string()
}

// ── Store ───────────────────────────────────────────────────────────────────

/// Set once by the command layer (the window: `markups-changed`; the Mobile
/// host: a poke of the window); called with the project id after every
/// accepted write.
pub type ChangeHook = Box<dyn Fn(&str) + Send + Sync>;
static CHANGE_HOOK: OnceLock<ChangeHook> = OnceLock::new();
pub fn set_change_hook(hook: ChangeHook) {
    let _ = CHANGE_HOOK.set(hook);
}
fn changed(project: &str) {
    if let Some(hook) = CHANGE_HOOK.get() {
        hook(project);
    }
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

/// A handle as [`mint_handle`] makes it.
pub fn valid_handle(id: &str) -> bool {
    id.strip_prefix(HANDLE_PREFIX).is_some_and(|hex| hex.len() == 8 && hex.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
}

fn mint_handle() -> String {
    let hex = crate::services::root_mcp::mint_token()
        .map(|t| t.bytes().filter(u8::is_ascii_hexdigit).map(|b| b.to_ascii_lowercase() as char).take(8).collect::<String>())
        .filter(|h| h.len() == 8)
        .unwrap_or_else(|| format!("{:08x}", chrono::Utc::now().timestamp_subsec_nanos() ^ std::process::id()));
    format!("{HANDLE_PREFIX}{hex}")
}

/// `<state_dir>/sessions/<project key>/markups/`. A reserved scope or an
/// empty id is refused.
pub fn open_dir(state_dir: &Path, project: &str) -> Result<PathBuf, MarkupsError> {
    if project.trim().is_empty() || crate::storage::is_reserved_scope(project) {
        return Err(MarkupsError::Project);
    }
    Ok(state_dir.join("sessions").join(crate::storage::project_key(project)).join("markups"))
}

fn object_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

/// `index.json`: which open object each file has.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Index {
    #[serde(default)]
    v: u32,
    #[serde(default)]
    open: BTreeMap<String, String>,
}

fn read_object(path: &Path) -> Result<Option<MarkupObject>, MarkupsError> {
    match std::fs::read_to_string(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(MarkupsError::Io(e.to_string())),
        Ok(text) if text.trim().is_empty() => Ok(None),
        Ok(text) => serde_json::from_str::<Option<MarkupObject>>(&text).map_err(|e| MarkupsError::Io(e.to_string())),
    }
}

/// One open object by handle; `None` when there is none (or only its
/// tombstone). An unreadable file is an error.
pub fn get(state_dir: &Path, project: &str, id: &str) -> Result<Option<MarkupObject>, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    if !valid_handle(id) {
        return Ok(None);
    }
    Ok(read_object(&object_path(&dir, id))?.filter(|o| !o.ended))
}

/// The open object of one file.
pub fn find(state_dir: &Path, project: &str, file: &FileRef) -> Result<Option<MarkupObject>, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    let index: Index = match std::fs::read_to_string(dir.join(INDEX_FILE)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(MarkupsError::Io(e.to_string())),
        Ok(text) if text.trim().is_empty() => Index::default(),
        Ok(text) => serde_json::from_str(&text).map_err(|e| MarkupsError::Io(e.to_string()))?,
    };
    match index.open.get(&file.key()) {
        Some(id) => Ok(get(state_dir, project, id)?.filter(|o| &o.file == file)),
        None => Ok(None),
    }
}

/// Every open object of the project, newest change first. An unreadable
/// file is left out (and left alone); a tombstone past its time is removed.
pub fn list(state_dir: &Path, project: &str) -> Result<Vec<MarkupObject>, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    let entries = match std::fs::read_dir(&dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(MarkupsError::Io(e.to_string())),
        Ok(entries) => entries,
    };
    let cutoff = chrono::Local::now() - chrono::Duration::seconds(TOMBSTONE_SECS);
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".json").filter(|id| valid_handle(id)) else { continue };
        match read_object(&entry.path()) {
            Ok(Some(object)) if object.ended => {
                let old = chrono::DateTime::parse_from_rfc3339(&object.updated).map_or(true, |at| at < cutoff);
                if old {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
            Ok(Some(object)) if object.id == id => out.push(object),
            Ok(_) => {}
            Err(error) => eprintln!("markups: {name} is unreadable, left alone: {error:?}"),
        }
    }
    out.sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.id.cmp(&b.id)));
    Ok(out)
}

/// The handle `file` is filed under, minting and filing one if it has none
/// (refused past [`MAX_OPEN`]). Whether it was new.
fn file_under(dir: &Path, file: &FileRef) -> Result<(String, bool), MarkupsError> {
    let key = file.key();
    let open_count = list_count(dir);
    crate::storage::patch_private_json(&dir.join(INDEX_FILE), Index { v: 1, open: BTreeMap::new() }, |index| {
        index.v = 1;
        if let Some(id) = index.open.get(&key) {
            return Ok((id.clone(), false));
        }
        if index.open.len().max(open_count) >= MAX_OPEN {
            return Err(code(MarkupsError::Full));
        }
        let id = mint_handle();
        index.open.insert(key.clone(), id.clone());
        Ok((id, true))
    })
    .map_err(MarkupsError::from_patch)
}

/// Open objects on disk, for the cap (cheap: names only).
fn list_count(dir: &Path) -> usize {
    std::fs::read_dir(dir).map_or(0, |entries| {
        entries.flatten().filter(|e| e.file_name().to_string_lossy().strip_suffix(".json").is_some_and(valid_handle)).count()
    })
}

fn unfile(dir: &Path, file: &FileRef, id: &str) -> Result<(), MarkupsError> {
    let key = file.key();
    crate::storage::patch_private_json(&dir.join(INDEX_FILE), Index { v: 1, open: BTreeMap::new() }, |index| {
        if index.open.get(&key).is_some_and(|filed| filed == id) {
            index.open.remove(&key);
        }
        Ok(())
    })
    .map_err(MarkupsError::from_patch)
}

/// One read-modify-write of an object's file. `create`: what a missing file
/// starts as (`None`: missing is `markup_not_found`). A tombstone is
/// `conflict` for a writer and `markup_not_found` otherwise (`ended_is`).
fn patch_object<R>(
    dir: &Path,
    id: &str,
    create: Option<MarkupObject>,
    ended_is: MarkupsError,
    patch: impl FnOnce(&mut MarkupObject) -> Result<R, MarkupsError>,
) -> Result<R, MarkupsError> {
    crate::storage::patch_private_json(&object_path(dir, id), None::<MarkupObject>, |slot| {
        if slot.is_none() {
            *slot = Some(create.ok_or_else(|| code(MarkupsError::NotFound))?);
        }
        let Some(object) = slot.as_mut() else { return Err(code(MarkupsError::NotFound)) };
        if object.ended {
            return Err(code(ended_is));
        }
        let mut next = object.clone();
        let result = patch(&mut next).map_err(code)?;
        if next == *object {
            // Nothing changed: no new time, so no rewrite either.
            return Ok(result);
        }
        next.updated = now();
        let size = serde_json::to_vec(&next).map_err(|e| e.to_string())?.len();
        if size > MAX_OBJECT_BYTES {
            return Err(code(MarkupsError::Invalid));
        }
        *object = next;
        Ok(result)
    })
    .map_err(MarkupsError::from_patch)
}

/// What an accepted write answers. `id` is empty when a first write had
/// nothing to keep (no object was made).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Saved {
    pub id: String,
    pub rev: u64,
    pub ended: bool,
    /// The write left the object empty: the caller ends it when no ask holds
    /// it open ([`end_if_empty`]).
    #[serde(skip)]
    pub empty: bool,
}

/// A view's write (§1.2) to the object of `file`: `base` the revision it last
/// saw (`None`: none, the first mark). An object is born here.
pub fn save(state_dir: &Path, project: &str, file: &FileRef, base: Option<u64>, change: MarkupChange) -> Result<Saved, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    // Cheap checks first: a message or a log that could never be stored.
    if let Some(message) = change.message.as_deref() {
        check_message(message)?;
    }
    if let Some(log) = change.log.as_deref() {
        check_log(log)?;
    }
    if change.view.is_some_and(|view| !view.valid()) {
        return Err(MarkupsError::Invalid);
    }
    let existing = find(state_dir, project, file)?;
    if existing.is_none() {
        if base.is_some() {
            // The writer saw an object that is gone: re-read, then save anew.
            return Err(MarkupsError::Conflict);
        }
        if !change.adds_marks() && change.message.as_deref().is_none_or(str::is_empty) {
            return Ok(Saved { id: String::new(), rev: 0, ended: true, empty: true });
        }
    }
    let made = existing.is_none();
    let id = match existing {
        Some(object) => object.id,
        None => ensure(state_dir, project, file, change.kind)?,
    };
    let base = base.unwrap_or(0);
    let saved = patch_object(&dir, &id, None, MarkupsError::Conflict, |object| {
        if &object.file != file {
            return Err(MarkupsError::Conflict);
        }
        check_view(object, &change)?;
        if !fits(object, base, &change) {
            return Err(MarkupsError::Conflict);
        }
        let rev = object.rev + 1;
        apply(object, rev, change)?;
        object.rev = rev;
        Ok(Saved { id: object.id.clone(), rev, ended: false, empty: object.is_empty() && object.message.is_empty() })
    });
    let saved = match saved {
        Ok(saved) => saved,
        Err(error) => {
            // The object made for this refused first write holds nothing.
            if made {
                let _ = end_if_empty(state_dir, project, &id, false);
            }
            return Err(error);
        }
    };
    changed(project);
    Ok(saved)
}

/// The camera a Submit's prompt names: the view the Submit's own change
/// carries (it is what the marks are on), else the stored object's. `None`
/// for a file that is no model, or one whose view was never recorded.
pub fn view_for_submit(state_dir: &Path, project: &str, handle: Option<&str>, change_view: Option<ModelView>) -> Option<ModelView> {
    change_view.filter(ModelView::valid).or_else(|| {
        let object = get(state_dir, project, handle?).ok().flatten()?;
        object.view.filter(ModelView::valid)
    })
}

/// The object of `file`, made empty if it has none (an agent asks about a
/// file with no marks, held open by the ask; a Submit names its handle before
/// its marks are saved). Its handle.
pub fn ensure(state_dir: &Path, project: &str, file: &FileRef, kind: Option<Kind>) -> Result<String, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    if let Some(object) = find(state_dir, project, file)? {
        return Ok(object.id);
    }
    let (id, _) = file_under(&dir, file)?;
    let fresh = MarkupObject::new(&id, file.clone(), kind.unwrap_or_else(|| file.kind()));
    let made = patch_object(&dir, &id, Some(fresh), MarkupsError::Conflict, |object| Ok(object.rev == 0));
    match made {
        Ok(new) => {
            if new {
                changed(project);
            }
            Ok(id)
        }
        // A tombstone still filed (an end that did not get to the index):
        // file it out and make a fresh one.
        Err(MarkupsError::Conflict) => {
            unfile(&dir, file, &id)?;
            let (id, _) = file_under(&dir, file)?;
            let fresh = MarkupObject::new(&id, file.clone(), kind.unwrap_or_else(|| file.kind()));
            patch_object(&dir, &id, Some(fresh), MarkupsError::Conflict, |_| Ok(()))?;
            changed(project);
            Ok(id)
        }
        Err(other) => Err(other),
    }
}

/// What [`record_round`] answers: the object's handle and revision, and
/// whether the view's change went in with it (`false`: a conflict — the
/// round is recorded anyway; the view re-reads and saves again).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RoundRecorded {
    pub id: String,
    pub rev: u64,
    pub saved: bool,
}

/// A Submit's round (§2.3), in one write with the view's layer as it is
/// after the Submit (`change` seen at `base`). Rounds past [`MAX_ROUNDS`]
/// drop the oldest that is not out.
pub fn record_round(
    state_dir: &Path,
    project: &str,
    id: &str,
    round: Round,
    change: Option<(Option<u64>, MarkupChange)>,
) -> Result<RoundRecorded, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    if !valid_handle(id) {
        return Err(MarkupsError::NotFound);
    }
    let recorded = patch_object(&dir, id, None, MarkupsError::NotFound, |object| {
        let rev = object.rev + 1;
        let mut saved = false;
        if let Some((base, change)) = change {
            if fits(object, base.unwrap_or(0), &change) {
                let mut trial = object.clone();
                if apply(&mut trial, rev, change).is_ok() {
                    *object = trial;
                    saved = true;
                }
            }
        }
        push_round(&mut object.rounds, round);
        object.rev = rev;
        Ok(RoundRecorded { id: object.id.clone(), rev, saved })
    })?;
    changed(project);
    Ok(recorded)
}

fn push_round(rounds: &mut Vec<Round>, round: Round) {
    rounds.retain(|r| r.id != round.id);
    rounds.push(round);
    while rounds.len() > MAX_ROUNDS {
        let at = rounds.iter().position(|r| r.state != RoundState::Out).unwrap_or(0);
        rounds.remove(at);
    }
}

/// The pages of an older Submit that sent no layer of its own (an old phone
/// bundle, an old desktop view): marks → sent, logged under the round.
#[derive(Clone, Debug, PartialEq)]
pub struct SubmittedPage {
    pub n: u32,
    pub size: [f64; 2],
    pub marks: Vec<Mark>,
}

/// §2.3's last rule: a Submit with no `markup` field creates or updates the
/// object from the request's pages itself. Each page's marks join the sent
/// side (equal unsent marks leave the unsent side), the round's log entry
/// points at them, and the round is recorded — one write. The object's
/// handle and revision.
pub fn record_legacy_submit(
    state_dir: &Path,
    project: &str,
    file: &FileRef,
    pages: &[SubmittedPage],
    round: Round,
) -> Result<RoundRecorded, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    let id = ensure(state_dir, project, file, None)?;
    let round_id = round.id.clone();
    let recorded = patch_object(&dir, &id, None, MarkupsError::NotFound, |object| {
        let rev = object.rev + 1;
        let mut trial = object.clone();
        let mut logged: BTreeMap<u32, Vec<Value>> = BTreeMap::new();
        for page in pages {
            let marks: Vec<Value> = page.marks.iter().filter_map(|m| serde_json::to_value(m).ok()).collect();
            if marks.is_empty() {
                continue;
            }
            if let Some(unsent) = trial.pages.get_mut(&page.n) {
                // Compared as marks, not JSON: a view's `1` is the bake's `1.0`.
                unsent.marks.retain(|m| parse_mark(m).is_none_or(|m| !page.marks.contains(&m)));
                unsent.rev = rev;
                if unsent.marks.is_empty() {
                    trial.pages.remove(&page.n);
                }
            }
            let sent = trial.sent.pages.entry(page.n).or_insert_with(|| Page { rev, size: page.size, marks: Vec::new() });
            let start = sent.marks.len();
            sent.marks.extend(marks.iter().cloned());
            sent.rev = rev;
            sent.size = page.size;
            logged.insert(page.n, (start..sent.marks.len()).map(|at| serde_json::json!({ "at": at })).collect());
        }
        trial.sent.rounds += 1;
        if markup::valid_round(&round_id) {
            trial.sent.log.retain(|r| r.id != round_id);
            trial.sent.log.push(WireRound { id: round_id.clone(), pages: logged, words: None });
            let over = trial.sent.log.len().saturating_sub(MAX_LOGGED_ROUNDS);
            trial.sent.log.drain(..over);
        }
        trial.sent.log_rev = rev;
        check_side(&trial.sent.pages, SENT_MAX_MARKS, SENT_MAX_POINTS)?;
        *object = trial;
        push_round(&mut object.rounds, round);
        object.rev = rev;
        Ok(RoundRecorded { id: object.id.clone(), rev, saved: true })
    })?;
    changed(project);
    Ok(recorded)
}

/// A round's turn finished (`done`) or its Undo went through (`undone`).
pub fn set_round_state(state_dir: &Path, project: &str, id: &str, round: &str, state: RoundState) -> Result<Saved, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    if !valid_handle(id) {
        return Err(MarkupsError::NotFound);
    }
    let saved = patch_object(&dir, id, None, MarkupsError::NotFound, |object| {
        let entry = object.rounds.iter_mut().find(|r| r.id == round).ok_or(MarkupsError::NotFound)?;
        if entry.state != state {
            entry.state = state;
            object.rev += 1;
        }
        Ok(Saved { id: object.id.clone(), rev: object.rev, ended: false, empty: object.is_empty() && object.message.is_empty() })
    })?;
    changed(project);
    Ok(saved)
}

/// An agent's ticks (`markup_done`), each once; past [`MAX_TICKS`] the
/// oldest go. How many were new.
pub fn add_ticks(state_dir: &Path, project: &str, id: &str, round: &str, marks: &[(u32, u32)], by: &str) -> Result<usize, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    if !valid_handle(id) {
        return Err(MarkupsError::NotFound);
    }
    let at = now();
    let added = patch_object(&dir, id, None, MarkupsError::NotFound, |object| {
        let mut count = 0usize;
        for &(page, mark) in marks {
            if object.ticks.iter().any(|t| t.round == round && t.page == page && t.mark == mark) {
                continue;
            }
            object.ticks.push(Tick { round: round.to_string(), page, mark, by: by.to_string(), at: at.clone() });
            count += 1;
        }
        let over = object.ticks.len().saturating_sub(MAX_TICKS);
        object.ticks.drain(..over);
        if count > 0 {
            object.rev += 1;
        }
        Ok(count)
    })?;
    if added > 0 {
        changed(project);
    }
    Ok(added)
}

/// End the object: a tombstone in its file, its index entry gone.
fn end(dir: &Path, project: &str, id: &str, only_if_empty: bool) -> Result<bool, MarkupsError> {
    let ended = patch_object(dir, id, None, MarkupsError::NotFound, |object| {
        if only_if_empty && !(object.is_empty() && object.message.is_empty()) {
            return Ok(None);
        }
        let file = object.file.clone();
        let mut tomb = MarkupObject::new(&object.id, file.clone(), object.kind);
        tomb.created = object.created.clone();
        tomb.rev = object.rev + 1;
        tomb.ended = true;
        *object = tomb;
        Ok(Some(file))
    });
    let file = match ended {
        Ok(Some(file)) => file,
        Ok(None) => return Ok(false),
        Err(MarkupsError::NotFound) => return Ok(false),
        Err(other) => return Err(other),
    };
    unfile(dir, &file, id)?;
    changed(project);
    Ok(true)
}

/// **Finish**: the user's tap ends the object, whatever it holds.
pub fn finish(state_dir: &Path, project: &str, id: &str) -> Result<(), MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    if !valid_handle(id) || !end(&dir, project, id, false)? {
        return Err(MarkupsError::NotFound);
    }
    Ok(())
}

/// End the object when it holds nothing (no mark on either side, no round
/// out, no message draft) and `asks_open` is false. Whether it ended.
pub fn end_if_empty(state_dir: &Path, project: &str, id: &str, asks_open: bool) -> Result<bool, MarkupsError> {
    let dir = open_dir(state_dir, project)?;
    if asks_open || !valid_handle(id) {
        return Ok(false);
    }
    match get(state_dir, project, id)? {
        Some(object) if object.is_empty() && object.message.is_empty() => end(&dir, project, id, true),
        _ => Ok(false),
    }
}

/// The round that recorded undo snapshot `undo` in one of the project's
/// objects, with its object's handle — how an undo id from any view of the
/// project finds the owner its snapshot was taken under (§2.3).
pub fn round_by_undo(state_dir: &Path, project: &str, undo: &str) -> Option<(String, Round)> {
    list(state_dir, project).ok()?.into_iter().find_map(|object| {
        object.rounds.iter().find(|r| r.undo.as_deref() == Some(undo)).map(|r| (object.id.clone(), r.clone()))
    })
}

// ── Summary ─────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundSummary {
    pub id: String,
    pub at: String,
    pub target: Option<String>,
    pub state: RoundState,
    pub mode: markup::Mode,
}

/// One open object as a list row (`markups_list`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub kind: Kind,
    /// The project-relative display path.
    pub file: String,
    pub file_name: String,
    pub missing: bool,
    pub rev: u64,
    pub updated: String,
    pub unsent: usize,
    pub sent: usize,
    pub ticked: usize,
    pub asks: usize,
    pub rounds: Vec<RoundSummary>,
}

/// `root`: the project folder, to tell a missing file (`None`: not known,
/// never missing). `asks`: the object's open asks, counted by the caller.
pub fn summary(object: &MarkupObject, root: Option<&Path>, asks: usize) -> Summary {
    Summary {
        id: object.id.clone(),
        kind: object.kind,
        file: object.file.rel(),
        file_name: object.file.file_name(),
        missing: root.is_some_and(|root| !object.file.exists(root)),
        rev: object.rev,
        updated: object.updated.clone(),
        unsent: object.unsent_marks(),
        sent: object.sent_marks(),
        ticked: object.ticked(),
        asks,
        rounds: object
            .rounds
            .iter()
            .map(|r| RoundSummary { id: r.id.clone(), at: r.at.clone(), target: r.target.clone(), state: r.state, mode: r.mode })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ink(x: f64) -> Value {
        json!({"kind": "ink", "color": "red", "width": 2, "points": [[x, 10, 0.5], [x + 5.0, 20, 0.5]]})
    }

    fn page(marks: Vec<Value>) -> Option<PageChange> {
        Some(PageChange { size: [600.0, 800.0], marks })
    }

    fn pages(entries: Vec<(u32, Option<PageChange>)>) -> MarkupChange {
        MarkupChange { pages: entries.into_iter().collect(), ..MarkupChange::default() }
    }

    fn paper() -> FileRef {
        FileRef::Files("docs/paper.pdf".into())
    }

    fn round(id: &str, state: RoundState) -> Round {
        Round {
            id: id.into(),
            at: now(),
            target: Some("t1".into()),
            origin: Origin::Desktop,
            mode: markup::Mode::List,
            undo: None,
            no_undo: None,
            marked: None,
            listing: "- p1 m1: red pen mark".into(),
            state,
            owner: Some(Owner::Desktop { project: "p".into() }),
        }
    }

    #[test]
    fn the_first_save_makes_the_object_and_later_saves_find_it() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        assert!(find(s, "p", &paper()).unwrap().is_none());
        // Nothing to keep: no object.
        let none = save(s, "p", &paper(), None, MarkupChange::default()).unwrap();
        assert_eq!((none.id.as_str(), none.ended), ("", true));
        assert!(list(s, "p").unwrap().is_empty());
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(10.0)]))])).unwrap();
        assert!(valid_handle(&saved.id), "{}", saved.id);
        assert_eq!((saved.rev, saved.ended, saved.empty), (1, false, false));
        let object = find(s, "p", &paper()).unwrap().unwrap();
        assert_eq!((object.id.as_str(), object.kind, object.pages[&1].rev), (saved.id.as_str(), Kind::Pdf, 1));
        assert_eq!(get(s, "p", &saved.id).unwrap().unwrap(), object);
        // A second first save of the same file lands in the same object.
        let again = save(s, "p", &paper(), None, pages(vec![(2, page(vec![ink(30.0)]))])).unwrap();
        assert_eq!((again.id.as_str(), again.rev), (saved.id.as_str(), 2));
        assert_eq!(list(s, "p").unwrap().len(), 1);
        // Another project, another store.
        assert!(find(s, "q", &paper()).unwrap().is_none());
        // On disk under the state dir's sessions, owner-only.
        let file = s.join("sessions").join("p").join("markups").join(format!("{}.json", saved.id));
        assert!(file.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn writes_are_compared_page_by_page() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let first = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(10.0)])), (2, page(vec![ink(10.0)]))])).unwrap();
        // Two writers saw rev 1: one writes page 1, the other page 3 — both go in.
        let a = save(s, "p", &paper(), Some(1), pages(vec![(1, page(vec![ink(10.0), ink(40.0)]))])).unwrap();
        let b = save(s, "p", &paper(), Some(1), pages(vec![(3, page(vec![ink(50.0)]))])).unwrap();
        assert_eq!((first.rev, a.rev, b.rev), (1, 2, 3));
        // A third that also saw rev 1 and writes page 1: conflict, nothing changes.
        let before = find(s, "p", &paper()).unwrap().unwrap();
        assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(1, page(vec![]))])), Err(MarkupsError::Conflict));
        assert_eq!(find(s, "p", &paper()).unwrap().unwrap(), before);
        // Seen at rev 2 it goes in; a null page removes it.
        let c = save(s, "p", &paper(), Some(2), pages(vec![(1, None)])).unwrap();
        let after = find(s, "p", &paper()).unwrap().unwrap();
        assert!(!after.pages.contains_key(&1));
        assert_eq!((c.rev, after.pages[&2].rev, after.pages[&3].rev), (4, 1, 3));
        // The message and the log are pieces of their own.
        let m = MarkupChange { message: Some("hi".into()), ..MarkupChange::default() };
        save(s, "p", &paper(), Some(4), m.clone()).unwrap();
        assert_eq!(save(s, "p", &paper(), Some(4), m), Err(MarkupsError::Conflict));
        let log = MarkupChange { sent_rounds: Some(1), log: Some(vec![]), ..MarkupChange::default() };
        save(s, "p", &paper(), Some(4), log.clone()).unwrap();
        assert_eq!(save(s, "p", &paper(), Some(5), log), Err(MarkupsError::Conflict));
        // A base on an object that is gone is a conflict too.
        assert_eq!(save(s, "p", &FileRef::Files("docs/other.pdf".into()), Some(3), pages(vec![(1, page(vec![ink(1.0)]))])), Err(MarkupsError::Conflict));
    }

    #[test]
    fn marks_are_checked_and_unknown_fields_survive() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let mut newer = ink(10.0);
        newer["group"] = json!(7);
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![newer.clone()]))])).unwrap();
        assert_eq!(get(s, "p", &saved.id).unwrap().unwrap().pages[&1].marks[0], newer, "a field a newer view adds rides along");
        let bad = [
            json!({"kind": "laser", "color": "red"}),
            json!({"kind": "ink", "color": "teal", "width": 2, "points": [[1, 1, 0.5]]}),
            json!({"kind": "ink", "color": "red", "width": 2, "points": [[900, 1, 0.5]]}),
            json!({"kind": "box", "color": "red", "rect": [1, 1, 2, 2], "comment": "x".repeat(markup::MAX_COMMENT + 1)}),
            json!({"kind": "text", "color": "red", "at": [1, 1], "size": 12, "text": "x".repeat(markup::MAX_PAGE_TEXT + 1)}),
            json!("not a mark"),
        ];
        for mark in bad {
            assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(2, page(vec![mark.clone()]))])), Err(MarkupsError::Invalid), "{mark}");
        }
        assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(0, page(vec![ink(1.0)]))])), Err(MarkupsError::Invalid));
        let huge = PageChange { size: [0.0, 800.0], marks: vec![ink(1.0)] };
        assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(2, Some(huge))])), Err(MarkupsError::Invalid));
        // Too many unsent marks in all; the sent side takes four times as many.
        let many: Vec<Value> = (0..1001).map(|i| ink(f64::from(i % 500))).collect();
        let five = (1..=5).map(|n| (n, page(many.clone()))).collect::<BTreeMap<_, _>>();
        assert_eq!(save(s, "p", &paper(), Some(1), MarkupChange { pages: five.clone(), ..MarkupChange::default() }), Err(MarkupsError::Invalid));
        save(s, "p", &paper(), Some(1), MarkupChange { sent_pages: five, ..MarkupChange::default() }).unwrap();
        let control = MarkupChange { message: Some("a\u{7}b".into()), ..MarkupChange::default() };
        assert_eq!(save(s, "p", &paper(), Some(9), control), Err(MarkupsError::Invalid));
        let log = MarkupChange { log: Some(vec![WireRound { id: "R1".into(), pages: BTreeMap::new(), words: None }]), ..MarkupChange::default() };
        assert_eq!(save(s, "p", &paper(), Some(9), log), Err(MarkupsError::Invalid));
    }

    fn bracket() -> FileRef {
        FileRef::Files("models/Bracket.STL".into())
    }

    fn view() -> ModelView {
        ModelView {
            v: 1,
            position: [30.0, 20.0, 25.0],
            target: [0.0, 0.0, 0.0],
            up: ViewUp::Z,
            mode: ViewMode::Smooth,
            cut: Some(ViewCut { axis: ViewAxis::X, at: 0.5, flip: false }),
        }
    }

    fn model_change(view: Option<ModelView>, marks: Vec<Value>) -> MarkupChange {
        MarkupChange { kind: Some(Kind::Model), view, pages: [(1, page(marks))].into_iter().collect(), ..MarkupChange::default() }
    }

    #[test]
    fn a_file_is_a_model_by_its_extension_in_any_case() {
        for name in ["a.stl", "A.STL", "dir/part.Obj", "x.ply", "scan.GLB", "plate.3MF"] {
            assert_eq!(FileRef::Files(name.into()).kind(), Kind::Model, "{name}");
        }
        for name in ["a.pdf", "a.png", "stl", ".stl", "a.stlx", "a.gltf"] {
            assert_ne!(FileRef::Files(name.into()).kind(), Kind::Model, "{name}");
        }
        // An outbox copy is named by its leaf without the send stamps.
        assert_eq!(FileRef::Outbox("20261216-120000-bracket.stl".into()).kind(), Kind::Model);
        assert_eq!(bracket().kind(), Kind::Model);
    }

    #[test]
    fn a_model_object_round_trips_with_its_view_in_camel_case_json() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let saved = save(s, "p", &bracket(), None, model_change(Some(view()), vec![ink(1.0)])).unwrap();
        let object = get(s, "p", &saved.id).unwrap().unwrap();
        assert_eq!((object.kind, object.view), (Kind::Model, Some(view())));
        let json = client_view(&object);
        assert_eq!(json["kind"], "model");
        assert_eq!(json["view"]["up"], "z");
        assert_eq!(json["view"]["cut"]["axis"], "x");
        assert_eq!(json["view"]["position"], json!([30.0, 20.0, 25.0]));
        let back: MarkupObject = serde_json::from_value(json).unwrap();
        assert_eq!(back.view, Some(view()));
        // A picture's object holds none, and a stored object from before has no `view` key.
        let plain = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        let plain = get(s, "p", &plain.id).unwrap().unwrap();
        assert!(plain.view.is_none() && client_view(&plain).get("view").is_none());
        assert_eq!(summary(&object, None, 0).kind, Kind::Model);
    }

    #[test]
    fn a_view_is_validated_like_the_views_parser() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let bad = vec![
            ModelView { v: 2, ..view() },
            ModelView { position: [f64::NAN, 0.0, 1.0], ..view() },
            ModelView { position: [2e9, 0.0, 1.0], ..view() },
            ModelView { target: [0.0, f64::INFINITY, 0.0], ..view() },
            ModelView { position: [1.0, 2.0, 3.0], target: [1.0, 2.0, 3.0], ..view() },
            ModelView { cut: Some(ViewCut { axis: ViewAxis::Y, at: 1.5, flip: false }), ..view() },
            ModelView { cut: Some(ViewCut { axis: ViewAxis::Y, at: -0.1, flip: true }), ..view() },
        ];
        for view in bad {
            assert_eq!(save(s, "p", &bracket(), None, model_change(Some(view), vec![ink(1.0)])), Err(MarkupsError::Invalid), "{view:?}");
        }
        assert!(find(s, "p", &bracket()).unwrap().is_none(), "a refused first write leaves nothing");
        // The enums are checked by the wire shape.
        let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "x", "mode": "smooth", "cut": null});
        assert!(serde_json::from_value::<ModelView>(wire).is_err());
        let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "y", "mode": "shaded", "cut": null});
        assert!(serde_json::from_value::<ModelView>(wire).is_err());
        let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "y", "mode": "flat", "cut": {"axis": "w", "at": 0.5, "flip": false}});
        assert!(serde_json::from_value::<ModelView>(wire).is_err());
        let wire = json!({"v": 1, "position": [1, 2, 3], "target": [0, 0, 0], "up": "y", "mode": "wireframe"});
        assert_eq!(serde_json::from_value::<ModelView>(wire).unwrap().cut, None);
    }

    #[test]
    fn a_view_is_refused_on_an_object_that_is_not_a_model() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let on_pdf = MarkupChange { view: Some(view()), ..pages(vec![(1, page(vec![ink(1.0)]))]) };
        assert_eq!(save(s, "p", &paper(), None, on_pdf.clone()), Err(MarkupsError::Invalid));
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        assert_eq!(save(s, "p", &paper(), Some(saved.rev), on_pdf), Err(MarkupsError::Invalid));
        let on_image = MarkupChange { kind: Some(Kind::Image), view: Some(view()), ..pages(vec![(1, page(vec![ink(1.0)]))]) };
        assert_eq!(save(s, "p", &FileRef::Files("a.png".into()), None, on_image), Err(MarkupsError::Invalid));
        // Not even through a Submit's round record.
        let bump = record_round(s, "p", &saved.id, round("r1", RoundState::Out), Some((Some(saved.rev), MarkupChange { view: Some(view()), ..MarkupChange::default() }))).unwrap();
        assert!(!bump.saved);
        assert!(get(s, "p", &saved.id).unwrap().unwrap().view.is_none());
    }

    #[test]
    fn a_view_cannot_change_while_the_object_holds_marks_or_a_round_is_out() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let first = save(s, "p", &bracket(), None, model_change(Some(view()), vec![ink(1.0)])).unwrap();
        let turned = ModelView { position: [5.0, 5.0, 5.0], ..view() };
        let only_view = MarkupChange { view: Some(turned), ..MarkupChange::default() };
        // Unsent marks lock it.
        assert_eq!(save(s, "p", &bracket(), Some(first.rev), only_view.clone()), Err(MarkupsError::Conflict));
        // The same view again is not a change.
        let same = MarkupChange { view: Some(view()), ..MarkupChange::default() };
        assert!(save(s, "p", &bracket(), Some(first.rev), same).is_ok());
        // Sent marks lock it.
        let sent = MarkupChange { sent_pages: [(1, page(vec![ink(1.0)]))].into_iter().collect(), pages: [(1, None)].into_iter().collect(), ..MarkupChange::default() };
        let after = save(s, "p", &bracket(), Some(first.rev), sent).unwrap();
        assert_eq!(save(s, "p", &bracket(), Some(after.rev), only_view.clone()), Err(MarkupsError::Conflict));
        // With every mark gone but a round out, still locked.
        let object = get(s, "p", &first.id).unwrap().unwrap();
        let clear = MarkupChange { sent_pages: [(1, None)].into_iter().collect(), ..MarkupChange::default() };
        let cleared = save(s, "p", &bracket(), Some(object.rev), clear).unwrap();
        assert!(cleared.empty);
        record_round(s, "p", &first.id, round("r1", RoundState::Out), None).unwrap();
        let rev = get(s, "p", &first.id).unwrap().unwrap().rev;
        assert_eq!(save(s, "p", &bracket(), Some(rev), only_view.clone()), Err(MarkupsError::Conflict));
        // The round done and no marks: the view may change, and the next marks sit on it.
        set_round_state(s, "p", &first.id, "r1", RoundState::Done).unwrap();
        let rev = get(s, "p", &first.id).unwrap().unwrap().rev;
        let moved = save(s, "p", &bracket(), Some(rev), only_view).unwrap();
        assert_eq!(get(s, "p", &first.id).unwrap().unwrap().view, Some(turned));
        assert!(moved.rev > rev);
        // A view written with the first marks of an object that has none.
        let again = ModelView { mode: ViewMode::Wireframe, ..turned };
        save(s, "p", &bracket(), Some(moved.rev), model_change(Some(again), vec![ink(2.0)])).unwrap();
        assert_eq!(get(s, "p", &first.id).unwrap().unwrap().view, Some(again));
    }

    #[test]
    fn the_view_for_a_submit_is_the_change_s_own_else_the_object_s() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let saved = save(s, "p", &bracket(), None, model_change(Some(view()), vec![ink(1.0)])).unwrap();
        let turned = ModelView { position: [5.0, 5.0, 5.0], ..view() };
        assert_eq!(view_for_submit(s, "p", Some(&saved.id), None), Some(view()));
        assert_eq!(view_for_submit(s, "p", Some(&saved.id), Some(turned)), Some(turned));
        assert_eq!(view_for_submit(s, "p", None, None), None);
        assert_eq!(view_for_submit(s, "p", Some("mk-00000000"), None), None);
        assert_eq!(view_for_submit(s, "p", Some(&saved.id), Some(ModelView { v: 9, ..turned })), Some(view()));
    }

    #[test]
    fn a_view_reads_in_plain_words() {
        let words = view().words();
        assert!(words.contains("camera at (30, 20, 25) looking at (0, 0, 0)"), "{words}");
        assert!(words.contains("Z axis up") && words.contains("smooth shading"), "{words}");
        assert!(words.contains("cut by a plane across the X axis at 50% of the model's extent (the high side kept)"), "{words}");
        let plain = ModelView { cut: None, mode: ViewMode::Wireframe, up: ViewUp::Y, position: [0.12345, -1.0, 2.0], ..view() };
        let words = plain.words();
        assert!(words.contains("(0.123, -1, 2)") && words.contains("Y axis up") && words.contains("wireframe") && !words.contains("cut"), "{words}");
    }

    #[test]
    fn the_size_cap_refuses_a_write_and_keeps_the_object() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        // Big newer-view fields ride along unchecked, but not past the cap.
        let mut fat = ink(2.0);
        fat["extra"] = json!("x".repeat(MAX_OBJECT_BYTES));
        assert_eq!(save(s, "p", &paper(), Some(1), pages(vec![(2, page(vec![fat]))])), Err(MarkupsError::Invalid));
        assert_eq!(get(s, "p", &saved.id).unwrap().unwrap().rev, 1);
    }

    #[test]
    fn an_object_ends_when_emptied_or_finished_and_leaves_a_tombstone() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        // Erasing the last mark leaves it empty; an open ask keeps it.
        let emptied = save(s, "p", &paper(), Some(1), pages(vec![(1, None)])).unwrap();
        assert!(emptied.empty && !emptied.ended);
        assert!(!end_if_empty(s, "p", &saved.id, true).unwrap(), "an ask holds it open");
        assert!(get(s, "p", &saved.id).unwrap().is_some());
        assert!(end_if_empty(s, "p", &saved.id, false).unwrap());
        assert!(get(s, "p", &saved.id).unwrap().is_none() && find(s, "p", &paper()).unwrap().is_none());
        assert!(list(s, "p").unwrap().is_empty());
        // A writer still holding the handle cannot bring it back.
        assert_eq!(record_round(s, "p", &saved.id, round("r1", RoundState::Out), None), Err(MarkupsError::NotFound));
        assert_eq!(add_ticks(s, "p", &saved.id, "r1", &[(1, 1)], "t1"), Err(MarkupsError::NotFound));
        // The file's next first mark makes a new object.
        let next = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        assert_ne!(next.id, saved.id);
        // A round out keeps an object that has no marks.
        record_round(s, "p", &next.id, round("r1", RoundState::Out), None).unwrap();
        save(s, "p", &paper(), Some(2), pages(vec![(1, None)])).unwrap();
        assert!(!end_if_empty(s, "p", &next.id, false).unwrap(), "a round is out");
        let done = set_round_state(s, "p", &next.id, "r1", RoundState::Done).unwrap();
        assert!(done.empty);
        assert!(end_if_empty(s, "p", &next.id, false).unwrap());
        // Finish ends one whatever it holds; finishing it again is not found.
        let full = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        finish(s, "p", &full.id).unwrap();
        assert!(find(s, "p", &paper()).unwrap().is_none());
        assert_eq!(finish(s, "p", &full.id), Err(MarkupsError::NotFound));
        assert_eq!(finish(s, "p", "mk-nothere"), Err(MarkupsError::NotFound));
        // The tombstone stays a while, then a listing takes it away.
        let tomb = s.join("sessions").join("p").join("markups").join(format!("{}.json", full.id));
        assert!(tomb.exists());
        crate::storage::patch_json(&tomb, None::<MarkupObject>, |o| {
            o.as_mut().unwrap().updated = "2020-01-01T00:00:00+00:00".into();
            Ok(())
        })
        .unwrap();
        list(s, "p").unwrap();
        assert!(!tomb.exists());
    }

    #[test]
    fn rounds_are_capped_and_undo_ids_find_their_owner() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        let mut held = round("rout", RoundState::Out);
        held.undo = Some("u-1".into());
        record_round(s, "p", &saved.id, held, None).unwrap();
        for n in 0..MAX_ROUNDS + 3 {
            record_round(s, "p", &saved.id, round(&format!("r{n}"), RoundState::Done), None).unwrap();
        }
        let object = get(s, "p", &saved.id).unwrap().unwrap();
        assert_eq!(object.rounds.len(), MAX_ROUNDS);
        assert_eq!(object.rounds[0].id, "rout", "a round still out is kept");
        assert_eq!(object.rounds.last().unwrap().id, format!("r{}", MAX_ROUNDS + 2));
        let (id, found) = round_by_undo(s, "p", "u-1").unwrap();
        assert_eq!((id.as_str(), found.owner), (saved.id.as_str(), Some(Owner::Desktop { project: "p".into() })));
        assert!(round_by_undo(s, "p", "u-2").is_none());
        // The owner never reaches a client.
        let view = client_view(&object);
        assert!(view["rounds"].as_array().unwrap().iter().all(|r| r.get("owner").is_none()));
        assert_eq!(view["rounds"][0]["state"], "out");
        assert!(view.get("ended").is_none());
    }

    #[test]
    fn a_round_with_a_conflicting_change_is_still_recorded() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        save(s, "p", &paper(), Some(1), pages(vec![(1, page(vec![ink(1.0), ink(9.0)]))])).unwrap();
        let moved = MarkupChange { pages: [(1, None)].into_iter().collect(), sent_pages: [(1, page(vec![ink(1.0)]))].into_iter().collect(), ..MarkupChange::default() };
        let late = record_round(s, "p", &saved.id, round("r1", RoundState::Out), Some((Some(1), moved.clone()))).unwrap();
        assert!(!late.saved);
        let object = get(s, "p", &saved.id).unwrap().unwrap();
        assert_eq!((object.rounds.len(), object.pages[&1].marks.len(), object.rev), (1, 2, late.rev));
        let ok = record_round(s, "p", &saved.id, round("r2", RoundState::Out), Some((Some(late.rev), moved))).unwrap();
        assert!(ok.saved);
        let object = get(s, "p", &saved.id).unwrap().unwrap();
        assert!(object.pages.is_empty() && object.sent.pages[&1].marks.len() == 1);
    }

    #[test]
    fn ticks_are_kept_once_capped_and_counted_against_the_log() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let file = paper();
        let legacy = [SubmittedPage { n: 2, size: [600.0, 800.0], marks: vec![known_mark(&ink(1.0)).unwrap(), known_mark(&ink(30.0)).unwrap()] }];
        let rec = record_legacy_submit(s, "p", &file, &legacy, round("r1", RoundState::Out)).unwrap();
        assert_eq!(add_ticks(s, "p", &rec.id, "r1", &[(2, 1), (2, 2), (2, 1)], "t1").unwrap(), 2);
        assert_eq!(add_ticks(s, "p", &rec.id, "r1", &[(2, 1)], "t1").unwrap(), 0, "a tick already there");
        add_ticks(s, "p", &rec.id, "r9", &[(1, 1)], "t2").unwrap();
        add_ticks(s, "p", &rec.id, "r1", &[(2, 3)], "t2").unwrap();
        let object = get(s, "p", &rec.id).unwrap().unwrap();
        assert_eq!((object.ticks.len(), object.ticked()), (4, 2), "only ticks of a logged round's marks count");
        let marks: Vec<(u32, u32)> = (1..=MAX_TICKS as u32 + 5).map(|m| (1, m)).collect();
        add_ticks(s, "p", &rec.id, "r2", &marks, "t1").unwrap();
        let object = get(s, "p", &rec.id).unwrap().unwrap();
        assert_eq!(object.ticks.len(), MAX_TICKS);
        assert_eq!((object.ticks[0].round.as_str(), object.ticks[0].mark), ("r2", 6), "the oldest went");
        let row = summary(&object, None, 3);
        assert_eq!((row.sent, row.unsent, row.asks, row.missing, row.file_name.as_str()), (2, 0, 3, false, "paper.pdf"));
    }

    #[test]
    fn an_old_submit_moves_its_marks_to_the_sent_side_and_logs_them() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let file = paper();
        let saved = save(s, "p", &file, None, pages(vec![(1, page(vec![ink(1.0), ink(40.0)]))])).unwrap();
        let sent = [SubmittedPage { n: 1, size: [600.0, 800.0], marks: vec![known_mark(&ink(1.0)).unwrap()] }];
        let rec = record_legacy_submit(s, "p", &file, &sent, round("r1", RoundState::Out)).unwrap();
        assert_eq!(rec.id, saved.id);
        let object = get(s, "p", &saved.id).unwrap().unwrap();
        assert_eq!(object.pages[&1].marks, vec![ink(40.0)]);
        assert_eq!(object.sent.pages[&1].marks.len(), 1);
        assert_eq!(object.sent.rounds, 1);
        assert_eq!(object.sent.log[0].pages[&1], vec![json!({"at": 0})]);
        assert_eq!(object.rounds[0].id, "r1");
    }

    #[test]
    fn an_unreadable_object_is_an_error_and_never_overwritten() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let saved = save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        let path = s.join("sessions").join("p").join("markups").join(format!("{}.json", saved.id));
        std::fs::write(&path, b"{ not json").unwrap();
        assert!(matches!(get(s, "p", &saved.id), Err(MarkupsError::Io(_))));
        assert!(matches!(save(s, "p", &paper(), Some(1), pages(vec![(2, page(vec![ink(1.0)]))])), Err(MarkupsError::Io(_))));
        assert!(matches!(finish(s, "p", &saved.id), Err(MarkupsError::Io(_))));
        assert_eq!(std::fs::read(&path).unwrap(), b"{ not json");
        assert!(list(s, "p").unwrap().is_empty(), "left out of the list, left alone");
        assert!(path.exists());
    }

    #[test]
    fn reserved_scopes_and_bad_handles_are_refused() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        for project in ["root", "assistant", " Assistant", ""] {
            assert_eq!(save(s, project, &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])), Err(MarkupsError::Project), "{project:?}");
            assert_eq!(list(s, project), Err(MarkupsError::Project));
        }
        for bad in ["mk-1234567", "mk-123456789", "mk-ABCDEF12", "mk-../../x", "../mk-12345678", "12345678"] {
            assert!(!valid_handle(bad), "{bad}");
            assert_eq!(get(s, "p", bad), Ok(None));
        }
        assert!(valid_handle(&mint_handle()));
    }

    #[test]
    fn the_open_cap_refuses_a_new_object() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let dir = open_dir(s, "p").unwrap();
        std::fs::create_dir_all(&dir).unwrap();
        let mut index = Index { v: 1, open: BTreeMap::new() };
        for n in 0..MAX_OPEN {
            index.open.insert(format!("files:f{n}.pdf"), format!("mk-{n:08x}"));
        }
        std::fs::write(dir.join(INDEX_FILE), serde_json::to_vec(&index).unwrap()).unwrap();
        assert_eq!(save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])), Err(MarkupsError::Full));
        assert_eq!(MarkupsError::Full.code(), "markups_full");
    }

    #[test]
    fn an_outbox_copy_with_a_recorded_source_is_its_files_object() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        std::fs::create_dir_all(root.join("docs")).unwrap();
        std::fs::write(root.join("docs").join("paper.pdf"), b"%PDF-1.4\n").unwrap();
        let ob = root.join(outbox::OUTBOX_DIR);
        std::fs::create_dir_all(&ob).unwrap();
        std::fs::write(ob.join("20261216-120000-paper.pdf"), b"%PDF-1.4\n").unwrap();
        std::fs::write(ob.join(".20261216-120000-paper.pdf.src"), "docs/paper.pdf\n").unwrap();
        std::fs::write(ob.join("20261216-120001-gone.pdf"), b"%PDF-1.4\n").unwrap();
        std::fs::write(ob.join(".20261216-120001-gone.pdf.src"), "docs/gone.pdf\n").unwrap();
        std::fs::write(ob.join("20261216-120002-plain.png"), b"\x89PNG").unwrap();
        let copy = ResolvedSource::Outbox("20261216-120000-paper.pdf".into());
        assert_eq!(identity(root, &copy), paper());
        let gone = ResolvedSource::Outbox("20261216-120001-gone.pdf".into());
        assert_eq!(identity(root, &gone), FileRef::Outbox("20261216-120001-gone.pdf".into()), "its file is gone");
        let plain = ResolvedSource::Outbox("20261216-120002-plain.png".into());
        assert_eq!(identity(root, &plain), FileRef::Outbox("20261216-120002-plain.png".into()));
        assert_eq!(identity(root, &ResolvedSource::Files("docs/paper.pdf".into())), paper());
        // One object for the copy and the file.
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let a = save(s, "p", &identity(root, &copy), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap();
        assert_eq!(find(s, "p", &paper()).unwrap().unwrap().id, a.id);
        let outboxed = FileRef::Outbox("20261216-120002-plain.png".into());
        assert_eq!((outboxed.rel(), outboxed.file_name(), outboxed.kind()), (format!("{}/20261216-120002-plain.png", outbox::OUTBOX_DIR), "plain.png".into(), Kind::Image));
        let row = summary(&find(s, "p", &paper()).unwrap().unwrap(), Some(root), 0);
        assert!(!row.missing);
        std::fs::remove_file(root.join("docs").join("paper.pdf")).unwrap();
        assert!(summary(&find(s, "p", &paper()).unwrap().unwrap(), Some(root), 0).missing, "a missing file is listed as such");
    }

    #[test]
    fn ensure_makes_an_empty_object_once() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        let id = ensure(s, "p", &paper(), None).unwrap();
        assert_eq!(ensure(s, "p", &paper(), None).unwrap(), id);
        let object = get(s, "p", &id).unwrap().unwrap();
        assert!(object.is_empty() && object.rev == 0);
        // Its first saved mark goes into it.
        assert_eq!(save(s, "p", &paper(), None, pages(vec![(1, page(vec![ink(1.0)]))])).unwrap().id, id);
        assert_eq!(serde_json::to_value(&object.file).unwrap(), json!({"files": "docs/paper.pdf"}));
    }
}
