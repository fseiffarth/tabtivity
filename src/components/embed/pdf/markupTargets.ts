/**
 * The agent tabs a desktop Mark up Submit can go to, and which one it goes to
 * when the reader has not picked (`usePdfMarkup`).
 */
import { lastTabReadAt } from "../../../stores/activity";
import type { TabEntry } from "../../../stores/tabs";
import { isPromptTargetTab } from "../../agents/promptTarget";

/** An agent tab of the project a Submit can go to. */
export type MarkupTarget = { scheduleTargetId: string; label: string; ptyId: string };

/** The project's agent tabs that can take a scheduled prompt, in tab order. */
export function agentTargets(projectId: string, tabs: readonly TabEntry[] | undefined): MarkupTarget[] {
  return (tabs ?? []).flatMap((tab) =>
    isPromptTargetTab(tab)
      ? [{ scheduleTargetId: tab.scheduleTargetId!, label: tab.label, ptyId: `${projectId}:${tab.key}` }]
      : [],
  );
}

/** The tab a Submit goes to when the reader has not picked one: the agent tab
 *  the viewer is embedded in (`host`, the Reader's Data view), else the one
 *  last deliberately opened (`lastTabReadAt`), else the first. */
export function defaultTarget(
  targets: readonly MarkupTarget[],
  readAt: (ptyId: string) => number | undefined = lastTabReadAt,
  host: string | null = null,
): MarkupTarget | null {
  const hosting = host ? targets.find((target) => target.ptyId === host) : undefined;
  if (hosting) return hosting;
  let best: MarkupTarget | null = null;
  let bestAt = -1;
  for (const target of targets) {
    const at = readAt(target.ptyId) ?? 0;
    if (best === null || at > bestAt) {
      best = target;
      bestAt = at;
    }
  }
  return best;
}
