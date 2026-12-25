import { useEffect } from "react";

import { useActivityStore } from "../../stores/activity";
import { useHostSessionsStore } from "../../stores/remote/hostSessions";
import { useSidePanelCountsStore } from "../../stores/sidePanelCounts";
import type { FilesPanelView } from "../../types";

interface Readings {
  scope: string;
  projectId: string | null | undefined;
  remote: boolean;
  active: boolean;
  /** The sync map has been read (`diverged` is a real number). */
  syncMapKnown: boolean;
  diverged: number;
  sessions: number;
  jobs: number;
  jobsKnown: boolean;
}

/**
 * The numbers the view strip badges (Archive has none: its count is its own
 * title row's), handed to the edge rail through `stores/sidePanelCounts`. A
 * reading that has not come back yet is left out (the store keeps the old one),
 * never written as 0. Also Agents' dot: a tab of the scope waits on a decision.
 */
export function useStripCounts({ scope, projectId, remote, active, syncMapKnown, diverged, sessions, jobs, jobsKnown }: Readings) {
  const sessionsReading = useHostSessionsStore((s) => (projectId ? s.byProject[projectId] : undefined));
  const divergedKnown = remote && syncMapKnown;
  const sessionsKnown = remote && active && sessionsReading !== undefined;
  useEffect(() => {
    if (!scope) return;
    useSidePanelCountsStore.getState().setCounts(scope, {
      diverged: divergedKnown ? diverged : undefined,
      sessions: sessionsKnown ? sessions : undefined,
      jobs: jobsKnown ? jobs : undefined,
    });
  }, [scope, divergedKnown, diverged, sessionsKnown, sessions, jobsKnown, jobs]);
  const agentsDecision = useActivityStore((s) => s.attentionByScope[scope] === "decision");
  const viewCount = (view: FilesPanelView) =>
    view === "orange" ? diverged : view === "sessions" ? sessions : view === "jobs" ? jobs : 0;
  return { viewCount, agentsDecision };
}
