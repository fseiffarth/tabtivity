use super::{
    active_bundle_in, check_cancel, clean_probe, failed, process, Answer, Bundle, Instance, RuntimeKind, VERSION,
};
use crate::services::install_fence::ProbeRun;
use crate::services::local_runtime::{managed_omlx, omlx_models};
use std::ffi::OsString;
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::os::fd::OwnedFd;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

// The pinned CLI takes prebound sockets from this function before starting
// uvicorn. stdin carries our listener across exec. Only the child can accept
// it, and retaining the parent's copy prevents a replacement from binding
// while either health exchange is in flight.
//
// The guard ends the server's whole group once this app is gone without its
// exit teardown (a crash, a force quit): the server is its own group leader
// and would otherwise keep running with nobody left to stop it.
const BOOTSTRAP: &str = r#"
import os
import signal
import socket
import threading
import time

def guard(parent):
    while os.getppid() == parent:
        time.sleep(1)
    os.killpg(0, signal.SIGKILL)

threading.Thread(target=guard, args=(int(os.environ["OMLX_TRIAL_PARENT"]),), daemon=True).start()

from omlx import cli

def inherited(config):
    if (config.host, config.port) != ("127.0.0.1", int(os.environ["OMLX_TRIAL_PORT"])):
        raise RuntimeError("unexpected listener")
    listener = socket.fromfd(0, socket.AF_INET, socket.SOCK_STREAM)
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0)
    os.close(null)
    return listener

cli._bind_socket = inherited
cli.main()
"#;

// Logs stay off the disk. A set alias list keeps the server from looking up
// this Mac's names and addresses at startup.
const SETTINGS: &[u8] =
    br#"{"logging":{"save_to_disk":false},"server":{"server_aliases":["localhost","127.0.0.1"]}}"#;

/// The bundle ships no bytecode for oMLX itself and may not write any, so
/// every start compiles it from source, the first one after an install also
/// through macOS's scan of each new library.
const START_LIMIT: Duration = Duration::from_secs(120);
/// Hashing the whole bundle, about 2 GB in 46,000 files.
const SIGNATURE_LIMIT: Duration = Duration::from_secs(600);
/// How long the server gets to unload before its group is killed.
const STOP_GRACE: Duration = Duration::from_secs(3);
const CLEANUP_LIMIT: Duration = Duration::from_secs(3);
/// One request. Its first answers import modules, so they can be slow.
const EXCHANGE_LIMIT: Duration = Duration::from_secs(5);
/// How soon a cancellation is noticed inside a wait.
const POLL: Duration = Duration::from_millis(100);
const RESPONSE_LIMIT: usize = 64 * 1024;
const WORK_PREFIX: &str = ".omlx-trial-";

struct TrialChild(Option<Child>);

impl TrialChild {
    fn exited(&self) -> bool {
        let Some(child) = self.0.as_ref() else {
            return true;
        };
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // Observe an exit without reaping: retain the PID and group until
        // stop sends its last signal.
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                child.id(),
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        result == 0 && unsafe { info.si_pid() } != 0
    }

