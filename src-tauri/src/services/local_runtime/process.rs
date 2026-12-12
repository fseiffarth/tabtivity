//! Runtimes this app started itself (`docs/local_runtimes_plan.md`, decision 9,
//! Phase 4): the start command of each native kind, the list of what was
//! started, and the teardown that keeps nothing running past a clean quit.
//!
//! **The app manages only what it started.** A runtime that was already
//! answering, or one the user starts later, is never recorded here: `stop`
//! refuses it with a reason and the exit teardown cannot reach it (the same
//! rule as `ollama_client::OwnedServer`, per runtime id instead of one slot).
//!
//! * A **process** kind (llama-server, Lemonade) is spawned from the backend
//!   with `paths::spawn_reaped` — never from a shell tab, whose fence pid
//!   namespace would make the owner gate refuse the listener as `Fenced` — and
//!   recorded **before** the wait for it to answer, so one that came up slowly
//!   is still ours. Its pid is a `trusted_pids` entry of that runtime's owner
//!   gate ([`trusted_pids`]); stopping walks its whole subtree (the llama-server
//!   router runs one child per loaded model, Lemonade a `llama-server` child).
//! * **LM Studio** daemonizes: `lms daemon up` and `lms server start` return and
//!   leave `llmster` running. "Owned" is the app's memory that it brought the
//!   server up (and the daemon too, only if it was down before); stopping runs
//!   `lms server stop` (and `lms daemon down` for a daemon it brought up). No
//!   pid is known, so the owner gate gets none for it: `llmster` descends from
//!   this process, which that gate accepts without being told.
//!
//! **Only a binary this app installed is started.** `find_binary` looks at one
//! place: the runtimes' install root's own folders (`install::install_root_of`,
//! `<state>/local-runtimes/install`; `install::install_dir`), by absolute
//! path. A `llama-server`, `lemond` or `lms` the user installed themselves
//! (their search path, their `~/.lmstudio`) is **connect-only**: never looked
//! up, never started or stopped, answered `not_installed` with the app's own
//! install on offer. The binary then runs on the host (it must own a loopback
//! port and the GPU); that root is written only by a runtime install fence and
//! hidden from every agent fence and agent-CLI install, so no agent and no
//! agent-CLI installer can replace it.
//!
//! Only a loopback address is started, and the bind is always loopback. The
//! port is the saved record's, never a default. Every start argument is built
//! from the record and this module's constants; the renderer sends an id.
//!
//! **A process kind answers only the app** (gap 163): every start draws a fresh
//! random [`RuntimeKey`], handed to the server through its environment (never the
//! argv, which any account's `ps` shows), kept in memory beside the owned entry
//! and nowhere else, sent on the app's own requests ([`runtime_key`],
//! `RuntimeRecord::target`) and written into a runtime agent tab's environment
//! (`launch::prepare_spawn`). Cross-origin requests are off where the server
//! has a switch, and its download cache and config live in the runtime's own
//! folder, never `~/.cache`. LM Studio has no key a command line can set: its
//! server stays keyless, with CORS left off (`docs/context/local_runtimes.md`).

use super::install::{install_dir, install_root_of, runtimes_dir};
use super::{Answer, LocalRuntime, RuntimeKind, RuntimeRecord};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

// ── Codes ──────────────────────────────────────────────────────────────────

/// The binary is nowhere the lookup looks: the UI turns this into an install offer.
pub const WHY_NOT_INSTALLED: &str = "not_installed";
/// A generic OpenAI-compatible server or an oMLX is whatever the user runs: nothing to start.
pub const WHY_NO_START: &str = "no_start";
/// Only `127.0.0.1`, `localhost` and `[::1]` without a path prefix are started.
pub const WHY_NOT_LOCAL_ADDRESS: &str = "not_local_address";
/// Something already answers on the address and this app did not start it.
pub const WHY_ALREADY_RUNNING: &str = "already_running";
/// Stop refused: this run did not start it (the user did, or it is another app's).
pub const WHY_NOT_STARTED_HERE: &str = "not_started_here";
/// A start, stop or download for this runtime is going on.
pub const BUSY: &str = "local_runtime_busy";
/// The process or command did not start, or ended at once.
pub const START_FAILED: &str = "local_runtime_start_failed";
/// It started but did not answer within the wait.
pub const START_TIMEOUT: &str = "local_runtime_start_timeout";
/// The stop command failed; the runtime stays recorded so the exit retries.
pub const STOP_FAILED: &str = "local_runtime_stop_failed";
/// A runtime on a connected machine is never started, installed, updated or
/// asked for its version from here (`docs/remote_runtime_chat_plan.md`
/// decision 13).
pub const REMOTE_NO_PROCESS: &str = "local_runtime_remote_no_process";

/// Refuse process control of a runtime on a connected machine
/// ([`REMOTE_NO_PROCESS`]); a runtime on this computer passes.
pub fn refuse_host_bound(record: &RuntimeRecord) -> Result<(), String> {
    match record.host {
        Some(_) => Err(format!("{REMOTE_NO_PROCESS}: the runtime runs on another machine; it is started and installed there")),
        None => Ok(()),
    }
}

