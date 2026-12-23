import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useT } from "../../lib/i18n";
import type { SessionTranscript } from "../../lib/agents/agentReader";
import { NO_LIVE, answerKeys, answerTextKeys, readReaderLive, sameReaderLive, tabStepKeys, type ReaderLive } from "../../lib/agents/readerLive";
import { isAiOffRefusal } from "../../lib/aiSwitch";
import { agentFamily } from "../../../shared/agentComposer";
import { terminalFor, watchTerminal } from "../../lib/terminal/terminalRegistry";
import { useActivityStore } from "../../stores/activity";
import { typePaneKeys } from "../../lib/agents/paneKeys";
import { dialogOnScreen } from "../../lib/agents/dialogOnScreen";
import { withWaitingEntry } from "../../lib/agents/liveCardGate";
import { dialogSeenFor, entryStands, waitingQuestion } from "../../../mobile-web/src/terminal/askedQuestion";
import { useAgentModelsStore, useAgentTabModelTag } from "../../stores/agents/agentModels";
import type { TabEntry } from "../../stores/tabs";

/** How soon after the pane's output the live screen is read again, and how
 * often regardless (the busy row's timer, a pane not created yet). */
const LIVE_SETTLE_MS = 250;
const LIVE_POLL_MS = 1500;
/** How long an answered dialog stays unclickable while the session redraws. */
const ANSWER_WAIT_MS = 3000;
/** How long the dialog an answer brought up stays unclickable. A CLI asks
 * its next question at once and in the same place — Codex's "Hooks need
 * review" under its folder question, both with their first row first — so the
 * second click of a double-click, meant for the answered row, took the new
 * dialog's first row (`Review hooks`) unseen. */
const NEXT_DIALOG_HOLD_MS = 600;

/** The pane's live screen as the Reader draws it, the stored question laid over
 * it (`withWaitingEntry`). */
export function useReaderLive({ ptyId, visible, agentLabel, steeringPrompt, transcript, browsed }: {
  ptyId: string;
  visible: boolean;
  agentLabel: string;
  /** Steering or its prompt box holds the keyboard. */
  steeringPrompt: boolean;
  transcript: SessionTranscript | null;
  /** An earlier chat is shown in place of the session's. */
  browsed: boolean;
}) {
  const [screenLive, setLive] = useState<ReaderLive>(NO_LIVE);
  /** When a read last saw the agent at work: a sent prompt waits from then. */
  const workingSeenAt = useRef(0);
  /** The tab's lamp says it asks (its hooks, else the screen). */
  const lampAsking = useActivityStore((state) => state.attentionByTab[ptyId] === "decision");
  /** The question Claude is blocked on, from the stored session: its words and
   * previews, laid over the screen's rows (or standing alone, read-only, while
   * the dialog is not drawn yet and the lamp says it asks) — `withWaitingEntry`.
   * The earlier chat browsed in place of the session has none. */
  const waitingAsk = useMemo(
    () => (transcript?.available && !browsed && agentFamily(agentLabel) === "claude" ? waitingQuestion(transcript.entries) : null),
    [transcript, browsed, agentLabel],
  );
  /** The entry a dialog was last on screen for: once answered, the lamp can
   * still say decision for a moment and the stored session still holds the
   * call as waiting, so a spent entry never stands alone again
   * (`entryStands`, the phone's rule too). */
  const dialogSeen = useRef<string | null>(null);
  const live = useMemo(() => {
    dialogSeen.current = dialogSeenFor(dialogSeen.current, waitingAsk, !!screenLive.question);
    return withWaitingEntry(screenLive, waitingAsk, lampAsking && (!waitingAsk || entryStands(dialogSeen.current, waitingAsk)));
  }, [screenLive, lampAsking, waitingAsk]);
  // The live screen: read on the pane's output (settled). The slow clock runs
  // only while the pane has no terminal yet (it builds its xterm on first
  // show); once one exists its own write event drives every read — the busy
  // row's timer is repainted — and the registry says when the terminal is
  // built, swapped under the Reader (a respawn) or retired.
  useEffect(() => {
    if (!visible) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let subscribed: { term: NonNullable<ReturnType<typeof terminalFor>>; dispose: () => void } | undefined;
    let clock: ReturnType<typeof setInterval> | undefined;
    const read = () => {
      settle = undefined;
      const term = terminalFor(ptyId);
      if (!term) {
        subscribed?.dispose();
        subscribed = undefined;
        clock ??= setInterval(read, LIVE_POLL_MS);
        return;
      }
      if (clock) {
        clearInterval(clock);
        clock = undefined;
      }
      if (subscribed?.term !== term) {
        subscribed?.dispose();
        const writes = term.onWriteParsed(() => { settle ??= setTimeout(read, LIVE_SETTLE_MS); });
        subscribed = { term, dispose: () => writes.dispose() };
      }
      const next = readReaderLive(term.buffer.active, agentLabel, term.cols, { steering: steeringPrompt });
      if (next.working) workingSeenAt.current = Date.now();
      setLive((previous) => (sameReaderLive(previous, next) ? previous : next));
    };
    read();
    const unwatch = watchTerminal(ptyId, read);
    return () => {
      unwatch();
      if (clock) clearInterval(clock);
      if (settle) clearTimeout(settle);
      subscribed?.dispose();
    };
  }, [visible, ptyId, agentLabel, steeringPrompt]);
  return { live, lampAsking, workingSeenAt };
}

/** Answers to the dialog on screen: the keys of a row, its typed words or a
 * walk along its steps, and the dialog held until the session redraws. */
