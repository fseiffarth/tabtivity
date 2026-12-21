import type { DocStatus } from "../../src/lib/projects/docStatus";
import type { Mark, MarkTick } from "./markup/layer";
import { MARKUP_ID, type MarkupChange, type MarkupObject, type MarkupSaved, type MarkupSummary, type MarkupTransport } from "./markup/object";
import { appleTouchDevice } from "./platform";
import { noteProjectLabels } from "./offline/labels";
import { storageKey } from "../../src/lib/brand";
import type { ModelRows } from "./terminal/modelRows";
import type { CliOverviewRow } from "../../shared/cliOverview";
import type { NextPromptAnswer, NextPromptPhase } from "./terminal/nextPrompt";
import type { MailCompleteAnswer } from "../../src/types/mail";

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
/** The project folder's checkout: its branch, or the short sha it is detached
 * at, and that branch's upstream as of the last fetch. */
export interface GitHead { branch?: string; short?: string; upstream?: string; ahead: number; behind: number }
/** One worktree of the project's repo. `id` is the ＋ sheet's id for the same
 * worktree ("" when none can be minted); `label` is its folder's leaf name, ""
 * for the current one (the project folder), which the phone names by the
 * project. `git` means something only when `checked`. */
export interface GitWorktreeView { id: string; label: string; branch?: string; short?: string; main: boolean; current: boolean; locked: boolean; missing: boolean; git?: GitDot; checked: boolean; tabs: number }
/** A local branch; `worktree` labels the other worktree that has it checked out. */
export interface GitBranchView { name: string; current: boolean; upstream?: string; ahead: number; behind: number; worktree?: string }
/** `GET /api/v1/projects/{id}/git`. Capped lists; each `*_total` is the full count. */
export interface GitOverview {
  repo: boolean;
  head?: GitHead;
  worktrees: GitWorktreeView[];
  worktrees_total: number;
  branches: GitBranchView[];
  branches_total: number;
  remote_branches: string[];
  remote_total: number;
  /** git could not read the project (no git, a refused or damaged repo): no reading, unlike `repo: false`. Missing from an older desktop. */
  unreadable?: boolean;
}

/** The project's git overview, read by the phone host itself (window open or
 * not). A host older than the route answers a bodiless 404 — `{ outdated: true }`. */
export async function getGitOverview(projectId: string, signal?: AbortSignal): Promise<GitOverview | { outdated: true }> {
  try {
    return await api<GitOverview>(`/api/v1/projects/${encodeURIComponent(projectId)}/git`, { signal });
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && reason.code === "request_failed") return { outdated: true };
    throw reason;
  }
}
/** A project's tab messages and file claims, read-only (`protocol::MobileBoard`):
 * tabs are this phone's public tab ids (null: a tab it does not see), texts
 * are already masked by the host. The round counter and Stop are the
 * desktop's. */
export interface BoardTab { id: string; label: string }
export interface BoardEvent { event: string; tab: string | null; paths?: string[]; status?: string }
export interface BoardMessage {
  id: string;
  kind: "tab" | "user" | "host";
  from: string | null;
  to: string | null;
  board: boolean;
  atMs: number;
  replyTo: string | null;
  text: string;
  event?: BoardEvent;
  readBy: string[];
  read: boolean;
}
export interface BoardClaim { tab: string; paths: string[]; note?: string; atMs: number }
export interface MobileBoard {
  on: boolean;
  available: boolean;
  tabs: BoardTab[];
  messages: BoardMessage[];
  claims: BoardClaim[];
}

/** The project's Board, read by the phone host from the project's mailbox file
 * (window open or not). A host older than the route answers a bodiless 404 —
 * `{ outdated: true }`. */
export async function getBoard(projectId: string, signal?: AbortSignal): Promise<MobileBoard | { outdated: true }> {
  try {
    return await api<MobileBoard>(`/api/v1/projects/${encodeURIComponent(projectId)}/board`, { signal });
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && reason.code === "request_failed") return { outdated: true };
    throw reason;
  }
}

/** One file of the Diverged list. `id` names it to the routes below; `path`
 * is display text. */
export interface DivergedRow {
  id: string;
  path: string;
  /** `amber`: both sides have a say. `localnew`: only the local copy exists. */
  state: "amber" | "localnew";
  host_mtime?: number;
  local_mtime?: number;
  host_diverged: boolean;
  local_diverged: boolean;
  host_checked: boolean;
}
/** `total`: what this phone may see, `rows` or not. `hidden`: files named as
 * the library hides them, only counted. `connected`: the desktop reached the
 * host. `writes`: the actions answer. */
export interface DivergedList { rows: DivergedRow[]; total: number; hidden: number; connected: boolean; writes: boolean }
export type SyncDirection = "pull" | "push";
export type SyncOp = SyncDirection | "delete_host" | "delete_local" | "forget";
/** What a transfer would do. `destructive`: the files that would lose changes,
 * a capped list of `destructive_total`. `exact` false: the receiving side could
 * not be inspected, so what it would lose is unknown, not nothing. */
export interface SyncPreview { files: number; bytes: number; overwrites: number; destructive: string[]; destructive_total: number; conflicts: number; tracked: number; exact: boolean }
export interface SyncOutcome { done: number; failed: number; skipped: number }

/** A list reads every tracked file's state on the host through the desktop. */
const DIVERGED_READ_TIMEOUT = 20_000;
/** Past the sidecar's own deadline for each (`DesktopRequest::response_timeout`). */
const SYNC_PREVIEW_TIMEOUT = 35_000;
const SYNC_RESOLVE_TIMEOUT = 130_000;

/** `GET /api/v1/projects/{id}/diverged` — the desktop must be open. */
export function getDiverged(projectId: string, signal?: AbortSignal): Promise<DivergedList> {
  return api<DivergedList>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged`, { signal }, DIVERGED_READ_TIMEOUT);
}
/** `POST …/diverged/preview` — what this act would do to these files. `token`
 * is the preview's receipt: every act but forgetting must echo it to `resolve`
 * within ten minutes, over exactly these files, or it is refused
 * (`preview_required`, `preview_stale`). For a deletion `preview` only lists
 * the files it would remove. */
export async function previewDiverged(projectId: string, op: Exclude<SyncOp, "forget">, files: string[]): Promise<{ preview: SyncPreview; token: string }> {
  const { preview, token } = await api<{ preview: SyncPreview; token?: string }>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged/preview`, { method: "POST", body: JSON.stringify({ op, files }) }, SYNC_PREVIEW_TIMEOUT);
  // A desktop older than the token answers without one; the resolve would be
  // refused, so say so now rather than after the confirmation.
  if (!token) throw new ApiError(409, "preview_required");
  return { preview, token };
}
/** `POST …/diverged/resolve` — never sent twice: a timeout is an unknown outcome.
 * `token`: the preview's, for every op but `forget`. */
export function resolveDiverged(projectId: string, op: SyncOp, files: string[], token?: string): Promise<SyncOutcome> {
  return api<SyncOutcome>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged/resolve`, { method: "POST", body: JSON.stringify(token ? { op, files, token } : { op, files }) }, SYNC_RESOLVE_TIMEOUT);
}
/** `GET …/diverged/diff?file=` — the local copy against the host's. */
export function getDivergedDiff(projectId: string, file: string): Promise<{ diff: string; cut: boolean }> {
  return api<{ diff: string; cut: boolean }>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged/diff?file=${encodeURIComponent(file)}`, undefined, SYNC_PREVIEW_TIMEOUT);
}

/** One agent tab in the cross-project activity list: an ordinary tab row plus
 * the project it lives in, because that list is flat and a tab label on its own
 * does not say where the session is. */
export interface ActivityTab extends TabRow { project_id: string; project_label: string }
/** `ai_off`: the desktop's AI switch is off (absent from an older desktop). */
export interface ActivityList { tabs: ActivityTab[]; desktop_available: boolean; ai_off?: boolean }

/** `GET /api/v1/activity` — every agent tab the desktop reports as working,
 * waiting on a decision, or done, across every project this phone may reach.
 * The desktop classifies; with none open the list is empty rather than wrong. */
export function getActivity(signal?: AbortSignal): Promise<ActivityList> {
  return api<ActivityList>("/api/v1/activity", { signal });
}

/** How often a screen that lists a project's tabs reads `getProjectDetail`
 * again while the page is visible: the project screen's cards, and the tabs
 * rail beside a tablet's chat (`ChatTabsRail`) at the same cadence. */
export const PROJECT_DETAIL_POLL = 5_000;

/** `GET /api/v1/projects/{id}` — the project's row, tabs, agents and file sides. */
export function getProjectDetail(projectId: string, signal?: AbortSignal): Promise<ProjectDetail> {
  return api<ProjectDetail>(`/api/v1/projects/${encodeURIComponent(projectId)}`, signal ? { signal } : undefined).then((detail) => {
    // The offline list's project names (`offline/labels.ts`).
    if (detail?.project) noteProjectLabels(detail.project, detail.tabs ?? []);
    return detail;
  });
}
/** `POST /api/v1/projects/{id}/activate`: open the scope on the desktop and,
 * naming `tabId`, start or wrap that tab ([`ACTIVATE_TIMEOUT`]). */
export function activateScope<T = unknown>(projectId: string, tabId?: string): Promise<T> {
  const tab = tabId ? `?tab=${encodeURIComponent(tabId)}` : "";
  return api<T>(`/api/v1/projects/${encodeURIComponent(projectId)}/activate${tab}`, { method: "POST" }, ACTIVATE_TIMEOUT);
}
export type ScheduleRule =
  | { type: "once"; at: string }
  | { type: "daily"; time: string }
  | { type: "weekdays"; weekdays: number[]; time: string };
export interface ScheduledPrompt {
  id: string;
  enabled: boolean;
  message: string;
  rule: ScheduleRule;
  last?: { occurrence: string; result: "delivered" | "missed" | "failed"; at: string };
}
export interface ScheduledPromptInput { enabled: boolean; message: string; rule: ScheduleRule }
/** `desktop_available: false` on any of these lists means the host answered
 * off its files because no Tabtivity window is open: the data is current but
 * read-only until the desktop is back (headless owner plan, H0). */
export interface ScheduledPromptList { schedules: ScheduledPrompt[]; time_zone: string; next_runs: Record<string, string>; desktop_available?: boolean }
/** A prompt collected for a project without a tab. Ids and timestamps are the
 * desktop's; the phone only ever sends the text. */
export interface ProjectPrompt { id: string; message: string; created_at: string; updated_at: string }
export interface ProjectPromptList { prompts: ProjectPrompt[]; desktop_available?: boolean }
/** An agent tab closed in the project this desktop session, newest first — an
 * opaque id and its label, reopened by `reopenTab`. */
export interface ClosedTabRow { id: string; label: string; agent: string; closed_at: number }
/** One of the project's archived tabs (the desktop's tab archive): its opaque
 * id, label, kind (`agent`, `shell` or `other` — a viewer, a Files tab), the
 * agent CLI for an agent tab, and when it was archived. Restored by
 * `restoreArchivedTab`. */
export interface ArchivedTabRow { id: string; label: string; kind: "agent" | "shell" | "other"; agent: string; archived_at: number }
/** `files`: whether the read-only file browser answers for this project
 * (the desktop's switch is on, and it is a project, not a box or root). */
export interface ProjectDetail {
  project: ProjectRow; tabs: TabRow[]; desktop_available: boolean; agents: AgentRow[]; closed?: ClosedTabRow[]; archived?: ArchivedTabRow[]; files?: boolean;
  /** Whether the file browser also has a remote side: a remote project's tree
   * on its host, read over the desktop's connection (`?on=host`). Absent (an
   * older desktop) is none. */
  host_files?: boolean;
  /** The desktop's "Project files on the phone" switch is off, the one thing
   * keeping the 📁 away from a project that has one. An older desktop sends
   * no field. */
  files_off?: boolean;
  /** Whether the drawer offers Diverged (`DivergedSheet`): a remote project
   * with a local copy, the file switch on. Absent (an older desktop) is none. */
  diverged?: boolean;
  /** How many files the desktop last found diverged or new; absent or null
   * where it has no status for the project. */
  diverged_count?: number | null;
  /** Whether the list's actions answer (`project_sync`). */
  sync_writes?: boolean;
  /** What the remote side's switch is called: the host's display name, else
   * its host name — the label the ＋ sheet's machines carry. Absent (an older
   * desktop): the switch says "Remote computer". */
  host_label?: string;
  /** Whether the host has a folder to give the phone for this project (a remote
   * project before its first sync, a VM without a mirror: no). Without one the
   * project screen hides the files, Git and send-a-file entries and says why.
   * Absent (an older desktop) is `true`. */
  folder?: boolean;
  create?: CreateVerdict;
  /** The phone may open shell tabs (`shell_tabs` on the desktop); absent is off. */
  shells?: boolean;
  /** The phone may list and attach the desktop's pictures (`desktop_images` on
   * the desktop, default off). Absent (an older desktop) keeps the ＋ sheet's
   * Desktop tile. */
  desktop_images?: boolean;
  /** How the host's tabs reach the phone: `tmux`, `native` (Windows with its
   * experimental session host on), or `unsupported` on a host with neither
   * (Windows with the host off), where nothing can be opened, scheduled or
   * sent to — the project screen hides ＋, Schedule and Mark up's Submit and
   * says so. Anything but `unsupported` is supported, so a later value keeps
   * working here. Absent (an older desktop) is `tmux`. */
  terminals?: "tmux" | "native" | "unsupported";
}
export interface TodoColumn { id: string; name: string; position: number; done: boolean; archived: boolean; intake: boolean; overdue: boolean; due_today: boolean; color?: string }
export interface TodoSubtask { id: string; title: string; done: boolean }
export interface TodoTaskInput {
  title: string;
  notes: string;
  due?: string | null;
  priority: number;
  percent: number;
  column: string;
  calendar_id: string;
  project_id?: string | null;
  tags: string[];
  subtasks: TodoSubtask[];
}
export interface TodoCard extends TodoTaskInput { id: string; done: boolean; rank?: number }
export interface TodoCalendar { id: string; name: string }
export interface TodoProject { id: string; name: string }
export interface TodoBoard {
  columns: TodoColumn[];
  tasks: TodoCard[];
  calendars: TodoCalendar[];
  projects: TodoProject[];
  /** False when the host read the board off its files with no window open. */
  desktop_available?: boolean;
}

/**
 * Mobile hosts from an earlier feature revision omitted empty arrays to save a
 * few bytes. The board UI treats those fields as collections, so normalize a
 * response at the boundary rather than allowing one untagged legacy card to
 * take down the whole screen.
 */
export function normalizeTodoBoard(board: TodoBoard): TodoBoard {
  return {
    ...board,
    // `archived` is the newest of these fields, so a desktop older than it sends
    // a column without one; false is the honest reading — a board that has no
    // archive column has nothing for "hide archived" to hide.
    columns: (board.columns ?? []).map((column) => ({
      ...column,
      archived: column.archived ?? false,
      // `intake` is newer still, and a desktop that does not send one had the
      // board laid out so that the leftmost open column *was* the intake — which
      // is what the callers fall back to when no column carries the flag.
      intake: column.intake ?? false,
      // The date-governed pair. False from an older desktop is the honest
      // reading again: a board that flags neither has no column a deadline
      // decides, so no move into one needs refusing.
      overdue: column.overdue ?? false,
      due_today: column.due_today ?? false,
    })),
    tasks: (board.tasks ?? []).map((task) => ({
      ...task,
      notes: task.notes ?? "",
      tags: task.tags ?? [],
      subtasks: task.subtasks ?? [],
    })),
    calendars: board.calendars ?? [],
    projects: board.projects ?? [],
  };
}
export type MobileAlertKind = "mail" | "event" | "task";
export type MobileAlertSeverity = "overdue" | "now" | "soon" | "upcoming";
/** A bounded snapshot of the desktop Alerts feed. Source ids never cross the
 * mobile boundary: the only two handles a row carries are opaque and named by
 * the desktop — the board card behind a task row, and the row itself, which is
 * what `resolveAlert` presses the ✓ on. What that ✓ *does* stays desktop-side. */
export interface MobileAlertItem {
  kind: MobileAlertKind;
  severity: MobileAlertSeverity;
  title: string;
  detail: string;
  at?: string;
  all_day: boolean;
  minutes_away?: number;
  days_away?: number;
  /** `kind === "task"` only: the board's own opaque card id, so tapping the row
   * can open that card rather than dropping the reader at the whole board. */
  task_id?: string;
  /** The row's opaque handle, the one thing `resolveAlert` needs to press its ✓.
   * It names a row of this feed and nothing behind it — a row the desktop could
   * not mint a handle for simply carries no ✓. */
  alert_id?: string;
}
export interface MobileAlerts { enabled: boolean; items: MobileAlertItem[] }

/** `POST /api/v1/alerts` — the desktop strip's ✓, pressed from the phone.
 *
 * What Done means is the desktop's and stays there: a card is completed into
 * the board's Done column, a mail's local priority mark is cleared, a meeting is
 * muted in the strip. None of the three deletes anything, and the phone names
 * only the row. The answer is the feed as it stands afterwards, so the list the
 * ✓ came from is replaced rather than patched by guesswork. */
