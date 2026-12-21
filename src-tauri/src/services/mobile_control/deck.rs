//! The phone's **deck editor** (`docs/phone_deck_plan.md`): a deck sidecar
//! (`*.tabdeck.json`, older `*.eldeck.json`) of a project read and saved by
//! the phone, and the clicker's talk rows.
//!
//! Pure logic with no `HostState`, like `remarks.rs`; the routes are
//! `host/decks.rs`. Narrow by construction, because a save overwrites an
//! existing project file:
//!
//! - **Two switches**: the desktop's `deck_presenter` experiment ([`decks_open`],
//!   with the browser switch) opens the read and the editor; the write also
//!   needs **Phone may add files to projects** and a folder that takes
//!   uploads (checked by the route, `uploads.rs`).
//! - **Deck files only**: a non-empty stem and a deck suffix ([`is_deck_name`]),
//!   no hidden segment, a body that is a JSON object with a numeric `version`
//!   and a `slides` array, and at most [`MAX_DECK`] bytes. It never creates a
//!   file.
//! - **Compare-and-swap on content**: [`read`] answers `version`, the SHA-256 of
//!   the bytes it read; [`save`] refuses with [`DeckError::Changed`] unless the
//!   file's bytes still hash to the version the phone names, and checks the
//!   length and mtime on the open descriptor again right before it writes.
//! - **In place, no links**: the file is reached by the browser's
//!   [`ProjectDir`] walk and opened with its refusals (a link or a non-regular
//!   file is `NotFound`); the write empties the same descriptor and writes it,
//!   and a failed write puts the old bytes back. No temp file, no rename: the
//!   deck is a tracked text file, so git is the second undo.
//!
//! Assets leave as sealed rows only ([`read`]): the base PDF and the images the
//! deck's objects name, resolved here against the deck's own folder
//! ([`resolve`]), never as a path.

use std::collections::BTreeMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use super::files::{self, Entry, FilesError, ProjectDir, WriteRefusal};
use super::protocol::MobilePresentTalk;
use super::request_body;
use super::uploads;

/// The largest deck the phone reads or writes. A deck is a few hundred KB at
/// most; past this the phone shows the file as text.
pub const MAX_DECK: usize = 4 * 1024 * 1024;

/// The most distinct image sources one read resolves.
pub const MAX_ASSETS: usize = 64;

/// Every suffix a deck file may carry, current first. The same list as
/// `DECK_SUFFIXES` in `src/lib/viewers/fileUtils.ts` — keep the two in step.
const DECK_SUFFIXES: [&str; 2] = [".tabdeck.json", ".eldeck.json"];

/// The deck's name without its suffix (any case), or `None` when `name` is no
/// deck: `.tabdeck.json` alone (an empty stem) is deliberately not one,
/// as `isDeckFile` has it.
pub fn deck_stem(name: &str) -> Option<&str> {
    let lower = name.to_ascii_lowercase();
    DECK_SUFFIXES
        .iter()
        .find(|suffix| lower.ends_with(**suffix) && name.len() > suffix.len())
        .map(|suffix| &name[..name.len() - suffix.len()])
}

/// Whether `name` is a deck file's name.
pub fn is_deck_name(name: &str) -> bool {
    deck_stem(name).is_some()
}

#[derive(Debug, PartialEq, Eq)]
pub enum DeckError {
    /// The experiment (or the browser) is off.
    Off,
    /// Gone, or a link or not a plain file on the way, or a hidden name.
    NotFound,
    /// Not a deck's name, or not text.
    Unsupported,
    /// The body is not a deck: not a JSON object with a numeric `version` and
    /// a `slides` array, or the phone's version is not a hash.
    Invalid,
    TooLarge,
    /// The file's bytes are not the ones the phone read.
    Changed,
    Io(String),
}

impl DeckError {
    pub fn code(&self) -> &'static str {
        match self {
            DeckError::Off => "decks_off",
            DeckError::NotFound => "file_not_found",
            DeckError::Unsupported => "unsupported",
            DeckError::Invalid => "invalid",
            DeckError::TooLarge => "file_too_large",
            DeckError::Changed => "file_changed",
            DeckError::Io(_) => "deck_failed",
        }
    }
}

