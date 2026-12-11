import { create } from "zustand";
import type { LocalRuntimeInfo, RemoteRuntimeHost } from "../types";
import {
  addLocalRuntime,
  listingOf,
  listLocalRuntimes,
  listRuntimeModels,
  remoteRuntimeHosts,
  removeLocalRuntime,
  type RuntimeListing,
} from "../lib/agents/localRuntimes";

/**
 * The saved local-model runtimes besides Ollama, as the backend judged them
 * (`list_local_runtimes`): the Models view's tab strip, the header dropdown's
 * sibling blocks and each runtime's panel read one list. Read on demand — when
 * the Models view opens or the dropdown reveals — never on a timer, and never
 * dialled: listing does not touch a runtime's address, only its saved record.
 * A runtime on a connected machine carries its `host` state in the same list.
 *
 * `listings` is the one part that dials: the + menu's runtime groups
 * (`components/tabs/runtimeModelGroups`) list each runtime **on this computer**
 * when the menu opens (`listModels`) and keep the answer for the session, so
 * the next opening paints at once and fills in. A runtime on a connected
 * machine is never listed from here: the menu shows its `host.lastListing`.
 *
 * `hosts` is `remote_runtime_hosts` (the machines a runtime may name), read when
 * the Add dialog or the + menu opens, and on a connection change
 * (`lib/agents/hostRuntimeRefresh`).
 */
interface LocalRuntimesState {
  runtimes: LocalRuntimeInfo[];
  /** Whether `refresh` has answered once; a deep link to a runtime tab waits for it. */
  loaded: boolean;
  /** The last model listing per runtime id, kept for the session. */
  listings: Record<string, RuntimeListing>;
  /** The machines a runtime may name, as last read. */
  hosts: RemoteRuntimeHost[];
  /** Re-read the list. A failure (a hosted server refuses) leaves it empty. */
  refresh: () => Promise<void>;
  /** Re-read `hosts`. A failure leaves none. */
  refreshHosts: () => Promise<void>;
  /** List runtime `id`'s models (`list_runtime_models`) into `listings`. */
  listModels: (id: string) => Promise<void>;
  /** Put one runtime as a command answered it (Add, Connect tunnel, a key) into the list. */
  upsert: (info: LocalRuntimeInfo) => void;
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
let hostsSeq = 0;
/** Per runtime: the newest listing request wins. */
const listSeq = new Map<string, number>();

export const useLocalRuntimesStore = create<LocalRuntimesState>((set, get) => ({
  runtimes: [],
  loaded: false,
  listings: {},
  hosts: [],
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
  refreshHosts: async () => {
    const seq = ++hostsSeq;
    try {
      const hosts = await remoteRuntimeHosts();
      if (seq === hostsSeq) set({ hosts: Array.isArray(hosts) ? hosts : [] });
    } catch {
      if (seq === hostsSeq) set({ hosts: [] });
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
  upsert: (info) => {
    refreshSeq += 1;
    set((s) => {
      const at = s.runtimes.findIndex((r) => r.id === info.id);
      const runtimes = at < 0 ? [...s.runtimes, info] : s.runtimes.map((r, i) => (i === at ? info : r));
      return { runtimes, loaded: true };
    });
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
  hostsSeq += 1;
  listSeq.clear();
  useLocalRuntimesStore.setState({ runtimes: [], loaded: false, listings: {}, hosts: [], installOnOpen: null });
}
