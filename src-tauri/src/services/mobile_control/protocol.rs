use crate::schema::{
    agent_prompts::ProjectAgentPrompt, AgentScheduleLastRun, AgentScheduleRule,
    ScheduledAgentPrompt,
};
use serde::{Deserialize, Serialize};

/// The cap on one control frame: every request on both local planes, every
/// admin answer, and anything read from a peer that has not yet been answered.
pub const MAX_CONTROL_MESSAGE: usize = 64 * 1024;
/// The cap on one desktop → sidecar *answer*, the only direction that carries
/// content rather than an instruction. At 64 KiB an ordinary answer did not
/// fit — a default 120-entry transcript, a board with long notes, a busy
/// calendar month — and the dropped frame read as a closed desktop. 16 MiB
/// holds the largest transcript the desktop will build (`MAX_LIMIT` 1000
/// entries of up to 12,000 characters, about 12 MB as ASCII) with room for the
/// JSON around it. The sidecar reads this much only from the desktop's own
/// same-user socket, on a connection it opened itself.
pub const MAX_DESKTOP_RESPONSE: usize = 16 * 1024 * 1024;
pub const MIN_COLS: u16 = 20;
pub const MAX_COLS: u16 = 400;
pub const MIN_ROWS: u16 = 5;
pub const MAX_ROWS: u16 = 200;
pub const MAX_INPUT_FRAME: usize = 64 * 1024;
pub const MAX_OUTPUT_QUEUE: usize = 1024 * 1024;
pub const TERMINAL_PROTOCOL: &str = crate::brand::TERMINAL_PROTOCOL;
/// The catalog truncates a tab label to this many characters when it
/// publishes one, so a rename that came back longer would silently disagree
/// with the row the phone is looking at. Rejected at the edge instead.
pub const MAX_TAB_LABEL: usize = 120;

/// The closed palette a tab colour comes from (#264), mirroring
/// `src/lib/theme/tabColors.ts` and `mobile-web/src/tabColors.ts` — both surfaces
/// resolve these ids to the same hex, and the sidecar validates against the
/// list rather than accepting a colour.
///
/// A named id, not a CSS value, is the whole point of the boundary here: what
/// crosses is one of nine words, so nothing a phone sends can reach a style
/// attribute as anything but a hue this build already knows.
pub const TAB_COLORS: [&str; 8] = [
    "blue", "orange", "green", "purple", "yellow", "red", "teal", "indigo",
];

/// A colour a phone named that is not in [`TAB_COLORS`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnknownTabColor;

/// Which side of the anchor tab a reordered tab lands on. A side rather than
/// an index: the phone lists a scope's tabs in whatever order it is sorting by
/// and never sees the layout groups underneath, so "before that one" is the
/// only instruction it can give that means the same thing on both screens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TabPlace {
    Before,
    After,
}

/// A phone-supplied tab colour, resolved to what may be stored: `Ok(Some(id))`
/// for a palette colour, `Ok(None)` for "clear it" (a `null` or empty body
/// field), and an error for anything else. Unknown ids are refused rather than
/// silently cleared: a phone asking for a colour this build does not have is a
/// version seam worth reporting, not a request to remove one.
pub fn clean_tab_color(raw: Option<&str>) -> Result<Option<String>, UnknownTabColor> {
    match raw.map(str::trim) {
        None | Some("") => Ok(None),
        Some(id) if TAB_COLORS.contains(&id) => Ok(Some(id.to_string())),
        Some(_) => Err(UnknownTabColor),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum CreateTabKind {
    Shell,
    Agent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTabRequest {
    pub project_id: String,
    pub kind: CreateTabKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    /// An agent started in a linked worktree: the opaque id a
    /// [`DesktopResponse::LaunchOptions`] listed. The path never crosses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    /// A cloud session instead of a local agent: `"new"` or `"open"`
    /// (`src/lib/agents/cloudSessions.ts`). Never together with `worktree`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud: Option<String>,
    /// The task a `"new"` cloud session starts on, for CLIs that take it on
    /// their command line. Bounded by [`MAX_CLOUD_TASK`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    /// A sign-in tab instead of a session: the CLI's own login command, in
    /// the flow a phone can finish (`src/lib/agents/signInLaunch.ts`).
    /// `"default"`, or `"alternate"` for the CLI's other way in (Claude's
    /// Console account, Codex's browser redirect). Never with a worktree,
    /// cloud or task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sign_in: Option<String>,
    /// The agent tab whose CLI a sign-in is for, by tmux name, in place of
    /// `agent_id`. Set by the sidecar alone (`POST /api/v1/tabs/{id}/sign-in`);
    /// the phone's create route refuses a body carrying it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub like_tab: Option<String>,
    /// A vendor cloud session to pull into a fresh linked worktree (Claude's
    /// `--teleport <session>`), by the id the cloud tab named in `like_tab`
    /// printed. A worktree, because teleport checks out the session's branch:
    /// in the project folder that would move every other tab there onto it.
    /// Set by the sidecar alone (`POST /api/v1/tabs/{id}/teleport`), with
    /// `like_tab` and nothing else; [`is_cloud_session_id`] bounds it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub teleport: Option<String>,
    /// A local-model agent (#31bl): the opaque id [`MobileLocalLaunch`]
    /// listed, in place of `agent_id`. Alone — no mode, worktree, cloud or
    /// sign-in rides with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local: Option<String>,
    /// With `local`: the saved local runtime besides Ollama the agent drives
    /// (`rt-…`, the id `launch-options` listed under `local_runtimes`).
    /// Absent is Ollama. Only the id: the address is rebuilt from the
    /// desktop's settings, and an id that is not saved is refused there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_runtime: Option<String>,
    /// A chat of the assistant scope (`docs/done/assistant_plan.md`, decision 12):
    /// the opaque launch id `launch-options` listed, which stands for a CLI
    /// and, for a local one, a model. The scope takes this and nothing else —
    /// no agent, mode, worktree, cloud, sign-in or local-model field rides
    /// with it — and no other scope takes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant: Option<String>,
    /// The phone a chat of the assistant scope is made for, by its paired
    /// device id: Tabby is one chat per device, and the chat is listed to
    /// that phone alone (`discovery::Catalog::for_device`). Set by the
    /// sidecar alone, with `assistant`, from the authenticated phone; the
    /// phone's create route refuses a body carrying it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant_device: Option<String>,
    /// The agent starts on the provider API key the desktop keeps
    /// (`agent_api_keys`, the desktop "+"'s "<agent> (API)" row): a flag
    /// only — no key or provider crosses. With `agent_id`, and a worktree at
    /// most; never with a mode, cloud, sign-in, local model or chat.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub api_key: bool,
    /// A remote project's agent started on one of its hosts rather than in
    /// the local mirror. From the phone: the opaque machine id
    /// `launch-options` listed under `hosts`. The sidecar resolves it and
    /// forwards the window's own location word (`"remote"` for the primary,
    /// `"host:<id>"` for a worker) — no host name or path crosses. With
    /// `agent_id` and a mode at most; never with a worktree, cloud session,
    /// sign-in, local model, chat or API key, which all run on this machine.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// A box tab started in one of the box's members instead of the box
    /// folder. From the phone: the opaque place id the box's detail listed
    /// under `places` (scope-bound, minted by the sidecar). The sidecar looks
    /// it up for this scope and this phone and **rewrites it to the member's
    /// raw project id** before the window sees it, which resolves the folder
    /// from its live stores (`boxMembersOfScope`) and answers `place_not_found`
    /// for one it does not hold. Only on a box scope, and only with a shell or a
    /// plain agent (`local` and `api_key` included).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    pub idempotency_key: String,
}

/// Longest cloud-session task a phone may send (characters) — the desktop's
/// `MAX_CLOUD_TASK` in `src/lib/agents/cloudSessions.ts`.
pub const MAX_CLOUD_TASK: usize = 4000;

/// Whether `id` may stand on a command line as a cloud session id
/// (`session_011SU65r…`): letters, digits, `_` and `-`, never a leading `-`
/// that would read as a flag. The desktop's `cleanCloudSession` is the same
/// rule.
pub fn is_cloud_session_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

impl CreateTabRequest {
    /// The shape rules the sidecar can check without the desktop: worktree
    /// and cloud are agent-only and exclusive, the action is a known one, and
    /// a task is plain text of bounded length that only a cloud launch carries.
    /// Whether the agent *has* that launch, and whether the worktree id is
    /// one the desktop listed, stays the desktop's to answer.
    pub fn launch_shape_ok(&self) -> bool {
        let agent = matches!(self.kind, CreateTabKind::Agent);
        if (self.worktree.is_some() || self.cloud.is_some()) && !agent {
            return false;
        }
        if self.worktree.is_some() && self.cloud.is_some() {
            return false;
        }
        if let Some(way) = &self.sign_in {
            if !agent
                || (way != "default" && way != "alternate")
                || self.worktree.is_some()
                || self.cloud.is_some()
                || self.task.is_some()
            {
                return false;
            }
        }
        if self.assistant_device.is_some() && self.assistant.is_none() {
            return false;
        }
        if self.like_tab.is_some() && ((self.sign_in.is_none() && self.teleport.is_none()) || self.agent_id.is_some()) {
            return false;
        }
        if let Some(session) = &self.teleport {
            if !agent
                || !is_cloud_session_id(session)
                || self.like_tab.is_none()
                || self.mode.is_some()
                || self.worktree.is_some()
                || self.cloud.is_some()
                || self.task.is_some()
                || self.sign_in.is_some()
                || self.local.is_some()
                || self.assistant.is_some()
                || self.api_key
            {
                return false;
            }
        }
        if self.api_key
            && (!agent
                || self.agent_id.is_none()
                || self.mode.is_some()
                || self.cloud.is_some()
                || self.task.is_some()
                || self.sign_in.is_some()
                || self.like_tab.is_some()
                || self.local.is_some()
                || self.assistant.is_some())
        {
            return false;
        }
        if let Some(id) = &self.local {
            if !agent
                || id.is_empty()
                || id.len() > 128
                || self.agent_id.is_some()
                || self.mode.is_some()
                || self.worktree.is_some()
                || self.cloud.is_some()
                || self.task.is_some()
                || self.sign_in.is_some()
                || self.like_tab.is_some()
                || self.assistant.is_some()
            {
                return false;
            }
        }
        if let Some(runtime) = &self.local_runtime {
            if self.local.is_none() || !crate::services::local_runtime::id_ok(runtime) {
                return false;
            }
        }
        if let Some(id) = &self.assistant {
            if !agent
                || id.is_empty()
                || id.len() > 128
                || self.agent_id.is_some()
                || self.mode.is_some()
                || self.worktree.is_some()
                || self.cloud.is_some()
                || self.task.is_some()
                || self.sign_in.is_some()
                || self.like_tab.is_some()
                || self.local.is_some()
            {
                return false;
            }
        }
        if let Some(id) = &self.host {
            if !agent
                || id.is_empty()
                || id.len() > 128
                || self.agent_id.is_none()
                || self.worktree.is_some()
                || self.cloud.is_some()
                || self.task.is_some()
                || self.sign_in.is_some()
                || self.like_tab.is_some()
                || self.teleport.is_some()
                || self.local.is_some()
                || self.assistant.is_some()
                || self.api_key
            {
                return false;
            }
        }
        if let Some(id) = &self.place {
            if id.is_empty()
                || id.len() > 128
                || self.worktree.is_some()
                || self.cloud.is_some()
                || self.task.is_some()
                || self.sign_in.is_some()
                || self.like_tab.is_some()
                || self.teleport.is_some()
                || self.host.is_some()
                || self.assistant.is_some()
            {
                return false;
            }
        }
        if let Some(id) = &self.worktree {
            if id.is_empty() || id.len() > 128 {
                return false;
            }
        }
        if let Some(action) = &self.cloud {
            if action != "new" && action != "open" {
                return false;
            }
        }
        if let Some(task) = &self.task {
            // A leading `-` would reach the CLI as a flag (`--cloud -x`), not a task.
            if self.cloud.is_none()
                || task.trim().is_empty()
                || task.trim_start().starts_with('-')
                || task.chars().count() > MAX_CLOUD_TASK
                || task
                    .chars()
                    .any(|c| (c.is_control() && c != '\n' && c != '\t') || c == '\u{7f}')
            {
                return false;
            }
        }
        true
    }
}

/// One place an agent can start on the phone's ＋: a linked worktree, named
/// by its directory and branch. `id` is opaque; the path stays on the desktop.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileWorktree {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default)]
    pub main: bool,
}

/// One earlier conversation of an agent tab's folder, for the phone's resume
/// sheet (`agent_chats::StoredChat`). `id` is opaque (`mobile_opaque_id`,
/// domain `chat`, over the tab's launch id and the CLI's own id): the session
/// id stays on the desktop.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileChat {
    pub id: String,
    /// Its first prompt, one row.
    pub title: String,
    /// Its last prompt, when that is another one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last: Option<String>,
    /// When its first prompt went (ISO), when recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started: Option<String>,
    /// When it was last written (epoch ms).
    #[serde(default)]
    pub updated: u64,
    /// The conversation the tab is in now.
    #[serde(default)]
    pub current: bool,
}

/// One cloud launch an agent offers on the phone's ＋ (`agent_id` is the
/// catalog's opaque agent id). `task` → the phone asks for the task first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileCloudLaunch {
    pub agent_id: String,
    pub action: String,
    #[serde(default)]
    pub task: bool,
}

