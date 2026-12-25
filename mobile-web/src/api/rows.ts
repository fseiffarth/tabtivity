import { ApiError, api } from "./core";

/** What a row of the phone's list is. `assistant` is the chat assistant: chats only, no folder behind it. */
export type ScopeKind = "project" | "box" | "root" | "assistant";
/** One row of the phone's list. `kind` says whether it is a project or a box
 * (#31aa) — a box is a scope of its own on the desktop, always "active" here,
 * and a host older than the field sends none, which reads as a project. */
/** A project's pending git state, the desktop pill's dot: changes not yet added ▸ staged, not committed ▸ committed, not pushed ▸ `.git` missing. Absent when clean. */
export type GitDot = "dirty" | "staged" | "unpushed" | "broken";
export interface AgentCounts { working: number; question: number; done: number }
/** Where a project runs, as a type word (`host` on the host's project row; absent
 * from an older desktop, which only listed `local` ones). */
export type ProjectHost = "local" | "remote" | "container" | "vm";
/** What the phone may start in a project (`create` on the detail): every kind,
 * agents alone (a remote project's shell would run on the remote host), or
 * nothing. Absent from an older desktop is `all`. */
export type CreateVerdict = "all" | "agents" | "none";
export interface ProjectRow { id: string; label: string; status: string; kind?: ScopeKind; host?: ProjectHost; /** A `remote` project that keeps no copy on the desktop: its tabs run and its files live on its machines alone. Absent otherwise. */ remote_only?: boolean; /** The project is set to Local models only: the ＋ sheet offers the local model's agents and shells, no cloud rows. Absent otherwise (and from an older host). */ local_models_only?: boolean; /** With `local_models_only`: Cut network is on. Absent otherwise. */ cut_network?: boolean; live_sessions: number; /** Its listed tabs whose session is not running (open on the desktop, ended or not started); absent at zero and from an older host. */ inactive_sessions?: number; /** How many of its agent tabs are working, waiting on a decision, or done; absent when none is. */ agents?: AgentCounts; last_activity?: number; /** Root only: staged root-agent proposals awaiting a decision — which is made at the desk, never here. */ pending_reviews?: number; git?: GitDot; /** A box row only: the row ids of its member projects this phone may list, in the box's order (Home's box layout); absent from an older host. */ members?: string[]; /** A box's detail only: the members a tab can start in (`places` — the opaque id a create names back as `place`, the member's name, `copy` for a local copy of a remote project), and how many other members are no place. Absent from the list, from a box with none and from an older host. */ places?: PlaceRow[]; places_hidden?: number; /** A project row only: its tags, for the tag dots, the tag filter and the search. Absent when none and from an older host. */ tags?: string[] }
/** One member of a box a tab can start in (`ProjectRow.places`). */
export interface PlaceRow { id: string; name: string; copy?: true }
export type AgentStatus = "working" | "question" | "interrupted" | "done";
/** The desktop's own one-line summary of a tab's scheduled prompts: what the
 * Agents view prints under an agent tab, so the project overview says the same
 * thing without opening the sheet. `next` is desktop-local wall clock, and so
 * is each `upcoming` row's `at`: the soonest enabled schedules still to fire,
 * which the card lists above its last prompts (absent from an older host). */
export interface TabSchedules { total: number; enabled: number; next?: string; upcoming?: TabPrompt[] }
/** `agent_model` is the model the tab's session is showing, as the desktop
 * reads it off the pane's own status line — the same words, and the same
 * parse, as the model chip in Focus (`terminal/statusLine`); for a tab whose
 * pane the desktop window does not hold it falls back to the model the tab
 * last answered with, shortened from the transcript's id. `working_at`/
 * `done_at` are desktop wall-clock ms of the tab's last working output and
 * last finished turn. All three are the desktop's own readings and absent
 * while it is closed or before the tab has done either. */
/** One prompt an agent tab was given, as the desktop read it off the agent's
 * own transcript — typed into the terminal, pasted, sent from here or by a
 * schedule alike. `at` is the transcript record's ISO instant, which the phone
 * formats in its own zone; a record that carried none arrives without one, and
 * so does the one line a transcript-less agent leaves on its own screen. */
