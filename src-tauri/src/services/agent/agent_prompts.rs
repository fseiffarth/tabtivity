//! Project-scoped prompt collection (`agent_prompts.json`), the tab-free half
//! of scheduled agent prompts. Kept beside, not inside, `agent_tasks.json`: a
//! prompt has no target, no claims and no receipts, and the schedule file's
//! version/orphan-sweep semantics must not grow a second shape. Lives in the
//! state dir, never in the project tree.

use std::sync::{Mutex, OnceLock};
use app_core::sync::LockExt;

use crate::{
    schema::agent_prompts::{
        AgentPromptsFile, ProjectAgentPrompt, ProjectAgentPromptInput, PromptLink, PromptLinkInput,
        RecordedAgentPromptInput, SentAgentPrompt, SentAgentPromptInput,
    },
    services::{
        agent_session,
        agent_tasks::{
            self, sanitize_message, validate_id, validate_preface_command, MAX_MESSAGE_BYTES,
            MAX_PREFACE_COMMANDS,
        },
        prompt_blame::{self, RepoHead, MAX_BLAME_FILES},
    },
    storage,
};

const FILE_NAME: &str = "agent_prompts.json";
pub const MAX_PROMPTS_PER_PROJECT: usize = 64;
/// The history is a record, not an archive: it answers "what did I last send
/// where", so it is bounded and the oldest entries fall off rather than growing
/// this file without limit.
pub const MAX_HISTORY_PER_PROJECT: usize = 200;
const MAX_TAB_LABEL_BYTES: usize = 256;
const MAX_AGENT_BYTES: usize = 256;
/// Tags are labels, not sentences: a handful per prompt, each a short token.
/// The frontend's `lib/agents/prompt/tags` normalizes the same way and truncates
/// at 32 characters, so the byte cap here is the guard, not the editor.
pub const MAX_TAGS_PER_PROMPT: usize = 16;
pub const MAX_TAG_BYTES: usize = 64;
const MAX_BLAME_PATH_BYTES: usize = 1024;
/// The delivery outcomes a history entry may carry, mirroring the frontend's
/// `ScheduleResult`. Anything else is refused rather than stored as a word the
/// UI has no pill for.
const RESULTS: [&str; 3] = ["delivered", "missed", "failed"];
const LINK_KINDS: [&str; 2] = ["related", "after"];
const MAX_LINKS_PER_PROJECT: usize = 256;

static LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// The in-process mutex plus the file's `FileLock`: the Mobile sidecar
/// writes this file too (a fired schedule's history row, headless owner
/// plan H2), so the transaction has to hold across processes.
struct Guard {
    _file: storage::FileLock,
    _mutex: std::sync::MutexGuard<'static, ()>,
}

fn lock() -> Result<Guard, String> {
    let mutex = LOCK.get_or_init(|| Mutex::new(())).lock_ok();
    Ok(Guard { _file: file_lock(&path())?, _mutex: mutex })
}

/// The cross-process lock beside `path`. The file carries no revision a
/// writer could check, so a lock that cannot be taken fails the transaction
/// rather than letting two processes interleave their read-modify-writes.
fn file_lock(path: &std::path::Path) -> Result<storage::FileLock, String> {
    storage::FileLock::exclusive(path).map_err(|e| format!("lock {}: {e}", path.display()))
}

/// `<state_dir>/agent_prompts.json`.
pub fn file_path(state_dir: &std::path::Path) -> std::path::PathBuf {
    state_dir.join(FILE_NAME)
}

fn path() -> std::path::PathBuf {
    file_path(&storage::state_dir())
}

fn read_at(path: &std::path::Path) -> Result<AgentPromptsFile, String> {
    if !path.exists() {
        return Ok(AgentPromptsFile::default());
    }
    storage::read_json(path).map_err(|e| format!("read {FILE_NAME}: {e}"))
}

fn write_at(path: &std::path::Path, file: &AgentPromptsFile) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create state directory: {e}"))?;
    }
    storage::write_json_atomic(path, file).map_err(|e| format!("write {FILE_NAME}: {e}"))
}

fn read() -> Result<AgentPromptsFile, String> {
    let path = path();
    if !path.exists() {
        return Ok(AgentPromptsFile::default());
    }
    storage::read_json(&path).map_err(|e| format!("read {FILE_NAME}: {e}"))
}

fn write(file: &AgentPromptsFile) -> Result<(), String> {
    std::fs::create_dir_all(storage::state_dir())
        .map_err(|e| format!("create state directory: {e}"))?;
    storage::write_json_atomic(&path(), file).map_err(|e| format!("write {FILE_NAME}: {e}"))
}

/// One tag as it is stored: trimmed, without a leading `#`, lowercase, and
/// with inner whitespace folded to `-` so a tag is always one token. Empty
/// after that means "no tag", which the caller drops rather than stores.
pub fn normalize_tag(raw: &str) -> String {
    let clean = sanitize_message(raw);
    let trimmed = clean.trim().trim_start_matches('#').trim();
    trimmed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .to_lowercase()
}