/// The ＋ sheet's local-model group (#31bl): the model the desktop's "+"
/// drives and the agents it offers for it, under opaque ids. `ready` is false
/// until the model sits on the GPU; a start then loads it first. `caution`
/// marks an agent built for frontier models (`LocalDriverInfo::heavy_harness`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileLocalLaunch {
    pub model: String,
    #[serde(default)]
    pub ready: bool,
    #[serde(default)]
    pub agents: Vec<MobileLocalAgent>,
}

/// Everything a phone may ask of the desktop's Ollama
/// (`docs/done/mobile_local_model_control_plan.md`): load an installed model,
/// unload one, start the server. There is deliberately no pull, delete, copy
/// or update variant — downloading and deleting stay desktop-only, so such a
/// request cannot even be deserialized on either side of the bridge. Strict
/// like every input type; serde ignores extra fields on the unit `Start`,
/// which `local_models::parse_action` refuses itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum LocalModelAction {
    Load { model: String },
    Unload { model: String },
    Start,
    /// Load or unload a model of a saved runtime besides Ollama (`rt-…`).
    /// Still no pull, delete, start or stop: those stay on the desktop.
    RuntimeLoad { runtime: String, model: String },
    RuntimeUnload { runtime: String, model: String },
}

/// One installed Ollama model as the desktop window reports it (a
/// `DesktopResponse::LocalModels` row). `state` is `idle`, `loading`,
/// `loaded` or `failed`; the four residency fields are meaningful only while
/// `loaded`. The sidecar re-checks all of it (`local_models::sanitize`) before
/// a row reaches the phone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileLocalModel {
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub parameter_size: Option<String>,
    #[serde(default)]
    pub quantization: Option<String>,
    #[serde(default)]
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loaded_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vram: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub for_tabs: bool,
    #[serde(default)]
    pub remote: bool,
}

/// One saved local runtime besides Ollama, as the window reports it
/// (`DesktopResponse::LocalModels.runtimes`): its `rt-…` id and name, its kind
/// and state as codes, and its models. Never an address, a port, a path or a
/// backend's text. `state` is `running`, `down`, `refused` or `unavailable`;
/// `load_why` is the code of why Load/Unload is not offered (only while
/// `can_load` is false). The sidecar re-checks all of it
/// (`local_models::sanitize`) before a row reaches the phone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileLocalRuntime {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub can_load: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_why: Option<String>,
    #[serde(default)]
    pub models: Vec<MobileRuntimeModel>,
}

/// One model of a runtime. `state` is `unknown` (the runtime does not report
/// what is in memory), `idle`, `loading`, `loaded` or `failed`; an absent size
/// or window is unknown, never zero.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileRuntimeModel {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
    #[serde(default)]
    pub state: String,
}

/// A saved runtime's group in the phone's ＋ sheet (`DesktopResponse::
/// LaunchOptions.local_runtimes`): the model its agents would drive and the
/// agents, each under an opaque id (`CreateTabRequest.local` with
/// `local_runtime` naming this group's `id`). `blocked` is `locked` in a
/// Local models only project, which takes no other runtime.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileRuntimeLaunch {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
    #[serde(default)]
    pub model: String,
    /// Whether the model is in memory now; `false` means a start loads it first.
    #[serde(default = "default_true")]
    pub ready: bool,
    #[serde(default)]
    pub agents: Vec<MobileRuntimeAgent>,
}

fn default_true() -> bool {
    true
}

/// One agent of a runtime group. `why` is the code of why it cannot start
/// here (the row is then shown disabled); absent means it can.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileRuntimeAgent {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub caution: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
}

/// What a phone may do to the desktop's OpenVPN tunnel (`mobile_control::vpn`).
/// No disconnect, import or removal: those stay desktop-only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MobileVpnAction {
    Connect,
    Restart,
}

/// One stored OpenVPN config, between the window and the sidecar. `path` never
/// crosses to the phone (`vpn::sanitize` swaps it for an opaque id); `state`
/// is `off`, `connecting`, `connected` or `reconnecting`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileVpnConfig {
    pub path: String,
    pub name: String,
    pub state: String,
    /// A restart can be asked for: up, connected and reachable.
    #[serde(default)]
    pub can_restart: bool,
    /// Why the tunnel ended on its own, as one of the desktop's reason words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileLocalAgent {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub caution: bool,
}

/// One agent the phone's ＋ can sign in to (`agent_id` is the catalog's
/// opaque agent id). `signed_in` is `None` where Tabtivity cannot tell (a CLI
/// whose login it does not keep); `account` is the account the shared login
/// names, when it names one; `alternate` names the CLI's other way in
/// (`"console"`, `"browser"`) when it has one. `api_key` says the CLI starts
/// on a provider API key the desktop keeps (`agent_api_keys`) — a flag only:
/// no key and no provider name ever crosses. `api_budget_reached` says that
/// key's monthly budget is spent (or unset), so a new tab would be refused —
/// a flag only, no amount.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileSignInOption {
    pub agent_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signed_in: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alternate: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_budget_reached: Option<bool>,
}

/// One agent the phone's ＋ can start on a provider API key the desktop keeps
/// (`agent_api_keys::keyable_clis`), switched on in Manage CLIs or not — the
/// desktop "+"'s "<agent> (API)" row. `budget_reached` says that key's monthly
/// budget is spent (or unset), so a new tab would be refused. Flags only: no
/// key, provider or amount crosses.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileApiKeyLaunch {
    pub agent_id: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub budget_reached: bool,
}

/// Phone-editable schedule fields. Receipts and prefix commands are desktop-owned
/// and therefore are not accepted in a mutation body. The desktop bridge keeps
/// existing prefix commands when applying a phone update.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MobileScheduleInput {
    pub enabled: bool,
    pub message: String,
    pub rule: AgentScheduleRule,
}

/// Only the schedule fields the phone uses. The stored row's prefix commands
/// and agent session attribution stay in the desktop-control protocol.
#[derive(Debug, Clone, Serialize)]
pub struct MobileSchedule {
    pub id: String,
    pub enabled: bool,
    pub message: String,
    pub rule: AgentScheduleRule,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last: Option<AgentScheduleLastRun>,
}

impl From<ScheduledAgentPrompt> for MobileSchedule {
    fn from(schedule: ScheduledAgentPrompt) -> Self {
        Self {
            id: schedule.id,
            enabled: schedule.enabled,
            message: schedule.message,
            rule: schedule.rule,
            // A newer build's unknown receipt fields are the file's, not the
            // phone's: only the fields this build knows cross.
            last: schedule.last.map(|last| AgentScheduleLastRun { extra: Default::default(), ..last }),
        }
    }
}

