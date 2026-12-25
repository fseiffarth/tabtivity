import { useEffect } from "react";
import { create } from "zustand";

/** How many Inbox surfaces are on screen (the side panel's view, the cockpit's
 *  page). While one is, the top bar's "need you" button steps aside, so
 *  nothing is counted twice. */
export const useInboxShownStore = create<{ shown: number }>(() => ({ shown: 0 }));

/** Count the caller as a shown Inbox while mounted and `active`. */
export function useShowsInbox(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    useInboxShownStore.setState((s) => ({ shown: s.shown + 1 }));
    return () => useInboxShownStore.setState((s) => ({ shown: s.shown - 1 }));
  }, [active]);
}