/// Install the program of `record`'s kind ([`super::install::run`]), refused
/// for a runtime on a connected machine. The caller holds the [`Busy`] claim.
pub fn install(record: &RuntimeRecord, emit: &dyn Fn(&str)) -> Result<Answer<()>, String> {
    refuse_host_bound(record)?;
    super::install::run(record.kind, emit)
}

/// Update the program of `record`'s kind ([`super::install::update`]),
/// refused for a runtime on a connected machine. The caller holds the
/// [`Busy`] claim.
pub fn update(record: &RuntimeRecord, emit: &dyn Fn(&str)) -> Result<Answer<()>, String> {
    refuse_host_bound(record)?;
    super::install::update(record.kind, emit)
}

/// The version of the program this app installed for `record`'s kind
/// ([`super::version::installed_version`]), refused for a runtime on a
/// connected machine.
pub fn installed_version(record: &RuntimeRecord) -> Result<Answer<String>, String> {
    refuse_host_bound(record)?;
    super::version::installed_version(record.kind)
}

/// How long a start waits for the runtime to answer.
const READY_WAIT: Duration = Duration::from_secs(30);
const READY_POLL: Duration = Duration::from_millis(250);
/// How long one `lms` command may take.
const LMS_WAIT: Duration = Duration::from_secs(60);
/// The grace a stopped process gets before it is killed.
const STOP_GRACE: Duration = Duration::from_millis(1500);
/// The most of an `lms` command's output kept.
const OUTPUT_KEPT: usize = 2048;

// ── The list of what this run started ──────────────────────────────────────

/// How one runtime came to be running, as this run knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Owned {
    /// A process this run spawned (`spawn_reaped`): its pid is ours and its
    /// subtree walkable. `kind` says whose installed binary it runs, so an
    /// update of that kind waits for it ([`owns_kind`]). `key` is the one the
    /// process demands on every request.
    Process { pid: u32, kind: RuntimeKind, key: RuntimeKey },
    /// LM Studio's server, which `lms` daemonized. `daemon` is whether this run
    /// also brought `llmster` itself up (so stop takes it down again). `home` is
    /// the install root, `HOME` of every `lms` run.
    LmStudio { lms: PathBuf, home: PathBuf, daemon: bool },
}

/// The runtimes this run started, by saved id.
static OWNED: Mutex<Vec<(String, Owned)>> = Mutex::new(Vec::new());
/// Ids with a start, stop or download in flight: a second one is refused.
static BUSY_IDS: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Set when the exit teardown begins ([`shutdown_all`]): no start after it,
/// and a start in flight undoes what it brought up ([`quit_began`]).
static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn quit_began() -> bool {
    QUITTING.load(std::sync::atomic::Ordering::SeqCst)
}

/// Take `id`'s entry out of the list, if it is still there.
fn take(id: &str) -> Option<Owned> {
    let mut list = lock(&OWNED);
    let at = list.iter().position(|(i, _)| i == id)?;
    Some(list.remove(at).1)
}

