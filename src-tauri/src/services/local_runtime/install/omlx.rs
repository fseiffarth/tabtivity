//! Managed oMLX, step 2 of docs/omlx_macos_plan.md. Only a dedicated
//! operation can stage a bundle. An external oMLX record, its address and
//! its saved sub key have no role here. No staged build is auto-startable.

use super::{install_root_of, Answer, InstallPlan, RuntimeKind, INSTALL_FAILED};
use crate::services::local_runtime::process;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use crate::services::local_runtime::managed_omlx::Instance;

pub const VERSION: &str = "0.8.8";
pub const LOW_DISK: &str = "insufficient_disk";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Release {
    variant: &'static str,
    digest: &'static str,
    /// The download.
    bytes: u64,
    /// `oMLX.app` once copied out, every file rounded up to a 4 KiB block.
    unpacked: u64,
}

// GitHub release v0.8.8 asset digests. Both DMGs have the same version
// number but different minimum systems and different bytes.
const SEQUOIA: Release = Release {
    variant: "macos15-sequoia",
    bytes: 393_616_166,
    unpacked: 1_799_360_512,
    digest: "4cb3db5b249fb812f899fea5bbcb99cee7193a025a2e6262a8b1b7226d9f31a5",
};
const TAHOE: Release = Release {
    variant: "macos26-27",
    bytes: 405_713_781,
    unpacked: 1_871_122_432,
    digest: "cfe85a3fd7f022ed467a80c406fa28447befdd90d72889a1d761f0ef5e4614de",
};

/// The app's own designated requirement, read from both 0.8.8 images: its
/// bundle id, signed with this Developer ID team's certificate. `anchor apple
/// generic` alone holds for any program of any registered Apple developer.
const SIGNER: &str = concat!(
    "identifier \"app.omlx\" and anchor apple generic ",
    "and certificate 1[field.1.2.840.113635.100.6.2.6] exists ", // privacy-check: ok — Apple's public certificate OID
    "and certificate leaf[field.1.2.840.113635.100.6.1.13] exists ", // privacy-check: ok — Apple's public certificate OID
    "and certificate leaf[subject.OU] = \"PSK5Q5T46L\"",
);

fn select(arm: &str, os: &str) -> Option<Release> {
    if arm.trim() != "1" {
        return None;
    }
    match os.trim().split('.').next()? {
        "15" => Some(SEQUOIA),
        "26" | "27" => Some(TAHOE),
        _ => None,
    }
}

pub fn supported() -> bool {
    current().is_some()
}

pub fn download_bytes() -> Option<u64> {
    current().map(|release| release.bytes)
}

/// Room for the folder entries of some 53,000 files, and for the trial.
const SPACE_MARGIN: u64 = 256 * 1024 * 1024;

// The image and the copy made from it are on the disk at the same time.
fn check_space(release: Release, capacity: Option<(u64, u64)>) -> Result<(), String> {
    let needed = release.bytes + release.unpacked + SPACE_MARGIN;
    if capacity.is_some_and(|(_, available)| available < needed) {
        return Err(LOW_DISK.into());
    }
    Ok(())
}

fn current() -> Option<Release> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    // Test hardware, including an Intel build running under Rosetta.
    let read = |program: &str, args: &[&str]| {
        let out = std::process::Command::new(program)
            .args(args)
            .env_clear()
            .output()
            .ok()?;
        out.status
            .success()
            .then(|| String::from_utf8(out.stdout).ok())
            .flatten()
    };
    select(
        &read("/usr/sbin/sysctl", &["-n", "hw.optional.arm64"])?,
        &read("/usr/bin/sw_vers", &["-productVersion"])?,
    )
}

