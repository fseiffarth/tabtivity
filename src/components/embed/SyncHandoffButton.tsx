import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../lib/i18n";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, effectiveTabLocation, type TabEntry } from "../../stores/tabs";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { isPromptTargetTab } from "../agents/promptTarget";
import { newAgentTabForDraft, promptChartNewTabAgent } from "../../lib/agents/prompt/newTab";
import { AGENT_ITEMS, customAgentToItem } from "../../lib/tabs/newTabItems";
import { isHostPinned } from "../../lib/projectTabHost";
import { resolveProjectDirectory } from "../../types";
import type { HandoffFile } from "../../lib/viewers/syncHandoff";
import { DialogShell } from "../common/PromptDialogs";
import { Dropdown } from "../common/Dropdown";
import { UntestedTag } from "../common/UntestedTag";
import { useAddTabMenuData } from "../tabs/useAddTabMenuData";
import { isServerClient } from "../../lib/transport/linkState";

/** What the backend answers (`services::sync_handoff::HandoffExport`). */
export interface HandoffExport {
  id: string;
  agentDir: string;
  fileCount: number;
}

const EMPTY_TABS: TabEntry[] = [];

/**
 * "Hand to an agent": export the conflicting files into the project's agent
 * folder (`sync_handoff_export`), then offer one click to open an agent tab with
 * a ready prompt, queue it at an open agent tab, or copy it. `collect` gathers
 * the files (the resolver already holds both texts; the side panel reads them);
 * `connected` gates it, since the remote side has to be read. Used by the
 * resolver's header and the orange list's bulk bar.
 */