/// A collected prompt's public fields. Its target is a desktop schedule
/// handle, never an id the browser API needs or accepts.
#[derive(Debug, Clone, Serialize)]
pub struct MobileCollectedPrompt {
    pub id: String,
    pub message: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

impl From<ProjectAgentPrompt> for MobileCollectedPrompt {
    fn from(prompt: ProjectAgentPrompt) -> Self {
        Self {
            id: prompt.id,
            message: prompt.message,
            created_at: prompt.created_at,
            updated_at: prompt.updated_at,
            tags: prompt.tags,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum ScheduleMutation {
    Create {
        schedule: MobileScheduleInput,
    },
    Update {
        schedule_id: String,
        schedule: MobileScheduleInput,
    },
    Delete {
        schedule_id: String,
    },
}

/// Phone-editable fields of a project-collected prompt. Ids and timestamps are
/// desktop-owned.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MobilePromptInput {
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum PromptMutation {
    Create {
        prompt: MobilePromptInput,
    },
    Update {
        prompt_id: String,
        prompt: MobilePromptInput,
    },
    Delete {
        prompt_id: String,
    },
    /// Aim a collected prompt at one agent tab now. The desktop turns it into a
    /// one-time schedule at its *own* current minute, so the phone never has to
    /// reason about the desktop's clock, and delivery keeps the scheduler's
    /// idle gate, claim and receipt.
    Send {
        prompt_id: String,
        tmux_session: String,
    },
}

/// The deliberately small task surface exposed to a paired Mobile device.
/// Calendar/task ids remain host-generated opaque values; the phone never sees
/// ids from `calendar.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoCard {
    pub id: String,
    pub title: String,
    pub column: String,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    pub priority: u8,
    pub percent: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rank: Option<f64>,
    pub calendar_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub subtasks: Vec<TodoSubtask>,
}

/// A checklist row deliberately carries only the editable fields. Its id is
/// opaque exactly like the containing card's; the desktop resolves it against
/// the current task before writing calendar.json.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoSubtask {
    pub id: String,
    pub title: String,
    pub done: bool,
}

/// The editable half of a card. This is separate from [`TodoCard`] so derived
/// fields such as `done` cannot be forged by a phone request.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TodoTaskInput {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    pub priority: u8,
    pub percent: u8,
    pub column: String,
    pub calendar_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub subtasks: Vec<TodoSubtask>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoCalendar {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoProject {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoColumn {
    pub id: String,
    pub name: String,
    pub position: i64,
    pub done: bool,
    /// An archive column (`schema::calendar::TaskColumn::archived`): a resting
    /// place a card is filed into and left in. The phone's board carries its own
    /// "hide archived" switch, so it needs the flag rather than the column's
    /// *name* — the label is renameable and a rename must not change what a
    /// filter hides. `default` because the desktop bridge is the writer here and
    /// a desktop older than this field simply never sends it; the struct denies
    /// unknown fields, so a newer desktop's snapshot would be rejected wholesale
    /// without it.
    #[serde(default)]
    pub archived: bool,
    /// The intake column (`schema::calendar::TaskColumn::intake`): where a card
    /// with no home lands. The phone needs it for the same two things the desktop
    /// does — the column a new card is composed into, and where un-ticking a done
    /// card sends it — and it cannot be inferred from this list, because the board
    /// leads with the date columns and the intake one sits behind Doing. `default`
    /// for the reason `archived` documents above.
    #[serde(default)]
    pub intake: bool,
    /// The two columns a card's *deadline* decides
    /// (`schema::calendar::TaskColumn::{overdue,due_today}`). The phone needs
    /// them for the reason the desktop board does: between these two and the
    /// intake column a card's place is what its `due` says, so a move into one
    /// of them is refused rather than written and undone by the next snapshot.
    /// Without the flags the phone can only offer the move and then report the
    /// refusal as an error. `default` for the reason `archived` documents above.
    #[serde(default)]
    pub overdue: bool,
    #[serde(default)]
    pub due_today: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoBoardSnapshot {
    pub columns: Vec<TodoColumn>,
    pub tasks: Vec<TodoCard>,
    #[serde(default)]
    pub calendars: Vec<TodoCalendar>,
    #[serde(default)]
    pub projects: Vec<TodoProject>,
}

/// One alert row for Mobile: the same bounded timeline of urgent mail, upcoming
/// events and due tasks the desktop renders. Source ids stay desktop-side — the
/// only handles here are opaque and derived, and the one write they enable is
/// the strip's own ✓ (`AlertResolve`), which resolves a row and can delete
/// nothing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAlertItem {
    pub kind: String,
    pub severity: String,
    pub title: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    pub all_day: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minutes_away: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days_away: Option<i64>,
    /// A card row's **opaque** task id — the same derived value the to-do board
    /// snapshot already hands this device, never `calendar.json`'s own id. It is
    /// here so a tapped card alert can open that card instead of dropping the
    /// reader at a board of forty, which is exactly the search the alert existed
    /// to save. Absent for every other kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// The row's **opaque** handle, minted by the desktop for this snapshot and
    /// resolvable only by it. It is what a phone hands back to press the strip's
    /// ✓ (`AlertResolve`) and it is not a widening of the boundary: it names a
    /// *row of this feed*, never the mail, event or card behind it, and the
    /// desktop resolves it by re-deriving the same handles over its own live
    /// feed — the pattern the mail routes already use with their page offset.
    /// Absent for a row the desktop could not mint one for, and such a row
    /// simply has no ✓ on the phone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alert_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAlertsSnapshot {
    /// Mirrors the desktop Alerts switch. A disabled desktop feed is distinct
    /// from an enabled feed that simply has no current rows.
    pub enabled: bool,
    pub items: Vec<MobileAlertItem>,
}

/// One already-expanded calendar occurrence.  IDs are opaque, scoped to the
/// paired-device protocol, and are resolved only by the running desktop.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileCalendarEvent {
    pub id: String,
    pub calendar_id: String,
    pub occurrence_start: String,
    pub start: String,
    pub end: String,
    pub all_day: bool,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conference: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    pub recurring: bool,
}

/// A calendar row with an opaque id.  Sync/account metadata remains in the
/// desktop process; the mobile client can manage the same ordinary calendar
/// properties as the desktop sidebar.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileCalendarInfo {
    pub id: String,
    pub name: String,
    pub color: String,
    pub visible: bool,
    pub readonly: bool,
    /// A subscribed (ICS feed) calendar. Only the fact crosses: the feed URL
    /// routinely embeds a private token, and the phone only ever asked whether
    /// there was one.
    #[serde(default)]
    pub subscribed: bool,
    pub caldav: bool,
}

/// The editable event fields. Identity and CalDAV bookkeeping never cross the
/// mobile boundary; the desktop preserves them while applying an edit.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MobileCalendarEventInput {
    pub calendar_id: String,
    pub start: String,
    pub end: String,
    pub all_day: bool,
    pub title: String,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub conference: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum CalendarAction {
    CreateEvent {
        event: MobileCalendarEventInput,
    },
    UpdateEvent {
        event_id: String,
        event: MobileCalendarEventInput,
    },
    DeleteEvent {
        event_id: String,
    },
    CreateCalendar {
        name: String,
        color: String,
    },
    UpdateCalendar {
        calendar_id: String,
        name: String,
        color: String,
        visible: bool,
    },
    DeleteCalendar {
        calendar_id: String,
    },
}

/// A bounded month snapshot. `truncated` is explicit so a very busy month never
/// silently looks complete after the desktop-control message cap.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileCalendarSnapshot {
    /// `YYYY-MM`, echoed from the validated request.
    pub month: String,
    /// 0 = Sunday, 1 = Monday; mirrors the user's desktop calendar preference.
    pub week_start: u8,
    pub calendars: Vec<MobileCalendarInfo>,
    pub events: Vec<MobileCalendarEvent>,
    pub truncated: bool,
}

/// A deliberately narrower mail contract than the desktop client uses. Mobile
/// may browse the local index and read one message, but it receives no server
/// paths, link targets, attachment bytes, or mutation controls.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileMailFolder {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub unread: u32,
    pub total: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileMailAccount {
    pub id: String,
    pub label: String,
    pub address: String,
    pub folders: Vec<MobileMailFolder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileMailSender {
    pub name: Option<String>,
    pub address: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileMailHeader {
    pub id: String,
    pub subject: String,
    pub sender: MobileMailSender,
    pub date: String,
    pub seen: bool,
    /// The IMAP `\\Flagged` star and `\\Answered` mark. Defaulted so a desktop
    /// that predates them still answers a folder request.
    #[serde(default)]
    pub flagged: bool,
    #[serde(default)]
    pub answered: bool,
    pub has_attachments: bool,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileMailAttachment {
    pub filename: String,
    pub mime: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "view", rename_all = "snake_case")]
pub enum MobileMailView {
    Overview {
        accounts: Vec<MobileMailAccount>,
        /// Whether the desktop currently accepts [`DesktopRequest::MailMark`]
        /// and [`DesktopRequest::MailReply`] from a phone. Both are desktop
        /// settings the sidecar cannot read; it only relays the answer so the
        /// phone can hide the controls instead of discovering a refusal.
        #[serde(default)]
        actions: bool,
        #[serde(default)]
        reply: bool,
    },
    Folder {
        folder: MobileMailFolder,
        messages: Vec<MobileMailHeader>,
        total: u32,
        offset: u32,
        /// The folder is still being fetched from the server for this
        /// request; the phone asks again. Defaulted so an older desktop still
        /// answers.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        syncing: bool,
    },
    Message {
        message: MobileMailHeader,
        body: String,
        truncated: bool,
        attachments: Vec<MobileMailAttachment>,
    },
}

/// The only flag writes a phone may ask for. Delete and move are deliberately
/// absent: destructive from a pocketable device, and the desktop has undo
/// surfaces the phone lacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MailMarkAction {
    Seen,
    Unseen,
    Flag,
    Unflag,
}

/// Longest reply body a phone may submit, in bytes. A phone reply is a short
/// answer typed on a small keyboard; anything longer belongs on the desktop.
pub const MAX_MAIL_REPLY_BYTES: usize = 16 * 1024;

/// Longest draft a phone may send for a completion, in bytes. The engine
/// completes at most [`crate::services::next_prompt::MAX_DRAFT_CHARS`]
/// characters; the rest is a client that did not cut.
pub const MAX_MAIL_COMPLETE_BYTES: usize = 8 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum TodoAction {
    Create {
        task: TodoTaskInput,
    },
    Move {
        task_id: String,
        column: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        index: Option<usize>,
    },
    Update {
        task_id: String,
        task: TodoTaskInput,
    },
    /// Tick or untick one card — completion *and* placement in a single edit,
    /// the desktop's `toggleTaskDone`. It is its own action rather than a `Move`
    /// into the Done column because a move is a placement and completion is not:
    /// the board refuses a placement its rules would immediately undo, so the
    /// phone's checkbox spoke the one dialect the board could not accept.
    Toggle {
        task_id: String,
    },
    Delete {
        task_id: String,
    },
    ColumnCreate {
        name: String,
    },
    ColumnRename {
        column_id: String,
        name: String,
    },
    ColumnMove {
        column_id: String,
        delta: i8,
    },
    ColumnDelete {
        column_id: String,
    },
}

/// One option of an agent's markup question (`services::markup_mcp::Choice`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileMarkupChoice {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// One question of an agent's markup ask, as the phone's markup card shows it
/// (`services::markup_mcp::Question`). `page` is 1-based; `quote` is words on
/// that page the phone's sealed frame looks for to pin the question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileMarkupQuestion {
    pub question: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub options: Vec<MobileMarkupChoice>,
    #[serde(default)]
    pub multi_select: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
}

// ── The project Board (read-only, `host/board.rs`) ─────────────────────────

/// What the phone's Board shows of a project's tab messages
/// (`docs/tab_coordination_plan.md`, section 9): every tab by this phone's
/// public tab id (null: a tab it does not see, e.g. a closed one), every text
/// through `shell_mask`. Never a handle, a raw project id, a saved tab id or an
/// absolute path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileBoard {
    /// The tab messages switch is on (Manage CLIs). Off: nothing is listed.
    pub on: bool,
    /// The project's mailbox file could be read; `false` means the desktop
    /// offers Clear.
    pub available: bool,
    /// The tabs the messages and claims name, with their labels.
    pub tabs: Vec<MobileBoardTab>,
    /// Oldest first.
    pub messages: Vec<MobileBoardMessage>,
    pub claims: Vec<MobileBoardClaim>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MobileBoardTab {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileBoardMessage {
    /// The message's own id (`m_` and 16 hex digits).
    pub id: String,
    /// `tab` (an agent), `user` (typed in the app) or `host` (an app event).
    pub kind: &'static str,
    pub from: Option<String>,
    pub to: Option<String>,
    /// A post to every tab of the project.
    pub board: bool,
    pub at_ms: u64,
    pub reply_to: Option<String>,
    /// Plain text, masked; empty for a host event.
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<MobileBoardEvent>,
    /// The tabs that read it, as this phone knows them.
    pub read_by: Vec<String>,
    pub read: bool,
}

/// A host event's few known fields; nothing else of it crosses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MobileBoardEvent {
    pub event: String,
    pub tab: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileBoardClaim {
    pub tab: String,
    /// Project-relative; a trailing `/` marks a folder.
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub at_ms: u64,
}

/// An open ask of the markup questions MCP (`services::markup_mcp`). The
/// phone is told the file's leaf name, which the sidecar strips to a bare
/// leaf once more before it crosses, and — for the Focus banner — a sealed
/// listing row of a project file (`file_row`). `path` goes from the window to the
/// sidecar only: the sidecar always takes it out before the ask crosses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileMarkupAsk {
    /// The ask's random id (`ask-<hex>`), what an answer names.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    /// Window → sidecar only: the project-relative path the ask is bound to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Sidecar → phone: the asked-about project file as the files drawer
    /// would row it, so the Focus banner can open it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_row: Option<MobileMarkupFile>,
    pub questions: Vec<MobileMarkupQuestion>,
}

/// A mark the agent ticked off with `markup_done` (`services::markup_mcp`):
/// the round id the phone minted for that Submit and the mark's 1-based page
/// and number in it. The phone maps it onto the mark it sent; no id or path
/// of the window's crosses. The sidecar re-checks the bounds
/// (`host.rs` `valid_tick`); fields it does not know are dropped in decoding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileMarkupTick {
    pub round: String,
    pub page: u32,
    pub mark: u32,
}

/// A project file an ask is about, sealed as the files drawer seals its rows
/// (`files::entry`): its token, its folder's token (none at the root) and
/// the folder trail of names the phone keys its markup layer by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileMarkupFile {
    pub token: String,
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub modified: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    pub place: String,
}

/// One question's answer from the phone: option indices (0-based) and/or a
/// typed **Other…** text. The desktop checks it against the ask and builds the
/// prompt; the phone never does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MobileMarkupAnswer {
    #[serde(default)]
    pub options: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other: Option<String>,
}

/// What the phone's clicker may press: the five actions of the presenter's
/// keys `Space`/`←` (build or slide), `↓`/`↑` (slide) and `B` (black screen).
/// Never end, goto or the grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresentAction {
    Next,
    Prev,
    NextSlide,
    PrevSlide,
    Black,
}