/// All paths below the scratch directory are private to this attempt.
/// Check the pinned bytes before asking macOS to interpret the disk image.
/// Never put a mount under the user's /Volumes or launch the GUI installer.
fn plan(release: Release, dir: &Path) -> InstallPlan {
    let url = format!(
        "https://github.com/jundot/omlx/releases/download/v{VERSION}/oMLX-{VERSION}-{}.dmg",
        release.variant
    );
    let destination = crate::quote::posix(&dir.join("oMLX.app").to_string_lossy());
    let script = format!(
        r#"set -eu
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
image="${{TMPDIR:?}}/package.dmg"
mount="$TMPDIR/image"
app={destination}
cancellable=yes
test ! -e "$app" && test ! -L "$app" || exit 1
check_cancel() {{
    if test -f "$TMPDIR/.cancel"; then echo 'Cancelled'; exit 1; fi
}}
# step SECONDS COMMAND...: run one tool, ended on cancel or past its limit.
step() {{
    left=$1
    shift
    "$@" &
    pid=$!
    while kill -0 "$pid" 2>/dev/null; do
        if test "$left" -le 0 || {{ test "$cancellable" = yes && test -f "$TMPDIR/.cancel"; }}; then
            kill -9 "$pid" 2>/dev/null || true
            wait "$pid" || true
            echo "Stopped $1"
            exit 1
        fi
        left=$((left - 1))
        /bin/sleep 1
    done
    wait "$pid"
}}
# A scanner can hold the volume for a moment ("Resource busy"). It is
# read-only, so forcing it out loses nothing.
release() {{
    for delay in 1 2 4; do
        if /usr/bin/hdiutil detach "$mount" -force; then return 0; fi
        /bin/sleep "$delay"
    done
    /usr/bin/hdiutil detach "$mount" -force
}}
check_cancel
echo 'Downloading oMLX {VERSION}'
step 21600 /usr/bin/curl -q -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 20 --speed-limit 1000 --speed-time 60 -o "$image" '{url}'
check_cancel
echo 'Checking package digest'
actual=$(/usr/bin/shasum -a 256 < "$image")
test "${{actual%% *}}" = '{digest}' || {{ echo 'Unexpected oMLX digest'; exit 1; }}
check_cancel
/bin/mkdir "$mount"
# Not cancelled half-way: that could leave a volume attached.
cancellable=no
trap '/usr/bin/hdiutil detach "$mount" -force' EXIT
step 300 /usr/bin/hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$image"
cancellable=yes
trap release EXIT
check_cancel
test -d "$mount/oMLX.app" && test ! -L "$mount/oMLX.app" || exit 1
step 1800 /usr/bin/ditto "$mount/oMLX.app" "$app"
release
trap - EXIT
/bin/rm -f "$image"
echo 'Checking oMLX code signature'
step 1800 /usr/bin/codesign --verify --deep --strict -R={signer} "$app"
step 900 /usr/sbin/spctl --assess --type execute "$app"
check_cancel
"#,
        digest = release.digest,
        signer = crate::quote::posix(SIGNER),
    );
    InstallPlan {
        script,
        dir: dir.to_owned(),
        version: Some(VERSION.into()),
    }
}

fn failed(reason: impl std::fmt::Display) -> String {
    format!("{INSTALL_FAILED}: {reason}")
}

/// The release's embedded interpreter and framework, following upstream's
/// PythonRuntime.swift. Never search PATH, a system Python or a dev override.
#[derive(Debug)]
struct Bundle {
    python: PathBuf,
    home: PathBuf,
    imports: std::ffi::OsString,
}

impl Bundle {
    fn inspect(stage: &Path) -> Result<Self, String> {
        let root = stage.canonicalize().map_err(failed)?;
        let app = root.join("oMLX.app");
        let resources = app.join("Contents").join("Resources");
        let layers = resources.join("Python");
        let home = layers.join("cpython-3.11");
        let python = home.join("bin").join("python3");
        let site = layers
            .join("framework-mlx-base")
            .join("lib")
            .join("python3.11")
            .join("site-packages");
        // The interpreter may be a relative symlink within its own layer.
        // Nothing in the launch environment may point outside the bundle.
        for path in [&app, &resources, &resources.join("omlx"), &home, &site, &python] {
            if !path.canonicalize().map_err(failed)?.starts_with(&app) {
                return Err(failed("oMLX component outside the verified bundle"));
            }
        }
        if !python.is_file() || !site.is_dir() || !resources.join("omlx").is_dir() {
            return Err(failed("incomplete oMLX bundle"));
        }
        let imports = std::env::join_paths([resources, site]).map_err(failed)?;
        Ok(Self { python, home, imports })
    }

    fn interpreter(&self, work: &Path) -> std::process::Command {
        let mut cmd = crate::paths::command_no_window(&self.python);
        cmd.current_dir(work)
            .env_clear()
            .env("HOME", work)
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("PYTHONHOME", &self.home)
            .env("PYTHONPATH", &self.imports)
            // No current folder on sys.path, user site or bytecode writes.
            .args(["-P", "-s", "-B"]);
        cmd
    }

    fn command(&self, work: &Path) -> std::process::Command {
        let mut cmd = self.interpreter(work);
        cmd.args(["-m", "omlx.cli"]);
        cmd
    }