export function SyncHandoffButton({
  projectId,
  connected,
  disabled,
  collect,
  label,
  title,
  className,
  onExported,
}: {
  projectId: string | null;
  connected: boolean;
  /** Nothing to export right now (the button stays visible, greyed). */
  disabled?: boolean;
  /** Read what to export; `skipped` counts files that could not be read. */
  collect: (progress: (done: number, total: number) => void) => Promise<{ files: HandoffFile[]; skipped: number }>;
  label: string;
  title: string;
  className?: string;
  /** Told the export just made, so the resolver's Load resolved reads that one. */
  onExported?: (out: HandoffExport) => void;
}) {
  const t = useT();
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === projectId));
  const tabs = useTabsStore((s) => (projectId ? s.tabsByScope[projectId] : undefined)) ?? EMPTY_TABS;
  const addTabToScope = useTabsStore((s) => s.addTabToScope);
  const defaultAgent = useSettingsStore((s) => promptChartNewTabAgent(s.settings));

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ out: HandoffExport; skipped: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pickedAgentKey, setPickedAgentKey] = useState("");
  const hostPinned = isHostPinned(project);
  const { enabledAgents, customAgents, installedCustom } = useAddTabMenuData(projectId ?? "", {
    active: result !== null && !hostPinned,
  });
  const agentChoices = hostPinned ? [] : [
    ...AGENT_ITEMS.filter((item) => enabledAgents?.has(item.cmd)).map((item) => ({ value: item.cmd, item })),
    ...customAgents
      .filter((agent) => installedCustom?.has(agent.cmd))
      .map((agent) => ({ value: `custom:${agent.id}`, item: customAgentToItem(agent) })),
  ];
  const pickedAgent = agentChoices.find((choice) => choice.value === pickedAgentKey)
    ?? agentChoices.find((choice) => choice.item.cmd === defaultAgent)
    ?? agentChoices[0];
  const loadingAgents = !hostPinned && (enabledAgents === null || installedCustom === null);

  // Only a tab that runs on THIS machine can read the folder (it sits in the
  // project's local agent home); a tab on the host cannot.
  const localTabs = useMemo(
    () =>
      tabs.filter(
        (tab) => isPromptTargetTab(tab) && effectiveTabLocation(tab, { hostPinned }) === "local",
      ),
    [tabs, hostPinned],
  );
  // Agent tabs are often all called "Claude": a repeated label gets the tab's
  // place in the project's tab strip, so the picker tells them apart.
  const tabOptions = useMemo(() => {
    const seen = new Map<string, number>();
    for (const tab of localTabs) seen.set(tab.label, (seen.get(tab.label) ?? 0) + 1);
    return localTabs.map((tab) => ({
      value: tab.key,
      label:
        (seen.get(tab.label) ?? 0) > 1
          ? t("syncHandoff.tabOrdinal", { label: tab.label, n: tabs.indexOf(tab) + 1 })
          : tab.label,
    }));
  }, [localTabs, tabs, t]);
  const [pickedKey, setPickedKey] = useState("");
  const picked = localTabs.find((tab) => tab.key === pickedKey) ?? localTabs[0];

  const prompt = result ? t("syncHandoff.prompt", { dir: result.out.agentDir }) : "";

  const start = () => {
    if (!projectId || busy || !connected) return;
    setError(null);
    setNote(null);
    setBusy(t("syncHandoff.working"));
    void (async () => {
      try {
        const { files, skipped } = await collect((done, total) =>
          setBusy(t("syncHandoff.reading", { done, total })),
        );
        if (files.length === 0) throw new Error(t("syncHandoff.skipped", { count: skipped }));
        setBusy(t("syncHandoff.working"));
        const out = await invoke<HandoffExport>("sync_handoff_export", { projectId, files });
        setResult({ out, skipped });
        onExported?.(out);
      } catch (e) {
        setError(t("syncHandoff.failed", { reason: e instanceof Error ? e.message : String(e) }));
      } finally {
        setBusy(null);
      }
    })();
  };

  const openNew = () => {
    if (!projectId || !pickedAgent) return;
    const spec = newAgentTabForDraft({
      agent: pickedAgent.item,
      cwd: project ? resolveProjectDirectory(project) : "",
      t,
    });
    addTabToScope(projectId, spec.tab);
    void queuePromptForTab(projectId, spec.tab.scheduleTargetId, prompt, { preface: spec.preface })
      .then(() => setNote(t("syncHandoff.opened", { agent: pickedAgent.item.label })))
      .catch((e) => setError(t("syncHandoff.failed", { reason: String(e) })));
  };

  const sendTo = (tab: TabEntry) => {
    if (!projectId || !tab.scheduleTargetId) return;
    queuePromptForTab(projectId, tab.scheduleTargetId, prompt)
      .then(() => setNote(t("syncHandoff.sent", { tab: tab.label })))
      .catch((e) => setError(t("syncHandoff.failed", { reason: String(e) })));
  };

  // The export folder lives in the agent home, which is hard to browse to: open
  // it in the file manager (the backend finds it from the project and the id).
  const reveal = () => {
    if (!result || !projectId) return;
    invoke("sync_handoff_reveal", { projectId, id: result.out.id }).catch((e) =>
      setError(t("syncHandoff.failed", { reason: String(e) })),
    );
  };

  const copy = () => {
    navigator.clipboard?.writeText(prompt).then(
      () => setNote(t("syncHandoff.copied")),
      () => {},
    );
  };

  return (
    <>
      <button
        type="button"
        className={className ?? "file-viewer-format-btn"}
        onClick={start}
        disabled={!projectId || !connected || !!disabled || busy != null}
        title={connected ? title : t("syncHandoff.offline")}
      >
        {busy ?? label}
      </button>
      {error && !result && (
        <DialogShell onDismiss={() => setError(null)}>
          <h2>{t("syncHandoff.title")}</h2>
          <p className="file-delete-body">{error}</p>
          <div className="file-delete-actions">
            <button type="button" autoFocus onClick={() => setError(null)}>
              {t("common.close")}
            </button>
          </div>
        </DialogShell>
      )}
      {result && (
        <DialogShell
          frame="project-dialog"
          className="sync-handoff-dialog"
          scroll
          title={t("syncHandoff.title")}
          onDismiss={() => setResult(null)}
        >
          <p className="sync-handoff-text">
            {t("syncHandoff.done", { count: result.out.fileCount, dir: result.out.agentDir })}
          </p>
          {result.skipped > 0 && (
            <p className="sync-handoff-text sync-handoff-warn">{t("syncHandoff.skipped", { count: result.skipped })}</p>
          )}
          <p className="project-dialog-path sync-handoff-where">{t("syncHandoff.where")}</p>
          <label>
            {t("syncHandoff.promptLabel")}
            <textarea readOnly value={prompt} rows={5} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <div className="sync-handoff-send" role="group" aria-label={t("syncHandoff.newAgent")}>
            <span className="sync-handoff-label">
              {t("syncHandoff.newAgent")} <UntestedTag id="syncHandoff.newAgent" />
            </span>
            <Dropdown
              className="dropdown-block sync-handoff-tab"
              value={pickedAgent?.value ?? ""}
              options={agentChoices.map(({ value, item }) => ({ value, label: item.label }))}
              ariaLabel={t("syncHandoff.newAgent")}
              placeholder={t(loadingAgents ? "common.loading" : "syncHandoff.noNewAgents")}
              disabled={!pickedAgent}
              onChange={setPickedAgentKey}
            />
            <button type="button" className="btn-primary sync-handoff-new" autoFocus disabled={!pickedAgent} onClick={openNew}>
              {t("syncHandoff.newTab")}
            </button>
          </div>
          <div className="sync-handoff-send" role="group" aria-label={t("syncHandoff.sendTo")}>
            <span className="sync-handoff-label">{t("syncHandoff.sendTo")}</span>
            {picked ? (
              <div className="sync-handoff-send-row">
                <Dropdown
                  className="dropdown-block sync-handoff-tab"
                  value={picked.key}
                  options={tabOptions}
                  ariaLabel={t("syncHandoff.sendTo")}
                  onChange={setPickedKey}
                />
                <button type="button" className="settings-btn" onClick={() => sendTo(picked)}>
                  {t("syncHandoff.send")}
                </button>
              </div>
            ) : (
              <span className="sync-handoff-none">{t("syncHandoff.noTabs")}</span>
            )}
          </div>
          {note && <p className="sync-handoff-text sync-handoff-note">{note}</p>}
          {error && <p className="sync-handoff-text sync-handoff-warn">{error}</p>}
          <div className="sync-handoff-actions">
            <button type="button" className="btn-quiet" onClick={copy}>
              {t("syncHandoff.copyPrompt")}
            </button>
            {!isServerClient() && <>
              <button type="button" className="btn-quiet" onClick={reveal} title={t("syncHandoff.showFolderTitle")}>
                {t("syncHandoff.showFolder")}
              </button>
              <UntestedTag id="syncHandoff.reveal" />
            </>}
            <button type="button" className="settings-btn sync-handoff-close" onClick={() => setResult(null)}>
              {t("common.close")}
            </button>
          </div>
        </DialogShell>
      )}
    </>
  );
}
