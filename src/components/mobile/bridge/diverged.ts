/** The phone's Diverged list (`lib/mobileDiverged`) behind the reach gate: a
 * project's files and the acts on them, only while its Mobile switch is on. */
import { divergedCount, divergedDiff, divergedList, divergedPreview, divergedResolve, type MobilePreviewOp, type MobileSyncOp } from "../../../lib/mobileDiverged";
import type { DesktopResponse } from "./protocol";
import { mobileScope } from "./scope";

const INELIGIBLE: DesktopResponse = { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };

/** The project screen's count; a box or the root console has no mirror. */
export function divergedCountFor(projectId: string | undefined): number | undefined {
  return divergedCount(mobileScope(projectId)?.project?.id);
}

export async function divergedListFor(projectId: string): Promise<DesktopResponse> {
  const project = mobileScope(projectId)?.project;
  return project ? divergedList(project.id) : INELIGIBLE;
}

export async function divergedPreviewFor(projectId: string, op: MobilePreviewOp, paths: string[]): Promise<DesktopResponse> {
  const project = mobileScope(projectId)?.project;
  return project ? divergedPreview(project.id, op, paths) : INELIGIBLE;
}

export async function divergedResolveFor(projectId: string, op: MobileSyncOp, paths: string[], expect?: string | null): Promise<DesktopResponse> {
  const project = mobileScope(projectId)?.project;
  const closed = () => (mobileScope(projectId)?.project ? undefined : INELIGIBLE);
  return project ? divergedResolve(project.id, op, paths, expect, closed) : INELIGIBLE;
}

export async function divergedDiffFor(projectId: string, path: string): Promise<DesktopResponse> {
  const project = mobileScope(projectId)?.project;
  return project ? divergedDiff(project.id, path) : INELIGIBLE;
}