export function resolveAlert(alertId: string): Promise<{ alerts: MobileAlerts }> {
  return reloadIfApplied(
    api("/api/v1/alerts", { method: "POST", body: JSON.stringify({ alert_id: alertId }) }),
    () => api("/api/v1/alerts"),
  );
}
/** A bounded, read-only occurrence expanded by the connected desktop. It never
 * carries a calendar/event id, notes, conferencing links, or write capability. */
export interface MobileCalendarEvent {
  id: string;
  calendar_id: string;
  occurrence_start: string;
  start: string;
  end: string;
  all_day: boolean;
  title: string;
  location?: string;
  notes?: string;
  conference?: string;
  category?: string;
  color: string;
  status?: string;
  recurring: boolean;
}
export interface MobileCalendarInfo {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  readonly: boolean;
  /** A subscribed feed. Only the fact crosses; the feed URL, which routinely
   * embeds a private token, stays on the desktop. */
  subscribed?: boolean;
  caldav: boolean;
}
export interface MobileCalendarEventInput {
  calendar_id: string;
  start: string;
  end: string;
  all_day: boolean;
  title: string;
  location: string;
  notes: string;
  conference: string;
  category: string;
  status: string;
}
export type CalendarAction =
  | { type: "create_event"; event: MobileCalendarEventInput }
  | { type: "update_event"; event_id: string; event: MobileCalendarEventInput }
  | { type: "delete_event"; event_id: string }
  | { type: "create_calendar"; name: string; color: string }
  | { type: "update_calendar"; calendar_id: string; name: string; color: string; visible: boolean }
  | { type: "delete_calendar"; calendar_id: string };
export interface MobileCalendar {
  month: string;
  week_start: 0 | 1;
  calendars: MobileCalendarInfo[];
  events: MobileCalendarEvent[];
  truncated: boolean;
  /** False when the host expanded the month off its files with no window open. */
  desktop_available?: boolean;
}
export interface MobileMailFolder { id: string; name: string; kind: string; unread: number; total: number }
export interface MobileMailAccount { id: string; label: string; address: string; folders: MobileMailFolder[] }
export interface MobileMailHeader { id: string; subject: string; sender: { name?: string; address: string }; date: string; seen: boolean; flagged?: boolean; answered?: boolean; has_attachments: boolean; preview: string }
export interface MobileMailAttachment { filename: string; mime: string; size: number }

/** The host reads these display preferences from desktop settings on each
 * probe: the untested pills, the desktop's theme for a phone that follows it,
 * the sections the desktop keeps this phone out of (absent from an older
 * host: none) and the desktop's AI switch (`ai_off`, absent: on); the
 * desktop's name and the desktops it is linked with, for the switcher
 * (`shell/linkedDesktops.ts` checks every entry; absent from an older host);
 * and whether the host is a server daemon, which never has a window
 * (`server`, absent: no). */
export function getMobileStatus(): Promise<{ show_untested_tags?: boolean; color_scheme?: string; /** The desktop's interface, `"classic"` or `"lantern"`; absent from an older host. */ ui_style?: string; hidden_sections?: string[]; ai_off?: boolean; host?: string; linked_desktops?: unknown; /** The desktop machine's OpenVPN tunnel, `"up"` or `"down"`; null or absent when it has no VPN config (or from an older host). */ vpn?: unknown; /** Which sign-in launch the desktop's CLI versions allow (`src/lib/agents/signInLaunch.ts`'s `SignInWays`); absent from an older host, which is today's launch. */ sign_in_ways?: unknown; server?: boolean }> {
  return api("/api/v1/status");
}
/** The only flag writes the phone may ask for. Delete and move do not exist here. */
export type MailMarkAction = "seen" | "unseen" | "flag" | "unflag";
/** What the connected desktop lets this phone *do* to mail, beyond reading.
 * Both are desktop settings, default off; the phone hides the controls rather
 * than discovering a refusal. Absent from an older desktop means off. */
export interface MobileMailWrites { actions?: boolean; reply?: boolean }
export type MobileMailView =
  | ({ view: "overview"; accounts: MobileMailAccount[] } & MobileMailWrites)
  /** `syncing`: the desktop is still fetching the folder from the server; ask again. */
  | { view: "folder"; folder: MobileMailFolder; messages: MobileMailHeader[]; total: number; offset: number; syncing?: boolean }
  | { view: "message"; message: MobileMailHeader; body: string; truncated: boolean; attachments: MobileMailAttachment[] };

export class ApiError extends Error {
  /** `detail`: the refusal's whole body, for a route whose refusal carries
   * more than its code (Mark up's `undo_conflict` names the files). */
  constructor(public status: number, public code: string, public detail?: unknown) { super(code); }
}

/** Set by the app root. A session slides out after a quiet quarter hour and
 * vanishes when the mobile host restarts. The handler answers whether it
 * renewed the session silently — the device key signs a fresh challenge, no
 * PIN — in which case the request that met the 401 is sent once more; when it
 * could not, the app has already moved to its lock screen. */
let onUnauthorized: (() => Promise<boolean>) | undefined;

export function setUnauthorizedHandler(handler: (() => Promise<boolean>) | undefined): void {
  onUnauthorized = handler;
}

/** Set by the app root: told the id of a project the host answered
 * `project_not_found` for — gone, or no longer shared with this phone — so
 * what the phone kept for it (its covers) goes too. */
let onProjectGone: ((projectId: string) => void) | undefined;

export function setProjectGoneHandler(handler: ((projectId: string) => void) | undefined): void {
  onProjectGone = handler;
}

/** The project a `/api/v1/projects/{id}/…` path names. */
function projectOfPath(path: string): string | null {
  const match = /^\/api\/v1\/projects\/([^/?#]+)/.exec(path);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** Renew the session the way a 401 would, for a caller that met the lapse
 * elsewhere — the terminal socket's `session_expired` close. */
export function recoverSession(): Promise<boolean> {
  return onUnauthorized?.() ?? Promise.resolve(false);
}

/** A stalled socket on bad signal would otherwise hang a screen forever; the
 * splash in particular had no way back. */
const REQUEST_TIMEOUT = 10_000;

/* Deadlines for the routes whose far side may rightly take longer than
 * `REQUEST_TIMEOUT`. Each sits above the whole budget the host can spend
 * before it answers, so the host's own stated failure (`launch_pending`,
 * `mail_fetch_failed`, `callback_timeout`) is what the reader sees — at the
 * default these routes gave up first and said "Your desktop didn't answer"
 * about an action that then completed anyway. The budgets are the sidecar's:
 * `admin::desktop_call` allows 2 s to reach the desktop plus the request's
 * `DesktopRequest::response_timeout` (`protocol.rs`). Change one side and the
 * other must follow; `MobileApiDeadlines.test.ts` pins the relation. */

/** A search of a project's tree on its remote host: the sidecar walks it for
 * up to 10 s over the desktop's connection (`host_files::SEARCH_DEADLINE`),
 * then answers what it found, which a 10 s deadline here would throw away and
 * call a failure. */
export const HOST_SEARCH_TIMEOUT = 20_000;
/** A tab the desktop opens — a create, a reopen, a sign-in tab: 2 s connect +
 * 10 s for the desktop's answer (`response_timeout` default), then up to 5 s
 * of the sidecar polling its catalog for the new row (`created_through_desktop`
 * in `host.rs`, 40 × 125 ms plus the reads themselves). */
export const TAB_CREATE_TIMEOUT = 25_000;
/** Opening a scope, or a tab in it (`POST …/activate`). With no window, a
 * Tabby chat that has no process is started right there
 * (`headless::start_chat`): the whole launch a create runs, so the create's
 * deadline. At the default the phone gave up while the chat was still coming
 * up and asked whether Tailscale was on. */
export const ACTIVATE_TIMEOUT = TAB_CREATE_TIMEOUT;
/** Opening a mail message, or flagging one: 2 s connect + 35 s
 * (`response_timeout` for `MailMessage`/`MailMark` — a first open may fetch
 * the body over IMAP). */
export const MAIL_MESSAGE_TIMEOUT = 40_000;
/** Sending a reply: 2 s connect + 65 s (`MailReply` talks to SMTP and IMAP). */
export const MAIL_REPLY_TIMEOUT = 70_000;
/** Completing a reply as it is typed (or warming the model for it): 2 s
 * connect + 20 s (`response_timeout` for `MailComplete` — the window fills the
 * original's context within 6 s, then runs the model within 5 s). */
export const MAIL_COMPLETE_TIMEOUT = 25_000;
/** Handing an agent CLI its sign-in callback: the CLI exchanges the code with
 * its provider before it answers, and the sidecar waits 20 s for that
 * (`sign_in::CALLBACK_TIMEOUT`). */
export const SIGN_IN_CALLBACK_TIMEOUT = 25_000;
/** The pause before a read dropped in transit goes out again. */
const READ_RETRY_DELAY = 400;

/** A deadline, ours or the caller's. `AbortSignal.timeout` rejects the fetch
 * with a `TimeoutError`, not an `AbortError`, so testing the name alone
 * reported every stalled request as `offline` — "is Tailscale on?" for what
 * was a slow answer. The error's shape is still the browser's to choose — a
 * phone reported "warm-up failed after 10000 ms", the deadline to the
 * millisecond, as a failure — so the signal that carried the deadline is
 * asked first: if it fired, this was a stall, whatever the rejection says. */
function aborted(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError");
}

function withTimeout(signal: AbortSignal | null | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  // Pre-Baseline fallback: falling back to the caller's signal alone silently
  // dropped the timeout, reintroducing the forever-hung screen on bad signal.
  const both = new AbortController();
  const abort = () => both.abort();
  if (signal.aborted || timeout.aborted) abort();
  signal.addEventListener("abort", abort);
  timeout.addEventListener("abort", abort);
  return both.signal;
}

/**
 * Put the connection to the host to work, answer unread. The browser keeps the
 * HTTP/2 connection it had before the phone slept, and only finds out that it
 * died by sending on it and waiting out a liveness ping. Sent the moment the
 * app is back in front of the reader, that wait runs while they are still at
 * the fingerprint sheet rather than after it, on the sign-in. `/healthz` is
 * unauthenticated and the service worker leaves it alone.
 */
export function primeConnection(): void {
  const started = performance.now();
  traceConnect(navigator.onLine === false ? "warm-up sent (browser says offline)" : "warm-up sent");
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT);
  void fetch("/healthz", { cache: "no-store", signal })
    .then((response) => traceConnect(`warm-up ${response.status} after ${Math.round(performance.now() - started)} ms${hopOf("/healthz")}`))
    .catch((error: unknown) => traceConnect(`warm-up ${aborted(error, signal) ? "timed out" : "failed"} after ${Math.round(performance.now() - started)} ms`));
}

/**
 * Where the time went on the way in: the warm-up, the lock's logout, each
 * sign-in request with its outcome, stamped from the moment the app started
 * or last came to the front. The slow "Connecting…" splash and the failure
 * splash show it, so a slow unlock can be read off the phone instead of
 * guessed at from the desktop.
 *
 * A new stamp origin keeps the lines before it: coming to the front used to
 * clear them, and a fingerprint sheet that hid the page took the warm-up's
 * outcome with it. The reload a failed connect asks for carries them across
 * (`carryConnectTrace`), so the splash after it shows both pages' attempts.
 */
let traceOrigin = 0;
let trace: string[] = [];
const TRACE_LINES = 32;
const CARRIED_TRACE_KEY = storageKey("mobile.connectTrace");

export function traceConnect(event: string, restart = false): void {
  const now = performance.now();
  if (restart) {
    traceOrigin = now;
    if (trace.length > 0) trace = [...trace, "—"];
    // Lookups by path (`hopOf`) read the newest entry; a full buffer would
    // stop taking new ones and leave them reading a stale one.
    try { performance.clearResourceTimings(); } catch { /* no resource timing */ }
  }
  trace = [...trace, `${((now - traceOrigin) / 1000).toFixed(1)} s  ${event}`].slice(-TRACE_LINES);
}

export function connectTrace(): readonly string[] {
  return trace;
}

/** Keep this page's trace for the next one: the reload a failed connect asks for. */
export function carryConnectTrace(): void {
  try {
    sessionStorage.setItem(CARRIED_TRACE_KEY, JSON.stringify(trace));
  } catch {
    // The next page starts its own trace, as it always did.
  }
}

/** Start this page's trace from the one the page before it carried, if any. One-shot. */
export function takeCarriedTrace(): void {
  try {
    const carried: unknown = JSON.parse(sessionStorage.getItem(CARRIED_TRACE_KEY) ?? "null");
    sessionStorage.removeItem(CARRIED_TRACE_KEY);
    if (Array.isArray(carried)) trace = carried.filter((line): line is string => typeof line === "string").slice(-TRACE_LINES);
  } catch {
    // Unreadable: nothing carried.
  }
}

/**
 * The protocol the newest request to `path` went over, for the trace: `h2`
 * means it rode the one shared connection that may be the stale one from
 * before the phone slept, `http/1.1` a pooled socket of its own. Empty when
 * the browser recorded no timing for it (a cancelled request, an old browser).
 */
export function hopOf(path: string): string {
  try {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (new URL(entries[index].name, location.href).pathname !== path) continue;
      const protocol = entries[index].nextHopProtocol;
      return protocol ? ` (${protocol})` : "";
    }
  } catch {
    // No resource timing here.
  }
  return "";
}

/** `timeoutMs` overrides the default deadline for the routes that need a
 * longer one (`getAgentStatus`, and the constants under `REQUEST_TIMEOUT`);
 * everything else keeps `REQUEST_TIMEOUT`, because a screen with no way back
 * is worse than a failed request. */
export async function api<T>(path: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT, retried = false): Promise<T> {
  let signal: AbortSignal | undefined;
  // The body is read inside the send: a connection that drops, or a deadline
  // that fires, while the answer is still streaming in is the same stall or
  // drop as one before the headers — it used to be reported as a malformed
  // answer ("the desktop answered in a form this app doesn't know") and was
  // never resent. Only a body that arrived and isn't JSON is malformed.
  const send = async () => {
    signal = withTimeout(init?.signal, timeoutMs);
    const answer = await fetch(path, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    let parsed: { error?: string } | undefined;
    try {
      parsed = await answer.json() as { error?: string };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      parsed = undefined;
    }
    return { response: answer, body: parsed };
  };
  let response: Response;
  let body: { error?: string } | undefined;
  try {
    ({ response, body } = await send());
  } catch (error) {
    if (aborted(error, signal)) throw new ApiError(0, "timeout");
    // A read the network dropped before or during its answer — the browser abandons
    // what is in flight when the phone's network changes, which is what the
    // Tailscale app bringing its tunnel back after a wake looks like — goes
    // out once more. Only a read: a write may have landed before the drop.
    if ((init?.method ?? "GET").toUpperCase() !== "GET" || init?.signal?.aborted) throw new ApiError(0, "offline");
    await new Promise((resolve) => { setTimeout(resolve, READ_RETRY_DELAY); });
    try {
      ({ response, body } = await send());
    } catch (again) {
      throw new ApiError(0, aborted(again, signal) ? "timeout" : "offline");
    }
  }
  if (response.status === 401 && !path.startsWith("/api/v1/auth/") && path !== "/api/v1/pair") {
    // Once: a 401 on the retry means the renewed session is refused too.
    if (!retried && await onUnauthorized?.()) return api<T>(path, init, timeoutMs, true);
  }
  if (response.status === 404 && body?.error === "project_not_found") {
    const gone = projectOfPath(path);
    if (gone) onProjectGone?.(gone);
  }
  if (!response.ok) throw new ApiError(response.status, body?.error ?? "request_failed", body);
  // A truncated body on a 200 used to become `{}` and reach callers as `T`,
  // which then read `undefined.map` and white-screened the whole app.
  // Valid JSON that is no object (`null`, a number) is the same: callers read
  // fields off `T`.
  if (typeof body !== "object" || body === null) throw new ApiError(response.status, "malformed_response");
  return body as T;
}

/** The desktop made the change, but the refreshed list it answers a write with
 * was too large to relay (`admin::APPLIED_RESPONSE_TOO_LARGE`). Not a failed
 * write: sending it again would apply it twice. */
const APPLIED_RESPONSE_TOO_LARGE = "applied_response_too_large";

/** Whether a failed write was in fact made — its list just could not be shown.
 * A screen then clears its form exactly as on success, and offers no retry. */
export function wasApplied(reason: unknown): boolean {
  return reason instanceof ApiError && reason.code.startsWith("applied_");
}

/** A write that answers with its refreshed list. When the desktop applied it
 * but could not relay that list, the list is read through `reload` — the
 * ordinary read route, with that route's own fallbacks — and the caller sees a
 * plain success. A reload that fails too still says the change was made
 * (`wasApplied`), with a code of the phone's own for the sentence. */
export async function reloadIfApplied<T>(write: Promise<T>, reload: () => Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (reason) {
    if (!(reason instanceof ApiError) || reason.code !== APPLIED_RESPONSE_TOO_LARGE) throw reason;
    try {
      return await reload();
    } catch (again) {
      const tooLarge = again instanceof ApiError && again.code === "response_too_large";
      throw new ApiError(reason.status, tooLarge ? "applied_list_too_large" : "applied_reload_failed");
    }
  }
}

/** Mirrors the desktop's `protocol::MAX_TAB_LABEL`: the catalog truncates a
 * label to this many characters when it publishes one, so a longer rename would
 * come back as different text than was typed. */
export const MAX_TAB_LABEL = 120;

/** `PUT /api/v1/tabs/{id}` — rename one agent tab. The desktop owns the tab
 * layout, so this is a bridge call and needs desktop Tabtivity to be open. */
export function renameTab(tabId: string, label: string): Promise<{ tab?: TabRow; label?: string }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}`, { method: "PUT", body: JSON.stringify({ label }) });
}

/** `PUT /api/v1/tabs/{id}/color` — paint one tab, agent or shell, with a colour
 * from the palette, or clear it by passing `null`. Only the palette id crosses;
 * both surfaces resolve it to the same hex (see `tabColors.ts`). Its own route
 * rather than a field on the rename above, because the rename is agent-only
 * while a colour is for any tab the phone lists. A bridge call, so it needs
 * desktop Tabtivity open. */
export function setTabColor(tabId: string, color: string | null): Promise<{ tab?: TabRow; color?: string | null }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/color`, { method: "PUT", body: JSON.stringify({ color }) });
}

