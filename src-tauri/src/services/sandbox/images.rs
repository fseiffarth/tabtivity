//! The images behind project containers: when a Dockerfile spec is built, and
//! what is removed again.
//!
//! A built image carries two labels, the project id and a hash of the build
//! inputs ([`inputs_hash`]); a container create builds only when the project's
//! tag does not carry both ([`needs_build`]).
//!
//! **What may be removed** is decided by a list of the image ids this app saw
//! under a project's tag (`<state_dir>/sandbox-images.json`), never by a label
//! query: an image a user builds `FROM` one of ours inherits its labels, but
//! its id is not on the list. A listed image goes only once it has no tag at
//! all, and never by force ([`sweep`]).

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Output;
use std::sync::{Arc, Mutex, OnceLock, TryLockError};
use std::time::Duration;

use app_core::sync::LockExt;
use sha2::{Digest, Sha256};

use super::{docker, Engine};
use crate::schema::project::SandboxSpec;
use crate::storage;

/// Removes a container with its **anonymous** volumes: `-v` leaves named
/// volumes and bind mounts alone, in Docker and in Podman.
pub(super) const RM_CONTAINER: [&str; 3] = ["rm", "-f", "-v"];

const PROJECT_LABEL: &str = concat!(crate::app_slug!(), ".image.project");
const INPUTS_LABEL: &str = concat!(crate::app_slug!(), ".image.inputs");

/// Bounds on what is read out of the (attacker-controlled) project folder.
const MAX_INPUT_BYTES: u64 = 4 << 20;
const MAX_TOTAL_BYTES: u64 = 16 << 20;
const MAX_SOURCES: usize = 64;
/// The most entries listed under one named folder or pattern.
const MAX_LISTED: usize = 4096;

/// The most ids remembered per project.
const MAX_REMEMBERED: usize = 64;

/// The longest an image inspect or removal may take.
const IMAGE_LIMIT: Duration = Duration::from_secs(30);

/// The engine, bounded: its output, or why there is none (including the limit).
pub(super) fn docker_within(args: &[&str], limit: Duration) -> std::io::Result<Output> {
    let engine = Engine::current();
    let mut command = crate::paths::command_no_window(engine.program());
    command.args(engine.global_args()).args(args);
    crate::paths::output_within(command, limit)
}

// ── Build inputs ──────────────────────────────────────────────────────────

/// What one build input contributes to the hash.
#[derive(Debug)]
enum Input {
    Bytes(Vec<u8>),
    /// Not read: why, plus whatever tells a change apart without reading.
    Skipped(String),
}

/// `path` as a regular file of at most `cap` bytes. Never waits on a FIFO and
/// never follows a link at the last component.
fn read_regular(path: &Path, cap: u64) -> Input {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return Input::Skipped("missing".into());
    };
    if meta.is_dir() {
        return Input::Skipped("directory".into());
    }
    if !meta.is_file() {
        return Input::Skipped("special".into());
    }
    let too_big = |len: u64| {
        let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
        Input::Skipped(format!("large {len} {}", modified.map_or(0, |d| d.as_nanos())))
    };
    if meta.len() > cap {
        return too_big(meta.len());
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut bytes = Vec::new();
    let read = options.open(path).and_then(|file| {
        if !file.metadata()?.is_file() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        file.take(cap + 1).read_to_end(&mut bytes)
    });
    match read {
        Ok(_) if bytes.len() as u64 > cap => too_big(bytes.len() as u64),
        Ok(_) => Input::Bytes(bytes),
        Err(_) => Input::Skipped("unreadable".into()),
    }
}

