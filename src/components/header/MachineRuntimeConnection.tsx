import { useEffect, useState } from "react";
import { useT } from "../../lib/i18n";
import { useOtherRuntimes } from "../../lib/agents/otherRuntimes";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { useMachineConnectionsStore } from "../../stores/remote/machineConnections";
import { UntestedTag } from "../common/UntestedTag";
import { hostErrorText, MachineConnectButton } from "../models/RuntimeHostControls";
import { isServerClient } from "../../lib/transport/linkState";

/**
 * A Machines entry's **machine connection** (`stores/remote/machineConnections`):
 * the pooled master that carries the tunnels of the saved runtimes naming it,
 * separate from the entry's login lamp. Shown only for an entry a runtime
 * names: a lamp, and Connect (the click, `background: false`) or Disconnect.
 * With the other runtimes switched off only a live connection shows, to end it.
 */
export function MachineRuntimeConnection({ machineId, label }: { machineId: string; label: string }) {
  const t = useT();
  const named = useLocalRuntimesStore((s) =>
    s.runtimes.some((r) => r.host?.source.kind === "global_machine" && r.host.source.id === machineId),
  );
  const runtimesOn = useOtherRuntimes();
  const live = useMachineConnectionsStore((s) => s.ids.includes(machineId));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (named) void useMachineConnectionsStore.getState().refresh();
  }, [named]);

  // `off` on a server: the tunnel would listen on the server's own loopback.
  if (isServerClient() || !named || (!runtimesOn && !live)) return null;

  const disconnect = async () => {
    setError(null);
    try {
      await useMachineConnectionsStore.getState().close(machineId);
    } catch (err) {
      setError(hostErrorText(err, t));
    }
  };

  return (
    <div className="machines-runtime-conn" onClick={(e) => e.stopPropagation()}>
      <span className={`local-model-lamp${live ? "" : " is-unknown"}`} aria-hidden="true" />
      <span title={t("machineConnection.title")}>
        {live ? t("machineConnection.on") : t("machineConnection.off")}
      </span>
      {live ? (
        <button type="button" className="settings-btn sm" onClick={() => void disconnect()}>
          {t("localRuntime.disconnect")}
        </button>
      ) : (
        <MachineConnectButton
          host={{ source: "machine", machineId, label, connected: false, hasRuntime: true }}
          onConnected={() => void useLocalRuntimesStore.getState().refresh()}
        />
      )}
      {live && <UntestedTag id="localRuntime.machineConnect" />}
      {error && <div className="vpn-indicator-error machines-row-error">{error}</div>}
    </div>
  );
}