/// One talk a deck presenter runs, as the window publishes it and the phone's
/// clicker reads it (camelCase on both hops). `id` is an opaque random id
/// minted when the presenter mounted, `name` the deck's leaf name; `slide` /
/// `total` count the talk's frames, `step` / `steps` the build step,
/// `overlay` / `overlays` the Beamer overlay page, and `stop` is the stop
/// index the phone echoes back as `from`. No path, no project id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobilePresentTalk {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// The deck file, as the window knows it. Window → sidecar only: the
    /// sidecar matches it against the phone's deck token
    /// (`deck::place_talks`) and never serializes it on.
    #[serde(default, skip_serializing)]
    pub path: Option<String>,
    /// The deck's folder leaf, set by the sidecar only when two running talks
    /// share a name, so the phone can tell them apart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default)]
    pub slide: u32,
    #[serde(default)]
    pub total: u32,
    #[serde(default)]
    pub step: u32,
    #[serde(default)]
    pub steps: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlays: Option<u32>,
    #[serde(default)]
    pub stop: u32,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub black: bool,
    #[serde(default)]
    pub elapsed_ms: u64,
    #[serde(default)]
    pub paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum DesktopRequest {
    Catalog {
        request_id: String,
        /// When supplied, include the desktop-derived status of this project's
        /// agent tabs. Tmux names stay inside the trusted desktop/sidecar link;
        /// the sidecar resolves them back onto its opaque public tab ids.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_id: Option<String>,
    },
    /// Every mobile-eligible project's agent-tab statuses in one answer, for
    /// the phone's cross-project activity list. A `Catalog` per project would be
    /// one desktop round trip per project on every poll, and the phone's flat
    /// list has no use for the rest of a catalog: no agent menu, and no
    /// schedule summaries, which cost a backend call per agent tab.
    Activity {
        request_id: String,
    },
    /// The desktop's git dot for every mobile-eligible project — unstaged,
    /// staged-not-committed, committed-not-pushed — for the phone's project
    /// list. Read from what the desktop's own pills already probed, so the
    /// answer costs no git spawn; a project the desktop has not probed is left
    /// out and the phone shows no dot, as the desktop does.
    GitStates {
        request_id: String,
    },
    Activate {
        request_id: String,
        project_id: String,
        /// The tab the phone is opening, by its tmux name: the window starts
        /// its CLI when the scope runs chats lazily (the assistant's: a chat
        /// restored at launch has no process until something asks for it).
        /// Any other scope ignores it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tmux_session: Option<String>,
    },
    Create {
        request_id: String,
        request: CreateTabRequest,
    },
    /// What the phone's ＋ can start an agent *in* for one project: its
    /// linked worktrees and its agents' cloud launches. Asked when the sheet
    /// opens rather than carried on every catalog poll — listing worktrees is
    /// a git call.
    LaunchOptions {
        request_id: String,
        project_id: String,
    },
    Todo {
        request_id: String,
    },
    Alerts {
        request_id: String,
    },
    /// Press one alert row's ✓. The phone carries no source ids, so the row is
    /// named by the opaque `alert_id` the snapshot published; the desktop
    /// resolves it against its own live feed and resolves the row the way that
    /// kind supports — a card is completed, a mail's local priority mark is
    /// cleared, a meeting is muted in the strip. Nothing here can delete a
    /// message, an appointment or a card (`lib/alertDone`).
    AlertResolve {
        request_id: String,
        alert_id: String,
    },
    Calendar {
        request_id: String,
        /// A validated `YYYY-MM` civil month. The desktop expands recurrence
        /// only across this month's six-week grid.
        month: String,
    },
    CalendarMutate {
        request_id: String,
        month: String,
        action: CalendarAction,
    },
    TodoMutate {
        request_id: String,
        action: TodoAction,
    },
    MailOverview {
        request_id: String,
    },
    MailFolder {
        request_id: String,
        folder_id: String,
        offset: u32,
    },
    MailMessage {
        request_id: String,
        folder_id: String,
        message_id: String,
        offset: u32,
    },
    /// Set or clear one flag on one message. Carries the same `offset` the
    /// read requests do, because the desktop resolves an opaque message id by
    /// re-reading exactly the page that issued it.
    MailMark {
        request_id: String,
        folder_id: String,
        message_id: String,
        offset: u32,
        action: MailMarkAction,
    },
    /// Reply to one message with plain text. The phone supplies **only** the
    /// body: the recipient, subject, and threading headers are derived by the
    /// desktop from its own copy of the original, so a paired phone can answer
    /// people who already wrote to the user and nobody else.
    MailReply {
        request_id: String,
        folder_id: String,
        message_id: String,
        offset: u32,
        body: String,
    },
    /// The local-model completion of the reply being typed on the phone
    /// (`services::mail_complete`), asked of the window so the original is
    /// resolved there from the same opaque ids as [`Self::MailReply`]. Not a
    /// mutation: it writes nothing and never queues behind a reply. `warm`
    /// takes no draft.
    MailComplete {
        request_id: String,
        folder_id: String,
        message_id: String,
        offset: u32,
        #[serde(default)]
        draft: String,
        #[serde(default)]
        warm: bool,
    },
    Schedules {
        request_id: String,
        project_id: String,
        tmux_session: String,
    },
    ScheduleMutate {
        request_id: String,
        project_id: String,
        tmux_session: String,
        action: ScheduleMutation,
        /// The paired phone asking, which the rule it makes names
        /// (`ScheduledAgentPrompt::phone_device`, #2348) so a revoke or a
        /// narrowed access cancels it. Absent from an older sidecar.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    /// Rename one agent tab. The label is the only thing the phone supplies;
    /// the tab is named by the same `project_id` + `tmux_session` pair the
    /// schedule requests use, so no key or path crosses the boundary.
    RenameTab {
        request_id: String,
        project_id: String,
        tmux_session: String,
        label: String,
    },
    /// Paint one tab — agent or shell — with a palette colour, or clear it with
    /// `None` (#264). Named by the same `project_id` + `tmux_session` pair the
    /// rename uses, and carrying a palette id rather than a colour, so nothing
    /// the phone sends can reach the window as raw CSS.
    ColorTab {
        request_id: String,
        project_id: String,
        tmux_session: String,
        #[serde(default)]
        color: Option<String>,
    },
    /// Move one tab — agent or shell — next to another inside the same scope,
    /// as the desktop Agents view's own drag reorder does. Both tabs are named
    /// by the `project_id` + `tmux_session` pair every other tab request uses,
    /// so what crosses is two tmux names and a side, never an index into a
    /// layout the phone cannot see. The order this permutes is the one the
    /// catalog publishes and the "native" sort reads.
    ReorderTab {
        request_id: String,
        project_id: String,
        tmux_session: String,
        anchor_tmux_session: String,
        place: TabPlace,
    },
    /// Close one tab — agent or shell — exactly as the desktop's own × does:
    /// non-destructively. The tab leaves the desktop's layout and its viewer
    /// dies; the tmux session behind it keeps running and stays reattachable
    /// from the desktop's Sessions view. Named by the same `project_id` +
    /// `tmux_session` pair the rename request uses, so no key or path crosses.
    CloseTab {
        request_id: String,
        project_id: String,
        tmux_session: String,
    },
    /// Reopen an agent tab closed in this project — the newest, or the one
    /// `closed_id` names (an opaque id from `Catalog::closed`) — on the resume
    /// args a restart would give it. Answered with `Created`, like a create;
    /// `nothing_to_reopen` when the desktop no longer holds it.
    ReopenTab {
        request_id: String,
        project_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        closed_id: Option<String>,
    },
    /// Archive one tab of a project (`stores/tabArchive` in the window): it
    /// is kept in the project's archive and ends, as the desktop's tab menu
    /// Archive does. Named like [`Self::CloseTab`]; answered `Closed`.
    ArchiveTab {
        request_id: String,
        project_id: String,
        tmux_session: String,
    },
    /// Bring back the archived tab `archive_id` names (an opaque id from the
    /// project detail's `archived` rows). Answered `Created` when it came back
    /// as a terminal the phone can attach to, `Activated` when it opened on
    /// the desktop only (a viewer, a tab running where the phone cannot
    /// reach); `nothing_to_restore` once the entry is gone.
    RestoreArchivedTab {
        request_id: String,
        project_id: String,
        archive_id: String,
    },
    Prompts {
        request_id: String,
        project_id: String,
    },
    PromptMutate {
        request_id: String,
        project_id: String,
        action: PromptMutation,
        /// The paired phone asking, which the rule it makes names
        /// (`ScheduledAgentPrompt::phone_device`, #2348) so a revoke or a
        /// narrowed access cancels it. Absent from an older sidecar.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    /// The phone put this agent tab on screen (or took it off again). Nothing
    /// is read back: it stamps the desktop's "this output has been seen" mark
    /// for the tab, so a turn the user already watched on the phone stops
    /// being reported as `done` by the next catalog read. Addressed by the
    /// same `project_id` + `tmux_session` pair the other tab requests use.
    TabSeen {
        request_id: String,
        project_id: String,
        tmux_session: String,
    },
    /// The phone typed into this agent tab. Nothing is read back: it stamps the
    /// desktop's "this session was commanded" mark, which is what licenses the
    /// tab's later output to be classified as working or finished at all. The
    /// phone's keystrokes reach tmux through a client of the sidecar's own, so
    /// the desktop window never sees them and cannot stamp it itself. Carries no
    /// input — only that there *was* some — and is sent on the leading edge of a
    /// burst of typing rather than per keystroke.
    TabInput {
        request_id: String,
        project_id: String,
        tmux_session: String,
        /// The input was a bare Esc or Ctrl+C, reported whatever the burst
        /// window: it can end a turn that fires no `Stop` (a dismissed
        /// question), and the desktop retires its `working` verdict on it
        /// (`noteUserInput`'s `interrupt`).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        interrupt: bool,
    },
    /// The phone's composer sent `message` to this agent tab. Keystrokes reach
    /// tmux through the sidecar's own client, so the desktop never sees the
    /// words; the phone knows them before they leave, and the desktop records
    /// them in the tab's prompt history — the one list of what a session was
    /// asked for an agent whose transcript Tabtivity does not read (OpenCode).
    TabPrompt {
        request_id: String,
        project_id: String,
        tmux_session: String,
        message: String,
        /// The paired phone that sent it, which its history row names
        /// (`SentAgentPrompt::phone_device`). Absent from an older sidecar.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    /// The phone's composer sent `message` while this agent tab was at work.
    /// Instead of the words going into the CLI's own queue, the desktop holds
    /// them as a send-now schedule — delivered at the tab's next safe idle
    /// point, like the desktop's own Send now — so the phone can still edit
    /// them until then. Answered with `Held` and the rule's id.
    HoldPrompt {
        request_id: String,
        project_id: String,
        tmux_session: String,
        message: String,
        /// The paired phone asking, which the rule it makes names
        /// (`ScheduledAgentPrompt::phone_device`, #2348) so a revoke or a
        /// narrowed access cancels it. Absent from an older sidecar.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    /// Rewrite a prompt `HoldPrompt` holds. Refused with `held_gone` once the
    /// scheduler delivered it (or it is no longer this tab's), `held_busy`
    /// while a delivery of it is under way — an edit never re-creates a rule
    /// the agent already has.
    EditHeldPrompt {
        request_id: String,
        project_id: String,
        tmux_session: String,
        held_id: String,
        message: String,
        /// The paired phone editing, which takes the rule over
        /// (`ScheduledAgentPrompt::phone_device`, #2348): a prompt the desktop
        /// held then names it, so a revoke or a narrowed access cancels it.
        /// Absent from an older sidecar.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    /// Take back the last `/clear` of this agent tab: the desktop types the
    /// CLI's resume of the conversation that clear ended into the tab
    /// (`agent_tab_undo_clear`). The session id stays on the desktop; the
    /// answer is `Seen`, or `nothing_to_undo` once the session has moved on.
    UndoClear {
        request_id: String,
        project_id: String,
        tmux_session: String,
    },
    /// The folders this agent tab can be moved to — the facts row's ⎇ branch
    /// chip, as on the desktop Reader: the project folder and its linked
    /// worktrees, by the ＋ sheet's opaque worktree ids. Answered with
    /// `TabWorktrees`; `not_movable` for a tab the move does not apply to.
    TabWorktrees {
        request_id: String,
        project_id: String,
        tmux_session: String,
    },
    /// Move this agent tab to the worktree `worktree` (an id `TabWorktrees`
    /// listed): the desktop stops its CLI, takes the conversation along where
    /// the CLI allows (`services::agent_relocate`) and respawns the tab there.
    /// Answered with `WorktreeMoved`.
    MoveWorktree {
        request_id: String,
        project_id: String,
        tmux_session: String,
        worktree: String,
    },
    /// A page of the earlier conversations this agent tab's CLI keeps for its
    /// folder — the phone's resume sheet, as the desktop Reader's Resume menu
    /// lists them (`agent_tab_chats`), from the `offset`-th stored session on.
    /// Answered with `TabChats`, each chat under an opaque id.
    TabChats {
        request_id: String,
        project_id: String,
        tmux_session: String,
        #[serde(default)]
        offset: Option<usize>,
    },
    /// Take this agent tab onto an earlier chat of its folder, as the Reader's
    /// Resume does (`agent_tab_resume_chat`): `chat` is an opaque id
    /// `TabChats` listed, or `query` the words of a `/resume <words>` the
    /// window resolves (`findResumeTarget`). Exactly one of the two. Answered
    /// `Seen`; refused with `tab_busy`, `chat_not_found`, `chat_ambiguous`,
    /// `chat_current`, `chats_unsupported`, `remote_tab` or `tab_not_ready`.
    ResumeChat {
        request_id: String,
        project_id: String,
        tmux_session: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chat: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        query: Option<String>,
    },
    /// Move this agent tab of a remote project to `location` — the window's
    /// location word (`"local"`, `"remote"`, `"host:<id>"`), which the sidecar
    /// resolved from an opaque id the facts row's locality chip listed: the
    /// desktop tab badge's `switchTabLocation`, the conversation taken along
    /// where the CLI allows (`services::agent_host_move`). Answered with
    /// `WorktreeMoved`.
    MoveLocation {
        request_id: String,
        project_id: String,
        tmux_session: String,
        location: String,
    },
    /// The models this Tabby chat can be switched to — the model chip's sheet,
    /// as on the desktop Reader (`assistantModelChoices`): Claude's aliases,
    /// Codex's catalog or the installed Ollama models, for the CLI the chat
    /// runs. Answered with `AssistantModels`; `not_assistant_chat` for any
    /// other tab (their `/model` is the CLI's own).
    AssistantModels {
        request_id: String,
        project_id: String,
        tmux_session: String,
    },
    /// Switch this Tabby chat to `model` (a name `AssistantModels` listed): the
    /// desktop's `switchAssistantModel` — the same chat, its CLI restarted on
    /// the new model and the conversation resumed. Answered with `Seen`.
    SwitchAssistantModel {
        request_id: String,
        project_id: String,
        tmux_session: String,
        model: String,
    },
    /// What one agent tab is doing, and what its CLI says about its own quota.
    /// Addressed by the same `project_id` + `tmux_session` pair the schedule and
    /// rename requests use, so no key, path or command crosses the boundary.
    /// `refresh` asks the desktop to run the CLI again instead of answering
    /// from its short-lived cache.
    AgentStatus {
        request_id: String,
        project_id: String,
        tmux_session: String,
        #[serde(default)]
        refresh: bool,
    },
    /// The stored conversation behind one agent tab — the CLI's own
    /// transcript, read by the desktop (`services::agent_transcript`) — for
    /// the phone's Focus view. Addressed like `AgentStatus`. `version` is the
    /// fingerprint the phone last saw, answered `unchanged` while the file has
    /// not moved; `limit` is how many of the newest turns to carry.
    /// `subagent` is the handle on one of its `agent` entries: that
    /// subagent's conversation is read instead.
    AgentTranscript {
        request_id: String,
        project_id: String,
        tmux_session: String,
        #[serde(default)]
        subagent: Option<String>,
        #[serde(default)]
        version: Option<String>,
        #[serde(default)]
        limit: Option<usize>,
    },
    /// The local-model "what's next" suggestion for one agent tab's newest
    /// turn (`services::next_prompt`), asked by the window so the phone and the
    /// window's own composer share one run per turn. Addressed like
    /// `AgentTranscript`; `phase` is `warm`, `final` or — with `draft`, the
    /// prompt being typed on the phone — `complete`.
    AgentNextPrompt {
        request_id: String,
        project_id: String,
        tmux_session: String,
        phase: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        draft: Option<String>,
    },
    /// What the desktop can hand the phone's composer as an image: the
    /// clipboard's image and the recent files of the screenshot and picture
    /// folders (`services::desktop_images`). Only opaque ids and labels come
    /// back; the project is named so an ineligible one is refused before
    /// anything is read.
    DesktopImages {
        request_id: String,
        project_id: String,
    },
    /// Copy one of those images into the project's inbox — the same
    /// `.tabtivity/inbox/` drop box a file sent from the phone lands in — and
    /// answer with the project-relative reference. `image_id` is one the
    /// desktop listed; a path never crosses. `chat` is a Tabby chat's uid:
    /// the assistant scope has no folder, so the image lands in that chat's
    /// own (`host::drop_box`).
    AttachDesktopImage {
        request_id: String,
        project_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chat: Option<String>,
        /// A box tab started in a member's root: that member's project id,
        /// raw, so the window resolves the same root from its live stores
        /// (the tab's own drop box, `host::drop_box`). Absent for the box
        /// folder and every other scope.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        member: Option<String>,
        image_id: String,
    },
    /// The agent tab's open markup question (`services::markup_mcp`), for the
    /// phone's markup card and Focus banner. `path` is the project-relative
    /// path of the file the phone's markup view shows — the sidecar resolved
    /// it from the view's files token or outbox leaf — and absent asks for
    /// every open ask of the tab. Answered `MarkupQuestions`; asks carry the
    /// file's leaf name, never its path.
    MarkupQuestions {
        request_id: String,
        project_id: String,
        tmux_session: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
    },
    /// Answer that ask: the desktop checks the answers, closes the ask, builds
    /// the prompt and queues it into the tab as a phone hold does. Answered
    /// `Seen`; `superseded`, `answered`, `gone` or `invalid_answer` when the
    /// ask does not take it, `delivery_failed` when the prompt could not be
    /// queued and the ask is open again, `not_delivered` when it could not be
    /// reopened either.
    MarkupAnswer {
        request_id: String,
        project_id: String,
        tmux_session: String,
        ask_id: String,
        answers: Vec<MobileMarkupAnswer>,
        /// The paired phone asking, which the rule it makes names
        /// (`ScheduledAgentPrompt::phone_device`, #2348) so a revoke or a
        /// narrowed access cancels it. Absent from an older sidecar.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    /// **Answer in chat instead**: close the ask without an answer. Answered
    /// `Seen`; idempotent.
    MarkupDismiss {
        request_id: String,
        project_id: String,
        tmux_session: String,
        ask_id: String,
    },
    /// The open markup asks the window's own process holds
    /// (`services::markup_mcp`, `docs/markup_objects_plan.md` §2.5): for each
    /// of `project_ids`, on the markup `markup_id` or every one. Answered by
    /// the window's bridge in Rust, never the webview (`MarkupAsks`), so the
    /// phone's markup routes read the asks of the window's tabs beside the
    /// host's own. Asks carry the asking tab's schedule target, which the
    /// sidecar maps to a public tab id before anything crosses.
    MarkupAsks {
        request_id: String,
        project_ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        markup_id: Option<String>,
    },
    /// The talks a deck presenter runs in the window for this project (the
    /// phone's clicker, `docs/phone_deck_plan.md`): the presenter in the main
    /// window or the speaker window publishes its state, the main window's
    /// bridge answers from that. Answered `PresentState`; nothing path-shaped.
    PresentState {
        request_id: String,
        project_id: String,
    },
    /// One clicker press for one talk of this project (`PresentAction`), with
    /// the stop the phone saw (`from`) so a retry moves the talk one stop, not
    /// two. Answered `Seen`, or `Error { code: "not_presenting" }` when the
    /// talk is gone or belongs to another project.
    PresentStep {
        request_id: String,
        project_id: String,
        talk: String,
        action: PresentAction,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<u32>,
    },
    /// The desktop's installed Ollama models, their residency and the
    /// server's state (`lib/mobileLocalModels.ts`). Host-wide: no project or
    /// path is involved. Answered `LocalModels`; there is no headless answer.
    LocalModels {
        request_id: String,
    },
    /// The CLI overview (`services::cli_overview`): per agent CLI in use its
    /// plan and usage windows. Host-wide, no project. With no window the
    /// sidecar answers it without Claude's panel, which runs the CLI.
    /// `refresh` asks for the panel again (floored on the desktop).
    CliOverview {
        request_id: String,
        #[serde(default)]
        refresh: bool,
    },
    /// The desktop's OpenVPN configs and their tunnels (`lib/mobileVpn.ts`).
    /// Machine-wide, no project. Answered `Vpn`; there is no headless answer.
    Vpn {
        request_id: String,
    },
    /// Connect or restart one config's tunnel. A restart (and a connect that
    /// needs nothing typed) answers a fresh `Vpn`; a connect that asks for the
    /// computer password opens a root-console shell tab and answers `Created`.
    /// `config` is the stored file's path, which the sidecar resolves from its
    /// opaque id; `idempotency_key` keeps a resent connect on its one tab.
    VpnMutate {
        request_id: String,
        action: MobileVpnAction,
        config: String,
        idempotency_key: String,
    },
    /// Load, unload or start (`LocalModelAction`). Load and start answer as
    /// soon as the request checks out and run on in the window, so the
    /// default deadlines hold; the answer is a fresh `LocalModels`.
    LocalModelMutate {
        request_id: String,
        action: LocalModelAction,
    },
    /// The owner wrote a slice with no window answering (headless owner
    /// plan, H3) and a window is open after all: re-read it. `slices` names
    /// what moved — `workspace` (the scope's tab set; `project_id` is the raw
    /// scope id), `projects` (the registry), `calendar` (the board and the
    /// month), `schedules`, `prompts`. Answered `Seen`; never awaited by the
    /// phone.
    Refresh {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_id: Option<String>,
        #[serde(default)]
        slices: Vec<String>,
    },
    /// The remote project's diverged files, as the window's status pass reads
    /// them: only the window holds the SSH session the host side is stat'd
    /// over. `rel` paths stay on this side; the sidecar seals them
    /// (`diverged`).
    SyncDiverged {
        request_id: String,
        project_id: String,
    },
    /// What `op` (never `forget`) would do to `paths`, for the phone's
    /// confirmation: a transfer's price (`sync_transfer_preview`), or the
    /// files a deletion would remove. The answer carries the window's
    /// fingerprint of the rows it read, which the sidecar seals into the
    /// phone's preview token.
    SyncPreview {
        request_id: String,
        project_id: String,
        op: SyncOp,
        paths: Vec<String>,
    },
    /// One take-a-side, deletion or forget over `paths`. The window checks
    /// each path against a fresh status pass first: the phone's list may be
    /// minutes old.
    SyncResolve {
        request_id: String,
        project_id: String,
        op: SyncOp,
        paths: Vec<String>,
        /// The fingerprint from the preview the phone confirmed, unsealed from
        /// its token by the sidecar. The window recomputes it from a fresh
        /// status pass and moves nothing on a mismatch. Every op but
        /// `forget` carries one; a window never acts on one without.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect: Option<String>,
    },
    /// The mirror's copy of one diverged file against the host's (`sync_diff`).
    SyncDiff {
        request_id: String,
        project_id: String,
        path: String,
    },
}

/// Which way a transfer moves bytes: `pull` writes the host's copy over the
/// mirror's, `push` the mirror's over the host's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncDirection {
    Pull,
    Push,
}

/// What [`DesktopRequest::SyncResolve`] does to its paths. No variant walks a
/// folder: each path is one file the phone's list showed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncOp {
    Pull,
    Push,
    /// Delete the host copy of a file deleted in the mirror.
    DeleteHost,
    /// Delete the mirror copy of a file deleted on the host.
    DeleteLocal,
    /// Stop tracking a file gone from both sides.
    Forget,
}

impl SyncOp {
    /// The wire spelling, which a preview token binds to.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pull => "pull",
            Self::Push => "push",
            Self::DeleteHost => "delete_host",
            Self::DeleteLocal => "delete_local",
            Self::Forget => "forget",
        }
    }

    /// Whether the phone must have previewed this op before resolving it:
    /// everything but `forget`, which only drops a record of a file that is
    /// gone from both sides.
    pub fn needs_preview(self) -> bool {
        self != Self::Forget
    }

    /// Whether this op deletes a copy of a file (the host account's, or the
    /// mirror's).
    pub fn deletes(self) -> bool {
        matches!(self, Self::DeleteHost | Self::DeleteLocal)
    }
}

impl From<SyncDirection> for SyncOp {
    fn from(direction: SyncDirection) -> Self {
        match direction {
            SyncDirection::Pull => Self::Pull,
            SyncDirection::Push => Self::Push,
        }
    }
}

/// One row of the window's diverged list. `state` is `amber` (both sides have
/// a say) or `localnew` (only the mirror holds it); the rest are
/// `sync_status`'s fields.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DivergedFile {
    pub rel: String,
    pub state: String,
    #[serde(default)]
    pub host_mtime: Option<u64>,
    #[serde(default)]
    pub local_mtime: Option<u64>,
    #[serde(default)]
    pub host_diverged: bool,
    #[serde(default)]
    pub local_diverged: bool,
    #[serde(default)]
    pub host_checked: bool,
}

/// `sync_transfer_preview`'s answer, phone-facing as it stands: `destructive`
/// holds project-relative paths the phone itself named.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SyncPreviewFacts {
    pub files: u64,
    pub bytes: u64,
    pub overwrites: u64,
    pub destructive: Vec<String>,
    pub destructive_total: u64,
    pub conflicts: u64,
    pub tracked: u64,
    pub exact: bool,
}

