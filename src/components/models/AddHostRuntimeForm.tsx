import { useEffect, useRef, useState } from "react";
import type { LocalRuntimeInfo, RemoteRuntimeHost, RuntimeMachine } from "../../types";
import { useT } from "../../lib/i18n";
import { addRemoteRuntime, machineOf, setRuntimeKey, VLLM_PORT } from "../../lib/agents/localRuntimes";
import { confirmRuntimeTunnel, rememberTunnelConfirmed } from "../../lib/agents/runtimeTunnelConfirm";
import { PORT_FORWARD_SUPPORTED } from "../../lib/remote/portForward";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { Dropdown } from "../common/Dropdown";
import { hostErrorText, MachineConnectButton } from "./RuntimeHostControls";
import { isServerClient } from "../../lib/transport/linkState";

/** The servers the machine mode offers. Both are saved as `openai_compat`. */
export type HostServer = "vllm" | "other";

/** The port a server is suggested with while the user has not typed one. */
export const SERVER_PORT: Record<HostServer, number | null> = { vllm: VLLM_PORT, other: null };

/** One row's key in the machine dropdown. */
export function hostRowKey(h: RemoteRuntimeHost): string {
  return h.source === "machine" ? `m:${h.machineId ?? ""}` : `p:${h.projectId ?? ""}/${h.hostId ?? ""}`;
}

function sameMachine(h: RemoteRuntimeHost, m: RuntimeMachine): boolean {
  if (m.source === "machine") return h.source === "machine" && h.machineId === m.machineId;
  return h.source === "project" && h.projectId === m.projectId && (h.hostId ?? "primary") === (m.hostId ?? "primary");
}

/**
 * The Add dialog on **a connected machine** (`docs/remote_runtime_chat_plan_part3.md`
 * §B.1): the machine (`remote_runtime_hosts`; one that is not connected has a
 * Connect action), the server (vLLM · other OpenAI-compatible), its port on the
 * machine's loopback, the optional server account and key, a name, and the
 * standing disclosure line.
 *
 * Add = save, connect and list (U10): the first-forward question
 * (`lib/agents/runtimeTunnelConfirm`), then `add_remote_runtime`, then
 * `set_runtime_key` when a key was typed. The record is kept even when the
 * open fails: its tab's status line says why. Only ids and numbers cross —
 * never an address, a host name or a URL.
 */
