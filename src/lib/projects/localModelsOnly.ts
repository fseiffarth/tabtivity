import type { ProjectEntry } from "../../types";
import { IS_HOST_LINUX } from "../platform";

/**
 * Local-models-only projects (`services::agent_privacy` on the backend): the
 * setting sits on the project's trusted record as
 * `agent_privacy: { local_models_only, cut_network }`, and the backend gate is
 * what enforces it. This is the frontend's reading of the same record, for the
 * lock badge and for hiding the cloud rows of the ＋ menu; hiding is a courtesy,
 * the spawn is refused by the backend either way.
 */

/** Same rule as the backend's `privacy_of`: absent or `null` is off, a
 *  malformed record reads as on. */
export function isLocalModelsOnly(project: Pick<ProjectEntry, "agent_privacy"> | null | undefined): boolean {
  const value: unknown = project?.agent_privacy;
  if (value === undefined || value === null) return false;
  if (typeof value !== "object" || Array.isArray(value)) return true;
  const on = (v: unknown) => !(v === undefined || v === null || v === false);
  return on((value as Record<string, unknown>).local_models_only);
}

/** Whether Cut network is recorded on the project (Linux: the backend accepts it
 *  and cuts the sandbox's network; elsewhere it refuses to store it). */
export function isCutNetwork(project: Pick<ProjectEntry, "agent_privacy"> | null | undefined): boolean {
  const value: unknown = project?.agent_privacy;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = (value as Record<string, unknown>).cut_network;
  return !(v === undefined || v === null || v === false);
}

/**
 * The local drivers (`list_local_drivers` ids) that run only with their network cut in a
 * Local models only project (`agent_privacy::CUT_ONLY_DRIVERS`): OpenCode re-reads a
 * project config the agent writes mid-session and merges its provider and model lists
 * over the launch settings, so its only way out must be the local lane, which judges
 * every model. In a project that keeps its network such a tab gets a cut sandbox of its
 * own; where the sandbox cannot cut (only Linux can) the gate refuses it, and the menus
 * hide it. Hiding is a courtesy; the spawn is refused either way.
 */
export const CUT_ONLY_DRIVERS: readonly string[] = ["opencode"];

/**
 * The drivers that were run with the network cut (`agent_privacy::CUT_VERIFIED_DRIVERS`;
 * the table is in `docs/context/local_models_only.md`). With Cut network on the backend
 * refuses every other local driver, Mistral (`vibe`) included, naming it.
 */
export const CUT_VERIFIED_DRIVERS: readonly string[] = ["opencode", "claude", "codex"];

/** `drivers` without the ones a Local models only project refuses; with `cut`, only
 *  the ones verified with the network cut. `canCut`: whether the host's sandbox can cut a
 *  tab's network (`agent_privacy::cut_platform`, Linux), without which the cut-only
 *  drivers are refused. */
export function driversForLockedProject<T extends { id: string }>(
  drivers: readonly T[],
  cut = false,
  canCut = IS_HOST_LINUX,
): T[] {
  return drivers.filter((d) => (cut ? CUT_VERIFIED_DRIVERS.includes(d.id) : canCut || !CUT_ONLY_DRIVERS.includes(d.id)));
}

/** Whether the Mistral (vibe) row is offered: not with Cut network on (not verified there). */
export function vibeOfferedInLockedProject(cut: boolean): boolean {
  return !cut || CUT_VERIFIED_DRIVERS.includes("vibe");
}

/**
 * Whether a ＋ menu lists the cloud agent rows (the agents, their cloud sessions, the API-key and
 * sign-in rows): not in a Local models only project, whose menu offers the local-model rows and
 * the shells alone. The desktop menus (`TabBar`, `NewTabMenu`) and the phone's sheet
 * (`NewTabSheet`) ask this one rule.
 */
export function cloudRowsOffered(locked: boolean): boolean {
  return !locked;
}

/**
 * What a ＋ menu offers of the local model's agents, in one place for the desktop menus
 * (`localModelMenuGroup`) and the phone's sheet (`localChoiceRows`): outside a Local
 * models only project every driver and Mistral; inside one, `driversForLockedProject`
 * and `vibeOfferedInLockedProject`.
 */
export function offeredLocalAgents<T extends { id: string }>(
  drivers: readonly T[],
  locked: boolean,
  cut: boolean,
): { drivers: T[]; vibe: boolean } {
  // Outside a locked project the list is handed back as it came (a menu may not have it yet).
  if (!locked) return { drivers: drivers as T[], vibe: true };
  return { drivers: driversForLockedProject(drivers, cut), vibe: vibeOfferedInLockedProject(cut) };
}

/**
 * Whether a model of a runtime other than Ollama may be opened in a project:
 * not in a Local models only one (U2 of `docs/local_runtimes_plan.md`). The gate
 * there verifies a tab by `identify_local_launch`, which knows only Ollama's
 * lines and Ollama's loopback endpoint, so a runtime line is refused at spawn
 * either way; the "Open with …" fly-out of a runtime row (`RuntimeOpenWith`) is
 * disabled with its reason instead of offering what would be refused. Phase 6
 * of the plan is what changes this.
 */
export function runtimeModelsOffered(locked: boolean): boolean {
  return !locked;
}

/** What `set_project_agent_privacy` answers. */
export interface AgentPrivacyChange {
  local_models_only: boolean;
  cut_network: boolean;
  /** The running agent tabs the backend ended because they were not a verified local launch. */
  closed_tabs: string[];
  /** Agent tmux sessions ended although no window held a PTY on them (a phone-started headless tab, a session that outlived a crash). */
  closed_sessions?: string[];
  /** Running verified local tabs whose sandbox was built under the other Cut network
   *  setting (`<scope>:<tab key>`): they keep it until reopened. Offered, never restarted silently. */
  restart_tabs?: string[];
  /** Agent tmux sessions the switch meant to end but could not confirm gone: the setting
   *  holds for new agents, but these may still read the folder. */
  unconfirmed?: string[];
  /** Why the sweep could not finish or confirm its work; absent or null when it did. */
  sweep_error?: string | null;
}

/** Whether turning the switch on left agents it could not confirm stopped. */
export function sweepIncomplete(change: AgentPrivacyChange): boolean {
  return (change.unconfirmed?.length ?? 0) > 0 || !!change.sweep_error;
}
