/**
 * A door to a project screen's New agent sheet from outside it (the Inbox
 * header and the sideways right edge, `docs/ui_redesign_plan.md` step 4): the
 * picker asks here, then opens the project; the Project screen takes the ask
 * (`useNewAgentRequest`) and opens its own sheet, so there is one launcher.
 * One ask at a time, for this page's life only (`markup/markupsRequest.ts`).
 */
import { useEffect, useRef } from "react";

let asked: string | null = null;
const listeners = new Set<() => void>();

/** Ask that project `projectId`'s screen open its New agent sheet. */
export function requestNewAgent(projectId: string): void {
  asked = projectId;
  for (const listener of [...listeners]) listener();
}

/** Whether the sheet of `projectId` was asked for; the ask is used up. */
export function takeNewAgentRequest(projectId: string): boolean {
  if (asked !== projectId) return false;
  asked = null;
  return true;
}

/** The project screen's side: `open` runs when the sheet of `projectId` was
 * asked for, before the screen mounted or while it stands. */
export function useNewAgentRequest(projectId: string, open: () => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const take = () => { if (takeNewAgentRequest(projectId)) latest.current(); };
    take();
    listeners.add(take);
    return () => { listeners.delete(take); };
  }, [projectId]);
}
