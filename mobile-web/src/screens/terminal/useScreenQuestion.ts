// The choice the phone's agent session is waiting on, read off its screen and
// matched with the stored session's own record of it.
// Where `exhaustive-deps` cannot tell that a ref the screen passes in is
// stable, the rule is disabled at the site.
import { type MessageEdit } from "../../terminal/rewind/edit";
import { useMemo, type MutableRefObject } from "react";
import { type TabRow, type TranscriptEntry } from "../../api";
import { type ReadableLine } from "../../terminal/readableScreen";
import { inputFrameStart } from "../../terminal/statusLine";
import { readLiveQuestion } from "../../terminal/liveDialog";
import { dialogFooterShown, readCodexHooksPage } from "../../terminal/selectPrompt";
import { isAntigravityTab, readAntigravityFirstRun } from "../../terminal/antigravity";
import { isLiveEcho } from "../../terminal/chatTurns";
import { waitingQuestion } from "../../terminal/askedQuestion";
import { useAskedCard } from "./useAskedCard";

export function useScreenQuestion({
  tab, liveScreen, painted, altScreen, sessionFocus, sessionEntries, agentLabel, paneColumns, messageEdit,
}: {
  tab: TabRow;
  liveScreen: ReadableLine[];
  /** The scrollback as the reading view shows it, its input frame cut off. */
  painted: ReadableLine[];
  altScreen: boolean;
  sessionFocus: boolean;
  sessionEntries: TranscriptEntry[];
  agentLabel: string;
  paneColumns: MutableRefObject<number>;
  /** While a message is being rewound to, its dialog is not a question. */
  messageEdit: MessageEdit;
}) {
  /** The live screen after the last prompt echo — what the session is
   * drawing right now. Shown under the stored session while it holds a
   * choice the session is waiting on, which the transcript cannot carry. */
  const liveTail = useMemo(() => {
    if (!sessionFocus) return [];
    // Codex's hooks page replaces the input box, whose `›` its highlighted
    // row reads as: it is read off the whole screen. So is Antigravity's
    // first-run step, whose highlight is its box's `>`.
    if (readCodexHooksPage(liveScreen, agentLabel)
      || (isAntigravityTab(agentLabel) && readAntigravityFirstRun(liveScreen))) return liveScreen;
    // On the alternate screen that tail is the frame itself, cut at its input
    // box the way `painted` cuts the scrollback's: a fullscreen agent draws its
    // session there, so a question of its own reaches the phone in no other
    // way. A frame that holds no dialog reaches the reader in no other way
    // either — only `liveQuestion` reads this, never the view.
    const screen = altScreen ? liveScreen.slice(0, inputFrameStart(liveScreen, agentLabel)) : painted;
    let start = 0;
    screen.forEach((line, index) => { if (isLiveEcho(line, agentLabel)) start = index + 1; });
    return screen.slice(start);
  }, [sessionFocus, altScreen, liveScreen, painted, agentLabel]);
  /** The choice the session is waiting on, read off the live screen. On the
   * phone it is answered by tapping a row, so what is kept is the dialog
   * itself — its rows, and where on the tail they start — not just that there
   * is one. */
  const screenQuestion = useMemo(
    () => readLiveQuestion(liveTail, liveScreen, agentLabel, paneColumns.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveTail, liveScreen, agentLabel],
  );
  /** The question Claude is blocked on, from the stored session
   * (`askedQuestion`): its words and previews over the screen's rows, or —
   * while the dialog is not drawn yet — a read-only card of its own. The phone
   * has no live lamp (`tab.agent_status` is the tab list's snapshot from when
   * this screen opened), so the entry alone stands only while the screen shows
   * no input box, or a busy row over one (`entryCardAllowed`); an idle session
   * with a leftover record shows nothing. */
  const waitingAsk = useMemo(
    () => (sessionFocus && tab.kind === "agent" ? waitingQuestion(sessionEntries) : null),
    [sessionFocus, tab.kind, sessionEntries],
  );
  const askedCard = useAskedCard({ waitingAsk, screenQuestion, liveTail, liveScreen, agentLabel });
  const liveQuestion = messageEdit.rewinding ? null : askedCard?.question ?? screenQuestion;
  /** A dialog the session is waiting on whose rows `readSelectPrompt` could
   * not read: the chat says so and offers the screen, rather than showing
   * nothing while the session waits. */
  const unreadQuestion = useMemo(
    () => sessionFocus && !liveQuestion && dialogFooterShown(liveScreen),
    [sessionFocus, liveQuestion, liveScreen],
  );
  return { liveTail, askedCard, liveQuestion, unreadQuestion };
}
