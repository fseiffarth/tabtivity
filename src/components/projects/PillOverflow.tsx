import { forwardRef, useMemo, useState } from "react";
import type { ProjectEntry } from "../../types";
import { useT } from "../../lib/i18n";
import { orderFolded, type FoldUrgency } from "../../lib/projects/pillFold";
import { useActivityStore, type StatusTab } from "../../stores/activity";
import { useGitDirtyStore } from "../../stores/gitDirty";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { UntestedTag } from "../common/UntestedTag";
import { ScopeSetStatusBars } from "./PillStatusBars";
import { PillFolderIcon } from "./PillFolderIcon";

function urgencyOf(tabs: readonly StatusTab[] | undefined): FoldUrgency {
  if (!tabs || tabs.length === 0) return "idle";
  if (tabs.some((tab) => tab.state === "needs-decision")) return "waiting";
  if (tabs.some((tab) => tab.state === "working")) return "working";
  return "idle";
}

/** One row of the "+N" menu: its own scope list, memoised, for the strip. */
function OverflowRow({
  project,
  waiting,
  onOpen,
}: {
  project: ProjectEntry;
  waiting: boolean;
  onOpen: () => void;
}) {
  const t = useT();
  const git = useGitDirtyStore((s) => s.byId[project.id]);
  const scopes = useMemo(() => [project.id], [project.id]);
  return (
    <button type="button" className="pill-overflow-row" onClick={onOpen}>
      <PillFolderIcon git={git} />
      <span className="pill-overflow-name">{project.name}</span>
      <ScopeSetStatusBars scopes={scopes} interactive={false} className="inline" />
      {waiting && <span className="pill-overflow-waiting">{t("pillOverflow.waiting")}</span>}
    </button>
  );
}

/**
 * The strip's "+N" pill: the projects that did not fit (`foldPills`), counted,
 * with a dot when an agent waits in one of them, and listed on a click —
 * waiting ones first, then working ones, then the rest in strip order. It
 * replaced the strip's scroll chevrons: a folded project is one click away and
 * never cut in half at the edge.
 */
export const PillOverflow = forwardRef<HTMLButtonElement, {
  projects: readonly ProjectEntry[];
  onOpen: (projectId: string) => void;
}>(function PillOverflow({ projects, onOpen }, ref) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const statusTabsByScope = useActivityStore((s) => s.statusTabsByScope);
  const rows = useMemo(
    () => orderFolded(projects.map((project) => ({ project, urgency: urgencyOf(statusTabsByScope[project.id]) }))),
    [projects, statusTabsByScope],
  );
  const waiting = rows.some((row) => row.urgency === "waiting");
  if (projects.length === 0) return null;
  const label = t(waiting ? "pillOverflow.labelWaiting" : "pillOverflow.label", { count: projects.length });
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`pill-overflow-btn${waiting ? " has-waiting" : ""}`}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        // The strip starts a window drag on a bare press; this is a control.
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (menu) {
            setMenu(null);
            return;
          }
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left, y: r.bottom + 4 });
        }}
      >
        {t("pillOverflow.count", { count: projects.length })}
        {waiting && <span className="pill-overflow-badge" aria-hidden />}
      </button>
      {menu && (
        <ContextMenuPortal
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          className="context-menu pill-overflow-menu"
          keepBelow
        >
          <div className="context-menu-group">
            <div className="context-menu-group-label">
              {t("pillOverflow.heading")} <UntestedTag id="topBar.overflow" />
            </div>
            <div className="menu-scroll-region">
              {rows.map(({ project, urgency }) => (
                <OverflowRow
                  key={project.id}
                  project={project}
                  waiting={urgency === "waiting"}
                  onOpen={() => {
                    setMenu(null);
                    onOpen(project.id);
                  }}
                />
              ))}
            </div>
          </div>
        </ContextMenuPortal>
      )}
    </>
  );
});
