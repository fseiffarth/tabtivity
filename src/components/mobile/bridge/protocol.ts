/** The wire shapes of the phone bridge: what a paired phone's request and this
 * window's answer look like (`services::mobile_control::protocol`). Types only. */
import type { MobileTabQuestion } from "../../../lib/mobileAnswer";
import type { AssistantModelRow } from "../../../lib/assistant";
import type { MarkupTick } from "../../../lib/viewers/markupQuestions";
import type { ProjectAgentPrompt } from "../../../stores/agents/agentPrompts";
import type { MobileChatRow } from "../../../lib/mobileChats";
import type { CliOverviewRow } from "../../../../shared/cliOverview";
import type { MobileAgentState } from "../../../lib/mobileAgentTurns";
import type { MobileGitDot, MobileGitStateRow } from "../../../lib/mobileGitDots";
import type { MobileDivergedFile, MobilePreviewOp, MobileSyncOp, MobileSyncPreview } from "../../../lib/mobileDiverged";
import type { ScheduleRule, ScheduledAgentPrompt } from "../../../lib/agents/agentSchedule";
import type { MobileVpnAction, MobileVpnResponse } from "../../../lib/mobileVpn";
import type { LocalModelAction, MobileLocalModelList } from "../../../lib/mobileLocalModels";
import { publicGroup } from "../localRuntimeChoices";

export interface AgentInfo { id: string; bin: string; installed: boolean }
/** `default`: the agent `default_agent_cmd` names, what the phone's Mark up
 * starts from a screen with no agent tab; sent only on that one row. */
export interface CatalogAgent { id: string; label: string; modes: string[]; default?: boolean }
/** `subagents`: how many the session has at work, sent only when some are. */
export interface AgentTabStatus { tmux_session: string; status: "working" | "question" | "interrupted" | "done"; model?: string; plan?: boolean; goal?: boolean; working_at?: number; done_at?: number; turn_started_at?: number; subagents?: number }
/** The same readings for an agent tab with no status: a finished turn stays
 * sorted among the finished ones on the phone after it has been read. */
export interface AgentTabTiming { tmux_session: string; model?: string; plan?: boolean; goal?: boolean; working_at?: number; done_at?: number; turn_started_at?: number; subagents?: number }
export interface AgentTabPrompt { text: string; at?: string }
/** `upcoming` carries the soonest scheduled messages, `at` desktop-local
 * `YYYY-MM-DDTHH:MM` like `next`. */
export interface AgentTabSchedules { tmux_session: string; total: number; enabled: number; next?: string; upcoming: AgentTabPrompt[] }
export interface AgentTabPrompts { tmux_session: string; prompts: AgentTabPrompt[] }
export interface CreateRequest {
  project_id: string;
  kind: "shell" | "agent";
  agent_id?: string;
  mode?: string;
  /** Opaque id from `launch_options`; the path stays here. */
  worktree?: string;
  cloud?: string;
  task?: string;
  /** A sign-in tab (`lib/agents/signInLaunch`): "default" or "alternate". */
  sign_in?: string;
  /** The agent tab (tmux name) whose CLI to sign in, in place of `agent_id`;
   *  only the sidecar sets it. */
  like_tab?: string;
  /** A cloud tab's session to pull into a fresh worktree (Claude's
   *  `--teleport <id>`), with `like_tab` naming that tab; only the sidecar
   *  sets it. */
  teleport?: string;
  /** A local-model agent: the opaque id `launch_options.local` listed, in
   *  place of `agent_id`. */
  local?: string;
  /** With `local`: the saved runtime besides Ollama (`rt-…`) the agent
   *  drives, from `launch_options.local_runtimes`. Absent is Ollama. */
  local_runtime?: string;
  /** A chat of the assistant scope: the opaque launch id `launch_options`
   *  listed under `assistant.launches`, alone. */
  assistant?: string;
  /** With `assistant`: the paired phone the chat is made for (Tabby is one
   *  chat per device); only the sidecar sets it, from the authenticated phone. */
  assistant_device?: string;
  /** Start the agent on the stored provider API key (`TabEntry.apiKey`), as
   *  the desktop "+"'s "<agent> (API)" row does. */
  api_key?: boolean;
  /** Start the agent on one of a remote project's hosts: the location word
   *  (`"remote"` or `"host:<id>"`) the sidecar resolved the phone's opaque
   *  machine id to, after checking this desktop holds that host's master. */
  host?: string;
  /** A box tab started in one of the box's members: the member's project id,
   *  which the sidecar put in place of the phone's opaque place id after
   *  checking it for this box and this phone. Resolved again here, from the
   *  live stores, to the folder the tab starts in (`boxPlaceDir`). */
  place?: string;
  idempotency_key: string;
}
interface MobileWorktree { id: string; label: string; branch?: string; main: boolean }
interface MobileCloudLaunch { agent_id: string; action: string; task: boolean }
export interface MobileSignInOption { agent_id: string; signed_in?: boolean; account?: string; alternate?: string; api_key?: boolean; api_budget_reached?: boolean }
/** An agent the ＋ can start on a stored API key (`api_key_saved`); a flag
 * only — no key, provider or amount crosses. */