/// Add what tells a change in `path` apart without reading it: each file's
/// path below the first folder, size and time. Links are named, never followed.
/// `false` once there are more than [`MAX_LISTED`].
fn list_tree(path: &Path, shown: &str, out: &mut Vec<String>) -> bool {
    let mut open = vec![(path.to_path_buf(), shown.to_string())];
    while let Some((path, shown)) = open.pop() {
        if out.len() + open.len() >= MAX_LISTED {
            return false;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            for entry in std::fs::read_dir(&path).into_iter().flatten().flatten() {
                if out.len() + open.len() >= MAX_LISTED {
                    return false;
                }
                open.push((entry.path(), format!("{shown}/{}", entry.file_name().to_string_lossy())));
            }
        } else if meta.is_file() {
            let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
            out.push(format!("{shown}\0{}\0{}", meta.len(), modified.map_or(0, |d| d.as_nanos())));
        } else {
            let target = std::fs::read_link(&path).unwrap_or_default();
            out.push(format!("{shown}\0link\0{}", target.to_string_lossy()));
        }
    }
    true
}

fn listing(paths: &[(PathBuf, String)]) -> Input {
    let mut out = Vec::new();
    if !paths.iter().all(|(path, shown)| list_tree(path, shown, &mut out)) {
        // Too many to follow: untracked, like the whole context.
        return Input::Skipped("many".into());
    }
    out.sort();
    Input::Skipped(format!("listed\n{}", out.join("\n")))
}

/// `*` and `?` in one file name, as Docker matches them.
fn wildcard(pattern: &[char], name: &[char]) -> bool {
    let (mut p, mut n, mut star) = (0, 0, None);
    while n < name.len() {
        if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, n));
            p += 1;
        } else if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if let Some((at, from)) = star {
            star = Some((at, from + 1));
            p = at + 1;
            n = from + 1;
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

/// What `source` names in the context, confined to `root` (canonical): a file's
/// bytes, or the listing of a folder or of a pattern's matches. Links are
/// resolved first, and a path that ends up outside is never read.
fn read_source(root: &Path, source: &str, cap: u64) -> Input {
    let mut relative = PathBuf::new();
    // A leading `/` in a COPY source means the context root.
    for part in Path::new(source.trim_start_matches('/')).components() {
        match part {
            Component::Normal(part) => relative.push(part),
            Component::CurDir => {}
            _ => return Input::Skipped("outside".into()),
        }
    }
    if relative.as_os_str().is_empty() {
        return Input::Skipped("directory".into());
    }
    // A pattern is looked up in its folder (`copy_sources` allows it only in
    // the last part).
    let pattern = relative.file_name().and_then(|n| n.to_str()).filter(|n| n.contains(['*', '?'])).map(str::to_string);
    if pattern.is_some() {
        relative.pop();
    }
    let Ok(resolved) = root.join(relative).canonicalize() else {
        return Input::Skipped("missing".into());
    };
    if crate::paths::enforce_confinement(root, &resolved).is_err() {
        return Input::Skipped("outside".into());
    }
    let Some(pattern) = pattern else {
        return if resolved.is_dir() { listing(&[(resolved, String::new())]) } else { read_regular(&resolved, cap) };
    };
    let pattern: Vec<char> = pattern.chars().collect();
    let mut matches = Vec::new();
    for entry in std::fs::read_dir(&resolved).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if wildcard(&pattern, &name.chars().collect::<Vec<_>>()) {
            matches.push((entry.path(), name));
            if matches.len() > MAX_LISTED {
                return Input::Skipped("many".into());
            }
        }
    }
    listing(&matches)
}

/// The Dockerfile's instructions, continuation lines joined and comments
/// dropped.
fn instructions(dockerfile: &str) -> Vec<String> {
    let mut escape = '\\';
    let mut directives = true;
    let mut out = Vec::new();
    let mut open = String::new();
    for line in dockerfile.lines() {
        let line = line.trim();
        if let Some(comment) = line.strip_prefix('#') {
            if let Some((key, value)) = comment.split_once('=').filter(|_| directives) {
                if key.trim().eq_ignore_ascii_case("escape") && value.trim() == "`" {
                    escape = '`';
                }
            } else {
                directives = false;
            }
            continue;
        }
        directives = false;
        if line.is_empty() {
            continue;
        }
        match line.strip_suffix(escape) {
            Some(start) => open.push_str(start),
            None => {
                open.push_str(line);
                out.push(std::mem::take(&mut open));
            }
        }
    }
    if !open.is_empty() {
        out.push(open);
    }
    out
}

