import { useEffect, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../stores/projects";
import { useActivityStore } from "../../stores/activity";
import { useGitDirtyStore } from "../../stores/gitDirty";
import { saverInterval, useQuiesce } from "../../stores/power";
import { useTabsStore } from "../../stores/tabs";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { useHeaderMenu } from "../../hooks/useHeaderMenu";
import { resolveProjectDirectory, type FilesPanelView } from "../../types";
import { tabDisplayLabel } from "../../lib/agents/autoTabName";
import { jumpToTab } from "../../lib/shortcuts/tabJump";
import { BranchIcon } from "../common/icons/Icon";
import { useT } from "../../lib/i18n";
import { primaryCategoryColor, projectCategories } from "../../lib/theme/categoryColor";
import { UntestedTag } from "../common/UntestedTag";

/** What `git_branches` says about one branch (the fields read here). */
interface BranchRow {
  name: string;
  is_current: boolean;
  is_remote: boolean;
  ahead?: number;
  behind?: number;
}

/** How often the branch is read again while the window is in use. A checkout
 *  in a terminal changes nothing the app is told about. */
const BRANCH_POLL_MS = 30_000;

/** The checked-out branch of a LOCAL project, or null (no repo, a detached
 *  head, a remote project, the read failed). Remote projects are left out on
 *  purpose: a git read against a dead session can stall, and the bar would
 *  have to gate on the connection for one word. */
function useCurrentBranch(projectId: string | null, dir: string, local: boolean): BranchRow | null {
  const [branch, setBranch] = useState<BranchRow | null>(null);
  // A commit, a stage or a checkout that touches the tree moves the dirty
  // state: read the branch again then too.
  const dirty = useGitDirtyStore((s) => (projectId ? s.byId[projectId] : undefined));
  const quiesce = useQuiesce();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!projectId || !local) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((n) => n + 1);
    }, saverInterval(BRANCH_POLL_MS, quiesce));
    return () => window.clearInterval(id);
  }, [projectId, local, quiesce]);
  useEffect(() => {
    if (!projectId || !local || !dir) {
      setBranch(null);
      return;
    }
    let live = true;
    invoke<BranchRow[]>("git_branches", { projectDir: dir })
      .then((rows) => {
        if (!live) return;
        setBranch((rows ?? []).find((b) => b.is_current && !b.is_remote) ?? null);
      })
      .catch(() => {
        if (live) setBranch(null);
      });
    return () => {
      live = false;
    };
  }, [projectId, dir, local, dirty, tick]);
  return branch;
}

/** The active project's agent tabs that are waiting on you or working, in
 *  tab-bar order, with the label the tab strip shows. Shell tabs are left out:
 *  the chip counts agents. */
function useAgentRows(activeId: string | null) {
  const statusTabs = useActivityStore((s) => (activeId ? s.statusTabsByScope[activeId] : undefined));
  const tabs = useTabsStore((s) => (activeId ? s.tabsByScope[activeId] : undefined));
  return useMemo(() => {
    const waiting: AgentRow[] = [];
    const working: AgentRow[] = [];
    for (const st of statusTabs ?? []) {
      if (st.state !== "working" && st.state !== "needs-decision") continue;
      const tab = tabs?.find((t) => t.key === st.key);
      // `st.shell` alone does not mean a shell tab: it also marks an agent whose
      // turn is over while a command it started keeps running. That one is still
      // at work, and its tab's lamp says so.
      if (st.shell && tab?.kind !== "agent" && tab?.kind !== "local_agent") continue;
      const row = { key: st.key, label: tab ? tabDisplayLabel(tab) : st.key };
      (st.state === "working" ? working : waiting).push(row);
    }
    return { waiting, working };
  }, [statusTabs, tabs]);
}

interface AgentRow {
  key: string;
  label: string;
}

/** Open the side panel on its Git view (`AppShell`'s `app:reveal-side-panel`). */
function openGitView() {
  const view: FilesPanelView = "git";
  window.dispatchEvent(new CustomEvent("app:reveal-side-panel", { detail: { view } }));
}

/**
 * One part of the chip that reveals a menu on hover, the header menus' twin
 * (`useHeaderMenu`, the shared `headerHoverMenu` id, `.project-switcher-add-menu`
 * rows), rising from the bar like every status-bar menu (shell.css). A click on
 * the part itself does its obvious thing (`onActivate`).
 */