/// Whether the phone may open decks: the browser switch (`files::files_open`)
/// **and** the desktop's `deck_presenter` experiment, both read from
/// `settings.json` per call. The flag is a top-level boolean with the rule of
/// `Settings::experimental` (`schema/settings.rs`; a test holds the two
/// together): an explicit value wins, unset is on only for a profile without
/// `experimental_explicit` that has `debug` on, and a value of the wrong type
/// (which fails the typed parse, so reads as off there) closes it.
pub fn decks_open(state_dir: &Path) -> bool {
    files::files_open(state_dir)
        && std::fs::read(state_dir.join("settings.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .is_some_and(|settings| presenter_flag(&settings))
}

fn presenter_flag(settings: &Value) -> bool {
    let flag = |key: &str| -> Option<Option<bool>> {
        match settings.get(key) {
            None | Some(Value::Null) => Some(None),
            Some(Value::Bool(value)) => Some(Some(*value)),
            Some(_) => None,
        }
    };
    let (Some(deck), Some(explicit), Some(debug)) = (flag("deck_presenter"), flag("experimental_explicit"), flag("debug")) else {
        return false;
    };
    deck.unwrap_or_else(|| !explicit.unwrap_or(false) && debug.unwrap_or(false))
}

/// The version of a file's bytes: their SHA-256, 64 lowercase hex digits.
pub fn version_of(bytes: &[u8]) -> String {
    crate::digest::sha256_hex(bytes)
}

/// `rel` (a path `files::unseal` answered) as a deck's folder and leaf, or the
/// refusal: not a deck's name is `Unsupported`, a hidden segment `NotFound`.
fn deck_target(rel: &str) -> Result<(&str, &str), DeckError> {
    if rel.is_empty() || !files::valid_rel(rel) {
        return Err(DeckError::NotFound);
    }
    let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    if !is_deck_name(name) {
        return Err(DeckError::Unsupported);
    }
    Ok((dir, name))
}

fn walk_error(error: FilesError) -> DeckError {
    match error {
        FilesError::Unavailable | FilesError::NotFound => DeckError::NotFound,
        other => DeckError::Io(other.code().to_string()),
    }
}

/// A deck-relative asset path (`base`, an image's `src`) folded against the
/// deck's own folder `dir` (project-relative, `/`-joined, `""` for the root)
/// into a project-relative one, as the desktop's `deckAssets.resolveRel`
/// resolves it. Refuses an absolute path, a drive or stream colon, a
/// backslash, a control character, a hidden segment and anything that climbs
/// above the project root.
pub fn resolve(dir: &str, rel: &str) -> Option<String> {
    if rel.is_empty()
        || rel.len() > 1024
        || rel.starts_with('/')
        || rel.ends_with('/')
        || rel.contains(['\\', ':', '\0'])
        || rel.chars().any(char::is_control)
    {
        return None;
    }
    let mut parts: Vec<&str> = if dir.is_empty() { Vec::new() } else { dir.split('/').collect() };
    for segment in rel.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    let folded = parts.join("/");
    (!folded.is_empty() && files::valid_rel(&folded)).then_some(folded)
}

/// What the phone's read answers: the deck's text and version, its base PDF
/// and the images its objects draw, as sealed rows.
#[derive(Debug, Serialize)]
pub struct DeckRead {
    pub text: String,
    pub version: String,
    pub base: Option<Entry>,
    pub assets: BTreeMap<String, Entry>,
}

/// The bytes of the open file, at most [`MAX_DECK`] of them.
fn read_capped(file: &mut std::fs::File, len: u64) -> Result<Vec<u8>, DeckError> {
    if len > MAX_DECK as u64 {
        return Err(DeckError::TooLarge);
    }
    let mut bytes = Vec::with_capacity(len as usize);
    (&mut *file).take(MAX_DECK as u64 + 1).read_to_end(&mut bytes).map_err(|error| DeckError::Io(error.to_string()))?;
    if bytes.len() > MAX_DECK {
        return Err(DeckError::TooLarge);
    }
    Ok(bytes)
}

/// The distinct `src` of the deck's image objects, in slide order, at most
/// [`MAX_ASSETS`].
fn image_sources(deck: &Value) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    let slides = deck.get("slides").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    for object in slides.iter().filter_map(|slide| slide.get("objects")?.as_array()).flatten() {
        let is_image = object.get("kind").and_then(Value::as_str) == Some("image");
        if let (true, Some(src)) = (is_image, object.get("src").and_then(Value::as_str)) {
            if seen.len() < MAX_ASSETS && !seen.iter().any(|known| known == src) {
                seen.push(src.to_string());
            }
        }
    }
    seen
}

/// Reads the deck `rel` (a path `files::unseal` answered) under `root`, with
/// the rows of its base PDF and images. Blocking.
pub fn read(root: &Path, rel: &str, host_key: &[u8], raw_id: &str) -> Result<DeckRead, DeckError> {
    let (folder, name) = deck_target(rel)?;
    let dir = ProjectDir::open(root, folder).map_err(walk_error)?;
    let (mut file, meta) = match dir.lookup_file(name) {
        Ok(Some(found)) => found,
        Ok(None) | Err(()) => return Err(DeckError::NotFound),
    };
    let bytes = read_capped(&mut file, meta.len())?;
    let version = version_of(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| DeckError::Unsupported)?;

    let mut base = None;
    let mut assets = BTreeMap::new();
    // A text that does not parse still answers: the phone's `parseDeck` says why.
    if let Ok(deck) = serde_json::from_str::<Value>(&text) {
        // `base: null` is the deck's stem + `.pdf` (`pdfPathForDeck`).
        let base_rel = match deck.get("base").and_then(Value::as_str) {
            Some(named) => resolve(folder, named),
            None => deck_stem(name).and_then(|stem| resolve(folder, &format!("{stem}.pdf"))),
        };
        base = base_rel
            .and_then(|rel| files::entry(root, &rel, host_key, raw_id))
            .filter(|entry| entry.kind == "application/pdf");
        for src in image_sources(&deck) {
            let row = resolve(folder, &src)
                .and_then(|rel| files::entry(root, &rel, host_key, raw_id))
                .filter(|entry| entry.kind.starts_with("image/"));
            if let Some(row) = row {
                assets.insert(src, row);
            }
        }
    }
    Ok(DeckRead { text, version, base, assets })
}

/// Checks the phone's body as a deck's text: a JSON object with a numeric
/// `version` and a `slides` array, at most [`MAX_DECK`] bytes.
fn check_body(body: &[u8]) -> Result<(), DeckError> {
    if body.len() > MAX_DECK {
        return Err(DeckError::TooLarge);
    }
    let Ok(Value::Object(deck)) = request_body::parse_json::<Value>(body) else {
        return Err(DeckError::Invalid);
    };
    if !deck.get("version").is_some_and(Value::is_number) || !deck.get("slides").is_some_and(Value::is_array) {
        return Err(DeckError::Invalid);
    }
    Ok(())
}

/// The file operations a replace needs, behind a trait so a test can fail one.
trait Target {
    /// Empties the file, positioned at its start.
    fn clear(&mut self) -> std::io::Result<()>;
    /// Writes `bytes` at the current position and makes them durable.
    fn put(&mut self, bytes: &[u8]) -> std::io::Result<()>;
}

impl Target for std::fs::File {
    fn clear(&mut self) -> std::io::Result<()> {
        self.seek(SeekFrom::Start(0))?;
        self.set_len(0)
    }

    fn put(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.write_all(bytes)?;
        self.sync_data()
    }
}

/// Writes `new` over the file that holds `old`; a failure puts `old` back.
fn replace(target: &mut impl Target, old: &[u8], new: &[u8]) -> Result<(), DeckError> {
    let Err(error) = target.clear().and_then(|()| target.put(new)) else {
        return Ok(());
    };
    // Cut back to the file as it was: half a deck on disk would be a deck the
    // desktop cannot read.
    let restored = target.clear().and_then(|()| target.put(old));
    Err(DeckError::Io(match restored {
        Ok(()) => error.to_string(),
        Err(again) => format!("{error}; restoring the old bytes: {again}"),
    }))
}

/// Saves `body` over the deck `rel` (a path `files::unseal` answered) under
/// `root`, provided its bytes still hash to `expect` (the `version` the phone
/// read). Answers the new version. Blocking: reads and writes up to
/// [`MAX_DECK`] bytes. The route has checked the switches and the folder.
pub fn save(root: &Path, rel: &str, expect: &str, body: &[u8]) -> Result<String, DeckError> {
    check_body(body)?;
    if expect.len() != 64 || !expect.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(DeckError::Invalid);
    }
    let (folder, name) = deck_target(rel)?;
    // The folder takes uploads, as the route checked (no dot segment): here
    // again, so no caller can write into `.github` or `.cargo`.
    if !uploads::accepts(folder) {
        return Err(DeckError::NotFound);
    }
    let dir = ProjectDir::open(root, folder).map_err(walk_error)?;
    let mut file = match dir.open_existing_for_update(name) {
        Ok(Some(file)) => file,
        Ok(None) | Err(WriteRefusal::Link) | Err(WriteRefusal::NotFile) => return Err(DeckError::NotFound),
        Err(WriteRefusal::Io(error)) => return Err(DeckError::Io(error.to_string())),
    };
    let meta = file.metadata().map_err(|error| DeckError::Io(error.to_string()))?;
    let old = read_capped(&mut file, meta.len())?;
    if !version_of(&old).eq_ignore_ascii_case(expect) {
        return Err(DeckError::Changed);
    }
    // Written since our read? Refuse rather than write over it.
    let now = file.metadata().map_err(|error| DeckError::Io(error.to_string()))?;
    if now.len() != old.len() as u64 || now.modified().ok() != meta.modified().ok() {
        return Err(DeckError::Changed);
    }
    if old != body {
        replace(&mut file, &old, body)?;
    }
    Ok(version_of(body))
}