export function useReaderAnswers({ ptyId, agentLabel, live, stuck }: {
  ptyId: string;
  agentLabel: string;
  live: ReaderLive;
  /** The chat is kept at its end; an answer puts it back there. */
  stuck: MutableRefObject<boolean>;
}) {
  const [answered, setAnswered] = useState("");
  /** Why the last answer's keys did not reach the session: the AI switch (⏻)
   * refuses typing into an agent, or the write itself failed. */
  const [answerFailure, setAnswerFailure] = useState<"aiOff" | "write" | null>(null);
  /** What `answered` waits on: a row's answer, or a walk along the tab row. */
  const [answeredBy, setAnsweredBy] = useState<"row" | "step">("row");
  /** The dialog drawn in place of an answered one, while it is held
   * (`NEXT_DIALOG_HOLD_MS`). */
  const [heldSignature, setHeldSignature] = useState("");
  // An answered dialog is clickable again once it is redrawn as something
  // else, or — the keys did not land — after a short wait.
  useEffect(() => {
    if (!answered) return;
    if (live.signature !== answered) {
      setAnswered("");
      if (live.question) setHeldSignature(live.signature);
      return;
    }
    const stuckTimer = setTimeout(() => setAnswered(""), ANSWER_WAIT_MS);
    return () => clearTimeout(stuckTimer);
  }, [answered, live.signature]);
  useEffect(() => {
    if (!heldSignature) return;
    const holdTimer = setTimeout(() => setHeldSignature(""), NEXT_DIALOG_HOLD_MS);
    return () => clearTimeout(holdTimer);
  }, [heldSignature]);
  /** The dialog on screen takes no answer: one is on its way, or it has just
   * replaced the one answered. */
  const held = (!!answered && answered === live.signature) || (!!heldSignature && heldSignature === live.signature);
  const answerFailed = (error: unknown) => {
    setAnswered("");
    setAnswerFailure(isAiOffRefusal(error) ? "aiOff" : "write");
  };
  useEffect(() => setAnswerFailure(null), [live.signature]);

  const answer = (index: number) => {
    const question = live.question;
    const option = question?.options.find((entry) => entry.index === index);
    if (!question || question.readOnly || !option || answered || held) return;
    const keys = answerKeys(question, option);
    if (keys.length === 0) return;
    setAnswered(live.signature);
    setAnswerFailure(null);
    setAnsweredBy("row");
    stuck.current = true;
    void typePaneKeys(ptyId, keys, () => dialogOnScreen(ptyId, agentLabel)).catch(answerFailed);
  };
  /** Answers the free-text row with the words typed under it. */
  const answerText = (index: number, text: string) => {
    const question = live.question;
    const option = question?.options.find((entry) => entry.index === index);
    if (!question || question.readOnly || !option || answered || held) return;
    const keys = answerTextKeys(question, option, text);
    if (keys.length === 0) return;
    setAnswered(live.signature);
    setAnswerFailure(null);
    setAnsweredBy("row");
    stuck.current = true;
    void typePaneKeys(ptyId, keys, () => dialogOnScreen(ptyId, agentLabel)).catch(answerFailed);
  };
  const step = (from: number, to: number) => {
    const keys = tabStepKeys(live, from, to);
    if (!live.question || live.question.readOnly || keys.length === 0 || answered || held) return;
    setAnswered(live.signature);
    setAnswerFailure(null);
    setAnsweredBy("step");
    void typePaneKeys(ptyId, keys).catch(answerFailed);
  };
  return { answered, answeredBy, answerFailure, held, answer, answerText, step };
}

/** The model and effort the chat names for the session, and its working line. */
export function useReaderModel({ scope, tab, visible, live, transcript }: {
  scope: string;
  tab: TabEntry | undefined;
  visible: boolean;
  live: ReaderLive;
  transcript: SessionTranscript | null;
}) {
  const t = useT();
  const modelTag = useAgentTabModelTag(scope, tab);
  /** The working row's name for the agent, as the phone's says it: the model
   * the session prints, its first word (`Opus is working…`). */
  const workingModel = (live.status?.model ?? modelTag)?.trim().split(/\s+/)[0];
  // The model store otherwise reads at a turn's edges or when a roster polls, so
  // a Claude tab opened here showed a bare "Model" until its first answer. Read
  // on show, and again every few seconds while no source names one.
  const modelKnown = !!(live.status?.model ?? modelTag);
  useEffect(() => {
    if (!visible || !tab) return;
    const read = () => {
      const models = useAgentModelsStore.getState();
      void models.refresh(scope, tab);
      void models.refreshScreen(scope, tab);
    };
    read();
    if (modelKnown) return;
    const timer = setInterval(read, 3_000);
    return () => clearInterval(timer);
    // `tab` changes on every tab edit; its key and launch id are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, scope, tab?.key, tab?.sessionId, modelKnown]);
  const workingLine = workingModel ? t("terminal.reader.workingModel", { model: workingModel }) : t("terminal.reader.working");
  /** The reasoning effort last seen: Claude Code prints it only on its busy
   * row, so the facts row also takes the one its transcript records (every
   * answer, and a `/effort`'s confirmation) and the one just picked there —
   * whichever changed last. */
  const [seenEffort, setSeenEffort] = useState<string | undefined>();
  const workingEffort = live.working?.effort;
  useEffect(() => { if (workingEffort) setSeenEffort(workingEffort); }, [workingEffort]);
  const recordedEffort = transcript?.available ? transcript.effort : undefined;
  useEffect(() => { if (recordedEffort) setSeenEffort(recordedEffort); }, [recordedEffort]);
  return { modelTag, workingLine, seenEffort, setSeenEffort };
}
