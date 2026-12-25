import { useEffect, useRef, useState, type MutableRefObject, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { mergeTranscript, readerRequest, type SessionTranscript } from "../../lib/agents/agentReader";
import { watchedReads } from "../../lib/agents/transcriptWatch";
import type { TabEntry } from "../../stores/tabs";
import type { useReaderPathLinks } from "./useReaderPathLinks";

type LearnPaths = ReturnType<typeof useReaderPathLinks>["learnPaths"];

/** Waits for a read's path lookup `learnt`, except on a conversation's first
 * read (no `version` yet): that one is drawn without waiting. */
async function firstReadOrLearnt(version: string | undefined, learnt: Promise<void>): Promise<void> {
  if (version !== undefined) return learnt;
  void learnt.catch(() => {});
}

/** Reads the session's conversation (or the earlier chat's) while the pane is
 * shown. Returns whether a read has come back since then. */
export function useSessionReads({ visible, scope, tab, cwd, limit, sessionId, chatId, resumedSeq, readTick, learnPaths, remoteHost, version, setTranscript }: {
  visible: boolean;
  scope: string;
  tab: TabEntry | undefined;
  cwd: string | undefined;
  limit: number;
  sessionId: string | undefined;
  chatId: string | undefined;
  /** A change of `resumedSeq` (a resume) or `readTick` reads afresh. */
  resumedSeq: number;
  readTick: number;
  learnPaths: LearnPaths;
  remoteHost: string | null;
  /** The version last read; undefined asks for the whole conversation. */
  version: MutableRefObject<string | undefined>;
  setTranscript: Dispatch<SetStateAction<SessionTranscript | null>>;
}): boolean {
  const tabRef = useRef(tab);
  tabRef.current = tab;
  // Read at once, then whenever the backend's watch on the transcript says it
  // changed (`watchedReads`), with a slow backstop — or every 2 s while the
  // read cannot be watched (nothing on disk yet).
  /** A read has come back since the pane was last shown: what a spoken
   * jump's landing reads must not be the transcript it held while hidden. */
  const [readSinceShown, setReadSinceShown] = useState(false);
  useEffect(() => {
    setReadSinceShown(false);
    if (!visible) return;
    let cancelled = false;
    const stop = watchedReads(async (watch) => {
      const current = tabRef.current;
      if (!current) return false;
      const args = readerRequest(scope, current, cwd, version.current, limit, undefined, chatId, remoteHost);
      if (!args) {
        setTranscript({ available: false, reason: "no_session", entries: [], truncated: false });
        setReadSinceShown(true);
        return false;
      }
      // Every CLI's tool calls and written-out reasoning are shown in the
      // chat (`thinking`), here and on the phone, as one work block per turn.
      const next = await invoke<SessionTranscript>("agent_tab_transcript", { ...args, watch, thinking: true })
        .catch((): SessionTranscript => ({ available: false, reason: "read_failed", entries: [], truncated: false }));
      // The first read is drawn at once, its paths turning into links when
      // their lookup answers: that round trip held the whole chat back. Later
      // reads wait for theirs, so an answer already drawn does not restyle.
      await firstReadOrLearnt(version.current, learnPaths(next.entries, next.shellsRun));
      if (cancelled) return next.watched === true;
      if (!next.unchanged) version.current = next.version;
      setTranscript((previous) => mergeTranscript(previous, next));
      setReadSinceShown(true);
      return next.watched === true;
    });
    return () => {
      cancelled = true;
      stop();
    };
    // `version` and `setTranscript` are the Reader's own ref and setter, the same on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, scope, cwd, limit, sessionId, chatId, resumedSeq, readTick, learnPaths, remoteHost]);
  return readSinceShown;
}

/** Reads the open subagent's conversation; null until it is there. */
export function useSubagentReads({ visible, scope, tab, cwd, subToken, subLimit, sessionId, chatId, learnPaths, remoteHost }: {
  visible: boolean;
  scope: string;
  tab: TabEntry | undefined;
  cwd: string | undefined;
  subToken: string | undefined;
  subLimit: number;
  sessionId: string | undefined;
  chatId: string | undefined;
  learnPaths: LearnPaths;
  remoteHost: string | null;
}): SessionTranscript | null {
  const tabRef = useRef(tab);
  tabRef.current = tab;
  /** The last read of a subagent's conversation, and whose it is — a read
   * that belongs to another subagent is never drawn under this one's bar. */
  const [subRead, setSubRead] = useState<{ token: string; transcript: SessionTranscript } | null>(null);
  // The open subagent's conversation, read as the session is: at once, then
  // on each change while shown — a subagent still at work keeps writing.
  useEffect(() => {
    if (!visible || !subToken) return;
    let cancelled = false;
    let subVersion: string | undefined;
    const stop = watchedReads(async (watch) => {
      const current = tabRef.current;
      if (!current) return false;
      const args = readerRequest(scope, current, cwd, subVersion, subLimit, subToken, chatId, remoteHost);
      if (!args) return false;
      const next = await invoke<SessionTranscript>("agent_tab_transcript", { ...args, watch, thinking: true })
        .catch((): SessionTranscript => ({ available: false, reason: "read_failed", entries: [], truncated: false }));
      await firstReadOrLearnt(subVersion, learnPaths(next.entries, next.shellsRun));
      if (cancelled) return next.watched === true;
      if (!next.unchanged) subVersion = next.version;
      setSubRead((previous) => ({
        token: subToken,
        transcript: mergeTranscript(previous?.token === subToken ? previous.transcript : null, next),
      }));
      return next.watched === true;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [visible, scope, cwd, subToken, subLimit, sessionId, chatId, learnPaths, remoteHost]);
  /** The open subagent's conversation, once read. */
  const subTranscript = subRead && subRead.token === subToken ? subRead.transcript : null;
  return subTranscript;
}

/** Tells the Diffs tab whether it has anything to show. */
export function useChangesProbe({ probeChanges, changesOpen, scope, tab, cwd, subToken, chatId, sessionId, onChangesKnown }: {
  probeChanges: boolean;
  changesOpen: boolean;
  scope: string;
  tab: TabEntry | undefined;
  cwd: string | undefined;
  subToken: string | undefined;
  chatId: string | undefined;
  sessionId: string | undefined;
  onChangesKnown?: (has: boolean) => void;
}): void {
  const tabRef = useRef(tab);
  tabRef.current = tab;
  // Whether the Diffs tab has anything to show: one change read, watched like
  // the chat's. While the tab is open it reads for itself.
  const onChangesKnownRef = useRef(onChangesKnown);
  onChangesKnownRef.current = onChangesKnown;
  useEffect(() => {
    if (!probeChanges || changesOpen) return;
    let cancelled = false;
    let probeVersion: string | undefined;
    const stop = watchedReads(async (watch) => {
      const current = tabRef.current;
      if (!current) return false;
      const args = readerRequest(scope, current, cwd, probeVersion, 0, subToken, chatId);
      if (!args) {
        onChangesKnownRef.current?.(false);
        return false;
      }
      const next = await invoke<{ available: boolean; changes: unknown[]; version?: string; unchanged?: boolean; watched?: boolean }>(
        "agent_tab_changes", { ...args, limit: 1, watch },
      ).catch(() => null);
      if (cancelled) return next?.watched === true;
      if (next && !next.unchanged) {
        probeVersion = next.version;
        onChangesKnownRef.current?.(next.available && next.changes.length > 0);
      } else if (!next) onChangesKnownRef.current?.(false);
      return next?.watched === true;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [probeChanges, changesOpen, scope, cwd, subToken, chatId, sessionId]);
}