export interface TabPrompt { text: string; at?: string }
export interface TabRow { id: string; label: string; kind: "shell" | "agent"; agent_label?: string; agent_status?: AgentStatus; agent_model?: string; /** The session is in plan mode / running a `/goal`, as the desktop's PLAN and GOAL tab pills read its status line; absent while off or unknown. */ agent_plan?: boolean; agent_goal?: boolean; /** How many subagents the session has at work right now, as the desktop reads its transcript; absent at zero. */ agent_subagents?: number; working_at?: number; done_at?: number; /** Desktop wall clock (ms) of when the current or last turn began; with `working_at`/`done_at` it says how long the tab has been, or was, at work. */ turn_started_at?: number; schedules?: TabSchedules; prompts?: TabPrompt[]; available: boolean; viewer_busy: boolean; last_activity?: number; /** Desktop wall clock (ms) of when the agent tab was last used on the desktop, as its saved layout records it (10-minute steps); the card's age bar is drawn from it. Absent for a shell tab, a tab with no mark and an older host. */ last_used_at?: number; /** The tab's colour as a palette id (see `tabColors.ts`); absent when it has none. */ color?: string; /** A sign-in tab (`src/lib/agents/signInLaunch.ts`): it opens on its sign-in sheet. */ sign_in?: boolean; /** A vendor cloud session (`src/lib/agents/cloudSessions.ts`): Focus shows its screen and the session's link, never a wait for a local session. */ cloud?: boolean; /** The tab drives a local Ollama model: its model is shown, never picked from the driver's list. */ local_model?: boolean; /** The linked worktree an agent tab's agent works in now — its folder's leaf name and branch; absent in the project folder's own checkout. */ worktree?: TabWorktree; /** The other linked worktrees its subagents at work run in, with how many of them each. */ subagent_worktrees?: SubagentWorktree[]; /** A chat of the assistant scope: the opaque id of the launch it runs — one of `launch-options`' `assistant.launches` ids. */ assistant_launch?: string; /** The facts row's ⎇ chip can move this agent to another worktree of its project (`getTabWorktrees`, `moveTabWorktree`), as the desktop Reader's can. */ worktree_movable?: boolean; /** The facts row's locality chip can move this agent of a remote project between the desktop's copy and the project's machines (`getTabLocations`, `moveTabLocation`), as the desktop tab's ⌂/☁ badge can. */ location_movable?: boolean; /** An agent tab whose CLI has no chat view (not one of the verified chat CLIs): it opens in, and stays in, Terminal, and its view list offers no Chat. Absent on an older desktop, whose `unsupported` transcript answer still hands Chat over to Terminal. */ no_chat?: boolean; /** The tab runs on its remote project's host (or a worker), reached over the desktop's SSH connection: `available` only while that connection is up; files, Mark up, sign-in and (with no window) schedules cannot reach it. Absent on an older host. */ on_host?: boolean; /** The machine an `on_host` tab runs on: its display name, else its host name. Absent on an older host, which leaves the chip's generic word. */ host_label?: string; /** An `on_host` tab whose host the desktop holds no connection to: it reads "connect on the desktop". Without it, an unavailable `on_host` tab is a session that ended on the host. */ host_down?: boolean; /** A box tab running in one of the box's members: that member's name. Absent for a tab in the box folder and in every project. */ member?: string }
export interface TabWorktree { label: string; branch?: string }
export interface SubagentWorktree extends TabWorktree { count: number }
/** `default`: the desktop's default agent (`default_agent_cmd`), the one
 * Mark up starts where no agent tab is open; an older desktop flags none. */
export interface AgentRow { id: string; label: string; modes: ("plan" | "auto")[]; default?: boolean }
/** A place the ＋ can start an agent: a linked worktree by opaque id. The
 * main one has an empty label — it is the project folder. */
export interface WorktreeRow { id: string; label: string; branch?: string; main: boolean }
/** One cloud launch an agent offers; `task` → it needs the task up front. */
export interface CloudLaunchRow { agent_id: string; action: "new" | "open"; task: boolean }
/** One agent the ＋ can open a sign-in tab for. `signed_in` is absent where
 * the desktop cannot tell; `alternate` names the CLI's other way in;
 * `api_key` says it starts on an API key the desktop keeps (then
 * `signed_in` is true — it needs no login); `api_budget_reached` says that
 * key's monthly budget is spent or unset, so a new tab would be refused. */
