import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { liveTalks, watchDeckRemote } from "../../stores/deckRemote";
import { DECK_REMOTE_CMD, type RemoteCommand } from "../../lib/viewers/deck/present";
import { restoreProjectScope, useProjectsStore } from "../../stores/projects";
import { phoneAlertDetail } from "../../lib/mobileAlertDetail";
import { localChoiceRows } from "./localChoiceRows";
import { BOX_SCOPE_PREFIX, boxMembersOfScope, boxScopeId, hydrateBoxScopeFromDisk, useBoxesStore } from "../../stores/boxes";
import { RESUMABLE_AGENTS } from "../../lib/agents/agentClis";
import { switchTabLocation } from "../../stores/agents/agentLocationSwitch";
import {
  ROOT_SCOPE,
  effectiveTabLocation,
  isResumableAgentTab,
  refreshWorkspaceScope,
  resumeArgsOf,
  useTabsStore,
  type TabEntry,
  type TabLocation,
} from "../../stores/tabs";
import { hostTabId, workerRunnable } from "../../stores/tabs/tabLocation";
import { markMobileTmuxReady, mobileTmuxReadiness } from "../../lib/terminal/mobileTmuxReady";
import { localSessionsAvailableNow } from "../../lib/terminal/localSessions";
import { ASSISTANT_SCOPE, type AssistantLaunch, type AssistantModelRow, assistantCurrentModel, assistantErrorCode, assistantModelRows, assistantNewChat, assistantOptions } from "../../lib/assistant";
import { ensureAssistantScopeHydrated, mountAssistantChat, startAssistantChat, switchAssistantModel } from "../../stores/assistantScope";
import { experimentalEnabled } from "../../lib/experimental";
import { ensureRootScopeHydrated, useRootOverlayStore } from "../../stores/rootOverlay";
import { closeTabInScope } from "../../lib/remote/closeRemoteTab";
import { useSettingsStore } from "../../stores/settings";
import { calendarColor, useCalendarStore, visibleCalendarIds } from "../../stores/calendar/calendar";
import { agentTabState, noteUserInput, useActivityStore } from "../../stores/activity";
import { useAgentModelsStore } from "../../stores/agents/agentModels";
import { persistScopeLayout, useAgentSchedulesStore } from "../../stores/agents/agentSchedules";
import { wakeAgentTab } from "../../stores/agents/agentTabStop";
import { notePhoneSawTab } from "../../lib/agents/agentTabStopMarks";
import { holdPhonePrompt } from "../../lib/agents/phoneHolds";
import { noteInputFrom } from "../../lib/agents/inputFrom";
import { answerMarkupAsk, dismissMarkupAsk, listTabMarkupAsks, listTabMarkupTicks, MARKUP_MCP_CHANGED, reopenMarkupAsk, type MarkupAnswer, type MarkupAnsweredTo, type MarkupTick } from "../../lib/viewers/markupQuestions";
import { MARKUPS_CHANGED } from "../../lib/viewers/markups";
import { markupErrorCode } from "../../lib/viewers/pdfMarkup";
import { queuePromptForTab, sendCollectedPrompt, useAgentPromptsStore, type ProjectAgentPrompt, type SentAgentPrompt } from "../../stores/agents/agentPrompts";
import { isSessionCommand } from "../../lib/agents/prompt/chart";
import { runsLocally, undoAgentClear } from "../../stores/agents/agentClearUndo";
import { chatsOffered, findResumeTarget, listChats, resumeAgentChat, type StoredChat } from "../../lib/agents/agentChats";
import { chatOfToken, phoneChatRows, type MobileChatRow } from "../../lib/mobileChats";
import { reopenClosedAgentTab, useClosedAgentTabsStore } from "../../stores/agents/closedAgentTabs";
import { archiveTabs, canArchiveTab, restoreArchivedTab, type ArchivedTab } from "../../stores/tabArchive";
import { isTabColor } from "../../lib/theme/tabColors";
import { mobileUsageText, type AgentUsageReport } from "../../lib/agents/agentUsage";
import type { CliOverviewRow } from "../../../shared/cliOverview";
import { METRIC, agentLabel, agentPromptLeaf, sub } from "../../lib/usageMetrics";
import { dayKey } from "../../lib/usageRollup";
import { isHostPinned, phoneCreateVerdict, phoneListsTab, phoneProjectFolder, phoneReachesTab, projectHostKind } from "../../lib/projectTabHost";
import { resolveProjectDirectory, type CalendarEvent, type CalendarTask, type ProjectEntry, type Subtask, type TaskColumn } from "../../types";
import type { MailFolder, MailHeader } from "../../types/mail";
import { addSubtask, boardColumns, columnOf, dropAccepted, fallbackColumnId, provisionalRank, toggleTaskDone } from "../../lib/todoBoard";
import { addDays, monthGrid, toStamp } from "../../lib/calendar/calendarTime";
import { eventColor } from "../../lib/calendar/calendarCategories";
import { expandEvents, sortOccurrencesByDay } from "../../lib/calendar/recurrence";
import {
  formatAddress,
  formatMailDate,
  mailAccountsList,
  mailAiComplete,
  mailAiCompleteWarm,
  mailBody,
  mailDraftSave,
  mailDraftSend,
  mailFlag,
  mailFolders,
  mailHeaders,
  mailSync,
  stripFormatControls,
} from "../../lib/mail";
import { useMailStore } from "../../stores/mail";
import {
  AGENT_ITEMS,
  SHELL_ITEMS,
  buildCloudTabSpec,
  buildSignInTabSpec,
  buildStaticTabSpec,
  customAgentToItem,
  enabledInstalledAgentBins,
  type BuiltInAgentStatus,
  type StaticMenuItem,
} from "../../lib/tabs/newTabItems";
import { worktreeAgentSpec } from "../tabs/agentWorktrees";
import { probeLocalModelPlacement } from "../tabs/localModelGroup";
import { listLocalDrivers, loadOllamaModel } from "../../lib/agents/localDrivers";
import { localLaunchTabSpec, vibeLocalTabSpec } from "../../lib/agents/localTabSpec";
import { chatAgent, READER_AGENTS, readerAgent, readsLocalModel } from "../../lib/agents/agentReader";
import { completePromptFor, localAgentWorking, nextPromptArgs } from "../../lib/agents/nextPrompt";
import { agentWorktreeChoices, CARRIES_CONVERSATION, sameDir, worktreeName, type GitWorktree } from "../../lib/agents/agentWorktrees";
import { agentSwitchChoicesIn, moveAgentToWorktree, worktreeMoveDir } from "../../stores/agents/agentWorktreeSwitch";
import { cleanCloudSession, cleanCloudTask, cloudLaunch, cloudLaunchesFor } from "../../lib/agents/cloudSessions";
import { loginIdForCmd, signInLaunch } from "../../lib/agents/signInLaunch";
import { loadSignInWays } from "../../lib/agents/signInWays";
import { useI18nStore, useT } from "../../lib/i18n";
import { readUse24h } from "../../lib/timeFormat";
import { finishAlert } from "../../lib/alertDone";
import { useAlertsFeed, type AlertsFeed } from "../files/useAlertsFeed";
import { agentTurnEdges, type AgentTurnEdge, type MobileAgentState } from "../../lib/mobileAgentTurns";
import { freshGitDot, gitDotRows, type MobileGitDot, type MobileGitStateRow } from "../../lib/mobileGitDots";
import { divergedCount, divergedDiff, divergedList, divergedPreview, divergedResolve, type MobileDivergedFile, type MobilePreviewOp, type MobileSyncOp, type MobileSyncPreview } from "../../lib/mobileDiverged";
import { agentRosterFacts, agentRosterState, isRosterAgentKind, type AgentRosterFacts } from "../../lib/agents/agentRoster";
import {
  desktopTimeZone,
  localOccurrenceKey,
  nextScheduleOccurrence,
  scheduleSummary,
  upcomingSchedules,
  type ScheduleRule,
  type ScheduledAgentPrompt,
} from "../../lib/agents/agentSchedule";
import { BRAND, MOBILE_ACCESS_KEY, MOBILE_HOST_KEY, NAMES } from "../../lib/brand";
import { vpnConnectDirect, vpnConnectRefusal, vpnConnectWay, vpnList, vpnRefusal, vpnRestart, type MobileVpnAction, type MobileVpnResponse } from "../../lib/mobileVpn";
import { fileOf, pollVpnUp, vpnUsernameFor } from "../../lib/remote/vpn/vpnAutoConnect";
import { useVpnStatusStore } from "../../stores/remote/vpn/vpnStatus";
import { localModelMutate, localModelsList, type LocalModelAction, type MobileLocalModelList } from "../../lib/mobileLocalModels";
import { publicGroup, readRuntimeGroup, readRuntimeGroups, runtimeTarget, savedRuntimeList } from "./localRuntimeChoices";
import { kindLabelKey } from "../../lib/agents/localRuntimes";
import { VIBE_DRIVER_ID } from "../../lib/agents/runtimeOpen";
import { isLocalModelsOnly, runtimeModelsOffered } from "../../lib/projects/localModelsOnly";

const MOBILE_DESKTOP_EVENT = NAMES.mobileDesktopEvent;

interface AgentInfo { id: string; bin: string; installed: boolean }
/** `default`: the agent `default_agent_cmd` names, what the phone's Mark up
 * starts from a screen with no agent tab; sent only on that one row. */
interface CatalogAgent { id: string; label: string; modes: string[]; default?: boolean }
/** `subagents`: how many the session has at work, sent only when some are. */
interface AgentTabStatus { tmux_session: string; status: "working" | "question" | "interrupted" | "done"; model?: string; plan?: boolean; goal?: boolean; working_at?: number; done_at?: number; turn_started_at?: number; subagents?: number }
/** The same readings for an agent tab with no status: a finished turn stays
 * sorted among the finished ones on the phone after it has been read. */
interface AgentTabTiming { tmux_session: string; model?: string; plan?: boolean; goal?: boolean; working_at?: number; done_at?: number; turn_started_at?: number; subagents?: number }
interface AgentTabPrompt { text: string; at?: string }
/** `upcoming` carries the soonest scheduled messages, `at` desktop-local
 * `YYYY-MM-DDTHH:MM` like `next`. */
interface AgentTabSchedules { tmux_session: string; total: number; enabled: number; next?: string; upcoming: AgentTabPrompt[] }
interface AgentTabPrompts { tmux_session: string; prompts: AgentTabPrompt[] }
interface CreateRequest {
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
interface MobileSignInOption { agent_id: string; signed_in?: boolean; account?: string; alternate?: string; api_key?: boolean; api_budget_reached?: boolean }
/** An agent the ＋ can start on a stored API key (`api_key_saved`); a flag
 * only — no key, provider or amount crosses. */
interface MobileApiKeyLaunch { agent_id: string; budget_reached?: boolean }
/** The ＋ sheet's local-model group: the model the desktop's "+" drives and
 * the agents it offers for it. `ready` is false until the model sits on the
 * GPU (`probeLocalModelPlacement`) — a start then loads it first. */
interface MobileLocalAgent { id: string; label: string; caution: boolean }
interface MobileLocalLaunch { model: string; ready: boolean; agents: MobileLocalAgent[] }
/** The same for a saved runtime besides Ollama (`localRuntimeChoices.publicGroup`):
 * its `rt-…` id and name, the model its agents would drive, and each agent
 * with the code of why it cannot start, when it cannot. */
type MobileRuntimeLaunch = ReturnType<typeof publicGroup>
/** One row of `agent_logins` (`services::agent_auth::LoginStatus`). */
interface AgentLoginRow { id: string; signed_in: boolean; account: string | null; shared: boolean; api_key?: boolean; api_budget_reached?: boolean; api_key_saved?: boolean }
interface TodoColumn { id: string; name: string; position: number; done: boolean; archived: boolean; overdue?: boolean; due_today?: boolean; color?: string }
interface TodoSubtask { id: string; title: string; done: boolean }
interface TodoTaskInput {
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
interface TodoBoard { columns: TodoColumn[]; tasks: TodoCard[]; calendars: TodoCalendar[]; projects: TodoProject[] }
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
interface MobileAlerts { enabled: boolean; items: MobileAlertItem[] }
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
interface MobileCalendar { month: string; week_start: 0 | 1; calendars: MobileCalendarInfo[]; events: MobileCalendarEvent[]; truncated: boolean }
interface MobileCalendarEventInput { calendar_id: string; start: string; end: string; all_day: boolean; title: string; location: string; notes: string; conference: string; category: string; status: string }
type CalendarAction =
  | { type: "create_event"; event: MobileCalendarEventInput }
  | { type: "update_event"; event_id: string; event: MobileCalendarEventInput }
  | { type: "delete_event"; event_id: string }
  | { type: "create_calendar"; name: string; color: string }
  | { type: "update_calendar"; calendar_id: string; name: string; color: string; visible: boolean }
  | { type: "delete_calendar"; calendar_id: string };
interface MobileMailFolder { id: string; name: string; kind: string; unread: number; total: number }
interface MobileMailAccount { id: string; label: string; address: string; folders: MobileMailFolder[] }
interface MobileMailHeader { id: string; subject: string; sender: { name?: string; address: string }; date: string; seen: boolean; flagged: boolean; answered: boolean; has_attachments: boolean; preview: string }
interface MobileMailAttachment { filename: string; mime: string; size: number }
type MailMarkAction = "seen" | "unseen" | "flag" | "unflag";
type MobileMailView =
  | { view: "overview"; accounts: MobileMailAccount[]; actions: boolean; reply: boolean }
  | { view: "folder"; folder: MobileMailFolder; messages: MobileMailHeader[]; total: number; offset: number; syncing?: boolean }
  | { view: "message"; message: MobileMailHeader; body: string; truncated: boolean; attachments: MobileMailAttachment[] };
type TodoAction =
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
interface MobileAgentTally { prompts: number; worked_s: number; decisions: number; done: number }
interface MobileAgentStatus {
  state: MobileAgentState;
  label: string;
  agent?: string;
  project: string;
  today: MobileAgentTally;
  usage: MobileAgentUsage;
}
/** Mirrors `services::agent_transcript::AgentTranscript` on the wire. */
interface MobileAgentTranscript {
  available: boolean;
  reason?: string;
  version?: string;
  unchanged?: boolean;
  entries: { kind: string; text: string; at?: string; cut?: boolean; subagent?: string; role?: string }[];
  truncated: boolean;
  agentsEarlier?: number;
  /** Codex's context and rate-limit figures, passed through untouched. */
  usage?: { contextLeft?: number; session?: { used: number; resetsAt?: number }; week?: { used: number; resetsAt?: number } };
}
interface MobileScheduleInput { enabled: boolean; message: string; rule: ScheduleRule }
type ScheduleMutation =
  | { type: "create"; schedule: MobileScheduleInput }
  | { type: "update"; schedule_id: string; schedule: MobileScheduleInput }
  | { type: "delete"; schedule_id: string };
interface MobilePromptInput { message: string }
type PromptMutation =
  | { type: "create"; prompt: MobilePromptInput }
  | { type: "update"; prompt_id: string; prompt: MobilePromptInput }
  | { type: "delete"; prompt_id: string }
  | { type: "send"; prompt_id: string; tmux_session: string };
type DesktopRequest =
| { type: "catalog"; request_id: string; project_id?: string }
  | { type: "activity"; request_id: string }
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
type DesktopResponse =
| { status: "catalog"; agents: CatalogAgent[]; statuses: AgentTabStatus[]; schedules: AgentTabSchedules[]; prompts: AgentTabPrompts[]; timings: AgentTabTiming[]; closed: ClosedAgentTabRow[]; git?: MobileGitDot; diverged?: number }
  | { status: "activity"; statuses: AgentTabStatus[]; prompts: AgentTabPrompts[] }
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
interface ClosedAgentTabRow { id: string; label: string; agent: string; closed_at: number }

/** One image the desktop offers the phone's composer — an opaque id and a
 * folder label, never a path (`services::desktop_images`). */
interface DesktopImage { id: string; name: string; source: string; size?: number; age_secs?: number; width?: number; height?: number }
/** A file that landed in the project's `.tabtivity/inbox/`: what the phone's own
 * upload gets back, so the two ways of filling the inbox read alike. */
interface InboxAttachment { name: string; reference: string; size: number }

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
interface MobileMarkupAnswer { options?: number[]; other?: string | null }

interface CatalogChoice { public: CatalogAgent; item: StaticMenuItem }

async function agentChoices(): Promise<CatalogChoice[]> {
  const settings = useSettingsStore.getState().settings;
  const agents = await invoke<AgentInfo[]>("list_agents");
  const installed = new Set(agents.filter((entry) => entry.installed).map((entry) => entry.bin));
  // A registry id or a binary, as the "+" menu reads it; Claude when unset.
  const defaultCmd = settings?.default_agent_cmd || "claude";
  const defaultBin = agents.find((entry) => entry.id === defaultCmd)?.bin ?? defaultCmd;
  const disabled = new Set(settings?.disabled_agents ?? []);
  const builtins = AGENT_ITEMS.filter(
    (item) =>
      installed.has(item.cmd) &&
      !disabled.has(item.cmd) &&
      item.cmd in RESUMABLE_AGENTS,
  );
  const custom = (settings?.custom_agents ?? [])
    .filter((item) => item.resumeArgs?.length)
    .map(customAgentToItem);
  const customFound = custom.length
    ? new Set(await invoke<string[]>("probe_binaries", { bins: custom.map((item) => item.cmd) }))
    : new Set<string>();
  const items = [...builtins, ...custom.filter((item) => customFound.has(item.cmd))];
  return Promise.all(
    items.map(async (item) => ({
      item,
      public: {
        id: await invoke<string>("mobile_opaque_id", { domain: "agent", value: item.cmd }),
        label: item.label,
        // Always empty: Tabtivity no longer launches an agent into a permission
        // mode, so there is no launch mode for the phone to pick. The phone can
        // still change the mode of a *running* session, which it does the way a
        // person would — pressing Shift+Tab and reading the TUI's own status
        // line back (`mobile-web/src/terminal/agentModes.ts`).
        modes: [] as string[],
        ...(item.cmd === defaultBin ? { default: true } : {}),
      },
    })),
  );
}

/** The one gate every bridge handler applies before it touches a project: the
 * per-project Mobile switch is on. Every project type has one and nothing else
 * narrows it (`docs/mobile_every_project_type_plan.md`); what the phone can
 * reach INSIDE a remote, container or VM project is the tabs' business
 * (`phoneTabs`, `create`). */
function mobileProject(projectId: string | undefined) {
  if (!projectId) return undefined;
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === projectId);
  return project?.[MOBILE_ACCESS_KEY] ? project : undefined;
}

/** The scope's tabs the phone can list: all of a local project's, box's,
 * root's, assistant's and remote project's (a host tab too: the sidecar
 * attaches to it over the desktop's SSH master), and of a container or VM
 * project only those with a local tmux session (`lib/projectTabHost`
 * `phoneListsTab`). EVERY per-tab handler of this bridge reads its tabs
 * through here, so a tab the phone cannot list is `tab_not_found` to all of
 * them, as the sidecar's catalog does not list it. Create and reopen keep
 * `phoneReachesTab`: a phone tab always starts on this machine. */
function phoneTabs(scopeId: string): TabEntry[] {
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === scopeId);
  return (useTabsStore.getState().tabsByScope[scopeId] ?? []).filter((tab) => phoneListsTab(project, tab, scopeId));
}

/** A scope the phone may reach, in the four facts a handler needs of it. A
 * project with its Mobile switch on, or — #31aa — a box with its own: the
 * sidecar hands the desktop a `box:<id>` scope id as the "project id", and
 * that is the tab store's key for the box's tabs exactly as a project id is
 * for a project's, so the same handlers serve both once the identity, the
 * home directory and the export target come from here rather than from a
 * `ProjectEntry`. The box's switch is the one consent consulted: its tabs run
 * locally whatever its members are, and a member's own switch stays about the
 * member's own tabs. */
interface MobileScope {
  /** The tab store's scope key: the project id, or `box:<id>`. */
  id: string;
  name: string;
  /** Where a new tab starts and the inbox lives: the project or box folder. */
  cwd: string;
  /** The project.json a persist exports to; "" for a box, whose layout lives
   *  in the state dir only (the tab store's own rule for box scopes). */
  localFile: string;
  /** The project behind a project scope. */
  project?: ProjectEntry;
}

/** The one thing the root gate needs that no store holds: whether a root agent
 * started now would run fenced (`root_mcp_status`'s `review_enforced`). Read
 * when the bridge mounts and again, in the background, each time the gate is
 * asked — `mobileScope` is synchronous, so it answers from the last reading
 * and stays closed until there has been one. */
const rootFacts = { reviewEnforced: false };

function refreshRootFacts(): void {
  void invoke<{ review_enforced?: boolean }>("root_mcp_status")
    .then((status) => { rootFacts.reviewEnforced = status.review_enforced === true; })
    .catch(() => { rootFacts.reviewEnforced = false; });
}

/** The root console as a phone scope (`docs/context/root_console.md`, "On the
 * phone"). The sidecar's `discovery::root_open` is the perimeter; this is the
 * desktop-side repeat of the same rule, because the bridge is reachable without
 * going through it: the switch is on, and either root agents carry no MCP tools
 * or every write of theirs is staged behind a fence they cannot walk around. */
