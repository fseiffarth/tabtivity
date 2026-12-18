import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../stores/projects";
import { useActivityStore } from "../../stores/activity";
import { useGitDirtyStore } from "../../stores/gitDirty";
import { saverInterval, useQuiesce } from "../../stores/power";
import { resolveProjectDirectory } from "../../types";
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

/**
 * The middle of the bottom status bar: the active project's colour dot and name, its branch
 * (local projects) with how far it is ahead of or behind its upstream, and how
 * many of its agents are working or waiting. Display only: the project pill
 * and its tabs are where you act on it.
 */
export function StatusBarContext() {
  const t = useT();
  const activeId = useProjectsStore((s) => s.activeId);
  const project = useProjectsStore((s) => (s.activeId ? s.projects.find((p) => p.id === s.activeId) : undefined));
  const statusTabs = useActivityStore((s) => (activeId ? s.statusTabsByScope[activeId] : undefined));
  const dir = resolveProjectDirectory(project);
  const local = !!project && !project.remote;
  const branch = useCurrentBranch(project ? activeId : null, dir, local);
  const { working, waiting } = useMemo(() => {
    let working = 0;
    let waiting = 0;
    for (const tab of statusTabs ?? []) {
      if (tab.shell) continue;
      if (tab.state === "working") working++;
      else if (tab.state === "needs-decision") waiting++;
    }
    return { working, waiting };
  }, [statusTabs]);
  if (!project) return null;
  const ahead = branch?.ahead ?? 0;
  const behind = branch?.behind ?? 0;
  // The project's first category colour, the one its pill wears; the accent
  // for a project without categories.
  const dot = primaryCategoryColor(projectCategories(project));
  return (
    <div className="statusbar-context">
      <span className="statusbar-context-dot" style={dot ? { background: dot } : undefined} aria-hidden="true" />
      <span className="statusbar-context-name" title={dir || undefined}>
        {project.name}
      </span>
      {branch && (
        <span className="statusbar-context-branch" title={t("statusBar.branchTitle", { branch: branch.name })}>
          {branch.name}
          {ahead > 0 && <span className="statusbar-context-sync">{t("statusBar.ahead", { count: ahead })}</span>}
          {behind > 0 && <span className="statusbar-context-sync">{t("statusBar.behind", { count: behind })}</span>}
        </span>
      )}
      {working > 0 && (
        <span className="statusbar-context-agents is-working">{t("statusBar.agentsWorking", { count: working })}</span>
      )}
      {waiting > 0 && (
        <span className="statusbar-context-agents is-waiting">{t("statusBar.agentsWaiting", { count: waiting })}</span>
      )}
      <UntestedTag id="statusBar.context" />
    </div>
  );
}