/// The most talks one answer lists.
const MAX_TALKS: usize = 8;
/// The longest speaker notes the phone is handed.
const MAX_NOTES: usize = 8 * 1024;
const MAX_TALK_NAME: usize = 255;
/// Counters the window sends are bounded here so the phone never draws a
/// nonsense number.
const MAX_COUNT: u32 = 100_000;

/// Whether `id` has the shape of a talk id the window mints (a UUID, or any
/// short run of letters, digits, `-` and `_`).
pub fn valid_talk_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A control character other than a line break or tab.
fn stray(c: char) -> bool {
    c.is_control() && !matches!(c, '\n' | '\t')
}

/// One talk row as the window sent it, forced into shape: the id checked, the
/// name cut to a leaf, the notes stripped of control characters and capped,
/// the counters bounded. `None` for a row the phone must not see.
pub fn clean_talk(mut talk: MobilePresentTalk) -> Option<MobilePresentTalk> {
    if !valid_talk_id(&talk.id) {
        return None;
    }
    // A leaf name only: nothing path-shaped crosses even if the window sent one.
    let leaf = talk.name.rsplit(['/', '\\']).next().unwrap_or_default();
    talk.name = leaf.chars().filter(|c| !c.is_control()).take(MAX_TALK_NAME).collect();
    let mut notes: String = talk.notes.chars().filter(|c| !stray(*c)).collect();
    if notes.len() > MAX_NOTES {
        let mut cut = MAX_NOTES;
        while !notes.is_char_boundary(cut) {
            cut -= 1;
        }
        notes.truncate(cut);
    }
    talk.notes = notes;
    for count in [&mut talk.slide, &mut talk.total, &mut talk.step, &mut talk.steps, &mut talk.stop] {
        *count = (*count).min(MAX_COUNT);
    }
    talk.overlay = talk.overlay.map(|count| count.min(MAX_COUNT));
    talk.overlays = talk.overlays.map(|count| count.min(MAX_COUNT));
    Some(talk)
}

/// The window's talk rows after [`clean_talk`], at most [`MAX_TALKS`].
pub fn clean_talks(talks: Vec<MobilePresentTalk>) -> Vec<MobilePresentTalk> {
    talks.into_iter().filter_map(clean_talk).take(MAX_TALKS).collect()
}

