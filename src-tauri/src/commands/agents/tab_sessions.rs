//! What a tab's Agents view, Chat and Prompts panel ask about one agent tab's
//! conversation: its model, goal, title, limit, prompts, transcript, tool
//! outputs and changes, and where it goes next (resume, undo, handoff, a move).

use crate::tauri_host::Ctx;

/// Which model the tab launched as `agent` with launch id `session_id` last
/// answered with, read from the CLI's own transcript
/// (`services::agent_session::agent_session_model`). `None` when the agent
/// keeps no transcript Tabtivity reads, or it holds no answer yet — the Agents
/// view then shows no tag rather than a guessed one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_model(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Option<String> {
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        let kind = host_transcript_kind(&agent);
        return read_host_copy(copy, move |path| {
            crate::services::agent_session::last_model_in_transcript(path, kind)
        })
        .await
        .flatten();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_model(
            &agent,
            project_id.as_deref(),
            &session_id,
        )
    })
    .await
    .ok()
    .flatten()
}

/// Whether the tab launched as `agent` with launch id `session_id` is
/// pursuing a `/goal`, read from the session's own record
/// (`services::agent_session::agent_session_goal`). `None` when the agent
/// keeps none Tabtivity reads; the GOAL mark then goes by the tab's footer.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_goal(
    agent: String,
    project_id: Option<String>,
    session_id: String,
) -> Option<bool> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_goal(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// The title Antigravity gave the conversation of the tab launched as `agent`
/// with launch id `session_id` (`services::agent_session::agent_session_title`):
/// what names the tab while it holds its automatic name. `None` for any other
/// CLI, or while there is no title.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_title(
    agent: String,
    project_id: Option<String>,
    session_id: String,
) -> Option<String> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_title(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// The usage limit the tab launched as `agent` with launch id `session_id`
/// stands on: its last turn ended on the CLI's limit error and nothing went in
/// since (`services::agent_session::agent_session_limit`). Claude only; `None`
/// for a tab that is not limited, or whose transcript Tabtivity does not read.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_limit(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Option<crate::services::agent_session::TranscriptLimit> {
    if agent != "claude" {
        return None;
    }
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        return read_host_copy(copy, crate::services::agent_session::claude_limit_in_transcript)
            .await
            .flatten();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_limit(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// The last prompt the tab launched as `agent` with launch id `session_id`
/// was given, however it was submitted — typed in the terminal included —
/// read from the CLI's own transcript
/// (`services::agent_session::agent_session_last_prompt`). `None` when the
/// agent keeps no transcript Tabtivity reads, or it holds no prompt yet.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_last_prompt(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Option<String> {
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        let kind = host_transcript_kind(&agent);
        return read_host_copy(copy, move |path| {
            crate::services::agent_session::last_prompt_in_transcript(path, kind)
        })
        .await
        .flatten();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_last_prompt(
            &agent,
            project_id.as_deref(),
            &session_id,
        )
    })
    .await
    .ok()
    .flatten()
}

/// The newest prompts the tab launched as `agent` with launch id `session_id`
/// was given, each with the moment its transcript says it went — messages
/// sent while the agent was working included
/// (`services::agent_session::agent_session_recent_prompts`). What the prompt
/// chart adopts typed prompts from; empty when there is no transcript to read.
/// `remote_host`, on this and the two reads above, is the host a remote
/// project's tab runs on (as for [`agent_tab_transcript`]): the tail is read
/// off the local copy of that host's transcript.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_recent_prompts(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Vec<crate::services::agent_session::TranscriptPrompt> {
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        let kind = host_transcript_kind(&agent);
        return read_host_copy(copy, move |path| {
            crate::services::agent_session::recent_prompts_in_transcript(path, kind)
        })
        .await
        .flatten()
        .unwrap_or_default();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_recent_prompts(
            &agent,
            project_id.as_deref(),
            &session_id,
        )
    })
    .await
    .unwrap_or_default()
}

