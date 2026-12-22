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

/** What a restart stops, for every question that offers one. `body` is the
 *  plain restart's own wording, which hands Ollama's app its server back. */
export function restartConfirmBody(t: Translate, body: TranslationKey = "localModel.restartConfirmBody"): string {
  // A running download is cut too: name it, since it is the one thing here the
  // user may have started minutes ago and forgotten about.
  const downloading = Object.keys(useOllamaActivityStore.getState().downloads);
  return downloading.length
    ? `${t(body)} ${t("localModel.restartConfirmDownloads", { models: downloading.join(", ") })}`
    : t(body);
}

export function askRestartOllama(t: Translate, confirmAction: Confirm): Promise<boolean> {
  return confirmAction({
    title: t("localModel.restartConfirmTitle"),
    body: restartConfirmBody(t, "localModel.restartConfirmBodyApp"),
    confirmLabel: t("localModel.restartOllama"),
    danger: true,
  });
}

/** The app's own settings for the server it starts, back to automatic. Where
 *  models are stored and which model does what are left alone. */
export const OLLAMA_SERVER_DEFAULTS = {
  ollama_context_length: null,
  ollama_keep_alive: null,
  ollama_kv_cache_type: null,
} as const;

export function askResetOllama(t: Translate, confirmAction: Confirm): Promise<boolean> {
  return confirmAction({
    title: t("ollama.resetConfirmTitle"),
    body: `${t("ollama.resetConfirmBody")} ${restartConfirmBody(t)}`,
    confirmLabel: t("ollama.resetButton"),
    danger: true,
  });
}

/** `null` once the server is back, else the error text to show. `takeOver`:
 *  the next server is to be the app's own even where Ollama's desktop app was
 *  running (Reset, a window too small for an agent). */
export async function restartOllamaServer(t: Translate, takeOver = false): Promise<string | null> {
  try {
    await invoke("restart_ollama_server", takeOver ? { takeOver } : undefined);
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
