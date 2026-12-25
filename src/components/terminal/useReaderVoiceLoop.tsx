import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import type { ReaderLive } from "../../lib/agents/readerLive";
import { UntestedTag } from "../common/UntestedTag";
import { useReaderReadAloud } from "./ReaderReadAloud";
import { useAgentTurn } from "../../lib/voice/agentTurn";
import { useExperimental } from "../../lib/experimental";
import { useSettingsStore } from "../../stores/settings";
import { questionSpeech, voicePick, voicePickable } from "../../../mobile-web/src/handsFree";
import { isStopWord } from "../../../shared/voice";
import type { VoicePick, VoicePickResult } from "../../../shared/handsFree";
import { transcriptTurns } from "../../../mobile-web/src/terminal/transcriptTurns";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import type { ReaderVoiceLoop } from "./ReaderComposer";

/** The Chat's voice loop (docs/desktop_voice_plan.md step 4): read-aloud, the
 * hands-free answers to a question on screen, and their two chips, as the
 * composer takes them (`ReaderVoiceLoop`). */
export function useReaderVoiceLoop({ ptyId, tabKey, visible, entries, live, answered, held, picking, answer, workingLine, transcriptRead }: {
  ptyId: string;
  tabKey: string;
  visible: boolean;
  /** The session's own entries, never an open subagent's. */
  entries: readonly TranscriptEntry[];
  live: ReaderLive;
  answered: string;
  held: boolean;
  picking: boolean;
  answer: (index: number) => void;
  workingLine: string;
  transcriptRead: boolean;
}): ReaderVoiceLoop {
  const t = useT();
  // Voice (docs/desktop_voice_plan.md step 4): read-aloud speaks the session's
  // working row as a turn begins and its new answer once the turn ends; hands-free (experimental) loops the mic
  // around it. Both speak the session's conversation, not an open subagent's.
  const voiceSettings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const handsFreeFlag = useExperimental("voice_hands_free");
  const readAloudOn = voiceSettings?.voice_read_aloud ?? false;
  const handsFreeOn = handsFreeFlag && (voiceSettings?.voice_hands_free_on ?? false);
  const sessionTurns = useMemo(() => transcriptTurns(entries), [entries]);
  const lastAnswer = useMemo(() => {
    for (let index = sessionTurns.length - 1; index >= 0; index -= 1) if (sessionTurns[index].kind === "answer") return sessionTurns[index].key;
    return null;
  }, [sessionTurns]);
  const [voiceListening, setVoiceListening] = useState({ on: false, over: false });
  const onVoiceListening = useCallback((on: boolean, over: boolean) => {
    setVoiceListening((prev) => (prev.on === on && prev.over === over ? prev : { on, over }));
  }, []);
  const agentTurn = useAgentTurn(ptyId, readAloudOn || handsFreeOn);
  const readAloud = useReaderReadAloud({
    readId: ptyId,
    tabKey,
    enabled: readAloudOn,
    visible,
    listening: voiceListening.on && !voiceListening.over,
    turns: sessionTurns,
    turnEnd: agentTurn.endKey,
    working: agentTurn.working,
    turnStart: agentTurn.startKey,
    workingLine,
  });
  /** Hands-free: a settled utterance that picks a row of a question on screen
   * is *staged* — "Heard: 2", then the send guard's chime and cancel window —
   * and answers it as a click would only when the window closes
   * (`commitVoicePick`). Voice never answers a dialog that is not positively a
   * question (`voicePickable`: a permission dialog, a picker, an unrecognised
   * shape): such a segment is dropped, never typed as a prompt (a digit sent
   * while the dialog is up would answer it). "refused" drops; null is dictation. */
  const pickByVoice = (utterance: string): VoicePickResult => {
    const question = live.question;
    if (!question || answered || held || picking) return null;
    if (!voicePickable(question)) return isStopWord(utterance) ? null : "refused";
    const option = voicePick(utterance, question);
    if (!option) return null;
    return { key: live.signature, index: option.index, heard: `${option.number}. ${option.label.trim()}` };
  };
  const pickRef = useRef(pickByVoice);
  pickRef.current = pickByVoice;
  const pickVoice = useCallback((utterance: string) => pickRef.current(utterance), []);
  /** The window closed on a staged pick: it answers only the dialog it was
   * heard on, and only if that is still a question nothing else answered. */
  const commitVoicePick = (pick: VoicePick) => {
    const question = live.question;
    if (!question || live.signature !== pick.key || !voicePickable(question)) return;
    answer(pick.index);
  };
  const commitPickRef = useRef(commitVoicePick);
  commitPickRef.current = commitVoicePick;
  const commitVoice = useCallback((pick: VoicePick) => commitPickRef.current(pick), []);
  // Hands-free with read-aloud: a dialog waiting on the user is read out, its
  // rows by number, once per dialog, so it can be answered by voice.
  const spokenQuestion = useRef("");
  useEffect(() => {
    if (!live.question || picking) {
      spokenQuestion.current = "";
      return;
    }
    if (!handsFreeOn || !readAloudOn || !visible || held || spokenQuestion.current === live.signature || !voicePickable(live.question)) return;
    spokenQuestion.current = live.signature;
    readAloud.say(`question:${live.signature}`, questionSpeech(live.ask, live.question));
  }, [live.question, live.signature, live.ask, picking, handsFreeOn, readAloudOn, visible, held, readAloud]);
  const voiceChips = <>
    <button
      type="button"
      className={`terminal-reader-chip${readAloudOn ? " active" : ""}`}
      aria-pressed={readAloudOn}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (readAloudOn) readAloud.stop();
        void updateSettings({ voice_read_aloud: !readAloudOn });
      }}
      title={t("terminal.reader.voice.readAloudHint")}
    >
      {t("terminal.reader.voice.readAloud")} <UntestedTag id="terminal.reader.voice.readAloud" />
    </button>
    {handsFreeFlag && (
      <button
        type="button"
        className={`terminal-reader-chip${handsFreeOn ? " active" : ""}`}
        aria-pressed={handsFreeOn}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void updateSettings({ voice_hands_free_on: !handsFreeOn })}
        title={t("terminal.reader.voice.handsFreeHint")}
      >
        {t("terminal.reader.voice.handsFree")} <UntestedTag id="terminal.reader.voice.handsFree" />
      </button>
    )}
  </>;
  return {
    handsFree: handsFreeOn,
    reading: readAloud.owed,
    lastAnswer,
    pick: pickVoice,
    commitPick: commitVoice,
    stopReading: readAloud.stop,
    readProblem: readAloud.problem,
    onListening: onVoiceListening,
    chips: voiceChips,
    turns: sessionTurns,
    transcriptRead,
    markRead: readAloud.markRead,
  };
}
