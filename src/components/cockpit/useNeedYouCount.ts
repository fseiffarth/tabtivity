import { useSyncExternalStore } from "react";

import { needYouCount } from "../../lib/cockpit/needYou";
import { useActivityStore } from "../../stores/activity";
import { useAgentSchedulesStore } from "../../stores/agents/agentSchedules";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { useTabsStore } from "../../stores/tabs";

function subscribe(onChange: () => void): () => void {
  const stops = [useTabsStore, useActivityStore, useAgentSchedulesStore, useTabHelpersStore].map((store) => store.subscribe(onChange));
  return () => {
    for (const stop of stops) stop();
  };
}

/** `needYouCount` off the live stores (no backend read, no clock). With
 *  `only`, one scope's count (hide mode). Re-renders only when the number
 *  changes. */
export function useNeedYouCount(only?: string | null): number {
  const read = () => {
    const tabs = useTabsStore.getState().tabsByScope ?? {};
    const activity = useActivityStore.getState();
    return needYouCount({
      tabsByScope: only ? { [only]: tabs[only] ?? [] } : tabs,
      busyByTab: activity.busyByTab ?? {},
      attentionByTab: activity.attentionByTab ?? {},
      schedulesByTarget: useAgentSchedulesStore.getState().byTarget ?? {},
      helpers: useTabHelpersStore.getState().helpers,
    });
  };
  return useSyncExternalStore(subscribe, read, () => 0);
}
