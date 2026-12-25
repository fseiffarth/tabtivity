/** What the phone's lists say about agent tabs: state, timings, last prompts,
 * scheduled messages, and the turn edges that become push notices. */
import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../../stores/projects";
import { boxScopeId, useBoxesStore } from "../../../stores/boxes";
import { ROOT_SCOPE, type TabEntry } from "../../../stores/tabs";
import { ASSISTANT_SCOPE } from "../../../lib/assistant";
import { useSettingsStore } from "../../../stores/settings";
import { useAgentModelsStore } from "../../../stores/agents/agentModels";
import { useAgentPromptsStore, type SentAgentPrompt } from "../../../stores/agents/agentPrompts";
import type { AgentTurnEdge, MobileAgentState } from "../../../lib/mobileAgentTurns";
import { agentRosterFacts, agentRosterState, isRosterAgentKind, type AgentRosterFacts } from "../../../lib/agents/agentRoster";
import { localOccurrenceKey, scheduleSummary, upcomingSchedules, type ScheduledAgentPrompt } from "../../../lib/agents/agentSchedule";
import { MOBILE_HOST_KEY } from "../../../lib/brand";
import type { AgentTabStatus, AgentTabTiming, AgentTabPrompt, AgentTabSchedules, AgentTabPrompts } from "./protocol";
import { phoneTabs, assistantPhoneOpen, mobileScope, allMobileScopes } from "./scope";

/** The phone receives these already-derived activity facts only. The desktop
 * owns terminal output and prompt classification, while the sidecar maps the
 * tmux names back to opaque phone-visible tab ids. */
export function agentStatuses(projectId?: string): AgentTabStatus[] {
  const scope = mobileScope(projectId);
  return scope ? projectAgentStatuses(scope.id) : [];
}

/** What the phone is told one agent tab is doing: the shared roster's
 * reading (`lib/agents/agentRoster`), so the phone and the desktop cockpit
 * give one tab one answer. */
export function mobileAgentState(ptyId: string): MobileAgentState {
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

export function agentTurnSnapshot(): Map<string, MobileAgentState> {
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
export const AGENT_TURN_SETTLE_MS = 500;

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

export function agentTimings(projectId?: string): AgentTabTiming[] {
  const scope = mobileScope(projectId);
  return scope ? projectAgentTimings(scope.id) : [];
}

/** The same facts for *every* scope the phone may reach — projects and boxes
 * alike — for its flat activity list. */
export function allAgentStatuses(): AgentTabStatus[] {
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

export function agentPrompts(projectId?: string): AgentTabPrompts[] {
  const scope = mobileScope(projectId);
  return scope ? projectAgentPrompts(scope.id) : [];
}

export function allAgentPrompts(): AgentTabPrompts[] {
  return allMobileScopes().flatMap((scope) => projectAgentPrompts(scope.id));
}

/** How many upcoming scheduled prompts a phone tab card lists. */
const MAX_UPCOMING_SCHEDULES = 3;

/** Each agent tab's scheduled-prompt summary, computed here against the desktop
 * clock the way the Agents view computes the line under a tab. It rides with the
 * catalog because the phone's project overview shows one line per tab: asking
 * per tab would be a desktop round trip per agent on every 5s poll. */
export async function agentScheduleSummaries(projectId?: string): Promise<AgentTabSchedules[]> {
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
