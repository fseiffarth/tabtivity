import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { silentReconnectDeadHost } from "../../stores/projects";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";

/** The 15 s poll that keeps the SSH lamps honest. Mounted once, by `AppShell`. */
export function useRemoteStatusReconcile(): void {
  // Reconcile the SSH lamp/Connect-dialog status against the backend's actual
  // pool, which is the only side that ever notices a pooled connection dying on
  // its own (network drop, keepalive eviction, a VPN tunnel getting replaced
  // out from under it, or an HPC job's long queue wait past `ControlPersist`) —
  // and only lazily, the next time some command happens to touch that
  // project's pool entry. `useRemoteStatusStore` otherwise only ever moves on
  // an explicit connect/disconnect result, so without this a project whose
  // pooled session died keeps showing "connected" (green lamp, the Connect
  // dialog claiming it's already up) indefinitely, while anything that
  // actually asks the pool — e.g. the network-traffic pane's own poll —
  // correctly reports disconnected. A project the store still marks
  // "connected" that the backend no longer lists is handed to
  // `silentReconnectDeadHost`, which re-authenticates it with no prompt when
  // that's possible (headless + key/agent auth or a saved password) and only
  // falls back to a red "error" lamp when it isn't — so a background HPC watch
  // tab's host reconnects on its own instead of sitting disconnected until the
  // user notices and clicks reconnect by hand.
  useEffect(() => {
    const id = setInterval(() => {
      const { byProject, byHost } = useRemoteStatusStore.getState();
      // Every (project, host) the store believes is connected — the primary
      // (byProject) plus every worker host (byHost, multi-host remote).
      const stillConnected: Array<[string, string]> = [];
      for (const [projectId, s] of Object.entries(byProject)) {
        if (s.ssh === "connected") stillConnected.push([projectId, "primary"]);
      }
      for (const [projectId, hosts] of Object.entries(byHost)) {
        for (const [hostId, s] of Object.entries(hosts)) {
          if (s.ssh === "connected") stillConnected.push([projectId, hostId]);
        }
      }
      if (stillConnected.length === 0) return;
      // Per-host truth from the pool (`remote_connected_targets`); anything the
      // store marks connected that the backend no longer lists gets a silent
      // reconnect attempt rather than an immediate red lamp.
      void invoke<Array<[string, string]>>("remote_connected_targets")
        .then((targets) => {
          const live = new Set(targets.map(([p, h]) => `${p}${h}`));
          for (const [projectId, hostId] of stillConnected) {
            if (!live.has(`${projectId}${hostId}`)) {
              void silentReconnectDeadHost(projectId, hostId);
            }
          }
        })
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(id);
  }, []);
}