/** `POST /api/v1/tabs/{id}/prompt` — tell the desktop what the composer just
 * sent to this agent tab, for its prompt history: the words went to tmux over
 * the terminal socket, where the desktop never sees them. Fire-and-forget —
 * the prompt is already on its way, and a lost report costs a list row. */
export function reportSentPrompt(tabId: string, message: string): Promise<unknown> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/prompt`, { method: "POST", body: JSON.stringify({ message }) });
}

/** `POST /api/v1/tabs/{id}/held` — a prompt sent while the agent works: the
 * desktop holds it and types it at the tab's next safe idle point, so it can
 * still be edited (`editHeldPrompt`). Answers the id to edit it by; refused
 * when there is no desktop window to hold it. */
export async function holdPrompt(tabId: string, message: string): Promise<string> {
  const { id } = await api<{ id: string }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/held`, { method: "POST", body: JSON.stringify({ message }) });
  return id;
}

/** `PUT /api/v1/tabs/{id}/held/{heldId}` — new words for a held prompt.
 * `409 held_gone` once the agent has it, `409 held_busy` while it is typed. */
export function editHeldPrompt(tabId: string, heldId: string, message: string): Promise<unknown> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/held/${encodeURIComponent(heldId)}`, { method: "PUT", body: JSON.stringify({ message }) });
}

/** Where the ⎇ chip can move an agent tab: the project folder (`main`, empty
 * label) and its linked worktrees by opaque id, the one it runs in
 * (`current`), and whether its CLI takes the conversation along (`carries`)
 * or starts a new one there. No path crosses. */
export interface TabWorktrees { worktrees: WorktreeRow[]; current?: string; carries: boolean }

/** `GET /api/v1/tabs/{id}/worktrees` — asked when the ⎇ chip's sheet opens. */
export async function getTabWorktrees(tabId: string): Promise<TabWorktrees> {
  const body = await api<Partial<TabWorktrees>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/worktrees`);
  return { worktrees: body.worktrees ?? [], ...(body.current ? { current: body.current } : {}), carries: body.carries === true };
}

/** `POST /api/v1/tabs/{id}/worktree` — move the agent tab to that worktree,
 * as the desktop Reader's ⎇ chip does: the desktop stops its CLI, takes the
 * conversation along where the CLI allows and restarts it there. `409
 * move_failed` means it restarted in its old folder. */
export function moveTabWorktree(tabId: string, worktree: string): Promise<{ moved: "carried" | "fresh" }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/worktree`, { method: "POST", body: JSON.stringify({ worktree }) }, WORKTREE_MOVE_TIMEOUT);
}

/** One place the locality chip can move an agent tab to: the desktop's own
 * copy (`here`, no label of its own) or one of the project's machines. */
export interface TabLocationRow extends HostMachineRow { here: boolean }
export interface TabLocations { locations: TabLocationRow[]; current?: string; carries: boolean }

/** `GET /api/v1/tabs/{id}/locations` — asked when the locality chip's sheet opens. */
export async function getTabLocations(tabId: string): Promise<TabLocations> {
  const body = await api<Partial<TabLocations>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/locations`);
  return { locations: body.locations ?? [], ...(body.current ? { current: body.current } : {}), carries: body.carries === true };
}

/** Past the sidecar's 35 s wait on the desktop: the move stops the CLI and
 * copies the conversation over ssh before the respawn. */
const LOCATION_MOVE_TIMEOUT = 40_000;

/** `POST /api/v1/tabs/{id}/location` — move the agent tab to that place, as
 * the desktop tab's ⌂/☁ badge does: the desktop stops its CLI, takes the
 * conversation along where the CLI allows and restarts it there. `409
 * move_failed` means it restarted where it was; `409 host_offline` that the
 * desktop holds no connection to that machine. */
export function moveTabLocation(tabId: string, location: string): Promise<{ moved: "carried" | "fresh" }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/location`, { method: "POST", body: JSON.stringify({ location }) }, LOCATION_MOVE_TIMEOUT);
}

/** One model of a Tabby chat's sheet: `id` is what a switch sends, the words
 * are Claude's own picker's where the desktop read them. */
export interface AssistantModelRow { id: string; label: string; description?: string }

/** The models a Tabby chat's model chip can switch it to (the rows the
 * desktop's own chip lists) and the one it runs now. */
export interface AssistantModels { models: AssistantModelRow[]; current?: string }

/** Past the sidecar's 32 s wait on the desktop, whose first list for a Claude
 * chat comes from a probe that starts a CLI (`DesktopRequest::response_timeout`). */
const ASSISTANT_MODELS_TIMEOUT = 36_000;

/** `GET /api/v1/tabs/{id}/assistant-models` — asked when the chip's sheet opens
 * on a chat of the assistant scope, whose `/model` is off. A desktop that sends
 * no rows yet is read from its names. */
export async function getAssistantModels(tabId: string): Promise<AssistantModels> {
  const body = await api<{ models?: unknown; rows?: unknown; current?: unknown }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/assistant-models`, undefined, ASSISTANT_MODELS_TIMEOUT);
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const rows: AssistantModelRow[] = Array.isArray(body.rows)
    ? body.rows.flatMap((row: unknown) => {
      const { id, label, description } = (row ?? {}) as Record<string, unknown>;
      const [shownId, shownLabel, note] = [text(id), text(label), text(description)];
      return shownId && shownLabel ? [note ? { id: shownId, label: shownLabel, description: note } : { id: shownId, label: shownLabel }] : [];
    })
    : [];
  const names = Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === "string") : [];
  return {
    models: rows.length > 0 ? rows : names.map((id) => ({ id, label: id })),
    ...(text(body.current) ? { current: text(body.current) } : {}),
  };
}

/** `GET /api/v1/tabs/{id}/model-rows` — the rows the tab's CLI build's own
 * model picker drew last time (`services::model_rows`), for the model sheet to
 * list while the session draws its picker. `409 not_this_machine` for a tab
 * whose CLI runs elsewhere. */
export function getModelRows(tabId: string): Promise<ModelRows> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/model-rows`);
}

/** `POST /api/v1/tabs/{id}/model-rows` — keep the rows just read off the
 * tab's live model picker for its CLI build. */
export function rememberModelRows(tabId: string, rows: ModelRows): Promise<{ kept: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/model-rows`, { method: "POST", body: JSON.stringify(rows) });
}

/** `POST /api/v1/tabs/{id}/assistant-model` — switch the chat to that model:
 * the desktop restarts its CLI on it and resumes the conversation (so the wait
 * is `WORKTREE_MOVE_TIMEOUT`'s). `409 tab_busy` while the chat is at work. */
export function switchAssistantModel(tabId: string, model: string): Promise<{ switched: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/assistant-model`, { method: "POST", body: JSON.stringify({ model }) }, WORKTREE_MOVE_TIMEOUT);
}

/** Past the sidecar's own 20 s wait on the desktop's move
 * (`DesktopRequest::response_timeout`), which stops the old CLI first. */
const WORKTREE_MOVE_TIMEOUT = 25_000;

/** `POST /api/v1/tabs/{id}/undo-clear` — take back this agent tab's last
 * `/clear`: the desktop types the resume of the conversation it ended (the
 * session id never comes here). `409 nothing_to_undo` once the session has
 * moved on. A bridge call, so it needs desktop Tabtivity open. */
export function undoClear(tabId: string): Promise<{ undone: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/undo-clear`, { method: "POST" });
}

/** One earlier conversation of an agent tab's folder, for the resume sheet:
 * an opaque id, its first prompt (`title`), its last when that is another,
 * when it started (ISO) and was last written (epoch ms), and whether it is
 * the chat the tab is in. No session id or path crosses. */
export interface EarlierChat { id: string; title: string; last?: string; started?: string; updated: number; current: boolean }
export interface EarlierChats { supported: boolean; chats: EarlierChat[]; next?: number }

/** `GET /api/v1/tabs/{id}/chats?offset=` — a page of the folder's earlier
 * chats, newest first, as the desktop Reader's Resume menu lists them.
 * `next` is where the following page starts. `409 remote_tab` /
 * `chats_unsupported` for a tab the desktop resumes none in, `503
 * desktop_unavailable` with no window. */
export async function getTabChats(tabId: string, offset = 0, signal?: AbortSignal): Promise<EarlierChats> {
  const body = await api<Partial<EarlierChats>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/chats${offset > 0 ? `?offset=${offset}` : ""}`, signal ? { signal } : undefined, CHATS_TIMEOUT);
  const chats = Array.isArray(body.chats) ? body.chats.filter((chat): chat is EarlierChat =>
    !!chat && typeof chat.id === "string" && typeof chat.title === "string") : [];
  return { supported: body.supported === true, chats, ...(typeof body.next === "number" ? { next: body.next } : {}) };
}

/** Past the sidecar's 15 s wait on a page of chats. */
const CHATS_TIMEOUT = 20_000;
/** Past the sidecar's 25 s wait on a resume (a relaunch waits out the CLI). */
const RESUME_CHAT_TIMEOUT = 30_000;

/** `POST /api/v1/tabs/{id}/resume-chat` — take the tab onto an earlier chat,
 * named by the id `getTabChats` listed or by the words of a `/resume <words>`
 * (`{ query }`), as the desktop Reader's Resume does. `409 tab_busy` while
 * the agent works, `409 chat_ambiguous` when the words name several chats,
 * `409 chat_current` for the chat it is in, `404 chat_not_found`. */
export function resumeTabChat(tabId: string, pick: { chat: string } | { query: string }): Promise<{ resumed: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/resume-chat`, { method: "POST", body: JSON.stringify(pick) }, RESUME_CHAT_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/sign-in-callback` — the address the phone's
 * browser ended on after an agent's sign-in redirected it to `localhost`,
 * for the desktop to deliver to the CLI waiting there. The sidecar does it
 * itself, so this works with the desktop window closed. */
export function finishSignIn(tabId: string, url: string): Promise<{ delivered: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/sign-in-callback`, { method: "POST", body: JSON.stringify({ url }) }, SIGN_IN_CALLBACK_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/sign-in` — a sign-in tab for the CLI this agent
 * tab runs, beside it; the desktop picks the login command from the tab's
 * own. `alternate` asks for the CLI's other way in. */
export function openSignInTab(tabId: string, alternate: boolean, idempotencyKey: string): Promise<{ tab: TabRow }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/sign-in`, { method: "POST", body: JSON.stringify({ alternate, idempotency_key: idempotencyKey }) }, TAB_CREATE_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/teleport` — the session this cloud tab started,
 * pulled onto the desktop as a new agent tab in a fresh linked worktree
 * (Claude's `--teleport <session>`); `session` is the id the tab printed. */
export function openTeleportTab(tabId: string, session: string, idempotencyKey: string): Promise<{ tab: TabRow }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/teleport`, { method: "POST", body: JSON.stringify({ session, idempotency_key: idempotencyKey }) }, TAB_CREATE_TIMEOUT);
}

/** Which side of the anchor tab a dragged row lands on — the desktop's own
 * `reorderTabInScope` vocabulary, so both surfaces mean one thing by a drop. */
export type TabPlace = "before" | "after";

/** `PUT /api/v1/tabs/{id}/order` — move one tab next to another inside the same
 * project, the phone's half of the desktop Agents view's drag reorder. Both
 * tabs are named by their opaque ids; the answer is the project's tab ids in
 * the order the desktop now holds them, which is what the list reconciles
 * against after having rearranged itself on the drop. A bridge call, so it
 * needs desktop Tabtivity open. */
export function reorderTab(tabId: string, anchorId: string, place: TabPlace): Promise<{ tabs?: string[] }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/order`, {
    method: "PUT",
    body: JSON.stringify({ anchor: anchorId, place }),
  });
}

/** `DELETE /api/v1/tabs/{id}` — close one tab, agent or shell. Closing is the
 * desktop's own ×: the tab leaves the Tabtivity window, and the session behind it
 * keeps running and stays reattachable from the desktop's Sessions view. Like
 * the rename above it is a bridge call, so it needs desktop Tabtivity open. */
export function closeTab(tabId: string): Promise<{ closed: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}`, { method: "DELETE" });
}

/** The longest name a new project may have, in characters
 * (`projects::PHONE_PROJECT_NAME_MAX`). */
export const MAX_PROJECT_NAME = 80;

/** The folder a new project's name becomes inside the projects folder: the
 * backend's `sanitize_name`, so the sheet can show it before anything is sent. */
export function projectFolderName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").split("-").filter(Boolean).join("-");
}

/** `POST /api/v1/projects` — a new, empty project on the desktop, made from
 * its name alone: always a folder in the projects folder, never an import,
 * and open to this phone only. Works with the desktop window closed. Refusals:
 * `invalid_name`, `project_exists` (409), `mobile_unavailable` (503). */
export function createProject(name: string): Promise<{ project: ProjectRow }> {
  return api("/api/v1/projects", { method: "POST", body: JSON.stringify({ name }) });
}

/** `POST /api/v1/projects/{id}/tabs/reopen` — bring back a closed agent tab
 * (the newest, or the one `closedId` names) on the desktop, resuming its
 * conversation, as the desktop's own "Reopen closed agent tab" does. Answers
 * with the reopened tab's row; `409 nothing_to_reopen` once it is gone. */
export function reopenTab(projectId: string, closedId?: string): Promise<{ tab: TabRow }> {
  return api(`/api/v1/projects/${encodeURIComponent(projectId)}/tabs/reopen`, {
    method: "POST",
    body: JSON.stringify(closedId ? { closed_id: closedId } : {}),
  }, TAB_CREATE_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/archive` — put one tab into its project's archive,
 * as the desktop's tab menu Archive does: it is kept there and ends. Needs
 * desktop Tabtivity open (`503 desktop_unavailable`). */
export function archiveTab(tabId: string): Promise<{ archived: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/archive`, { method: "POST" });
}

/** `POST /api/v1/projects/{id}/tabs/archived/{archiveId}/restore` — bring an
 * archived tab back in the desktop window. Answers with the tab's row when it
 * came back as a terminal this phone can open, `{ on_desktop: true }` when it
 * opened on the desktop only; `409 nothing_to_restore` once it is gone, `503
 * desktop_unavailable` with no window. */
export function restoreArchivedTab(projectId: string, archiveId: string): Promise<{ tab?: TabRow; on_desktop?: boolean }> {
  return api(`/api/v1/projects/${encodeURIComponent(projectId)}/tabs/archived/${encodeURIComponent(archiveId)}/restore`, {
    method: "POST",
  }, TAB_CREATE_TIMEOUT);
}

const schedulePath = (tabId: string) => `/api/v1/tabs/${encodeURIComponent(tabId)}/schedules`;

export function getSchedules(tabId: string): Promise<ScheduledPromptList> {
  return api(schedulePath(tabId));
}

export function createSchedule(tabId: string, schedule: ScheduledPromptInput): Promise<ScheduledPromptList> {
  return reloadIfApplied(api(schedulePath(tabId), { method: "POST", body: JSON.stringify(schedule) }), () => getSchedules(tabId));
}

export function updateSchedule(tabId: string, scheduleId: string, schedule: ScheduledPromptInput): Promise<ScheduledPromptList> {
  return reloadIfApplied(api(`${schedulePath(tabId)}/${encodeURIComponent(scheduleId)}`, {
    method: "PUT",
    body: JSON.stringify(schedule),
  }), () => getSchedules(tabId));
}

export function deleteSchedule(tabId: string, scheduleId: string): Promise<ScheduledPromptList> {
  return reloadIfApplied(api(`${schedulePath(tabId)}/${encodeURIComponent(scheduleId)}`, { method: "DELETE" }), () => getSchedules(tabId));
}

/** What one agent CLI answered when asked about its own quota. `raw` is the
 * panel as the CLI printed it — the sheet's Terminal half shows exactly that,
 * and `shared/usageReport.ts` is the only thing that parses it. */
export interface AgentUsagePanel { label: string; supported: boolean; raw?: string; error?: string; cached: boolean; readAt?: number }
/** Today's counters for the tab's project, at the grain the desktop records
 * them: `prompts` is this agent's, the other three are the project's — every
 * agent tab in it — which is what the sheet's wording says. */
export interface AgentTally { prompts: number; worked_s: number; decisions: number; done: number }
export interface AgentStatusReport {
  state: AgentStatus | "idle";
  label: string;
  agent?: string;
  project: string;
  today: AgentTally;
  usage: AgentUsagePanel;
}

