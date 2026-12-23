//! Desktop controls for the app-owned instance. No external runtime id,
//! launch credential, arbitrary path or raw process output crosses this API.
use crate::services::local_runtime::{self as rt, install, install::omlx, managed_omlx, omlx_models, process, Answer};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Install,
    Start,
    Stop,
    Download { model: String },
    Remove { model: String, confirmed: bool },
    Cancel { token: u32 },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    target: &'static str,
    download_bytes: u64,
    install_space: u64,
    installed: Option<String>,
    running: bool,
    fence: bool,
    models: Vec<Model>,
    progress: Option<Progress>,
}

#[derive(Serialize)]
struct Model {
    id: &'static str,
    repository: &'static str,
    license: &'static str,
    bytes: u64,
    installed: bool,
    /// Something is at the model's place, but not the pinned files.
    damaged: bool,
}

#[derive(Clone, Serialize)]
struct Progress {
    token: u32,
    phase: &'static str,
    completed: u64,
    total: u64,
}

struct Job {
    progress: Progress,
    cancel: Arc<AtomicBool>,
}

static JOB: Mutex<Option<Job>> = Mutex::new(None);
static NEXT: AtomicU32 = AtomicU32::new(1);

fn job() -> std::sync::MutexGuard<'static, Option<Job>> {
    JOB.lock().unwrap_or_else(|e| e.into_inner())
}

fn cancel_if_current(slot: &Option<Job>, token: u32) {
    if let Some(active) = slot.as_ref().filter(|j| {
        j.progress.token == token && matches!(j.progress.phase, "install" | "verify" | "check" | "download")
    }) {
        active.cancel.store(true, Ordering::Release);
    }
}

/// How long quitting waits for a cancelled job to end its own child. The
/// installer's script looks for the cancel mark once a second.
const QUIT_GRACE: Duration = Duration::from_secs(5);

/// Quit: end the job in flight and the owned server. The installer's shell is
/// the job's child, not the server's. Only the job ends it and removes its
/// staging folder, so wait for that.
pub fn shutdown() {
    cancel_any();
    omlx::shutdown_all();
    wait_idle(QUIT_GRACE);
}

fn cancel_any() {
    if let Some(active) = job().as_ref() {
        active.cancel.store(true, Ordering::Release);
    }
}

/// The free space the card asks for before an install: a little over what the
/// installer refuses below (image, unpacked copy and margin at once), since
/// the window rounds and Finder counts in other units.
const INSTALL_SPACE: u64 = 2_800_000_000;

/// Whether no job is left after at most `limit`.
fn wait_idle(limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    while job().is_some() {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    true
}

pub fn status() -> Result<Option<Status>, String> {
    let Some(download_bytes) = omlx::download_bytes() else {
        return Ok(None);
    };
    let progress = job().as_ref().map(|j| j.progress.clone());
    status_in(&crate::storage::state_dir(), download_bytes, install::fence_available(), progress).map(Some)
}

/// One damaged part never hides the rest: the user still needs Stop, and the
/// button that repairs it. An unreadable activation record reads as not
/// installed, since installing again replaces the record.
fn status_in(state: &Path, download_bytes: u64, fence: bool, progress: Option<Progress>) -> Result<Status, String> {
    let instance = managed_omlx::existing_in(state)?;
    let models = omlx_models::catalog()
        .iter()
        .map(|model| {
            let found = instance.as_ref().map_or(Ok(false), |i| omlx_models::installed(i, model.id));
            Model {
                id: model.id,
                repository: model.repository,
                license: model.license,
                bytes: model.download_bytes(),
                installed: found == Ok(true),
                damaged: found.is_err(),
            }
        })
        .collect();
    Ok(Status {
        target: omlx::VERSION,
        download_bytes,
        install_space: INSTALL_SPACE,
        installed: omlx::installed_version_in(state).unwrap_or_else(|e| {
            eprintln!("managed oMLX: {e}");
            None
        }),
        running: instance.as_ref().is_some_and(managed_omlx::running),
        fence,
        models,
        progress,
    })
}

/// One job across all windows. A stale Cancel from a previous view cannot
/// cancel its successor, even for the same catalog model.
struct Claim<'a>(&'a dyn Fn(serde_json::Value));

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        *job() = None;
        (self.0)(serde_json::Value::Null);
    }
}

