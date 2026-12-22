//! The daily look for newer releases: agent CLIs, Ollama and the app itself.

use app_core::CoreCtx;

use super::{check_updates_of, installed_specs};

/// The event every window hears after the daily check stored new answers; the
/// payload is the checked rows (`UpdateReport`), and a window re-reads
/// `agent_versions` for the whole picture.
pub const AGENT_UPDATES_CHECKED_EVENT: &str = "agent-updates-checked";

/// The event every window hears after the daily check stored a new answer for
/// Ollama's own release; no payload, a window re-reads `ollama_version_status`.
pub const OLLAMA_RELEASE_CHECKED_EVENT: &str = "ollama-release-checked";

/// The event every window hears after the daily check stored a new answer for
/// the app's own release; no payload, a window re-reads `app_release_status`.
pub const APP_RELEASE_CHECKED_EVENT: &str = "app-release-checked";

/// How long after launch the first daily check waits, so it never competes
/// with the window restoring its tabs.
const DAILY_CHECK_FIRST_DELAY: std::time::Duration = std::time::Duration::from_secs(90);

/// How often the daily check looks for a CLI whose last check is a day old.
/// Hourly, so a machine that sleeps or an app opened late still checks that day.
const DAILY_CHECK_TICK: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// [`DAILY_CHECK_TICK`] on a server, where the first tick usually comes before
/// the administrator has connected.
const SERVER_CHECK_TICK: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// Once a day per installed CLI, the "Check for update" a Manage CLIs card
/// offers, without the click: shortly after launch and then hourly, every
/// installed CLI with a known registry whose last check (clicked or not) is a
/// day old is asked ([`crate::services::agent_latest::due_agents`]), and so are
/// an installed Ollama ([`crate::commands::ollama::daily_release_check`]) and
/// the app's own release ([`crate::services::app_update::daily_release_check`]).
/// One request per due one, nothing else leaves the machine; nothing is installed. When
/// anything was asked, every window hears [`AGENT_UPDATES_CHECKED_EVENT`] and
/// re-reads the stored answers: the Models & agents menu and a new tab of the
/// CLI show them. Off with `Settings::daily_release_check` (Manage CLIs), read at
/// every tick: then nothing is asked until a click.
pub fn start_daily_update_check(ctx: CoreCtx) {
    app_core::rt::spawn(async move {
        tokio::time::sleep(DAILY_CHECK_FIRST_DELAY).await;
        loop {
            run_daily_update_check(&ctx).await;
            // A server daemon learns it is the administrator's only when they
            // connect, so it looks again soon; nothing is asked unless due.
            let tick = if crate::services::server::is_server() { SERVER_CHECK_TICK } else { DAILY_CHECK_TICK };
            tokio::time::sleep(tick).await;
        }
    });
}

/// Whether the user lets the app look up releases by itself
/// (`Settings::daily_release_check`, Manage CLIs). No settings file is the
/// default, on; a file that cannot be read counts as off, since the switch
/// cannot be told and a lookup is a request out.
fn release_check_enabled_in(path: &std::path::Path) -> bool {
    if !path.exists() {
        return crate::schema::Settings::default().daily_release_check();
    }
    crate::storage::read_json::<crate::schema::Settings>(path).is_ok_and(|settings| settings.daily_release_check())
}

/// Whether this process should look releases up by itself at all. On a server
/// only the administrator can act on a newer CLI, Ollama or server package, so
/// only the administrator's daemon asks — the account the gateway last named
/// an administrator here (`server::administrator_seen`); every other user's
/// daemon sends nothing.
fn release_check_is_ours(server: bool, administrator: bool) -> bool {
    !server || administrator
}

async fn run_daily_update_check(ctx: &CoreCtx) {
    use crate::services::agent_latest;

    if !release_check_is_ours(crate::services::server::is_server(), crate::services::server::administrator_seen()) {
        return;
    }

    // The switch is read at every tick, so a change applies without a restart.
    // Off: neither Ollama's nor any CLI's registry is asked; a click still is.
    let on = app_core::rt::spawn_blocking(|| release_check_enabled_in(&crate::storage::settings_path()))
        .await
        .unwrap_or(false);
    if !on {
        return;
    }

    // Ollama's own release, beside the CLIs' (`commands::ollama`); windows
    // re-read it through `ollama_version_status`.
    if crate::commands::ollama::daily_release_check().await {
        ctx.emit(OLLAMA_RELEASE_CHECKED_EVENT, ());
    }

    // The app's own release (`services::app_update`); windows re-read it
    // through `app_release_status` and show the update card.
    if crate::services::app_update::daily_release_check().await {
        ctx.emit(APP_RELEASE_CHECKED_EVENT, ());
    }

    let installed = installed_specs();
    let store = agent_latest::load();
    let due: std::collections::HashSet<&str> = agent_latest::due_agents(
        &store,
        installed.iter().map(|(spec, _)| spec.id),
        crate::clock::now_secs(),
        agent_latest::DAILY_EVERY_SECS,
    )
    .into_iter()
    .collect();
    if due.is_empty() {
        return;
    }
    let reports = check_updates_of(|id| due.contains(id), false).await;
    ctx.emit(AGENT_UPDATES_CHECKED_EVENT, &reports);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The daily release check's switch: absent is on, only an explicit false
    /// is off, an unreadable file is off, and an old `agent_limit_auto_handoff`
    /// beside it changes nothing.
    #[test]
    fn the_release_check_switch_reads_absent_as_on_and_false_as_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        assert!(release_check_enabled_in(&path), "no settings file: the default, on");
        for (json, want) in [
            ("{}", true),
            (r#"{"daily_release_check":true}"#, true),
            (r#"{"daily_release_check":false}"#, false),
            (r#"{"agent_limit_auto_handoff":true}"#, true),
            ("{not json", false),
        ] {
            std::fs::write(&path, json).unwrap();
            assert_eq!(release_check_enabled_in(&path), want, "{json}");
        }
    }

    /// The tick reads the switch before it asks Ollama or any registry, and
    /// those requests have no other background caller.
    #[test]
    fn the_daily_tick_reads_the_switch_before_any_request() {
        let this = include_str!("daily_check.rs");
        let start = this.find("async fn run_daily_update_check(").expect("tick");
        let end = this[start..].find("\n}\n").map_or(this.len(), |e| start + e);
        let tick = &this[start..end];
        let gate = tick.find("release_check_enabled_in(").expect("the tick reads the switch");
        assert!(gate < tick.find("ollama::daily_release_check().await").unwrap());
        assert!(gate < tick.find("app_update::daily_release_check().await").unwrap());
        assert!(gate < tick.find("check_updates_of(").unwrap());
        assert!(tick.contains("if !on {\n        return;"));
        let production = &this[..this.find("#[cfg(test)]").unwrap()];
        assert_eq!(production.matches("ollama::daily_release_check().await").count(), 1);
        assert_eq!(production.matches("app_update::daily_release_check().await").count(), 1);
        // The app's lookup has no other caller either.
        let service = include_str!("../../services/app_update.rs");
        let service = &service[..service.find("#[cfg(test)]").unwrap()];
        assert_eq!(service.matches("daily_release_check().await").count(), 0);
        assert_eq!(production.matches("run_daily_update_check(&ctx)").count(), 1);
    }

    #[test]
    fn a_server_looks_releases_up_for_its_administrator_alone() {
        assert!(release_check_is_ours(false, false), "the window looks for its own user");
        assert!(release_check_is_ours(true, true));
        assert!(!release_check_is_ours(true, false), "a user of a server can act on none of them");
    }
}
