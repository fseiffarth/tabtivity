import { create } from "zustand";

/**
 * The numbers the side panel's rail and view strip badge: diverged files, live
 * sessions on the host, queued jobs. Only the panel's `ProjectFilesView` can
 * read them (a sync cache, a host poll), so it writes the last known value per
 * scope here and the edge rail, which is on screen with the panel closed,
 * reads it. A field not yet known is absent — never 0.
 */
export interface SidePanelCounts {
  diverged?: number;
  sessions?: number;
  jobs?: number;
}

interface SidePanelCountsStore {
  byScope: Record<string, SidePanelCounts>;
  /** Merge the fields given into the scope's counts; a field set to `undefined`
   *  leaves the last known one alone. */
  setCounts: (scope: string, counts: SidePanelCounts) => void;
}

export const useSidePanelCountsStore = create<SidePanelCountsStore>((set) => ({
  byScope: {},
  setCounts: (scope, counts) =>
    set((s) => {
      const prev = s.byScope[scope] ?? {};
      const next: SidePanelCounts = { ...prev };
      let changed = false;
      for (const key of ["diverged", "sessions", "jobs"] as const) {
        const v = counts[key];
        if (v !== undefined && prev[key] !== v) {
          next[key] = v;
          changed = true;
        }
      }
      return changed ? { byScope: { ...s.byScope, [scope]: next } } : s;
    }),
}));

const NONE: SidePanelCounts = {};

/** A scope's last known counts (a stable empty object while there are none). */
export function useSidePanelCounts(scope: string | null | undefined): SidePanelCounts {
  return useSidePanelCountsStore((s) => (scope ? s.byScope[scope] : undefined)) ?? NONE;
}