function mobileRootScope(): MobileScope | undefined {
  const settings = useSettingsStore.getState().settings;
  if (settings?.[MOBILE_HOST_KEY]?.root_access !== true) return undefined;
  refreshRootFacts();
  if (settings.root_mcp !== false) {
    const level = settings.root_mcp_review;
    if (level === "destructive" || level === "off" || !rootFacts.reviewEnforced) return undefined;
  }
  const cwd = useProjectsStore.getState().rootDir;
  if (!cwd) return undefined;
  return { id: ROOT_SCOPE, name: "Root", cwd, localFile: "" };
}

/** Whether the chat assistant is the phone's right now: the experimental flag
 * and the Mobile host's `assistant_access` not switched off (unset is on).
 * The desktop-side repeat of the sidecar's `discovery::assistant_open`, which
 * is the perimeter; `Settings::assistant_phone_open` is the same rule on the
 * typed settings. */
function assistantPhoneOpen(): boolean {
  const settings = useSettingsStore.getState().settings;
  return experimentalEnabled(settings, "assistant") && settings?.[MOBILE_HOST_KEY]?.assistant_access !== false;
}

/** The chat assistant as a phone scope (`docs/done/assistant_plan.md`, decision 12).
 * No project and no folder the phone may use: `cwd` is empty on purpose, so
 * the project-shaped paths that need one (a shell, an inbox, a worktree)
 * answer `project_ineligible` for it, and `create` takes its own branch. */
function mobileAssistantScope(): MobileScope | undefined {
  if (!assistantPhoneOpen()) return undefined;
  return { id: ASSISTANT_SCOPE, name: BRAND.assistant, cwd: "", localFile: "" };
}

function mobileScope(id: string | undefined): MobileScope | undefined {
  if (!id) return undefined;
  if (id === ROOT_SCOPE) return mobileRootScope();
  if (id === ASSISTANT_SCOPE) return mobileAssistantScope();
  if (id.startsWith(BOX_SCOPE_PREFIX)) {
    const box = useBoxesStore.getState().boxes.find((entry) => boxScopeId(entry.id) === id);
    // A box never opened has no folder yet; the switch resolves one on enable,
    // so this only refuses a bit hand-edited onto a folder-less record.
    if (!box?.[MOBILE_ACCESS_KEY] || !box.folder) return undefined;
    return { id, name: box.name, cwd: box.folder, localFile: "" };
  }
  const project = mobileProject(id);
  if (!project) return undefined;
  // The folder the sidecar uses (`discovery::mobile_root`): a remote project's
  // local mirror, none for a VM without one.
  return { id: project.id, name: project.name, cwd: phoneProjectFolder(project), localFile: project.local_file, project };
}

/** Every scope the phone may reach right now: root behind its gate, the
 * opted-in projects, then the opted-in boxes. Walked from the lists rather
 * than the tab store's scope keys so that each switch and the trust tiers gate
 * its entry: a scope key is not a permission. */
function allMobileScopes(): MobileScope[] {
  const projects = useProjectsStore.getState().projects.flatMap((entry) => mobileScope(entry.id) ?? []);
  const boxes = useBoxesStore.getState().boxes.flatMap((entry) => mobileScope(boxScopeId(entry.id)) ?? []);
  const root = mobileScope(ROOT_SCOPE);
  const assistant = mobileScope(ASSISTANT_SCOPE);
  return [...(root ? [root] : []), ...(assistant ? [assistant] : []), ...projects, ...boxes];
}

/** Load a scope's saved tabs when the desktop has not opened it this session.
 * A box is read here only because a request names it (close, colour, reorder,
 * a create), never in the background: hydrating a scope mounts its tabs and
 * spawns every saved terminal. The box's own restore reads (member roots kept),
 * so the phone's read cannot beat it with a plainer one. A failed read leaves
 * the scope unhydrated; a caller that must not go on without it hydrates the
 * box itself (`create`). */
async function restoreScope(scope: MobileScope): Promise<void> {
  if (scope.project) await restoreProjectScope(scope.project).catch(() => {});
  else if (scope.id === ROOT_SCOPE) await ensureRootScopeHydrated();
  else if (scope.id === ASSISTANT_SCOPE) await ensureAssistantScopeHydrated();
  else if (scope.id.startsWith(BOX_SCOPE_PREFIX)) await hydrateBoxScopeFromDisk(scope.id).catch(() => false);
}

/** The phone receives these already-derived activity facts only. The desktop
 * owns terminal output and prompt classification, while the sidecar maps the
 * tmux names back to opaque phone-visible tab ids. */
function agentStatuses(projectId?: string): AgentTabStatus[] {
  const scope = mobileScope(projectId);
  return scope ? projectAgentStatuses(scope.id) : [];
}

/** What the phone is told one agent tab is doing: the shared roster's
 * reading (`lib/agents/agentRoster`), so the phone and the desktop cockpit
 * give one tab one answer. */
function mobileAgentState(ptyId: string): MobileAgentState {
  return agentRosterState(ptyId);
}

/**
 * Every phone-reachable agent tab's state, by tmux session — the snapshot the
 * push edges are found between. Root's tabs are included on its switch alone:
 * `mobileRootScope`'s review probe is a backend call, too costly per activity
 * change, and the sidecar's catalog (`discovery::root_open`) is what decides
 * whether a notice names a root tab at all.
 */
/** The scopes whose agent tabs a phone can reach, and so hear about. */
function agentTurnScopes(): string[] {
  const scopes = [
    ...useProjectsStore.getState().projects.flatMap((entry) => mobileScope(entry.id) ?? []),
    ...useBoxesStore.getState().boxes.flatMap((entry) => mobileScope(boxScopeId(entry.id)) ?? []),
  ].map((scope) => scope.id);
  if (useSettingsStore.getState().settings?.[MOBILE_HOST_KEY]?.root_access === true) scopes.push(ROOT_SCOPE);
  if (assistantPhoneOpen()) scopes.push(ASSISTANT_SCOPE);
  return scopes;
}

function agentTurnSnapshot(): Map<string, MobileAgentState> {
  const snapshot = new Map<string, MobileAgentState>();
  for (const scopeId of agentTurnScopes()) {
    for (const tab of phoneTabs(scopeId)) {
      if (isAgentKind(tab.kind) && tab.tmuxSession) snapshot.set(tab.tmuxSession, mobileAgentState(`${scopeId}:${tab.key}`));
    }
  }
  return snapshot;
}

/** How long activity changes are gathered before one comparison. Short
 * enough that a question reaches the phone at once; long enough that a burst
 * of output does not walk every tab of every scope per chunk. */
const AGENT_TURN_SETTLE_MS = 500;

/** An agent tab as the phone counts one (`isRosterAgentKind`). */
function isAgentKind(kind: TabEntry["kind"]): boolean {
  return isRosterAgentKind(kind);
}

/** The wire timing fields of a tab's shared roster facts. */
function withTimings<Row extends AgentTabTiming>(row: Row, facts: AgentRosterFacts): Row {
  if (facts.model) row.model = facts.model;
  if (facts.plan) row.plan = true;
  if (facts.goal) row.goal = true;
  if (facts.subagents) row.subagents = facts.subagents;
  if (facts.workingAt !== undefined) row.working_at = facts.workingAt;
  if (facts.doneAt !== undefined) row.done_at = facts.doneAt;
  if (facts.turnStartedAt !== undefined) row.turn_started_at = facts.turnStartedAt;
  return row;
}

function projectAgentStatuses(projectId: string): AgentTabStatus[] {
  return phoneTabs(projectId).flatMap((tab) => {
    if (!isAgentKind(tab.kind) || !tab.tmuxSession) return [];
    if (mobileAgentState(`${projectId}:${tab.key}`) === "idle") return [];
    // The phone sorts by these and tags the row with the model; the answer is
    // whatever the desktop knows at this poll, so the phone can be one poll
    // behind, never wrong.
    const facts = agentRosterFacts(projectId, tab, Date.now());
    if (facts.state === "idle") return [];
    return [withTimings<AgentTabStatus>({ tmux_session: tab.tmuxSession, status: facts.state }, facts)];
  });
}

/** Timings of the agent tabs `projectAgentStatuses` leaves out (a quiet or
 * already-read tab), so the phone's "last working" sort keeps a read turn in
 * its place among the finished ones instead of dropping it to its tab-bar spot
 * — and their model, so a quiet card is tagged like a busy one. A background
 * subagent works on after the turn is over. */
function projectAgentTimings(projectId: string): AgentTabTiming[] {
  return phoneTabs(projectId).flatMap((tab) => {
    if (!isAgentKind(tab.kind) || !tab.tmuxSession) return [];
    if (mobileAgentState(`${projectId}:${tab.key}`) !== "idle") return [];
    const row = withTimings<AgentTabTiming>({ tmux_session: tab.tmuxSession }, agentRosterFacts(projectId, tab, Date.now()));
    return row.model === undefined && !row.plan && !row.goal && !row.subagents && row.working_at === undefined && row.done_at === undefined && row.turn_started_at === undefined ? [] : [row];
  });
}

function agentTimings(projectId?: string): AgentTabTiming[] {
  const scope = mobileScope(projectId);
  return scope ? projectAgentTimings(scope.id) : [];
}

/** The same facts for *every* scope the phone may reach — projects and boxes
 * alike — for its flat activity list. */
function allAgentStatuses(): AgentTabStatus[] {
  return allMobileScopes().flatMap((scope) => projectAgentStatuses(scope.id));
}

/** How many prompts of an agent tab's tail ride with an answer, and how much of
 * each. Both are re-applied at the browser boundary by the sidecar; these are
 * what makes the desktop send a readable list rather than a transcript. */
const MOBILE_PROMPT_TAIL = 5;
const MOBILE_PROMPT_CHARS = 240;

/** The prompt history rows that went to `tab`, newest last, as card lines.
 * Matched by the tab's launch id only: a label ("OpenCode") is shared by every
 * tab of that agent the project ever had. The history is loaded on first use;
 * until it arrives the tab shows what it would have without it. */
function historyPromptsOf(projectId: string, tab: TabEntry): AgentTabPrompt[] {
  if (!tab.sessionId) return [];
  const store = useAgentPromptsStore.getState();
  const history = store.historyByProject[projectId];
  if (!history) {
    if (!historyAsked.has(projectId)) {
      historyAsked.add(projectId);
      void store.loadHistory(projectId).catch(() => historyAsked.delete(projectId));
    }
    return [];
  }
  return history
    .filter((row: SentAgentPrompt) => (row.tab_id ?? row.session_id) === tab.sessionId && row.result !== "missed" && row.result !== "failed")
    .sort((a, b) => a.sent_at.localeCompare(b.sent_at))
    .slice(-MOBILE_PROMPT_TAIL)
    .map((row) => ({ text: row.message.slice(0, MOBILE_PROMPT_CHARS), at: row.sent_at }));
}
const historyAsked = new Set<string>();

/**
 * The prompt history records a phone send before Codex has written the
 * corresponding rollout item. Keep that timestamp on the card until the
 * rollout catches up, then prefer the transcript's own instant. A close pair
 * with the same text is one prompt; an intentional later repeat remains one
 * row of its own.
 */
function mergePromptRows(recent: readonly { text: string; at: string }[], sent: readonly AgentTabPrompt[]): AgentTabPrompt[] {
  const rows = [
    ...recent.map((prompt) => ({ text: prompt.text.slice(0, MOBILE_PROMPT_CHARS), at: prompt.at, source: "transcript" as const })),
    ...sent.map((prompt) => ({ ...prompt, source: "sent" as const })),
  ].sort((left, right) => (left.at ?? "").localeCompare(right.at ?? ""));
  const merged: AgentTabPrompt[] = [];
  for (const row of rows) {
    const previous = merged[merged.length - 1];
    const sameText = previous?.text === row.text;
    const previousAt = previous?.at ? Date.parse(previous.at) : NaN;
    const rowAt = row.at ? Date.parse(row.at) : NaN;
    const sameSend = sameText && Number.isFinite(previousAt) && Number.isFinite(rowAt)
      && Math.abs(previousAt - rowAt) <= 2 * 60_000;
    if (sameSend) {
      // A rollout timestamp is the CLI's source of truth once it is present.
      if (row.source === "transcript") merged[merged.length - 1] = { text: row.text, at: row.at };
      continue;
    }
    merged.push({ text: row.text, at: row.at });
  }
  return merged.slice(-MOBILE_PROMPT_TAIL);
}

/**
 * What each agent tab of a scope was last asked — the tail the model tag is
 * read with, published so the phone's lists can say it without opening the
 * session.
 *
 * Every agent tab is answered for, not only the ones with a status: a session
 * nobody has prompted since this morning is exactly the one whose last prompt
 * is worth reading, and `projectAgentStatuses` drops it before it ever reaches
 * its own refresh. The store's 10s floor is what keeps a 5s poll honest — one
 * tail read per tab between two polls, the same read the Agents view here
 * already pays for.
 */
function projectAgentPrompts(projectId: string): AgentTabPrompts[] {
  const models = useAgentModelsStore.getState();
  return phoneTabs(projectId).flatMap((tab) => {
    if (!isAgentKind(tab.kind) || !tab.tmuxSession) return [];
    void models.refresh(projectId, tab);
    const prompts = tabPromptRows(projectId, tab);
    return prompts.length ? [{ tmux_session: tab.tmuxSession, prompts }] : [];
  });
}

/** One agent tab's prompt tail, newest last, from what the model store holds
 * now — the caller decides whether to have it re-read first. */
function tabPromptRows(projectId: string, tab: TabEntry): AgentTabPrompt[] {
  const models = useAgentModelsStore.getState();
  const ptyId = `${projectId}:${tab.key}`;
  const recent = models.recentByTab[ptyId] ?? [];
  // An agent whose transcript is not read (OpenCode, Gemini, …) is known to
  // have been asked what Tabtivity itself sent it: the composers here and on the
  // phone and the schedules all record into the prompt history.
  const sent = historyPromptsOf(projectId, tab);
  // Last, the prompt off the pane's own screen (`lib/agents/prompt/echo`); it
  // carries no time, and a row without one is honest about that rather than
  // inventing the read's. Not for OpenCode: its full-screen TUI has no prompt
  // echo, and the reader took its panels for prompts.
  const fallback = tab.cmd === "opencode" ? undefined : models.promptByTab[ptyId];
  const promptTail = mergePromptRows(recent, sent);
  return promptTail.length
    ? promptTail
    : sent.length
      ? sent
      : fallback
        ? [{ text: fallback.slice(0, MOBILE_PROMPT_CHARS) }]
        : [];
}

/** The prompt the turn that just finished in `tmuxSession` answered, read
 * fresh: the store's 10s floor could still hold the turn before a quick one. */
async function finishedTurnPrompt(tmuxSession: string): Promise<string | undefined> {
  const found = agentTurnScopes().flatMap((scopeId) =>
    phoneTabs(scopeId).flatMap((tab) =>
      isAgentKind(tab.kind) && tab.tmuxSession === tmuxSession ? [{ scopeId, tab }] : []))[0];
  if (!found) return undefined;
  await useAgentModelsStore.getState().refresh(found.scopeId, found.tab, true).catch(() => undefined);
  const rows = tabPromptRows(found.scopeId, found.tab);
  return rows[rows.length - 1]?.text;
}

/** Tell the sidecar about one turn edge. A finished turn carries its prompt;
 * a backend or sidecar that predates the field refuses the request, and is
 * told the bare edge instead (exported for tests). */
export async function reportAgentTurn(edge: AgentTurnEdge): Promise<void> {
  const send = (prompt?: string) => invoke<{ status?: string }>("mobile_admin", {
    request: { type: "agent_turn", tmux_session: edge.tmuxSession, status: edge.status, ...(prompt ? { prompt } : {}) },
  });
  const prompt = edge.status === "done" ? await finishedTurnPrompt(edge.tmuxSession) : undefined;
  if (!prompt) return void (await send());
  const answer = await send(prompt).catch(() => undefined);
  if (answer?.status !== "ok") await send();
}

function agentPrompts(projectId?: string): AgentTabPrompts[] {
  const scope = mobileScope(projectId);
  return scope ? projectAgentPrompts(scope.id) : [];
}

function allAgentPrompts(): AgentTabPrompts[] {
  return allMobileScopes().flatMap((scope) => projectAgentPrompts(scope.id));
}

/** How many upcoming scheduled prompts a phone tab card lists. */
const MAX_UPCOMING_SCHEDULES = 3;

/** Each agent tab's scheduled-prompt summary, computed here against the desktop
 * clock the way the Agents view computes the line under a tab. It rides with the
 * catalog because the phone's project overview shows one line per tab: asking
 * per tab would be a desktop round trip per agent on every 5s poll. */
async function agentScheduleSummaries(projectId?: string): Promise<AgentTabSchedules[]> {
  const scope = mobileScope(projectId);
  if (!scope) return [];
  const targets = phoneTabs(scope.id).flatMap((tab) =>
    isAgentKind(tab.kind) && tab.tmuxSession && tab.scheduleTargetId
      ? [{ tmux: tab.tmuxSession, target: tab.scheduleTargetId }]
      : [],
  );
  const now = new Date();
  return Promise.all(targets.map(async ({ tmux, target }) => {
    const schedules = await invoke<ScheduledAgentPrompt[]>("agent_schedules_list", {
      projectId: scope.id,
      scheduleTargetId: target,
    }).catch(() => [] as ScheduledAgentPrompt[]);
    const summary = scheduleSummary(schedules, now);
    return {
      tmux_session: tmux,
      total: summary.total,
      enabled: summary.enabled,
      next: summary.next ? localOccurrenceKey(summary.next) : undefined,
      upcoming: upcomingSchedules(schedules, now, MAX_UPCOMING_SCHEDULES)
        .map(({ message, at }) => ({ text: message, at: localOccurrenceKey(at) })),
    };
  }));
}

/** Whether the phone may start a tab of `kind` in the scope: the project's
 * verdict (`lib/projectTabHost.phoneCreateVerdict`) against the kind. */
function phoneMayCreate(scope: MobileScope, kind: CreateRequest["kind"]): boolean {
  const verdict = phoneCreateVerdict(scope.project);
  return verdict === "all" || (verdict === "agents" && kind === "agent");
}

/** The folder a box tab named by `place` starts in, from the live stores — the
 * bridge's own check beside the sidecar's: the member must be one of this box's
 * (`boxMembersOfScope`, which leaves out a Local-models-only member and a
 * host-only one) and not a container, whose tabs run on this computer rather
 * than in it. `undefined` for anything else, which the caller refuses; it never
 * falls back to the box folder. */
function boxPlaceDir(scopeId: string, place: string): string | undefined {
  if (!scopeId.startsWith(BOX_SCOPE_PREFIX)) return undefined;
  const projects = useProjectsStore.getState().projects;
  const member = boxMembersOfScope(scopeId, useBoxesStore.getState().boxes, projects).find((entry) => entry.id === place);
  if (!member || projectHostKind(projects.find((entry) => entry.id === place)) === "container") return undefined;
  return member.dir;
}

