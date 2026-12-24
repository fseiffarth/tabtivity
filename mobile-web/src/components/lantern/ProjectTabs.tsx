import type { HTMLAttributes, ReactNode } from "react";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { ChevronRightIcon, PlusIcon } from "../../glyphs";
import type { SheetOption } from "../OptionSheet";
import type { TabAction } from "../TabCard";

/** The project screen's four faces under Lantern (`docs/ui_redesign_plan.md`,
 *  step 2). The screen owns what each shows; these only draw the chrome. */
export type ProjectTab = "agents" | "files" | "git" | "markups";

const lastTab = new Map<string, ProjectTab>();
/** The tab this project's screen showed last, for the way back from a chat. */
export const rememberedProjectTab = (project: string): ProjectTab => lastTab.get(project) ?? "agents";
export const rememberProjectTab = (project: string, tab: ProjectTab): void => { lastTab.set(project, tab); };

export function ProjectTabBar({ tabs, active, onPick }: {
  tabs: readonly { id: ProjectTab; label: string; count?: number }[];
  active: ProjectTab;
  onPick: (tab: ProjectTab) => void;
}) {
  const t = useT();
  return <div className="ln-project-tabs">
    <div role="tablist" aria-label={t("lantern.phone.project.tabs")}>
      {tabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={tab.id === active} onClick={() => onPick(tab.id)}>
        {tab.label}{!!tab.count && <span>{tab.count}</span>}
      </button>)}
    </div>
    {isUntested("lantern.phone.projectTabs") && <span className="untested">{t("mobile.newTab.untested")}</span>}
  </div>;
}

/** A row that opens one of the project's other screens. */
export function ProjectLink({ icon, label, count, onClick }: { icon: ReactNode; label: string; count?: number; onClick: () => void }) {
  return <button type="button" className="project-foot-row" onClick={onClick} aria-haspopup="dialog">
    <span aria-hidden="true" className="project-foot-icon">{icon}</span>
    <span>{label}</span>
    {!!count && <small className="project-menu-count">{count}</small>}
    <ChevronRightIcon className="project-foot-caret" size="1em" />
  </button>;
}

/** The fixed foot: a new agent (a tap starts the default one, a hold opens
 *  every choice, as the round ＋ does in Classic) and a shell. */
export function ProjectFoot({ label, press, onShell, disabled }: {
  label: string;
  /** The ＋'s own handlers, its name and state (`Project`'s `fabPress`). */
  press: HTMLAttributes<HTMLButtonElement>;
  /** Absent where this phone may not start a shell. */
  onShell?: () => void;
  disabled: boolean;
}) {
  const t = useT();
  return <div className="ln-project-foot">
    <button type="button" className="primary ln-project-new" data-steer-act="new" disabled={disabled} {...press}><PlusIcon size="1em" /><span>{label}</span></button>
    {onShell && <button type="button" className="ln-project-shell" disabled={disabled} onClick={onShell}><span aria-hidden="true">›_</span> {t("lantern.phone.project.shell")}</button>}
  </div>;
}

const SHEET_GROUPS: readonly { actions: readonly TabAction[]; heading: "lantern.phone.tabSheet.chat" | "lantern.phone.tabSheet.tab" | "lantern.phone.tabSheet.end" }[] = [
  { actions: ["schedule", "subagents", "files"], heading: "lantern.phone.tabSheet.chat" },
  { actions: ["rename", "color"], heading: "lantern.phone.tabSheet.tab" },
  { actions: ["archive", "close"], heading: "lantern.phone.tabSheet.end" },
];

/** The ⋯ sheet's rows in three named groups: this chat, this tab, end. */
export function groupTabRows(options: readonly SheetOption[], t: (key: (typeof SHEET_GROUPS)[number]["heading"]) => string): SheetOption[] {
  return SHEET_GROUPS.flatMap((group) => group.actions.flatMap((action) => options
    .filter((option) => option.key === action)
    .map((option) => ({ ...option, section: undefined, group: t(group.heading) }))));
}