impl DesktopRequest {
    pub fn request_id(&self) -> &str {
        match self {
            Self::Catalog { request_id, .. }
            | Self::Activity { request_id }
            | Self::GitStates { request_id }
            | Self::Activate { request_id, .. }
            | Self::Create { request_id, .. }
            | Self::LaunchOptions { request_id, .. }
            | Self::Todo { request_id }
            | Self::Alerts { request_id }
            | Self::AlertResolve { request_id, .. }
            | Self::Calendar { request_id, .. }
            | Self::CalendarMutate { request_id, .. }
            | Self::TodoMutate { request_id, .. }
            | Self::MailOverview { request_id }
            | Self::MailFolder { request_id, .. }
            | Self::MailMessage { request_id, .. }
            | Self::MailMark { request_id, .. }
            | Self::MailReply { request_id, .. }
            | Self::MailComplete { request_id, .. }
            | Self::Schedules { request_id, .. }
            | Self::ScheduleMutate { request_id, .. }
            | Self::RenameTab { request_id, .. }
            | Self::ColorTab { request_id, .. }
            | Self::ReorderTab { request_id, .. }
            | Self::CloseTab { request_id, .. }
            | Self::ReopenTab { request_id, .. }
            | Self::ArchiveTab { request_id, .. }
            | Self::RestoreArchivedTab { request_id, .. }
            | Self::Prompts { request_id, .. }
            | Self::PromptMutate { request_id, .. }
            | Self::TabSeen { request_id, .. }
            | Self::TabInput { request_id, .. }
            | Self::TabPrompt { request_id, .. }
            | Self::HoldPrompt { request_id, .. }
            | Self::EditHeldPrompt { request_id, .. }
            | Self::UndoClear { request_id, .. }
            | Self::TabWorktrees { request_id, .. }
            | Self::MoveWorktree { request_id, .. }
            | Self::TabChats { request_id, .. }
            | Self::ResumeChat { request_id, .. }
            | Self::MoveLocation { request_id, .. }
            | Self::AssistantModels { request_id, .. }
            | Self::SwitchAssistantModel { request_id, .. }
            | Self::AgentStatus { request_id, .. }
            | Self::AgentTranscript { request_id, .. }
            | Self::AgentNextPrompt { request_id, .. }
            | Self::DesktopImages { request_id, .. }
            | Self::AttachDesktopImage { request_id, .. }
            | Self::MarkupQuestions { request_id, .. }
            | Self::MarkupAnswer { request_id, .. }
            | Self::MarkupDismiss { request_id, .. }
            | Self::MarkupAsks { request_id, .. }
            | Self::PresentState { request_id, .. }
            | Self::PresentStep { request_id, .. }
            | Self::LocalModels { request_id }
            | Self::Vpn { request_id }
            | Self::VpnMutate { request_id, .. }
            | Self::CliOverview { request_id, .. }
            | Self::LocalModelMutate { request_id, .. }
            | Self::Refresh { request_id, .. }
            | Self::SyncDiverged { request_id, .. }
            | Self::SyncPreview { request_id, .. }
            | Self::SyncResolve { request_id, .. }
            | Self::SyncDiff { request_id, .. } => request_id,
        }
    }