/// The local copy of the conversation of a tab on a remote project's host
/// (`services::remote_transcript`), grown first: `Some(None)` when there is
/// nothing to read yet (or it cannot be read), `None` for a tab that runs here.
async fn host_tab_copy(
    ctx: &Ctx,
    agent: &str,
    project_id: Option<&str>,
    remote_host: Option<&str>,
    session_id: &str,
    host_model: Option<bool>,
) -> Option<Option<std::path::PathBuf>> {
    let (project, host) = (project_id?, remote_host?);
    note_host_model(session_id, host_model);
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    use crate::services::remote_transcript::HostCopy;
    match crate::services::remote_transcript::host_tab_copy(pool, agent, project, host, session_id).await? {
        HostCopy::At(path) => Some(Some(path)),
        HostCopy::NotYet | HostCopy::Unavailable(_) => Some(None),
    }
}

/// A reader's `hostModel`: the tab with launch id `session_id` runs on its
/// machine's own model server (`local_runtime::host_spawn`), so its store is
/// read below the machine's `-agent-home-local` home. A spawn of this process
/// notes it too; this covers a tab read before it was spawned again.
fn note_host_model(session_id: &str, host_model: Option<bool>) {
    if host_model == Some(true) {
        crate::services::local_runtime::host_spawn::remember_tab(session_id);
    }
}

/// How a host tab's local copy ([`host_tab_copy`]) is parsed: a Codex
/// rollout, else Claude's transcript (the only other CLI copied that way).
fn host_transcript_kind(agent: &str) -> crate::services::agent_session::TranscriptKind {
    use crate::services::agent_session::TranscriptKind;
    if agent == "codex" { TranscriptKind::Codex } else { TranscriptKind::Claude }
}

/// `read` of a host tab's local copy, off the async runtime.
async fn read_host_copy<T: Send + 'static>(
    copy: Option<std::path::PathBuf>,
    read: impl FnOnce(&std::path::Path) -> T + Send + 'static,
) -> Option<T> {
    let path = copy?;
    app_core::rt::spawn_blocking(move || read(&path)).await.ok()
}

/// The plan or notes an Antigravity chat wrote and linked from an answer
/// (`[plan.md](file:///…/brain/<id>/plan.md)`), for the Chat's read-only
/// document dialog: the text of that file of **this tab's own conversation**
/// (`services::agent_artifacts` — the conversation comes from the tab's hook
/// record, never from `target`), or `None` for anything else. `session_id` is
/// the tab's launch id, as `agent_tab_transcript` takes it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_artifact(
    project_id: Option<String>,
    tab_dir: String,
    session_id: String,
    target: String,
) -> Option<crate::services::agent_artifacts::Artifact> {
    if target.is_empty() || target.len() > 1024 {
        return None;
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_artifacts::read_for_tab(project_id.as_deref(), &tab_dir, &session_id, &target)
    })
    .await
    .ok()
    .flatten()
}

/// The whole output of one tool call of the tab's conversation (`call`, a
/// step's `full` id): the desktop Chat's "Show full output" under a cut
/// detail. Takes `agent_tab_transcript`'s arguments for which conversation
/// (`chat`, `subagent`; a remote project's tab reads the local copy of its
/// host's conversation). `None` when the call is not found.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_tab_step_output(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    subagent: Option<String>,
    chat: Option<String>,
    remote_host: Option<String>,
    host_model: Option<bool>,
    call: String,
    ctx: Ctx,
) -> Option<crate::services::agent_transcript::steps::StepOutput> {
    use crate::services::agent_transcript;
    if !agent_transcript::steps::call_id_ok(&call) {
        return None;
    }
    if chat.is_none() {
        if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
            // The host copy is the tab's own conversation only.
            if subagent.is_some() {
                return None;
            }
            let kind = host_transcript_kind(&agent);
            return read_host_copy(copy, move |path| agent_transcript::steps::step_output(path, kind, &call)).await.flatten();
        }
    }
    app_core::rt::spawn_blocking(move || {
        agent_transcript::tab_step_output(&agent, project_id.as_deref(), tab_dir.as_deref(), &session_id, chat.as_deref(), subagent.as_deref(), &call)
    })
    .await
    .ok()
    .flatten()
}

