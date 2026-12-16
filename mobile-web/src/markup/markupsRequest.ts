/**
 * A door that opens a project's markup list from outside the project screen
 * (Home's ✎ badge and its Needs you row, `docs/markup_objects_plan.md` §6.2
 * door 5): it asks here, then opens the project; the Project screen takes the
 * ask as it mounts (`takeMarkupsRequest`) and opens `MarkupsSheet`. One ask
 * at a time, for this page's life only.
 */
let asked: string | null = null;

/** Ask that project `projectId`'s screen open its markup list as it opens. */
export function requestMarkupsSheet(projectId: string): void {
  asked = projectId;
}

/** Whether the list of `projectId` was asked for; the ask is used up. */
export function takeMarkupsRequest(projectId: string): boolean {
  if (asked !== projectId) return false;
  asked = null;
  return true;
}
