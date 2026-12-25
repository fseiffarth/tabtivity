import { useRef } from "react";
import type { useT } from "../../lib/i18n";
import { useProjectsStore } from "../../stores/projects";
import { usePortForwardStore } from "../../stores/remote/portForwards";
import { forwardAndOpen, hostLabelOf } from "../../lib/remote/portForward";
import type { LoginTarget } from "../../lib/remote/loginTarget";
import { isAppLink, parseAppLink } from "../../lib/navigation/appLinks";
import { openExternalUrl } from "../../lib/externalLinks";
import { isLoopbackServerHost } from "../../lib/terminal/serverUrls";
import { routeLink, tabLocality, type LinkRoute } from "../../lib/terminal/linkRoute";
import { openAppLink } from "../layout/openAppLink";
import { useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";

/** Where the tab's program runs, and what a clicked link does from there. The
 *  refs are read by handlers registered once inside the spawn effect. */
export function useTerminalLinkRouting({ id, t, projectId, localOnly, sandbox, remoteHostId, login, hostSession }: {
  id: string;
  t: ReturnType<typeof useT>;
  projectId: string | null;
  localOnly: boolean;
  sandbox: boolean;
  remoteHostId: string | null;
  login: LoginTarget | null;
  hostSession: boolean;
}) {
  // A clicked link never opens straight away: the user confirms the exact URL
  // first (`openExternalUrl`, the app-wide ask), since anything a program
  // prints can be a link.
  const { dialogs, confirmAction } = useDialogs();

  // Where this tab's program runs, from its explicit props and its project —
  // never from the cwd. A loopback link or server chip means the tab's own
  // loopback: forwarded for a remote host, refused for a container, opened as
  // is for a local tab (`lib/terminal/linkRoute`).
  // The two facts locality needs, as scalars. Selecting the whole entry
  // re-rendered every terminal of a project — hidden ones included — whenever
  // an unrelated field of it moved, and each project switch flips `status` on
  // two entries. `null` = no such project; the worker ids ride as one string.
  const projectRemote = useProjectsStore((s) => {
    const entry = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
    return entry ? !!entry.remote : null;
  });
  const projectWorkerIds = useProjectsStore((s) => {
    const entry = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
    return (entry?.compute_hosts ?? []).map((h) => h.id).join("\n");
  });
  const locality = tabLocality({
    projectId,
    localOnly,
    sandbox,
    remoteHostId,
    login: !!login,
    hostSession,
    project:
      projectRemote === null
        ? null
        : { remote: projectRemote, workerIds: projectWorkerIds ? projectWorkerIds.split("\n") : [] },
  });
  const localityRef = useRef(locality);
  localityRef.current = locality;
  const toast = (text: string) => useProjectsStore.setState({ switchToast: text });
  // Forward a remote server (confirmed once per session, naming both ends) and
  // open it in the system browser. Read through a ref by the link handlers.
  const forwardServerRef = useRef<(forward: Extract<LinkRoute, { forward: unknown }>["forward"], open: boolean, viaLink?: boolean) => Promise<number | null>>(
    () => Promise.resolve(null),
  );
  forwardServerRef.current = (forward, open, viaLink = false) => {
    const projectEntry = projectId
      ? useProjectsStore.getState().projects.find((p) => p.id === projectId)
      : undefined;
    const hostLabel = hostLabelOf(projectEntry, forward.hostId);
    const loopback = isLoopbackServerHost(forward.remoteHost);
    return forwardAndOpen({
      target: { projectId: forward.projectId, hostId: forward.hostId, remoteHost: forward.remoteHost, remotePort: forward.remotePort },
      page: forward,
      tabUid: id,
      open,
      notify: toast,
      onForwarded: () => void usePortForwardStore.getState().refresh(),
      confirm: () =>
        confirmAction({
          title: (
            <>
              {t("portForward.confirm.title")}
              <UntestedTag id="remote.portForward" />
              {viaLink && <UntestedTag id="terminal.remoteLoopbackLink" />}
            </>
          ),
          body: (
            <>
              {loopback
                ? t("portForward.confirm.bodyLoopback", { port: forward.remotePort, host: hostLabel })
                : t("portForward.confirm.bodyNamed", { port: forward.remotePort, remoteHost: forward.remoteHost, host: hostLabel })}
              <span style={{ display: "block", marginTop: 8 }}>{t("portForward.confirm.note")}</span>
            </>
          ),
          confirmLabel: t("portForward.confirm.confirm"),
        }),
    });
  };
  // One entry for every clicked link: the OAuth-style confirmation for an
  // ordinary page, the forward for a remote tab's own server, a message where
  // a container's loopback cannot be reached yet.
  const openLinkRef = useRef<(url: string) => Promise<void>>(() => Promise.resolve());
  openLinkRef.current = async (url) => {
    if (isAppLink(url)) {
      const target = parseAppLink(url);
      try {
        if (!target || !await openAppLink(target)) toast(t("appLink.unavailable"));
      } catch {
        toast(t("appLink.unavailable"));
      }
      return;
    }
    const route = routeLink(url, localityRef.current);
    if (route === "unsupported") {
      toast(t("terminal.remoteLoopback.unsupported"));
      return;
    }
    if (route !== "external") {
      await forwardServerRef.current(route.forward, true, true);
      return;
    }
    await openExternalUrl(url, t("terminal.openLink.body"));
  };
  return { dialogs, locality, localityRef, toast, forwardServerRef, openLinkRef };
}