    fn verify_version(&self, state: &Path, stage: &Path) -> Result<(), String> {
        let home = tempfile::tempdir_in(state).map_err(failed)?;
        let work = home.path().canonicalize().map_err(failed)?;
        let run = crate::services::install_fence::ProbeRun::at(
            stage.to_owned(),
            state,
            &crate::paths::home_dir(),
            &work,
            &work,
        );
        let mut cmd = self.command(&work);
        cmd.arg("--version");
        let fenced = clean_probe(cmd, &run)?;
        // The first run of a bundle: no bytecode yet, and macOS scans each library.
        let limit = Duration::from_secs(120);
        let (ok, text) = process::run_bounded(fenced, limit).map_err(failed)?;
        if !ok || text.lines().next().map(str::trim) != Some(VERSION) {
            return Err(failed("the bundled oMLX CLI did not report the pinned version"));
        }
        Ok(())
    }
}

fn clean_probe(
    cmd: std::process::Command,
    run: &crate::services::install_fence::ProbeRun,
) -> Result<std::process::Command, String> {
    let mut fenced = crate::services::install_fence::wrap_probe(cmd, run).map_err(failed)?;
    // Wrapping a command carries its explicit settings, including the probe's
    // own TMPDIR. Clear the inherited environment on the outer command too.
    let env: Vec<_> = fenced
        .get_envs()
        .filter_map(|(k, v)| Some((k.to_owned(), v?.to_owned())))
        .collect();
    fenced.env_clear().envs(env);
    Ok(fenced)
}

/// A checked candidate, still separate from any active installation.
/// Dropping it rolls the attempt back, including failed readiness checks.
#[derive(Debug)]
struct Candidate {
    directory: tempfile::TempDir,
    _lease: Lease,
    _update: process::KindUpdate,
}

impl Candidate {
    fn path(&self) -> &Path {
        self.directory.path()
    }
}

/// One process at a time per state folder: a second window has its own kind
/// lock and its own server list, and would remove the build or the model this
/// one's server runs. An install, a start, the server itself and a change of
/// the model store each hold one; the file lock below goes with the last of
/// them in this process, so none gives up what another still needs.
#[derive(Debug)]
pub(crate) struct Lease(PathBuf);

/// The leases of this process, by lock file.
static LEASES: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn leases() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
    LEASES.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Lease {
    pub(crate) fn claim(state: &Path) -> Result<Self, String> {
        use crate::services::process_lease as lease;
        let path = lease::path_in(state, "managed-omlx");
        let mut held = leases();
        if !held.contains(&path) && !lease::claim_at(&path, false) {
            return Err(format!("{}: another window uses the managed oMLX", process::BUSY));
        }
        held.push(path.clone());
        Ok(Self(path))
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut held = leases();
        if let Some(at) = held.iter().position(|path| *path == self.0) {
            held.swap_remove(at);
        }
        if !held.contains(&self.0) {
            crate::services::process_lease::release_at(&self.0);
        }
    }
}

/// Backend-only managed install. The kind lock spans staging, the headless
/// trial and publication. Existing external records are never consulted.
pub fn install_in(state: &Path, emit: &dyn Fn(&str)) -> Result<Answer<PathBuf>, String> {
    install_with_cancel_in(state, emit, &AtomicBool::new(false))
}

pub fn install_with_cancel_in(
    state: &Path,
    emit: &dyn Fn(&str),
    cancel: &AtomicBool,
) -> Result<Answer<PathBuf>, String> {
    match stage_in(state, emit, cancel)? {
        Answer::Unsupported(why) => Ok(Answer::Unsupported(why)),
        Answer::Known(candidate) => {
            #[cfg(any(target_os = "macos", all(unix, test)))]
            {
                emit("Checking headless oMLX startup");
                trial::run(state, candidate.path(), &Bundle::inspect(candidate.path())?, cancel)?;
                emit("Activating verified oMLX");
                publish(candidate, state, cancel).map(Answer::Known)
            }
            #[cfg(not(any(target_os = "macos", all(unix, test))))]
            {
                drop(candidate.directory);
                Ok(Answer::unsupported(super::WHY_INSTALL_UNMEASURED))
            }
        }
    }
}

const ACTIVE: &str = ".omlx-active";
const GENERATION_PREFIX: &str = ".omlx-stage-";

