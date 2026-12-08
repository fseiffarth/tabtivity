import { create } from "zustand";
import type { LocalRuntimeInfo } from "../types";
import {
  addLocalRuntime,
  listingOf,
  listLocalRuntimes,
  listRuntimeModels,
  removeLocalRuntime,
  type RuntimeListing,
} from "../lib/agents/localRuntimes";

/**
 * The saved local-model runtimes besides Ollama, as the backend judged them
 * (`list_local_runtimes`): the Models view's tab strip, the header dropdown's
 * sibling blocks and each runtime's panel read one list. Read on demand — when
 * the Models view opens or the dropdown reveals — never on a timer, and never
 * dialled: listing does not touch a runtime's address, only its saved record.
 *
 * `listings` is the one part that dials: the + menu's runtime groups
 * (`components/tabs/runtimeModelGroups`) list each runtime's models when the
 * menu opens (`listModels`) and keep the answer for the session, so the next
 * opening paints at once and fills in.
 */
interface LocalRuntimesState {
  runtimes: LocalRuntimeInfo[];
  /** Whether `refresh` has answered once; a deep link to a runtime tab waits for it. */
  loaded: boolean;
  /** The last model listing per runtime id, kept for the session. */
  listings: Record<string, RuntimeListing>;
  /** Re-read the list. A failure (a hosted server refuses) leaves it empty. */
  refresh: () => Promise<void>;
  /** List runtime `id`'s models (`list_runtime_models`) into `listings`. */
  listModels: (id: string) => Promise<void>;
  /** Save a runtime and put it in the list; rejects with the backend's error. */
  add: (args: Parameters<typeof addLocalRuntime>[0]) => Promise<LocalRuntimeInfo>;
  /** Remove a saved runtime and drop it from the list. */
  remove: (id: string) => Promise<void>;
}

let refreshSeq = 0;
/** Per runtime: the newest listing request wins. */
const listSeq = new Map<string, number>();

export const useLocalRuntimesStore = create<LocalRuntimesState>((set) => ({
  runtimes: [],
  loaded: false,
  listings: {},
  refresh: async () => {
    // The newest request wins: a slow earlier read must not undo an add.
    const seq = ++refreshSeq;
    try {
      const list = await listLocalRuntimes();
      if (seq === refreshSeq) set({ runtimes: Array.isArray(list) ? list : [], loaded: true });
    } catch {
      if (seq === refreshSeq) set({ runtimes: [], loaded: true });
    }
  },
  listModels: async (id) => {
    const seq = (listSeq.get(id) ?? 0) + 1;
    listSeq.set(id, seq);
    const answer = await Promise.resolve()
      .then(() => listRuntimeModels(id))
      .then((v) => ({ v }), (e: unknown) => ({ e }));
    if (listSeq.get(id) !== seq) return;
    set((s) => ({ listings: { ...s.listings, [id]: listingOf(answer) } }));
  },
  add: async (args) => {
    const info = await addLocalRuntime(args);
    refreshSeq += 1;
    set((s) => ({ runtimes: [...s.runtimes.filter((r) => r.id !== info.id), info], loaded: true }));
    return info;
  },
  remove: async (id) => {
    await removeLocalRuntime(id);
    refreshSeq += 1;
    listSeq.set(id, (listSeq.get(id) ?? 0) + 1);
    set((s) => {
      const listings = { ...s.listings };
      delete listings[id];
      return { runtimes: s.runtimes.filter((r) => r.id !== id), listings };
    });
  },
}));

export function __resetLocalRuntimesForTests(): void {
  refreshSeq += 1;
  listSeq.clear();
  useLocalRuntimesStore.setState({ runtimes: [], loaded: false, listings: {} });
}
