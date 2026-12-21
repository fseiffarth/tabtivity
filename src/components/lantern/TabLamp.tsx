import { useUiStyle } from "../../hooks/useUiStyle";
import { tabDisplayLabel } from "../../lib/agents/autoTabName";
import { useT } from "../../lib/i18n";
import { lanternLook } from "../../lib/lantern/look";
import type { TabEntry } from "../../stores/tabs";
import { LanternLamp } from "./LanternLamp";
import { TabLampGlyph } from "./TabLampGlyph";
import { useLanternBloom } from "./LanternBloom";
import { isDeckTab, isLampTab, useTabLantern } from "./tabLantern";

/**
 * A tab's lantern in the tab strip and the popout strip (plan B1): the 20 px
 * lamp in place of Classic's status mark, with the bloom on a 450 ms hold or a
 * right click (B4; the tab's own menu stays on the rest of the tab).
 * `data-ln-pty` is what the Quay's Surfacing flight and the Threads overlay
 * find it by. Nothing in Classic, and nothing for a viewer tab. The core
 * shows the tab kind's symbol ({@link TabLampGlyph}), not the CLI's letter;
 * the label still names the CLI. A deck tab gets a still, idle lamp with its
 * screen symbol ({@link TabDeckLamp}): no state, no bloom, no `data-ln-pty`.
 */
export function TabLamp({ scope, tab }: { scope: string; tab: TabEntry }) {
  if (useUiStyle() !== "lantern") return null;
  if (isDeckTab(tab)) return <TabDeckLamp />;
  if (!isLampTab(tab.kind)) return null;
  return <TabLampLit scope={scope} tab={tab} />;
}

const DECK_LOOK = lanternLook(null, null);

function TabDeckLamp() {
  const t = useT();
  const label = t("viewerLabel.tabdeck");
  return (
    <LanternLamp
      look={DECK_LOOK}
      size={20}
      still
      glyph={<TabLampGlyph kind="embed" viewer="tabdeck" />}
      label={label}
      title={label}
      className="ln-tab-lamp"
    />
  );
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