fn lock<T>(m: &'static Mutex<T>) -> std::sync::MutexGuard<'static, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Record `owned` for `id`, replacing an older entry of the same id.
pub(super) fn remember(id: &str, owned: Owned) {
    let mut list = lock(&OWNED);
    list.retain(|(i, _)| i != id);
    list.push((id.to_string(), owned));
}

/// Whether this run started the runtime `id` and has not stopped it.
pub fn is_owned(id: &str) -> bool {
    lock(&OWNED).iter().any(|(i, _)| i == id)
}

/// The pids the owner gate accepts as `id`'s listener without a namespace
/// test: the process this run spawned for it.
pub fn trusted_pids(id: &str) -> Vec<u32> {
    match lock(&OWNED).iter().find(|(i, _)| i == id) {
        Some((_, Owned::Process { pid, .. })) => vec![*pid],
        _ => Vec::new(),
    }
}

/// The key the runtime `id` this run started demands, if it demands one (a
/// process kind; LM Studio and a runtime the user started have none).
pub fn runtime_key(id: &str) -> Option<RuntimeKey> {
    match lock(&OWNED).iter().find(|(i, _)| i == id) {
        Some((_, Owned::Process { key, .. })) => Some(key.clone()),
        _ => None,
    }
}

/// Forget `id`'s process entry when it is the process `pid` (the waiter thread
/// saw it exit by itself).
fn forget_process(id: &str, pid: u32) {
    lock(&OWNED).retain(|(i, o)| !(i == id && matches!(o, Owned::Process { pid: p, .. } if *p == pid)));
}

/// Whether this run holds a running runtime of `kind`, under any saved id:
/// several saved runtimes of one kind start the one installed binary, so an
/// update of it waits until every one of them is stopped.
pub fn owns_kind(kind: RuntimeKind) -> bool {
    lock(&OWNED).iter().any(|(_, owned)| owned.kind() == kind)
}

impl Owned {
    /// The kind whose installed program this entry runs.
    pub fn kind(&self) -> RuntimeKind {
        match self {
            Owned::Process { kind, .. } => *kind,
            Owned::LmStudio { .. } => RuntimeKind::LmStudio,
        }
    }
}

/// A claim on `id` for the length of a start, stop or download; dropping it
/// frees the id.
#[derive(Debug)]
pub struct Busy(String);

impl Busy {
    /// The claim, or [`BUSY`] when another one holds `id`.
    pub fn claim(id: &str) -> Result<Busy, String> {
        let mut ids = lock(&BUSY_IDS);
        if ids.iter().any(|i| i == id) {
            return Err(format!("{BUSY}: another start, stop or download of this runtime is going on"));
        }
        ids.push(id.to_string());
        Ok(Busy(id.to_string()))
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        lock(&BUSY_IDS).retain(|i| *i != self.0);
    }
}

/// Per kind: the updates in flight, and one entry per start in flight. An
/// update replaces the kind's program and removes its older folders, so no
/// start of that kind (under any id) may run beside it, and it begins only
/// once every start that was running has recorded what it brought up.
static KIND_GATE: Mutex<(Vec<RuntimeKind>, Vec<RuntimeKind>)> = Mutex::new((Vec::new(), Vec::new()));

/// The claim of an update of one kind ([`KindUpdate::claim`]); dropping it
/// lets starts of that kind run again.
#[derive(Debug)]
pub struct KindUpdate(RuntimeKind);

impl KindUpdate {
    /// The claim, or [`BUSY`] while a start or another update of `kind` runs.
    pub fn claim(kind: RuntimeKind) -> Result<KindUpdate, String> {
        let mut gate = lock(&KIND_GATE);
        if gate.0.contains(&kind) {
            return Err(format!("{BUSY}: an update of this runtime's program is going on"));
        }
        if gate.1.contains(&kind) {
            return Err(format!("{BUSY}: a runtime of this kind is being started"));
        }
        gate.0.push(kind);
        Ok(KindUpdate(kind))
    }
}

impl Drop for KindUpdate {
    fn drop(&mut self) {
        lock(&KIND_GATE).0.retain(|k| *k != self.0);
    }
}

/// One start of a kind in flight; refused while that kind is being updated.
struct KindStart(RuntimeKind);

impl KindStart {
    fn claim(kind: RuntimeKind) -> Result<KindStart, String> {
        let mut gate = lock(&KIND_GATE);
        if gate.0.contains(&kind) {
            return Err(format!("{BUSY}: an update of this runtime's program is going on"));
        }
        gate.1.push(kind);
        Ok(KindStart(kind))
    }
}

impl Drop for KindStart {
    fn drop(&mut self) {
        let mut gate = lock(&KIND_GATE);
        if let Some(at) = gate.1.iter().position(|k| *k == self.0) {
            gate.1.remove(at);
        }
    }
}

/// Tests that touch the process-wide list of owned runtimes or the kind gate
/// take this, so `shutdown_with` (which empties the list) or a claimed update
/// never runs under another test. Each holder starts on an empty list and
/// leaves one, so a test that failed half-way takes no other down with it.
#[cfg(test)]
pub(crate) fn own_list_for_test() -> ListForTest {
    static LIST_LOCK: Mutex<()> = Mutex::new(());
    let held = lock(&LIST_LOCK);
    lock(&OWNED).clear();
    ListForTest { _held: held }
}

#[cfg(test)]
pub(crate) struct ListForTest {
    _held: std::sync::MutexGuard<'static, ()>,
}

#[cfg(test)]
impl Drop for ListForTest {
    fn drop(&mut self) {
        lock(&OWNED).clear();
    }
}

/// Drop `id`'s entry without stopping anything (a test's own fake entry).
#[cfg(test)]
pub(crate) fn forget_for_test(id: &str) {
    lock(&OWNED).retain(|(i, _)| i != id);
}

// ── The key of a start ─────────────────────────────────────────────────────

/// The key a runtime on this computer demands as `Authorization: Bearer`: for
/// one this run started (gap 163) 32 bytes from the OS, written as 64 lowercase
/// hex digits (so it can ride a header, an environment variable or TOML as is),
/// fresh per start and held in memory only; for an oMLX the one the user saved
/// in the keychain ([`RuntimeKey::saved`]). Its `Debug` hides it.
#[derive(Clone, PartialEq, Eq)]
pub struct RuntimeKey(String);

impl RuntimeKey {
    /// A new key, or why there is no randomness for one.
    pub fn fresh() -> Result<RuntimeKey, String> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|e| format!("{START_FAILED}: no randomness for the runtime's key: {e}"))?;
        Ok(RuntimeKey(bytes.iter().map(|b| format!("{b:02x}")).collect()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The key the user saved for a server they run ([`super::runtime_key`]):
    /// visible ASCII, not the hex of a fresh one.
    pub(super) fn saved(text: String) -> RuntimeKey {
        RuntimeKey(text)
    }

    /// A fixed key for a test.
    #[cfg(test)]
    pub fn of(text: &str) -> RuntimeKey {
        RuntimeKey(text.to_string())
    }
}

impl std::fmt::Debug for RuntimeKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RuntimeKey(<hidden>)")
    }
}

