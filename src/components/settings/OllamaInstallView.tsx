import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SettingsCard, SettingsHeader, SettingsSection } from "../layout/settingsUi";
import { runInstallInTab } from "../../lib/installCommand";
import { IS_HOST_MAC, IS_HOST_WINDOWS } from "../../lib/platform";
import { runWithProgress } from "../../lib/runWithProgress";
import { useT } from "../../lib/i18n";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";
import { LocalAgentClisList } from "../models/LocalAgentClisList";
import type { useLocalAgentClis } from "../models/useLocalAgentClis";

/** OS-dependent Ollama install guidance (mirrors backend `OllamaInstallStrategy`). */
export interface OllamaInstallStrategy {
  os: string; // "windows" | "macos" | "linux" | "unknown"
  command: string;
  auto: boolean;
  download_url: string;
}

// Shown before the OS-specific strategy loads from the backend. The real
// command comes from `ollama_install_strategy` (winget on Windows, the install
// script on Linux/macOS).
const OLLAMA_INSTALL_CMD_FALLBACK = "curl -fsSL https://ollama.com/install.sh | sh";
const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";

/** How often a Linux install in a terminal tab is looked for. */
export const OLLAMA_INSTALL_POLL_MS = 3000;
/** Looks at an installed Ollama whose server stays silent before moving on
 *  (two minutes): a system without systemd has none until it is started. */
const SERVER_WAIT_POLLS = 40;

/**
 * Settings / Models → Ollama while Ollama is not installed.
 *
 * Linux installs with `install.sh`, which needs `sudo` and so a terminal: the
 * button opens a tab and runs it, and this screen looks for the result while it
 * is up. The binary lands before the script has set its service up, so the
 * screen leaves once the server answers, and starts no server of its own that
 * would take the service's port. Windows and macOS install headless.
 */
export function OllamaInstallView({
  strategy,
  localClis,
  onBack,
  onClose,
  onInstalled,
}: {
  strategy: OllamaInstallStrategy | null;
  localClis: ReturnType<typeof useLocalAgentClis>;
  onBack?: () => void;
  onClose?: () => void;
  /** Ollama is there now; `startServer` when nothing else will start it. */
  onInstalled: (startServer: boolean) => void;
}) {
  const t = useT();
  const [installing, setInstalling] = useState(false);
  const [installLog, setInstallLog] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inTerminal, setInTerminal] = useState(false);
  const installLogRef = useRef<HTMLPreElement>(null);

  const installCmd = strategy?.command ?? OLLAMA_INSTALL_CMD_FALLBACK;
  const downloadUrl = strategy?.download_url ?? OLLAMA_DOWNLOAD_URL;
  const isWindows = strategy ? strategy.os === "windows" : IS_HOST_WINDOWS;
  const isLinux = strategy ? strategy.os === "linux" : !IS_HOST_WINDOWS && !IS_HOST_MAC;

  const done = useRef(onInstalled);
  done.current = onInstalled;
  useEffect(() => {
    if (!isLinux) return;
    let alive = true;
    let timer = 0;
    let silent = 0;
    const look = async () => {
      const ok = await invoke<boolean>("ollama_is_installed").catch(() => false);
      const up =
        ok &&
        (await invoke("list_ollama_models_detailed").then(
          () => true,
          () => ++silent >= SERVER_WAIT_POLLS,
        ));
      if (!alive) return;
      if (up) done.current(false);
      else timer = window.setTimeout(() => void look(), OLLAMA_INSTALL_POLL_MS);
    };
    timer = window.setTimeout(() => void look(), OLLAMA_INSTALL_POLL_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [isLinux]);

  const install = async () => {
    if (isLinux) {
      setInTerminal(true);
      setError(null);
      runInstallInTab(t("install.ollamaTabLabel"), installCmd, "bash");
      return;
    }
    setInstalling(true);
    setError(null);
    setInstallLog("");
    try {
      // Stream the installer's output line-by-line so the user sees live progress.
      await runWithProgress<{ line: string }, string>(
        "ollama-install-progress",
        (p) => setInstallLog((prev) => (prev ? `${prev}\n${p.line}` : p.line)),
        () => invoke<string>("install_ollama"),
      );
      onInstalled(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setInstalling(false);
    }
  };

  // Keep the live install log pinned to the latest line.
  useEffect(() => {
    const el = installLogRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [installLog]);

  const recheck = async () => {
    const ok = await invoke<boolean>("ollama_is_installed").catch(() => false);
    if (ok) onInstalled(true);
    else setError(t("ollama.stillNotDetected"));
  };

  return (
    <>
      <SettingsHeader title={t("ollama.installTitle")} onBack={onBack} onClose={onClose} />
      <div className="dialog-scroll">
        <p className="settings-help">{t("ollama.notInstalledHelp")}</p>

        <SettingsSection
          title={t("ollama.automaticInstall")}
          help={
            isLinux
              ? t("ollama.autoInstallHelpLinux")
              : isWindows
                ? t("ollama.autoInstallHelpWindows")
                : t("ollama.autoInstallHelpOther")
          }
        />
        {isLinux && <code className="ollama-install-cmd">{installCmd}</code>}
        <div className="ollama-install-cmd-row">
          <button
            type="button"
            className="ollama-action-btn primary"
            disabled={installing}
            onClick={() => void install()}
          >
            {installing ? t("ollama.installingEllipsis") : t("ollama.installBtn")}
          </button>
          {isLinux && <UntestedTag id="ollama.installInTerminal" />}
          {installing && <span className="ollama-status-text">{t("ollama.runningInstaller")}</span>}
          {isLinux && inTerminal && (
            <span className="ollama-status-text" role="status">{t("ollama.waitingForInstall")}</span>
          )}
        </div>

        {error && <ErrorNote className="project-dialog-error" error={error} />}
        {installLog !== null && (
          <pre className="ollama-install-log" ref={installLogRef}>
            {installLog || t("ollama.startingEllipsis")}
          </pre>
        )}

        {isLinux ? (
          <p className="settings-help">
            {t("ollama.alsoDownloadFrom")} <code>{downloadUrl}</code>.
          </p>
        ) : (
          <>
            <div className="settings-section-title">{t("ollama.installInTerminalTitle")}</div>
            <ol className="ollama-install-steps">
              <li>
                {t("ollama.runInstallerNewPre")}{" "}
                {isWindows ? "PowerShell" : "terminal"} {t("ollama.runInstallerNewPost")}
                <div className="ollama-install-cmd-row">
                  <code className="ollama-install-cmd">{installCmd}</code>
                  <button
                    type="button"
                    className="ollama-action-btn primary"
                    onClick={() =>
                      runInstallInTab(t("install.ollamaTabLabel"), installCmd, isWindows ? "default" : "bash")
                    }
                  >
                    {t("ollama.runInTerminal")}
                  </button>
                </div>
                <span className="settings-help">
                  {t("ollama.alsoDownloadFrom")}{" "}
                  <code>{downloadUrl}</code>.
                </span>
              </li>
              <li>
                {isWindows ? t("ollama.approveUacPrompt") : t("ollama.enterPasswordSudo")}
              </li>
              <li>
                {t("ollama.onceFinishedClickPre")} <strong>{t("common.recheck")}</strong>{" "}
                {t("ollama.onceFinishedClickPost")}
              </li>
            </ol>
          </>
        )}
        <button
          type="button"
          className="ollama-action-btn"
          disabled={installing}
          onClick={() => void recheck()}
        >
          {t("common.recheck")}
        </button>

        <SettingsCard>
          <LocalAgentClisList clis={localClis} />
        </SettingsCard>
      </div>
    </>
  );
}
