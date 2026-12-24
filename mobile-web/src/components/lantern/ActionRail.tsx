import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { PlusIcon, SearchIcon } from "../../glyphs";

/** The right edge of a phone held sideways under Lantern: the screen's acts,
 * where the right thumb is. The sections keep the left edge. */
export function ActionRail({ search, newAgent }: { search: () => void; newAgent: () => void }) {
  const t = useT();
  return <aside className="ln-action-rail" aria-label={t("mobile.sideways.actions")}>
    {isUntested("mobile.sideways") && <span className="untested">{t("mobile.newTab.untested")}</span>}
    <button onClick={search}><span aria-hidden="true"><SearchIcon size="22px" /></span>{t("mobile.home.viewSearch")}</button>
    <button className="ln-rail-new" onClick={newAgent}><span aria-hidden="true"><PlusIcon size="22px" /></span>{t("mobile.newAgent.button")}</button>
  </aside>;
}