/// The keys one start hands its server: `api` for every request (the app's
/// and a runtime tab's), `admin` for what Lemonade guards beyond it (its
/// `/internal/*` routes and backend argument overrides), which nobody is given.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartKeys {
    pub api: RuntimeKey,
    pub admin: RuntimeKey,
}

impl StartKeys {
    pub fn fresh() -> Result<StartKeys, String> {
        Ok(StartKeys { api: RuntimeKey::fresh()?, admin: RuntimeKey::fresh()? })
    }
}

// ── What a start runs ──────────────────────────────────────────────────────

/// One long-running process to spawn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// Extra environment on top of the app's own (the key rides here).
    pub env: Vec<(String, String)>,
    /// The working directory (the runtime's own folder under the state dir).
    pub dir: PathBuf,
    /// Folders the start creates first (models, cache, config).
    pub folders: Vec<PathBuf>,
}

/// What starting a runtime means for its kind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Plan {
    Process(Launch),
    /// `lms daemon up` (skipped when the daemon runs), then `lms server start`, all
    /// with `HOME` the install root, where the installer put LM Studio.
    LmStudio { lms: PathBuf, home: PathBuf, server_start: Vec<String> },
}

/// The loopback literal the runtime is told to bind, when the saved address is
/// one this app may start: `127.0.0.1`, `localhost` or `::1`, no path prefix.
pub fn bind_host(record: &RuntimeRecord) -> Option<&'static str> {
    if !record.base.loopback || !record.base.prefix.is_empty() {
        return None;
    }
    match record.base.host.as_str() {
        "127.0.0.1" | "localhost" => Some("127.0.0.1"),
        "::1" => Some("::1"),
        _ => None,
    }
}

/// The runtime's own folder under the state dir: models of a router, its working dir.
pub fn runtime_dir(state_dir: &Path, id: &str) -> PathBuf {
    state_dir.join("local-runtimes").join(id)
}

/// The start of `record`, with the binary found at `binary`: the exact argv and
/// environment, `keys` in the environment only. `Err` is the reason code when
/// this kind or address is not started from here. Pure + tested.
pub fn plan(record: &RuntimeRecord, binary: &Path, state_dir: &Path, keys: &StartKeys) -> Result<Plan, &'static str> {
    if matches!(record.kind, RuntimeKind::Omlx | RuntimeKind::OpenAiCompat) {
        return Err(WHY_NO_START);
    }
    let host = bind_host(record).ok_or(WHY_NOT_LOCAL_ADDRESS)?;
    let port = record.base.port.to_string();
    let dir = runtime_dir(state_dir, &record.id);
    let strings = |args: &[&str]| args.iter().map(|a| (*a).to_string()).collect::<Vec<_>>();
    let path = |p: &Path| p.to_string_lossy().into_owned();
    let var = |k: &str, v: String| (k.to_string(), v);
    // The release archive is self-contained and finds its libraries beside itself.
    let mut env: Vec<(String, String)> = binary
        .parent()
        .filter(|p| cfg!(target_os = "linux") && p.starts_with(state_dir))
        .map(|p| vec![var("LD_LIBRARY_PATH", path(p))])
        .unwrap_or_default();
    Ok(match record.kind {
        // Router mode (no `-m`): models from the folder and the Hub cache, loaded on
        // demand. Without `-c` a model loads at its trained window (42 GB for a 2.5 GB
        // file was measured). `-np` is the slots per model (`super::parallel`, 1 unless
        // the user asked for more) and divides `-c`, so `-c` grows with it.
        //
        // The key and the switches ride the environment (`LLAMA_API_KEY`, b12952's
        // `--help`): the router strips `--api-key` from the children it starts per
        // model but hands them its environment, so each child on its own loopback
        // port demands the key too, and the router forwards the caller's
        // `Authorization`. `LLAMA_ARG_CORS_ORIGINS=localhost` is same-origin only
        // (an older build ignores the variable instead of refusing to start).
        // `LLAMA_CACHE` and `HF_HUB_CACHE` keep a router download in the runtime's
        // folder (the Hub cache layout lands in either, by build).
        RuntimeKind::LlamaServer => {
            let models = dir.join("models");
            let cache = dir.join("cache");
            let mut args = strings(&["--models-dir"]);
            args.push(path(&models));
            args.extend(strings(&["--host", host, "--port", &port, "-c"]));
            args.push((super::DEFAULT_LOAD_CONTEXT * u64::from(record.parallel)).to_string());
            args.extend(strings(&["-np", &record.parallel.to_string()]));
            env.push(var("LLAMA_API_KEY", keys.api.as_str().to_string()));
            env.push(var("LLAMA_ARG_CORS_ORIGINS", "localhost".to_string()));
            env.push(var("LLAMA_CACHE", path(&cache)));
            env.push(var("HF_HUB_CACHE", path(&cache)));
            Plan::Process(Launch { program: binary.to_path_buf(), args, env, folders: vec![models, cache], dir })
        }
        // `--no-broadcast` keeps its UDP discovery off. It also opens a WebSocket port
        // and a child server port. Its cache and config folders are the positionals,
        // the runtime's own (not `~/.cache/lemonade` and `~/.config/lemonade`, which a
        // Lemonade the user runs owns); its Hub downloads follow `HF_HUB_CACHE`.
        // `LEMONADE_API_KEY` guards `/api`, `/v0`, `/v1` and the WebSocket;
        // `LEMONADE_ADMIN_API_KEY` (which would otherwise be that same key) guards
        // `/internal/*` and backend argument overrides, and nobody is given it.
        RuntimeKind::Lemonade => {
            let cache = dir.join("cache");
            let config = dir.join("config");
            let hub = dir.join("huggingface");
            let mut args = strings(&["--port", &port, "--host", host, "--no-broadcast"]);
            args.push(path(&cache));
            args.push(path(&config));
            env.push(var("LEMONADE_API_KEY", keys.api.as_str().to_string()));
            env.push(var("LEMONADE_ADMIN_API_KEY", keys.admin.as_str().to_string()));
            env.push(var("HF_HUB_CACHE", path(&hub)));
            Plan::Process(Launch { program: binary.to_path_buf(), args, env, folders: vec![cache, config, hub], dir })
        }
        // No key: `lms server start` has no flag or variable for one (LM Studio's
        // tokens are made in its app). CORS stays off: no `--cors`.
        RuntimeKind::LmStudio => Plan::LmStudio {
            lms: binary.to_path_buf(),
            home: install_root_of(state_dir),
            server_start: strings(&["server", "start", "--port", &port, "--bind", host]),
        },
        RuntimeKind::Omlx | RuntimeKind::OpenAiCompat => return Err(WHY_NO_START),
    })
}

