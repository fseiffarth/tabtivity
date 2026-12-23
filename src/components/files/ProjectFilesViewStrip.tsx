import { Fragment, type ReactNode } from "react";
import type { FilesPanelView } from "../../types";
import { useT } from "../../lib/i18n";
import { SideViewKey } from "./SideViewKey";
import { sidePanelBadgeOf, withBadgeWord, type SidePanelBadgeInput } from "./SidePanelViewBadge";
import type { SidePanelViewDef } from "./sidePanelViews";

/** The view strip: one tab per view this scope has, with its count or flag.
 *  Absent where the activity rail switches the views. */
export function ProjectFilesViewStrip({ viewButtons, viewCount, view, setView, archivedCount, gitPendingColor, agentsDecision, compact, settingsButton }: {
  viewButtons: SidePanelViewDef[];
  viewCount: (v: FilesPanelView) => number;
  view: FilesPanelView;
  setView: (next: FilesPanelView) => void;
  archivedCount: number;
  gitPendingColor: SidePanelBadgeInput["gitFlag"];
  agentsDecision: boolean;
  compact: boolean | undefined;
  settingsButton: ReactNode;
}) {
  const t = useT();
  return (
    <div className="side-panel-toolbars">
    <div className="side-panel-toolbar side-panel-views">
      {viewButtons.map(({ view: v, labelKey, group, Icon }, i) => {
        const count = viewCount(v);
        const badge = sidePanelBadgeOf(v, {
          counts: { diverged: count, sessions: count, jobs: count },
          gitFlag: gitPendingColor,
          agentsDecision,
        });
        const baseTitle =
          v === "orange"
            ? t("projectFilesView.divergedFilesTitle", { count })
            : v === "sessions"
              ? t("projectFilesView.persistentSessionsTitle", { count })
              : v === "archive"
                ? t("tabArchive.viewTitle", { count: archivedCount })
                : v === "jobs"
                  ? t("projectFilesView.slurmJobsTitle", { count })
                  : t(labelKey);
        const title = v === "git" || v === "agents" ? withBadgeWord(baseTitle, badge, t) : baseTitle;
        return (
          <Fragment key={v}>
            {i > 0 && viewButtons[i - 1].group !== group && (
              <span className="sp-strip-gap" role="separator" aria-orientation="vertical" />
            )}
            <button
              className={`toolbar-btn toolbar-btn--sm toolbar-btn--tab${view === v ? " active" : ""}${badge?.kind === "dot" ? " toolbar-btn--flagged" : ""}`}
              aria-pressed={view === v}
              data-view={v}
              data-view-group={group}
              onClick={() => setView(v)}
              title={title}
              aria-label={title}
            >
              <Icon />
              <span className="toolbar-btn-label">{t(labelKey)}</span>
              <SideViewKey n={i} />
              {badge?.kind === "count" && <span className="side-panel-orange-count">{badge.value}</span>}
              {badge?.kind === "dot" && (
                <span
                  className="toolbar-btn-flag"
                  style={{ backgroundColor: badge.color }}
                  aria-hidden="true"
                />
              )}
            </button>
          </Fragment>
        );
      })}
      {/* The compact (docked) viewer has no header row: the project's
          settings ride at the end of the view strip there instead. */}
      {compact && settingsButton}
    </div>
    </div>
  );
}