/** Reading the usage panel may run the agent's CLI once on the desktop, which
 * is slower than any other control call — its own deadline, above the desktop's
 * (20s) and the CLI's (15s), so a slow answer arrives rather than being cut. */
const STATUS_TIMEOUT = 30_000;

/** `GET /api/v1/tabs/{id}/status` — the composer's status chip. `refresh` asks
 * the desktop to run the CLI again instead of answering from its short-lived
 * cache; the desktop applies its own floor to that, so holding the button down
 * cannot spawn a process per tap. */
export async function getAgentStatus(tabId: string, refresh = false): Promise<AgentStatusReport> {
  const query = refresh ? "?refresh=1" : "";
  const { report } = await api<{ report: AgentStatusReport }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/status${query}`,
    undefined,
    STATUS_TIMEOUT,
  );
  return report;
}

/** A question the agent asked, as answered: its rows, the ones the answer
 * took marked, and the answer itself — absent when it was turned down. A
 * `blocking` entry's questions are still waiting, with no answer. */
export interface AskedQuestion {
  header?: string;
  question: string;
  /** Several rows may be ticked (Claude's `multiSelect`); absent when not. */
  multiSelect?: boolean;
  options?: {
    label: string;
    description?: string;
    /** The sample shown beside the row, line breaks kept (bounded by the
     * desktop). Preformatted text, never markdown. */
    preview?: string;
    chosen?: boolean;
  }[];
  answer?: string;
}

/** One turn of an agent tab's stored conversation, as the desktop reads it
 * off the CLI's own transcript (`services::agent_transcript`). An `agent`
 * entry is a subagent the agent spawned: `text` is what it was sent to do,
 * `role` its kind, and `subagent` the handle that reads its own conversation
 * (`getTranscript`) — absent until its CLI has recorded where that lives. */
/** What one tool call of a local-model turn came to: every field only where
 * the CLI's record says it. */
export interface StepFacts {
  /** How long it ran (ms). */
  ms?: number;
  /** The lines an edit or write added and removed. */
  added?: number;
  removed?: number;
  /** An edit or write that made a new file, where the CLI's record says so. */
  created?: boolean;
  /** A search's hits (matches, or the files a glob listed). */
  matches?: number;
  /** A shell call's exit code. */
  exit?: number;
  /** A to-do update: how many of how many are done. */
  done?: number;
  total?: number;
  /** A shell call's command line, one line, cut. */
  command?: string;
  /** A few lines it gave back: a shell's output tail, a search's first hits,
   * the error it ended in. */
  detail?: string;
  /** On the first step a read kept of a long run: the earlier calls of that
   * run it left out. */
  dropped?: number;
  /** On a step whose `detail` is not all it gave back: the CLI's call id the
   * desktop Chat reads the whole output by (`agent_tab_step_output`). Never
   * on the phone's reads. */
  full?: string;
  /** A message to another tab (`tabs_send`): where it went, `all` for every
   * tab, else the tab's label. */
  to?: string;
}

/** What `agent_tab_step_output` answers: a call's whole output, or its last
 * 512 KiB when `cut`. */
export interface StepOutput {
  text: string;
  cut: boolean;
}

export interface TranscriptEntry {
  /** `interrupted`: the user cut the turn off; `text` is the CLI's own words.
   * `thinking`: the model's reasoning where the CLI writes it out (a
   * local-model OpenCode tab, Claude, Codex's summaries), only in the chats'
   * read (`agent_tab_transcript`'s `thinking`), drawn folded.
   * `step`: one tool call of that same read — `role` the tool in OpenCode's
   * vocabulary (`read`, `edit`, `bash`, …), `text` what it worked on (a
   * project-relative path, a pattern, a shell call's description or first
   * command line — masked on the phone), `running`/`error` its state. */
  kind: "prompt" | "answer" | "agent" | "interrupted" | "thinking" | "step";
  text: string;
  /** On a slash-command `prompt`: what it left set, as the CLI confirmed it
   * (Claude's `/model` → `Fable 5.2`, `/effort` → `high`). */
  setting?: string;
  /** On the final `answer` of a Claude turn that ran on another model than the
   * turn before it (an API id): the quiet chip. Absent on every other entry,
   * and where a `/model` divider already says the switch. */
  model?: string;
  at?: string;
  cut?: boolean;
  subagent?: string;
  role?: string;
  /** On an `answer`: the plan the agent put up for approval (Claude's
   * `ExitPlanMode`), set apart from its ordinary answers. */
  plan?: boolean;
  /** On an `answer`: the questions the agent asked (Claude's
   * `AskUserQuestion`), with the answers they got. One still waiting is the
   * last entry, marked `blocking`. `text` says the same plainly. */
  questions?: AskedQuestion[];
  /** On an `answer` with `questions`: still waiting for the reply — Codex's
   * async question, written when asked while the agent works on. */
  asking?: boolean;
  /** On an `answer` with `questions`: the agent is blocked on this question
   * on its own screen (Claude's `AskUserQuestion` call with no result yet).
   * The live card shows it, so the chat must leave the entry out; it is the
   * ordinary answered (or declined) card once the mark is gone. Not `asking`
   * (Codex's queue). */
  blocking?: boolean;
  /** On an `agent`: it has not reported back yet (Claude's spawn call has
   * no result in the transcript). On a `step`: the call has no result yet. */
  running?: boolean;
  /** On a `step`: the tool call ended in an error. */
  error?: boolean;
  /** On a `step`: what the call came to, where its store says
   * (`opencode_store::step_facts`); on the phone its command and detail come
   * masked (`mask_steps`). */
  step?: StepFacts;
  /** On an `agent`: it has reported back (Claude's spawn call has its
   * result, or — sent to the background — its task notification came).
   * Absent where the CLI's record does not say. */
  finished?: boolean;
  /** On an `agent`: it runs in the background (Claude's async launch), at
   * work while the session's own turn may be over. */
  background?: boolean;
  /** On an `agent`: a Claude `Workflow` run, not one subagent — its handle
   * opens the run's agents as entries, and nothing can be typed to it. */
  workflow?: boolean;
  /** On an `agent`: a helper the tab asked for (`tabs_helper`): a session of
   * another CLI or model that is no tab, read through its own CLI. It takes
   * words on the desktop only. */
  helper?: boolean;
  /** On a `helper`: its turn waits on the user's decision (its CLI's own hook
   * said so). Absent when it does not or its CLI reports no turn state. */
  decision?: boolean;
  /** On an `agent`: the linked worktree it works in (Claude's
   * `isolation: "worktree"`, or the one the session was in when it spawned
   * it); absent in the project folder's own checkout. */
  worktree?: TabWorktree;
  /** Phone-only, never on the wire: a prompt sent from here that the session
   * has not recorded yet (`terminal/pendingPrompts`), by its id — and whether
   * the link failed to deliver it, or is trying again. */
  pending?: number;
  failed?: boolean;
  retrying?: boolean;
  /** Phone-only: a pending prompt the desktop still holds for the agent's
   * next idle point, which the reader can still edit. */
  held?: boolean;
  /** Phone-only: a pending prompt the desktop holds and has not typed yet —
   * it waits at the chat's end, below the agent at work. */
  queued?: boolean;
  /** Phone-only: when a pending prompt left this phone (its bubble's time;
   * `at` on it is only its place). */
  sentAt?: string;
}
export interface SessionTranscript {
  available: boolean;
  /** Why not, when unavailable: `unsupported`, `no_session`, `no_transcript`,
   * `no_subagent`, `read_failed`. */
  reason?: string;
  /** Hand back on the next read to be answered `unchanged`. */
  version?: string;
  unchanged?: boolean;
  entries: TranscriptEntry[];
  /** Earlier turns exist that this answer does not carry. */
  truncated: boolean;
  /** How many subagents only those earlier turns hold — the Subagents
   * index counts them with the ones it lists. */
  agentsEarlier?: number;
  /** The prompt the oldest entry answers, when the entry limit left it out:
   * the Reader pins it over a turn that opens on its answers. */
  cutPrompt?: TranscriptEntry;
  /** How many of the session's subagents are at work right now, the ones
   * the answer leaves out included; absent at zero and on a CLI whose record
   * does not say (only Claude's does). */
  runningAgents?: number;
  /** The session's own usage figures, where its transcript records them
   *  (Codex's rollout does; Claude's does not). */
  usage?: SessionUsage;
  /** The model its newest record names, as an API id — a subagent's own. */
  model?: string;
  /** The reasoning effort its newest record names (`high`) — Claude's
   * answers and `/effort`, Codex's turn context. */
  effort?: string;
  /** The tokens its newest request carried (context plus answer), the count
   * Claude Code's own subagent row shows — read off a subagent's own file. */
  tokens?: number;
  /** The shells the agent is running now — Claude's `Bash` calls still
   * without a result, and background ones still running. The phone's API
   * masks each `command` and `description` (`services::mobile_control::shell_mask`). */
  shells?: RunningShell[];
  /** The other tool calls (not `Bash`: those are `shells`) the agent has made
   * since the last prompt that have no result yet, oldest first — a permission
   * dialog's subject while the agent waits on a decision. The phone's API
   * masks each `subject` (a path project-relative or its leaf, a URL its host
   * only, anything else dropped). */
  waitingTools?: WaitingTool[];
  /** Desktop Reader only (the phone's API strips it): every shell call the
   * read covers, running or done, oldest first — the Reader's Data tab lists
   * them. Bounded to the newest few hundred. */
  shellsRun?: RunningShell[];
  /** Desktop Reader only (the phone's API strips it): the newest `/context`
   * card Claude printed, colour codes stripped. */
  contextCard?: string;
  /** Desktop Reader only: the read named a watch id and the backend armed
   * it, so a change will be announced (`lib/agents/transcriptWatch`). */
  watched?: boolean;
}

/** A tool call with no result yet (`SessionTranscript.waitingTools`). */
export interface WaitingTool {
  /** The tool: `Edit`, `Write`, `WebFetch`, … */
  name: string;
  /** What it works on: a file path (`Edit`, `Write`, `MultiEdit`,
   * `NotebookEdit`) or a URL (`WebFetch`); absent for any other tool. */
  subject?: string;
  at?: string;
}

/** A shell command the agent started and is waiting on. The phone's API
 * sends a masked `command` (the tab's folders project-relative, other host
 * paths cut to their leaf, secrets hidden); the desktop's Reader sees it whole. */
export interface RunningShell {
  command: string;
  description?: string;
  at?: string;
  /** The command was cut at the desktop's bound. */
  cut?: boolean;
  /** Sent to the background: it can run on past the turn. */
  background?: boolean;
}

/** One rate-limit window of a stored session: percent used, and the reset in
 *  Unix seconds. */
export interface SessionUsageWindow { used: number; resetsAt?: number }
export interface SessionUsage {
  /** Percent of the context window left. */
  contextLeft?: number;
  session?: SessionUsageWindow;
  week?: SessionUsageWindow;
  /** The prompt cache the newest answer left (`agent_transcript::PromptCache`):
   *  when it came back, how long the provider keeps the cache, and the tokens
   *  the next message re-caches once that has run out. */
  cache?: { lastAtMs: number; ttlSecs: number; contextTokens: number };
}

/** `GET /api/v1/tabs/{id}/transcript` — the Focus view's stored-session feed.
 * `version` is what the last answer carried: while the transcript file has
 * not moved the desktop answers `unchanged` and no turns cross the link, which
 * is what makes polling it while the agent works affordable on cellular.
 * `subagent`, the handle on an `agent` entry, reads that subagent's own
 * conversation instead. */
export async function getTranscript(tabId: string, version?: string, limit?: number, signal?: AbortSignal, subagent?: string): Promise<SessionTranscript> {
  const query = new URLSearchParams();
  if (version) query.set("version", version);
  if (limit) query.set("limit", String(limit));
  if (subagent) query.set("subagent", subagent);
  const suffix = query.size > 0 ? `?${query}` : "";
  const { transcript } = await api<{ transcript: SessionTranscript }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/transcript${suffix}`,
    { signal },
  );
  return transcript;
}

/** How long a `final` next-prompt request may take: a cold model run. */
const NEXT_PROMPT_TIMEOUT = 30_000;

/** `GET /api/v1/tabs/{id}/next-prompt` — the desktop's local model's guess at
 * the reader's next message for the tab's ended turn (`warm` feeds it the turn
 * so far while the agent works, answering no text). Plain text only: no turn
 * key, ids or paths cross. Every failure is a `status`; the route itself
 * failing is the caller's to catch. */
export async function getNextPrompt(tabId: string, phase: NextPromptPhase, signal?: AbortSignal): Promise<NextPromptAnswer> {
  return api<NextPromptAnswer>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/next-prompt?phase=${phase}`,
    { signal },
    phase === "final" ? NEXT_PROMPT_TIMEOUT : REQUEST_TIMEOUT,
  );
}

/** How long a completion may take: one short run, the turn already read. */
const COMPLETE_PROMPT_TIMEOUT = 20_000;

/** `POST /api/v1/tabs/{id}/next-prompt` — how `draft`, the prompt being
 * typed, goes on, by the desktop's local model: `text` is what to append.
 * The draft goes to the desktop's own Ollama and nowhere else. Every failure
 * is a `status`. */
export async function completePrompt(tabId: string, draft: string, signal?: AbortSignal): Promise<NextPromptAnswer> {
  return api<NextPromptAnswer>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/next-prompt`,
    { method: "POST", body: JSON.stringify({ draft }), signal },
    COMPLETE_PROMPT_TIMEOUT,
  );
}

/** `POST …/mail/folders/{folder}/messages/{message}/complete` — how `draft`, the
 * reply being typed, goes on, by the desktop's local Mail model, asked through
 * the open desktop window (no window: `unavailable`, never an error). The
 * opaque folder and message ids and the page `offset` are the reply route's;
 * `text` is what to append. Every failure is a `status`. */
export function completeMailReply(folderId: string, messageId: string, offset: number, draft: string, signal?: AbortSignal): Promise<MailCompleteAnswer> {
  return api<MailCompleteAnswer>(
    `/api/v1/mail/folders/${encodeURIComponent(folderId)}/messages/${encodeURIComponent(messageId)}/complete`,
    { method: "POST", body: JSON.stringify({ draft, offset }), signal },
    MAIL_COMPLETE_TIMEOUT,
  );
}

/** The same route with `warm: true`: the desktop feeds the model the mail being
 * answered ahead of the first keystroke. Answers `warmed` at once. */
export function warmMailReply(folderId: string, messageId: string, offset: number): Promise<MailCompleteAnswer> {
  return api<MailCompleteAnswer>(
    `/api/v1/mail/folders/${encodeURIComponent(folderId)}/messages/${encodeURIComponent(messageId)}/complete`,
    { method: "POST", body: JSON.stringify({ warm: true, offset }) },
    MAIL_COMPLETE_TIMEOUT,
  );
}

/** One file the chat changed that git still lists as changed. `path` is
 * relative to its checkout; `worktree` names a linked worktree (or a box
 * member's folder) it is in, never by path. */
export interface UncommittedFile {
  path: string;
  status: "modified" | "added" | "deleted";
  worktree?: { label: string; branch?: string };
}
/** What the chat changed and has not committed: a floor — an edit made
 * through a shell command is not in the CLI's record. `available: false` for
 * a CLI whose edits are not read, a remote project, or git not answering. */
export interface ChatUncommitted {
  available: boolean;
  reason?: string;
  files: UncommittedFile[];
  total: number;
}

/** `GET /api/v1/tabs/{id}/uncommitted` — the Commit chip's count. A host
 * older than the route answers a bodiless 404: `null`, and the chip shows no
 * count. */
export async function getUncommitted(tabId: string, signal?: AbortSignal): Promise<ChatUncommitted | null> {
  try {
    return await api<ChatUncommitted>(`/api/v1/tabs/${encodeURIComponent(tabId)}/uncommitted`, { signal });
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && reason.code === "request_failed") return null;
    throw reason;
  }
}

/** One file one call of the chat changed, as the diff its CLI recorded:
 * unified-diff hunks, each opened by its `@@` line. `path` (and `moved_to`)
 * is relative to its checkout; `worktree` names a linked worktree (or a box
 * member's folder) it is in, never by path. */
export interface ChatChange {
  path: string;
  worktree?: TabWorktree;
  kind: "edit" | "add" | "delete" | "write";
  diff: string;
  added: number;
  removed: number;
  at?: string;
  cut?: boolean;
  moved_to?: string;
  /** Recorded around a shell command, not by an editing tool: another
   * process's edit made meanwhile can be in it. */
  shell?: boolean;
  /** The shell command does not name the file: most likely another process's
   * edit. The Files list leaves it out; Diffs lists it. */
  unnamed?: boolean;
  /** The file as the library rows it now, to open it by; absent for one the
   * library would not list: deleted since, in a worktree, a box's. */
  file?: PhoneMarkupFile;
}
/** The Diffs view's feed. `outside` counts changes to files in no checkout
 * of the project (left out). `available: false` with `reason` — `files_off`
 * while the desktop's "Project files on the phone" switch is off. */
export interface ChatChanges {
  available: boolean;
  reason?: string;
  version?: string;
  unchanged?: boolean;
  changes: ChatChange[];
  truncated: boolean;
  outside?: number;
}

/** `GET /api/v1/tabs/{id}/changes` — the diffs the chat (or `subagent`'s
 * conversation) recorded; `version` as `getTranscript`'s. The route sits
 * behind the "Project files on the phone" switch: refused as `files_off`, it
 * answers unavailable with that reason; a host older than the route (a
 * bodiless 404) as `unsupported`. `filesOnly` asks for that many of the newest
 * changes with their diff text left out, for a list of the files alone. */
