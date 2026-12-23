import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { composerHistory } from "../../lib/agents/agentReader";
import type { ReaderLive } from "../../lib/agents/readerLive";
import { forgetSentPrompts, isCodexPermissions, pendingDueAt, runsAtOnce, type SentPrompt } from "../../lib/agents/sentPrompts";
import { registerQueueMoves } from "../../lib/agents/readerSteering";
import { queueFamily, sendQueuedNow, steerCodexQueue, takenPrompts, type QueuePullDriver } from "../../../mobile-web/src/terminal/queuePull";
import type { SubagentStep } from "../../../mobile-web/src/terminal/subagents";
import { slashCommand } from "../../../mobile-web/src/terminal/transcriptTurns";
import { recordedRun, recordsPrompt } from "../../../mobile-web/src/terminal/pendingPrompts";
import type { TranscriptEntry } from "../../../mobile-web/src/api";

/** The prompts waiting in the CLI's own queue: which they are, and the moves on
 * them the bubbles, the composer and keyboard steering share. */
export function useReaderQueue({ ptyId, live, tabFamily, sendTarget, pending, entries, openStep, browsed, paneDriver, stoppableRef, takeBackRef }: {
  ptyId: string;
  live: ReaderLive;
  tabFamily: ReturnType<typeof queueFamily>;
  /** The tab's prompts are sent to it under this id. */
  sendTarget: string | undefined;
  /** The prompts still drawn as sending. */
  pending: readonly SentPrompt[];
  entries: readonly TranscriptEntry[];
  openStep: SubagentStep | undefined;
  browsed: boolean;
  paneDriver: () => QueuePullDriver;
  /** Set to the prompts a stop may hand back. */
  stoppableRef: MutableRefObject<() => { text: string; id?: number }[]>;
  takeBackRef: MutableRefObject<((text: string, cleared: boolean) => void) | null>;
}) {
  /** The CLI whose queue the moves on it can read, the turn running: Claude,
   * Codex, and OpenCode while its mini footer counts one. */
  const queueCli = live.working && (tabFamily !== "opencode" || live.openCodeQueued) ? tabFamily : null;
  /** What ↑ in the composer can take back out of the CLI's queue: the prompts
   * still sending while its turn runs. */
  const queuedPrompts = useMemo(() => (queueCli ? pending.filter((item) => !runsAtOnce(item.text, queueCli)) : []), [queueCli, pending]);
  /** A queued bubble's Send now: Claude's Ctrl+X Ctrl+S, which keeps the
   * turn's running command and never hands the prompt back; the others' stop. */
  const steeringQueue = useRef(false);
  const sendQueued = () => {
    if (!queueCli || steeringQueue.current) return;
    if (queueCli !== "codex") {
      void sendQueuedNow(paneDriver(), queueCli);
      return;
    }
    steeringQueue.current = true;
    const queued = [...queuedPrompts];
    void steerCodexQueue(paneDriver(), queued.map((item) => item.text)).then((result) => {
      if (!result.unsent) return;
      dropPending(takenPrompts(queued, result).map((item) => item.id));
      takeBackRef.current?.(result.unsent, result.cleared);
    }).finally(() => { steeringQueue.current = false; });
  };
  stoppableRef.current = () => [
    ...entries.filter((entry) => entry.kind === "prompt").slice(-3).map((entry) => ({ text: entry.text })),
    ...pending.map((item) => ({ text: item.text, id: item.id })),
  ];
  const dropPending = useCallback((ids: number[]) => {
    if (sendTarget) forgetSentPrompts(sendTarget, ids);
  }, [sendTarget]);
  /** The composer's pull, for the sending bubbles' Cancel and edit. */
  const pullQueued = useRef<(() => void) | null>(null);
  /** What ↑ in the composer walks: the session's prompts, as the CLI's box. */
  const history = useMemo(() => composerHistory(entries, pending.map((item) => item.text)), [entries, pending]);
  // Keyboard steering's Send now / Cancel and edit act on the same queue the
  // bubbles' buttons do, and only while those buttons are drawn.
  const queueMovesLatest = useRef({ shown: false, send: sendQueued });
  queueMovesLatest.current = { shown: !openStep && !browsed && queuedPrompts.length > 0, send: sendQueued };
  useEffect(() => registerQueueMoves(ptyId, {
    available: () => queueMovesLatest.current.shown,
    send: () => queueMovesLatest.current.send(),
    pull: () => pullQueued.current?.(),
  }), [ptyId]);
  return { queueCli, queuedPrompts, sendQueued, dropPending, pullQueued, history };
}

