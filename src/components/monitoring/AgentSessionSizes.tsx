import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { formatBytes, projectColor, sharePercent } from "../../lib/projects/diskUsage";
import { AGENT_CLI_ROWS } from "../../lib/agents/agentClis";
import { agentCliRowOf } from "../../lib/agents/autoTabName";
import { useTabsStore } from "../../stores/tabs";
import { useT } from "../../lib/i18n";
import { useDialogs } from "../common/PromptDialogs";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";

/**
 * The Disk Usage home screen's Agent sessions section, inside a project: how
 * much each agent CLI's saved sessions take in the project's agent homes
 * (`disk_usage_agent_sessions`, `services::agent_storage`), with a Delete per
 * CLI. Deleting is refused while a tab of that CLI is open in the project: the
 * CLI may be writing the very files.
 */

interface CliSessions {
  cli: string;
  bytes: number;
  files: number;
}

interface Props {
  projectId: string;
  /** A remote project's host, whose own agent sessions are not shown here. */
  remoteHost: string | null;
  visible: boolean;
}

function cliLabel(id: string): string {
  return AGENT_CLI_ROWS.find((row) => row.id === id)?.label ?? id;
}

export function AgentSessionSizes({ projectId, remoteHost, visible }: Props) {
  const t = useT();
  const { confirmAction, dialogs } = useDialogs();
  const [rows, setRows] = useState<CliSessions[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [freed, setFreed] = useState<{ cli: string; bytes: number } | null>(null);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    setError(null);
    invoke<CliSessions[]>("disk_usage_agent_sessions", { projectId })
      .then((next) => alive && setRows(next))
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [visible, projectId, epoch]);

  // Open tabs of each CLI in this project, by registry id.
  const tabs = useTabsStore((s) => s.tabs);
  const openByCli = useMemo(() => {
    const out = new Map<string, number>();
    for (const tab of tabs) {
      if ((tab.scope ?? projectId) !== projectId) continue;
      const id = agentCliRowOf(tab)?.id;
      if (id) out.set(id, (out.get(id) ?? 0) + 1);
    }
    return out;
  }, [tabs, projectId]);

  const remove = useCallback(
    async (row: CliSessions) => {
      const name = cliLabel(row.cli);
      const ok = await confirmAction({
        title: t("diskUsage.agentsConfirmTitle", { cli: name }),
        body: t("diskUsage.agentsConfirmBody", { cli: name, size: formatBytes(row.bytes) }),
        confirmLabel: t("diskUsage.agentsConfirm"),
        danger: true,
      });
      if (!ok) return;
      setBusy(row.cli);
      setError(null);
      try {
        const bytes = await invoke<number>("disk_usage_clear_agent_sessions", { projectId, cli: row.cli });
        setFreed({ cli: row.cli, bytes });
      } catch (e) {
        setError(String(e));
      } finally {
        setBusy(null);
        setEpoch((n) => n + 1);
      }
    },
    [confirmAction, projectId, t],
  );

  const total = rows?.reduce((sum, row) => sum + row.bytes, 0) ?? 0;
  const largest = rows?.[0]?.bytes ?? 0;

  return (
    <section className="du-projects" aria-labelledby="du-agents-title">
      <header className="du-projects-head">
        <h3 id="du-agents-title" className="du-projects-title">
          {t("diskUsage.agentsTitle")} <UntestedTag id="diskUsage.agentsTitle" />
        </h3>
        <span className="du-projects-summary">
          {rows === null
            ? t("diskUsage.projectsMeasuringOne")
            : rows.length > 0
              ? t("diskUsage.agentsTotal", { size: formatBytes(total) })
              : ""}
        </span>
        <button
          className="du-btn"
          onClick={() => setEpoch((n) => n + 1)}
          disabled={rows === null || busy !== null}
          title={t("diskUsage.agentsRefreshTitle")}
        >
          {t("diskUsage.projectsRefresh")}
        </button>
      </header>

      {error && <ErrorNote className="du-error" error={error} />}
      {freed && (
        <p className="du-agents-note">
          {t("diskUsage.agentsFreed", { cli: cliLabel(freed.cli), size: formatBytes(freed.bytes) })}
        </p>
      )}
      {remoteHost && <p className="du-agents-note">{t("diskUsage.agentsRemoteNote", { host: remoteHost })}</p>}
      {rows !== null && rows.length === 0 && <p className="du-agents-note">{t("diskUsage.agentsNone")}</p>}

      {rows !== null && rows.length > 0 && (
        <ol className="du-project-list">
          {rows.map((row, rank) => {
            const name = cliLabel(row.cli);
            const open = openByCli.get(row.cli) ?? 0;
            const color = projectColor(rank);
            return (
              <li key={row.cli} className="du-agent-row">
                <span className="du-project-swatch" style={{ background: color }} />
                <span className="du-project-text">
                  <span className="du-project-name">{name}</span>
                  <span className="du-project-path">
                    {t("diskUsage.agentsFiles", { count: row.files.toLocaleString() })}
                  </span>
                </span>
                <span className="du-project-bar">
                  <span
                    className="du-project-bar-fill"
                    style={{ width: `${sharePercent(row.bytes, largest)}%`, background: color }}
                  />
                </span>
                <span className="du-project-size">{formatBytes(row.bytes)}</span>
                <button
                  className="du-btn danger"
                  disabled={open > 0 || busy !== null}
                  onClick={() => void remove(row)}
                  title={
                    open > 0
                      ? t("diskUsage.agentsCloseTabsFirst", { cli: name, count: open.toLocaleString() })
                      : t("diskUsage.agentsDeleteTitle", { cli: name })
                  }
                >
                  {busy === row.cli ? t("diskUsage.agentsDeleting") : t("diskUsage.agentsDelete")}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {dialogs}
    </section>
  );
}