export async function getChanges(tabId: string, version?: string, subagent?: string, signal?: AbortSignal, filesOnly?: number): Promise<ChatChanges> {
  const query = new URLSearchParams();
  if (version) query.set("version", version);
  if (subagent) query.set("subagent", subagent);
  if (filesOnly) {
    query.set("files", "1");
    query.set("limit", String(filesOnly));
  }
  const suffix = query.size > 0 ? `?${query}` : "";
  try {
    const body = await api<Partial<ChatChanges>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/changes${suffix}`, { signal });
    return { ...body, available: body.available === true, changes: body.changes ?? [], truncated: body.truncated === true };
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && (reason.code === "files_off" || reason.code === "request_failed")) {
      return { available: false, reason: reason.code === "files_off" ? "files_off" : "unsupported", changes: [], truncated: false };
    }
    throw reason;
  }
}

/** `GET /api/v1/tabs/{id}/named-files` — the project files among `paths` (the
 * path-shaped words of the chat's answers), as the library rows them, each
 * with the words that named it; a path that names none is left out. Refused
 * while "Project files on the phone" is off. */
export async function describeNamedFiles(tabId: string, paths: readonly string[], signal?: AbortSignal): Promise<{ path: string; file: PhoneMarkupFile }[]> {
  const query = new URLSearchParams({ paths: paths.join("\n") });
  const { files } = await api<{ files?: { path: string; file: PhoneMarkupFile }[] }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/named-files?${query}`, { signal });
  return Array.isArray(files) ? files : [];
}

/** `GET /api/v1/tabs/{id}/artifact` — the text of a document an Antigravity
 * chat linked from an answer (`target`, the link as written), read from that
 * chat's own folder on the desktop; null when it names none. Refused while
 * "Project files on the phone" is off. */
export async function getArtifact(tabId: string, target: string, signal?: AbortSignal): Promise<{ name: string; text: string } | null> {
  const query = new URLSearchParams({ target });
  try {
    const { artifact } = await api<{ artifact?: { name: string; text: string } }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/artifact?${query}`, { signal });
    return artifact && typeof artifact.text === "string" ? artifact : null;
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "artifact_not_found") return null;
    throw reason;
  }
}

/** A file the phone dropped into the tab's project inbox. `reference` is
 * project-relative (`.tabtivity/inbox/<file>`) — the one path shape that crosses
 * this boundary, because it carries no host component and is exactly what the
 * agent needs after an `@`. */
export interface InboxAttachment { name: string; reference: string; size: number }
/** Mirrors the desktop's `inbox::MAX_INBOX_FILE`; checked here first so an
 * oversized pick fails before any bytes leave the phone. */
export const MAX_INBOX_FILE = 24 * 1024 * 1024;
/** The largest file the phone fetches whole into its memory (Share), and the
 * largest a drop box or a remote host hands over whole
 * (`outbox::MAX_OUTBOX_FILE`, `host_files::read_on`); past it the remote
 * side's raw route answers `file_too_large` unless asked for a range. This
 * computer's files stream with no cap (`serve::from_file`). A longer text is
 * answered with its head. */
export const MAX_VIEW_FILE = 24 * 1024 * 1024;
/** The largest picture or PDF of this computer's the viewer draws: the file
 * streams, but an `<img>` or pdf.js holds the whole of it in the phone. */
export const MAX_LOCAL_VIEW = 200 * 1024 * 1024;

/** A film or a sound: played by the phone's own player, which asks for
 * ranges, so it streams from either side whatever its size. */
export const isMedia = (kind: string) => kind.startsWith("video/") || kind.startsWith("audio/");

/** A picture every phone can draw to mark up: not a GIF, and not a HEIC or
 * HEIF, which an Android phone cannot decode. */
export const markablePicture = (kind: string) => kind.startsWith("image/") && !["image/gif", "image/heic", "image/heif"].includes(kind);

/** What the viewer may do with a file from `scope`: `show` it (draw, play,
 * read its head) and `save` it whole. This computer's side streams any size;
 * a remote host or a drop box hands over at most `MAX_VIEW_FILE` whole —
 * though a film or a sound plays from either by ranges. */
export function viewLimits(scope: ViewerScope, kind: string, size: number): { show: boolean; save: boolean } {
  const local = "files" in scope && scope.on !== "host";
  const text = kind.startsWith("text/");
  return {
    show: text || isMedia(kind) || size <= (local ? MAX_LOCAL_VIEW : MAX_VIEW_FILE),
    save: text || local || size <= MAX_VIEW_FILE,
  };
}
/** The `accept` of the fallback `<input>` behind every "a file from this
 * phone" picker (see `pickPhoneFiles`). The wildcards cover every type between
 * them — an unknown file is `application/octet-stream`. An iPhone or iPad
 * gets none: iOS turns `accept` into file types and knows no type for
 * `application/*` or `text/*`, so its Files picker would grey out everything
 * but media, while a bare input there already offers every file. */
export function phoneFileAccept(device = appleTouchDevice()): string | undefined {
  return device ? undefined : "application/*,text/*,image/*,video/*,audio/*";
}
export const ANY_FILE_ACCEPT = phoneFileAccept();

type OpenFilePicker = (options: { multiple: boolean }) => Promise<Array<{ getFile(): Promise<File> }>>;

/** Opens the phone's own file picker for "a file from this phone" and hands
 * the picks to `onFiles`. Android Chrome routes every `<input type=file>`
 * through a chooser of the camera plus whichever app takes GET_CONTENT — on
 * many phones only the photo picker, so internal storage and the SD card are
 * out of reach whatever the `accept` says. `showOpenFilePicker` launches the
 * system Files picker (OPEN_DOCUMENT) directly. Where it is missing (iOS,
 * older Chrome) or refuses, `fallback` — an `ANY_FILE_ACCEPT` input — is
 * clicked instead. Must run inside the tap that asked for it. */
export function pickPhoneFiles(fallback: HTMLInputElement | null, onFiles: (files: File[]) => void): void {
  const picker = (window as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;
  if (typeof picker !== "function") {
    fallback?.click();
    return;
  }
  let handles: ReturnType<OpenFilePicker>;
  try {
    handles = picker.call(window, { multiple: true });
  } catch {
    fallback?.click();
    return;
  }
  void handles.then(
    (picked) => Promise.all(picked.map((handle) => handle.getFile())).then(onFiles),
    (error: unknown) => {
      // Backing out of the picker is an AbortError — nothing was asked for.
      if (error instanceof DOMException && error.name === "AbortError") return;
      fallback?.click();
    },
  );
}
/** A photo over a cellular link is not a 10-second request. */
const UPLOAD_TIMEOUT = 120_000;

/** `POST /api/v1/tabs/{id}/inbox` — the raw file as the body, its name in the
 * query (a header cannot carry a non-Latin-1 photo-library name). */
const promptsPath = (projectId: string) => `/api/v1/projects/${encodeURIComponent(projectId)}/prompts`;

export function getPrompts(projectId: string): Promise<ProjectPromptList> {
  return api(promptsPath(projectId));
}

export function createPrompt(projectId: string, message: string): Promise<ProjectPromptList> {
  return reloadIfApplied(api(promptsPath(projectId), { method: "POST", body: JSON.stringify({ message }) }), () => getPrompts(projectId));
}

export function updatePrompt(projectId: string, promptId: string, message: string): Promise<ProjectPromptList> {
  return reloadIfApplied(api(`${promptsPath(projectId)}/${encodeURIComponent(promptId)}`, { method: "PUT", body: JSON.stringify({ message }) }), () => getPrompts(projectId));
}

export function deletePrompt(projectId: string, promptId: string): Promise<ProjectPromptList> {
  return reloadIfApplied(api(`${promptsPath(projectId)}/${encodeURIComponent(promptId)}`, { method: "DELETE" }), () => getPrompts(projectId));
}

/** Send-now: the desktop turns the prompt into a one-time schedule at its own
 * current minute for `tabId`, delivered at that tab's next safe idle point. */
export function sendPrompt(projectId: string, promptId: string, tabId: string): Promise<ProjectPromptList> {
  return reloadIfApplied(api(`${promptsPath(projectId)}/${encodeURIComponent(promptId)}/send`, { method: "POST", body: JSON.stringify({ tab_id: tabId }) }), () => getPrompts(projectId));
}

/** One image the desktop offers the composer: the clipboard's image or a
 * recent file of its screenshot/picture folders. `id` is opaque and `source`
 * a folder *label* — the desktop keeps every path. */
export interface DesktopImage {
  id: string;
  name: string;
  source: string;
  size?: number;
  age_secs?: number;
  width?: number;
  height?: number;
}

/** `GET /api/v1/tabs/{id}/desktop-images` — what the desktop would copy into
 * this tab's project inbox. The desktop may probe its clipboard for this,
 * which is bounded on its side. */
export async function listDesktopImages(tabId: string): Promise<DesktopImage[]> {
  const { images } = await api<{ images: DesktopImage[] }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/desktop-images`);
  return images;
}

/** `POST /api/v1/tabs/{id}/desktop-images` — copy one listed image into the
 * project inbox; answers like the phone's own upload, with the reference. */
export async function attachDesktopImage(tabId: string, imageId: string): Promise<InboxAttachment> {
  const { attachment } = await api<{ attachment: InboxAttachment }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/desktop-images`,
    { method: "POST", body: JSON.stringify({ image_id: imageId }) },
    30_000,
  );
  return attachment;
}

/** One picture the agent left for the phone in the project's `.tabtivity/outbox/`
 * (`outbox.rs`) — the mirror of the inbox. `name` is the leaf the desktop
 * validated and the only thing the phone hands back; `kind` is what the
 * bytes say, not the extension; `modified` is unix seconds. */
export interface OutboxFile {
  name: string; kind: string; size: number; modified: number;
  /** `name` without the `YYYYMMDD-HHMMSS-` stamps each send put in front —
   * what it was called when it was sent. Project files have none. */
  original?: string;
  /** Sent by `tabtivity-send` from the tab this listing was read through — the
   * one chat that shows it. Absent otherwise; the gallery lists every file. */
  from_tab?: boolean;
  /** What the file is fetched by when that is not its name: a project file's
   * sealed token (`ProjectFileEntry.token`). Outbox files have none. */
  ref?: string;
  /** An outbox copy's project file — the one `tabtivity-send` copied — sealed
   * as the files drawer rows it. Only while the drawer is switched on, and
   * only for a file it would list: the viewer then reads and marks up that
   * file itself, so its marks are the drawer's (`OutboxViewer`). */
  file_row?: PhoneMarkupFile;
  /** The file has an open markup object: `needs` while a question or ticked
   * marks wait on the reader (`docs/markup_objects_plan.md` §2.5). */
  markup?: "open" | "needs";
}

/** The name a file is shown, saved and shared as: an outbox leaf without the
 * send stamps the desktop put in front (`outbox::sent_name`), else its name.
 * `name` stays what the phone asks for it by. */
export function sentName(file: OutboxFile): string {
  return file.original || file.name;
}

/** Which door onto one project's outbox a read goes through: the session the
 * files were sent from (the Focus screen), or the project itself (the project
 * screen's shelf, which has no tab to name and outlives every closed one).
 * Both answer the same directory — the outbox belongs to the project. */
export type OutboxScope = { tab: string } | { project: string };

function outboxBase(scope: OutboxScope): string {
  return "tab" in scope
    ? `/api/v1/tabs/${encodeURIComponent(scope.tab)}/outbox`
    : `/api/v1/projects/${encodeURIComponent(scope.project)}/outbox`;
}

/** `GET …/outbox` — the files the desktop put out for the phone, newest
 * first. Read from disk by the sidecar, so it answers with the desktop closed
 * too. */
export async function listOutbox(scope: OutboxScope, signal?: AbortSignal): Promise<OutboxFile[]> {
  const { files } = await api<{ files: OutboxFile[] }>(outboxBase(scope), { signal });
  return files;
}

/** The URL an `<img>` loads one outbox image from — same origin, so the
 * session cookie rides along and the CSP's `img-src 'self'` lets it render.
 * `v` names this version of the file (time and size): the sidecar lets the
 * phone keep a versioned picture, so the chat's album, the viewer, its Share
 * and a remounted chat read the bytes over the radio once, and a file
 * rewritten under the same name is a new URL. */
export function outboxFileUrl(scope: OutboxScope, file: Pick<OutboxFile, "name" | "modified" | "size">, download = false): string {
  return `${outboxBase(scope)}/${encodeURIComponent(file.name)}?v=${file.modified}-${file.size}${download ? "&download=1" : ""}`;
}

/** Which side of the file browser: this computer's folder, or (`host`) a
 * remote project's tree on its host. */
export type FilesSide = "here" | "host";

/** Where the full-screen viewer reads a file from: one project's outbox (by
 * its tab or the project), `files` — the project's own tree through the
 * read-only file browser, where a file is fetched by its sealed `ref`, on the
 * remote side with `on: "host"` — or `inbox`, what the phone sent into a
 * tab's project inbox (by the tab). */
export type ViewerScope = OutboxScope | { files: string; on?: "host" } | { inbox: string };

/** The query a file-browser request names its side by: none for this computer. */
const sideQuery = (side: FilesSide | undefined) => side === "host" ? "on=host" : "";

/** The URL a file the phone sent into a tab's project inbox loads from (its
 * leaf, out of the phone's own `@` reference) — same origin, so an `<img>`
 * rides the session cookie as an outbox picture does. */
export function inboxFileUrl(tabId: string, name: string, download = false): string {
  return `/api/v1/tabs/${encodeURIComponent(tabId)}/inbox/${encodeURIComponent(name)}${download ? "?download=1" : ""}`;
}

/** `DELETE …/inbox/{name}` — drop one file the phone sent into the tab's
 * project inbox (a hold on its card → Delete). Only a leaf the inbox would
 * serve goes; the route carries the exact-origin check. */
export async function deleteInboxFile(tabId: string, name: string): Promise<void> {
  await api<{ removed: boolean }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/inbox/${encodeURIComponent(name)}`, { method: "DELETE" });
}

/** `GET …/inbox?names=` — the files among `names` (inbox leaves) the tab's
 * project inbox holds, typed by their bytes on the desktop, in the order
 * asked; a leaf that is gone is simply missing from the answer. */
export async function describeInbox(tabId: string, names: readonly string[], signal?: AbortSignal): Promise<OutboxFile[]> {
  const query = new URLSearchParams({ names: names.join(",") });
  const { files } = await api<{ files?: OutboxFile[] }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/inbox?${query}`, { signal });
  return Array.isArray(files) ? files : [];
}

/** The URL one file loads from, for whichever door `scope` names. */
export function viewerFileUrl(scope: ViewerScope, file: OutboxFile, download = false): string {
  if ("inbox" in scope) return inboxFileUrl(scope.inbox, file.name, download);
  if ("files" in scope) {
    return `/api/v1/projects/${encodeURIComponent(scope.files)}/files/raw?f=${encodeURIComponent(file.ref ?? "")}${download ? "&download=1" : ""}${scope.on === "host" ? "&on=host" : ""}`;
  }
  return outboxFileUrl(scope, file, download);
}

/** Open one of the file URLs above in the browser's own tab (its PDF viewer).
 * From the installed app that tab is a navigation from outside the site, so
 * the `SameSite=Strict` session cookie stays behind and the file answered
 * `authentication_required`; the URL goes out with a short-lived ticket for
 * exactly that file instead (`POST /api/v1/open-ticket`). If none can be had
 * the plain URL still opens — in a browser tab of the site the cookie rides.
 * The installed app on an iPhone or iPad cannot be got back to from there
 * (`openingOutsideStrands`): callers keep the file inside the app instead.
 *
 * Resolves `"host_outdated"` (nothing opened) when the host is too old to mint
 * a ticket: the caller says so where the reader is looking
 * (`mobile.open.hostOutdated`), in place of a browser `alert()`. */
export async function openOutside(url: string): Promise<"opened" | "host_outdated"> {
  let target = url;
  try {
    const minted = await api<{ url?: unknown }>("/api/v1/open-ticket", { method: "POST", body: JSON.stringify({ url }) });
    if (typeof minted.url === "string") target = minted.url;
  } catch (error) {
    // A mobile host older than the ticket route knows the path only as a
    // static GET: a bodiless 405 (or 404). The plain URL would only show the
    // browser `authentication_required` there, so say why instead.
    if (error instanceof ApiError && error.code === "request_failed" && (error.status === 404 || error.status === 405)) {
      return "host_outdated";
    }
  }
  window.open(target, "_blank", "noopener");
  return "opened";
}

/** One row of a project folder (`files.rs`): `token` is a sealed path the
 * phone can only hand back, `kind` is `"dir"` or the media type the file's
 * first bytes announce, `modified` and `created` are unix seconds — `created`
 * missing where the desktop's filesystem keeps no birth time. */
export interface ProjectFileEntry {
  token: string; name: string; kind: string; size: number; modified: number; created?: number; ignored?: boolean
  /** A folder's item count, `MAX_ENTRIES + 1` (501) meaning "500+"; missing = unknown (not counted, or an older host) — never render it as 0. */
  items?: number
  /** The file has an open markup object: `needs` while a question or ticked
   * marks wait on the reader (`docs/markup_objects_plan.md` §2.5). */
  markup?: "open" | "needs"
}
/** `uploads`: whether **Upload here** may add files to this folder — the
 * desktop's "Phone may add files to projects" switch is on and no folder on
 * the way down starts with a dot. An older desktop omits it (no uploads).
 * `remarks`: whether the PDF reader's **Remarks** may write into a PDF of the
 * project ("Phone may write remarks into PDFs"); omitted by an older desktop.
 * `decks`: whether a deck sidecar (`*.tabdeck.json`) of this folder opens as
 * the touch editor — the desktop's deck presenter experiment and the project
 * files are on; omitted by an older desktop and always false on the remote
 * side, where a deck stays its JSON text. Saving it also needs `uploads`. */
export interface ProjectFileListing {
  entries: ProjectFileEntry[]; truncated: boolean; uploads?: boolean; remarks?: boolean; decks?: boolean
  /** git could not say which rows it ignores, so ignored ones sit among the rest. Missing when it could, or from an older desktop. */
  git_unread?: boolean
  /** The project root's catalog docs and the state each is in (the desktop tree's "Project docs" group; names only, in the catalog's order). Root of this computer's side only; missing in any folder, on the remote side, from an older desktop, or when the read timed out — the plain group then. A ghost row is `state === "missing" && creatable`. */
  docs?: DocStatus[]
  /** The rows the desktop side panel hides by ending for this project (its "Hidden by extension" group), by name; the library folds them into Hidden. Missing from an older desktop. */
  hidden_ext?: string[]
}

/** `GET /api/v1/projects/{id}/files[?dir=<token>][&on=host]` — one folder of
 * the project; no `dir` is the project's root. Answers only while the
 * desktop's "Project files on the phone" switch is on (`files_off` else). The
 * remote side (`side` `host`) answers `host_offline` while the desktop holds
 * no connection to the host. */
export async function listProjectFiles(projectId: string, dir: string | undefined, signal?: AbortSignal, side?: FilesSide): Promise<ProjectFileListing> {
  const query = [dir ? `dir=${encodeURIComponent(dir)}` : "", sideQuery(side)].filter(Boolean).join("&");
  return api<ProjectFileListing>(`/api/v1/projects/${encodeURIComponent(projectId)}/files${query ? `?${query}` : ""}`, { signal });
}

/** What looking one file or folder up answers: its row; `null` when it is no
 * longer there; `unlisted` when an older desktop (no `files/entry` route) was
 * asked by listing the folder, which was cut at its cap before the name. */
export type ProjectFileLookup = ProjectFileEntry | null | "unlisted";

/** `GET /api/v1/projects/{id}/files/entry?name=<leaf>[&dir=<token>][&on=host]`
 * — one file or folder of the folder `dir` seals (none: the root), as its
 * listing rows it, without listing the folder: what favorites, recents and
 * Mark up's Reload ask. The same path always carries the same token. An older
 * desktop has no such route (a bodiless 404 or 405): the folder is listed
 * instead, as before. */
export async function lookUpProjectFile(projectId: string, dir: string | undefined, name: string, side?: FilesSide, signal?: AbortSignal): Promise<ProjectFileLookup> {
  const query = [`name=${encodeURIComponent(name)}`, dir ? `dir=${encodeURIComponent(dir)}` : "", sideQuery(side)].filter(Boolean).join("&");
  try {
    const answer = await api<{ entry?: ProjectFileEntry }>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/entry?${query}`, { signal });
    if (!answer.entry?.token) throw new ApiError(200, "malformed_response");
    return answer.entry;
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "file_not_found") return null;
    const olderHost = reason instanceof ApiError && reason.code === "request_failed" && (reason.status === 404 || reason.status === 405);
    if (!olderHost) throw reason;
  }
  const listing = await listProjectFiles(projectId, dir, signal, side);
  return listing.entries.find((entry) => entry.name === name) ?? (listing.truncated ? "unlisted" : null);
}

/** A file or folder whose name matched a search: its row, and the sealed
 * folders from the project root down to its own (empty at the root) — the
 * drawer's trail to stand in when it is opened. */
export interface ProjectFileHit extends ProjectFileEntry { trail: { token: string; name: string }[] }
export interface ProjectFileSearch { hits: ProjectFileHit[]; truncated: boolean }

/** Where a search looks: inside the folder `dir` seals (the whole project
 * without one), and with `ignored` what git ignores too (this computer's side;
 * the host's walk has no git listing to leave things out). An older desktop
 * ignores both. */
export interface FileSearchScope { dir?: string; ignored?: boolean }

/** `GET /api/v1/projects/{id}/files/search?q=<words>[&dir=<token>][&ignored=1]`
 * — the project's files and folders whose names hold every word, any case,
 * the closest first. In a git repo what git ignores is not searched unless
 * `ignored` asks for it. Behind the same switch as the listing. */
export async function searchProjectFiles(projectId: string, query: string, signal?: AbortSignal, side?: FilesSide, scope: FileSearchScope = {}): Promise<ProjectFileSearch> {
  const on = sideQuery(side);
  const params = [
    `q=${encodeURIComponent(query)}`,
    scope.dir ? `dir=${encodeURIComponent(scope.dir)}` : "",
    scope.ignored && !on ? "ignored=1" : "",
    on,
  ].filter(Boolean).join("&");
  return api<ProjectFileSearch>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/search?${params}`, { signal }, on ? HOST_SEARCH_TIMEOUT : undefined);
}

/** `POST /api/v1/projects/{id}/files/upload?name=…[&dir=<token>]` — the
 * drawer's **Upload here**: the raw file as a new file in the folder `dir`
 * names (none: the project root). Add-only: the desktop keeps the phone's
 * name unless it is taken (`name-2.pdf`), and answers the new file's row. */
export async function uploadProjectFile(projectId: string, dir: string | undefined, file: Blob, name: string): Promise<ProjectFileEntry> {
  const folder = dir ? `&dir=${encodeURIComponent(dir)}` : "";
  const [status, body] = await postFile<{ file?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/upload?name=${encodeURIComponent(name)}${folder}`,
    file,
  );
  if (!body?.file?.token) throw new ApiError(status, "malformed_response");
  return body.file;
}

/** The largest file **Upload here** takes from the files library: the desktop
 * stages the body on disk as it arrives (`uploads::MAX_UPLOAD_FILE`). The
 * chat's sends keep `MAX_INBOX_FILE`. */
export const MAX_UPLOAD_FILE = 1024 * 1024 * 1024;

/** `POST /api/v1/projects/{id}/files/folder?name=&dir=` — **New folder** in the
 * folder at `dir` (none: the root), behind the upload switch; answers the new
 * folder's row. A taken name is `already_exists`. */
export async function makeProjectFolder(projectId: string, dir: string | undefined, name: string): Promise<ProjectFileEntry> {
  const folder = dir ? `&dir=${encodeURIComponent(dir)}` : "";
  const body = await api<{ entry?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/folder?name=${encodeURIComponent(name)}${folder}`,
    { method: "POST" },
  );
  if (!body?.entry?.token) throw new ApiError(200, "malformed_response");
  return body.entry;
}

/** `POST /api/v1/projects/{id}/files/docs?name=<leaf>` — a ghost row's
 * **Create**: the catalog doc `name` written into the project root from its
 * template, behind the upload switch; answers the new file's row. A taken name
 * is `already_exists`, one outside the catalog's creatable docs
 * `invalid_request`. Nothing is overwritten and there is no Undo. */
export async function createProjectDoc(projectId: string, name: string): Promise<ProjectFileEntry> {
  const body = await api<{ entry?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/docs?name=${encodeURIComponent(name)}`,
    { method: "POST" },
  );
  if (!body?.entry?.token) throw new ApiError(200, "malformed_response");
  return body.entry;
}

/** `DELETE /api/v1/projects/{id}/files/folder?f=<token>` — Undo of a **New
 * folder**: only one this phone made in the last hour, and only while empty. */
export async function undoProjectFolder(projectId: string, token: string): Promise<void> {
  await api<{ removed: boolean }>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/folder?f=${encodeURIComponent(token)}`, { method: "DELETE" });
}

/** Where **Download as zip** loads the folder at `dir` from (none: the root);
 * same origin, so the download rides the session cookie. */
export function projectFolderZipUrl(projectId: string, dir: string | undefined): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/files/zip${dir ? `?dir=${encodeURIComponent(dir)}` : ""}`;
}

/** Whether the folder at `dir` can be zipped (`folder_too_large` thrown when
 * not): asked before the download, which could otherwise only save the
 * refusal. `skipped` counts the files left out for a name that is unsafe to
 * write into a zip (backslash, control character, leading `-` or `~`). */
export async function checkProjectFolderZip(projectId: string, dir: string | undefined): Promise<{ files: number; bytes: number; skipped?: number }> {
  const url = projectFolderZipUrl(projectId, dir);
  return api<{ files: number; bytes: number; skipped?: number }>(`${url}${url.includes("?") ? "&" : "?"}check=1`);
}

/** `DELETE /api/v1/projects/{id}/files/upload?f=<token>` — Undo of an
 * upload: the desktop deletes the file only while it is one this feature
 * wrote and still unchanged (`file_not_found` else). */
export async function undoProjectUpload(projectId: string, token: string): Promise<void> {
  await api<{ undone: boolean }>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/upload?f=${encodeURIComponent(token)}`, { method: "DELETE" });
}