async function create(request: CreateRequest, t: ReturnType<typeof useT>): Promise<DesktopResponse> {
  const scope = mobileScope(request.project_id);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  // A place is a box's member and rides with a shell or a plain agent only.
  if (request.place !== undefined && (
    !scope.id.startsWith(BOX_SCOPE_PREFIX) || request.assistant || request.host !== undefined || request.worktree
    || request.cloud || request.sign_in || request.like_tab || request.teleport
  )) {
    return { status: "error", code: "invalid_request", message: "A place names a box member and nothing else" };
  }
  // A chat of the assistant scope is its own thing: the phone names a launch,
  // never an agent, a folder or a mode.
  if (scope.id === ASSISTANT_SCOPE || request.assistant) return createAssistantChat(scope, request);
  // The sidecar's `creatable` is the perimeter; this repeats it, because the
  // bridge is reachable without going through it. A tab of a remote host, a
  // container or a VM has no local tmux session to attach to, so only a remote
  // project's agents (which run in the mirror) and a local scope's anything.
  if (!phoneMayCreate(scope, request.kind)) {
    return { status: "error", code: "not_attachable", message: "A new tab here would run where the phone cannot attach" };
  }
  if (request.host !== undefined) return createOnHost(scope, request, t);
  const cwd = request.place === undefined ? scope.cwd : boxPlaceDir(scope.id, request.place);
  if (request.place !== undefined && !cwd) {
    return { status: "error", code: "place_not_found", message: "That place is not one of the box's members" };
  }
  if (!cwd) return { status: "error", code: "project_ineligible", message: "Project folder is unavailable" };
  // The new tab must be in the *shown* scope to get a terminal at all, so the
  // desktop goes there first — the project's activation, or the box's open.
  await enterScope(scope);
  const requestHash = await invoke<string>("mobile_opaque_id", {
    domain: "request",
    value: request.idempotency_key,
  });

  let spec: Omit<TabEntry, "key">;
  if (request.local) {
    if (request.kind !== "agent" || request.agent_id || request.mode || request.worktree || request.cloud || request.sign_in || request.teleport) {
      return { status: "error", code: "invalid_request", message: "A local-model agent names nothing else" };
    }
    if (request.local_runtime) {
      const made = await runtimeTabSpec(scope, request.local_runtime, request.local, cwd, t);
      if ("error" in made) return made.error;
      spec = made.spec;
    } else {
    const local = await localChoices(scope);
    const choice = local?.choices.find((entry) => entry.public.id === request.local);
    if (!local || !choice) return { status: "error", code: "unknown_agent", message: "Local model agent is unavailable" };
    try {
      spec = choice.driver
        ? await localLaunchTabSpec(scope.id, choice.driver, choice.public.label, local.model, cwd)
        : await vibeLocalTabSpec(scope.id, local.model, cwd);
    } catch (error) {
      return { status: "error", code: "launch_failed", message: String(error) };
    }
    // The desktop "+" offers its agents only once the model is on the GPU;
    // the phone may start one earlier, so the load starts with it and the
    // first answer waits for it rather than crawling on a CPU copy.
    if (!local.ready) void loadOllamaModel(local.model, "gpu").catch(() => {});
    }
  } else if (request.teleport) {
    // A cloud tab's session, pulled onto this machine in a worktree of its
    // own: teleport checks out the session's branch, which in the project
    // folder would move every other tab there onto it (or offer to stash
    // their changes). Local projects only, as the desktop's worktree picker.
    const session = cleanCloudSession(request.teleport);
    const tab = phoneTabs(scope.id)
      .find((entry) => entry.tmuxSession === request.like_tab && entry.kind === "agent" && entry.cloud);
    if (!tab) return { status: "error", code: "tab_not_found", message: "Tab is unavailable" };
    const item = AGENT_ITEMS.find((entry) => entry.cmd === tab.cmd);
    const launch = item ? cloudLaunch(item.cmd, "open") : undefined;
    if (!session || !item || !launch?.session || !scope.project || projectHostKind(scope.project) !== "local") {
      return { status: "error", code: "unsupported_teleport", message: "This cloud session cannot be teleported here" };
    }
    let wt: GitWorktree;
    try {
      wt = await teleportWorktree(cwd, session);
    } catch (error) {
      return { status: "error", code: "worktree_failed", message: String(error) };
    }
    const cloudSpec = buildCloudTabSpec(item, launch, "", wt.path, t);
    spec = {
      ...cloudSpec,
      label: t("newTabMenu.agentWorktreeLabel", { agent: cloudSpec.label, branch: worktreeName(wt.path) }),
      args: launch.session(session),
    };
  } else if (request.sign_in) {
    // Built-ins only, as for cloud: a custom agent's login is not ours to
    // guess. The CLI is the phone's pick, or the one the named tab runs.
    let item: StaticMenuItem | undefined;
    if (request.like_tab) {
      const tab = phoneTabs(scope.id)
        .find((entry) => entry.tmuxSession === request.like_tab && entry.kind === "agent");
      if (!tab) return { status: "error", code: "tab_not_found", message: "Tab is unavailable" };
      item = AGENT_ITEMS.find((entry) => entry.cmd === tab.cmd);
    } else {
      const choice = (await agentChoices()).find((entry) => entry.public.id === request.agent_id);
      if (!choice) return { status: "error", code: "unknown_agent", message: "Agent is unavailable" };
      item = AGENT_ITEMS.includes(choice.item) ? choice.item : undefined;
    }
    if (!item) return { status: "error", code: "unsupported_sign_in", message: "Sign-in is unavailable for this agent" };
    // The version answer the phone's status carries too, so both read the tab alike.
    spec = buildSignInTabSpec(item, signInLaunch(item.cmd, request.sign_in === "alternate", await loadSignInWays()), cwd, t);
  } else if (request.kind === "shell") {
    // The sidecar's `shells_open` is the perimeter; this repeats its host-wide
    // half, because the bridge is reachable without going through it. Each
    // phone's own switch lives in the sidecar's device file and is checked
    // there alone (a request here names no phone the bridge could trust).
    if (useSettingsStore.getState().settings?.[MOBILE_HOST_KEY]?.shell_tabs !== true) {
      return { status: "error", code: "shells_off", message: "Shells are off for the phone" };
    }
    if (request.agent_id || request.mode) {
      return { status: "error", code: "invalid_request", message: "Shell requests cannot name an agent or mode" };
    }
    spec = buildStaticTabSpec(SHELL_ITEMS[0], cwd, t);
  } else {
    const choices = await agentChoices();
    const choice = choices.find((entry) => entry.public.id === request.agent_id);
    if (!choice) return { status: "error", code: "unknown_agent", message: "Agent is unavailable" };
    if (request.mode && !choice.public.modes.includes(request.mode)) {
      return { status: "error", code: "unsupported_mode", message: "Agent mode is unavailable" };
    }
    // The desktop "+"'s "<agent> (API)" row: a built-in a stored key can run,
    // pinned to the key; a plain request leaves the pick to Manage CLIs.
    let item = choice.item;
    if (request.api_key) {
      if (request.mode || request.cloud) {
        return { status: "error", code: "invalid_request", message: "An API-key agent names no mode or cloud session" };
      }
      const login = AGENT_ITEMS.includes(choice.item)
        ? (await agentLoginRows()).get(loginIdForCmd(choice.item.cmd))
        : undefined;
      if (!login?.api_key_saved) return { status: "error", code: "api_key_unavailable", message: "No API key is stored for this agent" };
      if (login.api_budget_reached) return { status: "error", code: "api_budget_reached", message: "The API key's monthly budget is spent" };
      item = { ...choice.item, label: t("newTabMenu.apiKeyEntry", { label: choice.item.label }), apiKey: true };
    }
    if (request.cloud) {
      // Built-ins only: a custom agent's own args are not ours to extend.
      const launch = scope.project && AGENT_ITEMS.includes(choice.item)
        ? cloudLaunch(choice.item.cmd, request.cloud)
        : undefined;
      if (!launch) return { status: "error", code: "unsupported_cloud", message: "Cloud session is unavailable" };
      const task = launch.needsTask ? cleanCloudTask(request.task) : "";
      if (task === null) return { status: "error", code: "task_required", message: "Cloud session needs a task" };
      spec = buildCloudTabSpec(choice.item, launch, task, cwd, t);
    } else if (request.worktree) {
      const wt = (await worktreesOf(scope)).find((entry) => entry.id === request.worktree)?.worktree;
      if (!wt) return { status: "error", code: "worktree_not_found", message: "Worktree is unavailable" };
      spec = wt.is_main
        ? buildStaticTabSpec(item, cwd, t)
        : worktreeAgentSpec(item, wt, t);
    } else {
      spec = buildStaticTabSpec(item, cwd, t);
    }
  }
  // A remote project's agent runs in the mirror (`cwd`), as the window runs
  // one by default; saved explicitly so a later default change cannot move it
  // to the host (`headless::create_tab` stamps the same).
  if (projectHostKind(scope.project) === "remote") spec = { ...spec, location: "local" };
  let created: TabEntry;
  try {
    // A box the desktop has not entered is read through the box's own restore
    // first: the generic hydration below has no member roots and would reset
    // every saved member-rooted agent tab to the box folder, and the save that
    // follows would write that back. A failed read refuses the create.
    if (scope.id.startsWith(BOX_SCOPE_PREFIX)) await hydrateBoxScopeFromDisk(scope.id);
    created = await useTabsStore.getState().hydrateThenCreateInScope({
      scope: scope.id,
      cwd,
      localFile: scope.localFile,
      requestHash,
      spec,
    });
  } catch (error) {
    return { status: "error", code: "persist_failed", message: String(error) };
  }
  if (!created.tmuxSession) {
    return { status: "error", code: "launch_failed", message: "Persistent terminal session was not created" };
  }
  if (scope.id === ROOT_SCOPE) useTabsStore.getState().revealTabInScope(ROOT_SCOPE, created.key);
  return { status: "created", tmux_session: created.tmuxSession };
}

/** The desktop's OpenVPN configs and their tunnels, while the root console is
 * the phone's: a tunnel reroutes the whole computer. The sidecar checks which
 * phone is asking. */
async function vpnFor(): Promise<DesktopResponse> {
  if (!mobileScope(ROOT_SCOPE)) return { status: "error", code: "project_ineligible", message: "The root console is off for the phone" };
  return vpnList();
}

/** Connect or restart one tunnel from the phone (`lib/mobileVpn`). */
async function vpnMutate(
  request: { action: MobileVpnAction; config: string; idempotency_key: string },
  t: ReturnType<typeof useT>,
): Promise<DesktopResponse> {
  const scope = mobileScope(ROOT_SCOPE);
  if (!scope) return { status: "error", code: "project_ineligible", message: "The root console is off for the phone" };
  if (request.action === "restart") return vpnRestart(request.config);
  const way = await vpnConnectWay();
  if (way === "terminal") return connectVpnInTerminal(scope, request.config, request.idempotency_key, t);
  const refused = await vpnConnectRefusal(request.config);
  if (refused) return vpnRefusal(refused);
  return way === "direct" ? vpnConnectDirect(request.config) : vpnRefusal("connect_unavailable");
}

/** A connect that asks for the computer password: a root-console shell tab
 * running the backend's connect script, for the phone to type it in. A resend
 * of the same request finds the tab it made rather than claiming the tunnel a
 * second time. */
async function connectVpnInTerminal(
  scope: MobileScope,
  config: string,
  idempotencyKey: string,
  t: ReturnType<typeof useT>,
): Promise<DesktopResponse> {
  if (useSettingsStore.getState().settings?.[MOBILE_HOST_KEY]?.shell_tabs !== true) {
    return { status: "error", code: "shells_off", message: "Shells are off for the phone" };
  }
  const cwd = scope.cwd;
  if (!cwd) return { status: "error", code: "project_ineligible", message: "Root folder is unavailable" };
  await enterScope(scope);
  const requestHash = await invoke<string>("mobile_opaque_id", { domain: "request", value: idempotencyKey });
  const made = useTabsStore.getState().tabsByScope[ROOT_SCOPE]?.find((tab) => tab.mobileRequestHash === requestHash);
  if (made?.tmuxSession) return { status: "created", tmux_session: made.tmuxSession };
  const refused = await vpnConnectRefusal(config);
  if (refused) return vpnRefusal(refused);
  let command: string;
  try {
    command = await invoke<string>("openvpn_phone_connect_command", { config, username: vpnUsernameFor(config) ?? null });
  } catch (error) {
    console.warn("VPN connect from the phone could not be prepared", error);
    return vpnRefusal("connect_unavailable");
  }
  const name = fileOf(config);
  let created: TabEntry;
  try {
    created = await useTabsStore.getState().hydrateThenCreateInScope({
      scope: scope.id,
      cwd,
      localFile: scope.localFile,
      requestHash,
      spec: { ...buildStaticTabSpec(SHELL_ITEMS[0], cwd, t), label: "OpenVPN", initialInput: command },
    });
  } catch (error) {
    return { status: "error", code: "persist_failed", message: String(error) };
  }
  if (!created.tmuxSession) {
    return { status: "error", code: "launch_failed", message: "Persistent terminal session was not created" };
  }
  useTabsStore.getState().revealTabInScope(ROOT_SCOPE, created.key);
  useVpnStatusStore.getState().setState(config, "connecting");
  pollVpnUp(config, { name });
  return { status: "created", tmux_session: created.tmuxSession };
}

/** The location a phone-made host tab of `project` runs at: the primary for
 * `"remote"`, a worker the record still names and that holds the code for
 * `"host:<id>"` (the tab badge's own `workerRunnable`); anything else is none. */
function phoneHostLocation(project: ProjectEntry | undefined, host: string): TabLocation | null {
  if (!project?.remote || projectHostKind(project) !== "remote") return null;
  if (host === "remote") return "remote";
  const id = host.startsWith("host:") ? host.slice("host:".length) : "";
  const worker = id ? project.compute_hosts?.find((entry) => entry.id === id) : undefined;
  return worker && workerRunnable(worker, isHostPinned(project)) ? `host:${id}` : null;
}

/** A plain agent on one of a remote project's hosts, as the tab badge's "Run
 * on machine" would put it there: saved with that location and the project's
 * folder as its cwd (the spawn resolves it to the host's `remote_path`), and
 * spawned over this window's connection, which the sidecar checked is up. The
 * phone then reaches it as any host tab. Nothing that runs on this machine — a
 * worktree, a cloud session, a sign-in, a local model, an API key — rides
 * along. */
async function createOnHost(scope: MobileScope, request: CreateRequest, t: ReturnType<typeof useT>): Promise<DesktopResponse> {
  if (
    request.kind !== "agent" || !request.agent_id || request.worktree || request.cloud || request.task
    || request.sign_in || request.like_tab || request.teleport || request.local || request.assistant || request.api_key
  ) {
    return { status: "error", code: "invalid_request", message: "A host agent names an agent and nothing else" };
  }
  const location = phoneHostLocation(scope.project, request.host ?? "");
  const directory = scope.project ? resolveProjectDirectory(scope.project) : "";
  if (!location || !directory) return { status: "error", code: "host_not_found", message: "That machine is unavailable" };
  const choice = (await agentChoices()).find((entry) => entry.public.id === request.agent_id);
  if (!choice) return { status: "error", code: "unknown_agent", message: "Agent is unavailable" };
  if (request.mode && !choice.public.modes.includes(request.mode)) {
    return { status: "error", code: "unsupported_mode", message: "Agent mode is unavailable" };
  }
  const spec: Omit<TabEntry, "key"> = { ...buildStaticTabSpec(choice.item, directory, t), location };
  // The phone lists a host tab off its saved record, which keeps only a
  // resumable agent.
  if (!isResumableAgentTab(spec)) {
    return { status: "error", code: "not_attachable", message: "This agent cannot be reached on a host" };
  }
  await enterScope(scope);
  const requestHash = await invoke<string>("mobile_opaque_id", { domain: "request", value: request.idempotency_key });
  let created: TabEntry;
  try {
    created = await useTabsStore.getState().hydrateThenCreateInScope({
      scope: scope.id,
      // A remote-only project has no phone folder (""): its tabs are saved
      // with the project's directory, as this one is.
      cwd: scope.cwd || directory,
      localFile: scope.localFile,
      requestHash,
      spec,
    });
  } catch (error) {
    return { status: "error", code: "persist_failed", message: String(error) };
  }
  if (!created.tmuxSession) {
    return { status: "error", code: "launch_failed", message: "Persistent terminal session was not created" };
  }
  return { status: "created", tmux_session: created.tmuxSession };
}

/** The chats this window has already made for a phone request, by the request's
 * opaque key: `assistant_new_chat` takes no idempotency key, and the phone
 * retries a create until it sees the tab. Bounded; a window restart forgets it
 * (the sidecar's own create, with no window, is idempotent on the file). */
const assistantCreated = new Map<string, string>();
const MAX_ASSISTANT_CREATED = 64;

/** The CLI and model a phone's opaque assistant launch id stands for, among
 * the launches the desktop's own new-chat menu offers: the sidecar derives the
 * id from the same `(cli, model)` pairs (`mobile_control::assistant::
 * launch_handle`), so an id it never listed resolves to nothing. */
async function resolveAssistantLaunch(handle: string): Promise<{ cli: string; model: string | null } | null> {
  const options = await assistantOptions().catch(() => null);
  if (!options) return null;
  const models = options.localModels.slice(0, 64);
  const pairs = options.clis.flatMap((cli) => (cli.local ? models : [null]).map((model) => ({ cli: cli.id, model })));
  for (const pair of await Promise.all(pairs.map(async (candidate) => ({
    ...candidate,
    id: await invoke<string>("mobile_opaque_id", {
      domain: "assistant",
      value: candidate.model === null ? candidate.cli : `${candidate.cli}:${candidate.model}`,
    }).catch(() => ""),
  })))) {
    if (pair.id === handle) return { cli: pair.cli, model: pair.model };
  }
  return null;
}

/** Start one assistant chat for the phone: `assistant_new_chat` (the desktop
 * command, so the record is `assistant::new_chat_record`'s and the other
 * windows are told by `workspace:patch`), adopted into this window's store and
 * raised. The pane that attaches and spawns the CLI is the assistant layer's
 * (`CenterPanel` keeps every scope's panes mounted). */
async function createAssistantChat(scope: MobileScope, request: CreateRequest): Promise<DesktopResponse> {
  const invalid = (message: string): DesktopResponse => ({ status: "error", code: "invalid_request", message });
  if (
    scope.id !== ASSISTANT_SCOPE || request.kind !== "agent" || !request.assistant
    || request.agent_id || request.mode || request.worktree || request.cloud || request.task
    || request.sign_in || request.like_tab || request.teleport || request.local
    || (request.assistant_device !== undefined && typeof request.assistant_device !== "string")
  ) {
    return invalid("A chat names its launch and nothing else");
  }
  const requestHash = await invoke<string>("mobile_opaque_id", { domain: "request", value: request.idempotency_key });
  const known = assistantCreated.get(requestHash);
  if (known) return { status: "created", tmux_session: known };
  const launch = await resolveAssistantLaunch(request.assistant);
  if (!launch) return { status: "error", code: "unknown_agent", message: "That launch is unavailable" };
  // Hydrate before the command: a created tab arriving at an unhydrated scope
  // is only picked up by the hydrate (`mountAssistantChat` needs it too).
  await ensureAssistantScopeHydrated();
  let chat;
  try {
    // The phone's own chat: the backend stamps it with the device the
    // sidecar named, and lists it to that phone alone.
    chat = await assistantNewChat(launch.cli, launch.model, request.assistant_device ?? null);
  } catch (error) {
    return { status: "error", code: assistantErrorCode(error) || "launch_failed", message: "The chat could not be started" };
  }
  // The one door for a chat the backend made: adopts the tab (the
  // `workspace:patch` or a re-read of the stored set, whichever lands first)
  // and lets its CLI start, which the assistant scope otherwise does lazily.
  const created = await mountAssistantChat(chat.tabId).catch(() => null);
  if (!created?.tmuxSession) {
    return { status: "error", code: "launch_failed", message: "Persistent terminal session was not created" };
  }
  useTabsStore.getState().revealTabInScope(ASSISTANT_SCOPE, created.key);
  if (assistantCreated.size >= MAX_ASSISTANT_CREATED) assistantCreated.clear();
  assistantCreated.set(requestHash, created.tmuxSession);
  return { status: "created", tmux_session: created.tmuxSession };
}

/** The linked worktree a cloud session is teleported into, named after the
 * session so a retried request (or a second teleport of it) finds the one it
 * made. Checked out detached at the project's HEAD: teleport switches it to
 * the session's branch, and no placeholder branch is left behind. */
async function teleportWorktree(projectDir: string, session: string): Promise<GitWorktree> {
  const name = `teleport-${session.replace(/^session_/, "").slice(0, 24)}`;
  const list = (await invoke<GitWorktree[]>("git_worktree_list", { projectDir, site: "mirror" })) ?? [];
  const known = list.find((wt) => !wt.is_main && worktreeName(wt.path) === name);
  if (known) return known;
  await invoke<string>("git_worktree_add", { projectDir, site: "mirror", path: name, branch: "HEAD", newBranch: false, startPoint: null });
  const made = ((await invoke<GitWorktree[]>("git_worktree_list", { projectDir, site: "mirror" })) ?? [])
    .find((wt) => !wt.is_main && worktreeName(wt.path) === name);
  if (!made) throw new Error("The worktree was not created");
  return made;
}

/** A project scope's startable worktrees under their opaque ids — the same
 * list the desktop "+" asks from (`agentWorktreeChoices`: empty unless a
 * linked worktree exists). Box and root scopes have none. */
async function worktreesOf(scope: MobileScope): Promise<{ id: string; worktree: GitWorktree }[]> {
  if (!scope.project || !scope.cwd) return [];
  let list: GitWorktree[] = [];
  try {
    list = agentWorktreeChoices(
      (await invoke<GitWorktree[]>("git_worktree_list", { projectDir: scope.cwd, site: "mirror" })) ?? [],
    );
  } catch {
    return [];
  }
  return withWorktreeIds(list);
}

/** `list` under the phone's opaque worktree ids — the ＋ sheet's and the ⎇
 * chip's, one id per folder. */
async function withWorktreeIds(list: GitWorktree[]): Promise<{ id: string; worktree: GitWorktree }[]> {
  const named = await Promise.all(list.map(async (worktree) => {
    try {
      return { id: await invoke<string>("mobile_opaque_id", { domain: "worktree", value: worktree.path }), worktree };
    } catch {
      return null; // a path too long for an opaque id is simply not offered
    }
  }));
  return named.filter((entry): entry is { id: string; worktree: GitWorktree } => entry !== null);
}

/** What the phone's ＋ can start an agent in: worktrees by opaque id and
 * directory/branch name, and the catalog agents' cloud launches. Cloud is a
 * project's only (it clones the project's repository). */
async function launchOptions(projectId: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  // The assistant's launches are the sidecar's to list (it derives their opaque
  // ids and answers without asking the window); nothing else is offered here.
  if (scope.id === ASSISTANT_SCOPE) return { status: "launch_options", worktrees: [], cloud: [], sign_in: [] };
  const worktrees = (await worktreesOf(scope)).map(({ id, worktree }) => ({
    id,
    label: worktree.is_main ? "" : worktreeName(worktree.path),
    ...(worktree.branch ? { branch: worktree.branch } : {}),
    main: worktree.is_main,
  }));
  const cloud = scope.project
    ? (await agentChoices())
        .filter((choice) => AGENT_ITEMS.includes(choice.item))
        .flatMap((choice) => cloudLaunchesFor(choice.item.cmd).map((launch) => ({
          agent_id: choice.public.id,
          action: launch.action,
          task: launch.needsTask,
        })))
    : [];
  const local = await localChoices(scope);
  const runtimes = scope.id === ROOT_SCOPE ? [] : await readRuntimeGroups(scope.project);
  const logins = await agentLoginRows();
  const keyable = await apiKeyOptions(logins);
  return {
    status: "launch_options",
    worktrees,
    cloud,
    sign_in: await signInOptions(logins),
    ...(local && local.choices.length > 0
      ? { local: { model: local.model, ready: local.ready, agents: local.choices.map((choice) => choice.public) } }
      : {}),
    ...(runtimes.length > 0 ? { local_runtimes: runtimes.map(publicGroup) } : {}),
    ...(keyable.length > 0 ? { api_key: keyable } : {}),
  };
}