/// The files, folders and `*`/`?` patterns named as `COPY`/`ADD` sources, in
/// order, once each and at most `MAX_SOURCES + 1`. Not tracked: variables, URLs,
/// heredocs, `[…]` patterns, a pattern in a folder's name and `--from=`; nor,
/// when read, the whole context (`COPY . .`).
fn copy_sources(dockerfile: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for instruction in instructions(dockerfile) {
        let Some((word, mut rest)) = instruction.split_once(char::is_whitespace) else {
            continue;
        };
        if !word.eq_ignore_ascii_case("copy") && !word.eq_ignore_ascii_case("add") {
            continue;
        }
        let mut from = false;
        rest = rest.trim_start();
        while rest.starts_with("--") {
            let (flag, tail) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            from |= flag.starts_with("--from=");
            rest = tail.trim_start();
        }
        if from {
            continue;
        }
        let mut args: Vec<String> = if rest.starts_with('[') {
            serde_json::from_str(rest).unwrap_or_default()
        } else {
            rest.split_whitespace().map(str::to_string).collect()
        };
        // The last argument is the destination.
        args.pop();
        for source in args {
            let folder = source.trim_end_matches('/').rsplit_once('/').map_or("", |(folder, _)| folder);
            let untracked = source.contains(['[', '$'])
                || folder.contains(['*', '?'])
                || source.contains("://")
                || source.starts_with("git@")
                || source.starts_with("<<");
            if !untracked && !out.contains(&source) {
                out.push(source);
                if out.len() > MAX_SOURCES {
                    return out;
                }
            }
        }
    }
    out
}

/// Hex SHA-256 over everything a change of which should rebuild the image. An
/// input that cannot be read contributes why, so this never fails.
fn inputs_hash(project_dir: &Path, dockerfile: &Path, name: &str) -> String {
    fn add(hash: &mut Sha256, name: &str, input: &Input) {
        let (kind, bytes) = match input {
            Input::Bytes(b) => (b'b', b.as_slice()),
            Input::Skipped(why) => (b's', why.as_bytes()),
        };
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name.as_bytes());
        hash.update([kind]);
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(bytes);
    }
    let root = project_dir.canonicalize().unwrap_or_else(|_| project_dir.to_path_buf());
    let mut hash = Sha256::new();
    let text = read_regular(dockerfile, MAX_INPUT_BYTES);
    add(&mut hash, name, &text);
    let ignores = [".dockerignore".to_string(), ".containerignore".to_string(), format!("{name}.dockerignore")];
    for ignore in &ignores {
        add(&mut hash, ignore, &read_source(&root, ignore, MAX_INPUT_BYTES));
    }
    let Input::Bytes(text) = text else {
        return crate::digest::hex(&hash.finalize());
    };
    let mut left = MAX_TOTAL_BYTES;
    for (index, source) in copy_sources(&String::from_utf8_lossy(&text)).iter().enumerate() {
        if index == MAX_SOURCES {
            add(&mut hash, "", &Input::Skipped("more sources".into()));
            break;
        }
        let input = read_source(&root, source, MAX_INPUT_BYTES.min(left));
        if let Input::Bytes(b) = &input {
            left -= b.len() as u64;
        }
        add(&mut hash, source, &input);
    }
    crate::digest::hex(&hash.finalize())
}

// ── What the engine holds ─────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
struct Image {
    id: String,
    tags: Vec<String>,
    labels: BTreeMap<String, String>,
}

#[derive(Debug)]
enum Looked {
    Found(Image),
    Missing,
    /// The engine did not answer: nothing is concluded from it.
    Unknown,
}

