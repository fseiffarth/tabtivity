import { useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { useT } from "../../lib/i18n";
import { contextShortfall, type ContextPlan } from "../../lib/agents/ollamaContext";
import { restartConfirmBody, restartOllamaServer } from "../../lib/agents/ollamaRestart";
import { useSettingsStore } from "../../stores/settings";
import type { LocalModelInfo } from "../../stores/agents/ollamaActivity";
import { sameModel } from "./localModelGroup";

/**
 * Asked before a local agent tab opens on an Ollama model: is the server
 * running it with a window an agent fits in?
 *
 * The app's context setting reaches only a server the app starts. Ollama's own
 * desktop app starts one too (at login, after updating itself), with Ollama's
 * 4096 tokens on most GPUs, less than an agent's system prompt: the first
 * message then failed with nothing here saying why. Restarting cuts off other
 * programs, so it is the user's answer, never automatic; the other answer opens
 * the tab as it is. Nothing is asked when a restart would not help
 * (`contextShortfall`) or Ollama cannot be read.
 */
export function useOllamaContextGate(): {
  /** Resolves `true` to go on and open the tab, `false` when the restart the user asked for failed. */
  passes: (model: string) => Promise<boolean>;
  /** A question is on screen: a menu that hosts `dialogs` must stay mounted. */
  asking: boolean;
  dialogs: ReactNode;
} {
  const t = useT();
  const { confirmAction, showMessage, dialogs } = useDialogs();
  const [asking, setAsking] = useState(false);

  const shortWindow = async (model: string): Promise<number | null> => {
    const settings = useSettingsStore.getState().settings;
    // Another machine's server is not ours to restart.
    if (settings?.ollama_host && settings.ollama_allow_remote_host) return null;
    try {
      const [models, plan] = await Promise.all([
        invoke<LocalModelInfo[]>("list_ollama_models_detailed"),
        invoke<ContextPlan>("ollama_context_plan"),
      ]);
      const found = models.find((m) => sameModel(m.name, model));
      return found ? contextShortfall(found, plan, settings?.ollama_context_length ?? null) : null;
    } catch {
      return null;
    }
  };

  const passes = async (model: string): Promise<boolean> => {
    const size = await shortWindow(model);
    if (size === null) return true;
    setAsking(true);
    try {
      const restart = await confirmAction({
        title: (
          <>
            {t("localModel.agentContextTitle")} <UntestedTag id="localModel.agentContextTitle" />
          </>
        ),
        body: `${t("localModel.agentContextBody", { model, size: size.toLocaleString() })} ${restartConfirmBody(t)}`,
        confirmLabel: t("localModel.restartOllama"),
        cancelLabel: t("localModel.agentContextOpenAnyway"),
      });
      if (!restart) return true;
      const failed = await restartOllamaServer(t, true);
      if (!failed) return true;
      await showMessage({ title: t("localModel.agentContextTitle"), body: failed });
      return false;
    } finally {
      setAsking(false);
    }
  };

  return { passes, asking, dialogs };
}