/** `agent_logins` by login id. A login store that cannot be read leaves the
 * states unknown, never the lists — or the ＋ sheet's whole answer — empty. */
async function agentLoginRows(): Promise<Map<string, AgentLoginRow>> {
  const logins = await invoke<AgentLoginRow[] | null>("agent_logins").catch(() => null);
  return new Map((Array.isArray(logins) ? logins : []).map((row) => [row.id, row]));
}

/** The desktop "+"'s "(API)" rows for the phone (`apiKeyMenuEntries`): every
 * built-in a stored provider key can run, switched on in Manage CLIs or not. */
async function apiKeyOptions(byId: Map<string, AgentLoginRow>): Promise<MobileApiKeyLaunch[]> {
  return (await agentChoices())
    .filter((choice) => AGENT_ITEMS.includes(choice.item))
    .flatMap((choice) => {
      const login = byId.get(loginIdForCmd(choice.item.cmd));
      if (!login?.api_key_saved) return [];
      return [{ agent_id: choice.public.id, ...(login.api_budget_reached ? { budget_reached: true } : {}) }];
    });
}

/**
 * The tab a phone's start on a saved runtime besides Ollama is: the runtime
 * must still be saved (`runtime_not_found` otherwise), the project must take
 * another runtime (`runtime_locked`: a Local models only project does not),
 * and the agent must be one of the group's that can start. The tab is the
 * desktop's own (`localLaunchTabSpec` / `vibeLocalTabSpec` with the runtime
 * object): it loads the model first when it is known not to be in memory,
 * and the backend gates the launch again at the spawn. Never the root
 * console, whose agent tabs the phone could not attach to.
 */
async function runtimeTabSpec(
  scope: MobileScope,
  runtimeId: string,
  agentId: string | undefined,
  cwd: string,
  t: ReturnType<typeof useT>,
): Promise<{ spec: Omit<TabEntry, "key"> } | { error: DesktopResponse }> {
  const refuse = (code: string, message: string) => ({ error: { status: "error" as const, code, message } });
  if (scope.id === ROOT_SCOPE) return refuse("unknown_agent", "Local model agent is unavailable");
  const info = (await savedRuntimeList()).find((row) => row.id === runtimeId);
  if (!info) return refuse("runtime_not_found", "That runtime is not saved on the desktop");
  if (!runtimeModelsOffered(isLocalModelsOnly(scope.project))) {
    return refuse("runtime_locked", "A Local models only project takes no other runtime");
  }
  const group = await readRuntimeGroup(info, scope.project);
  const choice = group?.agents.find((entry) => entry.id === agentId && !entry.why);
  if (!group || !choice) return refuse("unknown_agent", "Local model agent is unavailable");
  const kindKey = kindLabelKey(info.kind);
  const target = runtimeTarget(group, info.label || (kindKey ? t(kindKey) : ""));
  try {
    const spec = choice.driver === VIBE_DRIVER_ID
      ? await vibeLocalTabSpec(scope.id, group.model, cwd, target)
      : await localLaunchTabSpec(scope.id, choice.driver, choice.label, group.model, cwd, target);
    return { spec };
  } catch {
    // The backend's refusal is its own words; the phone gets the fixed code.
    return refuse("launch_failed", "The desktop could not open that tab");
  }
}

/** One local-model agent under its opaque id; `driver` is the
 * `list_local_drivers` id, absent for Mistral (`vibe`). */
interface LocalChoice { public: MobileLocalAgent; driver?: string }

/**
 * The desktop "+"'s local-model group for `scope` (`localModelMenuGroup`):
 * the "tabs" model and the agents that can drive it, in the desktop's order:
 * light-harness drivers (OpenCode), Mistral when installed and enabled, then
 * the other available drivers. Not in the root console, whose
 * agent tabs are never tmux-wrapped and so could not be attached to.
 */
async function localChoices(scope: MobileScope): Promise<{ model: string; ready: boolean; choices: LocalChoice[] } | null> {
  if (scope.id === ROOT_SCOPE) return null;
  const settings = useSettingsStore.getState().settings;
  const model = settings?.ollama_roles?.tabs ?? settings?.ollama_model;
  if (!model) return null;
  const [drivers, statuses, placement] = await Promise.all([
    listLocalDrivers(model).catch(() => []),
    invoke<(BuiltInAgentStatus & { id: string })[]>("list_agents").catch(() => []),
    probeLocalModelPlacement(model),
  ]);
  const withVibe = enabledInstalledAgentBins(statuses, settings?.disabled_agents).has("vibe");
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === scope.id);
  const rows = localChoiceRows(drivers, withVibe, project);
  const choices = await Promise.all(rows.map(async (row) => ({
    driver: row.driver,
    public: {
      // The `agent` domain, kept apart from the catalog agents' ids (bare
      // commands) by the prefix; the two are looked up in separate lists.
      id: await invoke<string>("mobile_opaque_id", { domain: "agent", value: `local:${row.key}` }),
      label: row.label,
      caution: row.caution,
    },
  })));
  return { model, ready: placement === "ready", choices };
}

/** The agents the phone can open a sign-in tab for, each with the state of
 * its shared login where Tabtivity keeps one (`services::agent_auth`). Every
 * built-in qualifies: one without a login command signs in as it starts. */
async function signInOptions(byId: Map<string, AgentLoginRow>): Promise<MobileSignInOption[]> {
  return (await agentChoices())
    .filter((choice) => AGENT_ITEMS.includes(choice.item))
    .map((choice) => {
      const login = byId.get(loginIdForCmd(choice.item.cmd));
      const alternate = signInLaunch(choice.item.cmd).alternate?.kind;
      // A CLI on a desktop-stored API key needs no login: it counts as signed
      // in, flagged so the phone can say why. Only the flag crosses — never
      // the key or which provider it is for.
      const keyed = !!login?.api_key;
      return {
        agent_id: choice.public.id,
        ...(login?.shared || keyed ? { signed_in: !!login?.signed_in || keyed } : {}),
        ...(login?.shared && login.signed_in && login.account ? { account: login.account } : {}),
        ...(alternate ? { alternate } : {}),
        ...(keyed ? { api_key: true } : {}),
        // Its key's monthly budget is spent (or unset): a new tab is refused.
        // A flag only — no amount crosses.
        ...(keyed && login?.api_budget_reached ? { api_budget_reached: true } : {}),
      };
    });
}

/** Make `scope` the one the desktop shows: a project is activated, a box is
 * opened (which restores its members' tabs box-locally and enters its scope,
 * exactly as the switcher's box pill does). Root is never switched to — its
 * console is raised over whatever is open, which is what gives its panes a
 * terminal. */
async function enterScope(scope: MobileScope): Promise<void> {
  // Like root, the assistant is never switched to; its chats are restored and
  // their panes are the assistant layer's.
  if (scope.id === ASSISTANT_SCOPE) {
    await ensureAssistantScopeHydrated();
    return;
  }
  if (scope.id === ROOT_SCOPE) {
    await ensureRootScopeHydrated();
    useRootOverlayStore.getState().show();
  } else if (scope.project) await useProjectsStore.getState().activateProject(scope.project.id);
  else await useBoxesStore.getState().openBox(scope.id.slice(BOX_SCOPE_PREFIX.length));
}

async function activate(projectId: string, tmuxSession?: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  await enterScope(scope);
  // The assistant's chats start lazily (a restored one has no process until
  // asked for), so the phone opening one names it here and the window starts
  // its CLI; the pane appears and the phone's next catalog read finds the
  // tmux session live. Every other scope ignores the name.
  if (scope.id === ASSISTANT_SCOPE && tmuxSession) {
    const chat = mobileTargetTab(scope.id, tmuxSession);
    if (!chat) return { status: "error", code: "tab_not_found", message: "Tab is unavailable" };
    startAssistantChat(chat.key);
  } else if (tmuxSession) {
    const refused = wrapAgentTabForPhone(scope, tmuxSession);
    if (refused) return { status: "error", code: refused, message: "Tab cannot be opened from the phone" };
  }
  return { status: "activated" };
}

/**
 * The phone opening a tab it lists as not attachable. An agent tab that was
 * already running when the scope's Mobile switch went on runs outside tmux
 * (`lib/terminal/mobileTmuxReady`: a live agent is never respawned behind the
 * user's back), and the phone attaches through tmux, so it could not open
 * one. The phone's tap is the consent to that respawn: an idle, resumable
 * agent is relaunched in place on the args a restore would give it, now inside
 * its minted tmux session, and the phone's next catalog read finds it live.
 *
 * Returns why not, or null when the tab is (or is about to be) coming up:
 * A previously wrapped tab whose session disappeared resumes the same way:
 * the persistent-session launch attaches if it is still alive, or creates it
 * with the saved resume args if it ended.
 *
 * `session_gone` when tmux never wraps it here (root, a remote host, persistent
 * sessions off); `tab_not_resumable` when a respawn
 * would lose its conversation; `agent_busy` while it works or waits on a
 * question, which a respawn would cut off.
 */
function wrapAgentTabForPhone(scope: MobileScope, tmuxSession: string): string | null {
  const tab = mobileTargetTab(scope.id, tmuxSession);
  if (!tab) return "tab_not_found";
  // A stopped tab (`stores/agents/agentTabStop`) has no process to lose: it
  // wakes on its resume args, wrapped, and the phone's next catalog read
  // finds the session live.
  if (tab.stopped) {
    if (localSessionsAvailableNow()) markMobileTmuxReady(scope.id, tab.key);
    notePhoneSawTab(`${scope.id}:${tab.key}`);
    wakeAgentTab(scope.id, tab.key);
    return null;
  }
  // A tab on a remote host (listed since the phone reaches it over the
  // desktop's SSH master) is never wrapped here, drawn or not: its session,
  // if any, runs on the host.
  const project = scope.project;
  if (project?.remote && effectiveTabLocation(tab, { hostPinned: isHostPinned(project) }) !== "local") return "session_gone";
  const ready = mobileTmuxReadiness(scope.id, tab.key);
  // Not drawn yet (a scope `enterScope` just restored): its first render
  // stamps the switch, which is on, and the spawn is wrapped.
  if (ready === undefined) return null;
  if ((tab.kind !== "agent" && tab.kind !== "local_agent") || scope.id === ROOT_SCOPE) return "session_gone";
  const localPersist = localSessionsAvailableNow();
  if (!localPersist || tab.login) return "session_gone";
  if (!isResumableAgentTab(tab)) return "tab_not_resumable";
  if (agentTabState(`${scope.id}:${tab.key}`) !== "idle") return "agent_busy";
  // One render takes both: the stamp turns the tmux name on and the relaunch
  // bumps the spawn, so the pane respawns once, wrapped.
  markMobileTmuxReady(scope.id, tab.key);
  useTabsStore.getState().relaunchTabInScope(scope.id, tab.key, resumeArgsOf(tab));
  return null;
}

function scheduleTargetTab(projectId: string, tmuxSession: string) {
  return phoneTabs(projectId).find((entry) =>
    (entry.kind === "agent" || entry.kind === "local_agent")
      && (entry.tmuxSession === tmuxSession || entry.tmuxAttach === tmuxSession),
  );
}

/** The catalog publishes a tab label truncated to 120 characters, so a longer
 * one would render on the phone as something other than what was stored. The
 * sidecar rejects those already; this is the desktop-side repeat of the same
 * rule, because the bridge is reachable without going through that route. */
const MAX_TAB_LABEL = 120;

async function renameAgentTab(projectId: string, tmuxSession: string, label: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const next = label.trim();
  if (!next || [...next].length > MAX_TAB_LABEL || [...next].some((char) => char < " " || char === "\u007f")) {
    return { status: "error", code: "invalid_label", message: "Tab label is not usable" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  useTabsStore.getState().renameTabInScope(scope.id, tab.key, next);
  // Written before the answer, as a colour is: the sidecar answers the phone
  // from the session file, which would otherwise still hold the old label.
  await persistScopeLayout(scope.id);
  return { status: "renamed", label: next };
}

/** The tab one mobile request names, of any kind the phone lists — the close
 * route serves shell tabs as well as agent ones, so the agent-only lookup above
 * would refuse half the rows. The tmux name is the identity either way: it is
 * what the catalog published this tab from. */
function mobileTargetTab(scope: string, tmuxSession: string) {
  return phoneTabs(scope).find((entry) =>
    entry.tmuxSession === tmuxSession || entry.tmuxAttach === tmuxSession,
  );
}

/** Close one tab from the phone. Closing means here what it means on the
 * desktop (`lib/remote/closeRemoteTab`'s `closeTabInScope`, the one seam both
 * use): the tab leaves the layout, its viewer dies, and the local tmux session it
 * minted ends with it; a session on a remote host keeps running and stays
 * reattachable from the Sessions view.
 *
 * The scope is restored first when the desktop has not opened that project this
 * session: the phone lists tabs from the saved session file, which outlives the
 * store's knowledge of them, so a row it can plainly see would otherwise answer
 * "tab_not_found". Restoring reads that same file WITHOUT activating the
 * project — the user's window stays where they left it, and an inactive
 * project's panes are not rendered, so nothing spawns a terminal on the way. */
async function closeMobileTab(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  await restoreScope(scope);
  const tab = mobileTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab is unavailable" };
  await closeTabInScope(scope.id, tab.key);
  // CenterPanel's debounce persists the ACTIVE scope only, and the phone closes
  // a tab in whichever project it is looking at. Without this write the catalog
  // — which reads that same session file — keeps listing the closed tab, and a
  // relaunch brings it back.
  await persistScopeLayout(scope.id);
  return { status: "closed" };
}

/** The scope's closed agent tabs the phone could attach to again: one that ran
 * on a remote host or in a container is reopened from the desktop. */
function closedPhoneTabs(scope: MobileScope) {
  return (useClosedAgentTabsStore.getState().byScope[scope.id] ?? [])
    .filter((closed) => phoneReachesTab(scope.project, closed.tab, scope.id));
}

/** The scope's closed agent tabs for the phone's "Recently closed" row — the
 * desktop's own list (`stores/agents/closedAgentTabs`), so a tab closed on
 * either surface can be reopened from both. Label and agent only. */
function closedAgentTabRows(projectId?: string): ClosedAgentTabRow[] {
  const scope = mobileScope(projectId);
  if (!scope) return [];
  return closedPhoneTabs(scope).map((closed) => ({
    id: closed.id,
    label: closed.tab.label,
    agent: closed.tab.cmd,
    closed_at: closed.closedAt,
  }));
}

/** Reopen a closed agent tab from the phone — the newest, or the one it names —
 * exactly as the desktop's "Reopen closed agent tab" does: back in its old
 * place, on the resume args a restart would give it. Like a create, the scope
 * is shown first, since only the shown scope's panes spawn a terminal. */
async function reopenMobileTab(projectId: string, closedId?: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  // The sidecar's `creatable` again: a reopen starts an agent where the window
  // would, so it follows the create verdict AND the closed tab's own locality
  // (a closed host-side tab stays closed, untouched).
  const notAttachable: DesktopResponse = { status: "error", code: "not_attachable", message: "That tab would run where the phone cannot attach" };
  if (!phoneMayCreate(scope, "agent")) return notAttachable;
  const closed = useClosedAgentTabsStore.getState().byScope[scope.id] ?? [];
  const wanted = closedId === undefined ? closedPhoneTabs(scope)[0] : closed.find((entry) => entry.id === closedId);
  if (wanted && !phoneReachesTab(scope.project, wanted.tab, scope.id)) return notAttachable;
  // No id names the newest tab the phone lists, never a host-side one behind it.
  if (closedId === undefined && !wanted) return { status: "error", code: "nothing_to_reopen", message: "There is no closed tab to reopen" };
  await enterScope(scope);
  const entry = reopenClosedAgentTab(scope.id, wanted?.id ?? closedId);
  if (!entry) return { status: "error", code: "nothing_to_reopen", message: "There is no closed tab to reopen" };
  if (!entry.tmuxSession) {
    return { status: "error", code: "launch_failed", message: "Persistent terminal session was not created" };
  }
  if (scope.id === ROOT_SCOPE || scope.id === ASSISTANT_SCOPE) useTabsStore.getState().revealTabInScope(scope.id, entry.key);
  // A reopened chat is asked for: without this its pane is never mounted (the
  // assistant scope spawns lazily) and the CLI would not resume.
  if (scope.id === ASSISTANT_SCOPE) startAssistantChat(entry.key);
  await persistScopeLayout(scope.id);
  return { status: "created", tmux_session: entry.tmuxSession };
}

/** Archive one tab from the phone, as the desktop's tab menu Archive does
 * (`stores/tabArchive`): it is kept in the project's archive and ends. Scoped,
 * restored and persisted like the close above, for the same reasons. */
async function archiveMobileTab(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  await restoreScope(scope);
  const tab = mobileTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab is unavailable" };
  if (!canArchiveTab(scope.id, tab)) {
    return { status: "error", code: "not_archivable", message: "This tab cannot be archived" };
  }
  if ((await archiveTabs(scope.id, [tab.key])) === 0) {
    return { status: "error", code: "archive_failed", message: "The tab could not be archived" };
  }
  await persistScopeLayout(scope.id);
  return { status: "closed" };
}

/** Bring an archived tab back from the phone, as the desktop's archive list
 * does: a new tab in the window, built the way a restart builds it. Like a
 * reopen, the scope is shown first, since only the shown scope's panes spawn
 * a terminal. A tab the phone can attach to is answered as created; one that
 * came back on the desktop only (the twin of a conversation already open on a
 * host) as activated.
 *
 * The phone's create rules hold first, as for a reopen: the entry is looked
 * at before it is taken and before the scope is shown, and only an agent or a
 * shell the phone could have started here, on this machine, comes back —
 * never a viewer, a shell where the phone starts agents only, or a tab that
 * would run on a host, in a container or in a VM. A refused restore takes
 * nothing and switches nothing. (The sidecar has already refused a shell
 * while shells are off the phone.) */
async function restoreMobileArchivedTab(projectId: string, archiveId: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope || scope.id === ASSISTANT_SCOPE) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  let listed: ArchivedTab[];
  try {
    listed = await invoke<ArchivedTab[]>("tab_archive_list", { projectId: scope.id });
  } catch {
    return { status: "error", code: "restore_failed", message: "The tab could not be restored" };
  }
  const wanted = Array.isArray(listed) ? listed.find((archived) => archived.id === archiveId) : undefined;
  if (!wanted) return { status: "error", code: "nothing_to_restore", message: "That archived tab is gone" };
  // A kind-less entry is a shell, as the sidecar reads it.
  const kind = wanted.tab.kind ?? "shell";
  const createKind = kind === "agent" || kind === "local_agent" ? "agent" : kind === "shell" ? "shell" : null;
  if (!createKind || !phoneMayCreate(scope, createKind) || !phoneReachesTab(scope.project, { kind, location: wanted.tab.location }, scope.id)) {
    return { status: "error", code: "not_attachable", message: "That tab would run where the phone cannot attach" };
  }
  await enterScope(scope);
  let entry: TabEntry | null;
  try {
    entry = await restoreArchivedTab(scope.id, archiveId);
  } catch {
    return { status: "error", code: "restore_failed", message: "The tab could not be restored" };
  }
  if (!entry) return { status: "error", code: "nothing_to_restore", message: "That archived tab is gone" };
  if (scope.id === ROOT_SCOPE) useTabsStore.getState().revealTabInScope(scope.id, entry.key);
  await persistScopeLayout(scope.id);
  const attachable = !!entry.tmuxSession && phoneReachesTab(scope.project, entry, scope.id) && phoneListsTab(scope.project, entry, scope.id);
  return attachable && entry.tmuxSession ? { status: "created", tmux_session: entry.tmuxSession } : { status: "activated" };
}

/** Paint one tab from the phone, or clear its colour (#264).
 *
 * Scoped, restored and persisted like the close above, and for the same three
 * reasons: the phone colours a tab in whichever project it is LOOKING at (not
 * the one the window shows), a project the desktop has not opened this session
 * has its tabs only in the session file, and `CenterPanel`'s debounce persists
 * the active scope alone — so without the write here the catalog the phone
 * re-reads would keep publishing the old colour, and a relaunch would undo it.
 *
 * The id is validated here as well as at the sidecar route, because this bridge
 * is reachable without going through it. */
async function colorMobileTab(
  projectId: string,
  tmuxSession: string,
  color: string | null | undefined,
): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const next = color == null || color === "" ? undefined : color;
  if (next !== undefined && !isTabColor(next)) {
    return { status: "error", code: "invalid_color", message: "Tab colour is not in the palette" };
  }
  await restoreScope(scope);
  const tab = mobileTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab is unavailable" };
  useTabsStore.getState().setTabColorInScope(scope.id, tab.key, next);
  await persistScopeLayout(scope.id);
  return { status: "colored", color: next ?? null };
}

/** Move one tab next to another from the phone, the same permutation the
 * desktop Agents view's own drag performs (`reorderTabInScope`): the flat
 * scope order — which is what the catalog publishes and the phone lists — and,
 * when both tabs share a layout group, that group's tab bar too.
 *
 * The scope is restored first for the reason the close does it: the phone can
 * be looking at a project this desktop session has not opened, and its rows
 * come from the saved session file rather than from the store. The layout is
 * persisted before answering, so the route's read-back is the new order. */
