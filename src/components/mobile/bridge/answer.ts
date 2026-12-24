/** The questions beside the phone's activity rows, and the answer it sends
 * back: which tab is meant and whether the phone may still act on it. The
 * pane is read and typed into by `lib/mobileAnswer`. */
import { invoke } from "@tauri-apps/api/core";
import { ASSISTANT_SCOPE } from "../../../lib/assistant";
import { aiIsOff } from "../../../lib/aiSwitch";
import { MOBILE_DEVICES_KEY, MOBILE_HOST_KEY } from "../../../lib/brand";
import { answerTabQuestion, tabQuestions, type AnswerRefusal, type AnswerTarget } from "../../../lib/mobileAnswer";
import { chatAgent, readerAgent } from "../../../lib/agents/agentReader";
import { agentTabLabel } from "../../../stores/agents/agentModels";
import { boxScopeId, useBoxesStore } from "../../../stores/boxes";
import { useSettingsStore } from "../../../stores/settings";
import { ROOT_SCOPE } from "../../../stores/tabs";
import { hostTabId } from "../../../stores/tabs/tabLocation";
import type { SessionTranscript } from "../../../../mobile-web/src/api";
import { allAgentStatuses, mobileAgentState } from "./agentFacts";
import { storedTranscript } from "./agentChat";
import type { DesktopResponse } from "./protocol";
import { type MobileScope, allMobileScopes, mobileScope, scheduleTargetTab } from "./scope";

/** Whether the scope's per-phone list names `deviceId`, as the sidecar's
 * catalog reads it: no list is every phone, except for the root console. */
function phoneListed(scope: MobileScope, deviceId: string): boolean {
  const host = useSettingsStore.getState().settings?.[MOBILE_HOST_KEY];
  if (scope.id === ROOT_SCOPE) return host?.root_devices?.includes(deviceId) === true;
  const list: unknown = scope.id === ASSISTANT_SCOPE ? host?.assistant_devices
    : scope.project ? scope.project[MOBILE_DEVICES_KEY]
      : useBoxesStore.getState().boxes.find((box) => boxScopeId(box.id) === scope.id)?.[MOBILE_DEVICES_KEY];
  return list === undefined || (Array.isArray(list) && list.includes(deviceId));
}

/** The asking tab on `tmuxSession` of the scope, for the phone `deviceId` (none
 * for the activity rows, which the sidecar narrows per phone itself). */
function answerTarget({ id: scopeId }: MobileScope, tmuxSession: string, deviceId?: string): AnswerTarget | undefined {
  const scope = mobileScope(scopeId);
  const tab = scope && scheduleTargetTab(scope.id, tmuxSession);
  if (!tab?.tmuxSession) return undefined;
  const ptyId = `${scopeId}:${tab.key}`;
  /** Every switch as it stands now, and the tab still the phone's. */
  const closed = (): AnswerRefusal | null => {
    if (useSettingsStore.getState().settings?.[MOBILE_HOST_KEY]?.enabled !== true) return "project_ineligible";
    if (aiIsOff()) return "ai_off";
    const scope = mobileScope(scopeId);
    if (!scope || (deviceId !== undefined && !phoneListed(scope, deviceId))) return "project_ineligible";
    const now = scheduleTargetTab(scope.id, tmuxSession);
    // A tab moved to a host, or another phone's Tabby chat, is not this one.
    if (now?.key !== tab.key || hostTabId(now, scope.project)) return "tab_not_found";
    if (deviceId !== undefined && scope.id === ASSISTANT_SCOPE && now.assistantDevice !== deviceId) return "tab_not_found";
    return null;
  };
  return {
    ptyId,
    tmuxSession: tab.tmuxSession,
    agentLabel: agentTabLabel(tab),
    asking: () => mobileAgentState(ptyId) === "question",
    transcript: async () => {
      const scope = mobileScope(scopeId);
      return scope && chatAgent(readerAgent(tab)) && tab.sessionId ? storedTranscript<SessionTranscript>(scope, tab, { limit: 20 }) : null;
    },
    closed,
    access: async () => {
      if (deviceId === undefined) return closed();
      // A phone unpaired while its answer was on the way types nothing.
      const paired = await invoke<{ id: string }[]>("mobile_paired_devices").catch(() => null);
      if (!paired?.some((device) => device.id === deviceId)) return "authentication_required";
      return closed();
    },
  };
}

/** What the asking tabs of every scope the phone may reach ask. */
export function activityQuestions() {
  const scopes = allMobileScopes();
  return tabQuestions(allAgentStatuses(), (tmux) => {
    for (const scope of scopes) {
      const target = answerTarget(scope, tmux);
      if (target) return target;
    }
    return undefined;
  });
}

const REFUSALS: Record<AnswerRefusal | "question_changed", string> = {
  project_ineligible: "Project is not enabled for Mobile access",
  tab_not_found: "Agent tab is unavailable",
  ai_off: "AI is switched off",
  authentication_required: "This phone is no longer paired",
  question_changed: "The question changed",
};

export async function answerFromPhone(projectId: string, tmuxSession: string, signature: string, option: number, deviceId: string): Promise<DesktopResponse> {
  const refuse = (code: keyof typeof REFUSALS): DesktopResponse => ({ status: "error", code, message: REFUSALS[code] });
  const scope = mobileScope(projectId);
  if (!scope) return refuse("project_ineligible");
  if (!scheduleTargetTab(scope.id, tmuxSession)) return refuse("tab_not_found");
  const target = answerTarget(scope, tmuxSession, deviceId);
  if (!target) return refuse("tab_not_found");
  const outcome = await answerTabQuestion(target, signature, option);
  return outcome === "answered" ? { status: "answered" } : refuse(outcome);
}
