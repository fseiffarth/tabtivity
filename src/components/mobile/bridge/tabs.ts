/** The phone's tab verbs: open, rename, close, reopen, archive, restore,
 * colour, reorder, move to another machine, and "seen" / "typed into". */
import { invoke } from "@tauri-apps/api/core";
import { switchTabLocation } from "../../../stores/agents/agentLocationSwitch";
import { ROOT_SCOPE, effectiveTabLocation, isResumableAgentTab, resumeArgsOf, useTabsStore, type TabEntry, type TabLocation } from "../../../stores/tabs";
import { workerRunnable } from "../../../stores/tabs/tabLocation";
import { markMobileTmuxReady, mobileTmuxReadiness } from "../../../lib/terminal/mobileTmuxReady";
import { localSessionsAvailableNow } from "../../../lib/terminal/localSessions";
import { ASSISTANT_SCOPE } from "../../../lib/assistant";
import { startAssistantChat } from "../../../stores/assistantScope";
import { closeTabInScope } from "../../../lib/remote/closeRemoteTab";
import { agentTabState, noteUserInput, useActivityStore } from "../../../stores/activity";
import { persistScopeLayout } from "../../../stores/agents/agentSchedules";
import { wakeAgentTab } from "../../../stores/agents/agentTabStop";
import { notePhoneSawTab } from "../../../lib/agents/agentTabStopMarks";
import { noteInputFrom } from "../../../lib/agents/inputFrom";
import { reopenClosedAgentTab, useClosedAgentTabsStore } from "../../../stores/agents/closedAgentTabs";
import { archiveTabs, canArchiveTab, restoreArchivedTab, type ArchivedTab } from "../../../stores/tabArchive";
import { isTabColor } from "../../../lib/theme/tabColors";
import { isHostPinned, phoneListsTab, phoneReachesTab } from "../../../lib/projectTabHost";
import type { DesktopResponse, ClosedAgentTabRow } from "./protocol";
import { type MobileScope, mobileScope, restoreScope, phoneMayCreate, enterScope, scheduleTargetTab, mobileTargetTab } from "./scope";

export async function activate(projectId: string, tmuxSession?: string): Promise<DesktopResponse> {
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

/** The catalog publishes a tab label truncated to 120 characters, so a longer
 * one would render on the phone as something other than what was stored. The
 * sidecar rejects those already; this is the desktop-side repeat of the same
 * rule, because the bridge is reachable without going through that route. */
const MAX_TAB_LABEL = 120;

export async function renameAgentTab(projectId: string, tmuxSession: string, label: string): Promise<DesktopResponse> {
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
export async function closeMobileTab(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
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
export function closedAgentTabRows(projectId?: string): ClosedAgentTabRow[] {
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
export async function reopenMobileTab(projectId: string, closedId?: string): Promise<DesktopResponse> {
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
export async function archiveMobileTab(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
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
export async function restoreMobileArchivedTab(projectId: string, archiveId: string): Promise<DesktopResponse> {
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
export async function colorMobileTab(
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
export async function reorderMobileTab(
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

/** The phone had this agent tab on its screen. That is the same act the tab bar
 * reports when the tab is switched to, so it goes through the same door: the
 * output counts as read, the `done` lamp retires, and a live decision prompt
 * deliberately survives it — being looked at is not being answered. Silent when
 * the tab is gone; a phone reading a session the desktop no longer lists has
 * nothing to mark. */
export function markTabSeen(projectId: string, tmuxSession: string): DesktopResponse {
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

/** The phone picked a place on the locality chip's sheet: the desktop tab
 * badge's move (`switchTabLocation`), the conversation along where the CLI
 * allows. The sidecar resolved the opaque id to `location` and checked that
 * host's connection; this window checks the word against the project again
 * (a worker that holds no code, a Local row a remote-only project has none
 * of). Refused while the agent works or waits on a question, as the ⎇ move
 * is — the restart would end the turn. */
export async function moveTabLocation(projectId: string, tmuxSession: string, location: string): Promise<DesktopResponse> {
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
export function markTabInput(projectId: string, tmuxSession: string, interrupt = false): DesktopResponse {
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
