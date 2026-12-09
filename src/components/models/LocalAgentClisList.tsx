import { useT } from "../../lib/i18n";
import { InstallError } from "../common/InstallError";
import { UntestedTag } from "../common/UntestedTag";
import type { LocalAgentClis } from "./useLocalAgentClis";

/**
 * Every agent CLI that can drive a local model, one row each: its name,
 * whether it is installed, and Install (the Manage CLIs installer, run in the
 * install sandbox), with the live log and the failure under the row. The one
 * list the Ollama panel and the intro's local-models page share; Mistral Vibe
 * is a row among the others, not a card of its own.
 */
export function LocalAgentClisList({
  clis,
  onOpened,
}: {
  clis: LocalAgentClis;
  /** After a terminal tab was opened for a refused install (the intro steps aside). */
  onOpened?: () => void;
}) {
  const t = useT();
  const { rows, installer, install } = clis;
  return (
    <div className="local-agent-clis">
      <div className="settings-subheader">
        {t("localClis.title")} <UntestedTag id="localClis.list" />
      </div>
      <p className="settings-help">{t("localClis.help")}</p>
      {rows === null && <p className="settings-help">{t("localClis.checking")}</p>}
      {rows?.map((row) => {
        const running = installer.installing === row.id;
        const log = installer.logs[row.id];
        const error = installer.errors[row.id];
        return (
          <div key={row.id} className="local-agent-cli" data-agent={row.id}>
            <div className="ollama-runtime-row">
              <span className="ollama-runtime-name">{row.label}</span>
              <span className="local-agent-cli-state">
                <span className={`ollama-runtime-state${row.installed ? " ok" : ""}`}>
                  {row.installed ? t("agents.installed") : t("agents.notInstalled")}
                </span>
                {!row.installed && (
                  <button
                    type="button"
                    className="ollama-action-btn primary"
                    disabled={installer.installing !== null}
                    onClick={() => void install(row.id)}
                  >
                    {running ? t("agents.installing") : t("agents.installLabel", { label: row.label })}
                  </button>
                )}
              </span>
            </div>
            {running && !installer.elsewhere.has(row.id) && (
              <p className="settings-help">{t("agents.runningInstaller")}</p>
            )}
            {!row.installed && log && (
              <pre className="ollama-install-log" ref={running ? installer.logRef : undefined} role="log">
                {log}
              </pre>
            )}
            {!row.installed && error && !running && (
              <InstallError
                error={error}
                agentId={row.id}
                label={row.label}
                shellKind={row.shellKind}
                onOpened={onOpened}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