    /// How long the sidecar waits for the desktop's answer to this request.
    ///
    /// A few requests outlive the control-message SLA for reasons of their
    /// own: a first message open may perform a bounded IMAP `BODY.PEEK`, a
    /// flag write or a reply talks to the IMAP/SMTP server before answering,
    /// and an agent status may spawn the agent's CLI in print mode to read its
    /// usage panel (`services::agent_usage::USAGE_TIMEOUT`). Everything else
    /// should still fail fast when the desktop is wedged.
    pub fn response_timeout(&self) -> std::time::Duration {
        std::time::Duration::from_secs(match self {
            Self::MailMessage { .. } | Self::MailMark { .. } => 35,
            Self::MailReply { .. } => 65,
            // A 6 s fill of the original, a 5 s run and the gate probes
            // (`services::mail_complete`).
            Self::MailComplete { .. } => 20,
            Self::AgentStatus { .. } | Self::CliOverview { .. } => 25,
            // Waits for the old CLI to exit (`switchAgentWorktree`, up to
            // 3 s) before the move and the respawn.
            Self::MoveWorktree { .. } => 20,
            // A page reads up to 200 session files and names each chat.
            Self::TabChats { .. } => 15,
            // Up to four pages read for a `/resume <words>`, then a typed
            // command or a relaunch (the old CLI's exit waited for).
            Self::ResumeChat { .. } => 25,
            // The same wait, then the conversation copied over ssh
            // (`agent_tab_move_host`) before the respawn.
            Self::MoveLocation { .. } => 35,
            // Waits for the old CLI to exit (`switchAssistantModel`, up to
            // 3 s) before the respawn on the new model.
            Self::SwitchAssistantModel { .. } => 20,
            // A Claude chat's first list is read by a probe that starts a CLI
            // (`assistant_model_probe`: up to 15 s for it, 8 s for its picker).
            Self::AssistantModels { .. } => 32,
            // Rides on the project list, which answers without the desktop:
            // a wedged window must not hold that list up for long.
            Self::GitStates { .. } => 3,
            // Polled every few seconds while a markup view or the Focus chat
            // is on screen; a wedged window just shows no card.
            Self::MarkupQuestions { .. } | Self::MarkupAsks { .. } => 3,
            // A clicker press and the clicker's 1 s poll: a window that does
            // not answer in a moment is as good as down for a remote.
            Self::PresentState { .. } | Self::PresentStep { .. } => 3,
            // One SFTP stat per tracked file; the window then answers with
            // what it last knew.
            Self::SyncDiverged { .. } => 15,
            // A preview walks both sides; a diff reads the host's whole copy.
            Self::SyncPreview { .. } | Self::SyncDiff { .. } => 30,
            // Real transfers. Past this the phone is told it does not know
            // the outcome: the window carries on and the list shows the rest.
            Self::SyncResolve { .. } => 125,
            _ => 10,
        })
    }

    /// The desktop's own deadline for producing that answer. Always below
    /// [`Self::response_timeout`], so a handler that overruns is reported as a
    /// stated failure rather than as a socket that died under the sidecar.
    pub fn desktop_timeout(&self) -> std::time::Duration {
        std::time::Duration::from_secs(match self {
            Self::MailMessage { .. } | Self::MailMark { .. } => 30,
            Self::MailReply { .. } => 60,
            Self::MailComplete { .. } => 16,
            Self::AgentStatus { .. } | Self::CliOverview { .. } => 20,
            Self::MoveWorktree { .. } | Self::SwitchAssistantModel { .. } => 15,
            Self::TabChats { .. } => 12,
            Self::ResumeChat { .. } => 20,
            Self::MoveLocation { .. } => 30,
            Self::AssistantModels { .. } => 28,
            Self::GitStates { .. } | Self::MarkupQuestions { .. } | Self::MarkupAsks { .. } => 2,
            Self::PresentState { .. } | Self::PresentStep { .. } => 2,
            Self::SyncDiverged { .. } => 12,
            Self::SyncPreview { .. } | Self::SyncDiff { .. } => 25,
            Self::SyncResolve { .. } => 120,
            _ => 8,
        })
    }

    /// Whether the desktop changes its own state to answer this — the requests
    /// the window queues per domain (`mutationDomain` in
    /// `MobileBridgeHost.tsx`; `MobileMutationList.test.ts` holds the two
    /// lists in step). Once the window has answered one of these the change is
    /// made, so an answer that cannot be relayed must not read as a failed
    /// write (`admin::write_desktop_response`). No wildcard arm: a new request
    /// has to be placed on one side or the other.
    pub fn is_mutation(&self) -> bool {
        match self {
            Self::Activate { .. }
            | Self::Create { .. }
            | Self::AlertResolve { .. }
            | Self::CalendarMutate { .. }
            | Self::TodoMutate { .. }
            | Self::MailMark { .. }
            | Self::MailReply { .. }
            | Self::ScheduleMutate { .. }
            | Self::RenameTab { .. }
            | Self::ColorTab { .. }
            | Self::ReorderTab { .. }
            | Self::CloseTab { .. }
            | Self::ReopenTab { .. }
            | Self::ArchiveTab { .. }
            | Self::RestoreArchivedTab { .. }
            | Self::PromptMutate { .. }
            | Self::HoldPrompt { .. }
            | Self::EditHeldPrompt { .. }
            | Self::MarkupAnswer { .. }
            | Self::MarkupDismiss { .. }
            // A clicker press changes what the presenter shows.
            | Self::PresentStep { .. }
            | Self::MoveWorktree { .. }
            | Self::ResumeChat { .. }
            | Self::MoveLocation { .. }
            | Self::SwitchAssistantModel { .. }
            | Self::LocalModelMutate { .. }
            | Self::VpnMutate { .. }
            | Self::SyncResolve { .. } => true,
            Self::SyncDiverged { .. }
            | Self::SyncPreview { .. }
            | Self::SyncDiff { .. }
            | Self::Catalog { .. }
            | Self::Activity { .. }
            | Self::GitStates { .. }
            | Self::LaunchOptions { .. }
            | Self::Todo { .. }
            | Self::Alerts { .. }
            | Self::Calendar { .. }
            | Self::MailOverview { .. }
            | Self::MailFolder { .. }
            | Self::MailMessage { .. }
            | Self::MailComplete { .. }
            | Self::Schedules { .. }
            | Self::Prompts { .. }
            | Self::TabSeen { .. }
            | Self::TabInput { .. }
            | Self::TabPrompt { .. }
            | Self::UndoClear { .. }
            | Self::TabWorktrees { .. }
            | Self::TabChats { .. }
            | Self::AssistantModels { .. }
            | Self::AgentStatus { .. }
            | Self::AgentTranscript { .. }
            | Self::AgentNextPrompt { .. }
            | Self::DesktopImages { .. }
            | Self::AttachDesktopImage { .. }
            | Self::MarkupQuestions { .. }
            | Self::MarkupAsks { .. }
            | Self::PresentState { .. }
            | Self::LocalModels { .. }
            | Self::Vpn { .. }
            | Self::CliOverview { .. }
            | Self::Refresh { .. } => false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentCatalogEntry {
    pub id: String,
    pub label: String,
    pub modes: Vec<String>,
    /// The agent `default_agent_cmd` names ("claude" when unset): what the
    /// phone starts when it needs one agent on its own, as Mark up's Submit
    /// does from a screen with no agent tab. Sent only when true; an older
    /// desktop flags none and the phone takes the first.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub default: bool,
}

/// A status already classified by the desktop activity store. This is an
/// internal desktop-control response, not the phone-facing API: the sidecar
/// maps `tmux_session` to an opaque tab id before serializing it to a client.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTabStatus {
    pub tmux_session: String,
    /// `working`, `question`, `interrupted`, or `done`.
    pub status: String,
    /// The model this tab's session shows on its own status line, read off
    /// the pane by the desktop and already composed for display
    /// (`lib/agents/agentModel`): the model, and the reasoning effort beside
    /// it where the session prints one. Falls back to the shortened id of the
    /// model the tab last answered with when no pane here has its screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The session's own status line reads plan mode / a running `/goal`, as
    /// the desktop's PLAN and GOAL tab pills read it
    /// (`lib/agents/agentModel.screenModeMarks`). Sticky across an unreadable
    /// screen, like the model; absent means "not seen", not "off".
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plan: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub goal: bool,
    /// Desktop wall clock (ms since the epoch) of the tab's last output while
    /// working, and of the last turn it finished. Both are session-only on the
    /// desktop and absent until the tab has done the thing they name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<u64>,
    /// Desktop wall clock (ms) of when the tab's current — or, once over, its
    /// last — turn began: the prompt that started it, not a tool call within
    /// it. Session-only; absent until the desktop has seen a turn begin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_started_at: Option<u64>,
    /// How many subagents the tab's session has at work right now, as its
    /// transcript says (`AgentTranscript::running_agents`); zero when none
    /// or when its CLI does not record it.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub subagents: u32,
}

pub(crate) fn is_zero(value: &u32) -> bool {
    *value == 0
}

/// The same two readings for an agent tab with no status to report — one whose
/// finished turn has since been read. Without them the phone's "last working"
/// sort had nothing to order that tab by, and a turn just opened fell back to
/// its tab-bar place instead of keeping its spot among the finished ones.
/// Another internal desktop-control row keyed by tmux name.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTabTiming {
    pub tmux_session: String,
    /// The quiet tab's model, composed as `AgentTabStatus::model`: a session
    /// with no status still shows which model it will answer with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The quiet tab's plan / goal marks, as `AgentTabStatus::plan`/`goal`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plan: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub goal: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_started_at: Option<u64>,
    /// The quiet tab's subagents still at work, as `AgentTabStatus::subagents`:
    /// a background one runs on after the turn is over.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub subagents: u32,
}

/// An agent tab closed in the project, as the desktop remembers it for a
/// reopen: an opaque id minted at close (never the session id), the tab's label
/// and its agent CLI, and when it closed (desktop ms since the epoch).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClosedAgentTab {
    pub id: String,
    pub label: String,
    pub agent: String,
    #[serde(default)]
    pub closed_at: u64,
}

/// One agent tab's scheduled-prompt summary, already computed by the desktop
/// against its own clock and time zone. Like `AgentTabStatus` this is an
/// internal desktop-control row keyed by tmux name; the sidecar folds it onto
/// the opaque public tab before anything reaches the phone.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTabSchedules {
    pub tmux_session: String,
    pub total: u32,
    pub enabled: u32,
    /// Desktop-local `YYYY-MM-DDTHH:MM` of the next run, when one is due.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    /// The soonest enabled schedules still to fire: their message, and `at`
    /// as the same desktop-local key as `next`. Absent from an older desktop.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub upcoming: Vec<AgentTabPrompt>,
}

/// One prompt an agent tab was given, read off the agent's own transcript by
/// the desktop (`agent_session::agent_session_recent_prompts`) — typed into the
/// terminal, pasted, sent from the phone or delivered by a schedule alike.
/// `at` is the transcript record's own ISO instant, absent when it carried none.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTabPrompt {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

