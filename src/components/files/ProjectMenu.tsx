import { useState } from "react";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { MoreIcon, CheckIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";
import { IdeMenuItems } from "../projects/IdeMenuItems";
import { useT } from "../../lib/i18n";

/** Where a menu or picker opens: under the ⋯ button. */
export interface MenuAnchor {
  x: number;
  y: number;
}

export interface ProjectMenuProps {
  /** The project's name: the menu's label and the button's accessible name. */
  projectName: string;
  /** Set where the project's tree carries IDE markers and lives on this
   *  computer (`IdeMenuItems` draws nothing without markers). */
  ideProjectId?: string;
  /** Phone access…: set only while the Mobile host is reachable. Opens
   *  `MobileAccessPicker` at the menu's own position. */
  phone?: { title: string; busy: boolean; onOpen: (at: MenuAnchor) => void };
  /** Hide other projects: set only where hide mode applies. */
  solo?: { on: boolean; onToggle: () => void };
  /** Remote projects: the machines hub, and the one-click disconnect while
   *  connected. */
  remote?: {
    host: string;
    connected: boolean;
    disconnectTitle: string;
    onMachines: () => void;
    onDisconnect: () => void;
  };
  onSettings: () => void;
  /** `v<version> · <commit>`; only the docked side panel passes it. */
  version?: string;
}

/**
 * The side panel header's one ⋯ menu (`docs/side_panel_redesign_plan.md`): the
 * switches that used to sit beside the project's name, each row only where its
 * control was shown — Open in <IDE>, Phone access…, Hide other projects,
 * Remote machines…, Disconnect, Project settings… — and the running version as
 * the menu's muted last line. The popovers the rows open (the phone picker, the
 * settings window, the machines hub) stay mounted by their owner.
 */
export function ProjectMenu({ projectName, ideProjectId, phone, solo, remote, onSettings, version }: ProjectMenuProps) {
  const t = useT();
  const [at, setAt] = useState<MenuAnchor | null>(null);
  const close = () => setAt(null);
  const pick = (action: () => void) => () => {
    setAt(null);
    action();
  };
  return (
    <>
      <button
        type="button"
        className="project-menu-btn"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={t("projectMenu.aria", { name: projectName })}
        title={t("projectMenu.title")}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt((open) => (open ? null : { x: r.left, y: r.bottom + 2 }));
        }}
      >
        <MoreIcon />
      </button>
      {at && (
        <ContextMenuPortal x={at.x} y={at.y} onClose={close} keepBelow>
          <div className="context-menu-group project-menu">
            <div className="context-menu-group-label context-menu-quote">
              {projectName}
              <UntestedTag id="sidePanel.projectMenu" />
            </div>
            {ideProjectId && <IdeMenuItems projectId={ideProjectId} onClose={close} />}
            {phone && (
              <button disabled={phone.busy} title={phone.title} onClick={pick(() => phone.onOpen(at))}>
                {t("projectMenu.phoneAccess")}
              </button>
            )}
            {solo && (
              <button
                role="menuitemcheckbox"
                aria-checked={solo.on}
                className="project-menu-check"
                title={t(solo.on ? "pill.showOtherProjectsTitle" : "pill.hideOtherProjectsTitle")}
                onClick={pick(solo.onToggle)}
              >
                <span className="project-menu-check-slot">{solo.on && <CheckIcon />}</span>
                {t("pill.hideOtherProjects")}
              </button>
            )}
            {remote && (
              <button onClick={pick(remote.onMachines)}>{t("projectFilesView.remoteMachinesEllipsis")}</button>
            )}
            {remote?.connected && (
              <button title={remote.disconnectTitle} onClick={pick(remote.onDisconnect)}>
                {t("projectMenu.disconnect", { host: remote.host })}
              </button>
            )}
            <button onClick={pick(onSettings)}>{t("projectMenu.settings")}</button>
          </div>
          {version && (
            <>
              <hr />
              <div className="project-menu-version">{version}</div>
            </>
          )}
        </ContextMenuPortal>
      )}
    </>
  );
}
