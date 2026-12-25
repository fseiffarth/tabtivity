/** The phone's clicker: the running deck talks and a press relayed to one. */
import { emit } from "@tauri-apps/api/event";
import { liveTalks } from "../../../stores/deckRemote";
import { DECK_REMOTE_CMD, type RemoteCommand } from "../../../lib/viewers/deck/present";
import type { DesktopResponse, PresentRemoteAction, MobilePresentTalk } from "./protocol";
import { mobileScope } from "./scope";

/** The deck presenters of one project the phone may see: running talks the
 * window's registry holds (`stores/deckRemote`), for a project whose Mobile
 * switch is on. Wire shape: no project id, no path — an opaque talk id and the
 * deck's leaf name. */
export function presentStateFor(projectId: string): DesktopResponse {
  const project = mobileScope(projectId)?.project;
  if (!project) return { status: "present_state", talks: [] };
  const talks = liveTalks(project.id).map((row): MobilePresentTalk => ({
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
export async function presentStep(projectId: string, talk: string, action: PresentRemoteAction, from?: number | null): Promise<DesktopResponse> {
  const project = mobileScope(projectId)?.project;
  const known = project && liveTalks(project.id).some((row) => row.talk === talk);
  if (!known) return { status: "error", code: "not_presenting", message: "No deck is being presented" };
  const command: RemoteCommand = { talk, action, ...(typeof from === "number" ? { from } : {}) };
  await Promise.resolve(emit(DECK_REMOTE_CMD, command)).catch(() => undefined);
  return { status: "seen" };
}
