//! The installed CLIs' versions, the newest releases of them, and the model
//! lists kept per installed build.

use super::{find_spec_by_id_or_bin, installed_source, installed_specs, probe_agent_version};

/// What version of each *installed* agent CLI is on this machine, against the
/// releases Tabtivity's flags and parsers were verified with.
///
/// Reported, never enforced: nothing here updates a CLI or refuses to launch
/// one. It exists so "somebody else's CLI moved under us" is a line in Manage
/// Agents (and in `cargo run --example agent_versions`) instead of a mystery
/// the next time a TUI parses wrong.
///
/// Only installed agents are probed, at most once a day per unchanged
/// executable (`PROBE_TTL`), all of them concurrently. `refresh` skips the
/// cache; that is what the panel's own re-check means. Each row carries the
/// CLI's last stored "Check for update", judged against this answer, so a card
/// shows it again without a request and a release since installed is not offered.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_versions(
    refresh: Option<bool>,
) -> Vec<crate::services::agent_versions::VersionReport> {
    use crate::services::{agent_latest, agent_versions as versions};

    let refresh = refresh.unwrap_or(false);
    let store = versions::load();
    let mut ready: std::collections::HashMap<&str, versions::VersionReport> =
        std::collections::HashMap::new();
    let mut probes = Vec::new();

    let installed = installed_specs();
    for (spec, path) in installed.iter().cloned() {
        // Installed, but nobody has checked what it answers: say so rather than
        // guessing a flag at a binary that may open a TUI instead.
        if !versions::is_supported(spec.id) {
            ready.insert(
                spec.id,
                versions::VersionReport::unread(spec.id, spec.label, true, None),
            );
            continue;
        }
        if !refresh {
            if let Some(seen) = store
                .get(spec.id)
                .filter(|seen| versions::fresh_for_path(seen, versions::PROBE_TTL, &path))
            {
                ready.insert(
                    spec.id,
                    versions::VersionReport::from_seen(spec.id, spec.label, seen, true),
                );
                continue;
            }
        }
        probes.push(tokio::spawn(async move {
            let result = probe_agent_version(spec, &path).await;
            (spec, path, result)
        }));
    }

    for probe in probes {
        let Ok((spec, path, result)) = probe.await else {
            continue;
        };
        // No fence to probe in: say so on the row, and keep it out of the
        // cache, so installing the fence is all the next read needs.
        if let Err(refusal) = &result {
            if crate::services::install_fence::is_refusal(refusal) {
                ready.insert(
                    spec.id,
                    versions::VersionReport::unread(spec.id, spec.label, true, Some(refusal.clone())),
                );
                continue;
            }
        }
        let seen = versions::remember(spec.id, result, &path);
        ready.insert(
            spec.id,
            versions::VersionReport::from_seen(spec.id, spec.label, &seen, false),
        );
    }

    // Registry order, so the rows line up with the Manage Agents list.
    let checks = agent_latest::load();
    installed
        .into_iter()
        .filter_map(|(spec, path)| {
            let mut report = ready.remove(spec.id)?;
            report.update = checks.get(spec.id).map(|checked| {
                let current = agent_latest::current_version(spec.id, &path, report.version.clone());
                agent_latest::UpdateReport::new(spec.id, current, checked)
            });
            Some(report)
        })
        .collect()
}

/// Ask installed CLIs' registries for their newest release — each Manage CLIs
/// card's "Check for update" (`id`), or every installed CLI when `id` is
/// `None`; the agent twin of `check_ollama_updates`. On a click (and once a
/// day without one, [`start_daily_update_check`]): one request per CLI that has a known registry, all at once, each settled on its
/// own so one registry being down costs only its row. The installed versions
/// are re-read first, so a CLI that updated itself since the last probe is not
/// offered the update it already has. Each answer is stored for `agent_versions`
/// to hand back.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn check_agent_updates(id: Option<String>) -> Vec<crate::services::agent_latest::UpdateReport> {
    check_updates_of(|spec_id| id.as_deref().is_none_or(|id| id == spec_id), true).await
}