/** A file looked up again (`lookUpProjectFile`) as the viewer takes it:
 * `null` when it is gone, is a folder now, or could not be found unlisted. */
export async function lookUpFileRow(projectId: string, folder: string | undefined, name: string, side?: FilesSide): Promise<ProjectFileEntry | null> {
  const found = await lookUpProjectFile(projectId, folder, name, side);
  return found && found !== "unlisted" && found.kind !== "dir" ? found : null;
}

/** Mark up's Reload for a project file opened by its sealed row rather than
 * from the drawer (the Focus banner's question, an outbox copy's origin):
 * the file looked up again in its folder (`folder`, the row's token; none at
 * the root), for its fresh token, size and time — `null` when it is gone. */
export function refreshProjectFile(projectId: string, folder: string | undefined): (file: OutboxFile) => Promise<OutboxFile | null> {
  return async (file) => {
    const entry = await lookUpFileRow(projectId, folder, file.name);
    return entry ? { name: entry.name, kind: entry.kind, size: entry.size, modified: entry.modified, ref: entry.token } : null;
  };
}

/** One page of **Remarks**' marks, in the page's displayed units (the
 * markup layer's own): highlights (`box`) and notes (`text`) only. */
export interface RemarksPageBody { n: number; size: [number, number]; marks: Mark[] }

/** `POST /api/v1/projects/{id}/files/remarks?f=<token>` — the PDF reader's
 * **Remarks → Save into PDF**: the remarks go into the project PDF itself, appended as
 * the desktop's own remarks are kept (`remarks.rs`). `size` and `modified`
 * are the file as the phone opened it; a PDF changed since is refused with
 * `409 file_changed`, the switch off with `remarks_off`. Answers the file's
 * fresh row. */
export async function saveRemarks(projectId: string, token: string, body: { size: number; modified: number; pages: RemarksPageBody[] }): Promise<ProjectFileEntry> {
  const answer = await api<{ file?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/remarks?f=${encodeURIComponent(token)}`,
    { method: "POST", body: JSON.stringify(body) },
    MARKUP_TIMEOUT,
  );
  if (!answer.file?.token) throw new ApiError(200, "malformed_response");
  return answer.file;
}

/** `GET /api/v1/projects/{id}/files/deck?f=<token>` — a deck sidecar and what
 * it draws (`deck.rs`). `text` is the file as written (the phone parses it
 * with `parseDeck`); `version` is the SHA-256 hex of those bytes, which
 * `saveDeckFile` hands back so the desktop saves only over the file the phone
 * read. `base` is the base PDF's files row (null: none, not a PDF, or not
 * found) and `assets` the images the deck's objects draw, keyed by the `src`
 * the deck wrote — both are ordinary rows the phone loads through
 * `viewerFileUrl`, never paths. Errors (`ApiError.code`): `files_off`,
 * `project_not_found`, `files_unavailable`, `decks_off` (the experiment is off
 * on the desktop), `file_not_found`, `unsupported` (not a deck's name; 415),
 * `file_too_large` (over 4 MiB; 413 — show the text view), `timeout`. */
export interface DeckFileRead {
  text: string; version: string; base: ProjectFileEntry | null; assets: Record<string, ProjectFileEntry>
}
export async function readDeckFile(projectId: string, token: string, signal?: AbortSignal): Promise<DeckFileRead> {
  const answer = await api<Partial<DeckFileRead>>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/deck?f=${encodeURIComponent(token)}`,
    { signal },
    MARKUP_TIMEOUT,
  );
  if (typeof answer.text !== "string" || typeof answer.version !== "string") throw new ApiError(200, "malformed_response");
  return { text: answer.text, version: answer.version, base: answer.base ?? null, assets: answer.assets ?? {} };
}

/** The largest deck the desktop reads or writes (`deck::MAX_DECK`, bytes of
 * UTF-8): a bigger text is not sent — the save would be refused with 413. */
export const MAX_DECK_FILE = 4 * 1024 * 1024;

/** What a deck save answers: the new `version` (the next save names it) and
 * the file's fresh row (token, size, modified). */
export interface DeckFileSaved { version: string; file: ProjectFileEntry }

/** `POST /api/v1/projects/{id}/files/deck?f=<token>&version=<hex>` — saves the
 * deck over its own file, the **raw deck text as the body** (what
 * `serializeDeck` writes), provided the file's bytes still hash to `version`
 * (the one `readDeckFile` or the last save answered). Needs the deck
 * experiment and "Phone may add files to projects" (`listing.uploads`). Never
 * creates a file and writes only a deck's own name. Errors (`ApiError.code`,
 * status): `file_changed` (409 — the file changed since the phone read it: stop
 * saving, offer Reload), `uploads_off` (403 — the switch is off, or a
 * dot-folder), `decks_off` (404), `file_not_found` (404 — gone, or a link),
 * `unsupported` (415), `invalid` (400 — not a deck object with a numeric
 * `version` and a `slides` array, or a malformed version), `file_too_large`
 * (413), `deck_failed` (500 — the write failed and the old bytes were put
 * back), `invalid_origin` (403), `files_off`, `project_not_found`, `timeout`,
 * `offline`. A failed save left the file as it was, so it may be retried. */
export async function saveDeckFile(projectId: string, token: string, version: string, text: string): Promise<DeckFileSaved> {
  const answer = await api<Partial<DeckFileSaved>>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/deck?f=${encodeURIComponent(token)}&version=${encodeURIComponent(version)}`,
    { method: "POST", body: text, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    MARKUP_TIMEOUT,
  );
  if (typeof answer.version !== "string" || !answer.file?.token) throw new ApiError(200, "malformed_response");
  return { version: answer.version, file: answer.file };
}

/** The five presses a clicker may send; never end, goto or the grid. `next` /
 * `prev` are the presenter's Space / ← (a build step, else a slide);
 * `next_slide` / `prev_slide` its ↓ / ↑; `black` its B. */
export type PresentAction = "next" | "prev" | "next_slide" | "prev_slide" | "black"

/** One talk a deck presenter runs on the desktop (`protocol::MobilePresentTalk`).
 * `id` is opaque and lives as long as the presenter does; `name` is the deck's
 * leaf name. `slide` / `total` count the talk's frames (what the presenter's
 * header counts), `step` / `steps` the build step of the slide,
 * `overlay` / `overlays` the Beamer overlay page (absent when the frame has
 * none), `stop` the stop index to echo as `from`. `notes` is the current
 * slide's speaker notes (at most 8 KiB, control characters stripped; newlines
 * kept). `black`: the screen is blanked. `elapsedMs` / `paused`: the talk's
 * clock as of the answer — tick it locally between polls. */
export interface PresentingTalk {
  /** `folder`: the deck's folder name, only when two running talks share `name`. */
  id: string; name: string; folder?: string; slide: number; total: number; step: number; steps: number
  overlay?: number; overlays?: number; stop: number; notes: string; black: boolean; elapsedMs: number; paused: boolean
}

/** `GET /api/v1/projects/{id}/presenting` — the talks of this project a deck
 * presenter runs in the desktop window right now (none: `talks` is empty).
 * Cheap while idle: the sidecar answers `{ talks: [] }` without asking the
 * window whenever the deck experiment is off. `desktop_available: false`: no
 * desktop window is open. Errors: `project_not_found`, `files_off`,
 * `files_unavailable` (a box or the root console), `desktop_unavailable`
 * (503). A caller that only decorates a screen treats any error as no talks.
 * `deckToken` (the open deck's files token) narrows the answer to that very
 * file's talks, so same-named decks in other folders never match. */
export async function listPresenting(projectId: string, signal?: AbortSignal, deckToken?: string): Promise<{ talks: PresentingTalk[]; desktop_available?: boolean }> {
  const only = deckToken ? `?f=${encodeURIComponent(deckToken)}` : "";
  const answer = await api<{ talks?: PresentingTalk[]; desktop_available?: boolean }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/presenting${only}`,
    { signal },
  );
  return { talks: Array.isArray(answer.talks) ? answer.talks : [], desktop_available: answer.desktop_available };
}

