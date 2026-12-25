import { useNeedYouCount } from "../cockpit/useNeedYouCount";
import { useActivityStore } from "../../stores/activity";
import { useGitDirtyStore } from "../../stores/gitDirty";
import { useSidePanelCounts } from "../../stores/sidePanelCounts";
import { BOX_SCOPE_PREFIX } from "../../stores/boxes";
import { dotFlagColor } from "../../lib/theme/gitColors";
import type { SidePanelBadgeInput } from "./SidePanelViewBadge";

/**
 * What the edge rail's badges read (`sidePanelBadgeOf`). The Git button's
 * marker is the colour of the project's next git step (add, commit, push), from
 * the same reading as the project pill's dot, kept current by the `.git`
 * watcher so it shows with the panel closed; a box or a remote project has no
 * such reading. The counts are the panel's last known ones, Agents' dot is on
 * while one of the scope's tabs waits on a decision, and Inbox counts the
 * agents waiting anywhere.
 */
export function useRailBadgeInput(scope: string, activeId: string | null, remote: boolean): SidePanelBadgeInput {
  const gitFlag = useGitDirtyStore((s) =>
    activeId && !remote && !scope.startsWith(BOX_SCOPE_PREFIX) ? dotFlagColor(s.byId[activeId]) ?? null : null,
  );
  const counts = useSidePanelCounts(scope);
  const agentsDecision = useActivityStore((s) => s.attentionByScope[scope] === "decision");
  const inboxWaiting = useNeedYouCount();
  return { counts, gitFlag, agentsDecision, inboxWaiting };
}