export interface SignInRow { agent_id: string; signed_in?: boolean; account?: string; alternate?: "console" | "browser"; api_key?: boolean; api_budget_reached?: boolean }
/** The ＋ sheet's local-model group: the model the desktop's "+" drives and
 * the agents it offers for it. `ready` is false until the model is on the GPU
 * (a start then loads it first); `caution` marks an agent built for hosted
 * frontier models, which a local model may answer badly. */
export interface LocalAgentRow { id: string; label: string; caution: boolean }
export interface LocalLaunchRow { model: string; ready: boolean; agents: LocalAgentRow[] }
/** A saved runtime besides Ollama in the ＋ sheet: its `rt-…` id and name, the model its agents drive, and the agents; `why` is the code of why one cannot start here, `blocked` says the project takes no other runtime. */
export interface LocalRuntimeAgentRow { id: string; label: string; caution: boolean; why?: string }
export interface LocalRuntimeLaunchRow { id: string; label: string; kind: string; blocked?: "locked"; model: string; ready: boolean; agents: LocalRuntimeAgentRow[] }
/** One way to start a chat of the assistant scope, under an opaque id the host
 * derived: a CLI, and for a local one the Ollama model it drives. `ready` false
 * is a CLI that is not signed in; `default` the desktop's own preselection. */
export interface AssistantLaunchRow { id: string; label: string; local: boolean; model?: string; ready: boolean; default: boolean }
export interface AssistantLaunchOptions { ollama_reachable: boolean; launches: AssistantLaunchRow[] }
/** One agent the ＋ can start on an API key the desktop keeps — the desktop
 * "+"'s "<agent> (API)" row. `budget_reached`: the key's monthly budget is
 * spent or unset, so a new tab would be refused. Flags only. */
export interface ApiKeyLaunchRow { agent_id: string; budget_reached?: boolean }
/** One machine of a remote project an agent can start on instead of this
 * computer's copy: the primary host or a worker, under an opaque id.
 * `connected`: the desktop holds a connection to it now — the only way the
 * agent can start there, since the phone never dials a host itself. */
export interface HostMachineRow { id: string; label: string; primary: boolean; connected: boolean }
export interface LaunchOptions { worktrees: WorktreeRow[]; cloud: CloudLaunchRow[]; sign_in: SignInRow[]; local?: LocalLaunchRow; local_runtimes?: LocalRuntimeLaunchRow[]; assistant?: AssistantLaunchOptions; api_key?: ApiKeyLaunchRow[]; hosts?: HostMachineRow[]; /** False for a project with nothing on the desktop (remote-only): an agent starts on one of `hosts` or not at all. Absent (an older desktop) is true. */ here?: boolean }

/** `GET /api/v1/projects/{id}/launch-options` — asked when the ＋ sheet opens.
 * A desktop that predates the route answers 404; that reads as "project folder
 * only, no cloud", which is exactly what such a desktop can start. */
export async function getLaunchOptions(projectId: string, signal?: AbortSignal): Promise<LaunchOptions> {
  try {
    const body = await api<Partial<LaunchOptions>>(`/api/v1/projects/${encodeURIComponent(projectId)}/launch-options`, { signal });
    return { worktrees: body.worktrees ?? [], cloud: body.cloud ?? [], sign_in: body.sign_in ?? [], ...(body.local?.agents?.length ? { local: body.local } : {}), ...(Array.isArray(body.local_runtimes) && body.local_runtimes.length ? { local_runtimes: body.local_runtimes } : {}), ...(body.assistant && Array.isArray(body.assistant.launches) ? { assistant: body.assistant } : {}), ...(Array.isArray(body.api_key) && body.api_key.length ? { api_key: body.api_key } : {}), ...(Array.isArray(body.hosts) && body.hosts.length ? { hosts: body.hosts } : {}), ...(body.here === false ? { here: false } : {}) };
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404) return { worktrees: [], cloud: [], sign_in: [] };
    throw reason;
  }
}
