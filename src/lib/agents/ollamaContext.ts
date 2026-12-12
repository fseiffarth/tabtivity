/** The smallest context window that leaves an agent room to work: OpenCode's
    system prompt and tools alone run to about 11 000 tokens. */
export const AGENT_MIN_CONTEXT = 16_384;

/**
 * The resident models too short on context for a coding agent. Ollama cuts an
 * oversized prompt with no error, so the agent just loses the user's message
 * and its tool results. A model that reports no context length is left out:
 * unknown is not short.
 */
export function shortOnContext<M extends { running: boolean; context_length?: number | null }>(
  models: readonly M[],
): M[] {
  return models.filter((m) => m.running && m.context_length != null && m.context_length < AGENT_MIN_CONTEXT);
}

/** What the backend's `ollama_context_plan` reports. */
export interface ContextPlan {
  /** `OLLAMA_CONTEXT_LENGTH` in the app's environment; it outranks the setting. */
  env: string | null;
  /** The automatic window for a spawned server; null keeps Ollama's default. */
  auto: number | null;
  /** A systemd unit runs the server, so the setting never reaches it. */
  systemd: boolean;
}

/**
 * The window of a resident `model` when it is too short for an agent AND a
 * restart by the app would give it a larger one; else null. A value from the
 * environment or a service survives the restart, and a small window the user
 * chose in the setting is their choice.
 */
export function contextShortfall(
  model: { running: boolean; context_length?: number | null },
  plan: ContextPlan,
  setting: number | null,
): number | null {
  if (shortOnContext([model]).length === 0 || plan.env || plan.systemd) return null;
  const have = model.context_length ?? 0;
  // No automatic size: a GPU Ollama itself gives its largest default.
  const next = setting ?? plan.auto;
  return next !== null && next <= have ? null : have;
}