/// The stored conversation of the tab launched as `agent` with launch id
/// `session_id` in `tab_dir` — its prompts and answers, read from the CLI's
/// own transcript or session store (`services::agent_transcript`) for the
/// phone's Focus view — or, with `subagent` (the handle on one of its `agent`
/// entries), the conversation of a subagent it spawned. `since` is the launch
/// moment (epoch ms) of a tab opened fresh rather than restored. `version` is
/// the fingerprint the caller last saw; a matching one is answered
/// `unchanged` without a parse. `local_model` marks a local-model tab, whose
/// OpenCode keeps its sessions in the scope's local-model home. Always
/// answers: an agent with no readable transcript comes back
/// `available: false` with the reason, never an error. `remote_host` is the
/// host (`primary` or a worker id) a remote project's tab runs on, whose
/// conversation is on that host (`services::remote_transcript`); unset for a
/// tab that runs here. `thinking` adds each turn's tool calls as `step`
/// entries and the reasoning the CLI writes out as `thinking` ones — a
/// local-model OpenCode tab's, Claude's and Codex's (the desktop and phone
/// Chat's reads; nothing else asks).
/// `host_model` marks a tab on its machine's own model server
/// (`local_runtime::host_spawn`): its store is in that machine's
/// `-agent-home-local` home (this, and the four reads above, take it).
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_tab_transcript(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    since: Option<i64>,
    session_id: String,
    subagent: Option<String>,
    version: Option<String>,
    limit: Option<usize>,
    local_model: Option<bool>,
    watch: Option<String>,
    chat: Option<String>,
    remote_host: Option<String>,
    thinking: Option<bool>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> crate::services::agent_transcript::AgentTranscript {
    use crate::services::agent_transcript::{self, AgentTranscript, DEFAULT_LIMIT};
    note_host_model(&session_id, host_model);
    if let (Some(project), Some(host), None, false) = (project_id.as_deref(), remote_host.as_deref(), chat.as_deref(), local_model == Some(true)) {
        let pool = ctx.get::<crate::services::remote::RemotePoolState>();
        let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, agent_transcript::MAX_LIMIT);
        let tab = crate::services::remote_transcript::HostTab {
            pool,
            project_id: project,
            host_id: host,
            launch_id: &session_id,
            tab_dir: tab_dir.as_deref(),
            since,
        };
        let read = crate::services::remote_transcript::host_tab_transcript(
            &tab,
            &agent,
            subagent.as_deref(),
            version.as_deref(),
            limit,
        )
        .await;
        // Nothing on disk here to watch: the Reader reads on its own clock.
        if let Some(read) = read {
            return read;
        }
    }
    app_core::rt::spawn_blocking(move || {
        if let Some(chat) = chat {
            let mut read = agent_transcript::stored_chat_transcript(
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
                thinking == Some(true),
            );
            read.watched = arm_stored_chat_watch(
                watch.as_deref(),
                read.unchanged,
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
            );
            return read;
        }
        // Helpers the tab asked for (`tabs_helper`): a helper's own handle reads
        // its conversation through its own CLI, the tab's reading lists them.
        use crate::services::tab_helpers::transcript::{known_here, Source};
        let helpers = known_here(project_id.as_deref(), &session_id, Source::Window);
        if let Some(target) = subagent.as_deref().and_then(|token| helpers.target(token)) {
            let mut read = agent_transcript::agent_session_transcript(
                &target.cmd,
                project_id.as_deref(),
                Some(&target.dir),
                Some(target.since),
                &target.uid,
                None,
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
            read.watched = arm_transcript_watch(watch.as_deref(), read.unchanged, &target.cmd, project_id.as_deref(), Some(&target.dir), Some(target.since), &target.uid, None, false);
            return read;
        }
        let own_read = subagent.is_none() && !helpers.is_empty();
        let version = if own_read { helpers.inner_version(version.as_deref()) } else { version };
        // A live helper is no file: the Reader's own clock rereads the tab.
        let watch = if own_read && helpers.live() > 0 { None } else { watch };
        let local = local_model == Some(true) && agent == "opencode";
        let mut read = if local {
            agent_transcript::local_opencode_transcript(
                project_id.as_deref(),
                tab_dir.as_deref(),
                since,
                Some(&session_id),
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
                thinking == Some(true),
            )
        } else {
            // The chats' read (`thinking`): every CLI's tool calls too.
            agent_transcript::agent_session_transcript_with(
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                since,
                &session_id,
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
                thinking == Some(true),
            )
        };
        read.watched = arm_transcript_watch(
            watch.as_deref(),
            read.unchanged,
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            since,
            &session_id,
            subagent.as_deref(),
            local,
        );
        if own_read {
            read = helpers.apply(read);
        }
        read
    })
    .await
    .unwrap_or_else(|_| AgentTranscript::unavailable("read_failed"))
}

/// Arm (or keep) the Reader's watch `watch` on what a read of this
/// conversation goes by (`services::transcript_watch`), answering whether it
/// is armed. A read answered `unchanged` went by the same files, so an armed
/// watch is kept as it is; any other read re-points it — which is how a
/// `/clear`'s new transcript is followed.
#[allow(clippy::too_many_arguments)]
fn arm_transcript_watch(
    watch: Option<&str>,
    unchanged: bool,
    agent: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    session_id: &str,
    subagent: Option<&str>,
    local_model: bool,
) -> bool {
    use crate::services::{agent_transcript, transcript_watch};
    let Some(id) = watch.filter(|id| transcript_watch::valid_id(id)) else {
        return false;
    };
    if unchanged && transcript_watch::keep(id) {
        return true;
    }
    let targets = agent_transcript::tab_watch_targets(agent, project_id, tab_dir, since, session_id, subagent, local_model);
    transcript_watch::arm(id, targets)
}

/// [`arm_transcript_watch`] for `chat`, an earlier conversation of the tab's
/// folder the Reader shows.
#[allow(clippy::too_many_arguments)]
fn arm_stored_chat_watch(
    watch: Option<&str>,
    unchanged: bool,
    agent: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    session_id: &str,
    chat: &str,
    subagent: Option<&str>,
) -> bool {
    use crate::services::{agent_transcript, transcript_watch};
    let Some(id) = watch.filter(|id| transcript_watch::valid_id(id)) else {
        return false;
    };
    if unchanged && transcript_watch::keep(id) {
        return true;
    }
    let targets = agent_transcript::stored_chat_watch_targets(agent, project_id, tab_dir, session_id, chat, subagent);
    transcript_watch::arm(id, targets)
}

/// Stop the Reader's watch `watch_id` (its pane hid, or it moved to another
/// conversation).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn agent_transcript_unwatch(watch_id: String) {
    crate::services::transcript_watch::disarm(&watch_id);
}