async function reorderMobileTab(
  projectId: string,
  tmuxSession: string,
  anchorTmuxSession: string,
  place: "before" | "after",
): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  await restoreScope(scope);
  const tab = mobileTargetTab(scope.id, tmuxSession);
  const anchor = mobileTargetTab(scope.id, anchorTmuxSession);
  if (!tab || !anchor) return { status: "error", code: "tab_not_found", message: "Tab is unavailable" };
  // A tab dropped on itself is where it already is; the store no-ops on it, and
  // answering "reordered" keeps the phone reconciling against the real order.
  useTabsStore.getState().reorderTabInScope(scope.id, tab.key, anchor.key, place);
  await persistScopeLayout(scope.id);
  return { status: "reordered" };
}

function scheduleTarget(projectId: string, tmuxSession: string): string | null {
  return scheduleTargetTab(projectId, tmuxSession)?.scheduleTargetId ?? null;
}

async function schedulesFor(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const target = scheduleTarget(projectId, tmuxSession);
  if (!target) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  const schedules = await invoke<ScheduledAgentPrompt[]>("agent_schedules_list", {
    projectId,
    scheduleTargetId: target,
  });
  const now = new Date();
  const next_runs = Object.fromEntries(schedules.flatMap((schedule) => {
    const next = nextScheduleOccurrence(schedule, now);
    return next ? [[schedule.id, next.key]] : [];
  }));
  return { status: "schedules", schedules, time_zone: desktopTimeZone(), next_runs };
}

async function mutateSchedule(
  projectId: string,
  tmuxSession: string,
  action: ScheduleMutation,
  phoneDevice?: string,
): Promise<DesktopResponse> {
  const target = scheduleTarget(projectId, tmuxSession);
  if (!target) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  if (action.type === "delete") {
    await invoke("agent_schedule_delete", {
      projectId,
      scheduleTargetId: target,
      scheduleId: action.schedule_id,
    });
  } else {
    // The phone edits only these three fields and never shows prefix commands.
    // Keep commands the desktop composer attached to an existing rule; the
    // desktop editor may still deliberately clear them by writing [].
    const existing = action.type === "update"
      ? (await invoke<ScheduledAgentPrompt[]>("agent_schedules_list", {
        projectId,
        scheduleTargetId: target,
      })).find((schedule) => schedule.id === action.schedule_id)
      : undefined;
    if (action.type === "update" && !existing) {
      return { status: "error", code: "schedule_not_found", message: "Schedule is unavailable" };
    }
    await invoke("agent_schedule_upsert", {
      projectId,
      scheduleTargetId: target,
      schedule: {
        id: action.type === "create" ? crypto.randomUUID() : action.schedule_id,
        ...action.schedule,
        ...(existing ? { preface: existing.preface ?? [] } : {}),
        // The phone a rule came from, so revoking it or narrowing its access
        // cancels the rule (#2348). A phone's update takes a desktop or agent
        // rule over; with no phone named the backend keeps the stored one.
        ...(phoneDevice ? { phone_device: phoneDevice } : {}),
      },
    });
    void persistScopeLayout(projectId);
  }
  return schedulesFor(projectId, tmuxSession);
}

// ── Project prompt collection ────────────────────────────────────────────────
// The phone edits the same `agent_prompts.json` rows the Agents view shows;
// ids and timestamps are minted here. `send` is the desktop's send-now — a
// one-time schedule at *this* machine's current minute — so the phone never
// reasons about the desktop clock and delivery keeps the scheduler's idle gate.

async function promptsFor(projectId: string): Promise<DesktopResponse> {
  const prompts = await useAgentPromptsStore.getState().load(projectId);
  return { status: "prompts", prompts };
}

async function mutatePrompt(projectId: string, action: PromptMutation, phoneDevice?: string): Promise<DesktopResponse> {
  const store = useAgentPromptsStore.getState();
  if (action.type === "delete") {
    await store.remove(projectId, action.prompt_id);
  } else if (action.type === "send") {
    const prompt = (await store.load(projectId)).find((item) => item.id === action.prompt_id);
    if (!prompt) return { status: "error", code: "prompt_not_found", message: "Prompt no longer exists" };
    const tab = scheduleTargetTab(projectId, action.tmux_session);
    if (!tab?.scheduleTargetId) {
      return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
    }
    // The phone's send retires the prompt to the history exactly as the
    // desktop's does — one collected prompt, one send, one record of where it
    // went, whichever surface aimed it.
    await sendCollectedPrompt(
      projectId,
      {
        scheduleTargetId: tab.scheduleTargetId,
        label: tab.label,
        sessionId: tab.sessionId,
        agent: tab.cmd,
      },
      prompt,
      undefined,
      { phoneDevice },
    );
    void persistScopeLayout(projectId);
  } else {
    await store.upsert(projectId, {
      id: action.type === "create" ? crypto.randomUUID() : action.prompt_id,
      message: action.prompt.message,
      // The phone writing it takes the prompt over (#2348): a later send from
      // either surface names it on the rule.
      phoneDevice,
    });
  }
  return promptsFor(projectId);
}

/** Today's UTC day key — the same bucket the desktop recap calls "today", so
 * the phone and the laptop never disagree about which figures they are showing. */
function todayTally(report: { days: Record<string, Record<string, number>> } | null, leaf: string): MobileAgentTally {
  const day = report?.days?.[dayKey(Date.now())] ?? {};
  return {
    prompts: day[sub(METRIC.AGENT_PROMPT, leaf)] ?? 0,
    // Worked seconds, decisions and finished turns are recorded per *project*,
    // not per agent — one number for every agent tab in it. Passed on at that
    // grain and labelled so on the phone, rather than being silently attributed
    // to the one agent the sheet happens to be about.
    worked_s: day[METRIC.AGENT_WORKED_S] ?? 0,
    decisions: day[METRIC.AGENT_DECISION] ?? 0,
    done: day[METRIC.AGENT_DONE] ?? 0,
  };
}

/**
 * The phone's status button on an agent tab: what the desktop already knows
 * about that session, plus what the agent's own CLI says about the account
 * behind it.
 *
 * The two halves have deliberately different sources. The state and the tally
 * are the desktop's own — the activity store's classification of the tab's
 * output, and the local rolling counters — and cost nothing to read. The usage
 * panel is the CLI's, read by running its print mode once (`agent_usage`);
 * that is why a `refresh` exists at all, and why an agent without a readable
 * panel comes back as `supported: false` rather than as an empty card.
 */
async function agentStatusFor(
  projectId: string,
  tmuxSession: string,
  refresh: boolean,
): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  const state: MobileAgentStatus["state"] = mobileAgentState(`${scope.id}:${tab.key}`);
  const leaf = agentPromptLeaf(tab) ?? tab.cmd;
  // Neither read may take the sheet down with it: a usage run that fails still
  // leaves a status worth showing, and a stats file that will not load must not
  // hide the quota panel the reader opened this for.
  const [usage, summary] = await Promise.all([
    invoke<AgentUsageReport>("agent_usage", { agent: tab.cmd, refresh }).catch((error): AgentUsageReport => ({
      agent: tab.cmd,
      label: agentLabel(leaf),
      supported: false,
      error: String(error),
      code: "cli_failed",
      cached: false,
    })),
    invoke<{ days: Record<string, Record<string, number>> }>("usage_summary", {
      projectId: scope.id,
    }).catch(() => null),
  ]);
  const raw = mobileUsageText(usage.raw);
  return {
    status: "agent_status",
    report: {
      state,
      label: tab.label,
      agent: agentLabel(leaf),
      project: scope.name,
      today: todayTally(summary, leaf),
      usage: {
        label: usage.label,
        supported: usage.supported,
        // Path-bearing rows go, while the rest of the panel stays readable.
        raw,
        error: usage.raw && !raw
          ? "cli_output_withheld"
          : usage.code ?? (usage.error ? "cli_error" : undefined),
        cached: usage.cached,
        readAt: usage.readAt,
      },
    },
  };
}

async function taskId(task: CalendarTask) {
  return invoke<string>("mobile_opaque_id", { domain: "task", value: task.id });
}

async function opaqueId(domain: string, value: string) {
  return invoke<string>("mobile_opaque_id", { domain, value });
}

async function resolveOpaqueId<T extends { id: string }>(
  domain: string,
  publicId: string | null | undefined,
  entries: T[],
): Promise<string | null> {
  if (!publicId) return null;
  const pairs = await Promise.all(entries.map(async (entry) => [await opaqueId(domain, entry.id), entry.id] as const));
  return pairs.find(([id]) => id === publicId)?.[1] ?? null;
}

async function todoSnapshot(): Promise<TodoBoard> {
  // Never make the desktop-control response wait on a whole-calendar IPC read.
  // A calendar can contain large event notes that are irrelevant to this compact
  // board, and the sidecar has a deliberately short desktop-response timeout.
  // The normal desktop store is already kept current by its calendar surfaces;
  // if it has not loaded yet, begin that read in the background and return the
  // safe empty/default board for this refresh instead of reporting the open
  // desktop as unavailable.
  const calendar = useCalendarStore.getState();
  if (!calendar.loaded) void calendar.load();
  const columns = boardColumns(calendar.taskColumns);
  const projects = useProjectsStore.getState().projects;
  const [calendars, publicProjects] = await Promise.all([
    Promise.all(calendar.calendars.map(async (entry) => ({
      id: await opaqueId("calendar", entry.id),
      name: entry.name,
    }))),
    Promise.all(projects.map(async (entry) => ({
      id: await opaqueId("project", entry.id),
      name: entry.name,
    }))),
  ]);
  return {
    columns: columns.map((column) => ({
      id: column.id,
      name: column.name,
      position: column.position,
      done: column.done,
      // The phone filters archived cards on the flag, not on the column's name:
      // a rename must not change what its "hide archived" switch hides.
      archived: column.archived ?? false,
      // Likewise the intake column, which the phone composes new cards into: it
      // is flagged rather than positional, and the board no longer leads with it.
      intake: column.id === fallbackColumnId(columns),
      // The two date-governed columns, so the phone can grey out a move its own
      // board would refuse instead of offering it and reporting the refusal.
      overdue: column.overdue ?? false,
      due_today: column.due_today ?? false,
      color: column.color || undefined,
    })),
    tasks: await Promise.all(calendar.tasks.map(async (task) => ({
      id: await taskId(task),
      title: task.title,
      column: columnOf(task, columns),
      done: task.percent >= 100,
      due: task.due || undefined,
      notes: task.notes ?? "",
      priority: task.priority,
      percent: task.percent,
      rank: task.rank ?? undefined,
      calendar_id: await opaqueId("calendar", task.calendar_id),
      project_id: task.project_id ? await opaqueId("project", task.project_id) : undefined,
      tags: task.tags ?? [],
      subtasks: await Promise.all((task.subtasks ?? []).map(async (step) => ({
        id: await opaqueId("subtask", step.id),
        title: step.title,
        done: step.done,
      }))),
    }))),
    calendars,
    projects: publicProjects,
  };
}

async function subtasksFromInput(input: TodoTaskInput, task: CalendarTask): Promise<Subtask[]> {
  const current = task.subtasks ?? [];
  const pairs = await Promise.all(current.map(async (step) => [await opaqueId("subtask", step.id), step] as const));
  let draft: CalendarTask = { ...task, subtasks: [] };
  for (const step of input.subtasks) {
    const existing = pairs.find(([id]) => id === step.id)?.[1];
    if (existing) {
      draft = { ...draft, subtasks: [...(draft.subtasks ?? []), { ...existing, title: step.title.trim(), done: step.done }] };
    } else {
      draft = addSubtask(draft, step.title.trim());
      const last = draft.subtasks?.[draft.subtasks.length - 1];
      if (last) {
        draft = { ...draft, subtasks: [...(draft.subtasks ?? []).slice(0, -1), { ...last, done: step.done }] };
      }
    }
  }
  return draft.subtasks ?? [];
}

async function taskFromInput(
  input: TodoTaskInput,
  task: CalendarTask,
  columns: TaskColumn[],
  calendarIds: { id: string }[],
  projectIds: { id: string }[],
): Promise<CalendarTask | null> {
  const [calendarId, projectId] = await Promise.all([
    resolveOpaqueId("calendar", input.calendar_id, calendarIds),
    resolveOpaqueId("project", input.project_id, projectIds),
  ]);
  const column = columns.find((entry) => entry.id === input.column);
  if (!calendarId || !column || (input.project_id && !projectId)) return null;
  return {
    ...task,
    title: input.title.trim(),
    notes: input.notes || undefined,
    due: input.due?.trim() || null,
    priority: input.priority,
    percent: input.percent,
    column: column.id,
    // A column selection in the full desktop editor intentionally discards its
    // old rank; it then lands by the normal board ordering rather than carrying
    // neighbours from a different column with it.
    rank: task.column === column.id ? task.rank : null,
    calendar_id: calendarId,
    project_id: projectId || undefined,
    tags: input.tags.map((tag) => tag.trim()),
    subtasks: await subtasksFromInput(input, task),
  };
}

async function todoMutate(action: TodoAction): Promise<DesktopResponse> {
  let calendar = useCalendarStore.getState();
  if (!calendar.loaded) {
    await calendar.load();
    calendar = useCalendarStore.getState();
  }
  const columns = boardColumns(calendar.taskColumns);
  if (action.type === "create") {
    const task = await taskFromInput(action.task, {
      id: "",
      calendar_id: "",
      title: "",
      priority: 0,
      percent: 0,
      subtasks: [],
    }, columns, calendar.calendars, useProjectsStore.getState().projects);
    if (!task) return { status: "error", code: "invalid_task", message: "Task details are unavailable" };
    const ranks = calendar.tasks
      .filter((entry) => columnOf(entry, columns) === task.column)
      .map((entry) => entry.rank)
      .filter((rank): rank is number => typeof rank === "number");
    const top = ranks.length ? Math.min(...ranks) : null;
    await calendar.createTask({ ...task, rank: provisionalRank(null, top), created: toStamp(new Date()) });
  } else if (action.type === "column_create") {
    await calendar.setColumns([...columns, { id: "", name: action.name.trim(), position: columns.length, done: false }]);
  } else if (action.type === "column_rename") {
    if (!columns.some((column) => column.id === action.column_id)) return { status: "error", code: "invalid_column", message: "Board column is unavailable" };
    await calendar.setColumns(columns.map((column) => column.id === action.column_id ? { ...column, name: action.name.trim() } : column));
  } else if (action.type === "column_move") {
    const index = columns.findIndex((column) => column.id === action.column_id);
    const target = index + action.delta;
    if (index < 0 || target < 0 || target >= columns.length) return { status: "error", code: "invalid_column", message: "Board column is unavailable" };
    const next = [...columns];
    [next[index], next[target]] = [next[target], next[index]];
    await calendar.setColumns(next.map((column, position) => ({ ...column, position })));
  } else if (action.type === "column_delete") {
    if (columns.length <= 1 || !columns.some((column) => column.id === action.column_id)) return { status: "error", code: "invalid_column", message: "Board column cannot be removed" };
    await calendar.setColumns(columns.filter((column) => column.id !== action.column_id));
  } else {
    const pairs = await Promise.all(calendar.tasks.map(async (task) => [await taskId(task), task] as const));
    const task = pairs.find(([id]) => id === action.task_id)?.[1];
    if (!task) return { status: "error", code: "task_not_found", message: "Task is unavailable" };
    if (action.type === "move") {
      const target = columns.find((column) => column.id === action.column);
      if (!target) return { status: "error", code: "invalid_column", message: "Board column is unavailable" };
      // Overdue, Today and the intake column are the card's *deadline* speaking,
      // not a placement anyone owns (`lib/todoBoard`'s `dateColumn`). Accepting a
      // move the next snapshot undoes would look, from the phone, exactly like a
      // board that drops writes — so it is refused, and says why.
      if (!dropAccepted(task, target.id, columns)) {
        return {
          status: "error",
          code: "column_follows_date",
          message: "That column follows the card's date — change the deadline instead",
        };
      }
      const count = calendar.tasks.filter((entry) => entry.id !== task.id && columnOf(entry, columns) === target.id).length;
      const index = Math.max(0, Math.min(action.index ?? count, count));
      await calendar.moveTasks([{
        id: task.id,
        column: target.id,
        index,
        completed_stamp: target.done ? toStamp(new Date()) : null,
      }]);
    } else if (action.type === "toggle") {
      // The phone's checkbox, resolved by the desktop's own helper: completion,
      // the completed stamp and the Done/intake filing are one edit, and an
      // archived card stays in its archive. Deliberately not a `move` — a card
      // at 100% is *shown* in Done whatever its column says, so a move there
      // was a placement the board's own rules refuse (`dropAccepted`), and
      // ticking a card from the phone could only ever fail.
      await calendar.updateTask(toggleTaskDone(task, columns));
    } else if (action.type === "delete") {
      await calendar.deleteTask(task.id);
    } else {
      const next = await taskFromInput(action.task, task, columns, calendar.calendars, useProjectsStore.getState().projects);
      if (!next) return { status: "error", code: "invalid_task", message: "Task details are unavailable" };
      await calendar.updateTask(next);
    }
  }
  return { status: "todo", board: await todoSnapshot() };
}

async function alertsSnapshot(feed: AlertsFeed): Promise<MobileAlerts> {
  return {
    enabled: feed.enabled,
    // Keep source ids and action metadata inside the desktop process. The
    // mobile home needs a timeline, not a second control surface. The one
    // exception is a card row's `task_id`, and it is not a widening of the
    // boundary: it is the *same* opaque id `todoSnapshot` already hands this
    // device for that card, so tapping the alert can open the card it names, as
    // the header's own to-do list does.
    items: await Promise.all(feed.items.map(async (item) => ({
      kind: item.kind,
      severity: item.severity,
      title: item.title,
      detail: phoneAlertDetail(item, useProjectsStore.getState().projects),
      at: item.at ?? undefined,
      all_day: item.allDay,
      minutes_away: item.minutesAway ?? undefined,
      days_away: item.daysAway ?? undefined,
      task_id: item.kind === "task" && item.source.taskId
        ? await opaqueId("task", item.source.taskId)
        : undefined,
      // The row's own handle, so the phone can press the strip's ✓ without ever
      // being told what is behind the row. `AlertItem.id` is `"{kind}:{sourceId}"`
      // and stable across refreshes, which is exactly what makes the derived
      // handle resolvable again on the way back.
      alert_id: await opaqueId("alert", item.id),
    }))),
  };
}

/**
 * The phone pressed one alert row's ✓.
 *
 * The row is named by the opaque handle `alertsSnapshot` published, resolved
 * here by re-deriving the same handles over the live feed — the mail routes'
 * rule (an opaque id is resolved by re-reading what issued it), so nothing but
 * a row of the feed the phone was actually shown can be reached. The three
 * resolutions themselves are `lib/alertDone`'s, the very ones the desktop
 * strip's button runs.
 *
 * The answer is the same snapshot **minus the row just resolved**, rather than a
 * re-read: this handler runs outside React, so the feed's own recompute (a
 * cleared mark, a completed card, a new mute) has not reached `alertsRef` yet
 * and re-reading here would hand the phone back the row it just ticked. The
 * dropped row is what every one of the three resolutions produces on the next
 * poll anyway, which is the authority.
 */
async function resolveAlertRow(feed: AlertsFeed, alertId: string): Promise<DesktopResponse> {
  const pairs = await Promise.all(
    feed.items.map(async (item) => [await opaqueId("alert", item.id), item] as const),
  );
  const match = pairs.find(([id]) => id === alertId)?.[1];
  if (!match) {
    return { status: "error", code: "alert_gone", message: "That alert is no longer listed" };
  }
  try {
    await finishAlert(match, feed.mute);
  } catch (error) {
    return { status: "error", code: "alert_resolve_failed", message: String(error) };
  }
  const snapshot = await alertsSnapshot(feed);
  return {
    status: "alerts",
    alerts: { ...snapshot, items: snapshot.items.filter((row) => row.alert_id !== alertId) },
  };
}

/** The most occurrences one month answer carries (six weeks: a daily series
 * alone is 42 of them). The headless twin is `headless::MOBILE_CALENDAR_EVENTS`. */
const MOBILE_CALENDAR_EVENTS = 400;

/** The mobile view is materialized by the desktop, so it uses exactly the same
 * recurrence expansion, checked calendars, colors and local wall-clock rules
 * as the full Calendar tab. */