/// Normalize, drop empties, dedupe in order, and refuse a list or a tag the
/// file has no business holding.
pub fn validate_tags(tags: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for raw in tags {
        let tag = normalize_tag(raw);
        if tag.is_empty() || out.contains(&tag) {
            continue;
        }
        if tag.len() > MAX_TAG_BYTES {
            return Err(format!("a tag may be at most {MAX_TAG_BYTES} bytes"));
        }
        out.push(tag);
    }
    if out.len() > MAX_TAGS_PER_PROMPT {
        return Err(format!(
            "a prompt may carry at most {MAX_TAGS_PER_PROMPT} tags"
        ));
    }
    Ok(out)
}

fn validate_input(input: ProjectAgentPromptInput) -> Result<ProjectAgentPromptInput, String> {
    validate_id("prompt id", &input.id)?;
    let message = sanitize_message(&input.message);
    if message.trim().is_empty() {
        return Err("prompt is empty".into());
    }
    if message.len() > MAX_MESSAGE_BYTES {
        return Err(format!("prompt exceeds {MAX_MESSAGE_BYTES} bytes"));
    }
    let tags = match &input.tags {
        Some(tags) => Some(validate_tags(tags)?),
        None => None,
    };
    // An empty target is the clear request; anything else must be an id.
    let target = match input.target {
        Some(target) if target.trim().is_empty() => Some(String::new()),
        Some(target) => {
            validate_id("prompt target", &target)?;
            Some(target)
        }
        None => None,
    };
    if let Some(device) = &input.phone_device {
        validate_id("phone device", device)?;
    }
    Ok(ProjectAgentPromptInput {
        id: input.id,
        message,
        tags,
        target,
        phone_device: input.phone_device,
    })
}

/// Pure core of `upsert`, so the cap and the timestamp rules are testable
/// without a state dir.
fn apply_upsert(
    file: &mut AgentPromptsFile,
    project_id: &str,
    input: ProjectAgentPromptInput,
    now: &str,
) -> Result<Vec<ProjectAgentPrompt>, String> {
    let prompts = file.projects.entry(project_id.to_string()).or_default();
    match prompts.iter().position(|item| item.id == input.id) {
        Some(index) => {
            prompts[index].message = input.message;
            prompts[index].updated_at = now.to_string();
            // `None` is an editor that did not speak about tags (the phone),
            // not one that cleared them.
            if let Some(tags) = input.tags {
                prompts[index].tags = tags;
            }
            // Same contract for the aimed tab: silence keeps it, `""` clears.
            if let Some(target) = input.target {
                prompts[index].target = Some(target).filter(|value| !value.is_empty());
            }
            // A phone's edit takes the prompt over (#2348); the desktop's
            // names no phone and keeps the stored one.
            if input.phone_device.is_some() {
                prompts[index].phone_device = input.phone_device;
            }
        }
        None => {
            if prompts.len() >= MAX_PROMPTS_PER_PROJECT {
                return Err(format!(
                    "a project may collect at most {MAX_PROMPTS_PER_PROJECT} prompts"
                ));
            }
            prompts.push(ProjectAgentPrompt {
                id: input.id,
                message: input.message,
                created_at: now.to_string(),
                updated_at: now.to_string(),
                tags: input.tags.unwrap_or_default(),
                target: input.target.filter(|value| !value.is_empty()),
                phone_device: input.phone_device,
            });
        }
    }
    Ok(prompts.clone())
}

fn validate_sent(input: SentAgentPromptInput) -> Result<SentAgentPromptInput, String> {
    let tab_label = sanitize_message(&input.tab_label).replace('\n', " ");
    let tab_label = tab_label.trim().to_string();
    if tab_label.is_empty() || tab_label.len() > MAX_TAB_LABEL_BYTES {
        return Err("invalid target tab label".into());
    }
    if let Some(session_id) = &input.session_id {
        validate_id("session id", session_id)?;
    }
    if let Some(tab_id) = &input.tab_id {
        validate_id("tab id", tab_id)?;
    }
    let agent = input.agent.as_ref().map(|agent| {
        sanitize_message(agent)
            .replace('\n', " ")
            .trim()
            .to_string()
    });
    let agent = match agent {
        Some(agent) if agent.is_empty() || agent.len() > MAX_AGENT_BYTES => {
            return Err("invalid agent command".into())
        }
        other => other,
    };
    if let Some(result) = &input.result {
        if !RESULTS.contains(&result.as_str()) {
            return Err(format!("invalid delivery result: {result}"));
        }
    }
    if let Some(scheduled_for) = &input.scheduled_for {
        validate_id("scheduled occurrence", scheduled_for)?;
    }
    if input.preface.len() > MAX_PREFACE_COMMANDS {
        return Err(format!(
            "a prompt may carry at most {MAX_PREFACE_COMMANDS} prefix commands"
        ));
    }
    let preface = input
        .preface
        .iter()
        .map(|command| validate_preface_command(command))
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(sent_at) = &input.sent_at {
        if prompt_blame::iso_to_epoch(sent_at).is_none() {
            return Err(format!("invalid sent time: {sent_at}"));
        }
    }
    if let Some(device) = &input.phone_device {
        validate_id("phone device", device)?;
    }
    Ok(SentAgentPromptInput {
        // `ScheduleOrigin` keeps unknown fields in a flattened map so an older
        // build writes `agent_tasks.json` back whole; that map holds only what
        // a file held, never what a caller sent (`agent_tasks::apply_upsert`
        // clears it the same way). Only the fields this build knows are copied
        // into the history.
        schedule_origin: input.schedule_origin.map(|origin| {
            crate::schema::agent_tasks::ScheduleOrigin { extra: Default::default(), ..origin }
        }),
        tab_label,
        session_id: input.session_id,
        tab_id: input.tab_id,
        preface,
        agent,
        result: input.result,
        scheduled_for: input.scheduled_for,
        sent_at: input.sent_at,
        phone_device: input.phone_device,
        phone_name: None,
    })
}

