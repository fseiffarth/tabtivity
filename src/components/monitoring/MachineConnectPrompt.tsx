import { useState } from "react";
import { useT } from "../../lib/i18n";
import { openConnectionInRoot } from "../../lib/remote/remoteConnect";
import { loginDedupeKey, sshLogin } from "../../lib/remote/loginTarget";
import { useGlobalMachineMonitorStore } from "../../stores/remote/globalMachineMonitor";
import { useGlobalMachinesStore } from "../../stores/remote/globalMachines";
import type { GlobalMachine } from "../../types";
import { ErrorNote } from "../common/ErrorNote";
import { PasswordInput } from "../common/PasswordInput";
import { UntestedTag } from "../common/UntestedTag";

/**
 * The Connect button of a global machine's system monitor while the machine is
 * off. The store's own `connect`, the call the Machines row makes: it counts as a
 * gesture, so it also works on a machine tagged HPC, and it owns the lamp and the
 * host-key question. A failed login asks for the password here, or hands over to
 * a root-terminal login for a host a password can't reach.
 */
export function MachineConnectPrompt({ machine }: { machine: GlobalMachine }) {
  const t = useT();
  const status = useGlobalMachinesStore((s) => s.status[machine.id] ?? "off");
  const error = useGlobalMachinesStore((s) => s.errors[machine.id]);
  const connect = useGlobalMachinesStore((s) => s.connect);
  const [password, setPassword] = useState("");
  // Kept through the retry itself, so the field does not vanish under the user.
  const [asked, setAsked] = useState(status === "error");
  const connecting = status === "connecting";
  const needsLogin = status === "error" || (asked && connecting);

  const submit = () => {
    if (connecting) return;
    setAsked(needsLogin);
    void connect(machine.id, password || undefined);
  };

  const loginInTerminal = () => {
    const login = sshLogin(machine.user, machine.host, machine.port);
    openConnectionInRoot({
      label: `ssh · ${machine.user ? `${machine.user}@` : ""}${machine.host}`,
      login,
      dedupeKey: loginDedupeKey(login),
    });
    // The login tab opens in the root console, which this dialog would cover.
    useGlobalMachineMonitorStore.getState().close();
  };

  return (
    <form
      className="sysmon-connect"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {needsLogin && (
        <>
          {error && !connecting && <ErrorNote className="sysmon-connect-error" role="alert" error={error} />}
          <PasswordInput
            placeholder={t("machines.sshPasswordPlaceholder")}
            aria-label={t("machines.sshPasswordPlaceholder")}
            value={password}
            autoComplete="off"
            disabled={connecting}
            onChange={(e) => setPassword(e.target.value)}
          />
        </>
      )}
      <div className="sysmon-connect-actions">
        <button type="submit" className="btn-primary" disabled={connecting}>
          {t(connecting ? "machinesView.connecting" : "common.connect")}
        </button>
        {needsLogin && (
          <button
            type="button"
            className="settings-btn"
            disabled={connecting}
            title={t("sysmon.loginInTerminalTitle")}
            onClick={loginInTerminal}
          >
            {t("machines.loginInTerminal")}
          </button>
        )}
        <UntestedTag id="systemMonitorPane.connect" />
      </div>
    </form>
  );
}