impl Claim<'_> {
    fn update(&self, phase: &'static str, completed: u64, total: u64) {
        let snapshot = {
            let mut slot = job();
            let Some(active) = slot.as_mut() else { return };
            let p = &mut active.progress;
            p.phase = phase;
            p.completed = completed;
            p.total = total;
            serde_json::json!(p)
        };
        (self.0)(snapshot);
    }
}

/// The code the window words. Reasons the user can act on pass, without their
/// detail. The rest, which may name paths, goes to the app's own log.
fn worded(error: String, failure: &str) -> String {
    let code = error.split(": ").next().unwrap_or_default();
    if matches!(code, omlx::LOW_DISK | install::WHY_STOP_FIRST | process::BUSY) {
        return code.into();
    }
    eprintln!("managed oMLX: {failure}: {error}");
    failure.into()
}

fn known<T>(result: Result<Answer<T>, String>, failure: &str) -> Result<(), String> {
    match result {
        Ok(Answer::Known(_)) => Ok(()),
        Ok(Answer::Unsupported(why)) => Err(why),
        Err(e) => Err(worded(e, failure)),
    }
}

/// The installer's stage lines the card shows, and the phase each one is.
const STAGES: [(&str, &str); 5] = [
    ("Checking package digest", "verify"),
    ("Checking oMLX code signature", "verify"),
    ("Checking bundled oMLX version", "verify"),
    ("Checking headless oMLX startup", "check"),
    ("Activating verified oMLX", "check"),
];

/// The instance an action works on. With the program installed, a lost
/// instance folder or identity is made again: the card offers no Install then,
/// so "not installed" would be a dead end. Stop only looks.
fn target(state: &Path, stop: bool) -> Result<managed_omlx::Instance, String> {
    if stop {
        return managed_omlx::existing_in(state)?.ok_or_else(|| process::WHY_NOT_INSTALLED.into());
    }
    if omlx::active_bundle_in(state).map_err(|_| rt::INVALID_RECORD)?.is_none() {
        return Err(process::WHY_NOT_INSTALLED.into());
    }
    managed_omlx::create_in(state)
}