/// Name the phone the prompt came from as the paired-device list knows it
/// now, so the row keeps saying which phone after a rename or an unpairing.
/// An id no paired phone holds (revoked in between) keeps no name; an
/// unreadable list costs the name, never the record.
fn resolve_phone_name(state_dir: &std::path::Path, mut input: SentAgentPromptInput) -> SentAgentPromptInput {
    input.phone_name = input.phone_device.as_deref().and_then(|device| {
        let paired = crate::services::mobile_control::auth::read_paired_devices(&state_dir.join("mobile-control")).ok()?;
        let name = paired.into_iter().find(|phone| phone.id == device)?.name;
        let name = sanitize_message(&name).split_whitespace().collect::<Vec<_>>().join(" ");
        Some(name.chars().take(64).collect::<String>()).filter(|name| !name.is_empty())
    });
    input
}

/// Push one entry onto a project's history, replacing an entry with the same
/// id rather than adding a second one — the scheduler records a send-now
/// prompt the collected list already archived under that id, and a delivery
/// must update that record, not duplicate it. The cap drops the oldest.
fn push_history(file: &mut AgentPromptsFile, project_id: &str, sent: SentAgentPrompt) {
    let history = file.history.entry(project_id.to_string()).or_default();
    // Ordering is by when it happened, so an entry that just became a delivery
    // moves to the end with the other recent ones — and a prompt recorded
    // after the fact (adopted from a transcript) lands among its neighbours.
    if let Some(index) = history.iter().position(|item| item.id == sent.id) {
        history.remove(index);
    }
    let at = prompt_blame::iso_to_epoch(&sent.sent_at);
    let index = match at {
        Some(at) => history
            .iter()
            .rposition(|item| prompt_blame::iso_to_epoch(&item.sent_at).is_none_or(|t| t <= at))
            .map_or(0, |i| i + 1),
        None => history.len(),
    };
    history.insert(index, sent);
    if history.len() > MAX_HISTORY_PER_PROJECT {
        let drop = history.len() - MAX_HISTORY_PER_PROJECT;
        history.drain(0..drop);
    }
}

/// Move one collected prompt out of the active list and onto the project's
/// history. Pure core so the move, the cap and the ordering are testable.
///
/// A prompt the caller no longer finds is NOT an error: the send already
/// happened by the time this runs, and failing here would leave the user with a
/// delivered prompt and an error dialog. It records what it can and returns.
fn apply_archive(
    file: &mut AgentPromptsFile,
    project_id: &str,
    prompt_id: &str,
    input: &SentAgentPromptInput,
    head: Option<&RepoHead>,
    roll: Option<&str>,
    now: &str,
) -> Option<SentAgentPrompt> {
    let prompt = file
        .projects
        .get(project_id)
        .and_then(|prompts| prompts.iter().find(|item| item.id == prompt_id))
        .cloned()?;
    // This is a move, not a deletion: keep links alive while the endpoint
    // crosses from `projects` to `history`, then prune against the final file.
    if let Some(prompts) = file.projects.get_mut(project_id) {
        prompts.retain(|item| item.id != prompt_id);
    }
    file.projects.retain(|_, prompts| !prompts.is_empty());
    let sent = SentAgentPrompt {
        schedule_origin: input.schedule_origin.clone(),
        id: prompt.id,
        message: prompt.message,
        created_at: prompt.created_at,
        sent_at: now.to_string(),
        tab_label: input.tab_label.clone(),
        session_id: input.session_id.clone(),
        tab_id: input.tab_id.clone(),
        preface: input.preface.clone(),
        agent: input.agent.clone(),
        result: input.result.clone(),
        scheduled_for: input.scheduled_for.clone(),
        tags: prompt.tags,
        commit: head.map(|head| head.commit.clone()),
        branch: head.and_then(|head| head.branch.clone()),
        files: Vec::new(),
        files_at: None,
        model: None,
        phone_device: input.phone_device.clone(),
        phone_name: input.phone_name.clone(),
    };
    push_history(file, project_id, sent.clone());
    link_session_roll(file, project_id, &sent, roll);
    prune_links(file, project_id);
    Some(sent)
}

