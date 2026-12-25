import { useCallback, useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent, type FocusEvent as ReactFocusEvent, type MutableRefObject, type RefObject } from "react";
import type { TabEntry } from "../../stores/tabs";
import { useSettingsStore } from "../../stores/settings";
import { sideChatHolder, useReaderSideChatStore } from "../../stores/agents/readerSideChat";

/** The chat in the side panel: where the stream's and the dock's detached host
 * elements stand, here in the Reader or in the panel's slot. */
export function useReaderSideChat({ sideChatOffered, visible, shown, panelShown, ptyId, tab, paneFocused, onShowChat, listRef, stuck }: {
  sideChatOffered: boolean;
  visible: boolean;
  shown: boolean;
  /** Diffs or Data covers the chat. */
  panelShown: boolean;
  ptyId: string;
  tab: TabEntry | undefined;
  paneFocused: boolean;
  onShowChat?: () => void;
  /** The message list and whether it is kept at its end: a move keeps the scroll. */
  listRef: RefObject<HTMLDivElement | null>;
  stuck: MutableRefObject<boolean>;
}) {
  /** The chat in the side panel under Diffs, Data or Terminal
   * (`reader_side_chat`, the top bar's switch beside the views;
   * `stores/agents/readerSideChat`). On Terminal the Reader is hidden but
   * still read (`visible`), so the chat there stays current. The stream is
   * portaled into a detached host element of its own, which sits in its
   * anchor here or, while this Reader holds the panel, in the panel's slot:
   * moving the element moves the one chat, its state and scroll intact. */
  const sideChatOn = useSettingsStore((s) => s.settings?.reader_side_chat ?? false);
  const wantsSide = sideChatOffered && sideChatOn && visible && (panelShown || !shown);
  const sideLabel = tab?.label ?? "";
  const showChatRef = useRef(onShowChat);
  useLayoutEffect(() => { showChatRef.current = onShowChat; });
  const showChatStable = useCallback(() => showChatRef.current?.(), []);
  useEffect(() => {
    if (!wantsSide) return;
    const store = useReaderSideChatStore.getState();
    store.want({ ptyId, label: sideLabel, showChat: showChatStable });
    return () => useReaderSideChatStore.getState().drop(ptyId);
    // The label is kept current by the next effect, without a drop and re-want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsSide, ptyId, showChatStable]);
  useEffect(() => {
    if (!wantsSide) return;
    const store = useReaderSideChatStore.getState();
    store.want({ ptyId, label: sideLabel, showChat: showChatStable });
    if (paneFocused) store.raise(ptyId);
  }, [wantsSide, ptyId, sideLabel, showChatStable, paneFocused]);
  const sideSlot = useReaderSideChatStore((s) => (wantsSide && sideChatHolder(s)?.ptyId === ptyId ? s.slot : null));
  const sideSent = sideSlot !== null;
  const [streamHost] = useState(() => {
    const el = document.createElement("div");
    el.className = "terminal-reader-stream-host";
    return el;
  });
  const [streamAnchor, setStreamAnchor] = useState<HTMLDivElement | null>(null);
  // In place before the stream's own layout effects run (refs attach in tree
  // order, the anchor before the portal after it).
  const attachAnchor = useCallback((el: HTMLDivElement | null) => {
    if (el && !streamHost.parentNode) el.appendChild(streamHost);
    setStreamAnchor(el);
  }, [streamHost]);
  useLayoutEffect(() => {
    const target = sideSlot ?? streamAnchor;
    if (!target || streamHost.parentNode === target) return;
    const list = listRef.current;
    // A list hidden under the panel reads 0; a moved one is redrawn from the top.
    const top = list && list.clientHeight > 0 ? list.scrollTop : null;
    target.appendChild(streamHost);
    if (list) list.scrollTop = stuck.current || top === null ? list.scrollHeight : top;
    // `listRef` and `stuck` are the Reader's own refs, the same object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideSlot, streamAnchor, streamHost]);
  useEffect(() => () => streamHost.remove(), [streamHost]);
  /** Under Diffs, Data or Terminal with the chat beside them, the composer
   * goes with it: the dock (and its status line) has a detached host element
   * of its own too, moved under the stream in the panel's slot and back to its
   * anchor here, so the draft, undo and voice are the one composer's. There it
   * is Chat's whole dock, never the resting line. On Terminal the Reader is
   * hidden, so the panel's is the only box on show; the keyboard stays the
   * xterm's until the user picks the box (`focused` is off there). */
  const dockSide = sideSent;
  const [dockHost] = useState(() => {
    const el = document.createElement("div");
    el.className = "terminal-reader-dock-host";
    return el;
  });
  const [dockAnchor, setDockAnchor] = useState<HTMLDivElement | null>(null);
  const attachDockAnchor = useCallback((el: HTMLDivElement | null) => {
    if (el && !dockHost.parentNode) el.appendChild(dockHost);
    setDockAnchor(el);
  }, [dockHost]);
  useLayoutEffect(() => {
    const target = dockSide ? sideSlot : dockAnchor;
    if (!target) return;
    // In the slot, under the stream: the stream may have moved in after it.
    if (dockHost.parentNode === target && (!dockSide || dockHost.previousSibling === streamHost)) return;
    target.appendChild(dockHost);
    const list = listRef.current;
    if (list && stuck.current) list.scrollTop = list.scrollHeight;
    // `listRef` and `stuck` are the Reader's own refs, the same object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dockSide, sideSlot, dockAnchor, dockHost, streamHost]);
  useEffect(() => () => dockHost.remove(), [dockHost]);
  return { sideSent, dockSide, streamHost, attachAnchor, dockHost, attachDockAnchor };
}

/** The composer docked under Diffs or Data: whether a press or focus inside the
 * dock keeps it open. `dockUnder`: it is docked under a panel, not beside it. */
export function useReaderDockEngage(dockUnder: boolean) {
  const [dockEngaged, setDockEngaged] = useState(false);
  /** The press or focus that engaged the dock, which its own document
   * listener below must not take for one elsewhere. */
  const dockEvent = useRef<Event | null>(null);
  /** A press that started in the dock is still down: the field losing focus
   * to nowhere then is WebKit's press on a button, not the dock left. */
  const dockPressed = useRef(false);
  const engageDock = (event: SyntheticEvent, dockOpen: boolean) => {
    if (!dockUnder) return;
    dockEvent.current = event.nativeEvent;
    if (event.type === "pointerdown") {
      dockPressed.current = true;
      const release = () => {
        dockPressed.current = false;
        window.removeEventListener("pointerup", release, true);
        window.removeEventListener("pointercancel", release, true);
      };
      window.addEventListener("pointerup", release, true);
      window.addEventListener("pointercancel", release, true);
      // A press on a button of the resting line (the mic) must not open the
      // dock under it: opened, the button stands elsewhere, the release lands
      // on the box and the click is lost. Its click engages the dock instead.
      if (!dockOpen && event.target instanceof Element && event.target.closest("button")) return;
    }
    setDockEngaged(true);
  };
  /** Focus gone to nowhere (steering's Prompt key handed the field back, the
   * box locked or hidden) with no press in the dock: nothing holds it open.
   * Not the window losing focus: the field still has it, and gets it back. */
  const leaveDock = (event: ReactFocusEvent) => {
    if (!dockUnder || event.relatedTarget !== null || dockPressed.current) return;
    if (document.activeElement === event.target) return;
    setDockEngaged(false);
  };
  useEffect(() => {
    if (!dockUnder) setDockEngaged(false);
  }, [dockUnder]);
  // Bubble phase: React's own listener, nearer the target, records the dock's
  // event first; a menu portaled out of the dock still bubbles through it.
  useEffect(() => {
    if (!dockUnder || !dockEngaged) return;
    const away = (event: Event) => {
      if (event !== dockEvent.current) setDockEngaged(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [dockUnder, dockEngaged]);
  return { dockEngaged, engageDock, leaveDock };
}