export interface MobileApiKeyLaunch { agent_id: string; budget_reached?: boolean }
/** The ＋ sheet's local-model group: the model the desktop's "+" drives and
 * the agents it offers for it. `ready` is false until the model sits on the
 * GPU (`probeLocalModelPlacement`) — a start then loads it first. */
export interface MobileLocalAgent { id: string; label: string; caution: boolean }
interface MobileLocalLaunch { model: string; ready: boolean; agents: MobileLocalAgent[] }
/** The same for a saved runtime besides Ollama (`localRuntimeChoices.publicGroup`):
 * its `rt-…` id and name, the model its agents would drive, and each agent
 * with the code of why it cannot start, when it cannot. */
type MobileRuntimeLaunch = ReturnType<typeof publicGroup>
/** One row of `agent_logins` (`services::agent_auth::LoginStatus`). */
export interface AgentLoginRow { id: string; signed_in: boolean; account: string | null; shared: boolean; api_key?: boolean; api_budget_reached?: boolean; api_key_saved?: boolean }
interface TodoColumn { id: string; name: string; position: number; done: boolean; archived: boolean; overdue?: boolean; due_today?: boolean; color?: string }
interface TodoSubtask { id: string; title: string; done: boolean }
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
interface TodoCard extends TodoTaskInput { id: string; done: boolean; rank?: number }
interface TodoCalendar { id: string; name: string }
interface TodoProject { id: string; name: string }
export interface TodoBoard { columns: TodoColumn[]; tasks: TodoCard[]; calendars: TodoCalendar[]; projects: TodoProject[] }
interface MobileAlertItem {
  kind: "mail" | "event" | "task";
  severity: "overdue" | "now" | "soon" | "upcoming";
  title: string;
  detail: string;
  at?: string;
  all_day: boolean;
  minutes_away?: number;
  days_away?: number;
  task_id?: string;
  alert_id?: string;
}
export interface MobileAlerts { enabled: boolean; items: MobileAlertItem[] }
interface MobileCalendarEvent {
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
interface MobileCalendarInfo { id: string; name: string; color: string; visible: boolean; readonly: boolean; subscribed: boolean; caldav: boolean }
export interface MobileCalendar { month: string; week_start: 0 | 1; calendars: MobileCalendarInfo[]; events: MobileCalendarEvent[]; truncated: boolean }
export interface MobileCalendarEventInput { calendar_id: string; start: string; end: string; all_day: boolean; title: string; location: string; notes: string; conference: string; category: string; status: string }
export type CalendarAction =
  | { type: "create_event"; event: MobileCalendarEventInput }
  | { type: "update_event"; event_id: string; event: MobileCalendarEventInput }
  | { type: "delete_event"; event_id: string }
  | { type: "create_calendar"; name: string; color: string }
  | { type: "update_calendar"; calendar_id: string; name: string; color: string; visible: boolean }
  | { type: "delete_calendar"; calendar_id: string };
export interface MobileMailFolder { id: string; name: string; kind: string; unread: number; total: number }
export interface MobileMailAccount { id: string; label: string; address: string; folders: MobileMailFolder[] }
export interface MobileMailHeader { id: string; subject: string; sender: { name?: string; address: string }; date: string; seen: boolean; flagged: boolean; answered: boolean; has_attachments: boolean; preview: string }
interface MobileMailAttachment { filename: string; mime: string; size: number }
export type MailMarkAction = "seen" | "unseen" | "flag" | "unflag";
type MobileMailView =
  | { view: "overview"; accounts: MobileMailAccount[]; actions: boolean; reply: boolean }
  | { view: "folder"; folder: MobileMailFolder; messages: MobileMailHeader[]; total: number; offset: number; syncing?: boolean }
  | { view: "message"; message: MobileMailHeader; body: string; truncated: boolean; attachments: MobileMailAttachment[] };
export type TodoAction =
  | { type: "create"; task: TodoTaskInput }
| { type: "move"; task_id: string; column: string; index?: number }
  | { type: "toggle"; task_id: string }
  | { type: "update"; task_id: string; task: TodoTaskInput }
  | { type: "delete"; task_id: string }
  | { type: "column_create"; name: string }
  | { type: "column_rename"; column_id: string; name: string }
  | { type: "column_move"; column_id: string; delta: -1 | 1 }
  | { type: "column_delete"; column_id: string };
/** `error` is a fixed code (`AgentUsageReport.code`), never the CLI's own
 * words: its stderr names paths on this machine. */
interface MobileAgentUsage { label: string; supported: boolean; raw?: string; error?: string; cached: boolean; readAt?: number }
export interface MobileAgentTally { prompts: number; worked_s: number; decisions: number; done: number }
export interface MobileAgentStatus {
  state: MobileAgentState;
  label: string;
  agent?: string;
  project: string;
  today: MobileAgentTally;
  usage: MobileAgentUsage;
}
/** Mirrors `services::agent_transcript::AgentTranscript` on the wire. */
export interface MobileAgentTranscript {
  available: boolean;
  reason?: string;
  version?: string;
  unchanged?: boolean;
  entries: { kind: string; text: string; at?: string; cut?: boolean; subagent?: string; role?: string }[];
  truncated: boolean;
  agentsBefore?: MobileAgentTranscript["entries"];
  /** Codex's context and rate-limit figures, passed through untouched. */
  usage?: { contextLeft?: number; session?: { used: number; resetsAt?: number }; week?: { used: number; resetsAt?: number } };
}
interface MobileScheduleInput { enabled: boolean; message: string; rule: ScheduleRule }
export type ScheduleMutation =
  | { type: "create"; schedule: MobileScheduleInput }
  | { type: "update"; schedule_id: string; schedule: MobileScheduleInput }
  | { type: "delete"; schedule_id: string };
interface MobilePromptInput { message: string }
export type PromptMutation =
  | { type: "create"; prompt: MobilePromptInput }
  | { type: "update"; prompt_id: string; prompt: MobilePromptInput }
  | { type: "delete"; prompt_id: string }
  | { type: "send"; prompt_id: string; tmux_session: string };
export type DesktopRequest =
| { type: "catalog"; request_id: string; project_id?: string }
  | { type: "activity"; request_id: string }
  | { type: "answer_tab"; request_id: string; project_id: string; tmux_session: string; signature: string; option: number; device_id: string }
  | { type: "git_states"; request_id: string }
  | { type: "activate"; request_id: string; project_id: string; tmux_session?: string | null }
  | { type: "create"; request_id: string; request: CreateRequest }
  | { type: "launch_options"; request_id: string; project_id: string }
  | { type: "todo"; request_id: string }
  | { type: "alerts"; request_id: string }
  | { type: "alert_resolve"; request_id: string; alert_id: string }
  | { type: "calendar"; request_id: string; month: string }
  | { type: "calendar_mutate"; request_id: string; month: string; action: CalendarAction }
  | { type: "todo_mutate"; request_id: string; action: TodoAction }
  | { type: "mail_overview"; request_id: string }
  | { type: "mail_folder"; request_id: string; folder_id: string; offset: number }
  | { type: "mail_message"; request_id: string; folder_id: string; message_id: string; offset: number }
  | { type: "mail_mark"; request_id: string; folder_id: string; message_id: string; offset: number; action: MailMarkAction }
  | { type: "mail_reply"; request_id: string; folder_id: string; message_id: string; offset: number; body: string }
  | { type: "mail_complete"; request_id: string; folder_id: string; message_id: string; offset: number; draft?: string; warm?: boolean }
  | { type: "schedules"; request_id: string; project_id: string; tmux_session: string }
  | { type: "schedule_mutate"; request_id: string; project_id: string; tmux_session: string; action: ScheduleMutation; device_id?: string }
  | { type: "rename_tab"; request_id: string; project_id: string; tmux_session: string; label: string }
  | { type: "color_tab"; request_id: string; project_id: string; tmux_session: string; color?: string | null }
  | { type: "reorder_tab"; request_id: string; project_id: string; tmux_session: string; anchor_tmux_session: string; place: "before" | "after" }
  | { type: "close_tab"; request_id: string; project_id: string; tmux_session: string }
  | { type: "reopen_tab"; request_id: string; project_id: string; closed_id?: string | null }
  | { type: "archive_tab"; request_id: string; project_id: string; tmux_session: string }
  | { type: "restore_archived_tab"; request_id: string; project_id: string; archive_id: string }
  | { type: "prompts"; request_id: string; project_id: string }
  | { type: "prompt_mutate"; request_id: string; project_id: string; action: PromptMutation; device_id?: string }
  | { type: "agent_status"; request_id: string; project_id: string; tmux_session: string; refresh: boolean }
  | { type: "agent_transcript"; request_id: string; project_id: string; tmux_session: string; subagent?: string | null; version?: string | null; limit?: number | null }
  | { type: "agent_next_prompt"; request_id: string; project_id: string; tmux_session: string; phase: string; draft?: string | null }
  | { type: "tab_seen"; request_id: string; project_id: string; tmux_session: string }
  | { type: "tab_input"; request_id: string; project_id: string; tmux_session: string; interrupt?: boolean }
  | { type: "tab_prompt"; request_id: string; project_id: string; tmux_session: string; message: string; device_id?: string }
  | { type: "hold_prompt"; request_id: string; project_id: string; tmux_session: string; message: string; device_id?: string }
  | { type: "edit_held_prompt"; request_id: string; project_id: string; tmux_session: string; held_id: string; message: string; device_id?: string }
  | { type: "undo_clear"; request_id: string; project_id: string; tmux_session: string }
  | { type: "tab_worktrees"; request_id: string; project_id: string; tmux_session: string }
  | { type: "move_worktree"; request_id: string; project_id: string; tmux_session: string; worktree: string }
  | { type: "tab_chats"; request_id: string; project_id: string; tmux_session: string; offset?: number | null }
  | { type: "resume_chat"; request_id: string; project_id: string; tmux_session: string; chat?: string | null; query?: string | null }
  | { type: "move_location"; request_id: string; project_id: string; tmux_session: string; location: string }
  | { type: "assistant_models"; request_id: string; project_id: string; tmux_session: string }
  | { type: "switch_assistant_model"; request_id: string; project_id: string; tmux_session: string; model: string }
  | { type: "desktop_images"; request_id: string; project_id: string }
  | { type: "attach_desktop_image"; request_id: string; project_id: string; chat?: string; member?: string; image_id: string }
  | { type: "markup_questions"; request_id: string; project_id: string; tmux_session: string; path?: string | null }
  | { type: "markup_answer"; request_id: string; project_id: string; tmux_session: string; ask_id: string; answers: MobileMarkupAnswer[]; device_id?: string }
  | { type: "markup_dismiss"; request_id: string; project_id: string; tmux_session: string; ask_id: string }
  | { type: "present_state"; request_id: string; project_id: string }
  | { type: "present_step"; request_id: string; project_id: string; talk: string; action: PresentRemoteAction; from?: number | null }
  | { type: "refresh"; request_id: string; project_id?: string | null; slices: string[] }
  | { type: "local_models"; request_id: string }
  | { type: "local_model_mutate"; request_id: string; action: LocalModelAction }
  | { type: "vpn"; request_id: string }
  | { type: "vpn_mutate"; request_id: string; action: MobileVpnAction; config: string; idempotency_key: string }
  | { type: "cli_overview"; request_id: string; refresh?: boolean }
  | { type: "sync_diverged"; request_id: string; project_id: string }
  | { type: "sync_preview"; request_id: string; project_id: string; op: MobilePreviewOp; paths: string[] }
  | { type: "sync_resolve"; request_id: string; project_id: string; op: MobileSyncOp; paths: string[]; expect?: string | null }
  | { type: "sync_diff"; request_id: string; project_id: string; path: string };
export type DesktopResponse =
| { status: "catalog"; agents: CatalogAgent[]; statuses: AgentTabStatus[]; schedules: AgentTabSchedules[]; prompts: AgentTabPrompts[]; timings: AgentTabTiming[]; closed: ClosedAgentTabRow[]; git?: MobileGitDot; diverged?: number }
  | { status: "activity"; statuses: AgentTabStatus[]; prompts: AgentTabPrompts[]; questions: (MobileTabQuestion & { tmux_session: string })[] }
  | { status: "answered" }
  | { status: "git_states"; states: MobileGitStateRow[] }
  | { status: "diverged"; connected: boolean; files: MobileDivergedFile[] }
  | { status: "sync_preview"; preview: MobileSyncPreview; fingerprint: string }
  | { status: "sync_resolved"; done: number; failed: number; skipped: number }
  | { status: "sync_diff"; diff: string; cut: boolean }
  | { status: "activated" }
  | { status: "created"; tmux_session: string }
  | { status: "launch_options"; worktrees: MobileWorktree[]; cloud: MobileCloudLaunch[]; sign_in: MobileSignInOption[]; local?: MobileLocalLaunch; api_key?: MobileApiKeyLaunch[]; local_runtimes?: MobileRuntimeLaunch[] }
  | { status: "todo"; board: TodoBoard }
  | { status: "alerts"; alerts: MobileAlerts }
  | { status: "calendar"; calendar: MobileCalendar }
  | { status: "mail"; mail: MobileMailView }
  | { status: "schedules"; schedules: ScheduledAgentPrompt[]; time_zone: string; next_runs: Record<string, string> }
  | { status: "renamed"; label: string }
  | { status: "colored"; color?: string | null }
  | { status: "reordered" }
  | { status: "closed" }
  | { status: "prompts"; prompts: ProjectAgentPrompt[] }
  | { status: "agent_status"; report: MobileAgentStatus }
  | { status: "agent_transcript"; transcript: MobileAgentTranscript }
  /** `outcome` is `services::next_prompt::Status`'s word; `status` names the response. */
  | { status: "agent_next_prompt"; text: string | null; outcome: string; model?: string | null }
  /** `outcome` is `services::mail_complete::Status`'s word. */
  | { status: "mail_complete"; text: string | null; outcome: string; model?: string | null }
  | { status: "seen" }
  | { status: "held"; held_id: string }
  | { status: "desktop_images"; images: DesktopImage[] }
  | { status: "tab_worktrees"; worktrees: MobileWorktree[]; current?: string; carries: boolean }
  | { status: "tab_chats"; supported: boolean; chats: MobileChatRow[]; next?: number }
  | { status: "assistant_models"; models: string[]; rows: AssistantModelRow[]; current?: string }
  | { status: "worktree_moved"; moved: "carried" | "fresh" }
  | { status: "attached"; attachment: InboxAttachment }
  | { status: "markup_questions"; asks: MobileMarkupAsk[]; ticks: MarkupTick[] }
  | { status: "present_state"; talks: MobilePresentTalk[] }
  | ({ status: "local_models" } & MobileLocalModelList)
  | Extract<MobileVpnResponse, { status: "vpn" }>
  | { status: "cli_overview"; clis: CliOverviewRow[] }
  | { status: "error"; code: string; message: string };

/** The five presses the phone's clicker may send a deck presenter
 * (`protocol::PresentAction`); never end, goto or the grid. */
export type PresentRemoteAction = "next" | "prev" | "next_slide" | "prev_slide" | "black";

/** One talk a deck presenter runs, as the phone's clicker reads it
 * (`protocol::MobilePresentTalk`, camelCase on every hop): an opaque talk id
 * and the deck's leaf name — never a path or a project id. `stop` is the stop
 * index the phone echoes back as `from`. The sidecar re-checks every field.
 * `path` (the deck file) goes to the sidecar only, which matches it against
 * the phone's deck token and never sends it on. */
export interface MobilePresentTalk {
  id: string;
  name: string;
  path?: string;
  slide: number;
  total: number;
  step: number;
  steps: number;
  overlay?: number;
  overlays?: number;
  stop: number;
  notes: string;
  black: boolean;
  elapsedMs: number;
  paused: boolean;
}

/** One agent tab closed in the scope, as the phone's "Recently closed" row
 * shows it: the opaque id minted at close, never the session id. */
export interface ClosedAgentTabRow { id: string; label: string; agent: string; closed_at: number }

/** One image the desktop offers the phone's composer — an opaque id and a
 * folder label, never a path (`services::desktop_images`). */
export interface DesktopImage { id: string; name: string; source: string; size?: number; age_secs?: number; width?: number; height?: number }
/** A file that landed in the project's `.tabtivity/inbox/`: what the phone's own
 * upload gets back, so the two ways of filling the inbox read alike. */
export interface InboxAttachment { name: string; reference: string; size: number }

/** An agent's open markup question as the sidecar gets it
 * (`protocol::MobileMarkupAsk`): the file's leaf name, and — for the Focus
 * banner — its project-relative `path`, which the sidecar seals into a files
 * row and never passes on to the phone. */
interface MobileMarkupAsk {
  id: string;
  file_name?: string;
  path?: string;
  questions: { question: string; header?: string; options: { label: string; description?: string }[]; multi_select: boolean; page?: number; quote?: string }[];
}
/** One question's answer from the phone: indices and/or a typed Other…. */
export interface MobileMarkupAnswer { options?: number[]; other?: string | null }
