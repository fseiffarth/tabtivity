use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use app_core::sync::LockExt;
use base64ct::{Base64UrlUnpadded, Encoding};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;

use super::host_live::{HostLive, HostSsh, SharedHostLive};
use super::protocol::TAB_COLORS;
use crate::services::session_mux::{MuxKind, SessionInfo};
use crate::schema::project::{ComputeHost, RemoteSpec};

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Deserialize)]
struct ProjectRecord {
    id: String,
    name: String,
    status: String,
    #[serde(default)]
    directory: Option<String>,
    /// The legacy shape's only folder hint: a record with no `directory` is
    /// the folder holding its `project.json` (`ProjectEntry::directory`).
    #[serde(default, deserialize_with = "lenient_string")]
    local_file: Option<String>,
    #[serde(default)]
    remote: Option<Value>,
    #[serde(default)]
    sandbox: Option<Value>,
    #[serde(default)]
    vm: Option<Value>,
    /// A remote project's worker hosts (`ComputeHost`s), the entry's flattened
    /// `compute_hosts` key. Loose like `remote`: parsed where a host tab is
    /// placed (`ProjectHosts::of`), so an odd shape costs the workers, never
    /// the file.
    #[serde(default)]
    compute_hosts: Option<Value>,
    /// A remote (or VM) project's explicitly chosen local mirror folder, the
    /// entry's flattened top-level `mirror` key (`remote_sync::mirror_override`
    /// reads the same key). Lenient: a value that is not a string is no
    /// mirror, never a parse error for the file.
    #[serde(default, deserialize_with = "lenient_string")]
    mirror: Option<String>,
    /// The entry's `agent_privacy` record, read with `agent_privacy::privacy_of_value`
    /// (a malformed value counts as Local models only).
    #[serde(default)]
    agent_privacy: Option<Value>,
    /// The project's tags, the entry's flattened `categories` key. Lenient: a
    /// value that is not a list of strings is no tags, never a parse error.
    #[serde(default, deserialize_with = "lenient_tags")]
    categories: Vec<String>,
    // brand-check: allow — a serde key must be a literal; a test pins it to brand::MOBILE_ACCESS_KEY
    #[serde(default, rename = "tabtivity_mobile_access")]
    app_mobile_access: bool,
    /// The paired phones that may open it; absent means every phone
    /// (`brand::MOBILE_DEVICES_KEY`). Lenient: a malformed value closes this
    /// scope alone instead of failing the whole file.
    // brand-check: allow — a serde key must be a literal; a test pins it to brand::MOBILE_DEVICES_KEY
    #[serde(default, rename = "tabtivity_mobile_devices", deserialize_with = "crate::schema::projects::lenient_mobile_devices")]
    app_mobile_devices: Option<Vec<String>>,
}

impl ProjectRecord {
    /// The project's own folder, by the rule of `ProjectEntry::directory` and
    /// the window's `resolveProjectDirectory`: the trimmed `directory`, else
    /// the folder of a `project.json` named by `local_file` (a record from
    /// before `directory` was persisted, which startup backfills but a
    /// sidecar that read the file first, or a daemon, has not seen). Never an
    /// empty path or a filesystem root.
    fn directory(&self) -> Option<PathBuf> {
        if let Some(dir) = self.directory.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            return Some(PathBuf::from(dir));
        }
        let file = Path::new(self.local_file.as_deref()?);
        if !file.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("project.json")) {
            return None;
        }
        file.parent().filter(|dir| dir.file_name().is_some()).map(Path::to_path_buf)
    }
}

/// `deserialize_with` for an optional string that must never fail the record:
/// a string is kept, anything else is `None`.
fn lenient_string<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    Ok(Value::deserialize(deserializer)?.as_str().map(str::to_string))
}

/// How many tags a phone row carries, and how long each may be: tags are
/// short labels, and a hand-edited file must not swell every list response.
const MAX_PHONE_TAGS: usize = 12;
const MAX_PHONE_TAG_CHARS: usize = 40;

/// A project's tags (`categories`) as the phone gets them: the string entries
/// of a list, whitespace collapsed, blanks and case-insensitive repeats
/// dropped (the desktop's `cleanTags`), capped. Anything else reads as none.
fn lenient_tags<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    let value = Value::deserialize(deserializer)?;
    let mut out: Vec<String> = Vec::new();
    for raw in value.as_array().into_iter().flatten().filter_map(Value::as_str) {
        let tag: String = raw.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_PHONE_TAG_CHARS).collect();
        if tag.is_empty() || out.iter().any(|seen| seen.to_lowercase() == tag.to_lowercase()) {
            continue;
        }
        out.push(tag);
        if out.len() == MAX_PHONE_TAGS {
            break;
        }
    }
    Ok(out)
}

/// The slice of `boxes.json` the catalog reads (#31aa). A box is listed as a
/// scope of its own — its `box:<id>` scope has its own session file and tmux
/// names, and its tabs run locally whatever its members are — so it needs the
/// same three things a project does: a switch, a label and a root.
#[derive(Debug, Clone, Deserialize)]
struct BoxRecord {
    id: String,
    name: String,
    #[serde(default)]
    member_ids: Vec<String>,
    #[serde(default)]
    folder: Option<String>,
    // brand-check: allow — a serde key must be a literal; a test pins it to brand::MOBILE_ACCESS_KEY
    #[serde(default, rename = "tabtivity_mobile_access")]
    app_mobile_access: bool,
    /// The paired phones that may open it; absent means every phone
    /// (`brand::MOBILE_DEVICES_KEY`). Lenient: a malformed value closes this
    /// scope alone instead of failing the whole file.
    // brand-check: allow — a serde key must be a literal; a test pins it to brand::MOBILE_DEVICES_KEY
    #[serde(default, rename = "tabtivity_mobile_devices", deserialize_with = "crate::schema::projects::lenient_mobile_devices")]
    app_mobile_devices: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionFile {
    #[serde(default)]
    tab_layout: Vec<SavedTab>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedTab {
    /// The tab's id in the saved layout (`workspace`'s key): what the tab
    /// messages file names a sender or recipient by.
    #[serde(default)]
    id: Option<String>,
    label: String,
    cmd: String,
    cwd: String,
    kind: String,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    resume_args: Option<Vec<String>>,
    #[serde(default)]
    tmux_session: Option<String>,
    #[serde(default)]
    tmux_attach: Option<String>,
    /// Where the tab runs (`"local"`, `"remote"`, `"host:<id>"`); absent until
    /// the user or the Run-host picker sets it, then the per-kind default
    /// applies ([`tab_is_local`]). Loose, so an odd shape never drops the file.
    #[serde(default)]
    location: Option<Value>,
    #[serde(default)]
    ephemeral: bool,
    /// The user's tab colour, a palette id (see `protocol::TAB_COLORS`).
    #[serde(default)]
    color: Option<String>,
    /// A local-model tab's `{driver, model, args}` — what lets it restore, and
    /// so be one the phone can come back to (`terminal_service::local_launch_ok`).
    #[serde(default)]
    local_launch: Option<Value>,
    /// The local runtime other than Ollama the tab runs on
    /// (`TabEntry.localRuntime`), on every runtime tab — Mistral's too, which
    /// has no `localLaunch`. Such a tab is listed only while that runtime is
    /// saved ([`runtime_tab_eligible`]). Loose, so an odd shape never drops the file.
    #[serde(default)]
    local_runtime: Option<Value>,
    /// An agent tab on its machine's own model server (`TabEntry.hostModel`,
    /// `local_runtime::host_spawn`): listed, attached and resumed like any
    /// host tab, never moved to another place. Nothing of it crosses.
    #[serde(default)]
    host_model: Option<Value>,
    /// The tab's binding into `agent_tasks.json` — what its schedules are
    /// filed under. Read here so the sidecar can list them with no window.
    #[serde(default)]
    schedule_target_id: Option<String>,
    /// A sign-in tab (`src/lib/agents/signInLaunch.ts`): the CLI's login
    /// command, with no session to resume. The desktop saves it only while it
    /// runs (`isSavedWhileLive`), so it is listed like a resumable agent tab.
    #[serde(default)]
    sign_in: bool,
    /// A vendor cloud session (`src/lib/agents/cloudSessions.ts`), saved while
    /// it runs for the same reason.
    #[serde(default)]
    cloud: bool,
    /// The args the tab was launched with, and the launch moment (epoch ms) a
    /// headless create stamps (`headless::tab_record`): together they say
    /// whether an OpenCode tab began a session of its own — see
    /// [`ResolvedTab::since`]. Loose `Value`s, so an odd shape in either never
    /// drops the whole file.
    #[serde(default)]
    args: Option<Value>,
    #[serde(default)]
    launched_at: Option<Value>,
    /// The chat assistant's launch block (`assistant::ASSISTANT_KEY`): what
    /// makes a tab of that scope a chat at all. Loose, validated where the
    /// scope is resolved ([`assistant_chat`]).
    #[serde(default)]
    assistant: Option<Value>,
    /// The paired phone a chat of the assistant scope belongs to
    /// (`assistant::DEVICE_KEY`); absent on the desktop's chats. Loose, read
    /// only in that scope ([`chat_device`]).
    #[serde(default)]
    assistant_device: Option<Value>,
    /// The label Tabtivity gave an agent tab and the name its first prompt
    /// gave it (`src/lib/agents/autoTabName.ts`): see [`public_label_of`].
    /// Loose, so an odd shape never drops the file.
    #[serde(default)]
    auto_label: Option<Value>,
    #[serde(default)]
    task_name: Option<Value>,
    /// When the agent tab was last used (`TabEntry.lastUsedAt`, epoch ms,
    /// moved in 10-minute steps): what the phone's age bar is drawn from.
    /// Loose, so an odd shape never drops the file ([`saved_last_used_at`]).
    #[serde(default)]
    last_used_at: Option<Value>,
}

/// The phone a saved chat belongs to: a string in a paired device id's shape
/// (`assistant::device_ok`), else `None`, the desktop's chat (the layout
/// sanitiser drops anything else on the desktop's next save).
fn chat_device(tab: &SavedTab) -> Option<String> {
    tab.assistant_device
        .as_ref()
        .and_then(Value::as_str)
        .filter(|id| crate::services::assistant::device_ok(id))
        .map(str::to_string)
}

/// A saved last-use mark the phone may be shown: a positive whole number of
/// milliseconds, else nothing (the bar is then not drawn, never drawn as old).
fn saved_last_used_at(tab: &SavedTab) -> Option<u64> {
    let value = tab.last_used_at.as_ref()?;
    value
        .as_u64()
        .or_else(|| value.as_f64().filter(|at| at.is_finite() && *at >= 1.0).map(|at| at as u64))
        .filter(|at| *at > 0)
}

/// The name the phone shows for a tab: the name its first prompt gave an
/// agent tab while the tab still carries the label Tabtivity gave it, else
/// its label. The desktop keeps the label on the tab and shows the task name
/// only on hover; the phone names the tab by it.
fn public_label_of(tab: &SavedTab) -> String {
    let auto_label = tab.auto_label.as_ref().and_then(Value::as_str);
    let task = tab
        .task_name
        .as_ref()
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty() && auto_label == Some(tab.label.as_str()));
    task.unwrap_or(&tab.label).chars().take(120).collect()
}

/// [`ResolvedTab::since`] off the saved record: its stamped launch moment,
/// unless it was started on `--continue` (the window's rule in
/// `agentReader.ts`).
fn fresh_since(tab: &SavedTab) -> Option<i64> {
    let continued = tab
        .args
        .as_ref()
        .and_then(Value::as_array)
        .is_some_and(|args| args.iter().any(|arg| arg.as_str().is_some_and(|arg| matches!(arg, "--continue" | "--resume" | "-c" | "-r"))));
    if continued {
        return None;
    }
    tab.launched_at.as_ref().and_then(|at| at.as_i64().or_else(|| at.as_f64().map(|ms| ms as i64)))
}

/// [`fresh_since`] for a saved tab record read straight from the workspace
/// (tab messaging's changed-files read).
pub(crate) fn fresh_since_of(tab: &crate::schema::project::TabEntry) -> Option<i64> {
    let saved: SavedTab = serde_json::from_value(serde_json::to_value(tab).ok()?).ok()?;
    fresh_since(&saved)
}

#[derive(Debug, Clone)]
pub(super) struct LiveTmux {
    activity: u64,
    cwd: PathBuf,
}

/// What a scope row is. A box is not a project — it has no status of its own
/// and its tabs may live in several roots — and the phone says so on the row,
/// so a "Paper" box and a "Paper" project can be told apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ScopeKind {
    Project,
    Box,
    /// The root console (`docs/context/root_console.md`, "On the phone"): the
    /// one scope that is in neither list, behind its own switch and gate.
    Root,
    /// The chat assistant (`docs/done/assistant_plan.md`, decision 12): like root it
    /// is in neither list and behind a switch of its own ([`assistant_open`]),
    /// but it holds no project, no files and no repository: every
    /// `== ScopeKind::Project` gate leaves it out, and its tabs are chats the
    /// phone starts from [`super::assistant`]'s opaque launches.
    Assistant,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicProject {
    pub id: String,
    pub label: String,
    pub status: String,
    pub kind: ScopeKind,
    /// Where the project's tabs run: a type word the phone words one line
    /// from (`local`, `remote`, `container`, `vm`), never a host name or path.
    pub host: ProjectHost,
    /// A remote project with no local copy (`docs/done/remote_only_projects_plan.md`):
    /// its tabs run and its files live on its host alone, so the phone offers
    /// no "this computer" and words the project as such. A fact about the
    /// type, like `host`; absent for every other project.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub remote_only: bool,
    /// The project is set to Local models only (`services::agent_privacy`): the ＋ sheet
    /// offers the local-model rows alone, as the desktop's menu does. A plain flag; the
    /// setting itself, the project's id and folder never cross. Absent when off.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub local_models_only: bool,
    /// With `local_models_only`: Cut network is on (the sheet then offers OpenCode and
    /// only the drivers verified with the network cut). Absent when off.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cut_network: bool,
    pub live_sessions: usize,
    /// The listed tabs whose session is not running (`available` false): open
    /// on the desktop, ended or not yet started. Home shows it beside
    /// `live_sessions` on a tap of the count. Absent at zero.
    #[serde(skip_serializing_if = "is_zero_usize")]
    pub inactive_sessions: usize,
    pub last_activity: Option<u64>,
    /// Root only: how many staged root-agent proposals wait for a decision.
    /// A count and nothing else — deciding them is the desktop's alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_reviews: Option<usize>,
    /// The desktop's git dot for a project (`protocol::git_dot`), filled in
    /// per request from the desktop — never read from disk here. Absent when
    /// clean, not a repo, never probed, or the desktop is closed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git: Option<&'static str>,
    /// How many of the project's agent tabs are working, waiting on a
    /// decision, or done right now, filled in per request from the same
    /// readings the activity list uses. Absent when none is in any of the three.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agents: Option<AgentCounts>,
    /// A box row only: its member projects' row ids, in the box's order — the
    /// same opaque ids the list gives those projects, so the phone's box layout
    /// can fold them under the box. Built from every member here and narrowed
    /// per request (`host::projects`) to the rows this phone may list: a member
    /// without its own Mobile switch never crosses, not even as an id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<String>>,
    /// A box's members a tab may be started in, named: the opaque id the phone
    /// sends back as `place`, the member's display name and whether it is a
    /// local copy of a remote project. Shaped from the box's own record (its
    /// switch and phone list), never from a member's. **Detail response only**
    /// (`host::project_detail`); the list strips it. Absent for any scope that
    /// is not a box and for a box with no place.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<PublicPlace>,
    /// How many of the box's members are not places (a container, a
    /// Local-models-only, remote-only or VM member, one with no folder here):
    /// a count, never a name. Detail response only; omitted at zero.
    #[serde(skip_serializing_if = "is_zero_usize")]
    pub places_hidden: usize,
    /// A project's tags (its `categories`), for Home's tag dots and tag filter
    /// and the search. User-written labels like the name; capped. Absent when
    /// none, and for every scope that is not a project.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

fn is_zero_usize(value: &usize) -> bool {
    *value == 0
}

/// One place a box tab can start in ([`PublicProject::places`]).
#[derive(Debug, Clone, Serialize)]
pub struct PublicPlace {
    /// Keyed hash of this box scope and the member ([`ResolvedMember::id`]):
    /// useless in another box or on another host.
    pub id: String,
    pub name: String,
    /// A local copy of a remote project (its mirror): the tab runs on this
    /// computer, as every box tab does.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub copy: bool,
}

/// A project row's agent tabs by state, for the phone's project list.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct AgentCounts {
    pub working: usize,
    pub question: usize,
    pub done: usize,
}

impl AgentCounts {
    /// Counts one tab's agent status; the states the row does not show are
    /// skipped.
    pub fn add(&mut self, status: &str) {
        match status {
            "working" => self.working += 1,
            "question" => self.question += 1,
            "done" => self.done += 1,
            _ => {}
        }
    }