/// The executable name on this OS.
fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// The kind's binary **this app installed**: an absolute path under the
/// install root, or `None` ("not installed" — a copy the user put on their own
/// search path or in their own `~/.lmstudio` is connect-only and never looked
/// at). Found, never guessed.
pub fn find_binary(kind: RuntimeKind) -> Option<PathBuf> {
    find_binary_in(kind, &crate::storage::state_dir())
}

/// [`find_binary`] over `state_dir`. The pinned version's folder first, then the
/// newest other folder an earlier pin left (an install is never forgotten when
/// the pin moves; `install::update` fetches the new one, and the update offer
/// names the folder found here). The file must really lie
/// under the root once links are resolved: a link an installer left toward
/// the user's own copy is not ours. Pure over the filesystem + tested.
pub fn find_binary_in(kind: RuntimeKind, state_dir: &Path) -> Option<PathBuf> {
    let name = exe(match kind {
        RuntimeKind::LlamaServer => "llama-server",
        RuntimeKind::LmStudio => "lms",
        RuntimeKind::Lemonade => "lemond",
        RuntimeKind::Omlx | RuntimeKind::OpenAiCompat => return None,
    });
    let root = install_root_of(state_dir);
    let mut dirs: Vec<PathBuf> = Vec::new();
    match kind {
        RuntimeKind::LlamaServer | RuntimeKind::Lemonade => {
            dirs.extend(install_dir(kind, &root));
            if let Some(all) = runtimes_dir(kind, &root).and_then(|d| std::fs::read_dir(d).ok()) {
                // `<dir>.partial` is an install that did not finish (`install::archive_script`).
                let whole = |p: &PathBuf| p.is_dir() && !p.extension().is_some_and(|e| e == "partial");
                let mut others: Vec<PathBuf> = all.flatten().map(|e| e.path()).filter(whole).collect();
                others.sort();
                dirs.extend(others.into_iter().rev());
            }
        }
        RuntimeKind::LmStudio => {
            dirs.push(root.join(".lmstudio").join("bin"));
            dirs.push(root.join(".cache").join("lm-studio").join("bin"));
        }
        RuntimeKind::Omlx | RuntimeKind::OpenAiCompat => {}
    }
    let real_root = root.canonicalize().ok()?;
    dirs.into_iter().map(|d| d.join(&name)).find(|p| p.is_file() && p.canonicalize().is_ok_and(|real| real.starts_with(&real_root)))
}

// ── State ──────────────────────────────────────────────────────────────────

/// What the panel needs to draw Start and Stop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessState {
    /// `known` when this app can start the runtime from here, else why not
    /// (`not_installed`: no copy this app installed; becomes an install offer).
    pub start: Answer<()>,
    /// This run started it and still holds it: Stop works.
    pub owned: bool,
}

/// [`ProcessState`] of `record`. Looks at the disk, and at whether the port of
/// an LM Studio server this run remembers still accepts a connection (it is
/// the one owned runtime nothing reaps by itself); nothing else is dialled.
pub fn state_of(record: &RuntimeRecord) -> ProcessState {
    prune_stale(record);
    let owned = is_owned(&record.id);
    let start = match plan_check(record) {
        Err(why) => Answer::unsupported(why),
        Ok(()) if owned => Answer::Known(()),
        Ok(()) if find_binary(record.kind).is_none() => Answer::unsupported(WHY_NOT_INSTALLED),
        Ok(()) => Answer::Known(()),
    };
    ProcessState { start, owned }
}

