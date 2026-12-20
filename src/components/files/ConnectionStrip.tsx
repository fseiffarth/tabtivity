import { FileSourceSwitch, useRemoteBlocked } from "./ProjectFilesPane";
import { RunHostPicker } from "../tabs/TabLocalityBadges";
import { ConnLamp } from "../common/ConnLamp";
import { UntestedTag } from "../common/UntestedTag";
import { useConnectDialogStore } from "../../stores/remote/connectDialog";
import { useT } from "../../lib/i18n";
import type { ProjectEntry } from "../../types";

interface Props {
  projectId: string;
  /** A remote project (its `remote` spec is set). */
  project: ProjectEntry;
  source: "remote" | "local";
  setSource: (s: "remote" | "local") => void;
  /** `isHostPinned`: no local copy, so no Remote/Local switch. */
  hostPinned: boolean;
}

/**
 * The one remote status row of the side panel (`docs/side_panel_redesign_plan.md`),
 * under the header in every view: the primary host's connection in words
 * (Connected / Connecting / Not connected), the Remote/Local file-source switch,
 * the run-host picker (Remote side only: a local run has no machine to name) and,
 * while the host is not connected, a Connect button. The button is the Remote
 * machines window's own user-initiated Connect (`useConnectDialogStore`): a
 * click, so it may prompt; nothing here dials by itself.
 */
export function ConnectionStrip({ projectId, project, source, setSource, hostPinned }: Props) {
  const t = useT();
  const { remoteSshState } = useRemoteBlocked(projectId, true);
  const state = remoteSshState === "connected" ? "connected" : remoteSshState === "connecting" ? "connecting" : "off";
  const word = t(state === "connected" ? "connectionStrip.connected" : state === "connecting" ? "connectionStrip.connecting" : "connectionStrip.notConnected");
  const host = project.remote?.label || project.remote?.host || "";
  return (
    <div className="conn-strip" role="group" aria-label={t("connectionStrip.aria", { host })} data-conn={state}>
      <span className="conn-strip-state" title={t("connectionStrip.stateTitle", { host, state: word })}>
        <ConnLamp status={state} label={host} tooltip={false} />
        <span className="conn-strip-word">{word}</span>
      </span>
      {hostPinned ? <UntestedTag id="sidePanelViews.pinned" /> : <FileSourceSwitch source={source} onChange={setSource} />}
      {/* Remote side only, as ever: a local run has one machine to choose from,
          and a machine name beside a Local tag would state the opposite of what
          happens (`lib/terminal/pythonRun`'s `pythonRunPlan`). */}
      {source === "remote" && project.remote && (
        <RunHostPicker
          strip
          projectId={projectId}
          pinned={hostPinned}
          primaryHost={project.remote.label || project.remote.host}
          computeHosts={project.compute_hosts}
        />
      )}
      {state === "off" && (
        <button
          type="button"
          className="settings-btn conn-strip-connect"
          title={t("connectionStrip.connectTitle", { host })}
          onClick={() => useConnectDialogStore.getState().open(projectId, "primary")}
        >
          {t("connectionStrip.connect")}
        </button>
      )}
      <UntestedTag id="sidePanel.connectionStrip" />
    </div>
  );
}
