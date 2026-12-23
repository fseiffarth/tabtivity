/** The phone's scheduled messages, the project's prompt collection, prompts it
 * sent or holds for a busy agent, and Undo after a Clear. */
import { invoke } from "@tauri-apps/api/core";
import { ASSISTANT_SCOPE } from "../../../lib/assistant";
import { persistScopeLayout, useAgentSchedulesStore } from "../../../stores/agents/agentSchedules";
import { holdPhonePrompt } from "../../../lib/agents/phoneHolds";
import { noteInputFrom } from "../../../lib/agents/inputFrom";
import { queuePromptForTab, sendCollectedPrompt, useAgentPromptsStore } from "../../../stores/agents/agentPrompts";
import { isSessionCommand } from "../../../lib/agents/prompt/chart";
import { undoAgentClear } from "../../../stores/agents/agentClearUndo";
import { desktopTimeZone, nextScheduleOccurrence, type ScheduledAgentPrompt } from "../../../lib/agents/agentSchedule";
import type { ScheduleMutation, PromptMutation, DesktopResponse } from "./protocol";
import { type MobileScope, mobileScope, scheduleTargetTab } from "./scope";

/** The scope behind the phone's schedules and collected prompts. Never the
 * assistant, open to the phone or not: a chat is typed into, never scheduled,
 * and its words stay in the CLI's transcript (the sidecar's `no_schedules_here`).
 * A prompt held while a chat works is the composer's, not one of these. */
function promptScope(projectId: string): MobileScope | undefined {
  const scope = mobileScope(projectId);
  return scope?.id === ASSISTANT_SCOPE ? undefined : scope;
}

export async function schedulesFor(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const scope = promptScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const target = scheduleTargetTab(scope.id, tmuxSession)?.scheduleTargetId;
  if (!target) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  const schedules = await invoke<ScheduledAgentPrompt[]>("agent_schedules_list", {
    projectId: scope.id,
    scheduleTargetId: target,
  });
  const now = new Date();
  const next_runs = Object.fromEntries(schedules.flatMap((schedule) => {
    const next = nextScheduleOccurrence(schedule, now);
    return next ? [[schedule.id, next.key]] : [];
  }));
  return { status: "schedules", schedules, time_zone: desktopTimeZone(), next_runs };
}

export async function mutateSchedule(
  projectId: string,
  tmuxSession: string,
  action: ScheduleMutation,
  phoneDevice?: string,
): Promise<DesktopResponse> {
  const scope = promptScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const target = scheduleTargetTab(scope.id, tmuxSession)?.scheduleTargetId;
  if (!target) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  if (action.type === "delete") {
    await invoke("agent_schedule_delete", {
      projectId: scope.id,
      scheduleTargetId: target,
      scheduleId: action.schedule_id,
    });
  } else {
    // The phone edits only these three fields and never shows prefix commands.
    // Keep commands the desktop composer attached to an existing rule; the
    // desktop editor may still deliberately clear them by writing [].
    const existing = action.type === "update"
      ? (await invoke<ScheduledAgentPrompt[]>("agent_schedules_list", {
        projectId: scope.id,
        scheduleTargetId: target,
      })).find((schedule) => schedule.id === action.schedule_id)
      : undefined;
    if (action.type === "update" && !existing) {
      return { status: "error", code: "schedule_not_found", message: "Schedule is unavailable" };
    }
    await invoke("agent_schedule_upsert", {
      projectId: scope.id,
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
    void persistScopeLayout(scope.id);
  }
  return schedulesFor(scope.id, tmuxSession);
}

// ── Project prompt collection ────────────────────────────────────────────────
// The phone edits the same `agent_prompts.json` rows the Agents view shows;
// ids and timestamps are minted here. `send` is the desktop's send-now — a
// one-time schedule at *this* machine's current minute — so the phone never
// reasons about the desktop clock and delivery keeps the scheduler's idle gate.

export async function promptsFor(projectId: string): Promise<DesktopResponse> {
  const scope = promptScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const prompts = await useAgentPromptsStore.getState().load(scope.id);
  return { status: "prompts", prompts };
}

export async function mutatePrompt(projectId: string, action: PromptMutation, phoneDevice?: string): Promise<DesktopResponse> {
  const scope = promptScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const store = useAgentPromptsStore.getState();
  if (action.type === "delete") {
    await store.remove(scope.id, action.prompt_id);
  } else if (action.type === "send") {
    const prompt = (await store.load(scope.id)).find((item) => item.id === action.prompt_id);
    if (!prompt) return { status: "error", code: "prompt_not_found", message: "Prompt no longer exists" };
    const tab = scheduleTargetTab(scope.id, action.tmux_session);
    if (!tab?.scheduleTargetId) {
      return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
    }
    // The phone's send retires the prompt to the history exactly as the
    // desktop's does — one collected prompt, one send, one record of where it
    // went, whichever surface aimed it.
    await sendCollectedPrompt(
      scope.id,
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
    void persistScopeLayout(scope.id);
  } else {
    await store.upsert(scope.id, {
      id: action.type === "create" ? crypto.randomUUID() : action.prompt_id,
      message: action.prompt.message,
      // The phone writing it takes the prompt over (#2348): a later send from
      // either surface names it on the rule.
      phoneDevice,
    });
  }
  return promptsFor(scope.id);
}

/** The phone's composer sent `message` to this agent tab: recorded in the
 * prompt history as delivered, the way the desktop composer records its own
 * sends — the words never pass through this window, so this is the only way
 * they reach the history. A session command (`/clear`, `/model`) is the CLI's,
 * not a prompt, and is not recorded. A Claude or Codex prompt recorded here is
 * not recorded again when its transcript is adopted (same words, near in time:
 * `lib/agents/prompt/adopt`). */
export async function recordTabPrompt(projectId: string, tmuxSession: string, message: string, phoneDevice?: string): Promise<DesktopResponse> {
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
export async function holdTabPrompt(projectId: string, tmuxSession: string, message: string, phoneDevice?: string): Promise<DesktopResponse> {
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

/** New words for a prompt `holdTabPrompt` holds, kept only while the rule is
 * still waiting: `expectExistingOn` makes the backend refuse a rule already
 * delivered (`schedule_gone`) or being typed (`schedule_busy`) instead of
 * creating it afresh, which would send the prompt a second time. */
export async function editHeldTabPrompt(projectId: string, tmuxSession: string, heldId: string, message: string, phoneDevice?: string): Promise<DesktopResponse> {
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
export async function undoTabClear(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  const result = await undoAgentClear(scope.id, tab, () => !mobileScope(scope.id));
  switch (result) {
    case "undone": return { status: "seen" };
    case "closed": return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
    case "nothing_to_undo": return { status: "error", code: "nothing_to_undo", message: "There is no cleared conversation to bring back" };
    case "remote_tab": return { status: "error", code: "remote_tab", message: "The tab runs on a remote host" };
    default: return { status: "error", code: "tab_not_ready", message: "The tab is not ready for input on the desktop" };
  }
}
