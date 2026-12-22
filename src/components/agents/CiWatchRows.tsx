import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { GIT_PUSH_MCP_CHANGED } from "../../lib/ciAutopilot";
import { useT } from "../../lib/i18n";
import type { GitCiWatch } from "../../types";
import { UntestedTag } from "../common/UntestedTag";

/** The CI runs a project's tabs are waiting on, and the ones that ended (the
 *  morning summary). Re-read on the git lane's change event. */
export function CiWatchRows({ projectId }: { projectId: string }) {
  const t = useT();
  const [rows, setRows] = useState<GitCiWatch[]>([]);
  const [error, setError] = useState("");
  const refresh = useCallback(() => {
    void invoke<GitCiWatch[]>("git_ci_watches", { projectId })
      .then((list) => setRows(Array.isArray(list) ? list : [])).catch(() => setRows([]));
  }, [projectId]);
  useEffect(() => {
    refresh();
    return subscribeTauri(() => listen(GIT_PUSH_MCP_CHANGED, refresh));
  }, [refresh]);
  const cancel = (id: string) => {
    setError("");
    void invoke<GitCiWatch>("git_ci_watch_cancel", { id })
      .then((next) => { if (next?.id) setRows((prev) => prev.map((row) => (row.id === next.id ? next : row))); })
      .catch((cause) => setError(String(cause)));
  };
  return <>
    {rows.map((row) => <div key={row.id} className="git-push-proposal-head" data-status={row.status} onClick={(event) => event.stopPropagation()}>
      <span>{t(`ciAutopilot.watch.${row.status}`, { run: row.run })}</span>
      <small className="git-push-proposal-sha">{row.sha.slice(0, 7)}</small>
      {row.woke && <small>{t("ciAutopilot.woke")}</small>}
      {row.status === "watching" && <button className="settings-btn sm" type="button" onClick={() => cancel(row.id)}>{t("ciAutopilot.cancel")}</button>}
      <UntestedTag id="gitPushMcp.ciWatch" />
    </div>)}
    {error && <small role="alert">{error}</small>}
  </>;
}
