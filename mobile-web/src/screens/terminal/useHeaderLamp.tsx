// Lantern's lamp in the phone's chat header, and the bloom a tap opens on it.
import { useT } from "../../../../src/lib/i18n";
import { tabLook, usePhoneLantern } from "../../components/lantern/phoneLantern";
import { lampLabel, TabRowGlyph } from "../../components/lantern/LampButton";
import { LanternBloom } from "../../components/lantern/LanternBloom";
import { bloomActions, type BloomAction } from "../../components/lantern/bloom";
import { useState, type RefObject } from "react";
import { type TabRow } from "../../api";
import { type TerminalViewChoice } from "../../prefs";
import { type SelectPrompt } from "../../terminal/selectPrompt";

export function useHeaderLamp({
  tab, t, tabLabel, view, liveQuestion, liveBusy, lamp, sessionBusy, connected, stopTurn, readableHost,
}: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  tabLabel: string;
  view: TerminalViewChoice;
  liveQuestion: SelectPrompt | null;
  liveBusy: boolean;
  /** The row's own state, once the live screen says nothing more. */
  lamp: NonNullable<TabRow["agent_status"]> | "idle";
  sessionBusy: boolean;
  connected: boolean;
  stopTurn: () => void;
  readableHost: RefObject<HTMLElement>;
}) {
  /** Lantern's chat header (plan C5): the tab's lamp at 56 px, lit by the
   *  live screen (a question on it, a turn at work) over the row's snapshot.
   *  A tap blooms it, always: the tab's name and the files it changed and
   *  sent, plus Answer (brings the question dock into view) and Stop (the
   *  working row's Stop) while they apply. Classic draws none of it. */
  const { lantern, calm: lanternCalm } = usePhoneLantern();
  const [headerBloom, setHeaderBloom] = useState(false);
  const headerLook = tabLook(tab, liveQuestion ? "question" : liveBusy ? "working" : lamp);
  const headerActions = bloomActions({ place: "chat", asking: !!liveQuestion && view === "focus", busy: sessionBusy, connected });
  const headerLampLabel = lampLabel(t, { ...tab, label: tabLabel }, headerLook);
  const headerBloomAct = (action: BloomAction) => {
    setHeaderBloom(false);
    if (action === "stop") stopTurn();
    // The live card, not the first `.transcript-screen`: answered questions
    // earlier in the chat are cards too. After the bloom has closed and handed
    // focus back, so its focus return does not scroll the view away again.
    else if (action === "answer") requestAnimationFrame(() => readableHost.current?.querySelector("[data-live-question]")?.scrollIntoView?.({ block: "center" }));
  };
  const headerBloomView = lantern && headerBloom && <LanternBloom
      look={headerLook}
      glyph={<TabRowGlyph tab={tab} />}
      label={headerLampLabel}
      title={tabLabel}
      tabId={tab.id}
      agent={tab.kind === "agent"}
      chatCard={false}
      actions={headerActions}
      calm={lanternCalm}
      onAction={headerBloomAct}
      onClose={() => setHeaderBloom(false)}
    />;
  return { lantern, headerLook, headerLampLabel, setHeaderBloom, headerBloomView };
}