function ChipMenu({
  id,
  className,
  title,
  label,
  onActivate,
  children,
}: {
  id: string;
  className?: string;
  title: string;
  label: ReactNode;
  onActivate: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const menu = useHeaderMenu(id);
  const { open, reveal, scheduleClose } = menu;
  const closeMenu = useHeaderHoverMenuStore((s) => s.close);
  const close = () => closeMenu(id);
  return (
    <div
      ref={menu.ref}
      onKeyDown={menu.onKeyDown}
      onBlur={menu.onBlur}
      className="global-apps-menu statusbar-chip-menu no-drag"
      onMouseEnter={reveal}
      onMouseLeave={scheduleClose}
    >
      <button
        type="button"
        className={"statusbar-chip-part" + (className ? ` ${className}` : "")}
        // No hint while the menu is open: the tooltip would sit on the menu's
        // first row and hide it.
        title={open ? undefined : title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          close();
          onActivate();
        }}
      >
        {label}
      </button>
      {open && (
        <div className="project-switcher-add-menu statusbar-chip-dropdown" role="menu">
          {children(close)}
        </div>
      )}
    </div>
  );
}

/**
 * The middle of the bottom status bar: one chip for the active project. Its
 * colour dot and name; its branch (local projects) with how far it is ahead of
 * or behind its upstream, which opens the Git view on a click and shows the
 * branch's state on hover; and how many of its agents are working or waiting
 * on you, whose menu lists them and jumps to one (a click on the part jumps to
 * the first waiting one, else the first working one).
 */
export function StatusBarContext() {
  const t = useT();
  const activeId = useProjectsStore((s) => s.activeId);
  const project = useProjectsStore((s) => (s.activeId ? s.projects.find((p) => p.id === s.activeId) : undefined));
  const dir = resolveProjectDirectory(project);
  const local = !!project && !project.remote;
  const branch = useCurrentBranch(project ? activeId : null, dir, local);
  const { waiting, working } = useAgentRows(project ? activeId : null);
  if (!project || !activeId) return null;
  const ahead = branch?.ahead ?? 0;
  const behind = branch?.behind ?? 0;
  // The project's first category colour, the one its pill wears; the accent
  // for a project without categories.
  const dot = primaryCategoryColor(projectCategories(project));
  const jump = (key: string) => jumpToTab(activeId, key);
  const first = waiting[0] ?? working[0];
  return (
    <div className="statusbar-context">
      <span className="statusbar-context-project" title={dir || undefined}>
        <span className="statusbar-context-dot" style={dot ? { background: dot } : undefined} aria-hidden="true" />
        <span className="statusbar-context-name">{project.name}</span>
      </span>
      {branch && (
        <ChipMenu
          id="statusbar-branch"
          className="statusbar-context-branch"
          title={t("statusBar.branchTitle", { branch: branch.name })}
          onActivate={openGitView}
          label={
            <>
              <BranchIcon className="statusbar-context-glyph" />
              <span className="statusbar-context-branch-name">{branch.name}</span>
              {ahead > 0 && <span className="statusbar-context-sync">↑{ahead}</span>}
              {behind > 0 && <span className="statusbar-context-sync">↓{behind}</span>}
            </>
          }
        >
          {(close) => (
            <>
              <div className="statusbar-menu-label">{branch.name}</div>
              <div className="statusbar-menu-note">
                {ahead === 0 && behind === 0
                  ? t("statusBar.branchInStep")
                  : [
                      ahead > 0 ? t("statusBar.ahead", { count: ahead }) : null,
                      behind > 0 ? t("statusBar.behind", { count: behind }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
              </div>
              <hr />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  close();
                  openGitView();
                }}
              >
                {t("statusBar.openGitView")}
              </button>
            </>
          )}
        </ChipMenu>
      )}
      {first && (
        <ChipMenu
          id="statusbar-agents"
          className="statusbar-context-agents"
          title={t("statusBar.agentsTitle")}
          onActivate={() => jump(first.key)}
          label={
            <>
              {working.length > 0 && (
                <span className="statusbar-context-count is-working">
                  {t("statusBar.agentsWorking", { count: working.length })}
                </span>
              )}
              {waiting.length > 0 && (
                <span className="statusbar-context-count is-waiting">
                  {t("statusBar.agentsWaiting", { count: waiting.length })}
                </span>
              )}
            </>
          }
        >
          {(close) => (
            <>
              {waiting.length > 0 && <div className="statusbar-menu-label">{t("statusBar.waitingHeading")}</div>}
              {waiting.map((row) => (
                <button
                  key={row.key}
                  type="button"
                  role="menuitem"
                  className="statusbar-agent-row is-waiting"
                  onClick={() => {
                    close();
                    jump(row.key);
                  }}
                >
                  {row.label}
                </button>
              ))}
              {waiting.length > 0 && working.length > 0 && <hr />}
              {working.length > 0 && <div className="statusbar-menu-label">{t("statusBar.workingHeading")}</div>}
              {working.map((row) => (
                <button
                  key={row.key}
                  type="button"
                  role="menuitem"
                  className="statusbar-agent-row is-working"
                  onClick={() => {
                    close();
                    jump(row.key);
                  }}
                >
                  {row.label}
                </button>
              ))}
              <UntestedTag id="statusBar.chipMenus" />
            </>
          )}
        </ChipMenu>
      )}
      <UntestedTag id="statusBar.context" />
    </div>
  );
}