/// Write one delivery onto the history. Unlike `apply_archive` there is no
/// collected prompt to retire: a schedule's text lives on the rule, and the
/// entry the history keeps is the only place it is written down once the rule
/// is retired. An entry already there under this id (the send-now prompt the
/// collected list archived at queue time) is updated in place, so a prompt is
/// listed once with the outcome it ended up having.
fn apply_record(
    file: &mut AgentPromptsFile,
    project_id: &str,
    entry: &RecordedAgentPromptInput,
    input: &SentAgentPromptInput,
    head: Option<&RepoHead>,
    roll: Option<&str>,
    now: &str,
) -> SentAgentPrompt {
    // The row this delivery updates, if the send already wrote one. What the
    // collected prompt brought with it — its collection time and its tags —
    // is the send's to keep, not the delivery's to drop.
    let existing = file
        .history
        .get(project_id)
        .and_then(|history| history.iter().find(|item| item.id == entry.id))
        .cloned();
    let created_at = entry
        .created_at
        .clone()
        .or_else(|| existing.as_ref().map(|item| item.created_at.clone()))
        .unwrap_or_else(|| now.to_string());
    // The delivery is when the agent actually started from the tree, so its
    // HEAD is the one that counts; the queue-time stamp stands in only when
    // the delivery could not read one.
    let (commit, branch) = match head {
        Some(head) => (Some(head.commit.clone()), head.branch.clone()),
        None => existing
            .as_ref()
            .map(|item| (item.commit.clone(), item.branch.clone()))
            .unwrap_or_default(),
    };
    let sent = SentAgentPrompt {
        schedule_origin: input.schedule_origin.clone(),
        id: entry.id.clone(),
        message: entry.message.clone(),
        created_at,
        sent_at: input.sent_at.clone().unwrap_or_else(|| now.to_string()),
        tab_label: input.tab_label.clone(),
        session_id: input.session_id.clone(),
        tab_id: input.tab_id.clone(),
        preface: input.preface.clone(),
        agent: input.agent.clone(),
        result: input.result.clone(),
        scheduled_for: input.scheduled_for.clone(),
        tags: existing
            .as_ref()
            .map(|item| item.tags.clone())
            .unwrap_or_default(),
        commit,
        branch,
        files: existing
            .as_ref()
            .map(|item| item.files.clone())
            .unwrap_or_default(),
        model: existing.as_ref().and_then(|item| item.model.clone()),
        // A delivery that names no phone keeps the one its send recorded.
        phone_device: input.phone_device.clone().or_else(|| existing.as_ref().and_then(|item| item.phone_device.clone())),
        phone_name: match &input.phone_device {
            Some(_) => input.phone_name.clone(),
            None => existing.as_ref().and_then(|item| item.phone_name.clone()),
        },
        files_at: existing.and_then(|item| item.files_at),
    };
    push_history(file, project_id, sent.clone());
    link_session_roll(file, project_id, &sent, roll);
    sent
}

/// The id of the edge the history draws by itself when a tab's session rolls:
/// one per new-session row, so a re-record of that row (a queued send turning
/// into its delivery) updates the edge instead of adding a second.
fn session_roll_link_id(row_id: &str) -> String {
    format!("roll:{row_id}")
}

/// Draw the edge a `/clear` (or `/resume`) leaves behind: `sent` is the first
/// row the tab wrote under a NEW session id, and `roll` is how the hook says
/// that session started. The tab's newest earlier row under another session
/// becomes the source — the chart shows the two session cards of one tab
/// joined, an `after` edge carrying `/clear` when that is what happened,
/// a plain `related` one when the session was resumed or the hook did not
/// say. Nothing is drawn for a row without a tab id or session id, for a
/// tab's first session, or when the project's links are full — the record
/// itself must never fail over its decoration.
fn link_session_roll(
    file: &mut AgentPromptsFile,
    project_id: &str,
    sent: &SentAgentPrompt,
    roll: Option<&str>,
) {
    let (Some(tab_id), Some(session_id)) = (sent.tab_id.as_deref(), sent.session_id.as_deref())
    else {
        return;
    };
    let Some(history) = file.history.get(project_id) else {
        return;
    };
    let Some(index) = history.iter().position(|row| row.id == sent.id) else {
        return;
    };
    let mut earlier = history[..index]
        .iter()
        .filter(|row| row.tab_id.as_deref() == Some(tab_id));
    // Only the first row of a session gets the edge; the rest of the session
    // fold into the same card on the chart.
    if earlier.clone().any(|row| row.session_id.as_deref() == Some(session_id)) {
        return;
    }
    let Some(previous) = earlier.rfind(|row| row.session_id.is_some()) else {
        return;
    };
    let (kind, preface) = match roll {
        Some("clear") => ("after", vec!["/clear".to_string()]),
        _ => ("related", Vec::new()),
    };
    let link = PromptLink {
        id: session_roll_link_id(&sent.id),
        from: previous.id.clone(),
        to: sent.id.clone(),
        kind: kind.to_string(),
        target: None,
        preface,
        paused: false,
    };
    let _ = apply_link_upsert(file, project_id, link);
}

