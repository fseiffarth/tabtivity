// The phone chat's queued prompts as a whole: how many wait, the two moves on
// the CLI's queue (Send now, Cancel and edit), and a tablet's sheet of them.
import { useT } from "../../../../src/lib/i18n";
import { OptionSheet, type SheetOption } from "../../components/OptionSheet";
import { useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { type TranscriptEntry } from "../../api";
import { type SubagentStep } from "../../terminal/subagents";
import { type ComposerEdit } from "./useComposer";
import { codexSteering, queuedHintShown, queueFamily } from "../../terminal/queuePull";

export function useQueueMoves({
  t, connected, sessionFocus, openStep, sessionEntries, agentAtWork, editing, queueReadable, queuedShown,
  queueCli, screenRows, sendNowWaiting, sendNowOffered, queuePulling, sendQueuedNow, pullQueued, queueSteer,
  queueSheet, setQueueSheet,
}: {
  t: ReturnType<typeof useT>;
  connected: boolean;
  sessionFocus: boolean;
  openStep: SubagentStep | undefined;
  sessionEntries: TranscriptEntry[];
  agentAtWork: boolean;
  editing: ComposerEdit | null;
  queueReadable: boolean;
  queuedShown: boolean;
  queueCli: ReturnType<typeof queueFamily>;
  screenRows: MutableRefObject<() => string[]>;
  sendNowWaiting: boolean;
  sendNowOffered: boolean;
  queuePulling: boolean;
  sendQueuedNow: () => void;
  pullQueued: () => void;
  /** Keyboard steering's way to the same two moves. */
  queueSteer: MutableRefObject<{ shown: boolean; send: () => void; pull: () => void }>;
  queueSheet: boolean;
  setQueueSheet: Dispatch<SetStateAction<boolean>>;
}) {
  // Memoised: the header renders on every keystroke in the composer.
  const queuedCount = useMemo(() => sessionEntries.filter((entry) => entry.kind === "prompt" && entry.queued).length, [sessionEntries]);
  // Where the bubbles carry the pair: the session chat on screen (not the
  // Terminal view, nor a subagent's chat), under a queued prompt.
  const queueMoves = sessionFocus && !openStep && queuedCount > 0 && agentAtWork && !editing && queueReadable && queuedShown;
  /** Send now has put Codex's queue into the turn: it goes in at the next
   * step, and nothing of it is left to send. */
  const queueSteered = queueMoves && queueCli === "codex" && codexSteering(screenRows.current()) && !queuedHintShown(screenRows.current(), "codex");
  const sendNowHeld = sendNowWaiting || queueSteered;
  const queueOptions: SheetOption[] = queueMoves ? [
    // No `sendNowTitle` here: that is the desktop's Esc, and the phone's Send
    // now waits for the queue hint instead (`useComposer`, `send_now`).
    ...(sendNowOffered ? [{ key: "send", label: t("terminal.reader.sendNow"), current: false }] : []),
    { key: "pull", label: t("terminal.reader.cancelEdit"), description: t("terminal.reader.cancelEditTitle"), current: false },
  ] : [];
  queueSteer.current = {
    shown: queueMoves && (sendNowOffered || queueCli !== null),
    send: () => { if (connected && sendNowOffered && !sendNowHeld) sendQueuedNow(); },
    pull: () => { if (connected && !queuePulling) pullQueued(); },
  };
  const pickQueue = (key: string) => {
    if (!connected) return;
    if (key === "send" && !sendNowHeld) sendQueuedNow();
    if (key === "pull" && !queuePulling) pullQueued();
    setQueueSheet(false);
  };
  const queueSheetView = queueSheet && <OptionSheet
      title={t("mobile.queue.title")}
      note={sendNowHeld ? { text: t("mobile.chat.sendNowWaiting") } : undefined}
      options={queueOptions}
      waiting={t("mobile.queue.none")}
      busy={false}
      onPick={pickQueue}
      onClose={() => setQueueSheet(false)}
    />;
  return { queuedCount, sendNowHeld, queueSheetView };
}
