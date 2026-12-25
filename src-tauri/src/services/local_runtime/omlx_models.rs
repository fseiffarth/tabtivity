//! Curated, revision-pinned models for app-owned oMLX instances.

use super::{
    install,
    managed_omlx::{self, Instance},
    process,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

struct FilePin {
    name: &'static str,
    bytes: u64,
    sha256: &'static str,
}

pub struct Model {
    pub id: &'static str,
    pub repository: &'static str,
    pub revision: &'static str,
    pub license: &'static str,
    files: &'static [FilePin],
}

impl Model {
    pub fn download_bytes(&self) -> u64 {
        self.files.iter().map(|file| file.bytes).sum()
    }
}

// Candidate for Mac qualification. Only data files are installed. Config and
// tokenizer metadata declare built-in Qwen classes and a tool-use template.
// Weights and tokenizer LFS hashes come from the upstream revision manifest.
const CATALOG: &[Model] = &[Model {
    id: "Qwen3-0.6B-4bit",
    repository: "mlx-community/Qwen3-0.6B-4bit",
    revision: "73e3e38d981303bc594367cd910ea6eb48349da8",
    license: "Apache-2.0",
    files: &[
        FilePin {
            name: "added_tokens.json",
            bytes: 707,
            sha256: "c0284b582e14987fbd3d5a2cb2bd139084371ed9acbae488829a1c900833c680",
        },
        FilePin {
            name: "config.json",
            bytes: 937,
            sha256: "15d3ac26c043ae477273ed5802ee0f0b33bb14f18c9d3dd70910c02d906e3f1f",
        },
        FilePin {
            name: "merges.txt",
            bytes: 1671853,
            sha256: "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
        },
        FilePin {
            name: "model.safetensors",
            bytes: 335450584,
            sha256: "392e8d466d56100ada00eb82031fb854297fc9e389b7d303eba3af114e87bce2",
        },
        FilePin {
            name: "model.safetensors.index.json",
            bytes: 49731,
            sha256: "7b294141456f6904936db03c00bca50fb5f6198f652fe8483f9cd2a1018accfb",
        },
        FilePin {
            name: "special_tokens_map.json",
            bytes: 613,
            sha256: "76862e765266b85aa9459767e33cbaf13970f327a0e88d1c65846c2ddd3a1ecd",
        },
        FilePin {
            name: "tokenizer.json",
            bytes: 11422654,
            sha256: "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4",
        },
        FilePin {
            name: "tokenizer_config.json",
            bytes: 9706,
            sha256: "253153d0738ceb4c668d2eff957714dd2bea0b56de772a9fdccd96cbf517e6a0",
        },
        FilePin {
            name: "vocab.json",
            bytes: 2776833,
            sha256: "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910",
        },
    ],
}];

pub fn catalog() -> &'static [Model] {
    CATALOG
}

/// A model whose files have the right names and sizes but other contents.
/// Deleting it and downloading it again repairs it.
pub const DAMAGED: &str = "managed_model_damaged";

/// Finder writes this into any folder it shows. Neither the store nor the
/// server's discovery reads it.
const FINDER_FILE: &str = ".DS_Store";

/// The prefix of a download's folder ([`managed_omlx::run_dir_in`]).
const STAGE_PREFIX: &str = "model-";

fn selected(id: &str) -> Result<&'static Model, String> {
    catalog()
        .iter()
        .find(|model| model.id == id)
        .ok_or_else(|| "Unknown managed model".into())
}

/// A change of the store: nothing else of this process touches the instance,
/// and no other window's server reads the files.
#[derive(Debug)]
struct Change {
    _lease: install::omlx::Lease,
    _busy: process::Busy,
}

fn claim(instance: &Instance) -> Result<Change, String> {
    let busy = process::Busy::claim(instance.id())?;
    if managed_omlx::running(instance) {
        return Err(install::WHY_STOP_FIRST.into());
    }
    Ok(Change {
        _lease: install::omlx::Lease::claim(instance.state_dir())?,
        _busy: busy,
    })
}

fn io_error(error: io::Error) -> String {
    format!("Managed model storage: {error}")
}

fn local_directory(path: &Path) -> Result<(), String> {
    match fs::create_dir(path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(io_error(error)),
    }
    if !fs::symlink_metadata(path).map_err(io_error)?.is_dir() {
        return Err("Invalid managed model directory".into());
    }
    Ok(())
}

fn model_path(instance: &Instance) -> Result<PathBuf, String> {
    // Refuse a link substituted for the instance or either managed parent.
    for path in instance.dir().ancestors().take(3) {
        if !fs::symlink_metadata(path).map_err(io_error)?.is_dir() {
            return Err("Invalid managed instance directory".into());
        }
    }
    Ok(instance.dir().join("models"))
}

pub fn model_dir(instance: &Instance) -> Result<PathBuf, String> {
    let models = model_path(instance)?;
    local_directory(&models)?;
    Ok(models)
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("Managed model download cancelled".into());
    }
    Ok(())
}

