import { useMemo } from "react";

import { useT } from "../../lib/i18n";
import type { RosterRow } from "../../lib/cockpit/roster";
import { useShowsInbox } from "../../stores/inboxShown";
import { CockpitRail } from "../cockpit/CockpitRail";
import { jumpToRow } from "../cockpit/CockpitRoster";
import {
  useDecisionsFor,
  useLoadSchedules,
  useMarkupRefs,
  usePushRequests,
  useScheduleProposals,
} from "../cockpit/useCockpitData";
import { useInboxScopes } from "../cockpit/useInboxData";
import { useNeedYouCount } from "../cockpit/useNeedYouCount";
import { useDocumentVisible } from "../lantern/useDocumentVisible";
import { UntestedTag } from "../common/UntestedTag";
import { SidePanelViewTitle } from "./SidePanelViewTitle";

const rowPick = (row: RosterRow) => jumpToRow(row.ptyId);

/**
 * The side panel's Inbox view (Lantern): the cockpit's Needs-you rail, every
 * group, over every loaded project. Its reads (push requests, schedules,
 * markups, alerts) exist only while the view is on screen: a closed panel or a
 * hidden window mounts none of them.
 */
export function SidePanelInbox({ active }: { active: boolean }) {
  const visible = useDocumentVisible();
  return active && visible ? <InboxBody /> : null;
}

function InboxBody() {
  const t = useT();
  const { scopes, only } = useInboxScopes();
  useShowsInbox(true);
  useLoadSchedules(scopes);
  const push = usePushRequests(scopes);
  const schedules = useScheduleProposals(scopes);
  const markup = useMarkupRefs(scopes);
  const extras = useMemo(() => ({ push, schedules, markup }), [push, schedules, markup]);
  const { decisions, alerts } = useDecisionsFor(scopes, extras);
  // Hide mode is presenting: no mail subjects, appointments or due cards.
  const shown = useMemo(
    () => (only ? { ...decisions, groups: decisions.groups.filter((g) => g.id !== "alerts") } : decisions),
    [decisions, only],
  );
  const waiting = useNeedYouCount(only);
  return (
    <div className="side-panel-scroll sp-list-view side-inbox" style={{ flex: 1, overflowY: "auto" }}>
      <div className="sp-toolbar">
        <SidePanelViewTitle view="inbox" count={waiting} />
        <span className="sp-toolbar-meta">{t("sidePanel.inboxAllProjects")}</span>
        <UntestedTag id="lantern.inbox.panel" />
      </div>
      <CockpitRail decisions={shown} selected={null} alerts={alerts} onPick={rowPick} />
    </div>
  );
}
