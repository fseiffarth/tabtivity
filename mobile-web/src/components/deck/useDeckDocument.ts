/**
 * The phone's open deck: loaded through `readDeckFile`, parsed and written
 * exactly as the desktop does (`parseDeck` / `serializeDeck`), edited as a
 * `Deck` with an undo stack, and saved back whole by **content
 * compare-and-swap** — the version of the bytes last read or written travels
 * with every save, and the desktop refuses (`file_changed`) when the file is no
 * longer those bytes. A refused save is a **hold**: nothing more is written
 * until the reader reloads, which drops the phone's unsaved edits (no merging).
 *
 * Nothing is written unless an edit was made: opening and closing never save,
 * and an edit undone back to what is on disk saves nothing either.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, MAX_DECK_FILE, readDeckFile, saveDeckFile, type DeckFileRead } from "../../api";
import { parseDeck, serializeDeck } from "../../../../src/lib/viewers/deck/sidecar";
import type { Deck } from "../../../../src/lib/viewers/deck/model";
import { canRedo, canUndo, pushHistory, redoHistory, startHistory, undoHistory, type History } from "./deckHistory";

/** Quiet time after the last edit before it is written, as the desktop's autosave. */
export const SAVE_DEBOUNCE_MS = 1500;

export type SaveState = "clean" | "dirty" | "saving" | "saved" | "failed" | "held";

/** Why the deck cannot be edited here; none when it can. */
export type ReadOnlyReason = "uploads" | "lossy" | "empty" | null;

export type DeckLoad =
  | { status: "loading" }
  | { status: "ready" }
  /** `tooLarge`: the file is past what the phone reads; `parse`: it is not a deck. */
  | { status: "error"; code: string; tooLarge: boolean; parse: boolean; message?: string };

const encoder = typeof TextEncoder === "undefined" ? null : new TextEncoder();
const byteLength = (text: string): number => encoder ? encoder.encode(text).length : text.length;

export interface DeckDocument {
  load: DeckLoad;
  deck: Deck | null;
  /** What the file's read answered: the base plate's row and the images' rows. */
  files: Pick<DeckFileRead, "base" | "assets"> | null;
  readOnly: ReadOnlyReason;
  /** What `parseDeck` discarded, when the deck opened read-only because of it. */
  lossReason: string | undefined;
  save: SaveState;
  /** The `ApiError` code of the last failed save. */
  saveError: string | undefined;
  canUndo: boolean;
  canRedo: boolean;
  /** Applies `next` to the deck as one undo step (same-`key` edits within a
   * moment coalesce). Ignored while the deck is read-only. */
  edit: (next: (deck: Deck) => Deck, key?: string) => void;
  undo: () => void;
  redo: () => void;
  /** Writes what is pending now; resolves true when nothing is left unsaved. */
  flush: () => Promise<boolean>;
  /** Reads the file again, dropping the phone's unsaved edits. */
  reload: () => void;
  /** Bumped by every (re)load: keys what is drawn from the file's bytes. */
  generation: number;
}