export function AddHostRuntimeForm({
  initialMachine,
  onClose,
  onAdded,
}: {
  initialMachine?: RuntimeMachine;
  onClose: () => void;
  onAdded: (runtime: LocalRuntimeInfo) => void;
}) {
  const t = useT();
  const hosts = useLocalRuntimesStore((s) => s.hosts);
  const refreshHosts = useLocalRuntimesStore((s) => s.refreshHosts);
  const upsert = useLocalRuntimesStore((s) => s.upsert);
  const [picked, setPicked] = useState<string | null>(null);
  const [server, setServer] = useState<HostServer>("vllm");
  const [port, setPort] = useState(String(VLLM_PORT));
  const portEdited = useRef(false);
  const [uid, setUid] = useState("");
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The machines, read as the form opens (registries and the pool, nothing dialled).
  useEffect(() => {
    void refreshHosts();
  }, [refreshHosts]);

  const preselected = initialMachine ? hosts.find((h) => sameMachine(h, initialMachine)) : undefined;
  const host = hosts.find((h) => hostRowKey(h) === picked) ?? preselected ?? hosts[0];
  const machine = host ? machineOf(host) : null;
  const serverLabel = server === "vllm" ? t("localRuntime.server.vllm") : t("localRuntime.server.other");
  const portNum = /^\d{1,5}$/u.test(port.trim()) ? Number(port.trim()) : NaN;
  const portOk = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
  const uidNum = uid.trim() === "" ? null : /^\d{1,10}$/u.test(uid.trim()) ? Number(uid.trim()) : NaN;
  const uidOk = uidNum === null || Number.isInteger(uidNum);
  const canAdd = PORT_FORWARD_SUPPORTED && !!host?.connected && !!machine && portOk && uidOk && !adding;

  const pickServer = (next: HostServer) => {
    setServer(next);
    if (!portEdited.current) setPort(SERVER_PORT[next] === null ? "" : String(SERVER_PORT[next]));
  };

  const doAdd = async () => {
    if (!host || !machine || !canAdd) return;
    setAdding(true);
    setError(null);
    try {
      if (!(await confirmRuntimeTunnel(null, { host: host.label, port: portNum }))) {
        setAdding(false);
        return;
      }
      const answer = await addRemoteRuntime({
        kind: "openai_compat",
        machine,
        remotePort: portNum,
        label: name.trim() || t("localRuntime.host.defaultName", { server: serverLabel, machine: host.label }),
        remoteListenerUid: uidNum,
      });
      rememberTunnelConfirmed(answer.runtime.id);
      let info = answer.runtime;
      upsert(info);
      if (key.trim()) {
        // The key is saved even when the open failed; the status line tells the rest.
        try {
          info = (await setRuntimeKey(info.id, key.trim())).runtime;
          upsert(info);
        } catch {
          // The runtime exists; its key field is on its tab.
        }
      }
      void refreshHosts();
      onAdded(info);
    } catch (err) {
      setError(hostErrorText(err, t));
      setAdding(false);
    }
  };

  if (!PORT_FORWARD_SUPPORTED) {
    return (
      <>
        <p className="settings-help">{t(isServerClient() ? "portForward.error.browser" : "localRuntime.status.unsupportedOs")}</p>
        <div className="project-dialog-actions">
          <button type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <label>
        {t("localRuntime.host.label")}
        {hosts.length === 0 ? (
          <p className="settings-help">{t("localRuntime.host.none")}</p>
        ) : (
          <Dropdown
            value={host ? hostRowKey(host) : ""}
            ariaLabel={t("localRuntime.host.label")}
            options={hosts.map((h) => ({
              value: hostRowKey(h),
              label: h.connected ? h.label : t("localRuntime.host.optionOff", { machine: h.label }),
            }))}
            disabled={adding}
            onChange={(v) => setPicked(v)}
          />
        )}
      </label>
      {host && !host.connected && (
        <div className="runtime-host-offline">
          <p className="settings-help">{t("localRuntime.host.connectFirst", { machine: host.label })}</p>
          <MachineConnectButton host={host} />
        </div>
      )}
      <div className="runtime-add-where">
        <span>{t("localRuntime.host.server")}</span>
        <div className="seg" role="group" aria-label={t("localRuntime.host.server")}>
          {(["vllm", "other"] as const).map((s) => (
            <button
              key={s}
              type="button"
              className={server === s ? "active" : ""}
              aria-pressed={server === s}
              disabled={adding}
              onClick={() => pickServer(s)}
            >
              {s === "vllm" ? t("localRuntime.server.vllm") : t("localRuntime.server.other")}
            </button>
          ))}
        </div>
      </div>
      <label>
        {t("localRuntime.host.port")}
        <input
          type="text"
          inputMode="numeric"
          value={port}
          disabled={adding}
          maxLength={5}
          onChange={(e) => {
            portEdited.current = true;
            setPort(e.target.value);
          }}
        />
      </label>
      {host && <p className="settings-help">{t("localRuntime.host.loopbackOnly", { machine: host.label })}</p>}
      <label>
        {t("localRuntime.host.account")}
        <input
          type="text"
          inputMode="numeric"
          value={uid}
          disabled={adding}
          maxLength={10}
          placeholder={t("localRuntime.host.accountPlaceholder")}
          onChange={(e) => setUid(e.target.value)}
        />
      </label>
      <label>
        {t("localRuntime.host.key")}
        <input
          type="password"
          value={key}
          autoComplete="off"
          spellCheck={false}
          disabled={adding}
          maxLength={512}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <label>
        {t("localRuntime.add.name")}
        <input
          type="text"
          value={name}
          disabled={adding}
          maxLength={48}
          placeholder={host ? t("localRuntime.host.defaultName", { server: serverLabel, machine: host.label }) : ""}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {host && <p className="settings-help">{t("localRuntime.host.disclosure", { machine: host.label })}</p>}
      {server === "vllm" && <p className="settings-help">{t("localRuntime.host.vllmHint")}</p>}
      {error && (
        <p className="project-dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="project-dialog-actions">
        <button type="button" onClick={onClose} disabled={adding}>
          {t("common.cancel")}
        </button>
        <button type="button" className="btn-primary" disabled={!canAdd} onClick={() => void doAdd()}>
          {adding ? t("localRuntime.host.adding") : t("common.add")}
        </button>
      </div>
    </>
  );
}
