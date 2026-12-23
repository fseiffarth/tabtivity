import { Fragment, useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../stores/projects";
import { usePillMenuRequestStore } from "../../stores/pillMenuRequest";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import type { ProjectEntry, ProjectBox } from "../../types";
import { projectTypeTags, providerName } from "../projects/projectTypeTags";
import { primaryCategoryColor, projectCategories } from "../../lib/theme/categoryColor";
import { ScaffoldTagPopover } from "./ScaffoldTagPopover";
import { AgentPrivacyDialog } from "../projects/AgentPrivacyDialog";
import { ProjectHoverCard, useProjectHoverCard } from "../projects/ProjectHoverCard";
import { useRemoteMachinesStore } from "../../stores/remote/remoteMachines";
import { UntestedTag } from "../common/UntestedTag";
import type { useDialogs } from "../common/PromptDialogs";
import { ensureMobileSessions } from "../mobile/mobileSessionGate";
import { useMobileHostStatus } from "../../stores/mobileHostStatus";
import { useSettingsStore } from "../../stores/settings";
import { useT } from "../../lib/i18n";
import { HexagonIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";
import { MOBILE_ACCESS_KEY, MOBILE_DEVICES_KEY, MOBILE_HOST_KEY } from "../../lib/brand";
import { MobileAccessPicker, HOST_REACH_KEY, phoneReachHost, phoneReachLabel } from "../mobile/MobileAccessPicker";
import { phoneReach, usePairedPhones } from "../mobile/usePairedPhones";
import { isServerClient } from "../../lib/transport/linkState";

/** The project's phone access as the panel shows it: whether the phones can
 *  reach it, the picker's anchor, and the picker's own write. */
export function useProjectMobileAccess({ t, projectId, project, active, confirmAction }: {
  t: ReturnType<typeof useT>;
  projectId: string | null;
  project: ProjectEntry | null;
  active: boolean;
  confirmAction: ReturnType<typeof useDialogs>["confirmAction"];
}) {
  const mobileHostEnabled = useSettingsStore((s) => s.settings?.[MOBILE_HOST_KEY]?.enabled ?? false);
  const setProjectMobileAccess = useProjectsStore((s) => s.setProjectMobileAccess);
  // Every project type may be shared with the phone: the Mobile switch is the
  // whole consent. What the phone then reaches differs by type (`mobileHost`).
  const mobileEligible = !!projectId && !!project;
  const mobileHost = phoneReachHost(project);
  const [mobileAccessBusy, setMobileAccessBusy] = useState(false);
  const [mobileAccessError, setMobileAccessError] = useState<string | null>(null);

  // The Mobile host is machine-wide, but enabling its deliberately narrow
  // terminal surface is a per-project decision. Keep the quick toggle out of
  // the viewer until the host is actually reachable, matching the header's
  // green Mobile indicator rather than trusting its persisted enabled setting.
  // The reading is the header's own shared poll (`stores/mobileHostStatus`).
  const mobileStatusWanted = active && mobileHostEnabled && mobileEligible;
  const mobileHostStatus = useMobileHostStatus(mobileStatusWanted);
  const mobileHostConnected = mobileStatusWanted && (mobileHostStatus?.running ?? false);

  const mobileAccessOn = project?.[MOBILE_ACCESS_KEY] ?? false;

  // The phone button opens the per-phone picker rather than toggling: which
  // paired phones reach the project is part of the same decision. The picker
  // writes each choice itself (All → every phone, ticks → that list, Turn off).
  const [mobilePicker, setMobilePicker] = useState<{ x: number; y: number } | null>(null);
  const mobileDevices = project?.[MOBILE_DEVICES_KEY];
  // Paired phones only matter here for a list's count in the button's title:
  // read them while that button shows one, and again when the picker closes.
  const { phones: pairedPhones } = usePairedPhones(
    `${mobilePicker !== null}:${JSON.stringify(mobileDevices ?? null)}`,
    active && mobileHostConnected && mobileEligible && mobileAccessOn && mobileDevices !== undefined,
  );
  const mobileReach = phoneReach(mobileAccessOn, mobileDevices, pairedPhones);
  const applyMobileAccess = async (enabled: boolean, devices: string[] | null) => {
    if (!projectId) return;
    setMobileAccessBusy(true);
    setMobileAccessError(null);
    try {
      // Switching on without persistent local sessions (Windows: the session
      // host) asks to turn them on instead of failing; a no leaves it off.
      if (enabled && !mobileAccessOn && !(await ensureMobileSessions(confirmAction))) return;
      await setProjectMobileAccess(projectId, enabled, devices);
    } catch (reason) {
      setMobileAccessError(String(reason));
      throw reason;
    } finally {
      setMobileAccessBusy(false);
    }
  };

  // The phone row's tooltip: what the phones reach, and on which machine.
  const mobileTitle =
    (mobileReach.kind === "all"
      ? t("projectFilesView.mobileAccessAllTitle")
      : mobileReach.kind === "some"
        ? t("projectFilesView.mobileAccessSomeTitle", { phones: phoneReachLabel(mobileReach, t) })
        : mobileReach.kind === "none"
          ? t("projectFilesView.mobileAccessNoneTitle")
          : t("projectFilesView.mobileAccessOffTitle"))
    + (mobileHost === "local" ? "" : ` ${t(HOST_REACH_KEY[mobileHost])}`);
  return {
    mobileEligible, mobileHost, mobileAccessBusy, mobileAccessError, mobileHostConnected, mobileAccessOn,
    mobilePicker, setMobilePicker, mobileDevices, applyMobileAccess, mobileTitle,
  };
}

/** The header's tags and what they open (the scaffold repair, Agent privacy,
 *  Remote machines), and the name's hover card. */
export function useProjectHeader({ t, projectId, project, active }: {
  t: ReturnType<typeof useT>;
  projectId: string | null;
  project: ProjectEntry | null;
  active: boolean;
}) {
  // Whether the project is missing scaffold files — drives the "no scaffold"
  // type tag shown beside its name, mirroring ProjectPill's hover tags.
  const [scaffoldMissing, setScaffoldMissing] = useState(false);
  // The "no scaffold" tag's popover (missing defaults + Repair), anchored under the tag.
  const [scaffoldTagMenu, setScaffoldTagMenu] = useState<{ x: number; y: number } | null>(null);
  // The "local only" tag opens the project's Agent privacy switch.
  const [showAgentPrivacy, setShowAgentPrivacy] = useState(false);
  const [scaffoldProbe, setScaffoldProbe] = useState(0);

  // Resolve the scaffold-missing flag whenever the project changes. Failures
  // fall back to "present" so a probe error doesn't flash the tag.
  useEffect(() => {
    if (!projectId) {
      setScaffoldMissing(false);
      return;
    }
    // Only a shown view asks (the panel stays mounted while closed, and every
    // project switch remounts it); a hidden one asks when it is shown.
    if (!active) return;
    let cancelled = false;
    invoke<boolean>("project_scaffold_missing", { projectId })
      .then((v) => { if (!cancelled) setScaffoldMissing(v); })
      .catch(() => { if (!cancelled) setScaffoldMissing(false); });
    return () => { cancelled = true; };
  }, [projectId, scaffoldProbe, active]);

  const typeTags = project
    ? projectTypeTags(project, scaffoldMissing, t, {
        // Only a local scaffold can be repaired from here (a host-pinned
        // project's lives on the host; the backend answers it has no target).
        onScaffoldClick: projectId && !project.remote?.remote_only
          ? (ev) => {
              const r = ev.currentTarget.getBoundingClientRect();
              setScaffoldTagMenu({ x: r.left, y: r.bottom + 4 });
            }
          : undefined,
        onLocalOnlyClick: projectId && !isServerClient() ? () => setShowAgentPrivacy(true) : undefined,
      })
    : [];

  // Right-click menu on the SSH (remote) tag: open the one unified "Remote machines"
  // hub, which connects/manages every host and adds workers
  // (docs/multi_host_remote_plan.md).
  const openRemoteMachines = useRemoteMachinesStore((s) => s.open);
  const [sshTagMenu, setSshTagMenu] = useState<{ x: number; y: number } | null>(null);

  // Same hover card as the project pill, shown when hovering the project name
  // here — minus the type tags, which already sit beside the name below.
  const nameHover = useProjectHoverCard(project ?? undefined);

  // The header's tags. With a host tag (SSH) on the row, the Git tag goes and
  // the provider tag shortens to the provider's name, so the project name is
  // not the first thing to truncate; the hover card keeps the full set.
  const headerTags = typeTags.some((tag) => tag.key === "ssh")
    ? typeTags
        .filter((tag) => tag.key !== "git")
        .map((tag) => (tag.key === "provider" ? { ...tag, label: providerName(project?.git_provider ?? project?.detected_provider) } : tag))
    : typeTags;
  return {
    setScaffoldProbe, scaffoldTagMenu, setScaffoldTagMenu, showAgentPrivacy, setShowAgentPrivacy,
    openRemoteMachines, sshTagMenu, setSshTagMenu, nameHover, headerTags,
  };
}

/** The panel's head: the project's mark and name with the ⋯ menu, and its
 *  tags as one status line. */
export function ProjectFilesHeader({ header, mobile, pin, projectMenu, projectId, project, projectDir, activeBox, isRootScope, leftDockedPanel }: {
  header: ReturnType<typeof useProjectHeader>;
  mobile: ReturnType<typeof useProjectMobileAccess>;
  pin: ReactNode;
  projectMenu: ReactNode;
  projectId: string | null;
  project: ProjectEntry | null;
  projectDir: string;
  activeBox: ProjectBox | null;
  isRootScope: boolean;
  leftDockedPanel: boolean;
}) {
  const t = useT();
  const {
    setScaffoldProbe, scaffoldTagMenu, setScaffoldTagMenu, showAgentPrivacy, setShowAgentPrivacy,
    openRemoteMachines, sshTagMenu, setSshTagMenu, nameHover, headerTags,
  } = header;
  const {
    mobileEligible, mobileHost, mobileAccessError, mobileHostConnected, mobileAccessOn, mobilePicker,
    setMobilePicker, mobileDevices, applyMobileAccess,
  } = mobile;
  return (
    <div className="side-panel-header">
      {/* Line 1: the project's mark and name, the ⋯ menu at the right end.
          Line 2: its facts, quietly, as words. Nothing here is a switch: the
          switches are the ⋯ menu's rows (`ProjectMenu`). */}
      <div className="side-panel-head-line">
      {pin}
      {!activeBox && project && (
        <span
          className="side-panel-mark"
          aria-hidden="true"
          style={(() => {
            const tint = primaryCategoryColor(projectCategories(project));
            return tint ? ({ "--mark-color": tint } as React.CSSProperties) : undefined;
          })()}
        >
          {Array.from(project.name.trim())[0]?.toUpperCase() ?? ""}
        </span>
      )}
      <span
        className="side-panel-name"
        onMouseEnter={
          !activeBox && project
            ? (e) => void nameHover.open(
              e.currentTarget,
              leftDockedPanel ? "start" : "center",
            )
            : undefined
        }
        onMouseLeave={!activeBox && project ? () => nameHover.close() : undefined}
        // Right-click: the project pill's own menu, at the pointer.
        onContextMenu={
          !activeBox && project
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                nameHover.close();
                usePillMenuRequestStore.getState().open({ projectId: project.id, x: e.clientX, y: e.clientY });
              }
            : undefined
        }
        // The root scope has no project to hover a card for, so what it is
        // rather than what it holds goes in the plain tooltip: the path, and
        // the one sentence saying this folder is the scratch area.
        title={isRootScope ? `${projectDir}\n${t("projectFilesView.rootScopeTitle")}` : undefined}
      >
        {activeBox ? (
          <>
            <HexagonIcon /> {activeBox.name}
          </>
        ) : project ? (
          project.name
        ) : isRootScope ? (
          `✦ ${t("projectFilesView.rootScopeName")}`
        ) : (
          t("projectFilesView.filesFallbackName")
        )}
      </span>
      {isRootScope && <UntestedTag id="projectFilesView.1" />}
      {!activeBox && project && <UntestedTag id="projectFilesView.nameMenu" />}
      {!activeBox && project && (
        <ProjectHoverCard project={project} state={nameHover} showTags={false} />
      )}
      {projectMenu}
      </div>
      {/* The project's type tags (git / provider / SSH / scaffold) as one
          status line: words joined by " · ", each keeping its tag's tooltip,
          click and context menu. With a host (SSH) word the Git word goes
          and the provider shortens (`headerTags`). */}
      {!activeBox && headerTags.length > 0 && (
        <div className="side-panel-status">
          {headerTags.map((tag, i) => {
            // The SSH word carries a right-click menu (connect / manage ·
            // remote machines); the rest stay plain words.
            const isSsh = tag.key === "ssh" && !!project?.remote && !!projectId;
            const onTagClick = tag.onClick;
            return (
              <Fragment key={tag.key}>
                {i > 0 && <span className="side-panel-status-sep" aria-hidden="true">·</span>}
                <span
                  className={`side-panel-status-word${onTagClick || isSsh ? " is-actionable" : ""}`}
                  title={
                    isSsh
                      ? `${tag.title}\n${t("projectFilesView.sshTagContextHint")}`
                      : tag.title
                  }
                  role={onTagClick ? "button" : undefined}
                  tabIndex={onTagClick ? 0 : undefined}
                  onClick={onTagClick}
                  onKeyDown={onTagClick ? (e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onTagClick(e);
                    }
                  } : undefined}
                  onContextMenu={
                    isSsh
                      ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSshTagMenu({ x: e.clientX, y: e.clientY });
                        }
                      : undefined
                  }
                >
                  {tag.label}
                </span>
              </Fragment>
            );
          })}
        </div>
      )}
      {mobilePicker && mobileHostConnected && mobileEligible && (
        <MobileAccessPicker
          x={mobilePicker.x}
          y={mobilePicker.y}
          kind="project"
          host={mobileHost}
          enabled={mobileAccessOn}
          devices={mobileDevices}
          onApply={applyMobileAccess}
          onClose={() => setMobilePicker(null)}
        />
      )}
      {mobileAccessError && <ErrorNote className="side-panel-mobile-access-error" role="alert" error={mobileAccessError} />}
      {showAgentPrivacy && project && (
        <AgentPrivacyDialog project={project} onClose={() => setShowAgentPrivacy(false)} />
      )}
      {scaffoldTagMenu && projectId && (
        <ScaffoldTagPopover
          projectId={projectId}
          x={scaffoldTagMenu.x}
          y={scaffoldTagMenu.y}
          onClose={() => setScaffoldTagMenu(null)}
          onRepaired={() => setScaffoldProbe((n) => n + 1)}
        />
      )}
      {sshTagMenu && projectId && (
        <ContextMenuPortal
          x={sshTagMenu.x}
          y={sshTagMenu.y}
          onClose={() => setSshTagMenu(null)}
        >
            <div className="context-menu-group">
              <div className="context-menu-group-label">
                {project?.remote?.host ?? t("projectFilesView.remoteFallback")}
              </div>
              {/* One unified hub: connect/manage every host (primary + workers)
                  and add a machine, all from "Remote machines…". */}
              <button
                className="untested"
                onClick={() => {
                  openRemoteMachines(projectId);
                  setSshTagMenu(null);
                }}
              >
                {t("projectFilesView.remoteMachinesEllipsis")}
                <UntestedTag id="projectFilesView.2" />
              </button>
            </div>
        </ContextMenuPortal>
      )}
    </div>
  );
}