/// Forget an LM Studio server this run remembers when nothing accepts on its
/// port any more (the user stopped it, or the daemon died): a process kind
/// forgets itself when it exits, `lms` daemonized and cannot. Whether an entry
/// was dropped.
pub fn prune_stale(record: &RuntimeRecord) -> bool {
    // A start in flight remembers LM Studio before its port opens: not stale.
    if lock(&BUSY_IDS).contains(&record.id) {
        return false;
    }
    prune_now(record)
}

/// [`prune_stale`] for the holder of `record`'s [`Busy`] claim.
fn prune_now(record: &RuntimeRecord) -> bool {
    let remembered = matches!(lock(&OWNED).iter().find(|(i, _)| *i == record.id), Some((_, Owned::LmStudio { .. })));
    if !remembered || listening(&record.base.addr()) {
        return false;
    }
    lock(&OWNED).retain(|(i, _)| *i != record.id);
    true
}

/// Whether the kind and address are ones that are started at all.
fn plan_check(record: &RuntimeRecord) -> Result<(), &'static str> {
    if matches!(record.kind, RuntimeKind::Omlx | RuntimeKind::OpenAiCompat) {
        return Err(WHY_NO_START);
    }
    bind_host(record).map(|_| ()).ok_or(WHY_NOT_LOCAL_ADDRESS)
}

// ── Start ──────────────────────────────────────────────────────────────────

/// The longest piece of a command's output shown in an error.
pub(super) fn tail(text: &str) -> String {
    let flat: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    let start = flat.char_indices().rev().nth(239).map_or(0, |(i, _)| i);
    flat[start..].to_string()
}

/// Run `program args` to its end within `limit`, killing it past that. Its
/// success and the end of its output (bounded). The command's own output
/// text is never used for a decision other than the daemon's status line.
pub(super) fn run_bounded(mut cmd: std::process::Command, limit: Duration) -> Result<(bool, String), String> {
    use std::io::Read;
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("{START_FAILED}: {e}"))?;
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(OUTPUT_KEPT as u64).read_to_string(&mut text);
            }
            text
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(format!("{START_FAILED}: {e}")),
        }
    };
    let mut text = out.join().unwrap_or_default();
    text.push(' ');
    text.push_str(&err.join().unwrap_or_default());
    match status {
        Some(status) => Ok((status.success(), text)),
        None => Err(format!("{START_FAILED}: the command did not finish in {} s", limit.as_secs())),
    }
}

/// An `lms` command with the arguments, as one process on the host. `HOME` is the
/// install root: that is where the installer put `llmster` and where the
/// daemon keeps its state, never the user's own.
fn lms_command(lms: &Path, home: &Path, args: &[&str]) -> std::process::Command {
    let mut cmd = crate::paths::command_no_window(lms);
    cmd.args(args).env("HOME", home);
    cmd
}

/// Whether `lms daemon status` says the daemon is **down**. Anything else —
/// running, or words nobody measured — counts as "it was up already", so the
/// daemon is never taken down unless it was seen down first.
fn daemon_down(status_text: &str) -> bool {
    let text = status_text.to_ascii_lowercase();
    text.contains("not running") || text.contains("is not up") || text.contains("stopped")
}

/// Whether anything accepts a connection on `addr`.
fn listening(addr: &str) -> bool {
    super::http_local::connect(addr, Duration::from_secs(1)).is_ok()
}

/// Start the saved runtime `record` and wait until it answers.
///
/// `known` once it answers (or this run had already started it and it
/// answers); `unsupported` with a reason when it is not started from here
/// ([`WHY_NO_START`], [`WHY_NOT_LOCAL_ADDRESS`], [`WHY_NOT_INSTALLED`],
/// [`WHY_ALREADY_RUNNING`]). The runtime is recorded as owned before the wait,
/// so one that is slow to come up is still stopped by the quit.
pub fn start(record: &RuntimeRecord) -> Result<Answer<()>, String> {
    refuse_host_bound(record)?;
    if let Err(why) = plan_check(record) {
        return Ok(Answer::unsupported(why));
    }
    start_checked(record)
}