    pub fn any(&self) -> bool {
        self.working + self.question + self.done > 0
    }
}

/// The one-line schedule summary the desktop's Agents view puts under an agent
/// tab, carried in the tab row itself so the phone's project overview reads the
/// same thing without a per-tab round trip.
#[derive(Debug, Clone, Serialize)]
pub struct TabSchedules {
    pub total: u32,
    pub enabled: u32,
    /// Desktop-local `YYYY-MM-DDTHH:MM` of the next run, when one is due.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    /// The soonest enabled schedules still to fire, `at` desktop-local like
    /// `next`: the phone lists them with the tab's last prompts.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub upcoming: Vec<TabPrompt>,
}

/// One prompt an agent tab was given, as the desktop read it off the agent's
/// own transcript. `at` is the record's ISO instant; the phone formats it in
/// its own zone, and a record that carried none arrives without one.
#[derive(Debug, Clone, Serialize)]
pub struct TabPrompt {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicTab {
    pub id: String,
    pub label: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_label: Option<String>,
    /// The desktop's derived state for an agent tab, if the desktop is online.
    /// This intentionally never stores or infers terminal text in the sidecar.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_status: Option<String>,
    /// The model an agent tab's session is showing, in the words the session
    /// itself prints — the desktop reads them off the pane. A tab whose pane
    /// the desktop window does not hold falls back to the model it last
    /// answered with, shortened from the transcript's id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_model: Option<String>,
    /// The agent tab's session is in plan mode / running a `/goal`, as its
    /// own status line says — the desktop's PLAN and GOAL tab pills, which
    /// the phone's cards wear too. Omitted while off or unknown.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub agent_plan: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub agent_goal: bool,
    /// How many subagents the agent tab's session has at work right now, as
    /// the desktop (or, with no window, the transcript) reads it — the count
    /// the phone's tab cards wear. Omitted at zero.
    #[serde(skip_serializing_if = "super::protocol::is_zero")]
    pub agent_subagents: u32,
    /// Desktop wall clock (ms) of the tab's last working output and of its last
    /// finished turn — the two keys the phone's Agents list can sort by. The
    /// desktop's numbers travel untouched: they are compared with each other,
    /// never with the phone's clock.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub working_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done_at: Option<u64>,
    /// Desktop wall clock (ms) of when the tab's current or last turn began —
    /// with `working_at`/`done_at`, how long it has been or was at work.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_started_at: Option<u64>,
    /// How many prompts this agent tab has scheduled, and when the first fires.
    /// Absent for a shell tab and while the desktop is closed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedules: Option<TabSchedules>,
    /// The newest prompts this agent tab was given, oldest first, as the
    /// desktop read them off the agent's transcript. Unlike `agent_status` this
    /// is published for a quiet tab as well: "what was this session last asked"
    /// is the line the phone's lists are opened for, and a session nobody has
    /// prompted in an hour is exactly the one whose answer is worth showing.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub prompts: Vec<TabPrompt>,
    pub available: bool,
    pub viewer_busy: bool,
    pub last_activity: Option<u64>,
    /// Desktop wall clock (ms) of when the agent tab was last used — shown,
    /// typed into, a turn worked — as its saved layout records it
    /// (`TabEntry.lastUsedAt`). The phone's tab card draws the desktop tab's
    /// age bar from it. Absent for a shell tab and a tab with no mark.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<u64>,
    /// The tab's user-set colour as a palette id, absent when it has none. The
    /// phone resolves the id to the same hex the desktop does, so a tab reads
    /// as one colour on both surfaces; an id this build does not know is
    /// dropped here rather than published for the phone to guess at.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// The tab is a sign-in tab (`SavedTab::sign_in`), so the phone opens it
    /// with its sign-in sheet however it got there — from the tab list, or
    /// after the PWA reloaded on the way back from the sign-in page. Only the
    /// flag crosses; never the login command.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sign_in: bool,
    /// The tab runs a vendor cloud session (`SavedTab::cloud`): its CLI
    /// creates or opens the session and may exit at once, leaving only what it
    /// printed (the session's link), so the phone shows that screen rather
    /// than waiting for a local session that never comes.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cloud: bool,
    /// The tab drives a local Ollama model (`local_agent`), so the phone shows
    /// its model rather than offering the driver's `/model` list, which would
    /// only move it off that model.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub local_model: bool,
    /// The linked worktree an agent tab runs in (`git_overview::tab_worktrees`),
    /// filled by the project route; absent for the project folder's checkout.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<super::git_overview::TabWorktree>,
    /// The other linked worktrees its subagents at work run in, with how many
    /// of them each (`git_overview::subagent_worktrees`), filled by the
    /// project route.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub subagent_worktrees: Vec<super::git_overview::SubagentWorktree>,
    /// A chat of the assistant scope: the opaque id of the launch it runs
    /// (`assistant::launch_handle`), the same id `launch-options` lists, so the
    /// phone's CLI picker can show which one is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assistant_launch: Option<String>,
    /// The facts row's ⎇ branch chip can move this agent tab to another
    /// worktree of its project (`TabWorktrees`/`MoveWorktree`), as the desktop
    /// Reader's can: a resumable agent of a project on this machine (not
    /// remote, not a VM) — the window's own test in `agentWorktreeSwitch.ts`.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub worktree_movable: bool,
    /// The facts row's locality chip can move this agent tab between this
    /// machine (the mirror) and the project's hosts (`TabLocations`/
    /// `MoveLocation`), as the desktop tab's ⌂/☁ badge can: a resumable agent
    /// of a remote (not VM) project whose hosts the phone reaches, with
    /// somewhere else to go.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub location_movable: bool,
    /// An agent tab whose CLI has no chat view (not on
    /// `agent_transcript::CHAT_AGENTS`): the phone opens it in, and keeps it
    /// to, Terminal. A cloud or sign-in tab keeps its Focus screen.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub no_chat: bool,
    /// The tab runs on its project's remote host, and the phone reaches it
    /// through the desktop's ssh master for that host
    /// (`docs/done/mobile_remote_host_tabs_plan.md`): the phone wears a chip naming
    /// it ([`Self::host_label`]) and hides what would act on this machine (the
    /// inbox, desktop images, Mark up's Submit, sign-in).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub on_host: bool,
    /// The machine an `on_host` tab runs on, the primary or a worker, by its
    /// [`machine_label`]. All of it that crosses: never its worker id, user,
    /// path or socket.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_label: Option<String>,
    /// An `on_host` tab whose host the last round found no master for: the
    /// desktop is not connected to it. Without it, an unavailable `on_host` tab
    /// is one whose session ended on the host. A flag only; nothing raw.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub host_down: bool,
    /// A box tab running in a member's root: the member's display name (at most
    /// 120 characters). Absent for a tab in the box folder and on every project
    /// scope. Only the name crosses, never the member's id or path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member: Option<String>,
}

/// Where a listed tab's tmux session is: on this machine, or on its remote
/// project's host. Raw; never serialized.
#[derive(Debug, Clone)]
pub enum TabPlace {
    Here,
    /// On `spec`'s host. `control_path` is the desktop's master for it when
    /// the last liveness round found one (`host_live`); `None` is unreachable.
    Host { spec: Box<RemoteSpec>, control_path: Option<PathBuf> },
}

impl TabPlace {
    pub fn on_host(&self) -> bool {
        matches!(self, Self::Host { .. })
    }