/// Entries read for a next-prompt suggestion: enough for a long turn whole.
const NEXT_PROMPT_LIMIT: usize = 400;

/// The local-model "what's next" suggestion for the tab's newest turn
/// (`services::next_prompt`): `phase` `warm` feeds the turn so far to the
/// loopback Ollama while the agent works, `final` writes the one line the
/// user would likely type next once the turn has ended — cached per turn, one
/// run at a time per session; `complete` writes how `draft`, the prompt being
/// typed, goes on (`text` is what to append; an ended turn read a moment ago
/// is not read again). Takes `agent_tab_transcript`'s tab identity (`since`,
/// the launch moment of a fresh tab, is optional here) and no model: the
/// Suggestions role is resolved backend-side. Always answers with a status,
/// never an error.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_next_prompt(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    local_model: Option<bool>,
    remote_host: Option<String>,
    phase: String,
    since: Option<i64>,
    draft: Option<String>,
    ctx: Ctx,
) -> crate::services::next_prompt::NextPrompt {
    use crate::services::next_prompt::{complete_kept_blocking, desktop_key, Ask, NextPrompt, Phase, Status};
    let Some(phase) = Phase::parse(&phase) else {
        return NextPrompt::status(Status::Unavailable);
    };
    let local_model = local_model == Some(true);
    if phase == Phase::Warm && local_model {
        return NextPrompt::status(Status::Skipped);
    }
    let Some(key) = desktop_key(&agent, project_id.as_deref(), &session_id, tab_dir.as_deref(), since, remote_host.as_deref()) else {
        return NextPrompt::status(Status::Unavailable);
    };
    // A draft belongs to `complete` alone; the turn it goes on from is not
    // read again while the session's slot still holds it.
    let draft = draft.filter(|_| phase == Phase::Complete);
    if phase == Phase::Complete {
        let (key, agent, draft) = (key.clone(), agent.clone(), draft.clone());
        let kept = app_core::rt::spawn_blocking(move || {
            complete_kept_blocking(&Ask { key: &key, agent: &agent, phase, local_model, draft: draft.as_deref() })
        })
        .await;
        match kept {
            Ok(Some(answer)) => return answer,
            Ok(None) => {}
            Err(_) => return NextPrompt::status(Status::Unavailable),
        }
    }
    let transcript = agent_tab_transcript(
        agent.clone(),
        project_id,
        tab_dir,
        since,
        session_id,
        None,
        None,
        Some(NEXT_PROMPT_LIMIT),
        Some(local_model),
        None,
        None,
        remote_host,
        None,
        None,
        ctx,
    )
    .await;
    app_core::rt::spawn_blocking(move || {
        agent_next_prompt_blocking(&Ask { key: &key, agent: &agent, phase, local_model, draft: draft.as_deref() }, &transcript)
    })
    .await
    .unwrap_or_else(|_| NextPrompt::status(Status::Unavailable))
}