/// Resolve the tab's launch id the frontend sent as `session_id` to the live
/// session the hook recorded for it — the conversation the prompt actually
/// reached — keeping the launch id as `tab_id`. Returns how that session
/// started, for [`link_session_roll`]. A tab without a record (an agent that
/// fires no hooks, a remote tab, an id that is already the live one) keeps
/// what it sent.
fn resolve_live_session(
    project_id: &str,
    mut input: SentAgentPromptInput,
) -> (SentAgentPromptInput, Option<String>) {
    let Some(launch) = input.session_id.clone() else {
        return (input, None);
    };
    if input.tab_id.is_none() {
        input.tab_id = Some(launch.clone());
    }
    match agent_session::read_live_session_and_source_for(Some(project_id), &launch) {
        Some((live, source)) => {
            input.session_id = Some(live);
            (input, source)
        }
        None => (input, None),
    }
}

/// Write the files a delivered prompt touched, and the model that answered it,
/// onto its history row. Pure core of `blame`, so what is recorded is testable
/// without git or a transcript. `None` when the row is gone — the agent
/// finished, but the user cleared the history first. A model the transcript
/// could not name leaves whatever the row already holds.
fn apply_blame(
    file: &mut AgentPromptsFile,
    project_id: &str,
    entry_id: &str,
    files: Vec<String>,
    model: Option<String>,
    now: &str,
) -> Option<SentAgentPrompt> {
    let entry = file
        .history
        .get_mut(project_id)?
        .iter_mut()
        .find(|item| item.id == entry_id)?;
    entry.files = files;
    entry.files_at = Some(now.to_string());
    if model.is_some() {
        entry.model = model;
    }
    Some(entry.clone())
}

/// Put a project's collected prompts into the order the caller names.
///
/// The list is an ordered one — the prompt to send first belongs at the top —
/// and the order is the file's own, so a drag has to be written down somewhere
/// to survive a reload.
///
/// Ids the project does not have are ignored, and prompts the caller did not
/// name keep their relative order at the END: the caller reordered the list it
/// had, and a prompt collected (or arriving from another window) between that
/// read and this write must not be dropped just because the drag never saw it.
fn apply_reorder(
    file: &mut AgentPromptsFile,
    project_id: &str,
    ids: &[String],
) -> Vec<ProjectAgentPrompt> {
    let Some(prompts) = file.projects.get_mut(project_id) else {
        return Vec::new();
    };
    let mut ordered: Vec<ProjectAgentPrompt> = Vec::with_capacity(prompts.len());
    for id in ids {
        if ordered.iter().any(|item| &item.id == id) {
            continue;
        }
        if let Some(found) = prompts.iter().find(|item| &item.id == id) {
            ordered.push(found.clone());
        }
    }
    for prompt in prompts.iter() {
        if !ordered.iter().any(|item| item.id == prompt.id) {
            ordered.push(prompt.clone());
        }
    }
    *prompts = ordered;
    prompts.clone()
}

fn endpoint_ids(file: &AgentPromptsFile, project_id: &str) -> std::collections::HashSet<String> {
    file.projects
        .get(project_id)
        .into_iter()
        .flatten()
        .map(|item| item.id.clone())
        .chain(
            file.history
                .get(project_id)
                .into_iter()
                .flatten()
                .map(|item| item.id.clone()),
        )
        .collect()
}

fn prune_links(file: &mut AgentPromptsFile, project_id: &str) {
    let endpoints = endpoint_ids(file, project_id);
    if let Some(links) = file.links.get_mut(project_id) {
        links.retain(|link| endpoints.contains(&link.from) && endpoints.contains(&link.to));
    }
    file.links.retain(|_, links| !links.is_empty());
}

fn apply_delete(file: &mut AgentPromptsFile, project_id: &str, prompt_id: &str) {
    if let Some(prompts) = file.projects.get_mut(project_id) {
        prompts.retain(|item| item.id != prompt_id);
    }
    file.projects.retain(|_, prompts| !prompts.is_empty());
    prune_links(file, project_id);
}

fn validate_link(input: PromptLinkInput) -> Result<PromptLink, String> {
    validate_id("link id", &input.id)?;
    validate_id("link source", &input.from)?;
    validate_id("link target", &input.to)?;
    if input.from == input.to {
        return Err("a prompt link cannot point to itself".into());
    }
    if !LINK_KINDS.contains(&input.kind.as_str()) {
        return Err(format!("invalid prompt link kind: {}", input.kind));
    }
    if let Some(target) = &input.target {
        validate_id("schedule target", target)?;
    }
    if !input.preface.is_empty() && input.kind != "after" {
        return Err("only an after link can carry commands".into());
    }
    // The same rules a schedule's preface obeys, since this one becomes one.
    let preface = agent_tasks::validate_preface(input.preface)?;
    // Pause holds back a delivery, and only an `after` edge has one: on a
    // `related` edge the flag means nothing and is dropped, like its commands.
    let paused = input.paused && input.kind == "after";
    Ok(PromptLink {
        id: input.id,
        from: input.from,
        to: input.to,
        kind: input.kind,
        target: input.target,
        preface,
        paused,
    })
}

/// The refusal an `after` edge gets when its target already leads back to its
/// source: two prompts each waiting on the other never start. Exact string —
/// the frontend matches it.
pub const LINK_CYCLE_ERROR: &str = "prompt_link_cycle";
/// The refusal when its target already waits on another prompt: a prompt goes
/// after ONE turn, and two sources finishing would queue it twice.
pub const LINK_JOIN_ERROR: &str = "prompt_link_join";