async function calendarSnapshot(month: string): Promise<MobileCalendar> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error("invalid_month");
  }
  let calendar = useCalendarStore.getState();
  if (!calendar.loaded) {
    await calendar.load();
    calendar = useCalendarStore.getState();
  }
  const weekStart: 0 | 1 = useSettingsStore.getState().settings?.calendar_week_start === 0 ? 0 : 1;
  const grid = monthGrid(Number(month.slice(0, 4)), Number(month.slice(5, 7)), weekStart, 6);
  const windowStart = grid[0][0];
  const windowEnd = addDays(grid[5][6], 1);
  // Cut day by day, so whatever a cap drops is the window's last days.
  const occurrences = sortOccurrencesByDay(expandEvents(
    calendar.events,
    windowStart,
    windowEnd,
    visibleCalendarIds(calendar.calendars),
  ));
  const shown = occurrences.slice(0, MOBILE_CALENDAR_EVENTS);
  return {
    month,
    week_start: weekStart,
    calendars: await Promise.all(calendar.calendars.map(async (entry) => ({
      id: await opaqueId("calendar", entry.id),
      name: boundedText(entry.name, 160).value,
      color: boundedText(entry.color, 64).value,
      visible: entry.visible,
      readonly: entry.readonly,
      // Only the fact: a feed URL routinely embeds a private token, and the
      // phone only ever asked whether there was one.
      subscribed: !!entry.source_url,
      caldav: !!entry.caldav_account_id,
    }))),
    truncated: occurrences.length > shown.length,
    events: await Promise.all(shown.map(async (occurrence) => ({
      id: await opaqueId("event", occurrence.eventId),
      calendar_id: await opaqueId("calendar", occurrence.calendarId),
      occurrence_start: boundedText(occurrence.occurrenceStart, 32).value,
      start: boundedText(occurrence.start, 32).value,
      end: boundedText(occurrence.end, 32).value,
      all_day: occurrence.allDay,
      title: boundedText(occurrence.title, 240).value,
      location: occurrence.location ? boundedText(occurrence.location, 160).value : undefined,
      notes: occurrence.notes ? boundedText(occurrence.notes, 16 * 1024).value : undefined,
      conference: occurrence.conference ? boundedText(occurrence.conference, 2_000).value : undefined,
      category: occurrence.category ? boundedText(occurrence.category, 80).value : undefined,
      color: boundedText(eventColor(occurrence.category, calendarColor(calendar.calendars, occurrence.calendarId)), 32).value || "#7c6cff",
      status: occurrence.status === "cancelled" ? "cancelled" : undefined,
      recurring: occurrence.recurring,
    }))),
  };
}

async function calendarMutate(month: string, action: CalendarAction): Promise<DesktopResponse> {
  let state = useCalendarStore.getState();
  if (!state.loaded) {
    await state.load();
    state = useCalendarStore.getState();
  }
  const calendars = state.calendars;
  const resolveCalendar = (id: string) => resolveOpaqueId("calendar", id, calendars);
  const resolveEvent = (id: string) => resolveOpaqueId("event", id, state.events);
  if (action.type === "create_calendar") {
    await state.createCalendar({ name: action.name.trim(), color: action.color, visible: true, readonly: false });
  } else if (action.type === "update_calendar") {
    const id = await resolveCalendar(action.calendar_id);
    const calendar = calendars.find((entry) => entry.id === id);
    if (!calendar || calendar.readonly) return { status: "error", code: "calendar_unavailable", message: "Calendar is unavailable or read-only" };
    await state.updateCalendar({ ...calendar, name: action.name.trim(), color: action.color, visible: action.visible });
  } else if (action.type === "delete_calendar") {
    const id = await resolveCalendar(action.calendar_id);
    const calendar = calendars.find((entry) => entry.id === id);
    if (!calendar || calendar.readonly) return { status: "error", code: "calendar_unavailable", message: "Calendar is unavailable or read-only" };
    if (!id) return { status: "error", code: "calendar_unavailable", message: "Calendar is unavailable" };
    await state.deleteCalendar(id);
  } else {
    const toEvent = async (input: MobileCalendarEventInput, current?: CalendarEvent): Promise<CalendarEvent | null> => {
      const calendarId = await resolveCalendar(input.calendar_id);
      const calendar = calendars.find((entry) => entry.id === calendarId);
      if (!calendarId || !calendar || calendar.readonly || !input.title.trim() || !input.start || !input.end || input.end <= input.start) return null;
      return {
        ...(current ?? { id: "", rrule: null, exdates: [], overrides: [], alarms: [] }),
        calendar_id: calendarId, title: input.title.trim(), start: input.start, end: input.end,
        all_day: input.all_day, location: input.location.trim() || undefined, notes: input.notes.trim() || undefined,
        conference: input.conference.trim() || undefined, category: input.category.trim() || undefined,
        status: (["", "confirmed", "tentative", "cancelled"] as const).includes(input.status as "" | "confirmed" | "tentative" | "cancelled")
          ? input.status as "" | "confirmed" | "tentative" | "cancelled"
          : undefined,
      };
    };
    if (action.type === "create_event") {
      const event = await toEvent(action.event);
      if (!event) return { status: "error", code: "invalid_event", message: "Event details are invalid or calendar is read-only" };
      await state.createEvent(event);
    } else {
      const id = await resolveEvent(action.event_id);
      const current = state.events.find((entry) => entry.id === id);
      if (!current) return { status: "error", code: "event_not_found", message: "Event is unavailable" };
      const calendar = calendars.find((entry) => entry.id === current.calendar_id);
      if (calendar?.readonly) return { status: "error", code: "calendar_unavailable", message: "Calendar is read-only" };
      if (action.type === "delete_event") await state.deleteEvent(current.id);
      else {
        const event = await toEvent(action.event, current);
        if (!event) return { status: "error", code: "invalid_event", message: "Event details are invalid or calendar is read-only" };
        await state.updateEvent(event);
      }
    }
  }
  return { status: "calendar", calendar: await calendarSnapshot(month) };
}

const MAIL_PAGE_SIZE = 25;
const MAIL_BODY_BYTES = 24 * 1024;

function boundedText(value: string, maxBytes: number): { value: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= maxBytes) return { value, truncated: false };
  return {
    value: new TextDecoder().decode(bytes.slice(0, maxBytes)),
    truncated: true,
  };
}

function publicMailFolder(folder: MailFolder): MobileMailFolder {
  return {
    id: "",
    name: boundedText(folder.name, 160).value,
    kind: folder.kind,
    unread: folder.unread,
    total: folder.total,
  };
}

async function opaqueMailId(kind: "account" | "folder" | "message", value: string) {
  return invoke<string>("mobile_opaque_id", { domain: "mail", value: `${kind}:${value}` });
}

async function publicMailHeader(header: MailHeader): Promise<MobileMailHeader> {
  return {
    id: await opaqueMailId("message", header.id),
    subject: boundedText(header.subject, 400).value,
    sender: {
      name: header.from.name ? boundedText(header.from.name, 200).value : undefined,
      address: boundedText(header.from.address, 254).value,
    },
    date: header.date,
    seen: header.seen,
    flagged: header.flagged,
    answered: header.answered,
    has_attachments: header.has_attachments,
    preview: boundedText(header.preview, 600).value,
  };
}

/** The two phone-side mail writes are desktop settings, read here and nowhere
 * else: the sidecar cannot see mail settings, so it relays the desktop's
 * refusal and the phone hides the controls from the overview's answer. Both
 * default off and are switched separately — a flag write and an outbound
 * mail are different risks. */
function mailWriteGates() {
  const host = useSettingsStore.getState().settings?.[MOBILE_HOST_KEY];
  return { actions: host?.mail_actions === true, reply: host?.mail_reply === true };
}

/** Reading is a switch of its own, above both writes. Unlike them it defaults
 * ON — unset is what pairing has always allowed — so turning it off is an
 * explicit `false`. Off, every mail request is refused here, writes included. */
function mailReadAllowed() {
  return useSettingsStore.getState().settings?.[MOBILE_HOST_KEY]?.mail_read !== false;
}

const MAIL_READ_DISABLED: DesktopResponse = {
  status: "error",
  code: "mail_read_disabled",
  message: `Mail on the phone is switched off in ${BRAND.display}`,
};

async function configuredMailAccounts() {
  return (await mailAccountsList()).slice(0, 12);
}

async function mailOverview(): Promise<DesktopResponse> {
  const accounts = await configuredMailAccounts();
  let remainingFolders = 160;
  const rows: MobileMailAccount[] = [];
  for (const account of accounts) {
    const folders = remainingFolders > 0
      ? (await mailFolders(account.id, false)).slice(0, Math.min(remainingFolders, 32))
      : [];
    remainingFolders -= folders.length;
    rows.push({
      id: await opaqueMailId("account", account.id),
      label: boundedText(account.display_name || account.label || account.address, 160).value,
      address: boundedText(account.address, 254).value,
      folders: await Promise.all(folders.map(async (folder) => ({
        ...publicMailFolder(folder),
        id: await opaqueMailId("folder", folder.id),
      }))),
    });
  }
  return { status: "mail", mail: { view: "overview", accounts: rows, ...mailWriteGates() } };
}

async function resolveMailFolder(folderId: string): Promise<MailFolder | null> {
  for (const account of await configuredMailAccounts()) {
    for (const folder of await mailFolders(account.id, false)) {
      if (await opaqueMailId("folder", folder.id) === folderId) return folder;
    }
  }
  return null;
}

/** How long a folder request waits for its folder's sync before answering
 * with what the index already holds (and `syncing`, so the phone asks again).
 * Under the 8 s desktop deadline of a `MailFolder` request. */
const MAIL_FOLDER_SYNC_WAIT_MS = 5_000;
/** A folder the phone opens again within this is not fetched again. */
const MAIL_FOLDER_SYNC_EVERY_MS = 60_000;
const mailFolderSyncs = new Map<string, { started: number; running: boolean; done: Promise<void> }>();

/** The index holds only what a sync fetched, and the background sync fetches
 * Inbox, Sent and Drafts; every other folder fills when it is checked on its
 * own — the desktop's Check mail with that folder open. The phone has no such
 * button, so opening a folder is that check: without it Archive, Trash and
 * every user folder read as empty and all mail looks like it is in the inbox.
 * One fetch per folder at a time, at most once a minute. */
function syncMailFolder(folder: MailFolder) {
  const last = mailFolderSyncs.get(folder.id);
  if (last && (last.running || Date.now() - last.started < MAIL_FOLDER_SYNC_EVERY_MS)) return last;
  const entry = { started: Date.now(), running: true, done: Promise.resolve() };
  entry.done = mailSync(folder.account_id, folder.id)
    .then(async () => {
      // Keep the desktop's folder rail counting what the phone just fetched.
      if (useMailStore.getState().foldersByAccount[folder.account_id]) {
        await useMailStore.getState().loadFolders(folder.account_id, false);
      }
    })
    .catch(() => {})
    .finally(() => { entry.running = false; });
  mailFolderSyncs.set(folder.id, entry);
  return entry;
}

/** `fetch` is the phone opening the folder; a write re-reading its page after
 * the change does not fetch. */
export async function mailFolderPage(folderId: string, offset: number, fetch = false): Promise<DesktopResponse> {
  let folder = await resolveMailFolder(folderId);
  if (!folder) return { status: "error", code: "folder_not_found", message: "Mail folder is unavailable" };
  let syncing = false;
  // Only the first page fetches: paging on through a folder reads the index.
  if (fetch && offset === 0) {
    const sync = syncMailFolder(folder);
    if (sync.running) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<"waiting">((resolve) => { timer = setTimeout(() => resolve("waiting"), MAIL_FOLDER_SYNC_WAIT_MS); });
      syncing = (await Promise.race([sync.done.then(() => "done" as const), waited])) === "waiting";
      clearTimeout(timer);
      // The sync recounted the folder; answer with those counts.
      if (!syncing) folder = (await resolveMailFolder(folderId)) ?? folder;
    }
  }
  const page = await mailHeaders(folder.id, offset, MAIL_PAGE_SIZE, null);
  return {
    status: "mail",
    mail: {
      view: "folder",
      folder: { ...publicMailFolder(folder), id: folderId },
      messages: await Promise.all(page.items.map(publicMailHeader)),
      total: page.total,
      offset,
      ...(syncing ? { syncing: true } : {}),
    },
  };
}

/** Resolve an opaque message id by re-reading exactly the page that issued it.
 * This both resolves it without exposing the store key and refuses a
 * stale/cross-folder capability. */
async function resolveMailMessage(
  folderId: string,
  messageId: string,
  offset: number,
): Promise<{ folder: MailFolder; header: MailHeader } | Extract<DesktopResponse, { status: "error" }>> {
  const folder = await resolveMailFolder(folderId);
  if (!folder) return { status: "error", code: "folder_not_found", message: "Mail folder is unavailable" };
  const page = await mailHeaders(folder.id, offset, MAIL_PAGE_SIZE, null);
  const pairs = await Promise.all(page.items.map(async (header) => ({
    header,
    id: await opaqueMailId("message", header.id),
  })));
  const header = pairs.find((entry) => entry.id === messageId)?.header;
  if (!header) return { status: "error", code: "message_not_found", message: "Mail message is unavailable" };
  return { folder, header };
}

async function mailMessage(folderId: string, messageId: string, offset: number): Promise<DesktopResponse> {
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const { header } = resolved;

  const body = await mailBody(header.id, false);
  const source = body.text ?? (body.html
    ? new DOMParser().parseFromString(body.html, "text/html").body.textContent ?? ""
    : "");
  const bounded = boundedText(source, MAIL_BODY_BYTES);
  // Opening a message reads it, as the desktop's own reader does — but marking
  // it read is a write, so only while the phone's mail actions are on. The
  // store's `setFlag` patches the desktop's list and recounts its folders; the
  // server round trip is not waited for (a refusal lands in the store's error).
  const markRead = !header.seen && mailWriteGates().actions;
  if (markRead) void useMailStore.getState().setFlag(header.id, "seen", true);
  return {
    status: "mail",
    mail: {
      view: "message",
      message: await publicMailHeader(markRead ? { ...header, seen: true } : header),
      body: bounded.value,
      truncated: !!body.truncated || bounded.truncated,
      attachments: body.attachments.slice(0, 40).map((attachment) => ({
        filename: boundedText(attachment.filename, 180).value,
        mime: boundedText(attachment.mime, 100).value,
        size: attachment.size,
      })),
    },
  };
}

/** Set or clear one flag from the phone. The desktop's own `mailFlag` does the
 * work — local index first, then the server, a refusal reported — and the
 * answer is the refreshed page so the phone's list is right without a second
 * round trip. Only the four verbs exist; delete and move never reach here. */
async function mailMark(folderId: string, messageId: string, offset: number, action: MailMarkAction): Promise<DesktopResponse> {
  if (!mailWriteGates().actions) {
    return { status: "error", code: "mail_actions_disabled", message: `Mail actions from the phone are switched off in ${BRAND.display}` };
  }
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const flag = action === "seen" || action === "unseen" ? "seen" : "flagged";
  const value = action === "seen" || action === "flag";
  try {
    await mailFlag(resolved.header.id, flag, value);
  } catch (reason) {
    return { status: "error", code: "mail_mark_failed", message: boundedText(String(reason), 400).value };
  }
  return mailFolderPage(folderId, offset);
}

/** A plain-text reply typed on the phone. The phone supplied the text and
 * nothing else: the recipient is the original's `From`, the subject its
 * subject behind the reply prefix, and `In-Reply-To` its RFC `Message-ID` —
 * the same derivation the desktop composer makes, so a phone can only answer
 * someone who already wrote. Sent through the desktop's draft path with sign
 * and encrypt off; a send that fails leaves the draft in Drafts and reports
 * the reason. */
async function mailReply(
  folderId: string,
  messageId: string,
  offset: number,
  text: string,
  t: ReturnType<typeof useT>,
): Promise<DesktopResponse> {
  if (!mailWriteGates().reply) {
    return { status: "error", code: "mail_reply_disabled", message: `Replies from the phone are switched off in ${BRAND.display}` };
  }
  if (!text.trim()) return { status: "error", code: "empty_reply", message: "The reply is empty" };
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const { header } = resolved;
  if (!header.from.address) {
    return { status: "error", code: "no_reply_address", message: "The original message carries no sender address" };
  }
  const subjectBase = stripFormatControls(header.subject);
  const subject = (subjectBase.toLowerCase().startsWith("re:") ? subjectBase : `${t("mail.replyPrefix")}${subjectBase}`)
    .replace(/[\r\n]/g, " ");
  const original = await mailBody(header.id, false).catch(() => null);
  const quoted = (original?.text ?? "").split("\n").map((line) => `> ${line}`).join("\n");
  const lang = useI18nStore.getState().lang;
  const use24h = readUse24h();
  const intro = t("mail.quotedIntro", { date: formatMailDate(header.date, lang, use24h), sender: formatAddress(header.from) });
  try {
    const saved = await mailDraftSave({
      id: "",
      account_id: header.account_id,
      to: [header.from.address],
      cc: [],
      bcc: [],
      subject,
      body_text: original?.text ? `${text}\n\n${intro}\n${quoted}` : text,
      ...(header.rfc_message_id ? { in_reply_to: header.rfc_message_id } : {}),
      staged: [],
    });
    const result = await mailDraftSend(saved.id, saved.staged.map((a) => a.staged_id));
    if (result.error) {
      return { status: "error", code: "mail_reply_failed", message: boundedText(result.error, 400).value };
    }
  } catch (reason) {
    return { status: "error", code: "mail_reply_failed", message: boundedText(String(reason), 400).value };
  }
  return mailFolderPage(folderId, offset);
}

/** The slot every phone completion uses: one reply box is open at a time. */
const PHONE_COMPLETE_SLOT = "phone";

/**
 * How the reply typed on the phone goes on, by the desktop's local Mail model
 * (`docs/mail_autocomplete_plan.md` D4): the phone asks through this window,
 * which resolves the opaque ids as the reply does and hands the backend the
 * original's store key — the raw key goes window to backend only, and the
 * answer carries text, outcome and model, nothing else. The settings, AI
 * switch, model, lock and account gates are the backend's; the window adds
 * only the phone's own two (mail read, reply). A warm-up answers `warmed` at
 * once and runs on in the background. Not a mutation: a completion never
 * queues behind a reply.
 */
async function mailCompleteFor(folderId: string, messageId: string, offset: number, draft: string, warm: boolean): Promise<DesktopResponse> {
  const answer = (outcome: string, text: string | null = null, model?: string | null): DesktopResponse =>
    ({ status: "mail_complete", text, outcome, ...(model ? { model } : {}) });
  if (!mailReadAllowed() || !mailWriteGates().reply) return answer("off");
  if (!warm && !draft.trim()) return answer("skipped");
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const { header } = resolved;
  const ctx = { slot: PHONE_COMPLETE_SLOT, accountId: header.account_id, messageId: header.id, subject: "", to: [] as string[] };
  if (warm) {
    void mailAiCompleteWarm(ctx);
    return answer("warmed");
  }
  const result = await mailAiComplete(ctx, draft);
  return answer(result.status, result.text, result.model);
}

/** The phone had this agent tab on its screen. That is the same act the tab bar
 * reports when the tab is switched to, so it goes through the same door: the
 * output counts as read, the `done` lamp retires, and a live decision prompt
 * deliberately survives it — being looked at is not being answered. Silent when
 * the tab is gone; a phone reading a session the desktop no longer lists has
 * nothing to mark. */
function markTabSeen(projectId: string, tmuxSession: string): DesktopResponse {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (tab) {
    useActivityStore.getState().clearAttention(`${scope.id}:${tab.key}`);
    // The phone is looking: the stop sweep leaves the tab running.
    notePhoneSawTab(`${scope.id}:${tab.key}`);
  }
  return { status: "seen" };
}

/** The phone's composer sent `message` to this agent tab: recorded in the
 * prompt history as delivered, the way the desktop composer records its own
 * sends — the words never pass through this window, so this is the only way
 * they reach the history. A session command (`/clear`, `/model`) is the CLI's,
 * not a prompt, and is not recorded. A Claude or Codex prompt recorded here is
 * not recorded again when its transcript is adopted (same words, near in time:
 * `lib/agents/prompt/adopt`). */
async function recordTabPrompt(projectId: string, tmuxSession: string, message: string, phoneDevice?: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  const text = message.trim();
  // The chat assistant keeps no prompt history: the chat lives in the CLI's
  // transcript (`agent_prompts` records nothing for the scope either).
  if (!text || isSessionCommand(text) || scope.id === ASSISTANT_SCOPE) return { status: "seen" };
  await useAgentPromptsStore.getState().record(scope.id, {
    id: crypto.randomUUID(),
    message: text,
    sent: { tabLabel: tab.label, sessionId: tab.sessionId, tabId: tab.scheduleTargetId, agent: tab.cmd, result: "delivered", phoneDevice },
  }).catch(() => []);
  return { status: "seen" };
}

/** The phone sent a prompt while the agent was at work: it goes in as a
 * send-now schedule (`queuePromptForTab`) that the scheduler types into the
 * CLI's own queue at once (`phoneHolds.ts`), with the scheduler's claim as the
 * at-most-once check and its guard against answering a question. Only while
 * the pane can't take it does it wait, and the phone can still rewrite it
 * (`editHeldTabPrompt`). The delivery records the prompt in the history, so
 * nothing is recorded here. */
async function holdTabPrompt(projectId: string, tmuxSession: string, message: string, phoneDevice?: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab?.scheduleTargetId) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  const text = message.trim();
  // A command is the CLI's own and never waits: the phone types those.
  if (!text || isSessionCommand(text)) return { status: "error", code: "invalid_prompt", message: "Only prompts are held" };
  const { id } = await queuePromptForTab(scope.id, tab.scheduleTargetId, text, { phoneDevice });
  holdPhonePrompt(id);
  noteInputFrom(`${scope.id}:${tab.key}`, "phone");
  return { status: "held", held_id: id };
}

/** The ask codes `markup_mcp_answer` / `_dismiss` refuse with, passed to the
 * phone as they are; anything else is the window's own failure. */
const MARKUP_ASK_CODES = new Set(["superseded", "answered", "gone", "invalid_answer"]);

/** The tab a markup question request names, as `markup_mcp`'s key: the
 * project and the tab's stable schedule target. A box or the root console
 * has no project folder for an ask to be bound under, so none is wired. */