export function useDeckDocument(projectId: string, token: string, editable: boolean, debounceMs = SAVE_DEBOUNCE_MS): DeckDocument {
  const [generation, setGeneration] = useState(0);
  const [load, setLoad] = useState<DeckLoad>({ status: "loading" });
  const [history, setHistory] = useState<History<Deck> | null>(null);
  const [files, setFiles] = useState<DeckDocument["files"]>(null);
  const [lossy, setLossy] = useState<string | undefined | false>(false);
  const [save, setSave] = useState<SaveState>("clean");
  const [saveError, setSaveError] = useState<string | undefined>();

  const historyRef = useRef<History<Deck> | null>(null);
  const version = useRef("");
  /** The text the file holds as far as the phone knows: what it read or last wrote. */
  const onDisk = useRef("");
  const dirty = useRef(false);
  const held = useRef(false);
  /** The text of a write whose answer never came (the network dropped, the page
   * was hidden): the desktop may have kept it. A `file_changed` that follows is
   * then our own write, not the desktop's. */
  const unanswered = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));
  const readOnlyRef = useRef<ReadOnlyReason>("uploads");

  const deck = history?.present ?? null;
  const readOnly: ReadOnlyReason = !deck ? null
    : lossy !== false ? "lossy"
    : deck.slides.length === 0 ? "empty"
    : !editable ? "uploads" : null;
  readOnlyRef.current = readOnly ?? (deck ? null : "uploads");

  const commit = (next: History<Deck> | null) => { historyRef.current = next; setHistory(next); };

  // Load (and Reload): the file is read afresh and the history starts over.
  useEffect(() => {
    const controller = new AbortController();
    window.clearTimeout(timer.current);
    dirty.current = false;
    held.current = false;
    unanswered.current = null;
    setLoad({ status: "loading" });
    setSave("clean");
    setSaveError(undefined);
    void readDeckFile(projectId, token, controller.signal).then((read) => {
      if (controller.signal.aborted) return;
      const parsed = parseDeck(read.text, null);
      if (parsed.error) {
        setLoad({ status: "error", code: "parse", tooLarge: false, parse: true, message: parsed.error });
        return;
      }
      version.current = read.version;
      onDisk.current = read.text;
      setFiles({ base: read.base, assets: read.assets });
      setLossy(parsed.lossy ? (parsed.lossReason ?? "") : false);
      commit(startHistory(parsed.deck));
      setLoad({ status: "ready" });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      const code = error instanceof ApiError ? error.code : "error";
      setLoad({ status: "error", code, tooLarge: code === "file_too_large", parse: false });
    });
    return () => controller.abort();
  }, [projectId, token, generation]);

  /** Whether the file now holds exactly `text`; adopts its version when it does. */
  const ownWrite = useCallback(async (text: string): Promise<boolean> => {
    try {
      const read = await readDeckFile(projectId, token);
      if (read.text !== text) return false;
      version.current = read.version;
      onDisk.current = read.text;
      return true;
    } catch {
      return false;
    }
  }, [projectId, token]);

  /** Writes until nothing is left or a save fails; one at a time, in order. */
  const drain = useCallback(async (): Promise<boolean> => {
    for (;;) {
      if (held.current) return false;
      if (!dirty.current) return true;
      const current = historyRef.current?.present;
      if (!current) return true;
      const text = serializeDeck(current);
      if (text === onDisk.current) {
        // Edited and edited back: the file already says this.
        dirty.current = false;
        setSave("clean");
        return true;
      }
      if (byteLength(text) > MAX_DECK_FILE) {
        setSave("failed");
        setSaveError("file_too_large");
        return false;
      }
      setSave("saving");
      try {
        const saved = await saveDeckFile(projectId, token, version.current, text);
        version.current = saved.version;
        onDisk.current = text;
        unanswered.current = null;
        setSaveError(undefined);
        // An edit made while the write was out leaves it dirty: loop again.
        if (historyRef.current?.present === current) {
          dirty.current = false;
          setSave("saved");
        }
      } catch (error) {
        const code = error instanceof ApiError ? error.code : "error";
        if (code === "file_changed" && unanswered.current !== null && await ownWrite(unanswered.current)) {
          // The write we never heard back about did land: carry on from it.
          unanswered.current = null;
          continue;
        }
        // Not answered, so not known to have failed: the file may hold `text`.
        if (code === "offline" || code === "timeout" || code === "error") unanswered.current = text;
        setSaveError(code);
        if (code === "file_changed") {
          held.current = true;
          window.clearTimeout(timer.current);
          setSave("held");
        } else {
          setSave("failed");
        }
        return false;
      }
    }
  }, [projectId, token, ownWrite]);

  const flush = useCallback((): Promise<boolean> => {
    window.clearTimeout(timer.current);
    const run = queue.current.then(drain);
    queue.current = run;
    return run;
  }, [drain]);

  const changed = useCallback(() => {
    dirty.current = true;
    if (held.current) return;
    setSave("dirty");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flush(); }, debounceMs);
  }, [flush, debounceMs]);

  const edit = useCallback((next: (deck: Deck) => Deck, key?: string) => {
    const was = historyRef.current;
    if (!was || readOnlyRef.current || held.current) return;
    const now = pushHistory(was, next(was.present), key);
    if (now === was) return;
    commit(now);
    changed();
  }, [changed]);

  const step = useCallback((move: (history: History<Deck>) => History<Deck>) => {
    const was = historyRef.current;
    if (!was || readOnlyRef.current || held.current) return;
    const now = move(was);
    if (now === was) return;
    commit(now);
    changed();
  }, [changed]);
  const undo = useCallback(() => step(undoHistory), [step]);
  const redo = useCallback(() => step(redoHistory), [step]);

  const reload = useCallback(() => setGeneration((n) => n + 1), []);

  // What is pending goes out when the page hides (a tab switch, the app
  // backgrounded) and when the editor closes.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") void flush(); };
    const onPageHide = () => { void flush(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      void flush();
    };
  }, [flush]);

  return {
    load, deck, files, readOnly, lossReason: lossy === false ? undefined : lossy || undefined,
    save, saveError,
    canUndo: !!history && !readOnly && canUndo(history),
    canRedo: !!history && !readOnly && canRedo(history),
    edit, undo, redo, flush, reload, generation,
  };
}
