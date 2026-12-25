import { useEffect } from "react";
import type { LocalRuntimeInfo } from "../../types";
import { useOtherRuntimes } from "../../lib/agents/otherRuntimes";
import { resolveModelsSection, useModelsOverlayStore, type ModelsSection } from "../../stores/modelsOverlay";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { runtimeIdOfSection, runtimeSection } from "../../lib/agents/localRuntimes";
import { initLocalModelEvents, useOllamaActivityStore } from "../../stores/agents/ollamaActivity";
import { useT, type TranslationKey } from "../../lib/i18n";
import { UntestedTag } from "../common/UntestedTag";
import { ViewSubTabs } from "../layout/viewBarSlots";
import { useVisitedSections } from "./useVisitedSections";
import { OllamaPanel } from "../settings/OllamaPanel";
import { LocalModelsSection, MachineMeters } from "./ModelsHubSections";
import { useModelsHub } from "./useModelsHub";
import { RuntimePanel } from "./RuntimePanel";
import { AddRuntimeDialog } from "./AddRuntimeDialog";
import { RuntimeInstallCards } from "./RuntimeInstallCards";
import { ManagedOmlx } from "./ManagedOmlx";
import { runtimeLabel } from "./RuntimeModelRows";

/** What the view lists while the other runtimes are switched off. */
const NO_RUNTIMES: LocalRuntimeInfo[] = [];

const FIXED_SECTIONS: readonly ModelsSection[] = ["models", "ollama"];

const SECTION_LABEL: Record<"models" | "ollama", TranslationKey> = {
  models: "modelsView.tab.models",
  ollama: "modelsView.tab.ollama",
};

/**
 * The **Models** view of the console window: what the Models & agents
 * overlay's Local models and Ollama sections were. Its sections are tabs in the
 * window's sub-bar:
 *  - **Local models** — the hub sections (`ModelsHubSections`) over the shared
 *    `stores/agents/ollamaActivity`, drawn as cards: status bar, Machine
 *    meters, then Running (each with its Unload) / On disk;
 *  - **Ollama** — Settings' `OllamaPanel` (install, storage, pulls, catalog);
 *  - one tab per saved runtime besides Ollama (`RuntimePanel`, section
 *    `runtime:<id>`), then **Add runtime…** (`AddRuntimeDialog`). A runtime tab
 *    whose runtime is gone (a stale deep link, a removal elsewhere) falls back
 *    to Ollama's. All of it only with the `other_runtimes` experiment on.
 *
 * A section mounts the first time it is shown and stays mounted, hidden, while
 * the view is (an install log is component state).
 */