fn start_checked(record: &RuntimeRecord) -> Result<Answer<()>, String> {
    let _claim = Busy::claim(&record.id)?;
    // Held until this start has recorded what it brought up (or gave up), so an
    // update of the kind never misses a process that is coming up.
    let _kind = KindStart::claim(record.kind)?;
    if quit_began() {
        return Err(format!("{START_FAILED}: the app is quitting"));
    }
    prune_now(record);
    if is_owned(&record.id) {
        return wait_ready(record.runtime().as_ref(), None);
    }
    if listening(&record.base.addr()) {
        return Ok(Answer::unsupported(WHY_ALREADY_RUNNING));
    }
    let Some(binary) = find_binary(record.kind) else { return Ok(Answer::unsupported(WHY_NOT_INSTALLED)) };
    let state_dir = crate::storage::state_dir();
    let keys = StartKeys::fresh()?;
    let plan = match plan(record, &binary, &state_dir, &keys) {
        Ok(plan) => plan,
        Err(why) => return Ok(Answer::unsupported(why)),
    };
    match plan {
        Plan::Process(launch) => start_process(record, &launch, keys.api),
        Plan::LmStudio { lms, home, server_start } => start_lm_studio(record, record.runtime().as_ref(), &lms, &home, &server_start),
    }
}

