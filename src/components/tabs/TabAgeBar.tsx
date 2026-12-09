import type { TabEntry } from "../../stores/tabs/types";
import { tabAgeFraction, tabAgeStyle, tabKindHasAge, useMinuteNow } from "../../lib/agents/tabAge";

/**
 * The thin age bar along an agent tab's lower edge (`lib/agents/tabAge`): as
 * long as the tab's label room while the tab was used within the hour,
 * shorter the longer it has sat unused. Drawn only for an agent tab with a
 * last-use mark (a local-model tab too). Decorative: the hover card says the same in words.
 * Shared by the main strip (`TabBar`), the popout strip and the root console.
 */
export function TabAgeBar({ tab }: { tab: TabEntry }) {
  if (!tabKindHasAge(tab.kind) || tab.lastUsedAt === undefined) return null;
  return <TabAgeBarFill lastUsedAt={tab.lastUsedAt} />;
}

function TabAgeBarFill({ lastUsedAt }: { lastUsedAt: number }) {
  const now = useMinuteNow();
  const fraction = tabAgeFraction(lastUsedAt, now);
  if (fraction === undefined) return null;
  return <span className="tab-age-bar" style={tabAgeStyle(fraction)} aria-hidden="true" />;
}