/// A talk's deck as project-relative components, when its path lies inside
/// `root` (both resolved, so a link or a `..` cannot pass for another file).
fn talk_rel(root: &Path, path: &str) -> Option<Vec<String>> {
    let root = root.canonicalize().ok()?;
    let file = Path::new(path).canonicalize().ok()?;
    let rel = file.strip_prefix(&root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|part| match part {
            std::path::Component::Normal(name) => name.to_str().map(str::to_owned),
            _ => None,
        })
        .collect::<Option<_>>()?;
    (!parts.is_empty()).then_some(parts)
}

/// Which talks the phone sees, told apart. `open` is the project-relative
/// path of the deck the phone has open (from its files token): only talks of
/// that very file are kept, so two `talk.tabdeck.json` in different folders
/// are never confused (a window that sends no path is matched by leaf name).
/// Without `open` (the project screen's card) every talk stays, and talks
/// sharing a name get their folder's leaf as `folder`. The path itself is
/// dropped from every row: it never reaches the phone.
pub fn place_talks(root: &Path, talks: Vec<MobilePresentTalk>, open: Option<&str>) -> Vec<MobilePresentTalk> {
    let want: Option<Vec<&str>> = open.map(|rel| rel.split(['/', '\\']).filter(|part| !part.is_empty()).collect());
    // `rel`: `None` = the window sent no path (an older one); `Some(None)` = a
    // path outside the project, which matches no file of it.
    let placed: Vec<(MobilePresentTalk, Option<Vec<String>>)> = talks
        .into_iter()
        .filter_map(|mut talk| {
            let rel = talk.path.take().map(|path| talk_rel(root, &path));
            talk.folder = None;
            let keep = match (&want, &rel) {
                (None, _) => true,
                (Some(want), Some(Some(rel))) => rel.iter().map(String::as_str).eq(want.iter().copied()),
                (Some(_), Some(None)) => false,
                (Some(want), None) => want.last().is_some_and(|leaf| *leaf == talk.name),
            };
            keep.then(|| (talk, rel.flatten()))
        })
        .collect();
    let shared = |name: &str| placed.iter().filter(|(talk, _)| talk.name == name).count() > 1;
    let folders: Vec<Option<String>> = placed
        .iter()
        .map(|(talk, rel)| {
            if !shared(&talk.name) {
                return None;
            }
            let rel = rel.as_ref()?;
            let parent = rel.len().checked_sub(2).map_or("", |at| rel[at].as_str());
            Some(parent.chars().filter(|c| !c.is_control()).take(MAX_TALK_NAME).collect())
        })
        .collect();
    placed
        .into_iter()
        .zip(folders)
        .map(|((mut talk, _), folder)| {
            talk.folder = folder;
            talk
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const KEY: &[u8] = b"a-host-key-for-the-deck-tests";
    const RAW: &str = "raw-project-id";

    fn deck_json(slides: usize) -> String {
        let slide = serde_json::json!({ "id": "s", "anchor": { "page": 1 }, "objects": [], "notes": "" });
        format!("{}\n", serde_json::json!({ "version": 1, "base": null, "slides": vec![slide; slides] }))
    }

    fn project() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("talks")).unwrap();
        (dir, root)
    }

    fn deck_at(root: &Path, rel: &str, text: &str) -> String {
        let path = rel.split('/').fold(root.to_path_buf(), |path, part| path.join(part));
        fs::write(path, text).unwrap();
        version_of(text.as_bytes())
    }

    fn listing(root: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(root.join("talks")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR-body";

    // --- names and flags ---------------------------------------------------

    #[test]
    fn a_deck_is_a_stem_and_a_deck_suffix_in_any_case() {
        for ok in ["a.tabdeck.json", "talk.eldeck.json", "A.TabDeck.JSON", "x.y.tabdeck.json", "ünï.tabdeck.json"] {
            assert!(is_deck_name(ok), "{ok}");
        }
        for bad in [".tabdeck.json", ".eldeck.json", "tabdeck.json", "a.tabdeck.json.bak", "a.json", "a.tabdeck", "", "a.tabdeck.jso"] {
            assert!(!is_deck_name(bad), "{bad}");
        }
        assert_eq!(deck_stem("Talk.TABDECK.json"), Some("Talk"));
    }

    /// The raw-JSON gate and `Settings::deck_presenter` are one rule.
    #[test]
    fn the_raw_json_gate_agrees_with_the_typed_settings() {
        let dir = tempfile::tempdir().unwrap();
        let agree = |settings: Value| {
            fs::write(dir.path().join("settings.json"), settings.to_string()).unwrap();
            let typed = serde_json::from_value::<crate::schema::Settings>(settings.clone()).map(|s| s.deck_presenter()).unwrap_or(false);
            assert_eq!(decks_open(dir.path()), typed, "{settings}");
            typed
        };
        let states = [None, Some(true), Some(false)];
        let mut opened = 0;
        for flag in states {
            for debug in states {
                for explicit in states {
                    let mut settings = serde_json::Map::new();
                    for (key, value) in [("deck_presenter", flag), ("debug", debug), ("experimental_explicit", explicit)] {
                        if let Some(value) = value {
                            settings.insert(key.into(), value.into());
                        }
                    }
                    settings.insert(crate::brand::MOBILE_HOST_KEY.into(), serde_json::json!({ "project_files": true }));
                    opened += usize::from(agree(settings.into()));
                }
            }
        }
        assert!(opened > 0 && opened < 27, "{opened}");
        // The browser switch is part of it.
        let off = serde_json::json!({ "deck_presenter": true });
        fs::write(dir.path().join("settings.json"), off.to_string()).unwrap();
        assert!(!decks_open(dir.path()));
        // Wrong types close both.
        for bad in [
            serde_json::json!({ "deck_presenter": "yes", crate::brand::MOBILE_HOST_KEY: { "project_files": true } }),
            serde_json::json!({ "deck_presenter": true, "debug": 1, crate::brand::MOBILE_HOST_KEY: { "project_files": true } }),
        ] {
            assert!(!agree(bad));
        }
        fs::remove_file(dir.path().join("settings.json")).unwrap();
        assert!(!decks_open(dir.path()));
    }

    // --- asset paths -------------------------------------------------------

    #[test]
    fn asset_paths_fold_against_the_decks_folder_and_never_climb_out() {
        assert_eq!(resolve("talks", "fig.png").as_deref(), Some("talks/fig.png"));
        assert_eq!(resolve("talks", "./a/./b.png").as_deref(), Some("talks/a/b.png"));
        assert_eq!(resolve("talks/sub", "../fig/x.png").as_deref(), Some("talks/fig/x.png"));
        assert_eq!(resolve("", "x.pdf").as_deref(), Some("x.pdf"));
        assert_eq!(resolve("talks", "../x.png").as_deref(), Some("x.png"), "a figure above the deck, still inside the project");
        for bad in [
            "", "/etc/passwd", "../../outside.png", "../../../x", "..", "../../../x", "C:/x.png", "c:x.png", "a\\b.png",
            "a/.git/b.png", ".env", "a/\0b", "a/\nb", "dir/", "..\\x", "//host/share/x",
        ] {
            assert_eq!(resolve("talks", bad), None, "{bad:?}");
        }
        assert_eq!(resolve("", "../x.png"), None);
        assert_eq!(resolve("talks", &"a/".repeat(600)), None, "too long");
    }

    // --- read --------------------------------------------------------------

    #[test]
    fn a_read_answers_the_text_a_version_and_sealed_rows_for_the_base_and_images() {
        let (_dir, root) = project();
        fs::create_dir_all(root.join("figs")).unwrap();
        fs::write(root.join("talks").join("talk.pdf"), crate::services::mobile_control::markup_pdf::tests::classic_pdf(&[0], false)).unwrap();
        fs::write(root.join("figs").join("a.png"), PNG).unwrap();
        fs::write(root.join("talks").join("notes.txt"), b"not a picture").unwrap();
        let deck = serde_json::json!({ "version": 1, "base": null, "slides": [
            { "id": "s1", "objects": [
                { "kind": "image", "src": "../figs/a.png" },
                { "kind": "image", "src": "../figs/a.png" },
                { "kind": "image", "src": "notes.txt" },
                { "kind": "image", "src": "../../outside.png" },
                { "kind": "image", "src": "missing.png" },
                { "kind": "text", "src": "../figs/a.png", "text": "x" } ] } ] })
        .to_string();
        let version = deck_at(&root, "talks/talk.tabdeck.json", &deck);
        let read = read(&root, "talks/talk.tabdeck.json", KEY, RAW).unwrap();
        assert_eq!((read.text.as_str(), read.version.as_str()), (deck.as_str(), version.as_str()));
        let base = read.base.expect("base: null is the stem + .pdf");
        assert_eq!((base.name.as_str(), base.kind), ("talk.pdf", "application/pdf"));
        assert_eq!(read.assets.keys().collect::<Vec<_>>(), ["../figs/a.png"], "only the picture the browser would list");
        let row = &read.assets["../figs/a.png"];
        assert_eq!((row.name.as_str(), row.kind), ("a.png", "image/png"));
        assert_eq!(files::unseal(KEY, RAW, &row.token).as_deref(), Some("figs/a.png"), "a sealed row, not a path");
        let shown = serde_json::to_string(&read.assets).unwrap();
        assert!(!shown.contains(root.to_str().unwrap()) && !shown.contains("outside"), "{shown}");
    }

    #[test]
    fn a_named_base_that_is_no_pdf_or_is_missing_answers_none() {
        let (_dir, root) = project();
        fs::write(root.join("talks").join("slides.pdf"), b"%PDF-1.4\n%%EOF\n").unwrap();
        fs::write(root.join("talks").join("fake.pdf"), b"just words").unwrap();
        for (base, found) in [(Some("slides.pdf"), true), (Some("fake.pdf"), false), (Some("gone.pdf"), false), (Some("../../x.pdf"), false), (Some("/etc/hosts"), false), (None, false)] {
            let deck = serde_json::json!({ "version": 1, "base": base, "slides": [] }).to_string();
            deck_at(&root, "talks/a.tabdeck.json", &deck);
            let read = read(&root, "talks/a.tabdeck.json", KEY, RAW).unwrap();
            assert_eq!(read.base.is_some(), found, "{base:?}");
        }
    }

    #[test]
    fn a_text_that_is_no_json_still_answers_and_a_non_deck_is_refused() {
        let (_dir, root) = project();
        let version = deck_at(&root, "talks/broken.tabdeck.json", "{ not json");
        let read = read(&root, "talks/broken.tabdeck.json", KEY, RAW).unwrap();
        assert_eq!((read.text.as_str(), read.version, read.base.is_none(), read.assets.len()), ("{ not json", version, true, 0));
        fs::write(root.join("talks").join("data.json"), b"{}").unwrap();
        assert_eq!(read_err(&root, "talks/data.json"), DeckError::Unsupported);
        assert_eq!(read_err(&root, "talks/.tabdeck.json"), DeckError::Unsupported, "an empty stem is no deck");
        assert_eq!(read_err(&root, "talks/.env.tabdeck.json"), DeckError::NotFound, "hidden by the browser's rule");
        assert_eq!(read_err(&root, "talks/gone.tabdeck.json"), DeckError::NotFound);
        assert_eq!(read_err(&root, ""), DeckError::NotFound);
        assert_eq!(read_err(&root, "talks/../x.tabdeck.json"), DeckError::NotFound);
        assert_eq!(read_err(&root, ".git/x.tabdeck.json"), DeckError::NotFound);
        fs::write(root.join("talks").join("bytes.tabdeck.json"), [0xff, 0xfe, 0xfd]).unwrap();
        assert_eq!(read_err(&root, "talks/bytes.tabdeck.json"), DeckError::Unsupported);
    }

    fn read_err(root: &Path, rel: &str) -> DeckError {
        read(root, rel, KEY, RAW).unwrap_err()
    }

    #[test]
    fn a_deck_over_the_cap_is_too_large_on_read_and_never_written() {
        let (_dir, root) = project();
        let big = "x".repeat(MAX_DECK + 1);
        deck_at(&root, "talks/big.tabdeck.json", &big);
        assert_eq!(read_err(&root, "talks/big.tabdeck.json"), DeckError::TooLarge);
        let version = deck_at(&root, "talks/ok.tabdeck.json", &deck_json(1));
        let mut body = deck_json(1).into_bytes();
        body.extend(std::iter::repeat_n(b' ', MAX_DECK));
        assert_eq!(save(&root, "talks/ok.tabdeck.json", &version, &body), Err(DeckError::TooLarge));
        // A save into a deck that is itself over the cap is refused, too.
        assert_eq!(save(&root, "talks/big.tabdeck.json", &version_of(big.as_bytes()), deck_json(1).as_bytes()), Err(DeckError::TooLarge));
        assert_eq!(fs::read_to_string(root.join("talks").join("ok.tabdeck.json")).unwrap(), deck_json(1));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_neither_read_nor_written_through() {
        let (_dir, root) = project();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("other.tabdeck.json");
        fs::write(&target, deck_json(1)).unwrap();
        std::os::unix::fs::symlink(&target, root.join("talks").join("linked.tabdeck.json")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("talks").join("linked-dir")).unwrap();
        assert_eq!(read_err(&root, "talks/linked.tabdeck.json"), DeckError::NotFound);
        assert_eq!(read_err(&root, "talks/linked-dir/other.tabdeck.json"), DeckError::NotFound);
        let version = version_of(deck_json(1).as_bytes());
        assert_eq!(save(&root, "talks/linked.tabdeck.json", &version, deck_json(2).as_bytes()), Err(DeckError::NotFound));
        assert_eq!(save(&root, "talks/linked-dir/other.tabdeck.json", &version, deck_json(2).as_bytes()), Err(DeckError::NotFound));
        assert_eq!(fs::read_to_string(&target).unwrap(), deck_json(1), "the file the link points at is untouched");
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_image_or_base_is_no_asset() {
        let (_dir, root) = project();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.png"), PNG).unwrap();
        fs::write(outside.path().join("secret.pdf"), b"%PDF-1.4\n%%EOF\n").unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret.png"), root.join("talks").join("a.png")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret.pdf"), root.join("talks").join("a.pdf")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("talks").join("via")).unwrap();
        let deck = serde_json::json!({ "version": 1, "base": null, "slides": [{ "objects": [
            { "kind": "image", "src": "a.png" }, { "kind": "image", "src": "via/secret.png" }] }] })
        .to_string();
        deck_at(&root, "talks/a.tabdeck.json", &deck);
        let read = read(&root, "talks/a.tabdeck.json", KEY, RAW).unwrap();
        assert!(read.base.is_none() && read.assets.is_empty(), "{:?}", read.assets);
    }

    #[test]
    fn at_most_sixty_four_distinct_images_are_resolved() {
        let objects: Vec<Value> = (0..80).map(|n| serde_json::json!({ "kind": "image", "src": format!("i{n}.png") })).collect();
        let deck = serde_json::json!({ "version": 1, "slides": [{ "objects": objects }] });
        assert_eq!(image_sources(&deck).len(), MAX_ASSETS);
    }

    // --- save --------------------------------------------------------------

    #[test]
    fn a_save_with_the_version_it_read_writes_in_place_and_answers_the_new_version() {
        let (_dir, root) = project();
        let version = deck_at(&root, "talks/talk.tabdeck.json", &deck_json(1));
        let new = deck_json(3);
        let saved = save(&root, "talks/talk.tabdeck.json", &version, new.as_bytes()).unwrap();
        assert_eq!(saved, version_of(new.as_bytes()));
        assert_eq!(fs::read_to_string(root.join("talks").join("talk.tabdeck.json")).unwrap(), new);
        // The next save names the new version; the old one is stale now.
        assert_eq!(save(&root, "talks/talk.tabdeck.json", &version, deck_json(2).as_bytes()), Err(DeckError::Changed));
        assert!(save(&root, "talks/talk.tabdeck.json", &saved.to_uppercase(), deck_json(2).as_bytes()).is_ok(), "hex in any case");
        assert_eq!(listing(&root), ["talk.tabdeck.json"], "no temp file, no copy");
    }

    #[test]
    fn a_file_changed_since_the_read_is_left_alone() {
        let (_dir, root) = project();
        let version = deck_at(&root, "talks/talk.tabdeck.json", &deck_json(1));
        // The desktop saved in between.
        fs::write(root.join("talks").join("talk.tabdeck.json"), deck_json(5)).unwrap();
        assert_eq!(save(&root, "talks/talk.tabdeck.json", &version, deck_json(2).as_bytes()), Err(DeckError::Changed));
        assert_eq!(fs::read_to_string(root.join("talks").join("talk.tabdeck.json")).unwrap(), deck_json(5));
        // A version that is no hash is refused before the file is opened.
        for bad in ["", "abc", &"z".repeat(64), &"a".repeat(63)] {
            assert_eq!(save(&root, "talks/talk.tabdeck.json", bad, deck_json(2).as_bytes()), Err(DeckError::Invalid), "{bad:?}");
        }
    }

    #[test]
    fn saving_the_same_bytes_writes_nothing() {
        let (_dir, root) = project();
        let version = deck_at(&root, "talks/talk.tabdeck.json", &deck_json(2));
        let path = root.join("talks").join("talk.tabdeck.json");
        // An hour back, so a write would show in the mtime whatever its resolution.
        let before = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        fs::OpenOptions::new().write(true).open(&path).unwrap().set_modified(before).unwrap();
        let before = fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(save(&root, "talks/talk.tabdeck.json", &version, deck_json(2).as_bytes()), Ok(version));
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), before);
    }

    #[test]
    fn only_a_decks_own_file_can_be_saved_over() {
        let (_dir, root) = project();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        let text = deck_json(1);
        let version = version_of(text.as_bytes());
        for rel in ["talks/data.json", "talks/notes.md", "talks/x.tabdeck.json.bak", "talks/.tabdeck.json", "talks/.eldeck.json", "talks/x.tabdeck"] {
            deck_at(&root, rel, &text);
            assert_eq!(save(&root, rel, &version, deck_json(2).as_bytes()), Err(DeckError::Unsupported), "{rel}");
            assert_eq!(fs::read_to_string(root.join("talks").join(rel.rsplit('/').next().unwrap())).unwrap(), text, "{rel} untouched");
        }
        // Hidden by the browser's rule, and a dot-folder (no upload goes there).
        for rel in [".git/x.tabdeck.json", ".hidden/x.tabdeck.json"] {
            deck_at(&root, rel, &text);
            assert_eq!(save(&root, rel, &version, deck_json(2).as_bytes()), Err(DeckError::NotFound), "{rel}");
            assert_eq!(fs::read_to_string(root.join(rel.split('/').next().unwrap()).join("x.tabdeck.json")).unwrap(), text);
        }
        assert_eq!(save(&root, "talks/../x.tabdeck.json", &version, deck_json(2).as_bytes()), Err(DeckError::NotFound));
        assert_eq!(save(&root, "", &version, deck_json(2).as_bytes()), Err(DeckError::NotFound));
    }

    #[test]
    fn a_save_never_creates_a_file() {
        let (_dir, root) = project();
        let version = version_of(deck_json(1).as_bytes());
        assert_eq!(save(&root, "talks/new.tabdeck.json", &version, deck_json(1).as_bytes()), Err(DeckError::NotFound));
        assert_eq!(save(&root, "nodir/new.tabdeck.json", &version, deck_json(1).as_bytes()), Err(DeckError::NotFound));
        assert!(listing(&root).is_empty());
        assert!(!root.join("nodir").exists());
    }

    #[test]
    fn a_body_that_is_not_a_deck_is_refused_before_the_file_is_opened() {
        let (_dir, root) = project();
        let version = deck_at(&root, "talks/talk.tabdeck.json", &deck_json(1));
        for body in [
            "", "{", "[]", "null", "\"slides\"", "{}", "{\"version\":1}", "{\"slides\":[]}", "{\"version\":\"1\",\"slides\":[]}",
            "{\"version\":1,\"slides\":{}}", "{\"version\":1,\"slides\":null}", "\u{feff}{\"version\":1,\"slides\":[]}",
        ] {
            assert_eq!(save(&root, "talks/talk.tabdeck.json", &version, body.as_bytes()), Err(DeckError::Invalid), "{body:?}");
        }
        assert_eq!(save(&root, "talks/talk.tabdeck.json", &version, &[0xff, 0xfe]), Err(DeckError::Invalid));
        assert!(save(&root, "talks/talk.tabdeck.json", &version, b"{\"version\":1,\"slides\":[]}").is_ok());
        assert_eq!(fs::read_to_string(root.join("talks").join("talk.tabdeck.json")).unwrap(), "{\"version\":1,\"slides\":[]}");
    }

    /// A file whose write fails part-way: the replace puts the old bytes back.
    struct Flaky {
        data: Vec<u8>,
        /// The first `put` writes this many bytes, then fails.
        fail_first_put_after: Option<usize>,
        /// Every `put` fails (the restore too).
        fail_always: bool,
    }

    impl Target for Flaky {
        fn clear(&mut self) -> std::io::Result<()> {
            self.data.clear();
            Ok(())
        }

        fn put(&mut self, bytes: &[u8]) -> std::io::Result<()> {
            if self.fail_always {
                return Err(std::io::Error::other("disk full"));
            }
            if let Some(after) = self.fail_first_put_after.take() {
                self.data.extend_from_slice(&bytes[..after.min(bytes.len())]);
                return Err(std::io::Error::other("disk full"));
            }
            self.data.extend_from_slice(bytes);
            Ok(())
        }
    }

    #[test]
    fn a_failed_write_puts_the_old_bytes_back() {
        let (old, new) = (deck_json(1), deck_json(4));
        let mut flaky = Flaky { data: old.clone().into_bytes(), fail_first_put_after: Some(10), fail_always: false };
        let result = replace(&mut flaky, old.as_bytes(), new.as_bytes());
        assert_eq!(result, Err(DeckError::Io("disk full".into())));
        assert_eq!(flaky.data, old.as_bytes(), "half a deck is never left behind");
        let mut works = Flaky { data: old.clone().into_bytes(), fail_first_put_after: None, fail_always: false };
        assert_eq!(replace(&mut works, old.as_bytes(), new.as_bytes()), Ok(()));
        assert_eq!(works.data, new.as_bytes());
        // A restore that fails too says so.
        let mut dead = Flaky { data: old.clone().into_bytes(), fail_first_put_after: None, fail_always: true };
        let Err(DeckError::Io(why)) = replace(&mut dead, old.as_bytes(), new.as_bytes()) else { panic!("io") };
        assert!(why.contains("restoring"), "{why}");
        assert_eq!(DeckError::Io(why).code(), "deck_failed");
    }

    #[test]
    fn the_real_file_target_empties_and_rewrites_the_same_descriptor() {
        let (_dir, root) = project();
        let path = root.join("talks").join("t.tabdeck.json");
        fs::write(&path, "a long first body that is longer than the second").unwrap();
        let mut file = fs::OpenOptions::new().read(true).write(true).open(&path).unwrap();
        // Read to the end first, as `save` does: the position is not at 0.
        let mut sink = Vec::new();
        file.read_to_end(&mut sink).unwrap();
        replace(&mut file, &sink, b"short").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "short");
    }

    // --- the clicker's rows ------------------------------------------------

    fn talk(id: &str) -> MobilePresentTalk {
        MobilePresentTalk {
            id: id.into(), name: "talk.tabdeck.json".into(), slide: 2, total: 9, step: 1, steps: 3, overlay: Some(1), overlays: Some(2),
            stop: 4, notes: "say hi".into(), black: false, elapsed_ms: 5, paused: false, path: None, folder: None,
        }
    }

    #[test]
    fn same_named_decks_are_told_apart_and_matched_by_file() {
        let (_dir, root) = project();
        fs::create_dir_all(root.join("spring")).unwrap();
        let a = root.join("talks").join("talk.tabdeck.json");
        let b = root.join("spring").join("talk.tabdeck.json");
        fs::write(&a, deck_json(1)).unwrap();
        fs::write(&b, deck_json(1)).unwrap();
        let row = |id: &str, path: &Path| {
            let mut t = talk(id);
            t.path = Some(path.to_string_lossy().into_owned());
            t
        };
        let rows = || vec![row("ta", &a), row("tb", &b)];

        // The card: both, each with its folder, and no path on either.
        let card = place_talks(&root, rows(), None);
        assert_eq!(card.iter().map(|t| t.folder.clone()).collect::<Vec<_>>(), vec![Some("talks".into()), Some("spring".into())]);
        assert!(card.iter().all(|t| t.path.is_none()));
        let wire = serde_json::to_string(&card).unwrap();
        assert!(!wire.contains(root.to_string_lossy().as_ref()) && !wire.contains("\"path\""), "{wire}");

        // The deck view: only the open file's talk.
        let open = place_talks(&root, rows(), Some("spring/talk.tabdeck.json"));
        assert_eq!(open.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), vec!["tb"]);

        // A lone name gets no folder; a path outside the project matches nothing.
        let alone = place_talks(&root, vec![row("ta", &a)], None);
        assert_eq!(alone[0].folder, None);
        let outside = tempfile::tempdir().unwrap();
        let stray = outside.path().join("talk.tabdeck.json");
        fs::write(&stray, deck_json(1)).unwrap();
        assert!(place_talks(&root, vec![row("tx", &stray)], Some("talks/talk.tabdeck.json")).is_empty());

        // A window that sends no path is matched by leaf name.
        let old = place_talks(&root, vec![talk("t0")], Some("talks/talk.tabdeck.json"));
        assert_eq!(old.len(), 1);
    }

    #[test]
    fn a_talk_row_is_forced_into_shape_before_the_phone_sees_it() {
        assert!(clean_talk(talk("0b9e6f9a-1c2d-4e3f-8a4b-5c6d7e8f9a0b")).is_some());
        for bad in ["", "../x", "a b", "a/b", &"x".repeat(65), "tab\t", "id\n"] {
            assert!(clean_talk(talk(bad)).is_none(), "{bad:?}");
        }
        let mut row = talk("t1");
        row.name = "/home/me/proj/talks/talk.tabdeck.json".into();
        row.notes = format!("line one\nline two\t\u{7}\u{1b}[31mred{}", "é".repeat(MAX_NOTES));
        row.total = u32::MAX;
        row.overlays = Some(u32::MAX);
        let clean = clean_talk(row).unwrap();
        assert_eq!(clean.name, "talk.tabdeck.json");
        assert!(clean.notes.starts_with("line one\nline two\t[31mred"), "{:?}", &clean.notes[..30]);
        assert!(clean.notes.len() <= MAX_NOTES && !clean.notes.chars().any(|c| c.is_control() && c != '\n' && c != '\t'));
        assert_eq!((clean.total, clean.overlays), (MAX_COUNT, Some(MAX_COUNT)));
        let mut windows = talk("t2");
        windows.name = "C:\\Users\\me\\talk.tabdeck.json".into();
        assert_eq!(clean_talk(windows).unwrap().name, "talk.tabdeck.json");
        let many: Vec<_> = (0..20).map(|n| talk(&format!("t{n}"))).collect();
        assert_eq!(clean_talks(many).len(), MAX_TALKS);
        assert!(valid_talk_id("0b9e6f9a-1c2d-4e3f-8a4b-5c6d7e8f9a0b") && valid_talk_id("t_1"));
    }
}