fn generation(root: &Path, name: &str) -> Result<PathBuf, String> {
    let valid = name
        .strip_prefix(GENERATION_PREFIX)
        .is_some_and(|suffix| suffix.len() == 6 && suffix.bytes().all(|b| b.is_ascii_alphanumeric()));
    if !valid {
        return Err(failed("invalid oMLX activation record"));
    }
    let path = root.join(name);
    if !fs::symlink_metadata(&path).map_err(failed)?.is_dir() {
        return Err(failed("invalid oMLX build directory"));
    }
    Bundle::inspect(&path)?;
    Ok(path)
}

pub fn active_bundle_in(state: &Path) -> Result<Option<PathBuf>, String> {
    let root = install_root_of(state);
    let marker = root.join(ACTIVE);
    match fs::symlink_metadata(&marker) {
        Ok(meta) if meta.is_file() && meta.len() == (GENERATION_PREFIX.len() + 6) as u64 => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(failed("invalid oMLX activation record")),
    }
    let name = fs::read_to_string(marker).map_err(failed)?;
    generation(&root, &name).map(Some)
}

pub fn installed_version_in(state: &Path) -> Result<Option<String>, String> {
    let Some(path) = active_bundle_in(state)? else {
        return Ok(None);
    };
    let marker = path.join("verified-version");
    let meta = fs::symlink_metadata(&marker).map_err(failed)?;
    if !meta.is_file() || meta.len() > 32 {
        return Err(failed("invalid oMLX version marker"));
    }
    let version = fs::read_to_string(marker).map_err(failed)?;
    if version.split('.').count() != 3
        || !version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(failed("invalid oMLX version marker"));
    }
    Ok(Some(version))
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        return Err(failed("oMLX installation cancelled"));
    }
    Ok(())
}

#[cfg(any(target_os = "macos", all(unix, test)))]
fn publish(candidate: Candidate, state: &Path, cancel: &AtomicBool) -> Result<PathBuf, String> {
    let root = install_root_of(state);
    let name = candidate
        .path()
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| failed("invalid oMLX staging directory"))?
        .to_owned();
    let path = generation(&root, &name)?;
    let marker = path.join("verified-version");
    fs::write(&marker, VERSION).map_err(failed)?;
    sync_tree(&path, cancel)?;
    // On macOS this one also empties the drive's own cache, after everything
    // above was handed to the drive.
    fs::File::open(&marker).and_then(|file| file.sync_all()).map_err(failed)?;
    check_cancel(cancel)?;
    // Publish one atomic pointer only after the bundle is fully written. A
    // failed pointer write drops the new generation and leaves the old one.
    crate::storage::write_private_atomic(&root.join(ACTIVE), name.as_bytes()).map_err(failed)?;
    let _ = candidate.directory.keep();
    // This build passed its trial and is the one a start uses. The one it
    // replaced has no reader left (the lease), at almost 2 GB each.
    prune(&root, Some(&name));
    Ok(path)
}

/// Remove every staged or replaced build in `root` but `keep`: what a killed
/// app left behind, and the build an update replaced. Best effort. The caller
/// holds the kind lock and the [`Lease`], and runs no server.
fn prune(root: &Path, keep: Option<&str>) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let ours = name
            .to_str()
            .is_some_and(|name| name.starts_with(GENERATION_PREFIX) && Some(name) != keep);
        // `file_type` does not follow a link.
        if !ours || !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        #[cfg(target_os = "macos")]
        detach_leftover(&entry.path());
        if let Err(err) = fs::remove_dir_all(entry.path()) {
            eprintln!("managed oMLX: could not remove an unused build: {err}");
        }
    }
}

/// A script killed between attach and detach leaves its image mounted inside
/// the staging folder, which then cannot be removed.
#[cfg(target_os = "macos")]
fn detach_leftover(stage: &Path) {
    use std::os::unix::fs::MetadataExt;
    let Ok(device) = fs::symlink_metadata(stage).map(|meta| meta.dev()) else { return };
    let Ok(runs) = fs::read_dir(stage.join(".tmp")) else { return };
    for run in runs.flatten() {
        let mount = run.path().join("image");
        if !fs::symlink_metadata(&mount).is_ok_and(|meta| meta.is_dir() && meta.dev() != device) {
            continue;
        }
        let mut cmd = std::process::Command::new("/usr/bin/hdiutil");
        cmd.env_clear().arg("detach").arg(&mount).arg("-force");
        let _ = process::run_bounded(cmd, Duration::from_secs(30));
    }
}