fn verify(directory: &Path, model: &Model, cancel: Option<&AtomicBool>) -> Result<(), String> {
    if !fs::symlink_metadata(directory).map_err(io_error)?.is_dir() {
        return Err("Invalid managed model directory".into());
    }
    let mut count = 0;
    for entry in fs::read_dir(directory).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let meta = fs::symlink_metadata(entry.path()).map_err(io_error)?;
        if entry.file_name() == FINDER_FILE && meta.is_file() {
            continue;
        }
        let pinned = model
            .files
            .iter()
            .find(|file| entry.file_name() == file.name)
            .ok_or("Unexpected file in managed model")?;
        if !meta.is_file() || meta.len() != pinned.bytes {
            return Err(format!("Invalid managed model file: {}", pinned.name));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.nlink() != 1 {
                return Err("Hard links are forbidden in managed models".into());
            }
        }
        count += 1;
        let Some(cancel) = cancel else { continue };
        let mut reader = fs::File::open(entry.path())
            .map_err(io_error)?
            .take(pinned.bytes + 1);
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 128 * 1024];
        loop {
            check_cancel(cancel)?;
            let bytes = reader.read(&mut buffer).map_err(io_error)?;
            if bytes == 0 {
                break;
            }
            hash.update(&buffer[..bytes]);
        }
        if format!("{:x}", hash.finalize()) != pinned.sha256 {
            return Err(format!(
                "Digest mismatch for managed model file: {}",
                pinned.name
            ));
        }
    }
    if count != model.files.len() {
        return Err("Managed model is missing files".into());
    }
    Ok(())
}

fn vacant(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(io_error(error)),
    }
}

fn stage_and_publish(
    model: &Model,
    models: &Path,
    downloads: &Path,
    cancel: &AtomicBool,
    fetch: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    check_cancel(cancel)?;
    let live = models.join(model.id);
    if !vacant(&live)? {
        if verify(&live, model, Some(cancel)).is_ok() {
            return Ok(());
        }
        // Damaged or incomplete: fetched again, and replaced once the new
        // copy is whole. A cancelled check says nothing about the files.
        check_cancel(cancel)?;
    }
    let stage = managed_omlx::run_dir_in(downloads, STAGE_PREFIX).map_err(io_error)?;
    let payload = stage.path().join("payload");
    local_directory(&payload)?;
    fetch(&payload)?;
    verify(&payload, model, Some(cancel))?;
    check_cancel(cancel)?;
    let replaced = stage.path().join("replaced");
    let occupied = !vacant(&live)?;
    if occupied {
        fs::rename(&live, &replaced).map_err(io_error)?;
    }
    if let Err(error) = fs::rename(&payload, &live) {
        if occupied {
            let _ = fs::rename(&replaced, &live);
        }
        return Err(io_error(error));
    }
    Ok(())
}

/// Whether `model_id` is there, an error when its copy is incomplete or
/// altered ([`pull`] replaces such a copy, [`remove`] deletes it). Looks at
/// names and sizes: the contents are only hashed for a start.
pub fn installed(instance: &Instance, model_id: &str) -> Result<bool, String> {
    let model = selected(model_id)?;
    let models = model_path(instance)?;
    if vacant(&models)? {
        return Ok(false);
    }
    if !fs::symlink_metadata(&models).map_err(io_error)?.is_dir() {
        return Err("Invalid managed model directory".into());
    }
    let live = models.join(model.id);
    if vacant(&live)? {
        return Ok(false);
    }
    verify(&live, model, None)?;
    Ok(true)
}

fn verified_at(models: &Path, catalog: &[Model], cancel: &AtomicBool) -> Result<Vec<PathBuf>, String> {
    let mut found = Vec::new();
    if vacant(models)? {
        return Ok(found);
    }
    if !fs::symlink_metadata(models).map_err(io_error)?.is_dir() {
        return Err("Invalid managed model directory".into());
    }
    for model in catalog {
        let live = models.join(model.id);
        if vacant(&live)? || verify(&live, model, None).is_err() {
            continue;
        }
        if verify(&live, model, Some(cancel)).is_err() {
            check_cancel(cancel)?;
            return Err(DAMAGED.into());
        }
        found.push(live);
    }
    Ok(found)
}

/// The folders a start may show the server: every catalog model [`installed`]
/// finds whole, hashed now. Anything else in the store is never handed over,
/// and is no reason to refuse the start. [`DAMAGED`] for a wrong hash, which
/// [`installed`] cannot see.
pub fn verified(instance: &Instance, cancel: &AtomicBool) -> Result<Vec<PathBuf>, String> {
    verified_at(&model_path(instance)?, catalog(), cancel)
}