    fn stop(&mut self) -> Result<(), String> {
        let Some(group) = self.0.as_ref().map(|child| -(child.id() as i32)) else {
            return Ok(());
        };
        // Ask first: upstream reports GPU memory macOS does not reclaim after
        // a server is killed while a model loads.
        if !self.exited() {
            unsafe { libc::kill(group, libc::SIGTERM) };
            let deadline = Instant::now() + STOP_GRACE;
            while !self.exited() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        // The unreaped group leader reserves its PID while we signal the
        // group. The sandbox wrapper execs the embedded Python in that group.
        unsafe { libc::kill(group, libc::SIGKILL) };
        let deadline = Instant::now() + CLEANUP_LIMIT;
        while let Some(child) = self.0.as_mut() {
            if child.try_wait().map_err(failed)?.is_some() {
                self.0 = None;
            } else if Instant::now() >= deadline {
                return Err(failed("oMLX trial process did not exit"));
            } else {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        Ok(())
    }
}

impl Drop for TrialChild {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

/// The quit ends every wait, whichever cancellation the caller brought.
fn interrupted(cancel: &AtomicBool) -> Result<(), String> {
    check_cancel(cancel)?;
    check_cancel(&SHUTTING_DOWN)
}

fn request(addr: SocketAddr, route: &str, key: Option<&str>, stop: &dyn Fn() -> bool) -> Option<serde_json::Value> {
    let deadline = Instant::now() + EXCHANGE_LIMIT;
    let mut conn = TcpStream::connect_timeout(&addr, POLL).ok()?;
    conn.set_write_timeout(Some(EXCHANGE_LIMIT)).ok()?;
    conn.set_read_timeout(Some(POLL)).ok()?;
    let authorization = key.map_or_else(String::new, |key| format!("Authorization: Bearer {key}\r\n"));
    write!(
        conn,
        "GET {route} HTTP/1.1\r\nHost: {addr}\r\n{authorization}Connection: close\r\n\r\n"
    )
    .ok()?;
    let mut response = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        if stop() || Instant::now() >= deadline {
            return None;
        }
        let read = match conn.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => read,
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {
                continue;
            }
            Err(_) => return None,
        };
        if response.len() + read > RESPONSE_LIMIT {
            return None;
        }
        response.extend_from_slice(&chunk[..read]);
    }
    let raw = std::str::from_utf8(&response).ok()?;
    let (headers, body) = raw.split_once("\r\n\r\n")?;
    if headers.lines().next()?.split_whitespace().nth(1)? != "200" {
        return None;
    }
    serde_json::from_str(body).ok()
}

/// Wait until our child answers as the pinned version, with `models` listed.
fn readiness(
    addr: SocketAddr,
    child: &TrialChild,
    pid: u32,
    key: &process::RuntimeKey,
    models: &[PathBuf],
    cancel: &AtomicBool,
) -> Result<(), String> {
    let deadline = Instant::now() + START_LIMIT;
    while Instant::now() < deadline {
        interrupted(cancel)?;
        if child.exited() {
            return Err(failed("oMLX child exited during startup"));
        }
        if let Some(answer) = probe(addr, child, pid, key, models, cancel) {
            return answer;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err(failed("oMLX startup health check timed out"))
}

/// One look at the server: `None` while it is not up yet.
fn probe(
    addr: SocketAddr,
    child: &TrialChild,
    pid: u32,
    key: &process::RuntimeKey,
    models: &[PathBuf],
    cancel: &AtomicBool,
) -> Option<Result<(), String>> {
    let stop = || interrupted(cancel).is_err() || child.exited();
    let health = request(addr, "/health", None, &stop)?;
    if health["pid"].as_u64() != Some(u64::from(pid)) {
        return Some(Err(failed("unexpected oMLX listener PID")));
    }
    if health["status"].as_str() != Some("healthy") {
        return None;
    }
    let status = request(addr, "/api/status", Some(key.as_str()), &stop)?;
    if status["version"].as_str() != Some(VERSION) {
        return Some(Err(failed("unexpected running oMLX version")));
    }
    let list = request(addr, "/v1/models", Some(key.as_str()), &stop)?;
    Some(verify_models(&list, models))
}

struct Owned {
    child: TrialChild,
    _listener: TcpListener,
    _work: tempfile::TempDir,
    // As long as the server is ours, also after the start that took one too.
    // Given up when it is stopped or found to have ended by itself.
    _lease: super::Lease,
}

/// `profile` with the verified models readable, and the folders between them
/// and the state dir answering `lstat` only, as the fence does for what it
/// shows itself (`agent_fence::SeatbeltInputs::stat_only_dirs`).
fn with_models(profile: &str, state: &Path, models: &[PathBuf]) -> Result<String, String> {
    use crate::services::agent_fence::sbpl_string;
    let text = |path: &Path| path.to_str().map(sbpl_string).ok_or_else(|| failed("invalid oMLX model directory"));
    let parents: std::collections::BTreeSet<&Path> = models
        .iter()
        .flat_map(|model| model.ancestors().skip(1).take_while(|dir| dir.starts_with(state)))
        .collect();
    let mut profile = format!("{profile}\n");
    for dir in parents {
        profile.push_str(&format!("(allow file-read-metadata (literal {}))\n", text(dir)?));
    }
    for model in models {
        profile.push_str(&format!("(allow file-read* (subpath {}))\n", text(model)?));
    }
    Ok(profile)
}

fn server_probe(cmd: Command, run: &ProbeRun, models: &[PathBuf]) -> Result<Command, String> {
    let original = clean_probe(cmd, run)?;
    // The existing probe boundary restores the signed bundle read-only and
    // the unique trial HOME read-write. Restore only the verified models
    // read-only when the real instance supplies them.
    if models.is_empty() {
        return Ok(original);
    }
    let mut args = original.get_args();
    if args.next().is_none_or(|arg| arg != "-p") {
        return Err(failed("unexpected oMLX sandbox wrapper"));
    }
    let profile = args
        .next()
        .and_then(|arg| arg.to_str())
        .ok_or_else(|| failed("missing oMLX sandbox profile"))?;
    let state = run.state_dir.canonicalize().map_err(failed)?;
    let profile = with_models(profile, &state, models)?;
    let mut command = Command::new(original.get_program());
    command
        .arg("-p")
        .arg(profile)
        .args(args)
        .env_clear()
        .current_dir(&run.work)
        .envs(original.get_envs().filter_map(|(name, value)| Some((name, value?))));
    Ok(command)
}

/// The CLI's `--model-dir`: each verified model's own folder, which upstream
/// discovery registers under the folder's name. Never the store itself, whose
/// other entries nothing checked.
fn model_dirs(models: &[PathBuf], empty: &Path) -> Result<OsString, String> {
    if models.is_empty() {
        return Ok(empty.into());
    }
    let mut out = OsString::new();
    for model in models {
        // The CLI splits this argument at commas.
        if model.to_str().is_none_or(|path| path.contains(',')) {
            return Err(failed("invalid oMLX model directory"));
        }
        if !out.is_empty() {
            out.push(",");
        }
        out.push(model);
    }
    Ok(out)
}

fn spawn(
    state: &Path,
    stage: &Path,
    bundle: &Bundle,
    models: &[PathBuf],
    cancel: &AtomicBool,
) -> Result<Owned, String> {
    interrupted(cancel)?;
    let lease = super::Lease::claim(state)?;
    let work = managed_omlx::run_dir_in(state, WORK_PREFIX).map_err(failed)?;
    let work_path = work.path().canonicalize().map_err(failed)?;
    let models = models
        .iter()
        .map(|model| model.canonicalize())
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let empty = work_path.join("models");
    std::fs::create_dir(&empty).map_err(failed)?;
    let base = work_path.join("base");
    std::fs::create_dir(&base).map_err(failed)?;
    std::fs::write(base.join("settings.json"), SETTINGS).map_err(failed)?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(failed)?;
    let port = listener.local_addr().map_err(failed)?.port();
    let key = process::RuntimeKey::fresh()?;
    let mut cmd = bundle.interpreter(&work_path);
    serve(&mut cmd, port, &base, &model_dirs(&models, &empty)?, &key);
    cmd.env("HF_HUB_OFFLINE", "1")
        .env("TRANSFORMERS_OFFLINE", "1")
        .env("XDG_CACHE_HOME", work_path.join("cache"));
    let run = ProbeRun::at(
        stage.to_owned(),
        state,
        &crate::paths::home_dir(),
        &work_path,
        &work_path,
    );
    let fenced = server_probe(cmd, &run, &models)?;
    let child = launch(fenced, &listener, &key, &models, cancel)?;
    Ok(Owned {
        child,
        _listener: listener,
        _work: work,
        _lease: lease,
    })
}

/// The headless server's arguments and what the bootstrap reads. The key
/// rides the environment, never the arguments.
fn serve(cmd: &mut Command, port: u16, base: &Path, models: &std::ffi::OsStr, key: &process::RuntimeKey) {
    let port = port.to_string();
    cmd.args([
        "-c",
        BOOTSTRAP,
        "serve",
        "--headless",
        "--host",
        "127.0.0.1",
        "--port",
        &port,
        "--no-cache",
    ])
    .arg("--base-path")
    .arg(base)
    .arg("--model-dir")
    .arg(models)
    .env("OMLX_TRIAL_PORT", port)
    .env("OMLX_TRIAL_PARENT", std::process::id().to_string())
    .env("OMLX_API_KEY", key.as_str());
}

/// Start `cmd` as its own group on `listener` and wait until it is ready.
/// Dropping the child, on any error, ends the group.
fn launch(
    mut cmd: Command,
    listener: &TcpListener,
    key: &process::RuntimeKey,
    models: &[PathBuf],
    cancel: &AtomicBool,
) -> Result<TrialChild, String> {
    let addr = listener.local_addr().map_err(failed)?;
    cmd.process_group(0)
        .stdin(Stdio::from(OwnedFd::from(listener.try_clone().map_err(failed)?)))
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let child = cmd.spawn().map_err(failed)?;
    let pid = child.id();
    let child = TrialChild(Some(child));
    readiness(addr, &child, pid, key, models, cancel)?;
    Ok(child)
}

fn verify_models(list: &serde_json::Value, models: &[PathBuf]) -> Result<(), String> {
    let data = list["data"]
        .as_array()
        .ok_or_else(|| failed("invalid oMLX managed model list"))?;
    let reported = data
        .iter()
        .map(|model| model["id"].as_str())
        .collect::<Option<std::collections::BTreeSet<_>>>()
        .ok_or_else(|| failed("invalid oMLX managed model id"))?;
    let expected = models
        .iter()
        .map(|model| model.file_name()?.to_str())
        .collect::<Option<std::collections::BTreeSet<_>>>()
        .ok_or_else(|| failed("invalid managed model id"))?;
    if reported.len() != data.len() || reported != expected {
        return Err(failed("oMLX model list did not match the managed store"));
    }
    Ok(())
}

pub(super) fn run(state: &Path, stage: &Path, bundle: &Bundle, cancel: &AtomicBool) -> Result<(), String> {
    // Test an upgrade with the current models before switching generations. A
    // damaged one is no reason to refuse the program: it is repaired on its own.
    let models = match managed_omlx::existing_in(state)? {
        Some(instance) => omlx_models::verified(&instance, cancel).unwrap_or_default(),
        None => Vec::new(),
    };
    // Shutdown waits on the same lock until the trial is reaped.
    let _lifecycle = lifecycle();
    spawn(state, stage, bundle, &models, cancel)?.child.stop()
}

/// The running server. Held only to look at it or swap it, never across a
/// start: the status of every window asks here.
static OWNED: Mutex<Option<(PathBuf, String, Owned)>> = Mutex::new(None);
/// Held for the length of a trial, a start or a stop. The quit waits for it,
/// so a child that is just coming up cannot outlive the app.
static LIFECYCLE: Mutex<()> = Mutex::new(());
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

fn lifecycle() -> std::sync::MutexGuard<'static, ()> {
    LIFECYCLE.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn owned() -> std::sync::MutexGuard<'static, Option<(PathBuf, String, Owned)>> {
    let mut slot = OWNED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((_, _, process)) = slot.as_mut() {
        if process.child.exited() && process.child.stop().is_ok() {
            *slot = None;
        }
    }
    slot
}

fn is_of(instance: &Instance, state: &Path, id: &str) -> bool {
    state == instance.state_dir() && id == instance.id()
}

pub(super) fn owns_any() -> bool {
    owned().is_some()
}

pub(super) fn running(instance: &Instance) -> bool {
    owned().as_ref().is_some_and(|(state, id, _)| is_of(instance, state, id))
}

/// Whether `cmd` succeeded within `limit`. A cancellation or the quit ends it.
fn succeeds(mut cmd: Command, limit: Duration, cancel: &AtomicBool) -> Result<bool, String> {
    cmd.process_group(0).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = TrialChild(Some(cmd.spawn().map_err(failed)?));
    let deadline = Instant::now() + limit;
    while !child.exited() {
        interrupted(cancel)?;
        if Instant::now() >= deadline {
            return Err(failed("a verification command did not finish"));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let status = child.0.as_mut().map(Child::wait).transpose().map_err(failed)?;
    child.0 = None;
    Ok(status.is_some_and(|status| status.success()))
}

/// The installer's own check, repeated: the app is still the one its maker
/// signed, not merely one some registered developer signed.
fn codesign_command(stage: &Path) -> Command {
    let mut cmd = Command::new("/usr/bin/codesign");
    cmd.env_clear()
        .args(["--verify", "--deep", "--strict"])
        .arg(format!("-R={}", super::SIGNER))
        .arg(stage.join("oMLX.app"));
    cmd
}

fn codesign(stage: &Path) -> Result<(), String> {
    if !succeeds(codesign_command(stage), SIGNATURE_LIMIT, &SHUTTING_DOWN)? {
        return Err(failed("active oMLX signature verification failed"));
    }
    Ok(())
}

pub(super) fn start(instance: &Instance) -> Result<Answer<()>, String> {
    let _busy = process::Busy::claim(instance.id())?;
    let _kind = process::KindUpdate::claim(RuntimeKind::Omlx)?;
    let _lifecycle = lifecycle();
    check_cancel(&SHUTTING_DOWN)?;
    if let Some((state, id, _)) = owned().as_ref() {
        if is_of(instance, state, id) {
            return Ok(Answer::Known(()));
        }
        return Err(failed("another managed oMLX instance is running"));
    }
    let state = instance.state_dir();
    let Some(stage) = active_bundle_in(state)? else {
        return Err(failed("no verified oMLX installation"));
    };
    codesign(&stage)?;
    let bundle = Bundle::inspect(&stage)?;
    let verified_version = super::installed_version_in(state)?;
    if verified_version.as_deref() != Some(VERSION) {
        return Err(failed("the installed oMLX version requires an update"));
    }
    let models = match omlx_models::verified(instance, &SHUTTING_DOWN) {
        Ok(models) => models,
        Err(why) if why == omlx_models::DAMAGED => return Ok(Answer::unsupported(omlx_models::DAMAGED)),
        Err(why) => return Err(why),
    };
    let process = spawn(state, &stage, &bundle, &models, &SHUTTING_DOWN)?;
    *owned() = Some((state.to_owned(), instance.id().to_owned(), process));
    Ok(Answer::Known(()))
}

pub(super) fn stop(instance: &Instance) -> Result<Answer<()>, String> {
    let _busy = process::Busy::claim(instance.id())?;
    let _kind = process::KindUpdate::claim(RuntimeKind::Omlx)?;
    let _lifecycle = lifecycle();
    let taken = {
        let mut slot = owned();
        match slot.as_ref() {
            Some((state, id, _)) if is_of(instance, state, id) => slot.take(),
            _ => None,
        }
    };
    if let Some((state, id, mut process)) = taken {
        if let Err(err) = process.child.stop() {
            // Still ours: the next look or the quit tries again.
            *owned() = Some((state, id, process));
            return Err(err);
        }
    }
    Ok(Answer::Known(()))
}

pub(super) fn shutdown_all() {
    SHUTTING_DOWN.store(true, Ordering::Release);
    omlx_models::shutdown();
    let _lifecycle = lifecycle();
    let taken = owned().take();
    if let Some((_, _, mut process)) = taken {
        let _ = process.child.stop();
    }
}

#[cfg(test)]
mod tests;
