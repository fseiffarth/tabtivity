import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import type { ActivityTab } from "../../api";
import { LampButton, lampLabel, TabRowGlyph } from "./LampButton";
import { tabLook } from "./phoneLantern";

/** Asking first, then working, cut off, done: the lamp that wants the reader
 *  leads the row. */
const ORDER: Record<string, number> = { question: 0, working: 1, interrupted: 2, done: 3 };

/**
 * A project row's lamps in Lantern (plan C2, concept §5.2): one 32 px lamp per
 * agent tab the activity list reports at work, asking, cut off or done in
 * this project, its label under it. A tap blooms it (`LanternBloom`). A
 * project with none draws nothing — no empty row. The activity list carries
 * no idle tabs, so the mooring shows what moves, not every tab it holds.
 */
export function MooringLamps({ projectLabel, tabs, onLamp, tagged }: {
  projectLabel: string;
  /** The activity list's tabs of this project. */
  tabs: readonly ActivityTab[];
  onLamp: (tab: ActivityTab) => void;
  /** This row wears the untested pill (the first mooring with lamps). */
  tagged: boolean;
}) {
  const t = useT();
  if (tabs.length === 0) return null;
  const sorted = [...tabs].sort((a, b) => (ORDER[a.agent_status ?? ""] ?? 9) - (ORDER[b.agent_status ?? ""] ?? 9));
  return <div className="ln-mooring" role="group" aria-label={t("lantern.phone.moorings.lamps", { project: projectLabel })}>
    {sorted.map((tab) => {
      const look = tabLook(tab);
      return <LampButton key={tab.id} className="ln-mooring-lamp" look={look} size={32} glyph={<TabRowGlyph tab={tab} />} label={lampLabel(t, tab, look)} caption={tab.label} tabId={tab.id} onClick={() => onLamp(tab)} />;
    })}
    {tagged && isUntested("lantern.phone.moorings") && <span className="untested">{t("mobile.newTab.untested")}</span>}
  </div>;
}