fn is_session_roll_link(id: &str) -> bool {
    id.starts_with("roll:")
}

/// Whether an edge may be written, as `lib/agents/prompt/links`' `afterLinkRefusal`
/// decides it: only `after` edges are judged, the edge's own id is skipped so
/// an existing edge can be re-saved, and the history's `roll:` edges are
/// exempt on both sides. Those are written by [`link_session_roll`], which
/// discards the result — a refusal there would silently drop the `/clear`
/// edge the history exists to draw — and they are not counted against a
/// manual edge either, since they join session cards, not queued prompts.
/// A re-save of an `after` edge already stored with the same ends (only its
/// preface or tab changes) adds no edge, so it is never refused: data written
/// before this check existed can hold a join, and editing one of its edges
/// must not demand the other be deleted first.
fn after_link_refusal(links: &[PromptLink], link: &PromptLink) -> Option<&'static str> {
    if link.kind != "after" || is_session_roll_link(&link.id) {
        return None;
    }
    let unchanged = links.iter().any(|item| {
        item.id == link.id && item.kind == "after" && item.from == link.from && item.to == link.to
    });
    if unchanged {
        return None;
    }
    let after: Vec<&PromptLink> = links
        .iter()
        .filter(|item| item.kind == "after" && item.id != link.id && !is_session_roll_link(&item.id))
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut stack = vec![link.to.as_str()];
    while let Some(node) = stack.pop() {
        if node == link.from {
            return Some(LINK_CYCLE_ERROR);
        }
        if seen.insert(node) {
            stack.extend(after.iter().filter(|edge| edge.from == node).map(|edge| edge.to.as_str()));
        }
    }
    after
        .iter()
        .any(|edge| edge.to == link.to)
        .then_some(LINK_JOIN_ERROR)
}

fn apply_link_upsert(
    file: &mut AgentPromptsFile,
    project_id: &str,
    link: PromptLink,
) -> Result<Vec<PromptLink>, String> {
    let endpoints = endpoint_ids(file, project_id);
    if !endpoints.contains(&link.from) || !endpoints.contains(&link.to) {
        return Err("prompt link endpoint not found".into());
    }
    let existing = file.links.get(project_id).map(Vec::as_slice).unwrap_or_default();
    if let Some(refusal) = after_link_refusal(existing, &link) {
        return Err(refusal.into());
    }
    let links = file.links.entry(project_id.to_string()).or_default();
    if let Some(index) = links.iter().position(|item| item.id == link.id) {
        links[index] = link;
    } else {
        if links.len() >= MAX_LINKS_PER_PROJECT {
            return Err(format!(
                "a project may carry at most {MAX_LINKS_PER_PROJECT} prompt links"
            ));
        }
        links.push(link);
    }
    Ok(links.clone())
}

fn apply_link_delete(
    file: &mut AgentPromptsFile,
    project_id: &str,
    link_id: &str,
) -> Vec<PromptLink> {
    if let Some(links) = file.links.get_mut(project_id) {
        links.retain(|link| link.id != link_id);
    }
    file.links.retain(|_, links| !links.is_empty());
    file.links.get(project_id).cloned().unwrap_or_default()
}

pub fn list(project_id: &str) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    let _guard = lock()?;
    Ok(read()?
        .projects
        .get(project_id)
        .cloned()
        .unwrap_or_default())
}

/// [`list`] read from `state_dir` by a process that only reads this file —
/// the Mobile sidecar answering a phone with no window open.
pub fn list_at(state_dir: &std::path::Path, project_id: &str) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    let path = state_dir.join(FILE_NAME);
    let file: AgentPromptsFile = if path.exists() {
        storage::read_json(&path).map_err(|e| format!("read {FILE_NAME}: {e}"))?
    } else {
        AgentPromptsFile::default()
    };
    Ok(file.projects.get(project_id).cloned().unwrap_or_default())
}

pub fn upsert(
    project_id: &str,
    input: ProjectAgentPromptInput,
) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    let input = validate_input(input)?;
    let _guard = lock()?;
    let mut file = read()?;
    let result = apply_upsert(&mut file, project_id, input, &storage::iso_now())?;
    write(&file)?;
    Ok(result)
}

/// [`upsert`] on `state_dir`'s file by a process that shares it (the Mobile
/// sidecar editing a phone's collected prompt with no window open, headless
/// owner plan H3), under the file's lock alone.
pub fn upsert_at(
    state_dir: &std::path::Path,
    project_id: &str,
    input: ProjectAgentPromptInput,
) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    let input = validate_input(input)?;
    let path = file_path(state_dir);
    let _lock = file_lock(&path)?;
    let mut file = read_at(&path)?;
    let result = apply_upsert(&mut file, project_id, input, &storage::iso_now())?;
    write_at(&path, &file)?;
    Ok(result)
}

