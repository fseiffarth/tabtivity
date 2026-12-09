import { useUiStyle } from "../../hooks/useUiStyle";
import { tabDisplayLabel } from "../../lib/agents/autoTabName";
import type { TabEntry } from "../../stores/tabs";
import { LanternLamp } from "./LanternLamp";
import { TabLampGlyph } from "./TabLampGlyph";
import { useLanternBloom } from "./LanternBloom";
import { isLampTab, useTabLantern } from "./tabLantern";

/**
 * A tab's lantern in the tab strip and the popout strip (plan B1): the 20 px
 * lamp in place of Classic's status mark, with the bloom on a 450 ms hold or a
 * right click (B4; the tab's own menu stays on the rest of the tab).
 * `data-ln-pty` is what the Quay's Surfacing flight and the Threads overlay
 * find it by. Nothing in Classic, and nothing for a viewer tab. The core
 * shows the tab kind's symbol ({@link TabLampGlyph}), not the CLI's letter;
 * the label still names the CLI.
 */
export function TabLamp({ scope, tab }: { scope: string; tab: TabEntry }) {
  if (useUiStyle() !== "lantern" || !isLampTab(tab.kind)) return null;
  return <TabLampLit scope={scope} tab={tab} />;
}

function TabLampLit({ scope, tab }: { scope: string; tab: TabEntry }) {
  const { look, label, state } = useTabLantern(scope, tab, tabDisplayLabel(tab));
  const bloom = useLanternBloom({ scope, tab, state, look, label });
  return (
    <>
      <LanternLamp look={look} size={20} glyph={<TabLampGlyph kind={tab.kind} />} label={label} title={label} className="ln-tab-lamp" data-ln-pty={`${scope}:${tab.key}`} {...bloom.handlers} />
      {bloom.element}
    </>
  );
}
