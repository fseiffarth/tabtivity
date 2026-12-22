//! Loading the phone host's launch agent on macOS. `launchctl bootout` returns
//! while the old host is still exiting, and a `bootstrap` in that window fails
//! (typically "5: Input/output error"): wait until the service is gone, then
//! bootstrap with a few retries. The waiting and retry rules take the
//! `launchctl` calls as closures, so they are tested on every OS.

use std::time::Duration;

/// Longer than launchd's default 20 s `ExitTimeOut`, after which it kills.
const GONE_POLLS: u32 = 100;
const GONE_PAUSE: Duration = Duration::from_millis(250);
const BOOTSTRAP_ATTEMPTS: u32 = 5;
const BOOTSTRAP_PAUSE: Duration = Duration::from_millis(500);

/// Wait, bounded, until `loaded` answers no. A service that never goes is left
/// for the bootstrap to report.
async fn wait_until_gone(mut loaded: impl FnMut() -> bool) {
    for _ in 0..GONE_POLLS {
        if !loaded() {
            return;
        }
        tokio::time::sleep(GONE_PAUSE).await;
    }
}

/// Run `bootstrap` until it succeeds, at most [`BOOTSTRAP_ATTEMPTS`] times;
/// the last failure's text otherwise.
async fn bootstrap_with_retry(mut bootstrap: impl FnMut() -> Result<(), String>) -> Result<(), String> {
    let mut attempt = 1;
    loop {
        match bootstrap() {
            Ok(()) => return Ok(()),
            Err(error) if attempt >= BOOTSTRAP_ATTEMPTS => return Err(error),
            Err(_) => tokio::time::sleep(BOOTSTRAP_PAUSE).await,
        }
        attempt += 1;
    }
}

#[cfg(target_os = "macos")]
fn domain() -> String {
    format!("gui/{}", unsafe { libc::getuid() })
}

/// `launchctl bootstrap` of `plist` into the user's session, with launchctl's
/// own words in the error.
#[cfg(target_os = "macos")]
pub(super) async fn bootstrap(plist: &std::path::Path) -> Result<(), String> {
    bootstrap_with_retry(|| {
        let output = crate::paths::command_no_window("launchctl")
            .args(["bootstrap", &domain()])
            .arg(plist)
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            return Ok(());
        }
        Err(format!(
            "launchctl bootstrap failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    })
    .await
}

/// Replace any loaded copy of `label` with the agent `plist` describes.
#[cfg(target_os = "macos")]
pub(super) async fn reload(label: &str, plist: &std::path::Path) -> Result<(), String> {
    let target = format!("{}/{label}", domain());
    let launchctl = |verb: &str| {
        crate::paths::command_no_window("launchctl")
            .args([verb, &target])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    };
    // A failure here just means it was not loaded.
    launchctl("bootout");
    wait_until_gone(|| launchctl("print")).await;
    // Lift a persisted disable from an earlier launchctl-level opt-out.
    launchctl("enable");
    bootstrap(plist).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn the_bootstrap_waits_for_the_old_service_to_go_but_not_forever() {
        let start = tokio::time::Instant::now();
        let mut left = 3;
        wait_until_gone(|| {
            left -= 1;
            left > 0
        })
        .await;
        assert_eq!(start.elapsed(), GONE_PAUSE * 2);

        let mut polls = 0;
        wait_until_gone(|| {
            polls += 1;
            true
        })
        .await;
        assert_eq!(polls, GONE_POLLS);
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_bootstrap_is_retried_and_the_last_reason_is_reported() {
        let mut calls = 0;
        let ok = bootstrap_with_retry(|| {
            calls += 1;
            if calls < 3 { Err("5: Input/output error".into()) } else { Ok(()) }
        })
        .await;
        assert_eq!((ok, calls), (Ok(()), 3));

        let mut calls = 0;
        let failed = bootstrap_with_retry(|| {
            calls += 1;
            Err(format!("attempt {calls}"))
        })
        .await;
        assert_eq!(failed, Err(format!("attempt {BOOTSTRAP_ATTEMPTS}")));
    }
}
