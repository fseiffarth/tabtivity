import { useMemo } from "react";

import { useBarHidden } from "../../lib/projects/barHidden";
import { useTabsStore } from "../../stores/tabs";
import { useCockpitScopes, type CockpitScopeTabs } from "./useCockpitData";

/**
 * The scopes the Inbox lists outside the cockpit window: every loaded one, or,
 * in hide mode (`lib/projects/barHidden`, also the presenting switch), only the
 * one on screen, so no other project's tab names show. `only` is that scope.
 */
export function useInboxScopes(): { scopes: CockpitScopeTabs[]; only: string | null } {
  const solo = useBarHidden().solo;
  const inScope = useTabsStore((s) => s.scope);
  const all = useCockpitScopes();
  const only = solo ? inScope : null;
  const scopes = useMemo(() => (only ? all.filter((entry) => entry.scope.id === only) : all), [only, all]);
  return { scopes, only };
}