/// Docker and Podman both print an array of image objects. Podman spells ids
/// without the `sha256:` prefix.
fn parse_inspect(stdout: &[u8]) -> Option<Image> {
    let value: serde_json::Value = serde_json::from_slice(stdout).ok()?;
    let image = value.get(0)?;
    let id = image.get("Id")?.as_str()?.trim_start_matches("sha256:").to_string();
    let strings = |v: &serde_json::Value| v.as_str().map(str::to_string);
    // No `RepoTags` key at all is not "no tags": refuse to read it that way.
    let tags = match image.get("RepoTags")? {
        serde_json::Value::Null => Vec::new(),
        tags => tags.as_array()?.iter().map(strings).collect::<Option<_>>()?,
    };
    let labels = image
        .get("Config")
        .and_then(|c| c.get("Labels"))
        .and_then(|l| l.as_object())
        .map(|l| l.iter().filter_map(|(k, v)| Some((k.clone(), strings(v)?))).collect())
        .unwrap_or_default();
    (!id.is_empty()).then_some(Image { id, tags, labels })
}

fn look(reference: &str) -> Looked {
    let Ok(out) = docker_within(&["image", "inspect", reference], IMAGE_LIMIT) else {
        return Looked::Unknown;
    };
    if out.status.success() {
        return parse_inspect(&out.stdout).map_or(Looked::Unknown, Looked::Found);
    }
    let error = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
    if error.contains("no such image") || error.contains("image not known") {
        Looked::Missing
    } else {
        Looked::Unknown
    }
}

fn found(looked: Looked) -> Option<Image> {
    match looked {
        Looked::Found(image) => Some(image),
        Looked::Missing | Looked::Unknown => None,
    }
}

/// Does the project's tag need a build? Not when the image under it was built
/// for this project from these inputs.
fn needs_build(under_tag: Option<&Image>, project_id: &str, hash: &str) -> bool {
    let label = |image: &Image, key: &str, want: &str| image.labels.get(key).is_some_and(|v| v == want);
    !under_tag.is_some_and(|i| label(i, PROJECT_LABEL, project_id) && label(i, INPUTS_LABEL, hash))
}

fn build_args(image: &str, dockerfile: &str, context: &str, project_id: &str, hash: &str) -> Vec<String> {
    let project = format!("{PROJECT_LABEL}={project_id}");
    let inputs = format!("{INPUTS_LABEL}={hash}");
    ["build", "-t", image, "-f", dockerfile, "--label", &project, "--label", &inputs, context]
        .map(str::to_string)
        .to_vec()
}

// ── Remembered ids and their removal ──────────────────────────────────────

type Remembered = BTreeMap<String, Vec<String>>;

fn remembered_path() -> PathBuf {
    storage::state_dir().join("sandbox-images.json")
}

/// Add `ids` as the newest, without duplicates, dropping the oldest beyond
/// [`MAX_REMEMBERED`].
fn remember(list: &mut Vec<String>, ids: impl IntoIterator<Item = String>) {
    for id in ids {
        list.retain(|old| *old != id);
        list.push(id);
    }
    let excess = list.len().saturating_sub(MAX_REMEMBERED);
    list.drain(..excess);
}

fn patch_remembered(project_id: &str, patch: impl FnOnce(&mut Vec<String>)) {
    let result = storage::patch_json(&remembered_path(), Remembered::new(), |all| {
        let list = all.entry(project_id.to_string()).or_default();
        patch(list);
        if list.is_empty() {
            all.remove(project_id);
        }
        Ok(())
    });
    if let Err(e) = result {
        eprintln!("project container images: {e}");
    }
}

fn remembered(project_id: &str) -> Vec<String> {
    storage::read_json::<Remembered>(&remembered_path())
        .ok()
        .and_then(|mut all| all.remove(project_id))
        .unwrap_or_default()
}

/// Remove the remembered images that have no tag left, and say which ids can be
/// forgotten (removed now, or gone already). `current` is never touched. An
/// image with a tag, one the engine does not answer for and one it refuses to
/// remove (in use, has children) all stay remembered for a later build.
fn sweep(
    ids: &[String],
    current: Option<&str>,
    look: impl Fn(&str) -> Looked,
    remove: impl Fn(&str) -> bool,
) -> Vec<String> {
    ids.iter()
        .filter(|id| Some(id.as_str()) != current)
        .filter(|id| match look(id) {
            Looked::Missing => true,
            // The inspected id must be the listed one, never a name that
            // happens to resolve.
            Looked::Found(image) => image.tags.is_empty() && image.id == **id && remove(id),
            Looked::Unknown => false,
        })
        .cloned()
        .collect()
}

