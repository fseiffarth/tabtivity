import { createContext, useContext, type ReactNode } from "react";
import type { FilesPanelView } from "../../types";
import { useT } from "../../lib/i18n";
import { SIDE_PANEL_VIEWS } from "./sidePanelViews";

/**
 * True while the viewer is the docked side panel whose views are switched from
 * the edge rail (`ProjectFilesView` `railViewSwitcher`). There the view's own
 * title row is the panel's heading, and steering finds it by
 * `.side-dock-view-title[data-view]` (`lib/shortcuts/steeringSidePanel`); in the
 * Files tab and the docked compact viewer the view strip is the switcher, so the
 * title stays a plain toolbar title and steering keeps walking the strip.
 */
export const SidePanelDockContext = createContext(false);

interface Props {
  view: FilesPanelView;
  /** A count worth acting on (diverged files, live sessions, queued jobs);
   *  0 or undefined shows nothing. */
  count?: number;
  /** A state colour (the Git view's next step), drawn as a dot. */
  flag?: string | null;
  /** Replaces the view's own name (the Files view's breadcrumb root). */
  children?: ReactNode;
}

/**
 * The one title every side panel view starts its single toolbar row with
 * (`docs/side_panel_redesign_plan.md`, "Shared kit"): the view's name from
 * `SIDE_PANEL_VIEWS`, then its count or state dot. Actions follow it in the
 * same `.sp-toolbar`, in `.sp-toolbar-meta` and `.sp-toolbar-end`.
 */
export function SidePanelViewTitle({ view, count, flag, children }: Props) {
  const t = useT();
  const docked = useContext(SidePanelDockContext);
  const def = SIDE_PANEL_VIEWS.find((d) => d.view === view);
  return (
    <h2
      className={`sp-toolbar-title sp-view-title${docked ? " side-dock-view-title" : ""}`}
      data-view={view}
      tabIndex={docked ? -1 : undefined}
    >
      {children ?? (def ? t(def.labelKey) : null)}
      {count !== undefined && count > 0 && <span className="sp-count">{count}</span>}
      {flag && <span className="sp-view-title-flag" style={{ backgroundColor: flag }} aria-hidden="true" />}
    </h2>
  );
}
