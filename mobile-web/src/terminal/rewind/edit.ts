/**
 * An earlier message being edited in a chat, desktop and phone: which prompts
 * can be, what a walk needs to find one, and the turns the chat stops showing
 * once the CLI went back. Nothing here touches the CLI before Send.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TranslationKey } from "../../../../src/lib/i18n";
import type { TranscriptEntry } from "../../api";
import type { QueuePullDriver, QueuePullTiming } from "../queuePull";
import type { TranscriptTurn } from "../transcriptTurns";
import { rewindWalk, type RewindResult, type RewindTarget } from "./index";

/** The prompt being edited, found once as the pencil was pressed. */
export interface EditedMessage {
  text: string;
  target: RewindTarget;
  /** The prompt and every record after it (`entryMark`). */
  after: ReadonlySet<string>;
}

/** CLIs whose agent on a remote host goes on in a file the desktop's copy of
 * the conversation does not follow: the chat would never show the edit. */
const HOST_UNREAD: ReadonlySet<string> = new Set(["codex"]);

/** Whether a chat offers the edit. `onHost`: the agent runs on a remote host. */
export function editOffered(family: string, onHost: boolean): boolean {
  return rewindWalk(family) !== null && !(onHost && HOST_UNREAD.has(family));
}

type RewindRefusal = Extract<RewindResult, { ok: false }>["reason"];

const REFUSED: Record<RewindRefusal, TranslationKey> = {
  busy: "terminal.reader.edit.busy",
  not_found: "terminal.reader.edit.notFound",
  not_offered: "terminal.reader.edit.notOffered",
  stuck: "terminal.reader.edit.stuck",
};

/** A prompt the agent has: not a slash command, not one still on its way, and
 * whole, since a shortened one would be sent back shortened. */
export function editableTurn(turn: TranscriptTurn): boolean {
  return turn.kind === "prompt" && !turn.command && turn.pending === undefined && !!turn.stamp && !turn.cut;
}

const entryMark = (entry: TranscriptEntry) => `${entry.kind}\n${entry.at ?? ""}\n${entry.text}`;

/** `turn` among the session's stored records; null once it is not there. */
export function editedMessage(entries: readonly TranscriptEntry[], turn: TranscriptTurn): EditedMessage | null {
  const at = entries.findIndex((entry) => entry.kind === "prompt" && entry.at === turn.stamp && entry.text === turn.text);
  if (at < 0) return null;
  const after = entries.slice(at);
  return {
    text: turn.text,
    target: { text: turn.text, later: after.slice(1).filter((entry) => entry.kind === "prompt").map((entry) => entry.text) },
    after: new Set(after.map(entryMark)),
  };
}

/** `entries` without the turns a rewind dropped; the same array when it holds
 * none, which is what lets the marks go. A CLI may record the rewind only with
 * the next prompt, so until then its store still lists them. */
export function withoutDropped(entries: TranscriptEntry[], dropped: ReadonlySet<string> | null): TranscriptEntry[] {
  if (!dropped || !entries.some((entry) => dropped.has(entryMark(entry)))) return entries;
  return entries.filter((entry) => !dropped.has(entryMark(entry)));
}

/** `entries` without the prompt Claude handed back on a stop, while it is
 * still the newest one and nothing answered it; the same array when that no
 * longer holds, which is what lets the mark go. */
export function withoutTakenBack(entries: TranscriptEntry[], text: string | null): TranscriptEntry[] {
  if (text === null) return entries;
  let at = entries.length - 1;
  while (at >= 0 && entries[at].kind !== "prompt") {
    if (entries[at].kind === "answer") return entries;
    at -= 1;
  }
  if (at < 0 || entries[at].text.trim() !== text.trim()) return entries;
  return [...entries.slice(0, at), ...entries.slice(at + 1)];
}

/** The edit of one tab's chat. `stored`: its records as read. */
export function useMessageEdit(tabId: string, family: string, stored: TranscriptEntry[]) {
  const [editing, setEditing] = useState<EditedMessage | null>(null);
  const [rewinding, setRewinding] = useState(false);
  const [dropped, setDropped] = useState<ReadonlySet<string> | null>(null);
  const walking = useRef(false);
  useEffect(() => { setEditing(null); setDropped(null); }, [tabId]);
  const entries = useMemo(() => withoutDropped(stored, dropped), [stored, dropped]);
  useEffect(() => {
    if (dropped && stored.length > 0 && entries === stored) setDropped(null);
  }, [dropped, stored, entries]);
  const latest = useRef(entries);
  latest.current = entries;

  const start = useCallback((turn: TranscriptTurn) => {
    if (!walking.current) setEditing(editedMessage(latest.current, turn));
  }, []);
  const cancel = useCallback(() => {
    if (!walking.current) setEditing(null);
  }, []);
  /** Takes the CLI back to before the edited message. The reason it did not,
   * or null: the words can then be sent as any prompt. */
  const rewind = async (driver: QueuePullDriver, busy: boolean, timing?: QueuePullTiming): Promise<TranslationKey | null> => {
    const walk = rewindWalk(family);
    if (!editing || !walk) return REFUSED.not_offered;
    if (busy || walking.current) return REFUSED.busy;
    // Prompts sent since the pencil was pressed count too.
    const at = latest.current.findIndex((entry) => entry.kind === "prompt" && editing.after.has(entryMark(entry)));
    const from = at < 0 ? [] : latest.current.slice(at);
    if (from.length === 0 || from[0].text !== editing.text) return REFUSED.not_found;
    const target: RewindTarget = { text: editing.text, later: from.slice(1).filter((entry) => entry.kind === "prompt").map((entry) => entry.text) };
    walking.current = true;
    setRewinding(true);
    try {
      const result = await walk(driver, target, timing);
      if (!result.ok) return REFUSED[result.reason];
      setDropped((current) => new Set([...(current ?? []), ...from.map(entryMark)]));
      setEditing(null);
      return null;
    } catch {
      return REFUSED.stuck;
    } finally {
      walking.current = false;
      setRewinding(false);
    }
  };
  return { entries, editing, rewinding, start, cancel, rewind };
}

export type MessageEdit = ReturnType<typeof useMessageEdit>;
