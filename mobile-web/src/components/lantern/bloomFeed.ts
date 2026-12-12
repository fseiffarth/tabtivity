// What a bloom shows of its tab besides the petals: the files the tab
// changed and sent, on a ring around the lamp, and the chat in a card under it
// (its latest turns, earlier ones read in as the reader scrolls up), so the
// front page reads a tab without opening it. The same
// reads as the tab card's Files sheet (`TabFilesSheet`) and the chat.

import { useCallback, useEffect, useMemo, useState } from "react";
import { basename } from "../../../../src/lib/paths";
import { getTranscript, listOutbox, sentName, type OutboxFile, type TranscriptEntry } from "../../api";
import { sameOutbox, OUTBOX_POLL } from "../../outbox";
import { TRANSCRIPT_STEP } from "../../screens/terminal/terminalShared";
import { useChangedFiles } from "../../terminal/chatFiles";
import { startVisiblePoll } from "../../visiblePoll";

export type OrbitFrom = "changed" | "sent";

/** One stop on the ring: a file, or how many more of its kind there are. */
export interface OrbitSlot {
  key: string;
  from: OrbitFrom;
  /** Degrees clockwise from 12. */
  angle: number;
  name?: string;
  more?: number;
}

/** Changed files take the right half, sent ones the left, newest nearest
 *  12 — clear of the petals at 12 / 3 / 6 / 9. */
export const ORBIT_ANGLES: Record<OrbitFrom, readonly number[]> = {
  changed: [45, 72, 108, 135],
  sent: [315, 288, 252, 225],
};

/** The ring's stops for `changed` and `sent` (names, newest first): up to
 *  four of each, the last one counting the rest when there are more. */
export function orbitSlots(changed: readonly string[], sent: readonly string[]): OrbitSlot[] {
  const side = (from: OrbitFrom, names: readonly string[]): OrbitSlot[] => {
    const angles = ORBIT_ANGLES[from];
    const overflow = names.length > angles.length;
    const shown = overflow ? names.slice(0, angles.length - 1) : names;
    const slots: OrbitSlot[] = shown.map((name, index) => ({ key: `${from}:${index}:${name}`, from, angle: angles[index], name }));
    if (overflow) slots.push({ key: `${from}:more`, from, angle: angles[angles.length - 1], more: names.length - shown.length });
    return slots;
  };
  return [...side("changed", changed), ...side("sent", sent)];
}

/** A ring stop's place as a unit vector, y pointing down. */
export function orbitVector(angle: number): { x: number; y: number } {
  const radians = (angle * Math.PI) / 180;
  // `+ 0` turns a rounded -0 into 0.
  const unit = (value: number) => Math.round(value * 1000) / 1000 + 0;
  return { x: unit(Math.sin(radians)), y: unit(-Math.cos(radians)) };
}

/** The chat's prompts and answers, oldest first: no subagent's, no question
 *  still on the tab's own screen (the live card shows it), no empty text. */
export function chatTurns(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  return entries.filter((entry) => (entry.kind === "prompt" || entry.kind === "answer") && !entry.subagent && !entry.blocking && entry.text.trim() !== "");
}

/** A key per turn that outlives a read: earlier turns put in front of it do
 *  not change it, so its bubble stays the same element to hold the scroll by. */
export function turnKeys(turns: readonly TranscriptEntry[]): string[] {
  const seen = new Map<string, number>();
  const keys: string[] = [];
  // Counted from the newest, so a twin read in from further up takes the new number.
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const { kind, at, text } = turns[index];
    const base = `${kind}:${at ?? text.slice(0, 80)}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    keys[index] = count ? `${base}#${count}` : base;
  }
  return keys;
}

const CHAT_POLL = 5_000;
/** Entries the first read asks for: the latest turns, past their steps. */
export const CHAT_READ = 40;
/** The most entries the desktop answers (`agent_transcript::MAX_LIMIT`). */
export const CHAT_MAX = 1000;

/** The tab's changed and sent files as ring stops, re-read while open. */
export function useBloomOrbit(tabId: string | undefined, agent: boolean): OrbitSlot[] {
  const changed = useChangedFiles(tabId ?? "", !!tabId && agent);
  const [sent, setSent] = useState<OutboxFile[]>([]);
  useEffect(() => {
    setSent([]);
    if (!tabId) return;
    return startVisiblePoll((signal) => listOutbox({ tab: tabId }, signal).then((files) => {
      if (signal.aborted || !Array.isArray(files)) return;
      const mine = files.filter((file) => file.from_tab);
      setSent((current) => sameOutbox(current, mine) ? current : mine);
    }), OUTBOX_POLL).stop;
  }, [tabId]);
  return useMemo(() => orbitSlots(
    changed.files.map((file) => basename(file.original ?? file.name)),
    sent.map(sentName),
  ), [changed.files, sent]);
}

export interface BloomFeed {
  /** Null until the first read lands, `[]` for a tab with no chat to read. */
  turns: TranscriptEntry[] | null;
  /** Earlier turns exist that a longer read would bring. */
  earlier: boolean;
  /** A longer read is on its way. */
  loading: boolean;
  loadEarlier: () => void;
}

/** The chat's turns (`chatTurns`), re-read while open: the latest first, and
 *  `TRANSCRIPT_STEP` entries further back with each `loadEarlier`. */
export function useBloomChat(tabId: string | undefined, agent: boolean): BloomFeed {
  const [limit, setLimit] = useState(CHAT_READ);
  const [read, setRead] = useState<{ turns: TranscriptEntry[]; truncated: boolean; limit: number } | null>(null);
  useEffect(() => {
    setRead(null);
    setLimit(CHAT_READ);
  }, [tabId, agent]);
  useEffect(() => {
    if (!tabId || !agent) return;
    // A longer read starts without a version: `unchanged` would bring nothing.
    let version: string | undefined;
    return startVisiblePoll((signal) => getTranscript(tabId, version, limit, signal).then(
      (next) => {
        if (signal.aborted || next.unchanged) return;
        version = next.version;
        setRead({ turns: next.available ? chatTurns(next.entries) : [], truncated: next.available && next.truncated, limit });
      },
      () => {
        // A failed longer read stays `loading`; the next tick asks again.
        if (!signal.aborted) setRead((current) => current ?? { turns: [], truncated: false, limit });
      },
    ), CHAT_POLL).stop;
  }, [tabId, agent, limit]);
  const loading = read !== null && read.limit < limit;
  const earlier = read !== null && read.truncated && read.limit < CHAT_MAX;
  const loadEarlier = useCallback(() => {
    if (earlier && !loading) setLimit(Math.min(CHAT_MAX, limit + TRANSCRIPT_STEP));
  }, [earlier, loading, limit]);
  return { turns: read?.turns ?? null, earlier, loading, loadEarlier };
}
