import { useEffect, useState, type MutableRefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { useT } from "../../lib/i18n";
import { MOBILE_HOST_KEY } from "../../lib/brand";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { usePortForwardStore } from "../../stores/remote/portForwards";
import { projectForwardRows } from "../../lib/remote/portForward";
import type { LinkRoute, TabLocality } from "../../lib/terminal/linkRoute";
import { DEFAULT_PHONE_PORT, forwardedUrl, localPageUrl, type ServerUrl } from "../../lib/terminal/serverUrls";

/** The servers a terminal's program printed and what their chips do: open,
 *  copy, and the forward of a remote tab's own. The spawn effect fills the
 *  list (`setServers`, from `watchServers`). */
export function useTerminalServers({ t, visible, locality, forwardServerRef, openLinkRef, linkCopiedRef, toast }: {
  t: ReturnType<typeof useT>;
  visible: boolean;
  locality: TabLocality;
  forwardServerRef: MutableRefObject<(forward: Extract<LinkRoute, { forward: unknown }>["forward"], open: boolean, viaLink?: boolean) => Promise<number | null>>;
  openLinkRef: MutableRefObject<(url: string) => Promise<void>>;
  linkCopiedRef: MutableRefObject<string>;
  toast: (text: string) => void;
}) {
  // The local servers the program printed (`watchServers`), and the ones whose
  // chip the user closed.
  const [servers, setServers] = useState<ServerUrl[]>([]);
  const [dismissedServers, setDismissedServers] = useState<string[]>([]);
  const forwardRows = usePortForwardStore((s) => s.rows);
  // The phone server's port: on this machine it is Tabtivity, never a server chip.
  const phonePort = useSettingsStore((s) => s.settings?.[MOBILE_HOST_KEY]?.port ?? DEFAULT_PHONE_PORT);
  // The Ports list is read when a remote tab shows (a forward may have ended
  // with its host) and whenever the set of servers on screen changes.
  const remoteForPorts = locality.kind === "remote";
  useEffect(() => {
    if (visible && remoteForPorts) void usePortForwardStore.getState().refresh();
  }, [visible, remoteForPorts, servers]);
  const forwardOfServer = (server: ServerUrl) =>
    locality.kind !== "remote"
      ? null
      : (projectForwardRows(forwardRows).find(
          (r) =>
            r.projectId === locality.projectId &&
            r.hostId === locality.hostId &&
            r.remoteHost === server.host &&
            r.remotePort === server.port,
        ) ?? null);
  const serverForward = (server: ServerUrl) =>
    locality.kind === "remote"
      ? { projectId: locality.projectId, hostId: locality.hostId, remoteHost: server.host, remotePort: server.port, scheme: server.scheme, pathAndQuery: server.pathAndQuery }
      : null;
  const copyText = (text: string) => {
    invoke("copy_text_to_clipboard", { text })
      .then(() => useProjectsStore.setState({ switchToast: linkCopiedRef.current }))
      .catch(() => {});
  };
  const openServer = (server: ServerUrl) => {
    const forward = serverForward(server);
    if (forward) {
      void forwardServerRef.current(forward, true);
    } else if (locality.kind === "local") {
      // Asks like any link, loopback or not: the chip names host and port,
      // the dialog the exact address (path and token included).
      void openLinkRef.current(localPageUrl(server)).catch(() => {});
    } else {
      toast(t("terminal.remoteLoopback.unsupported"));
    }
  };
  const copyServer = (server: ServerUrl) => {
    const forward = serverForward(server);
    if (!forward) {
      if (locality.kind === "local") copyText(localPageUrl(server));
      else toast(t("terminal.remoteLoopback.unsupported"));
      return;
    }
    // A remote server's printed address is not reachable from here: forward it
    // (asking as Open does) and copy the forwarded one.
    void forwardServerRef.current(forward, false).then((localPort) => {
      if (localPort !== null) copyText(forwardedUrl(forward, localPort));
    });
  };
  return { servers, setServers, dismissedServers, setDismissedServers, phonePort, forwardOfServer, openServer, copyServer };
}