/// One agent tab's newest prompts, newest last, bounded by the desktop before
/// they are sent. Another internal desktop-control row keyed by tmux name, like
/// `AgentTabStatus` and `AgentTabSchedules`: the sidecar folds it onto the
/// opaque public tab, and unlike a status it is published for a quiet tab too —
/// what a session was last asked is what the phone's list is read for.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTabPrompts {
    pub tmux_session: String,
    pub prompts: Vec<AgentTabPrompt>,
}

/// What one agent CLI answered when asked about its own quota.
///
/// The panel text travels **as the CLI printed it** and is parsed by the
/// reader (`mobile-web/src/terminal/usageReport.ts`). That is deliberate: the
/// format belongs to somebody else's CLI, so a change to it must degrade to a
/// block a person can still read rather than to an empty card. The phone's
/// "Terminal" half of the sheet shows exactly this text.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAgentUsage {
    /// Display label of the CLI the panel came from ("Claude Code").
    pub label: String,
    /// False when this CLI has no usage readout reachable without a tab. The
    /// sheet then says so instead of showing an empty panel.
    pub supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    /// Why there is no panel, in the CLI's own words where it had any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// True when this came from the desktop's short-lived cache rather than
    /// from a fresh run, so the reader can tell a stale figure from a live one.
    pub cached: bool,
}

/// Today's counters out of the desktop's own local rolling stats
/// (`usage_stats.json`), for the project the tab is in.
///
/// The grain is the store's, not the tab's, and the two fields differ in it:
/// `prompts` is counted per agent (`agent.prompt.<cmd>`), while the other three
/// are recorded for the project as a whole — one figure covering every agent tab
/// in it. Passed on as they are recorded and labelled that way on the phone,
/// rather than being silently attributed to the one agent the sheet is about.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MobileAgentTally {
    /// Prompts sent to *this agent* in this project today.
    pub prompts: u64,
    /// Seconds *any* agent tab in this project spent working today.
    pub worked_s: u64,
    /// Times any of them stopped to ask a decision.
    pub decisions: u64,
    /// Times any of them finished a turn.
    pub done: u64,
}

/// The agent-tab status sheet's whole payload: what the desktop knows about the
/// session, plus what its CLI says about the account behind it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAgentStatus {
    /// `working`, `question`, `done` or `idle` — the same classification the
    /// catalog publishes, derived desktop-side from the tab's own output.
    pub state: String,
    /// The tab's label, and the agent behind it. Both are display strings the
    /// desktop already shows; neither is a command line.
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// The desktop's own name for the project, for the line the tally is about.
    pub project: String,
    pub today: MobileAgentTally,
    pub usage: MobileAgentUsage,
}

/// A file that landed in a project's `.tabtivity/inbox/`, as the phone sees it:
/// the stored name, the project-relative reference it puts after an `@`, and
/// the size. Mirrors `inbox::Stored` on the wire.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileInboxAttachment {
    pub name: String,
    pub reference: String,
    pub size: u64,
}

/// One project's git dot (`stores/gitDirty.ts`). `state` stays a string on
/// the wire so a desktop that learns another level cannot fail the whole
/// answer; [`git_dot`] keeps only the levels the phone knows.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectGitState {
    pub project_id: String,
    pub state: String,
}

/// The phone-facing spelling of a desktop git dot: untracked or unstaged
/// changes ▸ staged, not committed ▸ committed, not pushed ▸ a repo whose
/// `.git` went missing. Clean and anything unknown read as no dot.
pub fn git_dot(state: &str) -> Option<&'static str> {
    match state {
        "dirty" => Some("dirty"),
        "staged" => Some("staged"),
        "unpushed" => Some("unpushed"),
        "broken" => Some("broken"),
        _ => None,
    }
}

