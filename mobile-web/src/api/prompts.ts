import { api, reloadIfApplied } from "./core";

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