fn remove_image(reference: &str) -> bool {
    docker_within(&["image", "rm", reference], IMAGE_LIMIT).is_ok_and(|o| o.status.success())
}

fn remove_replaced(project_id: &str, current: Option<&str>) {
    let gone = sweep(&remembered(project_id), current, look, remove_image);
    if !gone.is_empty() {
        patch_remembered(project_id, |list| list.retain(|id| !gone.contains(id)));
    }
}

// ── Building ──────────────────────────────────────────────────────────────

/// One build (and the removals after it) at a time per project. Per project,
/// so a long rebuild holds up nobody else.
fn build_lock(project_id: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(Default::default).lock_ok().entry(project_id.to_string()).or_default().clone()
}

/// Build the Dockerfile spec's image if its inputs changed (or `force`), then
/// remove what that replaced. A failed build removes nothing. The caller holds
/// the project's [`build_lock`].
fn build(project_id: &str, df: &str, project_dir: &str, image: &str, force: bool) -> Result<(), String> {
    let df_path = super::resolve_spec_dockerfile(Path::new(project_dir), df)?;
    let hash = inputs_hash(Path::new(project_dir), &df_path, df);
    let before = found(look(image));
    if !force && !needs_build(before.as_ref(), project_id, &hash) {
        // An image that was in use when it was replaced goes now.
        remove_replaced(project_id, before.as_ref().map(|i| i.id.as_str()));
        return Ok(());
    }
    let args = build_args(image, &df_path.to_string_lossy(), project_dir, project_id, &hash);
    let out = docker(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
    if !out.status.success() {
        return Err(format!("Project container: building '{df}' failed: {}", super::stderr_tail(&out)));
    }
    let after = found(look(image)).map(|i| i.id);
    patch_remembered(project_id, |list| remember(list, before.map(|i| i.id).into_iter().chain(after.clone())));
    remove_replaced(project_id, after.as_deref());
    Ok(())
}

/// Make the image runnable: build it from the project's in-repo Dockerfile when
/// the spec says so, otherwise require it to already exist locally.
pub(super) fn ensure_image(
    project_id: &str,
    spec: Option<&SandboxSpec>,
    project_dir: &str,
    image: &str,
) -> Result<(), String> {
    if let Some(df) = spec.and_then(|s| s.dockerfile.as_deref()) {
        let lock = build_lock(project_id);
        let _held = match lock.try_lock() {
            Ok(held) => held,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            // A rebuild is running, and the caller holds the lock every
            // project's create shares: start from the image there is rather
            // than making them all wait.
            Err(TryLockError::WouldBlock) if super::image_exists(image) => return Ok(()),
            Err(TryLockError::WouldBlock) => lock.lock_ok(),
        };
        return build(project_id, df, project_dir, image, false);
    }
    if super::image_exists(image) {
        return Ok(());
    }
    Err(format!(
        "Project container: image '{image}' not found. Toggle the container off and on again \
         to get a one-click build, or provide the image yourself (`docker build -t {image} \
         docker/agent-sandbox` from the {app} repo, or `docker pull` for a registry image).", app = crate::brand::DISPLAY
    ))
}

/// Build the project's Dockerfile image now, whether or not its inputs
/// changed. A running container is left alone; the next one uses the new image.
pub fn rebuild_image_blocking(project_id: &str) -> Result<(), String> {
    let refuse = |why: &str| Err(format!("Project container: {why}"));
    let Some(project_dir) = super::project_dir_for(project_id) else {
        return refuse("this project is unknown or has no folder.");
    };
    if crate::services::remote::remote_target_for(project_id).is_some() {
        return refuse("a remote project has no container.");
    }
    let spec = super::sandbox_spec_for(project_id).filter(|s| s.enabled);
    let Some(spec) = spec else {
        return refuse("the container is not turned on for this project.");
    };
    let Some(df) = spec.dockerfile.as_deref() else {
        return refuse("this project has no Dockerfile; its container uses a ready-made image.");
    };
    if !super::containers_allowed() {
        return refuse("containers are switched off on this server.");
    }
    super::preflight_docker()?;
    super::preflight_daemon()?;
    let lock = build_lock(project_id);
    let _held = lock.lock_ok();
    build(project_id, df, &project_dir, &super::image_for(project_id, Some(&spec)), true)
}

/// The tag a Dockerfile spec's build gets, never the shared default or a chosen
/// image.
fn project_tag(project_id: &str) -> String {
    let spec = SandboxSpec { dockerfile: Some(String::new()), ..Default::default() };
    super::image_for(project_id, Some(&spec))
}

/// Was an image built for this project: by its spec, or `listed` from before
/// the spec moved to a ready-made image.
fn was_built(sandbox: Option<&serde_json::Value>, listed: bool) -> bool {
    listed || sandbox.and_then(|s| s.get("dockerfile")).is_some_and(|d| d.is_string())
}

/// Does nothing start a container from the project's own image any more: the
/// project is gone (deleted or archived; a restored one builds it again), its
/// container is off, or its spec names a ready-made image. An unreadable
/// registry is no evidence.
fn is_unused(project_id: &str) -> bool {
    crate::services::project_registry::read_projects_list()
        .is_ok_and(|list| !list.iter().any(|p| p.id == project_id && builds_an_image(p.extra.get("sandbox"))))
}

fn builds_an_image(sandbox: Option<&serde_json::Value>) -> bool {
    was_built(sandbox, false) && sandbox.and_then(|s| s.get("enabled")).and_then(|e| e.as_bool()) == Some(true)
}

/// Start-up: retry what could not be removed when it was replaced, or when its
/// project was deleted (in use, or the engine was stopped).
pub(super) fn sweep_remembered() {
    let Ok(all) = storage::read_json::<Remembered>(&remembered_path()) else {
        return;
    };
    for project_id in all.keys() {
        let lock = build_lock(project_id);
        let Ok(_held) = lock.try_lock() else {
            continue;
        };
        if is_unused(project_id) {
            remove_image(&project_tag(project_id));
        }
        remove_replaced(project_id, None);
    }
}

/// A project was deleted, archived or taken off the list: remove its container
/// and the image built for it, `sandbox` being its entry's spec. Returns at
/// once and never fails: the engine may be absent, stopped or slow, and the
/// caller waits for none of it. What stays listed is retried at the next start
/// ([`sweep_remembered`]).
pub fn forget_project_image(project_id: &str, sandbox: Option<&serde_json::Value>) {
    drop_image(project_id, sandbox, true);
}

/// The project's container was turned off or moved to a ready-made image: the
/// image built for it goes. A container still running tabs keeps it, until that
/// container comes down ([`super::down_for_project`]).
pub fn release_project_image(project_id: &str, sandbox: Option<&serde_json::Value>) {
    if !builds_an_image(sandbox) {
        drop_image(project_id, sandbox, false);
    }
}

fn drop_image(project_id: &str, sandbox: Option<&serde_json::Value>, with_container: bool) {
    if !was_built(sandbox, !remembered(project_id).is_empty()) {
        return;
    }
    if !crate::paths::binary_on_path(Engine::current().program()) {
        return;
    }
    let project_id = project_id.to_string();
    std::thread::spawn(move || {
        if with_container && is_unused(&project_id) {
            super::down_for_project(&project_id);
        }
        let lock = build_lock(&project_id);
        let _held = lock.lock_ok();
        // Turned on or restored again meanwhile.
        if !is_unused(&project_id) {
            return;
        }
        // By tag and without force: any other tag, and a container, keeps it.
        remove_image(&project_tag(&project_id));
        remove_replaced(&project_id, None);
    });
}

#[cfg(test)]
mod tests;
