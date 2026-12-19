import { create } from "zustand";

/**
 * Which project-tag dialog is open: the tag manager (rename, merge, delete a
 * tag across every project) or "Export projects…" preticked with one tag's
 * projects. Several doors open them — the tag filter's pill, a project's Tags
 * dialog, the search — and one host (`TagDialogsHost`, mounted by the project
 * bar) draws them, so no door has to mount a dialog of its own.
 */
interface TagDialogsStore {
  managerOpen: boolean;
  /** The tag "Export projects tagged …" was asked for, or `null`. */
  exportTag: string | null;
  openManager: () => void;
  openExport: (tag: string) => void;
  closeManager: () => void;
  closeExport: () => void;
}

export const useTagDialogsStore = create<TagDialogsStore>((set) => ({
  managerOpen: false,
  exportTag: null,
  openManager: () => set({ managerOpen: true }),
  openExport: (tag) => set({ exportTag: tag, managerOpen: false }),
  closeManager: () => set({ managerOpen: false }),
  closeExport: () => set({ exportTag: null }),
}));