/// [`archive`] on `state_dir`'s file by a process that shares it (the
/// sidecar's send-now with no window open), under the file's lock alone.
/// The live session and the repo head are still read where the process's
/// own state dir says (the sidecar's is the same one).
pub fn archive_at(
    state_dir: &std::path::Path,
    project_id: &str,
    prompt_id: &str,
    input: SentAgentPromptInput,
) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    validate_id("prompt id", prompt_id)?;
    let input = resolve_phone_name(state_dir, validate_sent(input)?);
    let (input, roll) = resolve_live_session(project_id, input);
    let head = prompt_blame::head(project_id);
    let path = file_path(state_dir);
    let _lock = file_lock(&path)?;
    let mut file = read_at(&path)?;
    apply_archive(&mut file, project_id, prompt_id, &input, head.as_ref(), roll.as_deref(), &storage::iso_now());
    write_at(&path, &file)?;
    Ok(file.projects.get(project_id).cloned().unwrap_or_default())
}

pub fn delete(project_id: &str, prompt_id: &str) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    validate_id("prompt id", prompt_id)?;
    let _guard = lock()?;
    let mut file = read()?;
    apply_delete(&mut file, project_id, prompt_id);
    write(&file)?;
    Ok(file.projects.get(project_id).cloned().unwrap_or_default())
}

pub fn links(project_id: &str) -> Result<Vec<PromptLink>, String> {
    validate_id("project id", project_id)?;
    let _guard = lock()?;
    let mut file = read()?;
    prune_links(&mut file, project_id);
    Ok(file.links.get(project_id).cloned().unwrap_or_default())
}

pub fn link_upsert(project_id: &str, input: PromptLinkInput) -> Result<Vec<PromptLink>, String> {
    validate_id("project id", project_id)?;
    let link = validate_link(input)?;
    let _guard = lock()?;
    let mut file = read()?;
    prune_links(&mut file, project_id);
    let result = apply_link_upsert(&mut file, project_id, link)?;
    write(&file)?;
    Ok(result)
}

pub fn link_delete(project_id: &str, link_id: &str) -> Result<Vec<PromptLink>, String> {
    validate_id("project id", project_id)?;
    validate_id("link id", link_id)?;
    let _guard = lock()?;
    let mut file = read()?;
    let result = apply_link_delete(&mut file, project_id, link_id);
    write(&file)?;
    Ok(result)
}

/// Persist a new order for a project's collected prompts. Every id is
/// validated before anything is written, so a malformed list is refused rather
/// than half-applied.
pub fn reorder(project_id: &str, ids: Vec<String>) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    for id in &ids {
        validate_id("prompt id", id)?;
    }
    let _guard = lock()?;
    let mut file = read()?;
    let result = apply_reorder(&mut file, project_id, &ids);
    write(&file)?;
    Ok(result)
}

pub fn history(project_id: &str) -> Result<Vec<SentAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    let _guard = lock()?;
    Ok(read()?.history.get(project_id).cloned().unwrap_or_default())
}

/// Retire a collected prompt to the history. Returns the remaining active
/// prompts, matching `delete` — the caller reloads the history separately.
pub fn archive(
    project_id: &str,
    prompt_id: &str,
    input: SentAgentPromptInput,
) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    validate_id("prompt id", prompt_id)?;
    let input = resolve_phone_name(&storage::state_dir(), validate_sent(input)?);
    let (input, roll) = resolve_live_session(project_id, input);
    // Read before the lock: it spawns git (local projects only), and nothing
    // in the file depends on it.
    let head = prompt_blame::head(project_id);
    let _guard = lock()?;
    let mut file = read()?;
    apply_archive(
        &mut file,
        project_id,
        prompt_id,
        &input,
        head.as_ref(),
        roll.as_deref(),
        &storage::iso_now(),
    );
    write(&file)?;
    Ok(file.projects.get(project_id).cloned().unwrap_or_default())
}

/// Whether the scope keeps no prompt history. The chat assistant's chat lives
/// in the CLI's own transcript; its words are not a project's prompts, and
/// the history is where prompts are kept for re-use and for the user's review.
fn records_nothing_for(scope_id: &str) -> bool {
    storage::is_assistant_scope(scope_id)
}

/// Record one delivery straight onto the history. Returns the project's
/// history, since — unlike `archive` — nothing on the active list moved.
pub fn record(
    project_id: &str,
    entry: RecordedAgentPromptInput,
) -> Result<Vec<SentAgentPrompt>, String> {
    if records_nothing_for(project_id) {
        return Ok(Vec::new());
    }
    let (entry, input, head, roll) = prepare_record(&storage::state_dir(), project_id, entry)?;
    let _guard = lock()?;
    let mut file = read()?;
    apply_record(&mut file, project_id, &entry, &input, head.as_ref(), roll.as_deref(), &storage::iso_now());
    write(&file)?;
    Ok(file.history.get(project_id).cloned().unwrap_or_default())
}

/// [`record`] on `state_dir`'s file by a process that shares it — the Mobile
/// sidecar writing the history row of a schedule it fired with no window
/// open (headless owner plan, H2) — under the file's lock alone. The live
/// session and the repo head are still read where the process's own state
/// dir says (the sidecar's is the same one).
pub fn record_at(
    state_dir: &std::path::Path,
    project_id: &str,
    entry: RecordedAgentPromptInput,
) -> Result<Vec<SentAgentPrompt>, String> {
    if records_nothing_for(project_id) {
        return Ok(Vec::new());
    }
    let (entry, input, head, roll) = prepare_record(state_dir, project_id, entry)?;
    let path = file_path(state_dir);
    let _lock = file_lock(&path)?;
    let mut file = read_at(&path)?;
    apply_record(&mut file, project_id, &entry, &input, head.as_ref(), roll.as_deref(), &storage::iso_now());
    write_at(&path, &file)?;
    Ok(file.history.get(project_id).cloned().unwrap_or_default())
}