    /// The host and master a host tab's attach rides, when one was found.
    pub fn host_ssh(&self) -> Option<HostSsh> {
        match self {
            Self::Host { spec, control_path: Some(path) } => Some(HostSsh { spec: spec.clone(), control_path: path.clone() }),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedTab {
    pub public: PublicTab,
    pub tmux_name: String,
    /// The desktop's session id for an agent tab — the `TABTIVITY_TAB_UID` its
    /// processes run with, which `tabtivity-send` stamps on what it sends. Never
    /// crosses the browser API.
    pub session_id: Option<String>,
    /// The tab's `agent_tasks.json` binding, for answering its schedules with
    /// no window open (`headless`). Never crosses the browser API.
    pub schedule_target_id: Option<String>,
    /// The tab's id in the saved layout, which the tab messages file
    /// (`services::tabs_mcp`) names its tabs by. Never crosses the browser API.
    pub saved_id: Option<String>,
    /// The command the tab runs (`claude`, `codex`, `bash`, …) and the folder
    /// it runs in — what reading its transcript with no window needs. The
    /// folder is a raw path and never crosses the browser API.
    pub cmd: String,
    pub cwd: String,
    /// The launch moment (epoch ms) of a tab opened fresh rather than started
    /// on its continue flag — what keeps a new OpenCode tab from reading the
    /// folder's older session (`opencode_store`), as the window's
    /// `launchedAt` does. `None` once its args carry `--continue`.
    pub since: Option<i64>,
    /// A local-model tab: its agent runs in the scope's local-model home
    /// (`services::agent_home::local_model_home`), where its transcript is.
    pub local_model: bool,
    /// Where its session is. A host tab's `cwd` is empty and its `cmd` and
    /// `session_id` name nothing on this machine: every reader that would look
    /// them up in local files (transcript, readings, worktrees, git) skips it.
    pub place: TabPlace,
    /// The window's location word for where it runs: `"local"` for a tab
    /// here, `"remote"` or `"host:<id>"` for a host tab. Never crosses the
    /// browser API (the phone gets [`ResolvedProject::machines`]' opaque ids).
    pub location: String,
    /// The canonical root its canonical cwd sits in: the scope's root, or for a
    /// box tab the deepest of the box folder and the member roots that holds it
    /// (the box folder wins a tie). Where the tab's own `.tabtivity` inbox is.
    /// Raw; never crosses the browser API.
    pub home: PathBuf,
    /// The index into [`ResolvedProject::members`] of the member whose root
    /// [`Self::home`] is, `None` for the box folder and every project scope.
    pub member: Option<usize>,
    /// The phone a chat of the assistant scope belongs to, by its paired
    /// device id; `None` for the desktop's chats and every other tab. Tabby
    /// is one chat per device: [`Catalog::for_device`] lists a phone its own
    /// chats only. Never crosses the browser API.
    pub assistant_device: Option<String>,
}

/// One member of a box as the sidecar resolved it ([`ResolvedProject::members`]).
#[derive(Debug, Clone)]
pub struct ResolvedMember {
    /// The member's project id. Raw; never crosses the browser API.
    pub raw_id: String,
    /// Display name, at most 120 characters.
    pub name: String,
    /// Canonical root: the member's directory, or a remote member's local copy.
    pub root: PathBuf,
    /// `key_id(host_key, "member", [box scope id, member id])`: the id a phone
    /// names a place by. Scope-bound by construction.
    pub id: String,
    /// A tab may be started here: not a container, and the root exists. The
    /// phone offers (and the sidecar accepts) only these.
    pub startable: bool,
    /// A local copy of a remote project.
    pub copy: bool,
}

/// Where a project's tabs run, a type word and nothing more (it crosses the
/// browser API as `host`). Read from the entry's `vm`, `remote` and `sandbox`
/// values, never from a path (AGENTS: remoteness is explicit).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProjectHost {
    #[default]
    Local,
    Remote,
    Container,
    Vm,
}

/// What a phone may create in a scope (it crosses the browser API as
/// `create`): any tab, agents only, or nothing — the tabs of a remote host, a
/// container or a VM have no local tmux session to attach to (phase 1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CreateVerdict {
    All,
    Agents,
    None,
}

#[derive(Debug, Clone)]
pub struct ResolvedProject {
    pub public: PublicProject,
    /// The desktop's own id for the scope: a project id, or a `box:<id>` scope
    /// id, which the desktop bridge resolves the same way.
    pub raw_id: String,
    /// The scope's home: the project folder (a remote project's local mirror),
    /// or the box folder. The inbox lives here. When [`Self::folder`] is false
    /// it names no folder that exists: nothing may be read from or written to
    /// it.
    pub root: PathBuf,
    /// Every canonical directory a tab of this scope may run in — `root`
    /// first, then (for a box) each local member's root, because a box's
    /// per-member agent tab deliberately starts in that member's tree.
    pub roots: Vec<PathBuf>,
    pub tabs: Vec<ResolvedTab>,
    /// The paired phones this scope is open to: `None` is every phone, a list
    /// only those device ids (none when empty). Never crosses the browser API.
    pub devices: Option<Vec<String>>,
    /// Where the project's tabs run. `Local` for a box, root and the assistant.
    pub host: ProjectHost,
    /// Whether the scope has a folder the phone may read, write and probe: its
    /// first root resolved. False for a remote project whose mirror is not
    /// there yet, a VM project with no mirror (both are listed, with no
    /// local tabs) and the assistant, which has a work folder and no project folder.
    pub folder: bool,
    /// What the phone may create here ([`CreateVerdict`]).
    pub create: CreateVerdict,
    /// A remote (not VM) project's primary host, as its record names it: the
    /// remote side of the 📁 library (`host_files`). Raw; never crosses the
    /// browser API.
    pub primary_host: Option<RemoteSpec>,
    /// The machines a phone-made agent of a remote (not VM) project may start
    /// on instead of the mirror: the primary, then each worker, in the
    /// record's order. Empty unless the project wraps its host tabs in tmux
    /// (`persist_sessions`) and this build lists host tabs — a tab started
    /// anywhere else would never reach the phone's list. Raw; never crosses
    /// the browser API (the phone gets opaque ids).
    pub machines: Vec<HostMachine>,
    /// The project lives only on its host (a VM, or a remote-only project):
    /// nothing of it runs here, so a tab the phone starts in it must name one
    /// of [`Self::machines`] (`host::creatable`).
    pub pinned: bool,
    /// A box's members whose root exists here, in the box's order: the ones a
    /// tab can be listed under and, if `startable`, started in. Empty for every
    /// other scope.
    pub members: Vec<ResolvedMember>,
    /// How many of the box's members are no place (see
    /// [`PublicProject::places_hidden`]).
    pub places_hidden: usize,
}

/// What the phone calls a machine: the record's display name, else the host
/// name, at most 120 characters. The only thing about a host that crosses the
/// browser API (the ＋ sheet's machines, the 📁 library's remote side).
pub fn machine_label(spec: &RemoteSpec) -> String {
    spec.label.as_deref().map(str::trim).filter(|label| !label.is_empty()).unwrap_or(&spec.host).chars().take(120).collect()
}

/// One machine of a remote project, as the phone's ＋ offers it
/// ([`ResolvedProject::machines`]).
#[derive(Debug, Clone)]
pub struct HostMachine {
    /// The window's location word for a tab there: `"remote"` for the
    /// primary, `"host:<id>"` for a worker.
    pub location: String,
    pub spec: RemoteSpec,
    /// The record's display name, else the host name.
    pub label: String,
    pub primary: bool,
    /// The machine holds the code: the primary always; a worker that shares
    /// the primary's folder or keeps a synced copy (the window's
    /// `workerRunnable`). A worker with neither has no tree to run in, and
    /// neither has a synced copy of a remote-only project: it is fed from
    /// the mirror, which that project does not have (D4).
    pub runnable: bool,
}

impl ResolvedProject {
    /// Whether the phone paired as `device_id` may see this scope at all.
    pub fn reaches(&self, device_id: &str) -> bool {
        device_listed(self.devices.as_deref(), device_id)
    }

    /// Whether [`Self::root`] is a real folder: the one test every
    /// folder-shaped route makes (files, git, upload, inbox, markup), instead
    /// of asking the scope's kind.
    pub fn has_folder(&self) -> bool {
        self.folder
    }
}

/// One scope to resolve, before its session file and tmux rows are read.
struct ScopeSource {
    raw_id: String,
    label: String,
    status: String,
    kind: ScopeKind,
    /// Uncanonicalized; the first entry is the home and must exist (a remote
    /// or VM project, and the assistant, are listed without it; a VM without
    /// a mirror has none at all), the rest are best-effort.
    roots: Vec<PathBuf>,
    /// [`ResolvedProject::devices`].
    devices: Option<Vec<String>>,
    /// [`ResolvedProject::host`].
    host: ProjectHost,
    /// A remote project's tabs are saved with `cwd` = the entry's `directory`
    /// (the window swaps the mirror in only at spawn); a tab saved with
    /// exactly this cwd is read as running in the first root (the mirror).
    cwd_alias: Option<PathBuf>,
    /// A container project whose spec scope is `all`: its shells run in the
    /// container too, not only its agents.
    shells_in_container: bool,
    /// A remote (not VM) project's hosts, from its record: where its host
    /// tabs run.
    hosts: Option<ProjectHosts>,
    /// The project lives only on its host ([`host_pinned`]): a VM, or a
    /// remote-only project, which has no mirror and runs nothing here.
    pinned: bool,
    /// A box's member project ids, raw, in the box's order; empty otherwise.
    member_ids: Vec<String>,
    /// A box's members that have a root a tab can be listed under, in the box's
    /// order, deduplicated; empty otherwise. Their roots are in `roots` too.
    members: Vec<MemberSource>,
    /// A box's members that have none (Local models only, remote-only, VM, no
    /// folder on the record): counted, never named.
    members_hidden: usize,
    /// The project's Local models only / Cut network setting; off for every other scope.
    privacy: crate::services::agent_privacy::Privacy,
    /// The project's tags ([`PublicProject::tags`]); empty for every other scope.
    tags: Vec<String>,
}

/// One member of a box before its root is resolved ([`ResolvedMember`]).
#[derive(Debug, Clone)]
struct MemberSource {
    raw_id: String,
    name: String,
    /// Uncanonicalized.
    root: PathBuf,
    /// A container project: its tabs list, but a box tab runs on this computer,
    /// not in the container, so it is no place to start one.
    container: bool,
    /// A remote project's local copy.
    copy: bool,
}

/// A remote project's hosts as its `projects.json` record names them — never
/// `remote::remote_target_for*`, which reads the global state dir.
#[derive(Debug, Clone, Default)]
struct ProjectHosts {
    /// `remote`, the `"remote"` location's host.
    primary: Option<RemoteSpec>,
    /// `compute_hosts`, each a `"host:<id>"` location's.
    workers: Vec<ComputeHost>,
    /// The window wraps a host tab in tmux only while `remote.persist_sessions`
    /// is not `false` (`persistSessionsEnabled`); otherwise no host session
    /// exists for the name the tab was minted.
    persist: bool,
    /// The project is remote-only ([`host_pinned`]): no mirror feeds a
    /// synced-copy worker, so only one sharing the primary's folder holds
    /// the code (D4).
    pinned: bool,
}

impl ProjectHosts {
    fn of(project: &ProjectRecord) -> Option<Self> {
        if project_host(project) != ProjectHost::Remote {
            return None;
        }
        let remote = project.remote.as_ref()?;
        Some(Self {
            primary: crate::services::remote::spec_from_value(remote),
            workers: project
                .compute_hosts
                .as_ref()
                .map(crate::services::remote::compute_hosts_from_value)
                .unwrap_or_default(),
            persist: remote.get("persist_sessions").and_then(Value::as_bool) != Some(false),
            pinned: host_pinned(project),
        })
    }

    /// [`ResolvedProject::machines`] for these hosts.
    fn machines(&self) -> Vec<HostMachine> {
        if !self.persist {
            return Vec::new();
        }
        let primary = self.primary.iter().map(|spec| HostMachine {
            location: "remote".to_string(),
            spec: spec.clone(),
            label: machine_label(spec),
            primary: true,
            runnable: true,
        });
        let workers = self.workers.iter().filter(|h| !h.id.is_empty()).map(|h| HostMachine {
            location: format!("host:{}", h.id),
            spec: h.spec.clone(),
            label: machine_label(&h.spec),
            primary: false,
            runnable: h.shared_fs || (h.sync_code && !self.pinned),
        });
        primary.chain(workers).collect()
    }

    /// The host a tab at `location` runs on: `"remote"` or none (a shell's
    /// default) the primary, `"host:<id>"` that worker. A worker id that no
    /// longer resolves is no host: the session is wherever it last ran, and
    /// that is not guessed.
    fn spec_for(&self, location: Option<&str>) -> Option<&RemoteSpec> {
        match host_location(location)? {
            HostLocation::Primary => self.primary.as_ref(),
            HostLocation::Worker(id) => self.workers.iter().find(|h| h.id == id).map(|h| &h.spec),
        }
    }
}

/// A non-local tab location, by the window's words.
#[derive(Debug, PartialEq, Eq)]
enum HostLocation<'a> {
    Primary,
    Worker(&'a str),
}

/// `location` as a host: absent or `"remote"` the primary, `"host:<id>"` a
/// worker; `"local"` and anything unknown are none.
fn host_location(location: Option<&str>) -> Option<HostLocation<'_>> {
    match location {
        None | Some("remote") => Some(HostLocation::Primary),
        Some(other) => other.strip_prefix("host:").filter(|id| !id.is_empty()).map(HostLocation::Worker),
    }
}

#[derive(Debug, Clone, Default)]
pub struct Catalog {
    pub projects: Vec<ResolvedProject>,
}

/// A catalog load forks `tmux ls` and walks every mobile-enabled project's
/// session directory. It is on the path of every HTTP handler, every WebSocket
/// upgrade *and* the periodic authorization re-check of each open terminal
/// (every fifth second of `pty_bridge`'s tick), so without a TTL an idle phone
/// with one terminal open kept the workstation at roughly 1.7 tmux forks per
/// second forever. At 1 s nearly every phone request still missed (its polls
/// run every 5 s and 8 s, the re-check every 5 s), so each paid a fork and the
/// session-file reads; 3 s lets a poll's burst of requests share one load.
/// The cost is staleness: a change made on the desktop (a tab opened or
/// closed there, phone access switched off) reaches the phone up to 3 s later.
/// Changes the phone makes itself go through `load_fresh` / `invalidate`.
const CATALOG_TTL: Duration = Duration::from_millis(3_000);

/// After tmux could not be asked, how long before it is asked again. Without
/// this every load in the meantime would pay the listing's deadline
/// (`session_mux::tmux::LIST_TIMEOUT`: the load runs under the catalog
/// mutex, in front of every catalog-backed route) again, one
/// after another under the mutex, and a hung tmux would still stall the
/// phone — just three seconds at a time.
const TMUX_RETRY: Duration = Duration::from_secs(5);

#[derive(Debug, Default)]
pub struct CatalogCache {
    last_valid: Option<Catalog>,
    loaded_at: Option<Instant>,
    /// What tmux last *answered*. Carried forward while it cannot be asked
    /// (see `live`), so a failed or hung `tmux ls` changes no tab's
    /// availability.
    last_live: Option<HashMap<String, LiveTmux>>,
    /// When tmux last could not be asked; cleared by the next answer.
    tmux_failed_at: Option<Instant>,
    /// The remote hosts' reachability, written by `host_live`'s refresher
    /// (set once in `host::run_with`). Cloned per load — the load itself never
    /// touches a socket. Absent: no host tab is reachable.
    host_live: Option<SharedHostLive>,
    /// A test's own live sessions, in place of this machine's mux.
    #[cfg(all(test, windows))]
    pinned_live: Option<HashMap<String, LiveTmux>>,
}

impl CatalogCache {
    /// A cache whose every load joins against `live` instead of asking this
    /// machine's mux (tests elsewhere in the sidecar with a mux of their own).
    #[cfg(all(test, windows))]
    pub(super) fn with_live(live: HashMap<String, LiveTmux>) -> Self {
        Self { pinned_live: Some(live), ..Self::default() }
    }

    /// A cache whose loads read the refresher's host snapshot from `live`.
    pub fn with_host_live(live: SharedHostLive) -> Self {
        Self { host_live: Some(live), ..Self::default() }
    }

    /// The literal socket of the desktop's master for `spec`'s host as the
    /// refresher's last round found it; `None` when that host was not probed
    /// or not reached. Never touches a socket.
    pub fn host_control_path(&self, spec: &RemoteSpec) -> Option<PathBuf> {
        self.host_live.as_ref()?.lock_ok().reach(spec).map(|reach| reach.control_path.clone())
    }

    /// Serves a snapshot up to `CATALOG_TTL` old.
    pub fn load(&mut self, state_dir: &Path, host_key: &[u8]) -> Result<Catalog, String> {
        if let (Some(catalog), Some(at)) = (self.last_valid.as_ref(), self.loaded_at) {
            if at.elapsed() < CATALOG_TTL {
                return Ok(catalog.clone());
            }
        }
        self.load_fresh(state_dir, host_key)
    }

    /// Bypasses the TTL, for the one caller that is waiting on a change it knows
    /// is not in the snapshot yet (a tab the desktop has just been told to open).
    pub fn load_fresh(&mut self, state_dir: &Path, host_key: &[u8]) -> Result<Catalog, String> {
        #[cfg(all(test, windows))]
        if let Some(live) = self.pinned_live.clone() {
            return self.load_fresh_with(state_dir, host_key, move || Ok(live));
        }
        self.load_fresh_with(state_dir, host_key, live_tmux)
    }

