import { create } from "zustand";
import { listLocalModelSpeeds, speedKey, testLocalModelSpeed, type SpeedSample } from "../lib/agents/modelSpeed";

/**
 * The kept speed-test results (`local_model_speeds`), keyed by `speedKey`, and
 * the one test this window runs. Read when a surface that shows them opens
 * (the Models view, the "+" menu) — a popout reads its own copy the same way.
 */
interface ModelSpeedsState {
  samples: Record<string, SpeedSample>;
  /** The key of the test running from this window, if any. */
  testing: string | null;
  /** The last failure per key, cleared by the next test of that model. */
  errors: Record<string, unknown>;
  refresh: () => Promise<void>;
  /** Run the test; the sample lands in `samples`, a failure in `errors`. */
  test: (model: string, runtimeId?: string | null) => Promise<void>;
}

let refreshSeq = 0;

export const useModelSpeedsStore = create<ModelSpeedsState>((set, get) => ({
  samples: {},
  testing: null,
  errors: {},
  refresh: async () => {
    const seq = ++refreshSeq;
    try {
      const list = await listLocalModelSpeeds();
      if (seq !== refreshSeq || !Array.isArray(list)) return;
      const samples: Record<string, SpeedSample> = {};
      // Newest first: the first one of a key wins.
      for (const s of list) samples[speedKey(s.runtime, s.model)] ??= s;
      set({ samples });
    } catch {
      // A hosted server's browser or an old backend: nothing to show.
    }
  },
  test: async (model, runtimeId) => {
    const key = speedKey(runtimeId, model);
    if (get().testing) return;
    set((s) => {
      const errors = { ...s.errors };
      delete errors[key];
      return { testing: key, errors };
    });
    try {
      const sample = await testLocalModelSpeed(model, runtimeId);
      // A refresh still in flight read the file before this sample.
      refreshSeq += 1;
      set((s) => ({ samples: { ...s.samples, [speedKey(sample.runtime, sample.model)]: sample } }));
    } catch (e) {
      set((s) => ({ errors: { ...s.errors, [key]: e } }));
    } finally {
      set({ testing: null });
    }
  },
}));

/** The kept sample of `model` on Ollama (`runtimeId` absent) or a runtime. */
export function useModelSpeed(model: string | undefined, runtimeId?: string | null): SpeedSample | undefined {
  return useModelSpeedsStore((s) => (model ? s.samples[speedKey(runtimeId, model)] : undefined));
}