/// [`agent_next_prompt`]'s Ollama run, off the async runtime.
fn agent_next_prompt_blocking(
    ask: &crate::services::next_prompt::Ask<'_>,
    transcript: &crate::services::agent_transcript::AgentTranscript,
) -> crate::services::next_prompt::NextPrompt {
    crate::services::next_prompt::suggest_blocking(ask, transcript)
}

/// The files the tab's conversation — or `subagent`'s — changed, as the
/// diffs its CLI recorded (`services::agent_changes`): the desktop Reader's
/// Diffs tab. Takes `agent_tab_transcript`'s arguments; the phone reads the
/// same through `mobile_control::chat_changes`.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_tab_changes(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    since: Option<i64>,
    session_id: String,
    subagent: Option<String>,
    version: Option<String>,
    limit: Option<usize>,
    watch: Option<String>,
    local_model: Option<bool>,
    chat: Option<String>,
) -> crate::services::agent_changes::AgentChanges {
    use crate::services::agent_changes::{self, AgentChanges, DEFAULT_LIMIT};
    app_core::rt::spawn_blocking(move || {
        if let Some(chat) = chat {
            let mut read = agent_changes::stored_chat_changes(
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
            read.watched = arm_stored_chat_watch(
                watch.as_deref(),
                read.unchanged,
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
            );
            return read;
        }
        // A local-model OpenCode tab's changes come from its own store and arm
        // no watch: `watched` stays false, so the panel keeps its 2 s poll.
        if local_model == Some(true) && agent == "opencode" {
            return agent_changes::local_opencode_changes(
                project_id.as_deref(),
                tab_dir.as_deref(),
                since,
                Some(&session_id),
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
        }
        // A helper's own handle: its conversation's changes, through its own CLI.
        let helpers = crate::services::tab_helpers::transcript::known_here(project_id.as_deref(), &session_id, crate::services::tab_helpers::transcript::Source::Window);
        if let Some(target) = subagent.as_deref().and_then(|token| helpers.target(token)) {
            let mut read = agent_changes::agent_session_changes(
                &target.cmd,
                project_id.as_deref(),
                Some(&target.dir),
                Some(target.since),
                &target.uid,
                None,
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
            read.watched = arm_transcript_watch(watch.as_deref(), read.unchanged, &target.cmd, project_id.as_deref(), Some(&target.dir), Some(target.since), &target.uid, None, false);
            return read;
        }
        let mut read = agent_changes::agent_session_changes(
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            since,
            &session_id,
            subagent.as_deref(),
            version.as_deref(),
            limit.unwrap_or(DEFAULT_LIMIT),
        );
        read.watched = arm_transcript_watch(
            watch.as_deref(),
            read.unchanged,
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            since,
            &session_id,
            subagent.as_deref(),
            false,
        );
        read
    })
    .await
    .unwrap_or_else(|_| AgentChanges::unavailable("read_failed"))
}

/// "Continue with another CLI": the tab's conversation, its cockpit notes and
/// its working tree written as `HANDOFF.md` in the scope's agent home
/// (`services::agent_cli_handoff`), answered as the path the next agent opens
/// (`~/handoff/cli-<id>/HANDOFF.md`) beside what is in it. The tab is named by
/// the identity `agent_tab_transcript` takes, plus `tab_id` (the saved tab's
/// stable id, for its notes); `target` is the binary of the CLI to continue
/// with, checked against the registry. `preview_only` writes nothing and
/// answers the counts alone. `summary_nonce` names the summary prompt the
/// dialog sent the tab: its answer goes into the file as the previous agent's
/// own summary. `until` names the message the file ends on, by the Chat's key
/// for it. An `Err` is a short code: `unknown_target`, `message_gone`,
/// `unsupported` (a remote host's tab, an unreadable CLI), `no_session`,
/// `no_transcript`, `read_failed`, or the text of a failed write.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_cli_handoff_prepare(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    since: Option<i64>,
    session_id: String,
    local_model: Option<bool>,
    remote_host: Option<String>,
    tab_id: Option<String>,
    target: String,
    preview_only: bool,
    summary_nonce: Option<String>,
    until: Option<String>,
) -> Result<crate::services::agent_cli_handoff::Prepared, String> {
    app_core::rt::try_blocking("agent", move || {
        agent_cli_handoff_prepare_blocking(crate::services::agent_cli_handoff::Request {
            agent,
            project_id,
            tab_dir,
            since,
            session_id,
            local_model: local_model == Some(true),
            remote_host,
            tab_id,
            target,
            preview_only,
            summary_nonce,
            until,
        })
    })
    .await
}

fn agent_cli_handoff_prepare_blocking(
    request: crate::services::agent_cli_handoff::Request,
) -> Result<crate::services::agent_cli_handoff::Prepared, String> {
    let suffix = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0)
        & 0xffff) as u16;
    crate::services::agent_cli_handoff::prepare(&crate::storage::state_dir(), &request, chrono::Utc::now(), suffix)
}