pub fn pull(
    instance: &Instance,
    model_id: &str,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
) -> Result<(), String> {
    if !cfg!(all(target_os = "macos", any(feature = "desktop", test))) {
        return Err("Managed model downloads require macOS desktop".into());
    }
    let _change = claim(instance)?;
    let model = selected(model_id)?;
    let models = model_dir(instance)?;
    let downloads = instance.dir().join("downloads");
    local_directory(&downloads)?;
    progress(0, model.download_bytes());
    stage_and_publish(model, &models, &downloads, cancel, |payload| {
        if crate::duscan::capacity_of(payload)
            .is_some_and(|(_, available)| available < model.download_bytes())
        {
            return Err(install::omlx::LOW_DISK.into());
        }
        let root = payload
            .parent()
            .ok_or("Missing managed model staging root")?;
        let temporary = crate::services::install_fence::RunTmp::create(root)?;
        let run = crate::services::install_fence::InstallRun::at(
            root.to_path_buf(),
            instance.state_dir(),
            &crate::paths::home_dir(),
            &temporary,
            "/usr/bin:/bin".into(),
        );
        let mut completed = 0;
        for file in model.files {
            let url = format!(
                "https://huggingface.co/{}/resolve/{}/{}",
                model.repository, model.revision, file.name
            );
            download(
                &run,
                &url,
                &payload.join(file.name),
                file.bytes,
                cancel,
                |bytes| {
                    progress(completed + bytes, model.download_bytes());
                },
            )?;
            completed += file.bytes;
        }
        Ok(())
    })?;
    progress(model.download_bytes(), model.download_bytes());
    Ok(())
}

fn download(
    run: &crate::services::install_fence::InstallRun,
    url: &str,
    destination: &Path,
    size: u64,
    cancel: &AtomicBool,
    progress: impl FnMut(u64),
) -> Result<(), String> {
    let mut command = Command::new("/usr/bin/curl");
    command
        .args([
            "--disable",
            "--fail",
            "--silent",
            "--location",
            "--max-redirs",
            "5",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "15",
            "--max-time",
            "1800",
            "--speed-time",
            "30",
            "--speed-limit",
            "1024",
            "--max-filesize",
        ])
        .arg(size.to_string())
        .arg("--output")
        .arg(destination)
        .arg(url);
    TRANSFERS.run(
        crate::services::install_fence::wrap(command, run)?,
        destination,
        size,
        cancel,
        progress,
    )
}

/// The downloads in flight. The quit ends one and waits until it is reaped:
/// the thread that watches it does not outlive the app, `curl` would.
struct Transfers {
    quitting: AtomicBool,
    running: Mutex<()>,
}

static TRANSFERS: Transfers = Transfers::new();

impl Transfers {
    const fn new() -> Self {
        Self {
            quitting: AtomicBool::new(false),
            running: Mutex::new(()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.running.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn shutdown(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        drop(self.lock());
    }

    /// Run `command`, which writes at most `size` bytes to `destination`.
    fn run(
        &self,
        mut command: Command,
        destination: &Path,
        size: u64,
        cancel: &AtomicBool,
        mut progress: impl FnMut(u64),
    ) -> Result<(), String> {
        let _running = self.lock();
        let check = || check_cancel(&self.quitting).and_then(|()| check_cancel(cancel));
        check()?;
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(io_error)?;
        let result = loop {
            if let Err(error) = check() {
                break Err(error);
            }
            let bytes = fs::metadata(destination).map_or(0, |info| info.len());
            if bytes > size {
                break Err("Managed model download exceeded its pinned size".into());
            }
            progress(bytes);
            match child.try_wait() {
                Ok(Some(status)) if status.success() => return Ok(()),
                Ok(Some(_)) => return Err("Managed model download failed".into()),
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(error) => break Err(io_error(error)),
            }
        };
        let _ = child.kill();
        let _ = child.wait();
        result
    }
}

/// End a download for the app's quit. None starts after it.
pub fn shutdown() {
    TRANSFERS.shutdown();
}

pub fn remove(instance: &Instance, model_id: &str, confirmed: bool) -> Result<(), String> {
    if !confirmed {
        return Err("Managed model deletion requires confirmation".into());
    }
    let _change = claim(instance)?;
    let model = selected(model_id)?;
    let live = model_dir(instance)?.join(model.id);
    if vacant(&live)? {
        return Ok(());
    }
    let downloads = instance.dir().join("downloads");
    local_directory(&downloads)?;
    discard(&live, &downloads)
}

/// Delete `live`, a catalog model's own folder in the app's store, in whatever
/// state it is: an incomplete or altered copy must not be the one the user
/// cannot get rid of. Moved out of the store first, so no part of it is left
/// there; a link goes itself, what it points at stays.
fn discard(live: &Path, downloads: &Path) -> Result<(), String> {
    let trash = managed_omlx::run_dir_in(downloads, STAGE_PREFIX).map_err(io_error)?;
    fs::rename(live, trash.path().join("removed")).map_err(io_error)?;
    trash.close().map_err(io_error)
}

#[cfg(test)]
mod tests;