    /// The live tmux sessions for this load: tmux's answer, or — when it could
    /// not be asked — the last answer it gave.
    ///
    /// "Could not be asked" (the spawn failed, the listing errored, it hung
    /// past its deadline) used to read as "no sessions": every tab went
    /// `available: false`, and each open terminal's re-check then closed it
    /// with `access_revoked`, which does not retry — one failed fork took down
    /// every terminal on every phone. The previous answer is carried forward
    /// rather than the whole previous snapshot served, because the rest of the
    /// load is files and must stay current: a project whose phone access was
    /// just switched off is revoked on time even while tmux is wedged. With no
    /// previous answer at all the load fails, and the routes say
    /// `catalog_unavailable` instead of presenting every session as gone.
    fn live(
        &mut self,
        ask_tmux: impl FnOnce() -> Result<HashMap<String, LiveTmux>, String>,
    ) -> Result<HashMap<String, LiveTmux>, String> {
        if self.tmux_failed_at.is_some_and(|at| at.elapsed() < TMUX_RETRY) {
            return self
                .last_live
                .clone()
                .ok_or_else(|| "tmux could not be asked".to_string());
        }
        match ask_tmux() {
            Ok(live) => {
                self.tmux_failed_at = None;
                self.last_live = Some(live.clone());
                Ok(live)
            }
            Err(error) => {
                self.tmux_failed_at = Some(Instant::now());
                self.last_live.clone().ok_or(error)
            }
        }
    }

    fn load_fresh_with(
        &mut self,
        state_dir: &Path,
        host_key: &[u8],
        ask_tmux: impl FnOnce() -> Result<HashMap<String, LiveTmux>, String>,
    ) -> Result<Catalog, String> {
        let hosts = self
            .host_live
            .as_ref()
            .map(|slot| slot.lock_ok().clone())
            .unwrap_or_default();
        let loaded = self
            .live(ask_tmux)
            .and_then(|live| Catalog::load_with(state_dir, host_key, &RootEnv::live(), &live, &hosts, host_tabs_here()));
        match loaded {
            Ok(next) => {
                self.last_valid = Some(next.clone());
                self.loaded_at = Some(Instant::now());
                Ok(next)
            }
            // A failed read leaves `loaded_at` alone so the next call retries
            // rather than pinning a stale snapshot for the whole TTL.
            Err(error) => self.last_valid.clone().ok_or(error),
        }
    }

