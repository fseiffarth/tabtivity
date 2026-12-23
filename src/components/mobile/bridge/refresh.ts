/** The Mobile host's "re-read this" pokes to an open window. */
import { emit } from "@tauri-apps/api/event";
import { useProjectsStore } from "../../../stores/projects";
import { refreshWorkspaceScope } from "../../../stores/tabs";
import { useCalendarStore } from "../../../stores/calendar/calendar";
import { useAgentSchedulesStore } from "../../../stores/agents/agentSchedules";
import { MARKUP_MCP_CHANGED } from "../../../lib/viewers/markupQuestions";
import { MARKUPS_CHANGED } from "../../../lib/viewers/markups";
import { useAgentPromptsStore } from "../../../stores/agents/agentPrompts";
import type { DesktopResponse } from "./protocol";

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

export async function refreshSlices(projectId: string | null | undefined, slices: string[]): Promise<DesktopResponse> {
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