/** `POST /api/v1/projects/{id}/presenting/{talk}/step` — one clicker press for
 * a talk `listPresenting` named. `from` is the talk's `stop` as the phone saw it:
 * the presenter then moves only if it still stands there, so a double tap or a
 * retry moves one stop, not two. Errors: `not_presenting` (404 — the talk ended
 * or is another project's: stop and say so), `desktop_unavailable` (503),
 * `decks_off` (404), `invalid_request` (400), `invalid_origin`. */
export async function stepPresenting(projectId: string, talk: string, action: PresentAction, from?: number): Promise<void> {
  await api<{ seen: boolean }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/presenting/${encodeURIComponent(talk)}/step`,
    { method: "POST", body: JSON.stringify(from === undefined ? { action } : { action, from }) },
  );
}

/** `DELETE …/outbox/{name}` — drop one of those files. The sidecar deletes
 * only a leaf its own listing handed out, and the route carries the
 * exact-origin check every mutating one does; the caller drops the row it
 * asked about rather than waiting for the next poll. */
export async function deleteOutboxFile(scope: OutboxScope, name: string): Promise<void> {
  await api<{ removed: boolean }>(`${outboxBase(scope)}/${encodeURIComponent(name)}`, { method: "DELETE" });
}

/** `DELETE …/outbox` — the gallery's Delete all, to free the space: every
 * file the outbox would serve, past the listing's 40 too. Same exact-origin
 * check as one file's delete; answers how many files went and their bytes. */
export async function clearOutbox(scope: OutboxScope): Promise<{ removed: number; freed: number }> {
  return api<{ removed: number; freed: number }>(outboxBase(scope), { method: "DELETE" });
}

/** POSTs a raw file to one of the desktop's drop boxes and returns the status
 * and JSON body, mapping a refusal to the desktop's wire code. */
async function postFile<T>(url: string, file: Blob, retried = false): Promise<[number, T | undefined]> {
  let response: Response;
  const signal = AbortSignal.timeout(UPLOAD_TIMEOUT);
  try {
    response = await fetch(url, {
      method: "POST",
      body: file,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    });
  } catch (error) {
    if (aborted(error, signal)) throw new ApiError(0, "timeout");
    throw new ApiError(0, "offline");
  }
  let body: (T & { error?: string }) | undefined;
  try {
    body = await response.json() as typeof body;
  } catch {
    body = undefined;
  }
  if (response.status === 401 && !retried && await onUnauthorized?.()) return postFile<T>(url, file, true);
  // A body past the route's limit is refused before the desktop reads it: a
  // bare 413 with no code (only a phone that skipped the size check sees it).
  if (!response.ok) throw new ApiError(response.status, body?.error ?? (response.status === 413 ? "file_too_large" : "request_failed"), body);
  return [response.status, body];
}

export async function uploadToInbox(tabId: string, file: Blob, name: string): Promise<InboxAttachment> {
  const [status, body] = await postFile<{ attachment?: InboxAttachment }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/inbox?name=${encodeURIComponent(name)}`,
    file,
  );
  if (!body?.attachment?.reference) throw new ApiError(status, "malformed_response");
  return body.attachment;
}

/** `POST /api/v1/projects/{id}/inbox` — the project screen's **＋ → Send a
 * file**: the same drop box as `uploadToInbox`, named by the project because
 * that screen has no tab to name. */
export async function uploadToProjectInbox(projectId: string, file: Blob, name: string): Promise<InboxAttachment> {
  const [status, body] = await postFile<{ attachment?: InboxAttachment }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/inbox?name=${encodeURIComponent(name)}`,
    file,
  );
  if (!body?.attachment?.reference) throw new ApiError(status, "malformed_response");
  return body.attachment;
}

/** Which file a markup submit is about, named the way the phone holds it: a
 * project file's sealed token, or an outbox leaf. */
export type MarkupSource = { files: string } | { outbox: string };
/** One marked page: its displayed size, its marks in that size's units, and
 * its layer PNG's inbox reference (`markup.rs`). */
export interface MarkupPageBody { n: number; size: [number, number]; marks: Mark[]; layer: string }
/** `instruction` is the phone's own wording of what to do with the marks
 * (`markupInstruction.ts`), absent while the desktop's default stands; `ask`
 * its asking dial (0–4), absent at the default stop; `mode` what **Apply
 * marks directly** asks for (absent = `list`); `round` this Submit's id
 * (`mintRound`), which the prompt names its marks under for the agent's
 * ticks (`markup_done`, `docs/done/markup_tick_approve_plan.md`); `origin`
 * `viewer` when the markup view has no agent chat to send to, so the prompt
 * tells the agent to ask only through `markup_ask` (absent = `chat`). */
export interface MarkupBody {
  source: MarkupSource; pages: MarkupPageBody[]; picture?: string; instruction?: string; ask?: number; mode?: MarkupMode; round?: string; origin?: MarkupOrigin;
  /** The file's markup object as it is after this Submit (the marks moved to
   * the sent side, the message gone): the host writes it with the round in
   * one patch (`docs/markup_objects_plan.md` §2.3). `base` null for a file
   * with no object yet. */
  markup?: { base: number | null; change: MarkupChange };
}
/** Where a markup round was started: an agent tab's chat, or a viewer whose
 * reader is looking at the PDF rather than the chat (`markup::Origin`). */
export type MarkupOrigin = "chat" | "viewer";
/** `apply`: the agent makes the changes and an undo snapshot backs them;
 * `list`: it lists them first (**Make these changes**). */
export type MarkupMode = "apply" | "list";
/** The prompt to send into the chat, and the marked copy's reference when the
 * desktop could bake one. `mode` is the one the round got — `apply` only with
 * an `undo` snapshot id — and `noUndo` why an asked-for `apply` runs as
 * `list` (`not_git`, `no_git`, `too_big`, `filtered`, `git_failed`, `remote`,
 * `not_pdf`). An older desktop answers neither: a `list` round. */
export interface MarkupAnswer {
  prompt: string; marked?: string | null; mode?: MarkupMode; undo?: string | null; noUndo?: string | null;
  /** The round was recorded on the file's markup object `id` at `rev`;
   * `saved` whether the Submit's `markup` change went in with it (false: the
   * object moved on meanwhile — the view writes it again). Absent from an
   * older host, or when the object could not be written (the Submit stands). */
  markup?: { id: string; rev: number; saved: boolean };
}
/** A bake of a long PDF takes a while on the desktop (its own deadline is 20 s). */
const MARKUP_TIMEOUT = 60_000;

/** `POST /api/v1/tabs/{id}/markup` — the markup view's **Submit**, after the
 * layer PNGs went up through `uploadToInbox`. */
export async function submitMarkup(tabId: string, body: MarkupBody): Promise<MarkupAnswer> {
  const answer = await api<MarkupAnswer>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/markup`,
    { method: "POST", body: JSON.stringify(body) },
    MARKUP_TIMEOUT,
  );
  if (typeof answer.prompt !== "string" || !answer.prompt.trim()) throw new ApiError(200, "malformed_response");
  return answer;
}

/** One file an undo puts (or put) back, project-relative. */
export interface MarkupUndoFile { path: string; change: "added" | "modified" | "deleted" | "changed" }
/** What an undo would do (preview) or did: the files, how many more it did
 * not name, and the PDF's fate — back to before, kept as it is (changed
 * since), or not part of it. `outsideMore`: how many files changed
 * elsewhere in the repo, which the undo leaves alone — counted, never named
 * to a phone (a sibling project's names). */
export interface MarkupUndoChanges { files: MarkupUndoFile[]; more: number; pdf: "restored" | "kept" | "none"; outsideMore: number }

function markupUndoPath(tabId: string, undoId: string): string {
  return `/api/v1/tabs/${encodeURIComponent(tabId)}/markup/undo/${encodeURIComponent(undoId)}`;
}

/** The desktop's snapshot calls share one 30 s budget each
 * (`markup_rounds::OPERATION_BUDGET`); the phone waits past it. */
const MARKUP_UNDO_TIMEOUT = 40_000;

function undoChanges(answer: Partial<MarkupUndoChanges> | null | undefined): MarkupUndoChanges {
  const files = Array.isArray(answer?.files)
    ? answer.files.filter((file): file is MarkupUndoFile => !!file && typeof file.path === "string")
    : [];
  const pdf = answer?.pdf === "restored" || answer?.pdf === "kept" ? answer.pdf : "none";
  // An older desktop sends no `outsideMore`; names outside the project, were
  // any sent, are only counted.
  const named = (answer as { outside?: unknown } | null | undefined)?.outside;
  const outsideMore = (Array.isArray(named) ? named.length : 0)
    + (typeof answer?.outsideMore === "number" && answer.outsideMore > 0 ? answer.outsideMore : 0);
  return { files, more: typeof answer?.more === "number" ? answer.more : 0, pdf, outsideMore };
}

/** `POST …/markup/undo/{id}/settle` — the round's after-snapshot, each time
 * the round finishes (the last one wins). */
export async function settleMarkupUndo(tabId: string, undoId: string): Promise<void> {
  await api(`${markupUndoPath(tabId, undoId)}/settle`, { method: "POST" }, MARKUP_UNDO_TIMEOUT);
}

/** `GET …/markup/undo/{id}` — what an undo would put back. */
export async function previewMarkupUndo(tabId: string, undoId: string): Promise<MarkupUndoChanges> {
  return undoChanges(await api<Partial<MarkupUndoChanges>>(markupUndoPath(tabId, undoId), undefined, MARKUP_UNDO_TIMEOUT));
}

/** `POST …/markup/undo/{id}` — puts the round's changes back. Refused with
 * `409 undo_conflict` (`markupUndoConflict` reads its files) and nothing
 * changed, `410 undo_gone`, `404 round_not_found`, `500 undo_failed`. */
export async function runMarkupUndo(tabId: string, undoId: string): Promise<MarkupUndoChanges> {
  return undoChanges(await api<Partial<MarkupUndoChanges>>(markupUndoPath(tabId, undoId), { method: "POST" }, MARKUP_UNDO_TIMEOUT));
}

/** An `undo_conflict` refusal's files changed since the round, and how many
 * more; `null` for any other failure. */
export function markupUndoConflict(error: unknown): { files: string[]; more: number } | null {
  if (!(error instanceof ApiError) || error.code !== "undo_conflict") return null;
  const detail = error.detail as { files?: unknown; more?: unknown } | undefined;
  const files = Array.isArray(detail?.files) ? detail.files.filter((file): file is string => typeof file === "string") : [];
  return { files, more: typeof detail?.more === "number" ? detail.more : 0 };
}

/** One question of an agent's markup ask (`markup_ask`,
 * `docs/done/markup_questions_mcp_plan.md`): 2–6 options, a 1-based `page` and a
 * `quote` of that page's words it is about. */
export interface PhoneMarkupQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multi_select: boolean;
  page?: number;
  quote?: string;
}
/** An agent's open markup ask: its random id, its questions, and the leaf
 * name of the file it is about (absent: any file). Never a path. */
/** The project file an ask is about, as the files drawer rows it — sealed by
 * the sidecar for the Focus banner (`protocol::MobileMarkupFile`). `place` is
 * its folder trail, `folder` its folder's token (none at the root). */
export interface PhoneMarkupFile {
  token: string; name: string; kind: string; size: number; modified: number; folder?: string; place: string;
}
/** `tab`: the public id of the agent tab that asked (a markup object's
 * questions, `…/markups/{id}/questions`); absent from the tab-scoped route. */
export interface PhoneMarkupAsk { id: string; file_name?: string; file_row?: PhoneMarkupFile; questions: PhoneMarkupQuestion[]; tab?: string | null }
/** One question's answer: option indices and/or a typed **Other…**. */
export interface PhoneMarkupAnswer { options: number[]; other?: string }

function markupBase(tabId: string): string {
  return `/api/v1/tabs/${encodeURIComponent(tabId)}/markup`;
}

/** `GET /api/v1/tabs/{id}/markup/questions[?source=…]` — the agent tab's
 * open markup question for the file a markup view shows (`source`), or every
 * open one (the Focus banner). `503 desktop_unavailable` with the window
 * closed: there is then no ask to show. A malformed answer reads as none. */
export async function listMarkupQuestions(tabId: string, source?: MarkupSource, signal?: AbortSignal): Promise<PhoneMarkupAsk[]> {
  return (await readMarkupQuestions(tabId, source, signal)).asks;
}

/** A positive whole number, as a tick's page and mark are. */
const positiveInteger = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/** The same route read whole: the open asks and — for the file a markup view
 * shows (`source`) — the agent's ticks (`markup_done`): which marks of which
 * Submit's round it says it handled, `{ round, page, mark }` with `mark`
 * 1-based into that round's page as sent. The view maps them to its own sent
 * marks (`tickedMarks`). Without a source (the Focus banner) the ticks are
 * every file's and mean nothing there: none are kept. An older sidecar sends
 * no `ticks`: none. A malformed tick is dropped, extra keys too. */
export async function readMarkupQuestions(tabId: string, source?: MarkupSource, signal?: AbortSignal): Promise<{ asks: PhoneMarkupAsk[]; ticks: MarkTick[] }> {
  const query = !source ? "" : `?source=${encodeURIComponent("files" in source ? `files:${source.files}` : `outbox:${source.outbox}`)}`;
  const { asks, ticks } = await api<{ asks?: unknown; ticks?: unknown }>(`${markupBase(tabId)}/questions${query}`, { signal });
  const shown = !Array.isArray(asks) ? [] : asks.filter((ask): ask is PhoneMarkupAsk => !!ask && typeof ask === "object"
    && typeof (ask as PhoneMarkupAsk).id === "string" && Array.isArray((ask as PhoneMarkupAsk).questions));
  const ticked: MarkTick[] = [];
  if (source && Array.isArray(ticks)) {
    for (const tick of ticks) {
      if (!tick || typeof tick !== "object") continue;
      const { round, page, mark } = tick as Record<string, unknown>;
      if (typeof round === "string" && round && positiveInteger(page) && positiveInteger(mark)) ticked.push({ round, page, mark });
    }
  }
  return { asks: shown, ticks: ticked };
}

/** `POST /api/v1/tabs/{id}/markup/answer` — one answer per question, in
 * order. The desktop builds the prompt and queues it into the tab; `409` with
 * `superseded` / `answered` / `gone` when the ask no longer takes it,
 * `delivery_failed` when it could not be queued (the ask is open again),
 * `not_delivered` when it could not and has closed. */
export function answerMarkupQuestions(tabId: string, askId: string, answers: PhoneMarkupAnswer[]): Promise<unknown> {
  return api(`${markupBase(tabId)}/answer`, { method: "POST", body: JSON.stringify({ ask_id: askId, answers }) });
}

/** `POST /api/v1/tabs/{id}/markup/dismiss` — **Answer in chat instead**. */
export function dismissMarkupQuestions(tabId: string, askId: string): Promise<unknown> {
  return api(`${markupBase(tabId)}/dismiss`, { method: "POST", body: JSON.stringify({ ask_id: askId }) });
}

// ── Markup objects (`docs/markup_objects_plan.md` §2.5) ─────────────────────
// One project-wide object per marked file, kept on the desktop machine and
// read and written by every view of the file, the phone's too. A file is
// named only by its sealed files token or an outbox leaf (`source`); what
// comes back is a handle (`mk-…`), a leaf and — where this phone may open
// the file — its row.

/** A markup object as the phone gets it: no paths, its own file row (or
 * null where this phone may not open the file). */
/** `file`: the drawer's row of a project file (null while the drawer is off,
 * or for an outbox copy); `outbox`: an outbox copy's stamped leaf (else null),
 * the `outbox:<leaf>` source it opens by. Ticks come without `by`. */
export type MobileMarkupObject = MarkupObject<PhoneMarkupFile | null> & { fileName?: string; outbox?: string | null };
/** A row of a project's open markups (`GET …/markups`), with `outbox` as the
 * object's. */
export type MobileMarkupSummary = MarkupSummary<PhoneMarkupFile | null> & { outbox: string | null };
/** What `GET /api/v1/markups/attention` says per project: open questions and
 * ticked marks waiting for approval. */
export type MarkupAttentionCounts = { asks: number; ticked: number };

/** The `source` query a markup route names its file by: `files:<token>` or
 * `outbox:<leaf>`. */
export function markupSourceParam(source: MarkupSource): string {
  return "files" in source ? `files:${source.files}` : `outbox:${source.outbox}`;
}