function markupTarget(projectId: string, tmuxSession: string): { projectId: string; target: string } | DesktopResponse {
  const scope = mobileScope(projectId);
  if (!scope) return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab?.scheduleTargetId) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  return { projectId: scope.id, target: tab.scheduleTargetId };
}

/** The agent tab's open markup question for the phone's markup card (`path`:
 * the project-relative file its view shows, resolved by the sidecar) or, with
 * no path, for its Focus banner. The file goes as its leaf name; for the
 * banner also as its path, which only the sidecar reads (it hands the phone a
 * sealed files row instead). Beside them the marks the agent ticked off with
 * `markup_done` for the same file. Both are read off the project's markup
 * objects (`docs/markup_objects_plan.md` §2.4): the asks and ticks whose tab
 * is this one — none when this backend cannot list them. */
async function markupQuestionsFor(projectId: string, tmuxSession: string, path: string | undefined): Promise<DesktopResponse> {
  const key = markupTarget(projectId, tmuxSession);
  if ("status" in key) return key;
  if (!mobileScope(projectId)?.project) return { status: "markup_questions", asks: [], ticks: [] };
  const [asks, ticks] = await Promise.all([
    listTabMarkupAsks(key.projectId, key.target, path),
    listTabMarkupTicks(key.projectId, key.target, path).catch((): MarkupTick[] => []),
  ]);
  return {
    status: "markup_questions",
    ticks,
    asks: asks.map((ask) => ({
      id: ask.id,
      ...(ask.fileName ? { file_name: ask.fileName } : {}),
      ...(path === undefined && ask.file ? { path: ask.file } : {}),
      questions: ask.questions.map((question) => ({
        question: question.question,
        ...(question.header ? { header: question.header } : {}),
        options: question.options.map((option) => (option.description ? { label: option.label, description: option.description } : { label: option.label })),
        multi_select: question.multiSelect,
        ...(question.page !== undefined ? { page: question.page } : {}),
        ...(question.quote ? { quote: question.quote } : {}),
      })),
    })),
  };
}

/** The phone answered an agent's markup question: the desktop takes the
 * answer (`markup_mcp_answer` builds the prompt; the phone never does) and
 * delivers it as `holdTabPrompt` delivers a phone prompt — a send-now rule the
 * scheduler types into the CLI's queue at once. Should that fail, the ask is
 * reopened with the answer's receipt, exactly as the desktop card does, so
 * the phone's card stays and a retry is not refused as `answered`. */
async function answerMarkupFromPhone(projectId: string, tmuxSession: string, askId: string, answers: MobileMarkupAnswer[], phoneDevice?: string): Promise<DesktopResponse> {
  const key = markupTarget(projectId, tmuxSession);
  if ("status" in key) return key;
  const shaped: MarkupAnswer[] = answers.map((answer) => (typeof answer.other === "string"
    ? { options: answer.options ?? [], other: answer.other }
    : { options: answer.options ?? [] }));
  let taken: MarkupAnsweredTo;
  try {
    taken = await answerMarkupAsk(key.projectId, askId, shaped);
  } catch (cause) {
    const code = markupErrorCode(cause);
    if (MARKUP_ASK_CODES.has(code)) return { status: "error", code, message: "The agent's questions did not take this answer" };
    throw cause;
  }
  try {
    // The tab that asked takes the prompt (the answer names it).
    const { id } = await queuePromptForTab(key.projectId, taken.scheduleTargetId || key.target, taken.prompt, { phoneDevice });
    holdPhonePrompt(id);
  } catch {
    try {
      await reopenMarkupAsk(key.projectId, askId, taken.receipt);
      return { status: "error", code: "delivery_failed", message: "The answer could not be queued; the questions are open again" };
    } catch {
      return { status: "error", code: "not_delivered", message: "The answer could not be queued, and the questions have closed" };
    }
  }
  return { status: "seen" };
}

/** **Answer in chat instead** on the phone: the ask closes everywhere. */
async function dismissMarkupFromPhone(projectId: string, tmuxSession: string, askId: string): Promise<DesktopResponse> {
  const key = markupTarget(projectId, tmuxSession);
  if ("status" in key) return key;
  try {
    await dismissMarkupAsk(key.projectId, askId);
  } catch (cause) {
    const code = markupErrorCode(cause);
    if (MARKUP_ASK_CODES.has(code)) return { status: "error", code, message: "The agent's questions are no longer open" };
    throw cause;
  }
  return { status: "seen" };
}

/** New words for a prompt `holdTabPrompt` holds, kept only while the rule is
 * still waiting: `expectExistingOn` makes the backend refuse a rule already
 * delivered (`schedule_gone`) or being typed (`schedule_busy`) instead of
 * creating it afresh, which would send the prompt a second time. */
async function editHeldTabPrompt(projectId: string, tmuxSession: string, heldId: string, message: string, phoneDevice?: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  const target = tab?.scheduleTargetId;
  if (!target) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  const text = message.trim();
  if (!text || isSessionCommand(text)) return { status: "error", code: "invalid_prompt", message: "Only prompts are held" };
  const gone: DesktopResponse = { status: "error", code: "held_gone", message: "The agent already has this prompt" };
  const held = (await invoke<ScheduledAgentPrompt[]>("agent_schedules_list", { projectId: scope.id, scheduleTargetId: target }))
    .find((schedule) => schedule.id === heldId);
  // Only a waiting send-now rule is a held prompt; a recurring rule the phone
  // happens to name is not one to rewrite from the chat.
  if (!held || held.rule.type !== "once" || held.last) return gone;
  try {
    // The editing phone takes the rule over (#2348), as when it held it.
    const rule = phoneDevice ? { ...held, message: text, phone_device: phoneDevice } : { ...held, message: text };
    await useAgentSchedulesStore.getState().upsert(scope.id, target, rule, { expectExistingOn: target });
  } catch (cause) {
    const code = String(cause);
    if (code.includes("schedule_busy")) return { status: "error", code: "held_busy", message: "The prompt is being delivered" };
    if (code.includes("schedule_gone")) return gone;
    throw cause;
  }
  // Still a phone prompt: it goes in as soon as the pane takes it.
  holdPhonePrompt(heldId);
  return { status: "held", held_id: heldId };
}

/** The phone's Undo after a Clear: this window brings back the conversation
 * the tab's last `/clear` ended (`undoAgentClear` — in-session for Claude, a
 * relaunch onto it for the other resumable agents), so the session id stays
 * here. */
async function undoTabClear(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  const result = await undoAgentClear(scope.id, tab);
  switch (result) {
    case "undone": return { status: "seen" };
    case "nothing_to_undo": return { status: "error", code: "nothing_to_undo", message: "There is no cleared conversation to bring back" };
    case "remote_tab": return { status: "error", code: "remote_tab", message: "The tab runs on a remote host" };
    default: return { status: "error", code: "tab_not_ready", message: "The tab is not ready for input on the desktop" };
  }
}

/** The phone's opaque id of an earlier chat (`lib/mobileChats`). */
const mintChatId = (value: string) => invoke<string>("mobile_opaque_id", { domain: "chat", value });

/** An agent tab whose folder's earlier chats the phone's resume sheet may
 * list and resume — the tabs the Reader's Resume menu is offered on
 * (`chatsOffered`) — with the folder it runs in, or the refusal to answer
 * with: `remote_tab` for one on a remote host, `chats_unsupported` for any
 * other (a CLI without chats, a local-model tab, no launch id yet). */
function chatsTab(projectId: string, tmuxSession: string):
  | { scope: MobileScope; tab: TabEntry & { sessionId: string }; cwd: string | undefined; ptyId: string }
  | DesktopResponse {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  if (tab.kind === "agent" && !runsLocally(scope.id, tab)) {
    return { status: "error", code: "remote_tab", message: "Chats can be resumed only in tabs that run on the desktop" };
  }
  if (!chatsOffered(scope.id, tab) || !tab.sessionId) {
    return { status: "error", code: "chats_unsupported", message: "This tab has no earlier chats to resume" };
  }
  return { scope, tab: tab as TabEntry & { sessionId: string }, cwd: tab.cwd || scope.cwd, ptyId: `${scope.id}:${tab.key}` };
}

/** The phone's resume sheet opened, or asked for older chats: a page of the
 * folder's earlier chats, as the Reader's Resume menu lists them, each under
 * an opaque id. */
async function tabChats(projectId: string, tmuxSession: string, offset: number): Promise<DesktopResponse> {
  const found = chatsTab(projectId, tmuxSession);
  if ("status" in found) return found;
  const { scope, tab, cwd, ptyId } = found;
  const page = await listChats(scope.id, tab, cwd, Math.max(0, offset));
  if (!page.supported) return { status: "tab_chats", supported: false, chats: [] };
  return {
    status: "tab_chats",
    supported: true,
    chats: await phoneChatRows(ptyId, tab.sessionId, page.chats, mintChatId),
    ...(page.next !== undefined ? { next: page.next } : {}),
  };
}

/** The phone picked an earlier chat on its resume sheet (`chat`, an opaque id
 * the sheet listed) or typed `/resume <words>` (`query`, resolved as the
 * Reader's composer resolves it, `findResumeTarget`): the tab goes onto it as
 * the Reader's Resume takes it (`resumeAgentChat`). Refused while the agent
 * works or waits on a question, as the Reader's Resume is disabled then — a
 * relaunch would end the turn, a typed `/resume` land in the dialog. */
async function resumeTabChat(projectId: string, tmuxSession: string, chat: string | undefined, query: string | undefined): Promise<DesktopResponse> {
  const found = chatsTab(projectId, tmuxSession);
  if ("status" in found) return found;
  const { scope, tab, cwd, ptyId } = found;
  if (agentTabState(ptyId) !== "idle") {
    return { status: "error", code: "tab_busy", message: "The agent is at work or waiting for an answer" };
  }
  const gone: DesktopResponse = { status: "error", code: "chat_not_found", message: "No earlier chat of this folder is that one" };
  let target: StoredChat | undefined;
  if (chat) {
    target = await chatOfToken(ptyId, tab.sessionId, chat, (offset) => listChats(scope.id, tab, cwd, offset), mintChatId);
  } else if (query?.trim()) {
    const named = await findResumeTarget(scope.id, tab, cwd, query);
    if (named.kind === "several") return { status: "error", code: "chat_ambiguous", message: "Several earlier chats match" };
    if (named.kind === "one") target = named.chat;
  }
  if (!target) return gone;
  if (target.current) return { status: "error", code: "chat_current", message: "The tab is in that chat already" };
  switch (await resumeAgentChat(scope.id, tab, cwd, target.id)) {
    case "resumed": return { status: "seen" };
    case "not_found": return gone;
    case "remote_tab": return { status: "error", code: "remote_tab", message: "Chats can be resumed only in tabs that run on the desktop" };
    default: return { status: "error", code: "tab_not_ready", message: "The tab is not ready to resume a chat" };
  }
}

/** An agent tab the phone's ⎇ chip may move between worktrees, with the
 * folders it can go to under their opaque ids (`worktreeMoveDir`,
 * `agentSwitchChoices` — the desktop Reader's chip asks the same), or the
 * refusal to answer with. */
async function movableTab(projectId: string, tmuxSession: string): Promise<
  | { scope: MobileScope; tab: TabEntry; choices: { id: string; worktree: GitWorktree }[] }
  | DesktopResponse
> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  const dir = worktreeMoveDir(tab, scope.project, false);
  if (!dir) return { status: "error", code: "not_movable", message: "This agent cannot move to another worktree" };
  return { scope, tab, choices: await withWorktreeIds(await agentSwitchChoicesIn(dir)) };
}

/** The phone's ⎇ chip opened: where this agent tab can move, which of those
 * it is in, and whether its CLI takes the conversation along. */
async function tabWorktrees(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const found = await movableTab(projectId, tmuxSession);
  if ("status" in found) return found;
  const current = found.choices.find(({ worktree }) => sameDir(worktree.path, found.tab.cwd))?.id;
  return {
    status: "tab_worktrees",
    worktrees: found.choices.map(({ id, worktree }) => ({
      id,
      label: worktree.is_main ? "" : worktreeName(worktree.path),
      ...(worktree.branch ? { branch: worktree.branch } : {}),
      main: worktree.is_main,
    })),
    ...(current ? { current } : {}),
    carries: CARRIES_CONVERSATION.has(found.tab.cmd),
  };
}

/** The phone picked a worktree on the ⎇ chip's sheet: the same move as the
 * desktop Reader's (`switchAgentWorktree`). Refused while the agent works or
 * waits on a question, as the desktop chip is disabled then — the restart
 * would end the turn. */
async function moveTabWorktree(
  projectId: string,
  tmuxSession: string,
  worktreeId: string,
  t: ReturnType<typeof useT>,
): Promise<DesktopResponse> {
  const found = await movableTab(projectId, tmuxSession);
  if ("status" in found) return found;
  const { scope, tab, choices } = found;
  const to = choices.find(({ id }) => id === worktreeId)?.worktree;
  if (!to) return { status: "error", code: "worktree_not_found", message: "That worktree is not there any more" };
  if (!sameDir(to.path, tab.cwd) && agentTabState(`${scope.id}:${tab.key}`) !== "idle") {
    return { status: "error", code: "tab_busy", message: "The agent is at work or waiting for an answer" };
  }
  const result = await moveAgentToWorktree(scope.id, tab, choices.map(({ worktree }) => worktree), to, t);
  if (result === "unchanged") return { status: "worktree_moved", moved: "carried" };
  if (result === "failed") {
    return { status: "error", code: "move_failed", message: "The conversation could not be moved; the agent restarted in its old folder" };
  }
  return { status: "worktree_moved", moved: result };
}

/** The phone picked a place on the locality chip's sheet: the desktop tab
 * badge's move (`switchTabLocation`), the conversation along where the CLI
 * allows. The sidecar resolved the opaque id to `location` and checked that
 * host's connection; this window checks the word against the project again
 * (a worker that holds no code, a Local row a remote-only project has none
 * of). Refused while the agent works or waits on a question, as the ⎇ move
 * is — the restart would end the turn. */
async function moveTabLocation(projectId: string, tmuxSession: string, location: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  const project = scope.project;
  if (tab.kind !== "agent" || !project?.remote || project.vm?.enabled) {
    return { status: "error", code: "not_movable", message: "This agent cannot move to another machine" };
  }
  const pinned = isHostPinned(project);
  const worker = project.compute_hosts?.find((host) => `host:${host.id}` === location);
  const known = location === "remote" || (location === "local" && !pinned) || (worker !== undefined && workerRunnable(worker, pinned));
  if (!known) return { status: "error", code: "location_not_found", message: "That machine is not there any more" };
  const to = location as TabLocation;
  if (effectiveTabLocation(tab, { hostPinned: pinned }) === to) return { status: "worktree_moved", moved: "carried" };
  if (agentTabState(`${scope.id}:${tab.key}`) !== "idle") {
    return { status: "error", code: "tab_busy", message: "The agent is at work or waiting for an answer" };
  }
  const moved = await switchTabLocation(scope.id, tab, to);
  if (moved === "failed") {
    return { status: "error", code: "move_failed", message: "The conversation could not be moved; the agent restarted where it was" };
  }
  return { status: "worktree_moved", moved };
}

/** A Tabby chat the phone's model chip may switch, with the models its CLI can
 * run (`assistantModelRows` — the desktop Tabby's model dropdown lists the same), or
 * the refusal to answer with. Any other tab's `/model` is its CLI's own. */
async function assistantChat(projectId: string, tmuxSession: string): Promise<
  | { scope: MobileScope; tab: TabEntry; launch: AssistantLaunch; rows: AssistantModelRow[]; models: string[] }
  | DesktopResponse
> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  const launch = scope.id === ASSISTANT_SCOPE ? tab.assistant : undefined;
  if (!launch) return { status: "error", code: "not_assistant_chat", message: "Only a Tabby chat switches its model here" };
  const options = await assistantOptions().catch(() => null);
  if (!options) return { status: "error", code: "desktop_unavailable", message: "The model list could not be read" };
  const cli = options.clis.find((candidate) => candidate.id === launch.cli);
  // Only names a CLI would take as an argument leave this window, each with
  // the words Claude's picker gave it, bounded.
  const rows = (cli ? await assistantModelRows(cli, options) : [])
    .filter((row) => row.id.length <= 128 && SAFE_MODEL.test(row.id))
    .slice(0, 64)
    .map((row) => ({
      id: row.id,
      label: row.label.slice(0, 120),
      ...(row.description ? { description: row.description.slice(0, 240) } : {}),
    }));
  return { scope, tab, launch, rows, models: rows.map((row) => row.id) };
}

const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/u;

/** The phone's model chip opened on a Tabby chat. */
async function tabAssistantModels(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const found = await assistantChat(projectId, tmuxSession);
  if ("status" in found) return found;
  const current = assistantCurrentModel(found.launch);
  return { status: "assistant_models", models: found.models, rows: found.rows, ...(current ? { current } : {}) };
}

/** The phone picked a model for a Tabby chat: the desktop Reader's pick
 * (`switchAssistantModel`), refused while the chat works as its chip is
 * disabled then — the restart would end the turn. */
async function switchTabAssistantModel(projectId: string, tmuxSession: string, model: string): Promise<DesktopResponse> {
  const found = await assistantChat(projectId, tmuxSession);
  if ("status" in found) return found;
  if (!found.models.includes(model)) return { status: "error", code: "model_not_found", message: "That model is not offered any more" };
  if (assistantCurrentModel(found.launch) === model) return { status: "seen" };
  if (agentTabState(`${found.scope.id}:${found.tab.key}`) !== "idle") {
    return { status: "error", code: "tab_busy", message: "The chat is at work or waiting for an answer" };
  }
  if (!(await switchAssistantModel(found.tab.key, model))) {
    return { status: "error", code: "switch_failed", message: "The chat could not be switched" };
  }
  return { status: "seen" };
}

/** The phone typed into this agent tab. It types into a tmux client of its own,
 * so not one byte of it passes through this window — and the classifier only
 * ever calls output "working" or "done" when the session was COMMANDED this
 * session (`noteUserInput`, the guard that stops a restored tab's resume banner
 * from reading as a finished turn). Without this report a tab driven entirely
 * from the phone produced status for nobody: the pills stayed blank on the very
 * surface that asked for the work. Throttled sidecar-side to the leading edge of
 * each burst of typing, so a held key is one report, not forty. `interrupt`: a
 * bare Esc or Ctrl+C, always reported — a question dismissed on the phone ends
 * Claude's turn with no `Stop`, and without it the tab read as working until
 * the next hook, holding every phone prompt behind it. */
function markTabInput(projectId: string, tmuxSession: string, interrupt = false): DesktopResponse {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (tab) {
    noteUserInput(`${scope.id}:${tab.key}`, interrupt);
    notePhoneSawTab(`${scope.id}:${tab.key}`);
    // `tabtivity-send` from this tab now puts files on the phone.
    noteInputFrom(`${scope.id}:${tab.key}`, "phone");
  }
  return { status: "seen" };
}

// ── Composer + → From the desktop ────────────────────────────────────────────
// The phone lists what this desktop would copy into the project inbox and
// names one entry by its opaque id. Both calls need the project to be one the
// phone may reach at all; the backend command does the folder scan, the
// clipboard read and the inbox write, and answers a refusal with a wire code
// the phone maps to a sentence.

/** The deck presenters of one project the phone may see: running talks the
 * window's registry holds (`stores/deckRemote`), for a project whose Mobile
 * switch is on. Wire shape: no project id, no path — an opaque talk id and the
 * deck's leaf name. */
function presentStateFor(projectId: string): DesktopResponse {
  if (!mobileScope(projectId)?.project) return { status: "present_state", talks: [] };
  const talks = liveTalks(projectId).map((row): MobilePresentTalk => ({
    id: row.talk,
    name: row.name,
    // For the sidecar only: it matches the phone's deck token and drops it.
    ...(row.path ? { path: row.path } : {}),
    slide: row.slide,
    total: row.total,
    step: row.step,
    steps: row.steps,
    ...(row.overlay !== undefined && row.overlays !== undefined ? { overlay: row.overlay, overlays: row.overlays } : {}),
    stop: row.stop,
    notes: row.notes,
    black: row.black,
    elapsedMs: Math.round(row.elapsedMs),
    paused: row.paused,
  }));
  return { status: "present_state", talks };
}

/** One clicker press: only for a talk of this project that is still running
 * (an unknown or another project's talk is `not_presenting`, the same words),
 * relayed to that presenter on `DECK_REMOTE_CMD` — it applies `from` itself. */
async function presentStep(projectId: string, talk: string, action: PresentRemoteAction, from?: number | null): Promise<DesktopResponse> {
  const known = mobileScope(projectId)?.project && liveTalks(projectId).some((row) => row.talk === talk);
  if (!known) return { status: "error", code: "not_presenting", message: "No deck is being presented" };
  const command: RemoteCommand = { talk, action, ...(typeof from === "number" ? { from } : {}) };
  await Promise.resolve(emit(DECK_REMOTE_CMD, command)).catch(() => undefined);
  return { status: "seen" };
}

async function desktopImagesFor(projectId: string): Promise<DesktopResponse> {
  if (!mobileScope(projectId)) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  return { status: "desktop_images", images: await invoke<DesktopImage[]>("mobile_desktop_images") };
}