    /// Forget how old the snapshot is, so the next read goes to disk. For the
    /// caller that has just changed what the snapshot describes and knows the
    /// change is already written: a tab closed from the phone is out of the
    /// session file by the time the desktop answers, and serving the rest of
    /// the TTL from the pre-close snapshot puts the row back under the reader's
    /// thumb. The snapshot itself is kept as the fallback for a failed read.
    pub fn invalidate(&mut self) {
        self.loaded_at = None;
    }
}

fn enabled(value: &Option<Value>) -> bool {
    value
        .as_ref()
        .and_then(|v| v.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub(super) fn key_id(key: &[u8], domain: &str, parts: &[&str]) -> String {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts all key sizes");
    mac.update(domain.as_bytes());
    mac.update(&[0]);
    for (i, part) in parts.iter().enumerate() {
        if i > 0 {
            mac.update(&[0]);
        }
        mac.update(part.as_bytes());
    }
    Base64UrlUnpadded::encode_string(&mac.finalize().into_bytes()[..20])
}

/// Domains used by the mobile protocol's opaque identities.  Keep this allow
/// list narrow: callers may only derive IDs for the public objects the paired
/// device is permitted to receive or send back to the desktop bridge.
fn valid_opaque_control_domain(domain: &str) -> bool {
    matches!(
        domain,
        "agent"
            | "assistant"
            | "request"
            | "task"
            | "mail"
            | "calendar"
            | "event"
            | "project"
            | "subtask"
            | "worktree"
            | "alert"
            // An earlier chat of one agent tab's folder (the phone's resume
            // sheet): the tab's launch id and the CLI's chat id.
            | "chat"
    )
}

pub fn opaque_control_id(state_dir: &Path, domain: &str, value: &str) -> Result<String, String> {
    if !valid_opaque_control_domain(domain) {
        return Err("invalid opaque id domain".into());
    }
    let key = fs::read(state_dir.join("mobile-control/host.key"))
        .map_err(|e| format!("read host key: {e}"))?;
    if key.len() != 32 {
        return Err("invalid host key".into());
    }
    Ok(key_id(&key, domain, &[value]))
}

/// The root scope's own id, as the desktop's tab store and bridge spell it.
const ROOT_SCOPE_ID: &str = "root";

/// The root scope's id, or anything that maps onto its session directory.
fn is_root_scope_id(id: &str) -> bool {
    project_key(id) == ROOT_SCOPE_ID
}

/// What the root gate needs from outside the state dir, so a test can say it.
pub struct RootEnv {
    /// `paths::root_work_dir()`.
    pub dir: PathBuf,
    /// A root agent started now would run fenced — the three facts behind
    /// `root_mcp_status`'s `review_enforced`. Only asked when it decides.
    pub fenced: fn() -> bool,
}

impl RootEnv {
    fn live() -> Self {
        Self {
            // A folder that exists: a test host (CI, a fence) need not have the
            // user's root workspace, and a scope without its folder is dropped.
            #[cfg(test)]
            dir: std::env::temp_dir(),
            #[cfg(not(test))]
            dir: crate::paths::root_work_dir(),
            fenced: crate::services::agent_fence::enforced_here,
        }
    }
}

/// Whether the root console is the phone's right now. Read per catalog load,
/// so flipping any of its inputs needs no sidecar restart and an open root
/// terminal detaches at `pty_bridge`'s next re-check.
///
/// Off unless `tabtivity_mobile_host.root_access` is set. Then: a root agent
/// without the MCP tools holds no right a project agent lacks, so root is
/// open; with them, only while every write is staged (`root_mcp_review` =
/// all, the default and the reading of any unknown value) behind a fence the
/// agent cannot walk around — otherwise a prompt typed on the phone would
/// write the calendar with nobody at the desk to see it. Unreadable settings
/// refuse, as they do for the tools themselves.
fn root_open(state_dir: &Path, env: &RootEnv) -> bool {
    let Some(settings) = fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    else {
        return false;
    };
    let switched_on = settings
        .get(crate::brand::MOBILE_HOST_KEY)
        .and_then(|host| host.get("root_access"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !switched_on {
        return false;
    }
    let tools = settings.get("root_mcp").and_then(Value::as_bool).unwrap_or(true);
    if !tools {
        return true;
    }
    let staged = !matches!(
        settings.get("root_mcp_review").and_then(Value::as_str),
        Some("destructive" | "off")
    );
    staged && (env.fenced)()
}

/// The phones that may open the root console, `[MOBILE_HOST_KEY].root_devices`.
/// Unlike a project's or the assistant's list this one is **opt-in**: absent,
/// empty, malformed or unreadable is no phone, so a phone paired later is off
/// root until the user ticks it. Narrows [`root_open`], never opens it.
pub fn root_devices(state_dir: &Path) -> Vec<String> {
    fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|settings| {
            settings
                .get(crate::brand::MOBILE_HOST_KEY)
                .and_then(|host| host.get("root_devices"))
                .map(crate::schema::projects::mobile_device_list)
        })
        .unwrap_or_default()
}

/// The assistant scope's own id, as the desktop's tab store and bridge spell it.
const ASSISTANT_SCOPE_ID: &str = crate::storage::ASSISTANT_SCOPE;

/// The assistant scope's id, or anything that maps onto its session directory
/// (`Assistant`, ` assistant`: a case-folding filesystem or the key reduction
/// would otherwise let a project record share its state and walk past
/// [`assistant_open`]).
pub(super) fn is_assistant_scope_id(id: &str) -> bool {
    project_key(id.trim()).eq_ignore_ascii_case(ASSISTANT_SCOPE_ID)
}

/// Whether the chat assistant is the phone's right now: the experimental flag
/// on (unset is on) and `[MOBILE_HOST_KEY].assistant_access` not `false` (unset is on — it
/// holds no right a phone should not reach). Read per catalog load, like
/// [`root_open`], so turning either off unlists the scope and an open chat
/// detaches at `pty_bridge`'s next re-check. Raw JSON, the sidecar's way;
/// [`crate::schema::Settings::assistant_phone_open`] is the same rule on the
/// typed settings and a test holds the two together. The flag is on by
/// default (unset → on). Missing or unreadable settings refuse, and a hosted
/// server never offers it (`Settings::assistant_enabled`).
pub fn assistant_open(state_dir: &Path) -> bool {
    if crate::services::server::is_server() {
        return false;
    }
    let Some(settings) = fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    else {
        return false;
    };
    // A value that is not a boolean would fail the typed settings' parse (and
    // so read as the defaults: off); it closes this reader too.
    let flag = |key: &str| -> Option<Option<bool>> {
        match settings.get(key) {
            None | Some(Value::Null) => Some(None),
            Some(Value::Bool(value)) => Some(Some(*value)),
            Some(_) => None,
        }
    };
    // `experimental_explicit` and `debug` no longer decide (the assistant is on
    // by default), but a wrong-typed value still fails the typed parse, so it
    // still closes this reader.
    let (Some(flag_on), Some(_), Some(_)) = (flag("assistant"), flag("experimental_explicit"), flag("debug")) else {
        return false;
    };
    let host = settings.get(crate::brand::MOBILE_HOST_KEY);
    let Some(access) = (match host.and_then(|host| host.get("assistant_access")) {
        None | Some(Value::Null) => Some(None),
        Some(Value::Bool(value)) => Some(Some(*value)),
        Some(_) => None,
    }) else {
        return false;
    };
    flag_on.unwrap_or(true) && access != Some(false)
}

/// The assistant scope's per-phone list, `[MOBILE_HOST_KEY].assistant_devices`:
/// absent is every phone (also those paired later), a list only those device
/// ids, and an empty one — or any value that is not a list of strings, or
/// settings that cannot be read now — no phone, as for a project or box
/// ([`crate::schema::projects::mobile_device_list`]). Meaningful only while
/// [`assistant_open`] holds.
pub fn assistant_devices(state_dir: &Path) -> Option<Vec<String>> {
    let Some(settings) = fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    else {
        return Some(Vec::new());
    };
    settings
        .get(crate::brand::MOBILE_HOST_KEY)
        .and_then(|host| host.get("assistant_devices"))
        .map(crate::schema::projects::mobile_device_list)
}

fn project_key(id: &str) -> String {
    let out: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if out.is_empty() {
        "x".into()
    } else {
        out
    }
}

fn expected_tmux(project_id: &str, kind: &str, name: &str) -> bool {
    expected_tmux_for(&crate::brand::PAIR, project_id, kind, name)
}

/// [`expected_tmux`] for a brand pair: the session may carry the prefix an
/// older build minted (a saved tab keeps its session's name, and a remote
/// session keeps running across an update).
fn expected_tmux_for(pair: &crate::brand::Pair, project_id: &str, kind: &str, name: &str) -> bool {
    let scoped = format!("{}--{kind}-", project_key(project_id));
    crate::services::brand_migration::compat::tmux_session_rest(pair, name)
        .is_some_and(|rest| rest.starts_with(&scoped) && rest.len() > scoped.len() + 8)
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The built-in agent CLIs whose tabs resume across a relaunch, in registry
/// order (`services::agent_registry`' `Resume`, the frontend's `RESUMABLE_AGENTS`):
/// what the phone may come back to, and — with no window — what it may start
/// (`headless::agents`).
pub(super) fn resumable_builtins() -> Vec<&'static str> {
    crate::services::agent_registry::agent_bins()
        .into_iter()
        .filter(|bin| crate::services::agent_registry::is_resumable_bin(bin))
        .collect()
}

/// Whether a tab on the local runtime `runtime` (other than Ollama) is one the
/// phone can come back to: a local-model tab on a runtime `saved` still finds,
/// with the launch line Tabtivity builds for that runtime (naming it itself),
/// or — Mistral, which has no line — a resumable `vibe` tab. Never through
/// the agent-tab rule alone: a `claude` tab with a session id is resumable,
/// and its runtime gone it would come back on the cloud.
fn runtime_tab_eligible(tab: &SavedTab, runtime: &str, saved: &dyn Fn(&str) -> bool) -> bool {
    if tab.kind != "local_agent" || !saved(runtime) {
        return false;
    }
    match &tab.local_launch {
        Some(launch) => {
            launch.get(crate::services::terminal_service::LOCAL_LAUNCH_RUNTIME_KEY).and_then(Value::as_str) == Some(runtime)
                && crate::services::terminal_service::local_launch_ok(launch, &tab.cmd, saved)
        }
        None => tab.cmd == "vibe" && resumable(tab),
    }
}

fn resumable(tab: &SavedTab) -> bool {
    tab.session_id.is_some()
        && (crate::services::agent_registry::is_resumable_bin(&tab.cmd)
            || tab.resume_args.as_ref().is_some_and(|v| !v.is_empty()))
}

/// Which agent an agent tab runs, as the phone names it: the registry's name
/// for the tab's CLI, so a tab renamed to "release review" still says it is
/// Claude — and the phone's per-agent readers (mode walk, paste, prompt echo)
/// still recognise it. The command itself never crosses the browser API; an
/// agent the registry does not list keeps its tab label, as before.
fn agent_label_of(tab: &SavedTab) -> String {
    agent_label_for(&tab.cmd, &tab.label, tab.local_launch.as_ref())
}

/// [`agent_label_of`] over the fields it reads, for a tab record that is not
/// a layout row (the archive's rows, `host::archived_tab_rows`).
pub(super) fn agent_label_for(cmd: &str, label: &str, local_launch: Option<&Value>) -> String {
    // A local-model tab's `cmd` may be `ollama` (`ollama launch claude …`);
    // the agent is the driver's CLI, and the phone reads it as that one.
    let bin = local_launch
        .and_then(|launch| launch.get("driver"))
        .and_then(Value::as_str)
        .and_then(crate::services::local_drivers::local_driver_bin)
        .unwrap_or(cmd);
    crate::services::agent_registry::agent_label_for_bin(bin)
        .map(str::to_string)
        .unwrap_or_else(|| label.chars().take(120).collect())
}

/// The command a tab's transcript is read as: its own, except that a
/// local-model tab driving OpenCode (`ollama launch opencode …`) reads as
/// `opencode` — found by folder, it needs no launch id — and one driving
/// Claude Code reads as `claude` once it carries the launch id its line passes
/// on (`-- --session-id`). The other local drivers keep their `ollama` line:
/// Codex's transcript needs a launch id a local tab never mints. The window's
/// `readerAgent` makes the same call.
fn transcript_cmd_of(tab: &SavedTab) -> &str {
    let driver = tab
        .local_launch
        .as_ref()
        .and_then(|launch| launch.get("driver"))
        .and_then(Value::as_str);
    // A local-model tab's `cmd` is its launcher. OpenCode's sessions are
    // found by folder; Claude Code's by the key its line carries, and only
    // a tab that has one says which conversation is its own.
    match driver {
        Some("opencode") if tab.kind == "local_agent" => "opencode",
        Some("claude") if tab.kind == "local_agent" && tab.session_id.is_some() => "claude",
        _ => &tab.cmd,
    }
}

fn canonical_below_any(path: &Path, roots: &[PathBuf]) -> bool {
    path.canonicalize()
        .ok()
        .is_some_and(|p| roots.iter().any(|root| p.starts_with(root)))
}

/// Where a project's tabs run, from its record: a VM first (a VM project is
/// also a remote one, but pinned to the VM), then a remote host, then a
/// container; else this machine.
fn project_host(project: &ProjectRecord) -> ProjectHost {
    if enabled(&project.vm) {
        ProjectHost::Vm
    } else if project.remote.is_some() {
        ProjectHost::Remote
    } else if enabled(&project.sandbox) {
        ProjectHost::Container
    } else {
        ProjectHost::Local
    }
}

/// Whether a project lives only on its host, by its record: a VM, or a remote
/// project whose spec says `remote_only` (or `vm`) — the backend's
/// `RemoteSpec::is_remote_only` read off the loose value, and the window's
/// `isHostPinned` (`lib/projectTabHost.ts`), which reads the same three
/// fields. Never decided from a path, and a flag that is not `true` is no pin.
fn host_pinned(project: &ProjectRecord) -> bool {
    if enabled(&project.vm) {
        return true;
    }
    let Some(remote) = project.remote.as_ref() else {
        return false;
    };
    let flag = |key: &str| remote.get(key).and_then(Value::as_bool) == Some(true);
    flag("vm") || flag("remote_only")
}

/// The folder a project gives the phone — the scope root that files, uploads,
/// the inbox and outbox, markup and the git dot use:
/// - local and container: the entry's `directory` (a container mounts the host
///   folder at the same path);
/// - remote: the local mirror, the entry's `mirror` if set, else the default
///   `remote_sync::default_mirror_dir_in` (the `directory` of a remote project
///   holds only its `project.json` and `sync.json`) — none for a remote-only
///   project ([`host_pinned`]), which has no local copy, whatever an old
///   `mirror` key or a leftover default folder says;
/// - VM: the `mirror` folder only if the user opted into one — a VM project has
///   no mirror by default, its overlay is the working tree.
///
/// It is computed from the record and `state_dir`, never through
/// `remote_sync::mirror_dir` (which reads the global `projects.json`). `None`
/// when there is no such folder on the record at all; the folder may still be
/// missing on disk.
fn mobile_root(state_dir: &Path, project: &ProjectRecord) -> Option<PathBuf> {
    let mirror = project.mirror.as_deref().map(str::trim).filter(|m| !m.is_empty()).map(PathBuf::from);
    match project_host(project) {
        ProjectHost::Vm => mirror,
        ProjectHost::Remote if host_pinned(project) => None,
        ProjectHost::Remote => Some(mirror.unwrap_or_else(|| crate::services::remote_sync::default_mirror_dir_in(state_dir, &project.id))),
        ProjectHost::Local | ProjectHost::Container => project.directory(),
    }
}

/// Whether a saved tab runs on this machine, by the window's rule
/// (`effectiveTabLocation` in `src/stores/tabs.ts`): a `local_agent` is always
/// local; on a VM project everything else is pinned to the VM; otherwise the
/// tab's `location` if set, else an agent is local and a shell is remote.
/// Only an exact `"local"` is local — `"remote"`, `"host:<id>"` and anything
/// unknown are not. Pinned against the window by one shared fixture.
fn tab_is_local(kind: &str, location: Option<&str>, vm_project: bool) -> bool {
    if kind == "local_agent" {
        return true;
    }
    if vm_project {
        return false;
    }
    match location {
        Some(location) => location == "local",
        None => kind != "shell",
    }
}

/// Whether a saved tab of this scope has a local tmux session the phone can
/// attach to: a local project's always; a remote or VM project's only when the
/// tab is local ([`tab_is_local`]); a remote-only project's never — nothing
/// of it runs here, not even a local-model tab (`launch_prep` refuses every
/// `local_only` spawn there), the window's `phoneReachesTab`; a container
/// project's only when it runs on the host — not an agent, and not a shell
/// while the spec's scope is `all` (the window's `sandbox` flag in `PaneSlot`).
fn tab_on_this_machine(source: &ScopeSource, tab: &SavedTab) -> bool {
    runs_on_this_machine(source.host, source.pinned, source.shells_in_container, &tab.kind, tab.location.as_ref().and_then(Value::as_str))
}

/// [`tab_on_this_machine`] on its inputs, so a launch (`launch_place`) applies
/// the same table as the catalog does. `pinned` is [`host_pinned`].
fn runs_on_this_machine(host: ProjectHost, pinned: bool, shells_in_container: bool, kind: &str, location: Option<&str>) -> bool {
    match host {
        ProjectHost::Local => true,
        ProjectHost::Remote if pinned => false,
        ProjectHost::Remote | ProjectHost::Vm => tab_is_local(kind, location, host == ProjectHost::Vm),
        ProjectHost::Container => match kind {
            "agent" => false,
            "shell" => !shells_in_container,
            _ => true,
        },
    }
}

/// Whether a container project's shells run in the container: its spec's scope
/// is anything but `agents`.
fn container_shells(project: &ProjectRecord) -> bool {
    project.sandbox.as_ref().and_then(|s| s.get("scope")).and_then(Value::as_str) != Some("agents")
}

/// Where a phone's launch of a stored tab record runs, decided from the
/// project's record the way the window decides it (the same table as the
/// catalog's [`tab_on_this_machine`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum LaunchPlace {
    /// As the record says: a local project, a box, the root or the assistant,
    /// a container project's tab that runs on the host, or a scope with no
    /// project record (the spawn's own gate refuses an unknown project).
    AsRecorded,
    /// A remote project's tab that runs on this machine: `local_only`, in the
    /// project's mirror (the path), as the window runs an agent of it.
    LocalMirror(PathBuf),
    /// A container project's tab that runs in the container (`docker exec`,
    /// the sandbox flag re-derived at spawn): no local tmux session carries it
    /// for the phone to attach to, so the phone does not start one. A restart of
    /// a bound agent (the scheduler's) still launches it as recorded, which
    /// `launch_prep` puts in the container, as it always did.
    InContainer,
    /// A tab that runs on a remote host or in a VM: no local tmux session, so
    /// the phone cannot attach to it and does not start it. (`launch_prep` has
    /// no window's pool here, so a spawn would only fail.) Every tab of a
    /// remote-only project, whatever its kind: it has no mirror to run in.
    NotAttachable,
}

/// [`LaunchPlace`] of a tab of `kind` and `location` (the record's loose
/// strings) in the scope `raw_id`, read from `<state_dir>/projects.json`. An
/// unreadable file is `NotAttachable` (nothing is guessed); a missing one, or
/// an id with no project record, is `AsRecorded`. Remoteness comes from the
/// record, never from a path.
pub(super) fn launch_place(state_dir: &Path, raw_id: &str, kind: &str, location: Option<&str>) -> LaunchPlace {
    // The root console and a box are no project record: their launch never
    // looked at `projects.json`, and a file the catalog cannot read must not
    // stop them restarting a tab.
    if is_root_scope_id(raw_id) || raw_id.trim().starts_with("box:") {
        return LaunchPlace::AsRecorded;
    }
    let projects: Vec<ProjectRecord> = match fs::read(state_dir.join("projects.json")) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(projects) => projects,
            Err(_) => return LaunchPlace::NotAttachable,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return LaunchPlace::AsRecorded,
        Err(_) => return LaunchPlace::NotAttachable,
    };
    let Some(project) = projects.iter().find(|p| p.id == raw_id) else {
        return LaunchPlace::AsRecorded;
    };
    let host = project_host(project);
    // A VM or remote-only project never runs a tab on the host (`launch_prep`
    // refuses a local spawn there), not even the `local_agent` the catalog
    // lists for a VM: never `LocalMirror`, whatever the kind or location.
    let pinned = host_pinned(project);
    if host == ProjectHost::Vm || pinned {
        return LaunchPlace::NotAttachable;
    }
    if !runs_on_this_machine(host, pinned, container_shells(project), kind, location) {
        return if host == ProjectHost::Container { LaunchPlace::InContainer } else { LaunchPlace::NotAttachable };
    }
    match (host, mobile_root(state_dir, project)) {
        (ProjectHost::Remote, Some(mirror)) => LaunchPlace::LocalMirror(mirror),
        (ProjectHost::Remote, None) => LaunchPlace::NotAttachable,
        _ => LaunchPlace::AsRecorded,
    }
}

/// What the phone may create in a project: local projects anything; a remote
/// project with a mirror its agents (they run in the mirror); a remote-only
/// project (`pinned`) agents on its machines alone, so only while it has one
/// a phone-made agent may start on (`machines`, [`ResolvedProject::machines`])
/// — a create that names none is refused (`host::creatable`); a remote
/// project without a mirror, a container and a VM nothing (phase 1).
fn create_verdict(host: ProjectHost, folder: bool, pinned: bool, machines: bool) -> CreateVerdict {
    match host {
        ProjectHost::Local => CreateVerdict::All,
        ProjectHost::Remote if pinned && machines => CreateVerdict::Agents,
        ProjectHost::Remote if pinned => CreateVerdict::None,
        ProjectHost::Remote if folder => CreateVerdict::Agents,
        ProjectHost::Remote | ProjectHost::Container | ProjectHost::Vm => CreateVerdict::None,
    }
}

/// Whether a failed `tmux ls` is tmux saying there is no server (zero
/// sessions) rather than not answering — `session_mux::tmux::says_no_server`.
pub(crate) use crate::services::session_mux::tmux::says_no_server as tmux_says_no_server;

/// The mux's listing as the catalog joins it: name → activity and cwd.
fn live_of(sessions: Vec<SessionInfo>) -> HashMap<String, LiveTmux> {
    sessions
        .into_iter()
        .map(|session| (session.name, LiveTmux { activity: session.activity, cwd: PathBuf::from(session.cwd) }))
        .collect()
}

/// The live local sessions, or `Err` when the mux could not be asked. The two
/// are different facts and are kept apart all the way up (`CatalogCache::live`):
/// an empty map is the mux answering "none" (`SessionMux::list`'s contract,
/// under `tmux::LIST_TIMEOUT`).
fn live_tmux() -> Result<HashMap<String, LiveTmux>, String> {
    live_on(&*crate::services::session_mux::mux())
}

/// [`live_tmux`] on `mux`. The session host's `list` never starts it: no
/// host running is no session (`MuxError::NoServer` → `Ok(vec![])`).
pub(super) fn live_on(mux: &dyn crate::services::session_mux::SessionMux) -> Result<HashMap<String, LiveTmux>, String> {
    // A machine with no session backend at all has nothing to list — and a
    // call per catalog read would only ever fail. The session host's setting
    // does not decide this: switched off, a running host's live sessions stay
    // listed (and attachable) until they end, while `terminals` says
    // `unsupported` and the phone offers no new ones.
    if !lists_sessions_on(mux.kind(), || mux.holds_sessions()) {
        return Ok(HashMap::new());
    }
    mux.list().map(live_of).map_err(|error| error.to_string())
}

/// Whether a catalog load asks `kind`'s mux for its live sessions: tmux
/// always (a missing tmux lists none, and `tmux -V` is never run for it);
/// the session host whenever it may hold sessions, setting or not. Pure.
fn lists_sessions_on(kind: MuxKind, holds_sessions: impl FnOnce() -> bool) -> bool {
    match kind {
        MuxKind::Tmux => true,
        MuxKind::WinHost => holds_sessions(),
    }
}

/// The project detail's `terminals` value where the host's tabs attach
/// through tmux: the phone offers ＋, Schedule and Mark up's Submit.
pub const TERMINALS_TMUX: &str = "tmux";
/// … where they attach through Windows' native session host (plan
/// `docs/windows_session_host_plan.md`; not returned until the host lands).
/// An older phone reads any value but `unsupported` as supported.
pub const TERMINALS_NATIVE: &str = "native";
/// … and where the host has no session backend (Windows today): the phone
/// hides those three and says why in one line. An older desktop sends no
/// field, which the phone reads as `tmux`.
pub const TERMINALS_UNSUPPORTED: &str = "unsupported";

/// Whether this host's terminals reach a phone, from its session mux — the
/// one predicate behind `live_tmux`'s short-circuit and the detail payload's
/// `terminals` field, so the two cannot drift. tmux answers `tmux` whether or
/// not it is installed (a missing tmux simply lists no session); the session
/// host answers `native` only once it is available. `available` is asked
/// for the session host alone: tmux's (`tmux -V`, no deadline) would only
/// stall an async handler for an answer that changes nothing. Pure, so every
/// answer has a test on every OS.
fn terminals_support_on(kind: MuxKind, available: impl FnOnce() -> bool) -> &'static str {
    match kind {
        MuxKind::Tmux => TERMINALS_TMUX,
        MuxKind::WinHost if available() => TERMINALS_NATIVE,
        MuxKind::WinHost => TERMINALS_UNSUPPORTED,
    }
}

/// `terminals_support_on` for the host this build runs on.
pub fn terminals_support() -> &'static str {
    terminals_support_of(&*crate::services::session_mux::mux())
}

/// [`terminals_support`] for `mux`.
pub(super) fn terminals_support_of(mux: &dyn crate::services::session_mux::SessionMux) -> &'static str {
    terminals_support_on(mux.kind(), || mux.available())
}