/// How to take back the tab's last `/clear` (`services::agent_session::undo_clear_plan`):
/// Claude types `/resume <id>` of the conversation it ended; Codex has its
/// record pointed back at that conversation and is relaunched onto it. `None`
/// once there is nothing to undo, or for an agent this does not know — the
/// window relaunches the other resumable agents on their own resume flag.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_undo_clear(
    agent: String,
    project_id: Option<String>,
    session_id: String,
) -> Option<crate::services::agent_session::UndoClearPlan> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::undo_clear_plan(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// Whether the local agent tab launched as `agent` with key `session_id` in
/// `cwd` would, respawned now, resume the conversation it is in
/// (`services::agent_resume_pinned`): the window's stop sweep stops an idle tab
/// only then. Reads the CLI's stores under a short wait; no answer is `false`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_resume_pinned(agent: String, project_id: Option<String>, session_id: String, cwd: String) -> bool {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_sqlite::bounded(std::time::Duration::from_secs(3), move || {
            crate::services::agent_resume_pinned::resume_pinned(&agent, project_id.as_deref(), &session_id, &cwd)
        })
        .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

/// Whether the local agent tab launched as `agent` with key `session_id` holds
/// a timer of its CLI's own that has yet to fire
/// (`services::agent_pending_timers`): the window's stop sweep then leaves it
/// running. No answer is `true`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_pending_timer(agent: String, project_id: Option<String>, session_id: String) -> bool {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_sqlite::bounded(std::time::Duration::from_secs(3), move || {
            crate::services::agent_pending_timers::pending_timer(&agent, project_id.as_deref(), &session_id)
        })
        .unwrap_or(true)
    })
    .await
    .unwrap_or(true)
}