/// One row of a Tabby chat's model sheet ([`DesktopResponse::AssistantModels`]):
/// `id` is what a switch names, the words are only shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantModelRow {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// What the desktop answers a [`DesktopRequest`] with.
///
/// **This enum and everything it carries are deliberately NOT
/// `deny_unknown_fields`.** Strictness here guards nothing — the peer is Tabtivity
/// itself over a private socket in the state dir, not the paired browser, whose
/// every input type above stays strict — and it made the two halves of one app
/// version-fragile in exactly the direction this repo's dev workflow produces
/// daily: `src/` hot-reloads into a running window while the sidecar stays the
/// one compiled into the binary (`tauri dev` runs `--no-watch`; see AGENTS.md
/// and `npm run backend:stale`). A frontend that had learned to send one more
/// optional status field therefore handed the older sidecar a response it
/// refused *whole*, and the refusal is indistinguishable from a closed desktop:
/// the phone lost every agent tab from its Activity list and every "new agent
/// tab" button from a project — silently, and only for the projects whose tabs
/// happened to carry the new field.
///
/// The `#[serde(default)]`s below already buy the other direction (an older
/// desktop that does not send a field yet). Accepting fields we do not know is
/// the same bargain read forwards, and it costs nothing: an unknown field is
/// dropped, and the phone simply does without the column it names.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum DesktopResponse {
    Catalog {
        agents: Vec<AgentCatalogEntry>,
        #[serde(default)]
        statuses: Vec<AgentTabStatus>,
        /// Per-tab scheduled-prompt summaries, in the same shape and for the
        /// same reason as `statuses`. Defaulted so a desktop that predates the
        /// field still answers a catalog request.
        #[serde(default)]
        schedules: Vec<AgentTabSchedules>,
        /// Per-tab recent prompts, same shape again. Defaulted like the two
        /// above, so an older desktop answers a catalog request with none and
        /// the phone's cards simply carry no prompt line.
        #[serde(default)]
        prompts: Vec<AgentTabPrompts>,
        /// Timings of the agent tabs `statuses` leaves out, so the phone keeps
        /// ordering them. Defaulted like the rest.
        #[serde(default)]
        timings: Vec<AgentTabTiming>,
        /// The project's agent tabs closed this desktop session, newest first,
        /// for the phone's "Recently closed" row. Defaulted like the rest.
        #[serde(default)]
        closed: Vec<ClosedAgentTab>,
        /// The project's git dot, as [`ProjectGitState::state`] spells it;
        /// absent when clean, not a repo, or never probed. Defaulted like the
        /// rest.
        #[serde(default)]
        git: Option<String>,
        /// How many files the window last found diverged or new on this side
        /// (the drawer's count); absent where it has no status for the
        /// project. Defaulted like the rest.
        #[serde(default)]
        diverged: Option<u32>,
    },
    /// Answer to [`DesktopRequest::Activity`]: the agent tabs of every eligible
    /// project that are working, waiting on a decision, or done. Keyed by tmux
    /// name like `Catalog`'s `statuses`, and mapped onto opaque tab ids by the
    /// sidecar before anything reaches the phone.
    Activity {
        #[serde(default)]
        statuses: Vec<AgentTabStatus>,
        /// The same per-tab prompt rows the catalog carries, for the tabs this
        /// answer lists.
        #[serde(default)]
        prompts: Vec<AgentTabPrompts>,
    },
    /// Answer to [`DesktopRequest::GitStates`], keyed by the desktop's raw
    /// project id; the sidecar maps each onto its opaque public id.
    GitStates {
        #[serde(default)]
        states: Vec<ProjectGitState>,
    },
    Activated,
    Created {
        tmux_session: String,
    },
    /// Answers [`DesktopRequest::LaunchOptions`]. Both lists default, so an
    /// empty answer reads as "project folder only, no cloud".
    LaunchOptions {
        #[serde(default)]
        worktrees: Vec<MobileWorktree>,
        #[serde(default)]
        cloud: Vec<MobileCloudLaunch>,
        #[serde(default)]
        sign_in: Vec<MobileSignInOption>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        local: Option<MobileLocalLaunch>,
        #[serde(default)]
        api_key: Vec<MobileApiKeyLaunch>,
        /// The saved runtimes besides Ollama and the agents each would drive.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        local_runtimes: Vec<MobileRuntimeLaunch>,
    },
    Todo {
        board: TodoBoardSnapshot,
    },
    Alerts {
        alerts: MobileAlertsSnapshot,
    },
    Calendar {
        calendar: MobileCalendarSnapshot,
    },
    Mail {
        mail: MobileMailView,
    },
    Schedules {
        schedules: Vec<ScheduledAgentPrompt>,
        time_zone: String,
        next_runs: std::collections::BTreeMap<String, String>,
    },
    /// The label the desktop actually stored, after its own trim — the phone
    /// renders that rather than the text it typed.
    Renamed {
        label: String,
    },
    /// The colour the desktop actually stored — `None` when the tab was cleared.
    /// Answered rather than assumed, so the phone's swatch ring follows the
    /// window instead of the tap.
    Colored {
        #[serde(default)]
        color: Option<String>,
    },
    /// Acknowledges a [`DesktopRequest::ReorderTab`]. Carries nothing: the
    /// desktop has already persisted its layout by the time it answers, so the
    /// order the phone reconciles against is the one the route reads back out
    /// of the catalog — the same authority every other tab row comes from.
    Reordered,
    /// Acknowledges a [`DesktopRequest::CloseTab`]. Carries nothing: the tab is
    /// simply gone from the desktop's layout, and the phone drops the row it
    /// just closed rather than waiting for the catalog to agree.
    Closed,
    Prompts {
        prompts: Vec<ProjectAgentPrompt>,
    },
    AgentStatus {
        report: MobileAgentStatus,
    },
    AgentTranscript {
        transcript: crate::services::agent_transcript::AgentTranscript,
    },
    /// Answers [`DesktopRequest::AgentNextPrompt`]: the suggestion's text (a
    /// `complete`'s is what to append to the draft), its
    /// `services::next_prompt::Status` word (`outcome`, since `status` names
    /// this response) and the model that wrote it (the phone's chip).
    AgentNextPrompt {
        #[serde(default)]
        text: Option<String>,
        outcome: String,
        #[serde(default)]
        model: Option<String>,
    },
    /// Answers [`DesktopRequest::MailComplete`]: what to append to the reply
    /// (`text`), the `services::mail_complete::Status` word (`outcome`, since
    /// `status` names this response) and the model that wrote the text.
    MailComplete {
        #[serde(default)]
        text: Option<String>,
        outcome: String,
        #[serde(default)]
        model: Option<String>,
    },
    /// Acknowledges a [`DesktopRequest::TabSeen`], [`DesktopRequest::TabInput`]
    /// or [`DesktopRequest::TabPrompt`] — and a delivered
    /// [`DesktopRequest::MarkupAnswer`] or a [`DesktopRequest::MarkupDismiss`].
    /// Carries nothing: the phone never waits on either, and the sidecar only
    /// needs to know the desktop took the report.
    Seen,
    /// A prompt the desktop holds for an agent tab (`HoldPrompt`,
    /// `EditHeldPrompt`): the id the phone edits it by.
    Held {
        held_id: String,
    },
    DesktopImages {
        images: Vec<crate::services::desktop_images::DesktopImage>,
    },
    /// Answers [`DesktopRequest::TabWorktrees`]: the folders the tab can move
    /// to (empty when the project has no linked worktree), the id of the one
    /// it runs in, and whether its CLI takes the conversation along
    /// (`agent_relocate::carries`) or starts a new one there.
    TabWorktrees {
        #[serde(default)]
        worktrees: Vec<MobileWorktree>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        current: Option<String>,
        #[serde(default)]
        carries: bool,
    },
    /// Answers [`DesktopRequest::TabChats`]: a page of the folder's earlier
    /// chats under opaque ids, newest first; `supported` false for a tab whose
    /// CLI lists none; `next` where the following page starts.
    TabChats {
        #[serde(default)]
        supported: bool,
        #[serde(default)]
        chats: Vec<MobileChat>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        next: Option<usize>,
    },
    /// Answers [`DesktopRequest::MoveWorktree`] and
    /// [`DesktopRequest::MoveLocation`]: `carried` (the conversation goes on
    /// there) or `fresh` (the CLI started a new one there). A move that
    /// failed — the tab came back in its old folder or on its old machine —
    /// is the error `move_failed`.
    WorktreeMoved {
        moved: String,
    },
    /// Answers [`DesktopRequest::AssistantModels`]: the model names the chat's
    /// CLI can run (each one the desktop's own list names, a safe CLI
    /// argument) and the one it runs now. A switch is acknowledged with `Seen`.
    AssistantModels {
        #[serde(default)]
        models: Vec<String>,
        /// The same models as the sheet lists them: Claude's own picker
        /// wording where it was read (`assistant_model_probe`), else the name.
        #[serde(default)]
        rows: Vec<AssistantModelRow>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        current: Option<String>,
    },
    /// A desktop image copied into the project inbox: the same three fields
    /// the phone's own upload gets back.
    Attached {
        attachment: MobileInboxAttachment,
    },
    /// Answers [`DesktopRequest::MarkupQuestions`]: the tab's open asks for
    /// the file shown (at most one today) and the marks its agent ticked off
    /// (`markup_done`; absent from an older window). A markup answer or
    /// dismissal is acknowledged with `Seen`.
    MarkupQuestions {
        #[serde(default)]
        asks: Vec<MobileMarkupAsk>,
        #[serde(default)]
        ticks: Vec<MobileMarkupTick>,
    },
    /// Answers [`DesktopRequest::MarkupAsks`]: per project id asked, the open
    /// asks the window's process holds (`services::markup_mcp::AskView`). The
    /// sidecar keeps only what it asked for and never passes an ask's path or
    /// schedule target on.
    MarkupAsks {
        #[serde(default)]
        projects: std::collections::BTreeMap<String, Vec<crate::services::markup_mcp::AskView>>,
    },
    /// Answers [`DesktopRequest::PresentState`]: the talks of that project the
    /// window's presenters are running, as the window mapped them. The sidecar
    /// re-checks every field (`deck::clean_talk`) before the phone sees one.
    PresentState {
        #[serde(default)]
        talks: Vec<MobilePresentTalk>,
    },
    /// Answers [`DesktopRequest::Vpn`] and a [`DesktopRequest::VpnMutate`]
    /// that opened no tab. `connect` is how a connect would run: `direct`,
    /// `terminal` or `unavailable`.
    Vpn {
        #[serde(default)]
        connect: String,
        #[serde(default)]
        configs: Vec<MobileVpnConfig>,
    },
    /// Answers [`DesktopRequest::LocalModels`] and a successful
    /// [`DesktopRequest::LocalModelMutate`]. `server` is `running`,
    /// `starting`, `stopped`, `unreachable` or `not_installed`; the sidecar
    /// forces it, and every row, into shape before the phone sees them.
    /// Answers [`DesktopRequest::CliOverview`]: the rows as the window read
    /// them; the sidecar drops the account and path-shaped panel lines.
    CliOverview {
        #[serde(default)]
        clis: Vec<crate::services::cli_overview::CliOverviewRow>,
    },
    LocalModels {
        #[serde(default)]
        server: String,
        #[serde(default)]
        can_start: bool,
        #[serde(default)]
        start_failed: bool,
        #[serde(default)]
        models: Vec<MobileLocalModel>,
        /// The saved runtimes besides Ollama, each with its models. Empty (and
        /// absent on the wire) when none is saved.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        runtimes: Vec<MobileLocalRuntime>,
    },
    /// Answer to [`DesktopRequest::SyncDiverged`]. `connected`: this pass
    /// reached the host, so the rows are current and the actions can run.
    Diverged {
        connected: bool,
        #[serde(default)]
        files: Vec<DivergedFile>,
    },
    /// Answer to [`DesktopRequest::SyncPreview`]. `fingerprint`: the window's
    /// hash of the state and mtimes of the rows it read (hex); empty from a
    /// window that predates it, which the sidecar will not seal a token for.
    SyncPreview {
        preview: SyncPreviewFacts,
        #[serde(default)]
        fingerprint: String,
    },
    /// Answer to [`DesktopRequest::SyncResolve`], in counts: why a file failed
    /// is the backend's sentence, which may name a full path. `skipped` no
    /// longer stood as the phone saw it.
    SyncResolved {
        done: u32,
        failed: u32,
        skipped: u32,
    },
    /// Answer to [`DesktopRequest::SyncDiff`]. `cut`: `diff` stops short.
    SyncDiff {
        diff: String,
        cut: bool,
    },
    Error {
        code: String,
        message: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum AdminRequest {
    Status,
    PairingCode,
    Devices,
    Revoke { device_id: String },
    /// Give one paired phone another name (`auth::AuthStore::rename_device`):
    /// the desktop's label only, trimmed and cut like a pairing name.
    RenameDevice { device_id: String, name: String },
    /// Keep one phone out of exactly these sections (`auth::HIDEABLE_SECTIONS`);
    /// an empty list lets it into all of them again.
    SetHiddenSections { device_id: String, sections: Vec<String> },
    /// Let one phone have shell tabs, or not (`auth::Device::shell_tabs`);
    /// the host-wide `shell_tabs` switch still has to be on too.
    SetShellTabs { device_id: String, on: bool },
    ForgetAll,
    Shutdown,
    /// A calendar reminder for every subscribed phone (`push.rs`). Answered
    /// `Ok` as soon as it is queued; delivery happens after, off the admin
    /// plane.
    Notify {
        kind: super::push::NoticeKind,
        title: String,
        body: String,
        tag: String,
    },
    /// An agent tab's turn edge, seen by the desktop. The sidecar resolves the
    /// tmux name through its own catalog — the name never reaches a phone —
    /// and stays quiet for a tab a phone is attached to.
    AgentTurn {
        tmux_session: String,
        status: super::push::AgentTurn,
        /// The prompt a finished turn answered, when the desktop could read
        /// it. Left out when absent, so a sidecar predating it still takes the
        /// edge.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
    },
    /// Which phone is in which project or tab right now, for the desktop's
    /// phone marks (`presence.rs`). A sidecar older than this answers an
    /// error, which the desktop shows as no marks.
    Presence,
    /// The window's half of the markup questions of tabs the sidecar spawned
    /// (`docs/headless_mcp_plan.md`, phase 1b): the sidecar holds those
    /// tabs' asks in its own memory, and the window's markup views read,
    /// answer and dismiss them through these. Keyed as the window's own
    /// commands are, by project and markup (`docs/markup_objects_plan.md`
    /// §2.4); `markup_id` absent lists every open ask of the project. The
    /// ticks are in the markup objects on disk, which both processes read.
    /// A sidecar older than this answers an error, which the window reads as
    /// no asks.
    MarkupList {
        project_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        markup_id: Option<String>,
    },
    MarkupAnswer {
        project_id: String,
        ask_id: String,
        answers: Vec<crate::services::markup_mcp::Answer>,
        /// The receipt the window minted for this answer, so it can reopen
        /// the ask should this reply never reach it. Absent: the sidecar
        /// mints one (and a lost reply leaves the ask closed).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        receipt: Option<String>,
    },
    MarkupReopen {
        project_id: String,
        ask_id: String,
        receipt: String,
    },
    MarkupDismiss {
        project_id: String,
        ask_id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case", deny_unknown_fields)]
pub enum AdminResponse {
    Ok,
    Host {
        running: bool,
        port: u16,
        origin: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
    },
    PairingCode {
        code: String,
        expires_at: u64,
    },
    Devices {
        devices: Vec<AdminDevice>,
    },
    Presence {
        projects: Vec<ProjectPresence>,
        tabs: Vec<TabPresence>,
    },
    /// Answer to [`AdminRequest::MarkupList`].
    MarkupAsks {
        asks: Vec<crate::services::markup_mcp::AskView>,
    },
    /// Answer to [`AdminRequest::MarkupAnswer`]: the prompt for the caller to
    /// queue into the asking tab (`target`, its schedule target id) and the
    /// receipt that reopens the ask.
    MarkupAnswered {
        prompt: String,
        receipt: String,
        #[serde(default)]
        target: String,
    },
    /// A markup request the ask did not take, by its wire code (`gone`,
    /// `answered`, `superseded`, `invalid_answer`, `invalid_target`).
    MarkupRefused {
        code: String,
    },
    Error {
        message: String,
    },
}

/// A phone reading a scope's project screen lately (`presence::SIGHTING_TTL`).
/// `project_id` is the desktop's raw scope id (a project id, `box:<id>`,
/// `root`); only paired phones are named.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ProjectPresence {
    pub project_id: String,
    pub device_id: String,
    pub device_name: String,
}

/// A phone holding a tab's terminal. `watched` is false while the phone's page
/// is not on screen (a pocketed phone keeps its socket).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct TabPresence {
    pub tmux_session: String,
    pub project_id: String,
    pub device_id: String,
    pub device_name: String,
    pub watched: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AdminDevice {
    pub id: String,
    pub name: String,
    pub created_at: u64,
    pub last_seen_at: Option<u64>,
    /// It holds a live session right now: signed in, not locked or timed out.
    /// Defaulted, so a sidecar from before the field still answers.
    #[serde(default)]
    pub online: bool,
    /// Phone sections (`auth::HIDEABLE_SECTIONS`) this device is kept out of.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_sections: Vec<String>,
    /// This device's own shell switch (`auth::Device::shell_tabs`). Defaulted
    /// off, so a sidecar from before the field reads as no shells.
    #[serde(default)]
    pub shell_tabs: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum TerminalControl {
    Ready,
    Resize { cols: u16, rows: u16 },
    Ping,
    Detached,
    /// Whether the phone's page is in front of someone. A pocketed phone keeps
    /// its socket — closing it would cost a full history replay on every app
    /// switch — so the socket being open says nothing about anyone watching;
    /// this does, and agent notices are held back only for a viewer that is
    /// (`TerminalRegistry::is_watched`). Sent only to a bridge that announced
    /// it (`TerminalEvent::Features`): an older one closes the socket on a
    /// control it does not know.
    Visibility { visible: bool },
    /// The queued bubbles' Send now for an agent of CLI `family` (the
    /// phone's `agentFamily`): Esc into the pane, but only while the CLI's
    /// screen says the message still waits in its queue
    /// (`pty_bridge::queue_hint`) — once the turn has taken it in, an Esc
    /// would stop the turn that is to answer it. Checked beside the pane, not
    /// on the phone's late copy of it. Answered with `TerminalEvent::SendNow`.
    /// Sent only to a bridge that announced it (`Features::send_now`).
    SendNow { family: String },
}

/// Server → client control frames. The phone needs four things it cannot infer
/// from the byte stream: the tmux window geometry it must adopt (otherwise tmux
/// pans a narrow client across a wide window and silently crops every line),
/// an explicit replay boundary (so a reattach replaces the screen instead of
/// appending a second copy of it), the reason a socket is closing (so a
/// revoked device is told that, not "reconnecting…"), and an acknowledgement
/// per input frame: `Ack { seq }` says the phone's `seq`-th binary frame on
/// this socket has been written to the session's PTY. A half-open cellular
/// link keeps a socket OPEN while every byte sent into it is lost; the phone
/// marks a prompt whose frames were never acked as not delivered instead of
/// showing it as sent forever.
///
/// `Features` is how the vocabulary grows without breaking a phone bundle of
/// another age (in dev the bundle can be newer than the installed sidecar, and
/// a cached one older): the bridge says which optional controls it accepts in
/// its opening frames, and the phone sends one only after reading its name
/// there. A phone ignores an event type it does not know.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum TerminalEvent {
    Pong,
    Window { cols: u16, rows: u16 },
    Replay,
    /// Why the bridge is closing, and whether the phone should come back
    /// (`pty_bridge::closing_retries`). Retried: `idle_timeout`,
    /// `session_expired`, `catalog_unavailable`. Final: `replaced` (another
    /// viewer took over), `access_revoked` (the catalog no longer grants the
    /// tab), `host_offline` (a remote-host tab whose host the desktop no
    /// longer holds an ssh master for — also the upgrade's `409`, beside the
    /// routes' `409 tab_on_host` for what would act on this machine;
    /// `docs/done/mobile_remote_host_tabs_plan.md`), `session_gone` (a host tab's
    /// attach found no session on the host: `pty_bridge::attach_end_reason`),
    /// and the frame refusals
    /// (`input_frame_too_large`, `invalid_terminal_control`,
    /// `invalid_terminal_size`, `resize_failed`).
    Closing { reason: String, retry: bool },
    Ack { seq: u64 },
    /// `visibility`: this bridge accepts `TerminalControl::Visibility`;
    /// `send_now`: `TerminalControl::SendNow`.
    Features {
        visibility: bool,
        #[serde(default)]
        send_now: bool,
    },
    /// The answer to `TerminalControl::SendNow`: whether the keys went in (Claude's Ctrl+X
    /// Ctrl+S, the others' Esc).
    /// `false` when the queue hint was not on the screen (not typed in yet,
    /// or already taken up by the turn), for a CLI with no hint to read, or
    /// while the AI switch is off.
    SendNow { sent: bool },
    /// The AI switch is off (`services::ai_switch`): the input frame the
    /// next `Ack` covers was dropped, not written to the agent.
    AiOff,
    /// The AI switch as it is now, on an agent tab's socket: sent at open
    /// while it is off, and at every change after.
    AiSwitch { off: bool },
}

impl TerminalEvent {
    pub fn to_frame(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{\"type\":\"pong\"}".into())
    }
}

#[cfg(test)]
mod tests;