/// Whether any paired phone may see and open shell tabs — the host-wide half
/// of the gate; each phone's own switch (`auth::Device::shell_tabs`) is the
/// other, applied in [`Catalog::for_device`]. Off unless
/// `tabtivity_mobile_host.shell_tabs` is set: a shell is the whole account with
/// nothing between it and a lost phone, so Mobile is agents-only by default.
/// Read per catalog load, like `root_open`, so turning it off unlists every
/// shell and detaches an open one at `pty_bridge`'s next re-check.
/// Unreadable settings refuse.
pub fn shells_open(state_dir: &Path) -> bool {
    fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|settings| settings.get(crate::brand::MOBILE_HOST_KEY)?.get("shell_tabs")?.as_bool())
        .unwrap_or(false)
}

/// Whether a paired phone may list and attach the desktop's pictures — the
/// clipboard image and the newest screenshots, downloads and pictures
/// (composer **+ → From the desktop**). Off unless
/// `tabtivity_mobile_host.desktop_images` is set: those folders are the
/// user's, not a project's, and a lost phone should not reach them by default
/// (threat model gap 65). Read per request, like `files::files_open`, so
/// turning it off closes both routes at once. Unreadable settings refuse.
pub fn desktop_images_open(state_dir: &Path) -> bool {
    fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|settings| settings.get(crate::brand::MOBILE_HOST_KEY)?.get("desktop_images")?.as_bool())
        .unwrap_or(false)
}

impl Catalog {
    #[cfg(test)]
    pub fn load(state_dir: &Path, host_key: &[u8]) -> Result<Self, String> {
        Self::load_with(state_dir, host_key, &RootEnv::live(), &live_tmux().unwrap_or_default(), &HostLive::default(), host_tabs_here())
    }

    /// `hosts`: the remote hosts' reachability (`host_live`); `host_tabs`:
    /// whether this build lists host tabs at all ([`host_tabs_here`]).
    fn load_with(
        state_dir: &Path,
        host_key: &[u8],
        root: &RootEnv,
        live: &HashMap<String, LiveTmux>,
        hosts: &HostLive,
        host_tabs: bool,
    ) -> Result<Self, String> {
        let sources = scope_sources(state_dir, root)?;
        let shells = shells_open(state_dir);
        let listing = Listing { live, hosts, shells, host_tabs };
        let resolved = sources
            .into_iter()
            .filter_map(|source| resolve_scope(state_dir, host_key, &listing, source))
            .collect();
        Ok(Self { projects: resolved })
    }
}

/// What one catalog load joins the saved tabs against.
struct Listing<'a> {
    /// The live local tmux sessions.
    live: &'a HashMap<String, LiveTmux>,
    /// The remote hosts' reachability.
    hosts: &'a HostLive,
    /// [`shells_open`].
    shells: bool,
    /// [`host_tabs_here`].
    host_tabs: bool,
}

/// Whether this build lists remote-host tabs: not on Windows, which has no
/// ssh ControlMaster for the bridge to ride (`host_live`) — a fact about
/// ssh, not about the local session backend.
fn host_tabs_here() -> bool {
    host_tabs_on(cfg!(target_os = "windows"))
}

/// [`host_tabs_here`] for a platform, so the Windows answer has a test on
/// every OS.
fn host_tabs_on(windows: bool) -> bool {
    !windows
}

/// The remote host a saved tab of `source` runs on, when the phone lists it
/// as a host tab: a remote (not VM) project's tab that is not local
/// ([`tab_is_local`]) — an agent that resumes (no sign-in, no cloud session)
/// or, behind `shell_tabs`, a shell — not ephemeral, not attached to a
/// foreign session, carrying the tmux name its scope mints, on a host its
/// record still names, and only while the project persists sessions. The
/// one rule behind the catalog's listing and the refresher's targets
/// ([`host_probe_targets`]), so the two cannot drift.
///
/// A remote-only project's tab is on its host whatever its saved `location`
/// says: an unset, `"local"` or unknown one is the primary's, a `host:<id>`
/// that worker's — the window's pinned `effectiveTabLocation`.
fn host_of_tab<'a>(source: &'a ScopeSource, tab: &SavedTab, shells: bool, host_tabs: bool) -> Option<&'a RemoteSpec> {
    if !host_tabs || tab_on_this_machine(source, tab) {
        return None;
    }
    let hosts = source.hosts.as_ref().filter(|hosts| hosts.persist)?;
    let location = saved_host_location(source, tab);
    let listed_kind = match tab.kind.as_str() {
        "agent" => resumable(tab) && !tab.sign_in && !tab.cloud,
        "shell" => shells,
        _ => false,
    };
    if !listed_kind || tab.ephemeral || tab.tmux_attach.is_some() || tab_is_local(&tab.kind, location, source.pinned) {
        return None;
    }
    let tmux = tab.tmux_session.as_deref()?;
    if !expected_tmux(&source.raw_id, &tab.kind, tmux) || !crate::services::ssh_exec::valid_tmux_session_name(tmux) {
        return None;
    }
    hosts.spec_for(location)
}

/// A tab's saved location, read as a remote-only project reads it: there an
/// unset or `"local"` one is the primary's.
fn saved_host_location<'a>(source: &ScopeSource, tab: &'a SavedTab) -> Option<&'a str> {
    let saved = tab.location.as_ref().and_then(Value::as_str);
    if source.pinned && host_location(saved).is_none() { Some("remote") } else { saved }
}

/// The window's location word for a host tab at `location`
/// ([`host_location`]), as [`HostMachine::location`] spells it.
fn host_location_word(location: Option<&str>) -> String {
    match host_location(location) {
        Some(HostLocation::Worker(id)) => format!("host:{id}"),
        _ => "remote".to_string(),
    }
}

/// The catalog's listing rule at the window's table level
/// (`phoneListsTab` in `lib/projectTabHost.ts`, the fixture's `lists`): a tab
/// that runs here, or one on a remote (not VM) project's host — every tab of
/// a remote-only one, which runs nothing here. The per-tab facts
/// ([`host_of_tab`]: kind, tmux name, persist flag, a worker that resolves)
/// are the catalog's alone.
#[cfg(test)]
fn phone_lists_tab(host: ProjectHost, pinned: bool, shells_in_container: bool, kind: &str, location: Option<&str>) -> bool {
    runs_on_this_machine(host, pinned, shells_in_container, kind, location)
        || (host == ProjectHost::Remote && (pinned || (matches!(kind, "agent" | "shell") && host_location(location).is_some())))
}

/// One scope's saved tabs (`sessions/<key>/terminals.json`). A file that does
/// not parse is no tabs — see `resolve_scope` for why it never fails more.
fn read_session(state_dir: &Path, raw_id: &str) -> SessionFile {
    let path = state_dir.join("sessions").join(project_key(raw_id)).join("terminals.json");
    fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<SessionFile>(&bytes).ok())
        .unwrap_or(SessionFile { tab_layout: vec![] })
}

/// The local sessions the saved tabs of scope `raw_id` minted: each tab's own
/// session (never one it only attached to), and only a name the app derives for
/// that scope and kind ([`expected_tmux`]). What ending a scope for good — a
/// dissolved box — must end, including for a scope no window has loaded.
pub(crate) fn saved_scope_sessions(state_dir: &Path, raw_id: &str) -> Vec<String> {
    // project-tree-read: ok — the state-dir terminal-session snapshot.
    let tabs = read_session(state_dir, raw_id).tab_layout;
    tabs.into_iter()
        .filter(|tab| tab.tmux_attach.is_none())
        .filter_map(|tab| {
            let name = tab.tmux_session?;
            expected_tmux(raw_id, &tab.kind, &name).then_some(name)
        })
        .collect()
}

/// The hosts `host_live`'s refresher probes: those of Mobile-enabled remote
/// projects with at least one listable host tab, by [`host_of_tab`] — the
/// catalog's own rule. Each host once (by `target_key`). Empty where host
/// tabs are not listed at all, or the projects file cannot be read.
pub fn host_probe_targets(state_dir: &Path) -> Vec<RemoteSpec> {
    if !host_tabs_here() {
        return Vec::new();
    }
    // Only project sources carry hosts; the root and assistant gates are not
    // asked about here.
    let root = RootEnv { dir: PathBuf::new(), fenced: || false };
    let Ok(sources) = scope_sources(state_dir, &root) else {
        return Vec::new();
    };
    let shells = shells_open(state_dir);
    let mut seen = std::collections::HashSet::new();
    let mut targets = Vec::new();
    for source in sources.iter().filter(|source| source.hosts.is_some()) {
        // project-tree-read: ok — the state-dir terminal-session snapshot.
        for tab in read_session(state_dir, &source.raw_id).tab_layout {
            if let Some(spec) = host_of_tab(source, &tab, shells, true) {
                let key = crate::services::ssh_common::target_key(spec.user.as_deref(), &spec.host, spec.port);
                if seen.insert(key) {
                    targets.push(spec.clone());
                }
            }
        }
    }
    targets
}

/// A box's folder as a root its tabs may live in, by the rule of
/// `box_store::box_folder_root` (copied: the sidecar reads files, not the
/// global state dir): `None` for one that is empty, relative or climbs through
/// `..` — every path "starts with" the empty path, and a relative one names
/// whatever the sidecar's working folder is.
fn box_folder_root(folder: &str) -> Option<PathBuf> {
    let folder = folder.trim();
    let path = Path::new(folder);
    let climbs = path.components().any(|c| matches!(c, std::path::Component::ParentDir));
    (!folder.is_empty() && path.has_root() && !climbs).then(|| path.to_path_buf())
}

/// A box member as the phone sees it, by the desktop's table (`boxMembersOfScope`
/// and `box_store::compute_box_allowed_roots`), or `None` for a member with no
/// root a box tab could be in:
///
/// | member | root | place |
/// |---|---|---|
/// | local | its directory | yes |
/// | remote with a local copy | its mirror (own, else the default), `copy` | yes |
/// | container | its directory | no: a box tab runs on this computer |
/// | Local models only | none | no |
/// | remote-only, VM | none | no |
///
/// Whether the root exists on disk is decided when the scope is resolved.
fn box_member_source(state_dir: &Path, project: &ProjectRecord) -> Option<MemberSource> {
    // A Local-models-only member's folder is never a box root: a box tab would
    // be a cloud agent in it, and the spawn gate refuses it.
    if crate::services::agent_privacy::privacy_of_value(project.agent_privacy.as_ref()).local_models_only {
        return None;
    }
    // A VM is pinned too: it has no root of its own and the desktop never roots
    // its opted-in mirror in a box.
    if host_pinned(project) {
        return None;
    }
    let host = project_host(project);
    Some(MemberSource {
        raw_id: project.id.clone(),
        name: project.name.chars().take(120).collect(),
        root: mobile_root(state_dir, project)?,
        container: host == ProjectHost::Container,
        copy: host == ProjectHost::Remote,
    })
}

