// What a bloom shows of its tab besides the petals: the files the tab
// changed and sent, on a ring around the lamp, and the chat's last turns in a
// card under it, so the front page reads a tab without opening it. The same
// reads as the tab card's Files sheet (`TabFilesSheet`) and the chat.

import { useEffect, useMemo, useState } from "react";
import { basename } from "../../../../src/lib/paths";
import { getTranscript, listOutbox, sentName, type OutboxFile, type TranscriptEntry } from "../../api";
import { sameOutbox, OUTBOX_POLL } from "../../outbox";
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

/** How many of the chat's last turns the card shows. */
export const CHAT_TAIL = 6;

/** The chat's last prompts and answers, oldest first: no subagent's, no
 *  question still on the tab's own screen (the live card shows it), no
 *  empty text. */
export function chatTail(entries: readonly TranscriptEntry[], count = CHAT_TAIL): TranscriptEntry[] {
  return entries
    .filter((entry) => (entry.kind === "prompt" || entry.kind === "answer") && !entry.subagent && !entry.blocking && entry.text.trim() !== "")
    .slice(-count);
}

const CHAT_POLL = 5_000;
/** Entries one read asks for: enough to find `CHAT_TAIL` turns past steps. */
const CHAT_READ = 40;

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

/** The chat's tail (`chatTail`), re-read while open; null until the first
 *  read lands, `[]` for a tab with no chat to read. */
export function useBloomChat(tabId: string | undefined, agent: boolean): TranscriptEntry[] | null {
  const [entries, setEntries] = useState<TranscriptEntry[] | null>(null);
  useEffect(() => {
    setEntries(null);
    if (!tabId || !agent) return;
    let version: string | undefined;
    return startVisiblePoll((signal) => getTranscript(tabId, version, CHAT_READ, signal).then(
      (next) => {
        if (signal.aborted || next.unchanged) return;
        version = next.version;
        setEntries(next.available ? chatTail(next.entries) : []);
      },
      () => {
        if (!signal.aborted) setEntries((current) => current ?? []);
      },
    ), CHAT_POLL).stop;
  }, [tabId, agent]);
  return entries;
}
