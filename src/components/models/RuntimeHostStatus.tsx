import { useState } from "react";
import type { LocalRuntimeInfo, RemoteRuntimeHost, RuntimeHostInfo } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import {
  clearRuntimeKey,
  closeRuntimeTunnel,
  hostStateKey,
  openRuntimeTunnel,
  setRuntimeListenerUid,
} from "../../lib/agents/localRuntimes";
import { confirmRuntimeTunnel } from "../../lib/agents/runtimeTunnelConfirm";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { UntestedTag } from "../common/UntestedTag";
import { hostErrorText, MachineConnectButton, RuntimeKeyField } from "./RuntimeHostControls";

type TFn = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** The status line of a runtime on a connected machine, one per `host.state`
 *  (`docs/remote_runtime_chat_plan_part3.md` §B.2). */
export function hostStateSentence(host: RuntimeHostInfo, t: TFn): string {
  return t(hostStateKey(host.state), {
    machine: host.label,
    port: host.remotePort,
    account: host.note?.account ?? String(host.note?.uid ?? ""),
  });
}

/** The machine of a runtime as its Connect… action needs it, by ids: a
 *  Machines entry's row from `remote_runtime_hosts` (for whether it is
 *  connected), a project host built from `HostInfo.source`'s own ids. */
export function hostRowOf(host: RuntimeHostInfo, rows: RemoteRuntimeHost[]): RemoteRuntimeHost | undefined {
  const source = host.source;
  if (source.kind === "global_machine") {
    return rows.find((r) => r.source === "machine" && r.machineId === source.id);
  }
  const row = rows.find((r) => r.source === "project" && r.projectId === source.projectId && (r.hostId ?? "primary") === source.hostId);
  return (
    row ?? {
      source: "project",
      projectId: source.projectId,
      hostId: source.hostId,
      label: host.label,
      connected: host.state !== "host_disconnected",
      hasRuntime: true,
    }
  );
}

/**
 * The status rows of a runtime on a connected machine in its Models view tab:
 * the state line and its one action — Connect… (the machine), Connect tunnel,
 * Use this account's server, Refresh, Disconnect — and the key field
 * (`needs_key`, and to change or remove the key once up). Every action is a
 * click; the first forward of the session asks first.
 */
export function RuntimeHostStatus({ runtime, onUp }: { runtime: LocalRuntimeInfo; onUp: () => void }) {
  const t = useT();
  const host = runtime.host!;
  const upsert = useLocalRuntimesStore((s) => s.upsert);
  const refresh = useLocalRuntimesStore((s) => s.refresh);
  const rows = useLocalRuntimesStore((s) => s.hosts);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(hostErrorText(err, t));
    } finally {
      setBusy(false);
    }
  };

  /** Connect tunnel (and every retry of the open): asks once per session. */
  const openTunnel = () =>
    run(async () => {
      if (!(await confirmRuntimeTunnel(runtime.id, { host: host.label, port: host.remotePort }))) return;
      const answer = await openRuntimeTunnel(runtime.id);
      upsert(answer.runtime);
      if (answer.problem) setError(hostErrorText(answer.problem, t));
      if (answer.runtime.host?.state === "ok") onUp();
    });

  const disconnect = () =>
    run(async () => {
      await closeRuntimeTunnel(runtime.id);
      await refresh();
    });

  const acceptAccount = () =>
    run(async () => {
      const uid = host.note?.uid;
      if (uid === undefined) return;
      await setRuntimeListenerUid(runtime.id, uid);
      if (!(await confirmRuntimeTunnel(runtime.id, { host: host.label, port: host.remotePort }))) {
        await refresh();
        return;
      }
      const answer = await openRuntimeTunnel(runtime.id);
      upsert(answer.runtime);
      if (answer.problem) setError(hostErrorText(answer.problem, t));
      if (answer.runtime.host?.state === "ok") onUp();
    });

  const removeKey = () =>
    run(async () => {
      await clearRuntimeKey(runtime.id);
      await refresh();
    });

  const machineRow = hostRowOf(host, rows);
  const action = (() => {
    switch (host.state) {
      case "unsupported_os":
        return null;
      case "host_disconnected":
        return machineRow ? (
          <MachineConnectButton host={machineRow} onConnected={() => void refresh()} />
        ) : null;
      case "tunnel_down":
        return (
          <button type="button" className="settings-btn sm" disabled={busy} onClick={() => void openTunnel()}>
            {t("localRuntime.connectTunnel")}
          </button>
        );
      case "listener_refused":
        return (
          <>
            {host.note && (
              <button type="button" className="settings-btn sm" disabled={busy} onClick={() => void acceptAccount()}>
                {t("localRuntime.useAccount")}
              </button>
            )}
            <button type="button" className="settings-btn sm" disabled={busy} onClick={() => void openTunnel()}>
              {t("ollama.refresh")}
            </button>
          </>
        );
      case "owner_unknown":
      case "not_answering":
        return (
          <button type="button" className="settings-btn sm" disabled={busy} onClick={() => void openTunnel()}>
            {t("ollama.refresh")}
          </button>
        );
      case "needs_key":
        return null;
      case "ok":
        return (
          <button type="button" className="settings-btn sm" disabled={busy} onClick={() => void disconnect()}>
            {t("localRuntime.disconnect")}
          </button>
        );
    }
  })();

  return (
    <>
      <div className="settings-card-row">
        <span>{t("localRuntime.state")}</span>
        <span role="status" data-host-state={host.state}>
          {host.state === "ok"
            ? t("localRuntime.status.onHost", { machine: host.label, port: host.remotePort })
            : hostStateSentence(host, t)}
        </span>
        <UntestedTag id="localRuntime.hostStatus" />
      </div>
      {action && <div className="settings-card-row runtime-actions">{action}</div>}
      {(host.state === "needs_key" || host.state === "ok") && (
        <div className="settings-card-row runtime-host-key-row">
          <RuntimeKeyField
            runtime={runtime}
            onAnswer={(answer) => {
              if (answer.runtime.host?.state === "ok") onUp();
            }}
          />
          {host.hasKey && (
            <button type="button" className="btn-quiet" disabled={busy} onClick={() => void removeKey()}>
              {t("localRuntime.host.keyRemove")}
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="project-dialog-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
