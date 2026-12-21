import { experimentalEnabled, useExperimental } from "../experimental";
import { useSettingsStore } from "../../stores/settings";

/**
 * Whether the local-model runtimes besides Ollama are offered (the
 * `other_runtimes` experiment, off by default: only Ollama has been tested).
 * Off hides the ways in: the Models view's runtime tabs, Add runtime… and
 * install cards, the header dropdown's blocks, the + menu's groups and Find
 * rows, the phone's lists, and the unattended machine connections. Nothing is
 * removed: the saved runtimes stay in `settings.json`, and a tab already open on
 * one keeps its pane (`RuntimeGate` reads the store, which is not filtered).
 */
export function otherRuntimesOn(): boolean {
  return experimentalEnabled(useSettingsStore.getState().settings, "other_runtimes");
}

export function useOtherRuntimes(): boolean {
  return useExperimental("other_runtimes");
}