fn start_process(record: &RuntimeRecord, launch: &Launch, key: RuntimeKey) -> Result<Answer<()>, String> {
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::Arc;
    // A router needs its models folder to exist.
    for folder in &launch.folders {
        let _ = std::fs::create_dir_all(folder);
    }
    let mut cmd = crate::paths::command_no_window(&launch.program);
    cmd.args(&launch.args)
        .current_dir(&launch.dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    for (key, value) in &launch.env {
        cmd.env(key, value);
    }
    let exited = Arc::new(AtomicBool::new(false));
    let pid_cell = Arc::new(AtomicU32::new(0));
    let (flag, cell, id) = (exited.clone(), pid_cell.clone(), record.id.clone());
    let pid = crate::paths::spawn_reaped_then(cmd, move |_| {
        flag.store(true, Ordering::SeqCst);
        forget_process(&id, cell.load(Ordering::SeqCst));
    })
    .map_err(|e| format!("{START_FAILED}: {e}"))?;
    pid_cell.store(pid, Ordering::SeqCst);
    // Recorded before the wait, not after: a runtime that came up too slowly is
    // still ours and still running, and forgetting it here is exactly how one
    // outlives the app.
    record_unless_gone(&record.id, record.kind, pid, key, &exited);
    // The teardown began before the entry was there: it missed this one.
    if quit_began() {
        if let Some(owned) = take(&record.id) {
            let _ = stop_owned(&owned);
        }
        return Err(format!("{START_FAILED}: the app is quitting"));
    }
    // Built only now: its probe carries the key the entry just recorded.
    wait_ready(record.runtime().as_ref(), Some(&exited))
}

/// Record the process `pid` and the key it demands, unless it already ended.
fn record_unless_gone(id: &str, kind: RuntimeKind, pid: u32, key: RuntimeKey, exited: &std::sync::atomic::AtomicBool) {
    remember(id, Owned::Process { pid, kind, key });
    if exited.load(std::sync::atomic::Ordering::SeqCst) {
        forget_process(id, pid);
    }
}

fn start_lm_studio(record: &RuntimeRecord, runtime: &dyn LocalRuntime, lms: &Path, home: &Path, server_start: &[String]) -> Result<Answer<()>, String> {
    let status = run_bounded(lms_command(lms, home, &["daemon", "status"]), LMS_WAIT);
    let daemon_was_down = status.as_ref().is_ok_and(|(_, text)| daemon_down(text));
    // Recorded before `daemon up` and `server start` (a minute each at most), not
    // after: a quit while they run must still find what they bring up. The
    // `Busy` claim keeps `prune_stale` off it until the port opens.
    remember(&record.id, Owned::LmStudio { lms: lms.to_path_buf(), home: home.to_path_buf(), daemon: daemon_was_down });
    let undo = |why: String| -> Result<Answer<()>, String> {
        lock(&OWNED).retain(|(i, _)| *i != record.id);
        let _ = lm_studio_stop_steps(daemon_was_down, true, &mut |args| lms_ok(lms, home, args));
        Err(why)
    };
    if daemon_was_down {
        let (ok, text) = match run_bounded(lms_command(lms, home, &["daemon", "up"]), LMS_WAIT) {
            Ok(answer) => answer,
            Err(e) => return undo(e),
        };
        if !ok {
            return undo(format!("{START_FAILED}: the LM Studio daemon did not start: {}", tail(&text)));
        }
    }
    if quit_began() {
        return undo(format!("{START_FAILED}: the app is quitting"));
    }
    let args: Vec<&str> = server_start.iter().map(String::as_str).collect();
    let (ok, text) = match run_bounded(lms_command(lms, home, &args), LMS_WAIT) {
        Ok(answer) => answer,
        Err(e) => return undo(e),
    };
    // A half-started server is ours to stop.
    if !ok {
        return undo(format!("{START_FAILED}: the LM Studio server did not start: {}", tail(&text)));
    }
    // The teardown may have taken the entry while `lms` ran, before there was
    // anything to stop: what came up since is taken down here.
    if quit_began() {
        return undo(format!("{START_FAILED}: the app is quitting"));
    }
    wait_ready(runtime, None)
}

/// Poll `runtime` until its identity answers, the process ends, or the wait runs out.
fn wait_ready(runtime: &dyn LocalRuntime, exited: Option<&std::sync::atomic::AtomicBool>) -> Result<Answer<()>, String> {
    let deadline = Instant::now() + READY_WAIT;
    loop {
        if matches!(runtime.probe(), Ok(Answer::Known(_))) {
            return Ok(Answer::Known(()));
        }
        if exited.is_some_and(|e| e.load(std::sync::atomic::Ordering::SeqCst)) {
            return Err(format!("{START_FAILED}: the process ended right after it started"));
        }
        if Instant::now() >= deadline {
            return Err(format!("{START_TIMEOUT}: it did not answer within {} s", READY_WAIT.as_secs()));
        }
        std::thread::sleep(READY_POLL);
    }
}

// ── Stop ───────────────────────────────────────────────────────────────────

/// [`stop`] for a saved runtime: a remembered LM Studio server that nothing
/// answers on any more is already stopped (`known`), not a failed stop.
pub fn stop_saved(record: &RuntimeRecord) -> Result<Answer<()>, String> {
    if prune_stale(record) {
        return Ok(Answer::Known(()));
    }
    stop(&record.id)
}

/// Stop the runtime `id` if this run started it: `known` once it is stopped,
/// `unsupported(not_started_here)` for one this run did not start (never killed).
pub fn stop(id: &str) -> Result<Answer<()>, String> {
    let _claim = Busy::claim(id)?;
    let owned = {
        let mut list = lock(&OWNED);
        match list.iter().position(|(i, _)| i == id) {
            Some(at) => list.remove(at).1,
            None => return Ok(Answer::unsupported(WHY_NOT_STARTED_HERE)),
        }
    };
    match stop_owned(&owned) {
        Ok(()) => Ok(Answer::Known(())),
        Err(e) => {
            // Still running, so still ours: the exit teardown tries again.
            remember(id, owned);
            Err(e)
        }
    }
}

fn stop_owned(owned: &Owned) -> Result<(), String> {
    match owned {
        Owned::Process { pid, .. } => {
            crate::terminal::reap_child_subtree(*pid, crate::terminal::ReapMode::GracefulBlocking(STOP_GRACE));
            Ok(())
        }
        Owned::LmStudio { lms, home, daemon } => stop_lm_studio_owned(lms, home, *daemon),
    }
}

fn stop_lm_studio_owned(lms: &Path, home: &Path, daemon: bool) -> Result<(), String> {
    lm_studio_stop_steps(daemon, false, &mut |args| lms_ok(lms, home, args))
}

/// One `lms` run of the stop steps: whether it succeeded and its output, or why it did not run.
type LmsRun<'a> = dyn FnMut(&[&str]) -> Result<(bool, String), String> + 'a;

/// One bounded `lms` run: whether it succeeded, or why it did not run.
fn lms_ok(lms: &Path, home: &Path, args: &[&str]) -> Result<(bool, String), String> {
    run_bounded(lms_command(lms, home, args), LMS_WAIT)
}

/// The `lms` runs that stop an LM Studio this run brought up: `server stop`,
/// then `daemon down` when the daemon was ours too. A user's Stop that fails
/// stops there (the entry is kept and retried at exit); `at_exit` (the quit,
/// or a start undoing itself) takes the daemon down anyway, as nothing comes
/// after it. Pure over `run` + tested.
fn lm_studio_stop_steps(daemon: bool, at_exit: bool, run: &mut LmsRun<'_>) -> Result<(), String> {
    let stopped = match run(&["server", "stop"]) {
        Ok((true, _)) => Ok(()),
        Ok((false, text)) => Err(format!("{STOP_FAILED}: {}", tail(&text))),
        Err(e) => Err(e.replacen(START_FAILED, STOP_FAILED, 1)),
    };
    if daemon && (stopped.is_ok() || at_exit) {
        let _ = run(&["daemon", "down"]);
    }
    stopped
}

/// What the exit teardown does with one entry: [`stop_owned`], but LM Studio's
/// daemon is taken down even when its server did not stop.
fn stop_at_exit(owned: &Owned) {
    match owned {
        Owned::LmStudio { lms, home, daemon } => {
            let _ = lm_studio_stop_steps(*daemon, true, &mut |args| lms_ok(lms, home, args));
        }
        other => {
            let _ = stop_owned(other);
        }
    }
}

/// Stop everything this run started. Called once from `RunEvent::Exit`; a
/// runtime this app only used is not in the list. Best effort and bounded.
/// A start that comes after it is refused, and one in flight takes down what
/// it brought up once its step returns (while the process still runs: the
/// exit does not wait for it).
pub fn shutdown_all() {
    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    shutdown_with(&mut |_, owned| stop_at_exit(&owned));
}

/// [`shutdown_all`] with the stopping injected: `stop` sees every recorded
/// runtime once, and the list is empty afterwards. Tested.
pub(super) fn shutdown_with(stop: &mut dyn FnMut(String, Owned)) {
    let all: Vec<(String, Owned)> = std::mem::take(&mut *lock(&OWNED));
    for (id, owned) in all {
        stop(id, owned);
    }
}

#[cfg(test)]
mod tests;