export function ModelsView() {
  const t = useT();
  const asked = useModelsOverlayStore((s) => s.modelsSection);
  const setSection = useModelsOverlayStore((s) => s.setModelsSection);
  const runtimesOn = useOtherRuntimes();
  const saved = useLocalRuntimesStore((s) => s.runtimes);
  const runtimes = runtimesOn ? saved : NO_RUNTIMES;
  const runtimesLoaded = useLocalRuntimesStore((s) => s.loaded);
  const refreshRuntimes = useLocalRuntimesStore((s) => s.refresh);
  // The Add dialog is the store's, so the + menu's Find rows can ask for it too.
  const adding = useModelsOverlayStore((s) => s.addRuntime);
  const openAdd = useModelsOverlayStore((s) => s.openAddRuntime);
  const closeAdd = useModelsOverlayStore((s) => s.closeAddRuntime);
  // The dialog belongs to the view: leaving the view drops it.
  useEffect(() => closeAdd, [closeAdd]);
  // The saved runtimes are read each time the view opens (never on a timer).
  useEffect(() => {
    void refreshRuntimes();
  }, [refreshRuntimes]);
  const section = resolveModelsSection(
    asked,
    runtimes.map((r) => r.id),
    runtimesLoaded,
  );
  // A vanished runtime's tab is replaced for good, not just drawn over.
  useEffect(() => {
    if (section !== asked) setSection(section);
  }, [section, asked, setSection]);
  const mounted = useVisitedSections<ModelsSection>(section);
  const sections: ModelsSection[] = [...FIXED_SECTIONS, ...runtimes.map((r) => runtimeSection(r.id))];
  const labelOf = (id: ModelsSection): string => {
    if (id === "models" || id === "ollama") return t(SECTION_LABEL[id]);
    const rt = runtimes.find((r) => r.id === runtimeIdOfSection(id));
    return rt ? runtimeLabel(rt, t) : "";
  };

  return (
    <div className="app-view app-view-models models-overlay-body">
      <ViewSubTabs
        items={sections.map((id) => ({ id, label: labelOf(id) }))}
        value={section}
        onChange={setSection}
        ariaLabel={t("modelsView.tabs")}
        extra={<UntestedTag id="modelsView.tabs" />}
        trailing={
          runtimesOn && runtimesLoaded ? (
            <button type="button" className="tab root-view-subtab runtime-add-tab" onClick={() => openAdd()}>
              <span className="tab-label">{t("localRuntime.addTab")}</span>
              <UntestedTag id="localRuntime.add" />
            </button>
          ) : null
        }
      />
      {sections.map((id) => {
        if (!mounted(id)) return null;
        const rt = id === "models" || id === "ollama" ? null : runtimes.find((r) => r.id === runtimeIdOfSection(id));
        return (
          <div
            key={id}
            role="tabpanel"
            aria-label={labelOf(id)}
            className={`models-overlay-pane models-overlay-pane-${rt ? "runtime" : id}`}
            data-view-section={id}
            hidden={id !== section}
          >
            {id === "models" && (
              <ModelsTab
                active={section === "models"}
                onManageModels={() => setSection("ollama")}
                onOpenRuntime={(rid) => setSection(runtimeSection(rid))}
              />
            )}
            {id === "ollama" && <OllamaPanel />}
            {rt && (
              <RuntimePanel
                runtime={rt}
                active={section === id}
                onRemoved={() => {
                  if (section === id) setSection("ollama");
                }}
              />
            )}
          </div>
        );
      })}
      {runtimesOn && adding && (
        <AddRuntimeDialog
          machine={adding.machine}
          onClose={closeAdd}
          onAdded={(info) => {
            closeAdd();
            setSection(runtimeSection(info.id));
          }}
        />
      )}
    </div>
  );
}

/**
 * The Local models section at full size: a status bar, notices, the Machine
 * meters, then a card per model (`LocalModelsSection` `layout="overlay"` — the
 * dropdown keeps its menu rows). `useModelsHub(active)` gates the 2 s
 * GPU/machine poll and the GPU-status read on this section being the visible
 * one; the list and version are re-read each time it becomes visible, as a
 * hover does — but not the agents, which this section doesn't show.
 */
function ModelsTab({
  active,
  onManageModels,
  onOpenRuntime,
}: {
  active: boolean;
  onManageModels: () => void;
  onOpenRuntime: (id: string) => void;
}) {
  const hub = useModelsHub(active);
  const runtimesOn = useOtherRuntimes();
  const installed = useOllamaActivityStore((s) => s.installed);
  // The progress events, ref-counted with the header button's own subscription:
  // the section stays live even if that button is ever not mounted.
  useEffect(() => initLocalModelEvents(), []);
  useEffect(() => {
    if (active) hub.refreshModels();
    // `refreshModels` is a fresh closure every render; what should re-run it is the
    // section becoming visible (or Ollama turning up installed while it is).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, installed]);
  return (
    <div className="dialog-scroll models-overlay-models">
      <LocalModelsSection
        hub={hub}
        layout="overlay"
        onManageModels={onManageModels}
        machine={<MachineMeters hub={hub} layout="overlay" />}
        otherRuntimes={runtimesOn ? (
          <>
            <ManagedOmlx active={active} />
            <RuntimeInstallCards active={active} onOpenRuntime={onOpenRuntime} />
          </>
        ) : undefined}
      />
      {hub.dialogs}
    </div>
  );
}
