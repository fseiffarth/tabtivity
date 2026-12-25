import { GIT_STATE_COLOR } from "../../lib/theme/gitColors";
import type { TranslationKey } from "../../lib/i18n";
import type { FilesPanelView } from "../../types";
import type { SidePanelCounts } from "../../stores/sidePanelCounts";

/**
 * The one badge rule of the side panel's two view switchers (the edge rail and
 * the Files-tab strip), `docs/side_panel_redesign_plan.md`:
 *
 *  - a number for things to act on: diverged files, live sessions, queued jobs;
 *  - a dot for state: Git's next step, Agents while a tab needs a decision;
 *  - nothing for Archive (and for every other view);
 *  - a number not known yet is omitted, never drawn as 0.
 *
 * A dot never stands for its state by colour alone: `badgeWord` is the word
 * the switcher puts in the button's title and label.
 */
export type SidePanelBadge =
  | { kind: "count"; value: number; wordKey: TranslationKey }
  | { kind: "dot"; color: string; wordKey: TranslationKey };

export interface SidePanelBadgeInput {
  counts: SidePanelCounts;
  /** The colour of the project's next git step, if it has one. */
  gitFlag?: string | null;
  /** True while one of the scope's agent tabs waits on a decision. */
  agentsDecision?: boolean;
  /** Agents waiting on the user, everywhere (`lib/cockpit/needYou`). */
  inboxWaiting?: number;
}

const GIT_FLAG_WORD: Record<string, TranslationKey> = {
  [GIT_STATE_COLOR.modified]: "sidePanel.badgeGitDirty",
  [GIT_STATE_COLOR.staged]: "sidePanel.badgeGitStaged",
  [GIT_STATE_COLOR.unpushed]: "sidePanel.badgeGitUnpushed",
};

export function sidePanelBadgeOf(view: FilesPanelView, input: SidePanelBadgeInput): SidePanelBadge | null {
  switch (view) {
    case "inbox":
      return input.inboxWaiting
        ? { kind: "count", value: input.inboxWaiting, wordKey: "sidePanel.badgeInbox" }
        : null;
    case "orange":
      return input.counts.diverged
        ? { kind: "count", value: input.counts.diverged, wordKey: "sidePanel.badgeDiverged" }
        : null;
    case "sessions":
      return input.counts.sessions
        ? { kind: "count", value: input.counts.sessions, wordKey: "sidePanel.badgeSessions" }
        : null;
    case "jobs":
      return input.counts.jobs
        ? { kind: "count", value: input.counts.jobs, wordKey: "sidePanel.badgeJobs" }
        : null;
    case "git":
      return input.gitFlag
        ? { kind: "dot", color: input.gitFlag, wordKey: GIT_FLAG_WORD[input.gitFlag] ?? "sidePanel.badgeGitDirty" }
        : null;
    case "agents":
      return input.agentsDecision
        ? { kind: "dot", color: "var(--warning)", wordKey: "sidePanel.badgeAgentsDecision" }
        : null;
    default:
      return null;
  }
}

/** A switcher button's title with the badge's word after the view's name. */
export function withBadgeWord(
  title: string,
  badge: SidePanelBadge | null,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  if (!badge) return title;
  const word = t(badge.wordKey, badge.kind === "count" ? { count: badge.value } : undefined);
  return `${title} (${word})`;
}

/** The badge itself: a chip at the button's top right, or a dot at its foot. */
export function SidePanelViewBadge({ badge }: { badge: SidePanelBadge | null }) {
  if (!badge) return null;
  if (badge.kind === "count") {
    return (
      <span className="sp-view-badge" aria-hidden="true">
        {badge.value > 99 ? "99+" : badge.value}
      </span>
    );
  }
  return (
    <span
      className="side-panel-rail-flag sp-view-badge-dot"
      style={{ backgroundColor: badge.color }}
      aria-hidden="true"
    />
  );
}