/// [`delete`] on `state_dir`'s file (the sidecar retiring the collected
/// prompt a fired one-time rule carried), under the file's lock alone.
pub fn delete_at(
    state_dir: &std::path::Path,
    project_id: &str,
    prompt_id: &str,
) -> Result<Vec<ProjectAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    validate_id("prompt id", prompt_id)?;
    let path = file_path(state_dir);
    let _lock = file_lock(&path)?;
    let mut file = read_at(&path)?;
    apply_delete(&mut file, project_id, prompt_id);
    write_at(&path, &file)?;
    Ok(file.projects.get(project_id).cloned().unwrap_or_default())
}

type PreparedRecord = (RecordedAgentPromptInput, SentAgentPromptInput, Option<RepoHead>, Option<String>);

/// The validation and the reads outside the lock that [`record`] and
/// [`record_at`] share.
fn prepare_record(state_dir: &std::path::Path, project_id: &str, entry: RecordedAgentPromptInput) -> Result<PreparedRecord, String> {
    validate_id("project id", project_id)?;
    validate_id("history entry id", &entry.id)?;
    let message = sanitize_message(&entry.message);
    if message.trim().is_empty() {
        return Err("prompt is empty".into());
    }
    if message.len() > MAX_MESSAGE_BYTES {
        return Err(format!("prompt exceeds {MAX_MESSAGE_BYTES} bytes"));
    }
    let input = resolve_phone_name(state_dir, validate_sent(entry.sent.clone())?);
    let (input, roll) = resolve_live_session(project_id, input);
    let entry = RecordedAgentPromptInput { message, ..entry };
    let head = prompt_blame::head(project_id);
    Ok((entry, input, head, roll))
}

/// Record which files a delivered prompt touched, from the delivery (or
/// `since`, when the caller knows the moment the text was submitted better
/// than the row's `sent_at`) until now. Called once, when the scheduler sees
/// the tab idle again. Git runs OUTSIDE the lock — it is the slow part — and
/// the row is re-read afterwards, so a history cleared in between is not
/// resurrected. Returns the project's history.
pub fn blame(
    project_id: &str,
    entry_id: &str,
    since: Option<&str>,
) -> Result<Vec<SentAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    validate_id("history entry id", entry_id)?;
    let (commit, sent_at, agent, launch_id) = {
        let _guard = lock()?;
        let file = read()?;
        let entry = file
            .history
            .get(project_id)
            .and_then(|history| history.iter().find(|item| item.id == entry_id))
            .ok_or_else(|| "history entry not found".to_string())?;
        (
            entry.commit.clone(),
            entry.sent_at.clone(),
            entry.agent.clone(),
            // The launch id names the transcript; a row from before `tab_id`
            // was recorded carried the launch id as its session id.
            entry.tab_id.clone().or_else(|| entry.session_id.clone()),
        )
    };
    let since = match since {
        Some(value) if prompt_blame::iso_to_epoch(value).is_some() => value.to_string(),
        _ => sent_at,
    };
    let files = prompt_blame::files_touched(project_id, commit.as_deref(), &since);
    let files = files
        .into_iter()
        .filter(|path| path.len() <= MAX_BLAME_PATH_BYTES && !path.chars().any(char::is_control))
        .take(MAX_BLAME_FILES)
        .collect();
    // The tab is idle again, so the transcript's last answer is this prompt's:
    // the one moment the model that answered it can be read. A transcript
    // tail read, outside the lock like git.
    let model = agent.zip(launch_id).and_then(|(agent, launch_id)| {
        crate::services::agent_session::agent_session_model(&agent, Some(project_id), &launch_id)
    });
    let _guard = lock()?;
    let mut file = read()?;
    if apply_blame(&mut file, project_id, entry_id, files, model, &storage::iso_now()).is_some() {
        write(&file)?;
    }
    Ok(file.history.get(project_id).cloned().unwrap_or_default())
}

/// Drop one history entry, or the whole project's history when `entry_id` is
/// `None`.
pub fn clear_history(
    project_id: &str,
    entry_id: Option<&str>,
) -> Result<Vec<SentAgentPrompt>, String> {
    validate_id("project id", project_id)?;
    let _guard = lock()?;
    let mut file = read()?;
    match entry_id {
        Some(entry_id) => {
            validate_id("history entry id", entry_id)?;
            if let Some(history) = file.history.get_mut(project_id) {
                history.retain(|item| item.id != entry_id);
            }
        }
        None => {
            file.history.remove(project_id);
        }
    }
    file.history.retain(|_, history| !history.is_empty());
    prune_links(&mut file, project_id);
    write(&file)?;
    Ok(file.history.get(project_id).cloned().unwrap_or_default())
}

#[cfg(test)]
mod tests;