/** Lets a sent prompt's bubble go once the conversation records it, or once it
 * has waited long enough. Returns whether one was let go unrecorded. */
export function useRecordedPrompts({ entries, pending, visible, sendTarget, tabFamily, live, picking, workingSeenAt }: {
  entries: readonly TranscriptEntry[];
  pending: readonly SentPrompt[];
  visible: boolean;
  sendTarget: string | undefined;
  tabFamily: ReturnType<typeof queueFamily>;
  live: ReaderLive;
  picking: boolean;
  /** When a read last saw the agent at work. */
  workingSeenAt: MutableRefObject<number>;
}): boolean {
  const [pendingTick, setPendingTick] = useState(0);
  /** A sent prompt was let go without the stored conversation recording it
   * (a store the Reader cannot read, a CLI that kept the turn elsewhere): the
   * turn is only in the terminal. The entry count at that moment — the
   * notice stays until the conversation gains a turn. */
  const [unrecordedAt, setUnrecordedAt] = useState<number | null>(null);
  // A sent prompt shows until the transcript records it (by its words — a
  // long one's opening, the record cut at its bound — at or after the moment
  // it went) or it has waited long enough to be let go. Only while shown: a
  // hidden pane's screen is not read, so the agent may be at work unseen.
  useEffect(() => {
    if (pending.length === 0 || !visible || !sendTarget) return;
    const now = Date.now();
    // A command the CLI runs at once is let go on its own short clock (`pendingDueAt`).
    const dueAt = (item: SentPrompt) => pendingDueAt(item, tabFamily, workingSeenAt.current);
    // A bare `/prefix` is recorded as the command the CLI's popup completed
    // it to (`/clea` → `/clear`).
    const recorded = (item: SentPrompt) => {
      const sent = item.text.trim();
      const prefix = /^\/[\w-]+$/u.test(sent) ? sent : null;
      return entries.some((entry) =>
        entry.kind === "prompt"
        && (recordsPrompt(entry, sent) || (!!prefix && !!slashCommand(entry.text)?.name.startsWith(prefix))
          || recordedRun(entry, pending.map((other) => other.text.trim())).includes(pending.indexOf(item)))
        && (!entry.at || Date.parse(entry.at) >= item.sentAt - 5_000));
    };
    const left = pending.filter((item) => now < dueAt(item) && !recorded(item));
    if (left.length !== pending.length) {
      const gone = pending.filter((item) => !left.includes(item));
      // An OpenCode command is never recorded: its going says nothing is missing.
      // Nor is a Codex one whose picker the chat shows; another's answer (or
      // its refusal mid-turn) stands only in the terminal, as the notice says.
      const missesNothing = (item: SentPrompt) => runsAtOnce(item.text, tabFamily)
        && (tabFamily === "opencode" || isCodexPermissions(item.text, tabFamily) || !!live.question || picking);
      if (gone.some((item) => !recorded(item) && !missesNothing(item))) setUnrecordedAt(entries.length);
      forgetSentPrompts(sendTarget, gone.map((item) => item.id));
      return;
    }
    // Nothing new may come in to look again: let the first one go on time.
    const due = Math.min(...left.map(dueAt)) - now;
    const timer = setTimeout(() => setPendingTick((tick) => tick + 1), due);
    return () => clearTimeout(timer);
  }, [entries, pending, visible, sendTarget, pendingTick, tabFamily]);
  useEffect(() => {
    if (unrecordedAt !== null && entries.length > unrecordedAt) setUnrecordedAt(null);
  }, [entries.length, unrecordedAt]);
  const unrecorded = unrecordedAt !== null;
  return unrecorded;
}
