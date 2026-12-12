import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { withHostKeyConfirm } from "../../lib/remote/hostKey";

/**
 * The machine connections of the header's Machines entries
 * (`services::remote` machine map; `commands/remote.rs`
 * `machine_connection_open`/`_close`/`machine_connections`): a pooled master
 * that belongs to no project and exists only to carry the tunnels of saved
 * runtimes that name the machine. Not the entry's login lamp
 * (`stores/remote/globalMachines` `status`, which a plain `ssh_connect` sets):
 * the two are separate sessions.
 *
 * `ids` is read when a surface that shows it opens, after every change made
 * here and on a connection change (`lib/agents/hostRuntimeRefresh`); never
 * polled.
 */
interface MachineConnectionsState {
  /** The ids of the entries whose machine connection is live. */
  ids: string[];
  /** Per entry id: a click's open in flight. */
  busy: Record<string, boolean>;
  refresh: () => Promise<void>;
  /** The click: open the entry's machine connection (`background: false`),
   *  with a typed password when one was given. Rejects with the backend's error. */
  open: (machineId: string, password?: string) => Promise<void>;
  /** Disconnect: close the entry's machine connection. */
  close: (machineId: string) => Promise<void>;
}

/** One read at a time: every row of the Machines menu asks as it mounts. */
let inFlight: Promise<void> | null = null;

export const useMachineConnectionsStore = create<MachineConnectionsState>((set, get) => ({
  ids: [],
  busy: {},
  refresh: () => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      let ids: string[] = [];
      try {
        const answer = await invoke<string[]>("machine_connections");
        ids = Array.isArray(answer) ? answer : [];
      } catch {
        ids = [];
      } finally {
        inFlight = null;
      }
      // Unchanged ids keep their array: subscribers compare by identity.
      if (ids.slice().sort().join("\n") !== get().ids.slice().sort().join("\n")) set({ ids });
    })();
    return inFlight;
  },
  open: async (machineId, password) => {
    set((s) => ({ busy: { ...s.busy, [machineId]: true } }));
    try {
      await withHostKeyConfirm(() =>
        invoke("machine_connection_open", { machineId, password: password ?? null, background: false }),
      );
    } finally {
      set((s) => ({ busy: { ...s.busy, [machineId]: false } }));
      await freshRead();
    }
  },
  close: async (machineId) => {
    try {
      await invoke("machine_connection_close", { machineId });
    } finally {
      await freshRead();
    }
  },
}));

/** A read that starts after the change: one already in flight may predate it. */
async function freshRead(): Promise<void> {
  if (inFlight) await inFlight;
  await useMachineConnectionsStore.getState().refresh();
}

/**
 * The unattended open (`background` absent): only an entry armed for
 * auto-connect, named by a saved runtime and not tagged HPC passes the
 * backend; everything else is refused there. Never prompts. Resolves to
 * whether it connected; a refusal is `false`, never thrown.
 */
export async function openMachineConnectionUnattended(machineId: string): Promise<boolean> {
  try {
    await invoke("machine_connection_open", { machineId, password: null });
    return true;
  } catch {
    return false;
  }
}
