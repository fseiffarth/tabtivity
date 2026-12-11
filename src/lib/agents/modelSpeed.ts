import { invoke } from "@tauri-apps/api/core";
import type { TranslationKey } from "../i18n";

/**
 * The local-model speed test (`services::model_speed`): one fixed prompt sent
 * to a model on Ollama or on a saved runtime, and the rates it ran at. The
 * backend keeps the latest result per model; `stores/modelSpeeds` holds them
 * for the Models view rows and the "+" menu's local-model group.
 */
export interface SpeedSample {
  /** The saved runtime's id; null for Ollama. */
  runtime: string | null;
  /** The model as its endpoint lists it. */
  model: string;
  /** When it ran, Unix seconds. */
  at: number;
  promptTokens: number | null;
  /** Prompt reading, tokens per second. */
  promptTps: number | null;
  genTokens: number | null;
  /** Generation, tokens per second. */
  genTps: number | null;
  firstTokenMs: number | null;
  loadMs: number | null;
  totalMs: number;
  /** `engine`: the engine's own counts; `measured`: timed by the app from the stream. */
  source: "engine" | "measured";
}

export function testLocalModelSpeed(model: string, runtimeId?: string | null): Promise<SpeedSample> {
  return invoke<SpeedSample>("test_local_model_speed", { runtimeId: runtimeId ?? null, model });
}

export function listLocalModelSpeeds(): Promise<SpeedSample[]> {
  return invoke<SpeedSample[]>("local_model_speeds");
}

/** Ollama lists a bare name as `:latest`; a setting may omit it. A registry
 *  port (`host:5000/m`) is not a tag. */
function ollamaName(model: string): string {
  const leaf = model.trim().split("/").pop() ?? "";
  return leaf.includes(":") ? model.trim() : `${model.trim()}:latest`;
}

/** One spelling per (endpoint, model): the store's key. */
export function speedKey(runtime: string | null | undefined, model: string): string {
  return runtime ? `rt\u0000${runtime}\u0000${model}` : `ollama\u0000${ollamaName(model)}`;
}

/** `42 t/s`, one decimal below 10. Null for no rate. */
export function formatTps(tps: number | null | undefined): string | null {
  if (tps == null || !Number.isFinite(tps) || tps <= 0) return null;
  return `${tps < 10 ? tps.toFixed(1) : Math.round(tps)} t/s`;
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

type TFn = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** The chip's tooltip: every figure the sample has, then when and how it was taken. */
export function speedDetail(s: SpeedSample, t: TFn): string {
  const lines: string[] = [];
  const gen = formatTps(s.genTps);
  if (gen) lines.push(t("modelSpeed.detailGen", { rate: gen, n: s.genTokens ?? 0 }));
  const prompt = formatTps(s.promptTps);
  if (prompt) lines.push(t("modelSpeed.detailPrompt", { rate: prompt, n: s.promptTokens ?? 0 }));
  if (s.firstTokenMs != null) lines.push(t("modelSpeed.detailFirstToken", { time: seconds(s.firstTokenMs) }));
  if (s.loadMs != null && s.loadMs > 0) lines.push(t("modelSpeed.detailLoad", { time: seconds(s.loadMs) }));
  lines.push(t("modelSpeed.detailWhen", { when: new Date(s.at * 1000).toLocaleString() }));
  if (s.source === "measured") lines.push(t("modelSpeed.detailMeasured"));
  return lines.join("\n");
}

/** The wording of a failed test: a known code, else the generic sentence. */
export function speedErrorKey(e: unknown): TranslationKey {
  const msg = String(e instanceof Error ? e.message : e);
  if (msg.startsWith("model_speed_busy")) return "modelSpeed.errBusy";
  if (msg.startsWith("model_speed_no_output")) return "modelSpeed.errNoOutput";
  if (msg.startsWith("model_not_local")) return "modelSpeed.errCloud";
  if (msg.startsWith("model_not_installed") || msg.startsWith("local_runtime_model_not_listed")) {
    return "modelSpeed.errNotListed";
  }
  if (msg.startsWith("not_running")) return "modelSpeed.errNotRunning";
  if (msg.startsWith("ai_off")) return "modelSpeed.errAiOff";
  return "modelSpeed.errFailed";
}