/// Every scope a phone may be shown and the per-phone list of each, read
/// from the state dir as the catalog reads it — before any session file or
/// tmux row. The one place the opt-in rule lives: `Catalog::load_with` and
/// [`ScopeAccess`] both start here.
fn scope_sources(state_dir: &Path, root: &RootEnv) -> Result<Vec<ScopeSource>, String> {
    let bytes =
        fs::read(state_dir.join("projects.json")).map_err(|e| format!("read projects: {e}"))?;
    let projects: Vec<ProjectRecord> =
        serde_json::from_slice(&bytes).map_err(|e| format!("parse projects: {e}"))?;
    // Boxes are optional: no file, or one this build cannot read, costs the
    // boxes and never the projects — a corrupt `boxes.json` must not take
    // the whole catalog with it (see the session-file rule below).
    let boxes: Vec<BoxRecord> = fs::read(state_dir.join("boxes.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let mut sources = Vec::new();
    if root_open(state_dir, root) {
        sources.push(ScopeSource {
            raw_id: ROOT_SCOPE_ID.into(),
            label: "Root".into(),
            status: "active".into(),
            kind: ScopeKind::Root,
            roots: vec![root.dir.clone()],
            // Root has its own switch and gate, and a per-phone list that is
            // opt-in: a phone is off root until the user names it.
            devices: Some(root_devices(state_dir)),
            host: ProjectHost::Local,
            cwd_alias: None,
            shells_in_container: false,
            hosts: None,
            pinned: false,
            member_ids: Vec::new(),
            members: Vec::new(),
            members_hidden: 0,
            privacy: Default::default(),
            tags: Vec::new(),
        });
    }
    if assistant_open(state_dir) {
        sources.push(ScopeSource {
            raw_id: ASSISTANT_SCOPE_ID.into(),
            label: crate::brand::ASSISTANT_NAME.into(),
            status: "active".into(),
            kind: ScopeKind::Assistant,
            // Every chat runs in a folder of its own below the work folder
            // (`assistant::chat_dir`); a tab whose cwd is anywhere else is
            // dropped by `resolve_scope`.
            roots: vec![crate::services::assistant::work_root(state_dir)],
            // The switch, and a per-phone list of its own (decision D9, gap
            // 57): no more every-phone-by-default than a project or box.
            devices: assistant_devices(state_dir),
            host: ProjectHost::Local,
            cwd_alias: None,
            shells_in_container: false,
            hosts: None,
            pinned: false,
            member_ids: Vec::new(),
            members: Vec::new(),
            members_hidden: 0,
            privacy: Default::default(),
            tags: Vec::new(),
        });
    }
    for project in &projects {
        if !project.app_mobile_access {
            continue;
        }
        // Root is listed above, by its own switch and gate, and is not a
        // project: this refuses a hand-edited record that would borrow its
        // session directory — and walk past that gate — by taking its id.
        // The same for any scope the app keeps for itself (the chat
        // assistant's has its own source, listed by its own switch).
        if is_root_scope_id(&project.id) || is_assistant_scope_id(&project.id) || crate::storage::is_reserved_scope(&project.id) {
            continue;
        }
        let host = project_host(project);
        // A remote project's folder is its mirror, a default that needs no
        // `directory`; a VM without a mirror and a remote-only project have
        // none and are listed all the same (no local tabs, no folder) so the
        // switch shows on the phone — and a remote-only one's host tabs. A
        // local or container project with no `directory` is no project folder.
        let roots: Vec<PathBuf> = match mobile_root(state_dir, project) {
            Some(root) => vec![root],
            None if host == ProjectHost::Vm || host_pinned(project) => Vec::new(),
            None => continue,
        };
        sources.push(ScopeSource {
            raw_id: project.id.clone(),
            label: project.name.clone(),
            status: project.status.clone(),
            kind: ScopeKind::Project,
            roots,
            devices: project.app_mobile_devices.clone(),
            host,
            cwd_alias: (host == ProjectHost::Remote).then(|| project.directory()).flatten(),
            shells_in_container: host == ProjectHost::Container && container_shells(project),
            hosts: ProjectHosts::of(project),
            pinned: host_pinned(project),
            member_ids: Vec::new(),
            members: Vec::new(),
            members_hidden: 0,
            privacy: crate::services::agent_privacy::privacy_of_value(project.agent_privacy.as_ref()),
            tags: project.categories.clone(),
        });
    }
    for b in &boxes {
        // A box never opened on the desktop has no folder and so no tabs;
        // the desktop's switch resolves the folder on enable, so this only
        // skips a bit hand-edited onto a folder-less record.
        if !b.app_mobile_access {
            continue;
        }
        // The folder through the desktop's rule (`box_store::box_folder_root`):
        // a record naming no usable place lists nothing.
        let Some(folder) = b.folder.as_deref().and_then(box_folder_root) else {
            continue;
        };
        let mut roots = vec![folder];
        // A member's own Mobile switch is not consulted: the box's switch is
        // the consent, and what it covers is the box's tabs — which run
        // locally, in the folder or a member's root. Which members have a root
        // at all, and which of those are places, is `box_member_source`'s table.
        let mut members: Vec<MemberSource> = Vec::new();
        let mut members_hidden = 0;
        for id in &b.member_ids {
            let Some(member) = projects.iter().find(|p| &p.id == id) else {
                continue;
            };
            if members.iter().any(|seen| seen.raw_id == member.id) {
                continue;
            }
            match box_member_source(state_dir, member) {
                Some(source) => {
                    roots.push(source.root.clone());
                    members.push(source);
                }
                None => members_hidden += 1,
            }
        }
        sources.push(ScopeSource {
            raw_id: format!("box:{}", b.id),
            label: b.name.clone(),
            // A box has no status of its own; listing it is what the
            // switch means, so it is always in the phone's active list.
            status: "active".into(),
            kind: ScopeKind::Box,
            roots,
            // The box's own list; a member's list, like its switch, is
            // not consulted.
            devices: b.app_mobile_devices.clone(),
            // A box's tabs run locally whatever its members are.
            host: ProjectHost::Local,
            cwd_alias: None,
            shells_in_container: false,
            hosts: None,
            pinned: false,
            member_ids: b.member_ids.clone(),
            members,
            members_hidden,
            privacy: Default::default(),
            tags: Vec::new(),
        });
    }
    Ok(sources)
}

/// Every local folder a drop box (inbox, outbox) may sit in: each project's
/// phone folder ([`mobile_root`]), each box folder, root's work folder and
/// each Tabby chat's own ([`chat_folders`]) — whatever their Mobile switch
/// says, since an agent fills the outbox with the phone off too. What
/// `drop_sweep` walks; an unreadable registry lists nothing of its own.
/// `root_dir` is `paths::root_work_dir()`.
pub(super) fn drop_box_roots(state_dir: &Path, root_dir: &Path) -> Vec<PathBuf> {
    fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Vec<T> {
        fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
    }
    let projects: Vec<ProjectRecord> = read(&state_dir.join("projects.json"));
    let boxes: Vec<BoxRecord> = read(&state_dir.join("boxes.json"));
    let mut roots = vec![root_dir.to_path_buf()];
    roots.extend(
        projects
            .iter()
            .filter(|p| !is_root_scope_id(&p.id) && !is_assistant_scope_id(&p.id) && !crate::storage::is_reserved_scope(&p.id))
            .filter_map(|p| mobile_root(state_dir, p)),
    );
    roots.extend(boxes.iter().filter_map(|b| b.folder.as_deref()).filter_map(box_folder_root));
    roots.extend(chat_folders(state_dir));
    let mut seen = std::collections::HashSet::new();
    roots.retain(|root| seen.insert(root.clone()));
    roots
}

/// Every Tabby chat's folder on disk, where the files sent to it land
/// (`host::drop_box`, `commands::terminal::pty_drop_files`). Read off the disk,
/// not the session file: a chat that was replaced leaves its folder behind.
/// A link in place of `work` or of a chat is not one.
fn chat_folders(state_dir: &Path) -> Vec<PathBuf> {
    let work = crate::services::assistant::work_root(state_dir);
    if fs::symlink_metadata(&work).is_ok_and(|meta| meta.file_type().is_symlink()) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(&work) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.file_name().to_str().is_some_and(crate::services::agent_session::is_uuid_shaped))
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect()
}

/// Whether a scope's per-phone list (`None`: every phone) names `device_id`.
fn device_listed(devices: Option<&[String]>, device_id: &str) -> bool {
    devices.is_none_or(|devices| devices.iter().any(|id| id == device_id))
}

/// Which phones may reach which scope, by raw scope id, without resolving a
/// tab: the catalog's own opt-in rule ([`scope_sources`]) and per-phone
/// list ([`ResolvedProject::reaches`]). What a phone-made prompt or schedule
/// is checked against before it is typed (`phone_origin`), so an access a
/// phone lost also stops what it left behind.
pub struct ScopeAccess {
    scopes: HashMap<String, Option<Vec<String>>>,
    /// `boxes.json` / `settings.json` is there but cannot be read. The
    /// catalog lists no box (no root) then, which is right for what it
    /// shows; for a rule that answer would *remove*, it is unknown instead.
    boxes_unread: bool,
    /// `settings.json`, which root's and the assistant's switches live in.
    settings_unread: bool,
}

/// Whether `path` exists but does not parse as `T` — a missing file is a
/// plain "none".
fn present_but_unreadable<T: serde::de::DeserializeOwned>(path: &Path) -> bool {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<T>(&bytes).is_err(),
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

impl ScopeAccess {
    pub fn load(state_dir: &Path) -> Result<Self, String> {
        Self::load_with(state_dir, &RootEnv::live())
    }

    fn load_with(state_dir: &Path, root: &RootEnv) -> Result<Self, String> {
        Ok(Self {
            scopes: scope_sources(state_dir, root)?
                .into_iter()
                .map(|source| (source.raw_id, source.devices))
                .collect(),
            boxes_unread: present_but_unreadable::<Vec<BoxRecord>>(&state_dir.join("boxes.json")),
            settings_unread: present_but_unreadable::<Value>(&state_dir.join("settings.json")),
        })
    }

    /// Whether the phone paired as `device_id` reaches the scope `raw_id`. A
    /// scope no longer opted in reaches no phone. `Err` for a box, root or
    /// assistant whose file cannot be read right now: not known, so not "no".
    pub fn reaches(&self, raw_id: &str, device_id: &str) -> Result<bool, String> {
        if let Some(devices) = self.scopes.get(raw_id) {
            return Ok(device_listed(devices.as_deref(), device_id));
        }
        if self.boxes_unread && raw_id.starts_with("box:") {
            return Err("boxes.json cannot be read".into());
        }
        if self.settings_unread && (is_root_scope_id(raw_id) || is_assistant_scope_id(raw_id)) {
            return Err("settings.json cannot be read".into());
        }
        Ok(false)
    }
}

impl Catalog {
    /// This snapshot as the phone paired as `device_id` sees it: every scope
    /// whose per-phone list leaves that phone out is gone, and with `shells`
    /// false (its own switch, `auth::AuthStore::shells_for`) so is every shell
    /// tab, so `project`, `tab` and `grants` answer for it exactly as for an
    /// unknown id. The cache stays one device-agnostic snapshot, listing
    /// shells whenever the host-wide [`shells_open`] does; each request
    /// filters its own copy.
    pub fn for_device(mut self, device_id: &str, shells: bool) -> Self {
        self.projects.retain(|project| project.reaches(device_id));
        for project in &mut self.projects {
            // Tabby is one chat per device: the assistant scope lists this
            // phone's own chats, never the desktop's or another phone's.
            let assistant = project.public.kind == ScopeKind::Assistant;
            let theirs = |tab: &ResolvedTab| assistant && tab.assistant_device.as_deref() != Some(device_id);
            let shell = |tab: &ResolvedTab| !shells && tab.public.kind == "shell";
            if project.tabs.iter().any(|tab| theirs(tab) || shell(tab)) {
                project.tabs.retain(|tab| !theirs(tab) && !shell(tab));
                // The row's counts were the dropped tabs' too.
                project.public.live_sessions = project.tabs.iter().filter(|t| t.public.available).count();
                project.public.inactive_sessions = project.tabs.len() - project.public.live_sessions;
                project.public.last_activity = project.tabs.iter().filter_map(|t| t.public.last_activity).max();
            }
        }
        self
    }

    /// This snapshot as a host that never has a window lists it (a server
    /// daemon): the facts row's ⎇ worktree and locality moves are the
    /// window's — it stops the CLI, carries the conversation and respawns
    /// the tab — so no tab offers them, and the phone draws the plain branch.
    pub fn without_window_moves(mut self) -> Self {
        for tab in self.projects.iter_mut().flat_map(|project| project.tabs.iter_mut()) {
            tab.public.worktree_movable = false;
            tab.public.location_movable = false;
        }
        self
    }

    pub fn project(&self, id: &str) -> Option<&ResolvedProject> {
        self.projects.iter().find(|p| p.public.id == id)
    }
    pub fn tab(&self, id: &str) -> Option<(&ResolvedProject, &ResolvedTab)> {
        self.projects
            .iter()
            .find_map(|p| p.tabs.iter().find(|t| t.public.id == id).map(|t| (p, t)))
    }

    /// Whether this snapshot still grants an open terminal its tab: the tab is
    /// listed (its scope's phone access is on, its row is in the session
    /// file), its session is live, and it is still the session the terminal
    /// attached to.
    pub fn grants(&self, tab_id: &str, tmux_name: &str) -> bool {
        self.tab(tab_id)
            .is_some_and(|(_, tab)| tab.public.available && tab.tmux_name == tmux_name)
    }
}

/// One project scope holding one live agent tab, for tests elsewhere in the
/// sidecar that need a catalog without a state dir or a tmux server.
#[cfg(test)]
pub(super) fn fixture_scope(tab_id: &str, tmux_name: &str, devices: Option<Vec<String>>) -> ResolvedProject {
    let tab = PublicTab {
        id: tab_id.into(),
        label: "Agent".into(),
        kind: "agent".into(),
        agent_label: None,
        agent_status: None,
        agent_model: None,
        agent_plan: false,
        agent_goal: false,
        agent_subagents: 0,
        working_at: None,
        done_at: None,
        schedules: None,
        prompts: Vec::new(),
        available: true,
        viewer_busy: false,
        last_activity: None,
        last_used_at: None,
        color: None,
        sign_in: false,
        cloud: false,
        local_model: false,
        turn_started_at: None,
        worktree: None,
        subagent_worktrees: Vec::new(),
        assistant_launch: None,
        worktree_movable: false,
        location_movable: false,
        no_chat: false,
        on_host: false,
        host_label: None,
        host_down: false,
        member: None,
    };
    ResolvedProject {
        public: PublicProject {
            id: "p".into(),
            label: "P".into(),
            status: "active".into(),
            kind: ScopeKind::Project,
            host: ProjectHost::Local,
            remote_only: false,
            local_models_only: false,
            cut_network: false,
            live_sessions: 1,
            inactive_sessions: 0,
            last_activity: None,
            pending_reviews: None,
            git: None,
            agents: None,
            members: None,
            places: Vec::new(),
            places_hidden: 0,
            tags: Vec::new(),
        },
        raw_id: "raw-p".into(),
        root: PathBuf::from("/"),
        roots: vec![PathBuf::from("/")],
        tabs: vec![ResolvedTab {
            public: tab,
            tmux_name: tmux_name.into(),
            session_id: None,
            schedule_target_id: None,
            saved_id: None,
            cmd: "claude".into(),
            cwd: "/".into(),
            since: None,
            local_model: false,
            place: TabPlace::Here,
            location: "local".into(),
            home: PathBuf::from("/"),
            member: None,
            assistant_device: None,
        }],
        devices,
        host: ProjectHost::Local,
        folder: true,
        create: CreateVerdict::All,
        primary_host: None,
        machines: Vec::new(),
        pinned: false,
        members: Vec::new(),
        places_hidden: 0,
    }
}

/// The launch an assistant-scope tab must carry to be listed, or `None` for a
/// record the scope does not keep: the strict `assistant` block of an offered
/// profile (a bad model fails), a plain agent tab (no local-model launch, sign-in,
/// cloud session or attach) running that profile's binary, a uuid-shaped
/// `sessionId`, and a working folder that is exactly `work/<sessionId>`. The
/// sidecar reads the session file raw, past `terminal_service`'s sanitiser, so
/// the rule is repeated here (`assistant::record_launch` is the same one on a
/// loaded `TabEntry`).
fn assistant_chat(tab: &SavedTab, roots: &[PathBuf]) -> Option<crate::services::assistant::AssistantLaunch> {
    use crate::services::assistant::{validate_launch, AssistantLaunch};
    let launch: AssistantLaunch = serde_json::from_value(tab.assistant.clone()?).ok()?;
    validate_launch(&launch).ok()?;
    let uid = tab.session_id.as_deref().filter(|uid| crate::services::agent_session::is_uuid_shaped(uid))?;
    let plain = tab.kind == "agent"
        && tab.cmd == launch.cli.bin()
        && tab.local_launch.is_none()
        && !tab.sign_in
        && !tab.cloud
        && tab.tmux_attach.is_none();
    let cwd = Path::new(&tab.cwd).canonicalize().ok()?;
    let own_folder = roots.first().is_some_and(|work| cwd.parent() == Some(work.as_path()))
        && cwd.file_name().and_then(|name| name.to_str()) == Some(uid);
    (plain && own_folder).then_some(launch)
}

/// Whether two paths name the same folder: equal as written, or both resolving
/// to one canonical path.
fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || a.canonicalize().ok().zip(b.canonicalize().ok()).is_some_and(|(a, b)| a == b)
}

/// Read one scope's saved tabs and join them to the live tmux rows. `None`
/// when the scope's home directory does not resolve — a scope with no home has
/// nowhere for an inbox and nothing a tab could be checked against. The
/// exceptions are listed with no local tab and `folder: false` (a remote
/// project's host tabs need no folder and are listed all the same): the assistant (until
/// its first chat makes the work folder), and a remote or VM project, whose
/// mirror may not be there yet (or, for a VM, at all) while its Mobile switch
/// must still show on the phone.
fn resolve_scope(
    state_dir: &Path,
    host_key: &[u8],
    listing: &Listing,
    source: ScopeSource,
) -> Option<ResolvedProject> {
    let (live, shells) = (listing.live, listing.shells);
    let assistant = source.kind == ScopeKind::Assistant;
    let listed_without_folder = assistant
        || (source.kind == ScopeKind::Project && matches!(source.host, ProjectHost::Remote | ProjectHost::Vm));
    let mut roots: Vec<PathBuf> = Vec::new();
    for (index, raw) in source.roots.iter().enumerate() {
        match raw.canonicalize() {
            Ok(root) => roots.push(root),
            // The assistant's work folder is made by the first chat's spawn:
            // until then the scope is listed with no tab, so the phone can
            // start that chat (a tab cannot sit below a root that is not
            // there, so none is listed).
            Err(_) if listed_without_folder && index == 0 => {}
            // The home must exist; a member root that does not simply hosts
            // no box tab, exactly as the fence's root list treats it.
            Err(_) if index == 0 => return None,
            Err(_) => {}
        }
    }
    // A box's members whose root is here; one without is no place and is only
    // counted ([`PublicProject::places_hidden`]).
    let mut members: Vec<ResolvedMember> = Vec::new();
    let mut places_hidden = source.members_hidden;
    for member in &source.members {
        match member.root.canonicalize() {
            Ok(root) => members.push(ResolvedMember {
                raw_id: member.raw_id.clone(),
                name: member.name.clone(),
                root,
                id: key_id(host_key, "member", &[&source.raw_id, &member.raw_id]),
                startable: !member.container,
                copy: member.copy,
            }),
            Err(_) => places_hidden += 1,
        }
    }
    places_hidden += members.iter().filter(|member| !member.startable).count();
    let folder = !assistant && !roots.is_empty();
    let root = match roots.first() {
        Some(root) => root.clone(),
        // A root that is not there: the assistant's, or a remote/VM project's
        // mirror. A VM with no mirror has no path at all; the default mirror
        // location stands in, which nothing creates for it and no route
        // reads while `folder` is false.
        None if listed_without_folder => source
            .roots
            .first()
            .cloned()
            .unwrap_or_else(|| crate::services::remote_sync::default_mirror_dir_in(state_dir, &source.raw_id)),
        None => return None,
    };
    // One scope's session file is that scope's problem, not the catalog's.
    // The desktop writes it atomically, so a file that does not parse is real
    // corruption or a shape this build does not read — and it used to fail
    // the whole load, which the cache then answered from its last valid
    // snapshot on every request, forever: one bad file froze every project
    // the phone could see, with nothing anywhere to say why. Such a scope
    // simply has no attachable tabs until the desktop rewrites the file.
    //
    // No root, no local tab: nothing could be checked against one. A remote
    // project's host tabs need none (their sessions run in the host's
    // `remote_path` whatever cwd was saved), so its file is read regardless.
    let session = if roots.is_empty() && source.hosts.is_none() {
        SessionFile { tab_layout: vec![] }
    } else {
        read_session(state_dir, &source.raw_id)
    };
    let machines = source
        .hosts
        .as_ref()
        .filter(|_| listing.host_tabs)
        .map(ProjectHosts::machines)
        .unwrap_or_default();
    // Where an agent tab could run instead: the mirror (none in a remote-only
    // project) and every machine that holds the code.
    let places = usize::from(!source.pinned) + machines.iter().filter(|machine| machine.runnable).count();
    let mut tabs = Vec::new();
    // project-tree-read: ok — this is the state-dir terminal-session snapshot.
    for tab in session.tab_layout {
        // A local-model tab (`local_agent`) comes back like an agent tab: Mistral's
        // and OpenCode's resume their session, the other drivers relaunch the line
        // they were started with — and while the tmux session lives, all reattach.
        let local_agent = tab.kind == "local_agent";
        let agent = tab.kind == "agent" || local_agent;
        // The assistant scope lists chats and nothing else: a tab with no
        // valid launch block (a hand-edited or older record) is not one, and
        // a chat's folder is its own `work/<uid>`.
        let chat = if assistant {
            match assistant_chat(&tab, &roots) {
                Some(chat) => Some(chat),
                None => continue,
            }
        } else {
            None
        };
        let eligible_kind = match crate::services::terminal_service::record_runtime(tab.local_runtime.as_ref(), tab.local_launch.as_ref()) {
            Ok(None) => {
                (shells && tab.kind == "shell")
                    || (agent && (resumable(&tab) || tab.sign_in || tab.cloud))
                    || (local_agent
                        && tab
                            .local_launch
                            .as_ref()
                            .is_some_and(|launch| crate::services::terminal_service::local_launch_ok(launch, &tab.cmd, &|_| false)))
            }
            Ok(Some(runtime)) => runtime_tab_eligible(&tab, runtime, &|id| crate::services::local_runtime::saved_in(state_dir, id)),
            Err(()) => false,
        };
        // A remote project's tab is saved with the project's state-dir
        // `directory` as its cwd, though the agent runs in the mirror (the
        // window swaps it in at spawn): read it as the mirror, so it is below
        // the root and its transcript is looked up where the agent ran.
        //
        // A host tab is placed by its record alone ([`host_of_tab`]); its saved
        // cwd says nothing about where it runs and is never read.
        let on_host = host_of_tab(&source, &tab, shells, listing.host_tabs).cloned();
        let cwd = match &source.cwd_alias {
            _ if on_host.is_some() => String::new(),
            Some(alias) if same_dir(Path::new(&tab.cwd), alias) => root.to_string_lossy().into_owned(),
            _ => tab.cwd.clone(),
        };
        if on_host.is_none()
            && (!eligible_kind
                || tab.ephemeral
                || tab.tmux_attach.is_some()
                || !tab_on_this_machine(&source, &tab)
                || !canonical_below_any(Path::new(&cwd), &roots))
        {
            continue;
        }
        let Some(tmux) = tab.tmux_session.as_deref() else {
            continue;
        };
        // Local-model tabs are minted with the `agent` token, like every agent
        // (`newTmuxSessionName`), and the phone knows them as agent tabs.
        let kind = if agent { "agent" } else { tab.kind.as_str() };
        if !expected_tmux(&source.raw_id, kind, tmux) {
            continue;
        }
        let live_row = live
            .get(tmux)
            .filter(|row| on_host.is_none() && canonical_below_any(&row.cwd, &roots));
        // A host tab is available while the last round found its host's
        // master, and — where that host's tmux was asked — its session.
        let host_reach = on_host.as_ref().and_then(|spec| listing.hosts.reach(spec));
        let available = match &on_host {
            Some(_) => host_reach.is_some_and(|reach| reach.has_session(tmux)),
            None => live_row.is_some(),
        };
        // The root the tab sits in, and in a box the member that owns it.
        let (home, member) = if on_host.is_some() {
            (root.clone(), None)
        } else {
            tab_home(&root, &members, Path::new(&cwd))
        };
        let public = PublicTab {
            id: key_id(host_key, "tab", &[&source.raw_id, tmux]),
            label: public_label_of(&tab),
            kind: kind.to_string(),
            agent_label: agent.then(|| agent_label_of(&tab)),
            agent_status: None,
            agent_model: None,
            agent_plan: false,
            agent_goal: false,
            agent_subagents: 0,
            working_at: None,
            done_at: None,
            turn_started_at: None,
            schedules: None,
            prompts: Vec::new(),
            available,
            viewer_busy: false,
            last_activity: live_row.map(|r| r.activity),
            last_used_at: if agent { saved_last_used_at(&tab) } else { None },
            color: tab
                .color
                .as_deref()
                .filter(|id| TAB_COLORS.contains(id))
                .map(str::to_string),
            sign_in: agent && tab.sign_in,
            cloud: agent && tab.cloud,
            local_model: local_agent || chat.as_ref().is_some_and(|launch| launch.cli.is_local()),
            worktree: None,
            subagent_worktrees: Vec::new(),
            assistant_launch: chat
                .as_ref()
                .map(|launch| super::assistant::launch_handle(host_key, launch.cli, launch.model.as_deref())),
            worktree_movable: tab.kind == "agent"
                && chat.is_none()
                && resumable(&tab)
                && source.kind == ScopeKind::Project
                && matches!(source.host, ProjectHost::Local | ProjectHost::Container),
            // The window's `isLocatableKind` + `carriesAcrossHosts` scope: a
            // plain agent (not a sign-in, cloud or local-model tab).
            location_movable: tab.kind == "agent"
                && chat.is_none()
                && resumable(&tab)
                && !tab.sign_in
                && !tab.cloud
                && tab.host_model.is_none()
                && source.kind == ScopeKind::Project
                && source.host == ProjectHost::Remote
                && places >= 2,
            no_chat: agent
                && chat.is_none()
                && !tab.sign_in
                && !tab.cloud
                && !crate::services::agent_transcript::chat_offered(transcript_cmd_of(&tab)),
            on_host: on_host.is_some(),
            host_label: on_host.as_ref().map(machine_label),
            host_down: on_host.is_some() && host_reach.is_none(),
            member: member.map(|index| members[index].name.clone()),
        };
        let location = if on_host.is_some() { host_location_word(saved_host_location(&source, &tab)) } else { "local".to_string() };
        tabs.push(ResolvedTab {
            public,
            tmux_name: tmux.to_string(),
            session_id: tab.session_id.clone(),
            schedule_target_id: tab.schedule_target_id.clone(),
            saved_id: tab.id.clone(),
            cmd: transcript_cmd_of(&tab).to_string(),
            cwd,
            since: fresh_since(&tab),
            local_model: local_agent || chat.as_ref().is_some_and(|launch| launch.cli.is_local()),
            place: match on_host {
                Some(spec) => TabPlace::Host { spec: Box::new(spec), control_path: host_reach.map(|reach| reach.control_path.clone()) },
                None => TabPlace::Here,
            },
            location,
            home,
            member,
            assistant_device: if assistant { chat_device(&tab) } else { None },
        });
    }
    let last_activity = tabs.iter().filter_map(|t| t.public.last_activity).max();
    let public = PublicProject {
        id: key_id(host_key, "project", &[&source.raw_id]),
        label: source.label.chars().take(120).collect(),
        status: source.status,
        kind: source.kind,
        host: source.host,
        remote_only: source.pinned && source.host == ProjectHost::Remote,
        local_models_only: source.privacy.local_models_only,
        cut_network: source.privacy.local_models_only && source.privacy.cut_network,
        live_sessions: tabs.iter().filter(|t| t.public.available).count(),
        inactive_sessions: tabs.iter().filter(|t| !t.public.available).count(),
        last_activity,
        pending_reviews: (source.kind == ScopeKind::Root)
            .then(|| crate::services::root_mcp_review::pending_count(state_dir)),
        git: None,
        agents: None,
        members: (source.kind == ScopeKind::Box)
            .then(|| source.member_ids.iter().map(|id| key_id(host_key, "project", &[id])).collect()),
        places: members
            .iter()
            .filter(|member| member.startable)
            .map(|member| PublicPlace { id: member.id.clone(), name: member.name.clone(), copy: member.copy })
            .collect(),
        places_hidden,
        tags: source.tags,
    };
    Some(ResolvedProject {
        public,
        raw_id: source.raw_id,
        root,
        roots,
        tabs,
        devices: source.devices,
        host: source.host,
        folder,
        create: create_verdict(source.host, folder, source.pinned, machines.iter().any(|machine| machine.runnable)),
        machines,
        primary_host: source.hosts.and_then(|hosts| hosts.primary),
        pinned: source.pinned,
        members,
        places_hidden,
    })
}

/// The root a tab's cwd sits in, and the member that owns it. `root` is the
/// scope's home (a box's folder); `members` are a box's (none elsewhere). The
/// cwd is canonicalized first, as every tab here was checked; the **deepest**
/// root that holds it wins and the home wins a tie, as the window's
/// `memberOfCwd` does. A cwd that no longer resolves belongs to the home.
fn tab_home(root: &Path, members: &[ResolvedMember], cwd: &Path) -> (PathBuf, Option<usize>) {
    let Ok(cwd) = cwd.canonicalize() else {
        return (root.to_path_buf(), None);
    };
    let depth = |path: &Path| path.components().count();
    let mut best: Option<(PathBuf, Option<usize>, usize)> = cwd.starts_with(root).then(|| (root.to_path_buf(), None, depth(root)));
    for (index, member) in members.iter().enumerate() {
        if cwd.starts_with(&member.root) && best.as_ref().is_none_or(|(_, _, deepest)| depth(&member.root) > *deepest) {
            best = Some((member.root.clone(), Some(index), depth(&member.root)));
        }
    }
    best.map_or_else(|| (root.to_path_buf(), None), |(home, member, _)| (home, member))
}

#[cfg(test)]
mod tests;