/// Check the registries of the installed CLIs `wanted` picks, all at once, and
/// store each answer. `refresh` re-probes every installed version first (a
/// click: the CLI may have updated itself since); the daily check takes the
/// cached probes, which `agent_versions` re-reads whenever an executable
/// changed, rather than spawning every CLI once a day in the background.
pub(super) async fn check_updates_of(
    wanted: impl Fn(&str) -> bool,
    refresh: bool,
) -> Vec<crate::services::agent_latest::UpdateReport> {
    use crate::services::agent_latest;

    let mut probed: std::collections::HashMap<String, Option<String>> = agent_versions(Some(refresh))
        .await
        .into_iter()
        .map(|report| (report.agent, report.version))
        .collect();
    let mut checks = Vec::new();
    let installed = installed_specs();
    for (spec, path) in installed.into_iter().filter(|(spec, _)| wanted(spec.id)) {
        let source = agent_latest::source_for(spec.id);
        let current = agent_latest::current_version(spec.id, &path, probed.remove(spec.id).flatten());
        checks.push(tokio::spawn(async move {
            let latest = match source {
                Some(source) => Some(agent_latest::fetch_latest(source).await),
                None => None,
            };
            (spec.id, current, latest)
        }));
    }

    let mut reports = Vec::new();
    for check in checks {
        let Ok((agent, current, latest)) = check.await else {
            continue;
        };
        let checked = agent_latest::remember(agent, latest);
        reports.push(agent_latest::UpdateReport::new(agent, current, &checked));
    }
    reports
}

/// Stop reminding the user that `agent`'s installed version has moved past what
/// Tabtivity was verified against.
///
/// Keyed by the version, not by a flag: the notice comes back on the *next*
/// release, which is the only time it has something new to say.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn dismiss_agent_version(agent: String, version: String) -> Result<(), String> {
    let spec = find_spec_by_id_or_bin(&agent).ok_or_else(|| format!("unknown agent: {agent}"))?;
    if version.trim().is_empty() {
        return Err("no version to dismiss".into());
    }
    crate::services::agent_versions::dismiss(spec.id, version.trim());
    Ok(())
}

/// `remembered_model_rows({ agent, scope })` → `{ title?, rows }`, what
/// `agent`'s own model picker drew last time in this build of it, in a session
/// of the same `scope` (`services::model_rows`), for a model sheet to list
/// while the session draws its picker; `null` when none. Never what another
/// scope's screen drew (gap 95).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remembered_model_rows(agent: String, scope: String) -> Option<crate::services::model_rows::Rows> {
    use crate::services::model_rows;
    app_core::rt::spawn_blocking(move || {
        let (id, source) = installed_source(&agent)?;
        model_rows::rows_in(&model_rows::store_path(), id, &scope, Some(&source))
    })
    .await
    .ok()
    .flatten()
}

/// `remember_model_rows({ agent, scope, rows: { title?, rows } })`: keep what
/// `agent`'s picker just drew for its installed build, under the `scope` of
/// the tab it was read in. A patch of that one entry.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remember_model_rows(agent: String, scope: String, rows: crate::services::model_rows::Rows) -> Result<(), String> {
    use crate::services::model_rows;
    app_core::rt::spawn_blocking(move || {
        let (id, source) = installed_source(&agent).ok_or_else(|| format!("unknown agent: {agent}"))?;
        model_rows::remember_rows_in(&model_rows::store_path(), id, &scope, Some(&source), rows)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `model_catalog({ agent })` → `{ fetched, title?, rows, efforts }`, the model
/// list `agent` printed on its own in Tabtivity's probe home
/// (`services::model_catalog`), for a model sheet to list while the session
/// draws its picker; `null` when none is kept or the CLI has no listing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn model_catalog(agent: String) -> Option<crate::services::model_catalog::Catalog> {
    use crate::services::model_catalog;
    app_core::rt::spawn_blocking(move || {
        let spec = crate::services::agent_registry::find_spec_by_id_or_bin(&agent)?;
        model_catalog::catalog_in(&model_catalog::store_path(), spec.id)
    })
    .await
    .ok()
    .flatten()
}