async function attachDesktopImage(projectId: string, imageId: string, chat?: string, member?: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  // A Tabby chat's image lands in the chat's own folder, named by its uid (the
  // sidecar's `drop_box`). Any other scope with no folder on this machine (a
  // VM project without a mirror) has no inbox: an empty path would be written
  // relative to the app's own working directory.
  const chatUid = scope.id === ASSISTANT_SCOPE ? chat : undefined;
  if (!scope.cwd && !chatUid) return { status: "error", code: "project_ineligible", message: "Project folder is unavailable" };
  // A box tab the desktop started in a member's root has its drop box there
  // (the sidecar's `drop_box`): the member is named by its project id and
  // resolved here from the live stores, so a root that is no member of this
  // box is refused rather than written to.
  let projectDir = scope.cwd;
  if (member !== undefined) {
    const place = scope.id.startsWith(BOX_SCOPE_PREFIX)
      ? boxMembersOfScope(scope.id, useBoxesStore.getState().boxes, useProjectsStore.getState().projects).find((entry) => entry.id === member)
      : undefined;
    if (!place) return { status: "error", code: "project_ineligible", message: "Project folder is unavailable" };
    projectDir = place.dir;
  }
  try {
    const attachment = await invoke<InboxAttachment>("mobile_attach_desktop_image", {
      projectDir,
      chatUid,
      imageId,
    });
    return { status: "attached", attachment };
  } catch (error) {
    const code = typeof error === "string" && /^[a-z_]+$/.test(error) ? error : "write_failed";
    return { status: "error", code, message: "The image could not be copied into the project inbox" };
  }
}

/** The Mobile host wrote a slice with no window answering and found this
 * window open after all (headless owner plan, H3: a window wedged past the
 * sidecar's deadline and back): re-read what moved so the stores follow the
 * file. `workspace` re-fetches the scope's shared tab set (`refreshWorkspaceScope`,
 * which also adds a tab created elsewhere); `projects` the registry;
 * `calendar` the board and month; `schedules` and `prompts` every loaded
 * project's rows; `markup` rings the markup views (the host's own tabs'
 * asks and ticks changed). Best-effort — a slice that fails to load is the
 * next poll's problem. */
/** Broadcast `agent-schedules-changed` to every window of this app; where the
 * event cannot be sent, at least re-read this window's rows. */
export async function emitSchedulesChanged(): Promise<void> {
  try {
    await emit("agent-schedules-changed");
  } catch {
    await useAgentSchedulesStore.getState().refreshLoaded();
  }
}

/** A tab the Mobile host spawned asked or ticked (`markup_ask` /
 * `markup_done` in the host's own memory, `docs/headless_mcp_plan.md` phase
 * 1b), or the host wrote a markup object (a phone's write, Submit or Finish):
 * ring the events the markup views already re-read on, as the window's own
 * listeners do for its tabs — `markup-mcp-changed` for the asks and
 * `markups-changed` for the objects (no `projectId`: the host's poke names
 * none, so every project's views re-read). Best-effort. */
export async function emitMarkupChanged(): Promise<void> {
  // Each on its own: one that cannot be sent leaves the other standing. No
  // IPC to ring over: the views re-read on their next trigger.
  await Promise.allSettled([emit(MARKUP_MCP_CHANGED), emit(MARKUPS_CHANGED, {})]);
}

async function refreshSlices(projectId: string | null | undefined, slices: string[]): Promise<DesktopResponse> {
  const jobs: Promise<unknown>[] = [];
  for (const slice of new Set(slices)) {
    if (slice === "workspace" && projectId) jobs.push(refreshWorkspaceScope(projectId));
    else if (slice === "projects") jobs.push(useProjectsStore.getState().load());
    else if (slice === "calendar") jobs.push(useCalendarStore.getState().loaded ? useCalendarStore.getState().reload() : Promise.resolve());
    // The window's own `agent-schedules-changed` event, not just a store
    // re-read: `AgentScheduleHost` also persists the layout and ticks (a new
    // proposal raises its badge), and popout windows refresh too
    // (`docs/headless_mcp_plan.md`, the Mobile host's schedule notices).
    else if (slice === "schedules") jobs.push(emitSchedulesChanged());
    else if (slice === "prompts") jobs.push(useAgentPromptsStore.getState().refreshLoaded());
    else if (slice === "markup") jobs.push(emitMarkupChanged());
  }
  await Promise.all(jobs.map((job) => job.catch(() => undefined)));
  return { status: "seen" };
}

/**
 * The phone's local-model "what's next" for an agent tab, asked here so the
 * phone and this window's composer share one run per turn: the same
 * `agent_next_prompt` arguments the Reader sends (`nextPromptArgs`), so the
 * backend names both by one session and answers a turn once. A warm-up stands
 * aside while a local-model agent tab is in a turn, as the window's own do —
 * and so does `complete`, how the `draft` typed on the phone goes on
 * (`completePromptFor`, the window's own ask), which the window's switch
 * (`prompt_autocomplete`) turns off for the phone too.
 */
async function agentNextPromptFor(projectId: string, tmuxSession: string, phase: string, draft?: string | null): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  if (phase === "complete") {
    if (!draft) return { status: "agent_next_prompt", text: null, outcome: "skipped" };
    if (useSettingsStore.getState().settings?.prompt_autocomplete === false) return { status: "agent_next_prompt", text: null, outcome: "unavailable" };
    const answer = await completePromptFor(scope.id, tab, scope.cwd, hostTabId(tab, scope.project), draft);
    return { status: "agent_next_prompt", text: answer?.text ?? null, outcome: answer?.status ?? "unavailable", model: answer?.model ?? null };
  }
  if (phase !== "warm" && phase !== "final") return { status: "agent_next_prompt", text: null, outcome: "unavailable" };
  if (phase === "warm" && (tab.kind === "local_agent" || localAgentWorking())) {
    return { status: "agent_next_prompt", text: null, outcome: "skipped" };
  }
  const args = nextPromptArgs(scope.id, tab, scope.cwd, hostTabId(tab, scope.project), phase);
  if (!args) return { status: "agent_next_prompt", text: null, outcome: "skipped" };
  const answer = await invoke<{ text: string | null; status: string; model?: string | null }>("agent_next_prompt", args).catch(() => null);
  return { status: "agent_next_prompt", text: answer?.text ?? null, outcome: answer?.status ?? "unavailable", model: answer?.model ?? null };
}


/**
 * The phone's Focus view on an agent tab: the conversation as the agent's own
 * transcript records it, read by the backend (`agent_tab_transcript`,
 * `services::agent_transcript`) for the tab's launch id — the same resolution
 * the Agents view's model tag and last-prompt line use, live id first. A tab
 * with no session id (an agent Tabtivity does not resume) has no transcript to
 * name, and says so rather than answering with somebody else's. `subagent`
 * is the handle on one of its `agent` entries, read instead.
 */
async function agentTranscriptFor(
  projectId: string,
  tmuxSession: string,
  subagent: string | null | undefined,
  version: string | null | undefined,
  limit: number | null | undefined,
): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  // A local-model tab's `cmd` is its launcher; only an OpenCode driver has a
  // transcript to read (`readerAgent`).
  const agent = readerAgent(tab);
  // A CLI off the chat list has no Chat on the phone either, whatever its
  // store holds (`chatAgent`).
  if (!chatAgent(agent)) {
    return { status: "agent_transcript", transcript: { available: false, reason: "unsupported", entries: [], truncated: false } };
  }
  if (!tab.sessionId && !["opencode", "agy", "muse"].includes(agent)) {
    // Two different answers for the phone: a family whose transcript is
    // never read (the backend's `unsupported`, decided by the same list) hands
    // Focus to the terminal; a tab that has no session id *yet* — every tab
    // the phone just created, until the agent's hook records one — keeps
    // Focus on its loading row until the session reads.
    const reason = READER_AGENTS.has(agent) ? "no_session" : "unsupported";
    return { status: "agent_transcript", transcript: { available: false, reason, entries: [], truncated: false } };
  }
  const transcript = await invoke<MobileAgentTranscript>("agent_tab_transcript", {
    agent,
    projectId: scope.id,
    // OpenCode records no session id Tabtivity can follow; its session is the
    // newest one of the folder the tab runs in — for a tab opened fresh rather
    // than restored with `--continue`, the newest one begun since it launched,
    // so a new tab is a new chat and not the folder's last conversation.
    tabDir: tab.cwd || scope.cwd,
    since: tab.launchedAt && !tab.args?.some((arg) => ["--continue", "--resume", "-c", "-r"].includes(arg)) ? tab.launchedAt : null,
    sessionId: tab.sessionId ?? "",
    subagent: subagent ?? null,
    version: version ?? null,
    limit: limit ?? null,
    // A local-model tab's agent runs in the scope's local-model home.
    localModel: readsLocalModel(tab),
    // Its tool calls and written-out reasoning too, as the desktop Chat
    // shows them: one work block per turn, whichever CLI.
    thinking: true,
    // A tab on a remote project's host keeps its conversation there.
    remoteHost: hostTabId(tab, scope.project),
    // ...below its own home there when it runs on the host's model server.
    hostModel: tab.hostModel ? true : null,
  }).catch((): MobileAgentTranscript => ({ available: false, reason: "read_failed", entries: [], truncated: false }));
  return { status: "agent_transcript", transcript };
}

/** The project screen's git dot (`lib/mobileGitDots`). A box or the root
 *  console has no dot of its own. */
async function projectGitDot(projectId: string | undefined): Promise<MobileGitDot | undefined> {
  const project = mobileScope(projectId)?.project;
  return project ? freshGitDot(project) : undefined;
}

async function handleRequest(
  request: DesktopRequest,
  t: ReturnType<typeof useT>,
  alerts: AlertsFeed,
): Promise<DesktopResponse> {
  switch (request.type) {
    case "catalog": return {
      status: "catalog",
      agents: (await agentChoices()).map((entry) => entry.public),
      statuses: agentStatuses(request.project_id),
      schedules: await agentScheduleSummaries(request.project_id),
      prompts: agentPrompts(request.project_id),
      timings: agentTimings(request.project_id),
      closed: closedAgentTabRows(request.project_id),
      git: await projectGitDot(request.project_id),
      diverged: divergedCount(request.project_id),
    };
    case "activity": return { status: "activity", statuses: allAgentStatuses(), prompts: allAgentPrompts() };
    case "git_states": return { status: "git_states", states: gitDotRows(allMobileScopes().flatMap((scope) => scope.project ?? [])) };
    case "activate": return activate(request.project_id, request.tmux_session ?? undefined);
    case "create": return create(request.request, t);
    case "launch_options": return launchOptions(request.project_id);
    case "todo": return { status: "todo", board: await todoSnapshot() };
    case "alerts": return { status: "alerts", alerts: await alertsSnapshot(alerts) };
    case "alert_resolve": return resolveAlertRow(alerts, request.alert_id);
    case "calendar": return { status: "calendar", calendar: await calendarSnapshot(request.month) };
    case "calendar_mutate": return calendarMutate(request.month, request.action);
    case "todo_mutate": return todoMutate(request.action);
    case "mail_overview": return mailReadAllowed() ? mailOverview() : MAIL_READ_DISABLED;
    case "mail_folder": return mailReadAllowed() ? mailFolderPage(request.folder_id, request.offset, true) : MAIL_READ_DISABLED;
    case "mail_message": return mailReadAllowed() ? mailMessage(request.folder_id, request.message_id, request.offset) : MAIL_READ_DISABLED;
    case "mail_mark": return mailReadAllowed() ? mailMark(request.folder_id, request.message_id, request.offset, request.action) : MAIL_READ_DISABLED;
    case "mail_reply": return mailReadAllowed() ? mailReply(request.folder_id, request.message_id, request.offset, request.body, t) : MAIL_READ_DISABLED;
    case "mail_complete": return mailCompleteFor(request.folder_id, request.message_id, request.offset, request.draft ?? "", request.warm === true);
    case "rename_tab": return renameAgentTab(request.project_id, request.tmux_session, request.label);
    case "close_tab": return closeMobileTab(request.project_id, request.tmux_session);
    case "reopen_tab": return reopenMobileTab(request.project_id, request.closed_id ?? undefined);
    case "archive_tab": return archiveMobileTab(request.project_id, request.tmux_session);
    case "restore_archived_tab": return restoreMobileArchivedTab(request.project_id, request.archive_id);
    case "color_tab": return colorMobileTab(request.project_id, request.tmux_session, request.color);
    case "reorder_tab": return reorderMobileTab(request.project_id, request.tmux_session, request.anchor_tmux_session, request.place);
    case "schedules": return schedulesFor(request.project_id, request.tmux_session);
    case "schedule_mutate": return mutateSchedule(request.project_id, request.tmux_session, request.action, request.device_id);
    case "prompts": return promptsFor(request.project_id);
    case "prompt_mutate": return mutatePrompt(request.project_id, request.action, request.device_id);
    case "agent_status": return agentStatusFor(request.project_id, request.tmux_session, request.refresh);
    case "agent_transcript": return agentTranscriptFor(request.project_id, request.tmux_session, request.subagent, request.version, request.limit);
    case "agent_next_prompt": return agentNextPromptFor(request.project_id, request.tmux_session, request.phase, request.draft);
    case "tab_seen": return markTabSeen(request.project_id, request.tmux_session);
    case "tab_input": return markTabInput(request.project_id, request.tmux_session, request.interrupt === true);
    case "tab_prompt": return recordTabPrompt(request.project_id, request.tmux_session, request.message, request.device_id);
    case "hold_prompt": return holdTabPrompt(request.project_id, request.tmux_session, request.message, request.device_id);
    case "edit_held_prompt": return editHeldTabPrompt(request.project_id, request.tmux_session, request.held_id, request.message, request.device_id);
    case "undo_clear": return undoTabClear(request.project_id, request.tmux_session);
    case "tab_worktrees": return tabWorktrees(request.project_id, request.tmux_session);
    case "tab_chats": return tabChats(request.project_id, request.tmux_session, request.offset ?? 0);
    case "resume_chat": return resumeTabChat(request.project_id, request.tmux_session, request.chat ?? undefined, request.query ?? undefined);
    case "move_worktree": return moveTabWorktree(request.project_id, request.tmux_session, request.worktree, t);
    case "move_location": return moveTabLocation(request.project_id, request.tmux_session, request.location);
    case "assistant_models": return tabAssistantModels(request.project_id, request.tmux_session);
    case "switch_assistant_model": return switchTabAssistantModel(request.project_id, request.tmux_session, request.model);
    case "desktop_images": return desktopImagesFor(request.project_id);
    case "attach_desktop_image": return attachDesktopImage(request.project_id, request.image_id, request.chat, request.member);
    case "markup_questions": return markupQuestionsFor(request.project_id, request.tmux_session, request.path ?? undefined);
    case "markup_answer": return answerMarkupFromPhone(request.project_id, request.tmux_session, request.ask_id, request.answers, request.device_id);
    case "markup_dismiss": return dismissMarkupFromPhone(request.project_id, request.tmux_session, request.ask_id);
    // The phone's clicker (`docs/phone_deck_plan.md`, Step 3).
    case "present_state": return presentStateFor(request.project_id);
    case "present_step": return presentStep(request.project_id, request.talk, request.action, request.from);
    case "refresh": return refreshSlices(request.project_id, request.slices);
    // Both check the host-wide switch first (`lib/mobileLocalModels`).
    case "local_models": return localModelsList();
    case "local_model_mutate": return localModelMutate(request.action);
    case "vpn": return vpnFor();
    case "vpn_mutate": return vpnMutate(request, t);
    // The phone's Diverged list. The sidecar has checked its switches and
    // sealed the preview token; the preview and the resolve repeat
    // `project_sync`, refuse a delete on an HPC host, and a resolve
    // moves nothing unless the preview's fingerprint still holds
    // (`lib/mobileDiverged`).
    case "sync_diverged": return divergedList(request.project_id);
    case "sync_preview": return divergedPreview(request.project_id, request.op, request.paths);
    case "sync_resolve": return divergedResolve(request.project_id, request.op, request.paths, request.expect);
    case "sync_diff": return divergedDiff(request.project_id, request.path);
    // The side panel's CLIs view's reading; the sidecar cuts it for the phone
    // (no account, no path-naming panel line).
    case "cli_overview": return {
      status: "cli_overview",
      clis: await invoke<CliOverviewRow[]>("agent_overview", { refresh: !!request.refresh }),
    };
    // A sidecar newer than this window can ask for a kind it does not know.
    // Answered at once and by name: `undefined` failed to deserialize in
    // `mobile_desktop_respond`, and the phone sat out the whole desktop
    // timeout before reading "desktop unavailable". Typed `never`, so a kind
    // added to `DesktopRequest` without a case here still fails the build.
    default: return unknownRequest(request);
  }
}

function unknownRequest(_request: never): DesktopResponse {
  return { status: "error", code: "unknown_request", message: "This desktop does not know that request" };
}

/** Desktop mutations run one at a time — but per domain, not on one chain.
 * The sidecar starts each request's deadline as it emits it, so a slow mail
 * reply (60 s budget) ahead of a tab create on one shared chain made the phone
 * read "desktop unavailable" for the create and then watch the tab appear
 * anyway. Tabs, the board and calendar, mail, schedules/prompts and local
 * models each keep their own order; nothing in one waits on another. */
const mutationQueues = new Map<string, Promise<unknown>>();

/** Which queue a request waits in, or `null` for a read. The sidecar's
 * `DesktopRequest::is_mutation` (`protocol.rs`) is the same list — it decides
 * which over-large answers are reported as "applied" — and
 * `MobileMutationList.test.ts` holds the two in step (exported for it). */
export function mutationDomain(type: DesktopRequest["type"]): string | null {
  switch (type) {
    case "create": case "activate": case "rename_tab": case "close_tab": case "reopen_tab": case "archive_tab": case "restore_archived_tab": case "color_tab": case "reorder_tab": case "move_worktree": case "resume_chat": case "move_location": case "switch_assistant_model": return "tabs";
    case "todo_mutate": case "alert_resolve": case "calendar_mutate": return "board";
    case "mail_mark": case "mail_reply": return "mail";
    // A markup answer queues its prompt as a phone hold does.
    case "schedule_mutate": case "prompt_mutate": case "hold_prompt": case "edit_held_prompt": case "markup_answer": case "markup_dismiss": return "schedules";
    // A clicker press: taps reach the presenter in the order they were made.
    case "present_step": return "present";
    // Phone loads, unloads and starts run one at a time, in arrival order.
    case "local_model_mutate": return "local_models";
    case "vpn_mutate": return "vpn";
    // Long transfers wait on each other, not on anything else.
    case "sync_resolve": return "sync";
    default: return null;
  }
}

/** Queue `run` behind the last mutation of its domain (exported for tests). */
export function enqueueMutation(domain: string, run: () => Promise<void>): Promise<void> {
  const next = (mutationQueues.get(domain) ?? Promise.resolve()).then(run, run);
  mutationQueues.set(domain, next);
  return next;
}

export function MobileBridgeHost() {
  const t = useT();
  // The phone's Alerts screen is its own surface, so it is read *past* the file
  // viewer's 🔔 key: `files_alerts` is that group's visibility, and closing the
  // strip beside the tree on the laptop must not blank the phone — a control on
  // one surface silently switching off another one that has no way back. What
  // says which alerts exist (the source switches, the lookahead, the mutes) is
  // still shared, so the two surfaces never disagree about the rows themselves.
  // Gated on the Mobile host actually being on: with no phone in the picture the
  // feed stays exactly as opt-in as before, arming no timer and reading no store.
  const mobileHostOn = useSettingsStore((s) => s.settings?.[MOBILE_HOST_KEY]?.enabled ?? false);
  const alerts = useAlertsFeed({ ignoreVisibility: mobileHostOn });
  // The presenters' state for the phone's clicker, kept only while the host is on.
  useEffect(() => (mobileHostOn ? watchDeckRemote() : undefined), [mobileHostOn]);
  const alertsRef = useRef(alerts);
  const tRef = useRef(t);
  alertsRef.current = alerts;
  tRef.current = t;
  // Agent-turn push notices: a tab that starts waiting on an answer, or
  // finishes a turn, is reported to the sidecar, which decides which phones
  // hear of it. Only while the host is on — with no phone there is no one to
  // tell, and no reason to watch.
  useEffect(() => {
    if (!mobileHostOn) return;
    let last = agentTurnSnapshot();
    let timer: number | undefined;
    const compare = () => {
      timer = undefined;
      const next = agentTurnSnapshot();
      for (const edge of agentTurnEdges(last, next)) void reportAgentTurn(edge).catch(() => undefined);
      last = next;
    };
    const unsubscribe = useActivityStore.subscribe(() => {
      timer ??= window.setTimeout(compare, AGENT_TURN_SETTLE_MS);
    });
    return () => {
      unsubscribe();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [mobileHostOn]);
  useEffect(() => {
    let disposed = false;
    refreshRootFacts();
    const unlisten = subscribeTauri(() => listen<DesktopRequest>(MOBILE_DESKTOP_EVENT, (event) => {
      const request = event.payload;
      const run = async () => {
        let response: DesktopResponse;
        try {
          response = await handleRequest(request, tRef.current, alertsRef.current);
        } catch (error) {
          response = { status: "error", code: "desktop_error", message: String(error) };
        }
        if (!disposed) {
          await invoke("mobile_desktop_respond", {
            requestId: request.request_id,
            response,
          }).catch(() => {});
        }
      };
      const domain = mutationDomain(request.type);
      if (domain) void enqueueMutation(domain, run);
      else void run();
    }));
    return () => {
      disposed = true;
      unlisten();
    };
  }, []);
  return null;
}
