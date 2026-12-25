import { useEffect, useState } from "react";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { api, type ProjectRow } from "../../api";
import { readOrder } from "../../prefs";
import { isFavorite, isHidden, readProjectSorting } from "../../projectGroups";
import { arrangeProjects, scopeCaption } from "../../projectOrder";
import { OptionSheet } from "../OptionSheet";

/** The projects a new agent can be started in, in this phone's own order with
 * the favourites first. The assistant and the root console are no projects to
 * pick, and a hidden one stays hidden. */
export function pickableProjects(rows: readonly ProjectRow[]): ProjectRow[] {
  const sorting = readProjectSorting();
  const listed = arrangeProjects(
    rows.filter((row) => row.kind !== "assistant" && row.kind !== "root" && !isHidden(sorting, row.id)),
    (row) => row.id,
    readOrder("projectOrder"),
  );
  return [...listed.filter((row) => isFavorite(sorting, row.id)), ...listed.filter((row) => !isFavorite(sorting, row.id))];
}

/**
 * New agent's first step under Lantern: which project. The second is the
 * project screen's own sheet (`newAgentRequest.ts`), so agents, modes and the
 * rest are listed in one place.
 */
export function NewAgentSheet({ onPick, onClose }: { onPick: (projectId: string) => void; onClose: () => void }) {
  const t = useT();
  const [rows, setRows] = useState<ProjectRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ projects: ProjectRow[] }>("/api/v1/projects?view=active", { signal: controller.signal })
      .then((body) => setRows(pickableProjects(body.projects)))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  return <OptionSheet
    title={t("mobile.newAgent.pick")}
    options={(rows ?? []).map((row) => ({ key: row.id, label: row.label, description: scopeCaption(row), current: false, more: true }))}
    waiting={t(failed ? "mobile.newAgent.failed" : rows ? "mobile.newAgent.none" : "mobile.newAgent.loading")}
    busy={false}
    onPick={onPick}
    onClose={onClose}
  >{isUntested("mobile.newAgent") && <p className="sheet-note"><span className="untested">{t("mobile.newTab.untested")}</span></p>}</OptionSheet>;
}