function markupsBase(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/markups`;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** One summary row as this build reads it, or null. A row naming no handle,
 * no file name or no revision is dropped; counts default to zero. */
function readSummary(value: unknown): MobileMarkupSummary | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<MobileMarkupSummary>;
  if (typeof row.id !== "string" || !MARKUP_ID.test(row.id) || typeof row.fileName !== "string" || typeof row.rev !== "number") return null;
  const rounds = Array.isArray(row.rounds)
    ? row.rounds.filter((round): round is MobileMarkupSummary["rounds"][number] => !!round && typeof round === "object"
      && typeof round.id === "string" && typeof round.at === "string" && (round.state === "out" || round.state === "done" || round.state === "undone"))
      .map((round) => ({ id: round.id, at: round.at, state: round.state, tab: typeof round.tab === "string" ? round.tab : null }))
    : [];
  const file = row.file && typeof row.file === "object" && typeof row.file.token === "string" && typeof row.file.name === "string" ? row.file : null;
  return {
    id: row.id,
    kind: row.kind === "image" || row.kind === "model" ? row.kind : "pdf",
    file,
    fileName: row.fileName,
    missing: row.missing === true,
    rev: row.rev,
    updated: typeof row.updated === "string" ? row.updated : "",
    unsent: count(row.unsent),
    sent: count(row.sent),
    ticked: count(row.ticked),
    asks: count(row.asks),
    rounds,
    outbox: typeof row.outbox === "string" && row.outbox ? row.outbox : null,
  };
}

/** `GET /api/v1/projects/{p}/markups` — the project's open markups. */
export async function listMarkups(projectId: string, signal?: AbortSignal): Promise<MobileMarkupSummary[]> {
  const { markups } = await api<{ markups?: unknown }>(markupsBase(projectId), signal ? { signal } : undefined);
  return Array.isArray(markups) ? markups.map(readSummary).filter((row): row is MobileMarkupSummary => row !== null) : [];
}

/** `GET /api/v1/projects/{p}/markups/at?source=…` — the object of the file
 * `source` names, or null when it has none. */
export async function readMarkupAt(projectId: string, source: string, signal?: AbortSignal): Promise<MobileMarkupObject | null> {
  const { markup } = await api<{ markup?: MobileMarkupObject | null }>(`${markupsBase(projectId)}/at?source=${encodeURIComponent(source)}`, signal ? { signal } : undefined);
  if (!markup || typeof markup !== "object" || typeof markup.id !== "string" || typeof markup.rev !== "number") return null;
  return markup;
}

/** `PUT /api/v1/projects/{p}/markups/at?source=…` — one write (§1.2), the
 * pieces changed since `base`. Refused `409 conflict` when one moved on. */
export async function saveMarkupAt(projectId: string, source: string, base: number | null, change: MarkupChange): Promise<MarkupSaved> {
  return api<MarkupSaved>(`${markupsBase(projectId)}/at?source=${encodeURIComponent(source)}`, { method: "PUT", body: JSON.stringify({ base, change }) });
}

/** `POST /api/v1/projects/{p}/markups/{id}/finish` — **Finish**: the object
 * and every mark in it go, for every view and agent tab. */
export async function finishMarkup(projectId: string, id: string): Promise<void> {
  await api(`${markupsBase(projectId)}/${encodeURIComponent(id)}/finish`, { method: "POST" });
}

/** `POST /api/v1/projects/{p}/markups/{id}/rounds/{round}` — a round
 * finished (`done`) or was put back (`undone`). */
export async function setMarkupRoundState(projectId: string, id: string, round: string, state: "done" | "undone"): Promise<{ rev: number; ended: boolean }> {
  const answer = await api<{ rev?: unknown; ended?: unknown }>(`${markupsBase(projectId)}/${encodeURIComponent(id)}/rounds/${encodeURIComponent(round)}`, { method: "POST", body: JSON.stringify({ state }) });
  return { rev: typeof answer.rev === "number" ? answer.rev : 0, ended: answer.ended === true };
}

/** `GET /api/v1/projects/{p}/markups/{id}/questions` — the markup's open asks
 * from every agent tab, each naming the asking tab's public id (`tab`). */
export async function readMarkupAsks(projectId: string, id: string, signal?: AbortSignal): Promise<PhoneMarkupAsk[]> {
  const { asks } = await api<{ asks?: unknown }>(`${markupsBase(projectId)}/${encodeURIComponent(id)}/questions`, signal ? { signal } : undefined);
  return !Array.isArray(asks) ? [] : asks.filter((ask): ask is PhoneMarkupAsk => !!ask && typeof ask === "object"
    && typeof (ask as PhoneMarkupAsk).id === "string" && Array.isArray((ask as PhoneMarkupAsk).questions));
}

/** `POST /api/v1/projects/{p}/markups/{id}/answer` — as the tab-scoped
 * route: one answer per question; the desktop queues the prompt for the tab
 * that asked. */
export function answerMarkupAsk(projectId: string, id: string, askId: string, answers: PhoneMarkupAnswer[]): Promise<unknown> {
  return api(`${markupsBase(projectId)}/${encodeURIComponent(id)}/answer`, { method: "POST", body: JSON.stringify({ ask_id: askId, answers }) });
}

/** `POST /api/v1/projects/{p}/markups/{id}/dismiss` — **Answer in chat instead**. */
export function dismissMarkupAsk(projectId: string, id: string, askId: string): Promise<unknown> {
  return api(`${markupsBase(projectId)}/${encodeURIComponent(id)}/dismiss`, { method: "POST", body: JSON.stringify({ ask_id: askId }) });
}

/** `GET /api/v1/markups/attention` — per project (public id), the open
 * questions and ticked marks its markups wait on, for Home. */
export async function readMarkupAttention(signal?: AbortSignal): Promise<Record<string, MarkupAttentionCounts>> {
  const { projects } = await api<{ projects?: unknown }>("/api/v1/markups/attention", signal ? { signal } : undefined);
  const out: Record<string, MarkupAttentionCounts> = {};
  if (!projects || typeof projects !== "object" || Array.isArray(projects)) return out;
  for (const [id, value] of Object.entries(projects)) {
    if (!value || typeof value !== "object") continue;
    const { asks, ticked } = value as Record<string, unknown>;
    if (count(asks) || count(ticked)) out[id] = { asks: count(asks), ticked: count(ticked) };
  }
  return out;
}

/** The phone's `MarkupTransport` (`mobile-web/src/markup/object.ts`) for one
 * project: a file is named by its `source` (`markupSourceParam`). */
export function markupsTransport(projectId: string): MarkupTransport<string, PhoneMarkupFile | null, PhoneMarkupFile | null> {
  return {
    list: () => listMarkups(projectId),
    read: (source) => readMarkupAt(projectId, source),
    save: (source, base, change) => saveMarkupAt(projectId, source, base, change),
    finish: (id) => finishMarkup(projectId, id),
    roundState: (id, round, state) => setMarkupRoundState(projectId, id, round, state),
  };
}

/** A file the phone sent to the desktop's global inbox: its stored name and
 * size only — it belongs to no project, so there is nothing to reference. */
export interface DesktopInboxFile { name: string; size: number }

/** `POST /api/v1/inbox` — **Send to desktop**: the file lands in the desktop's
 * own inbox (`<state_dir>/inbox/`), not in any project, and the desktop's
 * header lists it. */
export async function uploadToDesktop(file: Blob, name: string): Promise<DesktopInboxFile> {
  const [status, body] = await postFile<{ file?: DesktopInboxFile }>(`/api/v1/inbox?name=${encodeURIComponent(name)}`, file);
  if (!body?.file?.name) throw new ApiError(status, "malformed_response");
  return body.file;
}

/** The desktop's Ollama server as `GET /api/v1/local-models` reports it. */
export type LocalModelServer = "running" | "starting" | "stopped" | "unreachable" | "not_installed";
export type LocalModelState = "idle" | "loading" | "loaded" | "failed";

/** One installed Ollama model on the desktop. The residency fields
 * (`loaded_size`, `vram`, `pinned`, `expires_in`) come only while `loaded`;
 * an absent one is unknown, never zero. */
export interface LocalModelRow {
  name: string;
  size: number;
  parameter_size: string | null;
  quantization: string | null;
  state: LocalModelState;
  loaded_size?: number;
  vram?: number;
  pinned?: boolean;
  expires_in?: number | null;
  /** The model the phone's ＋ "Local model" group drives. */
  for_tabs: boolean;
  /** An Ollama cloud model: listed, never loaded or unloaded. */
  remote: boolean;
}
export interface LocalModelList {
  server: LocalModelServer;
  can_start: boolean;
  start_failed: boolean;
  models: LocalModelRow[];
  /** The desktop's saved runtimes besides Ollama; absent when it has none. */
  runtimes?: LocalRuntimeRow[];
}
export type LocalRuntimeState = "running" | "down" | "refused" | "unavailable";
/** `unknown`: the runtime does not say what is in memory. */
export type LocalRuntimeModelState = "unknown" | "idle" | "loading" | "loaded" | "failed";
export interface LocalRuntimeModelRow { name: string; size?: number; context_length?: number; state: LocalRuntimeModelState }
/** A runtime by its `rt-…` id and name (empty: name its kind), with its kind and state as codes. `can_load` / `load_why`: whether Load and Unload work, and why not. */
export interface LocalRuntimeRow { id: string; label: string; kind: string; state: LocalRuntimeState; can_load: boolean; load_why?: string; models: LocalRuntimeModelRow[] }
export type LocalModelAction = "load" | "unload" | "start";

const LOCAL_MODEL_SERVERS: readonly string[] = ["running", "starting", "stopped", "unreachable", "not_installed"];
const LOCAL_MODEL_STATES: readonly string[] = ["idle", "loading", "loaded", "failed"];
const LOCAL_RUNTIME_STATES: readonly string[] = ["running", "down", "refused", "unavailable"];
const LOCAL_RUNTIME_MODEL_STATES: readonly string[] = ["unknown", "idle", "loading", "loaded", "failed"];

/** The runtimes of a list answer, rebuilt field by field; a malformed entry is dropped. */
function normalizeRuntimes(value: unknown): LocalRuntimeRow[] {
  if (!Array.isArray(value)) return [];
  const rows: LocalRuntimeRow[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== "string" || !/^rt-[a-z0-9]{4,32}$/.test(raw.id)) continue;
    const state = (LOCAL_RUNTIME_STATES.includes(raw.state as string) ? raw.state : "unavailable") as LocalRuntimeState;
    const models: LocalRuntimeModelRow[] = [];
    for (const model of Array.isArray(raw.models) ? raw.models : []) {
      const row = (model ?? {}) as Record<string, unknown>;
      if (typeof row.name !== "string" || !row.name) continue;
      const size = finiteNumber(row.size);
      const context = finiteNumber(row.context_length);
      models.push({
        name: row.name,
        ...(size ? { size } : {}),
        ...(context ? { context_length: context } : {}),
        state: (LOCAL_RUNTIME_MODEL_STATES.includes(row.state as string) ? row.state : "unknown") as LocalRuntimeModelState,
      });
    }
    const canLoad = state === "running" && raw.can_load === true;
    rows.push({
      id: raw.id,
      label: typeof raw.label === "string" ? raw.label : "",
      kind: typeof raw.kind === "string" ? raw.kind : "other",
      state,
      can_load: canLoad,
      ...(state === "running" && !canLoad ? { load_why: typeof raw.load_why === "string" ? raw.load_why : "unsupported" } : {}),
      models: state === "running" ? models : [],
    });
  }
  return rows;
}

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const shortText = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** The list as the phone draws it, or null for a body that is not one — an
 * older sidecar's catch-all answer must hide the feature, not draw an empty
 * list. Unknown states read as `idle` / `unreachable`, as the sidecar forces. */
export function normalizeLocalModels(body: unknown): LocalModelList | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  if (typeof raw.server !== "string" || !Array.isArray(raw.models)) return null;
  const models: LocalModelRow[] = [];
  for (const entry of raw.models) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.name !== "string" || !row.name) continue;
    const state = (LOCAL_MODEL_STATES.includes(row.state as string) ? row.state : "idle") as LocalModelState;
    const model: LocalModelRow = {
      name: row.name,
      size: finiteNumber(row.size) ?? 0,
      parameter_size: shortText(row.parameter_size),
      quantization: shortText(row.quantization),
      state,
      for_tabs: row.for_tabs === true,
      remote: row.remote === true,
    };
    if (state === "loaded") {
      model.loaded_size = finiteNumber(row.loaded_size);
      model.vram = finiteNumber(row.vram);
      model.pinned = row.pinned === true;
      model.expires_in = finiteNumber(row.expires_in) ?? null;
    }
    models.push(model);
  }
  const server = (LOCAL_MODEL_SERVERS.includes(raw.server) ? raw.server : "unreachable") as LocalModelServer;
  const runtimes = normalizeRuntimes(raw.runtimes);
  return { server, can_start: raw.can_start === true && server === "stopped", start_failed: raw.start_failed === true, models, ...(runtimes.length ? { runtimes } : {}) };
}

/** The local-models routes wait on the window, which may first ask Ollama
 * about every model (`/api/show`): 2 s connect + the default 10 s
 * `response_timeout`, so the phone holds out past the sidecar's own answer
 * (`MobileApiDeadlines.test.ts`) and reads its `503` rather than guessing. */
export const LOCAL_MODELS_TIMEOUT = 15_000;

/** One OpenVPN config of the desktop's, as `GET /api/v1/vpn` lists it. */
export interface VpnRow {
  id: string;
  name: string;
  state: "off" | "connecting" | "connected" | "reconnecting";
  can_restart: boolean;
  /** Why the tunnel ended on its own, as one of the desktop's reason words. */
  ended: "inactive" | "ping_exit" | "session_timeout" | "auth" | "server_halt" | "unknown" | null;
}
/** `connect`: how a connect would run. `terminal` opens a tab for the computer
 * password; `shells_off` is that with this phone's shells off. */
export interface VpnList {
  connect: "direct" | "terminal" | "shells_off" | "unavailable";
  configs: VpnRow[];
}

const VPN_STATES: readonly unknown[] = ["off", "connecting", "connected", "reconnecting"];
const VPN_ENDS: readonly unknown[] = ["inactive", "ping_exit", "session_timeout", "auth", "server_halt", "unknown"];
const VPN_WAYS: readonly unknown[] = ["direct", "terminal", "shells_off", "unavailable"];

/** The list as the phone draws it, or null for a body that is not one. */
export function normalizeVpn(body: unknown): VpnList | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  if (!Array.isArray(raw.configs)) return null;
  const configs = raw.configs.flatMap((entry): VpnRow[] => {
    const row = (entry ?? {}) as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id || typeof row.name !== "string") return [];
    return [{
      id: row.id,
      name: row.name,
      state: (VPN_STATES.includes(row.state) ? row.state : "off") as VpnRow["state"],
      can_restart: row.can_restart === true,
      ended: (VPN_ENDS.includes(row.ended) ? row.ended : null) as VpnRow["ended"],
    }];
  });
  return { connect: (VPN_WAYS.includes(raw.connect) ? raw.connect : "unavailable") as VpnList["connect"], configs };
}

/** The sidecar asks the window for the list and then for the action (2 s
 * connect + 10 s `response_timeout` each), and a connect that opened a tab
 * polls the catalog for up to 5 s more (`vpn_mutate` in `host.rs`). */
export const VPN_TIMEOUT = 35_000;

/** `GET /api/v1/vpn` — the desktop's OpenVPN configs. `403 vpn_disabled` for a
 * phone without the root console, `503 desktop_unavailable` with no window. */
export async function getVpn(signal?: AbortSignal): Promise<VpnList> {
  const list = normalizeVpn(await api("/api/v1/vpn", { signal }, VPN_TIMEOUT));
  if (!list) throw new ApiError(200, "malformed_response");
  return list;
}

/** `POST /api/v1/vpn` — connect or restart one tunnel. Answers the fresh list,
 * or the root-console tab a connect asks for the computer password in. */
export async function vpnAction(action: "connect" | "restart", id: string, idempotencyKey: string): Promise<VpnList | { tab: TabRow }> {
  const body = await api<{ tab?: TabRow }>("/api/v1/vpn", { method: "POST", body: JSON.stringify({ action, id, idempotency_key: idempotencyKey }) }, VPN_TIMEOUT);
  if (body?.tab?.id) return { tab: body.tab };
  const list = normalizeVpn(body);
  if (!list) throw new ApiError(200, "malformed_response");
  return list;
}

async function localModelsBody(write: Promise<unknown>): Promise<LocalModelList> {
  const list = normalizeLocalModels(await write);
  if (!list) throw new ApiError(200, "malformed_response");
  return list;
}

/** `GET /api/v1/clis` — the CLI overview: per agent CLI in use its plan and
 * usage windows, without the account. `desktop_available: false` means no
 * window answered, so Claude's panel (which runs the CLI) is missing.
 * `refresh` asks the window to read that panel again. */
export async function getCliOverview(refresh = false, signal?: AbortSignal): Promise<{ clis: CliOverviewRow[]; desktop_available: boolean }> {
  return api(`/api/v1/clis${refresh ? "?refresh=1" : ""}`, { signal }, STATUS_TIMEOUT);
}

/** `GET /api/v1/local-models` — the Ollama models installed on the desktop.
 * `403 local_models_disabled` with the desktop's switch off, `404` from a
 * sidecar older than the feature, `503 desktop_unavailable` with no window. */
export function getLocalModels(signal?: AbortSignal): Promise<LocalModelList> {
  return localModelsBody(api("/api/v1/local-models", { signal }, LOCAL_MODELS_TIMEOUT));
}

/** `POST /api/v1/local-models` — load or unload one model (of a saved runtime
 * besides Ollama, with its `runtime` id), or start Ollama. There is no
 * download, update, delete, start or stop of a runtime: the sidecar refuses any
 * other action. Answers the fresh list; a load or start then runs on in the
 * desktop window, followed by polling. A write the window made whose list
 * could not be relayed reads the list again (`reloadIfApplied`). */
export function localModelAction(action: LocalModelAction, model?: string, runtime?: string): Promise<LocalModelList> {
  const body = action === "start" ? { action } : runtime ? { action, model, runtime } : { action, model };
  return reloadIfApplied(
    localModelsBody(api("/api/v1/local-models", { method: "POST", body: JSON.stringify(body) }, LOCAL_MODELS_TIMEOUT)),
    () => getLocalModels(),
  );
}