/// The earlier conversations of the folder the tab launched as `agent` with
/// launch id `session_id` runs in (`services::agent_chats`): the Reader's
/// Resume menu, a page from the `offset`-th stored session on, newest first.
/// Never reaches the phone.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_chats(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    offset: Option<usize>,
    limit: Option<usize>,
) -> crate::services::agent_chats::ChatList {
    use crate::services::agent_chats;
    app_core::rt::spawn_blocking(move || {
        agent_chats::list_chats(
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            &session_id,
            offset.unwrap_or(0),
            limit.unwrap_or(agent_chats::PAGE),
        )
    })
    .await
    .unwrap_or_default()
}

/// How to take the tab onto `chat`, one of its folder's earlier conversations
/// (`agent_tab_chats`): `agent_tab_undo_clear`'s two ways
/// (`services::agent_session::resume_chat_plan`). `None` when `chat` is not
/// one of the folder's chats, or the agent resumes none by id.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_resume_chat(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    chat: String,
) -> Option<crate::services::agent_session::UndoClearPlan> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_chats::is_folder_chat(&agent, project_id.as_deref(), tab_dir.as_deref(), &session_id, &chat)
            .then_some(())?;
        crate::services::agent_session::resume_chat_plan(&agent, project_id.as_deref(), &session_id, &chat)
    })
    .await
    .ok()
    .flatten()
}

/// Take the conversation of the tab launched as `agent` with launch id
/// `session_id` from the folder `from` to `to`, another worktree of the
/// project (`services::agent_relocate`), before the window respawns the tab
/// there. The window has stopped the tab's CLI. `fresh` when the CLI cannot
/// take it along and starts a new one there.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_move_session(
    agent: String,
    project_id: String,
    session_id: String,
    from: String,
    to: String,
) -> Result<crate::services::agent_relocate::Moved, String> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_relocate::move_session(&agent, &project_id, &session_id, &from, &to)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Take the conversation of a remote project's agent tab along when the tab
/// changes where it runs (`services::agent_host_move`): `from` and `to` are a
/// host id (`"primary"` or a worker's), unset for this machine. The window has
/// stopped the tab's terminal; `tmux_session` is the tab's session on a host,
/// ended here. `fresh` when the CLI cannot take it along and starts a new one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_move_host(
    agent: String,
    project_id: String,
    session_id: String,
    from: Option<String>,
    to: Option<String>,
    tmux_session: Option<String>,
    ctx: Ctx,
) -> Result<crate::services::agent_relocate::Moved, String> {
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    crate::services::agent_host_move::move_session(
        pool,
        &agent,
        &project_id,
        &session_id,
        from.as_deref(),
        to.as_deref(),
        tmux_session.as_deref(),
    )
    .await
}

/// Extensions an exported conversation may be saved under.
const SESSION_EXPORT_EXTENSIONS: [&str; 5] = ["md", "markdown", "txt", "html", "htm"];
/// The largest export written: a thousand entries at their read bounds
/// stay well under it.
const MAX_SESSION_EXPORT_BYTES: usize = 32 * 1024 * 1024;

/// Write the Prompts panel's export (the whole session as Markdown or as a
/// chat-looking HTML page, or only the user's prompts, rendered by the renderer) to the path the user picked
/// in the save dialog. The renderer's file writers are confined to the known
/// roots; this is the calendar export's narrow door (`calendar_write_ics`)
/// for a text file instead: a Markdown, text or HTML extension only, a size cap,
/// and never through a link.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_session_export_write(path: String, content: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || session_export_write_blocking(&path, &content)).await
}

pub(super) fn session_export_write_blocking(path: &str, content: &str) -> Result<(), String> {
    let target = std::path::PathBuf::from(path);
    if !target.is_absolute() {
        return Err("export path must be absolute".to_string());
    }
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !SESSION_EXPORT_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "not a text file: expected one of {}, got '{}'",
            SESSION_EXPORT_EXTENSIONS.join(", "),
            if ext.is_empty() { "no extension" } else { &ext }
        ));
    }
    if content.len() > MAX_SESSION_EXPORT_BYTES {
        return Err(format!("export too large ({} bytes; limit {MAX_SESSION_EXPORT_BYTES})", content.len()));
    }
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if !meta.file_type().is_file() {
            return Err("the export path is not a regular file".to_string());
        }
    }
    std::fs::write(&target, content).map_err(|e| e.to_string())
}
