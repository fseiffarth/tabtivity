import { invoke } from "@tauri-apps/api/core";
import type { TranslationKey } from "../i18n";
import { useOllamaActivityStore } from "../../stores/agents/ollamaActivity";

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;
type Confirm = (spec: { title: string; body: string; confirmLabel: string; danger?: boolean }) => Promise<boolean>;

/*
 * The one Restart Ollama click, shared by the Local models page and the Ollama
 * panel: ask (it stops everything Ollama is doing, other programs' requests
 * too), then restart and re-read the model list.
 */

export function askRestartOllama(t: Translate, confirmAction: Confirm): Promise<boolean> {
  // A running download is cut too: name it, since it is the one thing here the
  // user may have started minutes ago and forgotten about.
  const downloading = Object.keys(useOllamaActivityStore.getState().downloads);
  const body = downloading.length
    ? `${t("localModel.restartConfirmBody")} ${t("localModel.restartConfirmDownloads", { models: downloading.join(", ") })}`
    : t("localModel.restartConfirmBody");
  return confirmAction({
    title: t("localModel.restartConfirmTitle"),
    body,
    confirmLabel: t("localModel.restartOllama"),
    danger: true,
  });
}

/** `null` once the server is back, else the error text to show. */
export async function restartOllamaServer(t: Translate): Promise<string | null> {
  try {
    await invoke("restart_ollama_server");
    await useOllamaActivityStore.getState().fetchModels();
    return null;
  } catch (e) {
    return e === "ollama_remote" ? t("localModel.restartRemote") : t("localModel.restartFailed");
  }
}

/** A pull the server cut off (a restart, a crash) comes back as this bare code;
 *  its row has already moved to Resume / Delete. */
export const PULL_INTERRUPTED = "ollama_pull_interrupted";

/** A failed pull's text: the cut-off code worded, anything else as Ollama said it. */
export function pullErrorText(t: Translate, e: unknown): string {
  return e === PULL_INTERRUPTED ? t("ollama.pullInterrupted") : String(e);
}
