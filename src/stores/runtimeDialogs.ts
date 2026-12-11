import { create } from "zustand";
import type { RuntimeMachine } from "../types";

/**
 * The "Find models on <machine>" dialog (U17), asked for by a + menu row and
 * drawn by the one host the main window mounts
 * (`components/models/RuntimeDialogsHost`): the menu closes on the click, the
 * dialog outlives it. Session-only.
 */
export interface FindRequest {
  machine: RuntimeMachine;
  /** The machine's display label. */
  label: string;
  /** Where a tab started from the dialog goes. */
  scope: string;
}

interface RuntimeDialogsState {
  find: FindRequest | null;
  openFind: (request: FindRequest) => void;
  closeFind: () => void;
}

export const useRuntimeDialogsStore = create<RuntimeDialogsState>((set) => ({
  find: null,
  openFind: (find) => set({ find }),
  closeFind: () => set({ find: null }),
}));
