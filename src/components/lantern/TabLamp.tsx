import { useUiStyle } from "../../hooks/useUiStyle";
import { tabDisplayLabel } from "../../lib/agents/autoTabName";
import type { TabEntry } from "../../stores/tabs";
import { LanternLamp } from "./LanternLamp";
import { isLampTab, useTabLantern } from "./tabLantern";

/**
 * A tab's lantern in the tab strip and the popout strip (plan B1): the 20 px
 * lamp in place of Classic's status mark. `data-ln-pty` is what the Quay's
 * Surfacing flight and the Threads overlay find it by. Nothing in Classic,
 * and nothing for a viewer tab.
 */
export function TabLamp({ scope, tab }: { scope: string; tab: TabEntry }) {
  if (useUiStyle() !== "lantern" || !isLampTab(tab.kind)) return null;
  return <TabLampLit scope={scope} tab={tab} />;
}

function TabLampLit({ scope, tab }: { scope: string; tab: TabEntry }) {
  const { look, label } = useTabLantern(scope, tab, tabDisplayLabel(tab));
  return <LanternLamp look={look} size={20} label={label} className="ln-tab-lamp" data-ln-pty={`${scope}:${tab.key}`} />;
}
