import type { FilesPanelView } from "../../types";
import type { TranslationKey } from "../../lib/i18n";
import {
  RailAgentsIcon,
  RailAppsIcon,
  RailArchiveIcon,
  RailClisIcon,
  RailDivergedIcon,
  RailFilesIcon,
  RailGitIcon,
  RailInboxIcon,
  RailJobsIcon,
  RailRemarksIcon,
  RailSessionsIcon,
  RailTodoIcon,
} from "../common/EdgeRailIcons";

/**
 * Every side panel view, in the one order both of its doors show them: the
 * panel's view row (`ProjectFilesView`) and the edge rail (`AppShell`). Each
 * gets the same glyph and label in both, so the rail and the row can never
 * read differently.
 */
/** The three groups the rail and the Files-tab strip draw a hairline gap
 *  between: what is the project's, what is running, what is app-wide. */
export type SidePanelViewGroup = "project" | "running" | "app";

export interface SidePanelViewDef {
  view: FilesPanelView;
  labelKey: TranslationKey;
  group: SidePanelViewGroup;
  Icon: (props: { className?: string }) => JSX.Element;
}

export const SIDE_PANEL_VIEWS: ReadonlyArray<SidePanelViewDef> = [
  // App-wide, Lantern only, first in the rail; it takes no number key.
  { view: "inbox", labelKey: "projectFilesView.tabInbox", group: "app", Icon: RailInboxIcon },
  { view: "files", labelKey: "projectFilesView.tabFiles", group: "project", Icon: RailFilesIcon },
  { view: "git", labelKey: "projectFilesView.tabGit", group: "project", Icon: RailGitIcon },
  { view: "remarks", labelKey: "projectFilesView.tabRemarks", group: "project", Icon: RailRemarksIcon },
  { view: "todo", labelKey: "projectFilesView.tabTodo", group: "project", Icon: RailTodoIcon },
  { view: "orange", labelKey: "projectFilesView.tabDiverged", group: "project", Icon: RailDivergedIcon },
  { view: "agents", labelKey: "projectFilesView.tabAgents", group: "running", Icon: RailAgentsIcon },
  { view: "windows", labelKey: "projectFilesView.tabApps", group: "running", Icon: RailAppsIcon },
  { view: "sessions", labelKey: "projectFilesView.tabSessions", group: "running", Icon: RailSessionsIcon },
  { view: "jobs", labelKey: "projectFilesView.tabJobs", group: "running", Icon: RailJobsIcon },
  { view: "clis", labelKey: "cliOverview.tab", group: "app", Icon: RailClisIcon },
  { view: "archive", labelKey: "tabArchive.tab", group: "app", Icon: RailArchiveIcon },
];

/** What decides which of the views a scope offers. */
export interface SidePanelViewGates {
  /** A box scope: no single project, so no project-bound views. */
  inBox: boolean;
  projectId: string | null | undefined;
  remote: boolean;
  /** The remote project keeps a local mirror — false for a host-pinned one
   *  (`isHostPinned`), which has nothing to diverge from the host. */
  mirror: boolean;
  slurm: boolean;
  remarks: boolean;
  todo: boolean;
  /** The app-wide Inbox: Lantern's docked side panel only. */
  inbox?: boolean;
}

export function sidePanelViewAvailable(view: FilesPanelView, g: SidePanelViewGates): boolean {
  const project = !g.inBox && !!g.projectId;
  switch (view) {
    case "inbox":
      return !!g.inbox;
    case "orange":
      return project && g.remote && g.mirror;
    case "sessions":
      return project && g.remote;
    case "jobs":
      return project && g.slurm;
    case "remarks":
      return project && g.remarks;
    case "todo":
      return !g.inBox && g.todo;
    default:
      return true;
  }
}

export function availableSidePanelViews(g: SidePanelViewGates): SidePanelViewDef[] {
  return SIDE_PANEL_VIEWS.filter((d) => sidePanelViewAvailable(d.view, g));
}
