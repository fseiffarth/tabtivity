import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { installFenceRefusal } from "../../lib/agents/agentFence";
import { runInstallInTab, type InstallShellKind } from "../../lib/installCommand";
import { useT } from "../../lib/i18n";
import { ErrorNote } from "./ErrorNote";
import { UntestedTag } from "./UntestedTag";

/**
 * The failure line of an agent CLI's install, update or removal. An ordinary
 * failure is the shared `ErrorNote`. The install sandbox's refusal (the
 * backend's error starts with `INSTALL_FENCE_UNAVAILABLE`: no bubblewrap or
 * `sandbox-exec`) shows its reason, what the alternative means, and **Run in a
 * terminal tab**: `agent_install_terminal_command` builds the install line
 * with the install home's environment and `runInstallInTab` types it into a
 * root terminal, where it runs in view with the user's own rights. There is
 * no silent fallback and no "run anyway": this click is the only way past.
 */
export function InstallError({
  error,
  agentId,
  label,
  shellKind,
  action = "install",
  className = "project-dialog-error",
  plain = false,
  onOpened,
}: {
  error: string;
  /** The registry id of the CLI the run was for. */
  agentId: string;
  label: string;
  shellKind: InstallShellKind;
  /** `"remove"` runs the npm removal instead of the install or update. */
  action?: "install" | "remove";
  className?: string;
  /** An ordinary failure as the raw text in a plain element, not `ErrorNote`. */
  plain?: boolean;
  /** After the terminal tab was opened (the intro wizard steps aside). */
  onOpened?: () => void;
}) {
  const t = useT();
  const [failure, setFailure] = useState<string | null>(null);
  const reason = installFenceRefusal(error);
  if (reason === null) {
    return plain ? <div className={className}>{error}</div> : <ErrorNote className={className} error={error} role="alert" />;
  }

  const open = async () => {
    setFailure(null);
    try {
      const command = await invoke<string>("agent_install_terminal_command", {
        id: agentId,
        action: action === "remove" ? "remove" : null,
      });
      runInstallInTab(
        t(action === "remove" ? "install.removeTabLabel" : "install.agentTabLabel", { label }),
        command,
        shellKind,
      );
      onOpened?.();
    } catch (e) {
      setFailure(t("installFence.openFailed", { error: String(e) }));
    }
  };

  return (
    <div role="alert">
      <div className={className}>{reason}</div>
      <p className="settings-help">{t("installFence.help")}</p>
      <div className="ollama-install-cmd-row">
        <button type="button" className="settings-btn sm" onClick={() => void open()}>
          {t("installFence.runInTab")}
        </button>
        <UntestedTag id="installFence.refusal" />
      </div>
      {failure && <div className={className}>{failure}</div>}
    </div>
  );
}
