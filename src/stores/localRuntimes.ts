import { create } from "zustand";
import type { LocalRuntimeInfo } from "../types";
import {
  addLocalRuntime,
  listLocalRuntimes,
  removeLocalRuntime,
} from "../lib/agents/localRuntimes";

/**
 * The saved local-model runtimes besides Ollama, as the backend judged them
 * (`list_local_runtimes`): the Models view's tab strip, the header dropdown's
 * sibling blocks and each runtime's panel read one list. Read on demand — when
 * the Models view opens or the dropdown reveals — never on a timer, and never
 * dialled: listing does not touch a runtime's address, only its saved record.
 */
interface LocalRuntimesState {
  runtimes: LocalRuntimeInfo[];
  /** Whether `refresh` has answered once; a deep link to a runtime tab waits for it. */
  loaded: boolean;
  /** Re-read the list. A failure (a hosted server refuses) leaves it empty. */
  refresh: () => Promise<void>;
  /** Save a runtime and put it in the list; rejects with the backend's error. */
  add: (args: Parameters<typeof addLocalRuntime>[0]) => Promise<LocalRuntimeInfo>;
  /** Remove a saved runtime and drop it from the list. */
  remove: (id: string) => Promise<void>;
  /** A runtime whose tab starts its install once it has read the install offer
   *  ("Install" on the Local models page, "Install & add" in the Add dialog). */
  installOnOpen: string | null;
  requestInstall: (id: string) => void;
  /** Whether `id` was asked to install; clears the request either way it matches. */
  takeInstall: (id: string) => boolean;
}

let refreshSeq = 0;

export const useLocalRuntimesStore = create<LocalRuntimesState>((set, get) => ({
  runtimes: [],
  loaded: false,
  installOnOpen: null,
  requestInstall: (id) => set({ installOnOpen: id }),
  takeInstall: (id) => {
    if (get().installOnOpen !== id) return false;
    set({ installOnOpen: null });
    return true;
  },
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
  add: async (args) => {
    const info = await addLocalRuntime(args);
    refreshSeq += 1;
    set((s) => ({ runtimes: [...s.runtimes.filter((r) => r.id !== info.id), info], loaded: true }));
    return info;
  },
  remove: async (id) => {
    await removeLocalRuntime(id);
    refreshSeq += 1;
    set((s) => ({ runtimes: s.runtimes.filter((r) => r.id !== id) }));
  },
}));

export function __resetLocalRuntimesForTests(): void {
  refreshSeq += 1;
  useLocalRuntimesStore.setState({ runtimes: [], loaded: false, installOnOpen: null });
}