pub fn execute(action: Action,emit: &dyn Fn(serde_json::Value)) -> Result<(), String> {
    let phase = match &action {
        Action::Install => "install",
        Action::Start => "start",
        Action::Stop => "stop",
        Action::Download { .. } => "download",
        Action::Remove { .. } => "remove",
        Action::Cancel { token } => {
            cancel_if_current(&job(), *token);
            return Ok(());
        }
    };
    if !omlx::supported() {
        return Err(install::WHY_INSTALL_UNMEASURED.into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = job();
        if slot.is_some() {
            return Err(process::BUSY.into());
        }
        *slot = Some(Job {
            progress: Progress {
                token: NEXT.fetch_add(1, Ordering::Relaxed),
                phase,
                completed: 0,
                total: 0,
            },
            cancel: cancel.clone(),
        });
    }
    let claim = Claim(emit);
    claim.update(phase, 0, 0);
    let state = crate::storage::state_dir();
    let result = if matches!(action, Action::Install) {
        if !install::fence_available() {
            return Err(install::WHY_FENCE_UNAVAILABLE.into());
        }
        let instance = managed_omlx::create_in(&state)?;
        let _busy = process::Busy::claim(instance.id())?;
        let install = omlx::install_with_cancel_in(
            &state,
            &|line| {
                // Only stage names are sent to the renderer. Other installer
                // output, including paths, never becomes display text.
                if let Some((_, phase)) = STAGES.iter().find(|(stage, _)| *stage == line) {
                    claim.update(phase, 0, 0);
                }
            },
            &cancel,
        );
        known(install, install::INSTALL_FAILED)
    } else {
        let instance = target(&state, matches!(action, Action::Stop))?;
        match action {
            Action::Start => known(omlx::start(&instance), process::START_FAILED),
            Action::Stop => known(omlx::stop(&instance), process::STOP_FAILED),
            Action::Download { model } => omlx_models::pull(&instance, &model, &cancel, |done, total| {
                claim.update("download", done, total);
            })
            .map_err(|e| worded(e, rt::PULL_FAILED)),
            Action::Remove { model, confirmed } => {
                omlx_models::remove(&instance, &model, confirmed).map_err(|e| worded(e, rt::WHY_NOT_REMOVABLE))
            }
            _ => unreachable!(),
        }
    };
    if result.is_err() && cancel.load(Ordering::Acquire) {
        return Err("cancelled".into());
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_omlx_cancel_only_affects_the_current_token() {
        let cancel = Arc::new(AtomicBool::new(false));
        let slot = Some(Job {
            progress: Progress {
                token: 9,
                phase: "download",
                completed: 0,
                total: 100,
            },
            cancel: cancel.clone(),
        });
        cancel_if_current(&slot, 8);
        assert!(!cancel.load(Ordering::Acquire));
        cancel_if_current(&slot, 9);
        assert!(cancel.load(Ordering::Acquire));
    }

    fn slot(phase: &'static str) -> Arc<AtomicBool> {
        let cancel = Arc::new(AtomicBool::new(false));
        *job() = Some(Job {
            progress: Progress {
                token: 1,
                phase,
                completed: 0,
                total: 0,
            },
            cancel: cancel.clone(),
        });
        cancel
    }

    // The one test on the shared slot: tests run beside each other.
    #[test]
    fn managed_omlx_job_slot_is_freed_by_a_panic_and_waited_for_at_quit() {
        let _ = slot("install");
        let events = std::cell::RefCell::new(Vec::new());
        let emit = |event| events.borrow_mut().push(event);
        let ended = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let claim = Claim(&emit);
            claim.update("verify", 1, 2);
            panic!("job");
        }));
        assert!(ended.is_err());
        assert!(job().is_none(), "a panicking job left the card busy for good");
        assert_eq!(
            *events.borrow(),
            [
                serde_json::json!({"token": 1, "phase": "verify", "completed": 1, "total": 2}),
                serde_json::Value::Null,
            ]
        );

        // Quit: the job sees the flag and is given time to end its child.
        let cancel = slot("download");
        assert!(!wait_idle(Duration::from_millis(1)), "a job in flight is not idle");
        let worker = std::thread::spawn(move || {
            while !cancel.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(5));
            }
            std::thread::sleep(Duration::from_millis(100));
            drop(Claim(&|_| ()));
        });
        cancel_any();
        assert!(wait_idle(Duration::from_secs(30)));
        worker.join().unwrap();
    }

    #[test]
    fn managed_omlx_status_survives_a_damaged_model_and_activation_record() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path();
        let fresh = status_in(state, 7, true, None).unwrap();
        assert!(fresh.installed.is_none() && !fresh.running && !fresh.models[0].damaged);

        let instance = managed_omlx::create_in(state).unwrap();
        let live = omlx_models::model_dir(&instance).unwrap().join(omlx_models::catalog()[0].id);
        std::fs::create_dir(&live).unwrap();
        std::fs::write(live.join("config.json"), "{}").unwrap();
        let root = install::install_root_of(state);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(".omlx-active"), "../elsewhere").unwrap();
        let status = status_in(state, 7, true, None).unwrap();
        assert!(status.installed.is_none(), "an unreadable record is one to install over");
        assert!(status.models[0].damaged && !status.models[0].installed);
    }

    #[test]
    fn managed_omlx_actions_recover_a_lost_instance_of_an_installed_program() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path();
        assert_eq!(target(state, false).unwrap_err(), process::WHY_NOT_INSTALLED);
        assert!(managed_omlx::existing_in(state).unwrap().is_none(), "a refusal creates nothing");

        let root = install::install_root_of(state);
        let resources = root.join(".omlx-stage-abc123").join("oMLX.app").join("Contents").join("Resources");
        let python = resources.join("Python").join("cpython-3.11").join("bin");
        let site = resources
            .join("Python")
            .join("framework-mlx-base")
            .join("lib")
            .join("python3.11")
            .join("site-packages");
        for path in [&resources.join("omlx"), &python, &site] {
            std::fs::create_dir_all(path).unwrap();
        }
        std::fs::write(python.join("python3"), "").unwrap();
        std::fs::write(root.join(".omlx-active"), ".omlx-stage-abc123").unwrap();

        assert_eq!(target(state, true).unwrap_err(), process::WHY_NOT_INSTALLED);
        let made = target(state, false).unwrap();
        assert_eq!(target(state, true).unwrap().id(), made.id());
        assert_eq!(target(state, false).unwrap().id(), made.id());
    }

    #[test]
    fn managed_omlx_stages_are_the_lines_the_installer_says() {
        let installer = include_str!("../../services/local_runtime/install/omlx.rs");
        for (line, _) in STAGES {
            assert!(
                installer.contains(&format!("echo '{line}'")) || installer.contains(&format!("emit(\"{line}\")")),
                "{line}: the card would never leave the phase before it"
            );
        }
    }

    #[test]
    fn managed_omlx_card_asks_for_enough_space_to_install() {
        let installer = include_str!("../../services/local_runtime/install/omlx.rs");
        // A new pin changes these fields, and the number shown must follow.
        let largest = |field: &str| {
            installer
                .lines()
                .filter_map(|line| line.trim().strip_prefix(field)?.strip_suffix(',')?.replace('_', "").parse::<u64>().ok())
                .max()
                .unwrap()
        };
        let needed = largest("bytes: ") + largest("unpacked: ") + 256 * 1024 * 1024;
        assert!(installer.contains("SPACE_MARGIN: u64 = 256 * 1024 * 1024;"));
        assert!(needed <= INSTALL_SPACE, "the card promises less than the {needed} bytes an install needs");
        assert!(INSTALL_SPACE < needed + needed / 5, "the card asks for far more than an install needs");
    }

    #[test]
    fn managed_omlx_errors_keep_the_reason_and_drop_the_detail() {
        let busy = format!("{}: another start, stop or download of this runtime is going on", process::BUSY);
        assert_eq!(worded(busy.clone(), rt::PULL_FAILED), process::BUSY);
        assert_eq!(known::<()>(Err(busy), process::START_FAILED), Err(process::BUSY.into()));
        assert_eq!(worded(install::WHY_STOP_FIRST.into(), rt::WHY_NOT_REMOVABLE), install::WHY_STOP_FIRST);
        assert_eq!(worded(omlx::LOW_DISK.into(), rt::PULL_FAILED), omlx::LOW_DISK);
        let leak = "Managed model storage: /Users/someone/x: denied";
        assert_eq!(worded(leak.into(), rt::PULL_FAILED), rt::PULL_FAILED);
    }

    #[test]
    fn managed_omlx_actions_have_no_external_target_or_implicit_confirmation() {
        for action in [
            serde_json::json!({"kind":"download","model":"small","url":"https://example.invalid"}),
            serde_json::json!({"kind":"remove","model":"small"}),
            serde_json::json!({"kind":"cancel"}),
            serde_json::json!({"kind":"exec"}),
        ] {
            assert!(serde_json::from_value::<Action>(action).is_err());
        }
    }
}