#[cfg(any(target_os = "macos", all(unix, test)))]
fn sync_tree(path: &Path, cancel: &AtomicBool) -> Result<(), String> {
    check_cancel(cancel)?;
    for entry in fs::read_dir(path).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let kind = entry.file_type().map_err(failed)?;
        if kind.is_dir() {
            sync_tree(&entry.path(), cancel)?;
        } else if kind.is_file() {
            flush(&entry.path()).map_err(failed)?;
        }
    }
    flush(path).map_err(failed)
}

/// Plain `fsync`. On macOS `File::sync_all` is `F_FULLFSYNC`, which empties
/// the drive's cache each time: minutes over a bundle of 46,000 files.
#[cfg(any(target_os = "macos", all(unix, test)))]
fn flush(path: &Path) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let file = fs::File::open(path)?;
    // SAFETY: the descriptor stays open for the call.
    if unsafe { libc::fsync(file.as_raw_fd()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(any(target_os = "macos", all(unix, test)))]
mod trial;

pub fn start(instance: &Instance) -> Result<Answer<()>, String> {
    if !supported() {
        return Ok(Answer::unsupported(super::WHY_INSTALL_UNMEASURED));
    }
    #[cfg(any(target_os = "macos", all(unix, test)))]
    {
        let _lease = Lease::claim(instance.state_dir())?;
        trial::start(instance)
    }
    #[cfg(not(any(target_os = "macos", all(unix, test))))]
    {
        let _ = instance;
        Ok(Answer::unsupported(super::WHY_INSTALL_UNMEASURED))
    }
}

pub fn stop(instance: &Instance) -> Result<Answer<()>, String> {
    #[cfg(any(target_os = "macos", all(unix, test)))]
    {
        trial::stop(instance)
    }
    #[cfg(not(any(target_os = "macos", all(unix, test))))]
    {
        let _ = instance;
        Ok(Answer::Known(()))
    }
}

pub fn running(instance: &Instance) -> bool {
    #[cfg(any(target_os = "macos", all(unix, test)))]
    {
        trial::running(instance)
    }
    #[cfg(not(any(target_os = "macos", all(unix, test))))]
    {
        let _ = instance;
        false
    }
}

pub fn owns_any() -> bool {
    #[cfg(any(target_os = "macos", all(unix, test)))]
    {
        trial::owns_any()
    }
    #[cfg(not(any(target_os = "macos", all(unix, test))))]
    false
}

pub fn shutdown_all() {
    #[cfg(any(target_os = "macos", all(unix, test)))]
    trial::shutdown_all();
}

fn stage_in(state: &Path, emit: &dyn Fn(&str), cancel: &AtomicBool) -> Result<Answer<Candidate>, String> {
    let Some(release) = current() else {
        return Ok(Answer::unsupported(super::WHY_INSTALL_UNMEASURED));
    };
    if !super::fence_available() {
        return Ok(Answer::unsupported(super::WHY_FENCE_UNAVAILABLE));
    }
    let kind = RuntimeKind::Omlx;
    let update = process::KindUpdate::claim(kind)?;
    if process::owns_kind(kind) || owns_any() {
        return Ok(Answer::unsupported(super::WHY_STOP_FIRST));
    }
    check_cancel(cancel)?;
    let lease = Lease::claim(state)?;
    let root = install_root_of(state);
    std::fs::create_dir_all(&root).map_err(failed)?;
    // Before the space check. An unreadable record says nothing about which
    // build is the last working one, so then all of them stay for now.
    if let Ok(active) = active_bundle_in(state) {
        prune(&root, active.as_deref().and_then(Path::file_name).and_then(|name| name.to_str()));
    }
    check_space(release, crate::duscan::capacity_of(&root))?;
    let directory = tempfile::Builder::new()
        .prefix(GENERATION_PREFIX)
        .tempdir_in(&root)
        .map_err(failed)?;
    let install = plan(release, directory.path());
    if let Answer::Unsupported(why) = super::run_script_cancelable(kind, &install, state, emit, cancel)? {
        return Ok(Answer::Unsupported(why));
    }
    check_cancel(cancel)?;
    emit("Checking bundled oMLX version");
    let candidate = Candidate {
        directory,
        _lease: lease,
        _update: update,
    };
    Bundle::inspect(candidate.path())?.verify_version(state, candidate.path())?;
    Ok(Answer::Known(candidate))
}

#[cfg(test)]
mod tests;
